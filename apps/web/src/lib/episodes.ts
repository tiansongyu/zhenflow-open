import type { MediaItemsResponse, MediaSourceDto, PlayableItemDto, SeasonGroup, SourceTier } from '../types/api';

export const DEFAULT_EPISODE_PAGE_SIZE = 50;

export type EpisodeSortOrder = 'asc' | 'desc';

export interface EpisodePageRangeTab {
  page: number;
  label: string;
  startIndex: number;
  endIndex: number;
}

export interface EpisodeRangeBucket {
  index: number;
  label: string;
  start: number;
  end: number;
  items: PlayableItemDto[];
}

export interface EpisodeChipText {
  primary: string;
  tooltip: string;
  isNamed: boolean;
}

const GENERIC_EP_TITLE_RE =
  /^(?:第\s*\d+\s*[集话話期篇回]?|S\d{1,2}\s*[·.\-\s]?E\d{1,4}|EP?\s*\d{1,4}|Episode\s*\d{1,4}|\d{1,4})$/i;

/**
 * Formats an episode tile label so TV dramas show crisp concise labels
 * (`第 1 集` or `1`) while variety shows / dated releases preserve their
 * meaningful date or part labels (e.g. `20260905`, `20261001上`).
 */
export function formatEpisodeChipLabel(
  ep: Pick<PlayableItemDto, 'episode_number' | 'season_number' | 'title'>,
  contentCategory?: string,
): EpisodeChipText {
  const rawTitle = (ep.title ?? '').trim();
  const isGeneric =
    !rawTitle ||
    GENERIC_EP_TITLE_RE.test(rawTitle.replace(/\s+/g, ' ')) ||
    rawTitle === `第 ${ep.episode_number} 集` ||
    rawTitle === `第${ep.episode_number}集`;

  const isDateLike = /^(?:20\d{2}|19\d{2})[-./]?\d{2}[-./]?\d{2}/.test(rawTitle);
  const isVariety = contentCategory === 'variety';
  const isSpecial = ep.season_number === 0;

  if (!isGeneric && (isDateLike || isVariety || isSpecial)) {
    const compact = rawTitle.length > 14 ? `${rawTitle.slice(0, 13)}…` : rawTitle;
    return {
      primary: compact,
      tooltip: rawTitle,
      isNamed: true,
    };
  }

  const defaultLabel = isSpecial ? `特别篇 ${ep.episode_number}` : `第 ${ep.episode_number} 集`;
  return {
    primary: defaultLabel,
    tooltip: isGeneric ? defaultLabel : `${defaultLabel} · ${rawTitle}`,
    isNamed: false,
  };
}

/** Non-mutating episode ordering by episode_number (stable tie-breaker by id). */
export function orderEpisodes(
  items: readonly PlayableItemDto[],
  order: EpisodeSortOrder,
): PlayableItemDto[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const diff = a.episode_number - b.episode_number;
    if (diff !== 0) return order === 'asc' ? diff : -diff;
    return a.id.localeCompare(b.id);
  });
  return copy;
}

/** Filters episodes by episode number, tag (`E05`, `第5集`), or title substring. */
export function filterEpisodes(
  items: readonly PlayableItemDto[],
  rawQuery: string,
): PlayableItemDto[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...items];

  const numericOnly = q.replace(/^(?:第|ep?|s\d+e)/i, '').replace(/[集话話期篇]$/i, '').trim();
  const exactNum = /^\d+$/.test(numericOnly) ? Number(numericOnly) : null;

  const exactMatches: PlayableItemDto[] = [];
  const partialMatches: PlayableItemDto[] = [];

  for (const ep of items) {
    const title = (ep.title ?? '').toLowerCase();
    const numStr = String(ep.episode_number);
    const epTag = `e${numStr.padStart(2, '0')}`;
    if (exactNum !== null && ep.episode_number === exactNum) {
      exactMatches.push(ep);
    } else if (
      numStr.includes(q) ||
      epTag.includes(q) ||
      `第${numStr}集`.includes(q) ||
      title.includes(q)
    ) {
      partialMatches.push(ep);
    }
  }

  return [...exactMatches, ...partialMatches];
}

/** Splits an ordered episode array into fixed-size range tabs (default 50/page: 1–50, 51–100). */
export function buildEpisodeRanges(
  orderedItems: readonly PlayableItemDto[],
  chunkSize = DEFAULT_EPISODE_PAGE_SIZE,
): EpisodeRangeBucket[] {
  if (orderedItems.length === 0) return [];
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const buckets: EpisodeRangeBucket[] = [];

  for (let start = 0; start < orderedItems.length; start += safeSize) {
    const slice = orderedItems.slice(start, start + safeSize);
    const firstNum = slice[0].episode_number;
    const lastNum = slice[slice.length - 1].episode_number;
    const label = firstNum === lastNum ? `${firstNum}` : `${firstNum}–${lastNum}`;
    buckets.push({
      index: buckets.length,
      label,
      start,
      end: start + slice.length,
      items: slice,
    });
  }

  return buckets;
}

/**
 * Builds 1-indexed server pagination range tabs (50 episodes per page by default)
 * without requiring all episodes to be loaded in memory.
 */
export function buildServerPageRangeTabs(
  totalItems: number,
  pageSize = DEFAULT_EPISODE_PAGE_SIZE,
  order: EpisodeSortOrder = 'asc',
): EpisodePageRangeTab[] {
  if (totalItems <= 0) return [];
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.ceil(totalItems / safeSize);
  const tabs: EpisodePageRangeTab[] = [];

  for (let page = 1; page <= totalPages; page++) {
    const startIndex = (page - 1) * safeSize;
    const endIndex = Math.min(totalItems, startIndex + safeSize);
    const firstOrdinal = order === 'asc' ? startIndex + 1 : totalItems - startIndex;
    const lastOrdinal = order === 'asc' ? endIndex : totalItems - endIndex + 1;
    const label = firstOrdinal === lastOrdinal ? `${firstOrdinal}` : `${firstOrdinal}–${lastOrdinal}`;
    tabs.push({ page, label, startIndex, endIndex });
  }
  return tabs;
}

interface StoredEpisodePageEntry {
  ts: number;
  data: MediaItemsResponse;
}

/**
 * Bounded LRU page store that caches episode lists in 50-episode pages (both in-memory
 * and backed by `sessionStorage` when running in a browser) so ultra-long series like
 * One Piece (1,180+ eps) never flood memory or storage with all episodes at once.
 */
export class EpisodePageStore {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly storageKey: string;
  private readonly mem = new Map<string, StoredEpisodePageEntry>();

  constructor(maxEntries = 40, ttlMs = 10 * 60 * 1000, storageKey = 'zf_ep_pages_v1') {
    this.maxEntries = Math.max(1, maxEntries);
    this.ttlMs = Math.max(1000, ttlMs);
    this.storageKey = storageKey;
  }

  static makeKey(
    mediaId: string,
    season: number,
    page: number,
    pageSize: number,
    order: EpisodeSortOrder,
  ): string {
    return `${mediaId}:s${season}:p${page}:n${pageSize}:${order}`;
  }

  get(key: string, now = Date.now()): MediaItemsResponse | null {
    const hit = this.mem.get(key);
    if (hit) {
      if (now - hit.ts <= this.ttlMs) {
        // Refresh LRU position
        this.mem.delete(key);
        this.mem.set(key, hit);
        return hit.data;
      }
      this.mem.delete(key);
    }

    const persisted = this.readStorage();
    const sHit = persisted[key];
    if (sHit && now - sHit.ts <= this.ttlMs) {
      this.mem.set(key, sHit);
      this.evictMem();
      return sHit.data;
    }
    return null;
  }

  set(key: string, data: MediaItemsResponse, now = Date.now()): void {
    const entry: StoredEpisodePageEntry = { ts: now, data };
    this.mem.delete(key);
    this.mem.set(key, entry);
    this.evictMem();

    const persisted = this.readStorage();
    persisted[key] = entry;
    this.writeStorage(persisted, now);
  }

  invalidateMedia(mediaId: string): void {
    const prefix = `${mediaId}:`;
    for (const k of [...this.mem.keys()]) {
      if (k.startsWith(prefix)) this.mem.delete(k);
    }
    const persisted = this.readStorage();
    let changed = false;
    for (const k of Object.keys(persisted)) {
      if (k.startsWith(prefix)) {
        delete persisted[k];
        changed = true;
      }
    }
    if (changed) this.writeStorage(persisted, Date.now());
  }

  size(): number {
    return this.mem.size;
  }

  private evictMem(): void {
    while (this.mem.size > this.maxEntries) {
      const oldest = this.mem.keys().next().value;
      if (oldest === undefined) break;
      this.mem.delete(oldest);
    }
  }

  private readStorage(): Record<string, StoredEpisodePageEntry> {
    try {
      if (typeof sessionStorage === 'undefined') return {};
      const raw = sessionStorage.getItem(this.storageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredEpisodePageEntry>) : {};
    } catch {
      return {};
    }
  }

  private writeStorage(map: Record<string, StoredEpisodePageEntry>, now: number): void {
    try {
      if (typeof sessionStorage === 'undefined') return;
      const entries = Object.entries(map)
        .filter(([, v]) => v && typeof v.ts === 'number' && now - v.ts <= this.ttlMs)
        .sort((a, b) => b[1].ts - a[1].ts)
        .slice(0, this.maxEntries);
      sessionStorage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }
}

export const episodePageStore = new EpisodePageStore();

/** Finds the bucket index containing `targetItemId`, or 0 if absent. */
export function findRangeIndexForItem(
  buckets: readonly EpisodeRangeBucket[],
  targetItemId?: string | null,
): number {
  if (!targetItemId || buckets.length === 0) return 0;
  const idx = buckets.findIndex((b) => b.items.some((ep) => ep.id === targetItemId));
  return idx >= 0 ? idx : 0;
}

export interface AdjacentEpisodes {
  current: PlayableItemDto | null;
  prev: PlayableItemDto | null;
  next: PlayableItemDto | null;
  seasonNumber: number | null;
}

/**
 * Resolves previous & next episodes across regular seasons (`season_number >= 1`)
 * while keeping Season 0 specials quarantined within `specials`.
 */
export function findAdjacentEpisodes(
  seasons: readonly SeasonGroup[],
  specials: readonly PlayableItemDto[],
  currentItemId?: string | null,
): AdjacentEpisodes {
  if (!currentItemId) {
    return { current: null, prev: null, next: null, seasonNumber: null };
  }

  const orderedSpecials = orderEpisodes(specials, 'asc');
  const specialIdx = orderedSpecials.findIndex((ep) => ep.id === currentItemId);
  if (specialIdx >= 0) {
    return {
      current: orderedSpecials[specialIdx],
      prev: specialIdx > 0 ? orderedSpecials[specialIdx - 1] : null,
      next: specialIdx + 1 < orderedSpecials.length ? orderedSpecials[specialIdx + 1] : null,
      seasonNumber: 0,
    };
  }

  const regularTimeline = [...seasons]
    .filter((s) => s.season_number >= 1)
    .sort((a, b) => a.season_number - b.season_number)
    .flatMap((s) => orderEpisodes(s.items, 'asc'));

  const idx = regularTimeline.findIndex((ep) => ep.id === currentItemId);
  if (idx < 0) {
    return { current: null, prev: null, next: null, seasonNumber: null };
  }

  return {
    current: regularTimeline[idx],
    prev: idx > 0 ? regularTimeline[idx - 1] : null,
    next: idx + 1 < regularTimeline.length ? regularTimeline[idx + 1] : null,
    seasonNumber: regularTimeline[idx].season_number,
  };
}

/**
 * Picks the best source on a newly navigated episode matching the user's
 * selected tier/provider from the series detail page or previous episode.
 */
export function pickPreferredSourceForEpisode(
  quarkSources: readonly MediaSourceDto[],
  standardSources: readonly MediaSourceDto[],
  opts?: {
    preferredSourceId?: string | null;
    preferTier?: SourceTier | string | null;
    preferProvider?: string | null;
  },
): MediaSourceDto | null {
  const all = [...quarkSources, ...standardSources];
  if (all.length === 0) return null;

  const tier = opts?.preferTier;
  const provider = opts?.preferProvider;

  if (tier === 'quark_premium' || tier === 'standard') {
    const tierPool = tier === 'quark_premium' ? quarkSources : standardSources;
    if (tierPool.length > 0) {
      if (provider) {
        const exact = tierPool.find((s) => s.provider_slug === provider);
        if (exact) return exact;
      }
      const prefInTier = tierPool.find((s) => s.is_preferred);
      return prefInTier ?? tierPool[0];
    }
  }

  if (provider) {
    const byProvider = all.find((s) => s.provider_slug === provider);
    if (byProvider) return byProvider;
  }

  if (opts?.preferredSourceId) {
    const serverPref = all.find((s) => s.id === opts.preferredSourceId);
    if (serverPref) return serverPref;
  }

  return all.find((s) => s.is_preferred) ?? all[0];
}
