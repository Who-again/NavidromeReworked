use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{Path as AxumPath, Request, State};
use axum::http::{header, Extensions, HeaderMap, HeaderValue, StatusCode, Version};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post, put};
use axum::{Json, Router};
use futures_util::stream::{self, Stream, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::{watch, Semaphore};
use tower_http::compression::predicate::{DefaultPredicate, Predicate};
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

use crate::artist_art::ArtistArtService;
use crate::auth::{
    api_auth_middleware, auth_register_handler, auth_setup_handler, auth_status_handler,
    create_invite_handler, create_user_handler, delete_invite_handler, delete_user_handler,
    get_admin_settings_handler, get_me_handler, list_invites_handler, list_users_handler,
    require_admin_middleware, update_admin_settings_handler, update_me_handler,
    update_user_handler, AuthService, AuthenticatedUser,
};
use crate::config::AppConfig;
use crate::connect::{connect_router, ConnectHub, ConnectState};
use crate::db::Database;
use crate::jam::{jam_router, JamHub, JamState};
use crate::lyrics_fetch::{lyrics_fetch_router, LyricsFetchState};
use crate::maintenance::{
    apply_persisted_runtime_settings, maintenance_router, MaintenanceState,
};
use crate::plugins::{
    list_plugins_handler, reload_plugins_handler, toggle_plugin_handler, EventBus, PluginRegistry,
};
use crate::scanner::LibraryScanner;
use crate::scrobbler::{scrobbler_router, spawn_scrobbler_listener, ScrobblerState};
use crate::smart_playlists::{smart_playlists_router, SmartPlaylistState};
use crate::stats::{library_tools_router, stats_router, StatsState};
use crate::subsonic::{rest_router, SubsonicState};
use crate::tag_editor::{tag_editor_router, TagEditorState};
use crate::waveform::{waveform_router, WaveformState};
use crate::ytdlp::{
    validate_safe_remote_url, EnqueueDownloadInput, InspectMode, JobEvent, YtdlpJobManager,
    YtdlpSystemStatus,
};

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub db: Database,
    pub auth: AuthService,
    pub scanner: LibraryScanner,
    pub artist_art: Arc<ArtistArtService>,
    pub event_bus: EventBus,
    pub plugins: PluginRegistry,
    pub jobs: YtdlpJobManager,
    pub ytdlp_lookup_sem: Arc<Semaphore>,
    pub started_at: Instant,
    pub scan_interval_tx: Arc<watch::Sender<u64>>,
    pub connect: ConnectHub,
    pub jam: JamHub,
    pub shutdown_tx: Arc<watch::Sender<bool>>,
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
    let Ok(_permit) = state.ytdlp_lookup_sem.acquire().await else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "Search service shutting down");
    };
    match state.jobs.search_with_cookies(q, limit).await {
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
    let Ok(_permit) = state.ytdlp_lookup_sem.acquire().await else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "Inspect service shutting down");
    };
    match state.jobs.inspect_with_cookies(&body.url, body.mode).await {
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
    let bad_subfolder = body.custom_subfolder.as_deref().is_some_and(|sub| {
        let trimmed = sub.trim();
        trimmed.len() > 200 || trimmed.split(['/', '\\']).filter(|s| !s.is_empty()).count() > 5
    });
    let bad_thumbnail = body.thumbnail.as_deref().is_some_and(|thumb| {
        let trimmed = thumb.trim();
        !trimmed.is_empty()
            && (trimmed.len() > 2048
                || (!trimmed.starts_with("http://") && !trimmed.starts_with("https://")))
    });
    if body.url.trim().is_empty()
        || body.artist.trim().is_empty()
        || body.artist.len() > 200
        || body
            .album_artist
            .as_deref()
            .is_some_and(|s| s.len() > 200)
        || body.album.trim().is_empty()
        || body.album.len() > 200
        || body.title.trim().is_empty()
        || body.title.len() > 200
        || bad_subfolder
        || bad_thumbnail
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
    let rx = state.jobs.subscribe();
    let initial_jobs = state
        .jobs
        .list_jobs_for_user(&authed.id, authed.is_admin)
        .await;
    let initial_data = json!({ "jobs": initial_jobs }).to_string();
    let initial_event =
        Ok::<Event, Infallible>(Event::default().event("snapshot").data(initial_data));

    let user_id = authed.id;
    let is_admin = authed.is_admin;
    let jobs_mgr = state.jobs.clone();
    let shutdown_rx = state.shutdown_tx.subscribe();
    let live_stream = stream::unfold(
        (rx, shutdown_rx, user_id, jobs_mgr),
        move |(mut rx, mut shutdown_rx, user_id, jobs_mgr)| async move {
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
                    Ok(JobEvent::Job(job)) => {
                        if !is_admin && job.owner_id != user_id {
                            continue;
                        }
                        if let Ok(data) = serde_json::to_string(&job) {
                            let ev = Ok::<Event, Infallible>(
                                Event::default().event("job").data(data),
                            );
                            return Some((ev, (rx, shutdown_rx, user_id, jobs_mgr)));
                        }
                    }
                    Ok(JobEvent::Snapshot(jobs)) => {
                        let filtered: Vec<_> = jobs
                            .into_iter()
                            .filter(|j| is_admin || j.owner_id == user_id)
                            .collect();
                        let data = json!({ "jobs": filtered }).to_string();
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("snapshot").data(data),
                        );
                        return Some((ev, (rx, shutdown_rx, user_id, jobs_mgr)));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let fresh_jobs = jobs_mgr.list_jobs_for_user(&user_id, is_admin).await;
                        let data = json!({ "jobs": fresh_jobs }).to_string();
                        let ev = Ok::<Event, Infallible>(
                            Event::default().event("snapshot").data(data),
                        );
                        return Some((ev, (rx, shutdown_rx, user_id, jobs_mgr)));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        return None;
                    }
                }
            }
        },
    );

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
    let plugins =
        PluginRegistry::new(db.clone(), &config.data_dir, &event_bus).with_secret_key(config.secret_key);
    let scanner = LibraryScanner::new(
        db.clone(),
        config.music_library_path.clone(),
        event_bus.clone(),
    );
    let artist_art = Arc::new(ArtistArtService::new(
        config.data_dir.clone(),
        config.ytdlp_path.clone(),
        config.artist_art_external_lookup,
    ));
    let jobs = YtdlpJobManager::with_runtime(
        config.music_library_path.clone(),
        config.ytdlp_path.clone(),
        config.ffmpeg_path.clone(),
        config.internal_navidrome_url.clone(),
        scanner.clone(),
        event_bus.clone(),
    )
    .with_artist_art(artist_art.clone())
    .with_archive_path(config.data_dir.join("ytdlp-archive.txt"))
    .with_cookies_paths(
        config.data_dir.join("ytdlp-cookies.enc"),
        config.ytdlp_cookies_path.clone(),
        config.secret_key,
    );

    let persisted_scan_interval = apply_persisted_runtime_settings(&db, &jobs, &artist_art);
    let initial_scan_interval = if persisted_scan_interval > 0 {
        persisted_scan_interval
    } else {
        config.scan_interval_secs
    };
    let (scan_interval_tx, _) = watch::channel(initial_scan_interval);
    let scan_interval_tx = Arc::new(scan_interval_tx);

    let (shutdown_tx, _) = watch::channel(false);
    let shutdown_tx = Arc::new(shutdown_tx);

    let started_at = Instant::now();
    let connect = ConnectHub::new();
    let jam = JamHub::new();

    if tokio::runtime::Handle::try_current().is_ok() {
        spawn_scrobbler_listener(
            db.clone(),
            config.secret_key,
            event_bus.clone(),
            shutdown_tx.subscribe(),
        );
    }

    let state = AppState {
        config: config.clone(),
        db: db.clone(),
        auth: auth.clone(),
        scanner: scanner.clone(),
        artist_art: artist_art.clone(),
        event_bus: event_bus.clone(),
        plugins: plugins.clone(),
        jobs: jobs.clone(),
        ytdlp_lookup_sem: Arc::new(Semaphore::new(4)),
        started_at,
        scan_interval_tx: scan_interval_tx.clone(),
        connect: connect.clone(),
        jam: jam.clone(),
        shutdown_tx: shutdown_tx.clone(),
    };

    let subsonic_state = SubsonicState::new(
        db.clone(),
        auth.clone(),
        scanner.clone(),
        event_bus,
        config.clone(),
        artist_art.clone(),
    );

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

    let admin_maintenance = maintenance_router(MaintenanceState {
        config: config.clone(),
        db: db.clone(),
        scanner: scanner.clone(),
        jobs,
        artist_art,
        started_at,
        scan_interval_tx,
    })
    .layer(middleware::from_fn(require_admin_middleware))
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let protected_waveform = waveform_router(WaveformState {
        db: db.clone(),
        music_root: config.music_library_path.clone(),
        ffmpeg_bin: config.ffmpeg_path.clone(),
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let protected_smart_playlists = smart_playlists_router(SmartPlaylistState { db: db.clone() })
        .layer(middleware::from_fn_with_state(
            auth.clone(),
            api_auth_middleware,
        ));

    let protected_tag_editor = tag_editor_router(TagEditorState {
        db: db.clone(),
        music_root: config.music_library_path.clone(),
        scanner,
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let protected_lyrics = lyrics_fetch_router(LyricsFetchState {
        db: db.clone(),
        music_root: config.music_library_path.clone(),
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let stats_state = StatsState { db: db.clone() };
    let protected_stats = stats_router(stats_state.clone()).layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));
    let protected_library_tools = library_tools_router(stats_state).layer(
        middleware::from_fn_with_state(auth.clone(), api_auth_middleware),
    );

    let protected_connect = connect_router(ConnectState {
        hub: connect,
        shutdown_tx: shutdown_tx.clone(),
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let protected_jam = jam_router(JamState {
        hub: jam,
        db: db.clone(),
        shutdown_tx,
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

    let protected_scrobbler = scrobbler_router(ScrobblerState {
        db,
        secret_key: config.secret_key,
    })
    .layer(middleware::from_fn_with_state(
        auth.clone(),
        api_auth_middleware,
    ));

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
        .nest("/api/admin/maintenance", admin_maintenance)
        .nest("/api/admin", admin_routes)
        .nest("/api/waveform", protected_waveform)
        .nest("/api/smart-playlists", protected_smart_playlists)
        .nest("/api/tracks", protected_tag_editor)
        .nest("/api/lyrics", protected_lyrics)
        .nest("/api/stats", protected_stats)
        .nest("/api/library", protected_library_tools)
        .nest("/api/connect", protected_connect)
        .nest("/api/jam", protected_jam)
        .nest("/api/scrobbler", protected_scrobbler)
        .route(
            "/api/{*rest}",
            any(|| async { api_error(StatusCode::NOT_FOUND, "API route not found") }),
        )
        .merge(rest_router(subsonic_state))
        .layer(CorsLayer::permissive());

    if config.serve_static && config.static_dir.exists() {
        let index_html = config.static_dir.join("index.html");
        let assets_dir = config.static_dir.join("assets");
        let serve_spa = Router::new()
            .nest_service("/assets", ServeDir::new(assets_dir))
            .fallback_service(ServeDir::new(&config.static_dir).fallback(ServeFile::new(index_html)))
            .layer(middleware::from_fn(static_cache_headers_middleware));
        app = app.fallback_service(serve_spa);
    }

    let compression = CompressionLayer::new().compress_when(
        DefaultPredicate::new().and(
            |status: StatusCode, _version: Version, headers: &HeaderMap, _ext: &Extensions| {
                if status == StatusCode::PARTIAL_CONTENT || status == StatusCode::NOT_MODIFIED {
                    return false;
                }
                if headers.contains_key(header::CONTENT_RANGE)
                    || headers.contains_key(header::CONTENT_DISPOSITION)
                {
                    return false;
                }
                if let Some(ct) = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
                    let ct_l = ct.trim().to_ascii_lowercase();
                    if ct_l.starts_with("audio/")
                        || ct_l.starts_with("video/")
                        || ct_l.starts_with("image/")
                        || ct_l.starts_with("font/")
                        || ct_l.starts_with("application/octet-stream")
                        || ct_l.starts_with("text/event-stream")
                    {
                        return false;
                    }
                }
                true
            },
        ),
    );
    app = app.layer(compression);

    Ok((app, state))
}

async fn static_cache_headers_middleware(req: Request, next: Next) -> Response {
    let is_hashed_asset = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    if res.status() == StatusCode::OK {
        let is_html = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.trim().to_ascii_lowercase().starts_with("text/html"));
        if is_html {
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        } else if is_hashed_asset {
            res.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ytdlp::{DownloadJob, JobStatus};
    use uuid::Uuid;

    #[tokio::test]
    async fn events_handler_emits_resync_snapshot_when_broadcast_lags() {
        let tmp = std::env::temp_dir().join(format!("nd-sse-lag-{}", Uuid::new_v4()));
        let config = AppConfig {
            port: 0,
            serve_static: false,
            static_dir: tmp.join("static"),
            music_library_path: tmp.join("music"),
            data_dir: tmp.join("data"),
            secret_key: [7u8; 32],
            admin_user: Some("admin".to_string()),
            admin_pass: Some("adminpass".to_string()),
            scan_on_boot: false,
            scan_interval_secs: 0,
            ytdlp_path: "yt-dlp".to_string(),
            ytdlp_cookies_path: None,
            ffmpeg_path: "ffmpeg".to_string(),
            public_url: None,
            music_folder_name: "Music".to_string(),
            internal_navidrome_url: None,
            artist_art_external_lookup: false,
        };
        let (_router, state) = build_app(config).unwrap();

        let authed = AuthenticatedUser {
            id: "u-alice".to_string(),
            username: "alice".to_string(),
            email: None,
            is_admin: false,
        };

        let response = events_handler(State(state.clone()), axum::Extension(authed)).await;
        let mut body_stream = response.into_body().into_data_stream();

        // First chunk should be the initial empty snapshot
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("initial sse chunk timeout")
            .expect("initial sse chunk missing")
            .expect("initial sse chunk error");
        let first_text = String::from_utf8_lossy(&first_chunk);
        assert!(first_text.contains("event: snapshot"));
        assert!(first_text.contains("\"jobs\":[]"));

        // Insert a job for Alice and a job for Bob, then overflow the 256-slot broadcast buffer
        let make_job = |id: &str, owner: &str| DownloadJob {
            id: id.to_string(),
            owner_id: owner.to_string(),
            url: "https://music.youtube.com/watch?v=123".to_string(),
            artist: "Artist".to_string(),
            album_artist: None,
            album: "Album".to_string(),
            title: id.to_string(),
            track_number: None,
            custom_subfolder: None,
            thumbnail: None,
            options: serde_json::from_str("{}").unwrap(),
            status: JobStatus::Downloading,
            stage: "Downloading".to_string(),
            percent: 50.0,
            speed: None,
            eta: None,
            output_path: None,
            error: None,
            created_at: 100,
            updated_at: 100,
        };

        let alice_job = make_job("alice-job-1", "u-alice");
        let bob_job = make_job("bob-job-1", "u-bob");
        state.jobs.insert_test_job(alice_job.clone()).await;
        state.jobs.insert_test_job(bob_job).await;

        for _ in 0..300 {
            state.jobs.emit_test_job(&alice_job);
        }

        // Next SSE chunk after lag MUST be a resync snapshot containing Alice's job (and NOT Bob's)
        let resync_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("expected resync snapshot after broadcast lag, timed out")
            .expect("resync sse chunk missing")
            .expect("resync sse chunk error");
        let resync_text = String::from_utf8_lossy(&resync_chunk);
        assert!(
            resync_text.contains("event: snapshot"),
            "expected resync snapshot event, got: {resync_text}"
        );
        assert!(resync_text.contains("alice-job-1"));
        assert!(!resync_text.contains("bob-job-1"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn build_app_wires_ytdlp_archive_inside_data_dir() {
        let tmp = std::env::temp_dir().join(format!("nd-app-arch-{}", Uuid::new_v4()));
        let data_dir = tmp.join("data");
        let music_dir = tmp.join("music");
        let config = AppConfig::for_test(data_dir.clone(), music_dir.clone()).unwrap();
        let (_router, state) = build_app(config).unwrap();

        let expected = data_dir.join("ytdlp-archive.txt");
        assert_eq!(state.jobs.archive_path(), Some(expected.as_path()));
        assert!(!state.jobs.archive_path().unwrap().starts_with(&music_dir));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
