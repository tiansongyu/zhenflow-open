pub mod admin;
pub mod media;
pub mod user;

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderValue, StatusCode, Uri, header},
    response::IntoResponse,
    routing::get,
};
use std::path::PathBuf;
use tower_http::cors::{Any, CorsLayer};

use crate::{auth, state::AppState};

async fn health_live() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok" }))
}

async fn health_ready(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ready",
        "provider": state.provider.provider_name(),
    }))
}

async fn spa_fallback(State(state): State<AppState>, uri: Uri) -> impl IntoResponse {
    let Some(static_root) = &state.config.static_dir else {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))],
            serde_json::json!({
                "service": "zhenflow-server",
                "mode": "api_only",
                "hint": "Start apps/web with `npm run dev` or set ZHENFLOW_STATIC_DIR to serve built web assets."
            })
            .to_string()
            .into_bytes(),
        );
    };

    let rel = uri.path().trim_start_matches('/');
    let candidate = safe_join(static_root, rel);
    if let Some(path) = candidate
        && path.is_file()
        && let Ok(bytes) = tokio::fs::read(&path).await
    {
        let mime = guess_mime(&path);
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, HeaderValue::from_static(mime))],
            bytes,
        );
    }

    let index = static_root.join("index.html");
    if let Ok(bytes) = tokio::fs::read(&index).await {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"))],
            bytes,
        );
    }

    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
        b"Not Found".to_vec(),
    )
}

fn safe_join(root: &std::path::Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.contains("..") {
        return None;
    }
    Some(root.join(rel))
}

fn guess_mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|s| s.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "json" | "webmanifest" => "application/json; charset=utf-8",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health/live", get(health_live))
        .route("/health/ready", get(health_ready))
        .merge(auth::routes())
        .merge(media::routes())
        .merge(user::routes())
        .merge(admin::routes());

    Router::new()
        .nest("/api/v1", api)
        .fallback(spa_fallback)
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any),
        )
        .with_state(state)
}
