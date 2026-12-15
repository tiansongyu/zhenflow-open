import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSourceTriggerSummary,
  isSourceSearchInProgress,
  resolveBundledItemSources,
  shouldFetchMediaItems,
  shouldRunStandardSpeedProbe,
} from '../src/lib/detailSummary.ts';
import type { ItemSourcesResponse, MediaSourceDto } from '../types/api.ts';

function mockSource(overrides: Partial<MediaSourceDto> = {}): MediaSourceDto {
  return {
    id: 'src-1',
    playable_item_id: 'item-1',
    provider_slug: 'quark_auto_share',
    source_tier: 'quark_premium',
    priority_rank: 1,
    raw_source_name: 'Movie.2023.4K.mkv',
    clean_name: 'Movie 4K',
    quality_label: '4K',
    detected_lang_tags: [],
    protocol: 'direct',
    is_preferred: true,
    quark_sandbox_cached: false,
    ...overrides,
  };
}

test('buildSourceTriggerSummary never flashes empty while searching, even if summary counts > 0', () => {
  // Cold item with 0 known counts while searching
  const coldLoading = buildSourceTriggerSummary(null, 0, 0, true);
  assert.equal(coldLoading.tone, 'loading');
  assert.equal(coldLoading.label, '正在搜索片源…');

  // Regression: movie detail already has source_summary > 0, while item sources are still loading
  const warmLoading = buildSourceTriggerSummary(null, 4, 2, true);
  assert.equal(warmLoading.tone, 'loading');
  assert.equal(warmLoading.label, '正在搜索片源…');
  assert.notEqual(warmLoading.label, '暂无可用片源');

  // Only shows empty after searching has settled with 0 sources
  const empty = buildSourceTriggerSummary(null, 0, 0, false);
  assert.equal(empty.tone, 'empty');
  assert.equal(empty.label, '暂无可用片源');
  assert.equal(empty.totalCount, 0);

  const quark = buildSourceTriggerSummary(
    mockSource({ quality_label: '4K', file_size_bytes: 12 * 1024 * 1024 * 1024 }),
    4,
    2,
    false,
  );
  assert.equal(quark.tone, 'quark');
  assert.equal(quark.label, '夸克原画');
  assert.equal(quark.totalCount, 6);
  assert.match(quark.meta ?? '', /4K/);
  assert.match(quark.meta ?? '', /GB/);

  const standard = buildSourceTriggerSummary(
    mockSource({ source_tier: 'standard', provider_slug: 'local_nas', quality_label: '1080P' }),
    0,
    5,
    false,
  );
  assert.equal(standard.tone, 'standard');
  assert.equal(standard.label, '高速直连');
  assert.equal(standard.meta, '1080P · 5 条线路');
});

test('isSourceSearchInProgress stays true until initial fetch and background discovery settle', () => {
  // 1. Page just opened: effectiveItemId not resolved yet while items are loading
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: false,
      itemsLoading: true,
      sourcesLoading: false,
      sourcesFetching: false,
      refreshingSources: false,
      hasSourcesData: false,
      hasSourcesError: false,
      loadedSourceCount: 0,
      emptyProbeSettled: false,
    }),
    true,
  );

  // 2. Effective item resolved, sources request pending
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: true,
      itemsLoading: false,
      sourcesLoading: false,
      sourcesFetching: false,
      refreshingSources: false,
      hasSourcesData: false,
      hasSourcesError: false,
      loadedSourceCount: 0,
      emptyProbeSettled: false,
    }),
    true,
  );

  // 3. First response returned 0 sources while background discovery hasn't settled yet
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: true,
      itemsLoading: false,
      sourcesLoading: false,
      sourcesFetching: false,
      refreshingSources: false,
      hasSourcesData: true,
      hasSourcesError: false,
      loadedSourceCount: 0,
      emptyProbeSettled: false,
    }),
    true,
  );

  // 4. Discovery settled with 0 sources -> now allowed to report empty
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: true,
      itemsLoading: false,
      sourcesLoading: false,
      sourcesFetching: false,
      refreshingSources: false,
      hasSourcesData: true,
      hasSourcesError: false,
      loadedSourceCount: 0,
      emptyProbeSettled: true,
    }),
    false,
  );

  // 5. User clicks manual refresh on an empty item -> immediately back to searching
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: true,
      itemsLoading: false,
      sourcesLoading: false,
      sourcesFetching: false,
      refreshingSources: true,
      hasSourcesData: true,
      hasSourcesError: false,
      loadedSourceCount: 0,
      emptyProbeSettled: true,
    }),
    true,
  );

  // 6. As soon as any playable source arrives -> immediately stops searching
  assert.equal(
    isSourceSearchInProgress({
      hasEffectiveItemId: true,
      itemsLoading: false,
      sourcesLoading: false,
      sourcesFetching: true,
      refreshingSources: false,
      hasSourcesData: true,
      hasSourcesError: false,
      loadedSourceCount: 1,
      emptyProbeSettled: false,
    }),
    false,
  );
});

test('Bounded exhaustive check: shouldFetchMediaItems eliminates redundant /items calls for movies and bundled series', () => {
  const kinds: Array<string | undefined> = ['movie', 'series', undefined];
  for (const hasDetail of [false, true]) {
    for (const detailKind of kinds) {
      for (const hasDefaultItemId of [false, true]) {
        for (const hasBundledInitialItems of [false, true]) {
          for (const isDefaultItemsQuery of [false, true]) {
            const actual = shouldFetchMediaItems({
              hasDetail,
              detailKind,
              hasDefaultItemId,
              hasBundledInitialItems,
              isDefaultItemsQuery,
            });
            if (!hasDetail) {
              assert.equal(actual, false);
            } else if (detailKind === 'movie' && hasDefaultItemId) {
              assert.equal(actual, false, 'Movies with default_item_id must NEVER fetch /items');
            } else if (hasBundledInitialItems && isDefaultItemsQuery) {
              assert.equal(actual, false, 'Bundled default view must reuse initial_items without refetch');
            } else {
              assert.equal(actual, true);
            }
          }
        }
      }
    }
  }
});

test('resolveBundledItemSources only reuses initial_sources when item_id matches and includePreview is false', () => {
  const bundled: ItemSourcesResponse = {
    item_id: 'item-1',
    preferred_source_id: 'src-1',
    quark_sources: [mockSource()],
    standard_sources: [],
  };
  assert.equal(resolveBundledItemSources({ initial_sources: bundled }, 'item-1', false), bundled);
  assert.equal(resolveBundledItemSources({ initial_sources: bundled }, 'item-2', false), undefined);
  assert.equal(resolveBundledItemSources({ initial_sources: bundled }, 'item-1', true), undefined);
  assert.equal(resolveBundledItemSources({ initial_sources: null }, 'item-1', false), undefined);
  assert.equal(resolveBundledItemSources(undefined, 'item-1', false), undefined);
});

test('Bounded exhaustive check: shouldRunStandardSpeedProbe avoids bandwidth waste when Quark is ready and drawer is closed', () => {
  for (const standardProbeCandidateCount of [0, 1, 2, 4]) {
    for (const quarkCount of [0, 1, 5]) {
      for (const isGuest of [false, true]) {
        for (const sharedQuarkEnabled of [false, true]) {
          for (const sourceDrawerOpen of [false, true]) {
            const shouldProbe = shouldRunStandardSpeedProbe({
              standardProbeCandidateCount,
              quarkCount,
              isGuest,
              sharedQuarkEnabled,
              sourceDrawerOpen,
            });
            if (standardProbeCandidateCount < 2) {
              assert.equal(shouldProbe, false);
            } else if (quarkCount > 0 && !sourceDrawerOpen && (!isGuest || sharedQuarkEnabled)) {
              assert.equal(
                shouldProbe,
                false,
                'Must not waste tunnel bandwidth probing standard lines when Quark is ready and drawer is closed',
              );
            } else {
              assert.equal(shouldProbe, true);
            }
          }
        }
      }
    }
  }
});
