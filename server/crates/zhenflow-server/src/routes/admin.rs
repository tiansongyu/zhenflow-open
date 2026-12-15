use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{delete, get, post},
};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::{
    auth::{hash_password, issue_access_token, require_admin, sha256_hex, verify_password},
    domain::UserPreferences,
    error::{AppError, AppResult},
    state::{AppState, StoredSession, StoredUser},
};

#[derive(Debug, Deserialize)]
struct AdminLoginReq {
    username: String,
    password: String,
}

#[derive(Debug, Deserialize)]
struct CreateUserReq {
    username: String,
    password: String,
    display_name: Option<String>,
    role: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PatchUserReq {
    display_name: Option<String>,
    role: Option<String>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ResetPassReq {
    new_password: String,
}

#[derive(Debug, Deserialize, Default)]
struct SessionsQuery {
    active_only: Option<bool>,
    online_only: Option<bool>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
struct AdminSessionDto {
    id: Uuid,
    user_id: Uuid,
    username: String,
    display_name: String,
    device_name: String,
    device_type: String,
    ip_address: Option<String>,
    expires_at: chrono::DateTime<Utc>,
    revoked_at: Option<chrono::DateTime<Utc>>,
    last_used_at: chrono::DateTime<Utc>,
    created_at: chrono::DateTime<Utc>,
    is_active: bool,
    is_online: bool,
}

async fn admin_login(
    State(state): State<AppState>,
    Json(req): Json<AdminLoginReq>,
) -> AppResult<Json<serde_json::Value>> {
    let mut store = state.store.write().await;
    let idx = store
        .users
        .iter()
        .position(|u| u.username.eq_ignore_ascii_case(req.username.trim()) && u.role == "admin")
        .ok_or_else(|| AppError::Unauthorized("invalid admin credentials".into()))?;
    if !verify_password(&req.password, &store.users[idx].password_hash) {
        return Err(AppError::Unauthorized("invalid admin credentials".into()));
    }
    let now = Utc::now();
    store.users[idx].last_login_at = Some(now);
    let user = store.users[idx].clone();
    let sid = Uuid::now_v7();
    let refresh_raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let token = issue_access_token(&state.config.jwt_secret, user.id, sid, &user.role)?;
    store.sessions.push(StoredSession {
        id: sid,
        user_id: user.id,
        refresh_token_hash: sha256_hex(&refresh_raw),
        device_name: "Admin Portal".into(),
        device_type: "web".into(),
        device_fingerprint: Some("admin-portal".into()),
        ip_address: None,
        expires_at: now + Duration::days(30),
        revoked_at: None,
        last_used_at: now,
        created_at: now,
    });
    drop(store);
    state.save().await;

    let admin_actor = serde_json::json!({
        "username": user.username,
        "display_name": user.display_name,
        "source": "admin_account",
        "actor_user_id": user.id
    });
    Ok(Json(serde_json::json!({
        "token": token,
        "access_token": token,
        "admin": admin_actor,
        "actor": admin_actor
    })))
}

async fn admin_logout() -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn admin_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_admin(&state, &headers).await?;
    let admin_actor = serde_json::json!({
        "username": ctx.user.username,
        "display_name": ctx.user.display_name,
        "source": "admin_account",
        "actor_user_id": ctx.user.id
    });
    Ok(Json(serde_json::json!({
        "admin": admin_actor,
        "username": ctx.user.username,
        "display_name": ctx.user.display_name,
        "source": "admin_account",
        "actor_user_id": ctx.user.id
    })))
}

fn summarize_user(u: &StoredUser, store: &crate::state::PersistedStore) -> serde_json::Value {
    let now = Utc::now();
    let active_sessions = store
        .sessions
        .iter()
        .filter(|s| s.user_id == u.id && s.revoked_at.is_none() && s.expires_at > now)
        .count();
    let total_sessions = store.sessions.iter().filter(|s| s.user_id == u.id).count();
    let history_cnt = store.history.iter().filter(|h| h.user_id == u.id).count();
    let wl_cnt = store.watchlist.iter().filter(|w| w.user_id == u.id).count();
    serde_json::json!({
        "id": u.id,
        "username": u.username,
        "display_name": u.display_name,
        "avatar_color": u.avatar_color,
        "role": u.role,
        "status": u.status,
        "last_login_at": u.last_login_at,
        "created_at": u.created_at,
        "updated_at": u.updated_at,
        "active_session_count": active_sessions,
        "total_session_count": total_sessions,
        "cloud_account_count": 0,
        "has_vip_quark": false,
        "sandbox_used_bytes": 0,
        "watch_history_count": history_cnt,
        "watchlist_count": wl_cnt
    })
}

async fn admin_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let (total_media, total_sources) = state.provider.stats().await;
    let store = state.store.read().await;
    let now = Utc::now();
    let online_cutoff = now - Duration::minutes(15);
    let dau_cutoff = now - Duration::hours(24);

    let active_sessions_vec: Vec<&StoredSession> = store
        .sessions
        .iter()
        .filter(|s| s.revoked_at.is_none() && s.expires_at > now)
        .collect();
    let online_sessions_vec: Vec<&StoredSession> = active_sessions_vec
        .iter()
        .copied()
        .filter(|s| s.last_used_at >= online_cutoff)
        .collect();
    let online_users: HashSet<Uuid> = online_sessions_vec.iter().map(|s| s.user_id).collect();
    let dau_users: HashSet<Uuid> = store
        .sessions
        .iter()
        .filter(|s| s.last_used_at >= dau_cutoff)
        .map(|s| s.user_id)
        .collect();

    let mut device_map: HashMap<String, (usize, usize, usize)> = HashMap::new();
    for s in &store.sessions {
        let entry = device_map.entry(s.device_type.clone()).or_insert((0, 0, 0));
        entry.2 += 1;
        let is_active = s.revoked_at.is_none() && s.expires_at > now;
        if is_active {
            entry.1 += 1;
            if s.last_used_at >= online_cutoff {
                entry.0 += 1;
            }
        }
    }
    let device_breakdown: Vec<serde_json::Value> = device_map
        .into_iter()
        .map(|(device_type, (online_count, active_count, total_count))| {
            serde_json::json!({
                "device_type": device_type,
                "online_count": online_count,
                "active_count": active_count,
                "total_count": total_count
            })
        })
        .collect();

    let recent_users: Vec<serde_json::Value> = store
        .users
        .iter()
        .take(10)
        .map(|u| summarize_user(u, &store))
        .collect();

    Ok(Json(serde_json::json!({
        "stats": {
            "total_users": store.users.len(),
            "active_users": store.users.iter().filter(|u| u.status == "active").count(),
            "disabled_users": store.users.iter().filter(|u| u.status != "active").count(),
            "admin_users": store.users.iter().filter(|u| u.role == "admin").count(),
            "active_sessions": active_sessions_vec.len(),
            "online_users": online_users.len(),
            "online_sessions": online_sessions_vec.len(),
            "dau_users": dau_users.len(),
            "total_cloud_accounts": 0,
            "active_cloud_accounts": 0,
            "vip_cloud_accounts": 0,
            "total_sandbox_bytes": 0,
            "total_watch_history": store.history.len(),
            "total_watchlist": store.watchlist.len(),
            "total_media": total_media,
            "total_sources": total_sources
        },
        "device_breakdown": device_breakdown,
        "recent_users": recent_users,
        "recent_audits": store.audits.iter().take(20).collect::<Vec<_>>()
    })))
}

async fn admin_list_users(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let store = state.store.read().await;
    let users: Vec<_> = store.users.iter().map(|u| summarize_user(u, &store)).collect();
    Ok(Json(serde_json::json!({ "users": users, "total": users.len() })))
}

async fn admin_create_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateUserReq>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_admin(&state, &headers).await?;
    let username = req.username.trim().to_string();
    if username.len() < 3 {
        return Err(AppError::BadRequest("username too short".into()));
    }
    let password_hash = hash_password(&req.password)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let now = Utc::now();

    let summary = {
        let mut store = state.store.write().await;
        if store.users.iter().any(|u| u.username.eq_ignore_ascii_case(&username)) {
            return Err(AppError::Conflict("username already exists".into()));
        }
        let user = StoredUser {
            id: Uuid::now_v7(),
            username: username.clone(),
            display_name: req.display_name.unwrap_or_else(|| username.clone()),
            avatar_color: "#38BDF8".into(),
            role: req.role.unwrap_or_else(|| "member".into()),
            status: "active".into(),
            password_hash,
            preferences: UserPreferences::default(),
            last_login_at: None,
            created_at: now,
            updated_at: now,
        };
        let uid = user.id;
        store.users.push(user.clone());
        AppState::record_audit(
            &mut store,
            Some(&ctx.user),
            "admin.user.create",
            "user",
            Some(uid.to_string()),
            serde_json::json!({ "username": username }),
        );
        summarize_user(&user, &store)
    };
    state.save().await;
    Ok(Json(summary))
}

async fn admin_user_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let store = state.store.read().await;
    let user = store
        .users
        .iter()
        .find(|u| u.id == id)
        .ok_or_else(|| AppError::NotFound("user not found".into()))?;
    let now = Utc::now();
    let online_cutoff = now - Duration::minutes(15);

    let sessions: Vec<AdminSessionDto> = store
        .sessions
        .iter()
        .filter(|s| s.user_id == id)
        .map(|s| {
            let is_active = s.revoked_at.is_none() && s.expires_at > now;
            AdminSessionDto {
                id: s.id,
                user_id: s.user_id,
                username: user.username.clone(),
                display_name: user.display_name.clone(),
                device_name: s.device_name.clone(),
                device_type: s.device_type.clone(),
                ip_address: s.ip_address.clone(),
                expires_at: s.expires_at,
                revoked_at: s.revoked_at,
                last_used_at: s.last_used_at,
                created_at: s.created_at,
                is_active,
                is_online: is_active && s.last_used_at >= online_cutoff,
            }
        })
        .collect();

    Ok(Json(serde_json::json!({
        "user": {
            "id": user.id,
            "username": user.username,
            "display_name": user.display_name,
            "avatar_color": user.avatar_color,
            "role": user.role,
            "status": user.status,
            "last_login_at": user.last_login_at,
            "created_at": user.created_at,
            "updated_at": user.updated_at
        },
        "preferences": {
            "preferred_region": user.preferences.preferred_region,
            "preferred_locale": user.preferences.preferred_locale,
            "prefer_quark_first": user.preferences.prefer_quark_first,
            "auto_skip_intro": user.preferences.auto_skip_intro,
            "updated_at": user.updated_at
        },
        "sessions": sessions,
        "cloud_accounts": [],
        "transfers": [],
        "watch_history": [],
        "watchlist": [],
        "audit_events": store.audits.iter().filter(|a| a.actor_user_id == Some(id)).take(20).collect::<Vec<_>>()
    })))
}

async fn admin_patch_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<PatchUserReq>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_admin(&state, &headers).await?;
    let summary = {
        let mut store = state.store.write().await;
        let idx = store
            .users
            .iter()
            .position(|u| u.id == id)
            .ok_or_else(|| AppError::NotFound("user not found".into()))?;
        if let Some(dn) = req.display_name {
            store.users[idx].display_name = dn;
        }
        if let Some(role) = req.role {
            store.users[idx].role = role;
        }
        if let Some(status) = req.status {
            store.users[idx].status = status;
        }
        store.users[idx].updated_at = Utc::now();
        let updated_user = store.users[idx].clone();
        AppState::record_audit(
            &mut store,
            Some(&ctx.user),
            "admin.user.update",
            "user",
            Some(id.to_string()),
            serde_json::json!({}),
        );
        summarize_user(&updated_user, &store)
    };
    state.save().await;
    Ok(Json(summary))
}

async fn admin_delete_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ctx = require_admin(&state, &headers).await?;
    if ctx.user.id == id {
        return Err(AppError::BadRequest("cannot delete your own admin account".into()));
    }
    {
        let mut store = state.store.write().await;
        store.users.retain(|u| u.id != id);
        store.sessions.retain(|s| s.user_id != id);
        store.search_history.retain(|s| s.user_id != id);
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_reset_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<ResetPassReq>,
) -> AppResult<StatusCode> {
    let _ctx = require_admin(&state, &headers).await?;
    let hash = hash_password(&req.new_password).map_err(|e| AppError::Internal(e.to_string()))?;
    {
        let mut store = state.store.write().await;
        let u = store
            .users
            .iter_mut()
            .find(|u| u.id == id)
            .ok_or_else(|| AppError::NotFound("user not found".into()))?;
        u.password_hash = hash;
        u.updated_at = Utc::now();
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_list_sessions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<SessionsQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let store = state.store.read().await;
    let now = Utc::now();
    let online_cutoff = now - Duration::minutes(15);
    let user_map: HashMap<Uuid, (&str, &str)> = store
        .users
        .iter()
        .map(|u| (u.id, (u.username.as_str(), u.display_name.as_str())))
        .collect();

    let mut sessions: Vec<AdminSessionDto> = store
        .sessions
        .iter()
        .filter_map(|s| {
            let is_active = s.revoked_at.is_none() && s.expires_at > now;
            let is_online = is_active && s.last_used_at >= online_cutoff;
            if q.online_only == Some(true) && !is_online {
                return None;
            }
            if q.active_only == Some(true) && !is_active {
                return None;
            }
            let (username, display_name) = user_map
                .get(&s.user_id)
                .copied()
                .unwrap_or(("unknown", "Unknown"));
            Some(AdminSessionDto {
                id: s.id,
                user_id: s.user_id,
                username: username.to_string(),
                display_name: display_name.to_string(),
                device_name: s.device_name.clone(),
                device_type: s.device_type.clone(),
                ip_address: s.ip_address.clone(),
                expires_at: s.expires_at,
                revoked_at: s.revoked_at,
                last_used_at: s.last_used_at,
                created_at: s.created_at,
                is_active,
                is_online,
            })
        })
        .collect();
    sessions.sort_by(|a, b| {
        b.is_online
            .cmp(&a.is_online)
            .then_with(|| b.is_active.cmp(&a.is_active))
            .then_with(|| b.last_used_at.cmp(&a.last_used_at))
    });
    sessions.truncate(q.limit.unwrap_or(100));
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

async fn admin_revoke_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let _ctx = require_admin(&state, &headers).await?;
    {
        let mut store = state.store.write().await;
        if let Some(s) = store.sessions.iter_mut().find(|s| s.id == id) {
            s.revoked_at = Some(Utc::now());
        }
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_audits(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let store = state.store.read().await;
    Ok(Json(serde_json::json!({
        "audit_logs": store.audits,
        "events": store.audits
    })))
}

async fn admin_guests(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    Ok(Json(serde_json::json!({
        "online_guests": 0,
        "dau_guests": 0,
        "recent_guests": []
    })))
}

async fn admin_empty_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    Ok(Json(serde_json::json!({
        "accounts": [],
        "bindings": [],
        "reports": [],
        "total": 0,
        "shared_default": {
            "enabled": false,
            "owner_user_id": null,
            "owner_username": null,
            "owner_display_name": null,
            "active_channels": 0,
            "has_tv": false,
            "has_web": false,
            "is_vip": false,
            "updated_at": null
        }
    })))
}

#[derive(Debug, Deserialize)]
struct AuditDirtyReq {
    #[serde(default = "default_dry_run")]
    dry_run: bool,
}

fn default_dry_run() -> bool {
    true
}

async fn admin_audit_dirty_stub(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<AuditDirtyReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_admin(&state, &headers).await?;
    let dry_run = body.map(|Json(req)| req.dry_run).unwrap_or(true);
    Ok(Json(serde_json::json!({
        "dry_run": dry_run,
        "scanned": 0,
        "flagged": 0,
        "disabled": 0,
        "items": []
    })))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/login", post(admin_login))
        .route("/admin/auth/login", post(admin_login))
        .route("/admin/auth/logout", post(admin_logout))
        .route("/admin/me", get(admin_me))
        .route("/admin/auth/me", get(admin_me))
        .route("/admin/overview", get(admin_overview))
        .route("/admin/guests", get(admin_guests))
        .route("/admin/users", get(admin_list_users).post(admin_create_user))
        .route(
            "/admin/users/{id}",
            get(admin_user_detail)
                .patch(admin_patch_user)
                .delete(admin_delete_user),
        )
        .route("/admin/users/{id}/reset-password", post(admin_reset_password))
        .route("/admin/sessions", get(admin_list_sessions))
        .route("/admin/sessions/{id}", delete(admin_revoke_session))
        .route("/admin/audits", get(admin_audits))
        .route("/admin/audit-logs", get(admin_audits))
        .route("/admin/cloud-accounts", get(admin_empty_list))
        .route("/admin/share-bindings", get(admin_empty_list))
        .route("/admin/source-reports", get(admin_empty_list))
        .route("/admin/sources/audit-dirty", post(admin_audit_dirty_stub))
}
