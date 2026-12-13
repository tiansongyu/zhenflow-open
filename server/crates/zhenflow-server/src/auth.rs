use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, header},
    routing::{get, post},
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{Duration, Utc};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    domain::{AuthUser, UserPreferences},
    error::{AppError, AppResult},
    state::{AppState, PersistedStore, StoredSession, StoredUser, TvQrLoginSession},
};

pub const REFRESH_COOKIE_NAME: &str = "zf_refresh_token";
pub const DEVICE_COOKIE_NAME: &str = "zf_device_id";
const ACCESS_TOKEN_TTL_MINS: i64 = 30;
const REFRESH_TOKEN_TTL_DAYS: i64 = 180;

#[derive(Debug, Serialize, Deserialize)]
pub struct JwtClaims {
    pub sub: Uuid,
    pub sid: Uuid,
    pub role: String,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthContext {
    pub user: AuthUser,
    pub session_id: Uuid,
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("password hash failed: {e}"))?
        .to_string();
    Ok(hash)
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn sha256_hex(raw: &str) -> String {
    hex::encode(Sha256::digest(raw.as_bytes()))
}

pub fn issue_access_token(
    secret: &str,
    user_id: Uuid,
    session_id: Uuid,
    role: &str,
) -> AppResult<String> {
    let exp = (Utc::now() + Duration::minutes(ACCESS_TOKEN_TTL_MINS)).timestamp() as usize;
    let claims = JwtClaims {
        sub: user_id,
        sid: session_id,
        role: role.to_string(),
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(format!("jwt encode failed: {e}")))
}

pub fn decode_access_token(secret: &str, token: &str) -> Option<JwtClaims> {
    decode::<JwtClaims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .ok()
    .map(|d| d.claims)
}

pub async fn resolve_optional_auth(
    state: &AppState,
    headers: &HeaderMap,
) -> Option<AuthContext> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|s| !s.is_empty())?;

    let claims = decode_access_token(&state.config.jwt_secret, token)?;
    let now = Utc::now();
    let mut store = state.store.write().await;

    let session = store
        .sessions
        .iter_mut()
        .find(|s| s.id == claims.sid && s.user_id == claims.sub && s.revoked_at.is_none() && s.expires_at > now)?;
    session.last_used_at = now;

    let user = store
        .users
        .iter()
        .find(|u| u.id == claims.sub && u.status == "active")?
        .to_auth_user();

    Some(AuthContext {
        user,
        session_id: claims.sid,
    })
}

pub async fn require_auth(state: &AppState, headers: &HeaderMap) -> AppResult<AuthContext> {
    resolve_optional_auth(state, headers)
        .await
        .ok_or_else(|| AppError::Unauthorized("authentication required".into()))
}

pub async fn require_admin(state: &AppState, headers: &HeaderMap) -> AppResult<AuthContext> {
    let ctx = require_auth(state, headers).await?;
    if ctx.user.role != "admin" {
        return Err(AppError::Forbidden("admin privilege required".into()));
    }
    Ok(ctx)
}

/// Extract client IP prioritizing CDN / reverse-proxy headers.
pub fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    if let Some(cf) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(cf.to_string());
    }
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(xff.to_string());
    }
    headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// Convert raw browser User-Agent strings into concise, human-readable device names.
pub fn normalize_device_name(raw_name: Option<&str>, headers: &HeaderMap, device_type: &str) -> String {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let candidate = raw_name.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("");

    if device_type == "switch" {
        return if candidate.is_empty() {
            "Nintendo Switch".to_string()
        } else {
            candidate.to_string()
        };
    }
    if !candidate.is_empty() && !candidate.starts_with("Mozilla/") {
        return candidate.chars().take(64).collect();
    }

    let src = if !ua.is_empty() { ua } else { candidate };
    let os = if src.contains("iPhone") {
        "iPhone"
    } else if src.contains("iPad") {
        "iPad"
    } else if src.contains("Android") {
        "Android"
    } else if src.contains("Macintosh") || src.contains("Mac OS X") {
        "macOS"
    } else if src.contains("Windows") {
        "Windows"
    } else if src.contains("Linux") {
        "Linux"
    } else {
        "Web"
    };

    let browser = if src.contains("Edg/") {
        "Edge"
    } else if src.contains("Chrome/") || src.contains("CriOS/") {
        "Chrome"
    } else if src.contains("Firefox/") {
        "Firefox"
    } else if src.contains("Safari/") {
        "Safari"
    } else {
        "Browser"
    };

    format!("{os} · {browser}")
}

fn build_refresh_cookie(token: String, secure: bool) -> Cookie<'static> {
    Cookie::build((REFRESH_COOKIE_NAME, token))
        .path("/api/v1")
        .http_only(true)
        .secure(secure)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(REFRESH_TOKEN_TTL_DAYS))
        .build()
}

fn build_device_cookie(device_id: String, secure: bool) -> Cookie<'static> {
    Cookie::build((DEVICE_COOKIE_NAME, device_id))
        .path("/api/v1")
        .http_only(true)
        .secure(secure)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(730))
        .build()
}

fn create_or_replace_session(
    store: &mut PersistedStore,
    secret: &str,
    user: &StoredUser,
    device_name: String,
    device_type: String,
    device_fingerprint: Option<String>,
    ip_address: Option<String>,
) -> AppResult<(String, String, Uuid)> {
    let now = Utc::now();

    // Single-device session deduplication: revoke any active session on the same device.
    for existing in store.sessions.iter_mut() {
        if existing.user_id != user.id || existing.revoked_at.is_some() {
            continue;
        }
        let same_fp = device_fingerprint
            .as_ref()
            .is_some_and(|fp| existing.device_fingerprint.as_deref() == Some(fp.as_str()));
        let same_named_non_web = device_type != "web"
            && existing.device_type == device_type
            && existing.device_name == device_name;
        if same_fp || same_named_non_web {
            existing.revoked_at = Some(now);
        }
    }

    let session_id = Uuid::now_v7();
    let refresh_raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let refresh_hash = sha256_hex(&refresh_raw);
    let access_token = issue_access_token(secret, user.id, session_id, &user.role)?;

    store.sessions.push(StoredSession {
        id: session_id,
        user_id: user.id,
        refresh_token_hash: refresh_hash,
        device_name,
        device_type,
        device_fingerprint,
        ip_address,
        expires_at: now + Duration::days(REFRESH_TOKEN_TTL_DAYS),
        revoked_at: None,
        last_used_at: now,
        created_at: now,
    });

    Ok((access_token, refresh_raw, session_id))
}

#[derive(Debug, Serialize)]
struct AuthMethodsResponse {
    sms_enabled: bool,
    open_registration: bool,
    sms_cooldown_secs: u64,
    sms_valid_secs: u64,
}

#[derive(Debug, Deserialize)]
struct RegisterReq {
    username: String,
    password: String,
    display_name: Option<String>,
    device_name: Option<String>,
    device_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LoginReq {
    username: String,
    password: String,
    device_name: Option<String>,
    device_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RefreshReq {
    refresh_token: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AuthResponse {
    pub user: AuthUser,
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Debug, Deserialize)]
struct TvQrStartReq {
    device_name: Option<String>,
    device_type: Option<String>,
}

#[derive(Debug, Serialize)]
struct TvQrStartResp {
    session_id: String,
    user_code: String,
    verify_url: String,
    expires_in_sec: i64,
}

#[derive(Debug, Serialize)]
struct TvQrPollResp {
    status: String,
    access_token: Option<String>,
    refresh_token: Option<String>,
    user: Option<AuthUser>,
}

#[derive(Debug, Deserialize)]
struct TvQrApproveReq {
    user_code: Option<String>,
    code: Option<String>,
}

async fn get_auth_methods(State(state): State<AppState>) -> Json<AuthMethodsResponse> {
    Json(AuthMethodsResponse {
        sms_enabled: false,
        open_registration: state.config.allow_registration,
        sms_cooldown_secs: 60,
        sms_valid_secs: 300,
    })
}

async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RegisterReq>,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    if !state.config.allow_registration {
        return Err(AppError::Forbidden("registration is disabled on this server".into()));
    }
    let username = req.username.trim().to_string();
    if username.len() < 3 || username.len() > 32 {
        return Err(AppError::BadRequest("username must be 3-32 characters".into()));
    }
    if req.password.len() < 6 {
        return Err(AppError::BadRequest("password must be at least 6 characters".into()));
    }

    let password_hash = hash_password(&req.password)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let device_type = req.device_type.unwrap_or_else(|| "web".to_string());
    let device_name = normalize_device_name(req.device_name.as_deref(), &headers, &device_type);
    let ip = extract_client_ip(&headers);
    let device_id = jar
        .get(DEVICE_COOKIE_NAME)
        .map(|c| c.value().to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let palette = ["#6E8EFB", "#34D399", "#F59E0B", "#EC4899", "#38BDF8"];
    let color = palette[rand::thread_rng().gen_range(0..palette.len())].to_string();
    let now = Utc::now();

    let (user_dto, access_token, refresh_token) = {
        let mut store = state.store.write().await;
        if store
            .users
            .iter()
            .any(|u| u.username.eq_ignore_ascii_case(&username))
        {
            return Err(AppError::Conflict("username already exists".into()));
        }
        let user = StoredUser {
            id: Uuid::now_v7(),
            username: username.clone(),
            display_name: req
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&username)
                .to_string(),
            avatar_color: color,
            role: "member".to_string(),
            status: "active".to_string(),
            password_hash,
            preferences: UserPreferences::default(),
            last_login_at: Some(now),
            created_at: now,
            updated_at: now,
        };
        let (at, rt, _) = create_or_replace_session(
            &mut store,
            &state.config.jwt_secret,
            &user,
            device_name,
            device_type,
            Some(device_id.clone()),
            ip,
        )?;
        let dto = user.to_auth_user();
        store.users.push(user);
        AppState::record_audit(
            &mut store,
            Some(&dto),
            "auth.register",
            "user",
            Some(dto.id.to_string()),
            serde_json::json!({ "username": dto.username }),
        );
        (dto, at, rt)
    };
    state.save().await;

    let jar = jar
        .add(build_refresh_cookie(refresh_token.clone(), state.config.cookie_secure))
        .add(build_device_cookie(device_id, state.config.cookie_secure));

    Ok((
        jar,
        Json(AuthResponse {
            user: user_dto,
            access_token,
            refresh_token,
        }),
    ))
}

async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<LoginReq>,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    let username = req.username.trim();
    let device_type = req.device_type.unwrap_or_else(|| "web".to_string());
    let device_name = normalize_device_name(req.device_name.as_deref(), &headers, &device_type);
    let ip = extract_client_ip(&headers);
    let device_id = jar
        .get(DEVICE_COOKIE_NAME)
        .map(|c| c.value().to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let (user_dto, access_token, refresh_token) = {
        let mut store = state.store.write().await;
        let idx = store
            .users
            .iter()
            .position(|u| u.username.eq_ignore_ascii_case(username))
            .ok_or_else(|| AppError::Unauthorized("invalid username or password".into()))?;

        if store.users[idx].status != "active" {
            return Err(AppError::Forbidden("account is disabled".into()));
        }
        if !verify_password(&req.password, &store.users[idx].password_hash) {
            return Err(AppError::Unauthorized("invalid username or password".into()));
        }

        store.users[idx].last_login_at = Some(Utc::now());
        let user_clone = store.users[idx].clone();
        let (at, rt, _) = create_or_replace_session(
            &mut store,
            &state.config.jwt_secret,
            &user_clone,
            device_name,
            device_type,
            Some(device_id.clone()),
            ip,
        )?;
        (user_clone.to_auth_user(), at, rt)
    };
    state.save().await;

    let jar = jar
        .add(build_refresh_cookie(refresh_token.clone(), state.config.cookie_secure))
        .add(build_device_cookie(device_id, state.config.cookie_secure));

    Ok((
        jar,
        Json(AuthResponse {
            user: user_dto,
            access_token,
            refresh_token,
        }),
    ))
}

async fn refresh(
    State(state): State<AppState>,
    jar: CookieJar,
    body: Option<Json<RefreshReq>>,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    let raw_token = body
        .and_then(|Json(b)| b.refresh_token)
        .or_else(|| jar.get(REFRESH_COOKIE_NAME).map(|c| c.value().to_string()))
        .ok_or_else(|| AppError::Unauthorized("missing refresh token".into()))?;

    let token_hash = sha256_hex(&raw_token);
    let now = Utc::now();

    let (user_dto, access_token, new_refresh) = {
        let mut store = state.store.write().await;
        let sess_idx = store
            .sessions
            .iter()
            .position(|s| s.refresh_token_hash == token_hash && s.revoked_at.is_none() && s.expires_at > now)
            .ok_or_else(|| AppError::Unauthorized("refresh token expired or revoked".into()))?;

        let user_id = store.sessions[sess_idx].user_id;
        let session_id = store.sessions[sess_idx].id;
        let user = store
            .users
            .iter()
            .find(|u| u.id == user_id && u.status == "active")
            .cloned()
            .ok_or_else(|| AppError::Unauthorized("user inactive".into()))?;

        let rotated = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        store.sessions[sess_idx].refresh_token_hash = sha256_hex(&rotated);
        store.sessions[sess_idx].last_used_at = now;
        let at = issue_access_token(&state.config.jwt_secret, user.id, session_id, &user.role)?;
        (user.to_auth_user(), at, rotated)
    };
    state.save().await;

    let jar = jar.add(build_refresh_cookie(new_refresh.clone(), state.config.cookie_secure));
    Ok((
        jar,
        Json(AuthResponse {
            user: user_dto,
            access_token,
            refresh_token: new_refresh,
        }),
    ))
}

async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
) -> AppResult<CookieJar> {
    if let Some(ctx) = resolve_optional_auth(&state, &headers).await {
        let mut store = state.store.write().await;
        if let Some(s) = store.sessions.iter_mut().find(|s| s.id == ctx.session_id) {
            s.revoked_at = Some(Utc::now());
        }
    }
    state.save().await;
    // Keep zf_device_id cookie intact for future single-device deduplication.
    let jar = jar.remove(Cookie::from(REFRESH_COOKIE_NAME));
    Ok(jar)
}

async fn tv_qr_start(
    State(state): State<AppState>,
    Json(req): Json<TvQrStartReq>,
) -> Json<TvQrStartResp> {
    let session_id = Uuid::now_v7().to_string();
    let user_code: String = {
        let alphabet = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut rng = rand::thread_rng();
        (0..6)
            .map(|_| alphabet[rng.gen_range(0..alphabet.len())] as char)
            .collect()
    };
    let device_name = req
        .device_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "TV / Console Client".to_string());
    let device_type = req
        .device_type
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if device_name.to_lowercase().contains("switch") {
                "switch".to_string()
            } else {
                "android_tv".to_string()
            }
        });

    let verify_url = format!("{}/tv-auth?code={}", state.config.public_base_url, user_code);
    let qr = TvQrLoginSession {
        session_id: session_id.clone(),
        user_code: user_code.clone(),
        device_name,
        device_type,
        status: "pending".to_string(),
        approved_user_id: None,
        access_token: None,
        refresh_token: None,
        expires_at: Utc::now() + Duration::minutes(5),
    };
    state
        .tv_qr_sessions
        .write()
        .await
        .insert(session_id.clone(), qr);

    Json(TvQrStartResp {
        session_id,
        user_code,
        verify_url,
        expires_in_sec: 300,
    })
}

async fn tv_qr_poll(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> AppResult<Json<TvQrPollResp>> {
    let mut map = state.tv_qr_sessions.write().await;
    let sess = map
        .get_mut(&session_id)
        .ok_or_else(|| AppError::NotFound("qr login session not found".into()))?;

    if Utc::now() > sess.expires_at && sess.status == "pending" {
        sess.status = "expired".to_string();
    }

    let user = if let Some(uid) = sess.approved_user_id {
        let store = state.store.read().await;
        store.users.iter().find(|u| u.id == uid).map(StoredUser::to_auth_user)
    } else {
        None
    };

    Ok(Json(TvQrPollResp {
        status: sess.status.clone(),
        access_token: sess.access_token.clone(),
        refresh_token: sess.refresh_token.clone(),
        user,
    }))
}

async fn tv_qr_approve(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TvQrApproveReq>,
) -> AppResult<Json<serde_json::Value>> {
    let ctx = require_auth(&state, &headers).await?;
    let code = req
        .user_code
        .or(req.code)
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing user_code".into()))?;
    let ip = extract_client_ip(&headers);

    let mut qr_map = state.tv_qr_sessions.write().await;
    let qr = qr_map
        .values_mut()
        .find(|q| q.user_code == code && q.status == "pending" && Utc::now() <= q.expires_at)
        .ok_or_else(|| AppError::NotFound("code invalid or expired".into()))?;

    let (at, rt) = {
        let mut store = state.store.write().await;
        let user = store
            .users
            .iter()
            .find(|u| u.id == ctx.user.id)
            .cloned()
            .ok_or_else(|| AppError::Unauthorized("user not found".into()))?;
        let (at, rt, _) = create_or_replace_session(
            &mut store,
            &state.config.jwt_secret,
            &user,
            qr.device_name.clone(),
            qr.device_type.clone(),
            None,
            ip,
        )?;
        (at, rt)
    };
    state.save().await;

    qr.status = "approved".to_string();
    qr.approved_user_id = Some(ctx.user.id);
    qr.access_token = Some(at);
    qr.refresh_token = Some(rt);

    Ok(Json(serde_json::json!({ "ok": true, "device_name": qr.device_name })))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/methods", get(get_auth_methods))
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/refresh", post(refresh))
        .route("/auth/logout", post(logout))
        .route("/auth/tv-qr/start", post(tv_qr_start))
        .route("/auth/tv-qr/{session_id}", get(tv_qr_poll))
        .route("/auth/tv-qr/approve", post(tv_qr_approve))
}
