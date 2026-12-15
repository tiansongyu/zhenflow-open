import type {
  ContinueWatchingItem,
  MediaCard,
  MediaSourceDto,
  UserPreferences,
  WatchHistoryEntry,
  WatchlistItem,
  WatchlistStatus,
} from '../types/api';

export const GUEST_STATE_STORAGE_KEY = 'zf_guest_state_v1';
export const MAX_GUEST_WATCHLIST = 200;
export const MAX_GUEST_PROGRESS = 200;
export const MAX_GUEST_HISTORY = 100;
export const MIN_GUEST_HISTORY_MS = 8_000;

export interface GuestWatchlistEntry {
  media_id: string;
  list_status: WatchlistStatus;
  added_at: string;
  updated_at: string;
  card: MediaCard;
}

export interface GuestProgressEntry {
  playable_item_id: string;
  media_id: string;
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  source_id?: string | null;
  source_tier?: string | null;
  updated_at: string;
}

export interface GuestHistoryEntry {
  media_id: string;
  item_id: string;
  media_title: string;
  poster_url?: string | null;
  backdrop_url?: string | null;
  still_url?: string | null;
  kind: 'movie' | 'series';
  content_category: string;
  season_number: number;
  episode_number: number;
  item_title?: string | null;
  source_tier: string;
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  watched_at: string;
}

export interface GuestState {
  watchlist: Record<string, GuestWatchlistEntry>;
  progress: Record<string, GuestProgressEntry>;
  history: Record<string, GuestHistoryEntry>;
  preferences?: UserPreferences;
  preferencesModified: boolean;
}

export interface GuestMergePayload {
  watchlist: Array<{
    media_id: string;
    list_status: WatchlistStatus;
    updated_at: string;
  }>;
  progress: Array<{
    playable_item_id: string;
    position_ms: number;
    duration_ms: number;
    source_id?: string | null;
    source_tier?: string | null;
    updated_at: string;
  }>;
  search_history?: string[];
  preferences?: UserPreferences;
  apply_preferences: boolean;
}

export interface RecordGuestProgressInput {
  media_id: string;
  playable_item_id: string;
  position_ms: number;
  duration_ms: number;
  source_id?: string | null;
  source_tier?: string | null;
  media_title: string;
  poster_url?: string | null;
  backdrop_url?: string | null;
  still_url?: string | null;
  kind?: 'movie' | 'series';
  content_category?: string;
  season_number?: number;
  episode_number?: number;
  item_title?: string | null;
}

const VALID_WATCHLIST_STATUSES = new Set<WatchlistStatus>(['want_to_watch', 'watching', 'watched']);

export function createEmptyGuestState(): GuestState {
  return {
    watchlist: {},
    progress: {},
    history: {},
    preferences: undefined,
    preferencesModified: false,
  };
}

export function isGuestProgressCompleted(positionMs: number, durationMs: number): boolean {
  if (!Number.isFinite(positionMs) || !Number.isFinite(durationMs) || durationMs <= 0 || positionMs <= 0) {
    return false;
  }
  return positionMs * 100 >= durationMs * 92;
}

function capRecordByIsoDate<T>(
  map: Record<string, T>,
  getDate: (v: T) => string,
  limit: number,
): Record<string, T> {
  const entries = Object.entries(map);
  if (entries.length <= limit) return map;
  entries.sort((a, b) => getDate(b[1]).localeCompare(getDate(a[1])));
  return Object.fromEntries(entries.slice(0, limit));
}

export function sanitizeGuestState(raw: unknown): GuestState {
  const base = createEmptyGuestState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  if (obj.watchlist && typeof obj.watchlist === 'object') {
    for (const [key, val] of Object.entries(obj.watchlist as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const e = val as Partial<GuestWatchlistEntry>;
      if (
        typeof e.media_id === 'string' &&
        e.media_id &&
        e.list_status &&
        VALID_WATCHLIST_STATUSES.has(e.list_status) &&
        e.card &&
        typeof e.card === 'object' &&
        typeof e.card.id === 'string'
      ) {
        const nowIso = new Date().toISOString();
        base.watchlist[key] = {
          media_id: e.media_id,
          list_status: e.list_status,
          added_at: typeof e.added_at === 'string' ? e.added_at : nowIso,
          updated_at: typeof e.updated_at === 'string' ? e.updated_at : nowIso,
          card: e.card,
        };
      }
    }
    base.watchlist = capRecordByIsoDate(base.watchlist, (v) => v.updated_at, MAX_GUEST_WATCHLIST);
  }

  if (obj.progress && typeof obj.progress === 'object') {
    for (const [key, val] of Object.entries(obj.progress as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const p = val as Partial<GuestProgressEntry>;
      if (
        typeof p.playable_item_id === 'string' &&
        p.playable_item_id &&
        typeof p.media_id === 'string' &&
        p.media_id &&
        typeof p.position_ms === 'number' &&
        Number.isFinite(p.position_ms) &&
        p.position_ms >= 0 &&
        typeof p.duration_ms === 'number' &&
        Number.isFinite(p.duration_ms) &&
        p.duration_ms > 0
      ) {
        const clampedPos = Math.min(Math.round(p.position_ms), Math.round(p.duration_ms));
        const dur = Math.round(p.duration_ms);
        base.progress[key] = {
          playable_item_id: p.playable_item_id,
          media_id: p.media_id,
          position_ms: clampedPos,
          duration_ms: dur,
          completed: Boolean(p.completed) || isGuestProgressCompleted(clampedPos, dur),
          source_id: typeof p.source_id === 'string' ? p.source_id : null,
          source_tier: typeof p.source_tier === 'string' ? p.source_tier : null,
          updated_at: typeof p.updated_at === 'string' ? p.updated_at : new Date().toISOString(),
        };
      }
    }
    base.progress = capRecordByIsoDate(base.progress, (v) => v.updated_at, MAX_GUEST_PROGRESS);
  }

  if (obj.history && typeof obj.history === 'object') {
    for (const [key, val] of Object.entries(obj.history as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const h = val as Partial<GuestHistoryEntry>;
      if (
        typeof h.media_id === 'string' &&
        h.media_id &&
        typeof h.item_id === 'string' &&
        h.item_id &&
        typeof h.media_title === 'string' &&
        typeof h.position_ms === 'number' &&
        typeof h.duration_ms === 'number' &&
        h.duration_ms > 0
      ) {
        const clampedPos = Math.max(0, Math.min(Math.round(h.position_ms), Math.round(h.duration_ms)));
        const dur = Math.round(h.duration_ms);
        base.history[key] = {
          media_id: h.media_id,
          item_id: h.item_id,
          media_title: h.media_title,
          poster_url: h.poster_url ?? null,
          backdrop_url: h.backdrop_url ?? null,
          still_url: h.still_url ?? null,
          kind: h.kind === 'series' ? 'series' : 'movie',
          content_category: typeof h.content_category === 'string' ? h.content_category : 'movie',
          season_number: typeof h.season_number === 'number' ? h.season_number : 1,
          episode_number: typeof h.episode_number === 'number' ? h.episode_number : 1,
          item_title: h.item_title ?? null,
          source_tier: typeof h.source_tier === 'string' ? h.source_tier : 'standard',
          position_ms: clampedPos,
          duration_ms: dur,
          completed: Boolean(h.completed) || isGuestProgressCompleted(clampedPos, dur),
          watched_at: typeof h.watched_at === 'string' ? h.watched_at : new Date().toISOString(),
        };
      }
    }
    base.history = capRecordByIsoDate(base.history, (v) => v.watched_at, MAX_GUEST_HISTORY);
  }

  if (obj.preferences && typeof obj.preferences === 'object') {
    const pr = obj.preferences as Partial<UserPreferences>;
    if (typeof pr.preferred_region === 'string' && typeof pr.preferred_locale === 'string') {
      base.preferences = {
        preferred_region: pr.preferred_region,
        preferred_locale: pr.preferred_locale,
        prefer_quark_first: Boolean(pr.prefer_quark_first ?? true),
        auto_skip_intro: Boolean(pr.auto_skip_intro ?? false),
      };
      base.preferencesModified = Boolean(obj.preferencesModified);
    }
  }

  return base;
}

export function upsertGuestWatchlistState(
  state: GuestState,
  card: MediaCard,
  listStatus: WatchlistStatus,
  nowIso = new Date().toISOString(),
): GuestState {
  const prev = state.watchlist[card.id];
  const nextWatchlist = capRecordByIsoDate(
    {
      ...state.watchlist,
      [card.id]: {
        media_id: card.id,
        list_status: listStatus,
        added_at: prev?.added_at ?? nowIso,
        updated_at: nowIso,
        card: { ...card, watchlist_status: listStatus },
      },
    },
    (v) => v.updated_at,
    MAX_GUEST_WATCHLIST,
  );
  return { ...state, watchlist: nextWatchlist };
}

export function removeGuestWatchlistState(state: GuestState, mediaId: string): GuestState {
  if (!(mediaId in state.watchlist)) return state;
  const next = { ...state.watchlist };
  delete next[mediaId];
  return { ...state, watchlist: next };
}

export function recordGuestProgressState(
  state: GuestState,
  input: RecordGuestProgressInput,
  nowIso = new Date().toISOString(),
): GuestState {
  if (!input.media_id || !input.playable_item_id || !Number.isFinite(input.duration_ms) || input.duration_ms <= 0) {
    return state;
  }
  const dur = Math.round(input.duration_ms);
  const pos = Math.max(0, Math.min(Math.round(input.position_ms), dur));
  const completed = isGuestProgressCompleted(pos, dur);

  const nextProgress = capRecordByIsoDate(
    {
      ...state.progress,
      [input.playable_item_id]: {
        playable_item_id: input.playable_item_id,
        media_id: input.media_id,
        position_ms: pos,
        duration_ms: dur,
        completed,
        source_id: input.source_id ?? null,
        source_tier: input.source_tier ?? null,
        updated_at: nowIso,
      },
    },
    (v) => v.updated_at,
    MAX_GUEST_PROGRESS,
  );

  let nextHistory = state.history;
  if (pos >= MIN_GUEST_HISTORY_MS || completed) {
    nextHistory = capRecordByIsoDate(
      {
        ...state.history,
        [input.media_id]: {
          media_id: input.media_id,
          item_id: input.playable_item_id,
          media_title: input.media_title,
          poster_url: input.poster_url ?? null,
          backdrop_url: input.backdrop_url ?? null,
          still_url: input.still_url ?? null,
          kind: input.kind === 'series' ? 'series' : 'movie',
          content_category: input.content_category || (input.kind === 'series' ? 'series' : 'movie'),
          season_number: input.season_number ?? 1,
          episode_number: input.episode_number ?? 1,
          item_title: input.item_title ?? null,
          source_tier: input.source_tier || 'standard',
          position_ms: pos,
          duration_ms: dur,
          completed,
          watched_at: nowIso,
        },
      },
      (v) => v.watched_at,
      MAX_GUEST_HISTORY,
    );
  }

  return {
    ...state,
    progress: nextProgress,
    history: nextHistory,
  };
}

export function removeGuestHistoryState(state: GuestState, mediaId: string): GuestState {
  const nextHistory = { ...state.history };
  delete nextHistory[mediaId];
  const nextProgress: Record<string, GuestProgressEntry> = {};
  for (const [k, v] of Object.entries(state.progress)) {
    if (v.media_id !== mediaId) nextProgress[k] = v;
  }
  return {
    ...state,
    history: nextHistory,
    progress: nextProgress,
  };
}

export function clearGuestHistoryState(state: GuestState): GuestState {
  return {
    ...state,
    history: {},
    progress: {},
  };
}

export function getGuestWatchlistItems(state: GuestState): WatchlistItem[] {
  return Object.values(state.watchlist)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((entry) => ({
      ...entry.card,
      watchlist_status: entry.list_status,
      list_status: entry.list_status,
      added_at: entry.added_at,
      updated_at: entry.updated_at,
    }));
}

export function getGuestHistoryEntries(state: GuestState): WatchHistoryEntry[] {
  return Object.values(state.history)
    .sort((a, b) => b.watched_at.localeCompare(a.watched_at))
    .map((entry) => ({
      id: entry.media_id,
      media_id: entry.media_id,
      item_id: entry.item_id,
      media_title: entry.media_title,
      poster_url: entry.poster_url ?? null,
      kind: entry.kind,
      season_number: entry.season_number,
      episode_number: entry.episode_number,
      item_title: entry.item_title ?? null,
      source_tier: entry.source_tier,
      position_ms: entry.position_ms,
      duration_ms: entry.duration_ms,
      device_type: 'web',
      watched_at: entry.watched_at,
    }));
}

export function getGuestContinueWatching(state: GuestState, limit = 12): ContinueWatchingItem[] {
  return Object.values(state.history)
    .filter((entry) => !entry.completed && entry.position_ms >= MIN_GUEST_HISTORY_MS)
    .sort((a, b) => b.watched_at.localeCompare(a.watched_at))
    .slice(0, limit)
    .map((entry) => ({
      media_id: entry.media_id,
      item_id: entry.item_id,
      kind: entry.kind,
      content_category: entry.content_category,
      title: entry.media_title,
      poster_url: entry.poster_url ?? null,
      backdrop_url: entry.backdrop_url ?? null,
      still_url: entry.still_url ?? null,
      season_number: entry.season_number,
      episode_number: entry.episode_number,
      item_title: entry.item_title ?? null,
      position_ms: entry.position_ms,
      duration_ms: entry.duration_ms,
      progress_percent:
        entry.duration_ms > 0
          ? Math.min(100, Math.max(0, (entry.position_ms / entry.duration_ms) * 100))
          : 0,
      last_watched_at: entry.watched_at,
    }));
}

export function countGuestPendingItems(state: GuestState): number {
  return Object.keys(state.watchlist).length + Object.keys(state.history).length;
}

export function hasGuestMergeableData(state: GuestState): boolean {
  return (
    Object.keys(state.watchlist).length > 0 ||
    Object.keys(state.progress).length > 0 ||
    (state.preferencesModified && Boolean(state.preferences))
  );
}

export function buildGuestMergePayload(
  state: GuestState,
  applyPreferences: boolean,
): GuestMergePayload {
  return {
    watchlist: Object.values(state.watchlist).map((w) => ({
      media_id: w.media_id,
      list_status: w.list_status,
      updated_at: w.updated_at,
    })),
    progress: Object.values(state.progress).map((p) => ({
      playable_item_id: p.playable_item_id,
      position_ms: p.position_ms,
      duration_ms: p.duration_ms,
      source_id: p.source_id ?? null,
      source_tier: p.source_tier ?? null,
      updated_at: p.updated_at,
    })),
    preferences: applyPreferences && state.preferencesModified ? state.preferences : undefined,
    apply_preferences: Boolean(applyPreferences && state.preferencesModified && state.preferences),
  };
}

/**
 * For anonymous guest visitors (who cannot bind personal Quark drives yet),
 * prefer standard direct-play VOD lines first so 1-click playback works immediately.
 */
export function pickGuestDefaultSource(
  quarkSources: MediaSourceDto[],
  standardSources: MediaSourceDto[],
): MediaSourceDto | undefined {
  if (standardSources.length > 0) return standardSources[0];
  return quarkSources[0];
}

// ============================================================================
// Browser storage persistence + live pub/sub
// ============================================================================

const listeners = new Set<() => void>();

function notifyGuestListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeGuestState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function loadGuestState(): GuestState {
  if (typeof window === 'undefined') return createEmptyGuestState();
  try {
    const raw = window.localStorage.getItem(GUEST_STATE_STORAGE_KEY);
    if (!raw) return createEmptyGuestState();
    return sanitizeGuestState(JSON.parse(raw));
  } catch {
    return createEmptyGuestState();
  }
}

export function saveGuestState(state: GuestState): GuestState {
  const clean = sanitizeGuestState(state);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(GUEST_STATE_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore quota errors
    }
  }
  notifyGuestListeners();
  return clean;
}

export function updateGuestState(updater: (prev: GuestState) => GuestState): GuestState {
  const prev = loadGuestState();
  const next = updater(prev);
  return saveGuestState(next);
}

export function clearGuestState(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(GUEST_STATE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  notifyGuestListeners();
}
