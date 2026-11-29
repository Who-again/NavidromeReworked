use std::io::{Cursor, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::Stream;
use image::imageops::FilterType;
use image::ImageFormat;
use lofty::file::TaggedFileExt;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::process::{Child, ChildStdout, Command};
use tokio_util::io::ReaderStream;

use crate::db::{Database, SongFileInfo};
use crate::subsonic::response::{subsonic_error, ResponseFormat};

struct TranscodeStream {
    inner: ReaderStream<ChildStdout>,
    _child: Child,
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
    if spec.contains(',') || total == 0 {
        return Some(Err(()));
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix_len: u64 = end_s.trim().parse().ok()?;
        if suffix_len == 0 {
            return Some(Err(()));
        }
        let start = total.saturating_sub(suffix_len);
        return Some(Ok((start, total - 1)));
    }
    let start: u64 = start_s.trim().parse().ok()?;
    if start >= total {
        return Some(Err(()));
    }
    let end = if end_s.trim().is_empty() {
        total - 1
    } else {
        let parsed_end: u64 = end_s.trim().parse().ok()?;
        if parsed_end < start {
            return Some(Err(()));
        }
        parsed_end.min(total - 1)
    };
    Some(Ok((start, end)))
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
    let total = meta.len();

    let mut file = match tokio::fs::File::open(abs_path).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "Unable to open audio file").into_response(),
    };

    let range_hdr = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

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
        let sanitized = fname.replace('"', "'");
        if let Ok(cd) = HeaderValue::from_str(&format!(r#"attachment; filename="{sanitized}""#)) {
            res_headers.insert(header::CONTENT_DISPOSITION, cd);
        }
    }

    response
}

fn transcode_target_spec(
    requested_format: Option<&str>,
    source_suffix: &str,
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
            "flac" => Some(("flac", "flac", "audio/flac")),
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

    let Some((codec, muxer, mime)) = transcode_target_spec(format, &info.suffix) else {
        return serve_raw_audio_file(&abs_path, &info.content_type, headers, None, &etag).await;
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

pub async fn handle_get_cover_art(
    db: &Database,
    music_root: &Path,
    data_dir: &Path,
    cover_id: &str,
    size: Option<u32>,
    resp_format: &ResponseFormat,
) -> Response {
    let Ok(Some(info)) = db.resolve_cover_art_song_id(cover_id) else {
        return subsonic_error(resp_format, 70, "Cover art not found");
    };

    let clamped_size = size.filter(|&s| s > 0).map(|s| s.clamp(32, 2048));
    let cache_dir = data_dir.join("cache").join("covers");
    let size_suffix = clamped_size
        .map(|s| s.to_string())
        .unwrap_or_else(|| "orig".to_string());
    let cache_key = format!("{}_{}_{}", info.id, info.mtime_ms, size_suffix);
    let cache_path = cache_dir.join(&cache_key);

    if let Ok(cached_bytes) = tokio::fs::read(&cache_path).await {
        let mime = sniff_image_mime(&cached_bytes);
        return image_response(cached_bytes, mime, &cache_key);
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

    if tokio::fs::create_dir_all(&cache_dir).await.is_ok() {
        let _ = tokio::fs::write(&cache_path, &final_bytes).await;
    }

    image_response(final_bytes, final_mime, &cache_key)
}

fn extract_raw_cover_bytes(music_root: &Path, info: &SongFileInfo) -> Option<(Vec<u8>, &'static str)> {
    if info.has_embedded_art {
        if let Ok(abs_audio) = safe_resolve_music_path(music_root, &info.path) {
            if let Ok(tagged) = lofty::read_from_path(&abs_audio) {
                if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                    if let Some(pic) = tag.pictures().first() {
                        let bytes = pic.data().to_vec();
                        let mime = sniff_image_mime(&bytes);
                        return Some((bytes, mime));
                    }
                }
            }
        }
    }

    if let Some(ref rel_art) = info.folder_art_path {
        if let Ok(abs_art) = safe_resolve_music_path(music_root, rel_art) {
            if let Ok(bytes) = std::fs::read(&abs_art) {
                let mime = sniff_image_mime(&bytes);
                return Some((bytes, mime));
            }
        }
    }

    None
}

fn resize_cover_jpeg(raw: &[u8], target_px: u32) -> Option<Vec<u8>> {
    let img = image::load_from_memory(raw).ok()?;
    let resized = img.resize(target_px, target_px, FilterType::Triangle);
    let mut out = Cursor::new(Vec::new());
    resized.write_to(&mut out, ImageFormat::Jpeg).ok()?;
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

fn image_response(bytes: Vec<u8>, mime: &'static str, etag: &str) -> Response {
    let mut response = (StatusCode::OK, bytes).into_response();
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800"),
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
}
