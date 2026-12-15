import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SEARCH_QUERY_CHARS,
  mergeSearchHistoryPages,
  normalizeSearchHistoryQuery,
  removeCloudSearchHistoryItem,
  upsertCloudSearchHistoryItem,
  type SearchHistoryRecord,
} from '../src/lib/searchHistory.ts';

test('normalizeSearchHistoryQuery enforces idempotence, control stripping, and 120-char bound', () => {
  assert.equal(normalizeSearchHistoryQuery(''), null);
  assert.equal(normalizeSearchHistoryQuery('   \t\r\n '), null);
  assert.equal(normalizeSearchHistoryQuery('\u0000\u0007\u001f'), null);

  const samples = [
    '  星际穿越   2014 ',
    'Interstellar\t\n2014',
    '  DUNE   PART  TWO ',
    '哪吒\u0007之魔童降世',
  ];
  for (const raw of samples) {
    const parsed = normalizeSearchHistoryQuery(raw);
    assert.ok(parsed);
    assert.ok(Array.from(parsed.clean).length <= MAX_SEARCH_QUERY_CHARS);
    assert.ok(Array.from(parsed.normalized).length <= MAX_SEARCH_QUERY_CHARS);
    assert.equal(parsed.clean.includes('  '), false);
    assert.deepEqual(normalizeSearchHistoryQuery(parsed.clean), parsed);
    assert.deepEqual(normalizeSearchHistoryQuery(parsed.normalized), {
      clean: parsed.normalized,
      normalized: parsed.normalized,
    });
  }

  // Long CJK input truncates cleanly at MAX_SEARCH_QUERY_CHARS code points
  const longCjk = '星'.repeat(200);
  const parsedLong = normalizeSearchHistoryQuery(longCjk);
  assert.ok(parsedLong);
  assert.equal(Array.from(parsedLong.clean).length, MAX_SEARCH_QUERY_CHARS);
  assert.equal(Array.from(parsedLong.normalized).length, MAX_SEARCH_QUERY_CHARS);
});

test('upsertCloudSearchHistoryItem retains unbounded history and deduplicates case/whitespace-insensitively', () => {
  let items: SearchHistoryRecord[] = [];
  for (let i = 1; i <= 50; i += 1) {
    const res = upsertCloudSearchHistoryItem(items, `电影 ${i}`, `2026-12-14T00:00:${String(i % 60).padStart(2, '0')}Z`);
    assert.equal(res.inserted, true);
    items = res.items;
  }
  // No arbitrary 12-item cap for cloud accounts
  assert.equal(items.length, 50);
  assert.equal(items[0].query, '电影 50');

  // Re-searching with different casing/whitespace promotes to top and increments search_count without duplicating
  const added = upsertCloudSearchHistoryItem(items, 'Interstellar', '2026-12-14T01:00:00Z');
  assert.equal(added.inserted, true);
  const bumped = upsertCloudSearchHistoryItem(added.items, '  interstellar  ', '2026-12-14T02:00:00Z');
  assert.equal(bumped.inserted, false);
  assert.equal(bumped.items.length, 51);
  assert.equal(bumped.items[0].query, 'interstellar');
  assert.equal(bumped.items[0].search_count, 2);
});

test('removeCloudSearchHistoryItem deletes by id or normalized query cleanly', () => {
  const base: SearchHistoryRecord[] = [
    {
      id: 'uuid-1',
      query: '星际穿越',
      search_count: 3,
      first_searched_at: '2026-12-14T00:00:00Z',
      last_searched_at: '2026-12-14T01:00:00Z',
    },
    {
      id: 'pending:dune',
      query: 'Dune',
      search_count: 1,
      first_searched_at: '2026-12-14T00:00:00Z',
      last_searched_at: '2026-12-14T00:30:00Z',
    },
  ];

  const r1 = removeCloudSearchHistoryItem(base, { id: 'uuid-1' });
  assert.equal(r1.removed, true);
  assert.deepEqual(r1.items.map((x) => x.id), ['pending:dune']);

  const r2 = removeCloudSearchHistoryItem(r1.items, { query: '  DUNE ' });
  assert.equal(r2.removed, true);
  assert.equal(r2.items.length, 0);

  const r3 = removeCloudSearchHistoryItem(r2.items, { id: 'non-existent' });
  assert.equal(r3.removed, false);
});

test('mergeSearchHistoryPages deduplicates offset-shifted overlapping pages preserving newest order', () => {
  const mk = (id: string, query: string): SearchHistoryRecord => ({
    id,
    query,
    search_count: 1,
    first_searched_at: '2026-12-14T00:00:00Z',
    last_searched_at: '2026-12-14T00:00:00Z',
  });

  const merged = mergeSearchHistoryPages([
    [mk('1', '奥本海默'), mk('2', '星际穿越')],
    [mk('2', '星际穿越'), mk('3', '  奥本海默 '), mk('4', '沙丘 2')],
  ]);

  assert.deepEqual(
    merged.map((x) => x.id),
    ['1', '2', '4'],
  );
});
