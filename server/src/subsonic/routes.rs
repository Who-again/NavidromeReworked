use std::collections::{BTreeMap, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use chrono::{DateTime, Utc};
use serde_json::{json, Map, Value};

use crate::artist_art::is_eligible_for_artist_avatar;
use crate::auth::AuthenticatedUser;
use crate::db::{
    normalize_sort_key, now_iso, ExpiresUpdate, PlaylistWriteError, ShareRecord, SubsonicAlbumDto,
    SubsonicArtistDto, SubsonicSongDto, UpdateShareOutcome, IGNORED_ARTICLES,
};
use crate::plugins::ServerEvent;
use crate::scanner::read_lyrics_for_song;
use crate::subsonic::media::{handle_get_cover_art, handle_stream_or_download, safe_resolve_music_path, serve_raw_audio_file};
use crate::subsonic::response::{subsonic_error, subsonic_ok, ResponseFormat};
use crate::subsonic::{NowPlayingEntry, SubsonicParams, SubsonicState};

const NOW_PLAYING_TTL_MS: u64 = 15 * 60 * 1000;
const MAX_NOW_PLAYING_ENTRIES: usize = 500;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn upsert_now_playing(
    map: &mut HashMap<String, NowPlayingEntry>,
    entry: NowPlayingEntry,
    now_ms: u64,
) {
    let cutoff = now_ms.saturating_sub(NOW_PLAYING_TTL_MS);
    map.retain(|_, v| v.updated_at_ms >= cutoff);
    let key = format!("{}::{}", entry.user_id, entry.player_name);
    map.insert(key, entry);
    while map.len() > MAX_NOW_PLAYING_ENTRIES {
        let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, v)| v.updated_at_ms)
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        map.remove(&oldest_key);
    }
}

fn bucket_letter(name: &str) -> String {
    let normalized = normalize_sort_key(name);
    match normalized.chars().next() {
        Some(c) if c.is_ascii_alphabetic() => c.to_ascii_uppercase().to_string(),
        _ => "#".to_string(),
    }
}

fn apply_artist_art_hint(state: &SubsonicState, artist: &mut SubsonicArtistDto) {
    if artist.cover_art.is_none()
        && state.artist_art.is_external_lookup_enabled()
        && is_eligible_for_artist_avatar(&artist.name)
        && !state.artist_art.is_negatively_cached(&artist.id)
    {
        artist.cover_art = Some(artist.id.clone());
    }
}

fn group_artists_by_index(artists: Vec<SubsonicArtistDto>) -> Vec<Value> {
    let mut map: BTreeMap<String, Vec<SubsonicArtistDto>> = BTreeMap::new();
    for artist in artists {
        let key = bucket_letter(&artist.name);
        map.entry(key).or_default().push(artist);
    }
    map.into_iter()
        .map(|(name, list)| {
            json!({
                "name": name,
                "artist": list,
            })
        })
        .collect()
}

fn is_valid_host(s: &str) -> bool {
    !s.is_empty()
        && !s.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, '/' | '\\' | '@' | '?' | '#')
        })
}

fn resolve_public_base(state: &SubsonicState, headers: &HeaderMap) -> String {
    if let Some(ref pub_url) = state.config.public_url {
        return pub_url.clone();
    }
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .and_then(|s| {
            if s.eq_ignore_ascii_case("https") {
                Some("https")
            } else if s.eq_ignore_ascii_case("http") {
                Some("http")
            } else {
                None
            }
        })
        .unwrap_or("http");
    let host = headers
        .get("x-forwarded-host")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| is_valid_host(s))
        .or_else(|| {
            headers
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| is_valid_host(s))
        })
        .unwrap_or("localhost:3000");
    format!("{proto}://{host}")
}

fn album_to_v1_child(al: SubsonicAlbumDto) -> Value {
    let mut obj = Map::new();
    obj.insert("id".to_string(), json!(al.id));
    obj.insert("title".to_string(), json!(al.name));
    obj.insert("album".to_string(), json!(al.name));
    obj.insert("isDir".to_string(), json!(true));
    if let Some(artist) = al.artist {
        obj.insert("artist".to_string(), json!(artist));
    }
    if let Some(artist_id) = al.artist_id {
        obj.insert("artistId".to_string(), json!(artist_id));
    }
    if let Some(cover_art) = al.cover_art {
        obj.insert("coverArt".to_string(), json!(cover_art));
    }
    if let Some(year) = al.year {
        obj.insert("year".to_string(), json!(year));
    }
    if let Some(genre) = al.genre {
        obj.insert("genre".to_string(), json!(genre));
    }
    obj.insert("duration".to_string(), json!(al.duration));
    obj.insert("created".to_string(), json!(al.created));
    if let Some(starred) = al.starred {
        obj.insert("starred".to_string(), json!(starred));
    }
    if let Some(user_rating) = al.user_rating {
        obj.insert("userRating".to_string(), json!(user_rating));
    }
    obj.insert("playCount".to_string(), json!(al.play_count));
    if let Some(played) = al.played {
        obj.insert("played".to_string(), json!(played));
    }
    Value::Object(obj)
}

fn parse_expires_update(params: &SubsonicParams) -> Result<ExpiresUpdate, &'static str> {
    let Some(raw) = params.get_non_empty("expires") else {
        return Ok(ExpiresUpdate::Keep);
    };
    let ms = raw
        .parse::<u64>()
        .map_err(|_| "Invalid 'expires' timestamp")?;
    if ms == 0 {
        return Ok(ExpiresUpdate::Clear);
    }
    i64::try_from(ms)
        .ok()
        .and_then(DateTime::from_timestamp_millis)
        .map(|dt| ExpiresUpdate::Set(dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)))
        .ok_or("Invalid 'expires' timestamp")
}

fn share_to_json(share: &ShareRecord, base_url: &str, entry: Option<Vec<SubsonicSongDto>>) -> Value {
    let mut obj = Map::new();
    obj.insert("id".to_string(), json!(share.id));
    obj.insert("url".to_string(), json!(format!("{base_url}/share/{}", share.id)));
    if let Some(ref desc) = share.description {
        obj.insert("description".to_string(), json!(desc));
    }
    obj.insert("username".to_string(), json!(share.username));
    obj.insert("created".to_string(), json!(share.created));
    if let Some(ref exp) = share.expires {
        obj.insert("expires".to_string(), json!(exp));
    }
    if let Some(ref lv) = share.last_visited {
        obj.insert("lastVisited".to_string(), json!(lv));
    }
    obj.insert("visitCount".to_string(), json!(share.visit_count));
    if let Some(songs) = entry {
        obj.insert("entry".to_string(), json!(songs));
    }
    Value::Object(obj)
}

fn subsonic_user_json(username: &str, email: Option<&str>, is_admin: bool) -> Value {
    json!({
        "username": username,
        "email": email.unwrap_or(""),
        "scrobblingEnabled": true,
        "maxBitRate": 0,
        "adminRole": is_admin,
        "settingsRole": true,
        "downloadRole": true,
        "uploadRole": false,
        "playlistRole": true,
        "coverArtRole": true,
        "commentRole": true,
        "podcastRole": false,
        "streamRole": true,
        "jukeboxRole": false,
        "shareRole": true,
        "folder": [1]
    })
}

pub async fn handle_endpoint(
    state: &SubsonicState,
    endpoint: &str,
    params: &SubsonicParams,
    headers: &HeaderMap,
    user: &AuthenticatedUser,
    format: &ResponseFormat,
) -> Response {
    match endpoint {
        "ping" => subsonic_ok(format, json!({})),

        "getlicense" => subsonic_ok(
            format,
            json!({
                "license": {
                    "valid": true,
                    "email": user.email.as_deref().unwrap_or("admin@navidrome.local"),
                    "licenseExpires": "2099-12-31T23:59:59Z"
                }
            }),
        ),

        "getopensubsonicextensions" => subsonic_ok(
            format,
            json!({
                "openSubsonicExtensions": [
                    { "name": "formPost", "versions": [1] },
                    { "name": "songLyrics", "versions": [1] },
                    { "name": "transcodeOffset", "versions": [1] }
                ]
            }),
        ),

        "tokeninfo" => subsonic_ok(
            format,
            json!({
                "tokenInfo": {
                    "username": user.username
                }
            }),
        ),

        "getuser" => {
            let requested = params.get_non_empty("username").unwrap_or(&user.username);
            if !user.is_admin && !requested.eq_ignore_ascii_case(&user.username) {
                return subsonic_error(format, 50, "Permission denied");
            }
            match state.db.find_user_by_username(requested) {
                Ok(Some(rec)) => subsonic_ok(
                    format,
                    json!({ "user": subsonic_user_json(&rec.username, rec.email.as_deref(), rec.is_admin) }),
                ),
                Ok(None) => subsonic_error(format, 70, "User not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getusers" => {
            if !user.is_admin {
                return subsonic_ok(
                    format,
                    json!({
                        "users": {
                            "user": [subsonic_user_json(&user.username, user.email.as_deref(), user.is_admin)]
                        }
                    }),
                );
            }
            match state.db.list_users() {
                Ok(users) => {
                    let list: Vec<Value> = users
                        .into_iter()
                        .map(|u| subsonic_user_json(&u.username, u.email.as_deref(), u.is_admin))
                        .collect();
                    subsonic_ok(format, json!({ "users": { "user": list } }))
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getmusicfolders" => subsonic_ok(
            format,
            json!({
                "musicFolders": {
                    "musicFolder": [
                        { "id": 1, "name": state.config.music_folder_name }
                    ]
                }
            }),
        ),

        "startscan" => {
            if !user.is_admin {
                return subsonic_error(format, 50, "Admin privileges required");
            }
            let status = state.scanner.start_background_scan().await;
            subsonic_ok(format, json!({ "scanStatus": status }))
        }

        "getscanstatus" => {
            let status = state.scanner.status().await;
            subsonic_ok(format, json!({ "scanStatus": status }))
        }

        "getartists" => match state.db.get_all_artists(&user.id) {
            Ok(mut artists) => {
                for a in &mut artists {
                    apply_artist_art_hint(state, a);
                }
                let indexes = group_artists_by_index(artists);
                subsonic_ok(
                    format,
                    json!({
                        "artists": {
                            "ignoredArticles": IGNORED_ARTICLES,
                            "index": indexes
                        }
                    }),
                )
            }
            Err(e) => subsonic_error(format, 0, e),
        },

        "getindexes" => match state.db.get_all_artists(&user.id) {
            Ok(mut artists) => {
                for a in &mut artists {
                    apply_artist_art_hint(state, a);
                }
                let indexes = group_artists_by_index(artists);
                subsonic_ok(
                    format,
                    json!({
                        "indexes": {
                            "lastModified": now_unix_ms(),
                            "ignoredArticles": IGNORED_ARTICLES,
                            "index": indexes
                        }
                    }),
                )
            }
            Err(e) => subsonic_error(format, 0, e),
        },

        "getartist" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.get_artist(&user.id, id) {
                Ok(Some(mut artist)) => {
                    apply_artist_art_hint(state, &mut artist);
                    subsonic_ok(format, json!({ "artist": artist }))
                }
                Ok(None) => subsonic_error(format, 70, "Artist not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getartistinfo" | "getartistinfo2" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let count = params.get_usize("count").unwrap_or(12).clamp(1, 50);
            let Ok(Some(mut artist)) = state.db.get_artist(&user.id, id) else {
                return subsonic_error(format, 70, "Artist not found");
            };
            apply_artist_art_hint(state, &mut artist);
            let mut similar = state
                .db
                .get_similar_artists(&user.id, id, count)
                .unwrap_or_default();
            for sim in &mut similar {
                apply_artist_art_hint(state, sim);
            }
            let build_sized_url = |cid: &str, u: &str, t: &str, s: &str, size_px: &str| {
                let base = resolve_public_base(state, headers);
                let mut qs = url::form_urlencoded::Serializer::new(String::new());
                qs.append_pair("id", cid)
                    .append_pair("size", size_px)
                    .append_pair("u", u)
                    .append_pair("t", t)
                    .append_pair("s", s)
                    .append_pair("v", crate::subsonic::response::SUBSONIC_VERSION)
                    .append_pair("c", crate::subsonic::response::SERVER_TYPE);
                format!("{base}/rest/getCoverArt.view?{}", qs.finish())
            };
            let mut info = Map::new();
            info.insert(
                "biography".to_string(),
                json!(format!("{} ({} albums in local library)", artist.name, artist.album_count)),
            );
            if let (Some(cid), Some(u), Some(t), Some(s)) = (
                artist.cover_art.as_deref(),
                params.get_non_empty("u"),
                params.get_non_empty("t"),
                params.get_non_empty("s"),
            ) {
                info.insert("smallImageUrl".to_string(), json!(build_sized_url(cid, u, t, s, "128")));
                info.insert("mediumImageUrl".to_string(), json!(build_sized_url(cid, u, t, s, "300")));
                info.insert("largeImageUrl".to_string(), json!(build_sized_url(cid, u, t, s, "600")));
            }
            info.insert("similarArtist".to_string(), json!(similar));
            let key = if endpoint == "getartistinfo" {
                "artistInfo"
            } else {
                "artistInfo2"
            };
            subsonic_ok(format, json!({ key: Value::Object(info) }))
        }

        "getmusicdirectory" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            if id == "1" {
                match state.db.get_all_artists(&user.id) {
                    Ok(mut artists) => {
                        let children: Vec<Value> = artists
                            .iter_mut()
                            .map(|a| {
                                apply_artist_art_hint(state, a);
                                let mut obj = Map::new();
                                obj.insert("id".to_string(), json!(a.id));
                                obj.insert("parent".to_string(), json!("1"));
                                obj.insert("title".to_string(), json!(a.name));
                                obj.insert("isDir".to_string(), json!(true));
                                if let Some(ref cover_art) = a.cover_art {
                                    obj.insert("coverArt".to_string(), json!(cover_art));
                                }
                                obj.insert("artist".to_string(), json!(a.name));
                                Value::Object(obj)
                            })
                            .collect();
                        subsonic_ok(
                            format,
                            json!({
                                "directory": {
                                    "id": "1",
                                    "name": state.config.music_folder_name,
                                    "child": children
                                }
                            }),
                        )
                    }
                    Err(e) => subsonic_error(format, 0, e),
                }
            } else if id.starts_with("ar-") {
                match state.db.get_artist(&user.id, id) {
                    Ok(Some(artist)) => {
                        let children: Vec<Value> = artist
                            .album
                            .unwrap_or_default()
                            .into_iter()
                            .map(|al: SubsonicAlbumDto| {
                                let mut obj = Map::new();
                                obj.insert("id".to_string(), json!(al.id));
                                obj.insert("parent".to_string(), json!(artist.id));
                                obj.insert("title".to_string(), json!(al.name));
                                obj.insert("album".to_string(), json!(al.name));
                                if let Some(al_artist) = al.artist {
                                    obj.insert("artist".to_string(), json!(al_artist));
                                }
                                obj.insert("isDir".to_string(), json!(true));
                                if let Some(cover_art) = al.cover_art {
                                    obj.insert("coverArt".to_string(), json!(cover_art));
                                }
                                if let Some(year) = al.year {
                                    obj.insert("year".to_string(), json!(year));
                                }
                                if let Some(genre) = al.genre {
                                    obj.insert("genre".to_string(), json!(genre));
                                }
                                obj.insert("duration".to_string(), json!(al.duration));
                                Value::Object(obj)
                            })
                            .collect();
                        subsonic_ok(
                            format,
                            json!({
                                "directory": {
                                    "id": artist.id,
                                    "name": artist.name,
                                    "parent": "1",
                                    "child": children
                                }
                            }),
                        )
                    }
                    Ok(None) => subsonic_error(format, 70, "Directory not found"),
                    Err(e) => subsonic_error(format, 0, e),
                }
            } else {
                match state.db.get_album(&user.id, id) {
                    Ok(Some(album)) => {
                        subsonic_ok(
                            format,
                            json!({
                                "directory": {
                                    "id": album.id,
                                    "name": album.name,
                                    "parent": album.artist_id,
                                    "child": album.song.unwrap_or_default()
                                }
                            }),
                        )
                    }
                    Ok(None) => subsonic_error(format, 70, "Directory not found"),
                    Err(e) => subsonic_error(format, 0, e),
                }
            }
        }

        "getalbumlist" | "getalbumlist2" => {
            let list_type = params.get_non_empty("type").unwrap_or("alphabeticalByName");
            let size = params.get_usize("size").unwrap_or(10);
            let offset = params.get_usize("offset").unwrap_or(0);
            let from_year = params.get_u32("fromYear");
            let to_year = params.get_u32("toYear");
            let genre = params.get_non_empty("genre");

            match state.db.get_album_list(
                &user.id,
                list_type,
                size,
                offset,
                from_year,
                to_year,
                genre,
            ) {
                Ok(albums) => {
                    if endpoint == "getalbumlist" {
                        let children: Vec<Value> = albums.into_iter().map(album_to_v1_child).collect();
                        subsonic_ok(format, json!({ "albumList": { "album": children } }))
                    } else {
                        subsonic_ok(format, json!({ "albumList2": { "album": albums } }))
                    }
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getalbum" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.get_album(&user.id, id) {
                Ok(Some(album)) => subsonic_ok(format, json!({ "album": album })),
                Ok(None) => subsonic_error(format, 70, "Album not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getsong" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.get_song(&user.id, id) {
                Ok(Some(song)) => subsonic_ok(format, json!({ "song": song })),
                Ok(None) => subsonic_error(format, 70, "Song not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getgenres" => match state.db.get_genres() {
            Ok(genres) => subsonic_ok(format, json!({ "genres": { "genre": genres } })),
            Err(e) => subsonic_error(format, 0, e),
        },

        "getrandomsongs" => {
            let size = params.get_usize("size").unwrap_or(10);
            let genre = params.get_non_empty("genre");
            let from_year = params.get_u32("fromYear");
            let to_year = params.get_u32("toYear");
            match state
                .db
                .get_random_songs(&user.id, size, genre, from_year, to_year)
            {
                Ok(songs) => subsonic_ok(format, json!({ "randomSongs": { "song": songs } })),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getsongsbygenre" => {
            let Some(genre) = params.get_non_empty("genre") else {
                return subsonic_error(format, 10, "Missing required parameter 'genre'");
            };
            let count = params.get_usize("count").unwrap_or(10);
            let offset = params.get_usize("offset").unwrap_or(0);
            match state.db.get_songs_by_genre(&user.id, genre, count, offset) {
                Ok(songs) => subsonic_ok(format, json!({ "songsByGenre": { "song": songs } })),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "gettopsongs" => {
            let Some(artist) = params.get_non_empty("artist") else {
                return subsonic_error(format, 10, "Missing required parameter 'artist'");
            };
            let count = params.get_usize("count").unwrap_or(50);
            match state.db.get_top_songs(&user.id, artist, count) {
                Ok(songs) => subsonic_ok(format, json!({ "topSongs": { "song": songs } })),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getsimilarsongs" | "getsimilarsongs2" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let count = params.get_usize("count").unwrap_or(50);
            match state.db.get_similar_songs(&user.id, id, count) {
                Ok(songs) => {
                    let key = if endpoint == "getsimilarsongs" {
                        "similarSongs"
                    } else {
                        "similarSongs2"
                    };
                    subsonic_ok(format, json!({ key: { "song": songs } }))
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "search2" | "search3" => {
            let query = params.get("query").unwrap_or("");
            let artist_count = params.get_usize("artistCount").unwrap_or(20);
            let artist_offset = params.get_usize("artistOffset").unwrap_or(0);
            let album_count = params.get_usize("albumCount").unwrap_or(20);
            let album_offset = params.get_usize("albumOffset").unwrap_or(0);
            let song_count = params.get_usize("songCount").unwrap_or(20);
            let song_offset = params.get_usize("songOffset").unwrap_or(0);

            match state.db.search(
                &user.id,
                query,
                artist_count,
                artist_offset,
                album_count,
                album_offset,
                song_count,
                song_offset,
            ) {
                Ok((mut artists, albums, songs)) => {
                    for a in &mut artists {
                        apply_artist_art_hint(state, a);
                    }
                    if endpoint == "search2" {
                        let album_children: Vec<Value> = albums.into_iter().map(album_to_v1_child).collect();
                        subsonic_ok(
                            format,
                            json!({
                                "searchResult2": {
                                    "artist": artists,
                                    "album": album_children,
                                    "song": songs
                                }
                            }),
                        )
                    } else {
                        subsonic_ok(
                            format,
                            json!({
                                "searchResult3": {
                                    "artist": artists,
                                    "album": albums,
                                    "song": songs
                                }
                            }),
                        )
                    }
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "star" | "unstar" => {
            let starred = endpoint == "star";
            let mut song_ids = Vec::new();
            let mut album_ids = params.get_all("albumId");
            let mut artist_ids = params.get_all("artistId");
            for id in params.get_all("id") {
                if id.starts_with("al-") {
                    album_ids.push(id);
                } else if id.starts_with("ar-") {
                    artist_ids.push(id);
                } else {
                    song_ids.push(id);
                }
            }
            match state
                .db
                .set_star(&user.id, &song_ids, &album_ids, &artist_ids, starred)
            {
                Ok(()) => subsonic_ok(format, json!({})),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getstarred" | "getstarred2" => match state.db.get_starred(&user.id) {
            Ok((mut artists, albums, songs)) => {
                for a in &mut artists {
                    apply_artist_art_hint(state, a);
                }
                if endpoint == "getstarred" {
                    let album_children: Vec<Value> = albums.into_iter().map(album_to_v1_child).collect();
                    subsonic_ok(
                        format,
                        json!({
                            "starred": {
                                "artist": artists,
                                "album": album_children,
                                "song": songs
                            }
                        }),
                    )
                } else {
                    subsonic_ok(
                        format,
                        json!({
                            "starred2": {
                                "artist": artists,
                                "album": albums,
                                "song": songs
                            }
                        }),
                    )
                }
            }
            Err(e) => subsonic_error(format, 0, e),
        },

        "setrating" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let Some(rating) = params.get_u32("rating") else {
                return subsonic_error(format, 10, "Missing required parameter 'rating'");
            };
            match state.db.set_rating(&user.id, id, rating) {
                Ok(()) => subsonic_ok(format, json!({})),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "scrobble" => {
            let ids = params.get_all("id");
            if ids.is_empty() {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            }
            let single_id = ids.len() == 1;
            let submission = params.get_bool("submission").unwrap_or(true);
            let player_name = params
                .get_non_empty("c")
                .unwrap_or("NavidromeReworked")
                .to_string();
            let now_ms = now_unix_ms();
            let ts = now_iso();

            for song_id in ids {
                if submission {
                    match state.db.record_scrobble(&user.id, &song_id) {
                        Ok(Some(_)) => {
                            {
                                let mut guard = state.now_playing.write().await;
                                let player_key = format!("{}::{}", user.id, player_name);
                                if guard.get(&player_key).is_some_and(|e| e.song_id == song_id) {
                                    guard.remove(&player_key);
                                }
                                guard.remove(&format!("{}::{song_id}", user.id));
                            }
                            let (title, artist, album, duration) =
                                match state.db.get_song(&user.id, &song_id) {
                                    Ok(Some(song)) => (
                                        song.title,
                                        song.artist.unwrap_or_default(),
                                        song.album.unwrap_or_default(),
                                        song.duration,
                                    ),
                                    _ => (String::new(), String::new(), String::new(), 0),
                                };
                            let _ = state.db.record_play_history(&user.id, &song_id, duration, &ts);
                            state.event_bus.emit(ServerEvent::TrackScrobbled {
                                song_id,
                                user_id: user.id.clone(),
                                username: user.username.clone(),
                                title,
                                artist,
                                album,
                                duration,
                                timestamp: ts.clone(),
                            });
                        }
                        Ok(None) => {
                            if single_id {
                                return subsonic_error(format, 70, "Song not found");
                            }
                        }
                        Err(e) => return subsonic_error(format, 0, e),
                    }
                } else {
                    match state.db.get_song(&user.id, &song_id) {
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            if single_id {
                                return subsonic_error(format, 70, "Song not found");
                            }
                            continue;
                        }
                        Err(e) => return subsonic_error(format, 0, e),
                    }
                    {
                        let mut guard = state.now_playing.write().await;
                        upsert_now_playing(
                            &mut guard,
                            NowPlayingEntry {
                                song_id: song_id.clone(),
                                user_id: user.id.clone(),
                                username: user.username.clone(),
                                player_name: player_name.clone(),
                                updated_at_ms: now_ms,
                            },
                            now_ms,
                        );
                    }
                    state.event_bus.emit(ServerEvent::TrackPlayed {
                        song_id,
                        user_id: user.id.clone(),
                        username: user.username.clone(),
                        timestamp: ts.clone(),
                    });
                }
            }
            subsonic_ok(format, json!({}))
        }

        "getnowplaying" => {
            let now = now_unix_ms();
            let cutoff = now.saturating_sub(NOW_PLAYING_TTL_MS);
            let active: Vec<NowPlayingEntry> = {
                let mut guard = state.now_playing.write().await;
                guard.retain(|_, v| v.updated_at_ms >= cutoff);
                guard.values().cloned().collect()
            };

            let mut entries = Vec::new();
            for item in active {
                if let Ok(Some(song)) = state.db.get_song(&user.id, &item.song_id) {
                    if let Ok(mut val) = serde_json::to_value(&song) {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("username".to_string(), json!(item.username));
                            let mins = now.saturating_sub(item.updated_at_ms) / 60_000;
                            obj.insert("minutesAgo".to_string(), json!(mins));
                            obj.insert("playerId".to_string(), json!(1));
                            obj.insert("playerName".to_string(), json!(item.player_name));
                        }
                        entries.push(val);
                    }
                }
            }
            subsonic_ok(format, json!({ "nowPlaying": { "entry": entries } }))
        }

        "saveplayqueue" => {
            let ids = params.get_all("id");
            let current = params.get_non_empty("current");
            let position = params.get_u64("position");
            let changed_by = params.get_non_empty("c").unwrap_or("NavidromeReworked");
            match state
                .db
                .save_play_queue(&user.id, current, position, &ids, changed_by)
            {
                Ok(()) => subsonic_ok(format, json!({})),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getplayqueue" => match state.db.get_play_queue(&user.id, &user.username) {
            Ok(Some(pq)) => subsonic_ok(format, json!({ "playQueue": pq })),
            Ok(None) => subsonic_ok(format, json!({})),
            Err(e) => subsonic_error(format, 0, e),
        },

        "getplaylists" => match state.db.list_playlists(&user.id) {
            Ok(playlists) => subsonic_ok(format, json!({ "playlists": { "playlist": playlists } })),
            Err(e) => subsonic_error(format, 0, e),
        },

        "getplaylist" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.get_playlist(&user.id, id) {
                Ok(Some(pl)) => subsonic_ok(format, json!({ "playlist": pl })),
                Ok(None) => subsonic_error(format, 70, "Playlist not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "createplaylist" => {
            let playlist_id = params.get_non_empty("playlistId");
            let name = params.get_non_empty("name");
            if playlist_id.is_none() && name.is_none() {
                return subsonic_error(format, 10, "Missing required parameter 'name' or 'playlistId'");
            }
            let song_ids = params.get_all("songId");
            match state.db.create_or_replace_playlist(
                &user.id,
                user.is_admin,
                playlist_id,
                name,
                &song_ids,
            ) {
                Ok(pl) => subsonic_ok(format, json!({ "playlist": pl })),
                Err(PlaylistWriteError::NotFound) => {
                    subsonic_error(format, 70, "Playlist not found")
                }
                Err(PlaylistWriteError::Forbidden) => {
                    subsonic_error(format, 50, "Not authorized to modify playlist")
                }
                Err(PlaylistWriteError::Db(e)) => subsonic_error(format, 0, e),
            }
        }

        "updateplaylist" => {
            let Some(playlist_id) = params.get_non_empty("playlistId") else {
                return subsonic_error(format, 10, "Missing required parameter 'playlistId'");
            };
            let name = params.get_non_empty("name");
            let comment = params.get("comment");
            let is_public = params.get_bool("public");
            let add_ids = params.get_all("songIdToAdd");
            let remove_idxs: Vec<usize> = params
                .get_all("songIndexToRemove")
                .into_iter()
                .filter_map(|s| s.parse::<usize>().ok())
                .collect();

            match state.db.update_playlist(
                &user.id,
                user.is_admin,
                playlist_id,
                name,
                comment,
                is_public,
                &add_ids,
                &remove_idxs,
            ) {
                Ok(()) => subsonic_ok(format, json!({})),
                Err(PlaylistWriteError::NotFound) => {
                    subsonic_error(format, 70, "Playlist not found")
                }
                Err(PlaylistWriteError::Forbidden) => {
                    subsonic_error(format, 50, "Not authorized to update playlist")
                }
                Err(PlaylistWriteError::Db(e)) => subsonic_error(format, 0, e),
            }
        }

        "deleteplaylist" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.delete_playlist(&user.id, user.is_admin, id) {
                Ok(true) => subsonic_ok(format, json!({})),
                Ok(false) => subsonic_error(format, 70, "Playlist not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getinternetradiostations" => {
            match state.db.list_radio_stations() {
                Ok(stations) => subsonic_ok(
                    format,
                    json!({ "internetRadioStations": { "internetRadioStation": stations } }),
                ),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "createinternetradiostation" => {
            if !user.is_admin {
                return subsonic_error(format, 50, "Admin privileges required");
            }
            let Some(stream_url) = params.get_non_empty("streamUrl") else {
                return subsonic_error(format, 10, "Missing required parameter 'streamUrl'");
            };
            let Some(name) = params.get_non_empty("name") else {
                return subsonic_error(format, 10, "Missing required parameter 'name'");
            };
            let homepage_url = params.get_non_empty("homepageUrl");
            match state.db.create_radio_station(name, stream_url, homepage_url) {
                Ok(_) => subsonic_ok(format, json!({})),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "updateinternetradiostation" => {
            if !user.is_admin {
                return subsonic_error(format, 50, "Admin privileges required");
            }
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let Some(stream_url) = params.get_non_empty("streamUrl") else {
                return subsonic_error(format, 10, "Missing required parameter 'streamUrl'");
            };
            let Some(name) = params.get_non_empty("name") else {
                return subsonic_error(format, 10, "Missing required parameter 'name'");
            };
            let homepage_url = params.get_non_empty("homepageUrl");
            match state.db.update_radio_station(id, name, stream_url, homepage_url) {
                Ok(true) => subsonic_ok(format, json!({})),
                Ok(false) => subsonic_error(format, 70, "Radio station not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "deleteinternetradiostation" => {
            if !user.is_admin {
                return subsonic_error(format, 50, "Admin privileges required");
            }
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.delete_radio_station(id) {
                Ok(true) => subsonic_ok(format, json!({})),
                Ok(false) => subsonic_error(format, 70, "Radio station not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getshares" => match state.db.list_shares(&user.id, user.is_admin) {
            Ok(shares) => {
                let base = resolve_public_base(state, headers);
                let mut list = Vec::with_capacity(shares.len());
                for sh in shares {
                    let songs = state.db.resolve_share_songs(&sh).unwrap_or_default();
                    list.push(share_to_json(&sh, &base, Some(songs)));
                }
                subsonic_ok(format, json!({ "shares": { "share": list } }))
            }
            Err(e) => subsonic_error(format, 0, e),
        },

        "createshare" => {
            let ids = params.get_all("id");
            if ids.is_empty() {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            }
            let description = params.get_non_empty("description");
            let expires_iso = match parse_expires_update(params) {
                Ok(ExpiresUpdate::Set(iso)) => Some(iso),
                Ok(ExpiresUpdate::Clear | ExpiresUpdate::Keep) => None,
                Err(msg) => return subsonic_error(format, 10, msg),
            };
            match state
                .db
                .create_share(&user.id, &ids, description, expires_iso)
            {
                Ok(sh) => {
                    let base = resolve_public_base(state, headers);
                    let songs = state.db.resolve_share_songs(&sh).unwrap_or_default();
                    subsonic_ok(
                        format,
                        json!({ "shares": { "share": [share_to_json(&sh, &base, Some(songs))] } }),
                    )
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "updateshare" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let description = params.get("description");
            let expires = match parse_expires_update(params) {
                Ok(exp) => exp,
                Err(msg) => return subsonic_error(format, 10, msg),
            };
            match state
                .db
                .update_share(&user.id, user.is_admin, id, description, expires)
            {
                Ok(UpdateShareOutcome::Updated) => subsonic_ok(format, json!({})),
                Ok(UpdateShareOutcome::NotFound) => subsonic_error(format, 70, "Share not found"),
                Ok(UpdateShareOutcome::Forbidden) => {
                    subsonic_error(format, 50, "Not authorized to update this share")
                }
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "deleteshare" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            match state.db.delete_share(&user.id, user.is_admin, id) {
                Ok(true) => subsonic_ok(format, json!({})),
                Ok(false) => subsonic_error(format, 70, "Share not found"),
                Err(e) => subsonic_error(format, 0, e),
            }
        }

        "getlyricsbysongid" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let Ok(Some(info)) = state.db.get_song_file_info(id) else {
                return subsonic_error(format, 70, "Song not found");
            };
            let root = state.config.music_library_path.clone();
            let result = tokio::task::spawn_blocking(move || read_lyrics_for_song(&root, &info))
                .await
                .ok()
                .flatten();

            let list = match result {
                Some((_, structured)) => vec![structured],
                None => Vec::new(),
            };
            subsonic_ok(format, json!({ "lyricsList": { "structuredLyrics": list } }))
        }

        "getlyrics" => {
            let artist = params.get_non_empty("artist");
            let title = params.get_non_empty("title");
            let Ok(maybe_info) = state.db.find_song_by_artist_title(artist, title) else {
                return subsonic_ok(format, json!({ "lyrics": {} }));
            };
            let Some(info) = maybe_info else {
                return subsonic_ok(
                    format,
                    json!({ "lyrics": { "artist": artist.unwrap_or(""), "title": title.unwrap_or("") } }),
                );
            };
            let root = state.config.music_library_path.clone();
            let artist_name = info.artist.clone();
            let title_name = info.title.clone();
            let result = tokio::task::spawn_blocking(move || read_lyrics_for_song(&root, &info))
                .await
                .ok()
                .flatten();
            let raw_text = result.map(|(raw, _)| raw).unwrap_or_default();
            subsonic_ok(
                format,
                json!({
                    "lyrics": {
                        "artist": artist_name,
                        "title": title_name,
                        "value": raw_text
                    }
                }),
            )
        }

        "stream" | "download" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            handle_stream_or_download(
                &state.db,
                &state.config.music_library_path,
                &state.config.ffmpeg_path,
                id,
                headers,
                params.get_non_empty("format"),
                params.get_u32("maxBitRate"),
                params.get_u32("timeOffset"),
                endpoint == "download",
                format,
            )
            .await
        }

        "getcoverart" => {
            let Some(id) = params.get_non_empty("id") else {
                return subsonic_error(format, 10, "Missing required parameter 'id'");
            };
            let size = params.get_u32("size");
            handle_get_cover_art(
                &state.db,
                &state.artist_art,
                &state.config.music_library_path,
                &state.config.data_dir,
                id,
                size,
                headers,
                &user.id,
                user.is_admin,
                format,
            )
            .await
        }

        _ => subsonic_error(format, 0, format!("Unsupported Subsonic endpoint: {endpoint}")),
    }
}

fn is_share_expired(share: &ShareRecord) -> bool {
    let Some(ref exp_str) = share.expires else {
        return false;
    };
    let Ok(dt) = DateTime::parse_from_rfc3339(exp_str) else {
        return false;
    };
    dt.with_timezone(&Utc) < Utc::now()
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub async fn public_share_page(
    State(state): State<SubsonicState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let Ok(Some(share)) = state.db.get_share(&id) else {
        return (StatusCode::NOT_FOUND, "Share link not found").into_response();
    };
    if is_share_expired(&share) {
        return (StatusCode::GONE, "Share link has expired").into_response();
    }
    let _ = state.db.increment_share_visit(&id);
    let songs = state.db.resolve_share_songs(&share).unwrap_or_default();

    let title = share
        .description
        .clone()
        .unwrap_or_else(|| "Shared Music".to_string());

    let mut rows = String::new();
    for s in &songs {
        let s_title = html_escape(&s.title);
        let s_artist = html_escape(s.artist.as_deref().unwrap_or("Unknown Artist"));
        let s_id = html_escape(&s.id);
        let sh_id = html_escape(&id);
        rows.push_str(&format!(
            r#"<li style="margin:12px 0;padding:12px;border:1px solid #27272a;border-radius:10px;background:#111114">
                <div style="font-weight:600;margin-bottom:6px">{s_title} <span style="color:#a1a1aa;font-weight:400">— {s_artist}</span></div>
                <audio controls preload="none" style="width:100%" src="/share/{sh_id}/stream/{s_id}"></audio>
            </li>"#
        ));
    }

    let html = format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{}</title>
</head>
<body style="margin:0;background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;padding:32px">
  <div style="max-width:720px;margin:0 auto">
    <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:#BCFF1F;color:#09090b;font-size:12px;font-weight:700;margin-bottom:12px">NavidromeReworked Share</div>
    <h1 style="margin:0 0 8px 0;font-size:24px">{}</h1>
    <p style="margin:0 0 24px 0;color:#a1a1aa;font-size:14px">Shared by {} · {} track(s)</p>
    <ul style="list-style:none;padding:0;margin:0">{rows}</ul>
  </div>
</body>
</html>"#,
        html_escape(&title),
        html_escape(&title),
        html_escape(&share.username),
        songs.len()
    );

    Html(html).into_response()
}

pub async fn public_share_stream(
    State(state): State<SubsonicState>,
    AxumPath((id, song_id)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Ok(Some(share)) = state.db.get_share(&id) else {
        return (StatusCode::NOT_FOUND, "Share link not found").into_response();
    };
    if is_share_expired(&share) {
        return (StatusCode::GONE, "Share link has expired").into_response();
    }
    let songs = state.db.resolve_share_songs(&share).unwrap_or_default();
    if !songs.iter().any(|s| s.id == song_id) {
        return (StatusCode::FORBIDDEN, "Song not part of this share").into_response();
    }
    let Ok(Some(info)) = state.db.get_song_file_info(&song_id) else {
        return (StatusCode::NOT_FOUND, "Song not found").into_response();
    };
    let Ok(abs_path) = safe_resolve_music_path(&state.config.music_library_path, &info.path) else {
        return (StatusCode::NOT_FOUND, "Invalid path").into_response();
    };
    let etag = format!("\"{}-{}\"", info.id, info.mtime_ms);
    serve_raw_audio_file(&abs_path, &info.content_type, &headers, None, &etag).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{bucket_letter, upsert_now_playing, MAX_NOW_PLAYING_ENTRIES, NOW_PLAYING_TTL_MS};
    use crate::subsonic::NowPlayingEntry;

    #[test]
    fn bucket_letter_respects_all_ignored_articles() {
        assert_eq!(bucket_letter("La Mer"), "M");
        assert_eq!(bucket_letter("Los Lobos"), "L");
        assert_eq!(bucket_letter("El Paso"), "P");
        assert_eq!(bucket_letter("Les Mis"), "M");
        assert_eq!(bucket_letter("Las Vegas"), "V");
        assert_eq!(bucket_letter("Le Freak"), "F");
        assert_eq!(bucket_letter("The Beatles"), "B");
        assert_eq!(bucket_letter("99 Luftballons"), "#");
    }

    #[test]
    fn now_playing_prunes_expired_and_caps_total_entries() {
        let mut map = HashMap::new();
        let now_ms = 2_000_000;
        // Insert an expired entry that should be pruned on next upsert
        map.insert(
            "stale::client".to_string(),
            NowPlayingEntry {
                song_id: "s-stale".to_string(),
                user_id: "stale".to_string(),
                username: "stale".to_string(),
                player_name: "client".to_string(),
                updated_at_ms: now_ms - NOW_PLAYING_TTL_MS - 1,
            },
        );

        for i in 0..(MAX_NOW_PLAYING_ENTRIES + 10) {
            upsert_now_playing(
                &mut map,
                NowPlayingEntry {
                    song_id: format!("song-{i}"),
                    user_id: format!("user-{i}"),
                    username: format!("user-{i}"),
                    player_name: "client".to_string(),
                    updated_at_ms: now_ms + i as u64,
                },
                now_ms + i as u64,
            );
        }

        assert!(!map.contains_key("stale::client"));
        assert_eq!(map.len(), MAX_NOW_PLAYING_ENTRIES);
        assert!(!map.contains_key("user-0::client"));
        assert!(map.contains_key(&format!("user-{}::client", MAX_NOW_PLAYING_ENTRIES + 9)));
    }

    #[tokio::test]
    async fn resolve_public_base_validates_forwarded_proto_and_host() {
        use axum::http::{header, HeaderMap, HeaderValue};
        use crate::{build_app, AppConfig};
        use crate::subsonic::SubsonicState;

        let temp_root = std::env::temp_dir().join(format!("nd-task8-rpb-{}", uuid::Uuid::new_v4()));
        let data_dir = temp_root.join("data");
        let music_dir = temp_root.join("music");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&music_dir).unwrap();

        let cfg = AppConfig::for_test(data_dir.clone(), music_dir).unwrap();
        let (_app, app_state) = build_app(cfg).unwrap();
        let artist_art = std::sync::Arc::new(crate::artist_art::ArtistArtService::new(
            data_dir,
            app_state.config.ytdlp_path.clone(),
            false,
        ));
        let state = SubsonicState::new(
            app_state.db,
            app_state.auth,
            app_state.scanner,
            app_state.event_bus,
            app_state.config,
            artist_art,
        );

        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-proto", HeaderValue::from_static("javascript"));
        headers.insert("x-forwarded-host", HeaderValue::from_static("evil.com/path@x"));
        headers.insert(header::HOST, HeaderValue::from_static("safe.example.com:8080"));
        assert_eq!(super::resolve_public_base(&state, &headers), "http://safe.example.com:8080");

        let mut bad_both = HeaderMap::new();
        bad_both.insert("x-forwarded-proto", HeaderValue::from_static("HTTPS"));
        bad_both.insert("x-forwarded-host", HeaderValue::from_static("bad host"));
        bad_both.insert(header::HOST, HeaderValue::from_static("also?bad#host"));
        assert_eq!(super::resolve_public_base(&state, &bad_both), "https://localhost:3000");

        let mut valid_xfh = HeaderMap::new();
        valid_xfh.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        valid_xfh.insert("x-forwarded-host", HeaderValue::from_static("music.example.com"));
        valid_xfh.insert(header::HOST, HeaderValue::from_static("internal:3000"));
        assert_eq!(super::resolve_public_base(&state, &valid_xfh), "https://music.example.com");

        let _ = std::fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn parse_expires_update_rejects_malformed_values() {
        use crate::db::ExpiresUpdate;
        use crate::subsonic::SubsonicParams;

        let p_empty = SubsonicParams::from_request(None, b"", None);
        assert_eq!(super::parse_expires_update(&p_empty), Ok(ExpiresUpdate::Keep));

        let p_bad = SubsonicParams::from_request(Some("expires=abc"), b"", None);
        assert!(super::parse_expires_update(&p_bad).is_err());

        let p_neg = SubsonicParams::from_request(Some("expires=-1"), b"", None);
        assert!(super::parse_expires_update(&p_neg).is_err());

        let p_zero = SubsonicParams::from_request(Some("expires=0"), b"", None);
        assert_eq!(super::parse_expires_update(&p_zero), Ok(ExpiresUpdate::Clear));
    }
}
