use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::watch;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::artist_art::{ArtistArtService, ArtistCacheStats};
use crate::config::AppConfig;
use crate::db::{Database, DbMaintenanceStats};
use crate::metadata::normalize_lexical;
use crate::scanner::LibraryScanner;
use crate::subsonic::media;
use crate::ytdlp::{JobStatus, YtdlpJobManager};

pub const SETTING_MAX_CONCURRENT_DOWNLOADS: &str = "runtime.max_concurrent_downloads";
pub const SETTING_MAX_CONCURRENT_TRANSCODES: &str = "runtime.max_concurrent_transcodes";
pub const SETTING_SCAN_INTERVAL_SECS: &str = "runtime.scan_interval_secs";
pub const SETTING_ARTIST_ART_EXTERNAL_LOOKUP: &str = "runtime.artist_art_external_lookup";

pub const ALLOWED_SCAN_INTERVALS: &[u64] = &[0, 900, 3600, 21600, 86400];
const MAX_ARCHIVE_RESPONSE_ENTRIES: usize = 500;
const MAX_BACKUP_BYTES: u64 = 512 * 1024 * 1024;
const STAGING_DIR_PREFIX: &str = ".nr-tmp-";

#[derive(Clone)]
pub struct MaintenanceState {
    pub config: AppConfig,
    pub db: Database,
    pub scanner: LibraryScanner,
    pub jobs: YtdlpJobManager,
    pub artist_art: Arc<ArtistArtService>,
    pub started_at: Instant,
    pub scan_interval_tx: Arc<watch::Sender<u64>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceDto {
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcurrencyStatsDto {
    pub active: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobQueueStatsDto {
    pub active: usize,
    pub queued: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheDirStatsDto {
    pub files: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSettingsDto {
    pub max_concurrent_downloads: usize,
    pub max_concurrent_transcodes: usize,
    pub scan_interval_secs: u64,
    pub artist_art_external_lookup: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsResponse {
    pub uptime_secs: u64,
    pub ytdlp_available: bool,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
    pub data_dir_writable: bool,
    pub music_library_writable: bool,
    pub data_dir_disk: Option<DiskSpaceDto>,
    pub music_library_disk: Option<DiskSpaceDto>,
    pub download_concurrency: ConcurrencyStatsDto,
    pub transcode_concurrency: ConcurrencyStatsDto,
    pub jobs: JobQueueStatsDto,
    pub cover_cache: CacheDirStatsDto,
    pub artist_cache: ArtistCacheStats,
    pub db: DbMaintenanceStats,
    pub runtime_settings: RuntimeSettingsDto,
}

#[derive(Debug, Deserialize)]
struct ArchiveQuery {
    q: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DeleteArchiveQuery {
    entry: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SaveCookiesBody {
    content: String,
}

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

enum BackupError {
    TooLarge(String),
    Internal(String),
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn parse_bool_setting(raw: &str) -> Option<bool> {
    let normalized = raw.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "true" | "1" => Some(true),
        "false" | "0" => Some(false),
        _ => None,
    }
}

pub fn validate_runtime_settings(settings: &RuntimeSettingsDto) -> Result<(), &'static str> {
    if !(1..=8).contains(&settings.max_concurrent_downloads) {
        return Err("maxConcurrentDownloads must be between 1 and 8");
    }
    if !(1..=8).contains(&settings.max_concurrent_transcodes) {
        return Err("maxConcurrentTranscodes must be between 1 and 8");
    }
    if !ALLOWED_SCAN_INTERVALS.contains(&settings.scan_interval_secs) {
        return Err("scanIntervalSecs must be one of 0, 900, 3600, 21600, or 86400");
    }
    Ok(())
}

/// Loads persisted runtime settings from `app_settings` and applies them live.
/// Returns the persisted `scan_interval_secs` (defaulting to `0` if unset or invalid).
pub fn apply_persisted_runtime_settings(
    db: &Database,
    jobs: &YtdlpJobManager,
    artist_art: &ArtistArtService,
) -> u64 {
    if let Ok(Some(raw)) = db.get_server_setting(SETTING_MAX_CONCURRENT_DOWNLOADS) {
        if let Ok(limit) = raw.trim().parse::<usize>() {
            if (1..=8).contains(&limit) {
                jobs.set_max_concurrent_downloads(limit);
            }
        }
    }

    if let Ok(Some(raw)) = db.get_server_setting(SETTING_MAX_CONCURRENT_TRANSCODES) {
        if let Ok(limit) = raw.trim().parse::<usize>() {
            if (1..=8).contains(&limit) {
                media::set_max_concurrent_transcodes(limit);
            }
        }
    }

    if let Ok(Some(raw)) = db.get_server_setting(SETTING_ARTIST_ART_EXTERNAL_LOOKUP) {
        if let Some(enabled) = parse_bool_setting(&raw) {
            artist_art.set_external_lookup_enabled(enabled);
        }
    }

    if let Ok(Some(raw)) = db.get_server_setting(SETTING_SCAN_INTERVAL_SECS) {
        if let Ok(interval) = raw.trim().parse::<u64>() {
            if ALLOWED_SCAN_INTERVALS.contains(&interval) {
                return interval;
            }
        }
    }

    0
}

pub fn maintenance_router(state: MaintenanceState) -> Router {
    Router::new()
        .route("/diagnostics", get(diagnostics_handler))
        .route("/runtime-settings", put(update_runtime_settings_handler))
        .route("/archive", get(get_archive_handler).delete(delete_archive_handler))
        .route("/archive/export", get(export_archive_handler))
        .route(
            "/cookies",
            get(get_cookies_handler)
                .put(save_cookies_handler)
                .delete(delete_cookies_handler),
        )
        .route("/clean-staging", post(clean_staging_handler))
        .route("/cancel-all-jobs", post(cancel_all_jobs_handler))
        .route("/force-rescan", post(force_rescan_handler))
        .route("/purge-cover-cache", post(purge_cover_cache_handler))
        .route("/clear-artist-misses", post(clear_artist_misses_handler))
        .route("/purge-artist-cache", post(purge_artist_cache_handler))
        .route("/optimize-db", post(optimize_db_handler))
        .route("/backup-db", get(backup_db_handler))
        .with_state(state)
}

pub fn filter_archive_entries(entries: Vec<String>, query: Option<&str>) -> (usize, Vec<String>) {
    let needle = query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let mut filtered: Vec<String> = match needle {
        Some(q) => entries
            .into_iter()
            .filter(|entry| entry.to_lowercase().contains(&q))
            .collect(),
        None => entries,
    };

    let total = filtered.len();
    filtered.truncate(MAX_ARCHIVE_RESPONSE_ENTRIES);
    (total, filtered)
}

pub fn parse_df_pk_output(output: &str) -> Option<(u64, u64)> {
    let data_line = output.lines().skip(1).find(|line| !line.trim().is_empty())?;
    let parts: Vec<&str> = data_line.split_whitespace().collect();
    if parts.len() < 6 {
        return None;
    }

    for idx in (3..parts.len().saturating_sub(1)).rev() {
        let is_pct = parts[idx]
            .strip_suffix('%')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if !is_pct {
            continue;
        }
        let (Ok(total_kib), Ok(_used_kib), Ok(avail_kib)) = (
            parts[idx - 3].parse::<u64>(),
            parts[idx - 2].parse::<u64>(),
            parts[idx - 1].parse::<u64>(),
        ) else {
            continue;
        };
        return Some((
            avail_kib.saturating_mul(1024),
            total_kib.saturating_mul(1024),
        ));
    }

    None
}

async fn probe_disk_space(path: &Path) -> Option<DiskSpaceDto> {
    #[cfg(unix)]
    {
        use std::process::Stdio;
        use std::time::Duration;
        use tokio::process::Command;

        let target = tokio::fs::canonicalize(path)
            .await
            .unwrap_or_else(|_| path.to_path_buf());
        if target.to_string_lossy().starts_with('-') {
            return None;
        }

        let mut cmd = Command::new("df");
        cmd.arg("-Pk")
            .arg(&target)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let child = cmd.spawn().ok()?;
        let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let (free_bytes, total_bytes) = parse_df_pk_output(&stdout)?;
        Some(DiskSpaceDto {
            free_bytes,
            total_bytes,
        })
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

async fn is_dir_writable(path: &Path) -> bool {
    if tokio::fs::create_dir_all(path).await.is_err() {
        return false;
    }
    let probe = path.join(format!(".nr-probe-{}", Uuid::new_v4()));
    if tokio::fs::write(&probe, b"").await.is_err() {
        return false;
    }
    let _ = tokio::fs::remove_file(&probe).await;
    true
}

fn cover_cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("cache").join("covers")
}

fn scan_cover_cache_stats(cache_dir: &Path) -> CacheDirStatsDto {
    let Ok(read_dir) = std::fs::read_dir(cache_dir) else {
        return CacheDirStatsDto { files: 0, bytes: 0 };
    };
    let mut files = 0u64;
    let mut bytes = 0u64;
    for entry in read_dir.flatten() {
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            continue;
        }
        files += 1;
        bytes = bytes.saturating_add(meta.len());
    }
    CacheDirStatsDto { files, bytes }
}

pub fn purge_cover_cache_dir(cache_dir: &Path) -> Result<(u64, u64), String> {
    if !cache_dir.exists() {
        return Ok((0, 0));
    }
    let canon_dir = std::fs::canonicalize(cache_dir)
        .map_err(|e| format!("Failed to resolve cover cache directory: {e}"))?;
    let read_dir = std::fs::read_dir(&canon_dir)
        .map_err(|e| format!("Failed to read cover cache directory: {e}"))?;

    let mut removed_files = 0u64;
    let mut freed_bytes = 0u64;
    for entry_res in read_dir {
        let Ok(entry) = entry_res else {
            continue;
        };
        let path = entry.path();
        if path.parent() != Some(canon_dir.as_path()) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            continue;
        }
        let Ok(canon_file) = std::fs::canonicalize(&path) else {
            continue;
        };
        if canon_file.parent() != Some(canon_dir.as_path()) {
            continue;
        }
        let size = meta.len();
        match std::fs::remove_file(&canon_file) {
            Ok(()) => {
                removed_files += 1;
                freed_bytes = freed_bytes.saturating_add(size);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Failed to remove cached cover file: {e}")),
        }
    }

    Ok((removed_files, freed_bytes))
}

fn dir_regular_file_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    for entry in WalkDir::new(dir).follow_links(false).into_iter().flatten() {
        let ft = entry.file_type();
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

pub fn clean_staging_dirs(
    music_root: &Path,
    active_staging_names: &HashSet<String>,
) -> Result<(u64, u64), String> {
    if !music_root.exists() {
        return Ok((0, 0));
    }
    let lex_root = normalize_lexical(music_root);
    let canon_root = std::fs::canonicalize(music_root)
        .map_err(|e| format!("Failed to resolve music library path: {e}"))?;

    let mut targets: Vec<(PathBuf, u64)> = Vec::new();
    let mut it = WalkDir::new(&lex_root).follow_links(false).into_iter();
    while let Some(entry_res) = it.next() {
        let Ok(entry) = entry_res else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let ft = entry.file_type();
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if !name.starts_with(STAGING_DIR_PREFIX) {
            continue;
        }
        it.skip_current_dir();
        if active_staging_names.contains(name.as_ref()) {
            continue;
        }

        let raw_path = entry.path();
        let lex_path = normalize_lexical(raw_path);
        if !lex_path.starts_with(&lex_root) || lex_path == lex_root {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(raw_path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            continue;
        }
        let Ok(canon_path) = std::fs::canonicalize(raw_path) else {
            continue;
        };
        if !canon_path.starts_with(&canon_root) || canon_path == canon_root {
            continue;
        }
        let bytes = dir_regular_file_bytes(&canon_path);
        targets.push((canon_path, bytes));
    }

    let mut removed_count = 0u64;
    let mut freed_bytes = 0u64;
    for (path, bytes) in targets {
        match std::fs::remove_dir_all(&path) {
            Ok(()) => {
                removed_count += 1;
                freed_bytes = freed_bytes.saturating_add(bytes);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(format!(
                    "Failed to remove staging directory {}: {e}",
                    path.display()
                ));
            }
        }
    }

    Ok((removed_count, freed_bytes))
}

async fn diagnostics_handler(State(state): State<MaintenanceState>) -> Response {
    let data_dir = state.config.data_dir.clone();
    let music_dir = state.config.music_library_path.clone();
    let cover_dir = cover_cache_dir(&data_dir);
    let db = state.db.clone();
    let artist_art = state.artist_art.clone();

    let (sys_status, data_dir_writable, data_dir_disk, music_library_disk, job_counts) = tokio::join!(
        state.jobs.system_status(),
        is_dir_writable(&data_dir),
        probe_disk_space(&data_dir),
        probe_disk_space(&music_dir),
        state.jobs.active_and_queued_counts(),
    );

    let blocking = tokio::task::spawn_blocking(move || {
        let cover_cache = scan_cover_cache_stats(&cover_dir);
        let artist_cache = artist_art.cache_stats();
        let db_stats = db.db_maintenance_stats()?;
        Ok::<_, String>((cover_cache, artist_cache, db_stats))
    })
    .await;

    let (cover_cache, artist_cache, db_stats) = match blocking {
        Ok(Ok(vals)) => vals,
        Ok(Err(err)) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    };

    let (dl_active, dl_limit) = state.jobs.download_concurrency_stats();
    let (tc_active, tc_limit) = media::transcode_concurrency_stats();
    let scan_interval_secs = *state.scan_interval_tx.borrow();
    let artist_art_external_lookup = state.artist_art.is_external_lookup_enabled();

    Json(DiagnosticsResponse {
        uptime_secs: state.started_at.elapsed().as_secs(),
        ytdlp_available: sys_status.ytdlp_available,
        ytdlp_version: sys_status.ytdlp_version,
        ffmpeg_available: sys_status.ffmpeg_available,
        ffmpeg_version: sys_status.ffmpeg_version,
        data_dir_writable,
        music_library_writable: sys_status.music_library_writable,
        data_dir_disk,
        music_library_disk,
        download_concurrency: ConcurrencyStatsDto {
            active: dl_active,
            limit: dl_limit,
        },
        transcode_concurrency: ConcurrencyStatsDto {
            active: tc_active,
            limit: tc_limit,
        },
        jobs: JobQueueStatsDto {
            active: job_counts.0,
            queued: job_counts.1,
        },
        cover_cache,
        artist_cache,
        db: db_stats,
        runtime_settings: RuntimeSettingsDto {
            max_concurrent_downloads: dl_limit,
            max_concurrent_transcodes: tc_limit,
            scan_interval_secs,
            artist_art_external_lookup,
        },
    })
    .into_response()
}

async fn update_runtime_settings_handler(
    State(state): State<MaintenanceState>,
    Json(body): Json<RuntimeSettingsDto>,
) -> Response {
    if let Err(msg) = validate_runtime_settings(&body) {
        return api_error(StatusCode::BAD_REQUEST, msg);
    }

    let db = state.db.clone();
    let to_persist = body.clone();
    let persist_res = tokio::task::spawn_blocking(move || {
        db.set_server_setting(
            SETTING_MAX_CONCURRENT_DOWNLOADS,
            &to_persist.max_concurrent_downloads.to_string(),
        )?;
        db.set_server_setting(
            SETTING_MAX_CONCURRENT_TRANSCODES,
            &to_persist.max_concurrent_transcodes.to_string(),
        )?;
        db.set_server_setting(
            SETTING_SCAN_INTERVAL_SECS,
            &to_persist.scan_interval_secs.to_string(),
        )?;
        db.set_server_setting(
            SETTING_ARTIST_ART_EXTERNAL_LOOKUP,
            if to_persist.artist_art_external_lookup {
                "true"
            } else {
                "false"
            },
        )?;
        Ok::<(), String>(())
    })
    .await;

    match persist_res {
        Ok(Ok(())) => {}
        Ok(Err(err)) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }

    state
        .jobs
        .set_max_concurrent_downloads(body.max_concurrent_downloads);
    media::set_max_concurrent_transcodes(body.max_concurrent_transcodes);
    state
        .artist_art
        .set_external_lookup_enabled(body.artist_art_external_lookup);
    let _ = state.scan_interval_tx.send(body.scan_interval_secs);

    Json(body).into_response()
}

async fn get_cookies_handler(State(state): State<MaintenanceState>) -> Response {
    Json(state.jobs.cookies_status().await).into_response()
}

async fn save_cookies_handler(
    State(state): State<MaintenanceState>,
    Json(body): Json<SaveCookiesBody>,
) -> Response {
    match state.jobs.save_uploaded_cookies(&body.content).await {
        Ok(status) => Json(status).into_response(),
        Err(err) => api_error(StatusCode::BAD_REQUEST, err),
    }
}

async fn delete_cookies_handler(State(state): State<MaintenanceState>) -> Response {
    match state.jobs.clear_uploaded_cookies().await {
        Ok(removed) => {
            let status = state.jobs.cookies_status().await;
            Json(json!({ "removed": removed, "status": status })).into_response()
        }
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn get_archive_handler(
    State(state): State<MaintenanceState>,
    Query(query): Query<ArchiveQuery>,
) -> Response {
    match state.jobs.read_archive_entries().await {
        Ok(all_entries) => {
            let (total, entries) = filter_archive_entries(all_entries, query.q.as_deref());
            Json(json!({ "total": total, "entries": entries })).into_response()
        }
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn delete_archive_handler(
    State(state): State<MaintenanceState>,
    Query(query): Query<DeleteArchiveQuery>,
) -> Response {
    match query.entry {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return api_error(StatusCode::BAD_REQUEST, "Archive entry must not be empty");
            }
            match state.jobs.remove_archive_entry(trimmed).await {
                Ok(true) => Json(json!({ "removed": 1 })).into_response(),
                Ok(false) => api_error(StatusCode::NOT_FOUND, "Archive entry not found"),
                Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
            }
        }
        None => match state.jobs.clear_archive().await {
            Ok(removed) => Json(json!({ "removed": removed })).into_response(),
            Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        },
    }
}

async fn export_archive_handler(State(state): State<MaintenanceState>) -> Response {
    match state.jobs.read_archive_raw().await {
        Ok(raw) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"ytdlp-archive.txt\"",
                ),
                (header::CACHE_CONTROL, "no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            raw,
        )
            .into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn clean_staging_handler(State(state): State<MaintenanceState>) -> Response {
    let active_staging_names: HashSet<String> = state
        .jobs
        .list_jobs()
        .await
        .into_iter()
        .filter(|job| matches!(job.status, JobStatus::Downloading | JobStatus::Processing))
        .map(|job| format!("{STAGING_DIR_PREFIX}{}", job.id))
        .collect();

    let music_root = state.config.music_library_path.clone();
    match tokio::task::spawn_blocking(move || clean_staging_dirs(&music_root, &active_staging_names))
        .await
    {
        Ok(Ok((removed_count, freed_bytes))) => Json(json!({
            "removedCount": removed_count,
            "freedBytes": freed_bytes,
        }))
        .into_response(),
        Ok(Err(err)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

async fn cancel_all_jobs_handler(State(state): State<MaintenanceState>) -> Json<serde_json::Value> {
    let cancelled = state.jobs.cancel_all_active().await;
    Json(json!({ "cancelled": cancelled }))
}

async fn force_rescan_handler(State(state): State<MaintenanceState>) -> Response {
    match state.scanner.start_background_force_scan().await {
        Ok(started) => Json(json!({ "started": started })).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn purge_cover_cache_handler(State(state): State<MaintenanceState>) -> Response {
    let dir = cover_cache_dir(&state.config.data_dir);
    match tokio::task::spawn_blocking(move || purge_cover_cache_dir(&dir)).await {
        Ok(Ok((removed_files, freed_bytes))) => Json(json!({
            "removedFiles": removed_files,
            "freedBytes": freed_bytes,
        }))
        .into_response(),
        Ok(Err(err)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

async fn clear_artist_misses_handler(State(state): State<MaintenanceState>) -> Response {
    let artist_art = state.artist_art.clone();
    match tokio::task::spawn_blocking(move || artist_art.clear_negative_cache()).await {
        Ok(Ok(removed)) => Json(json!({ "removed": removed })).into_response(),
        Ok(Err(err)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

async fn purge_artist_cache_handler(State(state): State<MaintenanceState>) -> Response {
    let artist_art = state.artist_art.clone();
    match tokio::task::spawn_blocking(move || artist_art.purge_all_cache()).await {
        Ok(Ok(removed)) => Json(json!({ "removed": removed })).into_response(),
        Ok(Err(err)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

async fn optimize_db_handler(State(state): State<MaintenanceState>) -> Response {
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || {
        db.optimize_database()?;
        db.db_maintenance_stats()
    })
    .await
    {
        Ok(Ok(stats)) => Json(stats).into_response(),
        Ok(Err(err)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

async fn backup_db_handler(State(state): State<MaintenanceState>) -> Response {
    let db = state.db.clone();
    let res = tokio::task::spawn_blocking(move || {
        let tmp_path = std::env::temp_dir().join(format!("nr-backup-{}.db", Uuid::new_v4()));
        let guard = TempFileGuard(tmp_path.clone());
        db.vacuum_backup_into(&tmp_path)
            .map_err(BackupError::Internal)?;
        let meta = std::fs::metadata(&tmp_path)
            .map_err(|e| BackupError::Internal(format!("Failed to stat backup file: {e}")))?;
        if meta.len() > MAX_BACKUP_BYTES {
            return Err(BackupError::TooLarge(
                "Database backup exceeds 512 MiB download limit".to_string(),
            ));
        }
        let bytes = std::fs::read(&tmp_path)
            .map_err(|e| BackupError::Internal(format!("Failed to read backup file: {e}")))?;
        drop(guard);
        Ok::<Vec<u8>, BackupError>(bytes)
    })
    .await;

    match res {
        Ok(Ok(bytes)) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/x-sqlite3"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"navidrome-reworked-backup.db\"",
                ),
                (header::CACHE_CONTROL, "no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(BackupError::TooLarge(err))) => api_error(StatusCode::PAYLOAD_TOO_LARGE, err),
        Ok(Err(BackupError::Internal(err))) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Task failed: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::EventBus;

    #[test]
    fn clean_staging_dirs_removes_orphans_skips_active_and_ignores_symlinks() {
        let tmp = std::env::temp_dir().join(format!("nr-maint-stage-{}", Uuid::new_v4()));
        let music = tmp.join("music");
        let outside = tmp.join("outside");
        let orphan = music.join("Artist").join(".nr-tmp-orphan");
        let active = music.join("Artist").join(".nr-tmp-active");
        let album = music.join("Artist").join("Real Album");
        let outside_nested = outside.join(".nr-tmp-nested");

        std::fs::create_dir_all(&orphan).unwrap();
        std::fs::create_dir_all(&active).unwrap();
        std::fs::create_dir_all(&album).unwrap();
        std::fs::create_dir_all(&outside_nested).unwrap();

        std::fs::write(orphan.join("partial.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(active.join("live.bin"), vec![0u8; 50]).unwrap();
        std::fs::write(album.join("track.mp3"), b"audio").unwrap();
        std::fs::write(outside.join("secret.txt"), b"keep").unwrap();
        std::fs::write(outside_nested.join("keep.bin"), b"keep").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, music.join(".nr-tmp-symlink")).unwrap();
            std::os::unix::fs::symlink(&outside, music.join("link-outside")).unwrap();
        }

        let mut active_set = HashSet::new();
        active_set.insert(".nr-tmp-active".to_string());

        let (removed, freed) = clean_staging_dirs(&music, &active_set).unwrap();
        assert_eq!(removed, 1);
        assert_eq!(freed, 100);
        assert!(!orphan.exists());
        assert!(active.exists());
        assert!(album.join("track.mp3").exists());
        assert!(outside.join("secret.txt").exists());
        assert!(outside_nested.join("keep.bin").exists());
        #[cfg(unix)]
        assert!(std::fs::symlink_metadata(music.join(".nr-tmp-symlink")).is_ok());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn clean_staging_dirs_missing_root_returns_zero() {
        let missing = std::env::temp_dir().join(format!("nr-maint-missing-{}", Uuid::new_v4()));
        let (removed, freed) = clean_staging_dirs(&missing, &HashSet::new()).unwrap();
        assert_eq!((removed, freed), (0, 0));
    }

    #[test]
    fn filter_archive_entries_filters_case_insensitively_and_caps_at_500() {
        let mut entries = Vec::with_capacity(600);
        for i in 0..600 {
            if i % 2 == 0 {
                entries.push(format!("youtube vid_{i:03}"));
            } else {
                entries.push(format!("SoundCloud tr_{i:03}"));
            }
        }

        let (total_all, capped_all) = filter_archive_entries(entries.clone(), None);
        assert_eq!(total_all, 600);
        assert_eq!(capped_all.len(), 500);

        let (total_ws, capped_ws) = filter_archive_entries(entries.clone(), Some("   "));
        assert_eq!(total_ws, 600);
        assert_eq!(capped_ws.len(), 500);

        let (total_yt, filtered_yt) = filter_archive_entries(entries, Some("YOUTUBE"));
        assert_eq!(total_yt, 300);
        assert_eq!(filtered_yt.len(), 300);
        assert!(filtered_yt.iter().all(|e| e.starts_with("youtube ")));
    }

    #[test]
    fn purge_cover_cache_dir_removes_regular_files_only() {
        let tmp = std::env::temp_dir().join(format!("nr-maint-cover-{}", Uuid::new_v4()));
        let covers = tmp.join("cache").join("covers");
        let outside = tmp.join("outside.img");
        let subdir = covers.join("nested");
        std::fs::create_dir_all(&subdir).unwrap();
        std::fs::write(&outside, b"keep-me").unwrap();
        std::fs::write(covers.join("a_1_300"), vec![1u8; 40]).unwrap();
        std::fs::write(covers.join("b_2_600"), vec![2u8; 60]).unwrap();
        std::fs::write(subdir.join("inner"), b"keep-dir").unwrap();

        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, covers.join("link_3_300")).unwrap();

        let stats = scan_cover_cache_stats(&covers);
        assert_eq!(stats.files, 2);
        assert_eq!(stats.bytes, 100);

        let (removed, freed) = purge_cover_cache_dir(&covers).unwrap();
        assert_eq!(removed, 2);
        assert_eq!(freed, 100);
        assert!(outside.exists());
        assert!(subdir.join("inner").exists());
        #[cfg(unix)]
        assert!(std::fs::symlink_metadata(covers.join("link_3_300")).is_ok());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parse_df_pk_output_handles_standard_spaced_and_malformed() {
        let standard = "\
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/sda1        100000000  40000000  60000000      40% /music
";
        assert_eq!(
            parse_df_pk_output(standard),
            Some((60_000_000 * 1024, 100_000_000 * 1024))
        );

        let spaced_fs = "\
Filesystem     1024-blocks      Used Available Capacity Mounted on
nas box:/my share  2048  512  1536  25% /mnt/my music
";
        assert_eq!(
            parse_df_pk_output(spaced_fs),
            Some((1536 * 1024, 2048 * 1024))
        );

        assert_eq!(parse_df_pk_output(""), None);
        assert_eq!(parse_df_pk_output("Filesystem 1024-blocks\n"), None);
        assert_eq!(parse_df_pk_output("hdr\n/dev/x - - - - /\n"), None);
    }

    #[test]
    fn validate_runtime_settings_enforces_bounds_and_allowed_intervals() {
        let valid = RuntimeSettingsDto {
            max_concurrent_downloads: 4,
            max_concurrent_transcodes: 2,
            scan_interval_secs: 3600,
            artist_art_external_lookup: true,
        };
        assert!(validate_runtime_settings(&valid).is_ok());

        for allowed in [0, 900, 3600, 21600, 86400] {
            let mut s = valid.clone();
            s.scan_interval_secs = allowed;
            assert!(validate_runtime_settings(&s).is_ok());
        }

        let mut bad = valid.clone();
        bad.max_concurrent_downloads = 0;
        assert!(validate_runtime_settings(&bad).is_err());

        let mut bad = valid.clone();
        bad.max_concurrent_downloads = 9;
        assert!(validate_runtime_settings(&bad).is_err());

        let mut bad = valid.clone();
        bad.max_concurrent_transcodes = 0;
        assert!(validate_runtime_settings(&bad).is_err());

        let mut bad = valid.clone();
        bad.max_concurrent_transcodes = 9;
        assert!(validate_runtime_settings(&bad).is_err());

        let mut bad = valid;
        bad.scan_interval_secs = 1800;
        assert!(validate_runtime_settings(&bad).is_err());
    }

    #[test]
    fn apply_persisted_runtime_settings_loads_values_and_defaults_scan_interval() {
        let tmp = std::env::temp_dir().join(format!("nr-maint-settings-{}", Uuid::new_v4()));
        let data_dir = tmp.join("data");
        let music_dir = tmp.join("music");
        std::fs::create_dir_all(&music_dir).unwrap();

        let db = Database::open(&data_dir).unwrap();
        let bus = EventBus::new();
        let scanner = LibraryScanner::new(db.clone(), music_dir.clone(), bus.clone());
        let jobs = YtdlpJobManager::with_runtime(
            music_dir,
            "yt-dlp".to_string(),
            "ffmpeg".to_string(),
            None,
            scanner,
            bus,
        );
        let artist_art = ArtistArtService::new(data_dir, "yt-dlp".to_string(), false);

        let default_interval = apply_persisted_runtime_settings(&db, &jobs, &artist_art);
        assert_eq!(default_interval, 0);

        db.set_server_setting(SETTING_MAX_CONCURRENT_DOWNLOADS, "5")
            .unwrap();
        db.set_server_setting(SETTING_MAX_CONCURRENT_TRANSCODES, "6")
            .unwrap();
        db.set_server_setting(SETTING_SCAN_INTERVAL_SECS, "21600")
            .unwrap();
        db.set_server_setting(SETTING_ARTIST_ART_EXTERNAL_LOOKUP, "true")
            .unwrap();

        struct TranscodeLimitGuard(usize);
        impl Drop for TranscodeLimitGuard {
            fn drop(&mut self) {
                media::set_max_concurrent_transcodes(self.0);
            }
        }

        let _transcode_guard = TranscodeLimitGuard(media::transcode_concurrency_stats().1);
        let loaded_interval = apply_persisted_runtime_settings(&db, &jobs, &artist_art);
        assert_eq!(loaded_interval, 21600);
        assert_eq!(jobs.download_concurrency_stats().1, 5);
        assert_eq!(media::transcode_concurrency_stats().1, 6);
        assert!(artist_art.is_external_lookup_enabled());

        drop(_transcode_guard);
        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
