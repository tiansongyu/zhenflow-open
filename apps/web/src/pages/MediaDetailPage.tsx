import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, BookmarkCheck, Calendar, ChevronDown, ChevronRight, ChevronUp, ExternalLink, Film,
  Loader2, Play, Plus, Star,
} from 'lucide-react';
import { api } from '../lib/api';
import { DEFAULT_EPISODE_PAGE_SIZE, type EpisodeSortOrder } from '../lib/episodes';
import {
  getPrefetchedEpisode,
  probeSourceBandwidth,
  rankStandardSourcesBySpeed,
  setPrefetchedEpisode,
  type SourceSpeedResult,
} from '../lib/playbackAccel';
import {
  buildImageCandidates, formatDurationMs, formatEpisodeTag,
  getBestRating, getCategoryLabel, getWatchlistLabel,
} from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { resetViewportScrollAndFocus } from '../lib/routeScroll';
import {
  buildSourceTriggerSummary,
  isSourceSearchInProgress,
  resolveBundledItemSources,
  shouldFetchMediaItems,
  shouldRunStandardSpeedProbe,
} from '../lib/detailSummary';
import {
  pickGuestDefaultSource,
  removeGuestWatchlistState,
  updateGuestState,
  upsertGuestWatchlistState,
} from '../lib/guestStore';
import { useAuth } from '../contexts/AuthContext';
import { PosterMediaCard, ResilientImage } from '../components/MediaCard';
import { SourceDock } from '../components/SourceDock';
import { EpisodeSelector } from '../components/EpisodeSelector';
import type { MediaCard, MediaSourceDto, PlayableItemDto, WatchlistStatus } from '../types/api';

const WATCHLIST_OPTIONS: ReadonlyArray<{ value: WatchlistStatus; label: string }> = [
  { value: 'want_to_watch', label: '想看' },
  { value: 'watching', label: '在追' },
  { value: 'watched', label: '看过' },
];

export function MediaDetailPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, isGuest, guestState, preferences, sharedQuark } = useAuth();
  const preview = (location.state as { preview?: MediaCard } | null)?.preview ?? null;

  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [watchlistMenuOpen, setWatchlistMenuOpen] = useState(false);
  const [sourceDrawerOpen, setSourceDrawerOpen] = useState(false);
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number | null>(null);
  const [epPage, setEpPage] = useState<number | undefined>(undefined);
  const [epOrder, setEpOrder] = useState<EpisodeSortOrder>('asc');
  const [epSearchInput, setEpSearchInput] = useState('');
  const [epSearchDebounced, setEpSearchDebounced] = useState('');
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | undefined>(undefined);
  const [refreshingSources, setRefreshingSources] = useState(false);
  const [speedMap, setSpeedMap] = useState<Record<string, SourceSpeedResult>>({});
  const [speedTesting, setSpeedTesting] = useState(false);
  const speedProbeAbortRef = useRef<AbortController | null>(null);
  const userPickedSourceRef = useRef(false);

  // Always start at the top Hero when opening or switching to a different title
  useLayoutEffect(() => {
    resetViewportScrollAndFocus();
  }, [id]);

  // Reset per-title transient UI and episode pagination state when switching titles
  useEffect(() => {
    setOverviewExpanded(false);
    setWatchlistMenuOpen(false);
    setSourceDrawerOpen(false);
    setSourceToast(null);
    setSelectedSeasonNum(null);
    setEpPage(undefined);
    setEpOrder('asc');
    setEpSearchInput('');
    setEpSearchDebounced('');
    setFocusedItemId(null);
  }, [id]);

  // Debounce server-side episode search so typing "1000" queries once
  useEffect(() => {
    const trimmed = epSearchInput.trim();
    if (!trimmed) {
      setEpSearchDebounced('');
      return;
    }
    const timer = window.setTimeout(() => {
      setEpSearchDebounced(trimmed);
      setEpPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [epSearchInput]);

  const {
    data: detail,
    dataUpdatedAt: detailUpdatedAt,
    isLoading: detailLoading,
    isError: detailError,
  } = useQuery({
    queryKey: ['media', id, preferences.preferred_locale, 'bundle'],
    queryFn: () => api.getMediaDetail(id!, preferences.preferred_locale, { bundle: true }),
    enabled: Boolean(id),
    staleTime: 60_000,
  });

  useDocumentTitle(detail?.title || preview?.title || '影片详情');

  const locateTargetId =
    selectedSeasonNum === null && epPage === undefined && !epSearchDebounced
      ? detail?.continue_state?.item_id ?? undefined
      : undefined;

  const isDefaultItemsQuery =
    selectedSeasonNum === null &&
    epPage === undefined &&
    epOrder === 'asc' &&
    !epSearchDebounced;

  const shouldQueryItems = shouldFetchMediaItems({
    hasDetail: Boolean(id) && Boolean(detail),
    detailKind: detail?.kind,
    hasDefaultItemId: Boolean(detail?.default_item_id),
    hasBundledInitialItems: Boolean(detail?.initial_items),
    isDefaultItemsQuery,
  });

  const {
    data: fetchedItemsData,
    isLoading: itemsLoading,
    isFetching: itemsFetching,
  } = useQuery({
    queryKey: [
      'media-items-page',
      id,
      selectedSeasonNum,
      epPage,
      DEFAULT_EPISODE_PAGE_SIZE,
      epOrder,
      epSearchDebounced,
      locateTargetId ?? null,
    ],
    queryFn: () =>
      api.getMediaItems(id!, {
        season: selectedSeasonNum ?? undefined,
        page: epPage,
        page_size: DEFAULT_EPISODE_PAGE_SIZE,
        order: epOrder,
        q: epSearchDebounced || undefined,
        locate_item_id: locateTargetId,
      }),
    enabled: shouldQueryItems,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const itemsData = fetchedItemsData ?? (isDefaultItemsQuery ? detail?.initial_items ?? undefined : undefined);

  const mainSeasons = useMemo(
    () => (itemsData?.seasons ?? []).filter((s) => s.season_number >= 1).sort((a, b) => a.season_number - b.season_number),
    [itemsData],
  );
  const specials = itemsData?.specials ?? [];
  const pagination = itemsData?.pagination ?? null;

  useEffect(() => {
    if (!detail) return;
    if (detail.kind === 'movie') {
      setFocusedItemId(detail.default_item_id || itemsData?.seasons[0]?.items[0]?.id || itemsData?.specials[0]?.id || null);
      return;
    }
    if (!itemsData) return;
    if (selectedSeasonNum === null) {
      const resolvedSeason =
        pagination?.season_number ??
        detail.continue_state?.season_number ??
        mainSeasons[0]?.season_number ??
        (specials.length > 0 ? 0 : null);
      if (resolvedSeason !== null) setSelectedSeasonNum(resolvedSeason);
    }
    if (epPage === undefined && pagination?.page) {
      setEpPage(pagination.page);
    }
    if (!focusedItemId) {
      const contId = detail.continue_state?.item_id;
      const pageFirst =
        (pagination?.season_number === 0
          ? specials[0]?.id
          : mainSeasons.find((s) => s.season_number === (pagination?.season_number ?? mainSeasons[0]?.season_number))?.items[0]?.id) ?? null;
      setFocusedItemId(contId || detail.default_item_id || pageFirst);
    }
  }, [detail, itemsData, mainSeasons, specials, pagination, selectedSeasonNum, epPage, focusedItemId]);

  const activeItems: PlayableItemDto[] = useMemo(() => {
    if (selectedSeasonNum === 0) return specials;
    return mainSeasons.find((s) => s.season_number === selectedSeasonNum)?.items ?? [];
  }, [mainSeasons, specials, selectedSeasonNum]);

  const activeItem = useMemo(
    () => (activeItems.length === 0 ? null : activeItems.find((it) => it.id === focusedItemId) ?? activeItems[0]),
    [activeItems, focusedItemId],
  );

  const effectiveItemId = detail?.kind === 'movie'
    ? focusedItemId || detail.default_item_id || undefined
    : focusedItemId || activeItem?.id || detail?.default_item_id || undefined;

  const [includePreview, setIncludePreview] = useState(false);
  const [emptyProbeSettled, setEmptyProbeSettled] = useState(false);

  const bundledSources = useMemo(
    () => resolveBundledItemSources(detail, effectiveItemId, includePreview),
    [detail, effectiveItemId, includePreview],
  );
  const bundledHasSources = Boolean(
    bundledSources && (bundledSources.quark_sources.length > 0 || bundledSources.standard_sources.length > 0),
  );

  const {
    data: sourcesData,
    isLoading: sourcesLoading,
    isFetching: sourcesFetching,
    isError: sourcesError,
    refetch: refetchSources,
  } = useQuery({
    queryKey: ['item-sources', effectiveItemId, includePreview],
    queryFn: () => api.getItemSources(effectiveItemId!, false, includePreview),
    enabled: Boolean(effectiveItemId),
    initialData: bundledSources,
    initialDataUpdatedAt: bundledHasSources ? detailUpdatedAt : undefined,
    staleTime: bundledHasSources ? 30_000 : 0,
  });

  const hasSourcesData = Boolean(sourcesData);
  const quarkCountLoaded = sourcesData?.quark_sources.length ?? 0;
  const loadedSourceCount = quarkCountLoaded + (sourcesData?.standard_sources.length ?? 0);

  // Defer below-the-fold recommendations until critical-path Hero & sources have arrived
  const { data: similarCatalog } = useQuery({
    queryKey: ['media-similar', detail?.content_category, detail?.genres?.[0]],
    queryFn: () =>
      api.getCatalog({
        category: detail?.content_category || 'all',
        genre: detail?.genres?.[0] || undefined,
        sort: 'popularity',
        limit: 20,
        offset: 0,
      }),
    enabled: Boolean(detail) && (hasSourcesData || sourcesError),
    staleTime: 300_000,
  });

  const similarItems = useMemo(
    () => (similarCatalog?.items ?? []).filter((m) => m.id !== detail?.id).slice(0, 18),
    [similarCatalog?.items, detail?.id],
  );

  useEffect(() => {
    userPickedSourceRef.current = false;
    setIncludePreview(false);
    setEmptyProbeSettled(false);
  }, [effectiveItemId]);

  useEffect(() => {
    if (!effectiveItemId || !hasSourcesData) return;
    if (loadedSourceCount > 0) {
      setEmptyProbeSettled(true);
      if (quarkCountLoaded >= 3) return;
      const delays = [5000, 12000, 22000];
      const timers = delays.map((ms) => window.setTimeout(() => void refetchSources(), ms));
      return () => {
        for (const t of timers) window.clearTimeout(t);
      };
    }

    // Zero sources on initial fetch: keep searching while background discovery finishes,
    // polling at 2.5s and 6s with guaranteed termination once the 6s check settles.
    let cancelled = false;
    const t1 = window.setTimeout(() => {
      if (!cancelled) void refetchSources();
    }, 2500);
    const t2 = window.setTimeout(() => {
      if (cancelled) return;
      void refetchSources().finally(() => {
        if (!cancelled) setEmptyProbeSettled(true);
      });
    }, 6000);
    return () => {
      cancelled = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [effectiveItemId, hasSourcesData, loadedSourceCount, quarkCountLoaded, refetchSources]);

  // Client-side real-CDN bandwidth probing for standard lines:
  // Only probe when standard lines are actually needed (drawer open, no Quark sources, or guest without shared Quark)
  // so opening a Quark-ready movie never burns 768 KB of competing bandwidth on the tunnel.
  useEffect(() => {
    speedProbeAbortRef.current?.abort();
    const standards = (sourcesData?.standard_sources ?? []).filter((s) => Boolean(s.probe_url)).slice(0, 4);
    if (
      !shouldRunStandardSpeedProbe({
        standardProbeCandidateCount: standards.length,
        quarkCount: quarkCountLoaded,
        isGuest,
        sharedQuarkEnabled: sharedQuark.enabled,
        sourceDrawerOpen,
      })
    ) {
      setSpeedMap({});
      setSpeedTesting(false);
      return;
    }

    const controller = new AbortController();
    speedProbeAbortRef.current = controller;
    setSpeedTesting(true);
    const initial: Record<string, SourceSpeedResult> = {};
    for (const s of standards) initial[s.id] = { status: 'testing' };
    setSpeedMap(initial);

    let cancelled = false;
    (async () => {
      const latest: Record<string, SourceSpeedResult> = { ...initial };
      for (const s of standards) {
        if (cancelled || controller.signal.aborted || !s.probe_url) break;
        const result = await probeSourceBandwidth(s.probe_url, controller.signal);
        if (cancelled || controller.signal.aborted) break;
        latest[s.id] = result;
        setSpeedMap({ ...latest });
      }
      if (!cancelled) {
        setSpeedTesting(false);
        // Auto-upgrade default selected line to the fastest measured standard source ONLY if
        // the user has not manually picked a source and no Quark source is preferred (or guest mode).
        if (!userPickedSourceRef.current && (isGuest || (sourcesData?.quark_sources.length ?? 0) === 0)) {
          const ranked = rankStandardSourcesBySpeed(sourcesData?.standard_sources ?? [], latest);
          if (ranked[0] && latest[ranked[0].id]?.status !== 'failed') {
            setSelectedSourceId(ranked[0].id);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [effectiveItemId, sourcesData?.standard_sources, quarkCountLoaded, isGuest, sharedQuark.enabled, sourceDrawerOpen]);

  const rankedStandardSources = useMemo(
    () => rankStandardSourcesBySpeed(sourcesData?.standard_sources ?? [], speedMap),
    [sourcesData?.standard_sources, speedMap],
  );

  const [reportingSourceId, setReportingSourceId] = useState<string | null>(null);
  const [sourceToast, setSourceToast] = useState<string | null>(null);

  const handleRefreshSources = async () => {
    if (!effectiveItemId) return;
    setRefreshingSources(true);
    try {
      queryClient.setQueryData(
        ['item-sources', effectiveItemId, includePreview],
        await api.getItemSources(effectiveItemId, true, includePreview),
      );
    } finally {
      setRefreshingSources(false);
    }
  };

  const handleLoadPreviewFallback = () => {
    setIncludePreview(true);
  };

  const handleReportSource = async (src: MediaSourceDto) => {
    if (!effectiveItemId || reportingSourceId) return;
    if (!user) {
      setSourceToast('请先登录账号后再反馈异常片源');
      window.setTimeout(() => setSourceToast(null), 3500);
      return;
    }
    setReportingSourceId(src.id);
    try {
      const res = await api.reportSource(src.id, 'wrong_match');
      setSourceToast(res.message || '已屏蔽该异常片源');
      window.setTimeout(() => setSourceToast((prev) => (prev === (res.message || '已屏蔽该异常片源') ? null : prev)), 4000);
      userPickedSourceRef.current = false;
      const fresh = await api.getItemSources(effectiveItemId, false, includePreview);
      queryClient.setQueryData(['item-sources', effectiveItemId, includePreview], fresh);
    } catch (err) {
      setSourceToast(err instanceof Error ? err.message : '提交屏蔽失败');
      window.setTimeout(() => setSourceToast(null), 3500);
    } finally {
      setReportingSourceId(null);
    }
  };

  useEffect(() => {
    if (!sourcesData) return;
    const all = [...sourcesData.quark_sources, ...sourcesData.standard_sources];
    setSelectedSourceId((prev) => {
      if (userPickedSourceRef.current && prev && all.some((s) => s.id === prev)) {
        return prev;
      }
      if (isGuest && !sharedQuark.enabled) {
        return pickGuestDefaultSource(sourcesData.quark_sources, sourcesData.standard_sources)?.id;
      }
      return (all.find((s) => s.id === sourcesData.preferred_source_id) ?? all[0])?.id;
    });
  }, [sourcesData, isGuest, sharedQuark.enabled]);

  // Silent detail-page playback warm-up: while the user reads the synopsis (~600ms after
  // sources load), pre-resolve the default playback plan & HLS manifest so tapping "Play"
  // enters WatchPage with 0ms resolve latency instead of waiting on Quark transfer + CF RTT.
  useEffect(() => {
    if (!effectiveItemId || !sourcesData || !selectedSourceId) return;
    const existing = getPrefetchedEpisode(effectiveItemId);
    if (existing && existing.plan.source_id === selectedSourceId) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const plan = await api.resolvePlayback({
          item_id: effectiveItemId,
          source_id: selectedSourceId,
        });
        if (cancelled || plan.delivery_mode !== 'direct_stream' || !plan.url) return;
        setPrefetchedEpisode(effectiveItemId, sourcesData, plan);
        if (plan.protocol === 'hls' || plan.url.toLowerCase().includes('.m3u8')) {
          void fetch(plan.url, { credentials: 'include' }).catch(() => {});
        }
      } catch {
        /* non-blocking background warm-up */
      }
    }, 650);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [effectiveItemId, sourcesData, selectedSourceId]);

  const watchlistMutation = useMutation({
    mutationFn: async (status: WatchlistStatus | null) => {
      if (!detail) return;
      if (!user) {
        if (status === null) {
          updateGuestState((prev) => removeGuestWatchlistState(prev, detail.id));
        } else {
          const cardSnapshot: MediaCard = {
            id: detail.id,
            kind: detail.kind,
            content_category: detail.content_category,
            title: detail.title,
            original_title: detail.original_title,
            release_year: detail.release_year,
            poster_url: detail.poster_url,
            backdrop_url: detail.backdrop_url,
            overview: detail.overview,
            vote_average: detail.vote_average,
            douban_rating: detail.douban_rating,
            imdb_rating: detail.imdb_rating,
            runtime_minutes: detail.runtime_minutes,
            genres: detail.genres,
            quark_source_count: detail.source_summary.quark_count,
            standard_source_count: detail.source_summary.standard_count,
            platforms: detail.platforms.map((p) => p.name),
            main_season_count: detail.main_season_count,
            main_episode_count: detail.main_episode_count,
            watchlist_status: status,
          };
          updateGuestState((prev) => upsertGuestWatchlistState(prev, cardSnapshot, status));
        }
        return;
      }
      if (status === null) await api.removeWatchlist(detail.id);
      else await api.upsertWatchlist(detail.id, status);
    },
    onSuccess: () => {
      for (const key of [['media', id], ['home'], ['watchlist']]) queryClient.invalidateQueries({ queryKey: key });
      setWatchlistMenuOpen(false);
    },
  });

  const effectiveWatchlistStatus: WatchlistStatus | null = detail
    ? user
      ? (detail.watchlist_status ?? null)
      : (guestState.watchlist[detail.id]?.list_status ?? null)
    : null;

  const effectiveContinueState = useMemo(() => {
    if (!detail) return null;
    if (user) return detail.continue_state ?? null;
    const h = guestState.history[detail.id];
    if (!h || h.completed) return null;
    return {
      media_id: h.media_id,
      item_id: h.item_id,
      kind: h.kind,
      content_category: h.content_category,
      title: h.media_title,
      poster_url: h.poster_url ?? null,
      backdrop_url: h.backdrop_url ?? null,
      still_url: h.still_url ?? null,
      season_number: h.season_number,
      episode_number: h.episode_number,
      item_title: h.item_title ?? null,
      position_ms: h.position_ms,
      duration_ms: h.duration_ms,
      progress_percent: h.duration_ms > 0 ? Math.min(100, (h.position_ms / h.duration_ms) * 100) : 0,
      last_watched_at: h.watched_at,
    };
  }, [detail, user, guestState.history]);

  const selectedSourceObj = useMemo(() => {
    if (!sourcesData) return null;
    const all = [...sourcesData.quark_sources, ...sourcesData.standard_sources];
    return all.find((s) => s.id === selectedSourceId) ?? all[0] ?? null;
  }, [sourcesData, selectedSourceId]);

  const handlePlay = (overrideItemId?: string, overrideSourceId?: string) => {
    // Immediately abort any in-flight line speed probes so playback gets 100% of user bandwidth
    speedProbeAbortRef.current?.abort();
    const targetItem = overrideItemId || effectiveItemId;
    if (!targetItem || !detail) return;
    const qs = new URLSearchParams({ mediaId: detail.id });
    if (overrideSourceId) {
      qs.set('sourceId', overrideSourceId);
    } else if (targetItem === effectiveItemId && selectedSourceId) {
      qs.set('sourceId', selectedSourceId);
    } else if (selectedSourceObj) {
      qs.set('preferTier', selectedSourceObj.source_tier);
      qs.set('preferProvider', selectedSourceObj.provider_slug);
    }
    navigate(`/watch/${targetItem}?${qs.toString()}`);
  };

  const handleHeroPlay = () => {
    if (effectiveContinueState?.item_id) {
      const targetId = effectiveContinueState.item_id;
      handlePlay(targetId, targetId === effectiveItemId ? selectedSourceId : undefined);
      return;
    }
    handlePlay();
  };

  if (detailLoading) {
    if (preview) {
      const hasPreviewBackdrop = Boolean(preview.backdrop_url);
      const previewBg = buildImageCandidates(preview.backdrop_url, preview.poster_url, 1280);
      const previewPoster = buildImageCandidates(preview.poster_url, preview.backdrop_url, 480);
      const previewRating = getBestRating(preview);
      return (
        <div className="relative pb-24">
          <div className="relative overflow-hidden">
            {previewBg.length > 0 && (
              <ResilientImage
                candidates={previewBg}
                alt=""
                loading="eager"
                className={
                  hasPreviewBackdrop
                    ? 'absolute inset-0 h-full w-full object-cover object-[center_22%] opacity-60'
                    : 'absolute inset-0 h-full w-full scale-110 object-cover object-center opacity-25 blur-3xl'
                }
                fallback={null}
              />
            )}
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, rgba(8,9,12,0.96) 0%, rgba(8,9,12,0.84) 38%, rgba(8,9,12,0.44) 70%, rgba(8,9,12,0.22) 100%), linear-gradient(180deg, rgba(8,9,12,0.5) 0%, rgba(8,9,12,0.12) 42%, rgba(8,9,12,0.82) 82%, #08090C 100%)',
              }}
            />
            <div className="relative z-10 mx-auto max-w-[1400px] px-4 pb-12 pt-9 sm:px-6 lg:px-8 lg:pb-16 lg:pt-14">
              <div className="flex flex-col gap-7 md:flex-row md:items-start lg:gap-11">
                <div className="w-44 flex-shrink-0 overflow-hidden rounded-2xl bg-[#141720] shadow-[0_28px_72px_-14px_rgba(0,0,0,0.92)] ring-1 ring-white/[0.14] sm:w-52 lg:w-[252px]">
                  <div className="aspect-[2/3] w-full">
                    <ResilientImage
                      candidates={previewPoster}
                      alt={preview.title}
                      loading="eager"
                      className="h-full w-full object-cover"
                      fallback={<div className="flex h-full w-full items-center justify-center p-4 text-center text-xl font-black text-white/30">{preview.title}</div>}
                    />
                  </div>
                </div>
                <div className="min-w-0 max-w-3xl flex-1 space-y-4 md:pt-1">
                  <h1 className="text-3xl font-bold tracking-[-0.03em] text-[#F5F5F7] sm:text-5xl lg:text-[50px] lg:leading-[1.08]">
                    {preview.title}
                  </h1>
                  <div className="tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13.5px] text-slate-300/90">
                    <span>{getCategoryLabel(preview.kind, preview.content_category)}</span>
                    {preview.release_year && <><span className="text-white/25">·</span><span>{preview.release_year}</span></>}
                    {preview.genres.length > 0 && <><span className="text-white/25">·</span><span>{preview.genres.join(' / ')}</span></>}
                    {previewRating && (
                      <>
                        <span className="text-white/25">·</span>
                        <span className="font-semibold text-amber-300/95">
                          {previewRating.label} {previewRating.score}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="max-w-2xl space-y-2.5 pt-2">
                    <div className="h-3.5 w-11/12 animate-pulse rounded-full bg-white/10" />
                    <div className="h-3.5 w-4/5 animate-pulse rounded-full bg-white/8" />
                    <div className="h-3.5 w-1/2 animate-pulse rounded-full bg-white/6" />
                  </div>
                  <div className="flex gap-3 pt-4">
                    <div className="h-11 w-32 animate-pulse rounded-full bg-white/20" />
                    <div className="h-11 w-28 animate-pulse rounded-full bg-white/10" />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="mx-auto mt-4 max-w-[1400px] px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="aspect-[2/3] animate-pulse rounded-xl bg-white/[0.04]" />
              ))}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-[1400px] space-y-10 px-4 py-12 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-7 md:flex-row lg:gap-11">
          <div className="aspect-[2/3] w-44 flex-shrink-0 animate-pulse rounded-2xl bg-white/[0.05] sm:w-52 lg:w-[252px]" />
          <div className="max-w-2xl flex-1 space-y-4 pt-2">
            <div className="h-11 w-2/3 animate-pulse rounded-xl bg-white/[0.07]" />
            <div className="h-4 w-1/2 animate-pulse rounded-full bg-white/[0.05]" />
            <div className="h-20 w-full animate-pulse rounded-xl bg-white/[0.04]" />
            <div className="flex gap-3 pt-3">
              <div className="h-11 w-32 animate-pulse rounded-full bg-white/[0.12]" />
              <div className="h-11 w-28 animate-pulse rounded-full bg-white/[0.06]" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (detailError || !detail) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <Film className="mx-auto h-12 w-12 text-slate-500" />
        <h2 className="mt-4 text-lg font-bold text-white">未找到该影视作品</h2>
        <Link to="/" className="mt-5 inline-block rounded-full bg-[#F5F5F7] px-6 py-2.5 text-xs font-semibold text-[#08090C]">返回首页</Link>
      </div>
    );
  }

  const activeSeasonTotal =
    selectedSeasonNum === 0
      ? pagination?.specials_count ?? specials.length
      : mainSeasons.find((s) => s.season_number === selectedSeasonNum)?.episode_count ??
        pagination?.total_items ??
        activeItems.length;
  const activeSeasonCountLabel = activeSeasonTotal > 0 ? `${activeSeasonTotal}集` : undefined;

  const hasBackdrop = Boolean(detail.backdrop_url);
  const backdropCandidates = buildImageCandidates(detail.backdrop_url, detail.poster_url, 1280);
  const posterCandidates = buildImageCandidates(detail.poster_url, detail.backdrop_url, 480);

  const quarkCount = sourcesData?.quark_sources.length ?? detail.source_summary.quark_count;
  const standardCount = sourcesData?.standard_sources.length ?? detail.source_summary.standard_count;
  const isSearchingSources = isSourceSearchInProgress({
    hasEffectiveItemId: Boolean(effectiveItemId),
    itemsLoading: itemsLoading || itemsFetching,
    sourcesLoading,
    sourcesFetching,
    refreshingSources,
    hasSourcesData: Boolean(sourcesData),
    hasSourcesError: sourcesError,
    loadedSourceCount,
    emptyProbeSettled,
  });
  const sourceSummary = buildSourceTriggerSummary(
    selectedSourceObj,
    quarkCount,
    standardCount,
    isSearchingSources,
  );
  const noPlayableSources = !isSearchingSources && Boolean(sourcesData) && loadedSourceCount === 0;
  const showSourceDrawer = sourceDrawerOpen || noPlayableSources;

  const showSeparateImdbFootnote = Boolean(detail.imdb_id) && !detail.imdb_rating;
  const hasFootnoteMeta = Boolean(detail.studio) || detail.platforms.length > 0 || showSeparateImdbFootnote;

  const metaSegments: string[] = [
    getCategoryLabel(detail.kind, detail.content_category),
    detail.release_year ? String(detail.release_year) : '',
    detail.origin_countries.length > 0 ? detail.origin_countries.slice(0, 2).join(' / ') : '',
    detail.genres.length > 0 ? detail.genres.join(' / ') : '',
    detail.runtime_minutes ? `${detail.runtime_minutes} 分钟` : '',
    detail.kind === 'series' && detail.main_episode_count > 0
      ? `${detail.main_season_count} 季 · ${detail.main_episode_count} 集`
      : '',
  ].filter(Boolean);

  return (
    <div className="relative pb-24">
      {/* Seamless Widescreen Cinema Stage */}
      <div className="relative overflow-hidden">
        {backdropCandidates.length > 0 && (
          <ResilientImage
            candidates={backdropCandidates}
            alt=""
            loading="eager"
            className={
              hasBackdrop
                ? 'absolute inset-0 h-full w-full object-cover object-[center_22%] opacity-60'
                : 'absolute inset-0 h-full w-full scale-110 object-cover object-center opacity-25 blur-3xl'
            }
            fallback={null}
          />
        )}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, rgba(8,9,12,0.96) 0%, rgba(8,9,12,0.84) 38%, rgba(8,9,12,0.44) 70%, rgba(8,9,12,0.22) 100%), linear-gradient(180deg, rgba(8,9,12,0.5) 0%, rgba(8,9,12,0.12) 42%, rgba(8,9,12,0.82) 82%, #08090C 100%)',
          }}
        />

        <div className="relative z-10 mx-auto max-w-[1400px] px-4 pb-12 pt-9 sm:px-6 lg:px-8 lg:pb-16 lg:pt-14">
          <div className="flex flex-col gap-7 md:flex-row md:items-start lg:gap-11">
            {/* Framed Cinema Poster */}
            <div className="w-44 flex-shrink-0 overflow-hidden rounded-2xl bg-[#141720] shadow-[0_28px_72px_-14px_rgba(0,0,0,0.92)] ring-1 ring-white/[0.14] sm:w-52 lg:w-[252px]">
              <div className="aspect-[2/3] w-full">
                <ResilientImage
                  candidates={posterCandidates}
                  alt={detail.title}
                  loading="eager"
                  className="h-full w-full object-cover"
                  fallback={<div className="flex h-full w-full items-center justify-center p-4 text-center text-xl font-black text-white/30">{detail.title}</div>}
                />
              </div>
            </div>

            {/* Pure Typographic Title & Action Stage */}
            <div className="min-w-0 max-w-3xl flex-1 md:pt-1">
              <h1 className="text-3xl font-bold tracking-[-0.03em] text-[#F5F5F7] sm:text-5xl lg:text-[50px] lg:leading-[1.08]">
                {detail.title}
              </h1>

              {(detail.tagline || (detail.original_title && detail.original_title !== detail.title)) && (
                <p className="mt-2 text-sm font-medium tracking-wide text-white/45">
                  {detail.tagline || detail.original_title}
                </p>
              )}

              {/* Unified Single Typographic Metadata Line (no duplicate bottom info box) */}
              <div className="tabular-nums mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13.5px] font-medium text-slate-300/90">
                {metaSegments.map((seg, idx) => (
                  <span key={`${seg}-${idx}`} className="inline-flex items-center gap-2.5">
                    {idx > 0 && <span className="text-white/25">·</span>}
                    <span>{seg}</span>
                  </span>
                ))}

                {detail.douban_rating && (
                  <span className="inline-flex items-center gap-2.5">
                    {metaSegments.length > 0 && <span className="text-white/25">·</span>}
                    <span className="rounded-md bg-emerald-400/12 px-2 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-400/20">
                      豆瓣 {detail.douban_rating.toFixed(1)}
                    </span>
                  </span>
                )}

                {detail.imdb_rating && (
                  <span className="inline-flex items-center gap-2.5">
                    {(metaSegments.length > 0 || detail.douban_rating) && <span className="text-white/25">·</span>}
                    {detail.imdb_id ? (
                      <a
                        href={`https://www.imdb.com/title/${detail.imdb_id}/`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-amber-400/12 px-2 py-0.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/20 transition hover:bg-amber-400/20"
                      >
                        IMDb {detail.imdb_rating.toFixed(1)}
                        <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                      </a>
                    ) : (
                      <span className="rounded-md bg-amber-400/12 px-2 py-0.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/20">
                        IMDb {detail.imdb_rating.toFixed(1)}
                      </span>
                    )}
                  </span>
                )}

                {detail.vote_average && !detail.douban_rating && !detail.imdb_rating && (
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    {metaSegments.length > 0 && <span className="mr-1.5 text-white/25">·</span>}
                    <Star className="h-3.5 w-3.5 fill-amber-400" />
                    {detail.vote_average.toFixed(1)}
                  </span>
                )}
              </div>

              {(detail.awards || detail.broadcast_schedule) && (
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                  {detail.awards && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-200/85">
                      <Award className="h-3.5 w-3.5 text-amber-400/90" />
                      {detail.awards}
                    </span>
                  )}
                  {detail.broadcast_schedule && (
                    <span className="inline-flex items-center gap-1.5 text-slate-300/80">
                      <Calendar className="h-3.5 w-3.5 text-slate-400" />
                      {detail.broadcast_schedule}
                    </span>
                  )}
                </div>
              )}

              {detail.overview && (
                <div className="mt-5 max-w-2xl">
                  <p className={`text-[15px] leading-[1.72] text-slate-200/85 ${overviewExpanded ? '' : 'line-clamp-3'}`}>
                    {detail.overview}
                  </p>
                  {detail.overview.length > 110 && (
                    <button
                      type="button"
                      onClick={() => setOverviewExpanded((v) => !v)}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-white/55 transition hover:text-white"
                    >
                      {overviewExpanded ? <>收起简介 <ChevronUp className="h-3 w-3" /></> : <>展开简介 <ChevronDown className="h-3 w-3" /></>}
                    </button>
                  )}
                </div>
              )}

              {detail.related_versions && detail.related_versions.length > 1 && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-white/40">同系列</span>
                  {detail.related_versions.map((ver) => (
                    <Link
                      key={ver.id}
                      to={`/media/${ver.id}`}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                        ver.is_current
                          ? 'border-white/30 bg-white/14 text-white'
                          : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{ver.title}</span>
                      <span className="text-[10.5px] text-white/55">{ver.version_badge}</span>
                    </Link>
                  ))}
                </div>
              )}

              {/* Harmonized Pill Action Bar */}
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={!effectiveItemId && !effectiveContinueState?.item_id}
                  onClick={handleHeroPlay}
                  className="inline-flex h-11 items-center gap-2.5 rounded-full bg-[#F5F5F7] px-7 text-sm font-semibold text-[#08090C] shadow-[0_10px_32px_rgba(255,255,255,0.14)] transition hover:bg-white active:scale-[0.98] disabled:opacity-40"
                >
                  <Play className="h-4 w-4 fill-[#08090C]" />
                  {effectiveContinueState ? (
                    <span>继续播放 {formatEpisodeTag(detail.kind, effectiveContinueState.season_number, effectiveContinueState.episode_number)} · {formatDurationMs(effectiveContinueState.position_ms)}</span>
                  ) : <span>立即播放</span>}
                </button>

                <div className="relative">
                  <button
                    type="button"
                    disabled={watchlistMutation.isPending}
                    onClick={() => (effectiveWatchlistStatus ? setWatchlistMenuOpen((v) => !v) : watchlistMutation.mutate('want_to_watch'))}
                    className={`inline-flex h-11 items-center gap-2 rounded-full border px-5 text-sm font-medium backdrop-blur-xl transition ${
                      effectiveWatchlistStatus
                        ? 'border-white/25 bg-white/[0.15] text-white hover:bg-white/[0.22]'
                        : 'border-white/[0.14] bg-white/[0.07] text-[#F5F5F7] hover:bg-white/[0.14]'
                    }`}
                  >
                    {effectiveWatchlistStatus ? (
                      <><BookmarkCheck className="h-4 w-4 text-white" />{getWatchlistLabel(effectiveWatchlistStatus)}<ChevronDown className="h-3.5 w-3.5 opacity-70" /></>
                    ) : <><Plus className="h-4 w-4" />加入片单</>}
                  </button>
                  {watchlistMenuOpen && effectiveWatchlistStatus && (
                    <div className="zf-glass-strong absolute left-0 top-full z-30 mt-2 w-44 rounded-2xl p-1.5 shadow-2xl">
                      {WATCHLIST_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => watchlistMutation.mutate(opt.value)}
                          className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium ${effectiveWatchlistStatus === opt.value ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/10'}`}
                        >
                          <span>{opt.label}</span>
                          {effectiveWatchlistStatus === opt.value && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </button>
                      ))}
                      <div className="my-1 border-t border-white/10" />
                      <button type="button" onClick={() => watchlistMutation.mutate(null)} className="w-full rounded-xl px-3 py-2 text-left text-xs font-medium text-rose-300 hover:bg-rose-500/15">移出片单</button>
                    </div>
                  )}
                </div>

                {/* Quiet On-Demand Source Trigger (highlights in high-contrast amber while actively searching) */}
                <button
                  type="button"
                  onClick={() => setSourceDrawerOpen((v) => !v)}
                  aria-expanded={showSourceDrawer}
                  className={`inline-flex h-11 items-center gap-2 rounded-full border px-4 text-[13px] backdrop-blur-xl transition ${
                    sourceSummary.tone === 'loading'
                      ? 'border-amber-300/80 bg-amber-400/22 font-semibold text-amber-50 shadow-[0_0_24px_rgba(251,191,36,0.28)] hover:border-amber-200 hover:bg-amber-400/30 hover:text-white'
                      : showSourceDrawer
                        ? 'border-white/25 bg-white/[0.13] font-medium text-white'
                        : 'border-white/[0.09] bg-white/[0.04] font-medium text-slate-300 hover:border-white/20 hover:bg-white/[0.09] hover:text-white'
                  }`}
                >
                  {sourceSummary.tone === 'loading' ? (
                    <Loader2 className="h-4 w-4 animate-spin text-amber-300" />
                  ) : (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        sourceSummary.tone === 'quark'
                          ? 'bg-emerald-400'
                          : sourceSummary.tone === 'standard'
                            ? 'bg-sky-400'
                            : 'bg-amber-400'
                      }`}
                    />
                  )}
                  <span>{sourceSummary.label}</span>
                  {sourceSummary.meta && (
                    <span className="tabular-nums text-xs text-white/45">{sourceSummary.meta}</span>
                  )}
                  {showSourceDrawer ? (
                    <ChevronUp
                      className={`h-3.5 w-3.5 ${sourceSummary.tone === 'loading' ? 'text-amber-200/85' : 'text-white/50'}`}
                    />
                  ) : (
                    <ChevronDown
                      className={`h-3.5 w-3.5 ${sourceSummary.tone === 'loading' ? 'text-amber-200/85' : 'text-white/50'}`}
                    />
                  )}
                </button>
              </div>

              {sourceToast && (
                <div className="mt-3 inline-flex rounded-full border border-emerald-400/25 bg-emerald-500/12 px-3.5 py-1 text-xs font-medium text-emerald-200">
                  {sourceToast}
                </div>
              )}

              {/* Expandable Source Panel (unfolds only when requested or when no sources are found) */}
              {showSourceDrawer && (
                <div className="mt-4 rounded-2xl border border-white/[0.09] bg-[#0D1017]/88 p-4 shadow-2xl backdrop-blur-2xl">
                  <SourceDock
                    variant="compact"
                    episodeCountLabel={detail.kind === 'series' ? activeSeasonCountLabel : undefined}
                    quarkSources={sourcesData?.quark_sources ?? []}
                    standardSources={rankedStandardSources}
                    selectedSourceId={selectedSourceId}
                    loading={isSearchingSources}
                    refreshing={refreshingSources}
                    speedMap={speedMap}
                    speedTesting={speedTesting}
                    hasPreviewFallback={sourcesData?.has_preview_fallback}
                    previewFallbackCount={sourcesData?.preview_fallback_count}
                    showingPreviewFallback={sourcesData?.showing_preview_fallback}
                    onLoadPreviewFallback={handleLoadPreviewFallback}
                    onSelectSource={(src: MediaSourceDto) => {
                      userPickedSourceRef.current = true;
                      setSelectedSourceId(src.id);
                    }}
                    onPlaySource={(src: MediaSourceDto) => handlePlay(effectiveItemId, src.id)}
                    onRefreshSources={() => void handleRefreshSources()}
                    onReportSource={(src: MediaSourceDto) => void handleReportSource(src)}
                    reportingSourceId={reportingSourceId}
                  />
                </div>
              )}

              {/* Quiet Typographic Footnote for Non-Duplicated Metadata Only */}
              {hasFootnoteMeta && (
                <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-white/45">
                  {detail.studio && (
                    <span>
                      出品 <span className="ml-1 text-white/70">{detail.studio}</span>
                    </span>
                  )}
                  {detail.platforms.length > 0 && (
                    <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span>上线</span>
                      {detail.platforms.map((p) => (
                        <a
                          key={`${p.platform_id}-${p.region}-${p.monetization_type}`}
                          href={p.landing_url || '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-white/70 transition hover:text-white"
                        >
                          <span>{p.name}</span>
                          {p.landing_url && <ExternalLink className="h-2.5 w-2.5 opacity-60" />}
                        </a>
                      ))}
                    </span>
                  )}
                  {showSeparateImdbFootnote && detail.imdb_id && (
                    <a
                      href={`https://www.imdb.com/title/${detail.imdb_id}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-white/60 transition hover:text-amber-300"
                    >
                      IMDb {detail.imdb_id}
                      <ExternalLink className="h-2.5 w-2.5 opacity-70" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Lower Section */}
      <div className="mx-auto mt-2 max-w-[1400px] space-y-12 px-4 sm:px-6 lg:px-8">
        {detail.kind === 'series' && (
          <section>
            <EpisodeSelector
              variant="full"
              seasons={mainSeasons}
              specials={specials}
              selectedSeasonNum={selectedSeasonNum}
              onSelectSeason={(sNum) => {
                setSelectedSeasonNum(sNum);
                setEpPage(1);
                setEpSearchInput('');
                setEpSearchDebounced('');
              }}
              pagination={pagination}
              onPageChange={(nextPage) => setEpPage(nextPage)}
              sortOrder={epOrder}
              onSortOrderChange={(nextOrder) => {
                setEpOrder(nextOrder);
                setEpPage(1);
              }}
              searchQuery={epSearchInput}
              onSearchQueryChange={setEpSearchInput}
              activeItemId={activeItem?.id ?? null}
              lastWatchedItemId={detail.continue_state?.item_id ?? null}
              backdropUrl={detail.backdrop_url}
              contentCategory={detail.content_category}
              loading={itemsLoading && !itemsData}
              pageFetching={itemsFetching && Boolean(itemsData)}
              onPlayEpisode={(ep) => handlePlay(ep.id)}
              onFocusEpisode={(ep) => setFocusedItemId(ep.id)}
            />
          </section>
        )}

        {/* Pure Cinema Poster Gallery */}
        {similarItems.length > 0 && (
          <section>
            <div className="mb-5 flex items-baseline justify-between gap-4">
              <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#F5F5F7]">
                同类精选推荐
              </h2>
              <Link
                to={`/discover?category=${encodeURIComponent(detail.content_category || 'all')}${detail.genres[0] ? `&genre=${encodeURIComponent(detail.genres[0])}` : ''}`}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-white/50 transition hover:text-white"
              >
                查看全部
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {similarItems.map((item) => (
                <PosterMediaCard key={item.id} item={item} variant="cinema" />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
