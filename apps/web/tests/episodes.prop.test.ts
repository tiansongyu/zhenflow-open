import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EPISODE_PAGE_SIZE,
  EpisodePageStore,
  buildEpisodeRanges,
  buildServerPageRangeTabs,
  filterEpisodes,
  findAdjacentEpisodes,
  findRangeIndexForItem,
  formatEpisodeChipLabel,
  orderEpisodes,
  pickPreferredSourceForEpisode,
} from '../src/lib/episodes.ts';
import type { MediaItemsResponse, MediaSourceDto, PlayableItemDto, SeasonGroup } from '../src/types/api.ts';

function makeEp(season: number, ep: number, title?: string): PlayableItemDto {
  return {
    id: `s${season}e${ep}`,
    media_id: 'media-1',
    kind: season === 0 ? 'special' : 'episode',
    season_number: season,
    episode_number: ep,
    title: title ?? null,
    overview: null,
    location_tag: null,
    still_url: null,
    duration_ms: 2_700_000,
    position_ms: 0,
    completed: false,
    quark_cached: false,
  };
}

function makeSource(
  id: string,
  tier: 'quark_premium' | 'standard',
  provider: string,
  preferred = false,
): MediaSourceDto {
  return {
    id,
    playable_item_id: 's1e1',
    provider_slug: provider,
    source_tier: tier,
    priority_rank: 1,
    protocol: 'hls',
    raw_source_name: `${provider}-${id}`,
    clean_name: provider,
    detected_lang_tags: [],
    is_preferred: preferred,
    quark_sandbox_cached: false,
  };
}

test('formatEpisodeChipLabel preserves variety dates and normalizes generic drama titles', () => {
  const varietyEp = makeEp(1, 9, '20261001上');
  const chipV = formatEpisodeChipLabel(varietyEp, 'variety');
  assert.equal(chipV.primary, '20261001上');
  assert.equal(chipV.isNamed, true);

  const genericEp = makeEp(1, 12, '第 12 集');
  const chipG = formatEpisodeChipLabel(genericEp, 'series');
  assert.equal(chipG.primary, '第 12 集');
  assert.equal(chipG.isNamed, false);

  const namedDramaEp = makeEp(1, 3, '红岸基地');
  const chipD = formatEpisodeChipLabel(namedDramaEp, 'series');
  assert.equal(chipD.primary, '第 3 集');
  assert.equal(chipD.tooltip, '第 3 集 · 红岸基地');
});

test('Property: buildEpisodeRanges partitions every ordered episode exactly once across sizes 0..250', () => {
  for (const n of [0, 1, 12, 50, 99, 100, 101, 150, 250]) {
    const raw = Array.from({ length: n }, (_, i) => makeEp(1, i + 1));
    for (const order of ['asc', 'desc'] as const) {
      const ordered = orderEpisodes(raw, order);
      const buckets = buildEpisodeRanges(ordered, 100);
      const flattened = buckets.flatMap((b) => b.items.map((x) => x.id));
      assert.deepEqual(flattened, ordered.map((x) => x.id));
      if (n > 0) {
        for (const ep of ordered) {
          const idx = findRangeIndexForItem(buckets, ep.id);
          assert.ok(buckets[idx].items.some((x) => x.id === ep.id));
        }
      }
    }
  }
});

test('filterEpisodes prioritizes exact episode numbers and matches dated variety titles', () => {
  const eps = [
    makeEp(1, 1, '20260905'),
    makeEp(1, 10, '20261001上'),
    makeEp(1, 11, '20261001中'),
    makeEp(1, 21, '20261025加1'),
  ];
  const byNum = filterEpisodes(eps, '1');
  assert.equal(byNum[0].episode_number, 1);
  assert.equal(byNum.length, 4); // 1 exact + 10, 11, 21 partial

  const byTag = filterEpisodes(eps, '第10集');
  assert.equal(byTag[0].episode_number, 10);

  const byDate = filterEpisodes(eps, '20261001');
  assert.deepEqual(
    byDate.map((e) => e.episode_number),
    [10, 11],
  );
});

test('findAdjacentEpisodes advances across regular seasons and quarantines Season 0 specials', () => {
  const seasons: SeasonGroup[] = [
    { season_number: 2, title: '第 2 季', episode_count: 2, items: [makeEp(2, 2), makeEp(2, 1)] },
    { season_number: 1, title: '第 1 季', episode_count: 2, items: [makeEp(1, 2), makeEp(1, 1)] },
  ];
  const specials = [makeEp(0, 1, '番外1'), makeEp(0, 2, '番外2')];

  const atS1E2 = findAdjacentEpisodes(seasons, specials, 's1e2');
  assert.equal(atS1E2.prev?.id, 's1e1');
  assert.equal(atS1E2.next?.id, 's2e1');
  assert.equal(atS1E2.seasonNumber, 1);

  const atS2E2 = findAdjacentEpisodes(seasons, specials, 's2e2');
  assert.equal(atS2E2.prev?.id, 's2e1');
  assert.equal(atS2E2.next, null); // Must NEVER jump into Season 0 specials

  const atSp1 = findAdjacentEpisodes(seasons, specials, 's0e1');
  assert.equal(atSp1.prev, null);
  assert.equal(atSp1.next?.id, 's0e2');
  assert.equal(atSp1.seasonNumber, 0);
});

test('pickPreferredSourceForEpisode preserves chosen tier and provider across episode switches', () => {
  const q = [makeSource('q1', 'quark_premium', 'quark_auto_share', true)];
  const s = [
    makeSource('s1', 'standard', 'local_nas', false),
    makeSource('s2', 'standard', 'jellyfin', true),
  ];

  // User picked standard + local_nas on detail page -> target episode picks local_nas
  assert.equal(
    pickPreferredSourceForEpisode(q, s, { preferTier: 'standard', preferProvider: 'local_nas' })?.id,
    's1',
  );
  // User picked standard + missing provider -> falls back to preferred standard (jellyfin)
  assert.equal(
    pickPreferredSourceForEpisode(q, s, { preferTier: 'standard', preferProvider: 'webdav' })?.id,
    's2',
  );
  // User picked quark -> picks quark
  assert.equal(
    pickPreferredSourceForEpisode(q, s, { preferTier: 'quark_premium' })?.id,
    'q1',
  );
});

test('Property: 50-episode server page ranges cover 1..N without gaps or overlap in asc & desc', () => {
  assert.equal(DEFAULT_EPISODE_PAGE_SIZE, 50);
  for (const total of [0, 1, 49, 50, 51, 100, 1180, 1194]) {
    const ascTabs = buildServerPageRangeTabs(total, 50, 'asc');
    const descTabs = buildServerPageRangeTabs(total, 50, 'desc');
    const expectedPages = total === 0 ? 0 : Math.ceil(total / 50);
    assert.equal(ascTabs.length, expectedPages);
    assert.equal(descTabs.length, expectedPages);

    if (total > 0) {
      assert.equal(ascTabs[0].startIndex, 0);
      assert.equal(ascTabs[ascTabs.length - 1].endIndex, total);
      for (let i = 0; i < ascTabs.length; i++) {
        assert.equal(ascTabs[i].page, i + 1);
        const len = ascTabs[i].endIndex - ascTabs[i].startIndex;
        assert.ok(len >= 1 && len <= 50);
        if (i > 0) assert.equal(ascTabs[i].startIndex, ascTabs[i - 1].endIndex);
      }
    }
  }
  const opAsc = buildServerPageRangeTabs(1180, 50, 'asc');
  assert.equal(opAsc.length, 24);
  assert.equal(opAsc[0].label, '1–50');
  assert.equal(opAsc[1].label, '51–100');
  assert.equal(opAsc[23].label, '1151–1180');

  const opDesc = buildServerPageRangeTabs(1180, 50, 'desc');
  assert.equal(opDesc[0].label, '1180–1131');
  assert.equal(opDesc[23].label, '30–1');
});

test('EpisodePageStore bounds memory via LRU, respects TTL, and isolates media invalidation', () => {
  const store = new EpisodePageStore(3, 5_000, 'test_ep_pages');
  const makePage = (p: number): MediaItemsResponse => ({
    seasons: [{ season_number: 1, title: '第 1 季', episode_count: 1180, items: [makeEp(1, p)] }],
    specials: [],
    recommended_view: 'matrix',
  });

  const k1 = EpisodePageStore.makeKey('m1', 1, 1, 50, 'asc');
  const k2 = EpisodePageStore.makeKey('m1', 1, 2, 50, 'asc');
  const k3 = EpisodePageStore.makeKey('m1', 1, 3, 50, 'asc');
  const k4 = EpisodePageStore.makeKey('m2', 1, 1, 50, 'asc');

  store.set(k1, makePage(1), 1000);
  store.set(k2, makePage(2), 1001);
  store.set(k3, makePage(3), 1002);
  // Touch k1 so k2 becomes LRU
  assert.equal(store.get(k1, 1003)?.seasons[0].items[0].episode_number, 1);
  store.set(k4, makePage(4), 1004);
  assert.equal(store.size(), 3);
  assert.equal(store.get(k2, 1005), null); // Evicted LRU
  assert.ok(store.get(k1, 1005));
  assert.ok(store.get(k4, 1005));

  // TTL expiration
  assert.equal(store.get(k1, 10_000), null);

  // Scoped media invalidation
  store.set(k1, makePage(1), 20_000);
  store.set(k4, makePage(4), 20_000);
  store.invalidateMedia('m1');
  assert.equal(store.get(k1, 20_001), null);
  assert.ok(store.get(k4, 20_001));
});
