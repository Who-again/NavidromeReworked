use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthenticatedUser;
use crate::db::Database;
use crate::subsonic::media::safe_resolve_music_path;

const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";
const LRCLIB_USER_AGENT: &str = "NavidromeReworked/1.0";
const LRCLIB_TIMEOUT_SECS: u64 = 10;
const MIN_OFFSET_MS: i32 = -5000;
const MAX_OFFSET_MS: i32 = 5000;
const MAX_SONG_ID_LEN: usize = 256;
const MAX_QUERY_FIELD_LEN: usize = 300;
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
pub struct LyricsFetchState {
    pub db: Database,
    pub music_root: PathBuf,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FetchLyricsRequest {
    #[serde(default)]
    save_sidecar: bool,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FetchLyricsResponse {
    synced: bool,
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
    source: &'static str,
    saved_to_disk: bool,
    can_save_sidecar: bool,
    track_name: Option<String>,
    artist_name: Option<String>,
    album_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OffsetRequest {
    offset_ms: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OffsetResponse {
    song_id: String,
    offset_ms: i32,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct LrclibRecord {
    #[serde(default)]
    track_name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    album_name: Option<String>,
    #[serde(default)]
    synced_lyrics: Option<String>,
    #[serde(default)]
    plain_lyrics: Option<String>,
}

enum LrclibFetchError {
    NotFound,
    Upstream(String),
}

pub fn lyrics_fetch_router(state: LyricsFetchState) -> Router {
    Router::new()
        .route("/{songId}/fetch", post(fetch_lyrics_handler))
        .route(
            "/{songId}/offset",
            get(get_offset_handler).put(set_offset_handler),
        )
        .with_state(state)
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn is_valid_song_id(song_id: &str) -> bool {
    let trimmed = song_id.trim();
    !trimmed.is_empty() && song_id.len() <= MAX_SONG_ID_LEN
}

fn clamp_offset(offset_ms: i32) -> i32 {
    offset_ms.clamp(MIN_OFFSET_MS, MAX_OFFSET_MS)
}

fn resolve_query_field(override_val: Option<&str>, fallback: &str) -> String {
    let chosen = override_val
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.trim());
    chosen.chars().take(MAX_QUERY_FIELD_LEN).collect()
}

fn normalize_text(raw: Option<String>) -> Option<String> {
    raw.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn normalize_record(record: LrclibRecord) -> Option<LrclibRecord> {
    let synced_lyrics = normalize_text(record.synced_lyrics);
    let plain_lyrics = normalize_text(record.plain_lyrics);
    if synced_lyrics.is_none() && plain_lyrics.is_none() {
        return None;
    }
    Some(LrclibRecord {
        track_name: normalize_text(record.track_name),
        artist_name: normalize_text(record.artist_name),
        album_name: normalize_text(record.album_name),
        synced_lyrics,
        plain_lyrics,
    })
}

fn parse_lrclib_get_response(bytes: &[u8]) -> Result<Option<LrclibRecord>, String> {
    let record: LrclibRecord = serde_json::from_slice(bytes)
        .map_err(|e| format!("Invalid LRCLIB get response JSON: {e}"))?;
    Ok(normalize_record(record))
}

fn select_best_lrclib_match(records: Vec<LrclibRecord>) -> Option<LrclibRecord> {
    let mut first_plain: Option<LrclibRecord> = None;
    for raw in records {
        if let Some(normalized) = normalize_record(raw) {
            if normalized.synced_lyrics.is_some() {
                return Some(normalized);
            }
            if first_plain.is_none() {
                first_plain = Some(normalized);
            }
        }
    }
    first_plain
}

fn parse_lrclib_search_response(bytes: &[u8]) -> Result<Option<LrclibRecord>, String> {
    let records: Vec<LrclibRecord> = serde_json::from_slice(bytes)
        .map_err(|e| format!("Invalid LRCLIB search response JSON: {e}"))?;
    Ok(select_best_lrclib_match(records))
}

async fn read_bounded_body(mut res: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    if res.content_length().is_some_and(|len| len > max_bytes as u64) {
        return Err("LRCLIB response exceeded size limit".to_string());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| format!("Failed reading LRCLIB response: {e}"))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err("LRCLIB response exceeded size limit".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn fetch_lrclib_lyrics(
    title: &str,
    artist: &str,
    album: &str,
    duration: Option<u32>,
) -> Result<LrclibRecord, LrclibFetchError> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(LRCLIB_TIMEOUT_SECS))
        .user_agent(LRCLIB_USER_AGENT)
        .build()
        .map_err(|e| LrclibFetchError::Upstream(format!("Failed to build HTTP client: {e}")))?;

    if !artist.is_empty() {
        let duration_str = duration.map(|d| d.to_string());
        let mut get_query = vec![("track_name", title), ("artist_name", artist)];
        if !album.is_empty() {
            get_query.push(("album_name", album));
        }
        if let Some(ref d) = duration_str {
            get_query.push(("duration", d.as_str()));
        }

        let res = client
            .get(LRCLIB_GET_URL)
            .query(&get_query)
            .send()
            .await
            .map_err(|e| LrclibFetchError::Upstream(format!("LRCLIB request failed: {e}")))?;
        let status = res.status();
        if status.is_success() {
            let body = read_bounded_body(res, MAX_RESPONSE_BYTES)
                .await
                .map_err(LrclibFetchError::Upstream)?;
            if let Some(record) =
                parse_lrclib_get_response(&body).map_err(LrclibFetchError::Upstream)?
            {
                return Ok(record);
            }
        } else if status != StatusCode::NOT_FOUND {
            return Err(LrclibFetchError::Upstream(format!(
                "LRCLIB returned HTTP {}",
                status.as_u16()
            )));
        }
    }

    let mut search_query = vec![("track_name", title)];
    if !artist.is_empty() {
        search_query.push(("artist_name", artist));
    }

    let res = client
        .get(LRCLIB_SEARCH_URL)
        .query(&search_query)
        .send()
        .await
        .map_err(|e| LrclibFetchError::Upstream(format!("LRCLIB search failed: {e}")))?;
    let status = res.status();
    if status == StatusCode::NOT_FOUND {
        return Err(LrclibFetchError::NotFound);
    }
    if !status.is_success() {
        return Err(LrclibFetchError::Upstream(format!(
            "LRCLIB search returned HTTP {}",
            status.as_u16()
        )));
    }

    let body = read_bounded_body(res, MAX_RESPONSE_BYTES)
        .await
        .map_err(LrclibFetchError::Upstream)?;
    parse_lrclib_search_response(&body)
        .map_err(LrclibFetchError::Upstream)?
        .ok_or(LrclibFetchError::NotFound)
}

async fn write_sidecar_lrc(
    music_root: &Path,
    rel_path: &str,
    contents: &str,
) -> Result<(), String> {
    let trimmed_rel = rel_path.trim();
    if trimmed_rel.is_empty() || trimmed_rel == "." {
        return Err("Invalid music path".to_string());
    }

    let abs_audio = safe_resolve_music_path(music_root, rel_path)?;
    let audio_meta = tokio::fs::metadata(&abs_audio)
        .await
        .map_err(|e| format!("Failed to locate audio file: {e}"))?;
    if !audio_meta.is_file() {
        return Err("Audio path is not a regular file".to_string());
    }

    let lrc_path = abs_audio.with_extension("lrc");
    let lrc_file_name = lrc_path
        .file_name()
        .ok_or_else(|| "Invalid lyrics sidecar filename".to_string())?
        .to_owned();
    let parent = abs_audio
        .parent()
        .ok_or_else(|| "Invalid music file parent directory".to_string())?;

    let canon_root = tokio::fs::canonicalize(music_root)
        .await
        .map_err(|e| format!("Failed to resolve music library root: {e}"))?;
    let canon_parent = tokio::fs::canonicalize(parent)
        .await
        .map_err(|e| format!("Failed to resolve song directory: {e}"))?;
    if !canon_parent.starts_with(&canon_root) {
        return Err("Resolved lyrics path escapes music library root".to_string());
    }

    let target_lrc = canon_parent.join(&lrc_file_name);
    match tokio::fs::symlink_metadata(&target_lrc).await {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to overwrite symlinked lyrics file".to_string());
            }
            if !meta.file_type().is_file() {
                return Err("Lyrics target path is not a regular file".to_string());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            return Err(format!("Failed to inspect lyrics sidecar path: {e}"));
        }
    }

    let tmp_path = canon_parent.join(format!(".nr-lyrics-{}.tmp", Uuid::new_v4()));
    let mut payload = contents.to_string();
    if !payload.ends_with('\n') {
        payload.push('\n');
    }

    if let Err(e) = tokio::fs::write(&tmp_path, payload.as_bytes()).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(format!("Failed to write temporary lyrics file: {e}"));
    }
    if let Err(e) = tokio::fs::rename(&tmp_path, &target_lrc).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(format!("Failed to save lyrics sidecar: {e}"));
    }

    Ok(())
}

async fn fetch_lyrics_handler(
    State(state): State<LyricsFetchState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(song_id): AxumPath<String>,
    body: Option<Json<FetchLyricsRequest>>,
) -> Response {
    if !is_valid_song_id(&song_id) {
        return api_error(StatusCode::NOT_FOUND, "Song not found");
    }

    let song_info = match state.db.get_song_file_info(&song_id) {
        Ok(Some(info)) => info,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, "Song not found"),
        Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let duration = state
        .db
        .get_song(&authed.id, &song_id)
        .ok()
        .flatten()
        .map(|s| s.duration)
        .filter(|&d| d > 0);

    let req_body = body.map(|Json(v)| v).unwrap_or_default();
    let title = resolve_query_field(req_body.title.as_deref(), &song_info.title);
    let artist = resolve_query_field(req_body.artist.as_deref(), &song_info.artist);
    let album = resolve_query_field(req_body.album.as_deref(), &song_info.album);

    if title.is_empty() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "Track title is required to fetch lyrics",
        );
    }

    let record = match fetch_lrclib_lyrics(&title, &artist, &album, duration).await {
        Ok(rec) => rec,
        Err(LrclibFetchError::NotFound) => {
            return api_error(StatusCode::NOT_FOUND, "No lyrics found on LRCLIB");
        }
        Err(LrclibFetchError::Upstream(err)) => {
            return api_error(StatusCode::BAD_GATEWAY, err);
        }
    };

    let synced = record.synced_lyrics.is_some();
    let can_save_sidecar = authed.is_admin;
    let mut saved_to_disk = false;

    if req_body.save_sidecar && can_save_sidecar {
        if let Some(sidecar_text) = record
            .synced_lyrics
            .as_deref()
            .or(record.plain_lyrics.as_deref())
        {
            if let Err(err) =
                write_sidecar_lrc(&state.music_root, &song_info.path, sidecar_text).await
            {
                return api_error(StatusCode::INTERNAL_SERVER_ERROR, err);
            }
            saved_to_disk = true;
        }
    }

    Json(FetchLyricsResponse {
        synced,
        synced_lyrics: record.synced_lyrics,
        plain_lyrics: record.plain_lyrics,
        source: "lrclib",
        saved_to_disk,
        can_save_sidecar,
        track_name: record.track_name,
        artist_name: record.artist_name,
        album_name: record.album_name,
    })
    .into_response()
}

async fn get_offset_handler(
    State(state): State<LyricsFetchState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(song_id): AxumPath<String>,
) -> Response {
    if !is_valid_song_id(&song_id) {
        return api_error(StatusCode::BAD_REQUEST, "Invalid song ID");
    }

    match state.db.get_lyrics_offset(&authed.id, &song_id) {
        Ok(offset_ms) => Json(OffsetResponse { song_id, offset_ms }).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn set_offset_handler(
    State(state): State<LyricsFetchState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(song_id): AxumPath<String>,
    Json(body): Json<OffsetRequest>,
) -> Response {
    if !is_valid_song_id(&song_id) {
        return api_error(StatusCode::BAD_REQUEST, "Invalid song ID");
    }

    let offset_ms = clamp_offset(body.offset_ms);
    match state.db.set_lyrics_offset(&authed.id, &song_id, offset_ms) {
        Ok(()) => Json(OffsetResponse { song_id, offset_ms }).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_offset_enforces_bounds() {
        assert_eq!(clamp_offset(i32::MIN), -5000);
        assert_eq!(clamp_offset(-5001), -5000);
        assert_eq!(clamp_offset(-5000), -5000);
        assert_eq!(clamp_offset(-250), -250);
        assert_eq!(clamp_offset(0), 0);
        assert_eq!(clamp_offset(375), 375);
        assert_eq!(clamp_offset(5000), 5000);
        assert_eq!(clamp_offset(5001), 5000);
        assert_eq!(clamp_offset(i32::MAX), 5000);
    }

    #[test]
    fn parse_lrclib_get_response_handles_synced_plain_empty_and_invalid() {
        let synced_json = br#"{
            "trackName": "Midnight City",
            "artistName": "M83",
            "albumName": "Hurry Up, We're Dreaming",
            "syncedLyrics": "[00:01.00] Waiting in a car\n",
            "plainLyrics": "Waiting in a car"
        }"#;
        let synced = parse_lrclib_get_response(synced_json)
            .expect("valid json")
            .expect("usable lyrics");
        assert_eq!(synced.track_name.as_deref(), Some("Midnight City"));
        assert_eq!(synced.artist_name.as_deref(), Some("M83"));
        assert_eq!(
            synced.album_name.as_deref(),
            Some("Hurry Up, We're Dreaming")
        );
        assert_eq!(
            synced.synced_lyrics.as_deref(),
            Some("[00:01.00] Waiting in a car")
        );
        assert_eq!(synced.plain_lyrics.as_deref(), Some("Waiting in a car"));

        let plain_json = br#"{
            "trackName": "Only Plain",
            "syncedLyrics": "   ",
            "plainLyrics": "Line one\nLine two"
        }"#;
        let plain = parse_lrclib_get_response(plain_json)
            .expect("valid json")
            .expect("usable plain lyrics");
        assert_eq!(plain.synced_lyrics, None);
        assert_eq!(plain.plain_lyrics.as_deref(), Some("Line one\nLine two"));

        let empty_json = br#"{
            "trackName": "Instrumental",
            "syncedLyrics": null,
            "plainLyrics": "  \n "
        }"#;
        assert_eq!(parse_lrclib_get_response(empty_json).unwrap(), None);

        assert!(parse_lrclib_get_response(b"{not-json").is_err());
    }

    #[test]
    fn parse_lrclib_search_response_prefers_synced_then_plain() {
        let search_json = br#"[
            {
                "trackName": "Empty",
                "syncedLyrics": null,
                "plainLyrics": ""
            },
            {
                "trackName": "Plain First",
                "artistName": "Artist",
                "syncedLyrics": null,
                "plainLyrics": "Plain text"
            },
            {
                "trackName": "Synced Match",
                "artistName": "Artist",
                "albumName": "Album",
                "syncedLyrics": "[00:05.00] Synced text",
                "plainLyrics": "Synced text"
            }
        ]"#;
        let chosen = parse_lrclib_search_response(search_json)
            .expect("valid json")
            .expect("expected synced match");
        assert_eq!(chosen.track_name.as_deref(), Some("Synced Match"));
        assert_eq!(
            chosen.synced_lyrics.as_deref(),
            Some("[00:05.00] Synced text")
        );

        let plain_only_json = br#"[
            { "trackName": "No Lyrics" },
            { "trackName": "Fallback Plain", "plainLyrics": "Hello world" }
        ]"#;
        let fallback = parse_lrclib_search_response(plain_only_json)
            .expect("valid json")
            .expect("expected plain fallback");
        assert_eq!(fallback.track_name.as_deref(), Some("Fallback Plain"));
        assert_eq!(fallback.synced_lyrics, None);
        assert_eq!(fallback.plain_lyrics.as_deref(), Some("Hello world"));

        assert_eq!(parse_lrclib_search_response(b"[]").unwrap(), None);
        assert!(parse_lrclib_search_response(b"{}").is_err());
    }

    #[test]
    fn resolve_query_field_prefers_override_and_truncates_safely() {
        assert_eq!(resolve_query_field(Some("  Override "), "Fallback"), "Override");
        assert_eq!(resolve_query_field(Some("   "), "Fallback"), "Fallback");
        assert_eq!(resolve_query_field(None, "  Fallback "), "Fallback");

        let unicode = "音楽".repeat(MAX_QUERY_FIELD_LEN);
        let truncated = resolve_query_field(Some(&unicode), "Fallback");
        assert_eq!(truncated.chars().count(), MAX_QUERY_FIELD_LEN);
    }

    #[tokio::test]
    async fn write_sidecar_lrc_writes_safely_and_rejects_escape() {
        let tmp = std::env::temp_dir().join(format!("nr-lyrics-fetch-{}", Uuid::new_v4()));
        let music_root = tmp.join("music");
        let album_dir = music_root.join("Artist").join("Album");
        tokio::fs::create_dir_all(&album_dir).await.unwrap();

        let audio = album_dir.join("Mr. Brightside.mp3");
        tokio::fs::write(&audio, b"fake-audio").await.unwrap();

        write_sidecar_lrc(
            &music_root,
            "Artist/Album/Mr. Brightside.mp3",
            "[00:01.00] Coming out of my cage",
        )
        .await
        .expect("sidecar write should succeed");

        let lrc_path = album_dir.join("Mr. Brightside.lrc");
        let saved = tokio::fs::read_to_string(&lrc_path).await.unwrap();
        assert_eq!(saved, "[00:01.00] Coming out of my cage\n");

        assert!(write_sidecar_lrc(&music_root, "../escape.mp3", "nope")
            .await
            .is_err());
        assert!(write_sidecar_lrc(&music_root, ".", "nope").await.is_err());

        #[cfg(unix)]
        {
            let outside = tmp.join("outside.lrc");
            tokio::fs::write(&outside, b"untouched").await.unwrap();
            let symlink_audio = album_dir.join("Linked.mp3");
            tokio::fs::write(&symlink_audio, b"fake-audio")
                .await
                .unwrap();
            let symlink_lrc = album_dir.join("Linked.lrc");
            std::os::unix::fs::symlink(&outside, &symlink_lrc).unwrap();

            assert!(
                write_sidecar_lrc(&music_root, "Artist/Album/Linked.mp3", "overwrite")
                    .await
                    .is_err()
            );
            assert_eq!(tokio::fs::read_to_string(&outside).await.unwrap(), "untouched");
        }

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }
}
