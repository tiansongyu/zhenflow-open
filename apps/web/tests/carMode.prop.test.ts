import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clampCarSeekTime,
  computeCarQuarkBadge,
  computeCarSourceUiState,
  computeCarViewportMetrics,
  computeSpatialMove,
  dedupeWatchHistory,
  formatCarClock,
  formatCarMediaTime,
  formatCarSourcePill,
  resolveCarDetailEpisodes,
  type ArrowDirection,
  type SpatialGroupDescriptor,
} from '../src/lib/carNav.ts';
import {
  filterCarPlayableSources,
  filterCarPlayableVariants,
  filterCarSourcesResponse,
  isCarUnplayableSource,
  pickCarSafeVariant,
  type CarSourceLike,
} from '../src/lib/playbackAccel.ts';
import type {
  CloudAccountSummary,
  ItemSourcesResponse,
  MediaDetail,
  MediaItemsResponse,
  MediaSourceDto,
  PlayableItemDto,
  StreamQualityVariant,
  WatchHistoryEntry,
} from '../src/types/api.ts';

function makeRng(seedStart: number) {
  let s = seedStart >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s;
  };
}

function makeAccount(provider_type: string, auth_status: string): CloudAccountSummary {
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

function makeMediaSource(overrides: Partial<MediaSourceDto> & { id: string }): MediaSourceDto {
  return {
    playable_item_id: 'item-1',
    provider_slug: 'vod',
    source_tier: 'standard',
    priority_rank: 1,
    protocol: 'hls',
    raw_source_name: 'Movie.2024.1080p.m3u8',
    clean_name: '高清线路',
    detected_lang_tags: ['中字'],
    quality_label: '1080P',
    resolution_height: 1080,
    is_preferred: false,
    quark_sandbox_cached: false,
    ...overrides,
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

  assert.deepEqual(computeSpatialMove(groups, null, 0, 'ArrowRight'), { groupId: 'rail', index: 2 });
  assert.deepEqual(computeSpatialMove(groups, 'rail', 0, 'ArrowUp'), { groupId: 'status', index: 0 });
  assert.deepEqual(computeSpatialMove(groups, 'rail', 3, 'ArrowRight'), { groupId: 'row1', index: 0 });
  assert.deepEqual(computeSpatialMove(groups, 'row1', 4, 'ArrowDown'), { groupId: 'grid1', index: 9 });
  assert.deepEqual(computeSpatialMove(groups, 'grid1', 9, 'ArrowDown'), { groupId: 'grid1', index: 13 });
  assert.deepEqual(computeSpatialMove(groups, 'grid1', 8, 'ArrowLeft'), { groupId: 'rail', index: 2 });

  const dirs: ArrowDirection[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  let curGroup: string | null = 'rail';
  let curIdx = 0;
  const nextRand = makeRng(42);
  for (let step = 0; step < 500; step += 1) {
    const dir = dirs[nextRand() % dirs.length];
    const next = computeSpatialMove(groups, curGroup, curIdx, dir);
    assert.ok(next);
    const g = groups.find((x) => x.id === next.groupId);
    assert.ok(g);
    assert.ok(next.index >= 0 && next.index < g.count);
    curGroup = next.groupId;
    curIdx = next.index;
  }
});

test('computeSpatialMove traps focus cleanly inside modal overlay when rail/status are absent', () => {
  const modalGroups: SpatialGroupDescriptor[] = [
    { id: 'playhead', zone: 'page', type: 'grid', count: 6, columns: 3 },
    { id: 'playeps', zone: 'page', type: 'grid', count: 16, columns: 4, preferredEntryIndex: 11 },
  ];

  assert.deepEqual(computeSpatialMove(modalGroups, 'playhead', 0, 'ArrowLeft'), {
    groupId: 'playhead',
    index: 0,
  });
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
  assert.equal(formatCarClock(new Date(2026, 11, 10, 8, 5, 0)), '08:05');
});

test('formatCarSourcePill builds concise glanceable labels for car displays', () => {
  const src = makeMediaSource({
    id: 's1',
    provider_slug: 'quark',
    source_tier: 'quark_premium',
    protocol: 'quark_share',
    raw_source_name: '狂飙.2023.4K.mp4',
    clean_name: '夸克4K高清',
    quality_label: '4K',
    resolution_height: 2160,
    file_size_bytes: 2.5 * 1024 * 1024 * 1024,
    is_preferred: true,
    quark_sandbox_cached: true,
  });
  const pill = formatCarSourcePill(src, 0);
  assert.equal(pill.title, '夸克4K高清');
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

  const movieItemsResp: MediaItemsResponse = {
    seasons: [],
    specials: [movieItem],
    recommended_view: 'matrix',
  };

  assert.equal(resolveCarDetailEpisodes(movieDetail, movieItemsResp, 0, null).initialEpisode?.id, 'item-bwbj');
  const wrongSeason = resolveCarDetailEpisodes(movieDetail, movieItemsResp, 1, null);
  assert.equal(wrongSeason.resolvedSeason, 0);
  assert.equal(wrongSeason.initialEpisode?.id, 'item-bwbj');

  const emptyResp: MediaItemsResponse = { seasons: [], specials: [], recommended_view: 'matrix' };
  assert.equal(resolveCarDetailEpisodes(movieDetail, emptyResp, 0, null).initialEpisode?.id, 'item-bwbj');
});

/* ==========================================================================
   Property Tests: Strict Car WebView Source & Variant Filter
   ========================================================================== */
test('filterCarPlayableSources strictly rejects MKV/AVI/WMV/FLV/RMVB/VOB/MPEG/M2TS/raw TS and unplayable codecs with zero fallback', () => {
  const badExts = ['.mkv', '.MKV', '.avi', '.wmv', '.flv', '.rmvb', '.vob', '.mpg', '.mpeg', '.m2ts', '.ts'];
  const badContainers = ['mkv', 'matroska', 'avi', 'wmv', 'flv', 'rmvb', 'vob', 'mpg', 'mpeg', 'm2ts', 'ts'];
  const badAudio = ['TrueHD', 'DTS', 'DTS-HD', 'AC3', 'EAC3', 'E-AC-3', 'Dolby Atmos', 'DD+'];
  const badHdr = ['Dolby Vision', 'DoVi', 'DV'];

  for (const ext of badExts) {
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', raw_source_name: `Movie.2024.1080p${ext}` }),
      true,
      `Must reject extension ${ext}`,
    );
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', url: `https://cdn.example.com/v/file${ext}?token=123` }),
      true,
      `Must reject URL extension ${ext}`,
    );
  }
  for (const container of badContainers) {
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', container }),
      true,
      `Must reject container ${container}`,
    );
  }
  for (const audio of badAudio) {
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', raw_source_name: `Dune.2024.2160p.${audio}.mp4` }),
      true,
      `Must reject audio token ${audio}`,
    );
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', audio_codec: audio, raw_source_name: 'Dune.mp4' }),
      true,
      `Must reject audio_codec ${audio}`,
    );
  }
  for (const hdr of badHdr) {
    assert.equal(
      isCarUnplayableSource({ protocol: 'http_range', raw_source_name: `Avatar.2022.${hdr}.mp4` }),
      true,
      `Must reject HDR token ${hdr}`,
    );
  }

  // Playable baselines must be admitted
  assert.equal(
    isCarUnplayableSource({
      protocol: 'hls',
      container: 'm3u8',
      video_codec: 'h264',
      audio_codec: 'aac',
      raw_source_name: '霸王别姬.1993.1080p.m3u8',
      url: 'https://cdn.example.com/hls/index.m3u8?auth=ok',
    }),
    false,
  );
  assert.equal(
    isCarUnplayableSource({
      protocol: 'http_range',
      container: 'mp4',
      video_codec: 'h264',
      audio_codec: 'aac',
      raw_source_name: '庆余年.S01E01.1080P.mp4',
    }),
    false,
  );

  // Randomized property test: subset, order preservation, idempotence, and zero-admit of bad entries
  const nextRand = makeRng(20261215);
  const badPool: CarSourceLike[] = [
    ...badExts.map((ext) => ({ protocol: 'http_range', raw_source_name: `Film${ext}`, container: null })),
    ...badContainers.map((c) => ({ protocol: 'quark_share', container: c, raw_source_name: 'Film' })),
    ...badAudio.map((a) => ({ protocol: 'http_range', raw_source_name: `Film.${a}.mp4`, audio_codec: a })),
    ...badHdr.map((h) => ({ protocol: 'http_range', raw_source_name: `Film.${h}.mp4`, video_codec: h })),
  ];
  const goodPool: CarSourceLike[] = [
    { protocol: 'hls', container: 'm3u8', raw_source_name: '线路A.1080P', url: 'https://a.test/1.m3u8' },
    { protocol: 'http_range', container: 'mp4', audio_codec: 'aac', raw_source_name: 'Film.1080p.H264.AAC.mp4' },
    { protocol: 'm3u8', raw_source_name: '高速极清', probe_url: 'https://b.test/master.m3u8' },
  ];

  for (let trial = 0; trial < 200; trial += 1) {
    const len = 1 + (nextRand() % 20);
    const list: Array<CarSourceLike & { idx: number; isBad: boolean }> = [];
    for (let i = 0; i < len; i += 1) {
      const pickBad = (nextRand() & 1) === 1;
      const tpl = pickBad
        ? badPool[nextRand() % badPool.length]
        : goodPool[nextRand() % goodPool.length];
      list.push({ ...tpl, idx: i, isBad: pickBad });
    }

    const filtered = filterCarPlayableSources(list);
    // (a) Zero bad sources ever admitted
    for (const item of filtered) {
      assert.equal(item.isBad, false, 'Unplayable source leaked through filterCarPlayableSources');
    }
    // (b) Subset & strict relative order preservation
    let prevIdx = -1;
    for (const item of filtered) {
      assert.ok(item.idx > prevIdx, 'Relative priority order must be preserved');
      prevIdx = item.idx;
    }
    // (c) Idempotence: f(f(xs)) == f(xs)
    assert.deepEqual(filterCarPlayableSources(filtered), filtered);
  }

  // Zero fallback when ALL sources are MKV
  const allMkvResp: ItemSourcesResponse = {
    item_id: 'ep-1',
    preferred_source_id: 'mkv-1',
    quark_sources: [
      makeMediaSource({ id: 'mkv-1', source_tier: 'quark_premium', protocol: 'quark_share', container: 'mkv', raw_source_name: 'Movie.2160p.TrueHD.mkv' }),
    ],
    standard_sources: [
      makeMediaSource({ id: 'avi-1', protocol: 'http_range', container: 'avi', raw_source_name: 'Movie.avi' }),
    ],
  };
  const carResp = filterCarSourcesResponse(allMkvResp);
  assert.equal(carResp.quarkSources.length, 0);
  assert.equal(carResp.standardSources.length, 0);
  assert.equal(carResp.preferredSourceId, null);
  assert.equal(carResp.filteredOutCount, 2);

  // pickCarSafeVariant NEVER falls back to an MKV original variant
  const mkvOnlyVariants: StreamQualityVariant[] = [
    { id: 'orig', label: '原画 4K MKV', protocol: 'http_range', url: 'https://cdn.test/movie.mkv', is_original: true },
  ];
  assert.equal(filterCarPlayableVariants(mkvOnlyVariants).length, 0);
  assert.equal(pickCarSafeVariant(mkvOnlyVariants, 'https://cdn.test/movie.mkv', 'http_range', '原画'), null);

  // pickCarSafeVariant prefers <=1080p transcoded HLS over raw original
  const mixedVariants: StreamQualityVariant[] = [
    { id: 'orig', label: '原画 4K MKV', protocol: 'http_range', url: 'https://cdn.test/movie.mkv', is_original: true, resolution_height: 2160 },
    { id: 'hls720', label: '720P', protocol: 'hls', url: 'https://cdn.test/720.m3u8', is_original: false, resolution_height: 720 },
    { id: 'hls1080', label: '1080P', protocol: 'hls', url: 'https://cdn.test/1080.m3u8', is_original: false, resolution_height: 1080 },
  ];
  assert.equal(pickCarSafeVariant(mixedVariants)?.id, 'hls1080');
});

/* ==========================================================================
   Property Tests: Deduplicated Watch History Invariant
   ========================================================================== */
test('dedupeWatchHistory keeps at most 1 entry per media_id with maximum watched_at timestamp', () => {
  const nextRand = makeRng(9911);
  const mediaIds = ['m1', 'm2', 'm3', 'm4', 'm5'];
  for (let trial = 0; trial < 200; trial += 1) {
    const count = nextRand() % 25;
    const raw: WatchHistoryEntry[] = [];
    const expectedMax = new Map<string, number>();

    for (let i = 0; i < count; i += 1) {
      const media_id = mediaIds[nextRand() % mediaIds.length];
      const ts = 1_700_000_000_000 + (nextRand() % 1_000_000_000);
      const watched_at = new Date(ts).toISOString();
      raw.push({
        id: `h-${i}`,
        media_id,
        item_id: `ep-${i}`,
        media_title: `Title ${media_id}`,
        kind: 'series',
        season_number: 1,
        episode_number: (i % 12) + 1,
        position_ms: 60_000,
        duration_ms: 2_400_000,
        device_type: 'web',
        watched_at,
      });
      expectedMax.set(media_id, Math.max(expectedMax.get(media_id) ?? -1, ts));
    }

    const deduped = dedupeWatchHistory(raw);
    const seen = new Set<string>();
    let prevTs = Number.POSITIVE_INFINITY;
    for (const entry of deduped) {
      assert.equal(seen.has(entry.media_id), false, 'Duplicate media_id found after dedupe');
      seen.add(entry.media_id);
      const ts = Date.parse(entry.watched_at);
      assert.equal(ts, expectedMax.get(entry.media_id), 'Must retain latest watched_at per media');
      assert.ok(ts <= prevTs, 'Must remain sorted descending by watched_at');
      prevTs = ts;
    }
    assert.equal(deduped.length, expectedMax.size);
    // Idempotence
    assert.deepEqual(dedupeWatchHistory(deduped), deduped);
  }
});

/* ==========================================================================
   Property Tests: Source Searching State Machine Invariant
   ========================================================================== */
test('computeCarSourceUiState NEVER renders empty/incompatible terminal state while isSearching is true', () => {
  for (const playableCount of [0, 1, 5]) {
    for (const filteredOutCount of [0, 1, 4]) {
      const searching = computeCarSourceUiState({
        isSearching: true,
        playableCount,
        filteredOutCount,
      });
      assert.equal(searching.kind, 'searching');
    }
  }
  assert.equal(
    computeCarSourceUiState({ isSearching: false, playableCount: 0, filteredOutCount: 3 }).kind,
    'incompatible',
  );
  assert.equal(
    computeCarSourceUiState({ isSearching: false, playableCount: 0, filteredOutCount: 0 }).kind,
    'empty',
  );
  assert.equal(
    computeCarSourceUiState({ isSearching: false, playableCount: 2, filteredOutCount: 3 }).kind,
    'ready',
  );
});

/* ==========================================================================
   Property Tests: Zero-Occlusion Viewport Geometry Across Car Head Units
   ========================================================================== */
test('computeCarViewportMetrics satisfies zero-occlusion bounds across all car screens', () => {
  const canonicalScreens: Array<[number, number]> = [
    [1024, 600],
    [1280, 720],
    [1920, 720],
    [1440, 900],
    [1920, 1080],
  ];
  const nextRand = makeRng(7733);
  const screens: Array<[number, number]> = [...canonicalScreens];
  for (let i = 0; i < 300; i += 1) {
    const w = 960 + (nextRand() % 1601);
    const h = 540 + (nextRand() % 901);
    screens.push([w, h]);
  }

  for (const [w, h] of screens) {
    const m = computeCarViewportMetrics(w, h);
    assert.ok(m.topBarHeight < h * 0.15, `Top bar too tall on ${w}x${h}`);
    assert.equal(m.stageHeight, h - m.topBarHeight);
    assert.ok(m.stageHeight >= 450, `Stage too short on ${w}x${h}`);
    assert.ok(m.modalMaxHeight <= h - 24 && m.modalMaxHeight >= 300, `Modal height unsafe on ${w}x${h}`);
    assert.ok(m.drawerWidth <= 380 && m.drawerWidth <= Math.round(w * 0.86) && m.drawerWidth >= 280);
    assert.ok(m.topBarMinContentWidth <= w, `Top bar would overflow horizontally on ${w}x${h}`);
    assert.ok(m.posterColumns >= 4, `Poster grid too cramped on ${w}x${h}`);
  }
});

/* ==========================================================================
   Static CSS & Copy Hygiene Invariants
   ========================================================================== */
test('car.css maintains legacy WebView compatibility and safe non-clipping modal alignment', () => {
  const cssPath = path.resolve(import.meta.dirname, '../src/pages/car/car.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.equal(/\binset\s*:/.test(stripped), false, 'car.css must use top/right/bottom/left instead of inset:');
  assert.equal(/\baspect-ratio\s*:/.test(stripped), false, 'car.css must avoid aspect-ratio for Chrome < 88 car WebViews');
  assert.equal(/\bclamp\s*\(/.test(stripped), false, 'car.css must avoid clamp() for Chrome < 79 car WebViews');

  const blocks = stripped.split('}');
  for (const block of blocks) {
    if (/display\s*:\s*(inline-)?flex\b/.test(block)) {
      assert.equal(
        /(^|;|\s)gap\s*:/.test(block),
        false,
        `flex block must use margin spacing instead of gap: ${block.slice(0, 120)}`,
      );
    }
    if (/\.zf-car-overlay\s*\{/.test(block)) {
      assert.equal(
        /align-items\s*:\s*center\b/.test(block),
        false,
        '.zf-car-overlay must NOT use align-items: center (causes unscrollable top clipping on 1024x600)',
      );
      assert.ok(
        /align-items\s*:\s*flex-start\b/.test(block),
        '.zf-car-overlay must use align-items: flex-start with margin: auto 0 on modal card',
      );
    }
  }
});

test('car UI files contain zero low-taste marketing buzzwords', () => {
  const carDir = path.resolve(import.meta.dirname, '../src/pages/car');
  const files = [
    path.join(carDir, 'CarModePage.tsx'),
    path.join(carDir, 'CarPlayerOverlay.tsx'),
    path.join(carDir, 'CarOverlays.tsx'),
    path.resolve(import.meta.dirname, '../src/lib/carNav.ts'),
  ];
  const banned = ['3:7', '零中转', 'QuarkTV', '全端云同步', '云端同步', '多端同步', '全端同步', '个人片单', '保活'];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const term of banned) {
      assert.equal(
        content.includes(term),
        false,
        `${path.basename(file)} must not contain banned copy "${term}"`,
      );
    }
  }
});
