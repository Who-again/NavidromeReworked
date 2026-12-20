use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use futures_util::stream::{self, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, watch, RwLock};

use crate::auth::AuthenticatedUser;

const STALE_DEVICE_TTL_MS: u64 = 90_000;
const EVENT_BUFFER_CAPACITY: usize = 256;
const MAX_DEVICE_ID_LEN: usize = 80;
const MAX_DEVICE_NAME_CHARS: usize = 80;
const MAX_DEVICE_NAME_BYTES: usize = 320;
const MAX_TRACK_ID_LEN: usize = 128;
const MAX_METADATA_CHARS: usize = 256;
const MAX_COVER_ART_CHARS: usize = 512;
const MAX_QUEUE_IDS: usize = 200;
const MAX_QUEUE_SCAN: usize = 1_000;
const MAX_DEVICES_PER_USER: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectDevice {
    #[serde(skip)]
    pub owner_user_id: String,
    pub device_id: String,
    pub name: String,
    pub is_playing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_track_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_track_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_track_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_track_cover_art: Option<String>,
    pub current_time: f64,
    pub duration: f64,
    pub volume: f64,
    pub queue_ids: Vec<String>,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectCommandKind {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek,
    Volume,
    Transfer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectCommandPayload {
    pub target_device_id: String,
    pub command: ConnectCommandKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
pub enum ConnectEvent {
    Devices {
        owner_user_id: String,
        devices: Vec<ConnectDevice>,
    },
    State {
        owner_user_id: String,
        device: Box<ConnectDevice>,
    },
    Command {
        owner_user_id: String,
        payload: ConnectCommandPayload,
    },
}

#[derive(Clone)]
pub struct ConnectHub {
    devices: Arc<RwLock<HashMap<String, ConnectDevice>>>,
    events_tx: broadcast::Sender<ConnectEvent>,
}

#[derive(Clone)]
pub struct ConnectState {
    pub hub: ConnectHub,
    pub shutdown_tx: Arc<watch::Sender<bool>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterRequest {
    device_id: String,
    name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StateRequest {
    device_id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    is_playing: bool,
    #[serde(default)]
    current_track_id: Option<String>,
    #[serde(default)]
    current_track_title: Option<String>,
    #[serde(default)]
    current_track_artist: Option<String>,
    #[serde(default)]
    current_track_cover_art: Option<String>,
    #[serde(default)]
    current_time: f64,
    #[serde(default)]
    duration: f64,
    #[serde(default)]
    volume: Option<f64>,
    #[serde(default)]
    queue_ids: Vec<String>,
}

#[derive(Debug, Clone)]
struct StateUpdate {
    device_id: String,
    name: Option<String>,
    is_playing: bool,
    current_track_id: Option<String>,
    current_track_title: Option<String>,
    current_track_artist: Option<String>,
    current_track_cover_art: Option<String>,
    current_time: f64,
    duration: f64,
    volume: Option<f64>,
    queue_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandRequest {
    target_device_id: String,
    command: ConnectCommandKind,
    #[serde(default)]
    value: Option<f64>,
    #[serde(default)]
    track_id: Option<String>,
    #[serde(default)]
    queue_ids: Option<Vec<String>>,
}

impl Default for ConnectHub {
    fn default() -> Self {
        Self::new()
    }
}

impl ConnectHub {
    pub fn new() -> Self {
        let (events_tx, _) = broadcast::channel(EVENT_BUFFER_CAPACITY);
        Self {
            devices: Arc::new(RwLock::new(HashMap::new())),
            events_tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ConnectEvent> {
        self.events_tx.subscribe()
    }

    pub async fn list_devices(&self, owner_user_id: &str) -> Vec<ConnectDevice> {
        let now = now_ms();
        let mut map = self.devices.write().await;
        prune_stale(&mut map, now);
        collect_user_devices(&map, owner_user_id)
    }

    async fn register_device(
        &self,
        owner_user_id: &str,
        device_id: String,
        name: String,
    ) -> Result<(ConnectDevice, Vec<ConnectDevice>), (StatusCode, &'static str)> {
        let now = now_ms();
        let key = device_key(owner_user_id, &device_id);
        let (device, devices) = {
            let mut map = self.devices.write().await;
            prune_stale(&mut map, now);

            if !map.contains_key(&key)
                && count_user_devices(&map, owner_user_id) >= MAX_DEVICES_PER_USER
            {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many registered devices for this user",
                ));
            }

            let device = if let Some(existing) = map.get_mut(&key) {
                existing.name = name;
                existing.last_seen_ms = now;
                existing.clone()
            } else {
                let created = ConnectDevice {
                    owner_user_id: owner_user_id.to_string(),
                    device_id,
                    name,
                    is_playing: false,
                    current_track_id: None,
                    current_track_title: None,
                    current_track_artist: None,
                    current_track_cover_art: None,
                    current_time: 0.0,
                    duration: 0.0,
                    volume: 1.0,
                    queue_ids: Vec::new(),
                    last_seen_ms: now,
                };
                map.insert(key, created.clone());
                created
            };

            let devices = collect_user_devices(&map, owner_user_id);
            (device, devices)
        };

        let _ = self.events_tx.send(ConnectEvent::Devices {
            owner_user_id: owner_user_id.to_string(),
            devices: devices.clone(),
        });
        Ok((device, devices))
    }

    async fn update_state(
        &self,
        owner_user_id: &str,
        update: StateUpdate,
    ) -> Result<ConnectDevice, (StatusCode, &'static str)> {
        let now = now_ms();
        let key = device_key(owner_user_id, &update.device_id);

        let (device, devices_snapshot) = {
            let mut map = self.devices.write().await;
            prune_stale(&mut map, now);

            let is_new = !map.contains_key(&key);
            if is_new && count_user_devices(&map, owner_user_id) >= MAX_DEVICES_PER_USER {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many registered devices for this user",
                ));
            }

            let mut name_changed = false;
            let device = if let Some(existing) = map.get_mut(&key) {
                if let Some(new_name) = update.name.filter(|n| existing.name != *n) {
                    existing.name = new_name;
                    name_changed = true;
                }
                existing.is_playing = update.is_playing;
                existing.current_track_id = update.current_track_id;
                existing.current_track_title = update.current_track_title;
                existing.current_track_artist = update.current_track_artist;
                existing.current_track_cover_art = update.current_track_cover_art;
                existing.current_time = update.current_time;
                existing.duration = update.duration;
                if let Some(volume) = update.volume {
                    existing.volume = volume;
                }
                existing.queue_ids = update.queue_ids;
                existing.last_seen_ms = now;
                existing.clone()
            } else {
                let fallback_name = update.name.unwrap_or_else(|| update.device_id.clone());
                let created = ConnectDevice {
                    owner_user_id: owner_user_id.to_string(),
                    device_id: update.device_id,
                    name: fallback_name,
                    is_playing: update.is_playing,
                    current_track_id: update.current_track_id,
                    current_track_title: update.current_track_title,
                    current_track_artist: update.current_track_artist,
                    current_track_cover_art: update.current_track_cover_art,
                    current_time: update.current_time,
                    duration: update.duration,
                    volume: update.volume.unwrap_or(1.0),
                    queue_ids: update.queue_ids,
                    last_seen_ms: now,
                };
                map.insert(key, created.clone());
                created
            };

            let devices_snapshot = if is_new || name_changed {
                Some(collect_user_devices(&map, owner_user_id))
            } else {
                None
            };
            (device, devices_snapshot)
        };

        if let Some(devices) = devices_snapshot {
            let _ = self.events_tx.send(ConnectEvent::Devices {
                owner_user_id: owner_user_id.to_string(),
                devices,
            });
        }
        let _ = self.events_tx.send(ConnectEvent::State {
            owner_user_id: owner_user_id.to_string(),
            device: Box::new(device.clone()),
        });
        Ok(device)
    }

    async fn send_command(
        &self,
        owner_user_id: &str,
        payload: ConnectCommandPayload,
    ) -> Result<(), (StatusCode, &'static str)> {
        let now = now_ms();
        let target_key = device_key(owner_user_id, &payload.target_device_id);
        {
            let mut map = self.devices.write().await;
            prune_stale(&mut map, now);
            if !map.contains_key(&target_key) {
                return Err((StatusCode::NOT_FOUND, "Target device not found"));
            }
        }

        let _ = self.events_tx.send(ConnectEvent::Command {
            owner_user_id: owner_user_id.to_string(),
            payload,
        });
        Ok(())
    }
}

/// Length-prefixed composite key prevents cross-user `deviceId` collisions or hijacking.
fn device_key(owner_user_id: &str, device_id: &str) -> String {
    format!("{}:{owner_user_id}:{device_id}", owner_user_id.len())
}

fn now_ms() -> u64 {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    u64::try_from(ms).unwrap_or(u64::MAX)
}

fn prune_stale(devices: &mut HashMap<String, ConnectDevice>, now: u64) {
    devices.retain(|_, device| now.saturating_sub(device.last_seen_ms) <= STALE_DEVICE_TTL_MS);
}

fn count_user_devices(devices: &HashMap<String, ConnectDevice>, owner_user_id: &str) -> usize {
    devices
        .values()
        .filter(|device| device.owner_user_id == owner_user_id)
        .count()
}

fn collect_user_devices(
    devices: &HashMap<String, ConnectDevice>,
    owner_user_id: &str,
) -> Vec<ConnectDevice> {
    let mut out: Vec<ConnectDevice> = devices
        .values()
        .filter(|device| device.owner_user_id == owner_user_id)
        .cloned()
        .collect();
    out.sort_by(|a, b| a.device_id.cmp(&b.device_id));
    out
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn validate_device_id(raw: &str) -> Result<String, (StatusCode, &'static str)> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_DEVICE_ID_LEN
        || trimmed.chars().any(char::is_control)
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid deviceId: must be 1..=80 bytes without control characters",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_device_name(raw: &str) -> Result<String, (StatusCode, &'static str)> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_DEVICE_NAME_CHARS
        || trimmed.len() > MAX_DEVICE_NAME_BYTES
        || trimmed.chars().any(char::is_control)
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid device name: must be 1..=80 characters without control characters",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_track_id(
    raw: Option<String>,
) -> Result<Option<String>, (StatusCode, &'static str)> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_TRACK_ID_LEN || trimmed.chars().any(char::is_control) {
        return Err((StatusCode::BAD_REQUEST, "Invalid trackId"));
    }
    Ok(Some(trimmed.to_string()))
}

fn sanitize_optional_id(raw: Option<String>, max_bytes: usize) -> Option<String> {
    raw.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty()
            || trimmed.len() > max_bytes
            || trimmed.chars().any(char::is_control)
        {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn sanitize_optional_text(raw: Option<String>, max_chars: usize) -> Option<String> {
    raw.and_then(|s| {
        let cleaned: String = s
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(max_chars)
            .collect();
        if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        }
    })
}

fn sanitize_optional_cover_art(raw: Option<String>) -> Option<String> {
    sanitize_optional_text(raw, MAX_COVER_ART_CHARS).filter(|val| {
        let lower = val.to_ascii_lowercase();
        !lower.starts_with("javascript:") && !lower.starts_with("data:")
    })
}

fn sanitize_non_negative_f64(value: f64) -> f64 {
    if value.is_finite() && value >= 0.0 {
        value
    } else {
        0.0
    }
}

fn sanitize_volume(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

fn sanitize_queue_ids(raw: Vec<String>) -> Vec<String> {
    raw.into_iter()
        .take(MAX_QUEUE_SCAN)
        .filter_map(|id| {
            let trimmed = id.trim();
            if trimmed.is_empty()
                || trimmed.len() > MAX_TRACK_ID_LEN
                || trimmed.chars().any(char::is_control)
            {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .take(MAX_QUEUE_IDS)
        .collect()
}

pub fn connect_router(state: ConnectState) -> Router {
    Router::new()
        .route("/devices", get(list_devices_handler))
        .route("/register", post(register_handler))
        .route("/state", post(state_handler))
        .route("/command", post(command_handler))
        .route("/events", get(events_handler))
        .with_state(state)
}

async fn list_devices_handler(
    State(state): State<ConnectState>,
    Extension(authed): Extension<AuthenticatedUser>,
) -> Json<serde_json::Value> {
    let devices = state.hub.list_devices(&authed.id).await;
    Json(json!({ "devices": devices }))
}

async fn register_handler(
    State(state): State<ConnectState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<RegisterRequest>,
) -> Response {
    let device_id = match validate_device_id(&body.device_id) {
        Ok(id) => id,
        Err((status, msg)) => return api_error(status, msg),
    };
    let name = match validate_device_name(&body.name) {
        Ok(n) => n,
        Err((status, msg)) => return api_error(status, msg),
    };

    match state.hub.register_device(&authed.id, device_id, name).await {
        Ok((device, devices)) => Json(json!({ "device": device, "devices": devices })).into_response(),
        Err((status, msg)) => api_error(status, msg),
    }
}

async fn state_handler(
    State(state): State<ConnectState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<StateRequest>,
) -> Response {
    let device_id = match validate_device_id(&body.device_id) {
        Ok(id) => id,
        Err((status, msg)) => return api_error(status, msg),
    };
    let name = match body.name {
        Some(raw) if !raw.trim().is_empty() => match validate_device_name(&raw) {
            Ok(n) => Some(n),
            Err((status, msg)) => return api_error(status, msg),
        },
        _ => None,
    };

    let update = StateUpdate {
        device_id,
        name,
        is_playing: body.is_playing,
        current_track_id: sanitize_optional_id(body.current_track_id, MAX_TRACK_ID_LEN),
        current_track_title: sanitize_optional_text(body.current_track_title, MAX_METADATA_CHARS),
        current_track_artist: sanitize_optional_text(body.current_track_artist, MAX_METADATA_CHARS),
        current_track_cover_art: sanitize_optional_cover_art(body.current_track_cover_art),
        current_time: sanitize_non_negative_f64(body.current_time),
        duration: sanitize_non_negative_f64(body.duration),
        volume: body.volume.map(sanitize_volume),
        queue_ids: sanitize_queue_ids(body.queue_ids),
    };

    match state.hub.update_state(&authed.id, update).await {
        Ok(device) => Json(json!({ "device": device })).into_response(),
        Err((status, msg)) => api_error(status, msg),
    }
}

async fn command_handler(
    State(state): State<ConnectState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<CommandRequest>,
) -> Response {
    let target_device_id = match validate_device_id(&body.target_device_id) {
        Ok(id) => id,
        Err((status, msg)) => return api_error(status, msg),
    };
    let track_id = match validate_optional_track_id(body.track_id) {
        Ok(id) => id,
        Err((status, msg)) => return api_error(status, msg),
    };
    let value = match body.command {
        ConnectCommandKind::Seek => match body.value {
            Some(v) if v.is_finite() => Some(v.max(0.0)),
            _ => return api_error(StatusCode::BAD_REQUEST, "Seek command requires a finite value"),
        },
        ConnectCommandKind::Volume => match body.value {
            Some(v) if v.is_finite() => Some(v.clamp(0.0, 1.0)),
            _ => {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "Volume command requires a finite value",
                )
            }
        },
        ConnectCommandKind::Transfer => match body.value {
            Some(v) if !v.is_finite() => {
                return api_error(StatusCode::BAD_REQUEST, "Command value must be finite")
            }
            Some(v) => Some(v.max(0.0)),
            None => None,
        },
        ConnectCommandKind::Play
        | ConnectCommandKind::Pause
        | ConnectCommandKind::Toggle
        | ConnectCommandKind::Next
        | ConnectCommandKind::Previous => match body.value {
            Some(v) if !v.is_finite() => {
                return api_error(StatusCode::BAD_REQUEST, "Command value must be finite")
            }
            other => other,
        },
    };

    let payload = ConnectCommandPayload {
        target_device_id,
        command: body.command,
        value,
        track_id,
        queue_ids: body.queue_ids.map(sanitize_queue_ids),
    };

    match state.hub.send_command(&authed.id, payload).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((status, msg)) => api_error(status, msg),
    }
}

async fn events_handler(
    State(state): State<ConnectState>,
    Extension(authed): Extension<AuthenticatedUser>,
) -> Response {
    // Subscribe before taking the initial snapshot so no update is missed in the gap.
    let rx = state.hub.subscribe();
    let initial_devices = state.hub.list_devices(&authed.id).await;
    let initial_data = json!({ "devices": initial_devices }).to_string();
    let initial_event =
        Ok::<Event, Infallible>(Event::default().event("devices").data(initial_data));

    let user_id = authed.id;
    let hub = state.hub.clone();
    let shutdown_rx = state.shutdown_tx.subscribe();
    let live_stream = stream::unfold(
        (rx, shutdown_rx, user_id, hub),
        move |(mut rx, mut shutdown_rx, user_id, hub)| async move {
            loop {
                if *shutdown_rx.borrow() {
                    return None;
                }
                let recv_res = tokio::select! {
                    biased;
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            return None;
                        }
                        continue;
                    }
                    res = rx.recv() => res,
                };
                match recv_res {
                    Ok(ConnectEvent::Devices {
                        owner_user_id,
                        devices,
                    }) => {
                        if owner_user_id != user_id {
                            continue;
                        }
                        let data = json!({ "devices": devices }).to_string();
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("devices").data(data),
                        );
                        return Some((ev, (rx, shutdown_rx, user_id, hub)));
                    }
                    Ok(ConnectEvent::State {
                        owner_user_id,
                        device,
                    }) => {
                        if owner_user_id != user_id {
                            continue;
                        }
                        if let Ok(data) = serde_json::to_string(&device) {
                            let ev = Ok::<Event, Infallible>(
                                Event::default().event("state").data(data),
                            );
                            return Some((ev, (rx, shutdown_rx, user_id, hub)));
                        }
                    }
                    Ok(ConnectEvent::Command {
                        owner_user_id,
                        payload,
                    }) => {
                        if owner_user_id != user_id {
                            continue;
                        }
                        if let Ok(data) = serde_json::to_string(&payload) {
                            let ev = Ok::<Event, Infallible>(
                                Event::default().event("command").data(data),
                            );
                            return Some((ev, (rx, shutdown_rx, user_id, hub)));
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let fresh_devices = hub.list_devices(&user_id).await;
                        let data = json!({ "devices": fresh_devices }).to_string();
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("devices").data(data),
                        );
                        return Some((ev, (rx, shutdown_rx, user_id, hub)));
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        return None;
                    }
                }
            }
        },
    );

    let stream: Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        Box::pin(stream::once(async move { initial_event }).chain(live_stream));

    let mut response = Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(20)).text("ping"))
        .into_response();

    let headers = response.headers_mut();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_user(id: &str) -> AuthenticatedUser {
        AuthenticatedUser {
            id: id.to_string(),
            username: id.to_string(),
            email: None,
            is_admin: false,
        }
    }

    fn test_state() -> ConnectState {
        let (shutdown_tx, _) = watch::channel(false);
        ConnectState {
            hub: ConnectHub::new(),
            shutdown_tx: Arc::new(shutdown_tx),
        }
    }

    async fn read_body_text(response: Response) -> String {
        let mut body_stream = response.into_body().into_data_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = body_stream.next().await {
            bytes.extend_from_slice(&chunk.expect("body chunk error"));
        }
        String::from_utf8(bytes).expect("utf-8 body")
    }

    async fn insert_device_with_ts(
        hub: &ConnectHub,
        owner_user_id: &str,
        device_id: &str,
        name: &str,
        last_seen_ms: u64,
    ) {
        let mut map = hub.devices.write().await;
        map.insert(
            device_key(owner_user_id, device_id),
            ConnectDevice {
                owner_user_id: owner_user_id.to_string(),
                device_id: device_id.to_string(),
                name: name.to_string(),
                is_playing: false,
                current_track_id: None,
                current_track_title: None,
                current_track_artist: None,
                current_track_cover_art: None,
                current_time: 0.0,
                duration: 0.0,
                volume: 1.0,
                queue_ids: Vec::new(),
                last_seen_ms,
            },
        );
    }

    #[tokio::test]
    async fn enforces_per_user_isolation_and_hides_owner_user_id() {
        let state = test_state();
        let alice = test_user("u-alice");
        let bob = test_user("u-bob");

        let reg_alice = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "browser-1".to_string(),
                name: "Alice Browser".to_string(),
            }),
        )
        .await;
        assert_eq!(reg_alice.status(), StatusCode::OK);
        let reg_alice_body = read_body_text(reg_alice).await;
        assert!(!reg_alice_body.contains("ownerUserId"));
        assert!(!reg_alice_body.contains("owner_user_id"));
        assert!(!reg_alice_body.contains("u-alice"));

        let reg_alice_only = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "alice-phone".to_string(),
                name: "Alice Phone".to_string(),
            }),
        )
        .await;
        assert_eq!(reg_alice_only.status(), StatusCode::OK);

        // Bob registers the exact same deviceId; it must not collide with Alice's entry.
        let reg_bob = register_handler(
            State(state.clone()),
            Extension(bob.clone()),
            Json(RegisterRequest {
                device_id: "browser-1".to_string(),
                name: "Bob Browser".to_string(),
            }),
        )
        .await;
        assert_eq!(reg_bob.status(), StatusCode::OK);

        let alice_list = list_devices_handler(State(state.clone()), Extension(alice.clone())).await;
        let alice_devices = alice_list.0["devices"].as_array().expect("devices array");
        assert_eq!(alice_devices.len(), 2);
        assert!(alice_devices
            .iter()
            .any(|d| d["name"] == "Alice Browser" && d["deviceId"] == "browser-1"));
        assert!(alice_devices
            .iter()
            .all(|d| d["name"] != "Bob Browser"));

        let bob_list = list_devices_handler(State(state.clone()), Extension(bob.clone())).await;
        let bob_devices = bob_list.0["devices"].as_array().expect("devices array");
        assert_eq!(bob_devices.len(), 1);
        assert_eq!(bob_devices[0]["name"], "Bob Browser");

        // Bob cannot command Alice's device.
        let forbidden_cmd = command_handler(
            State(state.clone()),
            Extension(bob.clone()),
            Json(CommandRequest {
                target_device_id: "alice-phone".to_string(),
                command: ConnectCommandKind::Pause,
                value: None,
                track_id: None,
                queue_ids: None,
            }),
        )
        .await;
        assert_eq!(forbidden_cmd.status(), StatusCode::NOT_FOUND);

        // Bob can command his own colliding deviceId, scoped strictly to Bob.
        let mut rx = state.hub.subscribe();
        let ok_cmd = command_handler(
            State(state.clone()),
            Extension(bob.clone()),
            Json(CommandRequest {
                target_device_id: "browser-1".to_string(),
                command: ConnectCommandKind::Play,
                value: None,
                track_id: Some("song-1".to_string()),
                queue_ids: None,
            }),
        )
        .await;
        assert_eq!(ok_cmd.status(), StatusCode::OK);

        match rx.recv().await.expect("command event") {
            ConnectEvent::Command {
                owner_user_id,
                payload,
            } => {
                assert_eq!(owner_user_id, "u-bob");
                assert_eq!(payload.target_device_id, "browser-1");
                assert_eq!(payload.command, ConnectCommandKind::Play);
            }
            other => panic!("expected Command event, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn prunes_stale_devices_on_list_register_state_and_command() {
        let state = test_state();
        let alice = test_user("u-alice");
        let now = now_ms();

        insert_device_with_ts(
            &state.hub,
            "u-alice",
            "stale-1",
            "Old Laptop",
            now.saturating_sub(STALE_DEVICE_TTL_MS + 1),
        )
        .await;
        insert_device_with_ts(
            &state.hub,
            "u-alice",
            "fresh-1",
            "Fresh Phone",
            now.saturating_sub(5_000),
        )
        .await;

        let listed = state.hub.list_devices("u-alice").await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].device_id, "fresh-1");

        // Re-insert stale device and verify register prunes it before broadcasting.
        insert_device_with_ts(
            &state.hub,
            "u-alice",
            "stale-2",
            "Old Tablet",
            now.saturating_sub(STALE_DEVICE_TTL_MS + 1_000),
        )
        .await;
        let reg_res = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "desktop-1".to_string(),
                name: "Desktop".to_string(),
            }),
        )
        .await;
        assert_eq!(reg_res.status(), StatusCode::OK);
        let reg_json: serde_json::Value =
            serde_json::from_str(&read_body_text(reg_res).await).expect("json");
        let ids: Vec<&str> = reg_json["devices"]
            .as_array()
            .expect("devices array")
            .iter()
            .filter_map(|d| d["deviceId"].as_str())
            .collect();
        assert_eq!(ids, vec!["desktop-1", "fresh-1"]);

        // Re-insert stale device and verify state update prunes it.
        insert_device_with_ts(
            &state.hub,
            "u-alice",
            "stale-3",
            "Old Speaker",
            now.saturating_sub(STALE_DEVICE_TTL_MS + 500),
        )
        .await;
        let state_res = state_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(StateRequest {
                device_id: "desktop-1".to_string(),
                name: None,
                is_playing: true,
                current_track_id: Some("tr-1".to_string()),
                current_track_title: Some("Title".to_string()),
                current_track_artist: Some("Artist".to_string()),
                current_track_cover_art: Some("al-1".to_string()),
                current_time: 12.5,
                duration: 200.0,
                volume: Some(0.5),
                queue_ids: vec!["tr-1".to_string()],
            }),
        )
        .await;
        assert_eq!(state_res.status(), StatusCode::OK);
        assert!(!state
            .hub
            .devices
            .read()
            .await
            .contains_key(&device_key("u-alice", "stale-3")));

        // Command targeting a stale device returns 404.
        insert_device_with_ts(
            &state.hub,
            "u-alice",
            "stale-4",
            "Old TV",
            now.saturating_sub(STALE_DEVICE_TTL_MS + 500),
        )
        .await;
        let cmd_res = command_handler(
            State(state.clone()),
            Extension(alice),
            Json(CommandRequest {
                target_device_id: "stale-4".to_string(),
                command: ConnectCommandKind::Toggle,
                value: None,
                track_id: None,
                queue_ids: None,
            }),
        )
        .await;
        assert_eq!(cmd_res.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn validates_register_state_and_command_inputs() {
        let state = test_state();
        let alice = test_user("u-alice");

        let too_long_id = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "a".repeat(81),
                name: "Valid Name".to_string(),
            }),
        )
        .await;
        assert_eq!(too_long_id.status(), StatusCode::BAD_REQUEST);

        let too_long_name = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "dev-1".to_string(),
                name: "n".repeat(81),
            }),
        )
        .await;
        assert_eq!(too_long_name.status(), StatusCode::BAD_REQUEST);

        let queue_ids: Vec<String> = (0..250).map(|i| format!("song-{i}")).collect();
        let state_res = state_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(StateRequest {
                device_id: "dev-1".to_string(),
                name: Some("Desk".to_string()),
                is_playing: true,
                current_track_id: Some("song-0".to_string()),
                current_track_title: None,
                current_track_artist: None,
                current_track_cover_art: Some("javascript:alert(1)".to_string()),
                current_time: -5.0,
                duration: -10.0,
                volume: Some(2.5),
                queue_ids,
            }),
        )
        .await;
        assert_eq!(state_res.status(), StatusCode::OK);
        let state_json: serde_json::Value =
            serde_json::from_str(&read_body_text(state_res).await).expect("json");
        let dev = &state_json["device"];
        assert_eq!(dev["currentTime"], 0.0);
        assert_eq!(dev["duration"], 0.0);
        assert_eq!(dev["volume"], 1.0);
        assert!(dev.get("currentTrackCoverArt").is_none());
        assert_eq!(dev["queueIds"].as_array().expect("queueIds").len(), 200);

        let bad_seek = command_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(CommandRequest {
                target_device_id: "dev-1".to_string(),
                command: ConnectCommandKind::Seek,
                value: None,
                track_id: None,
                queue_ids: None,
            }),
        )
        .await;
        assert_eq!(bad_seek.status(), StatusCode::BAD_REQUEST);

        let bad_volume = command_handler(
            State(state.clone()),
            Extension(alice),
            Json(CommandRequest {
                target_device_id: "dev-1".to_string(),
                command: ConnectCommandKind::Volume,
                value: None,
                track_id: None,
                queue_ids: None,
            }),
        )
        .await;
        assert_eq!(bad_volume.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn sse_filters_user_events_resyncs_on_lag_and_stops_on_shutdown() {
        let state = test_state();
        let alice = test_user("u-alice");
        let bob = test_user("u-bob");

        let response = events_handler(State(state.clone()), Extension(alice.clone())).await;
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache, no-transform")
        );
        assert_eq!(
            response
                .headers()
                .get("x-accel-buffering")
                .and_then(|v| v.to_str().ok()),
            Some("no")
        );

        let mut body_stream = response.into_body().into_data_stream();

        let first = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("initial chunk timeout")
            .expect("initial chunk missing")
            .expect("initial chunk error");
        let first_text = String::from_utf8_lossy(&first);
        assert!(first_text.contains("event: devices"));
        assert!(first_text.contains("\"devices\":[]"));

        // Register a device for Bob and send Bob a command; Alice must not see either.
        let _ = register_handler(
            State(state.clone()),
            Extension(bob.clone()),
            Json(RegisterRequest {
                device_id: "bob-dev".to_string(),
                name: "Bob Speaker".to_string(),
            }),
        )
        .await;
        let _ = command_handler(
            State(state.clone()),
            Extension(bob.clone()),
            Json(CommandRequest {
                target_device_id: "bob-dev".to_string(),
                command: ConnectCommandKind::Next,
                value: None,
                track_id: None,
                queue_ids: None,
            }),
        )
        .await;

        // Register Alice's device; this is the very next event Alice should receive.
        let _ = register_handler(
            State(state.clone()),
            Extension(alice.clone()),
            Json(RegisterRequest {
                device_id: "alice-dev".to_string(),
                name: "Alice Speaker".to_string(),
            }),
        )
        .await;
        let alice_ev = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("alice event timeout")
            .expect("alice event missing")
            .expect("alice event error");
        let alice_text = String::from_utf8_lossy(&alice_ev);
        assert!(alice_text.contains("event: devices"));
        assert!(alice_text.contains("alice-dev"));
        assert!(!alice_text.contains("bob-dev"));

        // Overflow the 256-slot broadcast channel to force lag resync.
        for i in 0..300 {
            let _ = state.hub.events_tx.send(ConnectEvent::Command {
                owner_user_id: "u-bob".to_string(),
                payload: ConnectCommandPayload {
                    target_device_id: format!("bob-{i}"),
                    command: ConnectCommandKind::Pause,
                    value: None,
                    track_id: None,
                    queue_ids: None,
                },
            });
        }
        let resync = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("resync chunk timeout")
            .expect("resync chunk missing")
            .expect("resync chunk error");
        let resync_text = String::from_utf8_lossy(&resync);
        assert!(resync_text.contains("event: devices"));
        assert!(resync_text.contains("alice-dev"));
        assert!(!resync_text.contains("bob-dev"));

        // Graceful shutdown closes the SSE stream cleanly.
        let _ = state.shutdown_tx.send(true);
        let ended = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("shutdown stream close timeout");
        assert!(ended.is_none());
    }
}
