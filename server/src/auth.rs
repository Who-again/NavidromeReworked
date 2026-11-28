use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::RwLock;
use url::Url;

const CACHE_TTL: Duration = Duration::from_secs(60 * 5);

#[derive(Debug, Clone)]
struct CacheEntry {
    ok: bool,
    expires_at: Instant,
}

#[derive(Clone)]
pub struct AuthVerifier {
    http: reqwest::Client,
    cache: Arc<RwLock<HashMap<String, CacheEntry>>>,
}

impl AuthVerifier {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .build()
            .expect("failed to build reqwest client");
        Self {
            http,
            cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }
}

pub fn normalize_base(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.len() >= 5 && trimmed[trimmed.len() - 5..].eq_ignore_ascii_case("/rest") {
        trimmed[..trimmed.len() - 5].to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Deserialize)]
struct SubsonicPingEnvelope {
    #[serde(rename = "subsonic-response")]
    subsonic_response: Option<SubsonicPingBody>,
}

#[derive(Debug, Deserialize)]
struct SubsonicPingBody {
    status: Option<String>,
    error: Option<SubsonicPingError>,
}

#[derive(Debug, Deserialize)]
struct SubsonicPingError {
    message: Option<String>,
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub async fn subsonic_auth_middleware(
    State(auth): State<AuthVerifier>,
    req: Request,
    next: Next,
) -> Response {
    let headers = req.headers();
    let get_h = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };

    let (Some(server_header), Some(user), Some(token), Some(salt)) = (
        get_h("x-subsonic-server"),
        get_h("x-subsonic-user"),
        get_h("x-subsonic-token"),
        get_h("x-subsonic-salt"),
    ) else {
        return json_error(StatusCode::UNAUTHORIZED, "Missing Subsonic authentication headers");
    };

    let Ok(parsed_public) = Url::parse(&server_header) else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid Subsonic server URL");
    };
    if parsed_public.scheme() != "http" && parsed_public.scheme() != "https" {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid Subsonic server URL protocol");
    }

    let internal_url = std::env::var("NAVIDROME_INTERNAL_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let verify_base = normalize_base(internal_url.as_deref().unwrap_or(parsed_public.as_str()));
    let cache_key = format!("{verify_base}::{user}::{token}::{salt}");
    let now = Instant::now();

    {
        let cache = auth.cache.read().await;
        if let Some(entry) = cache.get(&cache_key) {
            if entry.expires_at > now {
                if !entry.ok {
                    return json_error(StatusCode::UNAUTHORIZED, "Unauthorized Subsonic session");
                }
                drop(cache);
                return next.run(req).await;
            }
        }
    }

    let ping_url = format!("{verify_base}/rest/ping.view");
    let response = auth
        .http
        .get(&ping_url)
        .query(&[
            ("u", user.as_str()),
            ("t", token.as_str()),
            ("s", salt.as_str()),
            ("v", "1.16.1"),
            ("c", "NavidromeReworkedBackend"),
            ("f", "json"),
        ])
        .send()
        .await;

    let res = match response {
        Ok(r) => r,
        Err(e) => {
            return json_error(StatusCode::BAD_GATEWAY, format!("Auth check failed: {e}"));
        }
    };

    if !res.status().is_success() {
        return json_error(
            StatusCode::UNAUTHORIZED,
            format!("Navidrome verification HTTP {}", res.status().as_u16()),
        );
    }

    let body: SubsonicPingEnvelope = match res.json().await {
        Ok(b) => b,
        Err(e) => {
            return json_error(StatusCode::BAD_GATEWAY, format!("Auth check failed: {e}"));
        }
    };

    let ok = body
        .subsonic_response
        .as_ref()
        .and_then(|r| r.status.as_deref())
        == Some("ok");
    let err_msg = body
        .subsonic_response
        .and_then(|r| r.error)
        .and_then(|e| e.message)
        .unwrap_or_else(|| "Invalid Subsonic credentials".to_string());

    {
        let mut cache = auth.cache.write().await;
        if cache.len() > 256 {
            let cutoff = Instant::now();
            cache.retain(|_, v| v.expires_at > cutoff);
        }
        cache.insert(
            cache_key,
            CacheEntry {
                ok,
                expires_at: Instant::now() + CACHE_TTL,
            },
        );
    }

    if !ok {
        return json_error(StatusCode::UNAUTHORIZED, err_msg);
    }

    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::normalize_base;

    #[test]
    fn normalizes_server_base_urls() {
        assert_eq!(normalize_base("http://navidrome:4533/"), "http://navidrome:4533");
        assert_eq!(normalize_base("https://music.example.com/rest/"), "https://music.example.com");
        assert_eq!(normalize_base("https://music.example.com/REST"), "https://music.example.com");
    }
}
