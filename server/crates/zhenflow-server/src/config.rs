use std::env;
use std::path::PathBuf;

/// Runtime configuration for the ZhenFlow open-source reference server.
///
/// All values are read from environment variables or Docker secret files (`*_FILE`).
/// No production URLs, credentials, or third-party media sources are embedded.
#[derive(Debug, Clone)]
pub struct AppConfig {
    pub bind_addr: String,
    pub public_base_url: String,
    pub jwt_secret: String,
    pub data_dir: PathBuf,
    pub static_dir: Option<PathBuf>,
    pub allow_registration: bool,
    pub cookie_secure: bool,
    pub admin_username: String,
    pub admin_password: String,
    /// Optional custom sample media stream URL (e.g. a local LAN MP4/HLS asset)
    /// used by the built-in Creative Commons demo catalog.
    pub demo_stream_base_url: Option<String>,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let bind_addr = env::var("ZHENFLOW_BIND")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "0.0.0.0:8080".to_string());

        let public_base_url = env::var("ZHENFLOW_PUBLIC_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8080".to_string())
            .trim_end_matches('/')
            .to_string();

        let jwt_secret = read_secret("ZHENFLOW_JWT_SECRET", "ZHENFLOW_JWT_SECRET_FILE")
            .unwrap_or_else(|| "zhenflow-open-dev-secret-change-me-in-production".to_string());

        let data_dir = env::var("ZHENFLOW_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("./data"));

        let static_dir = env::var("ZHENFLOW_STATIC_DIR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from);

        let allow_registration = env::var("ZHENFLOW_ALLOW_REGISTRATION")
            .ok()
            .map(|v| !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "no"))
            .unwrap_or(true);

        let cookie_secure = env::var("ZHENFLOW_COOKIE_SECURE")
            .ok()
            .map(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or_else(|| public_base_url.starts_with("https://"));

        let admin_username = env::var("ZHENFLOW_ADMIN_USER")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "admin".to_string());

        let admin_password = read_secret("ZHENFLOW_ADMIN_PASS", "ZHENFLOW_ADMIN_PASS_FILE")
            .unwrap_or_else(|| "admin123456".to_string());

        let demo_stream_base_url = env::var("ZHENFLOW_DEMO_STREAM_URL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());

        Self {
            bind_addr,
            public_base_url,
            jwt_secret,
            data_dir,
            static_dir,
            allow_registration,
            cookie_secure,
            admin_username,
            admin_password,
            demo_stream_base_url,
        }
    }
}

fn read_secret(env_key: &str, file_env_key: &str) -> Option<String> {
    if let Ok(path) = env::var(file_env_key) {
        let trimmed = path.trim();
        if !trimmed.is_empty()
            && let Ok(raw) = std::fs::read_to_string(trimmed)
        {
            let value = raw.trim().to_string();
            if !value.is_empty() {
                return Some(value);
            }
        }
    }
    env::var(env_key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}
