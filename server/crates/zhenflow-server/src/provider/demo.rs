use async_trait::async_trait;
use chrono::{Duration, Utc};
use pinyin::ToPinyin;
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    domain::{
        CreditDto, ExternalLauncher, HomeSection, ItemSourcesResponse, MediaCard, MediaDetail,
        MediaSourceDto, PlatformAvailabilityDto, PlayableItemDto, PlaybackPlan, SourceSummary,
        StreamQualityVariant, SubtitleTrack, SuggestItem,
    },
    error::{AppError, AppResult},
    provider::{CatalogFilter, MediaProvider},
    ranking::{sanitize_f64, sanitize_search_query},
};

#[derive(Debug, Clone)]
struct DemoEpisode {
    id: String,
    season_number: i32,
    episode_number: i32,
    title: String,
    overview: String,
    duration_ms: i64,
    stream_url: String,
    stream_protocol: String,
}

#[derive(Debug, Clone)]
struct DemoEntry {
    id: String,
    slug: String,
    kind: String,
    content_category: String,
    title: String,
    original_title: String,
    tagline: String,
    overview: String,
    release_year: i32,
    runtime_minutes: i32,
    rating: f64,
    studio: String,
    license_note: String,
    genres: Vec<String>,
    origin_countries: Vec<String>,
    palette: (&'static str, &'static str, &'static str),
    credits: Vec<CreditDto>,
    episodes: Vec<DemoEpisode>,
}

/// Built-in 100% legal Creative Commons (CC-BY) Open Cinema demo provider.
///
/// All metadata represents open-licensed films (primarily Blender Studio CC-BY
/// Open Movies) paired with locally generated SVG artwork and WebVTT subtitles.
/// Users can replace this provider with their own NAS / Jellyfin / Emby / WebDAV
/// implementation of [`MediaProvider`].
pub struct DemoMediaProvider {
    entries: Vec<DemoEntry>,
}

impl DemoMediaProvider {
    pub fn new(custom_stream_override: Option<String>) -> Self {
        let stream = |default_url: &str| -> String {
            custom_stream_override
                .clone()
                .unwrap_or_else(|| default_url.to_string())
        };

        // Publicly redistributable CC-BY Blender Open Movies sample streams.
        let bbb = stream("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4");
        let sintel = stream("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4");
        let tos = stream("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4");
        let ed = stream("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4");

        let entries = vec![
            DemoEntry {
                id: "demo-tears-of-steel".into(),
                slug: "tears-of-steel".into(),
                kind: "movie".into(),
                content_category: "movie".into(),
                title: "钢铁之泪".into(),
                original_title: "Tears of Steel".into(),
                tagline: "CC-BY 3.0 · Blender Foundation 科幻实拍与视效开源电影".into(),
                overview: "在近未来阿姆斯特丹，一群年轻工程师与战士聚集在旧教堂中，试图借助记忆重构装置挽回失落的过去并抵御失控机械体。全片以 4K 开源管线制作，用于展示 ZhenFlow 的电影详情页与多清晰度播放器交互。".into(),
                release_year: 2012,
                runtime_minutes: 12,
                rating: 8.6,
                studio: "Blender Foundation".into(),
                license_note: "CC-BY 3.0 Open Movie".into(),
                genres: vec!["科幻".into(), "动作".into(), "开源电影".into()],
                origin_countries: vec!["Netherlands".into()],
                palette: ("#0B1220", "#1E3A8A", "#38BDF8"),
                credits: vec![
                    CreditDto {
                        person_id: "p-ian-hubert".into(),
                        name: "Ian Hubert".into(),
                        original_name: Some("Ian Hubert".into()),
                        role: "director".into(),
                        character_name: None,
                        avatar_url: None,
                    },
                    CreditDto {
                        person_id: "p-ton-roosendaal".into(),
                        name: "Ton Roosendaal".into(),
                        original_name: Some("Ton Roosendaal".into()),
                        role: "writer".into(),
                        character_name: None,
                        avatar_url: None,
                    },
                ],
                episodes: vec![DemoEpisode {
                    id: "item-tears-of-steel-main".into(),
                    season_number: 1,
                    episode_number: 1,
                    title: "正片 · Tears of Steel (CC-BY)".into(),
                    overview: "Blender Open Movie 4K VFX Showcase".into(),
                    duration_ms: 734_000,
                    stream_url: tos.clone(),
                    stream_protocol: "http_range".into(),
                }],
            },
            DemoEntry {
                id: "demo-sintel".into(),
                slug: "sintel".into(),
                kind: "movie".into(),
                content_category: "anime".into(),
                title: "辛特尔".into(),
                original_title: "Sintel".into(),
                tagline: "CC-BY 3.0 · 跨国开源动画史诗短片".into(),
                overview: "孤独的旅人辛特尔在风雪与荒漠中四处寻觅她曾救助过的幼龙 Scales。本片完整展示 ZhenFlow 的动画分类标签、内置 WebVTT 字幕轨切换、倍速记忆与移动端全屏触控体验。".into(),
                release_year: 2010,
                runtime_minutes: 15,
                rating: 8.9,
                studio: "Blender Institute".into(),
                license_note: "CC-BY 3.0 Open Movie".into(),
                genres: vec!["动画".into(), "奇幻".into(), "冒险".into()],
                origin_countries: vec!["Netherlands".into()],
                palette: ("#1A0F14", "#7C2D12", "#F59E0B"),
                credits: vec![CreditDto {
                    person_id: "p-colin-levy".into(),
                    name: "Colin Levy".into(),
                    original_name: Some("Colin Levy".into()),
                    role: "director".into(),
                    character_name: None,
                    avatar_url: None,
                }],
                episodes: vec![DemoEpisode {
                    id: "item-sintel-main".into(),
                    season_number: 1,
                    episode_number: 1,
                    title: "正片 · Sintel (CC-BY)".into(),
                    overview: "Blender Open Movie Fantasy Animation".into(),
                    duration_ms: 888_000,
                    stream_url: sintel.clone(),
                    stream_protocol: "http_range".into(),
                }],
            },
            DemoEntry {
                id: "demo-big-buck-bunny".into(),
                slug: "big-buck-bunny".into(),
                kind: "movie".into(),
                content_category: "anime".into(),
                title: "大雄兔".into(),
                original_title: "Big Buck Bunny".into(),
                tagline: "CC-BY 3.0 · 全球流媒体基准测试经典动画".into(),
                overview: "温柔体格庞大的森林兔子在明媚春日里遭遇三只调皮啮齿动物的恶作剧，最终用充满创意的机关给予反击。作为流媒体播放器最经典的开源测试片源，适合检验跨端硬解与音画同步。".into(),
                release_year: 2008,
                runtime_minutes: 10,
                rating: 8.7,
                studio: "Blender Institute".into(),
                license_note: "CC-BY 3.0 Open Movie".into(),
                genres: vec!["动画".into(), "喜剧".into(), "家庭".into()],
                origin_countries: vec!["Netherlands".into()],
                palette: ("#071A14", "#065F46", "#34D399"),
                credits: vec![CreditDto {
                    person_id: "p-sacha-goedegebure".into(),
                    name: "Sacha Goedegebure".into(),
                    original_name: Some("Sacha Goedegebure".into()),
                    role: "director".into(),
                    character_name: None,
                    avatar_url: None,
                }],
                episodes: vec![DemoEpisode {
                    id: "item-bbb-main".into(),
                    season_number: 1,
                    episode_number: 1,
                    title: "正片 · Big Buck Bunny (CC-BY)".into(),
                    overview: "Classic Open Source 60fps Animation Reference".into(),
                    duration_ms: 596_000,
                    stream_url: bbb.clone(),
                    stream_protocol: "http_range".into(),
                }],
            },
            DemoEntry {
                id: "demo-elephants-dream".into(),
                slug: "elephants-dream".into(),
                kind: "movie".into(),
                content_category: "movie".into(),
                title: "大象之梦".into(),
                original_title: "Elephants Dream".into(),
                tagline: "CC-BY 2.5 · 世界上第一部全开源 3D 电影".into(),
                overview: "年迈的 Proog 带领年轻的 Emo 穿行于一座永无止境的超现实机械迷宫，两人对现实与幻想的分歧逐渐撕裂彼此的信任。用于演示 ZhenFlow 的高对比暗色影院排版。".into(),
                release_year: 2006,
                runtime_minutes: 11,
                rating: 8.2,
                studio: "Orange Open Movie Project".into(),
                license_note: "CC-BY 2.5 Open Movie".into(),
                genres: vec!["科幻".into(), "悬疑".into(), "艺术".into()],
                origin_countries: vec!["Netherlands".into()],
                palette: ("#11101C", "#4C1D95", "#A78BFA"),
                credits: vec![CreditDto {
                    person_id: "p-bassam-kurdali".into(),
                    name: "Bassam Kurdali".into(),
                    original_name: Some("Bassam Kurdali".into()),
                    role: "director".into(),
                    character_name: None,
                    avatar_url: None,
                }],
                episodes: vec![DemoEpisode {
                    id: "item-ed-main".into(),
                    season_number: 1,
                    episode_number: 1,
                    title: "正片 · Elephants Dream (CC-BY)".into(),
                    overview: "First Open Movie by Blender Foundation".into(),
                    duration_ms: 653_000,
                    stream_url: ed.clone(),
                    stream_protocol: "http_range".into(),
                }],
            },
            DemoEntry {
                id: "demo-open-anthology".into(),
                slug: "open-cinema-anthology".into(),
                kind: "series".into(),
                content_category: "series".into(),
                title: "开源影院精选剧集".into(),
                original_title: "Open Cinema Anthology".into(),
                tagline: "多季多集 · 演示选集矩阵、剧照卡片与 92% 跨集自动连播".into(),
                overview: "由多部 CC-BY 开源短片编排而成的两季演示剧集，完整展示 ZhenFlow 剧集详情页的分季切换、单集续播、车机模式一键切集以及 Android TV / Switch 10-foot 焦点网格。".into(),
                release_year: 2024,
                runtime_minutes: 12,
                rating: 9.1,
                studio: "Open Cinema Collective".into(),
                license_note: "CC-BY Open Anthology".into(),
                genres: vec!["剧集".into(), "科幻".into(), "动画".into()],
                origin_countries: vec!["Global".into()],
                palette: ("#0C1424", "#1D4ED8", "#60A5FA"),
                credits: vec![CreditDto {
                    person_id: "p-blender-studio".into(),
                    name: "Blender Studio Team".into(),
                    original_name: Some("Blender Studio".into()),
                    role: "director".into(),
                    character_name: None,
                    avatar_url: None,
                }],
                episodes: vec![
                    DemoEpisode {
                        id: "item-anthology-s1e1".into(),
                        season_number: 1,
                        episode_number: 1,
                        title: "序幕：春日森林".into(),
                        overview: "第一季第 1 集 · 演示片头续播与画质切换。".into(),
                        duration_ms: 596_000,
                        stream_url: bbb.clone(),
                        stream_protocol: "http_range".into(),
                    },
                    DemoEpisode {
                        id: "item-anthology-s1e2".into(),
                        season_number: 1,
                        episode_number: 2,
                        title: "雪原寻龙".into(),
                        overview: "第一季第 2 集 · 演示跨集自动连播与多语言字幕。".into(),
                        duration_ms: 888_000,
                        stream_url: sintel.clone(),
                        stream_protocol: "http_range".into(),
                    },
                    DemoEpisode {
                        id: "item-anthology-s1e3".into(),
                        season_number: 1,
                        episode_number: 3,
                        title: "机械教堂".into(),
                        overview: "第一季第 3 集 · 演示实拍合成与高码率缓冲策略。".into(),
                        duration_ms: 734_000,
                        stream_url: tos.clone(),
                        stream_protocol: "http_range".into(),
                    },
                    DemoEpisode {
                        id: "item-anthology-s2e1".into(),
                        season_number: 2,
                        episode_number: 1,
                        title: "镜面迷宫".into(),
                        overview: "第二季第 1 集 · 演示多季切换与分季进度同步。".into(),
                        duration_ms: 653_000,
                        stream_url: ed.clone(),
                        stream_protocol: "http_range".into(),
                    },
                    DemoEpisode {
                        id: "item-anthology-s2e2".into(),
                        season_number: 2,
                        episode_number: 2,
                        title: "帧流再启".into(),
                        overview: "第二季第 2 集 · 演示完播回写与收藏联动。".into(),
                        duration_ms: 596_000,
                        stream_url: bbb.clone(),
                        stream_protocol: "http_range".into(),
                    },
                ],
            },
            DemoEntry {
                id: "demo-open-doc-series".into(),
                slug: "open-vfx-chronicles".into(),
                kind: "series".into(),
                content_category: "documentary".into(),
                title: "开源视效纪实".into(),
                original_title: "Open VFX Chronicles".into(),
                tagline: "CC-BY · 纪录片宽幅章节布局演示".into(),
                overview: "记录开源 3D 创作工具如何驱动独立电影团队完成角色绑定、布料模拟与实时渲染管线。展示 ZhenFlow 纪录片分类与大屏宽卡排版。".into(),
                release_year: 2023,
                runtime_minutes: 14,
                rating: 8.8,
                studio: "Open Media Lab".into(),
                license_note: "CC-BY Documentary Demo".into(),
                genres: vec!["纪录片".into(), "科技".into(), "影视幕后".into()],
                origin_countries: vec!["Global".into()],
                palette: ("#0F171A", "#0F766E", "#2DD4BF"),
                credits: vec![CreditDto {
                    person_id: "p-open-lab".into(),
                    name: "Open Media Lab".into(),
                    original_name: Some("Open Media Lab".into()),
                    role: "director".into(),
                    character_name: None,
                    avatar_url: None,
                }],
                episodes: vec![
                    DemoEpisode {
                        id: "item-doc-s1e1".into(),
                        season_number: 1,
                        episode_number: 1,
                        title: "第 1 章 · 实时渲染与色彩空间".into(),
                        overview: "探索 OLED 暗场渲染与跨终端色彩一致性。".into(),
                        duration_ms: 734_000,
                        stream_url: tos,
                        stream_protocol: "http_range".into(),
                    },
                    DemoEpisode {
                        id: "item-doc-s1e2".into(),
                        season_number: 1,
                        episode_number: 2,
                        title: "第 2 章 · 多端流体交互设计".into(),
                        overview: "桌面、移动端 PWA、车机大触控、Android TV 与 Switch 掌机的一致性架构。".into(),
                        duration_ms: 653_000,
                        stream_url: ed,
                        stream_protocol: "http_range".into(),
                    },
                ],
            },
        ];

        Self { entries }
    }

    fn card_of(&self, e: &DemoEntry) -> MediaCard {
        let seasons: std::collections::HashSet<i32> =
            e.episodes.iter().map(|ep| ep.season_number).collect();
        MediaCard {
            id: e.id.clone(),
            kind: e.kind.clone(),
            content_category: e.content_category.clone(),
            title: e.title.clone(),
            original_title: Some(e.original_title.clone()),
            release_year: Some(e.release_year),
            overview: Some(e.overview.clone()),
            poster_url: Some(format!("/api/v1/media/poster/{}.svg", e.slug)),
            backdrop_url: Some(format!("/api/v1/media/backdrop/{}.svg", e.slug)),
            douban_rating: Some(e.rating),
            imdb_rating: Some((e.rating - 0.2).max(1.0)),
            vote_average: Some(e.rating),
            runtime_minutes: Some(e.runtime_minutes),
            genres: e.genres.clone(),
            quark_source_count: 0,
            standard_source_count: 2,
            platforms: vec!["CC-BY Open Demo".into()],
            main_season_count: seasons.len() as i32,
            main_episode_count: e.episodes.len() as i32,
            watchlist_status: None,
        }
    }

    /// Match and deterministically score a query against an entry.
    /// Higher score = stronger match; returns `(score, matched_alias)`.
    fn score_query(e: &DemoEntry, q_lower: &str) -> Option<(f64, String)> {
        let rating_tiebreak = sanitize_f64(e.rating).clamp(0.0, 10.0) * 0.01;
        if q_lower.is_empty() {
            return Some((1.0 + rating_tiebreak, e.title.clone()));
        }

        let title_lower = e.title.to_lowercase();
        let orig_lower = e.original_title.to_lowercase();

        if title_lower == q_lower {
            return Some((100.0 + rating_tiebreak, e.title.clone()));
        }
        if orig_lower == q_lower {
            return Some((96.0 + rating_tiebreak, e.original_title.clone()));
        }
        if title_lower.starts_with(q_lower) {
            return Some((85.0 + rating_tiebreak, e.title.clone()));
        }
        if orig_lower.starts_with(q_lower) {
            return Some((80.0 + rating_tiebreak, e.original_title.clone()));
        }
        if title_lower.contains(q_lower) {
            return Some((70.0 + rating_tiebreak, e.title.clone()));
        }
        if orig_lower.contains(q_lower) {
            return Some((65.0 + rating_tiebreak, e.original_title.clone()));
        }

        let full_py: String = e
            .title
            .chars()
            .filter_map(|c| c.to_pinyin().map(|p| p.plain().to_string()))
            .collect();
        if !full_py.is_empty() && full_py.contains(q_lower) {
            let bonus = if full_py.starts_with(q_lower) { 5.0 } else { 0.0 };
            return Some((55.0 + bonus + rating_tiebreak, e.title.clone()));
        }

        let initials: String = e
            .title
            .chars()
            .filter_map(|c| {
                c.to_pinyin()
                    .and_then(|p| p.plain().chars().next())
                    .or_else(|| c.is_ascii_alphanumeric().then(|| c.to_ascii_lowercase()))
            })
            .collect();
        if !initials.is_empty() && initials.contains(q_lower) {
            let bonus = if initials.starts_with(q_lower) { 5.0 } else { 0.0 };
            return Some((45.0 + bonus + rating_tiebreak, format!("{} ({})", e.title, initials)));
        }

        if e.genres.iter().any(|g| g.to_lowercase().contains(q_lower)) {
            return Some((35.0 + rating_tiebreak, e.title.clone()));
        }
        None
    }
}

#[async_trait]
impl MediaProvider for DemoMediaProvider {
    fn provider_name(&self) -> &'static str {
        "cc_open_demo"
    }

    async fn home_shelves(&self) -> AppResult<(Option<MediaCard>, Vec<HomeSection>)> {
        let all: Vec<MediaCard> = self.entries.iter().map(|e| self.card_of(e)).collect();
        let hero = all.first().cloned();

        let movies: Vec<MediaCard> = all
            .iter()
            .filter(|c| c.content_category == "movie")
            .cloned()
            .collect();
        let series: Vec<MediaCard> = all
            .iter()
            .filter(|c| c.content_category == "series" || c.content_category == "documentary")
            .cloned()
            .collect();
        let anime: Vec<MediaCard> = all
            .iter()
            .filter(|c| c.content_category == "anime")
            .cloned()
            .collect();

        let sections = vec![
            HomeSection {
                key: "featured_open_cinema".into(),
                title: "开源影院精选 · CC-BY 演示库".into(),
                subtitle: Some("100% 合法 Creative Commons 开源影片，展示全端统一排版与播放链路".into()),
                layout: "poster".into(),
                source: "cc_open_demo".into(),
                items: all.clone(),
            },
            HomeSection {
                key: "series_and_docs".into(),
                title: "多季剧集与纪录片 · 分季与自动连播".into(),
                subtitle: Some("演示选集矩阵、宽幅剧照卡片与多端进度云同步".into()),
                layout: "landscape".into(),
                source: "cc_open_demo".into(),
                items: series,
            },
            HomeSection {
                key: "animation_showcase".into(),
                title: "高帧率动画演示".into(),
                subtitle: Some("验证字幕轨、倍速记忆与硬件解码兼容性".into()),
                layout: "poster".into(),
                source: "cc_open_demo".into(),
                items: anime,
            },
            HomeSection {
                key: "sci_fi_features".into(),
                title: "科幻与实验电影".into(),
                subtitle: Some("通过实现 MediaProvider trait 可无缝替换为自建 NAS / Jellyfin 片库".into()),
                layout: "poster".into(),
                source: "cc_open_demo".into(),
                items: movies,
            },
        ];

        Ok((hero, sections))
    }

    async fn list_catalog(&self, filter: &CatalogFilter) -> AppResult<(Vec<MediaCard>, usize)> {
        let mut items: Vec<MediaCard> = self
            .entries
            .iter()
            .filter(|e| {
                if let Some(kind) = &filter.kind
                    && !kind.is_empty()
                    && kind != "all"
                    && e.kind != *kind
                {
                    return false;
                }
                if let Some(cat) = &filter.category
                    && !cat.is_empty()
                    && cat != "all"
                    && e.content_category != *cat
                {
                    return false;
                }
                if let Some(genre) = &filter.genre
                    && !genre.is_empty()
                    && genre != "all"
                    && !e.genres.iter().any(|g| g == genre)
                {
                    return false;
                }
                if let Some(year) = filter.year
                    && e.release_year != year
                {
                    return false;
                }
                true
            })
            .map(|e| self.card_of(e))
            .collect();

        match filter.sort.as_deref() {
            Some("year_desc") | Some("newest") => {
                items.sort_by(|a, b| {
                    b.release_year
                        .cmp(&a.release_year)
                        .then_with(|| a.id.cmp(&b.id))
                });
            }
            Some("rating_desc") | Some("rating") => {
                items.sort_by(|a, b| {
                    sanitize_f64(b.vote_average.unwrap_or(0.0))
                        .total_cmp(&sanitize_f64(a.vote_average.unwrap_or(0.0)))
                        .then_with(|| a.id.cmp(&b.id))
                });
            }
            _ => {}
        }

        let total = items.len();
        let limit = if filter.limit == 0 { 24 } else { filter.limit.min(100) };
        let paged = items.into_iter().skip(filter.offset).take(limit).collect();
        Ok((paged, total))
    }

    async fn search(&self, query: &str, category: Option<&str>) -> AppResult<Vec<MediaCard>> {
        let q = sanitize_search_query(query)
            .map(|(_, norm)| norm)
            .unwrap_or_default();
        let mut scored: Vec<(f64, &DemoEntry)> = self
            .entries
            .iter()
            .filter_map(|e| {
                if let Some(cat) = category
                    && !cat.is_empty()
                    && cat != "all"
                    && e.content_category != cat
                {
                    return None;
                }
                Self::score_query(e, &q).map(|(score, _)| (sanitize_f64(score), e))
            })
            .collect();
        scored.sort_by(|(sa, a), (sb, b)| sb.total_cmp(sa).then_with(|| a.id.cmp(&b.id)));
        Ok(scored.into_iter().map(|(_, e)| self.card_of(e)).collect())
    }

    async fn suggest(&self, query: &str, limit: usize) -> AppResult<Vec<SuggestItem>> {
        let q = sanitize_search_query(query)
            .map(|(_, norm)| norm)
            .unwrap_or_default();
        let max_items = if limit == 0 { 8 } else { limit.min(20) };
        let mut scored: Vec<(f64, &DemoEntry, String)> = self
            .entries
            .iter()
            .filter_map(|e| {
                Self::score_query(e, &q).map(|(score, alias)| (sanitize_f64(score), e, alias))
            })
            .collect();
        scored.sort_by(|(sa, a, _), (sb, b, _)| sb.total_cmp(sa).then_with(|| a.id.cmp(&b.id)));

        let items = scored
            .into_iter()
            .take(max_items)
            .map(|(_, e, matched_alias)| SuggestItem {
                id: e.id.clone(),
                kind: e.kind.clone(),
                content_category: e.content_category.clone(),
                title: e.title.clone(),
                original_title: Some(e.original_title.clone()),
                matched_alias,
                release_year: Some(e.release_year),
                poster_url: Some(format!("/api/v1/media/poster/{}.svg", e.slug)),
                douban_rating: Some(e.rating),
                has_quark: false,
            })
            .collect();
        Ok(items)
    }

    async fn get_media_detail(&self, media_id: &str) -> AppResult<Option<MediaDetail>> {
        let Some(e) = self.entries.iter().find(|x| x.id == media_id || x.slug == media_id) else {
            return Ok(None);
        };
        let seasons: std::collections::HashSet<i32> =
            e.episodes.iter().map(|ep| ep.season_number).collect();

        Ok(Some(MediaDetail {
            id: e.id.clone(),
            kind: e.kind.clone(),
            content_category: e.content_category.clone(),
            title: e.title.clone(),
            original_title: Some(e.original_title.clone()),
            tagline: Some(e.tagline.clone()),
            overview: Some(e.overview.clone()),
            poster_url: Some(format!("/api/v1/media/poster/{}.svg", e.slug)),
            backdrop_url: Some(format!("/api/v1/media/backdrop/{}.svg", e.slug)),
            release_year: Some(e.release_year),
            runtime_minutes: Some(e.runtime_minutes),
            origin_countries: e.origin_countries.clone(),
            douban_rating: Some(e.rating),
            imdb_rating: Some((e.rating - 0.2).max(1.0)),
            vote_average: Some(e.rating),
            imdb_id: None,
            awards: Some(e.license_note.clone()),
            studio: Some(e.studio.clone()),
            broadcast_schedule: None,
            genres: e.genres.clone(),
            credits: e.credits.clone(),
            platforms: vec![PlatformAvailabilityDto {
                platform_id: 1,
                slug: "cc-open-demo".into(),
                name: "Creative Commons Open Movie".into(),
                region: "GLOBAL".into(),
                monetization_type: "open_license".into(),
                landing_url: Some("https://studio.blender.org/films/".into()),
            }],
            watchlist_status: None,
            continue_state: None,
            main_season_count: seasons.len() as i32,
            main_episode_count: e.episodes.len() as i32,
            special_episode_count: 0,
            default_item_id: e.episodes.first().map(|ep| ep.id.clone()),
            source_summary: SourceSummary {
                quark_count: 0,
                standard_count: 2,
            },
            initial_items: None,
            initial_sources: None,
        }))
    }

    async fn get_media_items(&self, media_id: &str) -> AppResult<Vec<PlayableItemDto>> {
        let Some(e) = self.entries.iter().find(|x| x.id == media_id || x.slug == media_id) else {
            return Ok(Vec::new());
        };
        Ok(e.episodes
            .iter()
            .map(|ep| PlayableItemDto {
                id: ep.id.clone(),
                media_id: e.id.clone(),
                kind: if e.kind == "movie" {
                    "feature".into()
                } else {
                    "episode".into()
                },
                season_number: ep.season_number,
                episode_number: ep.episode_number,
                title: Some(ep.title.clone()),
                overview: Some(ep.overview.clone()),
                location_tag: Some(e.license_note.clone()),
                still_url: Some(format!("/api/v1/media/backdrop/{}.svg", e.slug)),
                duration_ms: Some(ep.duration_ms),
                position_ms: 0,
                completed: false,
                quark_cached: false,
            })
            .collect())
    }

    async fn get_item(&self, item_id: &str) -> AppResult<Option<(MediaCard, PlayableItemDto)>> {
        for e in &self.entries {
            if let Some(ep) = e.episodes.iter().find(|x| x.id == item_id) {
                let card = self.card_of(e);
                let item = PlayableItemDto {
                    id: ep.id.clone(),
                    media_id: e.id.clone(),
                    kind: if e.kind == "movie" {
                        "feature".into()
                    } else {
                        "episode".into()
                    },
                    season_number: ep.season_number,
                    episode_number: ep.episode_number,
                    title: Some(ep.title.clone()),
                    overview: Some(ep.overview.clone()),
                    location_tag: Some(e.license_note.clone()),
                    still_url: Some(format!("/api/v1/media/backdrop/{}.svg", e.slug)),
                    duration_ms: Some(ep.duration_ms),
                    position_ms: 0,
                    completed: false,
                    quark_cached: false,
                };
                return Ok(Some((card, item)));
            }
        }
        Ok(None)
    }

    async fn get_item_sources(&self, item_id: &str) -> AppResult<ItemSourcesResponse> {
        let Some((card, _)) = self.get_item(item_id).await? else {
            return Err(AppError::NotFound(format!("playable item {item_id} not found")));
        };
        let primary_id = format!("src-{item_id}-1080p");
        let backup_id = format!("src-{item_id}-720p");

        let standard_sources = vec![
            MediaSourceDto {
                id: primary_id.clone(),
                playable_item_id: item_id.to_string(),
                provider_slug: "cc_open_demo".into(),
                source_tier: "standard".into(),
                priority_rank: 1,
                protocol: "http_range".into(),
                raw_source_name: format!("{} · CC-BY 1080P 主线路", card.title),
                clean_name: "CC-BY 1080P 直连".into(),
                detected_lang_tags: vec!["原声".into(), "中英字幕".into()],
                quality_label: Some("1080P".into()),
                resolution_height: Some(1080),
                container: Some("mp4".into()),
                video_codec: Some("h264".into()),
                audio_codec: Some("aac".into()),
                file_size_bytes: Some(158_000_000),
                is_preferred: true,
                quark_sandbox_cached: false,
                probe_latency_ms: Some(28),
                probe_url: None,
                ad_stripped: false,
            },
            MediaSourceDto {
                id: backup_id,
                playable_item_id: item_id.to_string(),
                provider_slug: "cc_open_demo".into(),
                source_tier: "standard".into(),
                priority_rank: 2,
                protocol: "http_range".into(),
                raw_source_name: format!("{} · CC-BY 720P 备用线路", card.title),
                clean_name: "CC-BY 720P 备用".into(),
                detected_lang_tags: vec!["原声".into()],
                quality_label: Some("720P".into()),
                resolution_height: Some(720),
                container: Some("mp4".into()),
                video_codec: Some("h264".into()),
                audio_codec: Some("aac".into()),
                file_size_bytes: Some(92_000_000),
                is_preferred: false,
                quark_sandbox_cached: false,
                probe_latency_ms: Some(42),
                probe_url: None,
                ad_stripped: false,
            },
        ];

        Ok(ItemSourcesResponse {
            item_id: item_id.to_string(),
            preferred_source_id: Some(primary_id),
            quark_sources: Vec::new(),
            standard_sources,
        })
    }

    async fn get_item_subtitles(&self, item_id: &str) -> AppResult<Vec<SubtitleTrack>> {
        let Some((card, _)) = self.get_item(item_id).await? else {
            return Ok(Vec::new());
        };
        let slug = card.id.trim_start_matches("demo-");
        Ok(vec![
            SubtitleTrack {
                label: "简体中文 / English (演示字幕)".into(),
                language: "zh-CN".into(),
                url: format!("/api/v1/media/subtitle/{slug}.vtt"),
                format: "vtt".into(),
            },
        ])
    }

    async fn resolve_playback(
        &self,
        item_id: &str,
        preferred_source_id: Option<&str>,
        resume_position_ms: i64,
    ) -> AppResult<PlaybackPlan> {
        let mut found: Option<(&DemoEntry, &DemoEpisode)> = None;
        for e in &self.entries {
            if let Some(ep) = e.episodes.iter().find(|x| x.id == item_id) {
                found = Some((e, ep));
                break;
            }
        }
        let Some((entry, ep)) = found else {
            return Err(AppError::NotFound(format!("playable item {item_id} not found")));
        };

        let source_id = preferred_source_id
            .filter(|s| !s.trim().is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("src-{item_id}-1080p"));
        let is_720 = source_id.ends_with("720p");
        let subtitles = self.get_item_subtitles(item_id).await?;

        let variants = vec![
            StreamQualityVariant {
                id: format!("src-{item_id}-1080p"),
                label: "1080P HD".into(),
                resolution_height: Some(1080),
                bitrate_kbps: Some(4500),
                protocol: ep.stream_protocol.clone(),
                url: ep.stream_url.clone(),
                is_original: true,
                direct_cdn: true,
            },
            StreamQualityVariant {
                id: format!("src-{item_id}-720p"),
                label: "720P 流畅".into(),
                resolution_height: Some(720),
                bitrate_kbps: Some(2200),
                protocol: ep.stream_protocol.clone(),
                url: ep.stream_url.clone(),
                is_original: false,
                direct_cdn: true,
            },
        ];

        Ok(PlaybackPlan {
            session_id: Uuid::now_v7().to_string(),
            source_id,
            item_id: item_id.to_string(),
            delivery_mode: "direct_stream".into(),
            protocol: ep.stream_protocol.clone(),
            url: Some(ep.stream_url.clone()),
            headers: HashMap::new(),
            expires_at: Utc::now() + Duration::hours(2),
            resume_position_ms,
            selected_quality: if is_720 { "720P".into() } else { "1080P".into() },
            source_tier: "standard".into(),
            raw_source_name: format!("{} · {}", entry.title, ep.title),
            subtitles,
            quality_variants: variants,
            external_launchers: vec![ExternalLauncher {
                player: "mpv".into(),
                label: "MPV".into(),
                uri: ep.stream_url.clone(),
            }],
            requires_quark_bind: false,
            notice: Some(format!("Open Cinema Demo · {}", entry.license_note)),
        })
    }

    async fn stats(&self) -> (usize, usize) {
        let media = self.entries.len();
        let sources = self.entries.iter().map(|e| e.episodes.len() * 2).sum();
        (media, sources)
    }

    fn render_artwork(&self, slug: &str, wide: bool) -> Option<String> {
        let entry = self
            .entries
            .iter()
            .find(|e| e.slug == slug || e.id == slug || e.id.trim_start_matches("demo-") == slug)?;
        let (bg, mid, accent) = entry.palette;
        let (w, h) = if wide { (1280, 720) } else { (600, 900) };
        let title = xml_escape(&entry.title);
        let orig = xml_escape(&entry.original_title);
        let badge = xml_escape(&entry.license_note);
        let year = entry.release_year;

        if wide {
            Some(format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="{bg}"/>
      <stop offset="55%" stop-color="{mid}"/>
      <stop offset="100%" stop-color="#08090C"/>
    </linearGradient>
    <radialGradient id="glow" cx="74%" cy="32%" r="55%">
      <stop offset="0%" stop-color="{accent}" stop-opacity="0.48"/>
      <stop offset="100%" stop-color="{accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="{w}" height="{h}" fill="url(#bg)"/>
  <rect width="{w}" height="{h}" fill="url(#glow)"/>
  <g opacity="0.20" stroke="{accent}" fill="none" stroke-width="2.5">
    <circle cx="940" cy="270" r="140"/>
    <circle cx="940" cy="270" r="220"/>
    <circle cx="940" cy="270" r="300"/>
    <polygon points="914,225 990,270 914,315" fill="{accent}" fill-opacity="0.28" stroke="{accent}"/>
  </g>
  <text x="940" y="618" text-anchor="middle" fill="{accent}" fill-opacity="0.72" font-family="system-ui, -apple-system, sans-serif" font-size="20" font-weight="700" letter-spacing="4">{orig}</text>
  <text x="940" y="652" text-anchor="middle" fill="#E2E8F0" fill-opacity="0.52" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="600" letter-spacing="3">{badge} · {year}</text>
</svg>"##
            ))
        } else {
            Some(format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <defs>
    <linearGradient id="pbg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="{bg}"/>
      <stop offset="60%" stop-color="{mid}"/>
      <stop offset="100%" stop-color="#08090C"/>
    </linearGradient>
    <radialGradient id="pglow" cx="50%" cy="34%" r="55%">
      <stop offset="0%" stop-color="{accent}" stop-opacity="0.52"/>
      <stop offset="100%" stop-color="{accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="{w}" height="{h}" fill="url(#pbg)"/>
  <rect width="{w}" height="{h}" fill="url(#pglow)"/>
  <g opacity="0.24" stroke="{accent}" fill="none" stroke-width="2.5">
    <circle cx="300" cy="310" r="115"/>
    <circle cx="300" cy="310" r="175"/>
    <polygon points="278,265 348,310 278,355" fill="{accent}" fill-opacity="0.34" stroke="{accent}"/>
  </g>
  <text x="48" y="700" fill="#FFFFFF" font-family="system-ui, -apple-system, sans-serif" font-size="52" font-weight="900">{title}</text>
  <text x="48" y="748" fill="#CBD5E1" font-family="system-ui, -apple-system, sans-serif" font-size="22" font-weight="600">{orig}</text>
  <text x="48" y="800" fill="{accent}" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="700" letter-spacing="2.2">{badge} · {year}</text>
</svg>"##
            ))
        }
    }

    fn render_subtitle(&self, slug: &str) -> Option<String> {
        let entry = self
            .entries
            .iter()
            .find(|e| e.slug == slug || e.id == slug || e.id.trim_start_matches("demo-") == slug)?;
        Some(format!(
            "WEBVTT\n\n\
00:00:01.000 --> 00:00:06.000\n\
ZhenFlow Open Cinema Demo — {title} ({orig})\n\
开源多端影院框架演示字幕 · {lic}\n\n\
00:00:07.000 --> 00:00:14.000\n\
Implement MediaProvider in Rust to connect your own NAS, Jellyfin, or HLS library.\n\
实现 Rust MediaProvider 接口即可接入自建片库。\n",
            title = entry.title,
            orig = entry.original_title,
            lic = entry.license_note
        ))
    }
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn search_ranking_is_deterministic_and_handles_unicode_and_control_chars() {
        let provider = DemoMediaProvider::new(None);

        // Exact title outranks partial/genre matches deterministically
        let res = provider.search("辛特尔", None).await.unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].id, "demo-sintel");

        // Control chars, whitespace, CJK, emoji never panic
        for q in [
            "",
            "   \t\r\n  ",
            "\u{0000}\u{001b}[31m",
            "🎬🚀🔥",
            "  TEARS\u{0007}  of   Steel ",
            "dxzm",
            "钢铁",
        ] {
            let r1 = provider.search(q, None).await.unwrap();
            let r2 = provider.search(q, None).await.unwrap();
            let ids1: Vec<&str> = r1.iter().map(|c| c.id.as_str()).collect();
            let ids2: Vec<&str> = r2.iter().map(|c| c.id.as_str()).collect();
            assert_eq!(ids1, ids2, "search must be deterministic for query {q:?}");
        }

        // Sanitized query with control chars still matches Tears of Steel
        let ctrl = provider.search("  TEARS\u{0000} of\tSteel ", None).await.unwrap();
        assert_eq!(ctrl.len(), 1);
        assert_eq!(ctrl[0].id, "demo-tears-of-steel");
    }

    #[tokio::test]
    async fn search_and_catalog_are_nan_immune() {
        let mut provider = DemoMediaProvider::new(None);
        provider.entries[0].rating = f64::NAN;
        provider.entries[1].rating = f64::INFINITY;
        provider.entries[2].rating = f64::NEG_INFINITY;

        let search_res = provider.search("", None).await.unwrap();
        assert_eq!(search_res.len(), provider.entries.len());

        let (catalog_res, total) = provider
            .list_catalog(&CatalogFilter {
                sort: Some("rating_desc".into()),
                limit: 24,
                offset: 0,
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(total, provider.entries.len());
        assert_eq!(catalog_res.len(), provider.entries.len());
    }
}
