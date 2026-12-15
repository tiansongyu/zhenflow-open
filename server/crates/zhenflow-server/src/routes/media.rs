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
    auth::{AuthContext, DEVICE_COOKIE_NAME, extract_client_ip, resolve_optional_auth},
    domain::{
        CatalogResponse, ContinueWatchingItem, HomeResponse, HotSearchResponse,
        ItemSourcesResponse, ItemSubtitlesResponse, MediaCard, MediaDetail, MediaItemsPagination,
        MediaItemsResponse, PlayableItemDto, PlaybackPlan, SearchResponse, SeasonGroup,
        SuggestItem, WatchHistoryEntry,
    },
    error::{AppError, AppResult},
    provider::CatalogFilter,
    ranking::{
        DEFAULT_JITTER_AMPLITUDE, current_hour_bucket, dedupe_history_by_media,
        is_randomized_catalog_sort, weighted_hot_terms, weighted_jitter_order,
    },
    state::AppState,
};

#[derive(Debug, Deserialize, Default)]
struct HomeQuery {
    region: Option<String>,
    locale: Option<String>,
    visit_seed: Option<String>,
    seed: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct CatalogQuery {
    kind: Option<String>,
    category: Option<String>,
    genre: Option<String>,
    year: Option<String>,
    sort: Option<String>,
    visit_seed: Option<String>,
    seed: Option<String>,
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
struct HotSearchQuery {
    limit: Option<usize>,
    visit_seed: Option<String>,
    seed: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct DetailQuery {
    #[allow(dead_code)]
    locale: Option<String>,
    bundle: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct ItemsQuery {
    season: Option<i32>,
    page: Option<usize>,
    page_size: Option<usize>,
    order: Option<String>,
    item_id: Option<String>,
    locate_item_id: Option<String>,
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

fn parse_bool_flag(raw: Option<&str>) -> bool {
    raw.map(str::trim)
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

fn resolve_actor_key(auth: Option<&AuthContext>, headers: &HeaderMap) -> String {
    if let Some(ctx) = auth {
        return format!("user:{}", ctx.user.id);
    }
    if let Some(cookie_hdr) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_hdr.split(';') {
            let trimmed = part.trim();
            if let Some(val) = trimmed.strip_prefix(&format!("{DEVICE_COOKIE_NAME}=")) {
                let clean = val.trim();
                if !clean.is_empty() {
                    return format!("guest:{clean}");
                }
            }
        }
    }
    if let Some(ip) = extract_client_ip(headers) {
        return format!("guest:{ip}");
    }
    "guest".to_string()
}

fn coalesce_seed(visit_seed: Option<&str>, seed: Option<&str>) -> Option<String> {
    visit_seed
        .or(seed)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

async fn home(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HomeQuery>,
) -> AppResult<Json<HomeResponse>> {
    let (mut hero, mut sections) = state.provider.home_shelves().await?;
    let auth = resolve_optional_auth(&state, &headers).await;
    let hour_bucket = current_hour_bucket(Utc::now());
    let actor_key = resolve_actor_key(auth.as_ref(), &headers);
    let effective_seed = coalesce_seed(q.visit_seed.as_deref(), q.seed.as_deref());

    // Deterministically rotate hero and each shelf using SHA-256 weighted jitter
    // keyed by (hour_bucket, actor_key, visit_seed).
    let mut hero_pool: Vec<MediaCard> = sections
        .first()
        .map(|s| s.items.clone())
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| hero.iter().cloned().collect());
    if !hero_pool.is_empty() {
        weighted_jitter_order(
            &mut hero_pool,
            hour_bucket,
            &actor_key,
            effective_seed.as_deref(),
            "home:hero",
            DEFAULT_JITTER_AMPLITUDE,
        );
        hero = hero_pool.into_iter().next().or(hero);
    }
    for sec in &mut sections {
        let scope = format!("home:{}", sec.key);
        weighted_jitter_order(
            &mut sec.items,
            hour_bucket,
            &actor_key,
            effective_seed.as_deref(),
            &scope,
            DEFAULT_JITTER_AMPLITUDE,
        );
    }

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
        user_progress.sort_by_key(|p| std::cmp::Reverse(p.updated_at));

        let user_wl: Vec<_> = store
            .watchlist
            .iter()
            .filter(|w| w.user_id == ctx.user.id)
            .cloned()
            .collect();

        let user_hist = dedupe_history_by_media(
            store
                .history
                .iter()
                .filter(|h| h.user_id == ctx.user.id)
                .cloned()
                .collect(),
        );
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
    headers: HeaderMap,
    Query(q): Query<CatalogQuery>,
) -> AppResult<Json<CatalogResponse>> {
    let parsed_year = q
        .year
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<i32>().ok());
    let limit = q.limit.unwrap_or(24).clamp(1, 100);
    let offset = q.offset.unwrap_or(0);
    let randomize = is_randomized_catalog_sort(q.sort.as_deref());

    if randomize {
        let auth = resolve_optional_auth(&state, &headers).await;
        let actor_key = resolve_actor_key(auth.as_ref(), &headers);
        let hour_bucket = current_hour_bucket(Utc::now());
        let effective_seed = coalesce_seed(q.visit_seed.as_deref(), q.seed.as_deref());

        let filter = CatalogFilter {
            kind: q.kind,
            category: q.category,
            genre: q.genre,
            year: parsed_year,
            sort: None,
            limit: 100,
            offset: 0,
        };
        let (mut items, total) = state.provider.list_catalog(&filter).await?;
        weighted_jitter_order(
            &mut items,
            hour_bucket,
            &actor_key,
            effective_seed.as_deref(),
            "catalog",
            DEFAULT_JITTER_AMPLITUDE,
        );
        let paged = items.into_iter().skip(offset).take(limit).collect();
        return Ok(Json(CatalogResponse { items: paged, total }));
    }

    let filter = CatalogFilter {
        kind: q.kind,
        category: q.category,
        genre: q.genre,
        year: parsed_year,
        sort: q.sort,
        limit,
        offset,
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
    let query = q.q.unwrap_or_default();
    let items: Vec<SuggestItem> = state
        .provider
        .suggest(&query, q.limit.unwrap_or(8))
        .await?;
    Ok(Json(serde_json::json!({
        "query": query,
        "suggestions": items,
        "items": items
    })))
}

async fn search_hot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HotSearchQuery>,
) -> AppResult<Json<HotSearchResponse>> {
    let auth = resolve_optional_auth(&state, &headers).await;
    let actor_key = resolve_actor_key(auth.as_ref(), &headers);
    let hour_bucket = current_hour_bucket(Utc::now());
    let effective_seed = coalesce_seed(q.visit_seed.as_deref(), q.seed.as_deref());
    let limit = q.limit.unwrap_or(12).clamp(1, 50);

    let (cards, _) = state
        .provider
        .list_catalog(&CatalogFilter {
            limit: 100,
            offset: 0,
            ..Default::default()
        })
        .await?;

    let terms = weighted_hot_terms(
        &cards,
        hour_bucket,
        &actor_key,
        effective_seed.as_deref(),
        limit,
    );
    let total = terms.len();
    Ok(Json(HotSearchResponse {
        items: terms.clone(),
        terms,
        total,
    }))
}

fn build_media_items_response(all_items: Vec<PlayableItemDto>, q: &ItemsQuery) -> MediaItemsResponse {
    let mut by_season: BTreeMap<i32, Vec<PlayableItemDto>> = BTreeMap::new();
    let mut specials = Vec::new();
    for item in all_items.clone() {
        if item.season_number == 0 {
            specials.push(item);
        } else {
            by_season.entry(item.season_number).or_default().push(item);
        }
    }

    let order = q.order.clone().unwrap_or_else(|| "asc".into());
    let desc = order.eq_ignore_ascii_case("desc");

    let seasons: Vec<SeasonGroup> = by_season
        .into_iter()
        .map(|(season_number, mut items)| {
            if desc {
                items.reverse();
            }
            SeasonGroup {
                season_number,
                title: format!("第 {season_number} 季"),
                episode_count: items.len(),
                items,
            }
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

    let page = q.page.unwrap_or(1).max(1);
    let page_size = q.page_size.unwrap_or(30).clamp(1, 100);
    let total_items = season_items.len();
    let total_pages = total_items.div_ceil(page_size).max(1);

    let locate_id = q.locate_item_id.as_deref().or(q.item_id.as_deref());
    let located_idx = locate_id.and_then(|iid| all_items.iter().position(|it| it.id == iid));
    let located_item = located_idx.map(|i| all_items[i].clone());
    let prev_item = located_idx
        .and_then(|i| i.checked_sub(1))
        .map(|i| all_items[i].clone());
    let next_item = located_idx.and_then(|i| all_items.get(i + 1).cloned());

    MediaItemsResponse {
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
    }
}

async fn media_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<DetailQuery>,
) -> AppResult<Json<MediaDetail>> {
    let mut detail = state
        .provider
        .get_media_detail(&id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("media {id} not found")))?;

    let auth = resolve_optional_auth(&state, &headers).await;
    if let Some(ref ctx) = auth {
        let latest_progress = {
            let store = state.store.read().await;
            detail.watchlist_status = store
                .watchlist
                .iter()
                .find(|w| w.user_id == ctx.user.id && w.media_id == detail.id)
                .map(|w| w.list_status.clone());
            store
                .progress
                .iter()
                .filter(|p| p.user_id == ctx.user.id && p.media_id == detail.id && p.position_ms > 0)
                .max_by_key(|p| p.updated_at)
                .cloned()
        };

        if let Some(p) = latest_progress
            && let Some((card, item)) = state.provider.get_item(&p.item_id).await?
        {
            let dur = p.duration_ms.or(item.duration_ms);
            let pct = dur
                .filter(|d| *d > 0)
                .map(|d| ((p.position_ms as f64 / d as f64) * 100.0).clamp(0.0, 100.0))
                .unwrap_or(0.0);
            detail.continue_state = Some(ContinueWatchingItem {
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

    if parse_bool_flag(q.bundle.as_deref()) {
        let mut all_items = state.provider.get_media_items(&detail.id).await?;
        if let Some(ref ctx) = auth {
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

        let target_item_id = detail
            .continue_state
            .as_ref()
            .map(|c| c.item_id.clone())
            .or_else(|| detail.default_item_id.clone())
            .or_else(|| all_items.first().map(|i| i.id.clone()));

        let initial_items = build_media_items_response(all_items, &ItemsQuery::default());
        let initial_sources = if let Some(tid) = target_item_id {
            state.provider.get_item_sources(&tid).await.ok()
        } else {
            None
        };

        detail.initial_items = Some(initial_items);
        detail.initial_sources = initial_sources;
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

    Ok(Json(build_media_items_response(all_items, &q)))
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

#[derive(Debug, Deserialize)]
struct ReportSourceReq {
    #[serde(default)]
    reason: Option<String>,
}

async fn report_source_stub(
    Path(source_id): Path<String>,
    body: Option<Json<ReportSourceReq>>,
) -> Json<serde_json::Value> {
    let reason = body
        .and_then(|Json(req)| req.reason)
        .unwrap_or_else(|| "wrong_match".to_string());
    Json(serde_json::json!({
        "ok": true,
        "source_id": source_id,
        "reason": reason,
        "disabled_sources": 0,
        "share_pwd_id": null,
        "message": "已记录该片源反馈（开源参考服务端不自动修改演示源）"
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/home", get(home))
        .route("/catalog", get(catalog))
        .route("/charts/{section}", get(chart_or_recommendation))
        .route("/recommendations/{platform}", get(chart_or_recommendation))
        .route("/search", get(search))
        .route("/search/suggest", get(search_suggest))
        .route("/search/hot", get(search_hot))
        .route("/media/poster/{file}", get(serve_poster_svg))
        .route("/media/backdrop/{file}", get(serve_backdrop_svg))
        .route("/media/subtitle/{file}", get(serve_subtitle_vtt))
        .route("/media/image-proxy", get(local_image_proxy))
        .route("/media/{id}", get(media_detail))
        .route("/media/{id}/items", get(media_items))
        .route("/items/{item_id}/sources", get(item_sources))
        .route("/items/{item_id}/subtitles", get(item_subtitles))
        .route("/sources/{source_id}/report", post(report_source_stub))
        .route("/playback/resolve", post(resolve_playback))
}
