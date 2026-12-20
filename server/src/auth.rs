use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::extract::{Path as AxumPath, Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use md5::{Digest as Md5Digest, Md5};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use tokio::sync::RwLock;
use url::Url;

use crate::db::{Database, InitialSetupError, RegisterError};

const REMOTE_CACHE_TTL: Duration = Duration::from_secs(60 * 5);
const MAX_REMOTE_CACHE_ENTRIES: usize = 512;
pub const SETTING_ALLOW_PUBLIC_SIGNUP: &str = "allow_public_signup";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticatedUser {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub is_admin: bool,
}

#[derive(Debug, Clone)]
struct RemoteCacheEntry {
    ok: bool,
    expires_at: Instant,
}

#[derive(Clone)]
pub struct AuthService {
    pub db: Database,
    secret_key: [u8; 32],
    internal_navidrome_url: Option<String>,
    http: reqwest::Client,
    remote_cache: Arc<RwLock<HashMap<String, RemoteCacheEntry>>>,
}

impl AuthService {
    pub fn new(
        db: Database,
        secret_key: [u8; 32],
        internal_navidrome_url: Option<String>,
    ) -> Self {
        let _ = db.migrate_plaintext_invite_codes(&secret_key);
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .build()
            .expect("failed to build reqwest client");
        Self {
            db,
            secret_key,
            internal_navidrome_url,
            http,
            remote_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn encrypt_password(&self, plaintext: &str) -> Result<String, String> {
        encrypt_secret(&self.secret_key, plaintext)
    }

    pub fn decrypt_password(&self, stored: &str) -> Result<String, String> {
        decrypt_secret(&self.secret_key, stored)
    }

    pub fn bootstrap_admin_if_empty(
        &self,
        admin_user: Option<&str>,
        admin_pass: Option<&str>,
    ) -> Result<bool, String> {
        let (Some(user), Some(pass)) = (admin_user, admin_pass) else {
            return Ok(false);
        };
        let user = user.trim();
        if user.is_empty() || pass.is_empty() {
            return Ok(false);
        }
        if self.db.user_count()? > 0 {
            return Ok(false);
        }
        let enc = self.encrypt_password(pass)?;
        match self.db.create_initial_admin_if_empty(user, &enc, None) {
            Ok(_) => Ok(true),
            Err(InitialSetupError::AlreadyInitialized) => Ok(false),
            Err(InitialSetupError::BadRequest(msg) | InitialSetupError::Internal(msg)) => Err(msg),
        }
    }

    pub fn verify_credentials(
        &self,
        username: Option<&str>,
        token: Option<&str>,
        salt: Option<&str>,
        password: Option<&str>,
    ) -> Result<AuthenticatedUser, (u16, String)> {
        let Some(uname) = username.map(str::trim).filter(|s| !s.is_empty()) else {
            return Err((10, "Required parameter 'u' is missing".to_string()));
        };

        let token = token.map(str::trim).filter(|s| !s.is_empty());
        let salt = salt.map(str::trim).filter(|s| !s.is_empty());
        let has_token = token.is_some() && salt.is_some();
        let has_pass = password.is_some();
        if !has_token && !has_pass {
            return Err((10, "Missing authentication parameter ('t'+'s' or 'p')".to_string()));
        }

        let user_rec = self
            .db
            .find_user_by_username(uname)
            .map_err(|e| (0, format!("Auth lookup error: {e}")))?
            .ok_or_else(|| (40, "Wrong username or password".to_string()))?;

        let stored_plain = self
            .decrypt_password(&user_rec.password_enc)
            .map_err(|e| (0, format!("Credential decryption error: {e}")))?;

        let valid = if let (Some(tok), Some(slt)) = (token, salt) {
            let expected = md5_hex(format!("{stored_plain}{slt}").as_bytes());
            constant_time_eq_ascii_ignore_case(tok.as_bytes(), expected.as_bytes())
        } else if let Some(raw_p) = password {
            let decoded = decode_subsonic_p_param(raw_p)
                .map_err(|_| (40, "Wrong username or password".to_string()))?;
            constant_time_eq(decoded.as_bytes(), stored_plain.as_bytes())
        } else {
            false
        };

        if !valid {
            return Err((40, "Wrong username or password".to_string()));
        }

        Ok(AuthenticatedUser {
            id: user_rec.id,
            username: user_rec.username,
            email: user_rec.email,
            is_admin: user_rec.is_admin,
        })
    }

    async fn verify_remote_fallback(
        &self,
        server_header: Option<&str>,
        user: &str,
        token: &str,
        salt: &str,
    ) -> Result<bool, String> {
        let base_raw = self
            .internal_navidrome_url
            .as_deref()
            .or(server_header)
            .ok_or_else(|| "No remote verification server configured".to_string())?;
        let parsed = Url::parse(base_raw).map_err(|_| "Invalid Subsonic server URL".to_string())?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err("Invalid Subsonic server URL protocol".to_string());
        }
        let verify_base = normalize_base(parsed.as_str());
        let cache_key = format!("{verify_base}::{user}::{token}::{salt}");
        let now = Instant::now();

        {
            let cache = self.remote_cache.read().await;
            if let Some(entry) = cache.get(&cache_key) {
                if entry.expires_at > now {
                    return Ok(entry.ok);
                }
            }
        }

        let ping_url = format!("{verify_base}/rest/ping.view");
        let res = self
            .http
            .get(&ping_url)
            .query(&[
                ("u", user),
                ("t", token),
                ("s", salt),
                ("v", "1.16.1"),
                ("c", "NavidromeReworkedBackend"),
                ("f", "json"),
            ])
            .send()
            .await
            .map_err(|e| format!("Auth check failed: {e}"))?;

        if !res.status().is_success() {
            return Ok(false);
        }

        let body: SubsonicPingEnvelope = res
            .json()
            .await
            .map_err(|e| format!("Auth check failed: {e}"))?;
        let ok = body
            .subsonic_response
            .as_ref()
            .and_then(|r| r.status.as_deref())
            == Some("ok");

        {
            let mut cache = self.remote_cache.write().await;
            let cutoff = Instant::now();
            cache.retain(|_, v| v.expires_at > cutoff);
            while cache.len() >= MAX_REMOTE_CACHE_ENTRIES {
                let Some(oldest_key) = cache
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                cache.remove(&oldest_key);
            }
            cache.insert(
                cache_key,
                RemoteCacheEntry {
                    ok,
                    expires_at: cutoff + REMOTE_CACHE_TTL,
                },
            );
        }

        Ok(ok)
    }
}

pub fn encrypt_secret(key_bytes: &[u8; 32], plaintext: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key_bytes).map_err(|e| e.to_string())?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| format!("Encryption failed: {e}"))?;
    Ok(format!(
        "v1:{}:{}",
        hex::encode(nonce_bytes),
        hex::encode(ciphertext)
    ))
}

pub fn decrypt_secret(key_bytes: &[u8; 32], stored: &str) -> Result<String, String> {
    let rest = stored
        .strip_prefix("v1:")
        .ok_or_else(|| "Unsupported credential envelope version".to_string())?;
    let (nonce_hex, ct_hex) = rest
        .split_once(':')
        .ok_or_else(|| "Malformed credential envelope".to_string())?;
    let nonce_bytes = hex::decode(nonce_hex).map_err(|_| "Invalid nonce hex".to_string())?;
    if nonce_bytes.len() != 12 {
        return Err("Invalid nonce length".to_string());
    }
    let ciphertext = hex::decode(ct_hex).map_err(|_| "Invalid ciphertext hex".to_string())?;
    let cipher = Aes256Gcm::new_from_slice(key_bytes).map_err(|e| e.to_string())?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| "Credential decryption failed".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "Credential UTF-8 decode failed".to_string())
}

pub fn keyed_lookup_hash(key_bytes: &[u8; 32], domain: &str, value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(key_bytes);
    hasher.update([0u8]);
    hasher.update(domain.as_bytes());
    hasher.update([0u8]);
    hasher.update(value.as_bytes());
    format!("h1:{}", hex::encode(hasher.finalize()))
}

pub fn hash_invite_code(key_bytes: &[u8; 32], code: &str) -> String {
    keyed_lookup_hash(key_bytes, "invite_code", &code.trim().to_ascii_uppercase())
}

pub fn decode_subsonic_p_param(raw: &str) -> Result<String, String> {
    if let Some(hex_part) = raw.strip_prefix("enc:") {
        let bytes = hex::decode(hex_part.trim()).map_err(|_| "Invalid enc hex".to_string())?;
        String::from_utf8(bytes).map_err(|_| "Invalid enc UTF-8".to_string())
    } else {
        Ok(raw.to_string())
    }
}

pub fn md5_hex(input: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(input);
    hex::encode(hasher.finalize())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = if a.len() == b.len() { 0u8 } else { 1u8 };
    for i in 0..max_len {
        let x = *a.get(i).unwrap_or(&0);
        let y = *b.get(i).unwrap_or(&0);
        diff |= std::hint::black_box(x ^ y);
    }
    std::hint::black_box(diff) == 0
}

fn constant_time_eq_ascii_ignore_case(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = if a.len() == b.len() { 0u8 } else { 1u8 };
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0).to_ascii_lowercase();
        let y = b.get(i).copied().unwrap_or(0).to_ascii_lowercase();
        diff |= std::hint::black_box(x ^ y);
    }
    std::hint::black_box(diff) == 0
}

pub fn normalize_base(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.len() >= 5
        && trimmed.is_char_boundary(trimmed.len() - 5)
        && trimmed[trimmed.len() - 5..].eq_ignore_ascii_case("/rest")
    {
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
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub async fn api_auth_middleware(
    State(auth): State<AuthService>,
    mut req: Request,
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

    let user = get_h("x-subsonic-user");
    let token = get_h("x-subsonic-token");
    let salt = get_h("x-subsonic-salt");
    let password = get_h("x-subsonic-password");
    let server_header = get_h("x-subsonic-server");

    let Some(uname) = user else {
        return json_error(StatusCode::UNAUTHORIZED, "Missing Subsonic authentication headers");
    };

    match auth.verify_credentials(
        Some(&uname),
        token.as_deref(),
        salt.as_deref(),
        password.as_deref(),
    ) {
        Ok(authed) => {
            req.extensions_mut().insert(authed);
            next.run(req).await
        }
        Err((_code, msg)) => {
            // Optional legacy fallback when NAVIDROME_INTERNAL_URL is explicitly set and user isn't local
            let is_missing_locally = matches!(auth.db.find_user_by_username(&uname), Ok(None));
            if auth.internal_navidrome_url.is_some() && is_missing_locally {
                if let (Some(tok), Some(slt)) = (token.as_deref(), salt.as_deref()) {
                    match auth
                        .verify_remote_fallback(server_header.as_deref(), &uname, tok, slt)
                        .await
                    {
                        Ok(true) => {
                            req.extensions_mut().insert(AuthenticatedUser {
                                id: format!("remote:{}", uname.to_ascii_lowercase()),
                                username: uname,
                                email: None,
                                is_admin: false,
                            });
                            return next.run(req).await;
                        }
                        Ok(false) => {
                            return json_error(StatusCode::UNAUTHORIZED, "Invalid Subsonic credentials");
                        }
                        Err(e) => {
                            return json_error(StatusCode::BAD_GATEWAY, e);
                        }
                    }
                }
            }
            json_error(StatusCode::UNAUTHORIZED, msg)
        }
    }
}

pub async fn require_admin_middleware(req: Request, next: Next) -> Response {
    let Some(user) = req.extensions().get::<AuthenticatedUser>() else {
        return json_error(StatusCode::UNAUTHORIZED, "Authentication required");
    };
    if !user.is_admin {
        return json_error(StatusCode::FORBIDDEN, "Admin privileges required");
    }
    next.run(req).await
}

// ==================== Public Auth Bootstrap & Admin User Routes ====================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupBody {
    pub username: String,
    pub password: String,
    pub email: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterBody {
    pub username: String,
    pub password: String,
    pub email: Option<String>,
    pub invite_code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMeBody {
    pub email: Option<String>,
    pub current_password: Option<String>,
    pub new_password: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminSettingsBody {
    pub allow_public_signup: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInviteBody {
    pub label: Option<String>,
    pub max_uses: Option<i64>,
    pub expires_in_hours: Option<i64>,
    pub code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateUserBody {
    pub username: String,
    pub password: String,
    pub email: Option<String>,
    #[serde(default)]
    pub is_admin: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateUserBody {
    pub password: Option<String>,
    pub email: Option<String>,
    pub is_admin: Option<bool>,
}

pub async fn auth_status_handler(State(auth): State<AuthService>) -> Response {
    let count = match auth.db.user_count() {
        Ok(c) => c,
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let allow_public_signup = auth
        .db
        .get_setting_bool(SETTING_ALLOW_PUBLIC_SIGNUP, false)
        .unwrap_or(false);
    let has_active_invites = auth.db.has_active_invite_codes().unwrap_or(false);

    Json(json!({
        "initialized": count > 0,
        "userCount": count,
        "allowPublicSignup": allow_public_signup,
        "hasActiveInvites": has_active_invites,
    }))
    .into_response()
}

pub async fn auth_setup_handler(
    State(auth): State<AuthService>,
    Json(body): Json<SetupBody>,
) -> Response {
    if body.username.trim().is_empty() || body.password.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Username and password are required");
    }

    let enc = match auth.encrypt_password(&body.password) {
        Ok(v) => v,
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let clean_email = body
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match auth
        .db
        .create_initial_admin_if_empty(&body.username, &enc, clean_email)
    {
        Ok(user) => (StatusCode::CREATED, Json(json!({ "user": user }))).into_response(),
        Err(InitialSetupError::AlreadyInitialized) => {
            json_error(StatusCode::CONFLICT, "Server is already initialized")
        }
        Err(InitialSetupError::BadRequest(msg)) => json_error(StatusCode::BAD_REQUEST, msg),
        Err(InitialSetupError::Internal(msg)) => {
            json_error(StatusCode::INTERNAL_SERVER_ERROR, msg)
        }
    }
}

pub async fn auth_register_handler(
    State(auth): State<AuthService>,
    Json(body): Json<RegisterBody>,
) -> Response {
    if body.username.trim().is_empty() || body.password.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Username and password are required");
    }

    let enc = match auth.encrypt_password(&body.password) {
        Ok(v) => v,
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    match auth.db.register_user_with_optional_invite(
        &auth.secret_key,
        &body.username,
        &enc,
        body.email.as_deref(),
        body.invite_code.as_deref(),
    ) {
        Ok(user) => (StatusCode::CREATED, Json(json!({ "user": user }))).into_response(),
        Err(RegisterError::BadRequest(msg)) => json_error(StatusCode::BAD_REQUEST, msg),
        Err(RegisterError::Forbidden(msg)) => json_error(StatusCode::FORBIDDEN, msg),
        Err(RegisterError::Conflict(msg)) => json_error(StatusCode::CONFLICT, msg),
        Err(RegisterError::Internal(msg)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

pub async fn get_me_handler(
    State(auth): State<AuthService>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
) -> Response {
    if authed.id.starts_with("remote:") {
        return Json(json!({
            "user": {
                "id": authed.id,
                "username": authed.username,
                "email": authed.email,
                "isAdmin": authed.is_admin,
                "isRemote": true,
            }
        }))
        .into_response();
    }

    match auth.db.find_user_by_id(&authed.id) {
        Ok(Some(user)) => Json(json!({ "user": user })).into_response(),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "User not found"),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn update_me_handler(
    State(auth): State<AuthService>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
    Json(body): Json<UpdateMeBody>,
) -> Response {
    if authed.id.starts_with("remote:") {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Remote accounts cannot be modified on this server",
        );
    }

    let existing = match auth.db.find_user_by_id(&authed.id) {
        Ok(Some(u)) => u,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "User not found"),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let next_pw = if let Some(ref new_pw) = body.new_password {
        if new_pw.trim().is_empty() {
            return json_error(StatusCode::BAD_REQUEST, "New password cannot be empty");
        }
        let current_plain = match auth.decrypt_password(&existing.password_enc) {
            Ok(p) => p,
            Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        let supplied = body.current_password.as_deref().unwrap_or("");
        if !constant_time_eq(supplied.as_bytes(), current_plain.as_bytes()) {
            return json_error(StatusCode::BAD_REQUEST, "Current password is incorrect");
        }
        match auth.encrypt_password(new_pw) {
            Ok(enc) => Some(enc),
            Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        }
    } else {
        None
    };

    let next_email = body.email.as_deref().map(|s| {
        let t = s.trim();
        if t.is_empty() { None } else { Some(t) }
    });

    match auth
        .db
        .update_user(&authed.id, next_pw.as_deref(), next_email, None)
    {
        Ok(Some(user)) => Json(json!({ "user": user })).into_response(),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "User not found"),
        Err(e) => json_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn get_admin_settings_handler(State(auth): State<AuthService>) -> Response {
    match auth.db.get_setting_bool(SETTING_ALLOW_PUBLIC_SIGNUP, false) {
        Ok(allow_public_signup) => {
            Json(json!({ "allowPublicSignup": allow_public_signup })).into_response()
        }
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn update_admin_settings_handler(
    State(auth): State<AuthService>,
    Json(body): Json<AdminSettingsBody>,
) -> Response {
    if let Err(e) = auth
        .db
        .set_setting_bool(SETTING_ALLOW_PUBLIC_SIGNUP, body.allow_public_signup)
    {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    Json(json!({ "allowPublicSignup": body.allow_public_signup })).into_response()
}

pub async fn list_invites_handler(State(auth): State<AuthService>) -> Response {
    match auth.db.list_invite_codes(&auth.secret_key) {
        Ok(invites) => Json(json!({ "invites": invites })).into_response(),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn create_invite_handler(
    State(auth): State<AuthService>,
    axum::Extension(authed): axum::Extension<AuthenticatedUser>,
    Json(body): Json<CreateInviteBody>,
) -> Response {
    const MAX_INVITE_EXPIRES_HOURS: i64 = 87_600;
    let expires_at = match body.expires_in_hours {
        Some(hours) if (1..=MAX_INVITE_EXPIRES_HOURS).contains(&hours) => {
            let Some(dur) = chrono::Duration::try_hours(hours) else {
                return json_error(StatusCode::BAD_REQUEST, "expiresInHours is out of range");
            };
            let Some(dt) = chrono::Utc::now().checked_add_signed(dur) else {
                return json_error(StatusCode::BAD_REQUEST, "expiresInHours is out of range");
            };
            Some(dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        }
        Some(_) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "expiresInHours must be between 1 and 87600",
            )
        }
        None => None,
    };

    match auth.db.create_invite_code(
        &auth.secret_key,
        &authed.id,
        body.label.as_deref(),
        body.max_uses,
        expires_at.as_deref(),
        body.code.as_deref(),
    ) {
        Ok(invite) => (StatusCode::CREATED, Json(json!({ "invite": invite }))).into_response(),
        Err(e) => json_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn delete_invite_handler(
    State(auth): State<AuthService>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match auth.db.delete_invite_code(&id) {
        Ok(true) => Json(json!({ "ok": true })).into_response(),
        Ok(false) => json_error(StatusCode::NOT_FOUND, "Invite code not found"),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn list_users_handler(State(auth): State<AuthService>) -> Response {
    match auth.db.list_users() {
        Ok(users) => Json(json!({ "users": users })).into_response(),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn create_user_handler(
    State(auth): State<AuthService>,
    Json(body): Json<CreateUserBody>,
) -> Response {
    if body.username.trim().is_empty() || body.password.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Username and password are required");
    }
    let enc = match auth.encrypt_password(&body.password) {
        Ok(v) => v,
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match auth
        .db
        .create_user(&body.username, &enc, body.email.as_deref(), body.is_admin)
    {
        Ok(user) => (StatusCode::CREATED, Json(json!({ "user": user }))).into_response(),
        Err(e) => json_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn update_user_handler(
    State(auth): State<AuthService>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<UpdateUserBody>,
) -> Response {
    let next_pw = match body.password {
        Some(ref pw) if !pw.is_empty() => match auth.encrypt_password(pw) {
            Ok(enc) => Some(enc),
            Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        },
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Password cannot be empty"),
        None => None,
    };

    let next_email = body.email.as_deref().map(|s| {
        let t = s.trim();
        if t.is_empty() { None } else { Some(t) }
    });

    match auth
        .db
        .update_user(&id, next_pw.as_deref(), next_email, body.is_admin)
    {
        Ok(Some(user)) => Json(json!({ "user": user })).into_response(),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "User not found"),
        Err(e) => json_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn delete_user_handler(
    State(auth): State<AuthService>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match auth.db.delete_user(&id) {
        Ok(true) => Json(json!({ "ok": true })).into_response(),
        Ok(false) => json_error(StatusCode::NOT_FOUND, "User not found"),
        Err(e) => json_error(StatusCode::BAD_REQUEST, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_base_urls() {
        assert_eq!(normalize_base("http://navidrome:4533/"), "http://navidrome:4533");
        assert_eq!(normalize_base("https://music.example.com/rest/"), "https://music.example.com");
        assert_eq!(normalize_base("https://music.example.com/REST"), "https://music.example.com");
    }

    #[test]
    fn normalizes_multibyte_base_urls_without_panic() {
        assert_eq!(normalize_base("http://a/éé"), "http://a/éé");
        assert_eq!(normalize_base("http://a/ééé"), "http://a/ééé");
        assert_eq!(normalize_base("http://a/éé/rest"), "http://a/éé");
        assert_eq!(normalize_base("http://a/éé/REST/"), "http://a/éé");
    }

    #[test]
    fn aes_gcm_encrypt_decrypt_roundtrip() {
        let key = [0x42u8; 32];
        let enc = encrypt_secret(&key, "s3cr3t-p@ss!").unwrap();
        assert!(enc.starts_with("v1:"));
        let dec = decrypt_secret(&key, &enc).unwrap();
        assert_eq!(dec, "s3cr3t-p@ss!");
        assert!(decrypt_secret(&[0x11u8; 32], &enc).is_err());
    }

    #[test]
    fn decodes_enc_hex_subsonic_password() {
        assert_eq!(decode_subsonic_p_param("plainpass").unwrap(), "plainpass");
        assert_eq!(decode_subsonic_p_param("enc:736573616d65").unwrap(), "sesame");
    }

    #[test]
    fn verifies_subsonic_tokens_and_bootstraps_admin() {
        let tmp = std::env::temp_dir().join(format!("nd-auth-test-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let auth = AuthService::new(db, [0x7au8; 32], None);

        assert!(auth
            .bootstrap_admin_if_empty(Some("admin"), Some("hunter2"))
            .unwrap());
        assert!(!auth
            .bootstrap_admin_if_empty(Some("admin2"), Some("other"))
            .unwrap());

        let salt = "abcdef1234";
        let token = md5_hex(format!("hunter2{salt}").as_bytes());

        let ok = auth
            .verify_credentials(Some("ADMIN"), Some(&token), Some(salt), None)
            .unwrap();
        assert_eq!(ok.username, "admin");
        assert!(ok.is_admin);

        let err = auth
            .verify_credentials(Some("admin"), Some("0000"), Some(salt), None)
            .unwrap_err();
        assert_eq!(err.0, 40);

        let legacy_hex = format!("enc:{}", hex::encode("hunter2"));
        let ok2 = auth
            .verify_credentials(Some("admin"), None, None, Some(&legacy_hex))
            .unwrap();
        assert_eq!(ok2.id, ok.id);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn create_invite_handler_bounds_expires_in_hours_and_uses_z_format() {
        let tmp = std::env::temp_dir().join(format!("nd-invite-test-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let auth = AuthService::new(db, [0x7au8; 32], None);
        auth.bootstrap_admin_if_empty(Some("admin"), Some("hunter2"))
            .unwrap();
        let admin_rec = auth.db.find_user_by_username("admin").unwrap().unwrap();
        let authed = AuthenticatedUser {
            id: admin_rec.id,
            username: admin_rec.username,
            email: admin_rec.email,
            is_admin: true,
        };

        let res_max = create_invite_handler(
            State(auth.clone()),
            axum::Extension(authed.clone()),
            Json(CreateInviteBody {
                label: Some("overflow".to_string()),
                max_uses: Some(1),
                expires_in_hours: Some(i64::MAX),
                code: None,
            }),
        )
        .await;
        assert_eq!(res_max.status(), StatusCode::BAD_REQUEST);

        let res_over = create_invite_handler(
            State(auth.clone()),
            axum::Extension(authed.clone()),
            Json(CreateInviteBody {
                label: Some("too-long".to_string()),
                max_uses: Some(1),
                expires_in_hours: Some(100_000),
                code: None,
            }),
        )
        .await;
        assert_eq!(res_over.status(), StatusCode::BAD_REQUEST);

        let res_zero = create_invite_handler(
            State(auth.clone()),
            axum::Extension(authed.clone()),
            Json(CreateInviteBody {
                label: Some("zero".to_string()),
                max_uses: Some(1),
                expires_in_hours: Some(0),
                code: None,
            }),
        )
        .await;
        assert_eq!(res_zero.status(), StatusCode::BAD_REQUEST);

        let res_ok = create_invite_handler(
            State(auth.clone()),
            axum::Extension(authed),
            Json(CreateInviteBody {
                label: Some("valid".to_string()),
                max_uses: Some(1),
                expires_in_hours: Some(24),
                code: None,
            }),
        )
        .await;
        assert_eq!(res_ok.status(), StatusCode::CREATED);

        let invites = auth.db.list_invite_codes(&auth.secret_key).unwrap();
        assert_eq!(invites.len(), 1);
        let expires_at = invites[0].expires_at.as_deref().unwrap();
        assert!(
            expires_at.ends_with('Z'),
            "expected Z suffix in expires_at, got {expires_at}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn invite_codes_are_encrypted_at_rest_and_legacy_rows_migrate() {
        let tmp = std::env::temp_dir().join(format!("nd-invite-enc-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let key = [0x5au8; 32];
        let auth = AuthService::new(db.clone(), key, None);
        auth.bootstrap_admin_if_empty(Some("admin"), Some("adminpass"))
            .unwrap();
        let admin = db.find_user_by_username("admin").unwrap().unwrap();

        let created = db
            .create_invite_code(&key, &admin.id, Some("vip"), Some(2), None, Some("Secret-Code-99"))
            .unwrap();
        assert_eq!(created.code, "SECRET-CODE-99");

        // Raw SQLite row must store keyed hash + AES-256-GCM ciphertext, never plaintext
        let conn = rusqlite::Connection::open(db.db_path()).unwrap();
        let (raw_code, raw_enc): (String, Option<String>) = conn
            .query_row(
                "SELECT code, code_enc FROM invite_codes WHERE id = ?1",
                rusqlite::params![created.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(raw_code.starts_with("h1:"), "expected keyed hash in code column, got {raw_code}");
        assert!(!raw_code.contains("SECRET-CODE-99"));
        let enc_val = raw_enc.expect("expected code_enc to be populated");
        assert!(enc_val.starts_with("v1:"), "expected AES-256-GCM envelope, got {enc_val}");
        assert_eq!(decrypt_secret(&key, &enc_val).unwrap(), "SECRET-CODE-99");

        // list_invite_codes decrypts cleanly
        let listed = db.list_invite_codes(&key).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].code, "SECRET-CODE-99");

        // Registration matches case-insensitively and increments use_count
        let pw_enc = auth.encrypt_password("userpass").unwrap();
        let reg = db
            .register_user_with_optional_invite(
                &key,
                "alice",
                &pw_enc,
                None,
                Some("secret-code-99"),
            )
            .unwrap();
        assert_eq!(reg.username, "alice");
        let listed_after = db.list_invite_codes(&key).unwrap();
        assert_eq!(listed_after[0].use_count, 1);

        // Manually insert a legacy plaintext row (code_enc = NULL) and verify migration
        conn.execute(
            "INSERT INTO invite_codes (id, code, code_enc, label, created_by, max_uses, use_count, expires_at, created_at)
             VALUES ('inv-legacy', 'LEGACY-PLAIN-42', NULL, 'old', ?1, 1, 0, NULL, '2026-01-01T00:00:00Z')",
            rusqlite::params![admin.id],
        )
        .unwrap();
        drop(conn);

        let migrated = db.migrate_plaintext_invite_codes(&key).unwrap();
        assert_eq!(migrated, 1);

        let conn2 = rusqlite::Connection::open(db.db_path()).unwrap();
        let (mig_code, mig_enc): (String, Option<String>) = conn2
            .query_row(
                "SELECT code, code_enc FROM invite_codes WHERE id = 'inv-legacy'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(mig_code.starts_with("h1:"));
        assert!(mig_enc.as_deref().unwrap_or("").starts_with("v1:"));
        drop(conn2);

        let reg2 = db
            .register_user_with_optional_invite(
                &key,
                "bob",
                &pw_enc,
                None,
                Some("legacy-plain-42"),
            )
            .unwrap();
        assert_eq!(reg2.username, "bob");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn remote_cache_is_bounded_to_512_entries() {
        use axum::routing::get;
        use tokio::net::TcpListener;

        let mock_app = axum::Router::new().route(
            "/rest/ping.view",
            get(|| async { Json(json!({ "subsonic-response": { "status": "ok" } })) }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let tmp = std::env::temp_dir().join(format!("nd-remote-cache-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let mock_url = format!("http://{addr}");
        let auth = AuthService::new(db, [0x7au8; 32], Some(mock_url));

        for i in 0..520 {
            let ok = auth
                .verify_remote_fallback(None, &format!("user-{i}"), "tok", "salt")
                .await
                .unwrap();
            assert!(ok);
        }

        let len = auth.remote_cache.read().await.len();
        assert!(
            len <= 512,
            "expected remote_cache to be bounded <= 512 entries, got {len}"
        );

        // Verify expired entries are pruned first and earliest-expiring entry is evicted when full
        {
            let mut cache = auth.remote_cache.write().await;
            cache.clear();
            let now = Instant::now();
            cache.insert(
                "expired".to_string(),
                RemoteCacheEntry {
                    ok: true,
                    expires_at: now - Duration::from_secs(1),
                },
            );
            for i in 0..511 {
                cache.insert(
                    format!("live-{i}"),
                    RemoteCacheEntry {
                        ok: true,
                        expires_at: now + Duration::from_secs(100 + i as u64),
                    },
                );
            }
            // Now len is 512 (1 expired + 511 live). Calling verify_remote_fallback prunes "expired" -> 511 < 512, keeps all live-*!
        }
        assert!(auth
            .verify_remote_fallback(None, "fresh-user", "tok", "salt")
            .await
            .unwrap());
        {
            let cache = auth.remote_cache.read().await;
            assert_eq!(cache.len(), 512);
            assert!(!cache.contains_key("expired"));
            assert!(cache.contains_key("live-0"));
        }

        // Next insert with all 512 live evicts live-0 (earliest expiring)
        assert!(auth
            .verify_remote_fallback(None, "evictor-user", "tok", "salt")
            .await
            .unwrap());
        {
            let cache = auth.remote_cache.read().await;
            assert_eq!(cache.len(), 512);
            assert!(!cache.contains_key("live-0"));
            assert!(cache.contains_key("live-1"));
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn verify_credentials_rejects_empty_salt_and_allows_password_when_token_empty() {
        let tmp = std::env::temp_dir().join(format!("nd-auth-salt-{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        let auth = AuthService::new(db, [7u8; 32], None);
        auth.bootstrap_admin_if_empty(Some("admin"), Some("s3cr3t!"))
            .unwrap();

        // Empty salt with unsalted MD5(password) must be rejected
        let unsalted_md5 = md5_hex(b"s3cr3t!");
        assert!(auth
            .verify_credentials(Some("admin"), Some(&unsalted_md5), Some(""), None)
            .is_err());

        // Empty t/s alongside valid p must fall through to p and succeed
        let ok = auth
            .verify_credentials(Some("admin"), Some(""), Some(""), Some("s3cr3t!"))
            .expect("expected valid password auth when t and s are empty");
        assert_eq!(ok.username, "admin");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
