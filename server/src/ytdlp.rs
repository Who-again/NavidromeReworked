use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::ItemKey;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, oneshot, Mutex, RwLock, Semaphore};
use url::{Host, Url};
use uuid::Uuid;

use crate::artist_art::{ArtistArtService, CapturedChannelMeta};
use crate::db::{deterministic_id, now_iso};
use crate::metadata::{
    build_ytdlp_args_with_nonce, classify_youtube_url, clean_playlist_album_title,
    clean_uploader_name, clean_youtube_metadata_with_opts, is_specific_topic_channel,
    resolve_output_directory, sanitize_path_segment, YouTubeUrlInfo, YtdlpMetadataOverrides,
    YtdlpPresetOptions,
};
use crate::plugins::{EventBus, ServerEvent};
use crate::scanner::LibraryScanner;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum InspectMode {
    #[default]
    Auto,
    Single,
    Playlist,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCandidate {
    pub id: String,
    pub url: String,
    pub raw_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploader: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    pub artist: String,
    pub album_artist: String,
    pub album: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_number: Option<u32>,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    pub is_playlist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playlist_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_artist: Option<String>,
    pub mode: &'static str,
    pub has_playlist: bool,
    pub is_auto_mix: bool,
    pub is_album_playlist: bool,
    pub items: Vec<SearchCandidate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Downloading,
    Processing,
    Completed,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    #[serde(skip)]
    pub owner_id: String,
    pub url: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_artist: Option<String>,
    pub album: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_number: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_subfolder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    pub options: YtdlpPresetOptions,
    pub status: JobStatus,
    pub stage: String,
    pub percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpSystemStatus {
    pub ytdlp_available: bool,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
    pub music_library_path: String,
    pub music_library_writable: bool,
    pub internal_navidrome_url: Option<String>,
}

#[derive(Debug, Clone)]
pub enum JobEvent {
    Job(Box<DownloadJob>),
    Snapshot(Vec<DownloadJob>),
}

#[derive(Debug, Deserialize)]
struct RawThumbnail {
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawYtdlpItem {
    id: Option<String>,
    ie_key: Option<String>,
    extractor_key: Option<String>,
    extractor: Option<String>,
    url: Option<String>,
    webpage_url: Option<String>,
    title: Option<String>,
    uploader: Option<String>,
    channel: Option<String>,
    artist: Option<String>,
    album_artist: Option<String>,
    album: Option<String>,
    track: Option<String>,
    duration: Option<f64>,
    thumbnail: Option<String>,
    thumbnails: Option<Vec<RawThumbnail>>,
    playlist_title: Option<String>,
    playlist_uploader: Option<String>,
    playlist_channel: Option<String>,
    playlist_index: Option<u32>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_forbidden_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 0 // 0.0.0.0/8 (this network / unspecified)
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64) // 100.64.0.0/10 CGNAT
        || (o[0] == 192 && o[1] == 0 && o[2] == 2) // 192.0.2.0/24 TEST-NET-1
        || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15 benchmarking
        || (o[0] == 198 && o[1] == 51 && o[2] == 100) // 198.51.100.0/24 TEST-NET-2
        || (o[0] == 203 && o[1] == 0 && o[2] == 113) // 203.0.113.0/24 TEST-NET-3
        || o[0] >= 240 // 240.0.0.0/4 reserved & broadcast
        || ip.is_multicast()
        || ip.is_broadcast()
}

fn is_forbidden_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_forbidden_ipv4(v4);
    }
    let seg = ip.segments();
    if seg[0..6] == [0, 0, 0, 0, 0, 0] {
        // Unspecified (::), loopback (::1), and deprecated IPv4-compatible (::a.b.c.d)
        let v4 = Ipv4Addr::new(
            (seg[6] >> 8) as u8,
            seg[6] as u8,
            (seg[7] >> 8) as u8,
            seg[7] as u8,
        );
        return ip.is_loopback() || ip.is_unspecified() || is_forbidden_ipv4(v4);
    }
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6] == [0, 0, 0, 0] {
        // NAT64 well-known prefix 64:ff9b::/96
        return true;
    }
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2] == 0x0001 {
        // RFC 8215 local-use NAT64 64:ff9b:1::/48
        return true;
    }
    if seg[0..4] == [0, 0, 0, 0] && seg[4] == 0xffff && seg[5] == 0 {
        // RFC 2765 IPv4-translated ::ffff:0:0/96
        return true;
    }
    if seg[0] == 0x0100 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 {
        // RFC 6666 discard-only 100::/64
        return true;
    }
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (seg[0] & 0xfe00) == 0xfc00 // fc00::/7 ULA
        || (seg[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
        || (seg[0] & 0xffc0) == 0xfec0 // fec0::/10 deprecated site-local
        || (seg[0] == 0x2001 && seg[1] == 0x0db8) // 2001:db8::/32 documentation
}

pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ipv4(v4),
        IpAddr::V6(v6) => is_forbidden_ipv6(v6),
    }
}

pub fn assert_safe_remote_url(raw_url: &str) -> Result<String, String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|_| "Invalid URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http:// and https:// URLs are allowed".to_string());
    }
    match parsed.host() {
        None => return Err("URL must include a valid host".to_string()),
        Some(Host::Ipv4(ip)) => {
            if is_forbidden_ipv4(ip) {
                return Err("Access to private or loopback IP addresses is not allowed".to_string());
            }
        }
        Some(Host::Ipv6(ip)) => {
            if is_forbidden_ipv6(ip) {
                return Err("Access to private or loopback IPv6 addresses is not allowed".to_string());
            }
        }
        Some(Host::Domain(domain)) => {
            let clean = domain.trim_end_matches('.').to_ascii_lowercase();
            if clean.is_empty()
                || !clean.contains('.')
                || clean == "localhost"
                || clean.ends_with(".localhost")
                || clean.ends_with(".local")
                || clean.ends_with(".internal")
            {
                return Err("Access to local or internal hosts is not allowed".to_string());
            }
        }
    }
    Ok(parsed.to_string())
}

pub async fn validate_safe_remote_url_with_resolver<F, Fut>(
    raw_url: &str,
    resolver: F,
) -> Result<String, String>
where
    F: FnOnce(String, u16) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<IpAddr>, String>>,
{
    let safe = assert_safe_remote_url(raw_url)?;
    let parsed = Url::parse(&safe).map_err(|_| "Invalid URL".to_string())?;
    if let Some(Host::Domain(domain)) = parsed.host() {
        let clean = domain.trim_end_matches('.').to_string();
        let port = parsed.port_or_known_default().unwrap_or(443);
        let addrs = resolver(clean, port).await?;
        if addrs.is_empty() {
            return Err("Unable to resolve URL host".to_string());
        }
        for ip in addrs {
            if is_forbidden_ip(ip) {
                return Err("URL resolves to a restricted network address".to_string());
            }
        }
    }
    Ok(safe)
}

pub async fn validate_safe_remote_url(raw_url: &str) -> Result<String, String> {
    validate_safe_remote_url_with_resolver(raw_url, |host, port| async move {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host.as_str(), port)),
        )
        .await
        .map_err(|_| "DNS lookup timed out for URL host".to_string())?
        .map_err(|_| "Unable to resolve URL host".to_string())?;
        Ok(lookup.map(|addr| addr.ip()).collect())
    })
    .await
}

#[cfg(unix)]
extern "C" {
    #[link_name = "kill"]
    fn libc_kill(pid: i32, sig: i32) -> i32;
}

async fn kill_process_tree(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        if let Ok(pgid) = i32::try_from(pid) {
            if pgid > 0 {
                // SAFETY: `kill(-pgid, SIGKILL)` sends SIGKILL to the child's own process group
                // created with `process_group(0)`.
                unsafe {
                    libc_kill(-pgid, 9);
                }
            }
        }
    }
    #[cfg(windows)]
    if let Some(pid) = pid {
        let _ = build_hidden_command("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
    }
    #[cfg(not(any(unix, windows)))]
    let _ = pid;
}

fn build_hidden_command(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

const MAX_COLLECT_STDOUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_COLLECT_STDERR_BYTES: usize = 1024 * 1024;
const MAX_STREAM_LINE_BYTES: usize = 64 * 1024;
const MAX_STDERR_LINES: usize = 50;
const MAX_JOB_DURATION_SECS: u64 = 30 * 60;
const MAX_ACTIVE_JOBS_PER_USER: usize = 200;
const MAX_ACTIVE_JOBS_GLOBAL: usize = 500;

async fn read_bounded<R: AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), std::io::Error> {
    let mut out = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut exceeded = false;
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let remaining = max_bytes.saturating_sub(out.len());
        if remaining > 0 {
            let take = remaining.min(n);
            out.extend_from_slice(&chunk[..take]);
        }
        if out.len() >= max_bytes && n > remaining {
            exceeded = true;
            break;
        }
    }
    Ok((out, exceeded))
}

async fn run_command_collect(
    bin: &str,
    args: &[&str],
    timeout_dur: Duration,
) -> Result<(i32, String, String), String> {
    let mut cmd = build_hidden_command(bin);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.as_std_mut().process_group(0);
    }
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {bin}: {e}"))?;
    let child_pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let run_fut = async {
        let out_fut = async {
            match stdout_pipe {
                Some(p) => read_bounded(p, MAX_COLLECT_STDOUT_BYTES).await,
                None => Ok((Vec::new(), false)),
            }
        };
        let err_fut = async {
            match stderr_pipe {
                Some(p) => read_bounded(p, MAX_COLLECT_STDERR_BYTES).await,
                None => Ok((Vec::new(), false)),
            }
        };
        let (out_res, err_res) = tokio::join!(out_fut, err_fut);
        let (stdout_bytes, stdout_exceeded) =
            out_res.map_err(|e| format!("{bin} stdout read error: {e}"))?;
        let (stderr_bytes, _) = err_res.map_err(|e| format!("{bin} stderr read error: {e}"))?;
        if stdout_exceeded {
            kill_process_tree(child_pid).await;
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(format!("{bin} output exceeded maximum size limit"));
        }
        let status = child
            .wait()
            .await
            .map_err(|e| format!("{bin} execution error: {e}"))?;
        let code = status.code().unwrap_or(1);
        Ok((
            code,
            String::from_utf8_lossy(&stdout_bytes).into_owned(),
            String::from_utf8_lossy(&stderr_bytes).into_owned(),
        ))
    };

    match tokio::time::timeout(timeout_dur, run_fut).await {
        Ok(res) => res,
        Err(_) => {
            kill_process_tree(child_pid).await;
            let _ = child.start_kill();
            let _ = child.wait().await;
            Err(format!("{bin} timed out after {}s", timeout_dur.as_secs()))
        }
    }
}

pub async fn check_system_status_with(
    ytdlp_bin: &str,
    ffmpeg_bin: &str,
    library_path: &Path,
    internal_navidrome_url: Option<String>,
) -> YtdlpSystemStatus {
    let ytdlp_version = match run_command_collect(ytdlp_bin, &["--version"], Duration::from_secs(5)).await {
        Ok((0, stdout, _)) => {
            let v = stdout.trim().to_string();
            if v.is_empty() { None } else { Some(v) }
        }
        _ => None,
    };

    let ffmpeg_version = match run_command_collect(ffmpeg_bin, &["-version"], Duration::from_secs(5)).await {
        Ok((0, stdout, _)) => stdout
            .lines()
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| Some("installed".to_string())),
        _ => None,
    };

    let music_library_writable = async {
        tokio::fs::create_dir_all(library_path).await.ok()?;
        let probe = library_path.join(format!(".nd-probe-{}", now_ms()));
        tokio::fs::write(&probe, b"").await.ok()?;
        let _ = tokio::fs::remove_file(&probe).await;
        Some(true)
    }
    .await
    .unwrap_or(false);

    YtdlpSystemStatus {
        ytdlp_available: ytdlp_version.is_some(),
        ytdlp_version,
        ffmpeg_available: ffmpeg_version.is_some(),
        ffmpeg_version,
        music_library_path: library_path.to_string_lossy().into_owned(),
        music_library_writable,
        internal_navidrome_url,
    }
}

pub fn parse_download_archive(contents: &str) -> HashSet<(String, String)> {
    let mut entries = HashSet::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        if let (Some(extractor), Some(id)) = (parts.next(), parts.next()) {
            entries.insert((extractor.to_ascii_lowercase(), id.to_string()));
        }
    }
    entries
}

pub fn load_download_archive(archive_path: &Path) -> HashSet<(String, String)> {
    let Ok(contents) = std::fs::read_to_string(archive_path) else {
        return HashSet::new();
    };
    parse_download_archive(&contents)
}

pub async fn load_download_archive_async(archive_path: &Path) -> HashSet<(String, String)> {
    let Ok(contents) = tokio::fs::read_to_string(archive_path).await else {
        return HashSet::new();
    };
    parse_download_archive(&contents)
}

pub fn resolve_archive_entry_key(
    ie_key: Option<&str>,
    extractor_key: Option<&str>,
    extractor: Option<&str>,
    id: Option<&str>,
    resolved_url: &str,
) -> Option<(String, String)> {
    let clean_id = id?.trim();
    if clean_id.is_empty() {
        return None;
    }

    for candidate in [ie_key, extractor_key, extractor].into_iter().flatten() {
        let lower = candidate.trim().to_ascii_lowercase();
        if !lower.is_empty() && lower != "youtubetab" && lower != "youtube:tab" {
            return Some((lower, clean_id.to_string()));
        }
    }

    if classify_youtube_url(resolved_url).is_youtube {
        return Some(("youtube".to_string(), clean_id.to_string()));
    }

    None
}

pub fn is_archive_skip_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with("[download]") && trimmed.contains("has already been recorded in the archive")
}

fn non_empty_str(opt: Option<&str>) -> Option<&str> {
    opt.map(str::trim).filter(|s| !s.is_empty())
}

fn map_raw_item(
    item: RawYtdlpItem,
    fallback_url: Option<&str>,
    fallback_album: Option<&str>,
    archive: &HashSet<(String, String)>,
) -> SearchCandidate {
    let explicit_artist = non_empty_str(item.artist.as_deref());
    let raw_uploader = non_empty_str(item.uploader.as_deref());
    let raw_channel = non_empty_str(item.channel.as_deref());
    let allow_dash_split = explicit_artist.is_none() && !is_specific_topic_channel(raw_uploader);

    let raw_title = non_empty_str(item.track.as_deref())
        .or_else(|| non_empty_str(item.title.as_deref()))
        .unwrap_or("Untitled")
        .to_string();
    let uploader = explicit_artist
        .or(raw_uploader)
        .or(raw_channel)
        .map(str::to_string);

    let album_hint = non_empty_str(item.album.as_deref()).or(fallback_album);
    let cleaned =
        clean_youtube_metadata_with_opts(&raw_title, uploader.as_deref(), album_hint, allow_dash_split);
    let explicit_album_artist = item
        .album_artist
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| clean_uploader_name(Some(s)))
        .filter(|s| !s.eq_ignore_ascii_case("Unknown Artist"));
    let album_artist = explicit_album_artist.unwrap_or_else(|| cleaned.artist.clone());

    let resolved_url = item
        .webpage_url
        .filter(|s| !s.is_empty())
        .or_else(|| item.url.filter(|s| s.starts_with("http")))
        .or_else(|| item.id.as_ref().map(|id| format!("https://www.youtube.com/watch?v={id}")))
        .or_else(|| fallback_url.map(str::to_string))
        .unwrap_or_default();

    let thumbnail = item.thumbnail.or_else(|| {
        item.thumbnails
            .and_then(|mut list| list.pop())
            .and_then(|t| t.url)
    });

    let already_imported = resolve_archive_entry_key(
        item.ie_key.as_deref(),
        item.extractor_key.as_deref(),
        item.extractor.as_deref(),
        item.id.as_deref(),
        &resolved_url,
    )
    .is_some_and(|key| archive.contains(&key));

    SearchCandidate {
        id: item.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        url: resolved_url,
        raw_title,
        uploader,
        duration: item.duration,
        thumbnail,
        artist: cleaned.artist,
        album_artist,
        album: cleaned.album,
        title: cleaned.title,
        track_number: item.playlist_index.filter(|&idx| idx > 0),
        already_imported,
    }
}

fn artist_matches_or_leads(track_artist: &str, candidate: &str) -> bool {
    if track_artist.eq_ignore_ascii_case(candidate) {
        return true;
    }
    let track_lower = track_artist.trim().to_ascii_lowercase();
    let cand_lower = candidate.trim().to_ascii_lowercase();
    let Some(rest) = track_lower.strip_prefix(&cand_lower) else {
        return false;
    };
    const COLLAB_DELIMITERS: &[&str] = &[
        " & ",
        ", ",
        " feat.",
        " feat ",
        " ft.",
        " ft ",
        " featuring ",
        " x ",
        " × ",
        " / ",
        " with ",
        " (",
    ];
    COLLAB_DELIMITERS.iter().any(|delim| rest.starts_with(delim))
}

pub fn derive_playlist_album_artist(
    items: &[SearchCandidate],
    playlist_uploader: Option<&str>,
) -> String {
    let non_unknown: Vec<&str> = items
        .iter()
        .map(|item| item.artist.trim())
        .filter(|artist| !artist.is_empty() && !artist.eq_ignore_ascii_case("Unknown Artist"))
        .collect();

    if non_unknown.is_empty() {
        let cleaned = clean_uploader_name(playlist_uploader);
        if !cleaned.is_empty()
            && !cleaned.eq_ignore_ascii_case("Unknown Artist")
            && !cleaned.eq_ignore_ascii_case("Release")
        {
            return cleaned;
        }
        return "Various Artists".to_string();
    }

    let first = non_unknown[0];
    if non_unknown
        .iter()
        .all(|artist| artist.eq_ignore_ascii_case(first))
    {
        return first.to_string();
    }

    let mut seen = HashSet::new();
    let mut best: Option<(&str, (usize, usize))> = None;

    for &candidate in &non_unknown {
        let key = candidate.to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let mut covered_count = 0usize;
        let mut exact_count = 0usize;
        for &track_artist in &non_unknown {
            if track_artist.eq_ignore_ascii_case(candidate) {
                covered_count += 1;
                exact_count += 1;
            } else if artist_matches_or_leads(track_artist, candidate) {
                covered_count += 1;
            }
        }
        let score = (covered_count, exact_count);
        if best.map(|(_, b_score)| score > b_score).unwrap_or(true) {
            best = Some((candidate, score));
        }
    }

    if let Some((winner, (covered_count, _))) = best {
        if covered_count * 2 > non_unknown.len() {
            return winner.to_string();
        }
    }

    "Various Artists".to_string()
}

fn build_inspect_result(
    parsed_items: Vec<RawYtdlpItem>,
    safe_url: &str,
    effective_mode: &'static str,
    info: &YouTubeUrlInfo,
    archive: &HashSet<(String, String)>,
) -> InspectResult {
    let playlist_title = if effective_mode == "playlist" {
        parsed_items
            .iter()
            .find_map(|i| i.playlist_title.clone().filter(|s| !s.trim().is_empty()))
    } else {
        None
    };
    let playlist_uploader = if effective_mode == "playlist" {
        parsed_items.iter().find_map(|i| {
            i.playlist_uploader
                .clone()
                .or_else(|| i.playlist_channel.clone())
                .filter(|s| !s.trim().is_empty())
        })
    } else {
        None
    };
    let fallback_album = if effective_mode == "playlist" {
        clean_playlist_album_title(playlist_title.as_deref())
    } else {
        None
    };

    let mut items: Vec<SearchCandidate> = parsed_items
        .into_iter()
        .map(|raw| map_raw_item(raw, Some(safe_url), fallback_album.as_deref(), archive))
        .collect();

    let album_artist = if effective_mode == "playlist" && items.len() > 1 {
        let all_same_album = items
            .first()
            .map(|first| {
                let target = first.album.trim();
                !target.is_empty()
                    && items
                        .iter()
                        .all(|item| item.album.trim().eq_ignore_ascii_case(target))
            })
            .unwrap_or(false);
        let has_shared_album = fallback_album.is_some() || all_same_album;
        if has_shared_album {
            let unified = derive_playlist_album_artist(&items, playlist_uploader.as_deref());
            for item in &mut items {
                item.album_artist = unified.clone();
            }
            Some(unified)
        } else {
            None
        }
    } else {
        None
    };

    InspectResult {
        is_playlist: effective_mode == "playlist" && (items.len() > 1 || playlist_title.is_some()),
        playlist_title,
        album_artist,
        mode: effective_mode,
        has_playlist: info.has_playlist,
        is_auto_mix: info.is_auto_mix,
        is_album_playlist: info.is_album_playlist,
        items,
    }
}

pub async fn search_youtube(
    ytdlp_bin: &str,
    query: &str,
    limit: usize,
    archive_path: Option<&Path>,
) -> Result<Vec<SearchCandidate>, String> {
    let sanitized = query.trim();
    if sanitized.is_empty() {
        return Ok(Vec::new());
    }

    let clamped = limit.clamp(1, 20);
    let search_arg = format!("ytsearch{clamped}:{sanitized}");
    let args = [
        search_arg.as_str(),
        "--dump-json",
        "--flat-playlist",
        "--no-warnings",
        "--skip-download",
    ];

    let (code, stdout, stderr) =
        run_command_collect(ytdlp_bin, &args, Duration::from_secs(30)).await?;
    if code != 0 && stdout.trim().is_empty() {
        return Err(if stderr.trim().is_empty() {
            "yt-dlp search failed".to_string()
        } else {
            stderr.trim().to_string()
        });
    }

    let archive = match archive_path {
        Some(path) => load_download_archive_async(path).await,
        None => HashSet::new(),
    };
    let items = stdout
        .lines()
        .filter(|line| line.trim_start().starts_with('{'))
        .filter_map(|line| serde_json::from_str::<RawYtdlpItem>(line).ok())
        .map(|raw| map_raw_item(raw, None, None, &archive))
        .collect();

    Ok(items)
}

pub fn build_inspect_args<'a>(
    safe_url: &'a str,
    effective_mode: &str,
    is_auto_mix: bool,
) -> Vec<&'a str> {
    if effective_mode == "single" {
        vec![
            "--dump-json",
            "--no-playlist",
            "--playlist-end",
            "1",
            "--no-warnings",
            "--skip-download",
            safe_url,
        ]
    } else if is_auto_mix {
        vec![
            "--dump-json",
            "--flat-playlist",
            "--playlist-end",
            "100",
            "--no-warnings",
            "--skip-download",
            safe_url,
        ]
    } else {
        vec![
            "--dump-json",
            "--flat-playlist",
            "--playlist-end",
            "1000",
            "--no-warnings",
            "--skip-download",
            safe_url,
        ]
    }
}

pub async fn inspect_url(
    ytdlp_bin: &str,
    raw_url: &str,
    mode: InspectMode,
    archive_path: Option<&Path>,
) -> Result<InspectResult, String> {
    let safe_url = validate_safe_remote_url(raw_url).await?;
    let info = classify_youtube_url(&safe_url);
    let effective_mode = match mode {
        InspectMode::Single => "single",
        InspectMode::Playlist => "playlist",
        InspectMode::Auto => {
            if info.has_video_id && info.is_auto_mix {
                "single"
            } else if info.has_playlist {
                "playlist"
            } else {
                "single"
            }
        }
    };

    let args = build_inspect_args(safe_url.as_str(), effective_mode, info.is_auto_mix);
    let timeout = if effective_mode == "playlist" && !info.is_auto_mix {
        Duration::from_secs(90)
    } else {
        Duration::from_secs(30)
    };

    let (code, stdout, stderr) = run_command_collect(ytdlp_bin, &args, timeout).await?;
    if code != 0 && stdout.trim().is_empty() {
        return Err(if stderr.trim().is_empty() {
            "Unable to inspect URL".to_string()
        } else {
            stderr.trim().to_string()
        });
    }

    let parsed_items: Vec<RawYtdlpItem> = stdout
        .lines()
        .filter(|line| line.trim_start().starts_with('{'))
        .filter_map(|line| serde_json::from_str::<RawYtdlpItem>(line).ok())
        .collect();

    let archive = match archive_path {
        Some(path) => load_download_archive_async(path).await,
        None => HashSet::new(),
    };
    Ok(build_inspect_result(
        parsed_items,
        &safe_url,
        effective_mode,
        &info,
        &archive,
    ))
}

fn is_ytdlp_lang_sidecar(name: &str, stem: &str) -> bool {
    let prefix = format!("{stem}.");
    let Some(rest) = name
        .get(..prefix.len())
        .filter(|p| p.eq_ignore_ascii_case(&prefix))
        .and_then(|_| name.get(prefix.len()..))
    else {
        return false;
    };
    let Some(lang_tag) = rest.len().checked_sub(4).and_then(|end| {
        rest.get(..end)
            .filter(|_| rest.get(end..).is_some_and(|s| s.eq_ignore_ascii_case(".lrc")))
    }) else {
        return false;
    };
    !lang_tag.is_empty()
        && lang_tag.len() <= 16
        && lang_tag.as_bytes()[0].is_ascii_alphabetic()
        && lang_tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Normalizes yt-dlp language-tagged `.lrc` sidecars (e.g. `Track.en-orig.lrc`, `Track.en.lrc`)
/// into a single `Track.lrc` file matching Navidrome's sidecar convention.
pub async fn normalize_synced_lyrics_file(audio_file_path: &Path) -> Option<PathBuf> {
    let dir = audio_file_path.parent()?;
    let stem = audio_file_path.file_stem()?.to_string_lossy().into_owned();
    let exact_name = format!("{stem}.lrc");

    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    let mut candidates = Vec::new();
    let mut has_exact = false;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.eq_ignore_ascii_case(&exact_name) {
            has_exact = true;
        } else if is_ytdlp_lang_sidecar(&name, &stem) {
            candidates.push(name);
        }
    }

    if candidates.is_empty() {
        return if has_exact { Some(dir.join(exact_name)) } else { None };
    }

    let preferences = [
        format!("{stem}.en.lrc"),
        format!("{stem}.en-orig.lrc"),
        format!("{stem}.en-US.lrc"),
        format!("{stem}.en-GB.lrc"),
    ];

    candidates.sort();
    let chosen = preferences
        .iter()
        .find_map(|pref| {
            candidates
                .iter()
                .find(|c| c.eq_ignore_ascii_case(pref))
                .cloned()
        })
        .unwrap_or_else(|| candidates[0].clone());

    let target_path = dir.join(exact_name);
    tokio::fs::rename(dir.join(&chosen), &target_path).await.ok()?;

    for extra in candidates {
        if extra != chosen {
            let _ = tokio::fs::remove_file(dir.join(extra)).await;
        }
    }

    Some(target_path)
}

pub const MAX_FINISHED_JOBS: usize = 100;

pub fn escape_ytdlp_template_literal(value: &str) -> String {
    value.replace('%', "%%")
}

fn is_finished_status(status: JobStatus) -> bool {
    matches!(
        status,
        JobStatus::Completed | JobStatus::Skipped | JobStatus::Failed | JobStatus::Cancelled
    )
}

fn evict_excess_finished_jobs(map: &mut HashMap<String, DownloadJob>, max_finished: usize) {
    let mut finished: Vec<(u64, u64, String)> = map
        .iter()
        .filter(|(_, job)| is_finished_status(job.status))
        .map(|(id, job)| (job.updated_at, job.created_at, id.clone()))
        .collect();
    if finished.len() <= max_finished {
        return;
    }
    finished.sort_unstable();
    let excess = finished.len() - max_finished;
    for (_, _, id) in finished.into_iter().take(excess) {
        map.remove(&id);
    }
}

async fn move_file_preserving_existing(src: &Path, dest: &Path) -> Result<(), std::io::Error> {
    match tokio::fs::hard_link(src, dest).await {
        Ok(()) => {
            let _ = tokio::fs::remove_file(src).await;
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(e),
        Err(_) => {
            // Fallback for cross-device (EXDEV) or filesystems without hard_link support.
            // OpenOptions::create_new atomically prevents overwriting an existing destination.
            let mut dest_file = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(dest)
                .await?;
            let mut src_file = tokio::fs::File::open(src).await?;
            if let Err(copy_err) = tokio::io::copy(&mut src_file, &mut dest_file).await {
                let _ = tokio::fs::remove_file(dest).await;
                return Err(copy_err);
            }
            let _ = tokio::io::AsyncWriteExt::flush(&mut dest_file).await;
            drop(dest_file);
            drop(src_file);
            let _ = tokio::fs::remove_file(src).await;
            Ok(())
        }
    }
}

async fn validate_staged_file(
    staged_audio_path: &Path,
    staging_dir: &Path,
) -> Result<PathBuf, String> {
    let meta = tokio::fs::symlink_metadata(staged_audio_path)
        .await
        .map_err(|e| format!("Downloaded file not accessible: {e}"))?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err("Downloaded path must be a regular file inside staging directory".to_string());
    }
    let canon_staging = tokio::fs::canonicalize(staging_dir)
        .await
        .map_err(|e| format!("Unable to resolve staging directory: {e}"))?;
    let canon_staged = tokio::fs::canonicalize(staged_audio_path)
        .await
        .map_err(|e| format!("Unable to resolve downloaded file: {e}"))?;
    if canon_staged.parent() != Some(canon_staging.as_path()) {
        return Err("Downloaded file path escapes staging directory".to_string());
    }
    Ok(canon_staged)
}

async fn finalize_staged_download(
    staged_audio_path: &Path,
    staging_dir: &Path,
    target_dir: &Path,
    write_synced_lyrics: bool,
) -> Result<PathBuf, String> {
    let canon_staged = validate_staged_file(staged_audio_path, staging_dir).await?;

    let staged_lrc = if write_synced_lyrics {
        normalize_synced_lyrics_file(&canon_staged).await
    } else {
        None
    };

    let file_name = canon_staged
        .file_name()
        .ok_or_else(|| "Downloaded file path has no filename".to_string())?;
    let stem = canon_staged
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Track".to_string());
    let ext = canon_staged
        .extension()
        .map(|s| s.to_string_lossy().into_owned());

    let mut dest_audio = None;
    let first_candidate = target_dir.join(file_name);
    match move_file_preserving_existing(&canon_staged, &first_candidate).await {
        Ok(()) => dest_audio = Some(first_candidate),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            for n in 1..=10_000u32 {
                let candidate_name = match ext.as_deref() {
                    Some(e) => format!("{stem} ({n}).{e}"),
                    None => format!("{stem} ({n})"),
                };
                let candidate = target_dir.join(candidate_name);
                match move_file_preserving_existing(&canon_staged, &candidate).await {
                    Ok(()) => {
                        dest_audio = Some(candidate);
                        break;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(err) => {
                        return Err(format!("Failed to move downloaded track into library: {err}"));
                    }
                }
            }
            if dest_audio.is_none() {
                let suffix = Uuid::new_v4();
                let fallback_name = match ext.as_deref() {
                    Some(e) => format!("{stem} ({suffix}).{e}"),
                    None => format!("{stem} ({suffix})"),
                };
                let candidate = target_dir.join(fallback_name);
                move_file_preserving_existing(&canon_staged, &candidate)
                    .await
                    .map_err(|err| format!("Failed to move downloaded track into library: {err}"))?;
                dest_audio = Some(candidate);
            }
        }
        Err(e) => {
            return Err(format!("Failed to move downloaded track into library: {e}"));
        }
    }

    let dest_audio = dest_audio.ok_or_else(|| "Failed to allocate destination path".to_string())?;

    if let Some(lrc_src) = staged_lrc {
        let dest_lrc = dest_audio.with_extension("lrc");
        let _ = move_file_preserving_existing(&lrc_src, &dest_lrc).await;
    }

    Ok(dest_audio)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDownloadInput {
    pub url: String,
    pub artist: String,
    #[serde(default)]
    pub album_artist: Option<String>,
    pub album: String,
    pub title: String,
    pub track_number: Option<u32>,
    pub custom_subfolder: Option<String>,
    pub thumbnail: Option<String>,
    pub options: YtdlpPresetOptions,
}

fn clean_channel_meta_value(raw: Option<&str>) -> Option<String> {
    let t = raw?.trim();
    if t.is_empty()
        || t.eq_ignore_ascii_case("NA")
        || t.eq_ignore_ascii_case("None")
        || t.eq_ignore_ascii_case("null")
    {
        return None;
    }
    if t.starts_with('"') && t.ends_with('"') {
        if let Ok(decoded) = serde_json::from_str::<String>(t) {
            let trimmed = decoded.trim();
            if trimmed.is_empty()
                || trimmed.eq_ignore_ascii_case("NA")
                || trimmed.eq_ignore_ascii_case("None")
            {
                return None;
            }
            return Some(trimmed.to_string());
        }
    }
    Some(t.to_string())
}

fn split_json_pipe_fields(rest: &str) -> Vec<&str> {
    let mut fields = Vec::with_capacity(4);
    let mut in_string = false;
    let mut escaped = false;
    let mut start = 0usize;
    for (idx, ch) in rest.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
        } else if ch == '"' {
            in_string = true;
        } else if ch == '|' && fields.len() < 3 {
            fields.push(&rest[start..idx]);
            start = idx + 1;
        }
    }
    fields.push(&rest[start..]);
    fields
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct CapturedTrackMeta {
    pub track: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
}

fn parse_channel_meta_fields(rest: &str) -> CapturedChannelMeta {
    let fields = split_json_pipe_fields(rest);
    CapturedChannelMeta {
        channel_url: clean_channel_meta_value(fields.first().copied()),
        uploader_url: clean_channel_meta_value(fields.get(1).copied()),
        channel: clean_channel_meta_value(fields.get(2).copied()),
        uploader: clean_channel_meta_value(fields.get(3).copied()),
    }
}

fn parse_track_meta_fields(rest: &str) -> CapturedTrackMeta {
    let fields = split_json_pipe_fields(rest);
    CapturedTrackMeta {
        track: clean_channel_meta_value(fields.first().copied()),
        artist: clean_channel_meta_value(fields.get(1).copied()),
        album: clean_channel_meta_value(fields.get(2).copied()),
        album_artist: clean_channel_meta_value(fields.get(3).copied()),
    }
}

pub(crate) fn ensure_fallback_tags_with_lofty(
    staged_path: &Path,
    fallback_artist: &str,
    fallback_album_artist: &str,
    fallback_album: &str,
    source_meta: Option<&CapturedTrackMeta>,
) -> Result<(String, String), String> {
    let mut tagged = lofty::probe::Probe::open(staged_path)
        .map_err(|e| format!("Failed to open staged audio for tag check: {e}"))?
        .guess_file_type()
        .map_err(|e| format!("Failed to detect staged audio format: {e}"))?
        .read()
        .map_err(|e| format!("Failed to read staged audio tags: {e}"))?;

    if tagged.primary_tag().is_none() && tagged.first_tag().is_none() {
        let tag_type = tagged.primary_tag_type();
        tagged.insert_tag(lofty::tag::Tag::new(tag_type));
    }

    let tag = if tagged.primary_tag().is_some() {
        tagged.primary_tag_mut()
    } else {
        tagged.first_tag_mut()
    }
    .ok_or_else(|| "Staged audio container has no writable tag".to_string())?;

    let existing_album = tag
        .get_string(&ItemKey::AlbumTitle)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let existing_artist = tag
        .get_string(&ItemKey::TrackArtist)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let existing_album_artist = tag
        .get_string(&ItemKey::AlbumArtist)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let source_album = existing_album
        .clone()
        .or_else(|| source_meta.and_then(|m| m.album.clone()));
    let source_artist = existing_artist
        .clone()
        .or_else(|| source_meta.and_then(|m| m.artist.clone()));
    let source_album_artist = existing_album_artist
        .clone()
        .or_else(|| source_meta.and_then(|m| m.album_artist.clone()));

    let has_real_album = source_album.is_some();
    let resolved_artist = source_artist.unwrap_or_else(|| fallback_artist.to_string());
    let resolved_album = source_album.unwrap_or_else(|| fallback_album.to_string());
    let resolved_album_artist = match source_album_artist {
        Some(aa) => aa,
        None if has_real_album => resolved_artist.clone(),
        None => fallback_album_artist.to_string(),
    };

    let mut dirty = false;
    if existing_artist.is_none() && !resolved_artist.is_empty() {
        tag.insert_text(ItemKey::TrackArtist, resolved_artist.clone());
        dirty = true;
    }
    if existing_album.is_none() && !resolved_album.is_empty() {
        tag.insert_text(ItemKey::AlbumTitle, resolved_album.clone());
        dirty = true;
    }
    if existing_album_artist.is_none() && !resolved_album_artist.is_empty() {
        tag.insert_text(ItemKey::AlbumArtist, resolved_album_artist.clone());
        dirty = true;
    }
    if !has_real_album
        && fallback_album_artist.eq_ignore_ascii_case("Various Artists")
        && tag.get_string(&ItemKey::FlagCompilation).is_none()
    {
        tag.insert_text(ItemKey::FlagCompilation, "1".to_string());
        dirty = true;
    }

    if dirty {
        tagged
            .save_to_path(staged_path, lofty::config::WriteOptions::default())
            .map_err(|e| format!("Failed to save fallback audio tags: {e}"))?;
    }

    Ok((resolved_album_artist, resolved_album))
}

async fn read_lossy_line<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<String>> {
    let mut line_bytes = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            if line_bytes.is_empty() {
                return Ok(None);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let to_take = pos.min(MAX_STREAM_LINE_BYTES.saturating_sub(line_bytes.len()));
            line_bytes.extend_from_slice(&available[..to_take]);
            reader.consume(pos + 1);
            break;
        } else {
            let len = available.len();
            let to_take = len.min(MAX_STREAM_LINE_BYTES.saturating_sub(line_bytes.len()));
            line_bytes.extend_from_slice(&available[..to_take]);
            reader.consume(len);
        }
    }
    if line_bytes.last() == Some(&b'\r') {
        line_bytes.pop();
    }
    Ok(Some(String::from_utf8_lossy(&line_bytes).into_owned()))
}

#[derive(Clone)]
pub struct YtdlpJobManager {
    jobs: Arc<RwLock<HashMap<String, DownloadJob>>>,
    cancel_senders: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
    archive_lock: Arc<Mutex<()>>,
    semaphore: Arc<Semaphore>,
    events_tx: broadcast::Sender<JobEvent>,
    music_library_path: PathBuf,
    archive_path: Option<PathBuf>,
    ytdlp_bin: String,
    ffmpeg_bin: String,
    internal_navidrome_url: Option<String>,
    scanner: Option<LibraryScanner>,
    event_bus: Option<EventBus>,
    artist_art: Option<Arc<ArtistArtService>>,
}

impl YtdlpJobManager {
    pub fn with_runtime(
        music_library_path: PathBuf,
        ytdlp_bin: String,
        ffmpeg_bin: String,
        internal_navidrome_url: Option<String>,
        scanner: LibraryScanner,
        event_bus: EventBus,
    ) -> Self {
        let (events_tx, _) = broadcast::channel(256);
        Self {
            jobs: Arc::new(RwLock::new(HashMap::new())),
            cancel_senders: Arc::new(Mutex::new(HashMap::new())),
            archive_lock: Arc::new(Mutex::new(())),
            semaphore: Arc::new(Semaphore::new(2)),
            events_tx,
            music_library_path,
            archive_path: None,
            ytdlp_bin,
            ffmpeg_bin,
            internal_navidrome_url,
            scanner: Some(scanner),
            event_bus: Some(event_bus),
            artist_art: None,
        }
    }

    pub fn with_artist_art(mut self, artist_art: Arc<ArtistArtService>) -> Self {
        self.artist_art = Some(artist_art);
        self
    }

    pub fn with_archive_path(mut self, archive_path: PathBuf) -> Self {
        self.archive_path = Some(archive_path);
        self
    }

    pub fn archive_path(&self) -> Option<&Path> {
        self.archive_path.as_deref()
    }

    pub async fn system_status(&self) -> YtdlpSystemStatus {
        check_system_status_with(
            &self.ytdlp_bin,
            &self.ffmpeg_bin,
            &self.music_library_path,
            self.internal_navidrome_url.clone(),
        )
        .await
    }

    pub fn ytdlp_bin(&self) -> &str {
        &self.ytdlp_bin
    }

    pub fn subscribe(&self) -> broadcast::Receiver<JobEvent> {
        self.events_tx.subscribe()
    }

    pub async fn list_jobs(&self) -> Vec<DownloadJob> {
        let map = self.jobs.read().await;
        let mut list: Vec<DownloadJob> = map.values().cloned().collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    pub async fn list_jobs_for_user(&self, user_id: &str, is_admin: bool) -> Vec<DownloadJob> {
        let map = self.jobs.read().await;
        let mut list: Vec<DownloadJob> = map
            .values()
            .filter(|j| is_admin || j.owner_id == user_id)
            .cloned()
            .collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    fn emit_job(&self, job: &DownloadJob) {
        let _ = self.events_tx.send(JobEvent::Job(Box::new(job.clone())));
    }

    async fn emit_snapshot(&self) {
        let list = self.list_jobs().await;
        let _ = self.events_tx.send(JobEvent::Snapshot(list));
    }

    pub async fn enqueue(
        &self,
        input: EnqueueDownloadInput,
        owner_id: String,
    ) -> Result<DownloadJob, String> {
        let safe_url = validate_safe_remote_url(&input.url).await?;
        let now = now_ms();
        let artist = input.artist.trim();
        let album = input.album.trim();
        let title = input.title.trim();

        let job = DownloadJob {
            id: Uuid::new_v4().to_string(),
            owner_id,
            url: safe_url,
            artist: if artist.is_empty() { "Unknown Artist" } else { artist }.to_string(),
            album_artist: input
                .album_artist
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            album: if album.is_empty() { "Singles" } else { album }.to_string(),
            title: if title.is_empty() { "Untitled Track" } else { title }.to_string(),
            track_number: input.track_number,
            custom_subfolder: input
                .custom_subfolder
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            thumbnail: input.thumbnail,
            options: input.options,
            status: JobStatus::Queued,
            stage: "Queued".to_string(),
            percent: 0.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: now,
            updated_at: now,
        };

        {
            let mut map = self.jobs.write().await;
            evict_excess_finished_jobs(&mut map, MAX_FINISHED_JOBS);
            let active_global = map.values().filter(|j| !is_finished_status(j.status)).count();
            if active_global >= MAX_ACTIVE_JOBS_GLOBAL {
                return Err("Download queue is full; please wait for active jobs to finish".to_string());
            }
            let active_user = map
                .values()
                .filter(|j| !is_finished_status(j.status) && j.owner_id == job.owner_id)
                .count();
            if active_user >= MAX_ACTIVE_JOBS_PER_USER {
                return Err("Too many queued downloads for this user".to_string());
            }
            map.insert(job.id.clone(), job.clone());
        }
        self.emit_job(&job);

        let manager = self.clone();
        let job_id = job.id.clone();
        tokio::spawn(async move {
            manager.run_job_task(job_id).await;
        });

        Ok(job)
    }

    pub async fn cancel_for_user(&self, job_id: &str, user_id: &str, is_admin: bool) -> bool {
        let mut deleted_finished = false;
        let mut updated_active: Option<DownloadJob> = None;

        {
            let mut map = self.jobs.write().await;
            let Some(job) = map.get_mut(job_id) else {
                return false;
            };
            if !is_admin && job.owner_id != user_id {
                return false;
            }
            match job.status {
                JobStatus::Queued | JobStatus::Downloading | JobStatus::Processing => {
                    job.status = JobStatus::Cancelled;
                    job.stage = "Cancelled".to_string();
                    job.updated_at = now_ms();
                    updated_active = Some(job.clone());
                    evict_excess_finished_jobs(&mut map, MAX_FINISHED_JOBS);
                }
                JobStatus::Completed | JobStatus::Skipped | JobStatus::Failed | JobStatus::Cancelled => {
                    map.remove(job_id);
                    deleted_finished = true;
                }
            }
        }

        if let Some(tx) = self.cancel_senders.lock().await.remove(job_id) {
            let _ = tx.send(());
        }

        if let Some(job) = updated_active {
            self.emit_job(&job);
        } else if deleted_finished {
            self.emit_snapshot().await;
        }
        true
    }

    pub async fn clear_finished_for_user(&self, user_id: &str, is_admin: bool) -> usize {
        let mut cleared = 0usize;
        {
            let mut map = self.jobs.write().await;
            map.retain(|_, job| {
                let is_finished = is_finished_status(job.status);
                let visible_owner = is_admin || job.owner_id == user_id;
                if is_finished && visible_owner {
                    cleared += 1;
                    false
                } else {
                    true
                }
            });
        }
        if cleared > 0 {
            self.emit_snapshot().await;
        }
        cleared
    }

    async fn is_cancelled(&self, job_id: &str) -> bool {
        self.jobs
            .read()
            .await
            .get(job_id)
            .map(|j| j.status == JobStatus::Cancelled)
            .unwrap_or(true)
    }

    pub async fn update_job<F>(&self, job_id: &str, f: F)
    where
        F: FnOnce(&mut DownloadJob),
    {
        let maybe_updated = {
            let mut map = self.jobs.write().await;
            if let Some(job) = map.get_mut(job_id) {
                f(job);
                job.updated_at = now_ms();
                let cloned = job.clone();
                if is_finished_status(cloned.status) {
                    evict_excess_finished_jobs(&mut map, MAX_FINISHED_JOBS);
                }
                Some(cloned)
            } else {
                None
            }
        };
        if let Some(job) = maybe_updated {
            self.emit_job(&job);
        }
    }

    pub(crate) async fn update_job_if_active<F>(&self, job_id: &str, f: F) -> bool
    where
        F: FnOnce(&mut DownloadJob),
    {
        let maybe_updated = {
            let mut map = self.jobs.write().await;
            if let Some(job) = map.get_mut(job_id) {
                if is_finished_status(job.status) {
                    return false;
                }
                f(job);
                job.updated_at = now_ms();
                let cloned = job.clone();
                if is_finished_status(cloned.status) {
                    evict_excess_finished_jobs(&mut map, MAX_FINISHED_JOBS);
                }
                Some(cloned)
            } else {
                None
            }
        };
        if let Some(job) = maybe_updated {
            self.emit_job(&job);
            true
        } else {
            false
        }
    }

    #[cfg(test)]
    async fn apply_stdout_line(
        &self,
        job_id: &str,
        trimmed: &str,
        found_path: &mut Option<String>,
        channel_meta: &mut Option<CapturedChannelMeta>,
        archive_skipped: &mut bool,
    ) {
        let mut track_meta = None;
        self.apply_stdout_line_with_nonce(
            job_id,
            None,
            trimmed,
            found_path,
            channel_meta,
            &mut track_meta,
            archive_skipped,
        )
        .await;
    }

    #[allow(clippy::too_many_arguments)]
    async fn apply_stdout_line_with_nonce(
        &self,
        job_id: &str,
        print_nonce: Option<&str>,
        trimmed: &str,
        found_path: &mut Option<String>,
        channel_meta: &mut Option<CapturedChannelMeta>,
        track_meta: &mut Option<CapturedTrackMeta>,
        archive_skipped: &mut bool,
    ) {
        let final_path_prefix = match print_nonce {
            Some(n) if !n.is_empty() => format!("{n}:FINAL_PATH|"),
            _ => "FINAL_PATH|".to_string(),
        };
        let channel_meta_prefix = match print_nonce {
            Some(n) if !n.is_empty() => format!("{n}:CHANNEL_META|"),
            _ => "CHANNEL_META|".to_string(),
        };
        let track_meta_prefix = match print_nonce {
            Some(n) if !n.is_empty() => format!("{n}:TRACK_META|"),
            _ => "TRACK_META|".to_string(),
        };

        if let Some(rest) = trimmed.strip_prefix("PROGRESS|") {
            let mut parts = rest.split('|');
            let pct_raw = parts.next().unwrap_or("0");
            let speed_raw = parts.next();
            let eta_raw = parts.next();
            let pct = pct_raw
                .replace('%', "")
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 99.0));

            let speed = speed_raw
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "NA")
                .map(str::to_string);
            let eta = eta_raw
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "NA")
                .map(str::to_string);

            self.update_job_if_active(job_id, |j| {
                if j.status == JobStatus::Cancelled {
                    return;
                }
                if let Some(p) = pct {
                    j.percent = p;
                }
                j.speed = speed;
                j.eta = eta;
                j.stage = "Downloading audio".to_string();
            })
            .await;
        } else if let Some(rest) = trimmed.strip_prefix(&final_path_prefix) {
            let p = rest.trim();
            if !p.is_empty() {
                *found_path = Some(p.to_string());
            }
        } else if let Some(rest) = trimmed.strip_prefix(&channel_meta_prefix) {
            let parsed = parse_channel_meta_fields(rest);
            if parsed.channel_url.is_some() || parsed.uploader_url.is_some() {
                *channel_meta = Some(parsed);
            }
        } else if let Some(rest) = trimmed.strip_prefix(&track_meta_prefix) {
            let parsed = parse_track_meta_fields(rest);
            if parsed.track.is_some()
                || parsed.artist.is_some()
                || parsed.album.is_some()
                || parsed.album_artist.is_some()
            {
                *track_meta = Some(parsed);
            }
        } else if is_archive_skip_line(trimmed) {
            *archive_skipped = true;
        } else if trimmed.contains("[ExtractAudio]") || trimmed.contains("[ffmpeg]") {
            self.update_job_if_active(job_id, |j| {
                if j.status == JobStatus::Cancelled {
                    return;
                }
                j.status = JobStatus::Processing;
                j.stage = "Converting audio".to_string();
                j.percent = 95.0;
            })
            .await;
        } else if trimmed.contains("[EmbedThumbnail]") {
            self.update_job_if_active(job_id, |j| {
                if j.status == JobStatus::Cancelled {
                    return;
                }
                j.status = JobStatus::Processing;
                j.stage = "Embedding cover art".to_string();
                j.percent = 97.0;
            })
            .await;
        } else if trimmed.contains("[Metadata]") {
            self.update_job_if_active(job_id, |j| {
                if j.status == JobStatus::Cancelled {
                    return;
                }
                j.status = JobStatus::Processing;
                j.stage = "Writing metadata".to_string();
                j.percent = 98.0;
            })
            .await;
        }
    }

    #[cfg(test)]
    pub(crate) async fn evict_finished_if_needed(&self) {
        let mut map = self.jobs.write().await;
        evict_excess_finished_jobs(&mut map, MAX_FINISHED_JOBS);
    }

    #[cfg(test)]
    pub(crate) async fn insert_test_job(&self, job: DownloadJob) {
        self.jobs.write().await.insert(job.id.clone(), job.clone());
        self.emit_job(&job);
    }

    #[cfg(test)]
    pub(crate) fn emit_test_job(&self, job: &DownloadJob) {
        self.emit_job(job);
    }

    async fn run_job_task(self, job_id: String) {
        let Ok(_permit) = self.semaphore.acquire().await else {
            return;
        };

        if self.is_cancelled(&job_id).await {
            return;
        }

        let Some(job_snapshot) = self.jobs.read().await.get(&job_id).cloned() else {
            return;
        };

        if let Err(e) = validate_safe_remote_url(&job_snapshot.url).await {
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(e);
            })
            .await;
            return;
        }

        let effective_album_artist = job_snapshot
            .album_artist
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&job_snapshot.artist);

        let target_dir = match resolve_output_directory(
            &self.music_library_path,
            job_snapshot.options.organize_by_artist_album,
            effective_album_artist,
            &job_snapshot.album,
            job_snapshot.custom_subfolder.as_deref(),
        ) {
            Ok(dir) => dir,
            Err(e) => {
                self.update_job_if_active(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.stage = "Failed".to_string();
                    j.error = Some(e);
                })
                .await;
                return;
            }
        };

        if let Err(e) = tokio::fs::create_dir_all(&target_dir).await {
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(format!("Unable to create output directory: {e}"));
            })
            .await;
            return;
        }

        let staging_dir = target_dir.join(format!(".nr-tmp-{job_id}"));
        if let Err(e) = tokio::fs::create_dir_all(&staging_dir).await {
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(format!("Unable to create staging directory: {e}"));
            })
            .await;
            return;
        }

        let safe_title = sanitize_path_segment(&job_snapshot.title, "Track");
        let escaped_staging = escape_ytdlp_template_literal(&staging_dir.to_string_lossy());
        let escaped_title = escape_ytdlp_template_literal(&safe_title);
        let output_template = PathBuf::from(&escaped_staging)
            .join(format!("{escaped_title}.%(ext)s"))
            .to_string_lossy()
            .into_owned();

        let ffmpeg_bin = self.ffmpeg_bin.clone();
        let metadata = YtdlpMetadataOverrides {
            title: job_snapshot.title.clone(),
            artist: job_snapshot.artist.clone(),
            album: job_snapshot.album.clone(),
            album_artist: Some(effective_album_artist.to_string()),
            track_number: job_snapshot.track_number,
        };
        let print_nonce = Uuid::new_v4().simple().to_string();
        let (temp_archive_path, baseline_archive_lines): (Option<PathBuf>, HashSet<String>) =
            if job_snapshot.options.skip_duplicates {
                if let Some(ref real_archive) = self.archive_path {
                    let _guard = self.archive_lock.lock().await;
                    if let Some(parent) = real_archive.parent() {
                        let _ = tokio::fs::create_dir_all(parent).await;
                    }
                    let temp_arch = staging_dir.join(".nr-archive.txt");
                    let existing = tokio::fs::read_to_string(real_archive)
                        .await
                        .unwrap_or_default();
                    let _ = tokio::fs::write(&temp_arch, &existing).await;
                    let baseline: HashSet<String> = existing
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .map(str::to_string)
                        .collect();
                    (Some(temp_arch), baseline)
                } else {
                    (None, HashSet::new())
                }
            } else {
                (None, HashSet::new())
            };
        let args = build_ytdlp_args_with_nonce(
            &job_snapshot.url,
            &output_template,
            Some(&ffmpeg_bin),
            &job_snapshot.options,
            Some(&metadata),
            temp_archive_path.as_deref(),
            Some(&print_nonce),
        );

        if !self
            .update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Downloading;
                j.stage = "Starting download".to_string();
            })
            .await
        {
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            return;
        }

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        self.cancel_senders
            .lock()
            .await
            .insert(job_id.clone(), cancel_tx);

        if self.is_cancelled(&job_id).await {
            self.cancel_senders.lock().await.remove(&job_id);
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            return;
        }

        let mut cmd = build_hidden_command(&self.ytdlp_bin);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.as_std_mut().process_group(0);
        }
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                self.cancel_senders.lock().await.remove(&job_id);
                let _ = tokio::fs::remove_dir_all(&staging_dir).await;
                self.update_job_if_active(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.stage = "Failed".to_string();
                    j.error = Some(format!("Failed to start yt-dlp: {e}"));
                })
                .await;
                return;
            }
        };

        let child_pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let stderr_handle = tokio::spawn(async move {
            let mut collected: VecDeque<String> = VecDeque::with_capacity(MAX_STDERR_LINES);
            if let Some(err) = stderr {
                let mut reader = BufReader::new(err);
                while let Ok(Some(line)) = read_lossy_line(&mut reader).await {
                    let trimmed = line.trim().to_string();
                    if !trimmed.is_empty() {
                        if collected.len() >= MAX_STDERR_LINES {
                            collected.pop_front();
                        }
                        collected.push_back(trimmed);
                    }
                }
            }
            collected.into_iter().collect::<Vec<_>>()
        });

        let mut detected_path: Option<String> = None;
        let mut detected_channel_meta: Option<CapturedChannelMeta> = None;
        let mut detected_track_meta: Option<CapturedTrackMeta> = None;
        let mut detected_archive_skipped = false;
        let manager_for_lines = self.clone();
        let job_id_lines = job_id.clone();
        let nonce_for_lines = print_nonce.clone();

        let stdout_task = async {
            let out = stdout?;
            let mut found_path: Option<String> = None;
            let mut channel_meta: Option<CapturedChannelMeta> = None;
            let mut track_meta: Option<CapturedTrackMeta> = None;
            let mut archive_skipped = false;
            let mut reader = BufReader::new(out);
            while let Ok(Some(line)) = read_lossy_line(&mut reader).await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                manager_for_lines
                    .apply_stdout_line_with_nonce(
                        &job_id_lines,
                        Some(&nonce_for_lines),
                        trimmed,
                        &mut found_path,
                        &mut channel_meta,
                        &mut track_meta,
                        &mut archive_skipped,
                    )
                    .await;
            }
            Some((found_path, channel_meta, track_meta, archive_skipped))
        };

        let mut cancelled_mid_run = false;
        let mut timed_out_mid_run = false;
        let job_deadline = tokio::time::sleep(Duration::from_secs(MAX_JOB_DURATION_SECS));
        tokio::pin!(job_deadline);

        tokio::select! {
            res = stdout_task => {
                if let Some((p, cm, tm, skipped)) = res {
                    detected_path = p;
                    detected_channel_meta = cm;
                    detected_track_meta = tm;
                    detected_archive_skipped = skipped;
                }
            }
            _ = &mut cancel_rx => {
                cancelled_mid_run = true;
                kill_process_tree(child_pid).await;
                let _ = child.start_kill();
            }
            _ = &mut job_deadline => {
                timed_out_mid_run = true;
                kill_process_tree(child_pid).await;
                let _ = child.start_kill();
            }
        }

        let exit_status = if cancelled_mid_run || timed_out_mid_run {
            child.wait().await
        } else {
            tokio::select! {
                st = child.wait() => st,
                _ = &mut cancel_rx => {
                    cancelled_mid_run = true;
                    kill_process_tree(child_pid).await;
                    let _ = child.start_kill();
                    child.wait().await
                }
                _ = &mut job_deadline => {
                    timed_out_mid_run = true;
                    kill_process_tree(child_pid).await;
                    let _ = child.start_kill();
                    child.wait().await
                }
            }
        };
        self.cancel_senders.lock().await.remove(&job_id);

        if cancelled_mid_run || self.is_cancelled(&job_id).await {
            stderr_handle.abort();
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            return;
        }

        if timed_out_mid_run {
            stderr_handle.abort();
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some("Download timed out".to_string());
            })
            .await;
            return;
        }

        let stderr_lines = stderr_handle.await.unwrap_or_default();

        let code = exit_status.ok().and_then(|s| s.code()).unwrap_or(1);
        if code != 0 {
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            let mut seen = HashSet::new();
            let deduped: Vec<String> = stderr_lines
                .into_iter()
                .filter(|line| seen.insert(line.clone()))
                .collect();
            let err_msg = if deduped.is_empty() {
                format!("yt-dlp exited with {code}")
            } else {
                let start = deduped.len().saturating_sub(3);
                deduped[start..].join(" ")
            };
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(err_msg);
            })
            .await;
            return;
        }

        if detected_path.is_none() && detected_archive_skipped {
            let _ = tokio::fs::remove_dir_all(&staging_dir).await;
            self.update_job_if_active(&job_id, |j| {
                j.status = JobStatus::Skipped;
                j.stage = "Already downloaded (skipped)".to_string();
                j.percent = 100.0;
                j.speed = None;
                j.eta = None;
                j.output_path = None;
                j.error = None;
            })
            .await;
            return;
        }

        let final_abs_path = match detected_path {
            Some(ref staged_str) => {
                if self.is_cancelled(&job_id).await {
                    let _ = tokio::fs::remove_dir_all(&staging_dir).await;
                    return;
                }
                let mut final_target_dir = target_dir.clone();
                if job_snapshot.options.embed_metadata
                    && job_snapshot.options.prefer_source_metadata
                {
                    if let Ok(canon_staged) =
                        validate_staged_file(Path::new(staged_str), &staging_dir).await
                    {
                        let fb_artist = job_snapshot.artist.clone();
                        let fb_album_artist = effective_album_artist.to_string();
                        let fb_album = job_snapshot.album.clone();
                        let src_meta = detected_track_meta.clone();
                        let resolved = tokio::task::spawn_blocking(move || {
                            ensure_fallback_tags_with_lofty(
                                &canon_staged,
                                &fb_artist,
                                &fb_album_artist,
                                &fb_album,
                                src_meta.as_ref(),
                            )
                        })
                        .await;
                        if let Ok(Ok((resolved_aa, resolved_album))) = resolved {
                            if job_snapshot.options.organize_by_artist_album
                                && job_snapshot.custom_subfolder.is_none()
                            {
                                if let Ok(new_dir) = resolve_output_directory(
                                    &self.music_library_path,
                                    true,
                                    &resolved_aa,
                                    &resolved_album,
                                    None,
                                ) {
                                    if new_dir != target_dir
                                        && tokio::fs::create_dir_all(&new_dir).await.is_ok()
                                    {
                                        final_target_dir = new_dir;
                                    }
                                }
                            }
                        }
                    }
                }
                match finalize_staged_download(
                    Path::new(staged_str),
                    &staging_dir,
                    &final_target_dir,
                    job_snapshot.options.write_synced_lyrics,
                )
                .await
                {
                    Ok(final_path) => {
                        if let (Some(ref temp_arch), Some(ref real_arch)) =
                            (&temp_archive_path, &self.archive_path)
                        {
                            if let Ok(after_contents) = tokio::fs::read_to_string(temp_arch).await {
                                let new_lines: Vec<&str> = after_contents
                                    .lines()
                                    .map(str::trim)
                                    .filter(|l| !l.is_empty() && !baseline_archive_lines.contains(*l))
                                    .collect();
                                if !new_lines.is_empty() {
                                    let _guard = self.archive_lock.lock().await;
                                    if let Ok(mut file) = tokio::fs::OpenOptions::new()
                                        .create(true)
                                        .append(true)
                                        .open(real_arch)
                                        .await
                                    {
                                        use tokio::io::AsyncWriteExt;
                                        let mut payload = String::new();
                                        for line in new_lines {
                                            payload.push_str(line);
                                            payload.push('\n');
                                        }
                                        let _ = file.write_all(payload.as_bytes()).await;
                                    }
                                }
                            }
                        }
                        let _ = tokio::fs::remove_dir_all(&staging_dir).await;
                        if final_target_dir != target_dir {
                            let _ = tokio::fs::remove_dir(&target_dir).await;
                            if let Some(parent) = target_dir.parent() {
                                if parent != self.music_library_path.as_path()
                                    && parent.starts_with(&self.music_library_path)
                                {
                                    let _ = tokio::fs::remove_dir(parent).await;
                                }
                            }
                        }
                        final_path
                    }
                    Err(err_msg) => {
                        let _ = tokio::fs::remove_dir_all(&staging_dir).await;
                        self.update_job_if_active(&job_id, |j| {
                            j.status = JobStatus::Failed;
                            j.stage = "Failed".to_string();
                            j.error = Some(err_msg);
                        })
                        .await;
                        return;
                    }
                }
            }
            None => {
                let _ = tokio::fs::remove_dir_all(&staging_dir).await;
                self.update_job_if_active(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.stage = "Failed".to_string();
                    j.error = Some("yt-dlp finished without producing an audio file".to_string());
                })
                .await;
                return;
            }
        };

        let public_output_path = final_abs_path
            .strip_prefix(&self.music_library_path)
            .ok()
            .map(|rel| rel.to_string_lossy().replace('\\', "/"));

        if job_snapshot.options.auto_scan {
            if let Some(ref scanner) = self.scanner {
                if let Ok(indexed) = scanner.index_single_file(&final_abs_path).await {
                    if let (Some(artist_art), Some(meta)) =
                        (self.artist_art.clone(), detected_channel_meta)
                    {
                        let artist_name = indexed.artist.clone();
                        let artist_id = deterministic_id("ar", &artist_name.to_ascii_lowercase());
                        let db = scanner.db().clone();
                        tokio::spawn(async move {
                            artist_art
                                .capture_from_youtube_import(&artist_id, &artist_name, &meta, &db)
                                .await;
                        });
                    }
                    if let Some(ref bus) = self.event_bus {
                        bus.emit(ServerEvent::TrackImported {
                            song_id: indexed.song_id,
                            title: indexed.title,
                            artist: indexed.artist,
                            album: indexed.album,
                            path: indexed.rel_path,
                            timestamp: now_iso(),
                        });
                    }
                }
            }
        }

        self.update_job_if_active(&job_id, |j| {
            j.status = JobStatus::Completed;
            j.stage = "Imported to library".to_string();
            j.percent = 100.0;
            j.speed = None;
            j.eta = None;
            j.output_path = public_output_path;
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn normalizes_duplicate_lrc_files_to_track_lrc() {
        let tmp = std::env::temp_dir().join(format!("nd-rust-lrc-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&tmp).await.unwrap();
        let audio = tmp.join("PAPARAZZI.opus");
        tokio::fs::write(&audio, b"").await.unwrap();
        tokio::fs::write(tmp.join("PAPARAZZI.en-orig.lrc"), b"[00:01.00]orig")
            .await
            .unwrap();
        tokio::fs::write(tmp.join("PAPARAZZI.en.lrc"), b"[00:01.00]en")
            .await
            .unwrap();

        let res = normalize_synced_lyrics_file(&audio).await;
        assert_eq!(res, Some(tmp.join("PAPARAZZI.lrc")));
        assert_eq!(
            tokio::fs::read_to_string(tmp.join("PAPARAZZI.lrc")).await.unwrap(),
            "[00:01.00]en"
        );
        assert!(tmp.join("PAPARAZZI.lrc").exists());
        assert!(!tmp.join("PAPARAZZI.en-orig.lrc").exists());
        assert!(!tmp.join("PAPARAZZI.en.lrc").exists());

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn lrc_normalization_does_not_steal_sibling_tracks_with_dot_prefix() {
        let tmp = std::env::temp_dir().join(format!("nd-rust-lrc-iso-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&tmp).await.unwrap();

        let mr_audio = tmp.join("Mr.opus");
        let pt_audio = tmp.join("Pt.opus");
        tokio::fs::write(&mr_audio, b"").await.unwrap();
        tokio::fs::write(&pt_audio, b"").await.unwrap();

        tokio::fs::write(tmp.join("Mr. Brightside.lrc"), b"[00:01.00]brightside")
            .await
            .unwrap();
        tokio::fs::write(tmp.join("Pt.1.lrc"), b"[00:01.00]part1")
            .await
            .unwrap();
        tokio::fs::write(tmp.join("Mr.en-orig.lrc"), b"[00:01.00]mr-orig")
            .await
            .unwrap();

        let res_mr = normalize_synced_lyrics_file(&mr_audio).await;
        assert_eq!(res_mr, Some(tmp.join("Mr.lrc")));
        assert_eq!(
            tokio::fs::read_to_string(tmp.join("Mr.lrc")).await.unwrap(),
            "[00:01.00]mr-orig"
        );
        assert!(tmp.join("Mr. Brightside.lrc").exists());
        assert_eq!(
            tokio::fs::read_to_string(tmp.join("Mr. Brightside.lrc")).await.unwrap(),
            "[00:01.00]brightside"
        );

        let res_pt = normalize_synced_lyrics_file(&pt_audio).await;
        assert_eq!(res_pt, None);
        assert!(tmp.join("Pt.1.lrc").exists());
        assert!(!tmp.join("Pt.lrc").exists());

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn assert_safe_remote_url_blocks_ssrf_targets() {
        let blocked = [
            "http://127.0.0.1:4533",
            "http://localhost:8080",
            "http://sub.localhost/test",
            "http://localhost./test",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://100.64.0.1/",
            "http://0.0.0.0/",
            "http://0.1.2.3/",
            "http://192.0.2.1/",
            "http://198.51.100.1/",
            "http://203.0.113.1/",
            "http://224.0.0.1/",
            "http://[::1]:8080/",
            "http://[::]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[fc00::1]/",
            "http://[fe80::1]/",
            "http://[2001:db8::1]/",
            "http://[ff02::1]/",
            "http://foo.local/",
            "http://bar.internal/",
            "ftp://example.com/file.mp3",
            "file:///etc/passwd",
        ];
        for raw in blocked {
            assert!(
                assert_safe_remote_url(raw).is_err(),
                "expected SSRF block for {raw}"
            );
        }

        assert!(assert_safe_remote_url("https://music.youtube.com/watch?v=123").is_ok());
    }

    #[tokio::test]
    async fn validate_safe_remote_url_blocks_ssrf_and_allows_public_url() {
        let blocked = [
            "http://127.0.0.1:4533",
            "http://localhost:8080",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://[::1]:8080/",
            "http://[::ffff:127.0.0.1]/",
            "http://foo.local/",
            "http://bar.internal/",
        ];
        for raw in blocked {
            assert!(
                validate_safe_remote_url(raw).await.is_err(),
                "expected validate_safe_remote_url to block {raw}"
            );
        }

        assert!(validate_safe_remote_url("https://music.youtube.com/watch?v=123")
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn ytdlp_job_manager_enforces_per_user_isolation() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-mgr-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "nonexistent-ytdlp-test".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let make_input = |title: &str| EnqueueDownloadInput {
            url: "https://music.youtube.com/watch?v=123".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: title.to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
        };

        let job_admin = mgr
            .enqueue(make_input("Admin Song"), "u-admin".to_string())
            .await
            .unwrap();
        let job_alice = mgr
            .enqueue(make_input("Alice Song"), "u-alice".to_string())
            .await
            .unwrap();

        // Allow spawned tasks to settle into Failed (missing binary) or Queued
        tokio::time::sleep(Duration::from_millis(100)).await;

        assert_eq!(mgr.list_jobs_for_user("u-alice", false).await.len(), 1);
        assert_eq!(mgr.list_jobs_for_user("u-alice", false).await[0].id, job_alice.id);
        assert_eq!(mgr.list_jobs_for_user("u-admin", true).await.len(), 2);

        // Non-admin cannot cancel admin's job
        assert!(!mgr.cancel_for_user(&job_admin.id, "u-alice", false).await);
        assert_eq!(mgr.list_jobs_for_user("u-admin", true).await.len(), 2);

        // Mark both finished so clear_finished_for_user can be tested deterministically
        mgr.update_job(&job_admin.id, |j| j.status = JobStatus::Completed)
            .await;
        mgr.update_job(&job_alice.id, |j| j.status = JobStatus::Completed)
            .await;

        // Alice clearing finished only clears Alice's job
        let cleared_alice = mgr.clear_finished_for_user("u-alice", false).await;
        assert_eq!(cleared_alice, 1);
        assert_eq!(mgr.list_jobs_for_user("u-alice", false).await.len(), 0);
        assert_eq!(mgr.list_jobs_for_user("u-admin", true).await.len(), 1);

        // Admin can cancel/clear remaining admin job
        assert!(mgr.cancel_for_user(&job_admin.id, "u-admin", true).await);
        assert_eq!(mgr.list_jobs_for_user("u-admin", true).await.len(), 0);

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn escapes_ytdlp_template_literals() {
        assert_eq!(
            escape_ytdlp_template_literal("100% (Live) %(a)s"),
            "100%% (Live) %%(a)s"
        );
    }

    #[tokio::test]
    async fn cancelled_job_is_not_overwritten_by_stdout_or_update() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-cancel-guard-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "nonexistent-ytdlp-test".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let job = DownloadJob {
            id: "job-cancelled-1".to_string(),
            owner_id: "u1".to_string(),
            url: "https://music.youtube.com/watch?v=123".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: "Song".to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
            status: JobStatus::Cancelled,
            stage: "Cancelled".to_string(),
            percent: 42.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: 100,
            updated_at: 100,
        };
        mgr.insert_test_job(job).await;

        let mut found_path = None;
        let mut channel_meta = None;
        let mut archive_skipped = false;
        mgr.apply_stdout_line(
            "job-cancelled-1",
            "PROGRESS|55.0%|1.2MiB/s|00:05",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        mgr.apply_stdout_line(
            "job-cancelled-1",
            "[ExtractAudio] Destination: x.opus",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        mgr.apply_stdout_line(
            "job-cancelled-1",
            "[EmbedThumbnail] Adding thumbnail",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        mgr.apply_stdout_line(
            "job-cancelled-1",
            "[Metadata] Adding metadata",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        let updated = mgr
            .update_job_if_active("job-cancelled-1", |j| {
                j.status = JobStatus::Processing;
            })
            .await;
        assert!(!updated);

        let jobs = mgr.list_jobs().await;
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].status, JobStatus::Cancelled);
        assert_eq!(jobs[0].stage, "Cancelled");

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn finished_job_cap_evicts_oldest_finished_jobs_while_keeping_active() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-cap-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "nonexistent-ytdlp-test".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let make_job = |id: &str, status: JobStatus, ts: u64| DownloadJob {
            id: id.to_string(),
            owner_id: "u1".to_string(),
            url: "https://music.youtube.com/watch?v=123".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: id.to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
            status,
            stage: "Done".to_string(),
            percent: 100.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: ts,
            updated_at: ts,
        };

        // Insert 2 active jobs with very old timestamps
        mgr.insert_test_job(make_job("active-1", JobStatus::Downloading, 1))
            .await;
        mgr.insert_test_job(make_job("active-2", JobStatus::Queued, 2))
            .await;

        // Insert MAX_FINISHED_JOBS + 5 finished jobs with increasing timestamps
        for i in 0..(MAX_FINISHED_JOBS + 5) {
            let id = format!("fin-{i:03}");
            let status = match i % 3 {
                0 => JobStatus::Completed,
                1 => JobStatus::Failed,
                _ => JobStatus::Cancelled,
            };
            mgr.insert_test_job(make_job(&id, status, 100 + i as u64))
                .await;
        }
        // Trigger cap via update_job_if_active / insert_or_evict
        mgr.evict_finished_if_needed().await;

        let jobs = mgr.list_jobs().await;
        let ids: HashSet<String> = jobs.iter().map(|j| j.id.clone()).collect();
        assert_eq!(jobs.len(), MAX_FINISHED_JOBS + 2);
        assert!(ids.contains("active-1"));
        assert!(ids.contains("active-2"));
        for i in 0..5 {
            assert!(!ids.contains(&format!("fin-{i:03}")), "oldest finished job fin-{i:03} should be evicted");
        }
        for i in 5..(MAX_FINISHED_JOBS + 5) {
            assert!(ids.contains(&format!("fin-{i:03}")), "newer finished job fin-{i:03} should remain");
        }

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn finalize_staged_download_normalizes_lrc_and_avoids_collisions() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-stage-{}", Uuid::new_v4()));
        let target_dir = tmp.join("Artist").join("Album");
        let staging_dir = target_dir.join(".nr-tmp-job1");
        tokio::fs::create_dir_all(&staging_dir).await.unwrap();

        // Pre-existing Track.opus in target_dir causes collision
        tokio::fs::write(target_dir.join("Track.opus"), b"existing")
            .await
            .unwrap();

        let staged_audio = staging_dir.join("Track.opus");
        tokio::fs::write(&staged_audio, b"new-audio").await.unwrap();
        tokio::fs::write(staging_dir.join("Track.en-orig.lrc"), b"[00:01.00]hello")
            .await
            .unwrap();

        let dest = finalize_staged_download(&staged_audio, &staging_dir, &target_dir, true)
            .await
            .unwrap();

        assert_eq!(dest, target_dir.join("Track (1).opus"));
        assert_eq!(
            tokio::fs::read(&dest).await.unwrap(),
            b"new-audio"
        );
        assert_eq!(
            tokio::fs::read_to_string(target_dir.join("Track (1).lrc"))
                .await
                .unwrap(),
            "[00:01.00]hello"
        );
        assert_eq!(
            tokio::fs::read(target_dir.join("Track.opus"))
                .await
                .unwrap(),
            b"existing"
        );
        assert!(!staged_audio.exists());
        assert!(!staging_dir.join("Track.en-orig.lrc").exists());

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    fn make_candidate(artist: &str, album: &str, title: &str) -> SearchCandidate {
        SearchCandidate {
            id: Uuid::new_v4().to_string(),
            url: "https://music.youtube.com/watch?v=test".to_string(),
            raw_title: title.to_string(),
            uploader: Some(artist.to_string()),
            duration: Some(180.0),
            thumbnail: None,
            artist: artist.to_string(),
            album_artist: artist.to_string(),
            album: album.to_string(),
            title: title.to_string(),
            track_number: None,
            already_imported: false,
        }
    }

    #[test]
    fn derive_playlist_album_artist_handles_uniform_band_collabs_and_various() {
        // Uniform single artist
        let uniform = vec![
            make_candidate("Artist A", "Album A", "Track 1"),
            make_candidate("artist a", "Album A", "Track 2"),
        ];
        assert_eq!(derive_playlist_album_artist(&uniform, None), "Artist A");

        // Band name containing '&' is not split
        let band = vec![
            make_candidate("Above & Beyond", "Group Therapy", "Track 1"),
            make_candidate("Above & Beyond", "Group Therapy", "Track 2"),
        ];
        assert_eq!(derive_playlist_album_artist(&band, None), "Above & Beyond");

        // Dominant artist (>50%) with feat. / & collaborations
        let dominant = vec![
            make_candidate("Artist A", "Album A", "Track 1"),
            make_candidate("Artist A feat. Guest 1", "Album A", "Track 2"),
            make_candidate("Artist A & Guest 2", "Album A", "Track 3"),
            make_candidate("Guest 3", "Album A", "Track 4"),
        ];
        assert_eq!(derive_playlist_album_artist(&dominant, None), "Artist A");

        // Diverse multi-artist playlist falls back to Various Artists even if uploader is set
        let diverse = vec![
            make_candidate("Artist 1", "Album A", "Track 1"),
            make_candidate("Artist 2", "Album A", "Track 2"),
            make_candidate("Artist 3", "Album A", "Track 3"),
        ];
        assert_eq!(
            derive_playlist_album_artist(&diverse, Some("Some Channel")),
            "Various Artists"
        );

        // Two-track equal split without majority -> Various Artists
        let two_split = vec![
            make_candidate("Artist 1", "Album A", "Track 1"),
            make_candidate("Artist 2", "Album A", "Track 2"),
        ];
        assert_eq!(
            derive_playlist_album_artist(&two_split, None),
            "Various Artists"
        );

        // Unknown track artists with "Release - Topic" ignored -> Various Artists
        let unknown_release = vec![
            make_candidate("Unknown Artist", "Album A", "Track 1"),
            make_candidate("Unknown Artist", "Album A", "Track 2"),
        ];
        assert_eq!(
            derive_playlist_album_artist(&unknown_release, Some("Release - Topic")),
            "Various Artists"
        );
        assert_eq!(
            derive_playlist_album_artist(&unknown_release, Some("Artist Z - Topic")),
            "Artist Z"
        );
    }

    fn make_raw_item(
        id: &str,
        title: &str,
        uploader: Option<&str>,
        playlist_title: Option<&str>,
        playlist_index: u32,
    ) -> RawYtdlpItem {
        RawYtdlpItem {
            id: Some(id.to_string()),
            ie_key: Some("Youtube".to_string()),
            extractor_key: Some("Youtube".to_string()),
            extractor: Some("youtube".to_string()),
            url: None,
            webpage_url: Some(format!("https://music.youtube.com/watch?v={id}")),
            title: Some(title.to_string()),
            uploader: uploader.map(str::to_string),
            channel: None,
            artist: None,
            album_artist: None,
            album: None,
            track: None,
            duration: Some(200.0),
            thumbnail: None,
            thumbnails: None,
            playlist_title: playlist_title.map(str::to_string),
            playlist_uploader: None,
            playlist_channel: None,
            playlist_index: Some(playlist_index),
        }
    }

    #[test]
    fn build_inspect_result_unifies_album_artist_for_albums_and_playlists_but_not_automix() {
        // 1. Multi-artist playlist (PL...)
        let pl_url = "https://www.youtube.com/playlist?list=PL123456";
        let pl_info = classify_youtube_url(pl_url);
        let pl_items = vec![
            make_raw_item("v1", "Song 1", Some("Uploader 1 - Topic"), Some("Album A"), 1),
            make_raw_item("v2", "Song 2", Some("Uploader 2 - Topic"), Some("Album A"), 2),
            make_raw_item("v3", "Song 3", Some("Uploader 3 - Topic"), Some("Album A"), 3),
        ];
        let pl_res = build_inspect_result(pl_items, pl_url, "playlist", &pl_info, &HashSet::new());
        assert_eq!(pl_res.album_artist.as_deref(), Some("Various Artists"));
        assert_eq!(pl_res.items.len(), 3);
        assert_eq!(pl_res.items[0].artist, "Uploader 1");
        assert_eq!(pl_res.items[1].artist, "Uploader 2");
        assert_eq!(pl_res.items[2].artist, "Uploader 3");
        for item in &pl_res.items {
            assert_eq!(item.album, "Album A");
            assert_eq!(item.album_artist, "Various Artists");
        }

        // 2. YouTube Music album (OLAK5uy_...) with dominant artist, collab track, and - Topic dash title
        let olak_url = "https://music.youtube.com/playlist?list=OLAK5uy_abc123";
        let olak_info = classify_youtube_url(olak_url);
        let olak_items = vec![
            make_raw_item("a1", "Intro - Instrumental", Some("Artist A - Topic"), Some("Album - Album A"), 1),
            make_raw_item("a2", "Main Song", Some("Artist A - Topic"), Some("Album - Album A"), 2),
            make_raw_item("a3", "Collab Song", Some("Artist A & Guest - Topic"), Some("Album - Album A"), 3),
        ];
        let olak_res = build_inspect_result(olak_items, olak_url, "playlist", &olak_info, &HashSet::new());
        assert_eq!(olak_res.album_artist.as_deref(), Some("Artist A"));
        assert_eq!(olak_res.items[0].artist, "Artist A");
        assert_eq!(olak_res.items[0].title, "Intro - Instrumental");
        assert_eq!(olak_res.items[2].artist, "Artist A & Guest");
        for item in &olak_res.items {
            assert_eq!(item.album, "Album A");
            assert_eq!(item.album_artist, "Artist A");
        }

        // 3. YouTube Auto-Mix (Mix - ...) keeps per-track album_artist = artist
        let mix_url = "https://music.youtube.com/playlist?list=RDAMVMabc";
        let mix_info = classify_youtube_url(mix_url);
        let mix_items = vec![
            make_raw_item("m1", "Track One", Some("Artist One - Topic"), Some("Mix - Track One"), 1),
            make_raw_item("m2", "Track Two", Some("Artist Two - Topic"), Some("Mix - Track One"), 2),
        ];
        let mix_res = build_inspect_result(mix_items, mix_url, "playlist", &mix_info, &HashSet::new());
        assert_eq!(mix_res.album_artist, None);
        assert_eq!(mix_res.items[0].album_artist, "Artist One");
        assert_eq!(mix_res.items[1].album_artist, "Artist Two");
    }

    #[tokio::test]
    async fn apply_stdout_line_parses_channel_meta_and_normalizes_na() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-cmeta-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "yt-dlp".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );
        mgr.insert_test_job(DownloadJob {
            id: "job-cmeta".to_string(),
            owner_id: "u1".to_string(),
            url: "https://www.youtube.com/watch?v=123".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: "Song".to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
            status: JobStatus::Downloading,
            stage: "Downloading".to_string(),
            percent: 10.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: 100,
            updated_at: 100,
        })
        .await;

        let mut found_path = None;
        let mut channel_meta = None;
        let mut archive_skipped = false;
        mgr.apply_stdout_line(
            "job-cmeta",
            "CHANNEL_META|https://www.youtube.com/@Djo|NA|Djo Music|None",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;

        let parsed = channel_meta.expect("expected parsed channel meta");
        assert_eq!(parsed.channel_url.as_deref(), Some("https://www.youtube.com/@Djo"));
        assert_eq!(parsed.uploader_url, None);
        assert_eq!(parsed.channel.as_deref(), Some("Djo Music"));
        assert_eq!(parsed.uploader, None);

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn load_download_archive_handles_missing_file_comments_crlf_and_case() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-arch-{}", Uuid::new_v4()));
        let missing = tmp.join("does-not-exist.txt");
        assert!(load_download_archive(&missing).is_empty());

        std::fs::create_dir_all(&tmp).unwrap();
        let archive_path = tmp.join("ytdlp-archive.txt");
        std::fs::write(
            &archive_path,
            "\r\n# comment line\r\nYouTube  dQw4w9WgXcQ \r\nsoundcloud 12345\nmalformed_single_token\n",
        )
        .unwrap();

        let entries = load_download_archive(&archive_path);
        assert_eq!(entries.len(), 2);
        assert!(entries.contains(&("youtube".to_string(), "dQw4w9WgXcQ".to_string())));
        assert!(entries.contains(&("soundcloud".to_string(), "12345".to_string())));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn load_download_archive_async_reads_without_blocking_and_handles_missing() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-arch-async-{}", Uuid::new_v4()));
        assert!(load_download_archive_async(&tmp.join("missing.txt"))
            .await
            .is_empty());

        tokio::fs::create_dir_all(&tmp).await.unwrap();
        let archive_path = tmp.join("ytdlp-archive.txt");
        tokio::fs::write(&archive_path, "youtube abc123\n")
            .await
            .unwrap();
        let entries = load_download_archive_async(&archive_path).await;
        assert!(entries.contains(&("youtube".to_string(), "abc123".to_string())));

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn resolve_archive_entry_key_prefers_ie_key_ignores_youtubetab_and_falls_back_to_url() {
        assert_eq!(
            resolve_archive_entry_key(
                Some("Youtube"),
                Some("YoutubeTab"),
                None,
                Some("abc"),
                "https://www.youtube.com/watch?v=abc",
            ),
            Some(("youtube".to_string(), "abc".to_string()))
        );
        assert_eq!(
            resolve_archive_entry_key(
                None,
                Some("Youtube"),
                None,
                Some("xyz"),
                "https://www.youtube.com/watch?v=xyz",
            ),
            Some(("youtube".to_string(), "xyz".to_string()))
        );
        assert_eq!(
            resolve_archive_entry_key(
                None,
                Some("Soundcloud"),
                None,
                Some("999"),
                "https://soundcloud.com/artist/track",
            ),
            Some(("soundcloud".to_string(), "999".to_string()))
        );
        assert_eq!(
            resolve_archive_entry_key(
                None,
                Some("YoutubeTab"),
                None,
                Some("abc"),
                "https://music.youtube.com/watch?v=abc",
            ),
            Some(("youtube".to_string(), "abc".to_string()))
        );
        assert_eq!(
            resolve_archive_entry_key(
                Some("Youtube"),
                None,
                None,
                None,
                "https://www.youtube.com/watch?v=abc",
            ),
            None
        );
    }

    #[test]
    fn build_inspect_result_marks_already_imported_candidates_from_archive() {
        let pl_url = "https://www.youtube.com/playlist?list=PLarchive";
        let pl_info = classify_youtube_url(pl_url);
        let pl_items = vec![
            make_raw_item("v1", "Song 1", Some("Artist 1 - Topic"), Some("Album A"), 1),
            make_raw_item("v2", "Song 2", Some("Artist 1 - Topic"), Some("Album A"), 2),
        ];
        let mut archive = HashSet::new();
        archive.insert(("youtube".to_string(), "v1".to_string()));

        let res = build_inspect_result(pl_items, pl_url, "playlist", &pl_info, &archive);
        assert_eq!(res.items.len(), 2);
        assert!(res.items[0].already_imported);
        assert!(!res.items[1].already_imported);
    }

    #[tokio::test]
    async fn apply_stdout_line_detects_archive_skip_and_skipped_status_is_finished() {
        assert!(is_archive_skip_line(
            "[download] dQw4w9WgXcQ has already been recorded in the archive"
        ));
        assert!(!is_archive_skip_line("PROGRESS|50.0%|1.2MiB/s|00:02"));
        assert!(!is_archive_skip_line(
            "FINAL_PATH|/music/has already been recorded in the archive.opus"
        ));

        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-skip-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "yt-dlp".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let make_job = |id: &str, status: JobStatus| DownloadJob {
            id: id.to_string(),
            owner_id: "u1".to_string(),
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: "Song".to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
            status,
            stage: "Downloading".to_string(),
            percent: 0.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: 100,
            updated_at: 100,
        };

        mgr.insert_test_job(make_job("job-active", JobStatus::Downloading))
            .await;
        let mut found_path = None;
        let mut channel_meta = None;
        let mut archive_skipped = false;
        mgr.apply_stdout_line(
            "job-active",
            "FINAL_PATH|/music/has already been recorded in the archive.opus",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        assert_eq!(
            found_path.as_deref(),
            Some("/music/has already been recorded in the archive.opus")
        );
        assert!(!archive_skipped);

        mgr.apply_stdout_line(
            "job-active",
            "[download] dQw4w9WgXcQ has already been recorded in the archive",
            &mut found_path,
            &mut channel_meta,
            &mut archive_skipped,
        )
        .await;
        assert!(archive_skipped);

        mgr.insert_test_job(make_job("job-skip-clear", JobStatus::Skipped))
            .await;
        mgr.insert_test_job(make_job("job-skip-dismiss", JobStatus::Skipped))
            .await;

        assert!(mgr.cancel_for_user("job-skip-dismiss", "u1", false).await);
        assert!(!mgr
            .list_jobs()
            .await
            .iter()
            .any(|j| j.id == "job-skip-dismiss"));

        let cleared = mgr.clear_finished_for_user("u1", false).await;
        assert_eq!(cleared, 1);
        assert!(!mgr
            .list_jobs()
            .await
            .iter()
            .any(|j| j.id == "job-skip-clear"));

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_job_task_marks_archived_item_skipped_without_emitting_track_imported() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-runskip-{}", Uuid::new_v4()));
        let music_dir = tmp.join("music");
        let data_dir = tmp.join("data");
        tokio::fs::create_dir_all(&music_dir).await.unwrap();
        tokio::fs::create_dir_all(&data_dir).await.unwrap();

        let fake_ytdlp = tmp.join("fake-ytdlp.sh");
        tokio::fs::write(
            &fake_ytdlp,
            "#!/bin/sh\necho \"[download] dQw4w9WgXcQ has already been recorded in the archive\"\nexit 0\n",
        )
        .await
        .unwrap();
        std::fs::set_permissions(&fake_ytdlp, std::fs::Permissions::from_mode(0o755)).unwrap();

        let db = crate::db::Database::open(&data_dir).unwrap();
        let bus = EventBus::new();
        let mut bus_rx = bus.subscribe();
        let scanner = LibraryScanner::new(db, music_dir.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            music_dir.clone(),
            fake_ytdlp.to_string_lossy().into_owned(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        )
        .with_archive_path(data_dir.join("ytdlp-archive.txt"));

        let job = mgr
            .enqueue(
                EnqueueDownloadInput {
                    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
                    artist: "Rick Astley".to_string(),
                    album_artist: None,
                    album: "Whenever You Need Somebody".to_string(),
                    title: "Never Gonna Give You Up".to_string(),
                    track_number: None,
                    custom_subfolder: None,
                    thumbnail: None,
                    options: serde_json::from_str("{}").unwrap(),
                },
                "u1".to_string(),
            )
            .await
            .unwrap();

        let mut final_job = None;
        for _ in 0..40 {
            let list = mgr.list_jobs().await;
            if let Some(j) = list.into_iter().find(|j| j.id == job.id) {
                if !matches!(
                    j.status,
                    JobStatus::Queued | JobStatus::Downloading | JobStatus::Processing
                ) {
                    final_job = Some(j);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        let finished = final_job.expect("job should finish within timeout");
        assert_eq!(finished.status, JobStatus::Skipped);
        assert_eq!(finished.stage, "Already downloaded (skipped)");
        assert_eq!(finished.percent, 100.0);
        assert_eq!(finished.output_path, None);
        assert_eq!(finished.error, None);

        let target_dir = music_dir
            .join("Rick Astley")
            .join("Whenever You Need Somebody");
        if target_dir.exists() {
            for entry in std::fs::read_dir(&target_dir).unwrap() {
                let name = entry.unwrap().file_name().to_string_lossy().into_owned();
                assert!(
                    !name.starts_with(".nr-tmp-"),
                    "staging directory leaked: {name}"
                );
            }
        }

        while let Ok(ev) = bus_rx.try_recv() {
            assert!(
                !matches!(ev, ServerEvent::TrackImported { .. }),
                "unexpected TrackImported event for archived skip"
            );
        }

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn build_inspect_args_caps_automix_at_100_but_not_regular_playlists() {
        let url = "https://www.youtube.com/playlist?list=PL400tracks";

        let single = build_inspect_args(url, "single", false);
        assert!(single.contains(&"--no-playlist"));
        let single_end_idx = single
            .iter()
            .position(|a| *a == "--playlist-end")
            .expect("expected --playlist-end 1 for single mode");
        assert_eq!(single[single_end_idx + 1], "1");

        let automix = build_inspect_args(url, "playlist", true);
        assert!(automix.contains(&"--flat-playlist"));
        let idx = automix
            .iter()
            .position(|a| *a == "--playlist-end")
            .expect("expected --playlist-end for YouTube Auto-Mix");
        assert_eq!(automix[idx + 1], "100");

        let regular = build_inspect_args(url, "playlist", false);
        assert!(regular.contains(&"--flat-playlist"));
        let reg_idx = regular
            .iter()
            .position(|a| *a == "--playlist-end")
            .expect("expected generous --playlist-end cap for regular playlists");
        assert_eq!(regular[reg_idx + 1], "1000");
        assert_eq!(regular.last().copied(), Some(url));
    }

    #[tokio::test]
    async fn rejects_spoofed_final_path_without_nonce_and_parses_json_channel_meta_with_pipes() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-nonce-{}", Uuid::new_v4()));
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "yt-dlp".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let mut found_path = None;
        let mut channel_meta = None;
        let mut track_meta = None;
        let mut archive_skipped = false;

        mgr.apply_stdout_line_with_nonce(
            "job-nonce",
            Some("abc123nonce"),
            "abc123nonce:FINAL_PATH|/music/.nr-tmp-1/Track.opus",
            &mut found_path,
            &mut channel_meta,
            &mut track_meta,
            &mut archive_skipped,
        )
        .await;
        assert_eq!(found_path.as_deref(), Some("/music/.nr-tmp-1/Track.opus"));

        // Spoofed line without matching nonce must NOT overwrite found_path
        mgr.apply_stdout_line_with_nonce(
            "job-nonce",
            Some("abc123nonce"),
            "FINAL_PATH|/data/library.db",
            &mut found_path,
            &mut channel_meta,
            &mut track_meta,
            &mut archive_skipped,
        )
        .await;
        assert_eq!(found_path.as_deref(), Some("/music/.nr-tmp-1/Track.opus"));

        // JSON-encoded CHANNEL_META preserves pipe characters inside channel name
        mgr.apply_stdout_line_with_nonce(
            "job-nonce",
            Some("abc123nonce"),
            r#"abc123nonce:CHANNEL_META|"https://www.youtube.com/@Band"|null|"Band | Official"|"Band | Official""#,
            &mut found_path,
            &mut channel_meta,
            &mut track_meta,
            &mut archive_skipped,
        )
        .await;
        let meta = channel_meta.expect("expected parsed json channel meta");
        assert_eq!(meta.channel_url.as_deref(), Some("https://www.youtube.com/@Band"));
        assert_eq!(meta.uploader_url, None);
        assert_eq!(meta.channel.as_deref(), Some("Band | Official"));
        assert_eq!(meta.uploader.as_deref(), Some("Band | Official"));

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn finalize_staged_download_rejects_escape_outside_staging_dir() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-escape-{}", Uuid::new_v4()));
        let target_dir = tmp.join("Artist").join("Album");
        let staging_dir = target_dir.join(".nr-tmp-job1");
        tokio::fs::create_dir_all(&staging_dir).await.unwrap();

        let outside_file = tmp.join("secret.db");
        tokio::fs::write(&outside_file, b"sensitive").await.unwrap();

        let res = finalize_staged_download(&outside_file, &staging_dir, &target_dir, false).await;
        assert!(res.is_err(), "expected staging containment error");
        assert!(outside_file.exists(), "outside file must not be moved");

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn ssrf_blocks_new_ipv6_ipv4_single_label_and_dns_fail_closed() {
        for raw in [
            "http://[64:ff9b::127.0.0.1]/",
            "http://[::ffff:0:127.0.0.1]/",
            "http://[fec0::1]/",
            "http://[100::1]/",
            "http://198.18.0.1/",
            "http://240.0.0.1/",
            "http://redis:6379/",
            "http://navidrome:4533/",
        ] {
            assert!(
                assert_safe_remote_url(raw).is_err(),
                "expected SSRF block for {raw}"
            );
        }

        // Fail closed when DNS resolver returns an error
        let dns_err = validate_safe_remote_url_with_resolver("https://example.com/watch", |_, _| async {
            Err("dns failure".to_string())
        })
        .await;
        assert!(dns_err.is_err(), "expected fail-closed on DNS error");

        // Reject when DNS returns private IP
        let priv_res = validate_safe_remote_url_with_resolver("https://example.com/watch", |_, _| async {
            Ok(vec![IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5))])
        })
        .await;
        assert!(priv_res.is_err(), "expected block on private resolved IP");

        // Allow when DNS returns public IP
        let pub_res = validate_safe_remote_url_with_resolver("https://example.com/watch", |_, _| async {
            Ok(vec![IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34))])
        })
        .await;
        assert!(pub_res.is_ok(), "expected public IP to pass");
    }

    #[test]
    fn map_raw_item_preserves_explicit_artist_and_ignores_empty_strings() {
        let item = RawYtdlpItem {
            id: Some("vid1".to_string()),
            title: Some("Wait - Kygo Remix".to_string()),
            track: Some("   ".to_string()),
            artist: Some("M83".to_string()),
            album_artist: None,
            uploader: Some("M83 - Topic".to_string()),
            channel: None,
            album: Some("".to_string()),
            playlist_title: None,
            playlist_uploader: None,
            playlist_channel: None,
            playlist_index: None,
            duration: Some(200.0),
            thumbnail: None,
            thumbnails: None,
            webpage_url: Some("https://music.youtube.com/watch?v=vid1".to_string()),
            url: None,
            ie_key: Some("Youtube".to_string()),
            extractor_key: None,
            extractor: None,
        };
        let mapped = map_raw_item(item, None, Some("Fallback Album"), &HashSet::new());
        assert_eq!(mapped.artist, "M83");
        assert_eq!(mapped.title, "Wait - Kygo Remix");
        assert_eq!(mapped.album, "Fallback Album");
    }

    #[tokio::test]
    async fn apply_stdout_line_with_nonce_parses_track_meta_and_rejects_spoofed() {
        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-trackmeta-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let db = crate::db::Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db, tmp.clone(), bus.clone());
        let mgr = YtdlpJobManager::with_runtime(
            tmp.clone(),
            "yt-dlp".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );

        let mut found_path = None;
        let mut channel_meta = None;
        let mut track_meta = None;
        let mut archive_skipped = false;

        // Spoofed line without nonce is ignored
        mgr.apply_stdout_line_with_nonce(
            "job-tm",
            Some("nonce42"),
            r#"TRACK_META|"Fake"|"Fake"|"Fake"|null"#,
            &mut found_path,
            &mut channel_meta,
            &mut track_meta,
            &mut archive_skipped,
        )
        .await;
        assert!(track_meta.is_none());

        // Valid nonce line parses JSON strings including pipes and nulls
        mgr.apply_stdout_line_with_nonce(
            "job-tm",
            Some("nonce42"),
            r#"nonce42:TRACK_META|"Somewhere I Belong"|"Linkin Park"|"Meteora | Deluxe"|null"#,
            &mut found_path,
            &mut channel_meta,
            &mut track_meta,
            &mut archive_skipped,
        )
        .await;
        let tm = track_meta.expect("expected parsed track meta");
        assert_eq!(tm.track.as_deref(), Some("Somewhere I Belong"));
        assert_eq!(tm.artist.as_deref(), Some("Linkin Park"));
        assert_eq!(tm.album.as_deref(), Some("Meteora | Deluxe"));
        assert_eq!(tm.album_artist, None);

        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn ensure_fallback_tags_with_lofty_preserves_real_tags_and_art_and_fills_missing() {
        use lofty::picture::{MimeType, Picture, PictureType};
        use lofty::tag::{Accessor, Tag, TagExt, TagType};

        let tmp = std::env::temp_dir().join(format!("nd-ytdlp-lofty-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        let make_mp3 = |name: &str| -> PathBuf {
            let path = tmp.join(name);
            let mut frame = vec![0xFFu8, 0xFB, 0x90, 0x00];
            frame.resize(417, 0);
            let mut bytes = Vec::with_capacity(417 * 5);
            for _ in 0..5 {
                bytes.extend_from_slice(&frame);
            }
            std::fs::write(&path, &bytes).unwrap();
            path
        };

        // Case 1: Real YouTube Music album & artist + embedded cover art are preserved
        let real_path = make_mp3("real.mp3");
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Somewhere I Belong".to_string());
        tag.set_artist("Linkin Park".to_string());
        tag.set_album("Meteora".to_string());
        let cover_bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        tag.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(MimeType::Jpeg),
            None,
            cover_bytes.clone(),
        ));
        tag.save_to_path(&real_path, lofty::config::WriteOptions::default())
            .unwrap();

        let (aa, alb) = ensure_fallback_tags_with_lofty(
            &real_path,
            "Fallback Artist",
            "Various Artists",
            "Temproray",
            None,
        )
        .unwrap();
        assert_eq!(aa, "Linkin Park");
        assert_eq!(alb, "Meteora");

        let reread = lofty::probe::Probe::open(&real_path)
            .unwrap()
            .guess_file_type()
            .unwrap()
            .read()
            .unwrap();
        let rtag = reread.primary_tag().unwrap();
        assert_eq!(rtag.get_string(&ItemKey::AlbumTitle), Some("Meteora"));
        assert_eq!(rtag.get_string(&ItemKey::TrackArtist), Some("Linkin Park"));
        assert_eq!(rtag.get_string(&ItemKey::AlbumArtist), Some("Linkin Park"));
        assert_eq!(rtag.get_string(&ItemKey::FlagCompilation), None);
        assert_eq!(rtag.pictures().len(), 1);
        assert_eq!(rtag.pictures()[0].data(), cover_bytes.as_slice());

        // Case 2: Missing album & artist fall back to playlist metadata and set compilation=1
        let fallback_path = make_mp3("fallback.mp3");
        let mut tag2 = Tag::new(TagType::Id3v2);
        tag2.set_title("Ambient Jam".to_string());
        tag2.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(MimeType::Jpeg),
            None,
            cover_bytes.clone(),
        ));
        tag2.save_to_path(&fallback_path, lofty::config::WriteOptions::default())
            .unwrap();

        let (aa2, alb2) = ensure_fallback_tags_with_lofty(
            &fallback_path,
            "Uploader Artist",
            "Various Artists",
            "Chill Mix",
            None,
        )
        .unwrap();
        assert_eq!(aa2, "Various Artists");
        assert_eq!(alb2, "Chill Mix");

        let reread2 = lofty::probe::Probe::open(&fallback_path)
            .unwrap()
            .guess_file_type()
            .unwrap()
            .read()
            .unwrap();
        let rtag2 = reread2.primary_tag().unwrap();
        assert_eq!(rtag2.get_string(&ItemKey::AlbumTitle), Some("Chill Mix"));
        assert_eq!(rtag2.get_string(&ItemKey::TrackArtist), Some("Uploader Artist"));
        assert_eq!(rtag2.get_string(&ItemKey::AlbumArtist), Some("Various Artists"));
        assert_eq!(rtag2.get_string(&ItemKey::FlagCompilation), Some("1"));
        assert_eq!(rtag2.pictures().len(), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
