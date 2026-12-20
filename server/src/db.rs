use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use rand::RngCore;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub type SearchResults = (Vec<SubsonicArtistDto>, Vec<SubsonicAlbumDto>, Vec<SubsonicSongDto>);
type PlayQueueRow = (Option<String>, Option<i64>, String, String, String);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserRecord {
    pub id: String,
    pub username: String,
    #[serde(skip_serializing)]
    pub password_enc: String,
    pub email: Option<String>,
    pub is_admin: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteCodeRecord {
    pub id: String,
    pub code: String,
    pub label: Option<String>,
    pub created_by: String,
    pub created_by_username: Option<String>,
    pub max_uses: Option<i64>,
    pub use_count: i64,
    pub expires_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub enum RegisterError {
    BadRequest(String),
    Forbidden(String),
    Conflict(String),
    Internal(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InitialSetupError {
    AlreadyInitialized,
    BadRequest(String),
    Internal(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExpiresUpdate {
    Keep,
    Clear,
    Set(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateShareOutcome {
    Updated,
    NotFound,
    Forbidden,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartPlaylistRecord {
    pub id: String,
    pub owner_id: String,
    pub name: String,
    pub comment: Option<String>,
    pub match_mode: String,
    pub rules_json: String,
    pub sort_by: String,
    pub sort_dir: String,
    pub limit_count: Option<u32>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayHistoryRow {
    pub id: String,
    pub song: SubsonicSongDto,
    pub played_at: String,
    pub duration_secs: u32,
}

#[derive(Debug, Clone)]
pub struct UserScrobblerRow {
    pub user_id: String,
    pub listenbrainz_enabled: bool,
    pub listenbrainz_token_enc: Option<String>,
    pub lastfm_enabled: bool,
    pub lastfm_api_key_enc: Option<String>,
    pub lastfm_api_secret_enc: Option<String>,
    pub lastfm_session_key_enc: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbMaintenanceStats {
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub songs: u64,
    pub albums: u64,
    pub artists: u64,
    pub users: u64,
    pub playlists: u64,
    pub shares: u64,
    pub smart_playlists: u64,
    pub play_history: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateSongGroup {
    pub key: String,
    pub artist: String,
    pub title: String,
    pub songs: Vec<SubsonicSongDto>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongScanState {
    pub size: u64,
    pub mtime_ms: i64,
    pub folder_art_path: Option<String>,
    pub artist_art_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ArtistArtInfo {
    pub id: String,
    pub name: String,
    pub artist_image_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContributorRef {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemGenre {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayGainInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_gain: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_gain: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_peak: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_peak: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsonicSongDto {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub is_dir: bool,
    pub is_video: bool,
    #[serde(rename = "type")]
    pub item_type: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_album_artist: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub artists: Vec<ContributorRef>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub album_artists: Vec<ContributorRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disc_number: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub genres: Vec<ItemGenre>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    pub size: u64,
    pub content_type: String,
    pub suffix: String,
    pub duration: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_depth: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sampling_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<u32>,
    pub path: String,
    pub play_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub played: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starred: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_rating: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay_gain: Option<ReplayGainInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub created: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsonicAlbumDto {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    pub song_count: u32,
    pub duration: u32,
    pub play_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub played: Option<String>,
    pub created: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starred: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_rating: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub genres: Vec<ItemGenre>,
    pub is_compilation: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song: Option<Vec<SubsonicSongDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsonicArtistDto {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    pub album_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starred: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_rating: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<Vec<SubsonicAlbumDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsonicGenreDto {
    pub value: String,
    pub song_count: u32,
    pub album_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsonicPlaylistDto {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub owner: String,
    #[serde(rename = "public")]
    pub is_public: bool,
    pub song_count: u32,
    pub duration: u32,
    pub created: String,
    pub changed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<Vec<SubsonicSongDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayQueueDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<u64>,
    pub username: String,
    pub changed: String,
    pub changed_by: String,
    #[serde(default)]
    pub entry: Vec<SubsonicSongDto>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlaylistWriteError {
    NotFound,
    Forbidden,
    Db(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioStationDto {
    pub id: String,
    pub name: String,
    pub stream_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_page_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRecord {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub description: Option<String>,
    pub item_ids: Vec<String>,
    pub created: String,
    pub expires: Option<String>,
    pub last_visited: Option<String>,
    pub visit_count: u64,
}

#[derive(Debug, Clone)]
pub struct SongFileInfo {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub content_type: String,
    pub suffix: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub has_embedded_art: bool,
    pub folder_art_path: Option<String>,
}

#[derive(Debug, Clone)]
pub enum PlaylistCoverLookup {
    Found {
        songs: Vec<SongFileInfo>,
        is_private: bool,
    },
    Forbidden,
    NotFound,
}

#[derive(Debug, Clone)]
pub enum CoverArtSongLookup {
    Found {
        song: Box<SongFileInfo>,
        is_private_playlist: bool,
    },
    Forbidden,
    NotFound,
}

#[derive(Debug, Clone)]
pub struct UpsertTrackData {
    pub song_id: String,
    pub rel_path: String,
    pub parent_dir: String,
    pub title: String,
    pub sort_title: String,
    pub album_id: String,
    pub album_name: String,
    pub album_sort_name: String,
    pub artist_id: String,
    pub artist_name: String,
    pub artist_sort_name: String,
    pub album_artist_id: String,
    pub album_artist_name: String,
    pub album_artist_sort_name: String,
    pub display_artist: String,
    pub display_album_artist: String,
    pub artists_json: String,
    pub album_artists_json: String,
    pub track: Option<u32>,
    pub disc_number: Option<u32>,
    pub year: Option<u32>,
    pub genre: Option<String>,
    pub genres_json: String,
    pub is_compilation: bool,
    pub has_embedded_art: bool,
    pub folder_art_path: Option<String>,
    pub artist_art_path: Option<String>,
    pub cover_art_id: Option<String>,
    pub size: u64,
    pub mtime_ms: i64,
    pub content_type: String,
    pub suffix: String,
    pub duration: u32,
    pub bit_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub sampling_rate: Option<u32>,
    pub channel_count: Option<u32>,
    pub bpm: Option<u32>,
    pub comment: Option<String>,
    pub rg_track_gain: Option<f64>,
    pub rg_album_gain: Option<f64>,
    pub rg_track_peak: Option<f64>,
    pub rg_album_peak: Option<f64>,
}

pub fn deterministic_id(prefix: &str, key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(prefix.as_bytes());
    hasher.update(b":");
    hasher.update(key.as_bytes());
    let digest = hasher.finalize();
    let hex_str = hex::encode(digest);
    format!("{prefix}-{}", &hex_str[..16])
}

pub const IGNORED_ARTICLES: &str = "The El La Los Las Le Les An A";

pub const IGNORED_ARTICLE_PREFIXES: &[&str] = &[
    "the ", "el ", "la ", "los ", "las ", "le ", "les ", "an ", "a ",
];

pub fn normalize_sort_key(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    for prefix in IGNORED_ARTICLE_PREFIXES {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let t = rest.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    lower
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
    readers: Arc<Vec<Mutex<Connection>>>,
    reader_cursor: Arc<AtomicUsize>,
    db_path: PathBuf,
}

impl Database {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("Failed to create data_dir {}: {e}", data_dir.display()))?;
        let db_path = data_dir.join("library.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite DB {}: {e}", db_path.display()))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
            PRAGMA cache_size = -16000;
            PRAGMA temp_store = MEMORY;
            PRAGMA mmap_size = 67108864;
            ",
        )
        .map_err(|e| format!("SQLite PRAGMA init failed: {e}"))?;

        let mut db = Self {
            conn: Arc::new(Mutex::new(conn)),
            readers: Arc::new(Vec::new()),
            reader_cursor: Arc::new(AtomicUsize::new(0)),
            db_path: db_path.clone(),
        };
        db.init_schema()?;

        let mut readers = Vec::with_capacity(4);
        for _ in 0..4 {
            let rconn = Connection::open_with_flags(
                &db_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(|e| format!("Failed to open SQLite reader DB {}: {e}", db_path.display()))?;
            rconn
                .execute_batch(
                    "
                    PRAGMA query_only = ON;
                    PRAGMA busy_timeout = 5000;
                    PRAGMA cache_size = -8000;
                    PRAGMA temp_store = MEMORY;
                    PRAGMA mmap_size = 67108864;
                    ",
                )
                .map_err(|e| format!("SQLite reader PRAGMA init failed: {e}"))?;
            readers.push(Mutex::new(rconn));
        }
        db.readers = Arc::new(readers);
        Ok(db)
    }

    fn read_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        if self.readers.is_empty() {
            return self
                .conn
                .lock()
                .map_err(|e| format!("DB mutex poisoned: {e}"));
        }
        let idx = self.reader_cursor.fetch_add(1, Ordering::Relaxed) % self.readers.len();
        self.readers[idx]
            .lock()
            .map_err(|e| format!("DB reader mutex poisoned: {e}"))
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn init_schema(&self) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| format!("DB mutex poisoned: {e}"))?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_enc TEXT NOT NULL,
                email TEXT,
                is_admin INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS artists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort_name TEXT NOT NULL,
                cover_art_id TEXT,
                artist_image_path TEXT,
                cached_artist_art INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS albums (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort_name TEXT NOT NULL,
                artist_id TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                display_artist TEXT NOT NULL,
                year INTEGER,
                genre TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                is_compilation INTEGER NOT NULL DEFAULT 0,
                cover_art_id TEXT,
                song_count INTEGER NOT NULL DEFAULT 0,
                duration INTEGER NOT NULL DEFAULT 0,
                play_count INTEGER NOT NULL DEFAULT 0,
                last_played_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS songs (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                parent_dir TEXT NOT NULL,
                title TEXT NOT NULL,
                sort_title TEXT NOT NULL,
                album_id TEXT NOT NULL,
                album_name TEXT NOT NULL,
                artist_id TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                display_artist TEXT NOT NULL,
                display_album_artist TEXT NOT NULL,
                artists_json TEXT NOT NULL DEFAULT '[]',
                album_artists_json TEXT NOT NULL DEFAULT '[]',
                track INTEGER,
                disc_number INTEGER,
                year INTEGER,
                genre TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                is_compilation INTEGER NOT NULL DEFAULT 0,
                cover_art_id TEXT,
                has_embedded_art INTEGER NOT NULL DEFAULT 0,
                folder_art_path TEXT,
                artist_art_path TEXT,
                size INTEGER NOT NULL,
                mtime_ms INTEGER NOT NULL,
                content_type TEXT NOT NULL,
                suffix TEXT NOT NULL,
                duration INTEGER NOT NULL DEFAULT 0,
                bit_rate INTEGER,
                bit_depth INTEGER,
                sampling_rate INTEGER,
                channel_count INTEGER,
                bpm INTEGER,
                comment TEXT,
                rg_track_gain REAL,
                rg_album_gain REAL,
                rg_track_peak REAL,
                rg_album_peak REAL,
                play_count INTEGER NOT NULL DEFAULT 0,
                last_played_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_stars (
                user_id TEXT NOT NULL,
                item_type TEXT NOT NULL,
                item_id TEXT NOT NULL,
                starred_at TEXT NOT NULL,
                PRIMARY KEY (user_id, item_type, item_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS user_ratings (
                user_id TEXT NOT NULL,
                item_type TEXT NOT NULL,
                item_id TEXT NOT NULL,
                rating INTEGER NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, item_type, item_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS user_play_stats (
                user_id TEXT NOT NULL,
                song_id TEXT NOT NULL,
                play_count INTEGER NOT NULL DEFAULT 0,
                last_played_at TEXT NOT NULL,
                PRIMARY KEY (user_id, song_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                name TEXT NOT NULL,
                comment TEXT,
                is_public INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                song_id TEXT NOT NULL,
                PRIMARY KEY (playlist_id, position),
                FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS play_queues (
                user_id TEXT PRIMARY KEY,
                current_song_id TEXT,
                position_ms INTEGER,
                song_ids_json TEXT NOT NULL DEFAULT '[]',
                changed_by TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS radio_stations (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                stream_url TEXT NOT NULL,
                homepage_url TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shares (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                description TEXT,
                item_ids_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                expires_at TEXT,
                last_visited_at TEXT,
                visit_count INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS plugin_states (
                plugin_id TEXT PRIMARY KEY,
                enabled INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS invite_codes (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL UNIQUE COLLATE NOCASE,
                code_enc TEXT,
                label TEXT,
                created_by TEXT NOT NULL,
                max_uses INTEGER,
                use_count INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS song_waveforms (
                song_id TEXT PRIMARY KEY,
                mtime_ms INTEGER NOT NULL,
                peaks BLOB NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS smart_playlists (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                name TEXT NOT NULL,
                comment TEXT,
                match_mode TEXT NOT NULL DEFAULT 'all',
                rules_json TEXT NOT NULL DEFAULT '[]',
                sort_by TEXT NOT NULL DEFAULT 'title',
                sort_dir TEXT NOT NULL DEFAULT 'asc',
                limit_count INTEGER,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS song_lyrics_offsets (
                user_id TEXT NOT NULL,
                song_id TEXT NOT NULL,
                offset_ms INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, song_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS play_history (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                song_id TEXT NOT NULL,
                played_at TEXT NOT NULL,
                duration_secs INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS user_scrobblers (
                user_id TEXT PRIMARY KEY,
                listenbrainz_enabled INTEGER NOT NULL DEFAULT 0,
                listenbrainz_token_enc TEXT,
                lastfm_enabled INTEGER NOT NULL DEFAULT 0,
                lastfm_api_key_enc TEXT,
                lastfm_api_secret_enc TEXT,
                lastfm_session_key_enc TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
                song_id UNINDEXED,
                title,
                artist,
                album,
                genre
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS albums_fts USING fts5(
                album_id UNINDEXED,
                name,
                artist,
                genre
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS artists_fts USING fts5(
                artist_id UNINDEXED,
                name
            );

            CREATE INDEX IF NOT EXISTS idx_songs_album_id ON songs(album_id);
            CREATE INDEX IF NOT EXISTS idx_songs_artist_id ON songs(artist_id);
            CREATE INDEX IF NOT EXISTS idx_songs_genre ON songs(genre);
            CREATE INDEX IF NOT EXISTS idx_songs_parent_dir ON songs(parent_dir);
            CREATE INDEX IF NOT EXISTS idx_albums_artist_id ON albums(artist_id);
            CREATE INDEX IF NOT EXISTS idx_albums_created_at ON albums(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_albums_play_count ON albums(play_count DESC);
            CREATE INDEX IF NOT EXISTS idx_albums_last_played ON albums(last_played_at DESC);
            CREATE INDEX IF NOT EXISTS idx_user_stars_user ON user_stars(user_id, item_type);
            CREATE INDEX IF NOT EXISTS idx_invite_codes_code ON invite_codes(code);
            CREATE INDEX IF NOT EXISTS idx_play_history_user_time ON play_history(user_id, played_at DESC);
            "#,
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start playlist migration tx: {e}"))?;
        Self::ensure_column_exists(&tx, "artists", "artist_image_path", "TEXT")
            .map_err(|e| format!("Failed to migrate artists.artist_image_path: {e}"))?;
        Self::ensure_column_exists(
            &tx,
            "artists",
            "cached_artist_art",
            "INTEGER NOT NULL DEFAULT 0",
        )
        .map_err(|e| format!("Failed to migrate artists.cached_artist_art: {e}"))?;
        Self::ensure_column_exists(&tx, "songs", "artist_art_path", "TEXT")
            .map_err(|e| format!("Failed to migrate songs.artist_art_path: {e}"))?;
        Self::ensure_column_exists(&tx, "songs", "is_compilation", "INTEGER NOT NULL DEFAULT 0")
            .map_err(|e| format!("Failed to migrate songs.is_compilation: {e}"))?;
        Self::ensure_column_exists(&tx, "invite_codes", "code_enc", "TEXT")
            .map_err(|e| format!("Failed to migrate invite_codes.code_enc: {e}"))?;
        tx.execute(
            "UPDATE artists
             SET cover_art_id = id
             WHERE cover_art_id IS NOT NULL AND cover_art_id NOT LIKE 'ar-%'",
            [],
        )
        .map_err(|e| format!("Failed to migrate artist cover_art_id to ar- prefix: {e}"))?;
        tx.execute(
            "DELETE FROM playlist_tracks WHERE song_id NOT IN (SELECT id FROM songs)",
            [],
        )
        .map_err(|e| format!("Failed to prune orphaned playlist_tracks: {e}"))?;
        let gapped_playlists: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT playlist_id
                     FROM playlist_tracks
                     GROUP BY playlist_id
                     HAVING MIN(position) != 0 OR MAX(position) != COUNT(*) - 1",
                )
                .map_err(|e| format!("Failed to query gapped playlists: {e}"))?;
            let rows = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| format!("Failed to map gapped playlists: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Failed to collect gapped playlists: {e}"))?
        };
        if !gapped_playlists.is_empty() {
            Self::resequence_playlist_tracks_with_conn(&tx, &gapped_playlists)
                .map_err(|e| format!("Failed to resequence playlist_tracks: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit playlist migration tx: {e}"))?;
        Ok(())
    }

    fn ensure_column_exists(
        conn: &Connection,
        table: &str,
        column: &str,
        definition: &str,
    ) -> rusqlite::Result<()> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let exists = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .filter_map(Result::ok)
            .any(|name| name.eq_ignore_ascii_case(column));
        if !exists {
            conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"), [])?;
        }
        Ok(())
    }

    fn resequence_playlist_tracks_with_conn(
        conn: &Connection,
        playlist_ids: &[String],
    ) -> rusqlite::Result<()> {
        let mut sel = conn.prepare(
            "SELECT song_id FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position ASC",
        )?;
        let mut del = conn.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ?1")?;
        let mut ins = conn.prepare(
            "INSERT INTO playlist_tracks (playlist_id, position, song_id) VALUES (?1, ?2, ?3)",
        )?;
        let mut seen = HashSet::new();
        for pid in playlist_ids {
            if !seen.insert(pid.as_str()) {
                continue;
            }
            let song_ids: Vec<String> = sel
                .query_map(params![pid], |r| r.get(0))?
                .collect::<Result<Vec<_>, _>>()?;
            del.execute(params![pid])?;
            for (idx, sid) in song_ids.iter().enumerate() {
                ins.execute(params![pid, idx as i64, sid])?;
            }
        }
        Ok(())
    }

    // ==================== Users ====================

    pub fn user_count(&self) -> Result<usize, String> {
        let conn = self.read_conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(count.max(0) as usize)
    }

    pub fn admin_count(&self) -> Result<usize, String> {
        let conn = self.read_conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users WHERE is_admin = 1", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(count.max(0) as usize)
    }

    pub fn find_user_by_username(&self, username: &str) -> Result<Option<UserRecord>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT id, username, password_enc, email, is_admin, created_at, updated_at
             FROM users WHERE username = ?1 COLLATE NOCASE",
            params![username.trim()],
            |r| {
                Ok(UserRecord {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    password_enc: r.get(2)?,
                    email: r.get(3)?,
                    is_admin: r.get::<_, i64>(4)? != 0,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn find_user_by_id(&self, id: &str) -> Result<Option<UserRecord>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT id, username, password_enc, email, is_admin, created_at, updated_at
             FROM users WHERE id = ?1",
            params![id],
            |r| {
                Ok(UserRecord {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    password_enc: r.get(2)?,
                    email: r.get(3)?,
                    is_admin: r.get::<_, i64>(4)? != 0,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_users(&self) -> Result<Vec<UserRecord>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, username, password_enc, email, is_admin, created_at, updated_at
                 FROM users ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(UserRecord {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    password_enc: r.get(2)?,
                    email: r.get(3)?,
                    is_admin: r.get::<_, i64>(4)? != 0,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn create_user(
        &self,
        username: &str,
        password_enc: &str,
        email: Option<&str>,
        is_admin: bool,
    ) -> Result<UserRecord, String> {
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err("Username must be 1..64 characters".to_string());
        }
        let now = now_iso();
        let id = format!("u-{}", uuid::Uuid::new_v4());
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO users (id, username, password_enc, email, is_admin, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, trimmed, password_enc, email, is_admin as i64, now, now],
        )
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                "Username already exists".to_string()
            } else {
                e.to_string()
            }
        })?;

        Ok(UserRecord {
            id,
            username: trimmed.to_string(),
            password_enc: password_enc.to_string(),
            email: email.map(str::to_string),
            is_admin,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn create_initial_admin_if_empty(
        &self,
        username: &str,
        password_enc: &str,
        email: Option<&str>,
    ) -> Result<UserRecord, InitialSetupError> {
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err(InitialSetupError::BadRequest(
                "Username must be 1..64 characters".to_string(),
            ));
        }
        let clean_email = email.map(str::trim).filter(|s| !s.is_empty());
        let now = now_iso();
        let id = format!("u-{}", uuid::Uuid::new_v4());

        let mut conn = self
            .conn
            .lock()
            .map_err(|e| InitialSetupError::Internal(e.to_string()))?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| InitialSetupError::Internal(e.to_string()))?;

        let count: i64 = tx
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(|e| InitialSetupError::Internal(e.to_string()))?;
        if count > 0 {
            return Err(InitialSetupError::AlreadyInitialized);
        }

        tx.execute(
            "INSERT INTO users (id, username, password_enc, email, is_admin, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![id, trimmed, password_enc, clean_email, now, now],
        )
        .map_err(|e| InitialSetupError::Internal(e.to_string()))?;

        tx.commit()
            .map_err(|e| InitialSetupError::Internal(e.to_string()))?;

        Ok(UserRecord {
            id,
            username: trimmed.to_string(),
            password_enc: password_enc.to_string(),
            email: clean_email.map(str::to_string),
            is_admin: true,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn update_user(
        &self,
        id: &str,
        password_enc: Option<&str>,
        email: Option<Option<&str>>,
        is_admin: Option<bool>,
    ) -> Result<Option<UserRecord>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let existing: Option<UserRecord> = tx
            .query_row(
                "SELECT id, username, password_enc, email, is_admin, created_at, updated_at
                 FROM users WHERE id = ?1",
                params![id],
                |r| {
                    Ok(UserRecord {
                        id: r.get(0)?,
                        username: r.get(1)?,
                        password_enc: r.get(2)?,
                        email: r.get(3)?,
                        is_admin: r.get::<_, i64>(4)? != 0,
                        created_at: r.get(5)?,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(existing) = existing else {
            return Ok(None);
        };

        let next_pw = password_enc.unwrap_or(&existing.password_enc).to_string();
        let next_email = match email {
            Some(v) => v.map(str::to_string),
            None => existing.email.clone(),
        };
        let next_admin = is_admin.unwrap_or(existing.is_admin);
        if existing.is_admin && !next_admin {
            let admin_count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM users WHERE is_admin = 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if admin_count <= 1 {
                return Err("Cannot remove admin role from the last admin user".to_string());
            }
        }

        let now = now_iso();
        tx.execute(
            "UPDATE users SET password_enc = ?1, email = ?2, is_admin = ?3, updated_at = ?4 WHERE id = ?5",
            params![next_pw, next_email, next_admin as i64, now, id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

        Ok(Some(UserRecord {
            id: existing.id,
            username: existing.username,
            password_enc: next_pw,
            email: next_email,
            is_admin: next_admin,
            created_at: existing.created_at,
            updated_at: now,
        }))
    }

    pub fn delete_user(&self, id: &str) -> Result<bool, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let existing_is_admin: Option<bool> = tx
            .query_row(
                "SELECT is_admin FROM users WHERE id = ?1",
                params![id],
                |r| Ok(r.get::<_, i64>(0)? != 0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(is_admin) = existing_is_admin else {
            return Ok(false);
        };

        if is_admin {
            let admin_count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM users WHERE is_admin = 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if admin_count <= 1 {
                return Err("Cannot delete the last admin user".to_string());
            }
        }

        let changed = tx
            .execute("DELETE FROM users WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    // ==================== App Settings & Invite Registration ====================

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_setting_bool(&self, key: &str, default: bool) -> Result<bool, String> {
        match self.get_setting(key)? {
            Some(v) => {
                let normalized = v.trim().to_ascii_lowercase();
                if normalized == "true" || normalized == "1" {
                    Ok(true)
                } else if normalized == "false" || normalized == "0" {
                    Ok(false)
                } else {
                    Ok(default)
                }
            }
            None => Ok(default),
        }
    }

    pub fn set_setting_bool(&self, key: &str, value: bool) -> Result<(), String> {
        self.set_setting(key, if value { "true" } else { "false" })
    }

    pub fn get_server_setting(&self, key: &str) -> Result<Option<String>, String> {
        self.get_setting(key)
    }

    pub fn set_server_setting(&self, key: &str, value: &str) -> Result<(), String> {
        self.set_setting(key, value)
    }

    pub fn has_active_invite_codes(&self) -> Result<bool, String> {
        let now = now_iso();
        let conn = self.read_conn()?;
        let exists: i64 = conn
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM invite_codes
                    WHERE (max_uses IS NULL OR use_count < max_uses)
                      AND (expires_at IS NULL OR expires_at > ?1)
                )",
                params![now],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(exists != 0)
    }

    pub fn migrate_plaintext_invite_codes(&self, secret_key: &[u8; 32]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let pending: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare("SELECT id, code FROM invite_codes WHERE code_enc IS NULL")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut migrated = 0usize;
        for (id, raw_code) in pending {
            let normalized = raw_code.trim().to_ascii_uppercase();
            if normalized.is_empty() {
                continue;
            }
            let code_hash = crate::auth::hash_invite_code(secret_key, &normalized);
            let code_enc = crate::auth::encrypt_secret(secret_key, &normalized)?;
            tx.execute(
                "UPDATE invite_codes SET code = ?1, code_enc = ?2 WHERE id = ?3",
                params![code_hash, code_enc, id],
            )
            .map_err(|e| e.to_string())?;
            migrated += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(migrated)
    }

    pub fn list_invite_codes(&self, secret_key: &[u8; 32]) -> Result<Vec<InviteCodeRecord>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT i.id, i.code, i.code_enc, i.label, i.created_by, u.username, i.max_uses, i.use_count, i.expires_at, i.created_at
                 FROM invite_codes i
                 LEFT JOIN users u ON u.id = i.created_by
                 ORDER BY i.created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let stored_code: String = r.get(1)?;
                let code_enc: Option<String> = r.get(2)?;
                let display_code = match code_enc.as_deref().filter(|s| !s.is_empty()) {
                    Some(enc) => crate::auth::decrypt_secret(secret_key, enc)
                        .unwrap_or_else(|_| "[encrypted]".to_string()),
                    None => stored_code,
                };
                Ok(InviteCodeRecord {
                    id: r.get(0)?,
                    code: display_code,
                    label: r.get(3)?,
                    created_by: r.get(4)?,
                    created_by_username: r.get(5)?,
                    max_uses: r.get(6)?,
                    use_count: r.get(7)?,
                    expires_at: r.get(8)?,
                    created_at: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn create_invite_code(
        &self,
        secret_key: &[u8; 32],
        created_by: &str,
        label: Option<&str>,
        max_uses: Option<i64>,
        expires_at: Option<&str>,
        custom_code: Option<&str>,
    ) -> Result<InviteCodeRecord, String> {
        if let Some(m) = max_uses {
            if m < 1 {
                return Err("maxUses must be at least 1".to_string());
            }
        }
        let code = match custom_code.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => {
                if raw.len() < 4 || raw.len() > 64 {
                    return Err("Custom invite code must be 4..64 characters".to_string());
                }
                if !raw
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                {
                    return Err(
                        "Invite code may only contain ASCII letters, digits, '-' or '_'".to_string(),
                    );
                }
                raw.to_ascii_uppercase()
            }
            None => {
                let mut bytes = [0u8; 6];
                rand::thread_rng().fill_bytes(&mut bytes);
                let hex_str = hex::encode_upper(bytes);
                format!("NR-{}-{}-{}", &hex_str[0..4], &hex_str[4..8], &hex_str[8..12])
            }
        };

        let code_hash = crate::auth::hash_invite_code(secret_key, &code);
        let code_enc = crate::auth::encrypt_secret(secret_key, &code)?;

        let clean_label = label.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let id = format!("inv-{}", uuid::Uuid::new_v4());
        let now = now_iso();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let created_by_username: Option<String> = conn
            .query_row(
                "SELECT username FROM users WHERE id = ?1",
                params![created_by],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        conn.execute(
            "INSERT INTO invite_codes (id, code, code_enc, label, created_by, max_uses, use_count, expires_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)",
            params![id, code_hash, code_enc, clean_label, created_by, max_uses, expires_at, now],
        )
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                "Invite code already exists".to_string()
            } else {
                e.to_string()
            }
        })?;

        Ok(InviteCodeRecord {
            id,
            code,
            label: clean_label,
            created_by: created_by.to_string(),
            created_by_username,
            max_uses,
            use_count: 0,
            expires_at: expires_at.map(str::to_string),
            created_at: now,
        })
    }

    pub fn delete_invite_code(&self, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute("DELETE FROM invite_codes WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    pub fn register_user_with_optional_invite(
        &self,
        secret_key: &[u8; 32],
        username: &str,
        password_enc: &str,
        email: Option<&str>,
        invite_code: Option<&str>,
    ) -> Result<UserRecord, RegisterError> {
        let trimmed = username.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            return Err(RegisterError::BadRequest(
                "Username must be 1..64 characters".to_string(),
            ));
        }
        let clean_email = email.map(str::trim).filter(|s| !s.is_empty());
        let clean_invite = invite_code.map(str::trim).filter(|s| !s.is_empty());
        let now = now_iso();

        let mut conn = self
            .conn
            .lock()
            .map_err(|e| RegisterError::Internal(e.to_string()))?;
        let tx = conn
            .transaction()
            .map_err(|e| RegisterError::Internal(e.to_string()))?;

        let user_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(|e| RegisterError::Internal(e.to_string()))?;
        if user_count == 0 {
            return Err(RegisterError::Forbidden(
                "Server is not initialized yet. Complete initial admin setup first.".to_string(),
            ));
        }

        let allow_public_signup = tx
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'allow_public_signup'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| RegisterError::Internal(e.to_string()))?
            .map(|v| {
                let n = v.trim().to_ascii_lowercase();
                n == "true" || n == "1"
            })
            .unwrap_or(false);

        if let Some(code) = clean_invite {
            let code_hash = crate::auth::hash_invite_code(secret_key, code);
            let invite_row: Option<(String, Option<i64>, i64, Option<String>)> = tx
                .query_row(
                    "SELECT id, max_uses, use_count, expires_at
                     FROM invite_codes
                     WHERE code = ?1 OR (code_enc IS NULL AND code = ?2 COLLATE NOCASE)",
                    params![code_hash, code],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| RegisterError::Internal(e.to_string()))?;

            let Some((invite_id, max_uses, use_count, expires_at)) = invite_row else {
                return Err(RegisterError::BadRequest("Invalid invite code".to_string()));
            };

            if let Some(exp) = expires_at {
                if exp <= now {
                    return Err(RegisterError::BadRequest("Invite code has expired".to_string()));
                }
            }
            if let Some(max) = max_uses {
                if use_count >= max {
                    return Err(RegisterError::BadRequest(
                        "Invite code has reached its maximum uses".to_string(),
                    ));
                }
            }

            let updated = tx
                .execute(
                    "UPDATE invite_codes
                     SET use_count = use_count + 1
                     WHERE id = ?1 AND (max_uses IS NULL OR use_count < max_uses)",
                    params![invite_id],
                )
                .map_err(|e| RegisterError::Internal(e.to_string()))?;
            if updated != 1 {
                return Err(RegisterError::BadRequest(
                    "Invite code is no longer available".to_string(),
                ));
            }
        } else if !allow_public_signup {
            return Err(RegisterError::Forbidden(
                "Public registration is disabled. An invite code is required.".to_string(),
            ));
        }

        let id = format!("u-{}", uuid::Uuid::new_v4());
        tx.execute(
            "INSERT INTO users (id, username, password_enc, email, is_admin, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
            params![id, trimmed, password_enc, clean_email, now, now],
        )
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                RegisterError::Conflict("Username already exists".to_string())
            } else {
                RegisterError::Internal(e.to_string())
            }
        })?;

        tx.commit()
            .map_err(|e| RegisterError::Internal(e.to_string()))?;

        Ok(UserRecord {
            id,
            username: trimmed.to_string(),
            password_enc: password_enc.to_string(),
            email: clean_email.map(str::to_string),
            is_admin: false,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    // ==================== Scanner Persistence ====================

    pub fn existing_song_signatures(&self) -> Result<HashMap<String, SongScanState>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare("SELECT path, size, mtime_ms, folder_art_path, artist_art_path FROM songs")
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    SongScanState {
                        size: r.get::<_, i64>(1)?.max(0) as u64,
                        mtime_ms: r.get::<_, i64>(2)?,
                        folder_art_path: r.get::<_, Option<String>>(3)?,
                        artist_art_path: r.get::<_, Option<String>>(4)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (p, state) = row.map_err(|e| e.to_string())?;
            map.insert(p, state);
        }
        Ok(map)
    }

    pub fn commit_scan_changes(
        &self,
        upserts: &[UpsertTrackData],
        seen_rel_paths: &HashSet<String>,
        prune_missing: bool,
    ) -> Result<(usize, usize), String> {
        let now = now_iso();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        for t in upserts {
            Self::upsert_track_in_tx(&tx, t, &now).map_err(|e| e.to_string())?;
        }

        let mut deleted_any = false;
        if prune_missing {
            let mut stmt = tx.prepare("SELECT id, path FROM songs").map_err(|e| e.to_string())?;
            let existing: Vec<(String, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            drop(stmt);

            let mut find_pl_stmt = tx
                .prepare("SELECT DISTINCT playlist_id FROM playlist_tracks WHERE song_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_pl_stmt = tx
                .prepare("DELETE FROM playlist_tracks WHERE song_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_stats_stmt = tx
                .prepare("DELETE FROM user_play_stats WHERE song_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_stars_stmt = tx
                .prepare("DELETE FROM user_stars WHERE item_type = 'song' AND item_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_ratings_stmt = tx
                .prepare("DELETE FROM user_ratings WHERE item_type = 'song' AND item_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_stmt = tx
                .prepare("DELETE FROM songs WHERE id = ?1")
                .map_err(|e| e.to_string())?;

            let mut affected_playlists: Vec<String> = Vec::new();
            for (song_id, rel_path) in existing {
                if !seen_rel_paths.contains(&rel_path) {
                    deleted_any = true;
                    let pl_ids: Vec<String> = find_pl_stmt
                        .query_map(params![song_id], |r| r.get(0))
                        .map_err(|e| e.to_string())?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| e.to_string())?;
                    affected_playlists.extend(pl_ids);

                    del_pl_stmt.execute(params![song_id]).map_err(|e| e.to_string())?;
                    del_stats_stmt.execute(params![song_id]).map_err(|e| e.to_string())?;
                    del_stars_stmt.execute(params![song_id]).map_err(|e| e.to_string())?;
                    del_ratings_stmt.execute(params![song_id]).map_err(|e| e.to_string())?;
                    del_stmt.execute(params![song_id]).map_err(|e| e.to_string())?;
                }
            }
            drop(find_pl_stmt);
            drop(del_pl_stmt);
            drop(del_stats_stmt);
            drop(del_stars_stmt);
            drop(del_ratings_stmt);
            drop(del_stmt);

            if !affected_playlists.is_empty() {
                Self::resequence_playlist_tracks_with_conn(&tx, &affected_playlists)
                    .map_err(|e| e.to_string())?;
            }
        }

        if !upserts.is_empty() || deleted_any {
            Self::recompute_aggregates_and_fts_in_tx(&tx, &now).map_err(|e| e.to_string())?;
        }

        let song_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let folder_count: i64 = tx
            .query_row("SELECT COUNT(DISTINCT parent_dir) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok((song_count.max(0) as usize, folder_count.max(0) as usize))
    }

    pub fn upsert_single_track(&self, track: &UpsertTrackData) -> Result<(usize, usize), String> {
        let now = now_iso();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        Self::upsert_track_in_tx(&tx, track, &now).map_err(|e| e.to_string())?;
        Self::recompute_aggregates_and_fts_in_tx(&tx, &now).map_err(|e| e.to_string())?;

        let song_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let folder_count: i64 = tx
            .query_row("SELECT COUNT(DISTINCT parent_dir) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok((song_count.max(0) as usize, folder_count.max(0) as usize))
    }

    fn upsert_track_in_tx(
        tx: &rusqlite::Transaction<'_>,
        t: &UpsertTrackData,
        now: &str,
    ) -> rusqlite::Result<()> {
        let artist_initial_cover = t.cover_art_id.as_ref().map(|_| t.artist_id.as_str());
        tx.execute(
            "INSERT INTO artists (id, name, sort_name, cover_art_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                sort_name = excluded.sort_name,
                cover_art_id = COALESCE(artists.cover_art_id, excluded.cover_art_id),
                updated_at = excluded.updated_at",
            params![
                t.artist_id,
                t.artist_name,
                t.artist_sort_name,
                artist_initial_cover,
                now
            ],
        )?;

        if t.album_artist_id != t.artist_id {
            let album_artist_initial_cover =
                t.cover_art_id.as_ref().map(|_| t.album_artist_id.as_str());
            tx.execute(
                "INSERT INTO artists (id, name, sort_name, cover_art_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    sort_name = excluded.sort_name,
                    cover_art_id = COALESCE(artists.cover_art_id, excluded.cover_art_id),
                    updated_at = excluded.updated_at",
                params![
                    t.album_artist_id,
                    t.album_artist_name,
                    t.album_artist_sort_name,
                    album_artist_initial_cover,
                    now
                ],
            )?;
        }

        tx.execute(
            "INSERT INTO albums (
                id, name, sort_name, artist_id, artist_name, display_artist,
                year, genre, genres_json, is_compilation, cover_art_id,
                song_count, duration, play_count, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 0, 0, ?12, ?12)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                sort_name = excluded.sort_name,
                artist_id = excluded.artist_id,
                artist_name = excluded.artist_name,
                display_artist = excluded.display_artist,
                year = COALESCE(excluded.year, albums.year),
                genre = COALESCE(excluded.genre, albums.genre),
                genres_json = CASE WHEN excluded.genres_json != '[]' THEN excluded.genres_json ELSE albums.genres_json END,
                is_compilation = CASE WHEN excluded.is_compilation = 1 THEN 1 ELSE albums.is_compilation END,
                cover_art_id = COALESCE(albums.cover_art_id, excluded.cover_art_id),
                updated_at = excluded.updated_at",
            params![
                t.album_id,
                t.album_name,
                t.album_sort_name,
                t.album_artist_id,
                t.album_artist_name,
                t.display_album_artist,
                t.year.map(|v| v as i64),
                t.genre,
                t.genres_json,
                t.is_compilation as i64,
                t.cover_art_id,
                now
            ],
        )?;

        tx.execute(
            "INSERT INTO songs (
                id, path, parent_dir, title, sort_title,
                album_id, album_name, artist_id, artist_name,
                display_artist, display_album_artist, artists_json, album_artists_json,
                track, disc_number, year, genre, genres_json, is_compilation,
                cover_art_id, has_embedded_art, folder_art_path, artist_art_path,
                size, mtime_ms, content_type, suffix, duration,
                bit_rate, bit_depth, sampling_rate, channel_count, bpm, comment,
                rg_track_gain, rg_album_gain, rg_track_peak, rg_album_peak,
                created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18, ?39,
                ?19, ?20, ?21, ?22,
                ?23, ?24, ?25, ?26, ?27,
                ?28, ?29, ?30, ?31, ?32, ?33,
                ?34, ?35, ?36, ?37,
                ?38, ?38
             )
             ON CONFLICT(path) DO UPDATE SET
                parent_dir = excluded.parent_dir,
                title = excluded.title,
                sort_title = excluded.sort_title,
                album_id = excluded.album_id,
                album_name = excluded.album_name,
                artist_id = excluded.artist_id,
                artist_name = excluded.artist_name,
                display_artist = excluded.display_artist,
                display_album_artist = excluded.display_album_artist,
                artists_json = excluded.artists_json,
                album_artists_json = excluded.album_artists_json,
                track = excluded.track,
                disc_number = excluded.disc_number,
                year = excluded.year,
                genre = excluded.genre,
                genres_json = excluded.genres_json,
                is_compilation = excluded.is_compilation,
                cover_art_id = excluded.cover_art_id,
                has_embedded_art = excluded.has_embedded_art,
                folder_art_path = excluded.folder_art_path,
                artist_art_path = excluded.artist_art_path,
                size = excluded.size,
                mtime_ms = excluded.mtime_ms,
                content_type = excluded.content_type,
                suffix = excluded.suffix,
                duration = excluded.duration,
                bit_rate = excluded.bit_rate,
                bit_depth = excluded.bit_depth,
                sampling_rate = excluded.sampling_rate,
                channel_count = excluded.channel_count,
                bpm = excluded.bpm,
                comment = excluded.comment,
                rg_track_gain = excluded.rg_track_gain,
                rg_album_gain = excluded.rg_album_gain,
                rg_track_peak = excluded.rg_track_peak,
                rg_album_peak = excluded.rg_album_peak,
                updated_at = excluded.updated_at",
            params![
                t.song_id,
                t.rel_path,
                t.parent_dir,
                t.title,
                t.sort_title,
                t.album_id,
                t.album_name,
                t.artist_id,
                t.artist_name,
                t.display_artist,
                t.display_album_artist,
                t.artists_json,
                t.album_artists_json,
                t.track.map(|v| v as i64),
                t.disc_number.map(|v| v as i64),
                t.year.map(|v| v as i64),
                t.genre,
                t.genres_json,
                t.cover_art_id,
                t.has_embedded_art as i64,
                t.folder_art_path,
                t.artist_art_path,
                t.size as i64,
                t.mtime_ms,
                t.content_type,
                t.suffix,
                t.duration as i64,
                t.bit_rate.map(|v| v as i64),
                t.bit_depth.map(|v| v as i64),
                t.sampling_rate.map(|v| v as i64),
                t.channel_count.map(|v| v as i64),
                t.bpm.map(|v| v as i64),
                t.comment,
                t.rg_track_gain,
                t.rg_album_gain,
                t.rg_track_peak,
                t.rg_album_peak,
                now,
                t.is_compilation as i64
            ],
        )?;
        Ok(())
    }

    fn recompute_aggregates_and_fts_in_tx(
        tx: &rusqlite::Transaction<'_>,
        now: &str,
    ) -> rusqlite::Result<()> {
        tx.execute(
            "DELETE FROM albums WHERE NOT EXISTS (SELECT 1 FROM songs s WHERE s.album_id = albums.id)",
            [],
        )?;
        tx.execute(
            "DELETE FROM artists WHERE NOT EXISTS (SELECT 1 FROM songs s WHERE s.artist_id = artists.id)
             AND NOT EXISTS (SELECT 1 FROM albums a WHERE a.artist_id = artists.id)",
            [],
        )?;

        tx.execute(
            "UPDATE albums SET
                song_count = COALESCE((SELECT COUNT(*) FROM songs s WHERE s.album_id = albums.id), 0),
                duration = COALESCE((SELECT SUM(s.duration) FROM songs s WHERE s.album_id = albums.id), 0),
                year = (SELECT MAX(s.year) FROM songs s WHERE s.album_id = albums.id),
                genre = (SELECT s.genre FROM songs s WHERE s.album_id = albums.id AND s.genre IS NOT NULL LIMIT 1),
                genres_json = COALESCE((SELECT s.genres_json FROM songs s WHERE s.album_id = albums.id AND s.genres_json IS NOT NULL AND s.genres_json != '[]' LIMIT 1), '[]'),
                is_compilation = EXISTS(SELECT 1 FROM songs s WHERE s.album_id = albums.id AND s.is_compilation = 1),
                cover_art_id = (SELECT s.cover_art_id FROM songs s WHERE s.album_id = albums.id AND s.cover_art_id IS NOT NULL ORDER BY COALESCE(s.disc_number, 1), COALESCE(s.track, 999) LIMIT 1),
                updated_at = ?1",
            params![now],
        )?;

        tx.execute(
            "UPDATE artists SET
                artist_image_path = (
                    SELECT s.artist_art_path FROM songs s
                    JOIN albums a ON a.id = s.album_id
                    WHERE s.artist_id = artists.id
                      AND a.artist_id = artists.id
                      AND a.is_compilation = 0
                      AND s.artist_art_path IS NOT NULL
                    LIMIT 1
                ),
                cover_art_id = CASE
                    WHEN artists.cached_artist_art = 1
                      OR EXISTS (
                          SELECT 1 FROM songs s
                          JOIN albums a ON a.id = s.album_id
                          WHERE s.artist_id = artists.id
                            AND a.artist_id = artists.id
                            AND a.is_compilation = 0
                            AND s.artist_art_path IS NOT NULL
                      )
                      OR EXISTS (SELECT 1 FROM albums a WHERE a.artist_id = artists.id AND a.cover_art_id IS NOT NULL)
                      OR EXISTS (SELECT 1 FROM songs s WHERE s.artist_id = artists.id AND s.cover_art_id IS NOT NULL)
                    THEN artists.id
                    ELSE NULL
                END,
                updated_at = ?1",
            params![now],
        )?;

        tx.execute_batch(
            "
            DELETE FROM songs_fts;
            INSERT INTO songs_fts (song_id, title, artist, album, genre)
            SELECT id, title, artist_name, album_name, COALESCE(genre, '') FROM songs;

            DELETE FROM albums_fts;
            INSERT INTO albums_fts (album_id, name, artist, genre)
            SELECT id, name, artist_name, COALESCE(genre, '') FROM albums;

            DELETE FROM artists_fts;
            INSERT INTO artists_fts (artist_id, name)
            SELECT id, name FROM artists;
            ",
        )?;
        Ok(())
    }

    pub fn library_counts(&self) -> Result<(usize, usize), String> {
        let conn = self.read_conn()?;
        let song_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let folder_count: i64 = conn
            .query_row("SELECT COUNT(DISTINCT parent_dir) FROM songs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok((song_count.max(0) as usize, folder_count.max(0) as usize))
    }

    // ==================== Queries ====================

    const SONG_SELECT_COLUMNS: &'static str = "
                s.id, s.album_id, s.title, s.album_name, s.artist_name, s.artist_id,
                s.display_artist, s.display_album_artist, s.artists_json, s.album_artists_json,
                s.track, s.disc_number, s.year, s.genre, s.genres_json, s.cover_art_id,
                s.size, s.content_type, s.suffix, s.duration,
                s.bit_rate, s.bit_depth, s.sampling_rate, s.channel_count, s.bpm,
                s.path, COALESCE(ups.play_count, 0), ups.last_played_at,
                us.starred_at, ur.rating,
                s.rg_track_gain, s.rg_album_gain, s.rg_track_peak, s.rg_album_peak,
                s.comment, s.created_at";

    fn song_select_sql(where_clause: &str, order_limit: &str) -> String {
        format!(
            "SELECT
                {}
             FROM songs s
             LEFT JOIN user_play_stats ups ON ups.user_id = ?1 AND ups.song_id = s.id
             LEFT JOIN user_stars us ON us.user_id = ?1 AND us.item_type = 'song' AND us.item_id = s.id
             LEFT JOIN user_ratings ur ON ur.user_id = ?1 AND ur.item_type = 'song' AND ur.item_id = s.id
             {where_clause}
             {order_limit}",
            Self::SONG_SELECT_COLUMNS
        )
    }

    fn map_song_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SubsonicSongDto> {
        let album_id: String = r.get(1)?;
        let artists_json: String = r.get(8)?;
        let album_artists_json: String = r.get(9)?;
        let genres_json: String = r.get(14)?;

        let artists: Vec<ContributorRef> = serde_json::from_str(&artists_json).unwrap_or_default();
        let album_artists: Vec<ContributorRef> =
            serde_json::from_str(&album_artists_json).unwrap_or_default();
        let genres: Vec<ItemGenre> = serde_json::from_str(&genres_json).unwrap_or_default();

        let rg_tg: Option<f64> = r.get(30)?;
        let rg_ag: Option<f64> = r.get(31)?;
        let rg_tp: Option<f64> = r.get(32)?;
        let rg_ap: Option<f64> = r.get(33)?;
        let replay_gain = if rg_tg.is_some() || rg_ag.is_some() || rg_tp.is_some() || rg_ap.is_some() {
            Some(ReplayGainInfo {
                track_gain: rg_tg,
                album_gain: rg_ag,
                track_peak: rg_tp,
                album_peak: rg_ap,
            })
        } else {
            None
        };

        let rating = r.get::<_, Option<i64>>(29)?.and_then(|v| if v > 0 { Some(v as u32) } else { None });

        Ok(SubsonicSongDto {
            id: r.get(0)?,
            parent: Some(album_id.clone()),
            is_dir: false,
            is_video: false,
            item_type: "music".to_string(),
            title: r.get(2)?,
            album: Some(r.get(3)?),
            album_id: Some(album_id),
            artist: Some(r.get(4)?),
            artist_id: Some(r.get(5)?),
            display_artist: Some(r.get(6)?),
            display_album_artist: Some(r.get(7)?),
            artists,
            album_artists,
            track: r.get::<_, Option<i64>>(10)?.map(|v| v.max(0) as u32),
            disc_number: r.get::<_, Option<i64>>(11)?.map(|v| v.max(0) as u32),
            year: r.get::<_, Option<i64>>(12)?.map(|v| v.max(0) as u32),
            genre: r.get(13)?,
            genres,
            cover_art: r.get(15)?,
            size: r.get::<_, i64>(16)?.max(0) as u64,
            content_type: r.get(17)?,
            suffix: r.get(18)?,
            duration: r.get::<_, i64>(19)?.max(0) as u32,
            bit_rate: r.get::<_, Option<i64>>(20)?.map(|v| v.max(0) as u32),
            bit_depth: r.get::<_, Option<i64>>(21)?.map(|v| v.max(0) as u32),
            sampling_rate: r.get::<_, Option<i64>>(22)?.map(|v| v.max(0) as u32),
            channel_count: r.get::<_, Option<i64>>(23)?.map(|v| v.max(0) as u32),
            bpm: r.get::<_, Option<i64>>(24)?.map(|v| v.max(0) as u32),
            path: r.get(25)?,
            play_count: r.get::<_, i64>(26)?.max(0) as u64,
            played: r.get(27)?,
            starred: r.get(28)?,
            user_rating: rating,
            replay_gain,
            comment: r.get(34)?,
            created: r.get(35)?,
        })
    }

    fn album_select_sql(where_clause: &str, order_limit: &str) -> String {
        format!(
            "SELECT
                a.id, a.name, a.artist_name, a.artist_id, a.display_artist,
                a.cover_art_id, a.song_count, a.duration, COALESCE(uas.play_count, 0), uas.last_played_at,
                a.created_at, us.starred_at, ur.rating,
                a.year, a.genre, a.genres_json, a.is_compilation
             FROM albums a
             LEFT JOIN (
                 SELECT s.album_id, SUM(ups.play_count) AS play_count, MAX(ups.last_played_at) AS last_played_at
                 FROM user_play_stats ups
                 JOIN songs s ON s.id = ups.song_id
                 WHERE ups.user_id = ?1
                 GROUP BY s.album_id
             ) uas ON uas.album_id = a.id
             LEFT JOIN user_stars us ON us.user_id = ?1 AND us.item_type = 'album' AND us.item_id = a.id
             LEFT JOIN user_ratings ur ON ur.user_id = ?1 AND ur.item_type = 'album' AND ur.item_id = a.id
             {where_clause}
             {order_limit}"
        )
    }

    fn map_album_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SubsonicAlbumDto> {
        let genres_json: String = r.get(15)?;
        let genres: Vec<ItemGenre> = serde_json::from_str(&genres_json).unwrap_or_default();
        let rating = r.get::<_, Option<i64>>(12)?.and_then(|v| if v > 0 { Some(v as u32) } else { None });
        Ok(SubsonicAlbumDto {
            id: r.get(0)?,
            name: r.get(1)?,
            artist: Some(r.get(2)?),
            artist_id: Some(r.get(3)?),
            display_artist: Some(r.get(4)?),
            cover_art: r.get(5)?,
            song_count: r.get::<_, i64>(6)?.max(0) as u32,
            duration: r.get::<_, i64>(7)?.max(0) as u32,
            play_count: r.get::<_, i64>(8)?.max(0) as u64,
            played: r.get(9)?,
            created: r.get(10)?,
            starred: r.get(11)?,
            user_rating: rating,
            year: r.get::<_, Option<i64>>(13)?.map(|v| v.max(0) as u32),
            genre: r.get(14)?,
            genres,
            is_compilation: r.get::<_, i64>(16)? != 0,
            song: None,
        })
    }

    fn artist_select_sql(where_clause: &str, order_limit: &str) -> String {
        format!(
            "SELECT
                ar.id, ar.name, ar.cover_art_id,
                COALESCE((SELECT COUNT(*) FROM albums a WHERE a.artist_id = ar.id), 0) AS album_count,
                us.starred_at, ur.rating
             FROM artists ar
             LEFT JOIN user_stars us ON us.user_id = ?1 AND us.item_type = 'artist' AND us.item_id = ar.id
             LEFT JOIN user_ratings ur ON ur.user_id = ?1 AND ur.item_type = 'artist' AND ur.item_id = ar.id
             {where_clause}
             {order_limit}"
        )
    }

    fn map_artist_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SubsonicArtistDto> {
        let rating = r.get::<_, Option<i64>>(5)?.and_then(|v| if v > 0 { Some(v as u32) } else { None });
        Ok(SubsonicArtistDto {
            id: r.get(0)?,
            name: r.get(1)?,
            cover_art: r.get(2)?,
            album_count: r.get::<_, i64>(3)?.max(0) as u32,
            starred: r.get(4)?,
            user_rating: rating,
            album: None,
        })
    }

    pub fn get_all_artists(&self, user_id: &str) -> Result<Vec<SubsonicArtistDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::artist_select_sql("", "ORDER BY ar.sort_name COLLATE NOCASE ASC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], Self::map_artist_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_artist(&self, user_id: &str, artist_id: &str) -> Result<Option<SubsonicArtistDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::artist_select_sql("WHERE ar.id = ?2", "");
        let maybe_artist = conn
            .query_row(&sql, params![user_id, artist_id], Self::map_artist_row)
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(mut artist) = maybe_artist else {
            return Ok(None);
        };

        let albums_sql = Self::album_select_sql(
            "WHERE a.artist_id = ?2",
            "ORDER BY COALESCE(a.year, 9999) ASC, a.sort_name COLLATE NOCASE ASC",
        );
        let mut stmt = conn.prepare(&albums_sql).map_err(|e| e.to_string())?;
        let albums = stmt
            .query_map(params![user_id, artist_id], Self::map_album_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        artist.album = Some(albums);
        Ok(Some(artist))
    }

    pub fn get_similar_artists(
        &self,
        user_id: &str,
        artist_id: &str,
        count: usize,
    ) -> Result<Vec<SubsonicArtistDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::artist_select_sql(
            "WHERE ar.id != ?2 AND EXISTS (
                SELECT 1 FROM songs s1
                JOIN songs s2 ON s1.genre IS NOT NULL AND s1.genre = s2.genre
                WHERE s1.artist_id = ?2 AND s2.artist_id = ar.id
             )",
            "ORDER BY RANDOM() LIMIT ?3",
        );
        let count = count.clamp(1, 200) as i64;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, artist_id, count], Self::map_artist_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_artist_art_info(&self, artist_id: &str) -> Result<Option<ArtistArtInfo>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT id, name, artist_image_path FROM artists WHERE id = ?1",
            params![artist_id],
            |r| {
                Ok(ArtistArtInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    artist_image_path: r.get(2)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_artist_cached_art(&self, artist_id: &str, has_cached: bool) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if has_cached {
            conn.execute(
                "UPDATE artists SET cached_artist_art = 1, cover_art_id = id, updated_at = ?2 WHERE id = ?1",
                params![artist_id, now],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE artists SET
                    cached_artist_art = 0,
                    cover_art_id = CASE
                        WHEN artist_image_path IS NOT NULL
                          OR EXISTS (SELECT 1 FROM albums a WHERE a.artist_id = artists.id AND a.cover_art_id IS NOT NULL)
                          OR EXISTS (SELECT 1 FROM songs s WHERE s.artist_id = artists.id AND s.cover_art_id IS NOT NULL)
                        THEN artists.id
                        ELSE NULL
                    END,
                    updated_at = ?2
                 WHERE id = ?1",
                params![artist_id, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_album_list(
        &self,
        user_id: &str,
        list_type: &str,
        size: usize,
        offset: usize,
        from_year: Option<u32>,
        to_year: Option<u32>,
        genre: Option<&str>,
    ) -> Result<Vec<SubsonicAlbumDto>, String> {
        let conn = self.read_conn()?;
        let size = size.clamp(1, 500) as i64;
        let offset = offset.min(i64::MAX as usize) as i64;

        let query_albums3 = |sql: &str| -> Result<Vec<SubsonicAlbumDto>, String> {
            let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![user_id, size, offset], Self::map_album_row)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        };

        match list_type {
            "random" => {
                let sql = Self::album_select_sql("", "ORDER BY RANDOM() LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "newest" => {
                let sql = Self::album_select_sql("", "ORDER BY a.created_at DESC, a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "highest" => {
                let sql = Self::album_select_sql("", "ORDER BY COALESCE(ur.rating, 0) DESC, COALESCE(uas.play_count, 0) DESC, a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "frequent" => {
                let sql = Self::album_select_sql("", "ORDER BY COALESCE(uas.play_count, 0) DESC, a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "recent" => {
                let sql = Self::album_select_sql("", "ORDER BY COALESCE(uas.last_played_at, '') DESC, a.created_at DESC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "alphabeticalByArtist" => {
                let sql = Self::album_select_sql("", "ORDER BY a.artist_name COLLATE NOCASE ASC, a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "starred" => {
                let sql = Self::album_select_sql("WHERE us.starred_at IS NOT NULL", "ORDER BY us.starred_at DESC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
            "byYear" => {
                let y1 = from_year.unwrap_or(0);
                let y2 = to_year.unwrap_or(9999);
                let (min_y, max_y, dir) = if y1 <= y2 { (y1, y2, "ASC") } else { (y2, y1, "DESC") };
                let order = format!("ORDER BY a.year {dir}, a.sort_name COLLATE NOCASE ASC LIMIT ?4 OFFSET ?5");
                let sql = Self::album_select_sql("WHERE a.year IS NOT NULL AND a.year BETWEEN ?2 AND ?3", &order);
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![user_id, min_y as i64, max_y as i64, size, offset], Self::map_album_row)
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            }
            "byGenre" => {
                let g = genre.unwrap_or("").trim();
                let sql = Self::album_select_sql(
                    "WHERE LOWER(COALESCE(a.genre, '')) = LOWER(?2)
                     OR EXISTS (SELECT 1 FROM songs s WHERE s.album_id = a.id AND LOWER(COALESCE(s.genre, '')) = LOWER(?2))",
                    "ORDER BY a.sort_name COLLATE NOCASE ASC LIMIT ?3 OFFSET ?4",
                );
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![user_id, g, size, offset], Self::map_album_row)
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            }
            _ => {
                // alphabeticalByName + default
                let sql = Self::album_select_sql("", "ORDER BY a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                query_albums3(&sql)
            }
        }
    }

    pub fn get_album(&self, user_id: &str, album_id: &str) -> Result<Option<SubsonicAlbumDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::album_select_sql("WHERE a.id = ?2", "");
        let maybe_album = conn
            .query_row(&sql, params![user_id, album_id], Self::map_album_row)
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(mut album) = maybe_album else {
            return Ok(None);
        };

        let songs_sql = Self::song_select_sql(
            "WHERE s.album_id = ?2",
            "ORDER BY COALESCE(s.disc_number, 1) ASC, COALESCE(s.track, 9999) ASC, s.sort_title COLLATE NOCASE ASC",
        );
        let mut stmt = conn.prepare(&songs_sql).map_err(|e| e.to_string())?;
        let songs = stmt
            .query_map(params![user_id, album_id], Self::map_song_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        album.song = Some(songs);
        Ok(Some(album))
    }

    pub fn get_song(&self, user_id: &str, song_id: &str) -> Result<Option<SubsonicSongDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::song_select_sql("WHERE s.id = ?2", "");
        conn.query_row(&sql, params![user_id, song_id], Self::map_song_row)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_song_file_info(&self, song_id: &str) -> Result<Option<SongFileInfo>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT id, path, title, artist_name, album_name, content_type, suffix, size, mtime_ms, has_embedded_art, folder_art_path
             FROM songs WHERE id = ?1",
            params![song_id],
            |r| {
                Ok(SongFileInfo {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    title: r.get(2)?,
                    artist: r.get(3)?,
                    album: r.get(4)?,
                    content_type: r.get(5)?,
                    suffix: r.get(6)?,
                    size: r.get::<_, i64>(7)?.max(0) as u64,
                    mtime_ms: r.get(8)?,
                    has_embedded_art: r.get::<_, i64>(9)? != 0,
                    folder_art_path: r.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn find_song_by_artist_title(
        &self,
        artist: Option<&str>,
        title: Option<&str>,
    ) -> Result<Option<SongFileInfo>, String> {
        let conn = self.read_conn()?;
        let t = title.unwrap_or("").trim();
        let a = artist.unwrap_or("").trim();
        if t.is_empty() && a.is_empty() {
            return Ok(None);
        }
        conn.query_row(
            "SELECT id, path, title, artist_name, album_name, content_type, suffix, size, mtime_ms, has_embedded_art, folder_art_path
             FROM songs
             WHERE (?1 = '' OR LOWER(title) = LOWER(?1))
               AND (?2 = '' OR LOWER(artist_name) = LOWER(?2))
             LIMIT 1",
            params![t, a],
            |r| {
                Ok(SongFileInfo {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    title: r.get(2)?,
                    artist: r.get(3)?,
                    album: r.get(4)?,
                    content_type: r.get(5)?,
                    suffix: r.get(6)?,
                    size: r.get::<_, i64>(7)?.max(0) as u64,
                    mtime_ms: r.get(8)?,
                    has_embedded_art: r.get::<_, i64>(9)? != 0,
                    folder_art_path: r.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn resolve_cover_art_song_id(
        &self,
        cover_id: &str,
        user_id: &str,
        is_admin: bool,
    ) -> Result<CoverArtSongLookup, String> {
        let clean = cover_id.trim().strip_prefix("mf-").unwrap_or(cover_id.trim());
        if clean.starts_with("so-") {
            return Ok(match self.get_song_file_info(clean)? {
                Some(song) => CoverArtSongLookup::Found {
                    song: Box::new(song),
                    is_private_playlist: false,
                },
                None => CoverArtSongLookup::NotFound,
            });
        }

        let (target_song_id, is_private_playlist): (Option<String>, bool) = {
            let conn = self.read_conn()?;
            if clean.starts_with("al-") {
                let sid = conn
                    .query_row(
                        "SELECT id FROM songs WHERE album_id = ?1 AND (has_embedded_art = 1 OR folder_art_path IS NOT NULL)
                         ORDER BY COALESCE(disc_number, 1), COALESCE(track, 999) LIMIT 1",
                        params![clean],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                (sid, false)
            } else if clean.starts_with("ar-") {
                let sid = conn
                    .query_row(
                        "SELECT id FROM songs
                         WHERE (artist_id = ?1 OR album_id IN (SELECT id FROM albums WHERE artist_id = ?1))
                           AND (has_embedded_art = 1 OR folder_art_path IS NOT NULL)
                         ORDER BY created_at DESC LIMIT 1",
                        params![clean],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                (sid, false)
            } else if clean.starts_with("pl-") {
                let pl_meta: Option<(String, String, bool)> = conn
                    .query_row(
                        "SELECT id, owner_id, is_public FROM playlists WHERE id = ?1",
                        params![clean],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some((pid, owner_id, is_public)) = pl_meta {
                    if !is_admin && !is_public && owner_id != user_id {
                        return Ok(CoverArtSongLookup::Forbidden);
                    }
                    let sid = conn
                        .query_row(
                            "SELECT pt.song_id FROM playlist_tracks pt
                             JOIN songs s ON s.id = pt.song_id
                             JOIN playlists p ON p.id = pt.playlist_id
                             WHERE pt.playlist_id = ?1
                               AND (p.owner_id = ?2 OR p.is_public = 1 OR ?3 = 1)
                               AND (s.has_embedded_art = 1 OR s.folder_art_path IS NOT NULL)
                             ORDER BY pt.position ASC LIMIT 1",
                            params![pid, user_id, is_admin as i64],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    (sid, !is_public)
                } else {
                    (None, false)
                }
            } else {
                (Some(clean.to_string()), false)
            }
        };

        if let Some(sid) = target_song_id {
            if let Some(song) = self.get_song_file_info(&sid)? {
                return Ok(CoverArtSongLookup::Found {
                    song: Box::new(song),
                    is_private_playlist,
                });
            }
        }
        Ok(CoverArtSongLookup::NotFound)
    }

    fn playlist_cover_songs_with_conn(
        conn: &Connection,
        playlist_id: &str,
    ) -> Result<Vec<SongFileInfo>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.path, s.title, s.artist_name, s.album_name,
                        COALESCE(s.content_type, 'audio/mpeg'), COALESCE(s.suffix, 'mp3'),
                        s.size, s.mtime_ms, s.has_embedded_art, s.folder_art_path,
                        COALESCE(NULLIF(s.album_id, ''), s.cover_art_id, s.id) AS art_group
                 FROM playlist_tracks pt
                 JOIN songs s ON s.id = pt.song_id
                 WHERE pt.playlist_id = ?1
                   AND (s.has_embedded_art = 1 OR s.folder_art_path IS NOT NULL)
                 ORDER BY pt.position ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![playlist_id], |r| {
                Ok((
                    SongFileInfo {
                        id: r.get(0)?,
                        path: r.get(1)?,
                        title: r.get(2)?,
                        artist: r.get(3)?,
                        album: r.get(4)?,
                        content_type: r.get(5)?,
                        suffix: r.get(6)?,
                        size: r.get::<_, i64>(7)?.max(0) as u64,
                        mtime_ms: r.get(8)?,
                        has_embedded_art: r.get::<_, i64>(9)? != 0,
                        folder_art_path: r.get(10)?,
                    },
                    r.get::<_, String>(11)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut seen_groups = HashSet::new();
        let mut selected = Vec::with_capacity(4);
        for row in rows {
            let (info, art_group) = row.map_err(|e| e.to_string())?;
            if seen_groups.insert(art_group) {
                selected.push(info);
                if selected.len() == 4 {
                    break;
                }
            }
        }
        Ok(selected)
    }

    fn playlist_cover_art_id_with_conn(
        conn: &Connection,
        playlist_id: &str,
    ) -> Result<Option<String>, String> {
        let songs = Self::playlist_cover_songs_with_conn(conn, playlist_id)?;
        if songs.is_empty() {
            return Ok(None);
        }
        let mut hasher = Sha256::new();
        for s in &songs {
            hasher.update(s.id.as_bytes());
            hasher.update(b":");
            hasher.update(s.mtime_ms.to_string().as_bytes());
            hasher.update(b";");
        }
        let digest = hex::encode(hasher.finalize());
        let rev = &digest[..8];
        let prefix = if playlist_id.starts_with("pl-") {
            playlist_id.to_string()
        } else {
            format!("pl-{playlist_id}")
        };
        Ok(Some(format!("{prefix}_{rev}")))
    }

    pub fn resolve_playlist_cover_art_songs(
        &self,
        cover_id: &str,
        user_id: &str,
        is_admin: bool,
    ) -> Result<PlaylistCoverLookup, String> {
        let trimmed = cover_id.trim();
        let clean = trimmed.strip_prefix("mf-").unwrap_or(trimmed);
        if clean.is_empty() {
            return Ok(PlaylistCoverLookup::NotFound);
        }

        fn push_unique(vec: &mut Vec<String>, cand: &str) {
            if !cand.is_empty() && !vec.iter().any(|v| v == cand) {
                vec.push(cand.to_string());
            }
        }

        fn add_playlist_variants(vec: &mut Vec<String>, id: &str) {
            push_unique(vec, id);
            if let Some(stripped) = id.strip_prefix("pl-") {
                push_unique(vec, stripped);
            } else if !id.starts_with("so-") && !id.starts_with("al-") && !id.starts_with("ar-") {
                push_unique(vec, &format!("pl-{id}"));
            }
        }

        let mut candidates: Vec<String> = Vec::with_capacity(6);
        add_playlist_variants(&mut candidates, clean);
        if let Some((base, _rev)) = clean.rsplit_once('_') {
            add_playlist_variants(&mut candidates, base);
        }

        let conn = self.read_conn()?;
        for cand in candidates {
            let matched: Option<(String, String, bool)> = conn
                .query_row(
                    "SELECT id, owner_id, is_public FROM playlists WHERE id = ?1",
                    params![cand],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((pid, owner_id, is_public)) = matched {
                if !is_admin && !is_public && owner_id != user_id {
                    return Ok(PlaylistCoverLookup::Forbidden);
                }
                let songs = Self::playlist_cover_songs_with_conn(&conn, &pid)?;
                return Ok(PlaylistCoverLookup::Found {
                    songs,
                    is_private: !is_public,
                });
            }
        }

        Ok(PlaylistCoverLookup::NotFound)
    }

    pub fn get_genres(&self) -> Result<Vec<SubsonicGenreDto>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT genre, COUNT(*) AS song_count, COUNT(DISTINCT album_id) AS album_count
                 FROM songs
                 WHERE genre IS NOT NULL AND TRIM(genre) != ''
                 GROUP BY LOWER(genre)
                 ORDER BY song_count DESC, genre COLLATE NOCASE ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(SubsonicGenreDto {
                    value: r.get(0)?,
                    song_count: r.get::<_, i64>(1)?.max(0) as u32,
                    album_count: r.get::<_, i64>(2)?.max(0) as u32,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_random_songs(
        &self,
        user_id: &str,
        size: usize,
        genre: Option<&str>,
        from_year: Option<u32>,
        to_year: Option<u32>,
    ) -> Result<Vec<SubsonicSongDto>, String> {
        let conn = self.read_conn()?;
        let size = size.clamp(1, 500) as i64;
        let g = genre.unwrap_or("").trim();
        let fy = from_year.unwrap_or(0) as i64;
        let ty = to_year.unwrap_or(9999) as i64;
        let has_year = from_year.is_some() || to_year.is_some();

        let sql = Self::song_select_sql(
            "WHERE (?2 = '' OR LOWER(COALESCE(s.genre, '')) = LOWER(?2))
             AND (?3 = 0 OR (s.year IS NOT NULL AND s.year BETWEEN ?4 AND ?5))",
            "ORDER BY RANDOM() LIMIT ?6",
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, g, has_year as i64, fy, ty, size], Self::map_song_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_songs_by_genre(
        &self,
        user_id: &str,
        genre: &str,
        count: usize,
        offset: usize,
    ) -> Result<Vec<SubsonicSongDto>, String> {
        let conn = self.read_conn()?;
        let count = count.clamp(1, 500) as i64;
        let offset = offset.min(i64::MAX as usize) as i64;
        let sql = Self::song_select_sql(
            "WHERE LOWER(COALESCE(s.genre, '')) = LOWER(?2)",
            "ORDER BY s.artist_name COLLATE NOCASE ASC, s.album_name COLLATE NOCASE ASC, COALESCE(s.track, 999) ASC LIMIT ?3 OFFSET ?4",
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, genre.trim(), count, offset], Self::map_song_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_top_songs(
        &self,
        user_id: &str,
        artist_name: &str,
        count: usize,
    ) -> Result<Vec<SubsonicSongDto>, String> {
        let target = artist_name.trim();
        if target.is_empty() {
            return Ok(Vec::new());
        }
        let target_lower = target.to_lowercase();
        let conn = self.read_conn()?;
        let limit = count.clamp(1, 500);
        let sql = Self::song_select_sql(
            "WHERE LOWER(TRIM(s.artist_name)) = LOWER(?2)
                OR LOWER(TRIM(s.display_artist)) = LOWER(?2)
                OR EXISTS (
                    SELECT 1
                    FROM json_each(CASE WHEN json_valid(s.artists_json) THEN s.artists_json ELSE '[]' END) je
                    WHERE LOWER(TRIM(COALESCE(json_extract(je.value, '$.name'), ''))) = LOWER(?2)
                )
                OR (
                    LOWER(s.display_artist) LIKE LOWER(?3) ESCAPE '\\'
                    AND (
                        s.display_artist LIKE '%;%'
                        OR s.display_artist LIKE '%,%'
                        OR s.display_artist LIKE '%/%'
                        OR s.display_artist LIKE '%&%'
                        OR LOWER(s.display_artist) LIKE '% feat%'
                        OR LOWER(s.display_artist) LIKE '% ft.%'
                        OR LOWER(s.display_artist) LIKE '% ft %'
                        OR LOWER(s.display_artist) LIKE '% with %'
                        OR LOWER(s.display_artist) LIKE '% vs%'
                        OR LOWER(s.display_artist) LIKE '% x %'
                    )
                )",
            "ORDER BY COALESCE(ups.play_count, 0) DESC, COALESCE(ur.rating, 0) DESC, s.sort_title COLLATE NOCASE ASC",
        );
        let like_pattern = format!("%{}%", escape_like_pattern(target));
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, target, like_pattern], Self::map_song_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let song = row.map_err(|e| e.to_string())?;
            if song_matches_artist(&song, &target_lower) {
                out.push(song);
                if out.len() >= limit {
                    break;
                }
            }
        }
        Ok(out)
    }

    pub fn get_similar_songs(
        &self,
        user_id: &str,
        id: &str,
        count: usize,
    ) -> Result<Vec<SubsonicSongDto>, String> {
        let conn = self.read_conn()?;
        let count = count.clamp(1, 200) as i64;
        let seed_genre: Option<String> = if id.starts_with("ar-") {
            conn.query_row(
                "SELECT genre FROM songs WHERE artist_id = ?1 AND genre IS NOT NULL AND TRIM(genre) != '' LIMIT 1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else if id.starts_with("al-") {
            conn.query_row(
                "SELECT genre FROM songs WHERE album_id = ?1 AND genre IS NOT NULL AND TRIM(genre) != '' LIMIT 1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            conn.query_row("SELECT genre FROM songs WHERE id = ?1", params![id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?
                .flatten()
        };

        if let Some(g) = seed_genre.filter(|s| !s.trim().is_empty()) {
            let sql = if id.starts_with("ar-") {
                Self::song_select_sql(
                    "WHERE s.artist_id != ?2 AND LOWER(COALESCE(s.genre, '')) = LOWER(?3)",
                    "ORDER BY RANDOM() LIMIT ?4",
                )
            } else if id.starts_with("al-") {
                Self::song_select_sql(
                    "WHERE s.album_id != ?2 AND LOWER(COALESCE(s.genre, '')) = LOWER(?3)",
                    "ORDER BY RANDOM() LIMIT ?4",
                )
            } else {
                Self::song_select_sql(
                    "WHERE s.id != ?2 AND LOWER(COALESCE(s.genre, '')) = LOWER(?3)",
                    "ORDER BY RANDOM() LIMIT ?4",
                )
            };
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![user_id, id, g, count], Self::map_song_row)
                .map_err(|e| e.to_string())?;
            let songs = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
            if !songs.is_empty() {
                return Ok(songs);
            }
        }

        let sql = Self::song_select_sql("WHERE s.id != ?2", "ORDER BY RANDOM() LIMIT ?3");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, id, count], Self::map_song_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search(
        &self,
        user_id: &str,
        raw_query: &str,
        artist_count: usize,
        artist_offset: usize,
        album_count: usize,
        album_offset: usize,
        song_count: usize,
        song_offset: usize,
    ) -> Result<SearchResults, String> {
        let conn = self.read_conn()?;
        let cleaned = raw_query.trim().trim_matches('"').trim();
        let artist_limit = artist_count.min(5000) as i64;
        let album_limit = album_count.min(5000) as i64;
        let song_limit = song_count.min(5000) as i64;
        let artist_offset = artist_offset.min(i64::MAX as usize) as i64;
        let album_offset = album_offset.min(i64::MAX as usize) as i64;
        let song_offset = song_offset.min(i64::MAX as usize) as i64;

        let mut artists = Vec::new();
        let mut albums = Vec::new();
        let mut songs = Vec::new();

        if cleaned.is_empty() {
            if artist_count > 0 {
                let sql = Self::artist_select_sql("", "ORDER BY ar.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                artists = stmt
                    .query_map(params![user_id, artist_limit, artist_offset], Self::map_artist_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
            if album_count > 0 {
                let sql = Self::album_select_sql("", "ORDER BY a.sort_name COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                albums = stmt
                    .query_map(params![user_id, album_limit, album_offset], Self::map_album_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
            if song_count > 0 {
                let sql = Self::song_select_sql("", "ORDER BY s.artist_name COLLATE NOCASE ASC, s.album_name COLLATE NOCASE ASC, COALESCE(s.track, 999) ASC, s.sort_title COLLATE NOCASE ASC LIMIT ?2 OFFSET ?3");
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                songs = stmt
                    .query_map(params![user_id, song_limit, song_offset], Self::map_song_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
            return Ok((artists, albums, songs));
        }

        let like_q = format!("%{}%", escape_like_pattern(cleaned));

        if artist_count > 0 {
            let fts_match = build_fts_query(cleaned);
            let sql = if fts_match.is_some() {
                Self::artist_select_sql(
                    "WHERE ar.id IN (SELECT artist_id FROM artists_fts WHERE artists_fts MATCH ?2)
                     OR ar.name LIKE ?3 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY ar.sort_name COLLATE NOCASE ASC LIMIT ?4 OFFSET ?5",
                )
            } else {
                Self::artist_select_sql(
                    "WHERE ar.name LIKE ?2 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY ar.sort_name COLLATE NOCASE ASC LIMIT ?3 OFFSET ?4",
                )
            };
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            if let Some(ref fq) = fts_match {
                artists = stmt
                    .query_map(params![user_id, fq, like_q, artist_limit, artist_offset], Self::map_artist_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            } else {
                artists = stmt
                    .query_map(params![user_id, like_q, artist_limit, artist_offset], Self::map_artist_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
        }

        if album_count > 0 {
            let fts_match = build_fts_query(cleaned);
            let sql = if fts_match.is_some() {
                Self::album_select_sql(
                    "WHERE a.id IN (SELECT album_id FROM albums_fts WHERE albums_fts MATCH ?2)
                     OR a.name LIKE ?3 ESCAPE '\\' COLLATE NOCASE OR a.artist_name LIKE ?3 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY a.sort_name COLLATE NOCASE ASC LIMIT ?4 OFFSET ?5",
                )
            } else {
                Self::album_select_sql(
                    "WHERE a.name LIKE ?2 ESCAPE '\\' COLLATE NOCASE OR a.artist_name LIKE ?2 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY a.sort_name COLLATE NOCASE ASC LIMIT ?3 OFFSET ?4",
                )
            };
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            if let Some(ref fq) = fts_match {
                albums = stmt
                    .query_map(params![user_id, fq, like_q, album_limit, album_offset], Self::map_album_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            } else {
                albums = stmt
                    .query_map(params![user_id, like_q, album_limit, album_offset], Self::map_album_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
        }

        if song_count > 0 {
            let fts_match = build_fts_query(cleaned);
            let sql = if fts_match.is_some() {
                Self::song_select_sql(
                    "WHERE s.id IN (SELECT song_id FROM songs_fts WHERE songs_fts MATCH ?2)
                     OR s.title LIKE ?3 ESCAPE '\\' COLLATE NOCASE OR s.artist_name LIKE ?3 ESCAPE '\\' COLLATE NOCASE OR s.album_name LIKE ?3 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY s.sort_title COLLATE NOCASE ASC LIMIT ?4 OFFSET ?5",
                )
            } else {
                Self::song_select_sql(
                    "WHERE s.title LIKE ?2 ESCAPE '\\' COLLATE NOCASE OR s.artist_name LIKE ?2 ESCAPE '\\' COLLATE NOCASE OR s.album_name LIKE ?2 ESCAPE '\\' COLLATE NOCASE",
                    "ORDER BY s.sort_title COLLATE NOCASE ASC LIMIT ?3 OFFSET ?4",
                )
            };
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            if let Some(ref fq) = fts_match {
                songs = stmt
                    .query_map(params![user_id, fq, like_q, song_limit, song_offset], Self::map_song_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            } else {
                songs = stmt
                    .query_map(params![user_id, like_q, song_limit, song_offset], Self::map_song_row)
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            }
        }

        Ok((artists, albums, songs))
    }

    // ==================== Stars, Ratings, Scrobble, Queue ====================

    pub fn set_star(
        &self,
        user_id: &str,
        song_ids: &[String],
        album_ids: &[String],
        artist_ids: &[String],
        starred: bool,
    ) -> Result<(), String> {
        let now = now_iso();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (kind, ids) in [("song", song_ids), ("album", album_ids), ("artist", artist_ids)] {
            for item_id in ids {
                if starred {
                    tx.execute(
                        "INSERT INTO user_stars (user_id, item_type, item_id, starred_at)
                         VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET starred_at = excluded.starred_at",
                        params![user_id, kind, item_id, now],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    tx.execute(
                        "DELETE FROM user_stars WHERE user_id = ?1 AND item_type = ?2 AND item_id = ?3",
                        params![user_id, kind, item_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_starred(
        &self,
        user_id: &str,
    ) -> Result<SearchResults, String> {
        let conn = self.read_conn()?;
        let ar_sql = Self::artist_select_sql("WHERE us.starred_at IS NOT NULL", "ORDER BY us.starred_at DESC");
        let artists = conn
            .prepare(&ar_sql)
            .map_err(|e| e.to_string())?
            .query_map(params![user_id], Self::map_artist_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let al_sql = Self::album_select_sql("WHERE us.starred_at IS NOT NULL", "ORDER BY us.starred_at DESC");
        let albums = conn
            .prepare(&al_sql)
            .map_err(|e| e.to_string())?
            .query_map(params![user_id], Self::map_album_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let so_sql = Self::song_select_sql("WHERE us.starred_at IS NOT NULL", "ORDER BY us.starred_at DESC");
        let songs = conn
            .prepare(&so_sql)
            .map_err(|e| e.to_string())?
            .query_map(params![user_id], Self::map_song_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok((artists, albums, songs))
    }

    pub fn set_rating(&self, user_id: &str, item_id: &str, rating: u32) -> Result<(), String> {
        let item_type = if item_id.starts_with("al-") {
            "album"
        } else if item_id.starts_with("ar-") {
            "artist"
        } else {
            "song"
        };
        let clamped = rating.min(5);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if clamped == 0 {
            conn.execute(
                "DELETE FROM user_ratings WHERE user_id = ?1 AND item_type = ?2 AND item_id = ?3",
                params![user_id, item_type, item_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            let now = now_iso();
            conn.execute(
                "INSERT INTO user_ratings (user_id, item_type, item_id, rating, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at",
                params![user_id, item_type, item_id, clamped as i64, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn record_scrobble(&self, user_id: &str, song_id: &str) -> Result<Option<String>, String> {
        let now = now_iso();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let album_id: Option<String> = tx
            .query_row("SELECT album_id FROM songs WHERE id = ?1", params![song_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(album_id) = album_id else {
            return Ok(None);
        };

        tx.execute(
            "INSERT INTO user_play_stats (user_id, song_id, play_count, last_played_at)
             VALUES (?1, ?2, 1, ?3)
             ON CONFLICT(user_id, song_id) DO UPDATE SET
                play_count = user_play_stats.play_count + 1,
                last_played_at = excluded.last_played_at",
            params![user_id, song_id, now],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "UPDATE songs SET play_count = play_count + 1, last_played_at = ?1 WHERE id = ?2",
            params![now, song_id],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "UPDATE albums SET play_count = play_count + 1, last_played_at = ?1 WHERE id = ?2",
            params![now, album_id],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(album_id))
    }

    pub fn save_play_queue(
        &self,
        user_id: &str,
        current_song_id: Option<&str>,
        position_ms: Option<u64>,
        song_ids: &[String],
        changed_by: &str,
    ) -> Result<(), String> {
        let now = now_iso();
        let json_ids = serde_json::to_string(song_ids).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO play_queues (user_id, current_song_id, position_ms, song_ids_json, changed_by, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(user_id) DO UPDATE SET
                current_song_id = excluded.current_song_id,
                position_ms = excluded.position_ms,
                song_ids_json = excluded.song_ids_json,
                changed_by = excluded.changed_by,
                updated_at = excluded.updated_at",
            params![
                user_id,
                current_song_id,
                position_ms.map(|v| v.min(i64::MAX as u64) as i64),
                json_ids,
                changed_by,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_play_queue(&self, user_id: &str, username: &str) -> Result<Option<PlayQueueDto>, String> {
        let row: Option<PlayQueueRow> = {
            let conn = self.read_conn()?;
            conn.query_row(
                "SELECT current_song_id, position_ms, song_ids_json, changed_by, updated_at
                 FROM play_queues WHERE user_id = ?1",
                params![user_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
        };
        let Some((current, position_ms, song_ids_json, changed_by, changed)) = row else {
            return Ok(None);
        };
        let song_ids: Vec<String> = serde_json::from_str(&song_ids_json).unwrap_or_default();
        let mut entry = Vec::with_capacity(song_ids.len());
        for sid in song_ids {
            if let Some(song) = self.get_song(user_id, &sid)? {
                entry.push(song);
            }
        }
        Ok(Some(PlayQueueDto {
            current,
            position: position_ms.map(|v| v.max(0) as u64),
            username: username.to_string(),
            changed,
            changed_by,
            entry,
        }))
    }

    // ==================== Playlists ====================

    pub fn list_playlists(&self, user_id: &str) -> Result<Vec<SubsonicPlaylistDto>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT
                    p.id, p.name, p.comment, COALESCE(u.username, 'admin'), p.is_public,
                    COUNT(s.id) AS song_count,
                    COALESCE(SUM(s.duration), 0) AS total_duration,
                    p.created_at, p.updated_at
                 FROM playlists p
                 LEFT JOIN users u ON u.id = p.owner_id
                 LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
                 LEFT JOIN songs s ON s.id = pt.song_id
                 WHERE p.owner_id = ?1 OR p.is_public = 1
                 GROUP BY p.id
                 ORDER BY p.updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let mut playlists = stmt
            .query_map(params![user_id], |r| {
                Ok(SubsonicPlaylistDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    comment: r.get(2)?,
                    owner: r.get(3)?,
                    is_public: r.get::<_, i64>(4)? != 0,
                    song_count: r.get::<_, i64>(5)?.max(0) as u32,
                    duration: r.get::<_, i64>(6)?.max(0) as u32,
                    created: r.get(7)?,
                    changed: r.get(8)?,
                    cover_art: None,
                    entry: None,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);

        for pl in &mut playlists {
            pl.cover_art = Self::playlist_cover_art_id_with_conn(&conn, &pl.id)?;
        }
        Ok(playlists)
    }

    pub fn get_playlist(&self, user_id: &str, playlist_id: &str) -> Result<Option<SubsonicPlaylistDto>, String> {
        let conn = self.read_conn()?;
        Self::get_playlist_with_conn(&conn, user_id, false, playlist_id)
    }

    fn get_playlist_with_conn(
        conn: &Connection,
        user_id: &str,
        is_admin: bool,
        playlist_id: &str,
    ) -> Result<Option<SubsonicPlaylistDto>, String> {
        let mut playlist: Option<SubsonicPlaylistDto> = conn
            .query_row(
                "SELECT
                    p.id, p.name, p.comment, COALESCE(u.username, 'admin'), p.is_public,
                    p.created_at, p.updated_at
                 FROM playlists p
                 LEFT JOIN users u ON u.id = p.owner_id
                 WHERE p.id = ?1 AND (?3 = 1 OR p.owner_id = ?2 OR p.is_public = 1)",
                params![playlist_id, user_id, is_admin as i64],
                |r| {
                    Ok(SubsonicPlaylistDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        comment: r.get(2)?,
                        owner: r.get(3)?,
                        is_public: r.get::<_, i64>(4)? != 0,
                        song_count: 0,
                        duration: 0,
                        created: r.get(5)?,
                        changed: r.get(6)?,
                        cover_art: None,
                        entry: None,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(ref mut pl) = playlist else {
            return Ok(None);
        };

        let songs_sql = Self::song_select_sql(
            "JOIN playlist_tracks pt ON pt.song_id = s.id WHERE pt.playlist_id = ?2",
            "ORDER BY pt.position ASC",
        );
        let mut stmt = conn.prepare(&songs_sql).map_err(|e| e.to_string())?;
        let songs = stmt
            .query_map(params![user_id, playlist_id], Self::map_song_row)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        pl.song_count = songs.len() as u32;
        pl.duration = songs.iter().map(|s| s.duration).sum();
        pl.cover_art = Self::playlist_cover_art_id_with_conn(conn, &pl.id)?;
        pl.entry = Some(songs);
        Ok(playlist)
    }

    pub fn create_or_replace_playlist(
        &self,
        user_id: &str,
        is_admin: bool,
        playlist_id: Option<&str>,
        name: Option<&str>,
        song_ids: &[String],
    ) -> Result<SubsonicPlaylistDto, PlaylistWriteError> {
        let now = now_iso();
        let requested_pid = playlist_id.map(str::trim).filter(|s| !s.is_empty());

        let mut conn = self
            .conn
            .lock()
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        let pid = {
            let tx = conn
                .transaction()
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;

            let pid = if let Some(existing_pid) = requested_pid {
                let owner: Option<String> = tx
                    .query_row(
                        "SELECT owner_id FROM playlists WHERE id = ?1",
                        params![existing_pid],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                let Some(owner) = owner else {
                    return Err(PlaylistWriteError::NotFound);
                };
                if owner != user_id && !is_admin {
                    return Err(PlaylistWriteError::Forbidden);
                }
                if let Some(new_name) = name.map(str::trim).filter(|s| !s.is_empty()) {
                    tx.execute(
                        "UPDATE playlists SET name = ?1, updated_at = ?2 WHERE id = ?3",
                        params![new_name, now, existing_pid],
                    )
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                } else {
                    tx.execute(
                        "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
                        params![now, existing_pid],
                    )
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                }
                tx.execute(
                    "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                    params![existing_pid],
                )
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                existing_pid.to_string()
            } else {
                let new_pid = format!("pl-{}", uuid::Uuid::new_v4());
                let pl_name = name
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Untitled Playlist");
                tx.execute(
                    "INSERT INTO playlists (id, owner_id, name, comment, is_public, created_at, updated_at)
                     VALUES (?1, ?2, ?3, NULL, 0, ?4, ?4)",
                    params![new_pid, user_id, pl_name, now],
                )
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                new_pid
            };

            let mut exists_stmt = tx
                .prepare("SELECT 1 FROM songs WHERE id = ?1")
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            let mut ins = tx
                .prepare("INSERT INTO playlist_tracks (playlist_id, position, song_id) VALUES (?1, ?2, ?3)")
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            let mut next_pos: i64 = 0;
            for sid in song_ids {
                let exists: Option<i64> = exists_stmt
                    .query_row(params![sid], |r| r.get(0))
                    .optional()
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                if exists.is_some() {
                    ins.execute(params![pid, next_pos, sid])
                        .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                    next_pos += 1;
                }
            }
            drop(exists_stmt);
            drop(ins);
            tx.commit()
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            pid
        };

        Self::get_playlist_with_conn(&conn, user_id, is_admin, &pid)
            .map_err(PlaylistWriteError::Db)?
            .ok_or_else(|| PlaylistWriteError::Db("Playlist disappeared after save".to_string()))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_playlist(
        &self,
        user_id: &str,
        is_admin: bool,
        playlist_id: &str,
        name: Option<&str>,
        comment: Option<&str>,
        is_public: Option<bool>,
        song_ids_to_add: &[String],
        song_indexes_to_remove: &[usize],
    ) -> Result<(), PlaylistWriteError> {
        let now = now_iso();
        let mut conn = self
            .conn
            .lock()
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        let tx = conn
            .transaction()
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;

        let owner: Option<String> = tx
            .query_row("SELECT owner_id FROM playlists WHERE id = ?1", params![playlist_id], |r| r.get(0))
            .optional()
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        let Some(owner) = owner else {
            return Err(PlaylistWriteError::NotFound);
        };
        if owner != user_id && !is_admin {
            return Err(PlaylistWriteError::Forbidden);
        }

        if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
            tx.execute(
                "UPDATE playlists SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![n, now, playlist_id],
            )
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        }
        if let Some(c) = comment {
            tx.execute(
                "UPDATE playlists SET comment = ?1, updated_at = ?2 WHERE id = ?3",
                params![c, now, playlist_id],
            )
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        }
        if let Some(pub_flag) = is_public {
            tx.execute(
                "UPDATE playlists SET is_public = ?1, updated_at = ?2 WHERE id = ?3",
                params![pub_flag as i64, now, playlist_id],
            )
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        }

        if !song_indexes_to_remove.is_empty() || !song_ids_to_add.is_empty() {
            let mut stmt = tx
                .prepare(
                    "SELECT pt.song_id FROM playlist_tracks pt
                     INNER JOIN songs s ON s.id = pt.song_id
                     WHERE pt.playlist_id = ?1
                     ORDER BY pt.position ASC",
                )
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            let current: Vec<String> = stmt
                .query_map(params![playlist_id], |r| r.get(0))
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            drop(stmt);

            let remove_set: HashSet<usize> = song_indexes_to_remove.iter().copied().collect();
            let mut updated: Vec<String> = current
                .into_iter()
                .enumerate()
                .filter(|(idx, _)| !remove_set.contains(idx))
                .map(|(_, s)| s)
                .collect();
            let mut exists_stmt = tx
                .prepare("SELECT 1 FROM songs WHERE id = ?1")
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            for sid in song_ids_to_add {
                let exists: Option<i64> = exists_stmt
                    .query_row(params![sid], |r| r.get(0))
                    .optional()
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
                if exists.is_some() {
                    updated.push(sid.clone());
                }
            }
            drop(exists_stmt);

            tx.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?1", params![playlist_id])
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            let mut ins = tx
                .prepare("INSERT INTO playlist_tracks (playlist_id, position, song_id) VALUES (?1, ?2, ?3)")
                .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            for (idx, sid) in updated.iter().enumerate() {
                ins.execute(params![playlist_id, idx as i64, sid])
                    .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
            }
            drop(ins);
            tx.execute(
                "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
                params![now, playlist_id],
            )
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        }

        tx.commit()
            .map_err(|e| PlaylistWriteError::Db(e.to_string()))?;
        Ok(())
    }

    pub fn delete_playlist(&self, user_id: &str, is_admin: bool, playlist_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = if is_admin {
            conn.execute("DELETE FROM playlists WHERE id = ?1", params![playlist_id])
        } else {
            conn.execute(
                "DELETE FROM playlists WHERE id = ?1 AND owner_id = ?2",
                params![playlist_id, user_id],
            )
        }
        .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    // ==================== Internet Radio ====================

    pub fn list_radio_stations(&self) -> Result<Vec<RadioStationDto>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare("SELECT id, name, stream_url, homepage_url FROM radio_stations ORDER BY name COLLATE NOCASE ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RadioStationDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    stream_url: r.get(2)?,
                    home_page_url: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn create_radio_station(
        &self,
        name: &str,
        stream_url: &str,
        homepage_url: Option<&str>,
    ) -> Result<RadioStationDto, String> {
        let id = format!("ra-{}", uuid::Uuid::new_v4());
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO radio_stations (id, name, stream_url, homepage_url, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, name.trim(), stream_url.trim(), homepage_url, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(RadioStationDto {
            id,
            name: name.trim().to_string(),
            stream_url: stream_url.trim().to_string(),
            home_page_url: homepage_url.map(str::to_string),
        })
    }

    pub fn update_radio_station(
        &self,
        id: &str,
        name: &str,
        stream_url: &str,
        homepage_url: Option<&str>,
    ) -> Result<bool, String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute(
                "UPDATE radio_stations SET name = ?1, stream_url = ?2, homepage_url = ?3, updated_at = ?4 WHERE id = ?5",
                params![name.trim(), stream_url.trim(), homepage_url, now, id],
            )
            .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    pub fn delete_radio_station(&self, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute("DELETE FROM radio_stations WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    // ==================== Shares ====================

    pub fn create_share(
        &self,
        user_id: &str,
        item_ids: &[String],
        description: Option<&str>,
        expires: Option<String>,
    ) -> Result<ShareRecord, String> {
        let id = format!("sh-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
        let now = now_iso();
        let json_ids = serde_json::to_string(item_ids).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO shares (id, user_id, description, item_ids_json, created_at, expires_at, visit_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
            params![id, user_id, description, json_ids, now, expires],
        )
        .map_err(|e| e.to_string())?;
        drop(conn);
        self.get_share(&id)?.ok_or_else(|| "Share not found".to_string())
    }

    pub fn get_share(&self, id: &str) -> Result<Option<ShareRecord>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT sh.id, sh.user_id, COALESCE(u.username, 'admin'), sh.description,
                    sh.item_ids_json, sh.created_at, sh.expires_at, sh.last_visited_at, sh.visit_count
             FROM shares sh
             LEFT JOIN users u ON u.id = sh.user_id
             WHERE sh.id = ?1",
            params![id],
            |r| {
                let ids_json: String = r.get(4)?;
                Ok(ShareRecord {
                    id: r.get(0)?,
                    user_id: r.get(1)?,
                    username: r.get(2)?,
                    description: r.get(3)?,
                    item_ids: serde_json::from_str(&ids_json).unwrap_or_default(),
                    created: r.get(5)?,
                    expires: r.get(6)?,
                    last_visited: r.get(7)?,
                    visit_count: r.get::<_, i64>(8)?.max(0) as u64,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_shares(&self, user_id: &str, is_admin: bool) -> Result<Vec<ShareRecord>, String> {
        let conn = self.read_conn()?;
        let sql = if is_admin {
            "SELECT sh.id, sh.user_id, COALESCE(u.username, 'admin'), sh.description,
                    sh.item_ids_json, sh.created_at, sh.expires_at, sh.last_visited_at, sh.visit_count
             FROM shares sh LEFT JOIN users u ON u.id = sh.user_id ORDER BY sh.created_at DESC"
        } else {
            "SELECT sh.id, sh.user_id, COALESCE(u.username, 'admin'), sh.description,
                    sh.item_ids_json, sh.created_at, sh.expires_at, sh.last_visited_at, sh.visit_count
             FROM shares sh LEFT JOIN users u ON u.id = sh.user_id WHERE sh.user_id = ?1 ORDER BY sh.created_at DESC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let map_fn = |r: &rusqlite::Row<'_>| -> rusqlite::Result<ShareRecord> {
            let ids_json: String = r.get(4)?;
            Ok(ShareRecord {
                id: r.get(0)?,
                user_id: r.get(1)?,
                username: r.get(2)?,
                description: r.get(3)?,
                item_ids: serde_json::from_str(&ids_json).unwrap_or_default(),
                created: r.get(5)?,
                expires: r.get(6)?,
                last_visited: r.get(7)?,
                visit_count: r.get::<_, i64>(8)?.max(0) as u64,
            })
        };
        let rows = if is_admin {
            stmt.query_map([], map_fn)
        } else {
            stmt.query_map(params![user_id], map_fn)
        }
        .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn update_share(
        &self,
        user_id: &str,
        is_admin: bool,
        id: &str,
        description: Option<&str>,
        expires: ExpiresUpdate,
    ) -> Result<UpdateShareOutcome, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let owner_id: Option<String> = tx
            .query_row("SELECT user_id FROM shares WHERE id = ?1", params![id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(owner_id) = owner_id else {
            return Ok(UpdateShareOutcome::NotFound);
        };
        if !is_admin && owner_id != user_id {
            return Ok(UpdateShareOutcome::Forbidden);
        }

        let desc_action: Option<Option<&str>> = description.map(|raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });

        match (desc_action, expires) {
            (Some(new_desc), ExpiresUpdate::Keep) => {
                tx.execute(
                    "UPDATE shares SET description = ?1 WHERE id = ?2",
                    params![new_desc, id],
                )
                .map_err(|e| e.to_string())?;
            }
            (Some(new_desc), ExpiresUpdate::Clear) => {
                tx.execute(
                    "UPDATE shares SET description = ?1, expires_at = NULL WHERE id = ?2",
                    params![new_desc, id],
                )
                .map_err(|e| e.to_string())?;
            }
            (Some(new_desc), ExpiresUpdate::Set(ref ts)) => {
                tx.execute(
                    "UPDATE shares SET description = ?1, expires_at = ?2 WHERE id = ?3",
                    params![new_desc, ts, id],
                )
                .map_err(|e| e.to_string())?;
            }
            (None, ExpiresUpdate::Keep) => {}
            (None, ExpiresUpdate::Clear) => {
                tx.execute(
                    "UPDATE shares SET expires_at = NULL WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            }
            (None, ExpiresUpdate::Set(ref ts)) => {
                tx.execute(
                    "UPDATE shares SET expires_at = ?1 WHERE id = ?2",
                    params![ts, id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(UpdateShareOutcome::Updated)
    }

    pub fn delete_share(&self, user_id: &str, is_admin: bool, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = if is_admin {
            conn.execute("DELETE FROM shares WHERE id = ?1", params![id])
        } else {
            conn.execute("DELETE FROM shares WHERE id = ?1 AND user_id = ?2", params![id, user_id])
        }
        .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    pub fn increment_share_visit(&self, id: &str) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE shares SET visit_count = visit_count + 1, last_visited_at = ?1 WHERE id = ?2",
            params![now, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn resolve_share_songs(&self, share: &ShareRecord) -> Result<Vec<SubsonicSongDto>, String> {
        let mut songs = Vec::new();
        let mut seen = HashSet::new();
        for item_id in &share.item_ids {
            if item_id.starts_with("al-") {
                if let Some(album) = self.get_album(&share.user_id, item_id)? {
                    for s in album.song.unwrap_or_default() {
                        if seen.insert(s.id.clone()) {
                            songs.push(s);
                        }
                    }
                }
            } else if item_id.starts_with("pl-") {
                if let Some(pl) = self.get_playlist(&share.user_id, item_id)? {
                    for s in pl.entry.unwrap_or_default() {
                        if seen.insert(s.id.clone()) {
                            songs.push(s);
                        }
                    }
                }
            } else if let Some(s) = self.get_song(&share.user_id, item_id)? {
                if seen.insert(s.id.clone()) {
                    songs.push(s);
                }
            }
        }
        Ok(songs)
    }

    // ==================== Plugin State ====================

    pub fn get_plugin_enabled(&self, plugin_id: &str) -> Result<Option<bool>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT enabled FROM plugin_states WHERE plugin_id = ?1",
            params![plugin_id],
            |r| Ok(r.get::<_, i64>(0)? != 0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_plugin_enabled(&self, plugin_id: &str, enabled: bool) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO plugin_states (plugin_id, enabled, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(plugin_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
            params![plugin_id, enabled as i64, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ==================== Waveforms ====================

    pub fn get_waveform(&self, song_id: &str, expected_mtime_ms: i64) -> Result<Option<Vec<u8>>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT peaks FROM song_waveforms WHERE song_id = ?1 AND mtime_ms = ?2",
            params![song_id, expected_mtime_ms],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_waveform(&self, song_id: &str, mtime_ms: i64, peaks: &[u8]) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO song_waveforms (song_id, mtime_ms, peaks, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(song_id) DO UPDATE SET
                mtime_ms = excluded.mtime_ms,
                peaks = excluded.peaks,
                updated_at = excluded.updated_at",
            params![song_id, mtime_ms, peaks, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ==================== Smart Playlists ====================

    fn map_smart_playlist_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SmartPlaylistRecord> {
        let limit_count = r
            .get::<_, Option<i64>>(8)?
            .and_then(|v| if v > 0 { u32::try_from(v).ok() } else { None });
        Ok(SmartPlaylistRecord {
            id: r.get(0)?,
            owner_id: r.get(1)?,
            name: r.get(2)?,
            comment: r.get(3)?,
            match_mode: r.get(4)?,
            rules_json: r.get(5)?,
            sort_by: r.get(6)?,
            sort_dir: r.get(7)?,
            limit_count,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    }

    pub fn list_smart_playlists_for_user(&self, user_id: &str) -> Result<Vec<SmartPlaylistRecord>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, owner_id, name, comment, match_mode, rules_json, sort_by, sort_dir,
                        limit_count, created_at, updated_at
                 FROM smart_playlists
                 WHERE owner_id = ?1
                 ORDER BY updated_at DESC, name COLLATE NOCASE ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], Self::map_smart_playlist_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_smart_playlist(&self, id: &str) -> Result<Option<SmartPlaylistRecord>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT id, owner_id, name, comment, match_mode, rules_json, sort_by, sort_dir,
                    limit_count, created_at, updated_at
             FROM smart_playlists
             WHERE id = ?1",
            params![id],
            Self::map_smart_playlist_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn create_smart_playlist(&self, record: &SmartPlaylistRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO smart_playlists (
                id, owner_id, name, comment, match_mode, rules_json, sort_by, sort_dir,
                limit_count, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                record.id,
                record.owner_id,
                record.name,
                record.comment,
                record.match_mode,
                record.rules_json,
                record.sort_by,
                record.sort_dir,
                record.limit_count.map(i64::from),
                record.created_at,
                record.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_smart_playlist(&self, record: &SmartPlaylistRecord) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let affected = conn
            .execute(
                "UPDATE smart_playlists
                 SET name = ?1, comment = ?2, match_mode = ?3, rules_json = ?4,
                     sort_by = ?5, sort_dir = ?6, limit_count = ?7, updated_at = ?8
                 WHERE id = ?9 AND owner_id = ?10",
                params![
                    record.name,
                    record.comment,
                    record.match_mode,
                    record.rules_json,
                    record.sort_by,
                    record.sort_dir,
                    record.limit_count.map(i64::from),
                    record.updated_at,
                    record.id,
                    record.owner_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn delete_smart_playlist(
        &self,
        id: &str,
        owner_id: &str,
        is_admin: bool,
    ) -> Result<bool, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let affected = if is_admin {
            tx.execute("DELETE FROM smart_playlists WHERE id = ?1", params![id])
        } else {
            tx.execute(
                "DELETE FROM smart_playlists WHERE id = ?1 AND owner_id = ?2",
                params![id, owner_id],
            )
        }
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn list_all_songs_for_user_rules(&self, user_id: &str) -> Result<Vec<SubsonicSongDto>, String> {
        let conn = self.read_conn()?;
        let sql = Self::song_select_sql(
            "",
            "ORDER BY s.artist_name COLLATE NOCASE ASC, s.album_name COLLATE NOCASE ASC, COALESCE(s.disc_number, 1) ASC, COALESCE(s.track, 0) ASC, s.title COLLATE NOCASE ASC",
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], Self::map_song_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    // ==================== Lyrics Offsets ====================

    pub fn get_lyrics_offset(&self, user_id: &str, song_id: &str) -> Result<i32, String> {
        let conn = self.read_conn()?;
        let val: Option<i64> = conn
            .query_row(
                "SELECT offset_ms FROM song_lyrics_offsets WHERE user_id = ?1 AND song_id = ?2",
                params![user_id, song_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(val
            .map(|v| v.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32)
            .unwrap_or(0))
    }

    pub fn set_lyrics_offset(&self, user_id: &str, song_id: &str, offset_ms: i32) -> Result<(), String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO song_lyrics_offsets (user_id, song_id, offset_ms, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(user_id, song_id) DO UPDATE SET
                offset_ms = excluded.offset_ms,
                updated_at = excluded.updated_at",
            params![user_id, song_id, i64::from(offset_ms), now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ==================== Play History ====================

    pub fn record_play_history(
        &self,
        user_id: &str,
        song_id: &str,
        duration_secs: u32,
        played_at: &str,
    ) -> Result<(), String> {
        let id = uuid::Uuid::new_v4().to_string();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO play_history (id, user_id, song_id, played_at, duration_secs)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, user_id, song_id, played_at, i64::from(duration_secs)],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn play_history_select_sql(where_clause: &str, order_limit: &str) -> String {
        format!(
            "SELECT
                {},
                ph.id, ph.played_at, ph.duration_secs
             FROM play_history ph
             JOIN songs s ON s.id = ph.song_id
             LEFT JOIN user_play_stats ups ON ups.user_id = ?1 AND ups.song_id = s.id
             LEFT JOIN user_stars us ON us.user_id = ?1 AND us.item_type = 'song' AND us.item_id = s.id
             LEFT JOIN user_ratings ur ON ur.user_id = ?1 AND ur.item_type = 'song' AND ur.item_id = s.id
             {where_clause}
             {order_limit}",
            Self::SONG_SELECT_COLUMNS
        )
    }

    fn map_play_history_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<PlayHistoryRow> {
        let song = Self::map_song_row(r)?;
        let raw_duration = r.get::<_, i64>(38)?.max(0);
        let duration_secs = u32::try_from(raw_duration).unwrap_or(u32::MAX);
        Ok(PlayHistoryRow {
            id: r.get(36)?,
            song,
            played_at: r.get(37)?,
            duration_secs,
        })
    }

    pub fn get_play_history_for_user(
        &self,
        user_id: &str,
        limit: usize,
    ) -> Result<Vec<PlayHistoryRow>, String> {
        let clamped_limit = limit.clamp(1, 1000) as i64;
        let conn = self.read_conn()?;
        let sql = Self::play_history_select_sql(
            "WHERE ph.user_id = ?1",
            "ORDER BY ph.played_at DESC, ph.rowid DESC LIMIT ?2",
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id, clamped_limit], Self::map_play_history_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_play_history_since(
        &self,
        user_id: &str,
        since_iso: Option<&str>,
    ) -> Result<Vec<PlayHistoryRow>, String> {
        let conn = self.read_conn()?;
        let trimmed = since_iso.map(str::trim).filter(|s| !s.is_empty());
        if let Some(since) = trimmed {
            let sql = Self::play_history_select_sql(
                "WHERE ph.user_id = ?1 AND ph.played_at >= ?2",
                "ORDER BY ph.played_at DESC, ph.rowid DESC LIMIT 50000",
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![user_id, since], Self::map_play_history_row)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())
        } else {
            let sql = Self::play_history_select_sql(
                "WHERE ph.user_id = ?1",
                "ORDER BY ph.played_at DESC, ph.rowid DESC LIMIT 50000",
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![user_id], Self::map_play_history_row)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())
        }
    }

    // ==================== User Scrobblers ====================

    fn map_user_scrobbler_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<UserScrobblerRow> {
        Ok(UserScrobblerRow {
            user_id: r.get(0)?,
            listenbrainz_enabled: r.get::<_, i64>(1)? != 0,
            listenbrainz_token_enc: r.get(2)?,
            lastfm_enabled: r.get::<_, i64>(3)? != 0,
            lastfm_api_key_enc: r.get(4)?,
            lastfm_api_secret_enc: r.get(5)?,
            lastfm_session_key_enc: r.get(6)?,
            updated_at: r.get(7)?,
        })
    }

    pub fn get_user_scrobbler_row(&self, user_id: &str) -> Result<Option<UserScrobblerRow>, String> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT user_id, listenbrainz_enabled, listenbrainz_token_enc,
                    lastfm_enabled, lastfm_api_key_enc, lastfm_api_secret_enc,
                    lastfm_session_key_enc, updated_at
             FROM user_scrobblers
             WHERE user_id = ?1",
            params![user_id],
            Self::map_user_scrobbler_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_enabled_scrobblers(&self) -> Result<Vec<UserScrobblerRow>, String> {
        let conn = self.read_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT user_id, listenbrainz_enabled, listenbrainz_token_enc,
                        lastfm_enabled, lastfm_api_key_enc, lastfm_api_secret_enc,
                        lastfm_session_key_enc, updated_at
                 FROM user_scrobblers
                 WHERE listenbrainz_enabled != 0 OR lastfm_enabled != 0
                 ORDER BY user_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_user_scrobbler_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_user_scrobbler_row(&self, row: &UserScrobblerRow) -> Result<(), String> {
        let updated_at = if row.updated_at.trim().is_empty() {
            now_iso()
        } else {
            row.updated_at.clone()
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO user_scrobblers (
                user_id, listenbrainz_enabled, listenbrainz_token_enc,
                lastfm_enabled, lastfm_api_key_enc, lastfm_api_secret_enc,
                lastfm_session_key_enc, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(user_id) DO UPDATE SET
                listenbrainz_enabled = excluded.listenbrainz_enabled,
                listenbrainz_token_enc = excluded.listenbrainz_token_enc,
                lastfm_enabled = excluded.lastfm_enabled,
                lastfm_api_key_enc = excluded.lastfm_api_key_enc,
                lastfm_api_secret_enc = excluded.lastfm_api_secret_enc,
                lastfm_session_key_enc = excluded.lastfm_session_key_enc,
                updated_at = excluded.updated_at",
            params![
                row.user_id,
                row.listenbrainz_enabled as i64,
                row.listenbrainz_token_enc,
                row.lastfm_enabled as i64,
                row.lastfm_api_key_enc,
                row.lastfm_api_secret_enc,
                row.lastfm_session_key_enc,
                updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ==================== Maintenance & Duplicates ====================

    pub fn db_maintenance_stats(&self) -> Result<DbMaintenanceStats, String> {
        let db_bytes = std::fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
        let mut wal_os = self.db_path.as_os_str().to_os_string();
        wal_os.push("-wal");
        let wal_bytes = std::fs::metadata(PathBuf::from(wal_os))
            .map(|m| m.len())
            .unwrap_or(0);

        let conn = self.read_conn()?;
        let count_query = |sql: &str| -> Result<u64, String> {
            let n: i64 = conn.query_row(sql, [], |r| r.get(0)).map_err(|e| e.to_string())?;
            Ok(n.max(0) as u64)
        };

        Ok(DbMaintenanceStats {
            db_bytes,
            wal_bytes,
            songs: count_query("SELECT COUNT(*) FROM songs")?,
            albums: count_query("SELECT COUNT(*) FROM albums")?,
            artists: count_query("SELECT COUNT(*) FROM artists")?,
            users: count_query("SELECT COUNT(*) FROM users")?,
            playlists: count_query("SELECT COUNT(*) FROM playlists")?,
            shares: count_query("SELECT COUNT(*) FROM shares")?,
            smart_playlists: count_query("SELECT COUNT(*) FROM smart_playlists")?,
            play_history: count_query("SELECT COUNT(*) FROM play_history")?,
        })
    }

    pub fn optimize_database(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let has_fts: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('songs_fts', 'albums_fts', 'artists_fts')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if has_fts == 3 {
            conn.execute_batch(
                "
                DELETE FROM songs_fts;
                INSERT INTO songs_fts (song_id, title, artist, album, genre)
                SELECT id, title, artist_name, album_name, COALESCE(genre, '') FROM songs;

                DELETE FROM albums_fts;
                INSERT INTO albums_fts (album_id, name, artist, genre)
                SELECT id, name, artist_name, COALESCE(genre, '') FROM albums;

                DELETE FROM artists_fts;
                INSERT INTO artists_fts (artist_id, name)
                SELECT id, name FROM artists;
                ",
            )
            .map_err(|e| format!("Failed to rebuild FTS5 tables: {e}"))?;
        }
        conn.execute_batch(
            "
            PRAGMA wal_checkpoint(TRUNCATE);
            VACUUM;
            PRAGMA optimize;
            ",
        )
        .map_err(|e| format!("Failed to optimize database: {e}"))?;
        Ok(())
    }

    pub fn vacuum_backup_into(&self, dest: &Path) -> Result<(), String> {
        let dest_str = dest
            .to_str()
            .ok_or_else(|| "Backup destination path must be valid UTF-8".to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("VACUUM INTO ?1", params![dest_str])
            .map_err(|e| format!("Failed to create SQLite backup: {e}"))?;
        Ok(())
    }

    pub fn find_duplicate_songs(&self, user_id: &str) -> Result<Vec<DuplicateSongGroup>, String> {
        let songs = self.list_all_songs_for_user_rules(user_id)?;
        let mut groups: HashMap<String, Vec<SubsonicSongDto>> = HashMap::new();
        for song in songs {
            let artist_raw = song.artist.as_deref().unwrap_or("");
            let artist_norm = normalize_duplicate_token(artist_raw);
            let title_norm = normalize_duplicate_token(&song.title);
            if artist_norm.is_empty() || title_norm.is_empty() {
                continue;
            }
            let key = format!("{artist_norm}::{title_norm}");
            groups.entry(key).or_default().push(song);
        }

        let mut result: Vec<DuplicateSongGroup> = groups
            .into_iter()
            .filter(|(_, list)| list.len() > 1)
            .map(|(key, mut list)| {
                list.sort_by(|a, b| {
                    b.bit_rate
                        .unwrap_or(0)
                        .cmp(&a.bit_rate.unwrap_or(0))
                        .then_with(|| b.size.cmp(&a.size))
                        .then_with(|| a.path.cmp(&b.path))
                });
                let artist = list[0]
                    .artist
                    .clone()
                    .unwrap_or_else(|| "Unknown Artist".to_string());
                let title = list[0].title.clone();
                DuplicateSongGroup {
                    key,
                    artist,
                    title,
                    songs: list,
                }
            })
            .collect();
        result.sort_by(|a, b| a.key.cmp(&b.key));
        Ok(result)
    }
}

fn normalize_duplicate_token(raw: &str) -> String {
    raw.split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

fn escape_like_pattern(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn display_artist_has_token(display: &str, target_lower: &str) -> bool {
    let lower = display.to_lowercase();
    if lower.split(';').map(str::trim).any(|p| p == target_lower) {
        return true;
    }
    let mut normalized = lower.replace([';', ',', '/', '&'], "\n");
    for sep in [
        " feat. ",
        " feat ",
        " ft. ",
        " ft ",
        " featuring ",
        " with ",
        " vs. ",
        " vs ",
        " x ",
    ] {
        normalized = normalized.replace(sep, "\n");
    }
    normalized
        .lines()
        .map(str::trim)
        .any(|part| !part.is_empty() && part == target_lower)
}

fn song_matches_artist(song: &SubsonicSongDto, target_lower: &str) -> bool {
    if song
        .artist
        .as_deref()
        .is_some_and(|a| a.trim().to_lowercase() == target_lower)
    {
        return true;
    }
    if song
        .display_artist
        .as_deref()
        .is_some_and(|a| a.trim().to_lowercase() == target_lower)
    {
        return true;
    }
    if song
        .artists
        .iter()
        .any(|c| c.name.trim().to_lowercase() == target_lower)
    {
        return true;
    }
    song.display_artist
        .as_deref()
        .is_some_and(|d| display_artist_has_token(d, target_lower))
}

fn build_fts_query(raw: &str) -> Option<String> {
    let terms: Vec<String> = raw
        .split_whitespace()
        .map(|part| {
            part.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .map(|s| format!("\"{s}\"*"))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_and_delete_user_protect_last_admin() {
        let tmp = std::env::temp_dir().join(format!("nd-db-admin-test-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let admin1 = db.create_user("admin1", "enc1", None, true).unwrap();
        let member = db.create_user("member1", "enc2", None, false).unwrap();

        // Cannot demote or delete the last admin
        assert!(db.update_user(&admin1.id, None, None, Some(false)).is_err());
        assert!(db.delete_user(&admin1.id).is_err());

        // Non-admin deletion succeeds
        assert!(db.delete_user(&member.id).unwrap());

        // Promoting a second admin allows demoting/deleting the first
        let admin2 = db.create_user("admin2", "enc3", None, true).unwrap();
        let demoted = db
            .update_user(&admin1.id, None, None, Some(false))
            .unwrap()
            .unwrap();
        assert!(!demoted.is_admin);
        assert!(db.delete_user(&admin1.id).unwrap());
        assert!(db.delete_user(&admin2.id).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn create_initial_admin_if_empty_is_atomic_under_concurrent_calls() {
        let tmp = std::env::temp_dir().join(format!("nd-db-init-race-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();

        let barrier = std::sync::Arc::new(std::sync::Barrier::new(6));
        let mut handles = Vec::new();
        for i in 0..6 {
            let db_c = db.clone();
            let bar = barrier.clone();
            handles.push(std::thread::spawn(move || {
                bar.wait();
                db_c.create_initial_admin_if_empty(&format!("admin_{i}"), "enc_pw", None)
            }));
        }

        let mut successes = 0usize;
        let mut already_init = 0usize;
        for h in handles {
            match h.join().unwrap() {
                Ok(u) => {
                    assert!(u.is_admin);
                    successes += 1;
                }
                Err(InitialSetupError::AlreadyInitialized) => already_init += 1,
                Err(other) => panic!("unexpected error: {other:?}"),
            }
        }
        assert_eq!(successes, 1);
        assert_eq!(already_init, 5);
        assert_eq!(db.user_count().unwrap(), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn update_share_enforces_ownership_and_expires_modes() {
        let tmp = std::env::temp_dir().join(format!("nd-db-share-test-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let admin = db.create_user("admin", "enc1", None, true).unwrap();
        let member = db.create_user("member", "enc2", None, false).unwrap();

        let share = db
            .create_share(
                &admin.id,
                &["tr-1".to_string()],
                Some("Initial"),
                Some("2030-01-01T00:00:00Z".to_string()),
            )
            .unwrap();

        // Missing share -> NotFound
        assert_eq!(
            db.update_share(&admin.id, true, "sh-missing", None, ExpiresUpdate::Keep)
                .unwrap(),
            UpdateShareOutcome::NotFound
        );

        // Non-owner non-admin -> Forbidden
        assert_eq!(
            db.update_share(&member.id, false, &share.id, Some("Hacked"), ExpiresUpdate::Keep)
                .unwrap(),
            UpdateShareOutcome::Forbidden
        );

        // Owner Keep preserves expires_at
        assert_eq!(
            db.update_share(&admin.id, false, &share.id, Some("Updated"), ExpiresUpdate::Keep)
                .unwrap(),
            UpdateShareOutcome::Updated
        );
        let after_keep = db.get_share(&share.id).unwrap().unwrap();
        assert_eq!(after_keep.description.as_deref(), Some("Updated"));
        assert_eq!(after_keep.expires.as_deref(), Some("2030-01-01T00:00:00Z"));

        // Clear sets expires_at = NULL
        assert_eq!(
            db.update_share(&admin.id, false, &share.id, None, ExpiresUpdate::Clear)
                .unwrap(),
            UpdateShareOutcome::Updated
        );
        let after_clear = db.get_share(&share.id).unwrap().unwrap();
        assert_eq!(after_clear.description.as_deref(), Some("Updated"));
        assert_eq!(after_clear.expires, None);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn make_test_track(
        rel_path: &str,
        title: &str,
        artist_name: &str,
        display_artist: &str,
        album_name: &str,
        genre: Option<&str>,
        artists_json: &str,
    ) -> UpsertTrackData {
        let artist_id = deterministic_id("ar", &artist_name.to_ascii_lowercase());
        let album_id = deterministic_id(
            "al",
            &format!(
                "{}::{}",
                artist_name.to_ascii_lowercase(),
                album_name.to_ascii_lowercase()
            ),
        );
        UpsertTrackData {
            song_id: deterministic_id("so", rel_path),
            rel_path: rel_path.to_string(),
            parent_dir: "test".to_string(),
            title: title.to_string(),
            sort_title: normalize_sort_key(title),
            album_id,
            album_name: album_name.to_string(),
            album_sort_name: normalize_sort_key(album_name),
            artist_id: artist_id.clone(),
            artist_name: artist_name.to_string(),
            artist_sort_name: normalize_sort_key(artist_name),
            album_artist_id: artist_id,
            album_artist_name: artist_name.to_string(),
            album_artist_sort_name: normalize_sort_key(artist_name),
            display_artist: display_artist.to_string(),
            display_album_artist: display_artist.to_string(),
            artists_json: artists_json.to_string(),
            album_artists_json: artists_json.to_string(),
            track: Some(1),
            disc_number: Some(1),
            year: Some(2024),
            genre: genre.map(str::to_string),
            genres_json: "[]".to_string(),
            is_compilation: false,
            has_embedded_art: false,
            folder_art_path: None,
            artist_art_path: None,
            cover_art_id: None,
            size: 1024,
            mtime_ms: 1000,
            content_type: "audio/mpeg".to_string(),
            suffix: "mp3".to_string(),
            duration: 180,
            bit_rate: Some(320),
            bit_depth: None,
            sampling_rate: Some(44100),
            channel_count: Some(2),
            bpm: None,
            comment: None,
            rg_track_gain: None,
            rg_album_gain: None,
            rg_track_peak: None,
            rg_album_peak: None,
        }
    }

    #[test]
    fn search_punctuation_and_like_metachar_queries_succeed() {
        let tmp = std::env::temp_dir().join(format!("nd-db-search-punct-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();

        db.commit_scan_changes(
            &[
                make_test_track("a/1.mp3", "!!!", "!!!", "!!!", "!!!", Some("Punk"), "[]"),
                make_test_track("a/2.mp3", "???", "???", "???", "???", Some("Rock"), "[]"),
                make_test_track("a/3.mp3", "foo_bar", "100%", "100%", "100%", Some("Pop"), "[]"),
                make_test_track(
                    "a/4.mp3",
                    "Normal Song",
                    "Normal Artist",
                    "Normal Artist",
                    "Normal Album",
                    Some("Pop"),
                    "[]",
                ),
            ],
            &std::collections::HashSet::new(),
            false,
        )
        .unwrap();

        let (artists, albums, songs) = db.search(&user.id, "!!!", 10, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(artists.len(), 1);
        assert_eq!(artists[0].name, "!!!");
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].name, "!!!");
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].title, "!!!");

        let (artists_q, _, _) = db.search(&user.id, "???", 10, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(artists_q.len(), 1);
        assert_eq!(artists_q[0].name, "???");

        let (artists_pct, albums_pct, songs_pct) =
            db.search(&user.id, "%", 10, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(artists_pct.len(), 1);
        assert_eq!(artists_pct[0].name, "100%");
        assert_eq!(albums_pct.len(), 1);
        assert_eq!(albums_pct[0].name, "100%");
        assert_eq!(songs_pct.len(), 1);
        assert_eq!(songs_pct[0].title, "foo_bar");

        let (_, _, songs_us) = db.search(&user.id, "_", 10, 0, 10, 0, 10, 0).unwrap();
        assert_eq!(songs_us.len(), 1);
        assert_eq!(songs_us[0].title, "foo_bar");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn search_and_list_clamp_huge_limit_and_offset() {
        let tmp = std::env::temp_dir().join(format!("nd-db-clamp-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();

        db.commit_scan_changes(
            &[
                make_test_track(
                    "c/1.mp3",
                    "Alpha Song",
                    "Alpha",
                    "Alpha",
                    "Alpha Album",
                    Some("Electronic"),
                    "[]",
                ),
                make_test_track(
                    "c/2.mp3",
                    "Beta Song",
                    "Beta",
                    "Beta",
                    "Beta Album",
                    Some("Electronic"),
                    "[]",
                ),
            ],
            &std::collections::HashSet::new(),
            false,
        )
        .unwrap();

        // Huge offset must return empty results, never wrap negative to OFFSET 0
        let (a_empty, al_empty, s_empty) = db
            .search(&user.id, "", 10, usize::MAX, 10, usize::MAX, 10, usize::MAX)
            .unwrap();
        assert!(a_empty.is_empty());
        assert!(al_empty.is_empty());
        assert!(s_empty.is_empty());

        let (a_q_empty, al_q_empty, s_q_empty) = db
            .search(
                &user.id,
                "Alpha",
                usize::MAX,
                usize::MAX,
                usize::MAX,
                usize::MAX,
                usize::MAX,
                usize::MAX,
            )
            .unwrap();
        assert!(a_q_empty.is_empty());
        assert!(al_q_empty.is_empty());
        assert!(s_q_empty.is_empty());

        // Huge song_count at offset 0 still works cleanly with clamped LIMIT
        let (_, _, s_all) = db
            .search(&user.id, "Alpha", 0, 0, 0, 0, usize::MAX, 0)
            .unwrap();
        assert_eq!(s_all.len(), 1);

        // get_album_list & get_songs_by_genre with usize::MAX offset must return empty
        let albums = db
            .get_album_list(&user.id, "alphabeticalByName", 10, usize::MAX, None, None, None)
            .unwrap();
        assert!(albums.is_empty());

        let genre_songs = db
            .get_songs_by_genre(&user.id, "Electronic", 10, usize::MAX)
            .unwrap();
        assert!(genre_songs.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn get_top_songs_matches_exact_and_delimited_artists_not_substrings() {
        let tmp = std::env::temp_dir().join(format!("nd-db-top-songs-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();

        db.commit_scan_changes(
            &[
                make_test_track(
                    "t/1.mp3",
                    "La Femme d'Argent",
                    "Air",
                    "Air",
                    "Moon Safari",
                    Some("Electronic"),
                    r#"[{"name":"Air"}]"#,
                ),
                make_test_track(
                    "t/2.mp3",
                    "All I Need",
                    "Air",
                    "Air; Guest",
                    "Moon Safari",
                    Some("Electronic"),
                    "[]",
                ),
                make_test_track(
                    "t/3.mp3",
                    "You Make It Easy",
                    "Beth Hirsch",
                    "Beth Hirsch; Air",
                    "Moon Safari",
                    Some("Electronic"),
                    "[]",
                ),
                make_test_track(
                    "t/4.mp3",
                    "Bruises",
                    "Chairlift",
                    "Chairlift",
                    "Does You Inspire You",
                    Some("Indie"),
                    r#"[{"name":"Chairlift"}]"#,
                ),
                make_test_track(
                    "t/5.mp3",
                    "Master of Puppets",
                    "Metallica",
                    "Metallica",
                    "Master of Puppets",
                    Some("Metal"),
                    r#"[{"name":"Metallica"}]"#,
                ),
                make_test_track(
                    "t/6.mp3",
                    "Collab Track",
                    "Daft Punk",
                    "Daft Punk feat. Chairlift",
                    "Random",
                    Some("Electronic"),
                    r#"[{"name":"Daft Punk"},{"name":"Chairlift"}]"#,
                ),
            ],
            &std::collections::HashSet::new(),
            false,
        )
        .unwrap();

        let air_top = db.get_top_songs(&user.id, "Air", 50).unwrap();
        let air_titles: Vec<&str> = air_top.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(air_titles.len(), 3, "unexpected Air top songs: {air_titles:?}");
        assert!(air_titles.contains(&"La Femme d'Argent"));
        assert!(air_titles.contains(&"All I Need"));
        assert!(air_titles.contains(&"You Make It Easy"));

        let al_top = db.get_top_songs(&user.id, "Al", 50).unwrap();
        assert!(al_top.is_empty(), "Al should not match Metallica: {al_top:?}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn normalize_sort_key_strips_all_ignored_articles() {
        assert_eq!(normalize_sort_key("La Mer"), "mer");
        assert_eq!(normalize_sort_key("Los Lobos"), "lobos");
        assert_eq!(normalize_sort_key("El Paso"), "paso");
        assert_eq!(normalize_sort_key("Les Mis"), "mis");
        assert_eq!(normalize_sort_key("Las Vegas"), "vegas");
        assert_eq!(normalize_sort_key("Le Freak"), "freak");
        assert_eq!(normalize_sort_key("The Doors"), "doors");
        assert_eq!(normalize_sort_key("An Honest Man"), "honest man");
        assert_eq!(normalize_sort_key("A Tribe Called Quest"), "tribe called quest");
        assert_eq!(normalize_sort_key("La"), "la");
    }

    #[test]
    fn startup_migration_heals_orphaned_playlist_tracks_and_gaps() {
        let tmp = std::env::temp_dir().join(format!("nd-db-pl-heal-{}", uuid::Uuid::new_v4()));
        {
            let db = Database::open(&tmp).unwrap();
            let user = db.create_user("tester", "enc", None, true).unwrap();
            db.commit_scan_changes(
                &[
                    make_test_track("p/1.mp3", "Song A", "Artist", "Artist", "Album", None, "[]"),
                    make_test_track("p/2.mp3", "Song B", "Artist", "Artist", "Album", None, "[]"),
                    make_test_track("p/3.mp3", "Song C", "Artist", "Artist", "Album", None, "[]"),
                ],
                &std::collections::HashSet::new(),
                false,
            )
            .unwrap();

            let (_, _, songs) = db.search(&user.id, "", 0, 0, 0, 0, 10, 0).unwrap();
            let a = songs.iter().find(|s| s.title == "Song A").unwrap().id.clone();
            let b = songs.iter().find(|s| s.title == "Song B").unwrap().id.clone();
            let c = songs.iter().find(|s| s.title == "Song C").unwrap().id.clone();

            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO playlists (id, owner_id, name, comment, is_public, created_at, updated_at)
                 VALUES ('pl-heal', ?1, 'Healed Mix', NULL, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                params![user.id],
            )
            .unwrap();
            // Non-contiguous positions with an orphaned deleted song_id at position 2
            conn.execute(
                "INSERT INTO playlist_tracks (playlist_id, position, song_id) VALUES
                 ('pl-heal', 0, ?1),
                 ('pl-heal', 2, 'deleted-song-id'),
                 ('pl-heal', 5, ?2),
                 ('pl-heal', 9, ?3)",
                params![a, b, c],
            )
            .unwrap();
        }

        // Re-opening Database::open must heal orphaned rows and resequence positions 0..N-1
        let db = Database::open(&tmp).unwrap();
        let playlists = db.list_playlists(&db.find_user_by_username("tester").unwrap().unwrap().id).unwrap();
        assert_eq!(playlists.len(), 1);
        assert_eq!(playlists[0].song_count, 3);

        let user = db.find_user_by_username("tester").unwrap().unwrap();
        let pl = db.get_playlist(&user.id, "pl-heal").unwrap().unwrap();
        let titles: Vec<&str> = pl.entry.as_ref().unwrap().iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, vec!["Song A", "Song B", "Song C"]);

        let conn = db.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT position FROM playlist_tracks WHERE playlist_id = 'pl-heal' ORDER BY position ASC")
            .unwrap();
        let positions: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(positions, vec![0, 1, 2]);

        drop(stmt);
        drop(conn);
        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn per_user_play_stats_isolation_in_db() {
        let tmp = std::env::temp_dir().join(format!("nd-db-play-stats-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let alice = db.create_user("alice", "enc", None, false).unwrap();
        let bob = db.create_user("bob", "enc", None, false).unwrap();

        db.commit_scan_changes(
            &[
                make_test_track("a/1.mp3", "Track One", "Shared Artist", "Shared Artist", "Album One", None, "[]"),
                make_test_track("b/1.mp3", "Track Two", "Shared Artist", "Shared Artist", "Album Two", None, "[]"),
            ],
            &std::collections::HashSet::new(),
            false,
        )
        .unwrap();

        let (_, albums, songs) = db.search(&alice.id, "", 0, 0, 10, 0, 10, 0).unwrap();
        let s1 = songs.iter().find(|s| s.title == "Track One").unwrap().id.clone();
        let s2 = songs.iter().find(|s| s.title == "Track Two").unwrap().id.clone();
        let a1 = albums.iter().find(|a| a.name == "Album One").unwrap().id.clone();
        let a2 = albums.iter().find(|a| a.name == "Album Two").unwrap().id.clone();

        // Alice plays Track One twice; Bob plays Track Two once
        db.record_scrobble(&alice.id, &s1).unwrap();
        db.record_scrobble(&alice.id, &s1).unwrap();
        db.record_scrobble(&bob.id, &s2).unwrap();

        // Song stats are isolated per user
        let alice_s1 = db.get_song(&alice.id, &s1).unwrap().unwrap();
        assert_eq!(alice_s1.play_count, 2);
        assert!(alice_s1.played.is_some());

        let bob_s1 = db.get_song(&bob.id, &s1).unwrap().unwrap();
        assert_eq!(bob_s1.play_count, 0);
        assert!(bob_s1.played.is_none());

        let bob_s2 = db.get_song(&bob.id, &s2).unwrap().unwrap();
        assert_eq!(bob_s2.play_count, 1);
        assert!(bob_s2.played.is_some());

        // Album stats & album list ordering are isolated per user
        let bob_a1 = db.get_album(&bob.id, &a1).unwrap().unwrap();
        assert_eq!(bob_a1.play_count, 0);
        assert!(bob_a1.played.is_none());

        let alice_freq = db.get_album_list(&alice.id, "frequent", 10, 0, None, None, None).unwrap();
        assert_eq!(alice_freq[0].id, a1);
        assert_eq!(alice_freq[0].play_count, 2);

        let bob_freq = db.get_album_list(&bob.id, "frequent", 10, 0, None, None, None).unwrap();
        assert_eq!(bob_freq[0].id, a2);
        assert_eq!(bob_freq[0].play_count, 1);
        assert_eq!(bob_freq[1].id, a1);
        assert_eq!(bob_freq[1].play_count, 0);

        let bob_recent = db.get_album_list(&bob.id, "recent", 10, 0, None, None, None).unwrap();
        assert_eq!(bob_recent[0].id, a2);

        // get_top_songs orders by per-user play count
        let alice_top = db.get_top_songs(&alice.id, "Shared Artist", 10).unwrap();
        assert_eq!(alice_top[0].id, s1);
        let bob_top = db.get_top_songs(&bob.id, "Shared Artist", 10).unwrap();
        assert_eq!(bob_top[0].id, s2);

        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn recompute_aggregates_clears_stale_year_genre_and_cover_art() {
        let tmp = std::env::temp_dir().join(format!("nd-db-stale-agg-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("tester", "enc", None, true).unwrap();

        let mut initial = make_test_track(
            "a/1.mp3",
            "Track One",
            "Solo Artist",
            "Solo Artist",
            "Test Album",
            Some("Synthwave"),
            "[]",
        );
        initial.year = Some(2024);
        initial.cover_art_id = Some(initial.song_id.clone());
        initial.folder_art_path = Some("a/cover.jpg".to_string());
        let album_id = initial.album_id.clone();
        let artist_id = initial.artist_id.clone();

        let mut seen = std::collections::HashSet::new();
        seen.insert(initial.rel_path.clone());
        db.commit_scan_changes(&[initial], &seen, true).unwrap();

        let album_before = db.get_album(&user.id, &album_id).unwrap().unwrap();
        assert_eq!(album_before.year, Some(2024));
        assert_eq!(album_before.genre.as_deref(), Some("Synthwave"));
        assert!(album_before.cover_art.is_some());
        let artist_before = db.get_artist(&user.id, &artist_id).unwrap().unwrap();
        assert!(artist_before.cover_art.is_some());

        // Replace track metadata with year=None, genre=None, cover_art_id=None
        let mut cleared = make_test_track(
            "a/1.mp3",
            "Track One",
            "Solo Artist",
            "Solo Artist",
            "Test Album",
            None,
            "[]",
        );
        cleared.year = None;
        cleared.cover_art_id = None;
        cleared.folder_art_path = None;
        db.commit_scan_changes(&[cleared], &seen, true).unwrap();

        let album_after = db.get_album(&user.id, &album_id).unwrap().unwrap();
        assert_eq!(album_after.year, None, "expected album year to clear to None");
        assert_eq!(album_after.genre, None, "expected album genre to clear to None");
        assert_eq!(
            album_after.cover_art, None,
            "expected album cover_art to clear to None"
        );
        let artist_after = db.get_artist(&user.id, &artist_id).unwrap().unwrap();
        assert_eq!(
            artist_after.cover_art, None,
            "expected artist cover_art to clear to None"
        );

        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn save_play_queue_clamps_u64_max_position_to_non_negative_i64_max() {
        let tmp = std::env::temp_dir().join(format!("nd-db-play-queue-clamp-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("tester", "enc", None, false).unwrap();

        let track = make_test_track(
            "q/1.mp3",
            "Queue Track",
            "Artist",
            "Artist",
            "Album",
            None,
            "[]",
        );
        let song_id = track.song_id.clone();
        db.commit_scan_changes(&[track], &std::collections::HashSet::new(), false)
            .unwrap();

        db.save_play_queue(
            &user.id,
            Some(&song_id),
            Some(u64::MAX),
            std::slice::from_ref(&song_id),
            "test-client",
        )
        .unwrap();

        let stored_ms: Option<i64> = {
            let conn = db.conn.lock().unwrap();
            conn.query_row(
                "SELECT position_ms FROM play_queues WHERE user_id = ?1",
                params![user.id],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(stored_ms, Some(i64::MAX));

        let pq = db.get_play_queue(&user.id, "tester").unwrap().unwrap();
        assert_eq!(pq.position, Some(i64::MAX as u64));

        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn migration_upgrades_legacy_song_cover_art_on_artists_and_resolves_va_album_art() {
        let tmp = std::env::temp_dir().join(format!("nd-db-ar-mig-{}", uuid::Uuid::new_v4()));
        {
            let db = Database::open(&tmp).unwrap();
            let mut track = make_test_track(
                "va/comp/01.mp3",
                "Track 1",
                "Guest Artist",
                "Guest Artist",
                "Comp Album",
                None,
                "[]",
            );
            track.album_artist_id = deterministic_id("ar", "various artists");
            track.album_artist_name = "Various Artists".to_string();
            track.album_artist_sort_name = "various artists".to_string();
            track.display_album_artist = "Various Artists".to_string();
            track.is_compilation = true;
            track.has_embedded_art = true;
            track.cover_art_id = Some(track.song_id.clone());
            track.album_id = deterministic_id("al", "various artists::comp album");

            let va_id = track.album_artist_id.clone();
            let song_id = track.song_id.clone();
            let mut seen = HashSet::new();
            seen.insert(track.rel_path.clone());
            db.commit_scan_changes(&[track], &seen, true).unwrap();

            // Simulate legacy DB row where artist.cover_art_id pointed to a song ID
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE artists SET cover_art_id = ?2 WHERE id = ?1",
                params![va_id, song_id],
            )
            .unwrap();
        }

        // Re-opening Database must migrate legacy cover_art_id -> ar-... and resolve VA fallback
        let reopened = Database::open(&tmp).unwrap();
        let va_id = deterministic_id("ar", "various artists");
        let va = reopened.get_artist("u", &va_id).unwrap().unwrap();
        assert_eq!(va.cover_art.as_deref(), Some(va_id.as_str()));

        match reopened.resolve_cover_art_song_id(&va_id, "u", true).unwrap() {
            CoverArtSongLookup::Found { song, .. } => {
                assert_eq!(song.id, deterministic_id("so", "va/comp/01.mp3"));
                assert_eq!(song.album, "Comp Album");
            }
            other => panic!("expected VA album song fallback, got {other:?}"),
        }

        drop(reopened);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wal_read_pool_serves_reads_while_writer_lock_is_held() {
        let tmp = std::env::temp_dir().join(format!("nd-db-wal-split-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("reader_test", "enc", None, true).unwrap();

        let track = make_test_track(
            "wal/01.mp3",
            "WAL Track",
            "WAL Artist",
            "WAL Artist",
            "WAL Album",
            Some("Ambient"),
            "[]",
        );
        let mut seen = HashSet::new();
        seen.insert(track.rel_path.clone());
        db.commit_scan_changes(&[track], &seen, true).unwrap();

        // Hold the exclusive writer mutex guard while performing read queries
        let _writer_guard = db.conn.lock().unwrap();
        let (songs, folders) = db.library_counts().unwrap();
        assert_eq!((songs, folders), (1, 1));
        let artists = db.get_all_artists(&user.id).unwrap();
        assert_eq!(artists.len(), 1);
        assert_eq!(artists[0].name, "WAL Artist");
        drop(_writer_guard);

        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
