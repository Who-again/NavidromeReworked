use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::{Accessor, ItemKey};
use rayon::prelude::*;
use regex::Regex;
use serde::Serialize;
use tokio::sync::RwLock;
use walkdir::WalkDir;

use crate::db::{
    deterministic_id, normalize_sort_key, now_iso, ContributorRef, Database, ItemGenre,
    SongFileInfo, UpsertTrackData,
};
use crate::plugins::{EventBus, ServerEvent};

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "opus", "ogg", "m4a", "aac", "wav", "aiff", "aif", "wv", "wma", "webm",
];

const FOLDER_ART_BASES: &[&str] = &["cover", "folder", "front", "album"];
const ARTIST_ART_BASES: &[&str] = &["artist"];
const FOLDER_ART_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanStatusSnapshot {
    pub scanning: bool,
    pub count: usize,
    pub folder_count: usize,
    pub last_scan: Option<String>,
}

#[derive(Debug, Clone)]
pub struct IndexedTrackSummary {
    pub song_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub rel_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLineDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<u64>,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuredLyricsDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<i64>,
    pub synced: bool,
    pub line: Vec<LyricLineDto>,
}

#[derive(Clone)]
pub struct LibraryScanner {
    db: Database,
    music_library_path: PathBuf,
    event_bus: EventBus,
    scanning_flag: Arc<AtomicBool>,
    status: Arc<RwLock<ScanStatusSnapshot>>,
    recently_indexed_paths: Arc<std::sync::Mutex<HashSet<String>>>,
    scan_commit_lock: Arc<std::sync::Mutex<()>>,
}

impl LibraryScanner {
    pub fn new(db: Database, music_library_path: PathBuf, event_bus: EventBus) -> Self {
        let (count, folder_count) = db.library_counts().unwrap_or((0, 0));
        Self {
            db,
            music_library_path,
            event_bus,
            scanning_flag: Arc::new(AtomicBool::new(false)),
            status: Arc::new(RwLock::new(ScanStatusSnapshot {
                scanning: false,
                count,
                folder_count,
                last_scan: None,
            })),
            recently_indexed_paths: Arc::new(std::sync::Mutex::new(HashSet::new())),
            scan_commit_lock: Arc::new(std::sync::Mutex::new(())),
        }
    }

    pub fn music_library_path(&self) -> &Path {
        &self.music_library_path
    }

    pub fn db(&self) -> &Database {
        &self.db
    }

    pub async fn status(&self) -> ScanStatusSnapshot {
        self.status.read().await.clone()
    }

    pub async fn start_background_scan(&self) -> ScanStatusSnapshot {
        if self
            .scanning_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
            {
                let mut guard = self.status.write().await;
                guard.scanning = true;
            }
            let scanner = self.clone();
            tokio::spawn(async move {
                let _ = scanner.execute_scan_internal_with_guard(flag_guard, false).await;
            });
        }
        self.status().await
    }

    pub async fn start_background_force_scan(&self) -> Result<bool, String> {
        if self
            .scanning_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
            {
                let mut guard = self.status.write().await;
                guard.scanning = true;
            }
            let scanner = self.clone();
            tokio::spawn(async move {
                let _ = scanner.execute_scan_internal_with_guard(flag_guard, true).await;
            });
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub async fn run_scan_with_options(&self, force: bool) -> Result<usize, String> {
        if self
            .scanning_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(self.status().await.count);
        }
        let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
        {
            let mut guard = self.status.write().await;
            guard.scanning = true;
        }
        let scanner = self.clone();
        let snapshot = tokio::spawn(async move {
            scanner
                .execute_scan_internal_with_guard(flag_guard, force)
                .await
        })
        .await
        .map_err(|e| format!("Scan task join error: {e}"))??;
        Ok(snapshot.count)
    }

    pub async fn run_full_scan(&self) -> Result<ScanStatusSnapshot, String> {
        if self
            .scanning_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(self.status().await);
        }
        let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
        {
            let mut guard = self.status.write().await;
            guard.scanning = true;
        }
        let scanner = self.clone();
        let handle = tokio::spawn(async move {
            scanner.execute_scan_internal_with_guard(flag_guard, false).await
        });
        handle
            .await
            .map_err(|e| format!("Scan task join error: {e}"))?
    }

    #[cfg(test)]
    async fn execute_scan_internal(&self) -> Result<ScanStatusSnapshot, String> {
        let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
        self.execute_scan_internal_with_guard(flag_guard, false).await
    }

    async fn execute_scan_internal_with_guard(
        &self,
        flag_guard: ScanFlagGuard,
        force: bool,
    ) -> Result<ScanStatusSnapshot, String> {
        if let Ok(mut recent) = self.recently_indexed_paths.lock() {
            recent.clear();
        }
        let db = self.db.clone();
        let root = self.music_library_path.clone();
        let recently_indexed = self.recently_indexed_paths.clone();
        let commit_lock = self.scan_commit_lock.clone();
        self.execute_scan_with_guard(flag_guard, move || {
            scan_directory_blocking(&db, &root, Some(&recently_indexed), Some(&commit_lock), force)
        })
        .await
    }

    #[cfg(test)]
    async fn execute_scan_with<F>(&self, scan_fn: F) -> Result<ScanStatusSnapshot, String>
    where
        F: FnOnce() -> Result<(usize, usize, usize), String> + Send + 'static,
    {
        let flag_guard = ScanFlagGuard(self.scanning_flag.clone());
        self.execute_scan_with_guard(flag_guard, scan_fn).await
    }

    async fn execute_scan_with_guard<F>(
        &self,
        flag_guard: ScanFlagGuard,
        scan_fn: F,
    ) -> Result<ScanStatusSnapshot, String>
    where
        F: FnOnce() -> Result<(usize, usize, usize), String> + Send + 'static,
    {
        let join_res = tokio::task::spawn_blocking(scan_fn).await;
        let res = match join_res {
            Ok(inner) => inner,
            Err(e) => {
                let mut guard = self.status.write().await;
                guard.scanning = false;
                drop(flag_guard);
                return Err(format!("Scan task join error: {e}"));
            }
        };

        let finished_at = now_iso();
        match res {
            Ok((song_count, folder_count, changed)) => {
                let snapshot = {
                    let mut guard = self.status.write().await;
                    guard.scanning = false;
                    guard.count = song_count;
                    guard.folder_count = folder_count;
                    guard.last_scan = Some(finished_at.clone());
                    guard.clone()
                };
                drop(flag_guard);
                self.event_bus.emit(ServerEvent::ScanCompleted {
                    song_count,
                    folder_count,
                    added_or_updated: changed,
                    timestamp: finished_at,
                });
                Ok(snapshot)
            }
            Err(e) => {
                let mut guard = self.status.write().await;
                guard.scanning = false;
                drop(flag_guard);
                Err(e)
            }
        }
    }

    pub async fn index_single_file(&self, abs_path: &Path) -> Result<IndexedTrackSummary, String> {
        let db = self.db.clone();
        let root = self.music_library_path.clone();
        let path_owned = abs_path.to_path_buf();
        let recently_indexed = self.recently_indexed_paths.clone();
        let commit_lock = self.scan_commit_lock.clone();

        let (track, counts) = tokio::task::spawn_blocking(move || {
            let parsed = parse_audio_file(&root, &path_owned, None)?;
            let _commit_guard = commit_lock
                .lock()
                .map_err(|e| format!("Scan commit lock poisoned: {e}"))?;
            if let Ok(mut recent) = recently_indexed.lock() {
                recent.insert(parsed.rel_path.clone());
            }
            let counts = db.upsert_single_track(&parsed)?;
            Ok::<_, String>((parsed, counts))
        })
        .await
        .map_err(|e| format!("Single-file index task failed: {e}"))??;

        {
            let mut guard = self.status.write().await;
            guard.count = counts.0;
            guard.folder_count = counts.1;
            guard.last_scan = Some(now_iso());
        }

        let summary = IndexedTrackSummary {
            song_id: track.song_id,
            title: track.title,
            artist: track.artist_name,
            album: track.album_name,
            rel_path: track.rel_path,
        };
        Ok(summary)
    }
}

struct PendingScanFile {
    abs_path: PathBuf,
    rel_str: String,
    size: u64,
    mtime_ms: i64,
    folder_art: Option<String>,
    artist_art: Option<String>,
}

fn scan_directory_blocking(
    db: &Database,
    root: &Path,
    recently_indexed: Option<&std::sync::Mutex<HashSet<String>>>,
    commit_lock: Option<&std::sync::Mutex<()>>,
    force: bool,
) -> Result<(usize, usize, usize), String> {
    if !root.exists() {
        return Ok(db.commit_scan_changes(&[], &HashSet::new(), false)?
            .into_with_changed(0));
    }

    let existing = db.existing_song_signatures()?;
    let mut seen_rel_paths = HashSet::new();
    let mut to_parse: Vec<PendingScanFile> = Vec::new();
    let mut folder_art_cache: HashMap<PathBuf, Option<String>> = HashMap::new();
    let mut artist_art_cache: HashMap<PathBuf, Option<String>> = HashMap::new();

    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0 || !is_hidden_or_temp(e.file_name().to_string_lossy().as_ref())
        })
    {
        let entry = match entry {
            Ok(e) => e,
            Err(err) => {
                if err.depth() == 0 || err.path() == Some(root) {
                    return Err(format!(
                        "Failed to read music library root {}: {err}",
                        root.display()
                    ));
                }
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let abs_path = entry.path();
        if !is_supported_audio(abs_path) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len();
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let Ok(rel) = abs_path.strip_prefix(root) else {
            continue;
        };
        let rel_str = normalize_rel_path(rel);
        seen_rel_paths.insert(rel_str.clone());

        let folder_art = match abs_path.parent() {
            Some(parent) => folder_art_cache
                .entry(parent.to_path_buf())
                .or_insert_with(|| find_folder_art_rel(root, parent))
                .clone(),
            None => None,
        };
        let artist_art = match abs_path.parent() {
            Some(parent) => artist_art_cache
                .entry(parent.to_path_buf())
                .or_insert_with(|| find_artist_art_rel(root, parent))
                .clone(),
            None => None,
        };

        let unchanged = existing
            .get(&rel_str)
            .map(|prev| {
                prev.size == size
                    && prev.mtime_ms == mtime_ms
                    && prev.folder_art_path == folder_art
                    && prev.artist_art_path == artist_art
            })
            .unwrap_or(false);
        if !force && unchanged {
            continue;
        }

        let _ = (size, mtime_ms, rel_str);
        to_parse.push(PendingScanFile {
            abs_path: abs_path.to_path_buf(),
            rel_str: String::new(),
            size,
            mtime_ms,
            folder_art,
            artist_art,
        });
    }

    let parsed: Vec<UpsertTrackData> = to_parse
        .par_iter()
        .filter_map(|item| {
            let _ = (&item.rel_str, item.size, item.mtime_ms);
            parse_audio_file_with_art(
                root,
                &item.abs_path,
                item.folder_art.clone(),
                Some(item.artist_art.clone()),
            )
            .ok()
        })
        .collect();

    let changed = parsed.len();
    let _commit_guard = match commit_lock {
        Some(lock) => Some(lock.lock().map_err(|e| format!("Scan commit lock poisoned: {e}"))?),
        None => None,
    };
    if let Some(recent_lock) = recently_indexed {
        if let Ok(mut recent) = recent_lock.lock() {
            for rel in recent.drain() {
                seen_rel_paths.insert(rel);
            }
        }
    }
    let (song_count, folder_count) = db.commit_scan_changes(&parsed, &seen_rel_paths, true)?;
    Ok((song_count, folder_count, changed))
}

struct ScanFlagGuard(Arc<AtomicBool>);

impl Drop for ScanFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

trait TupleExt {
    fn into_with_changed(self, changed: usize) -> (usize, usize, usize);
}

impl TupleExt for (usize, usize) {
    fn into_with_changed(self, changed: usize) -> (usize, usize, usize) {
        (self.0, self.1, changed)
    }
}

fn is_hidden_or_temp(name: &str) -> bool {
    if name == "." || name == ".." {
        return false;
    }
    name.starts_with('.')
        || name.ends_with(".part")
        || name.ends_with(".ytdl")
        || name.ends_with(".tmp")
}

pub fn is_supported_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn normalize_rel_path(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

fn content_type_for_suffix(suffix: &str) -> &'static str {
    match suffix {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "opus" => "audio/opus",
        "ogg" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav",
        "aiff" | "aif" => "audio/aiff",
        "wv" => "audio/wavpack",
        "wma" => "audio/x-ms-wma",
        "webm" => "audio/webm",
        _ => "application/octet-stream",
    }
}

fn find_matching_art_rel(root: &Path, dir: &Path, bases: &[&str]) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best_rank: Option<(usize, PathBuf)> = None;
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(ext) = p.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        let stem_l = stem.to_ascii_lowercase();
        let ext_l = ext.to_ascii_lowercase();
        let Some(base_idx) = bases.iter().position(|b| *b == stem_l) else {
            continue;
        };
        let Some(ext_idx) = FOLDER_ART_EXTS.iter().position(|e| *e == ext_l) else {
            continue;
        };
        let rank = base_idx * 10 + ext_idx;
        if best_rank.as_ref().map(|(r, _)| rank < *r).unwrap_or(true) {
            best_rank = Some((rank, p));
        }
    }
    best_rank.and_then(|(_, p)| p.strip_prefix(root).ok().map(normalize_rel_path))
}

pub fn find_folder_art_rel(root: &Path, dir: &Path) -> Option<String> {
    find_matching_art_rel(root, dir, FOLDER_ART_BASES)
}

pub fn find_artist_art_rel(root: &Path, dir: &Path) -> Option<String> {
    if dir != root && dir.starts_with(root) {
        if let Some(found) = find_matching_art_rel(root, dir, ARTIST_ART_BASES) {
            return Some(found);
        }
    }
    if let Some(parent) = dir.parent() {
        if parent != root && parent.starts_with(root) {
            return find_matching_art_rel(root, parent, ARTIST_ART_BASES);
        }
    }
    None
}

fn clean_opt(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn parse_rg_db(raw: &str) -> Option<f64> {
    let token = raw.split_whitespace().next()?;
    token.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn parse_rg_peak(raw: &str) -> Option<f64> {
    raw.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn strip_track_prefix(stem: &str) -> (Option<u32>, String) {
    let mut chars = stem.char_indices().peekable();
    let mut digits = String::new();
    while let Some(&(_, c)) = chars.peek() {
        if c.is_ascii_digit() && digits.len() < 3 {
            digits.push(c);
            chars.next();
        } else {
            break;
        }
    }
    if !digits.is_empty() {
        let rest_start = chars.peek().map(|&(i, _)| i).unwrap_or(stem.len());
        let rest = &stem[rest_start..];
        let trimmed = rest.trim_start();
        for sep in ["-", ".", "_"] {
            if let Some(after) = trimmed.strip_prefix(sep) {
                let title = after.trim();
                if !title.is_empty() {
                    return (digits.parse::<u32>().ok(), title.to_string());
                }
            }
        }
    }
    (None, stem.trim().to_string())
}

pub fn parse_audio_file(
    music_root: &Path,
    abs_path: &Path,
    precomputed_folder_art: Option<String>,
) -> Result<UpsertTrackData, String> {
    parse_audio_file_with_art(music_root, abs_path, precomputed_folder_art, None)
}

pub fn parse_audio_file_with_art(
    music_root: &Path,
    abs_path: &Path,
    precomputed_folder_art: Option<String>,
    precomputed_artist_art: Option<Option<String>>,
) -> Result<UpsertTrackData, String> {
    let meta = std::fs::metadata(abs_path)
        .map_err(|e| format!("Failed to stat {}: {e}", abs_path.display()))?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let rel = abs_path
        .strip_prefix(music_root)
        .map_err(|_| format!("File {} escapes library root", abs_path.display()))?;
    let rel_path = normalize_rel_path(rel);
    let parent_dir = rel
        .parent()
        .map(normalize_rel_path)
        .unwrap_or_default();

    let suffix = abs_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "bin".to_string());
    let content_type = content_type_for_suffix(&suffix).to_string();

    let folder_art_path = match precomputed_folder_art {
        Some(v) => Some(v),
        None => abs_path.parent().and_then(|d| find_folder_art_rel(music_root, d)),
    };
    let artist_art_path = match precomputed_artist_art {
        Some(v) => v,
        None => abs_path.parent().and_then(|d| find_artist_art_rel(music_root, d)),
    };

    let stem = abs_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Track");
    let (fname_track, fname_title) = strip_track_prefix(stem);

    // Derive fallback artist/album from directory hierarchy
    let rel_comps: Vec<String> = rel
        .parent()
        .map(|p| {
            p.iter()
                .map(|c| c.to_string_lossy().trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let fallback_album = rel_comps
        .last()
        .cloned()
        .unwrap_or_else(|| "Singles".to_string());
    let fallback_artist = if rel_comps.len() >= 2 {
        rel_comps[rel_comps.len() - 2].clone()
    } else {
        "Unknown Artist".to_string()
    };

    let mut title = fname_title;
    let mut artist_list: Vec<String> = Vec::new();
    let mut album_artist_list: Vec<String> = Vec::new();
    let mut album_name = fallback_album;
    let mut track = fname_track;
    let mut disc_number: Option<u32> = None;
    let mut year: Option<u32> = None;
    let mut genre_list: Vec<String> = Vec::new();
    let mut comment: Option<String> = None;
    let mut bpm: Option<u32> = None;
    let mut is_compilation = false;
    let mut rg_track_gain: Option<f64> = None;
    let mut rg_album_gain: Option<f64> = None;
    let mut rg_track_peak: Option<f64> = None;
    let mut rg_album_peak: Option<f64> = None;
    let mut has_embedded_art = false;
    let mut duration = 0u32;
    let mut bit_rate: Option<u32> = None;
    let mut bit_depth: Option<u32> = None;
    let mut sampling_rate: Option<u32> = None;
    let mut channel_count: Option<u32> = None;

    if let Ok(tagged) = lofty::read_from_path(abs_path) {
        let props = tagged.properties();
        duration = props.duration().as_secs() as u32;
        bit_rate = props.audio_bitrate();
        bit_depth = props.bit_depth().map(u32::from);
        sampling_rate = props.sample_rate();
        channel_count = props.channels().map(u32::from);

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            has_embedded_art = !tag.pictures().is_empty();
            if let Some(t) = clean_opt(tag.title().as_deref()) {
                title = t;
            }
            if let Some(al) = clean_opt(tag.album().as_deref()) {
                album_name = al;
            }
            if let Some(tr) = tag.track() {
                track = Some(tr);
            }
            if let Some(d) = tag.disk() {
                disc_number = Some(d);
            }
            if let Some(y) = tag.year() {
                if y > 0 {
                    year = Some(y);
                }
            }
            if let Some(c) = clean_opt(tag.comment().as_deref()) {
                comment = Some(c);
            }
            if let Some(g) = clean_opt(tag.genre().as_deref()) {
                for part in g.split(&[';', ','][..]) {
                    let pt = part.trim();
                    if !pt.is_empty() && !genre_list.iter().any(|x| x.eq_ignore_ascii_case(pt)) {
                        genre_list.push(pt.to_string());
                    }
                }
            }

            for raw_ar in tag.get_strings(&ItemKey::TrackArtist) {
                for part in raw_ar.split(';') {
                    let pt = part.trim();
                    if !pt.is_empty() && !artist_list.iter().any(|x| x == pt) {
                        artist_list.push(pt.to_string());
                    }
                }
            }
            if artist_list.is_empty() {
                if let Some(a) = clean_opt(tag.artist().as_deref()) {
                    artist_list.push(a);
                }
            }

            for raw_aa in tag.get_strings(&ItemKey::AlbumArtist) {
                for part in raw_aa.split(';') {
                    let pt = part.trim();
                    if !pt.is_empty() && !album_artist_list.iter().any(|x| x == pt) {
                        album_artist_list.push(pt.to_string());
                    }
                }
            }

            if let Some(bpm_str) = tag.get_string(&ItemKey::Bpm) {
                if let Ok(parsed_bpm) = bpm_str.trim().parse::<f64>() {
                    if parsed_bpm > 0.0 {
                        bpm = Some(parsed_bpm.round() as u32);
                    }
                }
            }

            if let Some(flag) = tag.get_string(&ItemKey::FlagCompilation) {
                let t = flag.trim();
                is_compilation = t == "1" || t.eq_ignore_ascii_case("true");
            }

            if let Some(v) = tag.get_string(&ItemKey::ReplayGainTrackGain) {
                rg_track_gain = parse_rg_db(v);
            }
            if let Some(v) = tag.get_string(&ItemKey::ReplayGainAlbumGain) {
                rg_album_gain = parse_rg_db(v);
            }
            if let Some(v) = tag.get_string(&ItemKey::ReplayGainTrackPeak) {
                rg_track_peak = parse_rg_peak(v);
            }
            if let Some(v) = tag.get_string(&ItemKey::ReplayGainAlbumPeak) {
                rg_album_peak = parse_rg_peak(v);
            }

            // Fallback scan for TXXX/Vorbis unknown keys (e.g. REPLAYGAIN_*)
            for item in tag.items() {
                let Some(val) = item.value().text() else {
                    continue;
                };
                if let ItemKey::Unknown(k) = item.key() {
                    let ku = k.to_ascii_uppercase();
                    if ku == "REPLAYGAIN_TRACK_GAIN" && rg_track_gain.is_none() {
                        rg_track_gain = parse_rg_db(val);
                    } else if ku == "REPLAYGAIN_ALBUM_GAIN" && rg_album_gain.is_none() {
                        rg_album_gain = parse_rg_db(val);
                    } else if ku == "REPLAYGAIN_TRACK_PEAK" && rg_track_peak.is_none() {
                        rg_track_peak = parse_rg_peak(val);
                    } else if ku == "REPLAYGAIN_ALBUM_PEAK" && rg_album_peak.is_none() {
                        rg_album_peak = parse_rg_peak(val);
                    } else if (ku == "COMPILATION" || ku == "TCMP") && !is_compilation {
                        let t = val.trim();
                        is_compilation = t == "1" || t.eq_ignore_ascii_case("true");
                    } else if matches!(
                        ku.as_str(),
                        "ALBUMARTIST" | "ALBUM_ARTIST" | "ALBUM ARTIST"
                    ) && album_artist_list.is_empty()
                    {
                        for part in val.split(';') {
                            let pt = part.trim();
                            if !pt.is_empty() && !album_artist_list.iter().any(|x| x == pt) {
                                album_artist_list.push(pt.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    if artist_list.is_empty() {
        artist_list.push(fallback_artist);
    }
    let artist_name = artist_list[0].clone();
    let display_artist = artist_list.join(", ");

    if album_artist_list.is_empty() {
        if is_compilation {
            album_artist_list.push("Various Artists".to_string());
        } else {
            album_artist_list.push(artist_name.clone());
        }
    }
    let album_artist_name = album_artist_list[0].clone();
    let display_album_artist = album_artist_list.join(", ");

    let song_id = deterministic_id("so", &rel_path);
    let artist_id = deterministic_id("ar", &artist_name.to_ascii_lowercase());
    let album_artist_id = deterministic_id("ar", &album_artist_name.to_ascii_lowercase());
    let album_id = deterministic_id(
        "al",
        &format!(
            "{}::{}",
            album_artist_name.to_ascii_lowercase(),
            album_name.to_ascii_lowercase()
        ),
    );

    let artists_refs = build_contributor_refs(&artist_list, &artist_id, &album_artist_id);
    let album_artists_refs =
        build_contributor_refs(&album_artist_list, &artist_id, &album_artist_id);

    let genre = genre_list.first().cloned();
    let genres_dto: Vec<ItemGenre> = genre_list.into_iter().map(|name| ItemGenre { name }).collect();
    let cover_art_id = if has_embedded_art || folder_art_path.is_some() {
        Some(song_id.clone())
    } else {
        None
    };

    Ok(UpsertTrackData {
        song_id,
        rel_path,
        parent_dir,
        sort_title: normalize_sort_key(&title),
        title,
        album_id,
        album_sort_name: normalize_sort_key(&album_name),
        album_name,
        artist_id,
        artist_sort_name: normalize_sort_key(&artist_name),
        artist_name,
        album_artist_id,
        album_artist_sort_name: normalize_sort_key(&album_artist_name),
        album_artist_name,
        display_artist,
        display_album_artist,
        artists_json: serde_json::to_string(&artists_refs).unwrap_or_else(|_| "[]".to_string()),
        album_artists_json: serde_json::to_string(&album_artists_refs)
            .unwrap_or_else(|_| "[]".to_string()),
        track,
        disc_number,
        year,
        genre,
        genres_json: serde_json::to_string(&genres_dto).unwrap_or_else(|_| "[]".to_string()),
        is_compilation,
        has_embedded_art,
        folder_art_path,
        artist_art_path,
        cover_art_id,
        size,
        mtime_ms,
        content_type,
        suffix,
        duration,
        bit_rate,
        bit_depth,
        sampling_rate,
        channel_count,
        bpm,
        comment,
        rg_track_gain,
        rg_album_gain,
        rg_track_peak,
        rg_album_peak,
    })
}

fn build_contributor_refs(
    names: &[String],
    artist_id: &str,
    album_artist_id: &str,
) -> Vec<ContributorRef> {
    names
        .iter()
        .enumerate()
        .map(|(idx, name)| {
            let candidate_id = deterministic_id("ar", &name.to_ascii_lowercase());
            let id = if idx == 0 || candidate_id == artist_id || candidate_id == album_artist_id {
                Some(candidate_id)
            } else {
                None
            };
            ContributorRef {
                id,
                name: name.clone(),
            }
        })
        .collect()
}

pub fn parse_lrc_text(
    raw: &str,
    display_artist: Option<String>,
    display_title: Option<String>,
) -> StructuredLyricsDto {
    static TAG_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static META_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let tag_re =
        TAG_RE.get_or_init(|| Regex::new(r"\[([0-9]{1,2}):([0-9]{2})(?:\.([0-9]{1,3}))?\]").unwrap());
    let meta_re = META_RE.get_or_init(|| Regex::new(r"^\[[a-zA-Z]+:.*\]$").unwrap());

    let mut lines: Vec<LyricLineDto> = Vec::new();
    let mut has_timestamps = false;

    for raw_line in raw.lines() {
        let caps: Vec<_> = tag_re.captures_iter(raw_line).collect();
        if !caps.is_empty() {
            has_timestamps = true;
            let text = tag_re.replace_all(raw_line, "").trim().to_string();
            for m in caps {
                let mins: u64 = m[1].parse().unwrap_or(0);
                let secs: u64 = m[2].parse().unwrap_or(0);
                let frac_raw = m.get(3).map(|s| s.as_str()).unwrap_or("");
                let mut ms: u64 = 0;
                for ch in frac_raw.chars().chain(std::iter::repeat('0')).take(3) {
                    if let Some(d) = ch.to_digit(10) {
                        ms = ms * 10 + u64::from(d);
                    }
                }
                let start = mins * 60_000 + secs * 1000 + ms;
                lines.push(LyricLineDto {
                    start: Some(start),
                    value: text.clone(),
                });
            }
        } else {
            let trimmed = raw_line.trim();
            if !trimmed.is_empty() && !meta_re.is_match(trimmed) {
                lines.push(LyricLineDto {
                    start: None,
                    value: trimmed.to_string(),
                });
            }
        }
    }

    if has_timestamps {
        lines.sort_by_key(|l| l.start.unwrap_or(0));
    }

    StructuredLyricsDto {
        display_artist,
        display_title,
        lang: Some("und".to_string()),
        offset: Some(0),
        synced: has_timestamps,
        line: lines,
    }
}

pub fn read_lyrics_for_song(
    music_root: &Path,
    info: &SongFileInfo,
) -> Option<(String, StructuredLyricsDto)> {
    let abs_audio = crate::subsonic::media::safe_resolve_music_path(music_root, &info.path).ok()?;
    let stem = abs_audio.file_stem()?.to_string_lossy().into_owned();
    let parent = abs_audio.parent()?;

    // 1. Prefer sidecar .lrc next to audio file
    for suffix in [".lrc", ".en.lrc"] {
        let candidate = parent.join(format!("{stem}{suffix}"));
        if candidate.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&candidate) {
                if !raw.trim().is_empty() {
                    let structured = parse_lrc_text(
                        &raw,
                        Some(info.artist.clone()),
                        Some(info.title.clone()),
                    );
                    return Some((raw, structured));
                }
            }
        }
    }

    // 2. Fallback to embedded lyrics via lofty
    if let Ok(tagged) = lofty::read_from_path(&abs_audio) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(embedded) = tag.get_string(&ItemKey::Lyrics) {
                if !embedded.trim().is_empty() {
                    let structured = parse_lrc_text(
                        embedded,
                        Some(info.artist.clone()),
                        Some(info.title.clone()),
                    );
                    return Some((embedded.to_string(), structured));
                }
            }
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_synced_lrc_timestamps_chronologically() {
        let raw = "[ti:Demo]\n[00:12.50]Second line\n[00:01.05][00:25.00]First & chorus";
        let dto = parse_lrc_text(raw, Some("Artist".to_string()), Some("Track".to_string()));
        assert!(dto.synced);
        assert_eq!(dto.line.len(), 3);
        assert_eq!(dto.line[0].start, Some(1050));
        assert_eq!(dto.line[0].value, "First & chorus");
        assert_eq!(dto.line[1].start, Some(12500));
        assert_eq!(dto.line[1].value, "Second line");
        assert_eq!(dto.line[2].start, Some(25000));
    }

    #[test]
    fn strips_track_prefixes_from_filenames() {
        assert_eq!(strip_track_prefix("03 - Midnight City"), (Some(3), "Midnight City".to_string()));
        assert_eq!(strip_track_prefix("12. Creep"), (Some(12), "Creep".to_string()));
        assert_eq!(strip_track_prefix("No Prefix"), (None, "No Prefix".to_string()));
    }

    #[test]
    fn parse_lrc_text_handles_unicode_digits_without_panic() {
        let raw = "[00:12.١٢]Line\n[00:13.1１]Line2";
        let dto = parse_lrc_text(raw, None, None);
        assert!(!dto.synced);
        assert_eq!(dto.line.len(), 2);

        let ascii = "[00:01.5]Half\n[00:02.05]Fifty\n[00:03.123]Exact\n[00:04]Zero";
        let dto_ascii = parse_lrc_text(ascii, None, None);
        assert!(dto_ascii.synced);
        assert_eq!(dto_ascii.line[0].start, Some(1500));
        assert_eq!(dto_ascii.line[1].start, Some(2050));
        assert_eq!(dto_ascii.line[2].start, Some(3123));
        assert_eq!(dto_ascii.line[3].start, Some(4000));
    }

    #[test]
    fn recognizes_webm_audio_extension() {
        assert!(is_supported_audio(Path::new("track.webm")));
        assert!(is_supported_audio(Path::new("TRACK.WEBM")));
        assert_eq!(content_type_for_suffix("webm"), "audio/webm");
    }

    #[tokio::test]
    async fn scan_hidden_root_directory_indexes_tracks() {
        let base = std::env::temp_dir().join(format!("nd-scan-hidden-{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let music_root = base.join(".hidden-music");
        let album_dir = music_root.join("Hidden Artist").join("Hidden Album");
        std::fs::create_dir_all(&album_dir).unwrap();
        std::fs::write(album_dir.join("01 - Hidden Track.mp3"), b"dummy-audio").unwrap();

        let db = Database::open(&data_dir).unwrap();
        let scanner = LibraryScanner::new(db, music_root, EventBus::new());
        let snap = scanner.run_full_scan().await.unwrap();
        assert_eq!(snap.count, 1);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn incremental_scan_detects_added_and_deleted_folder_art() {
        let base = std::env::temp_dir().join(format!("nd-scan-art-{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let music_root = base.join("music");
        let album_dir = music_root.join("Art Artist").join("Art Album");
        std::fs::create_dir_all(&album_dir).unwrap();
        std::fs::write(album_dir.join("01 - Track.mp3"), b"dummy-audio").unwrap();

        let db = Database::open(&data_dir).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();
        let scanner = LibraryScanner::new(db.clone(), music_root, EventBus::new());

        let snap1 = scanner.run_full_scan().await.unwrap();
        assert_eq!(snap1.count, 1);
        let (_, albums1, songs1) = db.search(&user.id, "", 0, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(songs1[0].cover_art, None);
        assert_eq!(albums1[0].cover_art, None);

        // Add cover.jpg without modifying audio file's mtime/size
        let cover_path = album_dir.join("cover.jpg");
        std::fs::write(&cover_path, b"fake-jpeg").unwrap();

        scanner.run_full_scan().await.unwrap();
        let (artists2, albums2, songs2) = db.search(&user.id, "", 10, 0, 10, 0, 10, 0).unwrap();
        assert!(songs2[0].cover_art.is_some(), "expected song cover_art after adding cover.jpg");
        assert!(albums2[0].cover_art.is_some(), "expected album cover_art after adding cover.jpg");
        assert!(artists2[0].cover_art.is_some(), "expected artist cover_art after adding cover.jpg");

        // Delete cover.jpg without modifying audio file's mtime/size
        std::fs::remove_file(&cover_path).unwrap();
        scanner.run_full_scan().await.unwrap();
        let (artists3, albums3, songs3) = db.search(&user.id, "", 10, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(songs3[0].cover_art, None, "expected song cover_art cleared after deleting cover.jpg");
        assert_eq!(albums3[0].cover_art, None, "expected album cover_art cleared after deleting cover.jpg");
        assert_eq!(artists3[0].cover_art, None, "expected artist cover_art cleared after deleting cover.jpg");

        drop(scanner);
        drop(db);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn multi_artist_track_omits_dangling_secondary_artist_ids() {
        use lofty::tag::{Tag, TagExt, TagType};
        let base = std::env::temp_dir().join(format!("nd-scan-multi-{}", uuid::Uuid::new_v4()));
        let album_dir = base.join("Dir Artist").join("Collab Album");
        std::fs::create_dir_all(&album_dir).unwrap();
        let mp3_path = album_dir.join("01 - Collab Track.mp3");

        // Write 5 consecutive valid MPEG-1 Layer III 128kbps 44.1kHz frames (417 bytes each)
        // so lofty::read_from_path recognizes the MP3 and reads the ID3v2 tag.
        let mut frame = vec![0xFFu8, 0xFB, 0x90, 0x00];
        frame.resize(417, 0);
        let mut mp3_bytes = Vec::with_capacity(417 * 5);
        for _ in 0..5 {
            mp3_bytes.extend_from_slice(&frame);
        }
        std::fs::write(&mp3_path, &mp3_bytes).unwrap();

        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Collab Track".to_string());
        tag.set_album("Collab Album".to_string());
        tag.set_artist("Primary Artist; Featured Artist".to_string());
        tag.save_to_path(&mp3_path, lofty::config::WriteOptions::default())
            .unwrap();

        let parsed = parse_audio_file(&base, &mp3_path, None).unwrap();
        let artists: Vec<ContributorRef> = serde_json::from_str(&parsed.artists_json).unwrap();
        assert_eq!(artists.len(), 2, "expected 2 contributors, got {artists:?}");
        assert_eq!(artists[0].name, "Primary Artist");
        assert!(artists[0].id.is_some());
        assert_eq!(artists[1].name, "Featured Artist");
        assert_eq!(artists[1].id, None, "secondary contributor must not have dangling ar- ID");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn scan_clears_scanning_flag_when_future_is_cancelled() {
        let base = std::env::temp_dir().join(format!("nd-scan-flag-{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let music_root = base.join("music");
        std::fs::create_dir_all(&music_root).unwrap();

        let db = Database::open(&data_dir).unwrap();
        let scanner = LibraryScanner::new(db, music_root, EventBus::new());
        scanner.scanning_flag.store(true, Ordering::SeqCst);

        // Poll execute_scan_internal once so it creates its guard and suspends on spawn_blocking,
        // then immediately drop it via biased select!
        tokio::select! {
            biased;
            _ = scanner.execute_scan_internal() => {}
            _ = std::future::ready(()) => {}
        }

        assert!(
            !scanner.scanning_flag.load(Ordering::SeqCst),
            "expected scanning_flag to reset to false when scan future is dropped"
        );

        // Also verify JoinError (blocking task panic) and blocking Err both clear scanning + scanning_flag
        scanner.scanning_flag.store(true, Ordering::SeqCst);
        scanner.status.write().await.scanning = true;
        let panic_res = scanner
            .execute_scan_with(|| -> Result<(usize, usize, usize), String> {
                panic!("simulated blocking scan panic");
            })
            .await;
        assert!(panic_res.is_err());
        assert!(!scanner.scanning_flag.load(Ordering::SeqCst));
        assert!(!scanner.status().await.scanning);

        scanner.scanning_flag.store(true, Ordering::SeqCst);
        scanner.status.write().await.scanning = true;
        let err_res = scanner
            .execute_scan_with(|| Err("simulated root read failure".to_string()))
            .await;
        assert!(err_res.is_err());
        assert!(!scanner.scanning_flag.load(Ordering::SeqCst));
        assert!(!scanner.status().await.scanning);

        let _ = std::fs::remove_dir_all(&base);
    }

    fn write_test_mp3(path: &Path) {
        let mut frame = vec![0xFFu8, 0xFB, 0x90, 0x00];
        frame.resize(417, 0);
        let mut mp3_bytes = Vec::with_capacity(417 * 5);
        for _ in 0..5 {
            mp3_bytes.extend_from_slice(&frame);
        }
        std::fs::write(path, &mp3_bytes).unwrap();
    }

    #[tokio::test]
    async fn groups_multi_artist_tracks_with_shared_album_artist_into_one_album() {
        use lofty::tag::{ItemValue, Tag, TagExt, TagItem, TagType};

        let base = std::env::temp_dir().join(format!("nd-scan-album-group-{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let music_root = base.join("music");
        let album_dir = music_root.join("Various Artists").join("Album A");
        std::fs::create_dir_all(&album_dir).unwrap();

        let db = Database::open(&data_dir).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();
        let scanner = LibraryScanner::new(db.clone(), music_root, EventBus::new());

        for (idx, (artist, title)) in [
            ("Artist 1", "Song 1"),
            ("Artist 2", "Song 2"),
            ("Artist 3", "Song 3"),
        ]
        .iter()
        .enumerate()
        {
            let mp3_path = album_dir.join(format!("{title}.mp3"));
            write_test_mp3(&mp3_path);
            let mut tag = Tag::new(TagType::Id3v2);
            tag.set_title((*title).to_string());
            tag.set_album("Album A".to_string());
            tag.set_artist((*artist).to_string());
            tag.set_track((idx + 1) as u32);
            tag.insert(TagItem::new(
                ItemKey::AlbumArtist,
                ItemValue::Text("Various Artists".to_string()),
            ));
            tag.save_to_path(&mp3_path, lofty::config::WriteOptions::default())
                .unwrap();

            scanner.index_single_file(&mp3_path).await.unwrap();
        }

        let albums = db
            .get_album_list(&user.id, "newest", 50, 0, None, None, None)
            .unwrap();
        assert_eq!(albums.len(), 1, "expected exactly 1 grouped album, got {albums:?}");
        assert_eq!(albums[0].name, "Album A");
        assert_eq!(albums[0].artist.as_deref(), Some("Various Artists"));
        assert_eq!(albums[0].song_count, 3);

        let full_album = db.get_album(&user.id, &albums[0].id).unwrap().unwrap();
        let songs = full_album.song.unwrap();
        assert_eq!(songs.len(), 3);
        let song_artists: Vec<_> = songs.iter().filter_map(|s| s.artist.as_deref()).collect();
        assert_eq!(song_artists, vec!["Artist 1", "Artist 2", "Artist 3"]);

        drop(scanner);
        drop(db);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parses_unknown_album_artist_variants() {
        use lofty::id3::v2::{ExtendedTextFrame, Frame, Id3v2Tag};
        use lofty::tag::TagExt;
        use lofty::TextEncoding;

        let base = std::env::temp_dir().join(format!("nd-scan-aa-var-{}", uuid::Uuid::new_v4()));
        let album_dir = base.join("Dir Artist").join("Album X");
        std::fs::create_dir_all(&album_dir).unwrap();
        let mp3_path = album_dir.join("01 - Track.mp3");
        write_test_mp3(&mp3_path);

        let mut tag = Id3v2Tag::default();
        tag.set_title("Track".to_string());
        tag.set_album("Album X".to_string());
        tag.set_artist("Track Artist".to_string());
        tag.insert(Frame::UserText(ExtendedTextFrame::new(
            TextEncoding::UTF8,
            "ALBUM_ARTIST".to_string(),
            "Unified Album Artist".to_string(),
        )));
        tag.save_to_path(&mp3_path, lofty::config::WriteOptions::default())
            .unwrap();

        let parsed = parse_audio_file(&base, &mp3_path, None).unwrap();
        assert_eq!(parsed.album_artist_name, "Unified Album Artist");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn discovers_artist_art_and_excludes_compilations() {
        use lofty::tag::{ItemValue, Tag, TagExt, TagItem, TagType};

        let base = std::env::temp_dir().join(format!("nd-scan-artist-art-{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let music_root = base.join("music");
        let solo_dir = music_root.join("Solo Artist").join("Solo Album");
        let va_dir = music_root.join("Various Artists").join("Comp Album");
        std::fs::create_dir_all(&solo_dir).unwrap();
        std::fs::create_dir_all(&va_dir).unwrap();

        // Root artist.jpg must be ignored
        std::fs::write(music_root.join("artist.jpg"), b"root-ignored").unwrap();
        // Solo artist folder art must be discovered
        std::fs::write(music_root.join("Solo Artist").join("artist.jpg"), b"solo-art").unwrap();
        // Compilation folder artist.jpg must NOT leak onto track artist
        std::fs::write(music_root.join("Various Artists").join("artist.jpg"), b"va-art").unwrap();

        let solo_mp3 = solo_dir.join("01 - Solo.mp3");
        write_test_mp3(&solo_mp3);
        let mut solo_tag = Tag::new(TagType::Id3v2);
        solo_tag.set_title("Solo".to_string());
        solo_tag.set_album("Solo Album".to_string());
        solo_tag.set_artist("Solo Artist".to_string());
        solo_tag.save_to_path(&solo_mp3, lofty::config::WriteOptions::default()).unwrap();

        let va_mp3 = va_dir.join("01 - Guest.mp3");
        write_test_mp3(&va_mp3);
        let mut va_tag = Tag::new(TagType::Id3v2);
        va_tag.set_title("Guest".to_string());
        va_tag.set_album("Comp Album".to_string());
        va_tag.set_artist("Comp Track Artist".to_string());
        va_tag.insert(TagItem::new(
            ItemKey::AlbumArtist,
            ItemValue::Text("Various Artists".to_string()),
        ));
        va_tag.insert(TagItem::new(
            ItemKey::FlagCompilation,
            ItemValue::Text("1".to_string()),
        ));
        va_tag.save_to_path(&va_mp3, lofty::config::WriteOptions::default()).unwrap();

        assert_eq!(find_artist_art_rel(&music_root, &music_root), None);
        assert_eq!(
            find_artist_art_rel(&music_root, &solo_dir).as_deref(),
            Some("Solo Artist/artist.jpg")
        );

        let db = Database::open(&data_dir).unwrap();
        let scanner = LibraryScanner::new(db.clone(), music_root, EventBus::new());
        scanner.run_full_scan().await.unwrap();

        let solo_id = crate::db::deterministic_id("ar", "solo artist");
        let solo_info = db.get_artist_art_info(&solo_id).unwrap().unwrap();
        assert_eq!(solo_info.artist_image_path.as_deref(), Some("Solo Artist/artist.jpg"));

        let comp_track_artist_id = crate::db::deterministic_id("ar", "comp track artist");
        let comp_info = db.get_artist_art_info(&comp_track_artist_id).unwrap().unwrap();
        assert_eq!(comp_info.artist_image_path, None);

        drop(scanner);
        drop(db);
        let _ = std::fs::remove_dir_all(&base);
    }
}
