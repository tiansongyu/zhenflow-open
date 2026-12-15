import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info, Play, Star, Zap } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../lib/api';
import { removeGuestWatchlistState, updateGuestState, upsertGuestWatchlistState } from '../lib/guestStore';
import type { ContinueWatchingItem, MediaCard as MediaCardType, WatchlistStatus } from '../types/api';
import {
  buildImageCandidates,
  formatDateTime,
  formatDurationMs,
  formatEpisodeTag,
  getAvatarGradient,
  getBestRating,
  getCategoryLabel,
  getWatchlistLabel,
} from '../lib/format';

export function ResilientImage({
  candidates,
  alt,
  className,
  loading = 'lazy',
  fallback,
}: {
  candidates: string[];
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fallback: ReactNode;
}) {
  const key = candidates.join('|');
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [key]);

  const src = candidates[idx];
  if (!src) return <>{fallback}</>;

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setIdx((cur) => cur + 1)}
      className={className}
    />
  );
}

function PosterPlaceholder({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: string;
}) {
  const grad = getAvatarGradient(title || 'ZhenFlow');
  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-[#121622] p-4 text-center">
      <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${grad} opacity-20`} />
      <span className="relative text-2xl font-black tracking-tight text-white/35">
        {title.slice(0, 2)}
      </span>
      <span className="relative mt-2 line-clamp-2 text-xs font-semibold text-slate-300">
        {title}
      </span>
      {subtitle && (
        <span className="relative mt-1 text-[10px] text-slate-400">{subtitle}</span>
      )}
    </div>
  );
}

export function PosterMediaCard({
  item,
  compact = false,
  showQuickFav = true,
  variant = 'default',
  onFavoriteRemoved,
}: {
  item: MediaCardType;
  compact?: boolean;
  showQuickFav?: boolean;
  variant?: 'default' | 'cinema';
  onFavoriteRemoved?: (mediaId: string) => void;
}) {
  const queryClient = useQueryClient();
  const { user, guestState, preferences } = useAuth();
  const hoverPrefetchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current !== null) {
        window.clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);

  const scheduleDetailPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) return;
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      void queryClient.prefetchQuery({
        queryKey: ['media', item.id, preferences.preferred_locale, 'bundle'],
        queryFn: () => api.getMediaDetail(item.id, preferences.preferred_locale, { bundle: true }),
        staleTime: 60_000,
      });
    }, 120);
  };

  const cancelDetailPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  };
  const effectivePropStatus: WatchlistStatus | null = user
    ? (item.watchlist_status ?? null)
    : (guestState.watchlist[item.id]?.list_status ?? null);
  const [localStatus, setLocalStatus] = useState<WatchlistStatus | null>(effectivePropStatus);

  useEffect(() => {
    setLocalStatus(effectivePropStatus);
  }, [effectivePropStatus]);

  const favMutation = useMutation({
    mutationFn: async (currentlySaved: boolean) => {
      if (!user) {
        if (currentlySaved) {
          updateGuestState((prev) => removeGuestWatchlistState(prev, item.id));
          return null;
        }
        updateGuestState((prev) => upsertGuestWatchlistState(prev, item, 'want_to_watch'));
        return 'want_to_watch' as WatchlistStatus;
      }
      if (currentlySaved) {
        await api.removeWatchlist(item.id);
        return null;
      }
      await api.upsertWatchlist(item.id, 'want_to_watch');
      return 'want_to_watch' as WatchlistStatus;
    },
    onMutate: (currentlySaved) => {
      const prev = localStatus;
      setLocalStatus(currentlySaved ? null : 'want_to_watch');
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx) setLocalStatus(ctx.prev);
    },
    onSuccess: (nextStatus) => {
      if (nextStatus === null && onFavoriteRemoved) {
        onFavoriteRemoved(item.id);
      }
      void queryClient.invalidateQueries({ queryKey: ['watchlist'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-infinite'] });
    },
  });

  const handleFavClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (favMutation.isPending) return;
    favMutation.mutate(Boolean(localStatus));
  };

  const rating = getBestRating(item);
  const hasQuark = item.quark_source_count > 0;
  const hasStandard = item.standard_source_count > 0;
  const isFaved = Boolean(localStatus);
  const posterCandidates = useMemo(
    () => buildImageCandidates(item.poster_url, item.backdrop_url, 360),
    [item.poster_url, item.backdrop_url],
  );
  const fallbackSub = [item.release_year, getCategoryLabel(item.kind, item.content_category)]
    .filter(Boolean)
    .join(' · ');

  const isCinema = variant === 'cinema';

  return (
    <Link
      to={`/media/${item.id}`}
      state={{ preview: item }}
      onMouseEnter={scheduleDetailPrefetch}
      onMouseLeave={cancelDetailPrefetch}
      onFocus={scheduleDetailPrefetch}
      onBlur={cancelDetailPrefetch}
      className={`group block flex-shrink-0 ${compact ? 'w-[152px] snap-start sm:w-[168px]' : 'w-full'}`}
    >
      <div
        className={`zf-card-hover relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#141720] ${
          isCinema ? 'ring-1 ring-white/[0.08]' : 'border border-white/10'
        }`}
      >
        <ResilientImage
          candidates={posterCandidates}
          alt={item.title}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          fallback={<PosterPlaceholder title={item.title} subtitle={fallbackSub} />}
        />

        {/* Scrim */}
        {isCinema ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
        ) : (
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#08090C]/95 via-transparent to-[#08090C]/45" />
        )}

        {/* Top Row: Category Badge (default only) + Quick Favorite Star (Right) */}
        <div
          className={`absolute inset-x-2 top-2 flex items-center gap-1 ${
            isCinema ? 'justify-end' : 'justify-between'
          }`}
        >
          {!isCinema && (
            <span className="rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 backdrop-blur-md">
              {getCategoryLabel(item.kind, item.content_category)}
            </span>
          )}

          {showQuickFav && (
            <button
              type="button"
              onClick={handleFavClick}
              title={isFaved ? `已在片单（${getWatchlistLabel(localStatus)}）· 点击移出` : '加入片单'}
              aria-label={isFaved ? '移出片单' : '加入片单'}
              className={`flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-md transition-all duration-150 ${
                isFaved
                  ? 'border-amber-300/60 bg-amber-400/25 text-amber-300 shadow-md shadow-amber-500/20 hover:bg-amber-400/35'
                  : 'border-white/15 bg-black/55 text-white/75 opacity-80 hover:border-amber-300/60 hover:bg-black/80 hover:text-amber-200 sm:opacity-0 sm:group-hover:opacity-100'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${isFaved ? 'fill-amber-300 text-amber-300' : ''}`} />
            </button>
          )}
        </div>

        {/* Bottom Row: Availability Badge (default only) + Score (Right) */}
        <div
          className={`absolute inset-x-2 bottom-2 flex items-center gap-1.5 ${
            isCinema ? 'justify-end' : 'justify-between'
          }`}
        >
          {!isCinema &&
            (hasQuark ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-950/85 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 backdrop-blur-md">
                <Zap className="h-2.5 w-2.5 fill-emerald-300 text-emerald-300" />
                极速
              </span>
            ) : hasStandard ? (
              <span />
            ) : (
              <span />
            ))}

          {rating && (
            <span
              className={`tabular-nums inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold backdrop-blur-md ${
                isCinema
                  ? 'bg-black/55 text-white/90 ring-1 ring-white/10'
                  : 'bg-black/75 font-bold text-amber-300'
              }`}
            >
              {!isCinema && <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />}
              {rating.score}
            </span>
          )}
        </div>
      </div>

      <div className="mt-2.5 px-0.5">
        <h3 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[#F5F5F7]/92 transition-colors group-hover:text-white">
          {item.title}
        </h3>
        <div className="tabular-nums mt-0.5 flex items-center gap-1.5 text-xs text-slate-400">
          {item.release_year && <span>{item.release_year}</span>}
          {item.kind === 'series' && item.main_episode_count > 1 && (
            <>
              <span>·</span>
              <span>
                {item.main_episode_count} {item.content_category === 'variety' ? '期' : '集'}
              </span>
            </>
          )}
          {item.genres.length > 0 && (
            <>
              <span>·</span>
              <span className="truncate">{item.genres[0]}</span>
            </>
          )}
        </div>
      </div>
    </Link>
  );
}

export function LandscapeMediaCard({ item }: { item: MediaCardType }) {
  const rating = getBestRating(item);
  const hasQuark = item.quark_source_count > 0;
  const imgCandidates = useMemo(
    () => buildImageCandidates(item.backdrop_url, item.poster_url, 560),
    [item.backdrop_url, item.poster_url],
  );

  return (
    <Link
      to={`/media/${item.id}`}
      state={{ preview: item }}
      className="group block w-[270px] flex-shrink-0 snap-start sm:w-[300px]"
    >
      <div className="zf-card-hover relative aspect-video w-full overflow-hidden rounded-xl border border-white/10 bg-[#141720]">
        <ResilientImage
          candidates={imgCandidates}
          alt={item.title}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          fallback={<PosterPlaceholder title={item.title} subtitle={item.release_year ? String(item.release_year) : undefined} />}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#08090C]/95 via-[#08090C]/20 to-transparent" />

        <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
          {hasQuark && (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-950/85 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 backdrop-blur-md">
              <Zap className="h-2.5 w-2.5 fill-emerald-300" />
              极速
            </span>
          )}
          {rating && (
            <span className="tabular-nums inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-bold text-amber-300 backdrop-blur-md">
              ★ {rating.score}
            </span>
          )}
        </div>

        <div className="absolute inset-x-3 bottom-2.5">
          <h3 className="truncate text-sm font-bold text-white">{item.title}</h3>
          <div className="tabular-nums mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-300">
            <span>{getCategoryLabel(item.kind, item.content_category)}</span>
            {item.release_year && (
              <>
                <span>·</span>
                <span>{item.release_year}</span>
              </>
            )}
            {item.platforms.length > 0 && (
              <>
                <span>·</span>
                <span className="truncate text-[#6E8EFB]">{item.platforms[0]}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </Link>
  );
}

export function ContinueWatchingCard({ item }: { item: ContinueWatchingItem }) {
  const imgCandidates = useMemo(
    () => buildImageCandidates(item.still_url || item.backdrop_url, item.poster_url, 560),
    [item.still_url, item.backdrop_url, item.poster_url],
  );
  const epTag = formatEpisodeTag(item.kind, item.season_number, item.episode_number);
  const pct = Math.min(100, Math.max(2, item.progress_percent || 0));

  return (
    <div className="group w-[276px] flex-shrink-0 snap-start sm:w-[306px]">
      <div className="zf-card-hover relative aspect-video w-full overflow-hidden rounded-xl border border-white/12 bg-[#141720]">
        <Link
          to={`/watch/${item.item_id}?mediaId=${encodeURIComponent(item.media_id)}`}
          className="block h-full w-full"
          title={`继续播放 ${item.title} ${epTag}`}
        >
          <ResilientImage
            candidates={imgCandidates}
            alt={item.title}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            fallback={<PosterPlaceholder title={item.title} subtitle={epTag} />}
          />

          <div className="absolute inset-0 bg-gradient-to-t from-[#08090C]/95 via-[#08090C]/25 to-transparent" />

          {/* Center play button (subtle on touch, brighter on hover) */}
          <div className="absolute inset-0 flex items-center justify-center opacity-80 transition-opacity duration-200 sm:opacity-0 sm:group-hover:opacity-100">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#08090C] shadow-xl">
              <Play className="ml-0.5 h-5 w-5 fill-[#08090C]" />
            </span>
          </div>

          <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
            <span className="rounded-md bg-black/75 px-2 py-0.5 text-[11px] font-bold text-white backdrop-blur-md">
              {epTag}
            </span>
          </div>

          <div className="absolute inset-x-3 bottom-3">
            <div className="flex items-end justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-white">{item.title}</h3>
                {item.item_title && item.kind === 'series' && (
                  <p className="truncate text-[11px] text-slate-300">{item.item_title}</p>
                )}
              </div>
              <span className="tabular-nums flex-shrink-0 rounded bg-black/70 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-200">
                {formatDurationMs(item.position_ms)}
                {item.duration_ms ? ` / ${formatDurationMs(item.duration_ms)}` : ''}
              </span>
            </div>
          </div>

          {/* Progress track */}
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <div
              className="h-full bg-gradient-to-r from-[#6E8EFB] to-[#34D399]"
              style={{ width: `${pct}%` }}
            />
          </div>
        </Link>

        {/* Subtle corner button to open detail page */}
        <Link
          to={`/media/${item.media_id}`}
          title="查看影片详情"
          aria-label={`查看 ${item.title} 详情`}
          className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/60 text-slate-200 backdrop-blur-md transition hover:border-white/35 hover:bg-black/85 hover:text-white"
        >
          <Info className="h-3.5 w-3.5" />
        </Link>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5 text-xs text-slate-400">
        <span className="tabular-nums truncate text-[11px] text-slate-400">
          {formatDateTime(item.last_watched_at) || '最近观看'}
        </span>
        <span className="tabular-nums flex-shrink-0">{Math.round(pct)}%</span>
      </div>
    </div>
  );
}
