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

async fn register_user(app: &axum::Router, username: &str) -> String {
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(format!(
            r#"{{"username":"{username}","password":"password123","display_name":"{username}"}}"#
        )))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    read_json(resp).await["access_token"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn home_and_catalog_visit_seed_randomization_and_determinism() {
    let app = test_app();

    // Same visit_seed yields strictly identical Home shelf ordering
    let r1 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/home?visit_seed=same-seed-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let r2 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/home?visit_seed=same-seed-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(r1["hero"]["id"], r2["hero"]["id"]);
    assert_eq!(r1["sections"][0]["items"], r2["sections"][0]["items"]);

    // `seed` alias matches `visit_seed`
    let r_alias = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/home?seed=same-seed-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(r1["hero"]["id"], r_alias["hero"]["id"]);
    assert_eq!(r1["sections"][0]["items"], r_alias["sections"][0]["items"]);

    // Different visit_seeds vary Home shelf ordering and rotate catalog slot 0
    let mut home_orders = std::collections::HashSet::new();
    let mut catalog_slot0 = std::collections::HashSet::new();
    let mut catalog_orders = std::collections::HashSet::new();
    for i in 0..24 {
        let h = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/v1/home?visit_seed=home-seed-{i}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let ids: Vec<String> = h["sections"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect();
        home_orders.insert(ids);

        let c = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/v1/catalog?sort=recommended&visit_seed=cat-seed-{i}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let c_ids: Vec<String> = c["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect();
        catalog_slot0.insert(c_ids[0].clone());
        catalog_orders.insert(c_ids);
    }
    assert!(home_orders.len() >= 6, "home shelf should rotate across visit seeds");
    assert!(catalog_orders.len() >= 6, "catalog should rotate across visit seeds");
    assert!(catalog_slot0.len() >= 2, "catalog slot 0 should not stay stuck");

    // Explicit deterministic sort (year_desc) stays invariant across visit seeds
    let det1 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/catalog?sort=year_desc&visit_seed=a")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let det2 = read_json(
        app.oneshot(
            Request::builder()
                .uri("/api/v1/catalog?sort=year_desc&visit_seed=b")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(det1["items"], det2["items"]);
}

#[tokio::test]
async fn media_detail_bundle_returns_initial_items_and_sources() {
    let app = test_app();

    // Without ?bundle=true, initial_items & initial_sources are omitted
    let plain = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/media/demo-open-anthology")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert!(plain.get("initial_items").is_none());
    assert!(plain.get("initial_sources").is_none());

    // With ?bundle=true, returns initial_items and initial_sources in single roundtrip
    let bundled = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/media/demo-open-anthology?bundle=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bundled["id"], "demo-open-anthology");
    assert_eq!(bundled["initial_items"]["seasons"].as_array().unwrap().len(), 2);
    assert_eq!(
        bundled["initial_sources"]["item_id"],
        bundled["default_item_id"]
    );
    assert!(
        !bundled["initial_sources"]["standard_sources"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // ?bundle=1 is also accepted
    let bundled_one = read_json(
        app.oneshot(
            Request::builder()
                .uri("/api/v1/media/demo-sintel?bundle=1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    assert!(bundled_one["initial_items"]["seasons"].is_array());
    assert_eq!(bundled_one["initial_sources"]["item_id"], "item-sintel-main");
}

#[tokio::test]
async fn watch_history_deduplicates_by_media_id_keeping_latest() {
    let app = test_app();
    let token = register_user(&app, "histuser").await;

    // Watch S1E1 of demo-open-anthology
    let r1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/me/progress/item-anthology-s1e1")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(r#"{"position_ms":45000,"duration_ms":596000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r1.status(), StatusCode::OK);

    tokio::time::sleep(std::time::Duration::from_millis(15)).await;

    // Watch demo-sintel
    let r2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/me/progress/item-sintel-main")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(r#"{"position_ms":90000,"duration_ms":888000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r2.status(), StatusCode::OK);

    tokio::time::sleep(std::time::Duration::from_millis(15)).await;

    // Watch S1E2 of demo-open-anthology -> should replace S1E1 in deduplicated history & move to top
    let r3 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/me/progress/item-anthology-s1e2")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(r#"{"position_ms":120000,"duration_ms":888000}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r3.status(), StatusCode::OK);

    let hist = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/me/history?limit=10")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let items = hist["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "history must deduplicate by media_id");
    assert_eq!(items[0]["media_id"], "demo-open-anthology");
    assert_eq!(items[0]["item_id"], "item-anthology-s1e2");
    assert_eq!(items[1]["media_id"], "demo-sintel");

    // Home recent_history must also be deduplicated
    let home = read_json(
        app.oneshot(
            Request::builder()
                .uri("/api/v1/home")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    let recent = home["recent_history"].as_array().unwrap();
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0]["item_id"], "item-anthology-s1e2");
}

#[tokio::test]
async fn search_history_crud_sanitization_and_guest_merge() {
    let app = test_app();
    let token = register_user(&app, "searcher").await;

    // Empty and control-char-only queries are rejected with 400
    for bad in [r#"{"query":""}"#, r#"{"query":"   \t\n "}"#, r#"{"query":"\u0000\u001b"}"#] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/search-history")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(bad))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    // Add first query (with extra whitespace & control char)
    let e1 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/search-history")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(r#"{"query":"  Tears\t\u0000of  Steel "}"#))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(e1["query"], "Tears of Steel");
    assert_eq!(e1["search_count"], 1);
    let id1 = e1["id"].as_str().unwrap().to_string();

    tokio::time::sleep(std::time::Duration::from_millis(10)).await;

    // Add second query (over 120 chars -> capped at 120)
    let long_q = "钢铁".repeat(80);
    let e2 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/search-history")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(serde_json::json!({ "query": long_q }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(e2["query"].as_str().unwrap().chars().count(), 120);
    let id2 = e2["id"].as_str().unwrap().to_string();

    tokio::time::sleep(std::time::Duration::from_millis(10)).await;

    // Upsert first query case-insensitively -> search_count increments & promoted to top
    let e1_again = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/search-history")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(r#"{"query":"tears of steel"}"#))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(e1_again["id"], id1);
    assert_eq!(e1_again["search_count"], 2);

    // Paginated list returns { items, total, has_more }
    let page1 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/me/search-history?limit=1&offset=0")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(page1["total"], 2);
    assert_eq!(page1["has_more"], true);
    assert_eq!(page1["items"][0]["id"], id1);

    let page2 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/me/search-history?limit=1&offset=1")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(page2["total"], 2);
    assert_eq!(page2["has_more"], false);
    assert_eq!(page2["items"][0]["id"], id2);

    // Delete single entry
    let del_one = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/me/search-history/{id2}"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_one.status(), StatusCode::NO_CONTENT);

    let after_del = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/me/search-history")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(after_del["total"], 1);

    // Clear all
    let del_all = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/me/search-history")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_all.status(), StatusCode::NO_CONTENT);

    let empty_list = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/me/search-history")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(empty_list["total"], 0);
    assert_eq!(empty_list["items"].as_array().unwrap().len(), 0);

    // Merge guest search_history deduplicates case-insensitively and ignores blanks
    let merge_resp = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/me/merge-guest")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(
                        r#"{"search_history":["Sintel","  sintel ","","大雄兔","\u0000"],"watchlist":[],"progress":[],"apply_preferences":false}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(merge_resp["merged_search_history"], 2);

    let merged_list = read_json(
        app.oneshot(
            Request::builder()
                .uri("/api/v1/me/search-history")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(merged_list["total"], 2);
    assert_eq!(merged_list["items"][0]["query"], "Sintel");
    assert_eq!(merged_list["items"][1]["query"], "大雄兔");
}

#[tokio::test]
async fn hot_search_and_suggest_endpoints_work() {
    let app = test_app();

    let hot1 = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/search/hot?limit=6&visit_seed=hot-seed-a")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let hot1_repeat = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/search/hot?limit=6&visit_seed=hot-seed-a")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(hot1["items"], hot1_repeat["items"]);
    assert_eq!(hot1["items"], hot1["terms"]);
    let terms = hot1["items"].as_array().unwrap();
    assert_eq!(terms.len(), 6);

    // Every hot term returned from catalog yields >= 1 search result
    for term in terms {
        let q = urlencoding::encode(term.as_str().unwrap());
        let sr = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/v1/search?q={q}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert!(
            sr["total"].as_u64().unwrap() >= 1,
            "hot term {term} should match at least one catalog item"
        );
    }

    // Different visit_seeds rotate hot search order
    let mut distinct_hot = std::collections::HashSet::new();
    for i in 0..20 {
        let h = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/v1/search/hot?limit=5&visit_seed=rot-{i}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        let list: Vec<String> = h["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        distinct_hot.insert(list);
    }
    assert!(distinct_hot.len() >= 6);

    // Search suggest returns both `suggestions` (Web/TV contract) and `items`
    let sug = read_json(
        app.oneshot(
            Request::builder()
                .uri("/api/v1/search/suggest?q=gtzl")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(sug["query"], "gtzl");
    assert_eq!(sug["suggestions"].as_array().unwrap().len(), 1);
    assert_eq!(sug["suggestions"][0]["id"], "demo-tears-of-steel");
    assert_eq!(sug["items"], sug["suggestions"]);
}

#[tokio::test]
async fn open_reference_compat_and_admin_endpoints_return_zero_404() {
    let app = test_app();

    // Shared cloud status & guest presence beacon
    let shared = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/cloud/shared-status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(shared.status(), StatusCode::OK);
    let shared_json = read_json(shared).await;
    assert_eq!(shared_json["enabled"], false);

    let guest_ping = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/guest/activity")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(guest_ping.status(), StatusCode::NO_CONTENT);

    // Source report endpoint
    let report = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/sources/demo-src-1/report")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"reason":"wrong_match"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(report.status(), StatusCode::OK);
    let report_json = read_json(report).await;
    assert_eq!(report_json["ok"], true);

    // Admin login & open-reference admin compatibility endpoints
    let login = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/auth/login")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"username":"admin","password":"admin123456"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(login.status(), StatusCode::OK);
    let login_json = read_json(login).await;
    let token = login_json["token"]
        .as_str()
        .or_else(|| login_json["access_token"].as_str())
        .unwrap()
        .to_string();

    for path in [
        "/api/v1/admin/guests",
        "/api/v1/admin/audit-logs?limit=20",
        "/api/v1/admin/cloud-accounts",
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "expected 200 for {path}");
        let body = read_json(res).await;
        if path.starts_with("/api/v1/admin/audit-logs") {
            assert!(body["audit_logs"].is_array());
        } else if path == "/api/v1/admin/guests" {
            assert!(body["recent_guests"].is_array());
        } else if path == "/api/v1/admin/cloud-accounts" {
            assert_eq!(body["shared_default"]["enabled"], false);
        }
    }

    let audit_dirty = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/sources/audit-dirty")
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(r#"{"dry_run":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(audit_dirty.status(), StatusCode::OK);
}
