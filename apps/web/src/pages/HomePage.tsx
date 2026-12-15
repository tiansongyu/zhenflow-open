import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  Info,
  Loader2,
  Play,
  Shuffle,
  Sparkles,
  Star,
  Tv,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  getGuestContinueWatching,
  removeGuestWatchlistState,
  updateGuestState,
  upsertGuestWatchlistState,
} from '../lib/guestStore';
import { buildImageCandidates, getBestRating, getCategoryLabel } from '../lib/format';
import {
  buildHomeScopeKey,
  getCurrentHourBucket,
  msUntilNextHour,
  resolveHomeVisitSeed,
} from '../lib/homeFeed';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useAuth } from '../contexts/AuthContext';
import {
  ContinueWatchingCard,
  LandscapeMediaCard,
  PosterMediaCard,
  ResilientImage,
} from '../components/MediaCard';
import type { HomeSection, MediaCard } from '../types/api';

const HERO_AUTO_MS = 7000;

function getSectionExploreLink(sectionKey: string): string {
  switch (sectionKey) {
    case 'global_trending_movies':
      return '/discover?category=movie';
    case 'global_trending_series':
      return '/discover?category=series';
    case 'global_trending_anime':
      return '/discover?category=anime';
    case 'global_trending_variety':
      return '/discover?category=variety';
    case 'netflix_popular':
      return '/discover?platform=netflix';
    case 'apple_tv_plus_popular':
      return '/discover?platform=apple-tv-plus';
    case 'anime_and_doc_curated':
      return '/discover?category=documentary';
    default:
      return '/discover';
  }
}

function MediaShelf({ children, gapClass = 'gap-3.5 sm:gap-4' }: { children: ReactNode; gapClass?: string }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const syncArrows = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 12);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 12);
  }, []);

  useEffect(() => {
    syncArrows();
    window.addEventListener('resize', syncArrows);
    return () => window.removeEventListener('resize', syncArrows);
  }, [syncArrows, children]);

  const scrollByPage = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(260, Math.round(el.clientWidth * 0.78));
    el.scrollBy({ left: dir * step, behavior: 'smooth' });
  };

  return (
    <div className="group/shelf relative">
      {canLeft && (
        <button
          type="button"
          onClick={() => scrollByPage(-1)}
          aria-label="向左滚动"
          className="absolute -left-2 top-[42%] z-20 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#08090C]/85 text-white opacity-0 shadow-2xl backdrop-blur-md transition duration-200 hover:scale-105 hover:bg-white hover:text-[#08090C] group-hover/shelf:opacity-100 md:flex"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}
      <div
        ref={scrollerRef}
        onScroll={syncArrows}
        className={`zf-shelf-scroll flex ${gapClass} overflow-x-auto pb-3`}
      >
        {children}
      </div>
      {canRight && (
        <button
          type="button"
          onClick={() => scrollByPage(1)}
          aria-label="向右滚动"
          className="absolute -right-2 top-[42%] z-20 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#08090C]/85 text-white opacity-0 shadow-2xl backdrop-blur-md transition duration-200 hover:scale-105 hover:bg-white hover:text-[#08090C] group-hover/shelf:opacity-100 md:flex"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}

function HeroShowcase({
  items,
  onShuffle,
  shuffling,
}: {
  items: MediaCard[];
  onShuffle: () => void;
  shuffling: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, guestState, preferences } = useAuth();
  const slides = useMemo(() => items.slice(0, 6), [items]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [launchingPlay, setLaunchingPlay] = useState(false);

  useEffect(() => {
    setIndex(0);
  }, [slides]);

  useEffect(() => {
    if (slides.length <= 1 || paused) return;
    const id = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % slides.length);
    }, HERO_AUTO_MS);
    return () => window.clearInterval(id);
  }, [slides.length, paused]);

  const active = slides[index] ?? slides[0];

  const handleInstantPlay = async () => {
    if (!active || launchingPlay) return;
    setLaunchingPlay(true);
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: ['media', active.id, preferences.preferred_locale],
        queryFn: () => api.getMediaDetail(active.id, preferences.preferred_locale),
        staleTime: 60_000,
      });
      const guestResumeItemId = !user ? guestState.history[active.id]?.item_id : undefined;
      const targetItemId = guestResumeItemId || detail.continue_state?.item_id || detail.default_item_id;
      if (targetItemId) {
        navigate(`/watch/${targetItemId}?mediaId=${encodeURIComponent(active.id)}`);
        return;
      }
      navigate(`/media/${active.id}`, { state: { preview: active } });
    } catch {
      navigate(`/media/${active.id}`, { state: { preview: active } });
    } finally {
      setLaunchingPlay(false);
    }
  };

  const favMutation = useMutation({
    mutationFn: async (media: MediaCard) => {
      if (!user) {
        if (guestState.watchlist[media.id]) {
          updateGuestState((prev) => removeGuestWatchlistState(prev, media.id));
        } else {
          updateGuestState((prev) => upsertGuestWatchlistState(prev, media, 'want_to_watch'));
        }
        return;
      }
      if (media.watchlist_status) {
        await api.removeWatchlist(media.id);
      } else {
        await api.upsertWatchlist(media.id, 'want_to_watch');
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['home'] });
      void queryClient.invalidateQueries({ queryKey: ['watchlist'] });
    },
  });

  if (!active) return null;

  const bgCandidates = buildImageCandidates(active.backdrop_url, active.poster_url, 1280);
  const posterCandidates = buildImageCandidates(active.poster_url, active.backdrop_url, 400);
  const rating = getBestRating(active);
  const isFaved = user ? Boolean(active.watchlist_status) : Boolean(guestState.watchlist[active.id]);

  return (
    <section
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative w-full overflow-hidden bg-[#08090C]"
    >
      {/* Full-Bleed Cinema Backdrop with 9s subtle Ken Burns motion */}
      <div className="pointer-events-none absolute inset-0">
        {bgCandidates.length > 0 && (
          <div key={active.id} className="zf-hero-kenburns h-full w-full">
            <ResilientImage
              candidates={bgCandidates}
              alt=""
              loading="eager"
              className="h-full w-full object-cover object-center opacity-55"
              fallback={<div className="h-full w-full bg-gradient-to-br from-[#181f34] via-[#0d1018] to-[#08090C]" />}
            />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-r from-[#08090C] via-[#08090C]/78 to-[#08090C]/25" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/20 to-[#08090C]/40" />
        <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#08090C] to-transparent" />
      </div>

      {/* Foreground Content aligned to max-w-[1480px] */}
      <div className="relative z-10 mx-auto max-w-[1480px] px-4 sm:px-6 lg:px-8">
        {/* Top-right Shuffle & Slide Controls */}
        <div className="absolute right-4 top-4 z-20 flex items-center gap-2 sm:right-6 sm:top-5 lg:right-8">
          <button
            type="button"
            disabled={shuffling}
            onClick={onShuffle}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/55 px-3 py-1.5 text-[11px] font-bold text-slate-200 backdrop-blur-md transition hover:border-white/30 hover:bg-black/80 hover:text-white disabled:opacity-65"
          >
            <Shuffle className={`h-3 w-3 ${shuffling ? 'animate-spin' : ''}`} />
            换一批
          </button>
          {slides.length > 1 && (
            <div className="hidden items-center gap-1 sm:flex">
              <button
                type="button"
                onClick={() => setIndex((prev) => (prev - 1 + slides.length) % slides.length)}
                aria-label="上一部推荐"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/55 text-slate-200 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((prev) => (prev + 1) % slides.length)}
                aria-label="下一部推荐"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/55 text-slate-200 backdrop-blur-md transition hover:bg-black/80 hover:text-white"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        <div className="grid min-h-[clamp(380px,54vh,540px)] items-end gap-8 pb-14 pt-16 sm:min-h-[clamp(420px,58vh,560px)] sm:pb-16 sm:pt-14 lg:grid-cols-[1fr_210px] lg:items-center">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-200 backdrop-blur-sm">
                <Sparkles className="h-3 w-3" />
                随机精选 · {getCategoryLabel(active.kind, active.content_category)}
              </span>
              {active.quark_source_count > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-950/75 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 backdrop-blur-sm">
                  <Zap className="h-3 w-3 fill-emerald-300" />
                  极速片源
                </span>
              )}
            </div>

            <h1 className="mt-3 text-3xl font-black tracking-tight text-white drop-shadow sm:text-4xl lg:text-[46px] lg:leading-[1.12]">
              {active.title}
            </h1>

            <div className="tabular-nums mt-3 flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-300 sm:text-sm">
              {rating && (
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/15 px-2 py-0.5 text-amber-300 ring-1 ring-amber-400/30">
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                  {rating.label} {rating.score}
                </span>
              )}
              {active.release_year && <span>{active.release_year}</span>}
              {active.genres.length > 0 && (
                <>
                  <span className="text-slate-500">·</span>
                  <span>{active.genres.slice(0, 3).join(' / ')}</span>
                </>
              )}
              {active.runtime_minutes && (
                <>
                  <span className="text-slate-500">·</span>
                  <span>{active.runtime_minutes} 分钟</span>
                </>
              )}
            </div>

            {active.original_title && active.original_title !== active.title && (
              <p className="mt-2 truncate text-xs text-slate-400">{active.original_title}</p>
            )}

            {/* Action Buttons: True 1-Click Play vs Distinct Detail */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={launchingPlay}
                onClick={() => void handleInstantPlay()}
                className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-extrabold text-[#08090C] shadow-lg transition hover:bg-slate-200 disabled:opacity-70 sm:px-6 sm:py-3 sm:text-sm"
              >
                {launchingPlay ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#08090C]" />
                ) : (
                  <Play className="h-4 w-4 fill-[#08090C]" />
                )}
                {launchingPlay ? '正在进入放映室…' : '立即播放'}
              </button>

              <Link
                to={`/media/${active.id}`}
                state={{ preview: active }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20 sm:px-5 sm:py-3 sm:text-sm"
              >
                <Info className="h-4 w-4" />
                影片详情
              </Link>

              <button
                type="button"
                disabled={favMutation.isPending}
                onClick={() => favMutation.mutate(active)}
                className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold backdrop-blur-md transition sm:px-5 sm:py-3 sm:text-sm ${
                  isFaved
                    ? 'border-amber-300/50 bg-amber-400/20 text-amber-200 hover:bg-amber-400/30'
                    : 'border-white/15 bg-black/45 text-slate-200 hover:bg-white/12 hover:text-white'
                }`}
              >
                <Star className={`h-4 w-4 ${isFaved ? 'fill-amber-300 text-amber-300' : ''}`} />
                {isFaved ? '已在片单' : '加入片单'}
              </button>
            </div>
          </div>

          {/* Right Floating Poster Card (Desktop) */}
          {posterCandidates.length > 0 && (
            <Link
              to={`/media/${active.id}`}
              state={{ preview: active }}
              className="group hidden overflow-hidden rounded-2xl border border-white/15 bg-[#141720] shadow-2xl transition duration-300 hover:scale-[1.03] lg:block"
            >
              <ResilientImage
                candidates={posterCandidates}
                alt={active.title}
                loading="eager"
                className="aspect-[2/3] w-full object-cover"
                fallback={
                  <div className="flex aspect-[2/3] w-full items-center justify-center bg-[#141720] p-4 text-center text-sm font-bold text-slate-400">
                    {active.title}
                  </div>
                }
              />
            </Link>
          )}
        </div>

        {/* Bottom Slim Progress Indicator Bars */}
        {slides.length > 1 && (
          <div className="absolute inset-x-4 bottom-5 z-20 flex items-center gap-2 sm:inset-x-6 lg:inset-x-8">
            {slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setIndex(idx)}
                aria-label={`切换到 ${s.title}`}
                className="group flex-1 py-1.5"
              >
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/20 transition group-hover:bg-white/35">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      idx === index ? 'w-full bg-white' : idx < index ? 'w-full bg-white/45' : 'w-0'
                    }`}
                  />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function HomePage() {
  useDocumentTitle('首页');
  const { user, guestState, preferences } = useAuth();
  const [hourBucket, setHourBucket] = useState<number>(() => getCurrentHourBucket());
  const [, setRefreshNonce] = useState(0);
  const scopeKey = buildHomeScopeKey(user?.id, hourBucket);
  const feedSeed = resolveHomeVisitSeed(scopeKey);

  // Automatically trigger an hourly refresh on the hour (and when returning to a sleeping tab).
  useEffect(() => {
    const syncHour = () => {
      const current = getCurrentHourBucket();
      setHourBucket((prev) => (prev === current ? prev : current));
    };
    const timer = window.setTimeout(syncHour, msUntilNextHour());
    const onVisibility = () => {
      if (!document.hidden) syncHour();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hourBucket]);

  const handleRefreshFeed = useCallback(() => {
    const currentHour = getCurrentHourBucket();
    const targetScope = buildHomeScopeKey(user?.id, currentHour);
    resolveHomeVisitSeed(targetScope, true);
    if (currentHour !== hourBucket) {
      setHourBucket(currentHour);
    }
    setRefreshNonce((n) => n + 1);
  }, [user?.id, hourBucket]);

  const { data: home, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: [
      'home',
      user?.id ?? 'guest',
      preferences.preferred_region,
      preferences.preferred_locale,
      hourBucket,
      feedSeed,
    ],
    queryFn: () => api.getHome(preferences.preferred_region, preferences.preferred_locale, feedSeed),
    placeholderData: (previousData) => previousData,
    staleTime: 300_000,
  });

  const continueWatchingItems = useMemo(
    () => (user ? (home?.continue_watching ?? []) : getGuestContinueWatching(guestState)),
    [user, home?.continue_watching, guestState],
  );

  const { primarySections, curatedSections, heroCandidates } = useMemo(() => {
    const sections = home?.sections ?? [];
    const hotRandomSection = sections.find((s) => s.key === 'hot_random_movies');
    const orderedPrimaryKeys = [
      'global_trending_movies',
      'global_trending_series',
      'global_trending_anime',
      'global_trending_variety',
    ];

    const primary: HomeSection[] = [];
    for (const key of orderedPrimaryKeys) {
      const found = sections.find((s) => s.key === key && s.items.length > 0);
      if (found) primary.push(found);
    }

    const curated = sections.filter(
      (s) =>
        s.key !== 'hot_random_movies' &&
        !orderedPrimaryKeys.includes(s.key) &&
        s.items.length > 0,
    );

    const seen = new Set<string>();
    const candidates: MediaCard[] = [];
    const pools = [
      ...(hotRandomSection?.items ?? []),
      ...primary.flatMap((s) => s.items.slice(0, 6)),
    ];
    for (const item of pools) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        candidates.push(item);
      }
    }

    return {
      primarySections: primary,
      curatedSections: curated,
      heroCandidates: candidates,
    };
  }, [home?.sections]);

  const heroPool = useMemo(() => heroCandidates.slice(0, 6), [heroCandidates]);

  if (isLoading) {
    return (
      <div className="mx-auto max-w-[1480px] space-y-8 px-4 py-7 sm:px-6 lg:px-8">
        <div className="h-[360px] animate-pulse rounded-3xl bg-[#141720]" />
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="aspect-[2/3] animate-pulse rounded-xl bg-[#141720]" />
          ))}
        </div>
      </div>
    );
  }

  if (isError || !home) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center justify-center px-4 py-24 text-center">
        <Film className="h-12 w-12 text-slate-500" />
        <h2 className="mt-4 text-lg font-bold text-white">暂时无法载入首页片库</h2>
        <p className="mt-1 text-xs text-slate-400">请确认后端服务已启动并正常运行。</p>
        <div className="mt-5 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200"
          >
            重新加载
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pb-16">
      {/* 0. Full-Bleed Cinematic Hero Carousel (edge-to-edge) */}
      {heroPool.length > 0 && (
        <HeroShowcase
          items={heroPool}
          onShuffle={handleRefreshFeed}
          shuffling={isFetching}
        />
      )}

      <div className="mx-auto max-w-[1480px] space-y-10 px-4 pt-6 sm:px-6 lg:px-8">
        {/* 1. 继续观看 */}
        {continueWatchingItems.length > 0 && (
          <section>
            <div className="mb-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[#6E8EFB]" />
                <h2 className="text-lg font-extrabold text-white">继续观看</h2>
              </div>
              <Link
                to="/history"
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400 hover:text-white"
              >
                全部历史
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <MediaShelf gapClass="gap-4">
              {continueWatchingItems.map((item) => (
                <ContinueWatchingCard key={`${item.media_id}-${item.item_id}`} item={item} />
              ))}
            </MediaShelf>
          </section>
        )}

        {/* 2. 四大主分类热门货架：电影 → 剧集 → 动漫 → 综艺 */}
        {primarySections.map((section) => (
          <section key={section.key}>
            <div className="mb-3.5 flex items-end justify-between gap-4">
              <div>
                <h2 className="text-lg font-extrabold text-white sm:text-xl">{section.title}</h2>
                {section.subtitle && (
                  <p className="mt-0.5 text-xs text-slate-400">{section.subtitle}</p>
                )}
              </div>
              <div className="flex flex-shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={isFetching}
                  onClick={handleRefreshFeed}
                  className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs font-semibold text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white disabled:opacity-60"
                >
                  <Shuffle className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} />
                  换一批
                </button>
                <Link
                  to={getSectionExploreLink(section.key)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs font-semibold text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
                >
                  查看更多
                  <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
            <MediaShelf>
              {section.items.map((item) => (
                <PosterMediaCard key={item.id} item={item} compact />
              ))}
            </MediaShelf>
          </section>
        ))}

        {/* 3. 我的片单预览行 */}
        {home.watchlist.length > 0 && (
          <section>
            <div className="mb-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                <h2 className="text-lg font-extrabold text-white">我的片单</h2>
              </div>
              <Link
                to="/watchlist"
                className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs font-semibold text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
              >
                管理片单
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <MediaShelf>
              {home.watchlist.map((item) => (
                <PosterMediaCard key={item.id} item={item} compact />
              ))}
            </MediaShelf>
          </section>
        )}

        {/* 4. 平台与专题策展行（Netflix / Apple TV+ / 纪录片） */}
        {curatedSections.map((section) => {
          const isLandscape = section.layout === 'landscape';
          return (
            <section key={section.key}>
              <div className="mb-3.5 flex items-end justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Tv className="h-4 w-4 text-[#6E8EFB]" />
                    <h2 className="text-lg font-extrabold text-white">{section.title}</h2>
                  </div>
                  {section.subtitle && (
                    <p className="mt-0.5 text-xs text-slate-400">{section.subtitle}</p>
                  )}
                </div>
                <Link
                  to={getSectionExploreLink(section.key)}
                  className="inline-flex flex-shrink-0 items-center gap-1 text-xs font-semibold text-slate-400 hover:text-white"
                >
                  查看更多
                  <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              <MediaShelf gapClass="gap-4">
                {section.items.map((item) =>
                  isLandscape ? (
                    <LandscapeMediaCard key={item.id} item={item} />
                  ) : (
                    <PosterMediaCard key={item.id} item={item} compact />
                  ),
                )}
              </MediaShelf>
            </section>
          );
        })}

        {/* Empty state */}
        {home.sections.every((s) => s.items.length === 0) && (
          <div className="zf-glass rounded-3xl p-12 text-center">
            <Film className="mx-auto h-10 w-10 text-slate-500" />
            <h2 className="mt-4 text-lg font-bold text-white">片库正在等待首次同步</h2>
            <p className="mt-1 text-xs text-slate-400">
              管理员可在「管理后台」触发目录同步并挂载夸克高速片源。
            </p>
          </div>
        )}
      </div>

      {/* Minimal Cinema Footer */}
      <footer className="mx-auto mt-14 max-w-[1480px] border-t border-white/8 px-4 pt-6 text-xs text-slate-500 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>ZhenFlow</span>
        </div>
      </footer>
    </div>
  );
}
