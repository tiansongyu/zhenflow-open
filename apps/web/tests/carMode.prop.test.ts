import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clampCarSeekTime,
  computeCarQuarkBadge,
  computeSpatialMove,
  formatCarClock,
  formatCarMediaTime,
  formatCarSourcePill,
  resolveCarDetailEpisodes,
  type ArrowDirection,
  type SpatialGroupDescriptor,
} from '../src/lib/carNav.ts';
import type {
  CloudAccountSummary,
  MediaDetail,
  MediaItemsResponse,
  MediaSourceDto,
  PlayableItemDto,
} from '../src/types/api.ts';

function makeAccount(
  provider_type: string,
  auth_status: string,
): CloudAccountSummary {
  return {
    provider_type,
    account_hint: '138****0000',
    is_vip: true,
    auth_status,
    sandbox_quota_bytes: 0,
    sandbox_used_bytes: 0,
    cached_transfer_count: 0,
  };
}

test('computeCarQuarkBadge accurately tracks 0, 1, and dual active channels', () => {
  assert.equal(computeCarQuarkBadge([]).tone, 'pulse');
  assert.equal(computeCarQuarkBadge([makeAccount('quark_tv', 'reauth_required')]).tone, 'pulse');

  const tvOnly = computeCarQuarkBadge([makeAccount('quark_tv', 'active')]);
  assert.equal(tvOnly.tone, 'partial');
  assert.equal(tvOnly.hasTv, true);
  assert.equal(tvOnly.hasWeb, false);

  const webOnly = computeCarQuarkBadge([makeAccount('quark_web', 'active')]);
  assert.equal(webOnly.tone, 'partial');
  assert.equal(webOnly.hasTv, false);
  assert.equal(webOnly.hasWeb, true);

  const both = computeCarQuarkBadge([
    makeAccount('quark_tv', 'active'),
    makeAccount('quark_web', 'active'),
  ]);
  assert.equal(both.tone, 'ready');
  assert.equal(both.hasTv, true);
  assert.equal(both.hasWeb, true);
});

test('computeSpatialMove preserves rail <-> status <-> grid <-> row invariants across random walks', () => {
  const groups: SpatialGroupDescriptor[] = [
    { id: 'status', zone: 'status', type: 'row', count: 4 },
    { id: 'rail', zone: 'rail', type: 'row', count: 7, preferredEntryIndex: 2 },
    { id: 'row1', zone: 'page', type: 'row', count: 6 },
    { id: 'grid1', zone: 'page', type: 'grid', count: 20, columns: 4, preferredEntryIndex: 9 },
  ];

  // Initial focus lands on rail's preferredEntryIndex
  const init = computeSpatialMove(groups, null, 0, 'ArrowRight');
  assert.deepEqual(init, { groupId: 'rail', index: 2 });

  // Rail Up at index 0 jumps into top status bar
  assert.deepEqual(computeSpatialMove(groups, 'rail', 0, 'ArrowUp'), {
    groupId: 'status',
    index: 0,
  });

  // Rail Right enters first page group
  assert.deepEqual(computeSpatialMove(groups, 'rail', 3, 'ArrowRight'), {
    groupId: 'row1',
    index: 0,
  });

  // Row Down enters grid at preferredEntryIndex (playing episode!)
  assert.deepEqual(computeSpatialMove(groups, 'row1', 4, 'ArrowDown'), {
    groupId: 'grid1',
    index: 9,
  });

  // Grid Down moves by column stride (4)
  assert.deepEqual(computeSpatialMove(groups, 'grid1', 9, 'ArrowDown'), {
    groupId: 'grid1',
    index: 13,
  });

  // Grid Left at column 0 (index 8 % 4 === 0) jumps back to rail preferred entry
  assert.deepEqual(computeSpatialMove(groups, 'grid1', 8, 'ArrowLeft'), {
    groupId: 'rail',
    index: 2,
  });

  // Property: 500 pseudo-random arrow walks NEVER produce out-of-bounds indices
  const dirs: ArrowDirection[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  let curGroup: string | null = 'rail';
  let curIdx = 0;
  let seed = 42;
  for (let step = 0; step < 500; step += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const dir = dirs[seed % dirs.length];
    const next = computeSpatialMove(groups, curGroup, curIdx, dir);
    assert.ok(next, 'Move must always resolve when groups are non-empty');
    const g = groups.find((x) => x.id === next.groupId);
    assert.ok(g, 'Returned groupId must exist');
    assert.ok(next.index >= 0 && next.index < g.count, 'Index must stay strictly in bounds');
    curGroup = next.groupId;
    curIdx = next.index;
  }
});

test('computeSpatialMove traps focus cleanly inside modal overlay when rail/status are absent', () => {
  const modalGroups: SpatialGroupDescriptor[] = [
    { id: 'playhead', zone: 'page', type: 'grid', count: 6, columns: 3 },
    { id: 'playeps', zone: 'page', type: 'grid', count: 16, columns: 4, preferredEntryIndex: 11 },
  ];

  // Left at column 0 stays inside modal (does not escape to absent rail)
  assert.deepEqual(computeSpatialMove(modalGroups, 'playhead', 0, 'ArrowLeft'), {
    groupId: 'playhead',
    index: 0,
  });
  // Down from bottom row of playhead enters playeps at playing episode 11
  assert.deepEqual(computeSpatialMove(modalGroups, 'playhead', 4, 'ArrowDown'), {
    groupId: 'playeps',
    index: 11,
  });
});

test('clampCarSeekTime and formatters never produce NaN or negative outputs', () => {
  assert.equal(clampCarSeekTime(5, -15, 100), 0);
  assert.equal(clampCarSeekTime(95, 15, 100), 100);
  assert.equal(clampCarSeekTime(40, 15, 100), 55);
  assert.equal(clampCarSeekTime(Number.NaN, 15, Number.NaN), 15);
  assert.equal(clampCarSeekTime(10, -30, 0), 0);

  assert.equal(formatCarMediaTime(-5), '00:00');
  assert.equal(formatCarMediaTime(65), '01:05');
  assert.equal(formatCarMediaTime(3661), '1:01:01');

  const d = new Date(2026, 11, 10, 8, 5, 0);
  assert.equal(formatCarClock(d), '08:05');
});

test('formatCarSourcePill builds concise glanceable labels for car displays', () => {
  const src: MediaSourceDto = {
    id: 's1',
    playable_item_id: 'i1',
    provider_slug: 'quark',
    source_tier: 'quark_premium',
    priority_rank: 1,
    protocol: 'quark_share',
    raw_source_name: '狂飙.2023.4K.HDR.内封简繁特效字幕.mp4',
    clean_name: '夸克4K高码原盘',
    detected_lang_tags: ['中字'],
    quality_label: '4K',
    resolution_height: 2160,
    file_size_bytes: 2.5 * 1024 * 1024 * 1024,
    is_preferred: true,
    quark_sandbox_cached: true,
  };
  const pill = formatCarSourcePill(src, 0);
  assert.equal(pill.title, '夸克4K高码原盘');
  assert.equal(pill.meta, '4K · 2.5G · 已缓存');
});

test('resolveCarDetailEpisodes never strands movies (season 0 specials) or multi-season series', () => {
  const movieItem: PlayableItemDto = {
    id: 'item-bwbj',
    media_id: 'media-bwbj',
    kind: 'feature',
    season_number: 0,
    episode_number: 1,
    title: '霸王别姬',
    overview: null,
    location_tag: null,
    still_url: null,
    duration_ms: 171 * 60_000,
    position_ms: 222_000,
    completed: false,
    quark_cached: true,
  };
  const movieDetail = {
    id: 'media-bwbj',
    kind: 'movie',
    title: '霸王别姬',
    genres: ['剧情', '爱情'],
    runtime_minutes: 171,
    default_item_id: 'item-bwbj',
    continue_state: {
      item_id: 'item-bwbj',
      season_number: 0,
      episode_number: 1,
      position_ms: 222_000,
      duration_ms: 10_260_000,
      progress_percent: 2,
    },
  } as unknown as MediaDetail;

  // Regression: backend puts movie playable item in `specials` with `seasons: []`
  const movieItemsResp: MediaItemsResponse = {
    seasons: [],
    specials: [movieItem],
    recommended_view: 'matrix',
    pagination: {
      season_number: 0,
      page: 1,
      page_size: 50,
      total_items: 1,
      total_pages: 1,
      order: 'asc',
      has_prev: false,
      has_next: false,
      specials_count: 1,
      located_item: null,
      prev_item: null,
      next_item: null,
    },
  };

  const resMovie = resolveCarDetailEpisodes(movieDetail, movieItemsResp, 0, null);
  assert.equal(resMovie.episodes.length, 1);
  assert.equal(resMovie.initialEpisode?.id, 'item-bwbj');

  // Even if selectedSeason was initialized to 1, movies in specials must still resolve!
  const resMovieWrongSeason = resolveCarDetailEpisodes(movieDetail, movieItemsResp, 1, null);
  assert.equal(resMovieWrongSeason.resolvedSeason, 0);
  assert.equal(resMovieWrongSeason.episodes.length, 1);
  assert.equal(resMovieWrongSeason.initialEpisode?.id, 'item-bwbj');

  // Synthetic fallback when both seasons & specials are empty but detail.default_item_id exists
  const emptyResp: MediaItemsResponse = { seasons: [], specials: [], recommended_view: 'matrix' };
  const resFallback = resolveCarDetailEpisodes(movieDetail, emptyResp, 0, null);
  assert.equal(resFallback.episodes.length, 1);
  assert.equal(resFallback.initialEpisode?.id, 'item-bwbj');

  // Multi-season TV series with Season 1 and Season 0 specials
  const ep1: PlayableItemDto = { ...movieItem, id: 's1e1', kind: 'episode', season_number: 1, episode_number: 1, title: '第1集' };
  const ep2: PlayableItemDto = { ...movieItem, id: 's1e2', kind: 'episode', season_number: 1, episode_number: 2, title: '第2集' };
  const ova1: PlayableItemDto = { ...movieItem, id: 's0e1', kind: 'special', season_number: 0, episode_number: 1, title: '番外1' };
  const seriesResp: MediaItemsResponse = {
    seasons: [{ season_number: 1, title: '第1季', episode_count: 2, items: [ep1, ep2] }],
    specials: [ova1],
    recommended_view: 'matrix',
  };
  const resSeries = resolveCarDetailEpisodes(null, seriesResp, 1, 's1e2');
  assert.equal(resSeries.episodes.length, 2);
  assert.equal(resSeries.initialEpisode?.id, 's1e2');
  const resOva = resolveCarDetailEpisodes(null, seriesResp, 0, null);
  assert.equal(resOva.episodes.length, 1);
  assert.equal(resOva.initialEpisode?.id, 's0e1');
});

test('car.css maintains legacy car WebView compatibility (no flex gap, no inset shorthand, no aspect-ratio)', () => {
  const cssPath = path.resolve(import.meta.dirname, '../src/pages/car/car.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  // Strip CSS comments before checking declarations
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/\binset\s*:/.test(stripped), false, 'car.css must use top/right/bottom/left instead of inset:');
  assert.equal(/\baspect-ratio\s*:/.test(stripped), false, 'car.css must avoid aspect-ratio for Chrome < 88 car WebViews');
  assert.equal(/\bclamp\s*\(/.test(stripped), false, 'car.css must avoid clamp() for Chrome < 79 car WebViews');

  // Every rule with display: flex or inline-flex must NOT rely on gap:
  const blocks = stripped.split('}');
  for (const block of blocks) {
    if (/display\s*:\s*(inline-)?flex\b/.test(block)) {
      assert.equal(/(^|;|\s)gap\s*:/.test(block), false, `flex block must use margin spacing instead of gap: ${block.slice(0, 120)}`);
    }
  }
});
