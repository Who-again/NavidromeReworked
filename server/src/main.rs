mod auth;
mod metadata;
mod ytdlp;

use std::convert::Infallible;
use std::path::PathBuf;
use std::time::Duration;

use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::{self, Stream, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::net::TcpListener;
use tokio_stream::wrappers::BroadcastStream;
use tower_http::services::{ServeDir, ServeFile};

use crate::auth::{subsonic_auth_middleware, AuthVerifier};
use crate::ytdlp::{
    check_system_status, inspect_url, search_youtube, EnqueueDownloadInput, InspectMode, JobEvent,
    YtdlpJobManager,
};

#[derive(Clone)]
struct AppState {
    auth: AuthVerifier,
    jobs: YtdlpJobManager,
}

#[derive(Debug, Deserialize)]
struct SearchBody {
    query: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct InspectBody {
    url: String,
    #[serde(default)]
    mode: InspectMode,
}

fn api_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

async fn health_handler() -> Json<serde_json::Value> {
    Json(json!({ "ok": true }))
}

async fn status_handler() -> Json<ytdlp::YtdlpSystemStatus> {
    Json(check_system_status().await)
}

async fn search_handler(Json(body): Json<SearchBody>) -> Response {
    let q = body.query.trim();
    if q.is_empty() || q.len() > 200 {
        return api_error(StatusCode::BAD_REQUEST, "Invalid search query");
    }
    let limit = body.limit.unwrap_or(10).clamp(1, 20);
    match search_youtube(q, limit).await {
        Ok(items) => Json(json!({ "items": items })).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn inspect_handler(Json(body): Json<InspectBody>) -> Response {
    if body.url.trim().is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "Invalid URL");
    }
    match inspect_url(&body.url, body.mode).await {
        Ok(result) => Json(result).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn list_jobs_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let jobs = state.jobs.list_jobs().await;
    Json(json!({ "jobs": jobs }))
}

async fn clear_jobs_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let cleared = state.jobs.clear_finished().await;
    Json(json!({ "cleared": cleared }))
}

async fn download_handler(
    State(state): State<AppState>,
    Json(body): Json<EnqueueDownloadInput>,
) -> Response {
    if body.url.trim().is_empty()
        || body.artist.trim().is_empty()
        || body.artist.len() > 200
        || body.album.trim().is_empty()
        || body.album.len() > 200
        || body.title.trim().is_empty()
        || body.title.len() > 200
    {
        return api_error(StatusCode::BAD_REQUEST, "Invalid download payload");
    }

    match state.jobs.enqueue(body).await {
        Ok(job) => (StatusCode::ACCEPTED, Json(json!({ "job": job }))).into_response(),
        Err(err) => api_error(StatusCode::BAD_REQUEST, err),
    }
}

async fn cancel_job_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if state.jobs.cancel(&id).await {
        Json(json!({ "ok": true })).into_response()
    } else {
        api_error(StatusCode::NOT_FOUND, "Job not found")
    }
}

async fn events_handler(State(state): State<AppState>) -> Response {
    let initial_jobs = state.jobs.list_jobs().await;
    let initial_data = json!({ "jobs": initial_jobs }).to_string();
    let initial_event = Ok::<Event, Infallible>(Event::default().event("snapshot").data(initial_data));

    let rx = state.jobs.subscribe();
    let live_stream = BroadcastStream::new(rx).filter_map(|msg| async move {
        match msg {
            Ok(JobEvent::Job(job)) => {
                let data = serde_json::to_string(&job).ok()?;
                Some(Ok::<Event, Infallible>(Event::default().event("job").data(data)))
            }
            Ok(JobEvent::Snapshot(jobs)) => {
                let data = json!({ "jobs": jobs }).to_string();
                Some(Ok::<Event, Infallible>(Event::default().event("snapshot").data(data)))
            }
            Err(_) => None,
        }
    });

    let stream: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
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

fn resolve_port_and_static_mode() -> (u16, bool) {
    let api_port = std::env::var("API_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok());
    let prod_port = std::env::var("PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok());
    let node_env = std::env::var("NODE_ENV").unwrap_or_default();
    let is_dev_mode = cfg!(debug_assertions) && node_env != "production";

    let port = if let Some(p) = api_port {
        p
    } else if is_dev_mode {
        3001
    } else {
        prod_port.unwrap_or(3000)
    };

    let serve_static = match std::env::var("SERVE_STATIC") {
        Ok(v) if v.eq_ignore_ascii_case("true") || v == "1" => true,
        Ok(v) if v.eq_ignore_ascii_case("false") || v == "0" => false,
        _ => api_port.is_none() && !is_dev_mode,
    };

    (port, serve_static)
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let _ = dotenvy::dotenv();

    let state = AppState {
        auth: AuthVerifier::new(),
        jobs: YtdlpJobManager::new(),
    };

    let protected_ytdlp = Router::new()
        .route("/status", get(status_handler))
        .route("/search", post(search_handler))
        .route("/inspect", post(inspect_handler))
        .route("/jobs", get(list_jobs_handler).delete(clear_jobs_handler))
        .route("/download", post(download_handler))
        .route("/jobs/{id}", delete(cancel_job_handler))
        .route("/events", get(events_handler))
        .layer(middleware::from_fn_with_state(
            state.auth.clone(),
            subsonic_auth_middleware,
        ));

    let mut app = Router::new()
        .route("/api/health", get(health_handler))
        .nest("/api/ytdlp", protected_ytdlp)
        .with_state(state);

    let (port, serve_static) = resolve_port_and_static_mode();
    if serve_static {
        let static_dir = std::env::var("STATIC_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("dist/client"));

        if static_dir.exists() {
            let index_html = static_dir.join("index.html");
            let serve_spa = ServeDir::new(&static_dir).not_found_service(ServeFile::new(index_html));
            app = app.fallback_service(serve_spa);
        }
    }

    let addr = format!("0.0.0.0:{port}");
    let listener = TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("Failed to bind {addr}: {e}"));

    println!("NavidromeReworked Rust companion server listening on http://{addr}");

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server exited with error");
}
