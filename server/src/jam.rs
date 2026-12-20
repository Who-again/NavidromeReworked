use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use futures_util::stream::{self, Stream};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, watch, RwLock};
use uuid::Uuid;

use crate::auth::AuthenticatedUser;
use crate::db::{Database, SubsonicSongDto};

pub const MAX_ROOMS: usize = 50;
pub const MAX_QUEUE_LEN: usize = 200;
const MAX_ROOM_NAME_CHARS: usize = 80;
const MAX_SONG_ID_CHARS: usize = 256;
const ROOM_CODE_LEN: usize = 6;
const ROOM_EVENT_CHANNEL_CAP: usize = 64;
const UNKNOWN_DURATION_MAX_SECS: f64 = 1_000_000.0;
const ROOM_CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JamMember {
    pub user_id: String,
    pub username: String,
    pub joined_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JamRoom {
    pub id: String,
    pub code: String,
    pub name: String,
    pub host_user_id: String,
    pub host_username: String,
    pub members: Vec<JamMember>,
    pub queue: Vec<SubsonicSongDto>,
    pub current_index: usize,
    pub is_playing: bool,
    pub position_secs: f64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone)]
pub enum JamRoomEvent {
    Room(Box<JamRoom>),
    Closed { room_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JamError {
    BadRequest(String),
    Forbidden(String),
    NotFound(String),
    Conflict(String),
    Internal(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JamAction {
    Play,
    Pause,
    Seek,
    Next,
    Previous,
    Jump,
    AddQueue,
    RemoveQueue,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JamControlRequest {
    pub action: JamAction,
    pub position_secs: Option<f64>,
    pub index: Option<usize>,
    pub song_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CreateRoomRequest {
    name: String,
}

#[derive(Debug)]
struct RoomEntry {
    room: JamRoom,
    tx: broadcast::Sender<JamRoomEvent>,
}

#[derive(Clone)]
pub struct JamHub {
    inner: Arc<RwLock<HashMap<String, RoomEntry>>>,
}

impl Default for JamHub {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone)]
pub struct JamState {
    pub hub: JamHub,
    pub db: Database,
    pub shutdown_tx: Arc<watch::Sender<bool>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn validate_room_name(raw: &str) -> Result<String, JamError> {
    let trimmed = raw.trim();
    let char_count = trimmed.chars().count();
    if char_count == 0 || char_count > MAX_ROOM_NAME_CHARS {
        return Err(JamError::BadRequest(format!(
            "Room name must be between 1 and {MAX_ROOM_NAME_CHARS} characters"
        )));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(JamError::BadRequest(
            "Room name must not contain control characters".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn generate_unique_room_code(rooms: &HashMap<String, RoomEntry>) -> Result<String, JamError> {
    let mut rng = rand::thread_rng();
    for _ in 0..64 {
        let mut code = String::with_capacity(ROOM_CODE_LEN);
        for _ in 0..ROOM_CODE_LEN {
            let idx = rng.gen_range(0..ROOM_CODE_ALPHABET.len());
            code.push(char::from(ROOM_CODE_ALPHABET[idx]));
        }
        let collision = rooms
            .values()
            .any(|entry| entry.room.code.eq_ignore_ascii_case(&code));
        if !collision {
            return Ok(code);
        }
    }
    Err(JamError::Internal(
        "Failed to allocate a unique room code".to_string(),
    ))
}

fn resolve_room_id(rooms: &HashMap<String, RoomEntry>, id_or_code: &str) -> Option<String> {
    let needle = id_or_code.trim();
    if needle.is_empty() {
        return None;
    }
    if rooms.contains_key(needle) {
        return Some(needle.to_string());
    }
    rooms
        .values()
        .find(|entry| {
            entry.room.id.eq_ignore_ascii_case(needle)
                || entry.room.code.eq_ignore_ascii_case(needle)
        })
        .map(|entry| entry.room.id.clone())
}

fn clamp_position_for_room(pos: f64, room: &JamRoom) -> f64 {
    let max_pos = room
        .queue
        .get(room.current_index)
        .filter(|song| song.duration > 0)
        .map(|song| f64::from(song.duration))
        .unwrap_or(UNKNOWN_DURATION_MAX_SECS);
    if !pos.is_finite() || pos < 0.0 {
        0.0
    } else {
        pos.min(max_pos)
    }
}

fn sanitize_requested_position(pos: f64, room: &JamRoom) -> Result<f64, JamError> {
    if !pos.is_finite() || pos < 0.0 {
        return Err(JamError::BadRequest(
            "positionSecs must be a finite non-negative number".to_string(),
        ));
    }
    Ok(clamp_position_for_room(pos, room))
}

fn advance_position_if_playing(room: &mut JamRoom, now: u64) {
    if room.is_playing {
        let elapsed_ms = now.saturating_sub(room.updated_at_ms);
        let next_pos = room.position_secs + (elapsed_ms as f64) / 1000.0;
        room.position_secs = clamp_position_for_room(next_pos, room);
    }
    room.updated_at_ms = now;
}

impl JamHub {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn list_rooms(&self) -> Vec<JamRoom> {
        let rooms = self.inner.read().await;
        let mut list: Vec<JamRoom> = rooms.values().map(|entry| entry.room.clone()).collect();
        list.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        list
    }

    pub async fn get_room(&self, id_or_code: &str) -> Option<JamRoom> {
        let rooms = self.inner.read().await;
        let room_id = resolve_room_id(&rooms, id_or_code)?;
        rooms.get(&room_id).map(|entry| entry.room.clone())
    }

    pub async fn create_room(
        &self,
        user_id: &str,
        username: &str,
        name: &str,
    ) -> Result<JamRoom, JamError> {
        let clean_name = validate_room_name(name)?;
        let now = now_ms();
        let mut rooms = self.inner.write().await;
        if rooms.len() >= MAX_ROOMS {
            return Err(JamError::Conflict(format!(
                "Maximum number of active rooms ({MAX_ROOMS}) reached"
            )));
        }
        let id = Uuid::new_v4().to_string();
        let code = generate_unique_room_code(&rooms)?;
        let room = JamRoom {
            id: id.clone(),
            code,
            name: clean_name,
            host_user_id: user_id.to_string(),
            host_username: username.to_string(),
            members: vec![JamMember {
                user_id: user_id.to_string(),
                username: username.to_string(),
                joined_at_ms: now,
            }],
            queue: Vec::new(),
            current_index: 0,
            is_playing: false,
            position_secs: 0.0,
            updated_at_ms: now,
        };
        let (tx, _) = broadcast::channel(ROOM_EVENT_CHANNEL_CAP);
        rooms.insert(
            id,
            RoomEntry {
                room: room.clone(),
                tx,
            },
        );
        Ok(room)
    }

    pub async fn join_room(
        &self,
        id_or_code: &str,
        user_id: &str,
        username: &str,
    ) -> Result<JamRoom, JamError> {
        let now = now_ms();
        let mut rooms = self.inner.write().await;
        let room_id = resolve_room_id(&rooms, id_or_code)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
        let entry = rooms
            .get_mut(&room_id)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;

        if let Some(existing) = entry
            .room
            .members
            .iter_mut()
            .find(|member| member.user_id == user_id)
        {
            if existing.username != username {
                existing.username = username.to_string();
            }
            if entry.room.host_user_id == user_id && entry.room.host_username != username {
                entry.room.host_username = username.to_string();
            }
        } else {
            entry.room.members.push(JamMember {
                user_id: user_id.to_string(),
                username: username.to_string(),
                joined_at_ms: now,
            });
        }

        let snapshot = entry.room.clone();
        let _ = entry.tx.send(JamRoomEvent::Room(Box::new(snapshot.clone())));
        Ok(snapshot)
    }

    pub async fn leave_room(
        &self,
        id_or_code: &str,
        user_id: &str,
    ) -> Result<Option<JamRoom>, JamError> {
        let mut rooms = self.inner.write().await;
        let room_id = resolve_room_id(&rooms, id_or_code)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;

        let is_member = rooms
            .get(&room_id)
            .is_some_and(|entry| entry.room.members.iter().any(|m| m.user_id == user_id));
        if !is_member {
            return Err(JamError::Forbidden(
                "You are not a member of this room".to_string(),
            ));
        }

        let is_empty = {
            let entry = rooms
                .get_mut(&room_id)
                .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
            entry.room.members.retain(|member| member.user_id != user_id);
            entry.room.members.is_empty()
        };

        if is_empty {
            if let Some(removed) = rooms.remove(&room_id) {
                let _ = removed.tx.send(JamRoomEvent::Closed { room_id });
            }
            return Ok(None);
        }

        let entry = rooms
            .get_mut(&room_id)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
        if entry.room.host_user_id == user_id {
            if let Some(next_host) = entry.room.members.first() {
                entry.room.host_user_id = next_host.user_id.clone();
                entry.room.host_username = next_host.username.clone();
            }
        }

        let snapshot = entry.room.clone();
        let _ = entry.tx.send(JamRoomEvent::Room(Box::new(snapshot.clone())));
        Ok(Some(snapshot))
    }

    pub async fn ensure_member(&self, id_or_code: &str, user_id: &str) -> Result<(), JamError> {
        let rooms = self.inner.read().await;
        let room_id = resolve_room_id(&rooms, id_or_code)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
        let entry = rooms
            .get(&room_id)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
        if entry.room.members.iter().any(|m| m.user_id == user_id) {
            Ok(())
        } else {
            Err(JamError::Forbidden(
                "Join the room before controlling playback".to_string(),
            ))
        }
    }

    pub async fn apply_control(
        &self,
        id_or_code: &str,
        user_id: &str,
        req: &JamControlRequest,
        song: Option<SubsonicSongDto>,
    ) -> Result<JamRoom, JamError> {
        let now = now_ms();
        let mut rooms = self.inner.write().await;
        let room_id = resolve_room_id(&rooms, id_or_code)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;
        let entry = rooms
            .get_mut(&room_id)
            .ok_or_else(|| JamError::NotFound("Room not found".to_string()))?;

        if !entry.room.members.iter().any(|m| m.user_id == user_id) {
            return Err(JamError::Forbidden(
                "Join the room before controlling playback".to_string(),
            ));
        }

        let room = &mut entry.room;
        match req.action {
            JamAction::Play => {
                if let Some(pos) = req.position_secs {
                    room.position_secs = sanitize_requested_position(pos, room)?;
                } else if room.is_playing {
                    advance_position_if_playing(room, now);
                }
                room.is_playing = true;
                room.updated_at_ms = now;
            }
            JamAction::Pause => {
                if let Some(pos) = req.position_secs {
                    room.position_secs = sanitize_requested_position(pos, room)?;
                } else {
                    advance_position_if_playing(room, now);
                }
                room.is_playing = false;
                room.updated_at_ms = now;
            }
            JamAction::Seek => {
                let pos = req.position_secs.ok_or_else(|| {
                    JamError::BadRequest("positionSecs is required for seek".to_string())
                })?;
                room.position_secs = sanitize_requested_position(pos, room)?;
                room.updated_at_ms = now;
            }
            JamAction::Next => {
                if room.queue.is_empty() {
                    room.current_index = 0;
                    room.position_secs = 0.0;
                    room.is_playing = false;
                } else if room.current_index + 1 < room.queue.len() {
                    room.current_index += 1;
                    room.position_secs = 0.0;
                } else {
                    room.current_index = room.queue.len() - 1;
                    room.position_secs = 0.0;
                    room.is_playing = false;
                }
                room.updated_at_ms = now;
            }
            JamAction::Previous => {
                if room.queue.is_empty() {
                    room.current_index = 0;
                    room.position_secs = 0.0;
                    room.is_playing = false;
                } else if room.current_index > 0 {
                    room.current_index -= 1;
                    room.position_secs = 0.0;
                } else {
                    room.position_secs = 0.0;
                }
                room.updated_at_ms = now;
            }
            JamAction::Jump => {
                let idx = req.index.ok_or_else(|| {
                    JamError::BadRequest("index is required for jump".to_string())
                })?;
                if idx >= room.queue.len() {
                    return Err(JamError::BadRequest("Queue index out of bounds".to_string()));
                }
                room.current_index = idx;
                room.position_secs = if let Some(pos) = req.position_secs {
                    sanitize_requested_position(pos, room)?
                } else {
                    0.0
                };
                room.updated_at_ms = now;
            }
            JamAction::AddQueue => {
                let track = song.ok_or_else(|| {
                    JamError::BadRequest("songId is required for addQueue".to_string())
                })?;
                if room.queue.len() >= MAX_QUEUE_LEN {
                    return Err(JamError::Conflict(format!(
                        "Room queue is full (max {MAX_QUEUE_LEN} tracks)"
                    )));
                }
                let was_empty = room.queue.is_empty();
                if let Some(idx) = req.index {
                    if idx > room.queue.len() {
                        return Err(JamError::BadRequest(
                            "Queue index out of bounds".to_string(),
                        ));
                    }
                    room.queue.insert(idx, track);
                    if !was_empty && idx <= room.current_index {
                        room.current_index += 1;
                    }
                } else {
                    room.queue.push(track);
                }
                if was_empty {
                    room.current_index = 0;
                    room.position_secs = 0.0;
                    room.updated_at_ms = now;
                } else {
                    advance_position_if_playing(room, now);
                }
            }
            JamAction::RemoveQueue => {
                let idx = req.index.ok_or_else(|| {
                    JamError::BadRequest("index is required for removeQueue".to_string())
                })?;
                if idx >= room.queue.len() {
                    return Err(JamError::BadRequest("Queue index out of bounds".to_string()));
                }
                room.queue.remove(idx);
                if room.queue.is_empty() {
                    room.current_index = 0;
                    room.position_secs = 0.0;
                    room.is_playing = false;
                    room.updated_at_ms = now;
                } else if idx < room.current_index {
                    room.current_index -= 1;
                    advance_position_if_playing(room, now);
                } else if idx == room.current_index {
                    if room.current_index >= room.queue.len() {
                        room.current_index = room.queue.len() - 1;
                        room.is_playing = false;
                    }
                    room.position_secs = 0.0;
                    room.updated_at_ms = now;
                } else {
                    advance_position_if_playing(room, now);
                }
            }
        }

        let snapshot = room.clone();
        let _ = entry.tx.send(JamRoomEvent::Room(Box::new(snapshot.clone())));
        Ok(snapshot)
    }

    pub async fn subscribe_room(
        &self,
        id_or_code: &str,
    ) -> Option<(JamRoom, broadcast::Receiver<JamRoomEvent>)> {
        let rooms = self.inner.read().await;
        let room_id = resolve_room_id(&rooms, id_or_code)?;
        let entry = rooms.get(&room_id)?;
        Some((entry.room.clone(), entry.tx.subscribe()))
    }
}

fn jam_error_response(err: JamError) -> Response {
    let (status, message) = match err {
        JamError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg),
        JamError::Forbidden(msg) => (StatusCode::FORBIDDEN, msg),
        JamError::NotFound(msg) => (StatusCode::NOT_FOUND, msg),
        JamError::Conflict(msg) => (StatusCode::CONFLICT, msg),
        JamError::Internal(msg) => (StatusCode::INTERNAL_SERVER_ERROR, msg),
    };
    (status, Json(json!({ "error": message }))).into_response()
}

struct EventStreamState {
    rx: broadcast::Receiver<JamRoomEvent>,
    shutdown_rx: watch::Receiver<bool>,
    hub: JamHub,
    room_id: String,
    initial: Option<JamRoom>,
    closed: bool,
}

fn build_room_event_stream(
    initial_room: JamRoom,
    rx: broadcast::Receiver<JamRoomEvent>,
    hub: JamHub,
    shutdown_rx: watch::Receiver<bool>,
) -> Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> {
    let room_id = initial_room.id.clone();
    let state = EventStreamState {
        rx,
        shutdown_rx,
        hub,
        room_id,
        initial: Some(initial_room),
        closed: false,
    };

    Box::pin(stream::unfold(state, |mut st| async move {
        if st.closed || *st.shutdown_rx.borrow() {
            return None;
        }
        if let Some(room) = st.initial.take() {
            let data = json!({ "room": room }).to_string();
            let ev = Ok::<Event, Infallible>(Event::default().event("room").data(data));
            return Some((ev, st));
        }

        loop {
            if *st.shutdown_rx.borrow() {
                return None;
            }
            let recv_res = tokio::select! {
                biased;
                changed = st.shutdown_rx.changed() => {
                    if changed.is_err() || *st.shutdown_rx.borrow() {
                        return None;
                    }
                    continue;
                }
                res = st.rx.recv() => res,
            };

            match recv_res {
                Ok(JamRoomEvent::Room(room)) => {
                    let data = json!({ "room": room }).to_string();
                    let ev = Ok::<Event, Infallible>(Event::default().event("room").data(data));
                    return Some((ev, st));
                }
                Ok(JamRoomEvent::Closed { room_id }) => {
                    st.closed = true;
                    let data = json!({ "roomId": room_id }).to_string();
                    let ev = Ok::<Event, Infallible>(Event::default().event("closed").data(data));
                    return Some((ev, st));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if let Some(room) = st.hub.get_room(&st.room_id).await {
                        let data = json!({ "room": room }).to_string();
                        let ev = Ok::<Event, Infallible>(Event::default().event("room").data(data));
                        return Some((ev, st));
                    }
                    st.closed = true;
                    let data = json!({ "roomId": st.room_id }).to_string();
                    let ev = Ok::<Event, Infallible>(Event::default().event("closed").data(data));
                    return Some((ev, st));
                }
                Err(broadcast::error::RecvError::Closed) => {
                    return None;
                }
            }
        }
    }))
}

async fn list_rooms_handler(
    State(state): State<JamState>,
    Extension(_authed): Extension<AuthenticatedUser>,
) -> Json<serde_json::Value> {
    let rooms = state.hub.list_rooms().await;
    Json(json!({ "rooms": rooms }))
}

async fn create_room_handler(
    State(state): State<JamState>,
    Extension(authed): Extension<AuthenticatedUser>,
    Json(body): Json<CreateRoomRequest>,
) -> Response {
    match state
        .hub
        .create_room(&authed.id, &authed.username, &body.name)
        .await
    {
        Ok(room) => (StatusCode::CREATED, Json(json!({ "room": room }))).into_response(),
        Err(err) => jam_error_response(err),
    }
}

async fn get_room_handler(
    State(state): State<JamState>,
    Extension(_authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.hub.get_room(&id).await {
        Some(room) => Json(json!({ "room": room })).into_response(),
        None => jam_error_response(JamError::NotFound("Room not found".to_string())),
    }
}

async fn join_room_handler(
    State(state): State<JamState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state
        .hub
        .join_room(&id, &authed.id, &authed.username)
        .await
    {
        Ok(room) => Json(json!({ "room": room })).into_response(),
        Err(err) => jam_error_response(err),
    }
}

async fn leave_room_handler(
    State(state): State<JamState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.hub.leave_room(&id, &authed.id).await {
        Ok(Some(room)) => Json(json!({ "room": room, "closed": false })).into_response(),
        Ok(None) => Json(json!({ "room": null, "closed": true })).into_response(),
        Err(err) => jam_error_response(err),
    }
}

async fn control_room_handler(
    State(state): State<JamState>,
    Extension(authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<JamControlRequest>,
) -> Response {
    let song_to_add = if body.action == JamAction::AddQueue {
        let Some(raw_id) = body
            .song_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return jam_error_response(JamError::BadRequest(
                "songId is required for addQueue".to_string(),
            ));
        };
        if raw_id.chars().count() > MAX_SONG_ID_CHARS {
            return jam_error_response(JamError::BadRequest("Invalid songId".to_string()));
        }
        if let Err(err) = state.hub.ensure_member(&id, &authed.id).await {
            return jam_error_response(err);
        }
        let db = state.db.clone();
        let uid = authed.id.clone();
        let sid = raw_id.to_string();
        match tokio::task::spawn_blocking(move || db.get_song(&uid, &sid)).await {
            Ok(Ok(Some(song))) => Some(song),
            Ok(Ok(None)) => {
                return jam_error_response(JamError::NotFound("Song not found".to_string()));
            }
            Ok(Err(err)) => {
                return jam_error_response(JamError::Internal(format!(
                    "Failed to load song: {err}"
                )));
            }
            Err(err) => {
                return jam_error_response(JamError::Internal(format!(
                    "Song lookup task failed: {err}"
                )));
            }
        }
    } else {
        None
    };

    match state
        .hub
        .apply_control(&id, &authed.id, &body, song_to_add)
        .await
    {
        Ok(room) => Json(json!({ "room": room })).into_response(),
        Err(err) => jam_error_response(err),
    }
}

async fn room_events_handler(
    State(state): State<JamState>,
    Extension(_authed): Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let Some((initial_room, rx)) = state.hub.subscribe_room(&id).await else {
        return jam_error_response(JamError::NotFound("Room not found".to_string()));
    };

    let shutdown_rx = state.shutdown_tx.subscribe();
    let stream = build_room_event_stream(initial_room, rx, state.hub.clone(), shutdown_rx);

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

pub fn jam_router(state: JamState) -> Router {
    Router::new()
        .route("/rooms", get(list_rooms_handler).post(create_room_handler))
        .route("/rooms/{id}", get(get_room_handler))
        .route("/rooms/{id}/join", post(join_room_handler))
        .route("/rooms/{id}/leave", post(leave_room_handler))
        .route("/rooms/{id}/control", post(control_room_handler))
        .route("/rooms/{id}/events", get(room_events_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;

    fn sample_song(id: &str, duration: u32) -> SubsonicSongDto {
        SubsonicSongDto {
            id: id.to_string(),
            parent: Some("al-1".to_string()),
            is_dir: false,
            is_video: false,
            item_type: "music".to_string(),
            title: format!("Track {id}"),
            album: Some("Test Album".to_string()),
            album_id: Some("al-1".to_string()),
            artist: Some("Test Artist".to_string()),
            artist_id: Some("ar-1".to_string()),
            display_artist: Some("Test Artist".to_string()),
            display_album_artist: Some("Test Artist".to_string()),
            artists: Vec::new(),
            album_artists: Vec::new(),
            track: Some(1),
            disc_number: Some(1),
            year: Some(2025),
            genre: Some("Electronic".to_string()),
            genres: Vec::new(),
            cover_art: None,
            size: 1024,
            content_type: "audio/mpeg".to_string(),
            suffix: "mp3".to_string(),
            duration,
            bit_rate: Some(320),
            bit_depth: None,
            sampling_rate: Some(44_100),
            channel_count: Some(2),
            bpm: None,
            path: format!("test/{id}.mp3"),
            play_count: 0,
            played: None,
            starred: None,
            user_rating: None,
            replay_gain: None,
            comment: None,
            created: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[tokio::test]
    async fn create_room_validates_name_lookup_and_cap() {
        let hub = JamHub::new();

        assert!(matches!(
            hub.create_room("u1", "alice", "   ").await,
            Err(JamError::BadRequest(_))
        ));
        assert!(matches!(
            hub.create_room("u1", "alice", &"a".repeat(81)).await,
            Err(JamError::BadRequest(_))
        ));
        assert!(matches!(
            hub.create_room("u1", "alice", "bad\nname").await,
            Err(JamError::BadRequest(_))
        ));

        let unicode_name = "♪".repeat(80);
        let first = hub
            .create_room("u1", "alice", &format!("  {unicode_name}  "))
            .await
            .unwrap();
        assert_eq!(first.name, unicode_name);
        assert_eq!(first.code.len(), 6);
        assert!(first
            .code
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()));
        assert_eq!(first.host_user_id, "u1");
        assert_eq!(first.host_username, "alice");
        assert_eq!(first.members.len(), 1);

        let serialized = serde_json::to_value(&first).unwrap();
        assert_eq!(serialized["hostUserId"], "u1");
        assert_eq!(serialized["hostUsername"], "alice");
        assert_eq!(serialized["currentIndex"], 0);
        assert_eq!(serialized["isPlaying"], false);
        assert_eq!(serialized["positionSecs"], 0.0);
        assert!(serialized.get("updatedAtMs").is_some());

        assert!(hub.get_room(&first.id).await.is_some());
        assert!(hub.get_room(&first.code.to_ascii_lowercase()).await.is_some());

        for i in 1..MAX_ROOMS {
            hub.create_room("u1", "alice", &format!("Room {i}"))
                .await
                .unwrap();
        }
        assert!(matches!(
            hub.create_room("u1", "alice", "One too many").await,
            Err(JamError::Conflict(_))
        ));
    }

    #[tokio::test]
    async fn join_leave_promotes_host_and_cleans_up_empty_room() {
        let hub = JamHub::new();
        let room = hub
            .create_room("u-alice", "alice", "Late Night Mix")
            .await
            .unwrap();
        let (_init, mut rx) = hub.subscribe_room(&room.id).await.unwrap();

        let lower_code = room.code.to_ascii_lowercase();
        let after_bob = hub.join_room(&lower_code, "u-bob", "bob").await.unwrap();
        assert_eq!(after_bob.members.len(), 2);
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Room(_))));

        // Re-joining as Bob must not duplicate membership.
        let after_bob_dup = hub.join_room(&room.id, "u-bob", "bob").await.unwrap();
        assert_eq!(after_bob_dup.members.len(), 2);
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Room(_))));

        let after_charlie = hub
            .join_room(&room.id, "u-charlie", "charlie")
            .await
            .unwrap();
        assert_eq!(after_charlie.members.len(), 3);
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Room(_))));

        // Non-member cannot leave or control.
        assert!(matches!(
            hub.leave_room(&room.id, "u-stranger").await,
            Err(JamError::Forbidden(_))
        ));
        assert!(matches!(
            hub.ensure_member(&room.id, "u-stranger").await,
            Err(JamError::Forbidden(_))
        ));

        // Host leaves -> first remaining member (Bob) is promoted.
        let after_alice_left = hub.leave_room(&room.id, "u-alice").await.unwrap().unwrap();
        assert_eq!(after_alice_left.members.len(), 2);
        assert_eq!(after_alice_left.host_user_id, "u-bob");
        assert_eq!(after_alice_left.host_username, "bob");
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Room(_))));

        // Bob leaves -> Charlie is promoted.
        let after_bob_left = hub.leave_room(&room.id, "u-bob").await.unwrap().unwrap();
        assert_eq!(after_bob_left.host_user_id, "u-charlie");
        assert_eq!(after_bob_left.host_username, "charlie");
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Room(_))));

        // Last member leaves -> room deleted and closed event emitted.
        assert!(hub.leave_room(&room.id, "u-charlie").await.unwrap().is_none());
        assert!(hub.get_room(&room.id).await.is_none());
        assert!(hub.list_rooms().await.is_empty());
        assert!(matches!(rx.recv().await, Ok(JamRoomEvent::Closed { .. })));
    }

    #[tokio::test]
    async fn queue_and_playback_controls_and_sse_shutdown() {
        let hub = JamHub::new();
        let room = hub.create_room("u1", "alice", "Synth Jam").await.unwrap();

        let play_req = JamControlRequest {
            action: JamAction::Play,
            position_secs: None,
            index: None,
            song_id: None,
        };
        assert!(matches!(
            hub.apply_control(&room.id, "u-outsider", &play_req, None)
                .await,
            Err(JamError::Forbidden(_))
        ));

        let add_req = JamControlRequest {
            action: JamAction::AddQueue,
            position_secs: None,
            index: None,
            song_id: Some("s1".to_string()),
        };
        let r = hub
            .apply_control(&room.id, "u1", &add_req, Some(sample_song("s1", 120)))
            .await
            .unwrap();
        assert_eq!(r.queue.len(), 1);

        let r = hub
            .apply_control(
                &room.id,
                "u1",
                &add_req,
                Some(sample_song("s2", 200)),
            )
            .await
            .unwrap();
        assert_eq!(r.queue.len(), 2);

        let r = hub.apply_control(&room.id, "u1", &play_req, None).await.unwrap();
        assert!(r.is_playing);

        let seek_req = JamControlRequest {
            action: JamAction::Seek,
            position_secs: Some(999.0),
            index: None,
            song_id: None,
        };
        let r = hub.apply_control(&room.id, "u1", &seek_req, None).await.unwrap();
        assert_eq!(r.position_secs, 120.0);

        let bad_seek = JamControlRequest {
            action: JamAction::Seek,
            position_secs: Some(f64::NAN),
            index: None,
            song_id: None,
        };
        assert!(matches!(
            hub.apply_control(&room.id, "u1", &bad_seek, None).await,
            Err(JamError::BadRequest(_))
        ));

        let next_req = JamControlRequest {
            action: JamAction::Next,
            position_secs: None,
            index: None,
            song_id: None,
        };
        let r = hub.apply_control(&room.id, "u1", &next_req, None).await.unwrap();
        assert_eq!(r.current_index, 1);
        assert_eq!(r.position_secs, 0.0);

        let prev_req = JamControlRequest {
            action: JamAction::Previous,
            position_secs: None,
            index: None,
            song_id: None,
        };
        let r = hub.apply_control(&room.id, "u1", &prev_req, None).await.unwrap();
        assert_eq!(r.current_index, 0);

        let jump_req = JamControlRequest {
            action: JamAction::Jump,
            position_secs: Some(15.5),
            index: Some(1),
            song_id: None,
        };
        let r = hub.apply_control(&room.id, "u1", &jump_req, None).await.unwrap();
        assert_eq!(r.current_index, 1);
        assert_eq!(r.position_secs, 15.5);

        let bad_jump = JamControlRequest {
            action: JamAction::Jump,
            position_secs: None,
            index: Some(5),
            song_id: None,
        };
        assert!(matches!(
            hub.apply_control(&room.id, "u1", &bad_jump, None).await,
            Err(JamError::BadRequest(_))
        ));

        // Remove track before current_index shifts current_index down to 0.
        let remove_first = JamControlRequest {
            action: JamAction::RemoveQueue,
            position_secs: None,
            index: Some(0),
            song_id: None,
        };
        let r = hub
            .apply_control(&room.id, "u1", &remove_first, None)
            .await
            .unwrap();
        assert_eq!(r.queue.len(), 1);
        assert_eq!(r.current_index, 0);
        assert_eq!(r.queue[0].id, "s2");

        // Remove last remaining track resets playback state.
        let r = hub
            .apply_control(&room.id, "u1", &remove_first, None)
            .await
            .unwrap();
        assert!(r.queue.is_empty());
        assert_eq!(r.current_index, 0);
        assert_eq!(r.position_secs, 0.0);
        assert!(!r.is_playing);

        // Queue cap at 200 tracks.
        for i in 0..MAX_QUEUE_LEN {
            hub.apply_control(
                &room.id,
                "u1",
                &add_req,
                Some(sample_song(&format!("q-{i}"), 60)),
            )
            .await
            .unwrap();
        }
        assert!(matches!(
            hub.apply_control(&room.id, "u1", &add_req, Some(sample_song("overflow", 60)))
                .await,
            Err(JamError::Conflict(_))
        ));

        // SSE stream yields initial snapshot, live update, and terminates on shutdown_tx.
        let (initial, rx) = hub.subscribe_room(&room.id).await.unwrap();
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let mut sse_stream = build_room_event_stream(initial, rx, hub.clone(), shutdown_rx);
        assert!(sse_stream.next().await.is_some());

        let pause_req = JamControlRequest {
            action: JamAction::Pause,
            position_secs: Some(5.0),
            index: None,
            song_id: None,
        };
        hub.apply_control(&room.id, "u1", &pause_req, None)
            .await
            .unwrap();
        assert!(sse_stream.next().await.is_some());

        let _ = shutdown_tx.send(true);
        assert!(sse_stream.next().await.is_none());

        // Control request deserialization check.
        let parsed: JamControlRequest =
            serde_json::from_str(r#"{"action":"addQueue","songId":"abc"}"#).unwrap();
        assert_eq!(parsed.action, JamAction::AddQueue);
        assert_eq!(parsed.song_id.as_deref(), Some("abc"));
    }
}
