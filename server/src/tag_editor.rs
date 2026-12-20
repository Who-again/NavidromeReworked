use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{post, put};
use axum::{Extension, Json, Router};
use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthenticatedUser;
use crate::db::{Database, SubsonicSongDto};
use crate::scanner::LibraryScanner;
use crate::subsonic::media::safe_resolve_music_path;

const MAX_COVER_ART_BYTES: usize = 5 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_BATCH_SONG_IDS: usize = 200;
const MAX_SHORT_TEXT_BYTES: usize = 4_000;
const MAX_COMMENT_BYTES: usize = 16_000;
const MAX_LYRICS_BYTES: usize = 512_000;

#[derive(Clone)]
pub struct TagEditorState {
    pub db: Database,
    pub music_root: PathBuf,
    pub scanner: LibraryScanner,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackTagUpdateInput {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<u32>,
    pub track: Option<u32>,
    pub disc_number: Option<u32>,
    pub genre: Option<String>,
    pub comment: Option<String>,
    pub lyrics: Option<String>,
    pub cover_art_base64: Option<String>,
    pub cover_art_mime: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTagUpdateRequest {
    pub song_ids: Vec<String>,
    pub patch: TrackTagUpdateInput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTagFailure {
    pub song_id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTagUpdateResponse {
    pub updated: Vec<SubsonicSongDto>,
    pub failed: Vec<BatchTagFailure>,
}

#[derive(Clone)]
struct PreparedCoverArt {
    mime: MimeType,
    data: Vec<u8>,
}

#[derive(Clone)]
struct PreparedTagPatch {
    title: Option<String>,
    artist: Option<String>,
    album_artist: Option<String>,
    album: Option<String>,
    year: Option<u32>,
    track: Option<u32>,
    disc_number: Option<u32>,
    genre: Option<String>,
    comment: Option<String>,
    lyrics: Option<String>,
    cover: Option<PreparedCoverArt>,
}

impl PreparedTagPatch {
    fn has_audio_tag_changes(&self) -> bool {
        self.title.is_some()
            || self.artist.is_some()
            || self.album_artist.is_some()
            || self.album.is_some()
            || self.year.is_some()
            || self.track.is_some()
            || self.disc_number.is_some()
            || self.genre.is_some()
            || self.comment.is_some()
            || self.cover.is_some()
    }

    fn has_any_changes(&self) -> bool {
        self.has_audio_tag_changes() || self.lyrics.is_some()
    }
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub fn tag_editor_router(state: TagEditorState) -> Router {
    Router::new()
        .route("/{songId}/tags", put(update_track_tags_handler))
        .route("/batch-tags", post(batch_update_tags_handler))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
        .with_state(state)
}

async fn update_track_tags_handler(
    State(state): State<TagEditorState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(song_id): AxumPath<String>,
    Json(body): Json<TrackTagUpdateInput>,
) -> Response {
    if !authed.is_admin {
        return api_error(StatusCode::FORBIDDEN, "Admin privileges required");
    }

    let trimmed_id = song_id.trim();
    if trimmed_id.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "Invalid song ID");
    }

    let patch = match prepare_patch(body, false) {
        Ok(p) => Arc::new(p),
        Err(err) => return api_error(StatusCode::BAD_REQUEST, err),
    };

    match apply_update_for_song(&state, &authed.id, trimmed_id, patch).await {
        Ok(song) => Json(song).into_response(),
        Err((status, err)) => api_error(status, err),
    }
}

async fn batch_update_tags_handler(
    State(state): State<TagEditorState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<BatchTagUpdateRequest>,
) -> Response {
    if !authed.is_admin {
        return api_error(StatusCode::FORBIDDEN, "Admin privileges required");
    }

    if body.song_ids.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "songIds cannot be empty");
    }
    if body.song_ids.len() > MAX_BATCH_SONG_IDS {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!("Maximum {MAX_BATCH_SONG_IDS} songIds per batch request"),
        );
    }

    let patch = match prepare_patch(body.patch, true) {
        Ok(p) => Arc::new(p),
        Err(err) => return api_error(StatusCode::BAD_REQUEST, err),
    };

    let mut seen = HashSet::with_capacity(body.song_ids.len());
    let mut updated = Vec::new();
    let mut failed = Vec::new();

    for raw_id in body.song_ids {
        let song_id = raw_id.trim().to_string();
        if song_id.is_empty() {
            failed.push(BatchTagFailure {
                song_id,
                error: "Empty song ID".to_string(),
            });
            continue;
        }
        if !seen.insert(song_id.clone()) {
            continue;
        }
        match apply_update_for_song(&state, &authed.id, &song_id, Arc::clone(&patch)).await {
            Ok(song) => updated.push(song),
            Err((_, error)) => failed.push(BatchTagFailure { song_id, error }),
        }
    }

    Json(BatchTagUpdateResponse { updated, failed }).into_response()
}

async fn apply_update_for_song(
    state: &TagEditorState,
    user_id: &str,
    song_id: &str,
    patch: Arc<PreparedTagPatch>,
) -> Result<SubsonicSongDto, (StatusCode, String)> {
    let info = state
        .db
        .get_song_file_info(song_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "Track not found".to_string()))?;

    let abs_path = safe_resolve_music_path(&state.music_root, &info.path)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    if !abs_path.is_file() {
        return Err((
            StatusCode::NOT_FOUND,
            "Audio file not found on disk".to_string(),
        ));
    }

    let path_for_write = abs_path.clone();
    let patch_for_write = Arc::clone(&patch);
    tokio::task::spawn_blocking(move || apply_patch_to_disk(&path_for_write, &patch_for_write))
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Tag editor task failed: {e}"),
            )
        })?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    if patch.has_audio_tag_changes() {
        state
            .scanner
            .index_single_file(&abs_path)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }

    state
        .db
        .get_song(user_id, song_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        .ok_or_else(|| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Updated track could not be reloaded".to_string(),
            )
        })
}

fn validate_required_text(field: &str, value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    if raw.len() > MAX_SHORT_TEXT_BYTES {
        return Err(format!("{field} exceeds maximum allowed length"));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_optional_text(
    field: &str,
    value: Option<String>,
    max_bytes: usize,
) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    if raw.len() > max_bytes {
        return Err(format!("{field} exceeds maximum allowed length"));
    }
    Ok(Some(raw.trim().to_string()))
}

fn validate_cover_mime_str(mime: &str) -> Result<MimeType, String> {
    match mime {
        "image/jpeg" => Ok(MimeType::Jpeg),
        "image/png" => Ok(MimeType::Png),
        "image/webp" => Ok(MimeType::Unknown("image/webp".to_string())),
        _ => Err("coverArtMime must be image/jpeg, image/png, or image/webp".to_string()),
    }
}

fn matches_image_magic(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/webp" => {
            bytes.len() >= 12 && bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
        }
        _ => false,
    }
}

fn extract_data_uri_mime(input: &str) -> Option<String> {
    let trimmed = input.trim();
    let (prefix, _) = trimmed.split_once(',')?;
    let lower = prefix.to_ascii_lowercase();
    if !lower.starts_with("data:image/") || !lower.ends_with(";base64") {
        return None;
    }
    let after_scheme = lower.strip_prefix("data:")?;
    let mime = after_scheme.split(';').next()?.trim();
    if mime.is_empty() {
        None
    } else {
        Some(mime.to_string())
    }
}

fn prepare_patch(input: TrackTagUpdateInput, is_batch: bool) -> Result<PreparedTagPatch, String> {
    let title = if is_batch {
        None
    } else {
        validate_required_text("title", input.title)?
    };
    let artist = validate_required_text("artist", input.artist)?;
    let album = validate_required_text("album", input.album)?;
    let album_artist =
        validate_optional_text("albumArtist", input.album_artist, MAX_SHORT_TEXT_BYTES)?;
    let genre = validate_optional_text("genre", input.genre, MAX_SHORT_TEXT_BYTES)?;
    let comment = validate_optional_text("comment", input.comment, MAX_COMMENT_BYTES)?;

    if let Some(year) = input.year {
        if year > 9999 {
            return Err("year must be between 0 and 9999".to_string());
        }
    }

    let track = if is_batch { None } else { input.track };

    let lyrics = if is_batch {
        None
    } else if let Some(raw_lyrics) = input.lyrics {
        if raw_lyrics.len() > MAX_LYRICS_BYTES {
            return Err("lyrics exceeds maximum allowed length".to_string());
        }
        Some(raw_lyrics)
    } else {
        None
    };

    let explicit_mime = input
        .cover_art_mime
        .as_deref()
        .map(|m| m.trim().to_ascii_lowercase())
        .filter(|m| !m.is_empty());

    if let Some(ref mime_str) = explicit_mime {
        let _ = validate_cover_mime_str(mime_str)?;
    }

    let cover = if let Some(raw_b64) = input.cover_art_base64.as_deref() {
        let mime_str = explicit_mime
            .or_else(|| extract_data_uri_mime(raw_b64))
            .ok_or_else(|| {
                "coverArtMime is required and must be image/jpeg, image/png, or image/webp"
                    .to_string()
            })?;
        let mime = validate_cover_mime_str(&mime_str)?;
        let data = decode_base64(raw_b64)?;
        if data.is_empty() {
            return Err("Cover art payload cannot be empty".to_string());
        }
        if !matches_image_magic(&mime_str, &data) {
            return Err("Cover art bytes do not match declared coverArtMime".to_string());
        }
        Some(PreparedCoverArt { mime, data })
    } else {
        None
    };

    let patch = PreparedTagPatch {
        title,
        artist,
        album_artist,
        album,
        year: input.year,
        track,
        disc_number: input.disc_number,
        genre,
        comment,
        lyrics,
        cover,
    };

    if !patch.has_any_changes() {
        return Err("No applicable tag fields provided".to_string());
    }

    Ok(patch)
}

/// Panic-free RFC 4648 base64 decoder.
///
/// Accepts an optional `data:image/...;base64,` URI prefix, ignores ASCII
/// whitespace, enforces strict padding rules, and rejects decoded payloads
/// larger than 5 MiB (`MAX_COVER_ART_BYTES`).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let payload = if let Some((prefix, rest)) = trimmed.split_once(',') {
        let prefix_lower = prefix.to_ascii_lowercase();
        if prefix_lower.starts_with("data:image/") && prefix_lower.ends_with(";base64") {
            rest
        } else if prefix_lower.starts_with("data:") {
            return Err("Cover art must be a base64-encoded image data URI".to_string());
        } else {
            return Err("Invalid base64 character".to_string());
        }
    } else {
        trimmed
    };

    let estimated_bytes = (payload.len() / 4)
        .saturating_mul(3)
        .min(MAX_COVER_ART_BYTES);
    let mut out = Vec::with_capacity(estimated_bytes);
    let mut vals = [0u8; 4];
    let mut qlen = 0usize;
    let mut pads = 0usize;
    let mut finished = false;

    for b in payload.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if finished {
            return Err("Invalid trailing data after base64 padding".to_string());
        }
        if b == b'=' {
            if qlen < 2 {
                return Err("Invalid base64 padding".to_string());
            }
            vals[qlen] = 0;
            pads += 1;
            qlen += 1;
        } else {
            if pads > 0 {
                return Err("Invalid base64 padding".to_string());
            }
            let val = match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return Err("Invalid base64 character".to_string()),
            };
            vals[qlen] = val;
            qlen += 1;
        }

        if qlen == 4 {
            if pads > 2 {
                return Err("Invalid base64 padding".to_string());
            }
            let emit_len = 3 - pads;
            if out.len().saturating_add(emit_len) > MAX_COVER_ART_BYTES {
                return Err(format!(
                    "Cover art exceeds maximum allowed size of {MAX_COVER_ART_BYTES} bytes"
                ));
            }
            out.push((vals[0] << 2) | (vals[1] >> 4));
            if pads < 2 {
                out.push(((vals[1] & 0x0F) << 4) | (vals[2] >> 2));
            }
            if pads == 0 {
                out.push(((vals[2] & 0x03) << 6) | vals[3]);
            }
            if pads > 0 {
                finished = true;
            }
            qlen = 0;
            pads = 0;
        }
    }

    if qlen != 0 {
        return Err("Invalid base64 length".to_string());
    }

    Ok(out)
}

fn apply_optional_text(tag: &mut Tag, key: ItemKey, value: &str) {
    tag.remove_key(&key);
    if !value.is_empty() {
        tag.insert_text(key, value.to_string());
    }
}

fn apply_year(tag: &mut Tag, year: u32) {
    if year == 0 {
        tag.remove_year();
        return;
    }

    // Preserve a `-MM-DD` suffix when present, guarded by char-boundary checks
    // because lofty's `Accessor::set_year` slices `RecordingDate` at byte 4.
    let updated_recording_date = tag.get_string(&ItemKey::RecordingDate).and_then(|existing| {
        if existing.len() >= 4 && existing.is_char_boundary(4) {
            let prefix = &existing[..4];
            let suffix = &existing[4..];
            if prefix.bytes().all(|b| b.is_ascii_digit()) {
                return Some(format!("{year:04}{suffix}"));
            }
        }
        None
    });

    if let Some(updated) = updated_recording_date {
        tag.remove_key(&ItemKey::Year);
        tag.insert_text(ItemKey::RecordingDate, updated);
    } else {
        tag.remove_key(&ItemKey::RecordingDate);
        tag.remove_key(&ItemKey::Year);
        tag.set_year(year);
    }
}

fn apply_patch_to_disk(abs_path: &Path, patch: &PreparedTagPatch) -> Result<(), String> {
    if patch.has_audio_tag_changes() {
        let mut tagged = Probe::open(abs_path)
            .map_err(|e| format!("Failed to open audio file for tag editing: {e}"))?
            .guess_file_type()
            .map_err(|e| format!("Failed to detect audio format: {e}"))?
            .read()
            .map_err(|e| format!("Failed to read audio tags: {e}"))?;

        if tagged.primary_tag().is_none() && tagged.first_tag().is_none() {
            let tag_type = tagged.primary_tag_type();
            tagged.insert_tag(Tag::new(tag_type));
        }

        let tag = if tagged.primary_tag().is_some() {
            tagged.primary_tag_mut()
        } else {
            tagged.first_tag_mut()
        }
        .ok_or_else(|| "Audio container has no writable tag".to_string())?;

        if let Some(ref title) = patch.title {
            tag.remove_key(&ItemKey::TrackTitle);
            tag.insert_text(ItemKey::TrackTitle, title.clone());
        }
        if let Some(ref artist) = patch.artist {
            tag.remove_key(&ItemKey::TrackArtist);
            tag.insert_text(ItemKey::TrackArtist, artist.clone());
        }
        if let Some(ref album_artist) = patch.album_artist {
            apply_optional_text(tag, ItemKey::AlbumArtist, album_artist);
        }
        if let Some(ref album) = patch.album {
            tag.remove_key(&ItemKey::AlbumTitle);
            tag.insert_text(ItemKey::AlbumTitle, album.clone());
        }
        if let Some(year) = patch.year {
            apply_year(tag, year);
        }
        if let Some(track) = patch.track {
            if track == 0 {
                tag.remove_track();
            } else {
                tag.set_track(track);
            }
        }
        if let Some(disc) = patch.disc_number {
            if disc == 0 {
                tag.remove_disk();
            } else {
                tag.set_disk(disc);
            }
        }
        if let Some(ref genre) = patch.genre {
            apply_optional_text(tag, ItemKey::Genre, genre);
        }
        if let Some(ref comment) = patch.comment {
            apply_optional_text(tag, ItemKey::Comment, comment);
        }
        if let Some(ref cover) = patch.cover {
            tag.remove_picture_type(PictureType::CoverFront);
            tag.push_picture(Picture::new_unchecked(
                PictureType::CoverFront,
                Some(cover.mime.clone()),
                None,
                cover.data.clone(),
            ));
        }

        // Write strictly in-place via lofty (never post-remux .opus containers).
        tagged
            .save_to_path(abs_path, WriteOptions::default())
            .map_err(|e| format!("Failed to save audio tags: {e}"))?;
    }

    if let Some(ref lyrics) = patch.lyrics {
        write_lrc_sidecar(abs_path, lyrics)?;
    }

    Ok(())
}

fn write_lrc_sidecar(abs_audio: &Path, lyrics: &str) -> Result<(), String> {
    let lrc_path = abs_audio.with_extension("lrc");
    if lyrics.trim().is_empty() {
        match std::fs::remove_file(&lrc_path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Failed to remove lyrics sidecar: {e}")),
        }
    } else {
        let parent = lrc_path
            .parent()
            .ok_or_else(|| "Invalid lyrics sidecar path".to_string())?;
        let tmp_name = format!(
            ".{}.tmp-{}",
            lrc_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("lyrics.lrc"),
            Uuid::new_v4()
        );
        let tmp_path = parent.join(tmp_name);
        if let Err(e) = std::fs::write(&tmp_path, lyrics.as_bytes()) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Failed to write temporary lyrics sidecar: {e}"));
        }
        if let Err(e) = std::fs::rename(&tmp_path, &lrc_path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Failed to finalize lyrics sidecar: {e}"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lofty::tag::{TagExt, TagType};

    #[test]
    fn decode_base64_valid_and_padding() {
        assert_eq!(decode_base64("").unwrap(), b"");
        assert_eq!(decode_base64("Zg==").unwrap(), b"f");
        assert_eq!(decode_base64("Zm8=").unwrap(), b"fo");
        assert_eq!(decode_base64("Zm9v").unwrap(), b"foo");
        assert_eq!(decode_base64("Zm9vYg==").unwrap(), b"foob");
        assert_eq!(decode_base64("Zm9vYmE=").unwrap(), b"fooba");
        assert_eq!(decode_base64("Zm9vYmFy").unwrap(), b"foobar");
        assert_eq!(decode_base64("  Z m\r\n9 v\t").unwrap(), b"foo");
    }

    #[test]
    fn decode_base64_data_uri_prefix() {
        assert_eq!(decode_base64("data:image/png;base64,Zm9v").unwrap(), b"foo");
        assert_eq!(
            decode_base64("DATA:IMAGE/JPEG;base64,Zm8=").unwrap(),
            b"fo"
        );
        assert!(decode_base64("data:text/plain;base64,Zm9v").is_err());
        assert!(decode_base64("data:image/png,Zm9v").is_err());
    }

    #[test]
    fn decode_base64_rejects_invalid_inputs() {
        assert!(decode_base64("Zm9v!").is_err());
        assert!(decode_base64("é===").is_err());
        assert!(decode_base64("Zm9").is_err());
        assert!(decode_base64("Z=m=").is_err());
        assert!(decode_base64("Zm=v").is_err());
        assert!(decode_base64("====").is_err());
        assert!(decode_base64("Zm==Zm9v").is_err());
    }

    #[test]
    fn decode_base64_enforces_5mb_cap() {
        // 5 MiB = 5_242_880 bytes = 1_747_626 * 3 + 2 -> 6_990_504 'A's + "AAA="
        let mut exact_5mb = "A".repeat(6_990_504);
        exact_5mb.push_str("AAA=");
        let decoded = decode_base64(&exact_5mb).unwrap();
        assert_eq!(decoded.len(), MAX_COVER_ART_BYTES);

        // 5 MiB + 1 byte = 5_242_881 bytes = 1_747_627 * 3 -> 6_990_508 'A's
        let over_5mb = "A".repeat(6_990_508);
        assert!(decode_base64(&over_5mb).is_err());
    }

    #[test]
    fn prepare_patch_validates_mime_and_batch_rules() {
        let jpeg_b64 = "data:image/jpeg;base64,/9j/4AAQ"; // [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]
        let single = prepare_patch(
            TrackTagUpdateInput {
                title: Some("New Title".to_string()),
                track: Some(3),
                lyrics: Some("[00:01.00]Hello".to_string()),
                cover_art_base64: Some(jpeg_b64.to_string()),
                ..Default::default()
            },
            false,
        )
        .unwrap();
        assert_eq!(single.title.as_deref(), Some("New Title"));
        assert_eq!(single.track, Some(3));
        assert_eq!(single.lyrics.as_deref(), Some("[00:01.00]Hello"));
        assert_eq!(
            single.cover.as_ref().map(|c| &c.mime),
            Some(&MimeType::Jpeg)
        );

        let batch = prepare_patch(
            TrackTagUpdateInput {
                title: Some("Ignored".to_string()),
                track: Some(9),
                lyrics: Some("Ignored".to_string()),
                artist: Some("Batch Artist".to_string()),
                ..Default::default()
            },
            true,
        )
        .unwrap();
        assert!(batch.title.is_none());
        assert!(batch.track.is_none());
        assert!(batch.lyrics.is_none());
        assert_eq!(batch.artist.as_deref(), Some("Batch Artist"));

        // Invalid MIME
        assert!(prepare_patch(
            TrackTagUpdateInput {
                cover_art_base64: Some(jpeg_b64.to_string()),
                cover_art_mime: Some("image/gif".to_string()),
                ..Default::default()
            },
            false,
        )
        .is_err());

        // Mismatched magic bytes (JPEG bytes declared as PNG)
        assert!(prepare_patch(
            TrackTagUpdateInput {
                cover_art_base64: Some("/9j/4AAQ".to_string()),
                cover_art_mime: Some("image/png".to_string()),
                ..Default::default()
            },
            false,
        )
        .is_err());

        // Empty title rejected
        assert!(prepare_patch(
            TrackTagUpdateInput {
                title: Some("   ".to_string()),
                ..Default::default()
            },
            false,
        )
        .is_err());

        // Only single-only fields rejected in batch mode
        assert!(prepare_patch(
            TrackTagUpdateInput {
                title: Some("Ignored".to_string()),
                track: Some(1),
                lyrics: Some("Ignored".to_string()),
                ..Default::default()
            },
            true,
        )
        .is_err());
    }

    #[test]
    fn apply_year_handles_utf8_and_iso_suffix_safely() {
        let mut tag = Tag::new(TagType::Id3v2);
        tag.insert_text(ItemKey::RecordingDate, "2020-05-14".to_string());
        apply_year(&mut tag, 2024);
        assert_eq!(tag.get_string(&ItemKey::RecordingDate), Some("2024-05-14"));

        // Multi-byte UTF-8 boundary right at byte 4 must not panic
        tag.insert_text(ItemKey::RecordingDate, "éaé".to_string());
        apply_year(&mut tag, 2025);
        assert_eq!(tag.year(), Some(2025));

        apply_year(&mut tag, 0);
        assert_eq!(tag.year(), None);
    }

    #[test]
    fn inplace_mp3_tag_and_cover_edit_with_lofty() {
        let tmp = std::env::temp_dir().join(format!("nd-tag-editor-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mp3_path = tmp.join("sample.mp3");

        // Write 5 valid MPEG-1 Layer III 128kbps 44.1kHz frames so lofty parses the MP3.
        let mut frame = vec![0xFFu8, 0xFB, 0x90, 0x00];
        frame.resize(417, 0);
        let mut bytes = Vec::with_capacity(417 * 5);
        for _ in 0..5 {
            bytes.extend_from_slice(&frame);
        }
        std::fs::write(&mp3_path, &bytes).unwrap();

        let mut initial = Tag::new(TagType::Id3v2);
        initial.set_title("Old Title".to_string());
        initial.set_artist("Old Artist".to_string());
        initial.set_album("Old Album".to_string());
        initial.insert_text(ItemKey::AlbumArtist, "Old Album Artist".to_string());
        initial.insert_text(ItemKey::Genre, "Rock".to_string());
        initial.insert_text(ItemKey::Comment, "Old comment".to_string());
        let old_cover = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x01];
        initial.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(MimeType::Png),
            None,
            old_cover,
        ));
        initial.save_to_path(&mp3_path, WriteOptions::default()).unwrap();

        let new_cover = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        let patch = PreparedTagPatch {
            title: Some("New Title".to_string()),
            artist: Some("New Artist".to_string()),
            album_artist: Some("New Album Artist".to_string()),
            album: Some("New Album".to_string()),
            year: Some(2026),
            track: Some(4),
            disc_number: Some(2),
            genre: Some("Electronic".to_string()),
            comment: Some("Edited in place".to_string()),
            lyrics: Some("[00:01.00]Updated lyric line".to_string()),
            cover: Some(PreparedCoverArt {
                mime: MimeType::Jpeg,
                data: new_cover.clone(),
            }),
        };
        apply_patch_to_disk(&mp3_path, &patch).unwrap();

        let reread = Probe::open(&mp3_path)
            .unwrap()
            .guess_file_type()
            .unwrap()
            .read()
            .unwrap();
        let tag = reread.primary_tag().unwrap();
        assert_eq!(tag.get_string(&ItemKey::TrackTitle), Some("New Title"));
        assert_eq!(tag.get_string(&ItemKey::TrackArtist), Some("New Artist"));
        assert_eq!(
            tag.get_string(&ItemKey::AlbumArtist),
            Some("New Album Artist")
        );
        assert_eq!(tag.get_string(&ItemKey::AlbumTitle), Some("New Album"));
        assert_eq!(tag.year(), Some(2026));
        assert_eq!(tag.track(), Some(4));
        assert_eq!(tag.disk(), Some(2));
        assert_eq!(tag.get_string(&ItemKey::Genre), Some("Electronic"));
        assert_eq!(tag.get_string(&ItemKey::Comment), Some("Edited in place"));
        assert_eq!(tag.pictures().len(), 1);
        let front = tag.get_picture_type(PictureType::CoverFront).unwrap();
        assert_eq!(front.mime_type(), Some(&MimeType::Jpeg));
        assert_eq!(front.data(), new_cover.as_slice());

        let lrc_path = mp3_path.with_extension("lrc");
        assert_eq!(
            std::fs::read_to_string(&lrc_path).unwrap(),
            "[00:01.00]Updated lyric line"
        );

        // Clear optional fields and remove sidecar lyrics
        let clear_patch = PreparedTagPatch {
            title: None,
            artist: None,
            album_artist: Some(String::new()),
            album: None,
            year: Some(0),
            track: Some(0),
            disc_number: Some(0),
            genre: Some(String::new()),
            comment: Some(String::new()),
            lyrics: Some(String::new()),
            cover: None,
        };
        apply_patch_to_disk(&mp3_path, &clear_patch).unwrap();

        let reread2 = Probe::open(&mp3_path)
            .unwrap()
            .guess_file_type()
            .unwrap()
            .read()
            .unwrap();
        let tag2 = reread2.primary_tag().unwrap();
        assert_eq!(tag2.get_string(&ItemKey::TrackTitle), Some("New Title"));
        assert_eq!(tag2.get_string(&ItemKey::AlbumArtist), None);
        assert_eq!(tag2.get_string(&ItemKey::Genre), None);
        assert_eq!(tag2.get_string(&ItemKey::Comment), None);
        assert_eq!(tag2.year(), None);
        assert_eq!(tag2.track(), None);
        assert_eq!(tag2.disk(), None);
        assert!(!lrc_path.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
