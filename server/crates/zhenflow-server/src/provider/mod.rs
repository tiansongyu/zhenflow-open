pub mod demo;

use async_trait::async_trait;
use crate::{
    domain::{
        HomeSection, ItemSourcesResponse, MediaCard, MediaDetail, PlayableItemDto, PlaybackPlan,
        SubtitleTrack, SuggestItem,
    },
    error::AppResult,
};

#[derive(Debug, Clone, Default)]
pub struct CatalogFilter {
    pub kind: Option<String>,
    pub category: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    pub sort: Option<String>,
    pub limit: usize,
    pub offset: usize,
}

/// Core extension point for plugging legal media backends into ZhenFlow.
///
/// Implement this trait to connect your own self-hosted media library:
/// - Local NAS / filesystem scanner
/// - Jellyfin / Emby / Plex adapter
/// - WebDAV / S3 / MinIO HLS archive
/// - Custom enterprise or educational video portal
///
/// ZhenFlow ships with [`demo::DemoMediaProvider`], seeded strictly with
/// Creative Commons (CC-BY) open movies and locally generated SVG artwork.
#[async_trait]
pub trait MediaProvider: Send + Sync {
    /// Human-readable provider identifier (e.g. `"cc_demo"`, `"jellyfin"`, `"local_nas"`).
    fn provider_name(&self) -> &'static str;

    /// Hero showcase card and curated home shelves.
    async fn home_shelves(&self) -> AppResult<(Option<MediaCard>, Vec<HomeSection>)>;

    /// Filterable catalog listing used by Web `/discover`, Android TV, and Switch.
    async fn list_catalog(&self, filter: &CatalogFilter) -> AppResult<(Vec<MediaCard>, usize)>;

    /// Full-text & pinyin-initial search across media titles, aliases, and genres.
    async fn search(&self, query: &str, category: Option<&str>) -> AppResult<Vec<MediaCard>>;

    /// Fast autocomplete suggestions for search bars and 10-foot TV keyboards.
    async fn suggest(&self, query: &str, limit: usize) -> AppResult<Vec<SuggestItem>>;

    /// Full metadata for a media entry.
    async fn get_media_detail(&self, media_id: &str) -> AppResult<Option<MediaDetail>>;

    /// Ordered playable items (single feature for movies, seasons & episodes for series).
    async fn get_media_items(&self, media_id: &str) -> AppResult<Vec<PlayableItemDto>>;

    /// Resolve a playable item ID back to its parent media card and item metadata.
    async fn get_item(&self, item_id: &str) -> AppResult<Option<(MediaCard, PlayableItemDto)>>;

    /// List available streams/lanes for a playable item.
    async fn get_item_sources(&self, item_id: &str) -> AppResult<ItemSourcesResponse>;

    /// Available WebVTT/SRT subtitle tracks for a playable item.
    async fn get_item_subtitles(&self, item_id: &str) -> AppResult<Vec<SubtitleTrack>>;

    /// Resolve a concrete playback plan (direct HLS/MP4 URL, variants, subtitles).
    async fn resolve_playback(
        &self,
        item_id: &str,
        preferred_source_id: Option<&str>,
        resume_position_ms: i64,
    ) -> AppResult<PlaybackPlan>;

    /// Optional total counts for the Admin Portal overview.
    async fn stats(&self) -> (usize, usize);

    /// Render a local SVG poster or backdrop for self-contained offline operation.
    fn render_artwork(&self, slug: &str, wide: bool) -> Option<String>;

    /// Render a local WebVTT subtitle file for demo playback.
    fn render_subtitle(&self, slug: &str) -> Option<String>;
}
