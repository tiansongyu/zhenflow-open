use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use std::sync::Arc;
use tower::ServiceExt;
use zhenflow_server::{
    config::AppConfig,
    provider::demo::DemoMediaProvider,
    routes::build_router,
    state::AppState,
};

fn test_app() -> axum::Router {
    let mut cfg = AppConfig::from_env();
    cfg.cookie_secure = false;
    cfg.jwt_secret = "unit-test-secret".into();
    let provider = Arc::new(DemoMediaProvider::new(None));
    let state = AppState::new(cfg, provider, false).expect("state init");
    build_router(state)
}

async fn read_json(resp: axum::response::Response) -> serde_json::Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn home_catalog_and_pinyin_search_work() {
    let app = test_app();

    let resp = app
        .clone()
        .oneshot(Request::builder().uri("/api/v1/home").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = read_json(resp).await;
    assert!(body["hero"]["id"].as_str().is_some());
    assert!(body["sections"].as_array().unwrap().len() >= 3);

    // Pinyin initial search ("gtzl" -> 钢铁之泪 / Tears of Steel)
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/search?q=gtzl")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = read_json(resp).await;
    assert_eq!(body["total"], 1);
    assert_eq!(body["items"][0]["id"], "demo-tears-of-steel");

    // Local SVG poster & WebVTT subtitle serve cleanly
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/media/poster/sintel.svg")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers()[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .contains("image/svg+xml"));

    // External SSRF image proxy is rejected
    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/media/image-proxy?url=http://169.254.169.254/latest")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn auth_single_device_dedup_and_progress_sync() {
    let app = test_app();

    let register_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::USER_AGENT, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0")
        .header("cookie", "zf_device_id=dev-browser-1")
        .body(Body::from(
            r#"{"username":"alice","password":"password123","display_name":"Alice"}"#,
        ))
        .unwrap();
    let resp = app.clone().oneshot(register_req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let reg = read_json(resp).await;
    let token1 = reg["access_token"].as_str().unwrap().to_string();

    // Login again from the same browser fingerprint -> old session is replaced (still 1 active device)
    let login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::USER_AGENT, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0")
        .header("cookie", "zf_device_id=dev-browser-1")
        .body(Body::from(r#"{"username":"alice","password":"password123"}"#))
        .unwrap();
    let resp = app.clone().oneshot(login_req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let login = read_json(resp).await;
    let token2 = login["access_token"].as_str().unwrap().to_string();

    // Old token must now be revoked
    let old_me = Request::builder()
        .uri("/api/v1/me")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(app.clone().oneshot(old_me).await.unwrap().status(), StatusCode::UNAUTHORIZED);

    // Active sessions for alice must equal 1 with friendly device name
    let sessions_req = Request::builder()
        .uri("/api/v1/me/sessions")
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();
    let sessions_resp = app.clone().oneshot(sessions_req).await.unwrap();
    assert_eq!(sessions_resp.status(), StatusCode::OK);
    let sessions_json = read_json(sessions_resp).await;
    let sessions = sessions_json["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["device_name"], "macOS · Chrome");

    // Progress sync returns next_item_id for multi-episode anthology
    let prog_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/me/progress/item-anthology-s1e1")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::from(r#"{"position_ms":120000,"duration_ms":596000}"#))
        .unwrap();
    let prog_resp = app.clone().oneshot(prog_req).await.unwrap();
    assert_eq!(prog_resp.status(), StatusCode::OK);
    let prog = read_json(prog_resp).await;
    assert_eq!(prog["next_item_id"], "item-anthology-s1e2");

    // Playback resolve returns resume position & CC-BY demo stream
    let play_req = Request::builder()
        .method("POST")
        .uri("/api/v1/playback/resolve")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::from(r#"{"item_id":"item-anthology-s1e1"}"#))
        .unwrap();
    let play_resp = app.oneshot(play_req).await.unwrap();
    assert_eq!(play_resp.status(), StatusCode::OK);
    let plan = read_json(play_resp).await;
    assert_eq!(plan["resume_position_ms"], 120_000);
    assert_eq!(plan["delivery_mode"], "direct_stream");
}

#[tokio::test]
async fn tv_qr_device_flow_and_admin_overview() {
    let app = test_app();

    // Admin login
    let admin_login = Request::builder()
        .method("POST")
        .uri("/api/v1/admin/login")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"username":"admin","password":"admin123456"}"#))
        .unwrap();
    let resp = app.clone().oneshot(admin_login).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let admin_token = read_json(resp).await["token"].as_str().unwrap().to_string();

    // Start TV QR login for Nintendo Switch
    let start_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/tv-qr/start")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"device_name":"Nintendo Switch OLED","device_type":"switch"}"#))
        .unwrap();
    let start_json = read_json(app.clone().oneshot(start_req).await.unwrap()).await;
    let sid = start_json["session_id"].as_str().unwrap().to_string();
    let code = start_json["user_code"].as_str().unwrap().to_string();

    // Approve QR from authenticated browser
    let approve_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/tv-qr/approve")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {admin_token}"))
        .body(Body::from(format!(r#"{{"user_code":"{code}"}}"#)))
        .unwrap();
    assert_eq!(app.clone().oneshot(approve_req).await.unwrap().status(), StatusCode::OK);

    // Poll returns approved tokens
    let poll_req = Request::builder()
        .uri(format!("/api/v1/auth/tv-qr/{sid}"))
        .body(Body::empty())
        .unwrap();
    let poll_json = read_json(app.clone().oneshot(poll_req).await.unwrap()).await;
    assert_eq!(poll_json["status"], "approved");
    assert!(poll_json["access_token"].as_str().is_some());

    // Admin overview reports live online users & media counts
    let ov_req = Request::builder()
        .uri("/api/v1/admin/overview")
        .header(header::AUTHORIZATION, format!("Bearer {admin_token}"))
        .body(Body::empty())
        .unwrap();
    let ov = read_json(app.oneshot(ov_req).await.unwrap()).await;
    assert!(ov["stats"]["online_users"].as_u64().unwrap() >= 1);
    assert!(ov["stats"]["total_media"].as_u64().unwrap() >= 6);
}
