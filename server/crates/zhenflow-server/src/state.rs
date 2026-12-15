use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::{
    config::AppConfig,
    domain::{AuthUser, UserPreferences},
    provider::MediaProvider,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredUser {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub role: String,
    pub status: String,
    pub password_hash: String,
    pub preferences: UserPreferences,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl StoredUser {
    pub fn to_auth_user(&self) -> AuthUser {
        AuthUser {
            id: self.id,
            username: self.username.clone(),
            display_name: self.display_name.clone(),
            avatar_color: self.avatar_color.clone(),
            role: self.role.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSession {
    pub id: Uuid,
    pub user_id: Uuid,
    pub refresh_token_hash: String,
    pub device_name: String,
    pub device_type: String,
    pub device_fingerprint: Option<String>,
    pub ip_address: Option<String>,
    pub expires_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub last_used_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredProgress {
    pub user_id: Uuid,
    pub media_id: String,
    pub item_id: String,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub completed: bool,
    pub revision: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredHistory {
    pub id: Uuid,
    pub user_id: Uuid,
    pub media_id: String,
    pub item_id: String,
    pub source_tier: Option<String>,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub device_type: String,
    pub watched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredWatchlist {
    pub user_id: Uuid,
    pub media_id: String,
    pub list_status: String,
    pub added_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredAudit {
    pub id: Uuid,
    pub actor_user_id: Option<Uuid>,
    pub actor_username: Option<String>,
    pub action: String,
    pub object_type: String,
    pub object_id: Option<String>,
    pub metadata: serde_json::Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSearchHistory {
    pub id: Uuid,
    pub user_id: Uuid,
    pub query: String,
    pub normalized_query: String,
    pub search_count: i64,
    pub first_searched_at: DateTime<Utc>,
    pub last_searched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvQrLoginSession {
    pub session_id: String,
    pub user_code: String,
    pub device_name: String,
    pub device_type: String,
    pub status: String, // pending | approved | expired
    pub approved_user_id: Option<Uuid>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct PersistedStore {
    pub users: Vec<StoredUser>,
    pub sessions: Vec<StoredSession>,
    pub progress: Vec<StoredProgress>,
    pub history: Vec<StoredHistory>,
    pub watchlist: Vec<StoredWatchlist>,
    pub audits: Vec<StoredAudit>,
    #[serde(default, deserialize_with = "deserialize_search_history")]
    pub search_history: Vec<StoredSearchHistory>,
}

fn deserialize_search_history<'de, D>(
    deserializer: D,
) -> Result<Vec<StoredSearchHistory>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum CompatSearchHistory {
        Entries(Vec<StoredSearchHistory>),
        LegacyMap(HashMap<Uuid, Vec<String>>),
    }

    match Option::<CompatSearchHistory>::deserialize(deserializer)? {
        None => Ok(Vec::new()),
        Some(CompatSearchHistory::Entries(entries)) => Ok(entries),
        Some(CompatSearchHistory::LegacyMap(map)) => {
            let now = Utc::now();
            let mut out = Vec::new();
            for (user_id, terms) in map {
                for term in terms {
                    if let Some((clean, normalized)) =
                        crate::ranking::sanitize_search_query(&term)
                        && !out.iter().any(|e: &StoredSearchHistory| {
                            e.user_id == user_id && e.normalized_query == normalized
                        })
                    {
                        out.push(StoredSearchHistory {
                            id: Uuid::now_v7(),
                            user_id,
                            query: clean,
                            normalized_query: normalized,
                            search_count: 1,
                            first_searched_at: now,
                            last_searched_at: now,
                        });
                    }
                }
            }
            Ok(out)
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub provider: Arc<dyn MediaProvider>,
    pub store: Arc<RwLock<PersistedStore>>,
    pub tv_qr_sessions: Arc<RwLock<HashMap<String, TvQrLoginSession>>>,
    pub state_file: Option<PathBuf>,
}

impl AppState {
    pub fn new(config: AppConfig, provider: Arc<dyn MediaProvider>, persist: bool) -> anyhow::Result<Self> {
        let state_file = if persist {
            std::fs::create_dir_all(&config.data_dir)?;
            Some(config.data_dir.join("state.json"))
        } else {
            None
        };

        let mut store = if let Some(path) = &state_file
            && path.exists()
        {
            let raw = std::fs::read_to_string(path)?;
            serde_json::from_str::<PersistedStore>(&raw).unwrap_or_default()
        } else {
            PersistedStore::default()
        };

        // Ensure default bootstrap admin account exists when no admin is present.
        if !store.users.iter().any(|u| u.role == "admin") {
            let now = Utc::now();
            let password_hash = crate::auth::hash_password(&config.admin_password)?;
            store.users.push(StoredUser {
                id: Uuid::now_v7(),
                username: config.admin_username.clone(),
                display_name: "Administrator".to_string(),
                avatar_color: "#6E8EFB".to_string(),
                role: "admin".to_string(),
                status: "active".to_string(),
                password_hash,
                preferences: UserPreferences::default(),
                last_login_at: None,
                created_at: now,
                updated_at: now,
            });
        }

        let state = Self {
            config: Arc::new(config),
            provider,
            store: Arc::new(RwLock::new(store)),
            tv_qr_sessions: Arc::new(RwLock::new(HashMap::new())),
            state_file,
        };
        Ok(state)
    }

    pub async fn save(&self) {
        let Some(path) = &self.state_file else {
            return;
        };
        let snapshot = self.store.read().await;
        if let Ok(bytes) = serde_json::to_vec_pretty(&*snapshot) {
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, path);
            }
        }
    }

    pub fn record_audit(
        store: &mut PersistedStore,
        actor: Option<&AuthUser>,
        action: &str,
        object_type: &str,
        object_id: Option<String>,
        metadata: serde_json::Value,
    ) {
        store.audits.insert(
            0,
            StoredAudit {
                id: Uuid::now_v7(),
                actor_user_id: actor.map(|u| u.id),
                actor_username: actor.map(|u| u.username.clone()),
                action: action.to_string(),
                object_type: object_type.to_string(),
                object_id,
                metadata,
                created_at: Utc::now(),
            },
        );
        if store.audits.len() > 200 {
            store.audits.truncate(200);
        }
    }
}
