export const HOUR_MS = 3_600_000;
const NEXT_HOUR_BUFFER_MS = 1_500;

/**
 * Returns the current UTC hour epoch (`Math.floor(nowMs / 3_600_000)`).
 * Matches the backend `Utc::now().timestamp().div_euclid(3600)` bucket.
 */
export function getCurrentHourBucket(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / HOUR_MS);
}

/**
 * Returns milliseconds remaining until the next UTC hour boundary plus a small buffer
 * so the server clock is strictly inside the new hour when the client refetches.
 */
export function msUntilNextHour(
  nowMs: number = Date.now(),
  bufferMs: number = NEXT_HOUR_BUFFER_MS,
): number {
  const safeBuffer = Math.max(0, Math.floor(bufferMs));
  const elapsedInHour = ((nowMs % HOUR_MS) + HOUR_MS) % HOUR_MS;
  return HOUR_MS - elapsedInHour + safeBuffer;
}

export function generateRandomSeed(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const partA = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  const partB = (Date.now() >>> 0).toString(16).padStart(8, '0');
  return `${partA}${partB}`;
}

export function buildHomeScopeKey(userId: string | null | undefined, hourBucket: number): string {
  return `${userId ?? 'guest'}:${hourBucket}`;
}

/**
 * Creates an in-memory per-visit seed store.
 * - New page load / browser reopen starts empty -> brand-new random seed.
 * - Login / logout / account switch changes `scopeKey` -> brand-new random seed.
 * - Hourly boundary changes `scopeKey` -> brand-new random seed.
 * - `forceNew = true` ("换一批") -> brand-new random seed.
 * - In-session revalidations (e.g. toggling watchlist or returning from detail page)
 *   reuse the same seed -> zero jarring card shuffling.
 */
export function createHomeSeedStore(generator: () => string = generateRandomSeed) {
  const seeds = new Map<string, string>();
  return {
    resolve(scopeKey: string, forceNew = false): string {
      const existing = seeds.get(scopeKey);
      if (existing && !forceNew) {
        return existing;
      }
      let next = generator();
      if (existing && next === existing) {
        next = `${next}x`;
      }
      seeds.set(scopeKey, next);
      // Bound map growth in long-lived tabs.
      if (seeds.size > 16) {
        const oldest = seeds.keys().next().value;
        if (oldest !== undefined) seeds.delete(oldest);
      }
      return next;
    },
  };
}

const defaultSeedStore = createHomeSeedStore();
const discoverSeedStore = createHomeSeedStore();

export function resolveHomeVisitSeed(scopeKey: string, forceNew = false): string {
  return defaultSeedStore.resolve(scopeKey, forceNew);
}

export function resolveDiscoverVisitSeed(scopeKey: string, forceNew = false): string {
  return discoverSeedStore.resolve(scopeKey, forceNew);
}
