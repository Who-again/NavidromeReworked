use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, oneshot, Mutex, RwLock, Semaphore};
use url::{Host, Url};
use uuid::Uuid;

use crate::db::now_iso;
use crate::metadata::{
    build_ytdlp_args, classify_youtube_url, clean_playlist_album_title, clean_youtube_metadata,
    resolve_output_directory, sanitize_path_segment, YtdlpMetadataOverrides, YtdlpPresetOptions,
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
    pub album: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_number: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    pub is_playlist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playlist_title: Option<String>,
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
    url: Option<String>,
    webpage_url: Option<String>,
    title: Option<String>,
    uploader: Option<String>,
    channel: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    track: Option<String>,
    duration: Option<f64>,
    thumbnail: Option<String>,
    thumbnails: Option<Vec<RawThumbnail>>,
    playlist_title: Option<String>,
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
        || (o[0] == 198 && o[1] == 51 && o[2] == 100) // 198.51.100.0/24 TEST-NET-2
        || (o[0] == 203 && o[1] == 0 && o[2] == 113) // 203.0.113.0/24 TEST-NET-3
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
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (seg[0] & 0xfe00) == 0xfc00 // fc00::/7 ULA
        || (seg[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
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

pub async fn validate_safe_remote_url(raw_url: &str) -> Result<String, String> {
    let safe = assert_safe_remote_url(raw_url)?;
    let parsed = Url::parse(&safe).map_err(|_| "Invalid URL".to_string())?;
    if let Some(Host::Domain(domain)) = parsed.host() {
        let clean = domain.trim_end_matches('.');
        let port = parsed.port_or_known_default().unwrap_or(443);
        if let Ok(addrs) = tokio::net::lookup_host((clean, port)).await {
            for addr in addrs {
                if is_forbidden_ip(addr.ip()) {
                    return Err("URL resolves to a restricted network address".to_string());
                }
            }
        }
    }
    Ok(safe)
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

async fn run_command_collect(
    bin: &str,
    args: &[&str],
    timeout_dur: Duration,
) -> Result<(i32, String, String), String> {
    let mut cmd = build_hidden_command(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child = cmd.spawn().map_err(|e| format!("Failed to spawn {bin}: {e}"))?;
    let output = tokio::time::timeout(timeout_dur, child.wait_with_output())
        .await
        .map_err(|_| format!("{bin} timed out after {}s", timeout_dur.as_secs()))?
        .map_err(|e| format!("{bin} execution error: {e}"))?;

    let code = output.status.code().unwrap_or(1);
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    Ok((code, stdout, stderr))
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

fn map_raw_item(
    item: RawYtdlpItem,
    fallback_url: Option<&str>,
    fallback_album: Option<&str>,
) -> SearchCandidate {
    let raw_title = item
        .track
        .as_deref()
        .or(item.title.as_deref())
        .unwrap_or("Untitled")
        .to_string();
    let uploader = item
        .artist
        .as_deref()
        .or(item.uploader.as_deref())
        .or(item.channel.as_deref())
        .map(str::to_string);

    let album_hint = item.album.as_deref().or(fallback_album);
    let cleaned = clean_youtube_metadata(&raw_title, uploader.as_deref(), album_hint);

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

    SearchCandidate {
        id: item.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        url: resolved_url,
        raw_title,
        uploader,
        duration: item.duration,
        thumbnail,
        artist: cleaned.artist,
        album: cleaned.album,
        title: cleaned.title,
        track_number: item.playlist_index.filter(|&idx| idx > 0),
    }
}

pub async fn search_youtube(
    ytdlp_bin: &str,
    query: &str,
    limit: usize,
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

    let items = stdout
        .lines()
        .filter(|line| line.trim_start().starts_with('{'))
        .filter_map(|line| serde_json::from_str::<RawYtdlpItem>(line).ok())
        .map(|raw| map_raw_item(raw, None, None))
        .collect();

    Ok(items)
}

pub async fn inspect_url(
    ytdlp_bin: &str,
    raw_url: &str,
    mode: InspectMode,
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

    let args: Vec<&str> = if effective_mode == "single" {
        vec![
            "--dump-json",
            "--no-playlist",
            "--no-warnings",
            "--skip-download",
            safe_url.as_str(),
        ]
    } else {
        vec![
            "--dump-json",
            "--flat-playlist",
            "--playlist-end",
            "100",
            "--no-warnings",
            "--skip-download",
            safe_url.as_str(),
        ]
    };

    let (code, stdout, stderr) =
        run_command_collect(ytdlp_bin, &args, Duration::from_secs(30)).await?;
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

    let playlist_title = if effective_mode == "playlist" {
        parsed_items.first().and_then(|i| i.playlist_title.clone())
    } else {
        None
    };
    let fallback_album = if effective_mode == "playlist" {
        clean_playlist_album_title(playlist_title.as_deref())
    } else {
        None
    };

    let items: Vec<SearchCandidate> = parsed_items
        .into_iter()
        .map(|raw| map_raw_item(raw, Some(&safe_url), fallback_album.as_deref()))
        .collect();

    Ok(InspectResult {
        is_playlist: effective_mode == "playlist" && (items.len() > 1 || playlist_title.is_some()),
        playlist_title,
        mode: effective_mode,
        has_playlist: info.has_playlist,
        is_auto_mix: info.is_auto_mix,
        is_album_playlist: info.is_album_playlist,
        items,
    })
}

/// Normalizes yt-dlp language-tagged `.lrc` sidecars (e.g. `Track.en-orig.lrc`, `Track.en.lrc`)
/// into a single `Track.lrc` file matching Navidrome's sidecar convention.
pub async fn normalize_synced_lyrics_file(audio_file_path: &Path) -> Option<PathBuf> {
    let dir = audio_file_path.parent()?;
    let stem = audio_file_path.file_stem()?.to_string_lossy().into_owned();
    let exact_name = format!("{stem}.lrc");
    let exact_lower = exact_name.to_ascii_lowercase();
    let prefix_lower = format!("{stem}.").to_ascii_lowercase();

    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    let mut candidates = Vec::new();
    let mut has_exact = false;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_ascii_lowercase();
        if lower == exact_lower {
            has_exact = true;
        } else if lower.starts_with(&prefix_lower) && lower.ends_with(".lrc") {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDownloadInput {
    pub url: String,
    pub artist: String,
    pub album: String,
    pub title: String,
    pub track_number: Option<u32>,
    pub custom_subfolder: Option<String>,
    pub thumbnail: Option<String>,
    pub options: YtdlpPresetOptions,
}

#[derive(Clone)]
pub struct YtdlpJobManager {
    jobs: Arc<RwLock<HashMap<String, DownloadJob>>>,
    cancel_senders: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
    semaphore: Arc<Semaphore>,
    events_tx: broadcast::Sender<JobEvent>,
    music_library_path: PathBuf,
    ytdlp_bin: String,
    ffmpeg_bin: String,
    internal_navidrome_url: Option<String>,
    scanner: Option<LibraryScanner>,
    event_bus: Option<EventBus>,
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
            semaphore: Arc::new(Semaphore::new(2)),
            events_tx,
            music_library_path,
            ytdlp_bin,
            ffmpeg_bin,
            internal_navidrome_url,
            scanner: Some(scanner),
            event_bus: Some(event_bus),
        }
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
                }
                JobStatus::Completed | JobStatus::Failed | JobStatus::Cancelled => {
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
                let is_finished = matches!(
                    job.status,
                    JobStatus::Completed | JobStatus::Failed | JobStatus::Cancelled
                );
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

    async fn update_job<F>(&self, job_id: &str, f: F)
    where
        F: FnOnce(&mut DownloadJob),
    {
        let maybe_updated = {
            let mut map = self.jobs.write().await;
            if let Some(job) = map.get_mut(job_id) {
                f(job);
                job.updated_at = now_ms();
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(job) = maybe_updated {
            self.emit_job(&job);
        }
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
            self.update_job(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(e);
            })
            .await;
            return;
        }

        let target_dir = match resolve_output_directory(
            &self.music_library_path,
            job_snapshot.options.organize_by_artist_album,
            &job_snapshot.artist,
            &job_snapshot.album,
            job_snapshot.custom_subfolder.as_deref(),
        ) {
            Ok(dir) => dir,
            Err(e) => {
                self.update_job(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.stage = "Failed".to_string();
                    j.error = Some(e);
                })
                .await;
                return;
            }
        };

        if let Err(e) = tokio::fs::create_dir_all(&target_dir).await {
            self.update_job(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(format!("Unable to create output directory: {e}"));
            })
            .await;
            return;
        }

        let safe_title = sanitize_path_segment(&job_snapshot.title, "Track");
        let output_template = target_dir
            .join(format!("{safe_title}.%(ext)s"))
            .to_string_lossy()
            .into_owned();

        let ffmpeg_bin = self.ffmpeg_bin.clone();
        let metadata = YtdlpMetadataOverrides {
            title: job_snapshot.title.clone(),
            artist: job_snapshot.artist.clone(),
            album: job_snapshot.album.clone(),
            album_artist: Some(job_snapshot.artist.clone()),
            track_number: job_snapshot.track_number,
        };
        let args = build_ytdlp_args(
            &job_snapshot.url,
            &output_template,
            Some(&ffmpeg_bin),
            &job_snapshot.options,
            Some(&metadata),
        );

        self.update_job(&job_id, |j| {
            j.status = JobStatus::Downloading;
            j.stage = "Starting download".to_string();
        })
        .await;

        let mut cmd = build_hidden_command(&self.ytdlp_bin);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                self.update_job(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.stage = "Failed".to_string();
                    j.error = Some(format!("Failed to start yt-dlp: {e}"));
                })
                .await;
                return;
            }
        };

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        self.cancel_senders
            .lock()
            .await
            .insert(job_id.clone(), cancel_tx);

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let stderr_handle = tokio::spawn(async move {
            let mut collected = Vec::new();
            if let Some(err) = stderr {
                let mut reader = BufReader::new(err).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let trimmed = line.trim().to_string();
                    if !trimmed.is_empty() {
                        collected.push(trimmed);
                    }
                }
            }
            collected
        });

        let mut detected_path: Option<String> = None;
        let manager_for_lines = self.clone();
        let job_id_lines = job_id.clone();

        let stdout_task = async {
            let out = stdout?;
            let mut found_path: Option<String> = None;
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }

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

                    manager_for_lines
                        .update_job(&job_id_lines, |j| {
                            if let Some(p) = pct {
                                j.percent = p;
                            }
                            j.speed = speed;
                            j.eta = eta;
                            j.stage = "Downloading audio".to_string();
                        })
                        .await;
                } else if let Some(rest) = trimmed.strip_prefix("FINAL_PATH|") {
                    let p = rest.trim();
                    if !p.is_empty() {
                        found_path = Some(p.to_string());
                    }
                } else if trimmed.contains("[ExtractAudio]") || trimmed.contains("[ffmpeg]") {
                    manager_for_lines
                        .update_job(&job_id_lines, |j| {
                            j.status = JobStatus::Processing;
                            j.stage = "Converting audio".to_string();
                            j.percent = 95.0;
                        })
                        .await;
                } else if trimmed.contains("[EmbedThumbnail]") {
                    manager_for_lines
                        .update_job(&job_id_lines, |j| {
                            j.status = JobStatus::Processing;
                            j.stage = "Embedding cover art".to_string();
                            j.percent = 97.0;
                        })
                        .await;
                } else if trimmed.contains("[Metadata]") {
                    manager_for_lines
                        .update_job(&job_id_lines, |j| {
                            j.status = JobStatus::Processing;
                            j.stage = "Writing metadata".to_string();
                            j.percent = 98.0;
                        })
                        .await;
                }
            }
            found_path
        };

        let mut cancelled_mid_run = false;
        tokio::select! {
            p = stdout_task => {
                detected_path = p;
            }
            _ = &mut cancel_rx => {
                cancelled_mid_run = true;
                let _ = child.start_kill();
            }
        }

        let exit_status = child.wait().await;
        self.cancel_senders.lock().await.remove(&job_id);
        let stderr_lines = stderr_handle.await.unwrap_or_default();

        if cancelled_mid_run || self.is_cancelled(&job_id).await {
            return;
        }

        let code = exit_status.ok().and_then(|s| s.code()).unwrap_or(1);
        if code != 0 {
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
            self.update_job(&job_id, |j| {
                j.status = JobStatus::Failed;
                j.stage = "Failed".to_string();
                j.error = Some(err_msg);
            })
            .await;
            return;
        }

        if let (Some(ref final_path), true) = (&detected_path, job_snapshot.options.write_synced_lyrics) {
            normalize_synced_lyrics_file(Path::new(final_path)).await;
        }

        if let (Some(ref final_path), true, Some(ref scanner)) = (
            &detected_path,
            job_snapshot.options.auto_scan,
            &self.scanner,
        ) {
            if let Ok(indexed) = scanner.index_single_file(Path::new(final_path)).await {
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

        self.update_job(&job_id, |j| {
            j.status = JobStatus::Completed;
            j.stage = "Imported to library".to_string();
            j.percent = 100.0;
            j.speed = None;
            j.eta = None;
            j.output_path = detected_path;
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
        assert!(!tmp.join("PAPARAZZI.en-orig.lrc").exists());
        assert!(!tmp.join("PAPARAZZI.en.lrc").exists());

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
}
