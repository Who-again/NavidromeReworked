use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use chrono::{DateTime, Utc};
use md5::{Digest, Md5};
use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, watch, Semaphore};
use url::form_urlencoded;

use crate::auth::{decrypt_secret, encrypt_secret, AuthenticatedUser};
use crate::db::{now_iso, Database, UserScrobblerRow};
use crate::plugins::{EventBus, ServerEvent};

const MAX_CONCURRENT_SCROBBLES: usize = 8;
const MAX_SECRET_LEN: usize = 512;
const MAX_TEST_BODY_BYTES: usize = 8 * 1024;
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);

const LISTENBRAINZ_VALIDATE_URL: &str = "https://api.listenbrainz.org/1/validate-token";
const LISTENBRAINZ_SUBMIT_URL: &str = "https://api.listenbrainz.org/1/submit-listens";
const LASTFM_API_URL: &str = "https://ws.audioscrobbler.com/2.0/";

#[derive(Clone)]
pub struct ScrobblerState {
    pub db: Database,
    pub secret_key: [u8; 32],
}

#[derive(Clone)]
struct ScrobblerRouterState {
    db: Database,
    secret_key: [u8; 32],
    http: reqwest::Client,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScrobblerConfigResponse {
    pub listenbrainz_enabled: bool,
    pub has_listenbrainz_token: bool,
    pub lastfm_enabled: bool,
    pub has_lastfm_api_key: bool,
    pub has_lastfm_api_secret: bool,
    pub has_lastfm_session_key: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateScrobblerConfigBody {
    pub listenbrainz_enabled: Option<bool>,
    pub listenbrainz_token: Option<String>,
    pub lastfm_enabled: Option<bool>,
    pub lastfm_api_key: Option<String>,
    pub lastfm_api_secret: Option<String>,
    pub lastfm_session_key: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestScrobblerBody {
    listenbrainz_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestScrobblerResponse {
    ok: bool,
    valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ListenBrainzValidateResponse {
    #[serde(default)]
    valid: bool,
    user_name: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LastFmScrobbleResponse {
    error: Option<i64>,
    message: Option<String>,
}

struct ScrobbleTrack {
    title: String,
    artist: String,
    album: String,
    duration: u32,
    listened_at: i64,
}

fn build_http_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HTTP_TIMEOUT)
        .build()
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn has_non_empty(opt: Option<&str>) -> bool {
    opt.is_some_and(|s| !s.trim().is_empty())
}

fn redact_scrobbler_config(row: Option<&UserScrobblerRow>) -> ScrobblerConfigResponse {
    match row {
        Some(r) => ScrobblerConfigResponse {
            listenbrainz_enabled: r.listenbrainz_enabled,
            has_listenbrainz_token: has_non_empty(r.listenbrainz_token_enc.as_deref()),
            lastfm_enabled: r.lastfm_enabled,
            has_lastfm_api_key: has_non_empty(r.lastfm_api_key_enc.as_deref()),
            has_lastfm_api_secret: has_non_empty(r.lastfm_api_secret_enc.as_deref()),
            has_lastfm_session_key: has_non_empty(r.lastfm_session_key_enc.as_deref()),
        },
        None => ScrobblerConfigResponse {
            listenbrainz_enabled: false,
            has_listenbrainz_token: false,
            lastfm_enabled: false,
            has_lastfm_api_key: false,
            has_lastfm_api_secret: false,
            has_lastfm_session_key: false,
        },
    }
}

fn validate_secret_input(value: &str, field_name: &str) -> Result<(), String> {
    if value.len() > MAX_SECRET_LEN {
        return Err(format!(
            "{field_name} exceeds maximum length of {MAX_SECRET_LEN} characters"
        ));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{field_name} contains invalid control characters"));
    }
    Ok(())
}

fn update_secret_field(
    secret_key: &[u8; 32],
    existing: Option<String>,
    incoming: Option<&str>,
    field_name: &str,
) -> Result<Option<String>, String> {
    let Some(raw) = incoming else {
        return Ok(existing);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    validate_secret_input(trimmed, field_name)?;
    encrypt_secret(secret_key, trimmed).map(Some)
}

fn apply_scrobbler_config_update(
    existing: Option<UserScrobblerRow>,
    user_id: &str,
    secret_key: &[u8; 32],
    body: &UpdateScrobblerConfigBody,
) -> Result<UserScrobblerRow, String> {
    let (
        prev_lb_enabled,
        prev_lb_token,
        prev_lfm_enabled,
        prev_lfm_api_key,
        prev_lfm_api_secret,
        prev_lfm_session_key,
    ) = match existing {
        Some(row) => (
            row.listenbrainz_enabled,
            row.listenbrainz_token_enc,
            row.lastfm_enabled,
            row.lastfm_api_key_enc,
            row.lastfm_api_secret_enc,
            row.lastfm_session_key_enc,
        ),
        None => (false, None, false, None, None, None),
    };

    Ok(UserScrobblerRow {
        user_id: user_id.to_string(),
        listenbrainz_enabled: body.listenbrainz_enabled.unwrap_or(prev_lb_enabled),
        listenbrainz_token_enc: update_secret_field(
            secret_key,
            prev_lb_token,
            body.listenbrainz_token.as_deref(),
            "listenbrainzToken",
        )?,
        lastfm_enabled: body.lastfm_enabled.unwrap_or(prev_lfm_enabled),
        lastfm_api_key_enc: update_secret_field(
            secret_key,
            prev_lfm_api_key,
            body.lastfm_api_key.as_deref(),
            "lastfmApiKey",
        )?,
        lastfm_api_secret_enc: update_secret_field(
            secret_key,
            prev_lfm_api_secret,
            body.lastfm_api_secret.as_deref(),
            "lastfmApiSecret",
        )?,
        lastfm_session_key_enc: update_secret_field(
            secret_key,
            prev_lfm_session_key,
            body.lastfm_session_key.as_deref(),
            "lastfmSessionKey",
        )?,
        updated_at: now_iso(),
    })
}

pub fn scrobbler_router(state: ScrobblerState) -> Router {
    let http = build_http_client().expect("failed to build scrobbler reqwest client");
    let router_state = ScrobblerRouterState {
        db: state.db,
        secret_key: state.secret_key,
        http,
    };
    Router::new()
        .route("/config", get(get_config_handler).put(update_config_handler))
        .route("/test", post(test_config_handler))
        .with_state(router_state)
}

async fn get_config_handler(
    State(state): State<ScrobblerRouterState>,
    Extension(authed): Extension<AuthenticatedUser>,
) -> Response {
    if authed.id.starts_with("remote:") {
        return Json(redact_scrobbler_config(None)).into_response();
    }

    match state.db.get_user_scrobbler_row(&authed.id) {
        Ok(row) => Json(redact_scrobbler_config(row.as_ref())).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn update_config_handler(
    State(state): State<ScrobblerRouterState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<UpdateScrobblerConfigBody>,
) -> Response {
    if authed.id.starts_with("remote:") {
        return api_error(
            StatusCode::BAD_REQUEST,
            "Remote accounts cannot configure scrobblers on this server",
        );
    }

    let existing = match state.db.get_user_scrobbler_row(&authed.id) {
        Ok(row) => row,
        Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };

    let next_row =
        match apply_scrobbler_config_update(existing, &authed.id, &state.secret_key, &body) {
            Ok(row) => row,
            Err(err) => return api_error(StatusCode::BAD_REQUEST, err),
        };

    if let Err(err) = state.db.upsert_user_scrobbler_row(&next_row) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, err);
    }

    Json(redact_scrobbler_config(Some(&next_row))).into_response()
}

async fn test_config_handler(
    State(state): State<ScrobblerRouterState>,
    Extension(authed): Extension<AuthenticatedUser>,
    body_bytes: Bytes,
) -> Response {
    if body_bytes.len() > MAX_TEST_BODY_BYTES {
        return api_error(StatusCode::BAD_REQUEST, "Request body too large");
    }

    let body: TestScrobblerBody = if body_bytes.iter().all(u8::is_ascii_whitespace) {
        TestScrobblerBody::default()
    } else {
        match serde_json::from_slice(&body_bytes) {
            Ok(parsed) => parsed,
            Err(_) => return api_error(StatusCode::BAD_REQUEST, "Invalid JSON payload"),
        }
    };

    let token = if let Some(raw) = body
        .listenbrainz_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Err(err) = validate_secret_input(raw, "listenbrainzToken") {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some(err),
            })
            .into_response();
        }
        raw.to_string()
    } else {
        if authed.id.starts_with("remote:") {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some("ListenBrainz token is not configured".to_string()),
            })
            .into_response();
        }
        let row = match state.db.get_user_scrobbler_row(&authed.id) {
            Ok(row) => row,
            Err(err) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        };
        let Some(enc) = row
            .and_then(|r| r.listenbrainz_token_enc)
            .filter(|s| !s.trim().is_empty())
        else {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some("ListenBrainz token is not configured".to_string()),
            })
            .into_response();
        };
        match decrypt_secret(&state.secret_key, &enc) {
            Ok(dec) if !dec.trim().is_empty() => dec.trim().to_string(),
            _ => {
                return Json(TestScrobblerResponse {
                    ok: false,
                    valid: false,
                    username: None,
                    error: Some("Failed to decrypt stored ListenBrainz token".to_string()),
                })
                .into_response();
            }
        }
    };

    let auth_header = match HeaderValue::from_str(&format!("Token {token}")) {
        Ok(val) => val,
        Err(_) => {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some("Invalid ListenBrainz token characters".to_string()),
            })
            .into_response();
        }
    };

    let response = match state
        .http
        .get(LISTENBRAINZ_VALIDATE_URL)
        .header(AUTHORIZATION, auth_header)
        .send()
        .await
    {
        Ok(res) => res,
        Err(err) => {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some(format!("Failed to reach ListenBrainz: {err}")),
            })
            .into_response();
        }
    };

    let status = response.status();
    if !status.is_success() {
        return Json(TestScrobblerResponse {
            ok: false,
            valid: false,
            username: None,
            error: Some(format!("ListenBrainz returned HTTP {}", status.as_u16())),
        })
        .into_response();
    }

    let parsed = match response.json::<ListenBrainzValidateResponse>().await {
        Ok(data) => data,
        Err(_) => {
            return Json(TestScrobblerResponse {
                ok: false,
                valid: false,
                username: None,
                error: Some("Invalid response from ListenBrainz".to_string()),
            })
            .into_response();
        }
    };

    let username = parsed
        .user_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let error = if parsed.valid {
        None
    } else {
        parsed
            .message
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| Some("Invalid ListenBrainz token".to_string()))
    };

    Json(TestScrobblerResponse {
        ok: true,
        valid: parsed.valid,
        username,
        error,
    })
    .into_response()
}

fn parse_listened_at(timestamp: &str) -> i64 {
    DateTime::parse_from_rfc3339(timestamp.trim())
        .map(|dt| dt.timestamp())
        .ok()
        .filter(|&ts| ts > 0)
        .unwrap_or_else(|| Utc::now().timestamp().max(0))
}

fn build_listenbrainz_payload(track: &ScrobbleTrack) -> serde_json::Value {
    let mut additional_info = serde_json::Map::new();
    additional_info.insert(
        "media_player".to_string(),
        serde_json::Value::String("NavidromeReworked".to_string()),
    );
    if track.duration > 0 {
        additional_info.insert("duration".to_string(), json!(track.duration));
    }

    let mut track_metadata = serde_json::Map::new();
    track_metadata.insert(
        "artist_name".to_string(),
        serde_json::Value::String(track.artist.trim().to_string()),
    );
    track_metadata.insert(
        "track_name".to_string(),
        serde_json::Value::String(track.title.trim().to_string()),
    );
    let trimmed_album = track.album.trim();
    if !trimmed_album.is_empty() {
        track_metadata.insert(
            "release_name".to_string(),
            serde_json::Value::String(trimmed_album.to_string()),
        );
    }
    track_metadata.insert(
        "additional_info".to_string(),
        serde_json::Value::Object(additional_info),
    );

    json!({
        "listen_type": "single",
        "payload": [
            {
                "listened_at": track.listened_at,
                "track_metadata": track_metadata
            }
        ]
    })
}

fn compute_lastfm_api_sig(params: &BTreeMap<&str, String>, api_secret: &str) -> String {
    let mut hasher = Md5::new();
    for (key, value) in params {
        if *key == "format" || *key == "callback" || *key == "api_sig" {
            continue;
        }
        hasher.update(key.as_bytes());
        hasher.update(value.as_bytes());
    }
    hasher.update(api_secret.as_bytes());
    hex::encode(hasher.finalize())
}

fn encode_lastfm_form_body(params: &BTreeMap<&str, String>, api_sig: &str) -> String {
    let mut serializer = form_urlencoded::Serializer::new(String::new());
    for (key, value) in params {
        if *key == "format" || *key == "callback" || *key == "api_sig" {
            continue;
        }
        serializer.append_pair(key, value);
    }
    serializer.append_pair("api_sig", api_sig);
    serializer.append_pair("format", "json");
    serializer.finish()
}

async fn submit_listenbrainz(
    http: &reqwest::Client,
    token: &str,
    track: &ScrobbleTrack,
) -> Result<(), String> {
    let auth_header = HeaderValue::from_str(&format!("Token {token}"))
        .map_err(|_| "invalid ListenBrainz authorization header".to_string())?;
    let payload = build_listenbrainz_payload(track);

    let res = http
        .post(LISTENBRAINZ_SUBMIT_URL)
        .header(AUTHORIZATION, auth_header)
        .json(&payload)
        .send()
        .await
        .map_err(|err| format!("ListenBrainz request failed: {err}"))?;

    if !res.status().is_success() {
        return Err(format!(
            "ListenBrainz submit returned HTTP {}",
            res.status().as_u16()
        ));
    }
    Ok(())
}

async fn submit_lastfm(
    http: &reqwest::Client,
    api_key: &str,
    api_secret: &str,
    session_key: &str,
    track: &ScrobbleTrack,
) -> Result<(), String> {
    let mut params = BTreeMap::new();
    params.insert("api_key", api_key.to_string());
    params.insert("artist", track.artist.clone());
    params.insert("method", "track.scrobble".to_string());
    params.insert("sk", session_key.to_string());
    params.insert("timestamp", track.listened_at.to_string());
    params.insert("track", track.title.clone());
    let trimmed_album = track.album.trim();
    if !trimmed_album.is_empty() {
        params.insert("album", trimmed_album.to_string());
    }
    if track.duration > 0 {
        params.insert("duration", track.duration.to_string());
    }

    let api_sig = compute_lastfm_api_sig(&params, api_secret);
    let body = encode_lastfm_form_body(&params, &api_sig);

    let res = http
        .post(LASTFM_API_URL)
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|err| format!("Last.fm request failed: {err}"))?;

    let status = res.status();
    if !status.is_success() {
        return Err(format!("Last.fm submit returned HTTP {}", status.as_u16()));
    }

    if let Ok(parsed) = res.json::<LastFmScrobbleResponse>().await {
        if let Some(code) = parsed.error {
            let msg = parsed
                .message
                .unwrap_or_else(|| "Unknown error".to_string());
            return Err(format!("Last.fm API error {code}: {msg}"));
        }
    }
    Ok(())
}

async fn dispatch_scrobble(
    http: reqwest::Client,
    secret_key: [u8; 32],
    row: UserScrobblerRow,
    track: ScrobbleTrack,
) {
    let lb_token = if row.listenbrainz_enabled {
        row.listenbrainz_token_enc.as_deref().and_then(|enc| {
            match decrypt_secret(&secret_key, enc) {
                Ok(dec) => {
                    let trimmed = dec.trim().to_string();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed)
                    }
                }
                Err(_) => {
                    eprintln!("[scrobbler] failed to decrypt ListenBrainz token");
                    None
                }
            }
        })
    } else {
        None
    };

    let lfm_creds = if row.lastfm_enabled {
        match (
            row.lastfm_api_key_enc.as_deref(),
            row.lastfm_api_secret_enc.as_deref(),
            row.lastfm_session_key_enc.as_deref(),
        ) {
            (Some(k_enc), Some(s_enc), Some(sk_enc)) => {
                match (
                    decrypt_secret(&secret_key, k_enc),
                    decrypt_secret(&secret_key, s_enc),
                    decrypt_secret(&secret_key, sk_enc),
                ) {
                    (Ok(k), Ok(s), Ok(sk)) => {
                        let k = k.trim().to_string();
                        let s = s.trim().to_string();
                        let sk = sk.trim().to_string();
                        if k.is_empty() || s.is_empty() || sk.is_empty() {
                            None
                        } else {
                            Some((k, s, sk))
                        }
                    }
                    _ => {
                        eprintln!("[scrobbler] failed to decrypt Last.fm credentials");
                        None
                    }
                }
            }
            _ => None,
        }
    } else {
        None
    };

    let lb_fut = async {
        if let Some(ref token) = lb_token {
            if let Err(err) = submit_listenbrainz(&http, token, &track).await {
                eprintln!("[scrobbler] {err}");
            }
        }
    };

    let lfm_fut = async {
        if let Some((ref api_key, ref api_secret, ref session_key)) = lfm_creds {
            if let Err(err) = submit_lastfm(&http, api_key, api_secret, session_key, &track).await {
                eprintln!("[scrobbler] {err}");
            }
        }
    };

    tokio::join!(lb_fut, lfm_fut);
}

async fn wait_for_shutdown(rx: &mut watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            return;
        }
    }
}

pub fn spawn_scrobbler_listener(
    db: Database,
    secret_key: [u8; 32],
    event_bus: EventBus,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let http = match build_http_client() {
        Ok(client) => client,
        Err(err) => {
            eprintln!("[scrobbler] failed to build HTTP client: {err}");
            return;
        }
    };

    let mut rx = event_bus.subscribe();
    let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_SCROBBLES));

    tokio::spawn(async move {
        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            let recv_res = tokio::select! {
                biased;
                () = wait_for_shutdown(&mut shutdown_rx) => break,
                ev = rx.recv() => ev,
            };

            match recv_res {
                Ok(ServerEvent::TrackScrobbled {
                    user_id,
                    title,
                    artist,
                    album,
                    duration,
                    timestamp,
                    ..
                }) => {
                    let trimmed_title = title.trim().to_string();
                    let trimmed_artist = artist.trim().to_string();
                    if trimmed_title.is_empty() || trimmed_artist.is_empty() {
                        continue;
                    }
                    let row = match db.get_user_scrobbler_row(&user_id) {
                        Ok(Some(r)) => r,
                        Ok(None) => continue,
                        Err(err) => {
                            eprintln!("[scrobbler] db lookup failed: {err}");
                            continue;
                        }
                    };
                    if !row.listenbrainz_enabled && !row.lastfm_enabled {
                        continue;
                    }
                    let Ok(permit) = semaphore.clone().try_acquire_owned() else {
                        eprintln!("[scrobbler] dropping scrobble delivery (concurrency limit reached)");
                        continue;
                    };

                    let track = ScrobbleTrack {
                        title: trimmed_title,
                        artist: trimmed_artist,
                        album,
                        duration,
                        listened_at: parse_listened_at(&timestamp),
                    };
                    let http_clone = http.clone();
                    let mut task_shutdown = shutdown_rx.clone();
                    tokio::spawn(async move {
                        let _permit = permit;
                        tokio::select! {
                            biased;
                            () = wait_for_shutdown(&mut task_shutdown) => {}
                            () = dispatch_scrobble(http_clone, secret_key, row, track) => {}
                        }
                    });
                }
                Ok(_) => {}
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lastfm_api_sig_sorts_params_excludes_meta_fields_and_matches_md5() {
        let mut params = BTreeMap::new();
        params.insert("track", "Back In Black".to_string());
        params.insert("timestamp", "1700000000".to_string());
        params.insert("sk", "s1".to_string());
        params.insert("method", "track.scrobble".to_string());
        params.insert("artist", "AC/DC".to_string());
        params.insert("api_key", "k1".to_string());
        params.insert("format", "json".to_string());
        params.insert("callback", "cb".to_string());
        params.insert("api_sig", "ignored".to_string());

        let sig = compute_lastfm_api_sig(&params, "s3cr3t");
        assert_eq!(sig, "6ae424ed7cd092476f34bf207bdb5706");

        let form_body = encode_lastfm_form_body(&params, &sig);
        assert!(form_body.contains("api_sig=6ae424ed7cd092476f34bf207bdb5706"));
        assert!(form_body.contains("format=json"));
        assert!(!form_body.contains("callback="));
        assert!(form_body.contains("track=Back+In+Black"));
        assert!(form_body.contains("artist=AC%2FDC"));
    }

    #[test]
    fn config_redaction_never_exposes_secrets_and_reports_presence_flags() {
        let tmp =
            std::env::temp_dir().join(format!("nd-scrobbler-redact-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let user = db.create_user("listener", "pw-enc", None, false).unwrap();
        let key = [0x5au8; 32];

        let empty_cfg = redact_scrobbler_config(db.get_user_scrobbler_row(&user.id).unwrap().as_ref());
        assert_eq!(
            empty_cfg,
            ScrobblerConfigResponse {
                listenbrainz_enabled: false,
                has_listenbrainz_token: false,
                lastfm_enabled: false,
                has_lastfm_api_key: false,
                has_lastfm_api_secret: false,
                has_lastfm_session_key: false,
            }
        );

        let lb_enc = encrypt_secret(&key, "super-secret-lb-token").unwrap();
        let lfm_key_enc = encrypt_secret(&key, "lfm-api-key-val").unwrap();
        let lfm_secret_enc = encrypt_secret(&key, "lfm-api-secret-val").unwrap();

        let row = UserScrobblerRow {
            user_id: user.id.clone(),
            listenbrainz_enabled: true,
            listenbrainz_token_enc: Some(lb_enc.clone()),
            lastfm_enabled: false,
            lastfm_api_key_enc: Some(lfm_key_enc.clone()),
            lastfm_api_secret_enc: Some(lfm_secret_enc.clone()),
            lastfm_session_key_enc: None,
            updated_at: now_iso(),
        };
        db.upsert_user_scrobbler_row(&row).unwrap();

        let loaded = db.get_user_scrobbler_row(&user.id).unwrap();
        let redacted = redact_scrobbler_config(loaded.as_ref());
        assert!(redacted.listenbrainz_enabled);
        assert!(redacted.has_listenbrainz_token);
        assert!(!redacted.lastfm_enabled);
        assert!(redacted.has_lastfm_api_key);
        assert!(redacted.has_lastfm_api_secret);
        assert!(!redacted.has_lastfm_session_key);

        let json_str = serde_json::to_string(&redacted).unwrap();
        assert!(json_str.contains("\"listenbrainzEnabled\":true"));
        assert!(json_str.contains("\"hasListenbrainzToken\":true"));
        assert!(json_str.contains("\"hasLastfmSessionKey\":false"));
        for leaked in [
            "super-secret-lb-token",
            "lfm-api-key-val",
            "lfm-api-secret-val",
            lb_enc.as_str(),
            lfm_key_enc.as_str(),
            lfm_secret_enc.as_str(),
            "v1:",
        ] {
            assert!(!json_str.contains(leaked), "redacted config leaked {leaked}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn config_update_preserves_omitted_and_clears_empty_secrets() {
        let key = [0x33u8; 32];
        let initial = apply_scrobbler_config_update(
            None,
            "u-1",
            &key,
            &UpdateScrobblerConfigBody {
                listenbrainz_enabled: Some(true),
                listenbrainz_token: Some("tok-abc".to_string()),
                lastfm_enabled: Some(true),
                lastfm_api_key: Some("k-1".to_string()),
                lastfm_api_secret: Some("sec-1".to_string()),
                lastfm_session_key: Some("sk-1".to_string()),
            },
        )
        .unwrap();

        assert!(initial
            .listenbrainz_token_enc
            .as_deref()
            .is_some_and(|s| s.starts_with("v1:")));
        assert_eq!(
            decrypt_secret(&key, initial.listenbrainz_token_enc.as_deref().unwrap()).unwrap(),
            "tok-abc"
        );

        let preserved = apply_scrobbler_config_update(
            Some(initial),
            "u-1",
            &key,
            &UpdateScrobblerConfigBody {
                listenbrainz_enabled: Some(false),
                listenbrainz_token: None,
                lastfm_enabled: None,
                lastfm_api_key: None,
                lastfm_api_secret: Some("   ".to_string()),
                lastfm_session_key: Some(String::new()),
            },
        )
        .unwrap();

        assert!(!preserved.listenbrainz_enabled);
        assert!(preserved.lastfm_enabled);
        assert_eq!(
            decrypt_secret(&key, preserved.listenbrainz_token_enc.as_deref().unwrap()).unwrap(),
            "tok-abc"
        );
        assert_eq!(
            decrypt_secret(&key, preserved.lastfm_api_key_enc.as_deref().unwrap()).unwrap(),
            "k-1"
        );
        assert!(preserved.lastfm_api_secret_enc.is_none());
        assert!(preserved.lastfm_session_key_enc.is_none());
    }

    #[test]
    fn listenbrainz_payload_handles_optional_fields() {
        let minimal = build_listenbrainz_payload(&ScrobbleTrack {
            title: "Track".to_string(),
            artist: "Artist".to_string(),
            album: "  ".to_string(),
            duration: 0,
            listened_at: 1_700_000_000,
        });
        let meta_min = &minimal["payload"][0]["track_metadata"];
        assert_eq!(minimal["listen_type"], "single");
        assert_eq!(minimal["payload"][0]["listened_at"], 1_700_000_000);
        assert_eq!(meta_min["artist_name"], "Artist");
        assert_eq!(meta_min["track_name"], "Track");
        assert!(meta_min.get("release_name").is_none());
        assert!(meta_min["additional_info"].get("duration").is_none());

        let full = build_listenbrainz_payload(&ScrobbleTrack {
            title: "Track".to_string(),
            artist: "Artist".to_string(),
            album: "Album".to_string(),
            duration: 215,
            listened_at: 1_700_000_123,
        });
        let meta_full = &full["payload"][0]["track_metadata"];
        assert_eq!(meta_full["release_name"], "Album");
        assert_eq!(meta_full["additional_info"]["duration"], 215);
    }

    #[test]
    fn parse_listened_at_handles_rfc3339_and_invalid_values() {
        assert_eq!(parse_listened_at("2023-11-14T22:13:20Z"), 1_700_000_000);
        let fallback = parse_listened_at("not-a-timestamp");
        assert!(fallback > 1_700_000_000);
    }
}
