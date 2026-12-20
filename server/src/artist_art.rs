use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::Regex;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};
use url::Url;
use uuid::Uuid;

use crate::db::Database;
use crate::metadata::clean_uploader_name;
use crate::ytdlp::validate_safe_remote_url;

const MAX_ARTIST_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const NEGATIVE_CACHE_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const MAX_CONCURRENT_ARTIST_FETCHES: usize = 4;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CapturedChannelMeta {
    pub channel_url: Option<String>,
    pub uploader_url: Option<String>,
    pub channel: Option<String>,
    pub uploader: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelAvatarDecision {
    CaptureYouTube(String),
    PreferDeezerThenYouTube(String),
    Skip,
}

pub fn validate_safe_artist_id(artist_id: &str) -> bool {
    let trimmed = artist_id.trim();
    trimmed.starts_with("ar-")
        && (4..=80).contains(&trimmed.len())
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn is_eligible_for_artist_avatar(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "various artists"
            | "unknown artist"
            | "release"
            | "soundtrack"
            | "original soundtrack"
            | "ost"
            | "va"
            | "v.a."
    )
}

pub fn is_generic_topic_channel(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "release - topic"
            | "various artists - topic"
            | "unknown artist - topic"
            | "release"
            | "various artists"
            | "unknown artist"
    )
}

pub fn is_topic_channel_name(raw: &str) -> bool {
    static TOPIC_END_RE: OnceLock<Regex> = OnceLock::new();
    let re = TOPIC_END_RE.get_or_init(|| Regex::new(r"(?i)-\s*topic$").unwrap());
    re.is_match(raw.trim())
}

pub fn normalize_artist_match_key(raw: &str) -> String {
    let cleaned = clean_uploader_name(Some(raw));
    if cleaned.eq_ignore_ascii_case("Unknown Artist") {
        return String::new();
    }
    let mut out = String::with_capacity(cleaned.len());
    let mut prev_space = true;
    for ch in cleaned.chars().flat_map(char::to_lowercase) {
        if ch.is_alphanumeric() {
            out.push(ch);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn is_valid_youtube_channel_url(raw_url: &str, allow_any_host_for_test: bool) -> bool {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    if !allow_any_host_for_test {
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        let is_yt = matches!(
            host.as_str(),
            "youtube.com" | "www.youtube.com" | "music.youtube.com" | "m.youtube.com"
        );
        if !is_yt {
            return false;
        }
    }
    let path = parsed.path();
    path.starts_with("/channel/")
        || path.starts_with("/@")
        || path.starts_with("/c/")
        || path.starts_with("/user/")
}

pub fn decide_youtube_channel_capture(
    track_artist: &str,
    meta: &CapturedChannelMeta,
) -> ChannelAvatarDecision {
    decide_youtube_channel_capture_with_opts(track_artist, meta, false)
}

fn decide_youtube_channel_capture_with_opts(
    track_artist: &str,
    meta: &CapturedChannelMeta,
    allow_any_host_for_test: bool,
) -> ChannelAvatarDecision {
    if !is_eligible_for_artist_avatar(track_artist) {
        return ChannelAvatarDecision::Skip;
    }

    let channel_url = [meta.channel_url.as_deref(), meta.uploader_url.as_deref()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|u| !u.is_empty() && is_valid_youtube_channel_url(u, allow_any_host_for_test));

    let Some(valid_url) = channel_url else {
        return ChannelAvatarDecision::Skip;
    };

    let artist_key = normalize_artist_match_key(track_artist);
    if artist_key.is_empty() {
        return ChannelAvatarDecision::Skip;
    }

    for candidate in [meta.channel.as_deref(), meta.uploader.as_deref()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if is_generic_topic_channel(candidate) {
            continue;
        }
        if normalize_artist_match_key(candidate) == artist_key {
            if is_topic_channel_name(candidate) {
                return ChannelAvatarDecision::PreferDeezerThenYouTube(valid_url.to_string());
            }
            return ChannelAvatarDecision::CaptureYouTube(valid_url.to_string());
        }
    }

    ChannelAvatarDecision::Skip
}

fn is_allowed_yt_avatar_url(raw_url: &str, allow_any_http_for_test: bool) -> bool {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    if allow_any_http_for_test {
        return true;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    host == "yt3.googleusercontent.com" || host == "yt3.ggpht.com"
}

fn unescape_basic_html_entities(raw: &str) -> String {
    raw.replace("&amp;", "&").trim().to_string()
}

pub fn extract_youtube_avatar_url_from_html(html: &str) -> Option<String> {
    extract_youtube_avatar_url_from_html_with_opts(html, false)
}

fn extract_youtube_avatar_url_from_html_with_opts(
    html: &str,
    allow_any_http_for_test: bool,
) -> Option<String> {
    static OG_PROP_FIRST_RE: OnceLock<Regex> = OnceLock::new();
    static OG_CONTENT_FIRST_RE: OnceLock<Regex> = OnceLock::new();
    static IMAGE_SRC_RE: OnceLock<Regex> = OnceLock::new();

    let og1 = OG_PROP_FIRST_RE.get_or_init(|| {
        Regex::new(r#"(?is)<meta[^>]*\bproperty\s*=\s*["']og:image["'][^>]*\bcontent\s*=\s*["']([^"']+)["']"#).unwrap()
    });
    let og2 = OG_CONTENT_FIRST_RE.get_or_init(|| {
        Regex::new(r#"(?is)<meta[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bproperty\s*=\s*["']og:image["']"#).unwrap()
    });
    let link_re = IMAGE_SRC_RE.get_or_init(|| {
        Regex::new(r#"(?is)<link[^>]*\brel\s*=\s*["']image_src["'][^>]*\bhref\s*=\s*["']([^"']+)["']"#).unwrap()
    });

    for re in [og1, og2, link_re] {
        for caps in re.captures_iter(html) {
            if let Some(m) = caps.get(1) {
                let candidate = unescape_basic_html_entities(m.as_str());
                if is_allowed_yt_avatar_url(&candidate, allow_any_http_for_test) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

#[derive(Debug, Deserialize)]
struct YtdlpChannelThumb {
    id: Option<String>,
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct YtdlpChannelJson {
    thumbnails: Option<Vec<YtdlpChannelThumb>>,
}

pub fn extract_youtube_avatar_url_from_ytdlp_json(json_str: &str) -> Option<String> {
    extract_youtube_avatar_url_from_ytdlp_json_with_opts(json_str, false)
}

fn extract_youtube_avatar_url_from_ytdlp_json_with_opts(
    json_str: &str,
    allow_any_http_for_test: bool,
) -> Option<String> {
    let parsed: YtdlpChannelJson = serde_json::from_str(json_str.trim()).ok()?;
    let thumbs = parsed.thumbnails?;
    if let Some(uncropped) = thumbs.iter().find(|t| {
        t.id.as_deref() == Some("avatar_uncropped")
            && t.url
                .as_deref()
                .is_some_and(|u| is_allowed_yt_avatar_url(u, allow_any_http_for_test))
    }) {
        return uncropped.url.clone();
    }
    thumbs
        .iter()
        .rev()
        .filter_map(|t| t.url.as_deref())
        .find(|u| is_allowed_yt_avatar_url(u, allow_any_http_for_test))
        .map(str::to_string)
}

#[derive(Debug, Deserialize)]
struct DeezerSearchResponse {
    data: Option<Vec<DeezerArtistItem>>,
    error: Option<serde_json::Value>,
}

#[derive(Debug)]
enum FetchImageOutcome {
    Found(Vec<u8>),
    NotFound,
    TransientError,
}

#[derive(Debug, Deserialize)]
struct DeezerArtistItem {
    name: Option<String>,
    picture_xl: Option<String>,
    picture_big: Option<String>,
    picture_medium: Option<String>,
    picture: Option<String>,
    nb_fan: Option<u64>,
}

fn is_valid_deezer_picture_url(url: &str) -> bool {
    let trimmed = url.trim();
    !trimmed.is_empty()
        && (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        && !trimmed.contains("/images/artist//")
}

pub fn pick_best_deezer_artist_image(artist_name: &str, json_body: &str) -> Option<String> {
    let target_key = normalize_artist_match_key(artist_name);
    if target_key.is_empty() {
        return None;
    }
    let parsed: DeezerSearchResponse = serde_json::from_str(json_body).ok()?;
    let mut candidates: Vec<(u64, String)> = Vec::new();

    for item in parsed.data.unwrap_or_default() {
        let Some(ref name) = item.name else {
            continue;
        };
        if normalize_artist_match_key(name) != target_key {
            continue;
        }
        let best_url = [
            item.picture_xl.as_deref(),
            item.picture_big.as_deref(),
            item.picture_medium.as_deref(),
            item.picture.as_deref(),
        ]
        .into_iter()
        .flatten()
        .find(|u| is_valid_deezer_picture_url(u));

        if let Some(url) = best_url {
            candidates.push((item.nb_fan.unwrap_or(0), url.trim().to_string()));
        }
    }

    candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
    candidates.into_iter().next().map(|(_, u)| u)
}

fn validate_image_bytes(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_ARTIST_IMAGE_BYTES {
        return false;
    }
    let Ok(img) = image::load_from_memory(bytes) else {
        return false;
    };
    img.width() >= 32 && img.height() >= 32
}

async fn write_file_atomic(dir: &Path, dest: &Path, artist_id: &str, bytes: &[u8]) -> Result<(), String> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| format!("Failed to create artist art dir: {e}"))?;
    let tmp_path = dir.join(format!(".tmp-{artist_id}-{}", Uuid::new_v4()));
    if let Err(e) = tokio::fs::write(&tmp_path, bytes).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(format!("Failed to write temp artist art: {e}"));
    }
    if let Err(e) = tokio::fs::rename(&tmp_path, dest).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(format!("Failed to commit artist art: {e}"));
    }
    Ok(())
}

fn mtime_ms_from_meta(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistCacheStats {
    pub portraits: u64,
    pub misses: u64,
    pub total_bytes: u64,
}

#[derive(Clone)]
pub struct ArtistArtService {
    artists_dir: PathBuf,
    ytdlp_bin: String,
    external_lookup_enabled: Arc<AtomicBool>,
    deezer_base_url: String,
    allow_private_urls_for_test: bool,
    http: reqwest::Client,
    fetch_semaphore: Arc<Semaphore>,
    artist_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl ArtistArtService {
    pub fn new(data_dir: PathBuf, ytdlp_bin: String, external_lookup_enabled: bool) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(10))
            .redirect(Policy::none())
            .user_agent("Mozilla/5.0 (compatible; NavidromeReworked/1.0)")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            artists_dir: data_dir.join("artists"),
            ytdlp_bin,
            external_lookup_enabled: Arc::new(AtomicBool::new(external_lookup_enabled)),
            deezer_base_url: "https://api.deezer.com".to_string(),
            allow_private_urls_for_test: false,
            http,
            fetch_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_ARTIST_FETCHES)),
            artist_locks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_test_endpoints(mut self, deezer_base_url: String, allow_private_urls: bool) -> Self {
        self.deezer_base_url = deezer_base_url.trim_end_matches('/').to_string();
        self.allow_private_urls_for_test = allow_private_urls;
        self
    }

    pub fn is_external_lookup_enabled(&self) -> bool {
        self.external_lookup_enabled.load(Ordering::Relaxed)
    }

    pub fn set_external_lookup_enabled(&self, enabled: bool) {
        self.external_lookup_enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn cache_stats(&self) -> ArtistCacheStats {
        let mut stats = ArtistCacheStats {
            portraits: 0,
            misses: 0,
            total_bytes: 0,
        };
        let Ok(read_dir) = std::fs::read_dir(&self.artists_dir) else {
            return stats;
        };
        for entry in read_dir.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with(".tmp-") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            if name_str.ends_with(".img") {
                stats.portraits += 1;
                stats.total_bytes = stats.total_bytes.saturating_add(meta.len());
            } else if name_str.ends_with(".miss") {
                stats.misses += 1;
                stats.total_bytes = stats.total_bytes.saturating_add(meta.len());
            }
        }
        stats
    }

    pub fn clear_negative_cache(&self) -> Result<u64, String> {
        if !self.artists_dir.exists() {
            return Ok(0);
        }
        let read_dir = std::fs::read_dir(&self.artists_dir)
            .map_err(|e| format!("Failed to read artist cache directory: {e}"))?;
        let mut removed = 0u64;
        for entry in read_dir.flatten() {
            let name = entry.file_name();
            if !name.to_string_lossy().ends_with(".miss") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to remove artist miss marker: {e}")),
            }
        }
        Ok(removed)
    }

    pub fn purge_all_cache(&self) -> Result<u64, String> {
        if !self.artists_dir.exists() {
            return Ok(0);
        }
        let read_dir = std::fs::read_dir(&self.artists_dir)
            .map_err(|e| format!("Failed to read artist cache directory: {e}"))?;
        let mut removed = 0u64;
        for entry in read_dir.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if !name_str.ends_with(".img") && !name_str.ends_with(".miss") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to remove artist cache file: {e}")),
            }
        }
        Ok(removed)
    }

    fn image_path(&self, artist_id: &str) -> Option<PathBuf> {
        if !validate_safe_artist_id(artist_id) {
            return None;
        }
        Some(self.artists_dir.join(format!("{artist_id}.img")))
    }

    fn miss_path(&self, artist_id: &str) -> Option<PathBuf> {
        if !validate_safe_artist_id(artist_id) {
            return None;
        }
        Some(self.artists_dir.join(format!("{artist_id}.miss")))
    }

    pub fn is_negatively_cached(&self, artist_id: &str) -> bool {
        let (Some(img_path), Some(miss_path)) = (self.image_path(artist_id), self.miss_path(artist_id)) else {
            return false;
        };
        if img_path.exists() {
            return false;
        }
        let Ok(meta) = std::fs::metadata(&miss_path) else {
            return false;
        };
        let Ok(modified) = meta.modified() else {
            return false;
        };
        let Ok(age) = SystemTime::now().duration_since(modified) else {
            return true;
        };
        age < Duration::from_secs(NEGATIVE_CACHE_TTL_SECS)
    }

    pub async fn saved_artist_image_mtime_ms(&self, artist_id: &str) -> Option<i64> {
        let img_path = self.image_path(artist_id)?;
        let meta = tokio::fs::metadata(&img_path).await.ok()?;
        if !meta.is_file() || meta.len() == 0 {
            return None;
        }
        Some(mtime_ms_from_meta(&meta))
    }

    pub async fn read_saved_artist_image(&self, artist_id: &str) -> Option<(Vec<u8>, i64)> {
        let img_path = self.image_path(artist_id)?;
        let meta = tokio::fs::metadata(&img_path).await.ok()?;
        if !meta.is_file() {
            return None;
        }
        let bytes = tokio::fs::read(&img_path).await.ok()?;
        if bytes.is_empty() {
            return None;
        }
        Some((bytes, mtime_ms_from_meta(&meta)))
    }

    async fn get_artist_lock(&self, artist_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.artist_locks.lock().await;
        if let Some(lock) = guard.get(artist_id) {
            return lock.clone();
        }
        if guard.len() > 2048 {
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        let lock = Arc::new(Mutex::new(()));
        guard.insert(artist_id.to_string(), lock.clone());
        lock
    }

    async fn validate_url_if_needed(&self, raw_url: &str) -> Option<String> {
        if self.allow_private_urls_for_test {
            let parsed = Url::parse(raw_url.trim()).ok()?;
            if parsed.scheme() == "http" || parsed.scheme() == "https" {
                return Some(parsed.to_string());
            }
            return None;
        }
        validate_safe_remote_url(raw_url).await.ok()
    }

    async fn get_following_validated_redirects(
        &self,
        raw_url: &str,
        extra_headers: &[(&str, &str)],
        max_redirects: usize,
    ) -> Result<reqwest::Response, ()> {
        let mut current = self.validate_url_if_needed(raw_url).await.ok_or(())?;
        for _ in 0..=max_redirects {
            let mut req = self.http.get(&current);
            for (k, v) in extra_headers {
                req = req.header(*k, *v);
            }
            let resp = req.send().await.map_err(|_| ())?;
            if resp.status().is_redirection() {
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or(())?;
                let base = Url::parse(&current).map_err(|_| ())?;
                let next_url = base.join(loc).map_err(|_| ())?;
                current = self.validate_url_if_needed(next_url.as_str()).await.ok_or(())?;
                continue;
            }
            return Ok(resp);
        }
        Err(())
    }

    async fn download_and_validate_image(&self, raw_url: &str) -> FetchImageOutcome {
        let Ok(mut resp) = self.get_following_validated_redirects(raw_url, &[], 3).await else {
            return FetchImageOutcome::TransientError;
        };
        if resp.status() == reqwest::StatusCode::NOT_FOUND
            || resp.status() == reqwest::StatusCode::GONE
        {
            return FetchImageOutcome::NotFound;
        }
        if !resp.status().is_success() {
            return FetchImageOutcome::TransientError;
        }
        if let Some(len) = resp.content_length() {
            if len as usize > MAX_ARTIST_IMAGE_BYTES {
                return FetchImageOutcome::NotFound;
            }
        }

        let mut buf = Vec::new();
        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if buf.len().saturating_add(chunk.len()) > MAX_ARTIST_IMAGE_BYTES {
                        return FetchImageOutcome::NotFound;
                    }
                    buf.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(_) => return FetchImageOutcome::TransientError,
            }
        }

        let check_buf = buf.clone();
        let Ok(valid) = tokio::task::spawn_blocking(move || validate_image_bytes(&check_buf)).await
        else {
            return FetchImageOutcome::TransientError;
        };
        if valid {
            FetchImageOutcome::Found(buf)
        } else {
            FetchImageOutcome::NotFound
        }
    }

    async fn save_artist_image(&self, artist_id: &str, bytes: &[u8], db: &Database) -> Option<i64> {
        let img_path = self.image_path(artist_id)?;
        let miss_path = self.miss_path(artist_id)?;
        write_file_atomic(&self.artists_dir, &img_path, artist_id, bytes)
            .await
            .ok()?;
        let _ = tokio::fs::remove_file(&miss_path).await;
        let _ = db.set_artist_cached_art(artist_id, true);
        let meta = tokio::fs::metadata(&img_path).await.ok()?;
        Some(mtime_ms_from_meta(&meta))
    }

    async fn write_miss_marker(&self, artist_id: &str) {
        if let Some(miss_path) = self.miss_path(artist_id) {
            let _ = write_file_atomic(&self.artists_dir, &miss_path, artist_id, b"0").await;
        }
    }

    async fn fetch_deezer_bytes(&self, artist_name: &str) -> FetchImageOutcome {
        let Ok(mut url) = Url::parse(&format!("{}/search/artist", self.deezer_base_url)) else {
            return FetchImageOutcome::TransientError;
        };
        url.query_pairs_mut()
            .append_pair("q", artist_name.trim())
            .append_pair("limit", "5");
        let Ok(resp) = self
            .get_following_validated_redirects(url.as_str(), &[], 3)
            .await
        else {
            return FetchImageOutcome::TransientError;
        };
        if !resp.status().is_success() {
            return FetchImageOutcome::TransientError;
        }
        let Ok(body) = resp.text().await else {
            return FetchImageOutcome::TransientError;
        };
        let Ok(parsed) = serde_json::from_str::<DeezerSearchResponse>(&body) else {
            return FetchImageOutcome::TransientError;
        };
        if parsed.error.is_some() || parsed.data.is_none() {
            return FetchImageOutcome::TransientError;
        }
        let Some(img_url) = pick_best_deezer_artist_image(artist_name, &body) else {
            return FetchImageOutcome::NotFound;
        };
        self.download_and_validate_image(&img_url).await
    }

    async fn fetch_youtube_channel_bytes(&self, channel_url: &str) -> Option<Vec<u8>> {
        let safe_url = self.validate_url_if_needed(channel_url).await?;
        let allow_any_http = self.allow_private_urls_for_test;

        let avatar_url = if let Ok(resp) = self
            .get_following_validated_redirects(
                &safe_url,
                &[
                    ("Accept-Language", "en-US,en;q=0.9"),
                    ("Cookie", "SOCS=CAI"),
                ],
                3,
            )
            .await
        {
            if resp.status().is_success() {
                let html = resp.text().await.unwrap_or_default();
                extract_youtube_avatar_url_from_html_with_opts(&html, allow_any_http)
            } else {
                None
            }
        } else {
            None
        };

        let resolved_avatar = match avatar_url {
            Some(u) => Some(u),
            None => self.fetch_yt_channel_avatar_via_ytdlp(&safe_url).await,
        }?;

        match self.download_and_validate_image(&resolved_avatar).await {
            FetchImageOutcome::Found(bytes) => Some(bytes),
            FetchImageOutcome::NotFound | FetchImageOutcome::TransientError => None,
        }
    }

    async fn fetch_yt_channel_avatar_via_ytdlp(&self, safe_channel_url: &str) -> Option<String> {
        let mut cmd = Command::new(&self.ytdlp_bin);
        cmd.kill_on_drop(true)
            .args([
                "--playlist-items",
                "0",
                "--dump-single-json",
                "--no-warnings",
                "--skip-download",
                safe_channel_url,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = cmd.spawn().ok()?;
        let output = tokio::time::timeout(Duration::from_secs(15), child.wait_with_output())
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        extract_youtube_avatar_url_from_ytdlp_json_with_opts(
            &stdout,
            self.allow_private_urls_for_test,
        )
    }

    pub async fn get_or_fetch_artist_image(
        &self,
        artist_id: &str,
        artist_name: &str,
        db: &Database,
    ) -> Option<(Vec<u8>, i64)> {
        if !validate_safe_artist_id(artist_id) {
            return None;
        }
        if let Some(existing) = self.read_saved_artist_image(artist_id).await {
            return Some(existing);
        }
        if !self.is_external_lookup_enabled()
            || !is_eligible_for_artist_avatar(artist_name)
            || self.is_negatively_cached(artist_id)
        {
            return None;
        }

        let lock = self.get_artist_lock(artist_id).await;
        let _guard = lock.lock().await;

        if let Some(existing) = self.read_saved_artist_image(artist_id).await {
            return Some(existing);
        }
        if self.is_negatively_cached(artist_id) {
            return None;
        }

        let _permit = self.fetch_semaphore.acquire().await.ok()?;
        match self.fetch_deezer_bytes(artist_name).await {
            FetchImageOutcome::Found(bytes) => {
                let mtime_ms = self.save_artist_image(artist_id, &bytes, db).await?;
                Some((bytes, mtime_ms))
            }
            FetchImageOutcome::NotFound => {
                self.write_miss_marker(artist_id).await;
                None
            }
            FetchImageOutcome::TransientError => None,
        }
    }

    pub async fn capture_from_youtube_import(
        &self,
        artist_id: &str,
        artist_name: &str,
        meta: &CapturedChannelMeta,
        db: &Database,
    ) {
        if !validate_safe_artist_id(artist_id) || !self.is_external_lookup_enabled() {
            return;
        }
        if self.read_saved_artist_image(artist_id).await.is_some() {
            return;
        }

        let decision = decide_youtube_channel_capture_with_opts(
            artist_name,
            meta,
            self.allow_private_urls_for_test,
        );
        let (prefer_deezer, channel_url) = match decision {
            ChannelAvatarDecision::Skip => return,
            ChannelAvatarDecision::CaptureYouTube(url) => (false, url),
            ChannelAvatarDecision::PreferDeezerThenYouTube(url) => (true, url),
        };

        let lock = self.get_artist_lock(artist_id).await;
        let _guard = lock.lock().await;
        if self.read_saved_artist_image(artist_id).await.is_some() {
            return;
        }
        let Ok(_permit) = self.fetch_semaphore.acquire().await else {
            return;
        };

        let fetched = if prefer_deezer {
            match self.fetch_deezer_bytes(artist_name).await {
                FetchImageOutcome::Found(b) => Some(b),
                FetchImageOutcome::NotFound | FetchImageOutcome::TransientError => {
                    self.fetch_youtube_channel_bytes(&channel_url).await
                }
            }
        } else {
            self.fetch_youtube_channel_bytes(&channel_url).await
        };

        if let Some(bytes) = fetched {
            let _ = self.save_artist_image(artist_id, &bytes, db).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use axum::extract::Query;
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    use axum::routing::get;
    use axum::Router;
    use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
    use tokio::net::TcpListener;

    fn make_solid_png_bytes(r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut img = RgbImage::new(48, 48);
        for px in img.pixels_mut() {
            *px = Rgb([r, g, b]);
        }
        let mut out = Cursor::new(Vec::new());
        DynamicImage::ImageRgb8(img)
            .write_to(&mut out, ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn eligibility_rejects_generic_and_accepts_real_artists() {
        for bad in [
            "",
            "   ",
            "Various Artists",
            "various artists",
            "Unknown Artist",
            "Release",
            "Soundtrack",
            "Original Soundtrack",
            "OST",
            "VA",
            "V.A.",
        ] {
            assert!(!is_eligible_for_artist_avatar(bad), "expected ineligible: {bad}");
        }
        for good in ["Djo Music", "Мураками", "vxnm.", "Hans Zimmer", "Linkin Park"] {
            assert!(is_eligible_for_artist_avatar(good), "expected eligible: {good}");
        }
    }

    #[test]
    fn youtube_channel_capture_decision_handles_official_topic_and_reuploaders() {
        let meta = |url: &str, ch: Option<&str>, up: Option<&str>| CapturedChannelMeta {
            channel_url: Some(url.to_string()),
            uploader_url: None,
            channel: ch.map(str::to_string),
            uploader: up.map(str::to_string),
        };

        // Matching official / VEVO / indie channels -> CaptureYouTube
        assert_eq!(
            decide_youtube_channel_capture(
                "Linkin Park",
                &meta("https://www.youtube.com/@LinkinPark", Some("Linkin Park Official"), None)
            ),
            ChannelAvatarDecision::CaptureYouTube("https://www.youtube.com/@LinkinPark".to_string())
        );
        assert_eq!(
            decide_youtube_channel_capture(
                "Radiohead",
                &meta("https://www.youtube.com/channel/UC123", None, Some("RadioheadVEVO"))
            ),
            ChannelAvatarDecision::CaptureYouTube("https://www.youtube.com/channel/UC123".to_string())
        );

        // Specific Topic channel -> PreferDeezerThenYouTube
        assert_eq!(
            decide_youtube_channel_capture(
                "Hans Zimmer",
                &meta("https://www.youtube.com/channel/UCz1", Some("Hans Zimmer - Topic"), None)
            ),
            ChannelAvatarDecision::PreferDeezerThenYouTube(
                "https://www.youtube.com/channel/UCz1".to_string()
            )
        );

        // Generic Topic channels -> Skip
        assert_eq!(
            decide_youtube_channel_capture(
                "Hans Zimmer",
                &meta("https://www.youtube.com/channel/UCrel", Some("Release - Topic"), None)
            ),
            ChannelAvatarDecision::Skip
        );
        assert_eq!(
            decide_youtube_channel_capture(
                "Hans Zimmer",
                &meta(
                    "https://www.youtube.com/channel/UCva",
                    Some("Various Artists - Topic"),
                    None
                )
            ),
            ChannelAvatarDecision::Skip
        );

        // Re-uploader channel -> Skip
        assert_eq!(
            decide_youtube_channel_capture(
                "Hans Zimmer",
                &meta("https://www.youtube.com/@EpicSoundtracks", Some("Epic Soundtracks"), None)
            ),
            ChannelAvatarDecision::Skip
        );

        // Non-YouTube or non-channel URL -> Skip
        assert_eq!(
            decide_youtube_channel_capture(
                "Linkin Park",
                &meta("https://example.com/@LinkinPark", Some("Linkin Park"), None)
            ),
            ChannelAvatarDecision::Skip
        );
        assert_eq!(
            decide_youtube_channel_capture(
                "Linkin Park",
                &meta("https://www.youtube.com/watch?v=123", Some("Linkin Park"), None)
            ),
            ChannelAvatarDecision::Skip
        );
    }

    #[test]
    fn extracts_youtube_avatar_urls_and_rejects_video_thumbnails() {
        let html_valid = r#"<html><head>
            <meta property="og:image" content="https://yt3.googleusercontent.com/abc123=s900-c-k-c0x00ffffff-no-rj&amp;foo=1">
        </head></html>"#;
        assert_eq!(
            extract_youtube_avatar_url_from_html(html_valid).as_deref(),
            Some("https://yt3.googleusercontent.com/abc123=s900-c-k-c0x00ffffff-no-rj&foo=1")
        );

        let html_reversed = r#"<meta content="https://yt3.ggpht.com/xyz=s900" property="og:image">"#;
        assert_eq!(
            extract_youtube_avatar_url_from_html(html_reversed).as_deref(),
            Some("https://yt3.ggpht.com/xyz=s900")
        );

        let html_bad = r#"<meta property="og:image" content="https://i.ytimg.com/vi/abc/hqdefault.jpg">"#;
        assert_eq!(extract_youtube_avatar_url_from_html(html_bad), None);

        let ytdlp_json = r#"{
            "thumbnails": [
                {"id": "0", "url": "https://i.ytimg.com/vi/123/default.jpg"},
                {"id": "avatar_uncropped", "url": "https://yt3.googleusercontent.com/uncropped=s0"}
            ]
        }"#;
        assert_eq!(
            extract_youtube_avatar_url_from_ytdlp_json(ytdlp_json).as_deref(),
            Some("https://yt3.googleusercontent.com/uncropped=s0")
        );
    }

    #[test]
    fn picks_best_deezer_artist_image() {
        let body = r#"{
            "data": [
                {
                    "name": "Linkin Park Tribute",
                    "picture_xl": "https://cdn-images.dzcdn.net/images/artist/tribute/1000x1000.jpg",
                    "nb_fan": 99999999
                },
                {
                    "name": "Linkin Park",
                    "picture_xl": "https://e-cdns-images.dzcdn.net/images/artist//1000x1000.jpg",
                    "nb_fan": 500
                },
                {
                    "name": "Linkin Park",
                    "picture_xl": "https://e-cdns-images.dzcdn.net/images/artist/real1/1000x1000.jpg",
                    "nb_fan": 12000000
                },
                {
                    "name": "Linkin Park",
                    "picture_xl": "https://e-cdns-images.dzcdn.net/images/artist/small1/1000x1000.jpg",
                    "nb_fan": 100
                }
            ]
        }"#;
        assert_eq!(
            pick_best_deezer_artist_image("Linkin Park", body).as_deref(),
            Some("https://e-cdns-images.dzcdn.net/images/artist/real1/1000x1000.jpg")
        );
        assert_eq!(pick_best_deezer_artist_image("Nonexistent Artist", body), None);
    }

    #[tokio::test]
    async fn artist_art_service_fetches_caches_and_negative_caches_with_mock_http() {
        let tmp = std::env::temp_dir().join(format!("nd-artist-art-svc-{}", Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let artist_id = "ar-0011223344556677".to_string();
        let miss_id = "ar-9988776655443322".to_string();
        {
            let conn = rusqlite::Connection::open(tmp.join("library.db")).unwrap();
            conn.execute(
                "INSERT INTO artists (id, name, sort_name, cover_art_id, created_at, updated_at)
                 VALUES (?1, 'Mock Artist', 'mock artist', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                rusqlite::params![artist_id],
            )
            .unwrap();
        }

        let deezer_hits = Arc::new(AtomicUsize::new(0));
        let deezer_hits_srv = deezer_hits.clone();
        let avatar_png = Arc::new(make_solid_png_bytes(10, 200, 30));
        let yt_png = Arc::new(make_solid_png_bytes(220, 40, 40));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let base_for_handler = base_url.clone();
        let avatar_for_handler = avatar_png.clone();
        let yt_for_handler = yt_png.clone();
        let base_for_yt = base_url.clone();

        let router = Router::new()
            .route(
                "/search/artist",
                get(move |Query(params): Query<HashMap<String, String>>| {
                    let hits = deezer_hits_srv.clone();
                    let base = base_for_handler.clone();
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        let q = params.get("q").cloned().unwrap_or_default();
                        if q == "Mock Artist" {
                            axum::Json(serde_json::json!({
                                "data": [{
                                    "name": "Mock Artist",
                                    "picture_xl": format!("{base}/dz-avatar.png"),
                                    "nb_fan": 5000
                                }]
                            }))
                            .into_response()
                        } else {
                            axum::Json(serde_json::json!({ "data": [] })).into_response()
                        }
                    }
                }),
            )
            .route(
                "/dz-avatar.png",
                get(move || {
                    let bytes = (*avatar_for_handler).clone();
                    async move { (StatusCode::OK, bytes) }
                }),
            )
            .route(
                "/@ytartist",
                get(move || {
                    let base = base_for_yt.clone();
                    async move {
                        (
                            StatusCode::OK,
                            format!(
                                r#"<html><meta property="og:image" content="{base}/yt-avatar.png"></html>"#
                            ),
                        )
                    }
                }),
            )
            .route(
                "/yt-avatar.png",
                get(move || {
                    let bytes = (*yt_for_handler).clone();
                    async move { (StatusCode::OK, bytes) }
                }),
            );

        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let svc = ArtistArtService::new(tmp.clone(), "yt-dlp".to_string(), true)
            .with_test_endpoints(base_url.clone(), true);

        // 1. Deezer fetch saves .img, updates DB cached_artist_art, and serves locally on 2nd call
        let first = svc
            .get_or_fetch_artist_image(&artist_id, "Mock Artist", &db)
            .await
            .expect("expected deezer image");
        assert_eq!(first.0, *avatar_png);
        assert_eq!(deezer_hits.load(Ordering::SeqCst), 1);
        assert!(tmp.join("artists").join(format!("{artist_id}.img")).exists());
        let artist_dto = db.get_artist("u", &artist_id).unwrap().unwrap();
        assert_eq!(artist_dto.cover_art.as_deref(), Some(artist_id.as_str()));

        let second = svc
            .get_or_fetch_artist_image(&artist_id, "Mock Artist", &db)
            .await
            .expect("expected cached image");
        assert_eq!(second.0, *avatar_png);
        assert_eq!(deezer_hits.load(Ordering::SeqCst), 1, "must not hit Deezer twice");

        // 2. Deezer miss writes .miss marker and suppresses repeat lookups
        assert!(svc.get_or_fetch_artist_image(&miss_id, "Ghost Artist", &db).await.is_none());
        assert_eq!(deezer_hits.load(Ordering::SeqCst), 2);
        assert!(svc.is_negatively_cached(&miss_id));
        assert!(svc.get_or_fetch_artist_image(&miss_id, "Ghost Artist", &db).await.is_none());
        assert_eq!(deezer_hits.load(Ordering::SeqCst), 2, "must not re-query during negative cache TTL");

        // 3. YouTube channel capture saves .img and clears .miss marker
        let yt_meta = CapturedChannelMeta {
            channel_url: Some(format!("{base_url}/@ytartist")),
            uploader_url: None,
            channel: Some("YT Artist".to_string()),
            uploader: None,
        };
        svc.capture_from_youtube_import(&miss_id, "YT Artist", &yt_meta, &db)
            .await;
        let yt_saved = svc
            .read_saved_artist_image(&miss_id)
            .await
            .expect("expected yt avatar saved");
        assert_eq!(yt_saved.0, *yt_png);
        assert!(!tmp.join("artists").join(format!("{miss_id}.miss")).exists());

        srv.abort();
        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
