use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPreferences {
    pub preferred_region: String,
    pub preferred_locale: String,
    pub prefer_quark_first: bool,
    pub auto_skip_intro: bool,
}

impl Default for UserPreferences {
    fn default() -> Self {
        Self {
            preferred_region: "GLOBAL".to_string(),
            preferred_locale: "zh-CN".to_string(),
            prefer_quark_first: false,
            auto_skip_intro: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserSessionDto {
    pub id: Uuid,
    pub device_name: String,
    pub device_type: String,
    pub ip_address: Option<String>,
    pub last_used_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaCard {
    pub id: String,
    pub kind: String,
    pub content_category: String,
    pub title: String,
    pub original_title: Option<String>,
    pub release_year: Option<i32>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub douban_rating: Option<f64>,
    pub imdb_rating: Option<f64>,
    pub vote_average: Option<f64>,
    pub runtime_minutes: Option<i32>,
    pub genres: Vec<String>,
    pub quark_source_count: i64,
    pub standard_source_count: i64,
    pub platforms: Vec<String>,
    pub main_season_count: i32,
    pub main_episode_count: i32,
    pub watchlist_status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinueWatchingItem {
    pub media_id: String,
    pub item_id: String,
    pub kind: String,
    pub content_category: String,
    pub title: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub still_url: Option<String>,
    pub season_number: i32,
    pub episode_number: i32,
    pub item_title: Option<String>,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub progress_percent: f64,
    pub last_watched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchHistoryEntry {
    pub id: Uuid,
    pub media_id: String,
    pub item_id: String,
    pub media_title: String,
    pub poster_url: Option<String>,
    pub kind: String,
    pub season_number: i32,
    pub episode_number: i32,
    pub item_title: Option<String>,
    pub source_tier: Option<String>,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub device_type: String,
    pub watched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchlistItem {
    #[serde(flatten)]
    pub card: MediaCard,
    pub list_status: String,
    pub added_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeSection {
    pub key: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub layout: String,
    pub source: String,
    pub items: Vec<MediaCard>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeResponse {
    pub region: String,
    pub locale: String,
    pub generated_at: DateTime<Utc>,
    pub hero: Option<MediaCard>,
    pub continue_watching: Vec<ContinueWatchingItem>,
    pub watchlist: Vec<MediaCard>,
    pub recent_history: Vec<WatchHistoryEntry>,
    pub sections: Vec<HomeSection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreditDto {
    pub person_id: String,
    pub name: String,
    pub original_name: Option<String>,
    pub role: String,
    pub character_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformAvailabilityDto {
    pub platform_id: i32,
    pub slug: String,
    pub name: String,
    pub region: String,
    pub monetization_type: String,
    pub landing_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceSummary {
    pub quark_count: i64,
    pub standard_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaDetail {
    pub id: String,
    pub kind: String,
    pub content_category: String,
    pub title: String,
    pub original_title: Option<String>,
    pub tagline: Option<String>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub release_year: Option<i32>,
    pub runtime_minutes: Option<i32>,
    pub origin_countries: Vec<String>,
    pub douban_rating: Option<f64>,
    pub imdb_rating: Option<f64>,
    pub vote_average: Option<f64>,
    pub imdb_id: Option<String>,
    pub awards: Option<String>,
    pub studio: Option<String>,
    pub broadcast_schedule: Option<String>,
    pub genres: Vec<String>,
    pub credits: Vec<CreditDto>,
    pub platforms: Vec<PlatformAvailabilityDto>,
    pub watchlist_status: Option<String>,
    pub continue_state: Option<ContinueWatchingItem>,
    pub main_season_count: i32,
    pub main_episode_count: i32,
    pub special_episode_count: i32,
    pub default_item_id: Option<String>,
    pub source_summary: SourceSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_items: Option<MediaItemsResponse>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_sources: Option<ItemSourcesResponse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayableItemDto {
    pub id: String,
    pub media_id: String,
    pub kind: String,
    pub season_number: i32,
    pub episode_number: i32,
    pub title: Option<String>,
    pub overview: Option<String>,
    pub location_tag: Option<String>,
    pub still_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub position_ms: i64,
    pub completed: bool,
    pub quark_cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeasonGroup {
    pub season_number: i32,
    pub title: String,
    pub episode_count: usize,
    pub items: Vec<PlayableItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItemsPagination {
    pub season_number: i32,
    pub page: usize,
    pub page_size: usize,
    pub total_items: usize,
    pub total_pages: usize,
    pub order: String,
    pub has_prev: bool,
    pub has_next: bool,
    pub specials_count: usize,
    pub located_item: Option<PlayableItemDto>,
    pub prev_item: Option<PlayableItemDto>,
    pub next_item: Option<PlayableItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItemsResponse {
    pub seasons: Vec<SeasonGroup>,
    pub specials: Vec<PlayableItemDto>,
    pub recommended_view: String,
    pub pagination: Option<MediaItemsPagination>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSourceDto {
    pub id: String,
    pub playable_item_id: String,
    pub provider_slug: String,
    pub source_tier: String,
    pub priority_rank: i32,
    pub protocol: String,
    pub raw_source_name: String,
    pub clean_name: String,
    pub detected_lang_tags: Vec<String>,
    pub quality_label: Option<String>,
    pub resolution_height: Option<i32>,
    pub container: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub file_size_bytes: Option<i64>,
    pub is_preferred: bool,
    pub quark_sandbox_cached: bool,
    pub probe_latency_ms: Option<i32>,
    pub probe_url: Option<String>,
    pub ad_stripped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSourcesResponse {
    pub item_id: String,
    pub preferred_source_id: Option<String>,
    pub quark_sources: Vec<MediaSourceDto>,
    pub standard_sources: Vec<MediaSourceDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleTrack {
    pub label: String,
    pub language: String,
    pub url: String,
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSubtitlesResponse {
    pub item_id: String,
    pub imdb_id: Option<String>,
    pub subtitles: Vec<SubtitleTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamQualityVariant {
    pub id: String,
    pub label: String,
    pub resolution_height: Option<i32>,
    pub bitrate_kbps: Option<i32>,
    pub protocol: String,
    pub url: String,
    pub is_original: bool,
    pub direct_cdn: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalLauncher {
    pub player: String,
    pub label: String,
    pub uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackPlan {
    pub session_id: String,
    pub source_id: String,
    pub item_id: String,
    pub delivery_mode: String,
    pub protocol: String,
    pub url: Option<String>,
    pub headers: HashMap<String, String>,
    pub expires_at: DateTime<Utc>,
    pub resume_position_ms: i64,
    pub selected_quality: String,
    pub source_tier: String,
    pub raw_source_name: String,
    pub subtitles: Vec<SubtitleTrack>,
    pub quality_variants: Vec<StreamQualityVariant>,
    pub external_launchers: Vec<ExternalLauncher>,
    pub requires_quark_bind: bool,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SuggestItem {
    pub id: String,
    pub kind: String,
    pub content_category: String,
    pub title: String,
    pub original_title: Option<String>,
    pub matched_alias: String,
    pub release_year: Option<i32>,
    pub poster_url: Option<String>,
    pub douban_rating: Option<f64>,
    pub has_quark: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    pub query: String,
    pub items: Vec<MediaCard>,
    pub people: Vec<serde_json::Value>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogResponse {
    pub items: Vec<MediaCard>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgressResponse {
    pub item_id: String,
    pub position_ms: i64,
    pub completed: bool,
    pub revision: i64,
    pub next_item_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHistoryEntry {
    pub id: Uuid,
    pub query: String,
    pub search_count: i64,
    pub first_searched_at: DateTime<Utc>,
    pub last_searched_at: DateTime<Utc>,
    pub searched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHistoryListResponse {
    pub items: Vec<SearchHistoryEntry>,
    pub total: usize,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotSearchResponse {
    pub items: Vec<String>,
    pub terms: Vec<String>,
    pub total: usize,
}
