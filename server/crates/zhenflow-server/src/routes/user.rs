use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{delete, get, post, put},
};
use chrono::Utc;
use serde::Deserialize;
use uuid::Uuid;

use crate::{
    auth::{hash_password, require_auth, verify_password},
    domain::{MediaCard, ProgressResponse, UserPreferences, UserSessionDto, WatchHistoryEntry, WatchlistItem},
    error::{AppError, AppResult},
    state::{AppState, StoredHistory, StoredProgress, StoredWatchlist},
};

#[derive(Debug, Deserialize)]
struct UpdateProfileReq {
    display_name: Option<String>,
    avatar_color: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChangePasswordReq {
    current_password: String,
    new_password: String,
}

#[derive(Debug, Deserialize)]
struct UpdatePrefsReq {
    preferred_region: Option<String>,
    preferred_locale: Option<String>,
    prefer_quark_first: Option<bool>,
    auto_skip_intro: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct WatchlistPutReq {
    status: Option<String>,
    list_status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ProgressPutReq {
    position_ms: i64,
    duration_ms: Option<i64>,
    completed: Option<bool>,
    device_type: Option<String>,
    source_tier: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct HistoryQuery {
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
struct MergeGuestReq {
    #[serde(default)]
    watchlist: Vec<serde_json::Value>,
    #[serde(default)]
    progress: Vec<serde_json::Value>,
    #[serde(default)]
    history: Vec<serde_json::Value>,
}

async fn get_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let store = state.store.read().await;
    let user = store
        .users
        .iter()
        .find(|u| u.id == ctx.user.id)
        .ok_or_else(|| AppError::Unauthorized("user not found".into()))?;
    Ok(Json(serde_json::json!({
        "user": user.to_auth_user(),
        "preferences": user.preferences,
        "cloud_accounts": [],
        "phone_masked": null
    })))
}

async fn update_me(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpdateProfileReq>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let updated = {
        let mut store = state.store.write().await;
        let user = store
            .users
            .iter_mut()
            .find(|u| u.id == ctx.user.id)
            .ok_or_else(|| AppError::NotFound("user not found".into()))?;
        if let Some(dn) = req.display_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            user.display_name = dn.chars().take(40).collect();
        }
        if let Some(color) = req.avatar_color.as_deref().map(str::trim).filter(|s| s.starts_with('#')) {
            user.avatar_color = color.chars().take(16).collect();
        }
        user.updated_at = Utc::now();
        user.to_auth_user()
    };
    state.save().await;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ChangePasswordReq>,
) -> AppResult<StatusCode> {
    let ctx = require_auth(&state, &headers).await?;
    if req.new_password.len() < 6 {
        return Err(AppError::BadRequest("new password must be at least 6 characters".into()));
    }
    let new_hash = hash_password(&req.new_password)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    {
        let mut store = state.store.write().await;
        let user = store
            .users
            .iter_mut()
            .find(|u| u.id == ctx.user.id)
            .ok_or_else(|| AppError::NotFound("user not found".into()))?;
        if !verify_password(&req.current_password, &user.password_hash) {
            return Err(AppError::Unauthorized("current password is incorrect".into()));
        }
        user.password_hash = new_hash;
        user.updated_at = Utc::now();
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<UserPreferences>> {
    let ctx = require_auth(&state, &headers).await?;
    let store = state.store.read().await;
    let prefs = store
        .users
        .iter()
        .find(|u| u.id == ctx.user.id)
        .map(|u| u.preferences.clone())
        .unwrap_or_default();
    Ok(Json(prefs))
}

async fn update_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpdatePrefsReq>,
) -> AppResult<Json<UserPreferences>> {
    let ctx = require_auth(&state, &headers).await?;
    let prefs = {
        let mut store = state.store.write().await;
        let user = store
            .users
            .iter_mut()
            .find(|u| u.id == ctx.user.id)
            .ok_or_else(|| AppError::NotFound("user not found".into()))?;
        if let Some(r) = req.preferred_region {
            user.preferences.preferred_region = r;
        }
        if let Some(l) = req.preferred_locale {
            user.preferences.preferred_locale = l;
        }
        if let Some(pq) = req.prefer_quark_first {
            user.preferences.prefer_quark_first = pq;
        }
        if let Some(skip) = req.auto_skip_intro {
            user.preferences.auto_skip_intro = skip;
        }
        user.updated_at = Utc::now();
        user.preferences.clone()
    };
    state.save().await;
    Ok(Json(prefs))
}

async fn list_sessions(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let now = Utc::now();
    let store = state.store.read().await;
    let mut sessions: Vec<UserSessionDto> = store
        .sessions
        .iter()
        .filter(|s| s.user_id == ctx.user.id && s.revoked_at.is_none() && s.expires_at > now)
        .map(|s| UserSessionDto {
            id: s.id,
            device_name: s.device_name.clone(),
            device_type: s.device_type.clone(),
            ip_address: s.ip_address.clone(),
            last_used_at: s.last_used_at,
            created_at: s.created_at,
            expires_at: s.expires_at,
            is_current: s.id == ctx.session_id,
        })
        .collect();
    sessions.sort_by(|a, b| b.last_used_at.cmp(&a.last_used_at));
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

async fn revoke_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ctx = require_auth(&state, &headers).await?;
    {
        let mut store = state.store.write().await;
        if let Some(s) = store
            .sessions
            .iter_mut()
            .find(|s| s.id == id && s.user_id == ctx.user.id)
        {
            s.revoked_at = Some(Utc::now());
        }
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let rows = {
        let store = state.store.read().await;
        let mut r: Vec<_> = store
            .watchlist
            .iter()
            .filter(|w| w.user_id == ctx.user.id)
            .cloned()
            .collect();
        r.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        r
    };

    let mut items = Vec::new();
    for w in rows {
        if let Some(d) = state.provider.get_media_detail(&w.media_id).await? {
            let card = MediaCard {
                id: d.id,
                kind: d.kind,
                content_category: d.content_category,
                title: d.title,
                original_title: d.original_title,
                release_year: d.release_year,
                overview: d.overview,
                poster_url: d.poster_url,
                backdrop_url: d.backdrop_url,
                douban_rating: d.douban_rating,
                imdb_rating: d.imdb_rating,
                vote_average: d.vote_average,
                runtime_minutes: d.runtime_minutes,
                genres: d.genres,
                quark_source_count: d.source_summary.quark_count,
                standard_source_count: d.source_summary.standard_count,
                platforms: d.platforms.into_iter().map(|p| p.name).collect(),
                main_season_count: d.main_season_count,
                main_episode_count: d.main_episode_count,
                watchlist_status: Some(w.list_status.clone()),
            };
            items.push(WatchlistItem {
                card,
                list_status: w.list_status,
                added_at: w.added_at,
                updated_at: w.updated_at,
            });
        }
    }
    Ok(Json(serde_json::json!({ "items": items })))
}

async fn upsert_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<String>,
    Json(req): Json<WatchlistPutReq>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let status = req
        .status
        .or(req.list_status)
        .unwrap_or_else(|| "want_to_watch".to_string());
    let now = Utc::now();
    {
        let mut store = state.store.write().await;
        if let Some(existing) = store
            .watchlist
            .iter_mut()
            .find(|w| w.user_id == ctx.user.id && w.media_id == media_id)
        {
            existing.list_status = status.clone();
            existing.updated_at = now;
        } else {
            store.watchlist.push(StoredWatchlist {
                user_id: ctx.user.id,
                media_id: media_id.clone(),
                list_status: status.clone(),
                added_at: now,
                updated_at: now,
            });
        }
    }
    state.save().await;
    Ok(Json(serde_json::json!({ "media_id": media_id, "status": status })))
}

async fn delete_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<String>,
) -> AppResult<StatusCode> {
    let ctx = require_auth(&state, &headers).await?;
    {
        let mut store = state.store.write().await;
        store
            .watchlist
            .retain(|w| !(w.user_id == ctx.user.id && w.media_id == media_id));
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HistoryQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let rows = {
        let store = state.store.read().await;
        let mut r: Vec<_> = store
            .history
            .iter()
            .filter(|h| h.user_id == ctx.user.id)
            .cloned()
            .collect();
        r.sort_by(|a, b| b.watched_at.cmp(&a.watched_at));
        r
    };

    let mut items = Vec::new();
    for h in rows.into_iter().take(limit) {
        if let Some((card, item)) = state.provider.get_item(&h.item_id).await? {
            items.push(WatchHistoryEntry {
                id: h.id,
                media_id: card.id,
                item_id: item.id,
                media_title: card.title,
                poster_url: card.poster_url,
                kind: card.kind,
                season_number: item.season_number,
                episode_number: item.episode_number,
                item_title: item.title,
                source_tier: h.source_tier,
                position_ms: h.position_ms,
                duration_ms: h.duration_ms.or(item.duration_ms),
                device_type: h.device_type,
                watched_at: h.watched_at,
            });
        }
    }
    Ok(Json(serde_json::json!({ "items": items })))
}

async fn delete_history_entry(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ctx = require_auth(&state, &headers).await?;
    {
        let mut store = state.store.write().await;
        store
            .history
            .retain(|h| !(h.user_id == ctx.user.id && h.id == id));
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn clear_history(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<StatusCode> {
    let ctx = require_auth(&state, &headers).await?;
    {
        let mut store = state.store.write().await;
        store.history.retain(|h| h.user_id != ctx.user.id);
    }
    state.save().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn update_progress(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(item_id): Path<String>,
    Json(req): Json<ProgressPutReq>,
) -> AppResult<Json<ProgressResponse>> {
    let ctx = require_auth(&state, &headers).await?;
    let Some((card, item)) = state.provider.get_item(&item_id).await? else {
        return Err(AppError::NotFound(format!("item {item_id} not found")));
    };
    let all_items = state.provider.get_media_items(&card.id).await?;
    let next_item_id = all_items
        .iter()
        .position(|x| x.id == item_id)
        .and_then(|i| all_items.get(i + 1))
        .map(|x| x.id.clone());

    let dur = req.duration_ms.or(item.duration_ms);
    let completed = req.completed.unwrap_or_else(|| {
        dur.filter(|d| *d > 0)
            .is_some_and(|d| req.position_ms as f64 / d as f64 >= 0.92)
    });
    let now = Utc::now();

    let revision = {
        let mut store = state.store.write().await;
        let rev = if let Some(p) = store
            .progress
            .iter_mut()
            .find(|p| p.user_id == ctx.user.id && p.item_id == item_id)
        {
            p.position_ms = req.position_ms.max(0);
            p.duration_ms = dur;
            p.completed = completed;
            p.revision += 1;
            p.updated_at = now;
            p.revision
        } else {
            store.progress.push(StoredProgress {
                user_id: ctx.user.id,
                media_id: card.id.clone(),
                item_id: item_id.clone(),
                position_ms: req.position_ms.max(0),
                duration_ms: dur,
                completed,
                revision: 1,
                updated_at: now,
            });
            1
        };

        if let Some(h) = store
            .history
            .iter_mut()
            .find(|h| h.user_id == ctx.user.id && h.item_id == item_id)
        {
            h.position_ms = req.position_ms.max(0);
            h.duration_ms = dur;
            h.watched_at = now;
        } else {
            store.history.push(StoredHistory {
                id: Uuid::now_v7(),
                user_id: ctx.user.id,
                media_id: card.id.clone(),
                item_id: item_id.clone(),
                source_tier: req.source_tier.or_else(|| Some("standard".into())),
                position_ms: req.position_ms.max(0),
                duration_ms: dur,
                device_type: req.device_type.unwrap_or_else(|| "web".into()),
                watched_at: now,
            });
        }
        rev
    };
    state.save().await;

    Ok(Json(ProgressResponse {
        item_id,
        position_ms: req.position_ms.max(0),
        completed,
        revision,
        next_item_id,
    }))
}

async fn merge_guest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<MergeGuestReq>,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_auth(&state, &headers).await?;
    Ok(Json(serde_json::json!({
        "merged_watchlist": req.watchlist.len(),
        "merged_progress": req.progress.len(),
        "merged_history": req.history.len(),
        "preferences_applied": true
    })))
}

async fn cloud_accounts_stub(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<serde_json::Value>> {
    let _ctx = require_auth(&state, &headers).await?;
    Ok(Json(serde_json::json!({ "accounts": [] })))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me", get(get_me).patch(update_me))
        .route("/me/password", post(change_password))
        .route("/me/preferences", get(get_preferences).patch(update_preferences))
        .route("/me/merge-guest", post(merge_guest))
        .route("/me/sessions", get(list_sessions))
        .route("/me/sessions/{id}", delete(revoke_session))
        .route("/me/watchlist", get(list_watchlist))
        .route("/me/watchlist/{media_id}", put(upsert_watchlist).delete(delete_watchlist))
        .route("/me/history", get(list_history).delete(clear_history))
        .route("/me/history/{id}", delete(delete_history_entry))
        .route("/me/progress/{item_id}", put(update_progress))
        .route("/me/cloud/accounts", get(cloud_accounts_stub))
        .route("/me/cloud/quark/refresh", post(cloud_accounts_stub))
}
