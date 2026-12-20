use std::collections::{BTreeMap, HashMap, HashSet};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Json, Router};
use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::auth::AuthenticatedUser;
use crate::db::{Database, DuplicateSongGroup, PlayHistoryRow, SubsonicSongDto};

const TOP_ITEMS_LIMIT: usize = 10;
const DAILY_ACTIVITY_DAYS: i64 = 90;
const DEFAULT_HISTORY_LIMIT: usize = 100;
const MAX_HISTORY_LIMIT: usize = 200;

#[derive(Clone)]
pub struct StatsState {
    pub db: Database,
}

#[derive(Debug, Deserialize)]
struct SummaryQuery {
    range: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HistoryQuery {
    limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TopArtistStat {
    pub name: String,
    pub plays: u64,
    pub duration_secs: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TopAlbumStat {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub plays: u64,
    pub duration_secs: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TopGenreStat {
    pub name: String,
    pub plays: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DailyActivityPoint {
    pub date: String,
    pub plays: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodecBreakdownEntry {
    pub suffix: String,
    pub tracks: u64,
    pub is_lossless: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsSummaryResponse {
    pub range: String,
    pub total_plays: u64,
    pub total_duration_secs: u64,
    pub unique_tracks: u64,
    pub top_artists: Vec<TopArtistStat>,
    pub top_albums: Vec<TopAlbumStat>,
    pub top_genres: Vec<TopGenreStat>,
    pub daily_activity: Vec<DailyActivityPoint>,
    pub codec_breakdown: Vec<CodecBreakdownEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResponse {
    pub items: Vec<PlayHistoryRow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatesResponse {
    pub groups: Vec<DuplicateSongGroup>,
}

struct ArtistAcc {
    name: String,
    plays: u64,
    duration_secs: u64,
    cover_art: Option<String>,
    artist_id: Option<String>,
}

struct AlbumAcc {
    id: String,
    name: String,
    artist: String,
    plays: u64,
    duration_secs: u64,
    cover_art: Option<String>,
}

struct GenreAcc {
    name: String,
    plays: u64,
}

pub fn stats_router(state: StatsState) -> Router {
    Router::new()
        .route("/summary", get(summary_handler))
        .route("/history", get(history_handler))
        .with_state(state)
}

pub fn library_tools_router(state: StatsState) -> Router {
    Router::new()
        .route("/duplicates", get(duplicates_handler))
        .with_state(state)
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn range_cutoff(raw: Option<&str>, now: DateTime<Utc>) -> (&'static str, Option<String>) {
    let normalized = raw.map(str::trim).unwrap_or("all").to_ascii_lowercase();
    let (label, days) = match normalized.as_str() {
        "week" => ("week", Some(7_i64)),
        "month" => ("month", Some(30_i64)),
        "year" => ("year", Some(365_i64)),
        _ => ("all", None),
    };
    let since_iso = days
        .and_then(ChronoDuration::try_days)
        .and_then(|dur| now.checked_sub_signed(dur))
        .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
    (label, since_iso)
}

fn is_lossless_suffix(suffix: &str) -> bool {
    let normalized = suffix.trim().trim_start_matches('.').to_ascii_lowercase();
    matches!(
        normalized.as_str(),
        "flac" | "wav" | "aiff" | "aif" | "alac" | "wv" | "ape" | "dsf" | "dff"
    )
}

fn parse_played_date(raw: &str) -> Option<NaiveDate> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc).date_naive());
    }
    trimmed
        .get(..10)
        .and_then(|prefix| NaiveDate::parse_from_str(prefix, "%Y-%m-%d").ok())
}

fn accumulate_song_stats(
    song: &SubsonicSongDto,
    plays: u64,
    duration_secs: u64,
    artist_map: &mut HashMap<String, ArtistAcc>,
    album_map: &mut HashMap<String, AlbumAcc>,
    genre_map: &mut HashMap<String, GenreAcc>,
) {
    let artist_name = song
        .artist
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Unknown Artist");
    let artist_key = artist_name.to_lowercase();
    let artist_entry = artist_map.entry(artist_key).or_insert_with(|| ArtistAcc {
        name: artist_name.to_string(),
        plays: 0,
        duration_secs: 0,
        cover_art: None,
        artist_id: None,
    });
    artist_entry.plays = artist_entry.plays.saturating_add(plays);
    artist_entry.duration_secs = artist_entry.duration_secs.saturating_add(duration_secs);
    if artist_entry.cover_art.is_none() {
        artist_entry.cover_art = song.cover_art.clone();
    }
    if artist_entry.artist_id.is_none() {
        artist_entry.artist_id = song.artist_id.clone();
    }

    let album_name = song
        .album
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Unknown Album");
    let album_id = song
        .album_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "{}::{}",
                artist_name.to_lowercase(),
                album_name.to_lowercase()
            )
        });
    let album_entry = album_map.entry(album_id.clone()).or_insert_with(|| AlbumAcc {
        id: album_id,
        name: album_name.to_string(),
        artist: artist_name.to_string(),
        plays: 0,
        duration_secs: 0,
        cover_art: None,
    });
    album_entry.plays = album_entry.plays.saturating_add(plays);
    album_entry.duration_secs = album_entry.duration_secs.saturating_add(duration_secs);
    if album_entry.cover_art.is_none() {
        album_entry.cover_art = song.cover_art.clone();
    }

    let mut seen_genres: HashSet<String> = HashSet::new();
    if !song.genres.is_empty() {
        for g in &song.genres {
            let trimmed = g.name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = trimmed.to_lowercase();
            if seen_genres.insert(key.clone()) {
                let genre_entry = genre_map.entry(key).or_insert_with(|| GenreAcc {
                    name: trimmed.to_string(),
                    plays: 0,
                });
                genre_entry.plays = genre_entry.plays.saturating_add(plays);
            }
        }
    } else if let Some(single_genre) = song
        .genre
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let key = single_genre.to_lowercase();
        let genre_entry = genre_map.entry(key).or_insert_with(|| GenreAcc {
            name: single_genre.to_string(),
            plays: 0,
        });
        genre_entry.plays = genre_entry.plays.saturating_add(plays);
    }
}

fn build_codec_breakdown(songs: &[SubsonicSongDto]) -> Vec<CodecBreakdownEntry> {
    let mut counts: HashMap<String, u64> = HashMap::new();
    for song in songs {
        let suffix = song
            .suffix
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let key = if suffix.is_empty() {
            "unknown".to_string()
        } else {
            suffix
        };
        let entry = counts.entry(key).or_insert(0);
        *entry = entry.saturating_add(1);
    }
    let mut out: Vec<CodecBreakdownEntry> = counts
        .into_iter()
        .map(|(suffix, tracks)| {
            let is_lossless = is_lossless_suffix(&suffix);
            CodecBreakdownEntry {
                suffix,
                tracks,
                is_lossless,
            }
        })
        .collect();
    out.sort_by(|a, b| b.tracks.cmp(&a.tracks).then_with(|| a.suffix.cmp(&b.suffix)));
    out
}

fn build_summary(
    range_label: &str,
    history: &[PlayHistoryRow],
    use_song_fallback: bool,
    library_songs: &[SubsonicSongDto],
    now: DateTime<Utc>,
) -> StatsSummaryResponse {
    let today = now.date_naive();
    let mut daily_counts: BTreeMap<NaiveDate, u64> = BTreeMap::new();
    for days_ago in (0..DAILY_ACTIVITY_DAYS).rev() {
        if let Some(day) =
            ChronoDuration::try_days(days_ago).and_then(|dur| today.checked_sub_signed(dur))
        {
            daily_counts.insert(day, 0);
        }
    }

    let mut total_plays: u64 = 0;
    let mut total_duration_secs: u64 = 0;
    let mut unique_track_ids: HashSet<&str> = HashSet::new();
    let mut artist_map: HashMap<String, ArtistAcc> = HashMap::new();
    let mut album_map: HashMap<String, AlbumAcc> = HashMap::new();
    let mut genre_map: HashMap<String, GenreAcc> = HashMap::new();

    if use_song_fallback {
        for song in library_songs {
            if song.play_count == 0 {
                continue;
            }
            let plays = song.play_count;
            let duration_secs = u64::from(song.duration).saturating_mul(plays);
            total_plays = total_plays.saturating_add(plays);
            total_duration_secs = total_duration_secs.saturating_add(duration_secs);
            unique_track_ids.insert(song.id.as_str());
            accumulate_song_stats(
                song,
                plays,
                duration_secs,
                &mut artist_map,
                &mut album_map,
                &mut genre_map,
            );
            if let Some(slot) = song
                .played
                .as_deref()
                .and_then(parse_played_date)
                .and_then(|day| daily_counts.get_mut(&day))
            {
                *slot = slot.saturating_add(1);
            }
        }
    } else {
        for row in history {
            let row_duration = if row.duration_secs > 0 {
                u64::from(row.duration_secs)
            } else {
                u64::from(row.song.duration)
            };
            total_plays = total_plays.saturating_add(1);
            total_duration_secs = total_duration_secs.saturating_add(row_duration);
            unique_track_ids.insert(row.song.id.as_str());
            accumulate_song_stats(
                &row.song,
                1,
                row_duration,
                &mut artist_map,
                &mut album_map,
                &mut genre_map,
            );
            if let Some(slot) =
                parse_played_date(&row.played_at).and_then(|day| daily_counts.get_mut(&day))
            {
                *slot = slot.saturating_add(1);
            }
        }
    }

    let mut top_artists: Vec<TopArtistStat> = artist_map
        .into_values()
        .map(|a| TopArtistStat {
            name: a.name,
            plays: a.plays,
            duration_secs: a.duration_secs,
            cover_art: a.cover_art,
            artist_id: a.artist_id,
        })
        .collect();
    top_artists.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.duration_secs.cmp(&a.duration_secs))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    top_artists.truncate(TOP_ITEMS_LIMIT);

    let mut top_albums: Vec<TopAlbumStat> = album_map
        .into_values()
        .map(|a| TopAlbumStat {
            id: a.id,
            name: a.name,
            artist: a.artist,
            plays: a.plays,
            duration_secs: a.duration_secs,
            cover_art: a.cover_art,
        })
        .collect();
    top_albums.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| b.duration_secs.cmp(&a.duration_secs))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    top_albums.truncate(TOP_ITEMS_LIMIT);

    let mut top_genres: Vec<TopGenreStat> = genre_map
        .into_values()
        .map(|g| TopGenreStat {
            name: g.name,
            plays: g.plays,
        })
        .collect();
    top_genres.sort_by(|a, b| {
        b.plays
            .cmp(&a.plays)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    top_genres.truncate(TOP_ITEMS_LIMIT);

    let daily_activity: Vec<DailyActivityPoint> = daily_counts
        .into_iter()
        .map(|(date, plays)| DailyActivityPoint {
            date: date.format("%Y-%m-%d").to_string(),
            plays,
        })
        .collect();

    let codec_breakdown = build_codec_breakdown(library_songs);

    StatsSummaryResponse {
        range: range_label.to_string(),
        total_plays,
        total_duration_secs,
        unique_tracks: u64::try_from(unique_track_ids.len()).unwrap_or(u64::MAX),
        top_artists,
        top_albums,
        top_genres,
        daily_activity,
        codec_breakdown,
    }
}

async fn summary_handler(
    State(state): State<StatsState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Query(query): Query<SummaryQuery>,
) -> Response {
    let now = Utc::now();
    let (range_label, since_iso) = range_cutoff(query.range.as_deref(), now);

    let history = match state
        .db
        .get_play_history_since(&authed.id, since_iso.as_deref())
    {
        Ok(rows) => rows,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };

    let use_song_fallback = if !history.is_empty() {
        false
    } else if since_iso.is_some() {
        match state.db.get_play_history_for_user(&authed.id, 1) {
            Ok(any_rows) => any_rows.is_empty(),
            Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        }
    } else {
        true
    };

    let library_songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(songs) => songs,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };

    let summary = build_summary(range_label, &history, use_song_fallback, &library_songs, now);
    Json(summary).into_response()
}

async fn history_handler(
    State(state): State<StatsState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Query(query): Query<HistoryQuery>,
) -> Response {
    let limit = query
        .limit
        .unwrap_or(DEFAULT_HISTORY_LIMIT)
        .clamp(1, MAX_HISTORY_LIMIT);
    match state.db.get_play_history_for_user(&authed.id, limit) {
        Ok(items) => Json(HistoryResponse { items }).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn duplicates_handler(
    State(state): State<StatsState>,
    Extension(authed): Extension<AuthenticatedUser>,
) -> Response {
    match state.db.find_duplicate_songs(&authed.id) {
        Ok(groups) => Json(DuplicatesResponse { groups }).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::ItemGenre;

    fn sample_song(
        id: &str,
        artist: &str,
        album_id: &str,
        suffix: &str,
        duration: u32,
        play_count: u64,
    ) -> SubsonicSongDto {
        SubsonicSongDto {
            id: id.to_string(),
            parent: Some(album_id.to_string()),
            is_dir: false,
            is_video: false,
            item_type: "music".to_string(),
            title: format!("Track {id}"),
            album: Some(format!("Album {album_id}")),
            album_id: Some(album_id.to_string()),
            artist: Some(artist.to_string()),
            artist_id: Some(format!("ar-{artist}")),
            display_artist: Some(artist.to_string()),
            display_album_artist: Some(artist.to_string()),
            artists: Vec::new(),
            album_artists: Vec::new(),
            track: Some(1),
            disc_number: Some(1),
            year: Some(2024),
            genre: None,
            genres: Vec::new(),
            cover_art: Some(format!("al-{album_id}")),
            size: 1024,
            content_type: "audio/flac".to_string(),
            suffix: suffix.to_string(),
            duration,
            bit_rate: Some(900),
            bit_depth: Some(16),
            sampling_rate: Some(44100),
            channel_count: Some(2),
            bpm: None,
            path: format!("{artist}/{album_id}/{id}.{suffix}"),
            play_count,
            played: None,
            starred: None,
            user_rating: None,
            replay_gain: None,
            comment: None,
            created: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    fn with_play_meta(
        mut song: SubsonicSongDto,
        played: Option<&str>,
        genres: &[&str],
    ) -> SubsonicSongDto {
        song.played = played.map(str::to_string);
        song.genre = genres.first().map(|g| (*g).to_string());
        song.genres = genres
            .iter()
            .map(|g| ItemGenre {
                name: (*g).to_string(),
            })
            .collect();
        song
    }

    fn fixed_now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-12-19T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn range_cutoff_handles_all_ranges() {
        let now = fixed_now();

        assert_eq!(
            range_cutoff(Some("week"), now),
            ("week", Some("2026-12-12T12:00:00Z".to_string()))
        );
        assert_eq!(
            range_cutoff(Some("  WEEK "), now),
            ("week", Some("2026-12-12T12:00:00Z".to_string()))
        );
        assert_eq!(
            range_cutoff(Some("month"), now),
            ("month", Some("2026-11-19T12:00:00Z".to_string()))
        );
        assert_eq!(
            range_cutoff(Some("year"), now),
            ("year", Some("2025-12-19T12:00:00Z".to_string()))
        );
        assert_eq!(range_cutoff(Some("all"), now), ("all", None));
        assert_eq!(range_cutoff(None, now), ("all", None));
        assert_eq!(range_cutoff(Some("decade"), now), ("all", None));
    }

    #[test]
    fn lossless_suffix_classification() {
        for ext in [
            "flac", "wav", "aiff", "alac", "wv", ".FLAC", "WAV", "aif", "ape", "dsf", "dff",
        ] {
            assert!(is_lossless_suffix(ext), "expected lossless for {ext}");
        }
        for ext in ["mp3", "opus", "ogg", "aac", "m4a", "wma", "", "unknown"] {
            assert!(!is_lossless_suffix(ext), "expected lossy for {ext}");
        }
    }

    #[test]
    fn parse_played_date_handles_rfc3339_plain_and_utf8() {
        assert_eq!(
            parse_played_date("2026-12-19T00:30:00+02:00"),
            NaiveDate::from_ymd_opt(2026, 12, 18)
        );
        assert_eq!(
            parse_played_date("2026-12-19"),
            NaiveDate::from_ymd_opt(2026, 12, 19)
        );
        assert_eq!(parse_played_date(""), None);
        assert_eq!(parse_played_date("🎵🎵🎵🎵"), None);
    }

    #[test]
    fn build_summary_falls_back_to_song_play_counts_when_history_empty() {
        let now = fixed_now();
        let songs = vec![
            with_play_meta(
                sample_song("s1", "Artist A", "al1", "flac", 200, 3),
                Some("2026-12-19T08:00:00Z"),
                &["Electronic", "Ambient"],
            ),
            with_play_meta(
                sample_song("s2", "Artist B", "al2", "mp3", 180, 1),
                Some("2026-12-18T08:00:00Z"),
                &["Rock"],
            ),
            with_play_meta(
                sample_song("s3", "Artist C", "al3", "FLAC", 150, 0),
                None,
                &["Jazz"],
            ),
        ];

        let summary = build_summary("all", &[], true, &songs, now);
        assert_eq!(summary.range, "all");
        assert_eq!(summary.total_plays, 4);
        assert_eq!(summary.total_duration_secs, 780);
        assert_eq!(summary.unique_tracks, 2);
        assert_eq!(summary.top_artists[0].name, "Artist A");
        assert_eq!(summary.top_artists[0].plays, 3);
        assert_eq!(summary.top_albums[0].id, "al1");
        assert_eq!(summary.top_genres.len(), 3);
        assert_eq!(summary.daily_activity.len(), 90);
        assert_eq!(summary.daily_activity.last().unwrap().date, "2026-12-19");
        assert_eq!(summary.daily_activity.last().unwrap().plays, 1);
        assert_eq!(
            summary.codec_breakdown,
            vec![
                CodecBreakdownEntry {
                    suffix: "flac".to_string(),
                    tracks: 2,
                    is_lossless: true,
                },
                CodecBreakdownEntry {
                    suffix: "mp3".to_string(),
                    tracks: 1,
                    is_lossless: false,
                },
            ]
        );
    }

    #[test]
    fn build_summary_prefers_play_history_when_present() {
        let now = fixed_now();
        let song = with_play_meta(
            sample_song("s1", "Artist A", "al1", "wav", 240, 99),
            None,
            &["Synthwave", "synthwave"],
        );
        let history = vec![
            PlayHistoryRow {
                id: "h1".to_string(),
                song: song.clone(),
                played_at: "2026-12-19T09:00:00Z".to_string(),
                duration_secs: 120,
            },
            PlayHistoryRow {
                id: "h2".to_string(),
                song: song.clone(),
                played_at: "2026-12-19T10:00:00Z".to_string(),
                duration_secs: 0,
            },
        ];

        let summary = build_summary("week", &history, false, &[song], now);
        assert_eq!(summary.range, "week");
        assert_eq!(summary.total_plays, 2);
        assert_eq!(summary.total_duration_secs, 360);
        assert_eq!(summary.unique_tracks, 1);
        assert_eq!(summary.top_genres.len(), 1);
        assert_eq!(summary.top_genres[0].plays, 2);
        assert_eq!(summary.daily_activity.last().unwrap().plays, 2);
        assert_eq!(summary.codec_breakdown[0].suffix, "wav");
        assert!(summary.codec_breakdown[0].is_lossless);
    }
}
