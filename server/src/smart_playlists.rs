use std::cmp::Ordering;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use chrono::{DateTime, Utc};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthenticatedUser;
use crate::db::{normalize_sort_key, now_iso, Database, SmartPlaylistRecord, SubsonicSongDto};

pub const MAX_SMART_RULES: usize = 20;
pub const MAX_NAME_CHARS: usize = 120;
pub const MAX_COMMENT_CHARS: usize = 500;
pub const MAX_RULE_VALUE_CHARS: usize = 256;
pub const MIN_LIMIT_COUNT: u32 = 1;
pub const MAX_LIMIT_COUNT: u32 = 2000;
pub const PREVIEW_SAMPLE_LIMIT: usize = 25;

#[derive(Clone)]
pub struct SmartPlaylistState {
    pub db: Database,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartMatchMode {
    #[default]
    All,
    Any,
}

impl SmartMatchMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Any => "any",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        if raw.trim().eq_ignore_ascii_case("any") {
            Self::Any
        } else {
            Self::All
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartRuleField {
    Title,
    Artist,
    Album,
    AlbumArtist,
    Genre,
    Year,
    Rating,
    PlayCount,
    BitRate,
    Duration,
    Bpm,
    Suffix,
    Starred,
    DateAddedDays,
    LastPlayedDays,
    NeverPlayed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartRuleOp {
    Contains,
    NotContains,
    Equals,
    NotEquals,
    Gt,
    Gte,
    Lt,
    Lte,
    IsTrue,
    IsFalse,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartRule {
    pub field: SmartRuleField,
    pub op: SmartRuleOp,
    #[serde(default)]
    pub value: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartSortBy {
    #[default]
    Title,
    Artist,
    Album,
    Year,
    Rating,
    PlayCount,
    BitRate,
    Duration,
    Created,
    Played,
    Random,
}

impl SmartSortBy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Artist => "artist",
            Self::Album => "album",
            Self::Year => "year",
            Self::Rating => "rating",
            Self::PlayCount => "playCount",
            Self::BitRate => "bitRate",
            Self::Duration => "duration",
            Self::Created => "created",
            Self::Played => "played",
            Self::Random => "random",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "artist" => Self::Artist,
            "album" => Self::Album,
            "year" => Self::Year,
            "rating" => Self::Rating,
            "playcount" | "play_count" => Self::PlayCount,
            "bitrate" | "bit_rate" => Self::BitRate,
            "duration" => Self::Duration,
            "created" => Self::Created,
            "played" => Self::Played,
            "random" => Self::Random,
            _ => Self::Title,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmartSortDir {
    #[default]
    Asc,
    Desc,
}

impl SmartSortDir {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Asc => "asc",
            Self::Desc => "desc",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        if raw.trim().eq_ignore_ascii_case("desc") {
            Self::Desc
        } else {
            Self::Asc
        }
    }
}

#[derive(Debug, Clone)]
pub struct SmartRuleSpec {
    pub match_mode: SmartMatchMode,
    pub rules: Vec<SmartRule>,
    pub sort_by: SmartSortBy,
    pub sort_dir: SmartSortDir,
    pub limit_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartPlaylistDto {
    pub id: String,
    pub owner_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub match_mode: SmartMatchMode,
    pub rules: Vec<SmartRule>,
    pub sort_by: SmartSortBy,
    pub sort_dir: SmartSortDir,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit_count: Option<u32>,
    pub song_count: usize,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartPlaylistPayload {
    pub name: String,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub match_mode: SmartMatchMode,
    #[serde(default)]
    pub rules: Vec<SmartRule>,
    #[serde(default)]
    pub sort_by: SmartSortBy,
    #[serde(default)]
    pub sort_dir: SmartSortDir,
    #[serde(default)]
    pub limit_count: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartPlaylistPreviewRequest {
    #[serde(default)]
    pub match_mode: SmartMatchMode,
    #[serde(default)]
    pub rules: Vec<SmartRule>,
    #[serde(default)]
    pub sort_by: SmartSortBy,
    #[serde(default)]
    pub sort_dir: SmartSortDir,
    #[serde(default)]
    pub limit_count: Option<u32>,
}

struct ValidatedPayload {
    name: String,
    comment: Option<String>,
    spec: SmartRuleSpec,
    rules_json: String,
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub fn clamp_limit(limit: Option<u32>) -> Option<u32> {
    limit.map(|v| v.clamp(MIN_LIMIT_COUNT, MAX_LIMIT_COUNT))
}

fn parse_finite_f64(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val = trimmed.parse::<f64>().ok()?;
    val.is_finite().then_some(val)
}

fn parse_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn parse_timestamp(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw.trim())
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

fn days_since(raw_ts: &str, now: DateTime<Utc>) -> Option<f64> {
    let dt = parse_timestamp(raw_ts)?;
    let secs = (now - dt).num_seconds().max(0);
    Some(secs as f64 / 86_400.0)
}

fn validate_rules(rules: &[SmartRule]) -> Result<(), String> {
    if rules.len() > MAX_SMART_RULES {
        return Err(format!("At most {MAX_SMART_RULES} rules are allowed"));
    }
    for rule in rules {
        if rule.value.chars().count() > MAX_RULE_VALUE_CHARS {
            return Err(format!(
                "Rule value must be {MAX_RULE_VALUE_CHARS} characters or fewer"
            ));
        }
        let trimmed = rule.value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_numeric_or_days = matches!(
            rule.field,
            SmartRuleField::Year
                | SmartRuleField::Rating
                | SmartRuleField::PlayCount
                | SmartRuleField::BitRate
                | SmartRuleField::Duration
                | SmartRuleField::Bpm
                | SmartRuleField::DateAddedDays
                | SmartRuleField::LastPlayedDays
        );
        if is_numeric_or_days
            && matches!(
                rule.op,
                SmartRuleOp::Equals
                    | SmartRuleOp::NotEquals
                    | SmartRuleOp::Gt
                    | SmartRuleOp::Gte
                    | SmartRuleOp::Lt
                    | SmartRuleOp::Lte
            )
            && parse_finite_f64(trimmed).is_none()
        {
            return Err("Rule value must be a valid finite number".to_string());
        }
        if matches!(rule.field, SmartRuleField::Starred | SmartRuleField::NeverPlayed)
            && matches!(rule.op, SmartRuleOp::Equals | SmartRuleOp::NotEquals)
            && parse_bool(trimmed).is_none()
        {
            return Err("Rule value must be 'true' or 'false'".to_string());
        }
    }
    Ok(())
}

fn validate_payload(payload: SmartPlaylistPayload) -> Result<ValidatedPayload, String> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Playlist name is required".to_string());
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Playlist name must be {MAX_NAME_CHARS} characters or fewer"
        ));
    }
    let comment = payload
        .comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if comment
        .as_deref()
        .is_some_and(|c| c.chars().count() > MAX_COMMENT_CHARS)
    {
        return Err(format!(
            "Playlist comment must be {MAX_COMMENT_CHARS} characters or fewer"
        ));
    }
    validate_rules(&payload.rules)?;
    let rules_json = serde_json::to_string(&payload.rules)
        .map_err(|e| format!("Failed to serialize rules: {e}"))?;
    let spec = SmartRuleSpec {
        match_mode: payload.match_mode,
        rules: payload.rules,
        sort_by: payload.sort_by,
        sort_dir: payload.sort_dir,
        limit_count: clamp_limit(payload.limit_count),
    };
    Ok(ValidatedPayload {
        name: name.to_string(),
        comment,
        spec,
        rules_json,
    })
}

fn record_to_spec(record: &SmartPlaylistRecord) -> SmartRuleSpec {
    let rules: Vec<SmartRule> = serde_json::from_str(&record.rules_json).unwrap_or_default();
    SmartRuleSpec {
        match_mode: SmartMatchMode::from_str_lossy(&record.match_mode),
        rules,
        sort_by: SmartSortBy::from_str_lossy(&record.sort_by),
        sort_dir: SmartSortDir::from_str_lossy(&record.sort_dir),
        limit_count: clamp_limit(record.limit_count),
    }
}

fn record_to_dto(record: SmartPlaylistRecord, spec: SmartRuleSpec, song_count: usize) -> SmartPlaylistDto {
    SmartPlaylistDto {
        id: record.id,
        owner_id: record.owner_id,
        name: record.name,
        comment: record.comment,
        match_mode: spec.match_mode,
        rules: spec.rules,
        sort_by: spec.sort_by,
        sort_dir: spec.sort_dir,
        limit_count: spec.limit_count,
        song_count,
        created_at: record.created_at,
        updated_at: record.updated_at,
    }
}

fn eval_text_candidates(candidates: &[&str], op: SmartRuleOp, raw_value: &str, strip_dot: bool) -> bool {
    let trimmed = raw_value.trim();
    let needle = if strip_dot {
        trimmed.trim_start_matches('.').to_lowercase()
    } else {
        trimmed.to_lowercase()
    };
    let non_empty: Vec<String> = candidates
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if strip_dot {
                s.trim_start_matches('.').to_lowercase()
            } else {
                s.to_lowercase()
            }
        })
        .collect();

    match op {
        SmartRuleOp::Contains => {
            if needle.is_empty() {
                true
            } else {
                non_empty.iter().any(|c| c.contains(&needle))
            }
        }
        SmartRuleOp::NotContains => {
            if needle.is_empty() {
                false
            } else {
                !non_empty.iter().any(|c| c.contains(&needle))
            }
        }
        SmartRuleOp::Equals => {
            if needle.is_empty() {
                non_empty.is_empty()
            } else {
                non_empty.iter().any(|c| c == &needle)
            }
        }
        SmartRuleOp::NotEquals => {
            if needle.is_empty() {
                !non_empty.is_empty()
            } else {
                !non_empty.iter().any(|c| c == &needle)
            }
        }
        SmartRuleOp::IsTrue => !non_empty.is_empty(),
        SmartRuleOp::IsFalse => non_empty.is_empty(),
        SmartRuleOp::Gt | SmartRuleOp::Gte | SmartRuleOp::Lt | SmartRuleOp::Lte => false,
    }
}

fn eval_number(actual: Option<f64>, actual_str: Option<String>, op: SmartRuleOp, raw_value: &str) -> bool {
    match op {
        SmartRuleOp::IsTrue => actual.is_some_and(|v| v > 0.0),
        SmartRuleOp::IsFalse => actual.is_none_or(|v| v <= 0.0),
        SmartRuleOp::Contains => {
            let needle = raw_value.trim().to_lowercase();
            actual_str.is_some_and(|s| s.to_lowercase().contains(&needle))
        }
        SmartRuleOp::NotContains => {
            let needle = raw_value.trim().to_lowercase();
            actual_str.is_none_or(|s| !s.to_lowercase().contains(&needle))
        }
        SmartRuleOp::Equals => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_some_and(|val| (val - target).abs() < 1e-9)
        }
        SmartRuleOp::NotEquals => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_none_or(|val| (val - target).abs() >= 1e-9)
        }
        SmartRuleOp::Gt => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_some_and(|val| val > target)
        }
        SmartRuleOp::Gte => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_some_and(|val| val >= target)
        }
        SmartRuleOp::Lt => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_some_and(|val| val < target)
        }
        SmartRuleOp::Lte => {
            let Some(target) = parse_finite_f64(raw_value) else {
                return false;
            };
            actual.is_some_and(|val| val <= target)
        }
    }
}

fn eval_bool(actual: bool, op: SmartRuleOp, raw_value: &str) -> bool {
    match op {
        SmartRuleOp::IsTrue => actual,
        SmartRuleOp::IsFalse => !actual,
        SmartRuleOp::Equals => parse_bool(raw_value).is_some_and(|expected| actual == expected),
        SmartRuleOp::NotEquals => parse_bool(raw_value).is_some_and(|expected| actual != expected),
        SmartRuleOp::Contains
        | SmartRuleOp::NotContains
        | SmartRuleOp::Gt
        | SmartRuleOp::Gte
        | SmartRuleOp::Lt
        | SmartRuleOp::Lte => false,
    }
}

fn eval_days(days_opt: Option<f64>, op: SmartRuleOp, raw_value: &str) -> bool {
    match op {
        SmartRuleOp::IsTrue => days_opt.is_some(),
        SmartRuleOp::IsFalse => days_opt.is_none(),
        SmartRuleOp::Equals => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| (days.floor() - target).abs() < 1e-9)
        }
        SmartRuleOp::NotEquals => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| (days.floor() - target).abs() >= 1e-9)
        }
        SmartRuleOp::Gt => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| days > target)
        }
        SmartRuleOp::Gte => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| days >= target)
        }
        SmartRuleOp::Lt => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| days < target)
        }
        SmartRuleOp::Lte => {
            days_opt
                .zip(parse_finite_f64(raw_value))
                .is_some_and(|(days, target)| days <= target)
        }
        SmartRuleOp::Contains | SmartRuleOp::NotContains => false,
    }
}

pub fn eval_rule(song: &SubsonicSongDto, rule: &SmartRule, now: DateTime<Utc>) -> bool {
    match rule.field {
        SmartRuleField::Title => {
            eval_text_candidates(&[song.title.as_str()], rule.op, &rule.value, false)
        }
        SmartRuleField::Artist => {
            let mut candidates: Vec<&str> = Vec::with_capacity(2 + song.artists.len());
            if let Some(a) = song.artist.as_deref() {
                candidates.push(a);
            }
            if let Some(da) = song.display_artist.as_deref() {
                candidates.push(da);
            }
            for c in &song.artists {
                candidates.push(c.name.as_str());
            }
            eval_text_candidates(&candidates, rule.op, &rule.value, false)
        }
        SmartRuleField::Album => {
            let candidates = [song.album.as_deref().unwrap_or("")];
            eval_text_candidates(&candidates, rule.op, &rule.value, false)
        }
        SmartRuleField::AlbumArtist => {
            let mut candidates: Vec<&str> = Vec::with_capacity(1 + song.album_artists.len());
            if let Some(daa) = song.display_album_artist.as_deref() {
                candidates.push(daa);
            }
            for c in &song.album_artists {
                candidates.push(c.name.as_str());
            }
            eval_text_candidates(&candidates, rule.op, &rule.value, false)
        }
        SmartRuleField::Genre => {
            let mut candidates: Vec<&str> = Vec::with_capacity(1 + song.genres.len());
            if let Some(g) = song.genre.as_deref() {
                candidates.push(g);
            }
            for g in &song.genres {
                candidates.push(g.name.as_str());
            }
            eval_text_candidates(&candidates, rule.op, &rule.value, false)
        }
        SmartRuleField::Suffix => {
            eval_text_candidates(&[song.suffix.as_str()], rule.op, &rule.value, true)
        }
        SmartRuleField::Year => {
            eval_number(
                song.year.map(f64::from),
                song.year.map(|v| v.to_string()),
                rule.op,
                &rule.value,
            )
        }
        SmartRuleField::Rating => {
            let rating = song.user_rating.unwrap_or(0);
            eval_number(Some(f64::from(rating)), Some(rating.to_string()), rule.op, &rule.value)
        }
        SmartRuleField::PlayCount => {
            eval_number(
                Some(song.play_count as f64),
                Some(song.play_count.to_string()),
                rule.op,
                &rule.value,
            )
        }
        SmartRuleField::BitRate => {
            eval_number(
                song.bit_rate.map(f64::from),
                song.bit_rate.map(|v| v.to_string()),
                rule.op,
                &rule.value,
            )
        }
        SmartRuleField::Duration => {
            eval_number(
                Some(f64::from(song.duration)),
                Some(song.duration.to_string()),
                rule.op,
                &rule.value,
            )
        }
        SmartRuleField::Bpm => {
            eval_number(
                song.bpm.map(f64::from),
                song.bpm.map(|v| v.to_string()),
                rule.op,
                &rule.value,
            )
        }
        SmartRuleField::Starred => {
            let is_starred = song.starred.as_deref().is_some_and(|s| !s.trim().is_empty());
            eval_bool(is_starred, rule.op, &rule.value)
        }
        SmartRuleField::NeverPlayed => {
            let never_played = song.play_count == 0
                && song.played.as_deref().is_none_or(|s| s.trim().is_empty());
            eval_bool(never_played, rule.op, &rule.value)
        }
        SmartRuleField::DateAddedDays => {
            let days = days_since(&song.created, now);
            eval_days(days, rule.op, &rule.value)
        }
        SmartRuleField::LastPlayedDays => {
            let days = song.played.as_deref().and_then(|ts| days_since(ts, now));
            eval_days(days, rule.op, &rule.value)
        }
    }
}

pub fn song_matches_spec(song: &SubsonicSongDto, spec: &SmartRuleSpec, now: DateTime<Utc>) -> bool {
    if spec.rules.is_empty() {
        return true;
    }
    match spec.match_mode {
        SmartMatchMode::All => spec.rules.iter().all(|rule| eval_rule(song, rule, now)),
        SmartMatchMode::Any => spec.rules.iter().any(|rule| eval_rule(song, rule, now)),
    }
}

fn apply_dir(ord: Ordering, dir: SmartSortDir) -> Ordering {
    match dir {
        SmartSortDir::Asc => ord,
        SmartSortDir::Desc => ord.reverse(),
    }
}

fn cmp_opt<T: Ord>(a: Option<T>, b: Option<T>, dir: SmartSortDir) -> Ordering {
    match (a, b) {
        (Some(x), Some(y)) => apply_dir(x.cmp(&y), dir),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn cmp_timestamp_opt(a: Option<&str>, b: Option<&str>, dir: SmartSortDir) -> Ordering {
    let ta = a.and_then(parse_timestamp);
    let tb = b.and_then(parse_timestamp);
    match (ta, tb) {
        (Some(x), Some(y)) => apply_dir(x.cmp(&y), dir),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => {
            let sa = a.map(str::trim).filter(|s| !s.is_empty());
            let sb = b.map(str::trim).filter(|s| !s.is_empty());
            cmp_opt(sa, sb, dir)
        }
    }
}

fn song_artist_key(song: &SubsonicSongDto) -> &str {
    song.display_artist
        .as_deref()
        .or(song.artist.as_deref())
        .unwrap_or("")
}

fn sort_songs(songs: &mut [SubsonicSongDto], sort_by: SmartSortBy, sort_dir: SmartSortDir) {
    if sort_by == SmartSortBy::Random {
        songs.shuffle(&mut rand::thread_rng());
        return;
    }
    songs.sort_by(|a, b| {
        let primary = match sort_by {
            SmartSortBy::Title => {
                apply_dir(normalize_sort_key(&a.title).cmp(&normalize_sort_key(&b.title)), sort_dir)
            }
            SmartSortBy::Artist => apply_dir(
                normalize_sort_key(song_artist_key(a)).cmp(&normalize_sort_key(song_artist_key(b))),
                sort_dir,
            ),
            SmartSortBy::Album => apply_dir(
                normalize_sort_key(a.album.as_deref().unwrap_or(""))
                    .cmp(&normalize_sort_key(b.album.as_deref().unwrap_or(""))),
                sort_dir,
            ),
            SmartSortBy::Year => cmp_opt(a.year, b.year, sort_dir),
            SmartSortBy::Rating => {
                let ra = a.user_rating.filter(|&r| r > 0);
                let rb = b.user_rating.filter(|&r| r > 0);
                cmp_opt(ra, rb, sort_dir)
            }
            SmartSortBy::PlayCount => apply_dir(a.play_count.cmp(&b.play_count), sort_dir),
            SmartSortBy::BitRate => cmp_opt(a.bit_rate, b.bit_rate, sort_dir),
            SmartSortBy::Duration => apply_dir(a.duration.cmp(&b.duration), sort_dir),
            SmartSortBy::Created => cmp_timestamp_opt(Some(&a.created), Some(&b.created), sort_dir),
            SmartSortBy::Played => cmp_timestamp_opt(a.played.as_deref(), b.played.as_deref(), sort_dir),
            SmartSortBy::Random => Ordering::Equal,
        };
        primary
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
}

pub fn count_smart_playlist_at(
    songs: &[SubsonicSongDto],
    spec: &SmartRuleSpec,
    now: DateTime<Utc>,
) -> usize {
    let raw_count = songs
        .iter()
        .filter(|song| song_matches_spec(song, spec, now))
        .count();
    match clamp_limit(spec.limit_count) {
        Some(limit) => raw_count.min(limit as usize),
        None => raw_count,
    }
}

pub fn evaluate_smart_playlist_at(
    songs: &[SubsonicSongDto],
    spec: &SmartRuleSpec,
    now: DateTime<Utc>,
) -> Vec<SubsonicSongDto> {
    let mut matched: Vec<SubsonicSongDto> = songs
        .iter()
        .filter(|song| song_matches_spec(song, spec, now))
        .cloned()
        .collect();
    sort_songs(&mut matched, spec.sort_by, spec.sort_dir);
    if let Some(limit) = clamp_limit(spec.limit_count) {
        matched.truncate(limit as usize);
    }
    matched
}

pub fn evaluate_smart_playlist(
    songs: &[SubsonicSongDto],
    spec: &SmartRuleSpec,
) -> Vec<SubsonicSongDto> {
    evaluate_smart_playlist_at(songs, spec, Utc::now())
}

async fn list_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
) -> Response {
    let records = match state.db.list_smart_playlists_for_user(&authed.id) {
        Ok(r) => r,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if records.is_empty() {
        return Json(json!({ "smartPlaylists": Vec::<SmartPlaylistDto>::new() })).into_response();
    }
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let now = Utc::now();
    let smart_playlists: Vec<SmartPlaylistDto> = records
        .into_iter()
        .map(|record| {
            let spec = record_to_spec(&record);
            let count = count_smart_playlist_at(&songs, &spec, now);
            record_to_dto(record, spec, count)
        })
        .collect();
    Json(json!({ "smartPlaylists": smart_playlists })).into_response()
}

async fn create_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<SmartPlaylistPayload>,
) -> Response {
    let validated = match validate_payload(body) {
        Ok(v) => v,
        Err(err) => return api_error(StatusCode::BAD_REQUEST, err),
    };
    let now = now_iso();
    let record = SmartPlaylistRecord {
        id: format!("sp-{}", Uuid::new_v4()),
        owner_id: authed.id.clone(),
        name: validated.name,
        comment: validated.comment,
        match_mode: validated.spec.match_mode.as_str().to_string(),
        rules_json: validated.rules_json,
        sort_by: validated.spec.sort_by.as_str().to_string(),
        sort_dir: validated.spec.sort_dir.as_str().to_string(),
        limit_count: validated.spec.limit_count,
        created_at: now.clone(),
        updated_at: now,
    };
    if let Err(err) = state.db.create_smart_playlist(&record) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let count = count_smart_playlist_at(&songs, &validated.spec, Utc::now());
    let dto = record_to_dto(record, validated.spec, count);
    (StatusCode::CREATED, Json(json!({ "smartPlaylist": dto }))).into_response()
}

async fn preview_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<SmartPlaylistPreviewRequest>,
) -> Response {
    if let Err(err) = validate_rules(&body.rules) {
        return api_error(StatusCode::BAD_REQUEST, err);
    }
    let spec = SmartRuleSpec {
        match_mode: body.match_mode,
        rules: body.rules,
        sort_by: body.sort_by,
        sort_dir: body.sort_dir,
        limit_count: clamp_limit(body.limit_count),
    };
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let evaluated = evaluate_smart_playlist(&songs, &spec);
    let count = evaluated.len();
    let sample: Vec<SubsonicSongDto> = evaluated.into_iter().take(PREVIEW_SAMPLE_LIMIT).collect();
    Json(json!({ "count": count, "sample": sample })).into_response()
}

async fn get_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let record = match state.db.get_smart_playlist(&id) {
        Ok(Some(r)) => r,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if !authed.is_admin && record.owner_id != authed.id {
        return api_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let spec = record_to_spec(&record);
    let count = count_smart_playlist_at(&songs, &spec, Utc::now());
    let dto = record_to_dto(record, spec, count);
    Json(json!({ "smartPlaylist": dto })).into_response()
}

async fn update_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<SmartPlaylistPayload>,
) -> Response {
    let existing = match state.db.get_smart_playlist(&id) {
        Ok(Some(r)) => r,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if !authed.is_admin && existing.owner_id != authed.id {
        return api_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    let validated = match validate_payload(body) {
        Ok(v) => v,
        Err(err) => return api_error(StatusCode::BAD_REQUEST, err),
    };
    // Preserve existing.owner_id because Database::update_smart_playlist checks WHERE id AND owner_id.
    let updated = SmartPlaylistRecord {
        id: existing.id,
        owner_id: existing.owner_id,
        name: validated.name,
        comment: validated.comment,
        match_mode: validated.spec.match_mode.as_str().to_string(),
        rules_json: validated.rules_json,
        sort_by: validated.spec.sort_by.as_str().to_string(),
        sort_dir: validated.spec.sort_dir.as_str().to_string(),
        limit_count: validated.spec.limit_count,
        created_at: existing.created_at,
        updated_at: now_iso(),
    };
    match state.db.update_smart_playlist(&updated) {
        Ok(true) => {}
        Ok(false) => return api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let count = count_smart_playlist_at(&songs, &validated.spec, Utc::now());
    let dto = record_to_dto(updated, validated.spec, count);
    Json(json!({ "smartPlaylist": dto })).into_response()
}

async fn delete_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let existing = match state.db.get_smart_playlist(&id) {
        Ok(Some(r)) => r,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if !authed.is_admin && existing.owner_id != authed.id {
        return api_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    match state
        .db
        .delete_smart_playlist(&id, &authed.id, authed.is_admin)
    {
        Ok(true) => Json(json!({ "ok": true })).into_response(),
        Ok(false) => api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn songs_handler(
    State(state): State<SmartPlaylistState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let record = match state.db.get_smart_playlist(&id) {
        Ok(Some(r)) => r,
        Ok(None) => return api_error(StatusCode::NOT_FOUND, "Smart playlist not found"),
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if !authed.is_admin && record.owner_id != authed.id {
        return api_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    let songs = match state.db.list_all_songs_for_user_rules(&authed.id) {
        Ok(s) => s,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let spec = record_to_spec(&record);
    let matched = evaluate_smart_playlist(&songs, &spec);
    let dto = record_to_dto(record, spec, matched.len());
    Json(json!({ "smartPlaylist": dto, "songs": matched })).into_response()
}

pub fn smart_playlists_router(state: SmartPlaylistState) -> Router {
    Router::new()
        .route("/", get(list_handler).post(create_handler))
        .route("/preview", post(preview_handler))
        .route(
            "/{id}",
            get(get_handler).put(update_handler).delete(delete_handler),
        )
        .route("/{id}/songs", get(songs_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{ContributorRef, ItemGenre};
    use chrono::Duration as ChronoDuration;

    fn make_song(id: &str, title: &str) -> SubsonicSongDto {
        SubsonicSongDto {
            id: id.to_string(),
            parent: Some("al-1".to_string()),
            is_dir: false,
            is_video: false,
            item_type: "music".to_string(),
            title: title.to_string(),
            album: Some("Test Album".to_string()),
            album_id: Some("al-1".to_string()),
            artist: Some("Test Artist".to_string()),
            artist_id: Some("ar-1".to_string()),
            display_artist: Some("Test Artist".to_string()),
            display_album_artist: Some("Test Album Artist".to_string()),
            artists: vec![ContributorRef {
                id: Some("ar-1".to_string()),
                name: "Test Artist".to_string(),
            }],
            album_artists: vec![ContributorRef {
                id: Some("aa-1".to_string()),
                name: "Test Album Artist".to_string(),
            }],
            track: Some(1),
            disc_number: Some(1),
            year: Some(2020),
            genre: Some("Electronic".to_string()),
            genres: vec![ItemGenre {
                name: "Electronic".to_string(),
            }],
            cover_art: None,
            size: 1024,
            content_type: "audio/flac".to_string(),
            suffix: "flac".to_string(),
            duration: 210,
            bit_rate: Some(900),
            bit_depth: Some(16),
            sampling_rate: Some(44100),
            channel_count: Some(2),
            bpm: Some(124),
            path: format!("test/{id}.flac"),
            play_count: 0,
            played: None,
            starred: None,
            user_rating: None,
            replay_gain: None,
            comment: None,
            created: "2026-12-01T12:00:00Z".to_string(),
        }
    }

    fn fixed_now() -> DateTime<Utc> {
        parse_timestamp("2026-12-19T12:00:00Z").unwrap()
    }

    fn iso_days_ago(now: DateTime<Utc>, days: i64) -> String {
        (now - ChronoDuration::days(days)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }

    fn spec(
        match_mode: SmartMatchMode,
        rules: Vec<SmartRule>,
        sort_by: SmartSortBy,
        sort_dir: SmartSortDir,
        limit_count: Option<u32>,
    ) -> SmartRuleSpec {
        SmartRuleSpec {
            match_mode,
            rules,
            sort_by,
            sort_dir,
            limit_count,
        }
    }

    #[test]
    fn match_mode_all_vs_any_and_empty_rules() {
        let now = fixed_now();
        let mut s1 = make_song("1", "Midnight Synth");
        s1.genre = Some("Synthwave".to_string());
        s1.genres = vec![ItemGenre {
            name: "Synthwave".to_string(),
        }];
        s1.year = Some(2022);

        let mut s2 = make_song("2", "Classic Ambient");
        s2.genre = Some("Ambient".to_string());
        s2.genres = vec![ItemGenre {
            name: "Ambient".to_string(),
        }];
        s2.year = Some(2022);

        let mut s3 = make_song("3", "Old Synth");
        s3.genre = Some("Synthwave".to_string());
        s3.genres = vec![ItemGenre {
            name: "Synthwave".to_string(),
        }];
        s3.year = Some(1998);

        let songs = vec![s1, s2, s3];
        let rules = vec![
            SmartRule {
                field: SmartRuleField::Genre,
                op: SmartRuleOp::Contains,
                value: "synth".to_string(),
            },
            SmartRule {
                field: SmartRuleField::Year,
                op: SmartRuleOp::Gte,
                value: "2020".to_string(),
            },
        ];

        let all_res = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, rules.clone(), SmartSortBy::Title, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(all_res.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["1"]);

        let any_res = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::Any, rules, SmartSortBy::Title, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(
            any_res.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["2", "1", "3"]
        );

        let empty_any = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::Any, vec![], SmartSortBy::Title, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(empty_any.len(), 3);
    }

    #[test]
    fn string_ops_and_multi_value_fields() {
        let now = fixed_now();
        let mut song = make_song("1", "Starlight Echo");
        song.artist = Some("Daft Punk; Pharrell".to_string());
        song.display_artist = Some("Daft Punk & Pharrell".to_string());
        song.artists = vec![
            ContributorRef {
                id: None,
                name: "Daft Punk".to_string(),
            },
            ContributorRef {
                id: None,
                name: "Pharrell".to_string(),
            },
        ];
        song.genres = vec![
            ItemGenre {
                name: "Electronic".to_string(),
            },
            ItemGenre {
                name: "Disco".to_string(),
            },
        ];
        song.suffix = "flac".to_string();

        assert!(eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Title,
                op: SmartRuleOp::Contains,
                value: "echo".to_string(),
            },
            now
        ));
        assert!(!eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Title,
                op: SmartRuleOp::NotContains,
                value: "STARLIGHT".to_string(),
            },
            now
        ));
        assert!(eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Artist,
                op: SmartRuleOp::Equals,
                value: "pharrell".to_string(),
            },
            now
        ));
        assert!(eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Genre,
                op: SmartRuleOp::Equals,
                value: "disco".to_string(),
            },
            now
        ));
        assert!(!eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Genre,
                op: SmartRuleOp::NotEquals,
                value: "Disco".to_string(),
            },
            now
        ));
        assert!(eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Genre,
                op: SmartRuleOp::NotEquals,
                value: "Jazz".to_string(),
            },
            now
        ));
        assert!(eval_rule(
            &song,
            &SmartRule {
                field: SmartRuleField::Suffix,
                op: SmartRuleOp::Equals,
                value: ".FLAC".to_string(),
            },
            now
        ));
    }

    #[test]
    fn numeric_ops_and_missing_metadata() {
        let now = fixed_now();
        let mut song = make_song("1", "Track");
        song.year = Some(2015);
        song.user_rating = Some(4);
        song.play_count = 12;
        song.bit_rate = Some(320);
        song.duration = 240;
        song.bpm = None;

        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Year, op: SmartRuleOp::Equals, value: "2015".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Year, op: SmartRuleOp::NotEquals, value: "2020".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Year, op: SmartRuleOp::Contains, value: "015".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Rating, op: SmartRuleOp::Gte, value: "4".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::PlayCount, op: SmartRuleOp::Gt, value: "10".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::BitRate, op: SmartRuleOp::Lte, value: "320".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Duration, op: SmartRuleOp::Lt, value: "300".to_string() }, now));

        // Missing BPM must not match ordering/equality rules, but notEquals is true.
        assert!(!eval_rule(&song, &SmartRule { field: SmartRuleField::Bpm, op: SmartRuleOp::Lt, value: "100".to_string() }, now));
        assert!(!eval_rule(&song, &SmartRule { field: SmartRuleField::Bpm, op: SmartRuleOp::Gt, value: "100".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Bpm, op: SmartRuleOp::NotEquals, value: "120".to_string() }, now));

        // Unparseable numeric input safely returns false.
        assert!(!eval_rule(&song, &SmartRule { field: SmartRuleField::Year, op: SmartRuleOp::Gt, value: "abc".to_string() }, now));
        assert!(!eval_rule(&song, &SmartRule { field: SmartRuleField::Year, op: SmartRuleOp::Equals, value: "NaN".to_string() }, now));

        // Unrated song behaves as rating 0.
        song.user_rating = None;
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Rating, op: SmartRuleOp::Equals, value: "0".to_string() }, now));
        assert!(eval_rule(&song, &SmartRule { field: SmartRuleField::Rating, op: SmartRuleOp::Lt, value: "3".to_string() }, now));
    }

    #[test]
    fn starred_never_played_and_date_rules() {
        let now = fixed_now();
        let mut recent = make_song("1", "Recent Fav");
        recent.starred = Some(iso_days_ago(now, 2));
        recent.play_count = 3;
        recent.played = Some(iso_days_ago(now, 5));
        recent.created = iso_days_ago(now, 10);

        let mut unplayed = make_song("2", "Brand New");
        unplayed.starred = None;
        unplayed.play_count = 0;
        unplayed.played = None;
        unplayed.created = (now + ChronoDuration::hours(2)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);

        let mut stale = make_song("3", "Old Spin");
        stale.play_count = 1;
        stale.played = Some(iso_days_ago(now, 60));
        stale.created = iso_days_ago(now, 120);

        assert!(eval_rule(&recent, &SmartRule { field: SmartRuleField::Starred, op: SmartRuleOp::IsTrue, value: String::new() }, now));
        assert!(!eval_rule(&unplayed, &SmartRule { field: SmartRuleField::Starred, op: SmartRuleOp::IsTrue, value: String::new() }, now));
        assert!(eval_rule(&unplayed, &SmartRule { field: SmartRuleField::Starred, op: SmartRuleOp::Equals, value: "false".to_string() }, now));

        assert!(eval_rule(&unplayed, &SmartRule { field: SmartRuleField::NeverPlayed, op: SmartRuleOp::IsTrue, value: String::new() }, now));
        assert!(!eval_rule(&recent, &SmartRule { field: SmartRuleField::NeverPlayed, op: SmartRuleOp::IsTrue, value: String::new() }, now));
        assert!(eval_rule(&stale, &SmartRule { field: SmartRuleField::NeverPlayed, op: SmartRuleOp::IsFalse, value: String::new() }, now));

        assert!(eval_rule(&recent, &SmartRule { field: SmartRuleField::LastPlayedDays, op: SmartRuleOp::Lte, value: "7".to_string() }, now));
        assert!(eval_rule(&recent, &SmartRule { field: SmartRuleField::LastPlayedDays, op: SmartRuleOp::Equals, value: "5".to_string() }, now));
        assert!(eval_rule(&stale, &SmartRule { field: SmartRuleField::LastPlayedDays, op: SmartRuleOp::Gt, value: "30".to_string() }, now));
        assert!(!eval_rule(&unplayed, &SmartRule { field: SmartRuleField::LastPlayedDays, op: SmartRuleOp::Lt, value: "30".to_string() }, now));
        assert!(eval_rule(&unplayed, &SmartRule { field: SmartRuleField::LastPlayedDays, op: SmartRuleOp::IsFalse, value: String::new() }, now));

        // Future created timestamp clamps to 0 days ago.
        assert!(eval_rule(&unplayed, &SmartRule { field: SmartRuleField::DateAddedDays, op: SmartRuleOp::Equals, value: "0".to_string() }, now));
        assert!(eval_rule(&recent, &SmartRule { field: SmartRuleField::DateAddedDays, op: SmartRuleOp::Lt, value: "14".to_string() }, now));
        assert!(eval_rule(&stale, &SmartRule { field: SmartRuleField::DateAddedDays, op: SmartRuleOp::Gte, value: "90".to_string() }, now));
    }

    #[test]
    fn sorting_articles_optional_last_random_and_limit() {
        let now = fixed_now();
        let mut a = make_song("a", "The Zebra");
        a.year = Some(2024);
        a.play_count = 10;
        a.user_rating = Some(5);

        let mut b = make_song("b", "Alpha");
        b.year = None;
        b.play_count = 2;
        b.user_rating = Some(3);

        let mut c = make_song("c", "La Mer");
        c.year = Some(1999);
        c.play_count = 25;
        c.user_rating = None;

        let songs = vec![a, b, c];

        let by_title = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::Title, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(by_title.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["b", "c", "a"]);

        // None year stays last in both asc and desc.
        let by_year_asc = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::Year, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(by_year_asc.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["c", "a", "b"]);

        let by_year_desc = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::Year, SmartSortDir::Desc, None),
            now,
        );
        assert_eq!(by_year_desc.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec!["a", "c", "b"]);

        // Limit clamps 0 -> 1 and truncates matching songs.
        let limited = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::PlayCount, SmartSortDir::Desc, Some(0)),
            now,
        );
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].id, "c");
        assert_eq!(clamp_limit(Some(9999)), Some(MAX_LIMIT_COUNT));
        assert_eq!(count_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::Random, SmartSortDir::Asc, Some(2)),
            now,
        ), 2);

        let shuffled = evaluate_smart_playlist_at(
            &songs,
            &spec(SmartMatchMode::All, vec![], SmartSortBy::Random, SmartSortDir::Asc, None),
            now,
        );
        assert_eq!(shuffled.len(), 3);
    }

    #[test]
    fn validation_and_serde_camel_case() {
        let valid = SmartPlaylistPayload {
            name: "Late Night".to_string(),
            comment: Some("Chill synth".to_string()),
            match_mode: SmartMatchMode::All,
            rules: vec![SmartRule {
                field: SmartRuleField::LastPlayedDays,
                op: SmartRuleOp::Gte,
                value: "14".to_string(),
            }],
            sort_by: SmartSortBy::PlayCount,
            sort_dir: SmartSortDir::Desc,
            limit_count: Some(5000),
        };
        let validated = validate_payload(valid).unwrap();
        assert_eq!(validated.spec.limit_count, Some(MAX_LIMIT_COUNT));

        let empty_name = SmartPlaylistPayload {
            name: "   ".to_string(),
            comment: None,
            match_mode: SmartMatchMode::All,
            rules: vec![],
            sort_by: SmartSortBy::Title,
            sort_dir: SmartSortDir::Asc,
            limit_count: None,
        };
        assert!(validate_payload(empty_name).is_err());

        let long_name = SmartPlaylistPayload {
            name: "é".repeat(MAX_NAME_CHARS + 1),
            comment: None,
            match_mode: SmartMatchMode::All,
            rules: vec![],
            sort_by: SmartSortBy::Title,
            sort_dir: SmartSortDir::Asc,
            limit_count: None,
        };
        assert!(validate_payload(long_name).is_err());

        let too_many_rules: Vec<SmartRule> = (0..=MAX_SMART_RULES)
            .map(|_| SmartRule {
                field: SmartRuleField::Title,
                op: SmartRuleOp::Contains,
                value: "a".to_string(),
            })
            .collect();
        assert!(validate_rules(&too_many_rules).is_err());

        let bad_num = vec![SmartRule {
            field: SmartRuleField::Year,
            op: SmartRuleOp::Gt,
            value: "not-a-year".to_string(),
        }];
        assert!(validate_rules(&bad_num).is_err());

        let draft_empty_num = vec![SmartRule {
            field: SmartRuleField::Year,
            op: SmartRuleOp::Gt,
            value: String::new(),
        }];
        assert!(validate_rules(&draft_empty_num).is_ok());

        let json = serde_json::to_string(&SmartRule {
            field: SmartRuleField::AlbumArtist,
            op: SmartRuleOp::NotContains,
            value: "Live".to_string(),
        })
        .unwrap();
        assert!(json.contains("\"albumArtist\""));
        assert!(json.contains("\"notContains\""));
    }

    #[tokio::test]
    async fn crud_handlers_enforce_ownership_and_admin_update_preserves_owner() {
        let tmp = std::env::temp_dir().join(format!("nd-smart-pl-{}", Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let alice = db.create_user("alice", "enc", None, false).unwrap();
        let bob = db.create_user("bob", "enc", None, false).unwrap();
        let admin = db.create_user("admin", "enc", None, true).unwrap();

        let state = SmartPlaylistState { db: db.clone() };
        let alice_user = AuthenticatedUser {
            id: alice.id.clone(),
            username: alice.username,
            email: None,
            is_admin: false,
        };
        let bob_user = AuthenticatedUser {
            id: bob.id.clone(),
            username: bob.username,
            email: None,
            is_admin: false,
        };
        let admin_user = AuthenticatedUser {
            id: admin.id.clone(),
            username: admin.username.clone(),
            email: None,
            is_admin: true,
        };

        let created_res = create_handler(
            State(state.clone()),
            Extension(alice_user.clone()),
            Json(SmartPlaylistPayload {
                name: "Alice Mix".to_string(),
                comment: Some("Favorites".to_string()),
                match_mode: SmartMatchMode::All,
                rules: vec![SmartRule {
                    field: SmartRuleField::Starred,
                    op: SmartRuleOp::IsTrue,
                    value: String::new(),
                }],
                sort_by: SmartSortBy::Title,
                sort_dir: SmartSortDir::Asc,
                limit_count: Some(50),
            }),
        )
        .await;
        assert_eq!(created_res.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(created_res.into_body(), usize::MAX)
            .await
            .unwrap();
        let val: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let sp_id = val["smartPlaylist"]["id"].as_str().unwrap().to_string();
        assert_eq!(val["smartPlaylist"]["ownerId"].as_str(), Some(alice.id.as_str()));

        // Bob cannot read, update, delete, or list songs of Alice's playlist.
        let bob_get = get_handler(State(state.clone()), Extension(bob_user.clone()), AxumPath(sp_id.clone())).await;
        assert_eq!(bob_get.status(), StatusCode::FORBIDDEN);
        let bob_del = delete_handler(State(state.clone()), Extension(bob_user), AxumPath(sp_id.clone())).await;
        assert_eq!(bob_del.status(), StatusCode::FORBIDDEN);

        // Admin update succeeds and preserves Alice as owner.
        let admin_upd = update_handler(
            State(state.clone()),
            Extension(admin_user.clone()),
            AxumPath(sp_id.clone()),
            Json(SmartPlaylistPayload {
                name: "Alice Mix Renamed".to_string(),
                comment: None,
                match_mode: SmartMatchMode::Any,
                rules: vec![],
                sort_by: SmartSortBy::Created,
                sort_dir: SmartSortDir::Desc,
                limit_count: Some(100),
            }),
        )
        .await;
        assert_eq!(admin_upd.status(), StatusCode::OK);
        let upd_body = axum::body::to_bytes(admin_upd.into_body(), usize::MAX)
            .await
            .unwrap();
        let upd_val: serde_json::Value = serde_json::from_slice(&upd_body).unwrap();
        assert_eq!(upd_val["smartPlaylist"]["name"].as_str(), Some("Alice Mix Renamed"));
        assert_eq!(upd_val["smartPlaylist"]["ownerId"].as_str(), Some(alice.id.as_str()));

        // Preview and list return expected envelopes.
        let list_res = list_handler(State(state.clone()), Extension(alice_user.clone())).await;
        assert_eq!(list_res.status(), StatusCode::OK);
        let list_body = axum::body::to_bytes(list_res.into_body(), usize::MAX)
            .await
            .unwrap();
        let list_val: serde_json::Value = serde_json::from_slice(&list_body).unwrap();
        assert_eq!(list_val["smartPlaylists"].as_array().unwrap().len(), 1);

        let preview_res = preview_handler(
            State(state.clone()),
            Extension(alice_user),
            Json(SmartPlaylistPreviewRequest {
                match_mode: SmartMatchMode::All,
                rules: vec![],
                sort_by: SmartSortBy::Title,
                sort_dir: SmartSortDir::Asc,
                limit_count: Some(25),
            }),
        )
        .await;
        assert_eq!(preview_res.status(), StatusCode::OK);
        let prev_body = axum::body::to_bytes(preview_res.into_body(), usize::MAX)
            .await
            .unwrap();
        let prev_val: serde_json::Value = serde_json::from_slice(&prev_body).unwrap();
        assert_eq!(prev_val["count"].as_u64(), Some(0));
        assert!(prev_val["sample"].as_array().unwrap().is_empty());

        let songs_res = songs_handler(State(state.clone()), Extension(admin_user.clone()), AxumPath(sp_id.clone())).await;
        assert_eq!(songs_res.status(), StatusCode::OK);
        let songs_body = axum::body::to_bytes(songs_res.into_body(), usize::MAX)
            .await
            .unwrap();
        let songs_val: serde_json::Value = serde_json::from_slice(&songs_body).unwrap();
        assert_eq!(songs_val["smartPlaylist"]["id"].as_str(), Some(sp_id.as_str()));
        assert!(songs_val["songs"].as_array().unwrap().is_empty());

        let del_res = delete_handler(State(state.clone()), Extension(admin_user), AxumPath(sp_id.clone())).await;
        assert_eq!(del_res.status(), StatusCode::OK);
        let missing_res = get_handler(State(state), Extension(AuthenticatedUser {
            id: admin.id,
            username: admin.username,
            email: None,
            is_admin: true,
        }), AxumPath(sp_id)).await;
        assert_eq!(missing_res.status(), StatusCode::NOT_FOUND);

        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
