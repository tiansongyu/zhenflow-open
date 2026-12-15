import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR_MS,
  buildHomeScopeKey,
  createHomeSeedStore,
  getCurrentHourBucket,
  msUntilNextHour,
  resolveDiscoverVisitSeed,
  resolveHomeVisitSeed,
} from '../src/lib/homeFeed.ts';

test('Property: msUntilNextHour always lands strictly in the next hour bucket', () => {
  const base = Date.UTC(2026, 11, 14, 7, 0, 0);
  const offsets = [0, 1, 500, 59_999, 1_800_000, HOUR_MS - 1_500, HOUR_MS - 1];
  for (const offset of offsets) {
    const now = base + offset;
    const wait = msUntilNextHour(now);
    assert.ok(wait >= 1_500 && wait <= HOUR_MS + 1_500, `unexpected wait=${wait} for offset=${offset}`);
    assert.equal(
      getCurrentHourBucket(now + wait),
      getCurrentHourBucket(now) + 1,
      `advancing by msUntilNextHour must cross into next bucket for offset=${offset}`,
    );
  }
});

test('Property: home seed store is stable within visit/hour and rotates on login, hour rollover, or forceNew', () => {
  let seq = 0;
  const store = createHomeSeedStore(() => `seed-${++seq}`);

  const guestH1 = buildHomeScopeKey(null, 500_000);
  const first = store.resolve(guestH1);
  // Same visit & hour (e.g. watchlist toggle or returning from media detail) -> stable seed.
  assert.equal(store.resolve(guestH1), first);

  // User logs in -> scope changes -> fresh seed.
  const userH1 = buildHomeScopeKey('user-42', 500_000);
  const afterLogin = store.resolve(userH1);
  assert.notEqual(afterLogin, first);
  assert.equal(store.resolve(userH1), afterLogin);

  // Hour rolls over -> scope changes -> fresh seed automatically.
  const userH2 = buildHomeScopeKey('user-42', 500_001);
  const nextHour = store.resolve(userH2);
  assert.notEqual(nextHour, afterLogin);

  // Explicit "换一批" (forceNew) -> fresh seed immediately.
  const forced = store.resolve(userH2, true);
  assert.notEqual(forced, nextHour);
  assert.equal(store.resolve(userH2), forced);
});


test('discover seed store rotates independently from home seed store', () => {
  const scope = buildHomeScopeKey('user-99', 500_009);
  const homeA = resolveHomeVisitSeed(scope);
  const discA = resolveDiscoverVisitSeed(scope);
  assert.equal(resolveDiscoverVisitSeed(scope), discA);

  const discB = resolveDiscoverVisitSeed(scope, true);
  assert.notEqual(discB, discA);
  // Shuffling Discover must never disturb Home's seed.
  assert.equal(resolveHomeVisitSeed(scope), homeA);
});
