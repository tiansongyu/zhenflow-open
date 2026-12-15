import type {
  CloudAccountSummary,
  MediaDetail,
  MediaItemsResponse,
  MediaSourceDto,
  PlayableItemDto,
  WatchHistoryEntry,
} from '../types/api';

export type CarQuarkBadgeState =
  | { tone: 'pulse'; label: string; hasTv: boolean; hasWeb: boolean }
  | { tone: 'partial'; label: string; hasTv: boolean; hasWeb: boolean }
  | { tone: 'ready'; label: string; hasTv: boolean; hasWeb: boolean };

/**
 * Resolves the visible episode list and initial active playable item for both
 * movies (whose items live in `itemsResp.specials` with `season_number = 0`)
 * and multi-season TV series (whose items live in `itemsResp.seasons`).
 */
export function resolveCarDetailEpisodes(
  detail: MediaDetail | null,
  itemsResp: MediaItemsResponse | null,
  selectedSeason: number,
  preferredItemId?: string | null,
): {
  resolvedSeason: number;
  episodes: PlayableItemDto[];
  initialEpisode: PlayableItemDto | null;
} {
  const seasons = itemsResp?.seasons ?? [];
  const specials = itemsResp?.specials ?? [];
  const located = itemsResp?.pagination?.located_item ?? null;

  let resolvedSeason = selectedSeason;
  let episodes: PlayableItemDto[] = [];

  if (selectedSeason === 0) {
    if (specials.length > 0) {
      episodes = specials;
    } else {
      const firstNonEmpty = seasons.find((s) => s.items && s.items.length > 0);
      if (firstNonEmpty) {
        resolvedSeason = firstNonEmpty.season_number;
        episodes = firstNonEmpty.items;
      }
    }
  } else {
    const matched = seasons.find((s) => s.season_number === selectedSeason);
    if (matched && matched.items && matched.items.length > 0) {
      episodes = matched.items;
    } else {
      const firstNonEmpty = seasons.find((s) => s.items && s.items.length > 0);
      if (firstNonEmpty) {
        resolvedSeason = firstNonEmpty.season_number;
        episodes = firstNonEmpty.items;
      } else if (specials.length > 0) {
        resolvedSeason = 0;
        episodes = specials;
      }
    }
  }

  if (episodes.length === 0 && located) {
    episodes = [located];
    resolvedSeason = located.season_number;
  }

  if (episodes.length === 0 && detail) {
    const fallbackId = preferredItemId || detail.continue_state?.item_id || detail.default_item_id;
    if (fallbackId) {
      const synthetic: PlayableItemDto = {
        id: fallbackId,
        media_id: detail.id,
        kind: detail.kind === 'movie' ? 'feature' : 'episode',
        season_number: detail.continue_state?.season_number ?? (detail.kind === 'movie' ? 0 : 1),
        episode_number: detail.continue_state?.episode_number ?? 1,
        title: detail.kind === 'movie' ? detail.title : `第 ${detail.continue_state?.episode_number ?? 1} 集`,
        overview: null,
        location_tag: null,
        still_url: detail.backdrop_url ?? detail.poster_url ?? null,
        duration_ms: detail.runtime_minutes ? detail.runtime_minutes * 60_000 : null,
        position_ms: detail.continue_state?.position_ms ?? 0,
        completed: false,
        quark_cached: false,
      };
      episodes = [synthetic];
      resolvedSeason = synthetic.season_number;
    }
  }

  const targetId = preferredItemId || detail?.continue_state?.item_id || detail?.default_item_id || null;
  const initialEpisode =
    (located && (!preferredItemId || located.id === preferredItemId) ? located : null) ??
    (targetId ? episodes.find((ep) => ep.id === targetId) ?? null : null) ??
    episodes[0] ??
    null;

  return { resolvedSeason, episodes, initialEpisode };
}

/**
 * Computes the top-bar Quark status chip copy and visual state based on bound channels.
 */
export function computeCarQuarkBadge(accounts: CloudAccountSummary[]): CarQuarkBadgeState {
  const hasTv = accounts.some((a) => a.provider_type === 'quark_tv' && a.auth_status === 'active');
  const hasWeb = accounts.some((a) => a.provider_type === 'quark_web' && a.auth_status === 'active');

  if (hasTv && hasWeb) {
    return { tone: 'ready', label: '夸克已连接', hasTv: true, hasWeb: true };
  }
  if (hasTv || hasWeb) {
    return { tone: 'partial', label: '补全夸克授权', hasTv, hasWeb };
  }
  return { tone: 'pulse', label: '绑定夸克', hasTv: false, hasWeb: false };
}

/**
 * Deduplicates watch history entries per `media_id`, keeping strictly the entry with
 * the greatest `watched_at` timestamp (descending order by `watched_at`).
 */
export function dedupeWatchHistory<T extends Pick<WatchHistoryEntry, 'media_id' | 'watched_at'>>(
  entries: readonly T[],
): T[] {
  const latestByMedia = new Map<string, { entry: T; ts: number }>();
  for (const entry of entries) {
    if (!entry.media_id) continue;
    const ts = Date.parse(entry.watched_at || '') || 0;
    const prev = latestByMedia.get(entry.media_id);
    if (!prev || ts > prev.ts || (ts === prev.ts && entry.watched_at > prev.entry.watched_at)) {
      latestByMedia.set(entry.media_id, { entry, ts });
    }
  }
  return Array.from(latestByMedia.values())
    .sort((a, b) => b.ts - a.ts || b.entry.watched_at.localeCompare(a.entry.watched_at))
    .map((item) => item.entry);
}

export type CarSourceUiState =
  | { kind: 'searching'; message: string }
  | { kind: 'ready'; count: number }
  | { kind: 'incompatible'; filteredOutCount: number; message: string }
  | { kind: 'empty'; message: string };

/**
 * Deterministic source-discovery UI state machine:
 * Never returns `'empty'` or `'incompatible'` while `isSearching === true`.
 */
export function computeCarSourceUiState(input: {
  isSearching: boolean;
  playableCount: number;
  filteredOutCount: number;
}): CarSourceUiState {
  if (input.isSearching) {
    return { kind: 'searching', message: '正在搜索可用片源…' };
  }
  if (input.playableCount > 0) {
    return { kind: 'ready', count: input.playableCount };
  }
  if (input.filteredOutCount > 0) {
    return {
      kind: 'incompatible',
      filteredOutCount: input.filteredOutCount,
      message: `当前片源格式不兼容车机浏览器（已过滤 ${input.filteredOutCount} 条）`,
    };
  }
  return { kind: 'empty', message: '暂无可用车机片源' };
}

export interface CarViewportMetrics {
  topBarHeight: number;
  stageHeight: number;
  modalMaxHeight: number;
  drawerWidth: number;
  topBarMinContentWidth: number;
  posterColumns: number;
}

/**
 * Computes responsive layout bounds matching `car.css` breakpoints to verify zero-occlusion
 * geometry across car head-unit resolutions (1024×600, 1280×720, 1920×720, 1440×900, 1920×1080).
 */
export function computeCarViewportMetrics(width: number, height: number): CarViewportMetrics {
  const safeW = Math.max(320, Math.round(width));
  const safeH = Math.max(320, Math.round(height));
  const compactHeight = safeH <= 740;
  const compactWidth = safeW <= 1280;

  const topBarHeight = compactHeight || compactWidth ? 54 : 64;
  const stageHeight = Math.max(0, safeH - topBarHeight);
  const modalPad = compactHeight ? 24 : 32;
  const modalMaxHeight = Math.max(240, safeH - modalPad);
  const drawerWidth = Math.min(380, Math.round(safeW * 0.86));
  const posterMinWidth = compactHeight || compactWidth ? 148 : 182;
  const horizontalPad = compactWidth ? 32 : 48;
  const posterColumns = Math.max(2, Math.floor((safeW - horizontalPad + 14) / (posterMinWidth + 14)));
  const topBarMinContentWidth = compactWidth ? 720 : 820;

  return {
    topBarHeight,
    stageHeight,
    modalMaxHeight,
    drawerWidth,
    topBarMinContentWidth,
    posterColumns,
  };
}

export type ArrowDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

export interface SpatialGroupDescriptor {
  id: string;
  zone: 'rail' | 'status' | 'page';
  type: 'row' | 'grid';
  count: number;
  columns?: number;
  preferredEntryIndex?: number;
}

export interface SpatialMoveResult {
  groupId: string;
  index: number;
}

/**
 * Pure D-pad / steering-wheel spatial navigation state transition:
 * - Top nav/status bar: Left/Right moves across items; Down enters first page group.
 * - Optional left rail: Up/Down moves along rail; Right enters first page group.
 * - Page row/grid groups: Up/Down traverses grid rows or stacked groups; Up from first group returns to status bar.
 */
export function computeSpatialMove(
  groups: SpatialGroupDescriptor[],
  currentGroupId: string | null,
  currentIndex: number,
  direction: ArrowDirection,
): SpatialMoveResult | null {
  const nonEmpty = groups.filter((g) => g.count > 0);
  if (nonEmpty.length === 0) return null;

  const rail = nonEmpty.find((g) => g.zone === 'rail') ?? null;
  const status = nonEmpty.find((g) => g.zone === 'status') ?? null;
  const pages = nonEmpty.filter((g) => g.zone === 'page');

  const clampIdx = (g: SpatialGroupDescriptor, idx: number) =>
    Math.max(0, Math.min(g.count - 1, idx));
  const entryIndexOf = (g: SpatialGroupDescriptor) =>
    g.preferredEntryIndex !== undefined ? clampIdx(g, g.preferredEntryIndex) : 0;

  const current = currentGroupId ? nonEmpty.find((g) => g.id === currentGroupId) ?? null : null;
  if (!current) {
    const first = rail ?? pages[0] ?? status ?? nonEmpty[0];
    return { groupId: first.id, index: entryIndexOf(first) };
  }

  const idx = clampIdx(current, currentIndex);

  if (current.zone === 'rail') {
    if (direction === 'ArrowRight' && pages.length > 0) {
      return { groupId: pages[0].id, index: entryIndexOf(pages[0]) };
    }
    if (direction === 'ArrowUp') {
      if (idx === 0 && status) return { groupId: status.id, index: 0 };
      return { groupId: current.id, index: Math.max(0, idx - 1) };
    }
    if (direction === 'ArrowDown') {
      return { groupId: current.id, index: Math.min(current.count - 1, idx + 1) };
    }
    return { groupId: current.id, index: idx };
  }

  if (current.zone === 'status') {
    if (direction === 'ArrowRight') {
      return { groupId: current.id, index: Math.min(current.count - 1, idx + 1) };
    }
    if (direction === 'ArrowLeft') {
      return { groupId: current.id, index: Math.max(0, idx - 1) };
    }
    if (direction === 'ArrowDown') {
      if (pages.length > 0) return { groupId: pages[0].id, index: entryIndexOf(pages[0]) };
      if (rail) return { groupId: rail.id, index: entryIndexOf(rail) };
    }
    return { groupId: current.id, index: idx };
  }

  const pagePos = pages.findIndex((g) => g.id === current.id);
  const cols = current.type === 'grid' ? Math.max(1, current.columns ?? 1) : 1;

  if (direction === 'ArrowRight') {
    return { groupId: current.id, index: Math.min(current.count - 1, idx + 1) };
  }
  if (direction === 'ArrowLeft') {
    const atRowStart = current.type === 'grid' ? idx % cols === 0 : idx === 0;
    if (!atRowStart && idx > 0) return { groupId: current.id, index: idx - 1 };
    if (atRowStart && rail) return { groupId: rail.id, index: entryIndexOf(rail) };
    return { groupId: current.id, index: Math.max(0, idx - 1) };
  }
  if (direction === 'ArrowDown') {
    if (current.type === 'grid' && idx + cols < current.count) {
      return { groupId: current.id, index: idx + cols };
    }
    if (pagePos >= 0 && pagePos < pages.length - 1) {
      const nextGroup = pages[pagePos + 1];
      return { groupId: nextGroup.id, index: entryIndexOf(nextGroup) };
    }
    return { groupId: current.id, index: idx };
  }
  if (direction === 'ArrowUp') {
    if (current.type === 'grid' && idx - cols >= 0) {
      return { groupId: current.id, index: idx - cols };
    }
    if (pagePos > 0) {
      const prevGroup = pages[pagePos - 1];
      return { groupId: prevGroup.id, index: entryIndexOf(prevGroup) };
    }
    if (status) return { groupId: status.id, index: 0 };
  }
  return { groupId: current.id, index: idx };
}

/** Clamps a relative seek delta to `[0, duration]` safely even when duration is NaN/0. */
export function clampCarSeekTime(currentTimeSec: number, deltaSec: number, durationSec: number): number {
  const safeCur = Number.isFinite(currentTimeSec) && currentTimeSec > 0 ? currentTimeSec : 0;
  const target = Math.max(0, safeCur + deltaSec);
  return Number.isFinite(durationSec) && durationSec > 0 ? Math.min(durationSec, target) : target;
}

/** Formats a compact clock string (`HH:MM`) for the car top bar. */
export function formatCarClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Formats seconds into `MM:SS` or `H:MM:SS` for playback progress & resume badges. */
export function formatCarMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Builds a concise, glanceable label for a media source pill on car displays. */
export function formatCarSourcePill(source: MediaSourceDto, index: number): {
  title: string;
  meta: string;
} {
  const parts: string[] = [];
  if (source.quality_label) {
    parts.push(source.quality_label);
  } else if (source.resolution_height && source.resolution_height >= 2160) {
    parts.push('4K');
  } else if (source.resolution_height && source.resolution_height >= 1080) {
    parts.push('1080P');
  }

  if (source.file_size_bytes && source.file_size_bytes > 0) {
    const gb = source.file_size_bytes / (1024 * 1024 * 1024);
    parts.push(gb >= 1 ? `${gb.toFixed(1)}G` : `${Math.round(source.file_size_bytes / (1024 * 1024))}M`);
  }

  if (source.quark_sandbox_cached) {
    parts.push('已缓存');
  } else if (source.ad_stripped) {
    parts.push('去广告');
  }

  const clean = (source.clean_name || source.raw_source_name || '').trim();
  const title =
    source.source_tier === 'quark_premium'
      ? clean
        ? clean.slice(0, 20)
        : `夸克线路 ${index + 1}`
      : clean
        ? clean.slice(0, 18)
        : `标准线路 ${index + 1}`;

  return { title, meta: parts.join(' · ') };
}

export function measureGridColumns(elements: HTMLElement[]): number {
  if (elements.length < 2) return 1;
  const firstTop = elements[0].getBoundingClientRect().top;
  let cols = 1;
  for (let i = 1; i < elements.length; i += 1) {
    if (Math.abs(elements[i].getBoundingClientRect().top - firstTop) > 8) break;
    cols += 1;
  }
  return Math.max(1, cols);
}

/** Collects live DOM focus groups within a car root (or active overlay) and moves focus once. */
export function runCarDomArrowNavigation(root: HTMLElement, direction: ArrowDirection): boolean {
  const isVisibleFocusable = (el: HTMLElement) =>
    el.offsetParent !== null &&
    !(el as HTMLButtonElement).disabled &&
    el.getAttribute('aria-hidden') !== 'true';

  const getGroupItems = (container: HTMLElement): HTMLElement[] =>
    Array.from(
      container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), [data-car-focusable="true"]',
      ),
    ).filter(isVisibleFocusable);

  const overlays = root.querySelectorAll<HTMLElement>('[data-car-overlay="true"]');
  const scope = overlays.length > 0 ? overlays[overlays.length - 1] : root;
  const containers = Array.from(scope.querySelectorAll<HTMLElement>('[data-car-group]')).filter(
    (c) => c.offsetParent !== null,
  );

  const descriptors: SpatialGroupDescriptor[] = [];
  const itemMap = new Map<string, HTMLElement[]>();

  for (const c of containers) {
    const id = c.dataset.carGroup || '';
    if (!id) continue;
    const items = getGroupItems(c);
    if (items.length === 0) continue;
    const zone =
      c.dataset.carZone === 'rail'
        ? 'rail'
        : c.dataset.carZone === 'status'
          ? 'status'
          : 'page';
    const type = c.dataset.carGroupType === 'grid' ? 'grid' : 'row';
    const preferredEl = c.querySelector<HTMLElement>('[data-car-active="true"]');
    const preferredEntryIndex = preferredEl ? Math.max(0, items.indexOf(preferredEl)) : undefined;

    descriptors.push({
      id,
      zone,
      type,
      count: items.length,
      columns: type === 'grid' ? measureGridColumns(items) : 1,
      preferredEntryIndex,
    });
    itemMap.set(id, items);
  }

  if (descriptors.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  let currentGroupId: string | null = null;
  let currentIndex = 0;

  if (active) {
    for (const [id, items] of itemMap.entries()) {
      const found = items.indexOf(active);
      if (found >= 0) {
        currentGroupId = id;
        currentIndex = found;
        break;
      }
    }
  }

  const next = computeSpatialMove(descriptors, currentGroupId, currentIndex, direction);
  if (!next) return false;

  const target = itemMap.get(next.groupId)?.[next.index];
  if (!target) return false;

  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

export interface CarDiagnosticReport {
  viewport: string;
  dpr: number;
  aspectRatio: string;
  fullscreenSupported: boolean;
  wakeLockSupported: boolean;
  mediaSessionSupported: boolean;
  nativeHls: boolean;
  mseSupported: boolean;
  h264Supported: boolean;
  hevcSupported: boolean;
  av1Supported: boolean;
  networkLabel: string;
  userAgent: string;
}

export function collectCarDiagnostics(): CarDiagnosticReport {
  const w = typeof window !== 'undefined' ? window.innerWidth : 0;
  const h = typeof window !== 'undefined' ? window.innerHeight : 0;
  const dpr = typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(2)) : 1;
  const probe = typeof document !== 'undefined' ? document.createElement('video') : null;
  const canPlay = (mime: string) => Boolean(probe && probe.canPlayType(mime));

  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          connection?: { effectiveType?: string; downlink?: number; rtt?: number };
          wakeLock?: unknown;
        })
      : undefined;
  const conn = nav?.connection;
  let networkLabel = typeof navigator !== 'undefined' && navigator.onLine ? '在线' : '离线';
  if (conn?.effectiveType) {
    const parts = [conn.effectiveType.toUpperCase()];
    if (typeof conn.downlink === 'number' && conn.downlink > 0) parts.push(`${conn.downlink} Mbps`);
    if (typeof conn.rtt === 'number' && conn.rtt > 0) parts.push(`${conn.rtt}ms`);
    networkLabel = parts.join(' · ');
  }

  const docEl =
    typeof document !== 'undefined'
      ? (document.documentElement as HTMLElement & { webkitRequestFullscreen?: unknown })
      : null;

  return {
    viewport: `${w} × ${h}`,
    dpr,
    aspectRatio: h > 0 ? `${(w / h).toFixed(2)} : 1` : '—',
    fullscreenSupported: Boolean(docEl?.requestFullscreen || docEl?.webkitRequestFullscreen),
    wakeLockSupported: Boolean(nav?.wakeLock),
    mediaSessionSupported: Boolean(nav && 'mediaSession' in nav),
    nativeHls: canPlay('application/vnd.apple.mpegurl'),
    mseSupported: typeof window !== 'undefined' && 'MediaSource' in window,
    h264Supported: canPlay('video/mp4; codecs="avc1.42E01E"'),
    hevcSupported:
      canPlay('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
      canPlay('video/mp4; codecs="hev1.1.6.L93.B0"'),
    av1Supported: canPlay('video/mp4; codecs="av01.0.04M.08"'),
    networkLabel,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  };
}
