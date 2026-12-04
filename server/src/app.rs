use std::convert::Infallible;
use std::time::Duration;

use axum::extract::{Path as AxumPath, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post, put};
use axum::{Json, Router};
use futures_util::stream::{self, Stream, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio_stream::wrappers::BroadcastStream;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

use crate::auth::{
    api_auth_middleware, auth_register_handler, auth_setup_handler, auth_status_handler,
    create_invite_handler, create_user_handler, delete_invite_handler, delete_user_handler,
    get_admin_settings_handler, get_me_handler, list_invites_handler, list_users_handler,
    require_admin_middleware, update_admin_settings_handler, update_me_handler,
    update_user_handler, AuthService, AuthenticatedUser,
};
use crate::config::AppConfig;
use crate::db::Database;
use crate::plugins::{
    list_plugins_handler, reload_plugins_handler, toggle_plugin_handler, EventBus, PluginRegistry,
};
use crate::scanner::LibraryScanner;
use crate::subsonic::{rest_router, SubsonicState};
use crate::ytdlp::{
    inspect_url, search_youtube, validate_safe_remote_url, EnqueueDownloadInput, InspectMode,
    JobEvent, YtdlpJobManager, YtdlpSystemStatus,
};

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub db: Database,
    pub auth: AuthService,
    pub scanner: LibraryScanner,
    pub event_bus: EventBus,
    pub plugins: PluginRegistry,
    pub jobs: YtdlpJobManager,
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

async fn health_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let counts = state.db.library_counts().unwrap_or((0, 0));
    Json(json!({
        "ok": true,
        "server": "NavidromeReworked",
        "version": "1.0.0",
        "songs": counts.0,
        "folders": counts.1
    }))
}

async fn require_ytdlp_enabled(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if !state.plugins.is_enabled("builtin.ytdlp").await {
        return api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Built-in yt-dlp plugin is currently disabled",
        );
    }
    next.run(req).await
}

async fn status_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
) -> Json<YtdlpSystemStatus> {
    let mut status = state.jobs.system_status().await;
    if !authed.is_admin {
        status.music_library_path = String::new();
        status.internal_navidrome_url = None;
    }
    Json(status)
}

async fn search_handler(
    State(state): State<AppState>,
    Json(body): Json<SearchBody>,
) -> Response {
    let q = body.query.trim();
    if q.is_empty() || q.len() > 200 {
        return api_error(StatusCode::BAD_REQUEST, "Invalid search query");
    }
    let limit = body.limit.unwrap_or(10).clamp(1, 20);
    match search_youtube(state.jobs.ytdlp_bin(), q, limit).await {
        Ok(items) => Json(json!({ "items": items })).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn inspect_handler(
    State(state): State<AppState>,
    Json(body): Json<InspectBody>,
) -> Response {
    if body.url.trim().is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "Invalid URL");
    }
    if let Err(err) = validate_safe_remote_url(&body.url).await {
        return api_error(StatusCode::BAD_REQUEST, err);
    }
    match inspect_url(state.jobs.ytdlp_bin(), &body.url, body.mode).await {
        Ok(result) => Json(result).into_response(),
        Err(err) => api_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn list_jobs_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
) -> Json<serde_json::Value> {
    let jobs = state
        .jobs
        .list_jobs_for_user(&authed.id, authed.is_admin)
        .await;
    Json(json!({ "jobs": jobs }))
}

async fn clear_jobs_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
) -> Json<serde_json::Value> {
    let cleared = state
        .jobs
        .clear_finished_for_user(&authed.id, authed.is_admin)
        .await;
    Json(json!({ "cleared": cleared }))
}

async fn download_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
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

    match state.jobs.enqueue(body, authed.id).await {
        Ok(job) => (StatusCode::ACCEPTED, Json(json!({ "job": job }))).into_response(),
        Err(err) => api_error(StatusCode::BAD_REQUEST, err),
    }
}

async fn cancel_job_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if state
        .jobs
        .cancel_for_user(&id, &authed.id, authed.is_admin)
        .await
    {
        Json(json!({ "ok": true })).into_response()
    } else {
        api_error(StatusCode::NOT_FOUND, "Job not found")
    }
}

async fn events_handler(
    State(state): State<AppState>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
) -> Response {
    let initial_jobs = state
        .jobs
        .list_jobs_for_user(&authed.id, authed.is_admin)
        .await;
    let initial_data = json!({ "jobs": initial_jobs }).to_string();
    let initial_event =
        Ok::<Event, Infallible>(Event::default().event("snapshot").data(initial_data));

    let user_id = authed.id;
    let is_admin = authed.is_admin;
    let rx = state.jobs.subscribe();
    let live_stream = BroadcastStream::new(rx).filter_map(move |msg| {
        let user_id = user_id.clone();
        async move {
            match msg {
                Ok(JobEvent::Job(job)) => {
                    if !is_admin && job.owner_id != user_id {
                        return None;
                    }
                    let data = serde_json::to_string(&job).ok()?;
                    Some(Ok::<Event, Infallible>(
                        Event::default().event("job").data(data),
                    ))
                }
                Ok(JobEvent::Snapshot(jobs)) => {
                    let filtered: Vec<_> = jobs
                        .into_iter()
                        .filter(|j| is_admin || j.owner_id == user_id)
                        .collect();
                    let data = json!({ "jobs": filtered }).to_string();
                    Some(Ok::<Event, Infallible>(
                        Event::default().event("snapshot").data(data),
                    ))
                }
                Err(_) => None,
            }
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

pub fn build_app(config: AppConfig) -> Result<(Router, AppState), String> {
    std::fs::create_dir_all(&config.data_dir)
        .map_err(|e| format!("Failed to create DATA_DIR: {e}"))?;
    std::fs::create_dir_all(&config.music_library_path)
        .map_err(|e| format!("Failed to create MUSIC_LIBRARY_PATH: {e}"))?;

    let db = Database::open(&config.data_dir)?;
    let auth = AuthService::new(
        db.clone(),
        config.secret_key,
        config.internal_navidrome_url.clone(),
    );
    let _ = auth.bootstrap_admin_if_empty(
        config.admin_user.as_deref(),
        config.admin_pass.as_deref(),
    )?;

    let event_bus = EventBus::new();
    let plugins = PluginRegistry::new(db.clone(), &config.data_dir, &event_bus);
    let scanner = LibraryScanner::new(
        db.clone(),
        config.music_library_path.clone(),
        event_bus.clone(),
    );
    let jobs = YtdlpJobManager::with_runtime(
        config.music_library_path.clone(),
        config.ytdlp_path.clone(),
        config.ffmpeg_path.clone(),
        config.internal_navidrome_url.clone(),
        scanner.clone(),
        event_bus.clone(),
    );

    let state = AppState {
        config: config.clone(),
        db: db.clone(),
        auth: auth.clone(),
        scanner: scanner.clone(),
        event_bus: event_bus.clone(),
        plugins: plugins.clone(),
        jobs,
    };

    let subsonic_state = SubsonicState::new(db, auth.clone(), scanner, event_bus, config.clone());

    let protected_ytdlp = Router::new()
        .route("/status", get(status_handler))
        .route("/search", post(search_handler))
        .route("/inspect", post(inspect_handler))
        .route("/jobs", get(list_jobs_handler).delete(clear_jobs_handler))
        .route("/download", post(download_handler))
        .route("/jobs/{id}", delete(cancel_job_handler))
        .route("/events", get(events_handler))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_ytdlp_enabled,
        ))
        .layer(middleware::from_fn_with_state(
            auth.clone(),
            api_auth_middleware,
        ))
        .with_state(state.clone());

    let admin_plugins = Router::new()
        .route("/reload", post(reload_plugins_handler))
        .route("/{id}/toggle", post(toggle_plugin_handler))
        .layer(middleware::from_fn(require_admin_middleware))
        .with_state(plugins.clone());

    let protected_plugins = Router::new()
        .route("/", get(list_plugins_handler))
        .merge(admin_plugins)
        .layer(middleware::from_fn_with_state(
            auth.clone(),
            api_auth_middleware,
        ))
        .with_state(plugins);

    let admin_routes = Router::new()
        .route("/users", get(list_users_handler).post(create_user_handler))
        .route(
            "/users/{id}",
            put(update_user_handler).delete(delete_user_handler),
        )
        .route(
            "/settings",
            get(get_admin_settings_handler).put(update_admin_settings_handler),
        )
        .route(
            "/invites",
            get(list_invites_handler).post(create_invite_handler),
        )
        .route("/invites/{id}", delete(delete_invite_handler))
        .layer(middleware::from_fn(require_admin_middleware))
        .layer(middleware::from_fn_with_state(
            auth.clone(),
            api_auth_middleware,
        ))
        .with_state(auth.clone());

    let public_auth = Router::new()
        .route("/api/auth/status", get(auth_status_handler))
        .route("/api/auth/setup", post(auth_setup_handler))
        .route("/api/auth/register", post(auth_register_handler))
        .with_state(auth.clone());

    let protected_auth = Router::new()
        .route("/api/auth/me", get(get_me_handler).put(update_me_handler))
        .layer(middleware::from_fn_with_state(
            auth.clone(),
            api_auth_middleware,
        ))
        .with_state(auth);

    let mut app = Router::new()
        .route("/api/health", get(health_handler))
        .with_state(state.clone())
        .merge(public_auth)
        .merge(protected_auth)
        .nest("/api/ytdlp", protected_ytdlp)
        .nest("/api/plugins", protected_plugins)
        .nest("/api/admin", admin_routes)
        .route(
            "/api/{*rest}",
            any(|| async { api_error(StatusCode::NOT_FOUND, "API route not found") }),
        )
        .merge(rest_router(subsonic_state))
        .layer(CorsLayer::permissive());

    if config.serve_static && config.static_dir.exists() {
        let index_html = config.static_dir.join("index.html");
        let serve_spa = ServeDir::new(&config.static_dir).fallback(ServeFile::new(index_html));
        app = app.fallback_service(serve_spa);
    }

    Ok((app, state))
}
