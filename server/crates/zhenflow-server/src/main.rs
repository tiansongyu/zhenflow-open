#![cfg_attr(not(test), deny(clippy::unwrap_used))]

use std::sync::Arc;
use tracing::info;
use tracing_subscriber::EnvFilter;

use zhenflow_server::{
    config::AppConfig,
    provider::demo::DemoMediaProvider,
    routes::build_router,
    state::AppState,
};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("zhenflow_server=info")),
        )
        .init();

    let config = AppConfig::from_env();
    let bind_addr = config.bind_addr.clone();
    let provider = Arc::new(DemoMediaProvider::new(config.demo_stream_base_url.clone()));
    let state = AppState::new(config, provider, true)?;
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(&bind_addr).await?;
    info!("ZhenFlow Open Reference Server listening on http://{bind_addr}");
    info!("Built-in MediaProvider: cc_open_demo (Creative Commons Open Movies)");
    axum::serve(listener, app).await?;
    Ok(())
}
