use std::collections::HashSet;
use std::io::{Cursor, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::Stream;
use image::imageops::{overlay, FilterType};
use image::{DynamicImage, ImageFormat, RgbImage};
use lofty::file::TaggedFileExt;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::process::{Child, ChildStdout, Command};
use tokio_util::io::ReaderStream;

use crate::artist_art::ArtistArtService;
use crate::db::{CoverArtSongLookup, Database, PlaylistCoverLookup, SongFileInfo};
use crate::subsonic::response::{subsonic_error, ResponseFormat};

const MAX_CONCURRENT_TRANSCODES: usize = 4;
const MAX_COVER_CACHE_FILES: usize = 4000;
const COVER_PRUNE_INTERVAL_WRITES: u64 = 50;

static COVER_WRITE_COUNT: AtomicU64 = AtomicU64::new(0);
static COVER_PRUNE_RUNNING: AtomicBool = AtomicBool::new(false);

struct PruneFlagGuard;
impl Drop for PruneFlagGuard {
    fn drop(&mut self) {
        COVER_PRUNE_RUNNING.store(false, Ordering::SeqCst);
    }
}

const RFC5987_ATTR_CHAR: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'!')
    .remove(b'#')
    .remove(b'$')
    .remove(b'&')
    .remove(b'+')
    .remove(b'-')
    .remove(b'.')
    .remove(b'^')
    .remove(b'_')
    .remove(b'`')
    .remove(b'|')
    .remove(b'~');

pub fn transcode_gate() -> &'static crate::concurrency::ConcurrencyGate {
    static TRANSCODE_GATE: OnceLock<crate::concurrency::ConcurrencyGate> = OnceLock::new();
    TRANSCODE_GATE.get_or_init(|| crate::concurrency::ConcurrencyGate::new(MAX_CONCURRENT_TRANSCODES))
}

pub fn set_max_concurrent_transcodes(limit: usize) {
    transcode_gate().set_limit(limit.clamp(1, 8));
}

pub fn transcode_concurrency_stats() -> (usize, usize) {
    let gate = transcode_gate();
    (gate.active(), gate.limit())
}

struct TranscodeStream {
    inner: ReaderStream<ChildStdout>,
    _child: Child,
    _permit: crate::concurrency::ConcurrencyPermit,
}

impl Stream for TranscodeStream {
    type Item = Result<axum::body::Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.inner).poll_next(cx)
    }
}

pub fn safe_resolve_music_path(music_root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(rel_path);
    if candidate.is_absolute()
        || candidate.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Invalid music path".to_string());
    }
    let joined = music_root.join(candidate);
    if !joined.starts_with(music_root) {
        return Err("Invalid music path".to_string());
    }
    Ok(joined)
}

fn parse_byte_range(range_header: &str, total: u64) -> Option<Result<(u64, u64), ()>> {
    let spec = range_header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix_len: u64 = end_s.trim().parse().ok()?;
        if total == 0 || suffix_len == 0 {
            return Some(Err(()));
        }
        let start = total.saturating_sub(suffix_len);
        return Some(Ok((start, total - 1)));
    }
    let start: u64 = start_s.trim().parse().ok()?;
    let parsed_end = if end_s.trim().is_empty() {
        None
    } else {
        let end_val: u64 = end_s.trim().parse().ok()?;
        if end_val < start {
            return None;
        }
        Some(end_val)
    };
    if total == 0 || start >= total {
        return Some(Err(()));
    }
    let end = match parsed_end {
        Some(e) => e.min(total - 1),
        None => total - 1,
    };
    Some(Ok((start, end)))
}

fn if_range_allows_partial(headers: &HeaderMap, strong_etag: &str) -> bool {
    let Some(raw) = headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("W/") || trimmed.starts_with("w/") {
        return false;
    }
    trimmed == strong_etag.trim()
}

pub async fn serve_raw_audio_file(
    abs_path: &Path,
    content_type: &str,
    headers: &HeaderMap,
    download_filename: Option<&str>,
    etag: &str,
) -> Response {
    let meta = match tokio::fs::metadata(abs_path).await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "Audio file not found").into_response(),
    };
    if download_filename.is_none() && etag_matches_if_none_match(headers, etag) {
        return not_modified_response(etag, "private, max-age=3600");
    }
    let total = meta.len();

    let mut file = match tokio::fs::File::open(abs_path).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "Unable to open audio file").into_response(),
    };

    let range_hdr = if if_range_allows_partial(headers, etag) {
        headers.get(header::RANGE).and_then(|v| v.to_str().ok())
    } else {
        None
    };

    let (status, start, len) = if let Some(raw_range) = range_hdr {
        match parse_byte_range(raw_range, total) {
            Some(Ok((s, e))) => (StatusCode::PARTIAL_CONTENT, s, e - s + 1),
            Some(Err(())) => {
                let mut res = (StatusCode::RANGE_NOT_SATISFIABLE, "").into_response();
                if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{total}")) {
                    res.headers_mut().insert(header::CONTENT_RANGE, hv);
                }
                return res;
            }
            None => (StatusCode::OK, 0, total),
        }
    } else {
        (StatusCode::OK, 0, total)
    };

    if start > 0 && file.seek(SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Seek failed").into_response();
    }

    let reader = ReaderStream::with_capacity(file.take(len), 64 * 1024);
    let body = Body::from_stream(reader);
    let mut response = Response::new(body);
    *response.status_mut() = status;

    let res_headers = response.headers_mut();
    if let Ok(ct) = HeaderValue::from_str(content_type) {
        res_headers.insert(header::CONTENT_TYPE, ct);
    }
    res_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(cl) = HeaderValue::from_str(&len.to_string()) {
        res_headers.insert(header::CONTENT_LENGTH, cl);
    }
    if let Ok(et) = HeaderValue::from_str(etag) {
        res_headers.insert(header::ETAG, et);
    }
    res_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );

    if status == StatusCode::PARTIAL_CONTENT {
        let end = start + len - 1;
        if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
            res_headers.insert(header::CONTENT_RANGE, cr);
        }
    }

    if let Some(fname) = download_filename {
        res_headers.insert(header::CONTENT_DISPOSITION, build_content_disposition(fname));
    }

    response
}

fn build_content_disposition(filename: &str) -> HeaderValue {
    let ascii_fallback: String = filename
        .chars()
        .map(|c| {
            if !c.is_ascii() || c.is_control() || matches!(c, '"' | '\\' | '/') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let ascii_fallback = if ascii_fallback.trim().is_empty() {
        "download".to_string()
    } else {
        ascii_fallback
    };
    let utf8_encoded = utf8_percent_encode(filename, RFC5987_ATTR_CHAR);
    let value =
        format!(r#"attachment; filename="{ascii_fallback}"; filename*=UTF-8''{utf8_encoded}"#);
    HeaderValue::from_str(&value).unwrap_or_else(|_| HeaderValue::from_static("attachment"))
}

fn transcode_target_spec(
    requested_format: Option<&str>,
    source_suffix: &str,
    has_max_bitrate: bool,
) -> Option<(&'static str, &'static str, &'static str)> {
    let fmt = requested_format
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    match fmt.as_deref() {
        Some("raw") => None,
        Some("mp3") => Some(("libmp3lame", "mp3", "audio/mpeg")),
        Some("opus") => Some(("libopus", "opus", "audio/opus")),
        Some("aac") | Some("m4a") => Some(("aac", "adts", "audio/aac")),
        Some("ogg") => Some(("libvorbis", "ogg", "audio/ogg")),
        Some("flac") => Some(("flac", "flac", "audio/flac")),
        None => match source_suffix {
            "opus" => Some(("libopus", "opus", "audio/opus")),
            "flac" if !has_max_bitrate => Some(("flac", "flac", "audio/flac")),
            _ => Some(("libmp3lame", "mp3", "audio/mpeg")),
        },
        Some(_) => Some(("libmp3lame", "mp3", "audio/mpeg")),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn handle_stream_or_download(
    db: &Database,
    music_root: &Path,
    ffmpeg_bin: &str,
    song_id: &str,
    headers: &HeaderMap,
    format: Option<&str>,
    max_bitrate: Option<u32>,
    time_offset: Option<u32>,
    is_download: bool,
    resp_format: &ResponseFormat,
) -> Response {
    let Ok(Some(info)) = db.get_song_file_info(song_id) else {
        return subsonic_error(resp_format, 70, "Song not found");
    };
    let Ok(abs_path) = safe_resolve_music_path(music_root, &info.path) else {
        return subsonic_error(resp_format, 70, "Invalid song path");
    };
    let etag = format!("\"{}-{}\"", info.id, info.mtime_ms);

    let wants_transcode = !is_download
        && ((format.map(|f| !f.eq_ignore_ascii_case("raw")).unwrap_or(false))
            || max_bitrate.map(|b| b > 0).unwrap_or(false)
            || time_offset.map(|t| t > 0).unwrap_or(false));

    if !wants_transcode {
        let dl_name = if is_download {
            Some(format!("{} - {}.{}", info.artist, info.title, info.suffix))
        } else {
            None
        };
        return serve_raw_audio_file(
            &abs_path,
            &info.content_type,
            headers,
            dl_name.as_deref(),
            &etag,
        )
        .await;
    }

    let has_max_bitrate = max_bitrate.is_some_and(|b| b > 0);
    let Some((codec, muxer, mime)) =
        transcode_target_spec(format, &info.suffix, has_max_bitrate)
    else {
        return serve_raw_audio_file(&abs_path, &info.content_type, headers, None, &etag).await;
    };

    match tokio::fs::metadata(&abs_path).await {
        Ok(meta) if meta.is_file() => {}
        _ => return subsonic_error(resp_format, 70, "Song file not found on disk"),
    }

    let Ok(permit) = transcode_gate().acquire_owned().await else {
        return subsonic_error(resp_format, 0, "Transcode queue closed");
    };

    let mut cmd = Command::new(ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error");

    if let Some(offset_secs) = time_offset.filter(|&v| v > 0) {
        cmd.arg("-ss").arg(offset_secs.to_string());
    }

    cmd.arg("-i")
        .arg(&abs_path)
        .arg("-vn")
        .arg("-map_metadata")
        .arg("0")
        .arg("-c:a")
        .arg(codec);

    if let Some(kbps) = max_bitrate.filter(|&b| b > 0 && codec != "flac") {
        let clamped = kbps.clamp(32, 512);
        cmd.arg("-b:a").arg(format!("{clamped}k"));
    }

    cmd.arg("-f")
        .arg(muxer)
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return subsonic_error(resp_format, 0, format!("Transcode failed to start: {e}"));
        }
    };

    let Some(stdout) = child.stdout.take() else {
        return subsonic_error(resp_format, 0, "Transcode stdout unavailable");
    };

    let stream = TranscodeStream {
        inner: ReaderStream::with_capacity(stdout, 32 * 1024),
        _child: child,
        _permit: permit,
    };

    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = StatusCode::OK;
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache"),
    );
    response
}

fn bucket_cover_size(size: u32) -> u32 {
    match size {
        0..=64 => 64,
        65..=128 => 128,
        129..=256 => 256,
        257..=512 => 512,
        _ => 1024,
    }
}

async fn read_cover_cache(cache_path: &Path) -> Option<Vec<u8>> {
    let bytes = tokio::fs::read(cache_path).await.ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some(bytes)
}

async fn write_cover_cache_atomic(
    cache_dir: &Path,
    cache_path: &Path,
    cache_key: &str,
    bytes: &[u8],
) {
    if bytes.is_empty() || tokio::fs::create_dir_all(cache_dir).await.is_err() {
        return;
    }
    let tmp_name = format!(".tmp-{cache_key}-{}", uuid::Uuid::new_v4());
    let tmp_path = cache_dir.join(tmp_name);
    if tokio::fs::write(&tmp_path, bytes).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return;
    }
    if tokio::fs::rename(&tmp_path, cache_path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return;
    }
    let count = COVER_WRITE_COUNT.fetch_add(1, Ordering::Relaxed);
    if (count + 1).is_multiple_of(COVER_PRUNE_INTERVAL_WRITES)
        && COVER_PRUNE_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    {
        let dir_owned = cache_dir.to_path_buf();
        tokio::task::spawn_blocking(move || {
            let _guard = PruneFlagGuard;
            prune_cover_cache_to_limit(&dir_owned, MAX_COVER_CACHE_FILES);
        });
    }
}

pub(crate) fn etag_matches_if_none_match(headers: &HeaderMap, etag: &str) -> bool {
    let Some(raw) = headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let clean_target = etag.trim().trim_matches('"');
    if clean_target.is_empty() {
        return false;
    }
    for part in raw.split(',') {
        let token = part.trim();
        if token == "*" {
            return true;
        }
        let unweak = token
            .strip_prefix("W/")
            .or_else(|| token.strip_prefix("w/"))
            .unwrap_or(token)
            .trim();
        if unweak.trim_matches('"') == clean_target {
            return true;
        }
    }
    false
}

fn not_modified_response(etag: &str, cache_control: &'static str) -> Response {
    let mut response = StatusCode::NOT_MODIFIED.into_response();
    let h = response.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    let trimmed = etag.trim();
    let quoted = if trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed.to_string()
    } else {
        format!("\"{trimmed}\"")
    };
    if let Ok(et) = HeaderValue::from_str(&quoted) {
        h.insert(header::ETAG, et);
    }
    response
}

fn cache_control_for(short_cache: bool) -> &'static str {
    if short_cache {
        "private, max-age=300"
    } else {
        "public, max-age=604800"
    }
}

fn prune_cover_cache_to_limit(cache_dir: &Path, max_files: usize) {
    let Ok(read_dir) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut entries: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with(".tmp-") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        entries.push((path, mtime));
    }
    if entries.len() <= max_files {
        return;
    }
    entries.sort_by_key(|(_, mtime)| *mtime);
    let to_remove = entries.len() - max_files;
    for (path, _) in entries.into_iter().take(to_remove) {
        let _ = std::fs::remove_file(path);
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn handle_get_cover_art(
    db: &Database,
    artist_art: &ArtistArtService,
    music_root: &Path,
    data_dir: &Path,
    cover_id: &str,
    size: Option<u32>,
    headers: &HeaderMap,
    user_id: &str,
    is_admin: bool,
    resp_format: &ResponseFormat,
) -> Response {
    let clamped_size = size.filter(|&s| s > 0).map(bucket_cover_size);
    let cache_dir = data_dir.join("cache").join("covers");
    let size_suffix = clamped_size
        .map(|s| s.to_string())
        .unwrap_or_else(|| "orig".to_string());

    let trimmed = cover_id.trim();
    let clean_trimmed = trimmed.strip_prefix("mf-").unwrap_or(trimmed);
    if clean_trimmed.starts_with("ar-") {
        return serve_artist_cover_art(
            db,
            artist_art,
            music_root,
            &cache_dir,
            clean_trimmed,
            clamped_size,
            &size_suffix,
            headers,
            user_id,
            is_admin,
            resp_format,
        )
        .await;
    }

    let is_explicit_playlist = clean_trimmed.starts_with("pl-");
    if is_explicit_playlist {
        match db.resolve_playlist_cover_art_songs(trimmed, user_id, is_admin) {
            Ok(PlaylistCoverLookup::Found { songs, is_private }) => {
                return serve_playlist_cover_collage(
                    music_root,
                    &cache_dir,
                    &songs,
                    clamped_size,
                    &size_suffix,
                    headers,
                    is_private,
                    resp_format,
                )
                .await;
            }
            Ok(PlaylistCoverLookup::Forbidden) => {
                return subsonic_error(resp_format, 50, "Not authorized");
            }
            Ok(PlaylistCoverLookup::NotFound) | Err(_) => {}
        }
    }

    let (info, is_private_playlist) =
        match db.resolve_cover_art_song_id(cover_id, user_id, is_admin) {
            Ok(CoverArtSongLookup::Found {
                song,
                is_private_playlist,
            }) => (*song, is_private_playlist),
            Ok(CoverArtSongLookup::Forbidden) => {
                return subsonic_error(resp_format, 50, "Not authorized");
            }
            Ok(CoverArtSongLookup::NotFound) | Err(_) => {
                match db.resolve_playlist_cover_art_songs(trimmed, user_id, is_admin) {
                    Ok(PlaylistCoverLookup::Found { songs, is_private }) => {
                        return serve_playlist_cover_collage(
                            music_root,
                            &cache_dir,
                            &songs,
                            clamped_size,
                            &size_suffix,
                            headers,
                            is_private,
                            resp_format,
                        )
                        .await;
                    }
                    Ok(PlaylistCoverLookup::Forbidden) => {
                        return subsonic_error(resp_format, 50, "Not authorized");
                    }
                    Ok(PlaylistCoverLookup::NotFound) | Err(_) => {
                        return subsonic_error(resp_format, 70, "Cover art not found");
                    }
                }
            }
        };

    if !info.has_embedded_art && info.folder_art_path.is_none() {
        return subsonic_error(resp_format, 70, "Cover art not found");
    }

    let effective_mtime_ms = if !info.has_embedded_art {
        let folder_mtime = info
            .folder_art_path
            .as_deref()
            .and_then(|rel| safe_resolve_music_path(music_root, rel).ok())
            .and_then(|abs| std::fs::metadata(abs).ok())
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        info.mtime_ms.max(folder_mtime)
    } else {
        info.mtime_ms
    };

    let cache_key = format!("{}_{}_{}", info.id, effective_mtime_ms, size_suffix);
    let short_cache = is_private_playlist || clean_trimmed.starts_with("ar-");
    if etag_matches_if_none_match(headers, &cache_key) {
        return not_modified_response(&cache_key, cache_control_for(short_cache));
    }
    let cache_path = cache_dir.join(&cache_key);

    if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
        let mime = sniff_image_mime(&cached_bytes);
        return image_response(cached_bytes, mime, &cache_key, short_cache);
    }

    let root_owned = music_root.to_path_buf();
    let info_clone = info.clone();
    let extracted = tokio::task::spawn_blocking(move || extract_raw_cover_bytes(&root_owned, &info_clone))
        .await
        .ok()
        .flatten();

    let Some((raw_bytes, raw_mime)) = extracted else {
        return subsonic_error(resp_format, 70, "Cover art not found");
    };

    let (final_bytes, final_mime) =
        resize_and_cache_cover(&cache_dir, &cache_key, raw_bytes, raw_mime, clamped_size).await;

    image_response(final_bytes, final_mime, &cache_key, short_cache)
}

async fn resize_and_cache_cover(
    cache_dir: &Path,
    cache_key: &str,
    raw_bytes: Vec<u8>,
    raw_mime: &'static str,
    clamped_size: Option<u32>,
) -> (Vec<u8>, &'static str) {
    let cache_path = cache_dir.join(cache_key);
    let (final_bytes, final_mime) = if let Some(target_px) = clamped_size {
        let raw_clone = raw_bytes.clone();
        let resized = tokio::task::spawn_blocking(move || resize_cover_jpeg(&raw_clone, target_px))
            .await
            .ok()
            .flatten();
        match resized {
            Some(bytes) => (bytes, "image/jpeg"),
            None => (raw_bytes, raw_mime),
        }
    } else {
        (raw_bytes, raw_mime)
    };
    write_cover_cache_atomic(cache_dir, &cache_path, cache_key, &final_bytes).await;
    (final_bytes, final_mime)
}

#[allow(clippy::too_many_arguments)]
async fn serve_artist_cover_art(
    db: &Database,
    artist_art: &ArtistArtService,
    music_root: &Path,
    cache_dir: &Path,
    artist_id: &str,
    clamped_size: Option<u32>,
    size_suffix: &str,
    headers: &HeaderMap,
    user_id: &str,
    is_admin: bool,
    resp_format: &ResponseFormat,
) -> Response {
    let Ok(Some(artist)) = db.get_artist_art_info(artist_id) else {
        return subsonic_error(resp_format, 70, "Cover art not found");
    };

    // Priority 1: Local artist.{jpg,jpeg,png,webp} in artist directory
    if let Some(ref rel_path) = artist.artist_image_path {
        if let Ok(abs_path) = safe_resolve_music_path(music_root, rel_path) {
            if let Ok(meta) = tokio::fs::metadata(&abs_path).await {
                if meta.is_file() {
                    let mtime_ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    let cache_key = format!("arlocal_{artist_id}_{mtime_ms}_{size_suffix}");
                    if etag_matches_if_none_match(headers, &cache_key) {
                        return not_modified_response(&cache_key, cache_control_for(false));
                    }
                    let cache_path = cache_dir.join(&cache_key);
                    if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
                        let mime = sniff_image_mime(&cached_bytes);
                        return image_response(cached_bytes, mime, &cache_key, false);
                    }
                    if let Ok(raw_bytes) = tokio::fs::read(&abs_path).await {
                        if !raw_bytes.is_empty() {
                            let raw_mime = sniff_image_mime(&raw_bytes);
                            let (final_bytes, final_mime) = resize_and_cache_cover(
                                cache_dir,
                                &cache_key,
                                raw_bytes,
                                raw_mime,
                                clamped_size,
                            )
                            .await;
                            return image_response(final_bytes, final_mime, &cache_key, false);
                        }
                    }
                }
            }
        }
    }

    // Priority 2 & 3: Saved YouTube/Deezer portrait or on-demand Deezer fetch
    if let Some(mtime_ms) = artist_art.saved_artist_image_mtime_ms(&artist.id).await {
        let cache_key = format!("arimg_{artist_id}_{mtime_ms}_{size_suffix}");
        if etag_matches_if_none_match(headers, &cache_key) {
            return not_modified_response(&cache_key, cache_control_for(false));
        }
        let cache_path = cache_dir.join(&cache_key);
        if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
            let mime = sniff_image_mime(&cached_bytes);
            return image_response(cached_bytes, mime, &cache_key, false);
        }
    }
    if let Some((raw_bytes, mtime_ms)) = artist_art
        .get_or_fetch_artist_image(&artist.id, &artist.name, db)
        .await
    {
        let cache_key = format!("arimg_{artist_id}_{mtime_ms}_{size_suffix}");
        if etag_matches_if_none_match(headers, &cache_key) {
            return not_modified_response(&cache_key, cache_control_for(false));
        }
        let cache_path = cache_dir.join(&cache_key);
        if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
            let mime = sniff_image_mime(&cached_bytes);
            return image_response(cached_bytes, mime, &cache_key, false);
        }
        let raw_mime = sniff_image_mime(&raw_bytes);
        let (final_bytes, final_mime) =
            resize_and_cache_cover(cache_dir, &cache_key, raw_bytes, raw_mime, clamped_size).await;
        return image_response(final_bytes, final_mime, &cache_key, false);
    }

    // Priority 4: Fallback to artist's album/song cover art with short cache TTL
    let song_info = match db.resolve_cover_art_song_id(artist_id, user_id, is_admin) {
        Ok(CoverArtSongLookup::Found { song, .. }) => *song,
        _ => return subsonic_error(resp_format, 70, "Cover art not found"),
    };
    let cache_key = format!("arfb_{}_{}_{}", song_info.id, song_info.mtime_ms, size_suffix);
    if etag_matches_if_none_match(headers, &cache_key) {
        return not_modified_response(&cache_key, cache_control_for(true));
    }
    let cache_path = cache_dir.join(&cache_key);
    if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
        let mime = sniff_image_mime(&cached_bytes);
        return image_response(cached_bytes, mime, &cache_key, true);
    }

    let root_owned = music_root.to_path_buf();
    let info_clone = song_info.clone();
    let extracted = tokio::task::spawn_blocking(move || extract_raw_cover_bytes(&root_owned, &info_clone))
        .await
        .ok()
        .flatten();
    let Some((raw_bytes, raw_mime)) = extracted else {
        return subsonic_error(resp_format, 70, "Cover art not found");
    };
    let (final_bytes, final_mime) =
        resize_and_cache_cover(cache_dir, &cache_key, raw_bytes, raw_mime, clamped_size).await;
    image_response(final_bytes, final_mime, &cache_key, true)
}

#[allow(clippy::too_many_arguments)]
async fn serve_playlist_cover_collage(
    music_root: &Path,
    cache_dir: &Path,
    songs: &[SongFileInfo],
    clamped_size: Option<u32>,
    size_suffix: &str,
    headers: &HeaderMap,
    is_private_playlist: bool,
    resp_format: &ResponseFormat,
) -> Response {
    if songs.is_empty() {
        return subsonic_error(resp_format, 70, "Cover art not found");
    }

    let mut hasher = Sha256::new();
    for s in songs {
        hasher.update(s.id.as_bytes());
        hasher.update(b":");
        hasher.update(s.mtime_ms.to_string().as_bytes());
        hasher.update(b";");
    }
    let digest = hex::encode(hasher.finalize());
    let cache_key = format!("plcollage_{}_{}", &digest[..16], size_suffix);
    if etag_matches_if_none_match(headers, &cache_key) {
        return not_modified_response(&cache_key, cache_control_for(is_private_playlist));
    }
    let cache_path = cache_dir.join(&cache_key);

    if let Some(cached_bytes) = read_cover_cache(&cache_path).await {
        let mime = sniff_image_mime(&cached_bytes);
        return image_response(cached_bytes, mime, &cache_key, is_private_playlist);
    }

    let root_owned = music_root.to_path_buf();
    let songs_owned = songs.to_vec();
    let generated = tokio::task::spawn_blocking(move || {
        build_playlist_collage_bytes(&root_owned, &songs_owned, clamped_size)
    })
    .await
    .ok()
    .flatten();

    let Some((final_bytes, final_mime)) = generated else {
        return subsonic_error(resp_format, 70, "Cover art not found");
    };

    write_cover_cache_atomic(cache_dir, &cache_path, &cache_key, &final_bytes).await;

    image_response(final_bytes, final_mime, &cache_key, is_private_playlist)
}

fn build_playlist_collage_bytes(
    music_root: &Path,
    songs: &[SongFileInfo],
    clamped_size: Option<u32>,
) -> Option<(Vec<u8>, &'static str)> {
    let mut seen_hashes = HashSet::new();
    let mut distinct_raw: Vec<(Vec<u8>, &'static str)> = Vec::with_capacity(4);

    for info in songs {
        if let Some((bytes, mime)) = extract_raw_cover_bytes(music_root, info) {
            let hash = hex::encode(Sha256::digest(&bytes));
            if seen_hashes.insert(hash) {
                distinct_raw.push((bytes, mime));
                if distinct_raw.len() == 4 {
                    break;
                }
            }
        }
    }

    if distinct_raw.is_empty() {
        return None;
    }

    if distinct_raw.len() == 1 {
        let (raw_bytes, raw_mime) = distinct_raw.into_iter().next()?;
        return if let Some(target_px) = clamped_size {
            match resize_cover_jpeg(&raw_bytes, target_px) {
                Some(bytes) => Some((bytes, "image/jpeg")),
                None => Some((raw_bytes, raw_mime)),
            }
        } else {
            Some((raw_bytes, raw_mime))
        };
    }

    let mut decoded: Vec<DynamicImage> = Vec::with_capacity(distinct_raw.len());
    let mut valid_raw: Vec<(Vec<u8>, &'static str)> = Vec::with_capacity(distinct_raw.len());
    for (bytes, mime) in distinct_raw {
        if let Ok(img) = image::load_from_memory(&bytes) {
            decoded.push(img);
            valid_raw.push((bytes, mime));
        }
    }

    if decoded.is_empty() {
        return None;
    }
    if decoded.len() == 1 {
        let (raw_bytes, raw_mime) = valid_raw.into_iter().next()?;
        return if let Some(target_px) = clamped_size {
            match resize_cover_jpeg(&raw_bytes, target_px) {
                Some(bytes) => Some((bytes, "image/jpeg")),
                None => Some((raw_bytes, raw_mime)),
            }
        } else {
            Some((raw_bytes, raw_mime))
        };
    }

    let target_px = clamped_size.unwrap_or(600);
    let collage_bytes = compose_playlist_collage(&decoded, target_px)?;
    Some((collage_bytes, "image/jpeg"))
}

fn compose_playlist_collage(images: &[DynamicImage], target_px: u32) -> Option<Vec<u8>> {
    if images.is_empty() || target_px == 0 {
        return None;
    }

    if images.len() == 1 {
        let single = images[0]
            .resize_to_fill(target_px, target_px, FilterType::Triangle)
            .to_rgb8();
        let mut out = Cursor::new(Vec::new());
        single.write_to(&mut out, ImageFormat::Jpeg).ok()?;
        return Some(out.into_inner());
    }

    let indices: [usize; 4] = match images.len() {
        2 => [0, 1, 1, 0],
        3 => [0, 1, 2, 0],
        _ => [0, 1, 2, 3],
    };

    let left = target_px / 2;
    let right = target_px - left;
    let top = target_px / 2;
    let bottom = target_px - top;

    let placements: [(usize, u32, u32, u32, u32); 4] = [
        (indices[0], 0, 0, left, top),
        (indices[1], left, 0, right, top),
        (indices[2], 0, top, left, bottom),
        (indices[3], left, top, right, bottom),
    ];

    let mut canvas = RgbImage::new(target_px, target_px);
    for (img_idx, x, y, w, h) in placements {
        if w == 0 || h == 0 {
            continue;
        }
        let tile = images[img_idx]
            .resize_to_fill(w, h, FilterType::Triangle)
            .to_rgb8();
        overlay(&mut canvas, &tile, i64::from(x), i64::from(y));
    }

    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(canvas)
        .write_to(&mut out, ImageFormat::Jpeg)
        .ok()?;
    Some(out.into_inner())
}

fn extract_raw_cover_bytes(music_root: &Path, info: &SongFileInfo) -> Option<(Vec<u8>, &'static str)> {
    if info.has_embedded_art {
        if let Ok(abs_audio) = safe_resolve_music_path(music_root, &info.path) {
            if let Ok(tagged) = lofty::read_from_path(&abs_audio) {
                if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                    if let Some(pic) = tag.pictures().first() {
                        let bytes = pic.data().to_vec();
                        if !bytes.is_empty() {
                            let mime = sniff_image_mime(&bytes);
                            return Some((bytes, mime));
                        }
                    }
                }
            }
        }
    }

    if let Some(ref rel_art) = info.folder_art_path {
        if let Ok(abs_art) = safe_resolve_music_path(music_root, rel_art) {
            if let Ok(bytes) = std::fs::read(&abs_art) {
                if !bytes.is_empty() {
                    let mime = sniff_image_mime(&bytes);
                    return Some((bytes, mime));
                }
            }
        }
    }

    None
}

fn resize_cover_jpeg(raw: &[u8], target_px: u32) -> Option<Vec<u8>> {
    let img = image::load_from_memory(raw).ok()?;
    let resized = img
        .resize(target_px, target_px, FilterType::Triangle)
        .to_rgb8();
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(resized)
        .write_to(&mut out, ImageFormat::Jpeg)
        .ok()?;
    Some(out.into_inner())
}

fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

fn image_response(
    bytes: Vec<u8>,
    mime: &'static str,
    etag: &str,
    short_cache: bool,
) -> Response {
    let mut response = (StatusCode::OK, bytes).into_response();
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control_for(short_cache)),
    );
    if let Ok(et) = HeaderValue::from_str(&format!("\"{etag}\"")) {
        h.insert(header::ETAG, et);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_byte_ranges_properly() {
        assert_eq!(parse_byte_range("bytes=0-99", 1000), Some(Ok((0, 99))));
        assert_eq!(parse_byte_range("bytes=500-", 1000), Some(Ok((500, 999))));
        assert_eq!(parse_byte_range("bytes=-200", 1000), Some(Ok((800, 999))));
        assert_eq!(parse_byte_range("bytes=0-5000", 1000), Some(Ok((0, 999))));
        assert_eq!(parse_byte_range("bytes=1000-", 1000), Some(Err(())));
    }

    #[test]
    fn rejects_music_path_traversal_and_absolute_paths() {
        let root = PathBuf::from("/music");
        assert!(safe_resolve_music_path(&root, "../etc/passwd").is_err());
        assert!(safe_resolve_music_path(&root, "/etc/passwd").is_err());
        assert!(safe_resolve_music_path(&root, "Artist/Album/track.mp3").is_ok());
    }

    fn solid_dynamic_image(rgb: [u8; 3]) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_pixel(64, 64, image::Rgb(rgb)))
    }

    fn dominant_channel(pixel: image::Rgb<u8>) -> usize {
        if pixel[0] > 180 && pixel[1] < 80 && pixel[2] < 80 {
            0 // Red
        } else if pixel[1] > 180 && pixel[0] < 80 && pixel[2] < 80 {
            1 // Green
        } else if pixel[2] > 180 && pixel[0] < 80 && pixel[1] < 80 {
            2 // Blue
        } else if pixel[0] > 180 && pixel[1] > 180 && pixel[2] < 80 {
            3 // Yellow
        } else {
            99
        }
    }

    #[test]
    fn composes_playlist_collage_for_1_2_3_and_4_covers() {
        let imgs = [
            solid_dynamic_image([240, 20, 20]),
            solid_dynamic_image([20, 240, 20]),
            solid_dynamic_image([20, 20, 240]),
            solid_dynamic_image([240, 240, 20]),
        ];

        // 1 cover: full square
        let c1 = image::load_from_memory(&compose_playlist_collage(&imgs[..1], 100).unwrap())
            .unwrap()
            .to_rgb8();
        assert_eq!(c1.dimensions(), (100, 100));
        assert_eq!(dominant_channel(*c1.get_pixel(25, 25)), 0);
        assert_eq!(dominant_channel(*c1.get_pixel(75, 75)), 0);

        // 2 covers: alternating checkerboard [0, 1, 1, 0]
        let c2 = image::load_from_memory(&compose_playlist_collage(&imgs[..2], 100).unwrap())
            .unwrap()
            .to_rgb8();
        assert_eq!(c2.dimensions(), (100, 100));
        assert_eq!(dominant_channel(*c2.get_pixel(25, 25)), 0);
        assert_eq!(dominant_channel(*c2.get_pixel(75, 25)), 1);
        assert_eq!(dominant_channel(*c2.get_pixel(25, 75)), 1);
        assert_eq!(dominant_channel(*c2.get_pixel(75, 75)), 0);

        // 3 covers: diagonal alternating [0, 1, 2, 0]
        let c3 = image::load_from_memory(&compose_playlist_collage(&imgs[..3], 100).unwrap())
            .unwrap()
            .to_rgb8();
        assert_eq!(c3.dimensions(), (100, 100));
        assert_eq!(dominant_channel(*c3.get_pixel(25, 25)), 0);
        assert_eq!(dominant_channel(*c3.get_pixel(75, 25)), 1);
        assert_eq!(dominant_channel(*c3.get_pixel(25, 75)), 2);
        assert_eq!(dominant_channel(*c3.get_pixel(75, 75)), 0);

        // 4 covers: 2x2 grid [0, 1, 2, 3] (also verify odd target_px = 99)
        let c4 = image::load_from_memory(&compose_playlist_collage(&imgs[..4], 99).unwrap())
            .unwrap()
            .to_rgb8();
        assert_eq!(c4.dimensions(), (99, 99));
        assert_eq!(dominant_channel(*c4.get_pixel(20, 20)), 0);
        assert_eq!(dominant_channel(*c4.get_pixel(75, 20)), 1);
        assert_eq!(dominant_channel(*c4.get_pixel(20, 75)), 2);
        assert_eq!(dominant_channel(*c4.get_pixel(75, 75)), 3);
    }

    #[test]
    fn resizes_rgba_png_cover_art_to_valid_jpeg() {
        let mut rgba = image::RgbaImage::new(64, 64);
        for (x, y, px) in rgba.enumerate_pixels_mut() {
            *px = image::Rgba([(x * 4) as u8, (y * 4) as u8, 180, 128]);
        }
        let mut png_bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(rgba)
            .write_to(&mut png_bytes, ImageFormat::Png)
            .unwrap();

        let resized = resize_cover_jpeg(&png_bytes.into_inner(), 32)
            .expect("RGBA PNG cover art should resize to JPEG");
        let decoded = image::load_from_memory(&resized).expect("output should be valid JPEG");
        assert_eq!(decoded.width(), 32);
        assert_eq!(decoded.height(), 32);

        // Also verify LumaA8 PNG (grayscale + alpha) resizes cleanly to JPEG
        let mut lumaa = image::GrayAlphaImage::new(32, 32);
        for (x, y, px) in lumaa.enumerate_pixels_mut() {
            *px = image::LumaA([((x + y) * 4) as u8, 200]);
        }
        let mut lumaa_png = Cursor::new(Vec::new());
        DynamicImage::ImageLumaA8(lumaa)
            .write_to(&mut lumaa_png, ImageFormat::Png)
            .unwrap();
        let resized_lumaa = resize_cover_jpeg(&lumaa_png.into_inner(), 32)
            .expect("LumaA8 PNG cover art should resize to JPEG");
        assert!(image::load_from_memory(&resized_lumaa).is_ok());
    }

    #[test]
    fn ignores_multi_range_header_per_rfc_9110() {
        assert_eq!(parse_byte_range("bytes=0-10, 20-30", 100), None);
    }

    #[test]
    fn buckets_cover_size_to_fixed_tiers() {
        assert_eq!(bucket_cover_size(100), 128);
        assert_eq!(bucket_cover_size(32), 64);
        assert_eq!(bucket_cover_size(500), 512);
        assert_eq!(bucket_cover_size(3000), 1024);
    }

    #[test]
    fn builds_content_disposition_for_non_ascii_filename() {
        let hv = build_content_disposition("宇多田ヒカル - First Love.flac");
        let s = hv.to_str().expect("header value must be valid ASCII");
        assert!(s.contains("attachment; filename=\""), "got {s}");
        assert!(s.contains("filename*=UTF-8''"), "got {s}");
    }

    #[tokio::test]
    async fn skips_zero_byte_cache_writes_atomically_and_prunes_oldest() {
        let dir = std::env::temp_dir().join(format!("nd-cover-cache-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let key = "so-test_1_128";
        let path = dir.join(key);
        std::fs::write(&path, b"").unwrap();
        assert!(read_cover_cache(&path).await.is_none(), "0-byte cache must be ignored");

        write_cover_cache_atomic(&dir, &path, key, b"jpeg-bytes").await;
        assert_eq!(read_cover_cache(&path).await.as_deref(), Some(b"jpeg-bytes".as_slice()));

        // Ensure no .tmp- files remain
        let has_tmp = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(".tmp-"));
        assert!(!has_tmp, "temp files must be cleaned up after atomic rename");

        // Create 4 files with distinct mtimes and prune to max 2
        let base_time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        for i in 0..4u64 {
            let p = dir.join(format!("entry_{i}"));
            let f = std::fs::File::create(&p).unwrap();
            f.set_modified(base_time + std::time::Duration::from_secs(i * 10)).unwrap();
        }
        // Keep path's mtime newest so entry_0..entry_2 are oldest
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(base_time + std::time::Duration::from_secs(100))
            .unwrap();

        prune_cover_cache_to_limit(&dir, 2);
        let remaining: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.contains(&key.to_string()));
        assert!(remaining.contains(&"entry_3".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn matches_if_none_match_variants() {
        let mut h = HeaderMap::new();
        assert!(!etag_matches_if_none_match(&h, "so-1_100_128"));

        h.insert(header::IF_NONE_MATCH, HeaderValue::from_static("\"so-1_100_128\""));
        assert!(etag_matches_if_none_match(&h, "so-1_100_128"));
        assert!(etag_matches_if_none_match(&h, "\"so-1_100_128\""));
        assert!(!etag_matches_if_none_match(&h, "so-1_100_256"));

        h.insert(
            header::IF_NONE_MATCH,
            HeaderValue::from_static("W/\"other\", \"so-1_100_128\""),
        );
        assert!(etag_matches_if_none_match(&h, "so-1_100_128"));

        h.insert(header::IF_NONE_MATCH, HeaderValue::from_static("W/\"so-1_100_128\""));
        assert!(etag_matches_if_none_match(&h, "so-1_100_128"));

        h.insert(header::IF_NONE_MATCH, HeaderValue::from_static("*"));
        assert!(etag_matches_if_none_match(&h, "anything"));
    }

    #[test]
    fn transcode_target_spec_transcodes_flac_to_mp3_when_max_bitrate_set() {
        assert_eq!(
            transcode_target_spec(None, "flac", false),
            Some(("flac", "flac", "audio/flac"))
        );
        assert_eq!(
            transcode_target_spec(None, "flac", true),
            Some(("libmp3lame", "mp3", "audio/mpeg"))
        );
        assert_eq!(
            transcode_target_spec(Some("flac"), "flac", true),
            Some(("flac", "flac", "audio/flac"))
        );
    }

    #[test]
    fn parse_byte_range_and_if_range_validation() {
        assert_eq!(parse_byte_range("bytes=500-100", 1000), None);
        assert_eq!(parse_byte_range("bytes=garbage", 0), None);
        assert_eq!(parse_byte_range("bytes=0-10", 0), Some(Err(())));

        let mut h = HeaderMap::new();
        assert!(if_range_allows_partial(&h, "\"so-1-100\""));
        h.insert(header::IF_RANGE, HeaderValue::from_static("\"so-1-100\""));
        assert!(if_range_allows_partial(&h, "\"so-1-100\""));
        h.insert(header::IF_RANGE, HeaderValue::from_static("W/\"so-1-100\""));
        assert!(!if_range_allows_partial(&h, "\"so-1-100\""));
        h.insert(header::IF_RANGE, HeaderValue::from_static("\"so-1-200\""));
        assert!(!if_range_allows_partial(&h, "\"so-1-100\""));
    }
}
