import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_GUEST_HISTORY,
  MAX_GUEST_WATCHLIST,
  MIN_GUEST_HISTORY_MS,
  buildGuestMergePayload,
  clearGuestHistoryState,
  countGuestPendingItems,
  createEmptyGuestState,
  getGuestContinueWatching,
  getGuestHistoryEntries,
  getGuestWatchlistItems,
  hasGuestMergeableData,
  isGuestProgressCompleted,
  pickGuestDefaultSource,
  recordGuestProgressState,
  removeGuestHistoryState,
  removeGuestWatchlistState,
  sanitizeGuestState,
  upsertGuestWatchlistState,
} from '../src/lib/guestStore.ts';
import type { MediaCard, MediaSourceDto } from '../src/types/api.ts';

function fakeCard(id: string, title = `Movie ${id}`): MediaCard {
  return {
    id,
    kind: 'movie',
    content_category: 'movie',
    title,
    genres: ['剧情'],
    quark_source_count: 1,
    standard_source_count: 2,
    platforms: [],
    main_season_count: 0,
    main_episode_count: 1,
  };
}

function fakeSource(id: string, tier: 'quark_premium' | 'standard'): MediaSourceDto {
  return {
    id,
    provider_slug: tier === 'quark_premium' ? 'custom_storage' : 'local_nas',
    source_tier: tier,
    protocol: tier === 'quark_premium' ? 'quark_share' : 'hls',
    raw_source_name: id,
    detected_lang_tags: ['zh'],
    priority_rank: 1,
  };
}

test('guest watchlist upsert/update/remove preserves added_at and enforces cap', () => {
  let state = createEmptyGuestState();
  state = upsertGuestWatchlistState(state, fakeCard('m1'), 'want_to_watch', '2026-12-12T01:00:00.000Z');
  state = upsertGuestWatchlistState(state, fakeCard('m1'), 'watching', '2026-12-12T02:00:00.000Z');

  assert.equal(state.watchlist['m1'].list_status, 'watching');
  assert.equal(state.watchlist['m1'].added_at, '2026-12-12T01:00:00.000Z');
  assert.equal(state.watchlist['m1'].updated_at, '2026-12-12T02:00:00.000Z');
  assert.equal(getGuestWatchlistItems(state).length, 1);

  state = removeGuestWatchlistState(state, 'm1');
  assert.equal(getGuestWatchlistItems(state).length, 0);

  // Cap enforcement across > MAX_GUEST_WATCHLIST inserts
  for (let i = 0; i < MAX_GUEST_WATCHLIST + 25; i++) {
    const ts = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    state = upsertGuestWatchlistState(state, fakeCard(`m-${i}`), 'want_to_watch', ts);
  }
  assert.equal(Object.keys(state.watchlist).length, MAX_GUEST_WATCHLIST);
  assert.ok(state.watchlist[`m-${MAX_GUEST_WATCHLIST + 24}`]);
});

test('guest watch progress enforces 500ms history threshold and 92% completion invariant', () => {
  let state = createEmptyGuestState();

  // < 500ms (0s failed load) does NOT pollute history or continue watching
  state = recordGuestProgressState(
    state,
    {
      media_id: 'm1',
      playable_item_id: 'i1',
      position_ms: MIN_GUEST_HISTORY_MS - 100,
      duration_ms: 100_000,
      media_title: '短暂停留测试',
    },
    '2026-12-12T01:00:00.000Z',
  );
  assert.equal(getGuestHistoryEntries(state).length, 0);
  assert.equal(getGuestContinueWatching(state).length, 0);

  // Brief 2s playback (>= 500ms) appears in both history and continue watching
  state = recordGuestProgressState(
    state,
    {
      media_id: 'm1',
      playable_item_id: 'i1',
      position_ms: 2_000,
      duration_ms: 100_000,
      media_title: '星际穿越',
    },
    '2026-12-12T01:05:00.000Z',
  );
  assert.equal(getGuestHistoryEntries(state).length, 1);
  assert.equal(getGuestContinueWatching(state).length, 1);
  assert.equal(countGuestPendingItems(state), 1);

  // >= 92% marks completed and drops from continue watching while staying in history
  assert.equal(isGuestProgressCompleted(92_000, 100_000), true);
  assert.equal(isGuestProgressCompleted(91_999, 100_000), false);
  state = recordGuestProgressState(
    state,
    {
      media_id: 'm1',
      playable_item_id: 'i1',
      position_ms: 95_000,
      duration_ms: 100_000,
      media_title: '星际穿越',
    },
    '2026-12-12T01:20:00.000Z',
  );
  assert.equal(getGuestHistoryEntries(state).length, 1);
  assert.equal(getGuestContinueWatching(state).length, 0);

  // Delete single entry & clear all
  state = removeGuestHistoryState(state, 'm1');
  assert.equal(getGuestHistoryEntries(state).length, 0);
  assert.equal(Object.keys(state.progress).length, 0);

  for (let i = 0; i < MAX_GUEST_HISTORY + 15; i++) {
    state = recordGuestProgressState(
      state,
      {
        media_id: `media-${i}`,
        playable_item_id: `item-${i}`,
        position_ms: 20_000,
        duration_ms: 100_000,
        media_title: `Title ${i}`,
      },
      new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
    );
  }
  assert.equal(getGuestHistoryEntries(state).length, MAX_GUEST_HISTORY);
  state = clearGuestHistoryState(state);
  assert.equal(getGuestHistoryEntries(state).length, 0);
});

test('guest merge payload and sanitization handle corrupted storage safely', () => {
  const clean = sanitizeGuestState({
    watchlist: {
      bad: { media_id: 'bad', list_status: 'bogus' },
      ok: {
        media_id: 'm1',
        list_status: 'watched',
        added_at: '2026-12-12T00:00:00.000Z',
        updated_at: '2026-12-12T01:00:00.000Z',
        card: fakeCard('m1'),
      },
    },
    progress: {
      bad: { playable_item_id: 'i0', media_id: 'm0', position_ms: -5, duration_ms: 0 },
      ok: {
        playable_item_id: 'i1',
        media_id: 'm1',
        position_ms: 50_000,
        duration_ms: 100_000,
        updated_at: '2026-12-12T02:00:00.000Z',
      },
    },
    preferences: {
      preferred_region: 'JP',
      preferred_locale: 'zh-CN',
      prefer_quark_first: false,
      auto_skip_intro: true,
    },
    preferencesModified: true,
  });

  assert.equal(hasGuestMergeableData(clean), true);
  assert.equal(Object.keys(clean.watchlist).length, 1);
  assert.equal(Object.keys(clean.progress).length, 1);

  const registerPayload = buildGuestMergePayload(clean, true);
  assert.equal(registerPayload.watchlist.length, 1);
  assert.equal(registerPayload.progress.length, 1);
  assert.equal(registerPayload.apply_preferences, true);
  assert.equal(registerPayload.preferences?.preferred_region, 'JP');

  const loginPayload = buildGuestMergePayload(clean, false);
  assert.equal(loginPayload.apply_preferences, false);
  assert.equal(loginPayload.preferences, undefined);
});

test('guest default source picker prefers direct-play standard lines over Quark', () => {
  const q1 = fakeSource('q1', 'quark_premium');
  const s1 = fakeSource('s1', 'standard');
  assert.equal(pickGuestDefaultSource([q1], [s1])?.id, 's1');
  assert.equal(pickGuestDefaultSource([q1], [])?.id, 'q1');
  assert.equal(pickGuestDefaultSource([], [])?.id, undefined);
});

test('guest mode structural invariant: core viewer routes do not force login wall and Passkey is not used', () => {
  const webRoot = path.resolve(import.meta.dirname, '..');
  const appSrc = fs.readFileSync(path.join(webRoot, 'src/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('ViewerShell'), true);
  assert.equal(appSrc.includes('navigator.credentials'), false);

  const loginSrc = fs.readFileSync(path.join(webRoot, 'src/pages/LoginPage.tsx'), 'utf8');
  assert.equal(loginSrc.includes('游客'), true);
  assert.equal(loginSrc.includes('WebAuthn') || loginSrc.includes('Passkey'), false);
});
