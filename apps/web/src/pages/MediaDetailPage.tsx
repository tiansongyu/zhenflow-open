import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, BookmarkCheck, Calendar, ChevronDown, ChevronRight, ChevronUp, ExternalLink, Film,
  Play, Plus, Sparkles, Star, Tv, Zap,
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
  buildImageCandidates, formatDurationMs, formatEpisodeTag, getAvatarGradient,
  getBestRating, getCategoryLabel, getWatchlistLabel,
} from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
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
const ROLE_LABELS: Record<string, string> = { director: '导演', writer: '编剧', voice_actor: '声优' };

export function MediaDetailPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, isGuest, guestState, preferences } = useAuth();
  const preview = (location.state as { preview?: MediaCard } | null)?.preview ?? null;

  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [watchlistMenuOpen, setWatchlistMenuOpen] = useState(false);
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

  // Reset episode pagination state when switching to a different title
  useEffect(() => {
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

  const { data: detail, isLoading: detailLoading, isError: detailError } = useQuery({
    queryKey: ['media', id, preferences.preferred_locale],
    queryFn: () => api.getMediaDetail(id!, preferences.preferred_locale),
    enabled: Boolean(id),
  });

  useDocumentTitle(detail?.title || preview?.title || '影片详情');

  const { data: similarCatalog } = useQuery({
    queryKey: ['media-similar', detail?.content_category, detail?.genres?.[0]],
    queryFn: () =>
      api.getCatalog({
        category: detail?.content_category || 'all',
        genre: detail?.genres?.[0] || undefined,
        sort: 'popularity',
        limit: 13,
        offset: 0,
      }),
    enabled: Boolean(detail),
    staleTime: 180_000,
  });

  const similarItems = useMemo(
    () => (similarCatalog?.items ?? []).filter((m) => m.id !== detail?.id).slice(0, 12),
    [similarCatalog?.items, detail?.id],
  );

  const locateTargetId =
    selectedSeasonNum === null && epPage === undefined && !epSearchDebounced
      ? detail?.continue_state?.item_id ?? undefined
      : undefined;

  const {
    data: itemsData,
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
    enabled: Boolean(id) && Boolean(detail),
    placeholderData: keepPreviousData,
  });

  const mainSeasons = useMemo(
    () => (itemsData?.seasons ?? []).filter((s) => s.season_number >= 1).sort((a, b) => a.season_number - b.season_number),
    [itemsData],
  );
  const specials = itemsData?.specials ?? [];
  const pagination = itemsData?.pagination ?? null;

  useEffect(() => {
    if (!detail || !itemsData) return;
    if (detail.kind === 'movie') {
      setFocusedItemId(detail.default_item_id || itemsData.seasons[0]?.items[0]?.id || itemsData.specials[0]?.id || null);
      return;
    }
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

  const { data: sourcesData, isLoading: sourcesLoading, refetch: refetchSources } = useQuery({
    queryKey: ['item-sources', effectiveItemId, includePreview],
    queryFn: () => api.getItemSources(effectiveItemId!, false, includePreview),
    enabled: Boolean(effectiveItemId),
  });

  useEffect(() => {
    userPickedSourceRef.current = false;
    setIncludePreview(false);
  }, [effectiveItemId]);

  useEffect(() => {
    if (!effectiveItemId || !sourcesData || sourcesData.quark_sources.length >= 3) return;
    const delays = [5000, 12000, 22000];
    const timers = delays.map((ms) => window.setTimeout(() => void refetchSources(), ms));
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [effectiveItemId, sourcesData?.quark_sources.length, refetchSources]);

  // Client-side real-CDN bandwidth probing for standard lines (modeled after tv.nspojie.com _speedTestCaiji):
  // Probes top 4 standard lines sequentially using a tiny 192 KB sample and immediately aborts when user hits Play.
  useEffect(() => {
    speedProbeAbortRef.current?.abort();
    const standards = (sourcesData?.standard_sources ?? []).filter((s) => Boolean(s.probe_url)).slice(0, 4);
    if (standards.length < 2) {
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
  }, [effectiveItemId, sourcesData?.standard_sources, isGuest]);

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
      if (isGuest) {
        return pickGuestDefaultSource(sourcesData.quark_sources, sourcesData.standard_sources)?.id;
      }
      return (all.find((s) => s.id === sourcesData.preferred_source_id) ?? all[0])?.id;
    });
  }, [sourcesData, isGuest]);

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
      const previewBg = buildImageCandidates(preview.backdrop_url, preview.poster_url, 1280);
      const previewPoster = buildImageCandidates(preview.poster_url, preview.backdrop_url, 480);
      const previewRating = getBestRating(preview);
      return (
        <div className="relative pb-20">
          <div className="relative overflow-hidden border-b border-white/8">
            {previewBg.length > 0 && (
              <ResilientImage
                candidates={previewBg}
                alt=""
                loading="eager"
                className="absolute inset-0 h-full w-full scale-105 object-cover object-top opacity-35 blur-[2px]"
                fallback={null}
              />
            )}
            <div className="absolute inset-0" style={{ background: 'linear-gradient(90deg, rgba(8,9,12,0.98) 0%, rgba(8,9,12,0.88) 55%, rgba(8,9,12,0.65) 100%), linear-gradient(180deg, rgba(8,9,12,0.65) 0%, #08090C 100%)' }} />
            <div className="relative z-10 mx-auto max-w-[1480px] px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
              <div className="flex flex-col gap-6 md:flex-row md:items-start lg:gap-9">
                <div className="w-40 flex-shrink-0 overflow-hidden rounded-2xl border border-white/20 bg-[#141720] shadow-2xl sm:w-48 lg:w-56">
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
                <div className="min-w-0 flex-1 space-y-3">
                  <span className="inline-block rounded-md border border-[#6E8EFB]/45 bg-[#6E8EFB]/18 px-2.5 py-0.5 text-xs font-bold text-indigo-200">
                    {getCategoryLabel(preview.kind, preview.content_category)}
                  </span>
                  <h1 className="text-3xl font-black tracking-tight text-white sm:text-4xl lg:text-5xl">{preview.title}</h1>
                  <div className="tabular-nums flex flex-wrap items-center gap-2.5 text-xs font-medium text-slate-300 sm:text-sm">
                    {preview.release_year && <span>{preview.release_year}</span>}
                    {preview.genres.length > 0 && <><span className="text-slate-600">·</span><span>{preview.genres.join(' / ')}</span></>}
                    {previewRating && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300">
                        {previewRating.label} {previewRating.score}
                      </span>
                    )}
                  </div>
                  <div className="space-y-2 pt-2">
                    <div className="h-3.5 w-3/4 animate-pulse rounded bg-white/10" />
                    <div className="h-3.5 w-1/2 animate-pulse rounded bg-white/8" />
                  </div>
                  <div className="flex gap-3 pt-3">
                    <div className="h-11 w-32 animate-pulse rounded-xl bg-white/20" />
                    <div className="h-11 w-28 animate-pulse rounded-xl bg-white/10" />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="mx-auto mt-7 max-w-[1480px] space-y-6 px-4 sm:px-6 lg:px-8">
            <div className="h-28 animate-pulse rounded-2xl bg-[#141720]" />
            <div className="h-44 animate-pulse rounded-2xl bg-[#141720]" />
          </div>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-[1480px] space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-6 md:flex-row">
          <div className="aspect-[2/3] w-44 flex-shrink-0 animate-pulse rounded-2xl bg-[#141720] sm:w-52" />
          <div className="flex-1 space-y-3 pt-2">
            <div className="h-5 w-24 animate-pulse rounded-md bg-[#141720]" />
            <div className="h-10 w-2/3 animate-pulse rounded-xl bg-[#141720]" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-[#141720]" />
            <div className="h-20 w-full max-w-2xl animate-pulse rounded-xl bg-[#141720]" />
            <div className="flex gap-3 pt-2">
              <div className="h-11 w-32 animate-pulse rounded-xl bg-[#141720]" />
              <div className="h-11 w-28 animate-pulse rounded-xl bg-[#141720]" />
            </div>
          </div>
        </div>
        <div className="h-36 animate-pulse rounded-2xl bg-[#141720]" />
      </div>
    );
  }
  if (detailError || !detail) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <Film className="mx-auto h-12 w-12 text-slate-500" />
        <h2 className="mt-4 text-lg font-bold text-white">未找到该影视作品</h2>
        <Link to="/" className="mt-5 inline-block rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C]">返回首页</Link>
      </div>
    );
  }

  const orderedCredits = [...detail.credits.filter((c) => c.role === 'director'), ...detail.credits.filter((c) => c.role !== 'director')];
  const activeSeasonTotal =
    selectedSeasonNum === 0
      ? pagination?.specials_count ?? specials.length
      : mainSeasons.find((s) => s.season_number === selectedSeasonNum)?.episode_count ??
        pagination?.total_items ??
        activeItems.length;
  const activeSeasonCountLabel = activeSeasonTotal > 0 ? `${activeSeasonTotal}集` : undefined;

  const backdropCandidates = buildImageCandidates(detail.backdrop_url, detail.poster_url, 1280);
  const posterCandidates = buildImageCandidates(detail.poster_url, detail.backdrop_url, 480);

  return (
    <div className="relative pb-20">
      {/* Immersive Backdrop Header */}
      <div className="relative overflow-hidden border-b border-white/8">
        {backdropCandidates.length > 0 && (
          <ResilientImage
            candidates={backdropCandidates}
            alt=""
            loading="eager"
            className="absolute inset-0 h-full w-full scale-105 object-cover object-top opacity-35 blur-[2px]"
            fallback={null}
          />
        )}
        <div className="absolute inset-0" style={{ background: 'linear-gradient(90deg, rgba(8,9,12,0.98) 0%, rgba(8,9,12,0.88) 55%, rgba(8,9,12,0.65) 100%), linear-gradient(180deg, rgba(8,9,12,0.65) 0%, #08090C 100%)' }} />

        <div className="relative z-10 mx-auto max-w-[1480px] px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
          <div className="flex flex-col gap-6 md:flex-row md:items-start lg:gap-9">
            <div className="w-40 flex-shrink-0 overflow-hidden rounded-2xl border border-white/20 bg-[#141720] shadow-2xl sm:w-48 lg:w-56">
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

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-[#6E8EFB]/45 bg-[#6E8EFB]/18 px-2.5 py-0.5 text-xs font-bold text-indigo-200">
                  {getCategoryLabel(detail.kind, detail.content_category)}
                </span>
                {detail.source_summary.quark_count > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-950/80 px-2.5 py-0.5 text-xs font-bold text-emerald-300">
                    <Zap className="h-3 w-3 fill-emerald-300" /> {detail.source_summary.quark_count} 个夸克高速源
                  </span>
                )}
                {detail.kind === 'series' && detail.main_episode_count > 0 && (
                  <span className="tabular-nums rounded-md border border-white/15 bg-white/8 px-2.5 py-0.5 text-xs font-semibold text-slate-200">
                    {detail.main_season_count} 季 · 共 {detail.main_episode_count} 集正片
                  </span>
                )}
                {detail.studio && <span className="rounded-md border border-white/12 bg-white/6 px-2.5 py-0.5 text-xs font-medium text-slate-300">{detail.studio}</span>}
              </div>

              <div className="mt-3 flex flex-wrap items-baseline gap-3">
                <h1 className="text-3xl font-black tracking-tight text-white sm:text-4xl lg:text-5xl">{detail.title}</h1>
                {detail.original_title && detail.original_title !== detail.title && (
                  <span className="text-sm font-semibold tracking-wider text-slate-400">{detail.original_title}</span>
                )}
              </div>

              <div className="tabular-nums mt-3 flex flex-wrap items-center gap-3 text-xs font-medium text-slate-300 sm:text-sm">
                {detail.release_year && <span>{detail.release_year}</span>}
                {detail.origin_countries.length > 0 && <><span className="text-slate-600">·</span><span>{detail.origin_countries.slice(0, 2).join(' / ')}</span></>}
                {detail.genres.length > 0 && <><span className="text-slate-600">·</span><span>{detail.genres.join(' / ')}</span></>}
                {detail.runtime_minutes && <><span className="text-slate-600">·</span><span>{detail.runtime_minutes} 分钟</span></>}
                {detail.douban_rating && <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300">评分 {detail.douban_rating.toFixed(1)}</span>}
                {detail.imdb_rating && <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300">IMDb {detail.imdb_rating.toFixed(1)}</span>}
                {detail.vote_average && !detail.douban_rating && !detail.imdb_rating && (
                  <span className="inline-flex items-center gap-1 text-amber-300"><Star className="h-3.5 w-3.5 fill-amber-400" />{detail.vote_average.toFixed(1)}</span>
                )}
              </div>

              {detail.related_versions && detail.related_versions.length > 1 && (
                <div className="mt-3.5 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold tracking-wide text-slate-400">不同版本 / 同系列:</span>
                  {detail.related_versions.map((ver) => (
                    <Link
                      key={ver.id}
                      to={`/media/${ver.id}`}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                        ver.is_current
                          ? 'border-[#6E8EFB] bg-[#6E8EFB]/22 text-white shadow-[0_0_12px_rgba(110,142,251,0.22)]'
                          : 'border-white/12 bg-white/5 text-slate-300 hover:border-white/30 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{ver.title}</span>
                      <span className="rounded bg-black/35 px-1.5 py-0.5 text-[10px] font-medium text-amber-200/90">
                        {ver.version_badge}
                      </span>
                    </Link>
                  ))}
                </div>
              )}

              {detail.awards && <div className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-200/90"><Award className="h-3.5 w-3.5 text-amber-400" />{detail.awards}</div>}
              {detail.broadcast_schedule && <div className="mt-2 inline-flex items-center gap-1.5 text-xs text-[#6E8EFB]"><Calendar className="h-3.5 w-3.5" />{detail.broadcast_schedule}</div>}

              {detail.overview && (
                <div className="mt-3 max-w-3xl">
                  <p className={`text-sm leading-relaxed text-slate-200/90 ${overviewExpanded ? '' : 'line-clamp-3'}`}>{detail.overview}</p>
                  {detail.overview.length > 110 && (
                    <button type="button" onClick={() => setOverviewExpanded((v) => !v)} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[#6E8EFB] hover:underline">
                      {overviewExpanded ? <>收起简介 <ChevronUp className="h-3 w-3" /></> : <>展开完整简介 <ChevronDown className="h-3 w-3" /></>}
                    </button>
                  )}
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <button type="button" disabled={!effectiveItemId && !effectiveContinueState?.item_id} onClick={handleHeroPlay}
                  className="inline-flex items-center gap-2.5 rounded-xl bg-white px-6 py-3 text-sm font-extrabold text-[#08090C] shadow-xl transition hover:scale-[1.02] hover:bg-slate-100 disabled:opacity-40">
                  <Play className="h-4 w-4 fill-[#08090C]" />
                  {effectiveContinueState ? (
                    <span>继续播放 {formatEpisodeTag(detail.kind, effectiveContinueState.season_number, effectiveContinueState.episode_number)} · {formatDurationMs(effectiveContinueState.position_ms)}</span>
                  ) : <span>立即播放</span>}
                </button>

                <div className="relative">
                  <button type="button" disabled={watchlistMutation.isPending}
                    onClick={() => (effectiveWatchlistStatus ? setWatchlistMenuOpen((v) => !v) : watchlistMutation.mutate('want_to_watch'))}
                    className={`inline-flex items-center gap-2 rounded-xl border px-5 py-3 text-sm font-bold backdrop-blur-md transition ${effectiveWatchlistStatus ? 'border-[#6E8EFB]/60 bg-[#6E8EFB]/25 text-indigo-100 hover:bg-[#6E8EFB]/35' : 'border-white/20 bg-white/10 text-white hover:bg-white/18'}`}>
                    {effectiveWatchlistStatus ? (
                      <><BookmarkCheck className="h-4 w-4 text-[#6E8EFB]" />已加入片单 · {getWatchlistLabel(effectiveWatchlistStatus)}<ChevronDown className="h-3.5 w-3.5" /></>
                    ) : <><Plus className="h-4 w-4" />加入片单</>}
                  </button>
                  {watchlistMenuOpen && effectiveWatchlistStatus && (
                    <div className="zf-glass-strong absolute left-0 top-full z-30 mt-2 w-44 rounded-xl p-1.5 shadow-2xl">
                      {WATCHLIST_OPTIONS.map((opt) => (
                        <button key={opt.value} type="button" onClick={() => watchlistMutation.mutate(opt.value)}
                          className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold ${effectiveWatchlistStatus === opt.value ? 'bg-[#6E8EFB]/25 text-white' : 'text-slate-300 hover:bg-white/10'}`}>
                          <span>{opt.label}</span>
                          {effectiveWatchlistStatus === opt.value && <span className="h-1.5 w-1.5 rounded-full bg-[#6E8EFB]" />}
                        </button>
                      ))}
                      <div className="my-1 border-t border-white/10" />
                      <button type="button" onClick={() => watchlistMutation.mutate(null)} className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-rose-300 hover:bg-rose-500/15">移出片单</button>
                    </div>
                  )}
                </div>
              </div>

              {/* Unified Calm Source Selector inside Hero for both Movies and Series */}
              <div className="mt-6">
                <SourceDock
                  variant="compact"
                  episodeCountLabel={detail.kind === 'series' ? activeSeasonCountLabel : undefined}
                  quarkSources={sourcesData?.quark_sources ?? []}
                  standardSources={rankedStandardSources}
                  selectedSourceId={selectedSourceId}
                  loading={sourcesLoading}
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
                {sourceToast && (
                  <div className="mt-2 rounded-lg border border-emerald-400/30 bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-200">
                    {sourceToast}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Lower Section */}
      <div className="mx-auto mt-7 max-w-[1480px] space-y-10 px-4 sm:px-6 lg:px-8">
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

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="zf-glass rounded-2xl p-5 lg:col-span-8">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-white">主创与演职阵容</h2>
              {orderedCredits.length > 0 && (
                <span className="text-[11px] text-slate-400">点击主创查看全部作品</span>
              )}
            </div>
            {orderedCredits.length === 0 ? (
              <p className="text-xs text-slate-400">暂无演职员信息</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                {orderedCredits.slice(0, 12).map((p) => (
                  <Link
                    key={`${p.person_id}-${p.role}`}
                    to={`/search?q=${encodeURIComponent(p.name)}`}
                    className="group flex items-center gap-3 rounded-xl border border-white/8 bg-white/4 p-2.5 transition hover:border-[#6E8EFB]/50 hover:bg-white/[0.08]"
                  >
                    {p.avatar_url ? (
                      <ResilientImage
                        candidates={buildImageCandidates(p.avatar_url, null, 120)}
                        alt={p.name}
                        className="h-11 w-11 flex-shrink-0 rounded-full object-cover ring-1 ring-white/10"
                        fallback={<div className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${getAvatarGradient(p.name)} text-sm font-black text-white`}>{p.name.slice(0, 1)}</div>}
                      />
                    ) : (
                      <div className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${getAvatarGradient(p.name)} text-sm font-black text-white`}>{p.name.slice(0, 1)}</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-bold text-white group-hover:text-[#93B4FF]">{p.name}</div>
                      <div className="truncate text-[11px] text-slate-400">{ROLE_LABELS[p.role] ?? '主演'}{p.character_name ? ` · 饰 ${p.character_name}` : ''}</div>
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-white" />
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-5 lg:col-span-4">
            {detail.platforms.length > 0 && (
              <div className="zf-glass rounded-2xl p-5">
                <h2 className="mb-3 text-base font-bold text-white">上线平台</h2>
                <div className="flex flex-wrap gap-2">
                  {detail.platforms.map((p) => (
                    <a key={`${p.platform_id}-${p.region}-${p.monetization_type}`} href={p.landing_url || '#'} target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/6 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-[#6E8EFB]/60 hover:text-white">
                      <Tv className="h-3.5 w-3.5 text-[#6E8EFB]" />
                      <span>{p.name}</span>
                      <span className="rounded bg-white/10 px-1 py-0.5 text-[10px] text-slate-400">{p.region}</span>
                      {p.landing_url && <ExternalLink className="h-3 w-3 text-slate-400" />}
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div className="zf-glass rounded-2xl p-5">
              <h2 className="mb-3 text-base font-bold text-white">影片信息</h2>
              <dl className="space-y-2 text-xs">
                {detail.release_year && <div className="flex justify-between gap-2"><dt className="text-slate-400">上映年份</dt><dd className="tabular-nums font-semibold text-slate-200">{detail.release_year}</dd></div>}
                {detail.origin_countries.length > 0 && <div className="flex justify-between gap-2"><dt className="text-slate-400">制片国家/地区</dt><dd className="font-semibold text-slate-200">{detail.origin_countries.slice(0, 3).join(' / ')}</dd></div>}
                {detail.studio && <div className="flex justify-between gap-2"><dt className="text-slate-400">出品方</dt><dd className="truncate font-semibold text-slate-200">{detail.studio}</dd></div>}
                {detail.runtime_minutes && <div className="flex justify-between gap-2"><dt className="text-slate-400">片长</dt><dd className="tabular-nums font-semibold text-slate-200">{detail.runtime_minutes} 分钟</dd></div>}
                {detail.imdb_id && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-400">IMDb</dt>
                    <dd>
                      <a
                        href={`https://www.imdb.com/title/${detail.imdb_id}/`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-amber-300 hover:underline"
                      >
                        {detail.imdb_id}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </section>
        </div>

        {/* Similar Recommendations */}
        {similarItems.length > 0 && (
          <section className="border-t border-white/8 pt-8">
            <div className="mb-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#6E8EFB]" />
                <h2 className="text-lg font-extrabold text-white">同类精选推荐</h2>
              </div>
              <Link
                to={`/discover?category=${encodeURIComponent(detail.content_category || 'all')}${detail.genres[0] ? `&genre=${encodeURIComponent(detail.genres[0])}` : ''}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400 hover:text-white"
              >
                查看更多
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {similarItems.map((item) => (
                <PosterMediaCard key={item.id} item={item} />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
