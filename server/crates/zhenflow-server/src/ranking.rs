use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

use crate::{domain::MediaCard, state::StoredHistory};

pub const MAX_SEARCH_QUERY_CHARS: usize = 120;
pub const DEFAULT_JITTER_AMPLITUDE: f64 = 2.4;

/// Guard floating-point values against NaN / Infinity so sorting is always total and panic-free.
#[inline]
pub fn sanitize_f64(value: f64) -> f64 {
    if value.is_finite() { value } else { 0.0 }
}

/// UTC hourly bucket (`unix_secs / 3600`) for natural hourly shelf & discover rotation.
#[inline]
pub fn current_hour_bucket(now: DateTime<Utc>) -> i64 {
    now.timestamp().div_euclid(3600)
}

/// Deterministic uniform float in `[0.0, 1.0)` derived from SHA-256.
pub fn hash_unit_f64(seed: &str) -> f64 {
    let digest = Sha256::digest(seed.as_bytes());
    let raw = u64::from_be_bytes([
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
    ]);
    // Keep 53 high bits for exact IEEE-754 double precision in [0.0, 1.0).
    let mantissa = raw >> 11;
    let unit = (mantissa as f64) / ((1u64 << 53) as f64);
    sanitize_f64(unit).clamp(0.0, 1.0 - f64::EPSILON)
}

/// Quality baseline score for a media card, guaranteed finite and NaN-immune.
pub fn card_base_score(card: &MediaCard) -> f64 {
    let rating = card
        .douban_rating
        .or(card.vote_average)
        .or(card.imdb_rating)
        .map(sanitize_f64)
        .filter(|r| *r > 0.0)
        .unwrap_or(7.0)
        .clamp(0.0, 10.0);

    let year_bonus = card
        .release_year
        .map(|y| {
            let clamped = y.clamp(1980, 2035) as f64;
            ((clamped - 2000.0) / 100.0).clamp(-0.2, 0.35)
        })
        .unwrap_or(0.0);

    sanitize_f64(rating * 0.55 + year_bonus)
}

/// Deterministically reorder `items` using SHA-256 weighted jitter keyed by
/// `(scope, hour_bucket, actor_key, visit_seed, item.id)`.
///
/// Higher-quality items stay favored on average while rotating naturally every hour
/// and on every new `visit_seed`.
pub fn weighted_jitter_order(
    items: &mut [MediaCard],
    hour_bucket: i64,
    actor_key: &str,
    visit_seed: Option<&str>,
    scope: &str,
    jitter_amplitude: f64,
) {
    if items.len() <= 1 {
        return;
    }
    let clean_seed = visit_seed.map(str::trim).unwrap_or("");
    let amp = sanitize_f64(jitter_amplitude).max(0.0);

    let mut scored: Vec<(f64, usize)> = items
        .iter()
        .enumerate()
        .map(|(idx, card)| {
            let key = format!("{scope}|{hour_bucket}|{actor_key}|{clean_seed}|{}", card.id);
            let jitter = hash_unit_f64(&key) * amp;
            let total = sanitize_f64(card_base_score(card) + jitter);
            (total, idx)
        })
        .collect();

    scored.sort_by(|(score_a, idx_a), (score_b, idx_b)| {
        score_b
            .total_cmp(score_a)
            .then_with(|| items[*idx_a].id.cmp(&items[*idx_b].id))
    });

    let reordered: Vec<MediaCard> = scored.into_iter().map(|(_, idx)| items[idx].clone()).collect();
    items.clone_from_slice(&reordered);
}

/// Returns `true` when catalog `sort` should use natural hourly + visit-seed weighted ordering
/// rather than a strict deterministic sort like `year_desc` or `rating_desc`.
pub fn is_randomized_catalog_sort(sort: Option<&str>) -> bool {
    match sort.map(str::trim).filter(|s| !s.is_empty()) {
        None => true,
        Some(s) => matches!(
            s.to_ascii_lowercase().as_str(),
            "default" | "recommended" | "popular" | "popularity" | "hot" | "random"
        ),
    }
}

/// Build a deduplicated, deterministically randomized list of hot search terms from catalog cards.
pub fn weighted_hot_terms(
    cards: &[MediaCard],
    hour_bucket: i64,
    actor_key: &str,
    visit_seed: Option<&str>,
    limit: usize,
) -> Vec<String> {
    let max_terms = limit.clamp(1, 50);
    let clean_seed = visit_seed.map(str::trim).unwrap_or("");
    let mut seen = HashSet::new();
    let mut candidates: Vec<(String, f64)> = Vec::new();

    for card in cards {
        if let Some((clean, norm)) = sanitize_search_query(&card.title)
            && seen.insert(norm)
        {
            candidates.push((clean, card_base_score(card) + 0.35));
        }
    }
    for card in cards {
        for genre in &card.genres {
            if let Some((clean, norm)) = sanitize_search_query(genre)
                && seen.insert(norm)
            {
                candidates.push((clean, card_base_score(card) * 0.75));
            }
        }
    }

    let mut scored: Vec<(f64, String)> = candidates
        .into_iter()
        .map(|(term, base)| {
            let key = format!("search:hot|{hour_bucket}|{actor_key}|{clean_seed}|{term}");
            let score = sanitize_f64(base + hash_unit_f64(&key) * DEFAULT_JITTER_AMPLITUDE);
            (score, term)
        })
        .collect();

    scored.sort_by(|(sa, ta), (sb, tb)| sb.total_cmp(sa).then_with(|| ta.cmp(tb)));
    scored
        .into_iter()
        .take(max_terms)
        .map(|(_, term)| term)
        .collect()
}

/// Sanitize a user search query:
/// - Strip ASCII & Unicode control characters
/// - Collapse runs of whitespace to a single ASCII space and trim
/// - Cap to `MAX_SEARCH_QUERY_CHARS` (120 Unicode scalar values)
/// - Reject empty queries (`None`)
///
/// Returns `(clean_display_query, canonical_lowercase_key)`.
pub fn sanitize_search_query(raw: &str) -> Option<(String, String)> {
    let mut collapsed = String::new();
    let mut prev_space = true;
    let mut count = 0usize;

    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !prev_space && count < MAX_SEARCH_QUERY_CHARS {
                collapsed.push(' ');
                count += 1;
                prev_space = true;
            }
            continue;
        }
        if ch.is_control() {
            continue;
        }
        if count >= MAX_SEARCH_QUERY_CHARS {
            break;
        }
        collapsed.push(ch);
        count += 1;
        prev_space = false;
    }

    let clean = collapsed.trim().to_string();
    if clean.is_empty() {
        return None;
    }

    let normalized: String = clean
        .to_lowercase()
        .chars()
        .take(MAX_SEARCH_QUERY_CHARS)
        .collect::<String>()
        .trim()
        .to_string();

    if normalized.is_empty() {
        return None;
    }

    Some((clean, normalized))
}

/// Deduplicate watch history records by `media_id`, keeping ONLY the record with the
/// latest `watched_at` per media, ordered descending by `watched_at`.
pub fn dedupe_history_by_media(mut entries: Vec<StoredHistory>) -> Vec<StoredHistory> {
    entries.sort_by(|a, b| {
        b.watched_at
            .cmp(&a.watched_at)
            .then_with(|| b.id.cmp(&a.id))
    });

    let mut seen = HashSet::with_capacity(entries.len());
    let mut deduped = Vec::with_capacity(entries.len());
    for entry in entries {
        if seen.insert(entry.media_id.clone()) {
            deduped.push(entry);
        }
    }
    deduped
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use uuid::Uuid;

    fn sample_card(id: &str, title: &str, rating: Option<f64>, year: Option<i32>) -> MediaCard {
        MediaCard {
            id: id.into(),
            kind: "movie".into(),
            content_category: "movie".into(),
            title: title.into(),
            original_title: Some(title.into()),
            release_year: year,
            overview: None,
            poster_url: None,
            backdrop_url: None,
            douban_rating: rating,
            imdb_rating: None,
            vote_average: rating,
            runtime_minutes: Some(100),
            genres: vec!["科幻".into(), "动作".into()],
            quark_source_count: 0,
            standard_source_count: 2,
            platforms: vec![],
            main_season_count: 1,
            main_episode_count: 1,
            watchlist_status: None,
        }
    }

    #[test]
    fn weighted_jitter_is_deterministic_and_rotates_across_seeds_and_hours() {
        let base = vec![
            sample_card("m1", "Alpha", Some(9.2), Some(2024)),
            sample_card("m2", "Beta", Some(8.9), Some(2022)),
            sample_card("m3", "Gamma", Some(8.7), Some(2020)),
            sample_card("m4", "Delta", Some(8.5), Some(2018)),
            sample_card("m5", "Epsilon", Some(8.3), Some(2016)),
            sample_card("m6", "Zeta", Some(8.1), Some(2014)),
        ];

        // Same seed & hour -> strictly identical order
        let mut a = base.clone();
        let mut b = base.clone();
        weighted_jitter_order(&mut a, 500_000, "guest", Some("seed-42"), "home:top", DEFAULT_JITTER_AMPLITUDE);
        weighted_jitter_order(&mut b, 500_000, "guest", Some("seed-42"), "home:top", DEFAULT_JITTER_AMPLITUDE);
        let ids_a: Vec<&str> = a.iter().map(|c| c.id.as_str()).collect();
        let ids_b: Vec<&str> = b.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids_a, ids_b);

        // Different seeds produce varied slot-0 titles and higher-rated items stay favored on average
        let mut distinct_orders = HashSet::new();
        let mut distinct_slot0 = HashSet::new();
        let mut rank_sum_high = 0usize;
        let mut rank_sum_low = 0usize;
        for i in 0..200 {
            let mut cur = base.clone();
            let seed = format!("visit-{i}");
            weighted_jitter_order(&mut cur, 500_000, "user-1", Some(&seed), "catalog", DEFAULT_JITTER_AMPLITUDE);
            let order: Vec<String> = cur.iter().map(|c| c.id.clone()).collect();
            distinct_slot0.insert(order[0].clone());
            distinct_orders.insert(order.clone());
            rank_sum_high += order.iter().position(|id| id == "m1").unwrap();
            rank_sum_low += order.iter().position(|id| id == "m6").unwrap();
        }
        assert!(distinct_orders.len() > 40, "expected varied orderings across seeds");
        assert!(distinct_slot0.len() >= 3, "slot 0 must rotate across seeds");
        assert!(
            rank_sum_high < rank_sum_low,
            "higher-quality item m1 (avg rank {}) should stay favored over m6 (avg rank {})",
            rank_sum_high as f64 / 200.0,
            rank_sum_low as f64 / 200.0
        );

        // Different hours rotate ordering even without an explicit visit_seed
        let mut hour_orders = HashSet::new();
        for h in 0..24 {
            let mut cur = base.clone();
            weighted_jitter_order(&mut cur, 500_000 + h, "guest", None, "home:top", DEFAULT_JITTER_AMPLITUDE);
            hour_orders.insert(cur.iter().map(|c| c.id.clone()).collect::<Vec<_>>());
        }
        assert!(hour_orders.len() >= 10, "hourly buckets must vary ordering");
    }

    #[test]
    fn weighted_jitter_is_nan_and_infinity_immune() {
        let mut cards = vec![
            sample_card("nan-card", "NaN Film", Some(f64::NAN), Some(2020)),
            sample_card("inf-card", "Inf Film", Some(f64::INFINITY), Some(2021)),
            sample_card("neginf-card", "NegInf Film", Some(f64::NEG_INFINITY), Some(2022)),
            sample_card("normal-card", "Normal Film", Some(8.8), Some(2023)),
        ];

        weighted_jitter_order(&mut cards, 12345, "guest", Some("s1"), "catalog", f64::NAN);
        assert_eq!(cards.len(), 4);

        weighted_jitter_order(&mut cards, 12345, "guest", Some("s2"), "catalog", f64::INFINITY);
        assert_eq!(cards.len(), 4);
    }

    #[test]
    fn sanitize_search_query_enforces_invariants() {
        assert_eq!(sanitize_search_query(""), None);
        assert_eq!(sanitize_search_query("   \t\r\n  "), None);
        assert_eq!(sanitize_search_query("\u{0000}\u{0007}\u{001f}\u{007f}"), None);

        let (clean, norm) = sanitize_search_query("  Tears\t\nof\u{0000}  Steel  ").unwrap();
        assert_eq!(clean, "Tears of Steel");
        assert_eq!(norm, "tears of steel");

        // CJK & emoji preserved, capped at 120 chars
        let long_cjk: String = "钢铁之泪🎬".repeat(40);
        let (clean_long, norm_long) = sanitize_search_query(&long_cjk).unwrap();
        assert_eq!(clean_long.chars().count(), MAX_SEARCH_QUERY_CHARS);
        assert_eq!(norm_long.chars().count(), MAX_SEARCH_QUERY_CHARS);
    }

    #[test]
    fn dedupe_history_keeps_only_latest_per_media_descending() {
        let user_id = Uuid::now_v7();
        let t0 = Utc::now();

        let make = |media_id: &str, item_id: &str, secs: i64| StoredHistory {
            id: Uuid::now_v7(),
            user_id,
            media_id: media_id.into(),
            item_id: item_id.into(),
            source_tier: Some("standard".into()),
            position_ms: secs * 1000,
            duration_ms: Some(600_000),
            device_type: "web".into(),
            watched_at: t0 + Duration::seconds(secs),
        };

        let entries = vec![
            make("m-series", "ep-1", 10),
            make("m-movie", "feat-1", 25),
            make("m-series", "ep-3", 50),
            make("m-series", "ep-2", 30),
            make("m-movie", "feat-1", 15),
            make("m-anime", "an-1", 40),
        ];

        let deduped = dedupe_history_by_media(entries);
        assert_eq!(deduped.len(), 3);
        assert_eq!(deduped[0].media_id, "m-series");
        assert_eq!(deduped[0].item_id, "ep-3");
        assert_eq!(deduped[1].media_id, "m-anime");
        assert_eq!(deduped[2].media_id, "m-movie");
        assert_eq!(deduped[2].position_ms, 25_000);

        // Monotonically non-increasing watched_at and unique media_id invariant
        let mut seen = HashSet::new();
        for w in deduped.windows(2) {
            assert!(w[0].watched_at >= w[1].watched_at);
        }
        for e in &deduped {
            assert!(seen.insert(e.media_id.clone()));
        }
    }

    #[test]
    fn weighted_hot_terms_deduplicates_and_rotates() {
        let cards = vec![
            sample_card("m1", "钢铁之泪", Some(8.6), Some(2012)),
            sample_card("m2", "辛特尔", Some(8.9), Some(2010)),
            sample_card("m3", "大雄兔", Some(8.7), Some(2008)),
            sample_card("m4", "大象之梦", Some(8.2), Some(2006)),
        ];

        let t1 = weighted_hot_terms(&cards, 1000, "guest", Some("s1"), 6);
        let t1_again = weighted_hot_terms(&cards, 1000, "guest", Some("s1"), 6);
        assert_eq!(t1, t1_again);
        assert_eq!(t1.len(), 6); // 4 titles + 2 unique genres ("科幻", "动作")

        let mut distinct = HashSet::new();
        for i in 0..30 {
            let terms = weighted_hot_terms(&cards, 1000, "guest", Some(&format!("seed-{i}")), 4);
            assert_eq!(terms.len(), 4);
            distinct.insert(terms);
        }
        assert!(distinct.len() >= 8);
    }
}
