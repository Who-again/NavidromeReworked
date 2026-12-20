use std::path::PathBuf;

use rand::RngCore;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub port: u16,
    pub serve_static: bool,
    pub static_dir: PathBuf,
    pub music_library_path: PathBuf,
    pub data_dir: PathBuf,
    pub secret_key: [u8; 32],
    pub admin_user: Option<String>,
    pub admin_pass: Option<String>,
    pub scan_on_boot: bool,
    pub scan_interval_secs: u64,
    pub ytdlp_path: String,
    pub ytdlp_cookies_path: Option<PathBuf>,
    pub ffmpeg_path: String,
    pub public_url: Option<String>,
    pub music_folder_name: String,
    pub internal_navidrome_url: Option<String>,
    pub artist_art_external_lookup: bool,
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn absolutize_path(raw: String) -> PathBuf {
    let path = PathBuf::from(raw);
    let abs = if path.is_absolute() {
        path
    } else {
        std::env::current_dir().map(|c| c.join(&path)).unwrap_or(path)
    };
    crate::metadata::normalize_lexical(&abs)
}

pub fn resolve_port_and_static_mode() -> (u16, bool) {
    let api_port = non_empty_env("API_PORT").and_then(|s| s.parse::<u16>().ok());
    let prod_port = non_empty_env("PORT").and_then(|s| s.parse::<u16>().ok());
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

pub fn resolve_secret_key(data_dir: &PathBuf) -> Result<[u8; 32], String> {
    if let Some(raw_secret) = non_empty_env("SECRET_KEY") {
        let mut hasher = Sha256::new();
        hasher.update(raw_secret.as_bytes());
        let digest = hasher.finalize();
        let mut out = [0u8; 32];
        out.copy_from_slice(&digest);
        return Ok(out);
    }

    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to create DATA_DIR {}: {e}", data_dir.display()))?;

    let key_path = data_dir.join(".secret_key");
    let read_existing = || -> Result<[u8; 32], String> {
        let raw_hex = std::fs::read_to_string(&key_path)
            .map_err(|e| format!("Failed to read {}: {e}", key_path.display()))?;
        let trimmed = raw_hex.trim();
        if let Ok(bytes) = hex::decode(trimmed) {
            if bytes.len() == 32 {
                let mut out = [0u8; 32];
                out.copy_from_slice(&bytes);
                return Ok(out);
            }
        }
        Err(format!(
            "Invalid .secret_key in {}: expected 64 hex chars (32 bytes)",
            key_path.display()
        ))
    };

    if key_path.exists() {
        return read_existing();
    }

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let encoded = hex::encode(key);

    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    match opts.open(&key_path) {
        Ok(mut file) => {
            use std::io::Write;
            file.write_all(encoded.as_bytes())
                .map_err(|e| format!("Failed to write {}: {e}", key_path.display()))?;
            let _ = file.sync_all();
            Ok(key)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => read_existing(),
        Err(e) => Err(format!("Failed to write {}: {e}", key_path.display())),
    }
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let (port, serve_static) = resolve_port_and_static_mode();
        let static_dir = absolutize_path(non_empty_env("STATIC_DIR").unwrap_or_else(|| "dist/client".to_string()));
        let music_library_path =
            absolutize_path(non_empty_env("MUSIC_LIBRARY_PATH").unwrap_or_else(|| "./music".to_string()));
        let data_dir = absolutize_path(non_empty_env("DATA_DIR").unwrap_or_else(|| "./data".to_string()));
        let secret_key = resolve_secret_key(&data_dir)?;

        let admin_user = non_empty_env("ADMIN_USER");
        let admin_pass = non_empty_env("ADMIN_PASS");

        let scan_on_boot = !matches!(
            non_empty_env("SCAN_ON_BOOT"),
            Some(v) if v.eq_ignore_ascii_case("false") || v == "0"
        );
        let scan_interval_secs = non_empty_env("SCAN_INTERVAL_SECS")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(3600);

        let ytdlp_path = non_empty_env("YTDLP_PATH").unwrap_or_else(|| "yt-dlp".to_string());
        let ytdlp_cookies_path = non_empty_env("YTDLP_COOKIES_PATH").map(absolutize_path);
        let ffmpeg_path = non_empty_env("FFMPEG_PATH").unwrap_or_else(|| "ffmpeg".to_string());
        let public_url = non_empty_env("PUBLIC_URL").map(|s| s.trim_end_matches('/').to_string());
        let music_folder_name =
            non_empty_env("MUSIC_FOLDER_NAME").unwrap_or_else(|| "Music".to_string());
        let internal_navidrome_url = non_empty_env("NAVIDROME_INTERNAL_URL");
        let artist_art_external_lookup = !matches!(
            non_empty_env("ARTIST_ART_EXTERNAL_LOOKUP"),
            Some(v) if v.eq_ignore_ascii_case("false") || v == "0"
        );

        Ok(Self {
            port,
            serve_static,
            static_dir,
            music_library_path,
            data_dir,
            secret_key,
            admin_user,
            admin_pass,
            scan_on_boot,
            scan_interval_secs,
            ytdlp_path,
            ytdlp_cookies_path,
            ffmpeg_path,
            public_url,
            music_folder_name,
            internal_navidrome_url,
            artist_art_external_lookup,
        })
    }

    pub fn for_test(data_dir: PathBuf, music_library_path: PathBuf) -> Result<Self, String> {
        let secret_key = resolve_secret_key(&data_dir)?;
        Ok(Self {
            port: 0,
            serve_static: false,
            static_dir: data_dir.join("static"),
            music_library_path,
            data_dir,
            secret_key,
            admin_user: Some("admin".to_string()),
            admin_pass: Some("admin123".to_string()),
            scan_on_boot: false,
            scan_interval_secs: 0,
            ytdlp_path: "yt-dlp".to_string(),
            ytdlp_cookies_path: None,
            ffmpeg_path: "ffmpeg".to_string(),
            public_url: None,
            music_folder_name: "Music".to_string(),
            internal_navidrome_url: None,
            artist_art_external_lookup: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_secret_key_does_not_overwrite_corrupted_file() {
        let tmp = std::env::temp_dir().join(format!("nd-config-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let key_path = tmp.join(".secret_key");

        std::fs::write(&key_path, "corrupt-not-hex").unwrap();
        let res = resolve_secret_key(&tmp);
        let after = std::fs::read_to_string(&key_path).unwrap();
        assert!(res.is_err(), "expected Err for corrupted .secret_key, got {res:?}");
        assert_eq!(after, "corrupt-not-hex");

        std::fs::write(&key_path, "00112233").unwrap();
        let res_short = resolve_secret_key(&tmp);
        let after_short = std::fs::read_to_string(&key_path).unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(res_short.is_err(), "expected Err for short .secret_key, got {res_short:?}");
        assert_eq!(after_short, "00112233");
    }

    #[test]
    fn absolutize_path_normalizes_parent_and_cur_dir_components() {
        let normalized_parent = absolutize_path("../music".to_string());
        assert!(normalized_parent.is_absolute());
        assert!(
            !normalized_parent
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir)),
            "expected no '..' or '.' in {normalized_parent:?}"
        );

        let normalized_cur = absolutize_path("./sub/../music".to_string());
        assert!(normalized_cur.is_absolute());
        assert!(
            !normalized_cur
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir)),
            "expected no '..' or '.' in {normalized_cur:?}"
        );
    }
}
