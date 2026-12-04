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
    "mp3", "flac", "opus", "ogg", "m4a", "aac", "wav", "aiff", "aif", "wv", "wma",
];

const FOLDER_ART_BASES: &[&str] = &["cover", "folder", "front", "album"];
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
        }
    }

    pub fn music_library_path(&self) -> &Path {
        &self.music_library_path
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
            {
                let mut guard = self.status.write().await;
                guard.scanning = true;
            }
            let scanner = self.clone();
            tokio::spawn(async move {
                let _ = scanner.execute_scan_internal().await;
            });
        }
        self.status().await
    }

    pub async fn run_full_scan(&self) -> Result<ScanStatusSnapshot, String> {
        if self
            .scanning_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(self.status().await);
        }
        {
            let mut guard = self.status.write().await;
            guard.scanning = true;
        }
        self.execute_scan_internal().await
    }

    async fn execute_scan_internal(&self) -> Result<ScanStatusSnapshot, String> {
        let db = self.db.clone();
        let root = self.music_library_path.clone();

        let res = tokio::task::spawn_blocking(move || scan_directory_blocking(&db, &root))
            .await
            .map_err(|e| format!("Scan task join error: {e}"))?;

        let finished_at = now_iso();
        self.scanning_flag.store(false, Ordering::SeqCst);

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
                Err(e)
            }
        }
    }

    pub async fn index_single_file(&self, abs_path: &Path) -> Result<IndexedTrackSummary, String> {
        let db = self.db.clone();
        let root = self.music_library_path.clone();
        let path_owned = abs_path.to_path_buf();

        let (track, counts) = tokio::task::spawn_blocking(move || {
            let parsed = parse_audio_file(&root, &path_owned, None)?;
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

fn scan_directory_blocking(db: &Database, root: &Path) -> Result<(usize, usize, usize), String> {
    if !root.exists() {
        return Ok(db.commit_scan_changes(&[], &HashSet::new(), false)?
            .into_with_changed(0));
    }

    let existing = db.existing_song_signatures()?;
    let mut seen_rel_paths = HashSet::new();
    let mut to_parse: Vec<(PathBuf, String, u64, i64, Option<String>)> = Vec::new();
    let mut folder_art_cache: HashMap<PathBuf, Option<String>> = HashMap::new();

    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_entry(|e| !is_hidden_or_temp(e.file_name().to_string_lossy().as_ref()))
    {
        let Ok(entry) = entry else { continue };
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

        let unchanged = existing
            .get(&rel_str)
            .map(|&(prev_s, prev_m)| prev_s == size && prev_m == mtime_ms)
            .unwrap_or(false);
        if unchanged {
            continue;
        }

        let folder_art = match abs_path.parent() {
            Some(parent) => folder_art_cache
                .entry(parent.to_path_buf())
                .or_insert_with(|| find_folder_art_rel(root, parent))
                .clone(),
            None => None,
        };

        to_parse.push((abs_path.to_path_buf(), rel_str, size, mtime_ms, folder_art));
    }

    let parsed: Vec<UpsertTrackData> = to_parse
        .par_iter()
        .filter_map(|(abs_path, _rel, _size, _mtime, folder_art)| {
            parse_audio_file(root, abs_path, folder_art.clone()).ok()
        })
        .collect();

    let changed = parsed.len();
    let (song_count, folder_count) = db.commit_scan_changes(&parsed, &seen_rel_paths, true)?;
    Ok((song_count, folder_count, changed))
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
        _ => "application/octet-stream",
    }
}

pub fn find_folder_art_rel(root: &Path, dir: &Path) -> Option<String> {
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
        let Some(base_idx) = FOLDER_ART_BASES.iter().position(|b| *b == stem_l) else {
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
                    } else if ku == "ALBUMARTIST" && album_artist_list.is_empty() {
                        if let Some(c) = clean_opt(Some(val)) {
                            album_artist_list.push(c);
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

    let artists_refs: Vec<ContributorRef> = artist_list
        .iter()
        .map(|name| ContributorRef {
            id: Some(deterministic_id("ar", &name.to_ascii_lowercase())),
            name: name.clone(),
        })
        .collect();
    let album_artists_refs: Vec<ContributorRef> = album_artist_list
        .iter()
        .map(|name| ContributorRef {
            id: Some(deterministic_id("ar", &name.to_ascii_lowercase())),
            name: name.clone(),
        })
        .collect();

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
    let abs_audio = music_root.join(&info.path);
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
}
