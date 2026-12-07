pub mod media;
pub mod response;
pub mod routes;

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as AxumPath, RawQuery, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use tokio::sync::RwLock;

use crate::artist_art::ArtistArtService;
use crate::auth::{AuthService, AuthenticatedUser};
use crate::config::AppConfig;
use crate::db::Database;
use crate::plugins::EventBus;
use crate::scanner::LibraryScanner;
use crate::subsonic::response::{subsonic_error, ResponseFormat};

#[derive(Debug, Clone)]
pub struct NowPlayingEntry {
    pub song_id: String,
    pub user_id: String,
    pub username: String,
    pub player_name: String,
    pub updated_at_ms: u64,
}

#[derive(Clone)]
pub struct SubsonicState {
    pub db: Database,
    pub auth: AuthService,
    pub scanner: LibraryScanner,
    pub event_bus: EventBus,
    pub config: AppConfig,
    pub artist_art: Arc<ArtistArtService>,
    pub now_playing: Arc<RwLock<HashMap<String, NowPlayingEntry>>>,
}

impl SubsonicState {
    pub fn new(
        db: Database,
        auth: AuthService,
        scanner: LibraryScanner,
        event_bus: EventBus,
        config: AppConfig,
        artist_art: Arc<ArtistArtService>,
    ) -> Self {
        Self {
            db,
            auth,
            scanner,
            event_bus,
            config,
            artist_art,
            now_playing: Arc::new(RwLock::new(HashMap::new())),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SubsonicParams {
    pairs: Vec<(String, String)>,
}

impl SubsonicParams {
    pub fn from_request(raw_query: Option<&str>, body: &[u8], content_type: Option<&str>) -> Self {
        let mut pairs = Vec::new();
        if let Some(q) = raw_query {
            for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
                pairs.push((k.into_owned(), v.into_owned()));
            }
        }
        let is_form = content_type
            .map(|ct| ct.to_ascii_lowercase().contains("application/x-www-form-urlencoded"))
            .unwrap_or(!body.is_empty());
        if is_form && !body.is_empty() {
            for (k, v) in url::form_urlencoded::parse(body) {
                pairs.push((k.into_owned(), v.into_owned()));
            }
        }
        Self { pairs }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.pairs
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    pub fn get_non_empty(&self, key: &str) -> Option<&str> {
        self.get(key).map(str::trim).filter(|s| !s.is_empty())
    }

    pub fn get_all(&self, key: &str) -> Vec<String> {
        self.pairs
            .iter()
            .filter(|(k, v)| k == key && !v.trim().is_empty())
            .map(|(_, v)| v.trim().to_string())
            .collect()
    }

    pub fn get_u32(&self, key: &str) -> Option<u32> {
        self.get_non_empty(key)?.parse::<u32>().ok()
    }

    pub fn get_u64(&self, key: &str) -> Option<u64> {
        self.get_non_empty(key)?.parse::<u64>().ok()
    }

    pub fn get_usize(&self, key: &str) -> Option<usize> {
        self.get_non_empty(key)?.parse::<usize>().ok()
    }

    pub fn get_bool(&self, key: &str) -> Option<bool> {
        let v = self.get_non_empty(key)?;
        Some(v.eq_ignore_ascii_case("true") || v == "1")
    }
}

pub fn rest_router(state: SubsonicState) -> Router {
    Router::new()
        .route("/rest/{endpoint}", get(dispatch_subsonic).post(dispatch_subsonic))
        .route("/share/{id}", get(routes::public_share_page))
        .route("/share/{id}/stream/{song_id}", get(routes::public_share_stream))
        .with_state(state)
}

async fn dispatch_subsonic(
    State(state): State<SubsonicState>,
    AxumPath(endpoint): AxumPath<String>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok());
    let params = SubsonicParams::from_request(raw_query.as_deref(), &body, content_type);
    let format = ResponseFormat::from_params(params.get("f"), params.get("callback"));

    let lower_ep = endpoint.trim().to_ascii_lowercase();
    let clean_ep = lower_ep.trim_end_matches(".view");

    let user: AuthenticatedUser = match state.auth.verify_credentials(
        params.get("u"),
        params.get("t"),
        params.get("s"),
        params.get("p"),
    ) {
        Ok(u) => u,
        Err((code, msg)) => return subsonic_error(&format, code, msg),
    };

    routes::handle_endpoint(&state, clean_ep, &params, &headers, &user, &format).await
}
