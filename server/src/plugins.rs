use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::{broadcast, RwLock, Semaphore};
use url::Url;

use crate::db::{now_iso, Database};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerEvent {
    #[serde(rename = "track.played")]
    TrackPlayed {
        song_id: String,
        user_id: String,
        username: String,
        timestamp: String,
    },
    #[serde(rename = "track.scrobbled")]
    TrackScrobbled {
        song_id: String,
        user_id: String,
        username: String,
        title: String,
        artist: String,
        album: String,
        duration: u32,
        timestamp: String,
    },
    #[serde(rename = "track.imported")]
    TrackImported {
        song_id: String,
        title: String,
        artist: String,
        album: String,
        path: String,
        timestamp: String,
    },
    #[serde(rename = "scan.completed")]
    ScanCompleted {
        song_count: usize,
        folder_count: usize,
        added_or_updated: usize,
        timestamp: String,
    },
}

impl ServerEvent {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::TrackPlayed { .. } => "track.played",
            Self::TrackScrobbled { .. } => "track.scrobbled",
            Self::TrackImported { .. } => "track.imported",
            Self::ScanCompleted { .. } => "scan.completed",
        }
    }
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<ServerEvent>,
}

impl EventBus {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(512);
        Self { tx }
    }

    pub fn emit(&self, event: ServerEvent) {
        let _ = self.tx.send(event);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerEvent> {
        self.tx.subscribe()
    }
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PluginHook {
    Webhook {
        url: String,
        #[serde(default)]
        secret: Option<String>,
        #[serde(default, rename = "timeoutMs")]
        timeout_ms: Option<u64>,
    },
    Command {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default, rename = "timeoutMs")]
        timeout_ms: Option<u64>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub hook: Option<PluginHook>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub kind: &'static str,
    pub enabled: bool,
    pub events: Vec<String>,
    pub capabilities: Vec<String>,
    pub last_triggered_at: Option<String>,
    pub last_error: Option<String>,
    pub error_count: u64,
}

#[derive(Debug, Clone)]
struct LoadedExternalPlugin {
    manifest: ExternalPluginManifest,
    plugin_dir: PathBuf,
    enabled: bool,
    last_triggered_at: Option<String>,
    last_error: Option<String>,
    error_count: u64,
}

const MAX_CONCURRENT_PLUGIN_HOOKS: usize = 8;
const MAX_PENDING_PLUGIN_DISPATCHES: usize = 64;
const MAX_PLUGIN_STDERR_BYTES: usize = 16 * 1024;

struct PendingDispatchGuard(Arc<std::sync::atomic::AtomicUsize>);

impl Drop for PendingDispatchGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub struct PluginRegistry {
    db: Database,
    plugins_dir: PathBuf,
    http: reqwest::Client,
    builtin_ytdlp_enabled: Arc<RwLock<bool>>,
    external: Arc<RwLock<HashMap<String, LoadedExternalPlugin>>>,
    hook_semaphore: Arc<Semaphore>,
    pending_dispatches: Arc<std::sync::atomic::AtomicUsize>,
    secret_key: Option<[u8; 32]>,
}

impl PluginRegistry {
    pub fn new(db: Database, data_dir: &Path, event_bus: &EventBus) -> Self {
        let plugins_dir = data_dir.join("plugins");
        let _ = std::fs::create_dir_all(&plugins_dir);
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("failed to build plugin reqwest client");

        let ytdlp_enabled = db
            .get_plugin_enabled("builtin.ytdlp")
            .ok()
            .flatten()
            .unwrap_or(true);

        let registry = Self {
            db,
            plugins_dir,
            http,
            builtin_ytdlp_enabled: Arc::new(RwLock::new(ytdlp_enabled)),
            external: Arc::new(RwLock::new(HashMap::new())),
            hook_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_PLUGIN_HOOKS)),
            pending_dispatches: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            secret_key: None,
        };

        registry.reload_sync();
        registry.spawn_dispatcher(event_bus.subscribe());
        registry
    }

    pub fn with_secret_key(mut self, secret_key: [u8; 32]) -> Self {
        self.secret_key = Some(secret_key);
        self
    }

    fn resolve_webhook_secret(&self, raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.starts_with("v1:") {
            let Some(key) = self.secret_key else {
                return Err("Plugin webhook secret decryption key is not configured".to_string());
            };
            return crate::auth::decrypt_secret(&key, trimmed);
        }
        if let Some(var_name) = trimmed.strip_prefix("env:") {
            let name = var_name.trim();
            if name.is_empty() {
                return Err("Plugin webhook secret env var name is empty".to_string());
            }
            return std::env::var(name)
                .ok()
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("Plugin webhook secret env var '{name}' is not set"));
        }
        Ok(raw.to_string())
    }

    pub async fn is_enabled(&self, plugin_id: &str) -> bool {
        if plugin_id == "builtin.ytdlp" {
            return *self.builtin_ytdlp_enabled.read().await;
        }
        self.external
            .read()
            .await
            .get(plugin_id)
            .map(|p| p.enabled)
            .unwrap_or(false)
    }

    pub fn reload_sync(&self) -> usize {
        let mut loaded = HashMap::new();
        if let Ok(entries) = std::fs::read_dir(&self.plugins_dir) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir.is_dir() {
                    continue;
                }
                let manifest_path = dir.join("plugin.json");
                if !manifest_path.is_file() {
                    continue;
                }
                let Ok(raw) = std::fs::read_to_string(&manifest_path) else {
                    continue;
                };
                let Ok(manifest) = serde_json::from_str::<ExternalPluginManifest>(&raw) else {
                    continue;
                };
                if manifest.id.trim().is_empty() || manifest.id.starts_with("builtin.") {
                    continue;
                }
                let persisted_enabled = self
                    .db
                    .get_plugin_enabled(&manifest.id)
                    .ok()
                    .flatten()
                    .unwrap_or(manifest.enabled);

                loaded.insert(
                    manifest.id.clone(),
                    LoadedExternalPlugin {
                        manifest,
                        plugin_dir: dir,
                        enabled: persisted_enabled,
                        last_triggered_at: None,
                        last_error: None,
                        error_count: 0,
                    },
                );
            }
        }

        let count = loaded.len();
        if let Ok(mut guard) = self.external.try_write() {
            *guard = loaded;
        }
        count
    }

    pub async fn reload(&self) -> usize {
        let plugins_dir = self.plugins_dir.clone();
        let db = self.db.clone();
        let mut loaded = HashMap::new();
        if let Ok(mut entries) = tokio::fs::read_dir(&plugins_dir).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let dir = entry.path();
                if !dir.is_dir() {
                    continue;
                }
                let manifest_path = dir.join("plugin.json");
                let Ok(raw) = tokio::fs::read_to_string(&manifest_path).await else {
                    continue;
                };
                let Ok(manifest) = serde_json::from_str::<ExternalPluginManifest>(&raw) else {
                    continue;
                };
                if manifest.id.trim().is_empty() || manifest.id.starts_with("builtin.") {
                    continue;
                }
                let persisted_enabled = db
                    .get_plugin_enabled(&manifest.id)
                    .ok()
                    .flatten()
                    .unwrap_or(manifest.enabled);

                loaded.insert(
                    manifest.id.clone(),
                    LoadedExternalPlugin {
                        manifest,
                        plugin_dir: dir,
                        enabled: persisted_enabled,
                        last_triggered_at: None,
                        last_error: None,
                        error_count: 0,
                    },
                );
            }
        }
        let count = loaded.len();
        *self.external.write().await = loaded;
        count
    }

    pub async fn list_plugins(&self) -> Vec<PluginInfo> {
        let ytdlp_enabled = *self.builtin_ytdlp_enabled.read().await;
        let mut list = vec![PluginInfo {
            id: "builtin.ytdlp".to_string(),
            name: "YouTube & yt-dlp Importer".to_string(),
            version: "1.0.0".to_string(),
            description: "Built-in audio importer with metadata cleaning, 1:1 cover crop, .lrc lyrics, and instant zero-scan indexing".to_string(),
            kind: "builtin",
            enabled: ytdlp_enabled,
            events: vec!["track.imported".to_string()],
            capabilities: vec![
                "yt-dlp-search".to_string(),
                "yt-dlp-inspect".to_string(),
                "yt-dlp-download".to_string(),
                "instant-index".to_string(),
            ],
            last_triggered_at: None,
            last_error: None,
            error_count: 0,
        }];

        let ext = self.external.read().await;
        let mut ext_items: Vec<PluginInfo> = ext
            .values()
            .map(|p| PluginInfo {
                id: p.manifest.id.clone(),
                name: p.manifest.name.clone(),
                version: p.manifest.version.clone(),
                description: p.manifest.description.clone().unwrap_or_default(),
                kind: match p.manifest.hook {
                    Some(PluginHook::Webhook { .. }) => "webhook",
                    Some(PluginHook::Command { .. }) => "command",
                    None => "manifest",
                },
                enabled: p.enabled,
                events: p.manifest.events.clone(),
                capabilities: p.manifest.events.clone(),
                last_triggered_at: p.last_triggered_at.clone(),
                last_error: p.last_error.clone(),
                error_count: p.error_count,
            })
            .collect();
        ext_items.sort_by(|a, b| a.id.cmp(&b.id));
        list.extend(ext_items);
        list
    }

    pub async fn toggle_plugin(&self, plugin_id: &str, enabled: Option<bool>) -> Result<bool, String> {
        if plugin_id == "builtin.ytdlp" {
            let mut guard = self.builtin_ytdlp_enabled.write().await;
            let next = enabled.unwrap_or(!*guard);
            self.db.set_plugin_enabled("builtin.ytdlp", next)?;
            *guard = next;
            return Ok(next);
        }

        let mut ext = self.external.write().await;
        let Some(plugin) = ext.get_mut(plugin_id) else {
            return Err("Plugin not found".to_string());
        };
        let next = enabled.unwrap_or(!plugin.enabled);
        self.db.set_plugin_enabled(plugin_id, next)?;
        plugin.enabled = next;
        Ok(next)
    }

    fn spawn_dispatcher(&self, mut rx: broadcast::Receiver<ServerEvent>) {
        let registry = self.clone();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(event) => {
                        registry.dispatch_event(event).await;
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    async fn dispatch_event(&self, event: ServerEvent) {
        let ev_name = event.event_name();
        let targets: Vec<(String, PluginHook, PathBuf)> = {
            let ext = self.external.read().await;
            ext.iter()
                .filter(|(_, p)| {
                    p.enabled
                        && (p.manifest.events.is_empty()
                            || p.manifest.events.iter().any(|e| e == "*" || e == ev_name))
                })
                .filter_map(|(id, p)| {
                    p.manifest
                        .hook
                        .clone()
                        .map(|h| (id.clone(), h, p.plugin_dir.clone()))
                })
                .collect()
        };

        for (plugin_id, hook, plugin_dir) in targets {
            let prev = self
                .pending_dispatches
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if prev >= MAX_PENDING_PLUGIN_DISPATCHES {
                self.pending_dispatches
                    .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                continue;
            }
            let pending_guard = PendingDispatchGuard(self.pending_dispatches.clone());
            let reg = self.clone();
            let ev = event.clone();
            tokio::spawn(async move {
                let _pending = pending_guard;
                let Ok(_permit) = reg.hook_semaphore.acquire().await else {
                    return;
                };
                if !reg.is_enabled(&plugin_id).await {
                    return;
                }
                let res = reg.execute_hook(&hook, &plugin_dir, &ev).await;
                let mut ext = reg.external.write().await;
                if let Some(p) = ext.get_mut(&plugin_id) {
                    p.last_triggered_at = Some(now_iso());
                    match res {
                        Ok(()) => p.last_error = None,
                        Err(e) => {
                            p.error_count += 1;
                            p.last_error = Some(e);
                        }
                    }
                }
            });
        }
    }

    async fn execute_hook(
        &self,
        hook: &PluginHook,
        plugin_dir: &Path,
        event: &ServerEvent,
    ) -> Result<(), String> {
        let payload = serde_json::to_value(event).map_err(|e| e.to_string())?;
        match hook {
            PluginHook::Webhook {
                url,
                secret,
                timeout_ms,
            } => {
                let parsed = Url::parse(url.trim()).map_err(|_| "Invalid webhook URL".to_string())?;
                if parsed.scheme() != "http" && parsed.scheme() != "https" {
                    return Err("Webhook URL must be http or https".to_string());
                }
                let timeout = Duration::from_millis(timeout_ms.unwrap_or(5000).clamp(200, 30_000));
                let mut req = self.http.post(parsed).timeout(timeout).json(&payload);
                if let Some(sec) = secret.as_deref().filter(|s| !s.is_empty()) {
                    let resolved = self.resolve_webhook_secret(sec)?;
                    req = req.header("X-Plugin-Secret", resolved);
                }
                let res = req.send().await.map_err(|e| format!("Webhook request error: {e}"))?;
                if !res.status().is_success() {
                    return Err(format!("Webhook returned HTTP {}", res.status().as_u16()));
                }
                Ok(())
            }
            PluginHook::Command {
                command,
                args,
                timeout_ms,
            } => {
                let resolved_cmd = resolve_plugin_command(plugin_dir, command)?;
                let mut cmd = Command::new(&resolved_cmd);
                cmd.args(args)
                    .current_dir(plugin_dir)
                    .kill_on_drop(true)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped());
                #[cfg(windows)]
                {
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }

                let bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
                let mut child = cmd
                    .spawn()
                    .map_err(|e| format!("Failed to spawn plugin command: {e}"))?;
                let stdin = child.stdin.take();
                let stderr = child.stderr.take();
                let timeout = Duration::from_millis(timeout_ms.unwrap_or(10_000).clamp(500, 60_000));

                let run_fut = async {
                    let write_fut = async {
                        if let Some(mut s) = stdin {
                            let _ = s.write_all(&bytes).await;
                            let _ = s.shutdown().await;
                        }
                    };
                    let stderr_fut = async {
                        use tokio::io::AsyncReadExt;
                        let mut captured = Vec::new();
                        if let Some(mut err_pipe) = stderr {
                            let mut buf = [0u8; 4096];
                            loop {
                                match err_pipe.read(&mut buf).await {
                                    Ok(0) | Err(_) => break,
                                    Ok(n) => {
                                        let remaining =
                                            MAX_PLUGIN_STDERR_BYTES.saturating_sub(captured.len());
                                        if remaining > 0 {
                                            captured.extend_from_slice(&buf[..n.min(remaining)]);
                                        }
                                    }
                                }
                            }
                        }
                        captured
                    };
                    let (_, stderr_bytes) = tokio::join!(write_fut, stderr_fut);
                    let status = child
                        .wait()
                        .await
                        .map_err(|e| format!("Plugin command failed: {e}"))?;
                    Ok::<_, String>((status, stderr_bytes))
                };

                let (status, stderr_bytes) = tokio::time::timeout(timeout, run_fut)
                    .await
                    .map_err(|_| "Plugin command timed out".to_string())??;
                if !status.success() {
                    let err_txt = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
                    return Err(if err_txt.is_empty() {
                        format!("Plugin command exited with {:?}", status.code())
                    } else {
                        err_txt
                    });
                }
                Ok(())
            }
        }
    }
}

fn resolve_plugin_command(plugin_dir: &Path, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty plugin command".to_string());
    }
    let p = Path::new(trimmed);
    if trimmed.contains('/') || trimmed.contains('\\') {
        if p.components().any(|c| matches!(c, Component::ParentDir)) {
            return Err("Plugin command path cannot contain '..'".to_string());
        }
        let joined = if p.is_absolute() {
            p.to_path_buf()
        } else {
            plugin_dir.join(p)
        };
        if !p.is_absolute() && !joined.starts_with(plugin_dir) {
            return Err("Plugin command escapes plugin directory".to_string());
        }
        Ok(joined.to_string_lossy().into_owned())
    } else {
        // Bare executable resolved on PATH directly with shell=false
        Ok(trimmed.to_string())
    }
}

// ==================== HTTP Handlers ====================

#[derive(Debug, Deserialize)]
pub struct ToggleBody {
    pub enabled: Option<bool>,
}

pub async fn list_plugins_handler(State(plugins): State<PluginRegistry>) -> Json<serde_json::Value> {
    let items = plugins.list_plugins().await;
    Json(json!({ "plugins": items }))
}

pub async fn reload_plugins_handler(State(plugins): State<PluginRegistry>) -> Json<serde_json::Value> {
    let external_count = plugins.reload().await;
    let items = plugins.list_plugins().await;
    Json(json!({ "reloaded": true, "externalCount": external_count, "plugins": items }))
}

pub async fn toggle_plugin_handler(
    State(plugins): State<PluginRegistry>,
    AxumPath(id): AxumPath<String>,
    body: Option<Json<ToggleBody>>,
) -> Response {
    let requested = body.and_then(|b| b.enabled);
    match plugins.toggle_plugin(&id, requested).await {
        Ok(enabled) => Json(json!({ "id": id, "enabled": enabled })).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn rejects_parent_traversal_in_plugin_commands() {
        let dir = PathBuf::from("/tmp/plugins/demo");
        assert!(resolve_plugin_command(&dir, "../evil.sh").is_err());
        assert_eq!(resolve_plugin_command(&dir, "python3").unwrap(), "python3");
    }

    #[tokio::test]
    async fn dispatch_event_caps_concurrent_hook_executions() {
        let tmp = std::env::temp_dir().join(format!("nd-plugins-sem-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let event_bus = EventBus::new();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_in_flight = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));

        let in_flight_srv = in_flight.clone();
        let max_in_flight_srv = max_in_flight.clone();
        let completed_srv = completed.clone();
        let srv_handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let cur_in_flight = in_flight_srv.clone();
                let cur_max = max_in_flight_srv.clone();
                let cur_done = completed_srv.clone();
                tokio::spawn(async move {
                    let prev = cur_in_flight.fetch_add(1, Ordering::SeqCst);
                    let active = prev + 1;
                    cur_max.fetch_max(active, Ordering::SeqCst);

                    let mut buf = [0u8; 1024];
                    let _ = socket.read(&mut buf).await;
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    let _ = socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                        .await;
                    let _ = socket.shutdown().await;

                    cur_in_flight.fetch_sub(1, Ordering::SeqCst);
                    cur_done.fetch_add(1, Ordering::SeqCst);
                });
            }
        });

        let plugin_dir = tmp.join("plugins").join("slow-hook");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(
            plugin_dir.join("plugin.json"),
            serde_json::json!({
                "id": "test.slow_hook",
                "name": "Slow Hook",
                "events": ["track.played"],
                "enabled": true,
                "hook": {
                    "type": "webhook",
                    "url": format!("http://{addr}/hook"),
                    "timeoutMs": 5000
                }
            })
            .to_string(),
        )
        .unwrap();

        let registry = PluginRegistry::new(db, &tmp, &event_bus);
        assert_eq!(registry.reload().await, 1);

        let total_events = 20usize;
        for i in 0..total_events {
            registry
                .dispatch_event(ServerEvent::TrackPlayed {
                    song_id: format!("so-{i}"),
                    user_id: "u-1".to_string(),
                    username: "tester".to_string(),
                    timestamp: now_iso(),
                })
                .await;
        }

        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while completed.load(Ordering::SeqCst) < total_events {
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for webhook dispatches (completed={})",
                completed.load(Ordering::SeqCst)
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let observed_max = max_in_flight.load(Ordering::SeqCst);
        assert!(
            observed_max <= MAX_CONCURRENT_PLUGIN_HOOKS,
            "expected max concurrent hook executions <= {MAX_CONCURRENT_PLUGIN_HOOKS}, got {observed_max}"
        );
        assert!(observed_max >= 1);
        assert_eq!(
            registry.hook_semaphore.available_permits(),
            MAX_CONCURRENT_PLUGIN_HOOKS
        );

        srv_handle.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn resolve_webhook_secret_supports_aes_gcm_env_and_literal() {
        let tmp = std::env::temp_dir().join(format!("nd-plugin-sec-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let bus = EventBus::new();
        let key = [0x99u8; 32];
        let registry = PluginRegistry::new(db, &tmp, &bus).with_secret_key(key);

        // AES-256-GCM encrypted envelope
        let enc = crate::auth::encrypt_secret(&key, "hook-s3cr3t!").unwrap();
        assert_eq!(registry.resolve_webhook_secret(&enc).unwrap(), "hook-s3cr3t!");

        // Wrong key fails cleanly
        let wrong_enc = crate::auth::encrypt_secret(&[0x11u8; 32], "hook-s3cr3t!").unwrap();
        assert!(registry.resolve_webhook_secret(&wrong_enc).is_err());

        // Environment variable indirection
        let var_name = format!("NR_TEST_PLUGIN_SECRET_{}", uuid::Uuid::new_v4().simple());
        std::env::set_var(&var_name, "env-secret-value");
        assert_eq!(
            registry
                .resolve_webhook_secret(&format!("env:{var_name}"))
                .unwrap(),
            "env-secret-value"
        );
        std::env::remove_var(&var_name);
        assert!(registry
            .resolve_webhook_secret(&format!("env:{var_name}"))
            .is_err());

        // Backward-compatible literal
        assert_eq!(
            registry.resolve_webhook_secret("plain-token").unwrap(),
            "plain-token"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
