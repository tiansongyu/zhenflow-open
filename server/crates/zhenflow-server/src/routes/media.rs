use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::Utc;
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

use crate::{
    auth::resolve_optional_auth,
    domain::{
        CatalogResponse, ContinueWatchingItem, HomeResponse, ItemSourcesResponse,
        ItemSubtitlesResponse, MediaCard, MediaDetail, MediaItemsPagination, MediaItemsResponse,
        PlaybackPlan, SearchResponse, SeasonGroup, SuggestItem, WatchHistoryEntry,
    },
    error::{AppError, AppResult},
    provider::CatalogFilter,
    state::AppState,
};

#[derive(Debug, Deserialize, Default)]
struct HomeQuery {
    region: Option<String>,
    locale: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct CatalogQuery {
    kind: Option<String>,
    category: Option<String>,
    genre: Option<String>,
    year: Option<i32>,
    sort: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
struct SearchQuery {
    q: Option<String>,
    category: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
struct ItemsQuery {
    season: Option<i32>,
    page: Option<usize>,
    page_size: Option<usize>,
    order: Option<String>,
    item_id: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct ResolvePlaybackReq {
    item_id: String,
    source_id: Option<String>,
    preferred_source_id: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct ImageProxyQuery {
    url: Option<String>,
}

async fn home(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HomeQuery>,
) -> AppResult<Json<HomeResponse>> {
    let (mut hero, mut sections) = state.provider.home_shelves().await?;
    let auth = resolve_optional_auth(&state, &headers).await;

    let mut continue_watching = Vec::new();
    let mut watchlist = Vec::new();
    let mut recent_history = Vec::new();

    if let Some(ctx) = auth {
        let store = state.store.read().await;
        let wl_map: HashMap<&str, &str> = store
            .watchlist
            .iter()
            .filter(|w| w.user_id == ctx.user.id)
            .map(|w| (w.media_id.as_str(), w.list_status.as_str()))
            .collect();

        if let Some(ref mut h) = hero
            && let Some(st) = wl_map.get(h.id.as_str())
        {
            h.watchlist_status = Some((*st).to_string());
        }
        for sec in &mut sections {
            for item in &mut sec.items {
                if let Some(st) = wl_map.get(item.id.as_str()) {
                    item.watchlist_status = Some((*st).to_string());
                }
            }
        }

        let mut user_progress: Vec<_> = store
            .progress
            .iter()
            .filter(|p| p.user_id == ctx.user.id && p.position_ms > 0 && !p.completed)
            .cloned()
            .collect();
        user_progress.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));

        let user_wl: Vec<_> = store
            .watchlist
            .iter()
            .filter(|w| w.user_id == ctx.user.id)
            .cloned()
            .collect();

        let mut user_hist: Vec<_> = store
            .history
            .iter()
            .filter(|h| h.user_id == ctx.user.id)
            .cloned()
            .collect();
        user_hist.sort_by(|a, b| b.watched_at.cmp(&a.watched_at));
        drop(store);

        for p in user_progress.into_iter().take(12) {
            if let Some((card, item)) = state.provider.get_item(&p.item_id).await? {
                let dur = p.duration_ms.or(item.duration_ms);
                let pct = dur
                    .filter(|d| *d > 0)
                    .map(|d| ((p.position_ms as f64 / d as f64) * 100.0).clamp(0.0, 100.0))
                    .unwrap_or(0.0);
                continue_watching.push(ContinueWatchingItem {
                    media_id: card.id,
                    item_id: item.id,
                    kind: card.kind,
                    content_category: card.content_category,
                    title: card.title,
                    poster_url: card.poster_url,
                    backdrop_url: card.backdrop_url,
                    still_url: item.still_url,
                    season_number: item.season_number,
                    episode_number: item.episode_number,
                    item_title: item.title,
                    position_ms: p.position_ms,
                    duration_ms: dur,
                    progress_percent: pct,
                    last_watched_at: p.updated_at,
                });
            }
        }

        for w in user_wl.into_iter().take(18) {
            if let Some(detail) = state.provider.get_media_detail(&w.media_id).await? {
                watchlist.push(MediaCard {
                    id: detail.id,
                    kind: detail.kind,
                    content_category: detail.content_category,
                    title: detail.title,
                    original_title: detail.original_title,
                    release_year: detail.release_year,
                    overview: detail.overview,
                    poster_url: detail.poster_url,
                    backdrop_url: detail.backdrop_url,
                    douban_rating: detail.douban_rating,
                    imdb_rating: detail.imdb_rating,
                    vote_average: detail.vote_average,
                    runtime_minutes: detail.runtime_minutes,
                    genres: detail.genres,
                    quark_source_count: detail.source_summary.quark_count,
                    standard_source_count: detail.source_summary.standard_count,
                    platforms: detail.platforms.into_iter().map(|p| p.name).collect(),
                    main_season_count: detail.main_season_count,
                    main_episode_count: detail.main_episode_count,
                    watchlist_status: Some(w.list_status),
                });
            }
        }

        for h in user_hist.into_iter().take(12) {
            if let Some((card, item)) = state.provider.get_item(&h.item_id).await? {
                recent_history.push(WatchHistoryEntry {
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
    }

    Ok(Json(HomeResponse {
        region: q.region.unwrap_or_else(|| "GLOBAL".into()),
        locale: q.locale.unwrap_or_else(|| "zh-CN".into()),
        generated_at: Utc::now(),
        hero,
        continue_watching,
        watchlist,
        recent_history,
        sections,
    }))
}

async fn catalog(
    State(state): State<AppState>,
    Query(q): Query<CatalogQuery>,
) -> AppResult<Json<CatalogResponse>> {
    let filter = CatalogFilter {
        kind: q.kind,
        category: q.category,
        genre: q.genre,
        year: q.year,
        sort: q.sort,
        limit: q.limit.unwrap_or(24),
        offset: q.offset.unwrap_or(0),
    };
    let (items, total) = state.provider.list_catalog(&filter).await?;
    Ok(Json(CatalogResponse { items, total }))
}

async fn chart_or_recommendation(
    State(state): State<AppState>,
    Path(_key): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let (items, total) = state.provider.list_catalog(&CatalogFilter::default()).await?;
    Ok(Json(serde_json::json!({
        "items": items,
        "total": total,
    })))
}

async fn search(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<SearchResponse>> {
    let query = q.q.unwrap_or_default();
    let items = state.provider.search(&query, q.category.as_deref()).await?;
    let total = items.len();
    Ok(Json(SearchResponse {
        query,
        items,
        people: Vec::new(),
        total,
    }))
}

async fn search_suggest(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let items: Vec<SuggestItem> = state
        .provider
        .suggest(q.q.as_deref().unwrap_or(""), q.limit.unwrap_or(8))
        .await?;
    Ok(Json(serde_json::json!({ "items": items })))
}

async fn media_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Json<MediaDetail>> {
    let mut detail = state
        .provider
        .get_media_detail(&id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("media {id} not found")))?;

    if let Some(ctx) = resolve_optional_auth(&state, &headers).await {
        let store = state.store.read().await;
        detail.watchlist_status = store
            .watchlist
            .iter()
            .find(|w| w.user_id == ctx.user.id && w.media_id == detail.id)
            .map(|w| w.list_status.clone());
    }
    Ok(Json(detail))
}

async fn media_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<ItemsQuery>,
) -> AppResult<Json<MediaItemsResponse>> {
    let mut all_items = state.provider.get_media_items(&id).await?;
    if all_items.is_empty() {
        return Err(AppError::NotFound(format!("media {id} not found")));
    }

    if let Some(ctx) = resolve_optional_auth(&state, &headers).await {
        let store = state.store.read().await;
        for item in &mut all_items {
            if let Some(p) = store
                .progress
                .iter()
                .find(|p| p.user_id == ctx.user.id && p.item_id == item.id)
            {
                item.position_ms = p.position_ms;
                item.completed = p.completed;
            }
        }
    }

    let mut by_season: BTreeMap<i32, Vec<_>> = BTreeMap::new();
    let mut specials = Vec::new();
    for item in all_items.clone() {
        if item.season_number == 0 {
            specials.push(item);
        } else {
            by_season.entry(item.season_number).or_default().push(item);
        }
    }

    let seasons: Vec<SeasonGroup> = by_season
        .into_iter()
        .map(|(season_number, items)| SeasonGroup {
            season_number,
            title: format!("第 {season_number} 季"),
            episode_count: items.len(),
            items,
        })
        .collect();

    let recommended_view = if all_items.len() > 24 { "matrix" } else { "stills" }.to_string();

    let target_season = q
        .season
        .or_else(|| seasons.first().map(|s| s.season_number))
        .unwrap_or(1);
    let season_items = seasons
        .iter()
        .find(|s| s.season_number == target_season)
        .map(|s| s.items.clone())
        .unwrap_or_default();

    let order = q.order.unwrap_or_else(|| "asc".into());
    let page = q.page.unwrap_or(1).max(1);
    let page_size = q.page_size.unwrap_or(30).clamp(1, 100);
    let total_items = season_items.len();
    let total_pages = total_items.div_ceil(page_size).max(1);

    let located_idx = q
        .item_id
        .as_deref()
        .and_then(|iid| all_items.iter().position(|it| it.id == iid));
    let located_item = located_idx.map(|i| all_items[i].clone());
    let prev_item = located_idx.and_then(|i| i.checked_sub(1)).map(|i| all_items[i].clone());
    let next_item = located_idx.and_then(|i| all_items.get(i + 1).cloned());

    Ok(Json(MediaItemsResponse {
        seasons,
        specials: specials.clone(),
        recommended_view,
        pagination: Some(MediaItemsPagination {
            season_number: target_season,
            page,
            page_size,
            total_items,
            total_pages,
            order,
            has_prev: page > 1,
            has_next: page < total_pages,
            specials_count: specials.len(),
            located_item,
            prev_item,
            next_item,
        }),
    }))
}

async fn item_sources(
    State(state): State<AppState>,
    Path(item_id): Path<String>,
) -> AppResult<Json<ItemSourcesResponse>> {
    let resp = state.provider.get_item_sources(&item_id).await?;
    Ok(Json(resp))
}

async fn item_subtitles(
    State(state): State<AppState>,
    Path(item_id): Path<String>,
) -> AppResult<Json<ItemSubtitlesResponse>> {
    let subtitles = state.provider.get_item_subtitles(&item_id).await?;
    Ok(Json(ItemSubtitlesResponse {
        item_id,
        imdb_id: None,
        subtitles,
    }))
}

async fn resolve_playback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ResolvePlaybackReq>,
) -> AppResult<Json<PlaybackPlan>> {
    let mut resume_ms = 0;
    if let Some(ctx) = resolve_optional_auth(&state, &headers).await {
        let store = state.store.read().await;
        if let Some(p) = store
            .progress
            .iter()
            .find(|p| p.user_id == ctx.user.id && p.item_id == req.item_id)
        {
            resume_ms = p.position_ms;
        }
    }
    let chosen_source = req.source_id.or(req.preferred_source_id);
    let plan = state
        .provider
        .resolve_playback(&req.item_id, chosen_source.as_deref(), resume_ms)
        .await?;
    Ok(Json(plan))
}

async fn serve_poster_svg(
    State(state): State<AppState>,
    Path(file): Path<String>,
) -> AppResult<impl IntoResponse> {
    let slug = file.trim_end_matches(".svg");
    let svg = state
        .provider
        .render_artwork(slug, false)
        .ok_or_else(|| AppError::NotFound("poster not found".into()))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=604800, immutable"),
        ],
        svg,
    ))
}

async fn serve_backdrop_svg(
    State(state): State<AppState>,
    Path(file): Path<String>,
) -> AppResult<impl IntoResponse> {
    let slug = file.trim_end_matches(".svg");
    let svg = state
        .provider
        .render_artwork(slug, true)
        .ok_or_else(|| AppError::NotFound("backdrop not found".into()))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=604800, immutable"),
        ],
        svg,
    ))
}

async fn serve_subtitle_vtt(
    State(state): State<AppState>,
    Path(file): Path<String>,
) -> AppResult<impl IntoResponse> {
    let slug = file.trim_end_matches(".vtt");
    let vtt = state
        .provider
        .render_subtitle(slug)
        .ok_or_else(|| AppError::NotFound("subtitle not found".into()))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/vtt; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        vtt,
    ))
}

/// Safe local-only image proxy endpoint (rejects arbitrary external URLs to prevent SSRF).
async fn local_image_proxy(
    State(state): State<AppState>,
    Query(q): Query<ImageProxyQuery>,
) -> AppResult<impl IntoResponse> {
    let raw = q.url.unwrap_or_default();
    if let Some(slug) = raw.split("/api/v1/media/poster/").nth(1) {
        let clean = slug.split('?').next().unwrap_or(slug).trim_end_matches(".svg");
        if let Some(svg) = state.provider.render_artwork(clean, false) {
            return Ok((
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
                    (header::CACHE_CONTROL, "public, max-age=604800, immutable"),
                ],
                svg,
            ));
        }
    }
    if let Some(slug) = raw.split("/api/v1/media/backdrop/").nth(1) {
        let clean = slug.split('?').next().unwrap_or(slug).trim_end_matches(".svg");
        if let Some(svg) = state.provider.render_artwork(clean, true) {
            return Ok((
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
                    (header::CACHE_CONTROL, "public, max-age=604800, immutable"),
                ],
                svg,
            ));
        }
    }
    Err(AppError::BadRequest(
        "external image proxying is disabled in the open-source reference server".into(),
    ))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/home", get(home))
        .route("/catalog", get(catalog))
        .route("/charts/{section}", get(chart_or_recommendation))
        .route("/recommendations/{platform}", get(chart_or_recommendation))
        .route("/search", get(search))
        .route("/search/suggest", get(search_suggest))
        .route("/media/poster/{file}", get(serve_poster_svg))
        .route("/media/backdrop/{file}", get(serve_backdrop_svg))
        .route("/media/subtitle/{file}", get(serve_subtitle_vtt))
        .route("/media/image-proxy", get(local_image_proxy))
        .route("/media/{id}", get(media_detail))
        .route("/media/{id}/items", get(media_items))
        .route("/items/{item_id}/sources", get(item_sources))
        .route("/items/{item_id}/subtitles", get(item_subtitles))
        .route("/playback/resolve", post(resolve_playback))
}
