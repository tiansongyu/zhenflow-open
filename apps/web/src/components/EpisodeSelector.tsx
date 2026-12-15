import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronLeft,
  ChevronRight,
  Grid3X3,
  LayoutGrid,
  Loader2,
  MapPin,
  Play,
  Search,
  X,
  Zap,
} from 'lucide-react';
import type { MediaItemsPagination, PlayableItemDto, SeasonGroup } from '../types/api';
import {
  DEFAULT_EPISODE_PAGE_SIZE,
  buildEpisodeRanges,
  buildServerPageRangeTabs,
  filterEpisodes,
  findRangeIndexForItem,
  formatEpisodeChipLabel,
  orderEpisodes,
  type EpisodeSortOrder,
} from '../lib/episodes';
import { formatDurationMs } from '../lib/format';

interface EpisodeSelectorProps {
  seasons: SeasonGroup[];
  specials: PlayableItemDto[];
  selectedSeasonNum: number | null;
  onSelectSeason: (seasonNum: number) => void;
  activeItemId?: string | null;
  lastWatchedItemId?: string | null;
  backdropUrl?: string | null;
  contentCategory?: string;
  loading?: boolean;
  pageFetching?: boolean;
  /** Server-side 50-episode pagination metadata when backed by paginated storage */
  pagination?: MediaItemsPagination | null;
  onPageChange?: (page: number) => void;
  sortOrder?: EpisodeSortOrder;
  onSortOrderChange?: (order: EpisodeSortOrder) => void;
  searchQuery?: string;
  onSearchQueryChange?: (q: string) => void;
  /** 'full' for MediaDetailPage, 'inline' for below WatchPage player, 'drawer' for in-player overlay */
  variant?: 'full' | 'inline' | 'drawer';
  onPlayEpisode: (ep: PlayableItemDto) => void;
  onFocusEpisode?: (ep: PlayableItemDto) => void;
}

export function EpisodeSelector({
  seasons,
  specials,
  selectedSeasonNum,
  onSelectSeason,
  activeItemId,
  lastWatchedItemId,
  backdropUrl,
  contentCategory,
  loading = false,
  pageFetching = false,
  pagination = null,
  onPageChange,
  sortOrder: controlledSortOrder,
  onSortOrderChange,
  searchQuery: controlledSearchQuery,
  onSearchQueryChange,
  variant = 'full',
  onPlayEpisode,
  onFocusEpisode,
}: EpisodeSelectorProps) {
  const isDoc = contentCategory === 'documentary';
  const isDrawer = variant === 'drawer';
  const isFull = variant === 'full';
  const isServerPaged = Boolean(pagination && onPageChange);

  const [internalSortOrder, setInternalSortOrder] = useState<EpisodeSortOrder>('asc');
  const [internalSearchQuery, setInternalSearchQuery] = useState('');
  const [rangeIdx, setRangeIdx] = useState(0);
  const [viewMode, setViewMode] = useState<'grid' | 'stills'>(isDoc && isFull ? 'stills' : 'grid');
  const activePageBtnRef = useRef<HTMLButtonElement | null>(null);

  const sortOrder = controlledSortOrder ?? internalSortOrder;
  const searchQuery = controlledSearchQuery ?? internalSearchQuery;

  const setSortOrder = (next: EpisodeSortOrder) => {
    if (onSortOrderChange) onSortOrderChange(next);
    else setInternalSortOrder(next);
  };

  const setSearchQuery = (next: string) => {
    if (onSearchQueryChange) onSearchQueryChange(next);
    else setInternalSearchQuery(next);
  };

  const mainSeasons = useMemo(
    () =>
      [...seasons]
        .filter((s) => s.season_number >= 1)
        .sort((a, b) => a.season_number - b.season_number),
    [seasons],
  );

  const activeSeasonMeta = useMemo(
    () => mainSeasons.find((s) => s.season_number === selectedSeasonNum) ?? null,
    [mainSeasons, selectedSeasonNum],
  );

  const specialsCount = pagination?.specials_count ?? specials.length;

  const activeItems = useMemo(() => {
    if (selectedSeasonNum === 0) return specials;
    return activeSeasonMeta?.items ?? [];
  }, [activeSeasonMeta, specials, selectedSeasonNum]);

  const orderedItems = useMemo(
    () => (isServerPaged ? activeItems : orderEpisodes(activeItems, sortOrder)),
    [activeItems, isServerPaged, sortOrder],
  );

  const filteredItems = useMemo(
    () => (isServerPaged ? orderedItems : filterEpisodes(orderedItems, searchQuery)),
    [isServerPaged, orderedItems, searchQuery],
  );

  const chunkSize = DEFAULT_EPISODE_PAGE_SIZE;
  const clientRangeBuckets = useMemo(
    () => (isServerPaged ? [] : buildEpisodeRanges(orderedItems, chunkSize)),
    [isServerPaged, orderedItems, chunkSize],
  );

  const serverPageTabs = useMemo(() => {
    if (!pagination) return [];
    return buildServerPageRangeTabs(
      pagination.total_items,
      pagination.page_size,
      pagination.order,
    );
  }, [pagination]);

  const highlightedId = activeItemId ?? lastWatchedItemId ?? null;

  useEffect(() => {
    if (isServerPaged) return;
    setRangeIdx(findRangeIndexForItem(clientRangeBuckets, highlightedId));
  }, [isServerPaged, selectedSeasonNum, sortOrder, clientRangeBuckets.length, highlightedId]);

  useEffect(() => {
    const btn = activePageBtnRef.current;
    const container = btn?.parentElement;
    if (!btn || !container) return;
    // Scroll only the horizontal tab strip — never yank vertical page scroll with scrollIntoView.
    const targetLeft = btn.offsetLeft - (container.clientWidth - btn.clientWidth) / 2;
    container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }, [pagination?.page, rangeIdx]);

  const isSearching = searchQuery.trim().length > 0;
  const clampedRangeIdx = Math.min(rangeIdx, Math.max(0, clientRangeBuckets.length - 1));
  const visibleItems = useMemo(() => {
    if (isServerPaged) return activeItems;
    if (isSearching) return filteredItems;
    if (clientRangeBuckets.length <= 1) return orderedItems;
    return clientRangeBuckets[clampedRangeIdx]?.items ?? orderedItems;
  }, [
    isServerPaged,
    activeItems,
    isSearching,
    filteredItems,
    clientRangeBuckets,
    clampedRangeIdx,
    orderedItems,
  ]);

  const totalSeasonCount = isServerPaged
    ? selectedSeasonNum === 0
      ? specialsCount
      : activeSeasonMeta?.episode_count ?? pagination?.total_items ?? activeItems.length
    : activeItems.length;

  const currentRangeText = useMemo(() => {
    if (isServerPaged && pagination) {
      if (isSearching) {
        return `匹配 ${pagination.total_items} 集`;
      }
      const activeTab = serverPageTabs[pagination.page - 1];
      if (pagination.total_pages > 1 && activeTab) {
        return `第 ${activeTab.label} 集 · 第 ${pagination.page}/${pagination.total_pages} 页（每页 ${pagination.page_size} 集）`;
      }
      return `共 ${pagination.total_items} 集`;
    }
    if (!isSearching && clientRangeBuckets.length > 1 && clientRangeBuckets[clampedRangeIdx]) {
      return `第 ${clientRangeBuckets[clampedRangeIdx].label} 集 / 共 ${totalSeasonCount} 集`;
    }
    return `共 ${totalSeasonCount} 集`;
  }, [
    isServerPaged,
    pagination,
    isSearching,
    serverPageTabs,
    clientRangeBuckets,
    clampedRangeIdx,
    totalSeasonCount,
  ]);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (visibleItems.length > 0) {
      onPlayEpisode(visibleItems[0]);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="h-7 w-40 animate-pulse rounded-lg bg-white/8" />
        <div
          className={`grid gap-2 ${
            isDrawer
              ? 'grid-cols-4 sm:grid-cols-5'
              : 'grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 xl:grid-cols-12'
          }`}
        >
          {Array.from({ length: isDrawer ? 15 : 24 }).map((_, i) => (
            <div key={i} className="h-11 animate-pulse rounded-lg bg-white/6" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={isDrawer ? 'space-y-3' : 'space-y-4'}>
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/8 pb-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-baseline gap-2">
            <h2 className={`${isDrawer ? 'text-sm' : 'text-lg'} font-extrabold tracking-tight text-white`}>
              选集
            </h2>
            <span className="tabular-nums text-xs font-semibold text-slate-400">
              {totalSeasonCount}集
            </span>
          </div>

          {/* Season Switcher */}
          {(mainSeasons.length > 1 || specialsCount > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {mainSeasons.map((season) => {
                const on = selectedSeasonNum === season.season_number;
                return (
                  <button
                    key={season.season_number}
                    type="button"
                    onClick={() => onSelectSeason(season.season_number)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                      on
                        ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                        : 'border-white/10 bg-white/5 text-slate-300 hover:border-white/25 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {season.title || `第 ${season.season_number} 季`}
                    <span className="tabular-nums ml-1 text-[10px] opacity-70">
                      {season.episode_count || season.items.length}
                    </span>
                  </button>
                );
              })}
              {specialsCount > 0 && (
                <button
                  type="button"
                  onClick={() => onSelectSeason(0)}
                  className={`rounded-lg border border-dashed px-2.5 py-1 text-xs font-bold transition ${
                    selectedSeasonNum === 0
                      ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                      : 'border-white/20 bg-white/4 text-slate-400 hover:border-white/35 hover:text-slate-200'
                  }`}
                >
                  特别篇
                  <span className="tabular-nums ml-1 text-[10px] opacity-70">{specialsCount}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right Controls: Quick Jump, Asc/Desc Sort, View Toggle, Total Count */}
        <div className="flex flex-wrap items-center gap-2">
          {totalSeasonCount > 12 && (
            <form onSubmit={handleJumpSubmit} className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isDrawer ? '跳集…' : '输入集数/日期跳集'}
                aria-label="筛选或跳转到指定集数"
                className={`${
                  isDrawer ? 'w-24' : 'w-36 sm:w-44'
                } rounded-lg border border-white/12 bg-white/5 py-1.5 pl-8 pr-7 text-xs text-white placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="清除筛选"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </form>
          )}

          {totalSeasonCount > 1 && (
            <button
              type="button"
              onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2.5 py-1.5 text-xs font-bold text-slate-200 transition hover:border-white/25 hover:bg-white/10"
              title={sortOrder === 'asc' ? '当前正序，点击切换倒序' : '当前倒序，点击切换正序'}
            >
              {sortOrder === 'asc' ? (
                <>
                  <ArrowUpNarrowWide className="h-3.5 w-3.5 text-amber-300" />
                  正序
                </>
              ) : (
                <>
                  <ArrowDownWideNarrow className="h-3.5 w-3.5 text-amber-300" />
                  倒序
                </>
              )}
            </button>
          )}

          {isFull && activeItems.length > 0 && (
            <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#12141a] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                  viewMode === 'grid'
                    ? 'bg-white text-[#08090C]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Grid3X3 className="h-3 w-3" />
                选集
              </button>
              <button
                type="button"
                onClick={() => setViewMode('stills')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                  viewMode === 'stills'
                    ? 'bg-white text-[#08090C]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
                {isDoc ? '章节' : '剧照'}
              </button>
            </div>
          )}

          {!isDrawer && (
            <span className="tabular-nums hidden items-center gap-1.5 text-xs font-medium text-slate-400 sm:inline-flex">
              {pageFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />}
              {currentRangeText}
            </span>
          )}
        </div>
      </div>

      {/* 50-Episode Paginated Range Navigator */}
      {isServerPaged && pagination && pagination.total_pages > 1 ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!pagination.has_prev || pageFetching}
              onClick={() => onPageChange?.(pagination.page - 1)}
              aria-label="上一页"
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/12 bg-white/5 px-2 py-1 text-xs font-bold text-slate-200 transition hover:border-white/25 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {!isDrawer && <span>上一页</span>}
            </button>
            <button
              type="button"
              disabled={!pagination.has_next || pageFetching}
              onClick={() => onPageChange?.(pagination.page + 1)}
              aria-label="下一页"
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/12 bg-white/5 px-2 py-1 text-xs font-bold text-slate-200 transition hover:border-white/25 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
            >
              {!isDrawer && <span>下一页</span>}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {serverPageTabs.length > 6 && (
            <select
              value={pagination.page}
              onChange={(e) => onPageChange?.(Number(e.target.value))}
              aria-label="快速选择集数分页"
              className="tabular-nums rounded-lg border border-amber-400/40 bg-[#141720] px-2.5 py-1 text-xs font-bold text-amber-200 focus:border-amber-400 focus:outline-none"
            >
              {serverPageTabs.map((tab) => (
                <option key={tab.page} value={tab.page}>
                  第 {tab.page} 页（{tab.label} 集）
                </option>
              ))}
            </select>
          )}

          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]">
            {serverPageTabs.map((tab) => {
              const on = pagination.page === tab.page;
              return (
                <button
                  key={tab.page}
                  ref={on ? activePageBtnRef : null}
                  type="button"
                  onClick={() => onPageChange?.(tab.page)}
                  className={`tabular-nums flex-shrink-0 rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                    on
                      ? 'border-amber-400/75 bg-amber-400/15 text-amber-200'
                      : 'border-white/10 bg-white/5 text-slate-300 hover:border-white/25 hover:bg-white/10'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : !isServerPaged && !isSearching && clientRangeBuckets.length > 1 ? (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {clientRangeBuckets.map((bucket) => {
            const on = clampedRangeIdx === bucket.index;
            return (
              <button
                key={bucket.index}
                ref={on ? activePageBtnRef : null}
                type="button"
                onClick={() => setRangeIdx(bucket.index)}
                className={`tabular-nums flex-shrink-0 rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                  on
                    ? 'border-amber-400/75 bg-amber-400/15 text-amber-200'
                    : 'border-white/10 bg-white/5 text-slate-300 hover:border-white/25 hover:bg-white/10'
                }`}
              >
                {bucket.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Episode Content */}
      {totalSeasonCount === 0 && !isSearching ? (
        <div className="rounded-xl border border-white/8 bg-[#12141a] p-8 text-center text-xs text-slate-400">
          当前季暂无可播放剧集
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="rounded-xl border border-white/8 bg-[#12141a] p-6 text-center text-xs text-slate-400">
          {pageFetching ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
              正在加载分页剧集…
            </span>
          ) : (
            <>
              未找到匹配「{searchQuery}」的集数，
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="ml-1 font-bold text-amber-300 hover:underline"
              >
                显示全部
              </button>
            </>
          )}
        </div>
      ) : viewMode === 'stills' && isFull ? (
        <div
          className={`transition-opacity ${pageFetching ? 'opacity-60' : 'opacity-100'} ${
            isDoc
              ? 'grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3'
              : 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4'
          }`}
        >
          {visibleItems.map((ep) => {
            const isCurrent = activeItemId === ep.id;
            const pct =
              ep.duration_ms && ep.duration_ms > 0
                ? Math.min(100, Math.round((ep.position_ms / ep.duration_ms) * 100))
                : 0;
            const thumb = ep.still_url || backdropUrl;
            const missingStill = !isDoc && !ep.still_url;
            const epCode = `E${String(ep.episode_number).padStart(2, '0')}`;
            return (
              <div
                key={ep.id}
                onClick={() => {
                  onFocusEpisode?.(ep);
                  onPlayEpisode(ep);
                }}
                className={`zf-card-hover group cursor-pointer overflow-hidden rounded-2xl border bg-[#141720]/90 transition ${
                  isCurrent
                    ? 'border-amber-400 ring-2 ring-amber-400/35'
                    : 'border-white/10 hover:border-white/25'
                }`}
              >
                <div className="relative aspect-video w-full overflow-hidden bg-[#0D1017]">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={ep.title || `第 ${ep.episode_number} 集`}
                      className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 ${
                        missingStill ? 'opacity-45 brightness-75' : ''
                      }`}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1b2234] to-[#0d1018] text-3xl font-black text-white/10">
                      EP {ep.episode_number}
                    </div>
                  )}
                  {missingStill && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-4xl font-black tracking-tighter text-white/20">
                      {epCode}
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#08090C]/90 via-transparent to-black/30" />
                  <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                    <span className="tabular-nums rounded-md bg-black/80 px-2 py-0.5 text-[11px] font-extrabold text-white">
                      {isDoc ? `第 ${ep.episode_number} 篇` : epCode}
                    </span>
                    {ep.quark_cached && (
                      <span className="inline-flex items-center gap-0.5 rounded-md border border-emerald-400/40 bg-emerald-950/90 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                        <Zap className="h-2.5 w-2.5 fill-emerald-300" />
                        沙盒就绪
                      </span>
                    )}
                  </div>
                  {isDoc && ep.location_tag && (
                    <div className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 backdrop-blur">
                      <MapPin className="h-3 w-3 text-emerald-400" />
                      {ep.location_tag}
                    </div>
                  )}
                  {ep.duration_ms && (
                    <span className="tabular-nums absolute bottom-2.5 right-2.5 rounded bg-black/80 px-1.5 py-0.5 text-[10.5px] font-bold text-slate-200">
                      {formatDurationMs(ep.duration_ms)}
                    </span>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#08090C] shadow-lg">
                      <Play className="ml-0.5 h-4 w-4 fill-[#08090C]" />
                    </span>
                  </div>
                  {pct > 0 && (
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                      <div
                        className="h-full bg-gradient-to-r from-amber-400 to-emerald-400"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className={isDoc ? 'p-4' : 'p-3.5'}>
                  <div className="flex items-start justify-between gap-2">
                    <h3
                      className={
                        isDoc
                          ? 'text-base font-bold text-white'
                          : 'truncate text-sm font-bold text-white'
                      }
                    >
                      {isDoc
                        ? ep.title || `第 ${ep.episode_number} 篇`
                        : `${ep.episode_number}. ${ep.title || `第 ${ep.episode_number} 集`}`}
                    </h3>
                    {ep.completed && (
                      <span className="flex-shrink-0 text-[10px] font-bold text-emerald-400">
                        已看完
                      </span>
                    )}
                  </div>
                  <p
                    className={`mt-1.5 text-xs leading-relaxed ${
                      ep.overview
                        ? isDoc
                          ? 'line-clamp-3 text-slate-300'
                          : 'line-clamp-2 text-slate-400'
                        : 'text-slate-500'
                    }`}
                  >
                    {ep.overview || '点击立即播放'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Dense Matrix Grid (50 episodes per page) */
        <div
          className={`grid gap-2 transition-opacity ${pageFetching ? 'opacity-60' : 'opacity-100'} ${
            isDrawer
              ? 'grid-cols-4 sm:grid-cols-5'
              : 'grid-cols-3 xs:grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 xl:grid-cols-12'
          }`}
        >
          {visibleItems.map((ep) => {
            const isCurrent = activeItemId === ep.id;
            const isLastWatched = lastWatchedItemId === ep.id && !isCurrent;
            const chip = formatEpisodeChipLabel(ep, contentCategory);
            const pct =
              ep.duration_ms && ep.duration_ms > 0
                ? Math.min(100, Math.round((ep.position_ms / ep.duration_ms) * 100))
                : ep.position_ms > 0
                  ? 15
                  : 0;
            const statusHint = ep.completed
              ? ' · 已看完'
              : ep.position_ms > 0
                ? ` · 上次看到 ${formatDurationMs(ep.position_ms)}`
                : '';

            return (
              <button
                key={ep.id}
                type="button"
                title={`${chip.tooltip}${statusHint}`}
                onClick={() => {
                  onFocusEpisode?.(ep);
                  onPlayEpisode(ep);
                }}
                className={`group relative flex min-h-[44px] flex-col items-center justify-center overflow-hidden rounded-lg border px-2 py-2 text-center transition active:scale-[0.98] ${
                  isCurrent
                    ? 'border-amber-400/90 bg-amber-400/15 text-amber-200 shadow-[0_0_16px_rgba(251,191,36,0.16)]'
                    : isLastWatched
                      ? 'border-sky-400/55 bg-sky-500/10 text-sky-100 hover:border-amber-400/65 hover:bg-white/10'
                      : ep.completed
                        ? 'border-emerald-400/25 bg-[#121a18] text-emerald-200/85 hover:border-amber-400/55 hover:text-white'
                        : 'border-white/10 bg-[#15171d] text-slate-200 hover:border-amber-400/55 hover:bg-[#1d2028] hover:text-white'
                }`}
              >
                <span
                  className={`tabular-nums line-clamp-2 w-full leading-tight font-semibold ${
                    chip.isNamed ? 'text-[11.5px]' : 'text-xs sm:text-[13px]'
                  }`}
                >
                  {chip.primary}
                </span>

                {/* Subtle status corner badges */}
                {isCurrent && (
                  <span
                    className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-400"
                    aria-hidden="true"
                  />
                )}
                {!isCurrent && isLastWatched && (
                  <span className="absolute right-1 top-0.5 rounded bg-sky-500/30 px-1 text-[8px] font-bold text-sky-200">
                    上次
                  </span>
                )}
                {!isCurrent && !isLastWatched && ep.completed && (
                  <Check
                    className="absolute right-1 top-1 h-2.5 w-2.5 text-emerald-400/80"
                    aria-hidden="true"
                  />
                )}
                {ep.quark_cached && (
                  <Zap
                    className="absolute left-1 top-1 h-2.5 w-2.5 fill-emerald-400/80 text-emerald-400/80"
                    aria-hidden="true"
                  />
                )}

                {/* Bottom watch progress bar */}
                {pct > 0 && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-white/10">
                    <div
                      className={`h-full ${isCurrent ? 'bg-amber-400' : 'bg-emerald-400/80'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
