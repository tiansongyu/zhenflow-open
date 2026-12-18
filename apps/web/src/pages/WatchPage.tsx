import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDurationMs, formatEpisodeTag } from '../lib/format';
import {
  loadPlayerPrefs,
  resolveInitialAudioState,
  savePlayerPrefs,
  shouldAttemptAutoPlay,
  shouldAutoSkipIntro,
  shouldShowNextEpisodeOverlay,
} from '../lib/playerPrefs';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { pickPreferredSourceForEpisode } from '../lib/episodes';
import {
  clearPrefetchedEpisode,
  getPrefetchedEpisode,
  isMkvSource,
  isMobileWebDevice,
  isTouchDevice,
  pickSafeDefaultVariant,
  setPrefetchedEpisode,
} from '../lib/playbackAccel';
import {
  advanceFailoverQueue,
  createFailoverState,
  getFullscreenElement,
  isSameOriginStreamUrl,
  shouldReportProgress,
  toggleElementFullscreen,
  unlockScreenOrientation,
  type FailoverQueueState,
  type MediaStreamAttachment,
} from '../lib/playbackEngine';
import {
  classifyPlaybackError,
  detectPlayerCapabilities,
  getControlsHideDelayMs,
  getStagedLoadingText,
  selectNativeAudioTrack,
  shouldAutoHideControls,
  shouldPersistWatchProgress,
  shouldRevealControlsOnPointerMove,
  TOUCH_MOUSE_GUARD_MS,
  WATCH_MIN_SEC,
  type LoadingStage,
  type PlaybackHealthState,
  type PlayerInputMode,
  type RecoveryReason,
} from '../lib/playbackHealth';
import { useAuth } from '../contexts/AuthContext';
import { pickGuestDefaultSource, recordGuestProgressState, updateGuestState } from '../lib/guestStore';
import type { ItemSourcesResponse, MediaSourceDto, PlaybackPlan, StreamQualityVariant } from '../types/api';
import {
  buildVideoStyle,
  formatEpisodeDisplayLabel,
  formatShortQualityLabel,
  readAutoNextPref,
  type AspectMode,
  type HlsLevelOption,
  type HlsTrackOption,
  type OpenPopover,
  type WebkitVideoElement,
} from './watch/types';
import { WatchHeaderBar } from './watch/WatchHeaderBar';
import { WatchStageStates } from './watch/WatchStageStates';
import { WatchOverlays } from './watch/WatchOverlays';
import { WatchControlsBar } from './watch/WatchControlsBar';
import { WatchPopovers } from './watch/WatchPopovers';
import { WatchSideRail } from './watch/WatchSideRail';
import { WatchInfoSheet } from './watch/WatchInfoSheet';
import { useWatchTouchGestures } from './watch/useWatchTouchGestures';
import { useWatchSubtitles } from './watch/useWatchSubtitles';
import { useWatchCatalogData } from './watch/useWatchCatalogData';
import { useWatchStreamLifecycle } from './watch/useWatchStreamLifecycle';
import { useWatchPlatformIntegrations } from './watch/useWatchPlatformIntegrations';

export function WatchPage() {
  const { itemId } = useParams<{ itemId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const queryClient = useQueryClient();
  const {
    user,
    isGuest,
    isLoading: authLoading,
    guestState,
    openQuarkDrawer,
    preferences,
    sharedQuark,
  } = useAuth();
  const loginRedirectUrl = `/login?redirect=${encodeURIComponent(`${routerLocation.pathname}${routerLocation.search}`)}`;
  const initialPrefs = useMemo(() => loadPlayerPrefs(), []);

  const mediaId = searchParams.get('mediaId');
  const sourceIdParam = searchParams.get('sourceId') || undefined;
  const preferTierParam = searchParams.get('preferTier') || undefined;
  const preferProviderParam = searchParams.get('preferProvider') || undefined;

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const attachmentRef = useRef<MediaStreamAttachment | null>(null);

  const [plan, setPlan] = useState<PlaybackPlan | null>(null);
  const [sources, setSources] = useState<ItemSourcesResponse | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [autoNext, setAutoNext] = useState<boolean>(readAutoNextPref);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | undefined>(sourceIdParam);
  const [resolving, setResolving] = useState(true);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [nextPrefetchedId, setNextPrefetchedId] = useState<string | null>(null);
  const [nativeHlsFailed, setNativeHlsFailed] = useState(false);
  const [streamRetryNonce, setStreamRetryNonce] = useState(0);
  const [loadingStage, setLoadingStage] = useState<LoadingStage>('resolving');
  const [healthState, setHealthState] = useState<PlaybackHealthState>('resolving');
  const [errorReason, setErrorReason] = useState<RecoveryReason | undefined>(undefined);
  const [errorMediaCode, setErrorMediaCode] = useState<number | undefined>(undefined);
  const [sideRailOpen, setSideRailOpen] = useState<boolean>(false);
  const [sideRailTab, setSideRailTab] = useState<'episodes' | 'sources'>('episodes');
  const [reportingSourceId, setReportingSourceId] = useState<string | null>(null);

  const initialAudio = useMemo(
    () => resolveInitialAudioState(initialPrefs, isMobileWebDevice()),
    [initialPrefs],
  );
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [muted, setMuted] = useState<boolean>(initialAudio.muted);
  const [volume, setVolume] = useState<number>(initialAudio.volume);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [scrubberDraftSec, setScrubberDraftSec] = useState<number | null>(null);
  const [bufferedEndSec, setBufferedEndSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(initialPrefs.playbackRate);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [aspectMode, setAspectMode] = useState<AspectMode>(initialPrefs.aspectMode);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [nextItemId, setNextItemId] = useState<string | null>(null);
  const [nextEpDismissed, setNextEpDismissed] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [scrubberHover, setScrubberHover] = useState<{ pct: number; sec: number } | null>(null);
  const [videoBrightness, setVideoBrightness] = useState(1);

  const [hlsLevels, setHlsLevels] = useState<HlsLevelOption[]>([]);
  const [hlsCurrentLevel, setHlsCurrentLevel] = useState(-1);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<HlsTrackOption[]>([]);
  const [hlsAudioTrackIdx, setHlsAudioTrackIdx] = useState(0);
  const [hlsSubTracks, setHlsSubTracks] = useState<HlsTrackOption[]>([]);

  const skipIntroSec = initialPrefs.skipIntroSec;

  const failoverStateRef = useRef<FailoverQueueState>(createFailoverState());
  const reloadCountRef = useRef(0);
  const streamRefreshCountRef = useRef(0);
  const stallSinceMsRef = useRef<number | null>(null);
  const isUserSeekingRef = useRef(false);
  const isProgrammaticSeekRef = useRef(false);
  const hasAutoHiddenInitialControlsRef = useRef(false);
  const decodedFramesRef = useRef<number | null>(null);
  const playbackStartSecRef = useRef(0);
  const lastProgressTickSecRef = useRef(0);
  const sessionWatchedSecRef = useRef(0);
  const playingSinceMsRef = useRef<number | null>(null);
  const hasUserSeekedRef = useRef(false);
  const hasReportedInitialRef = useRef(false);
  const lastDispatchedRef = useRef<{ itemId: string; posMs: number; atMs: number } | null>(null);
  const scrubberDraftRef = useRef<number | null>(null);
  const heartbeatSeqRef = useRef(1);
  const lastReportedSecRef = useRef<number | null>(null);
  const currentPosMsRef = useRef(0);
  const durationMsRef = useRef(0);
  const planRef = useRef<PlaybackPlan | null>(null);
  const playbackRateRef = useRef(initialPrefs.playbackRate);
  const volumeRef = useRef(initialAudio.volume);
  const mutedRef = useRef(initialAudio.muted);
  const brightnessRef = useRef(1);
  const userPausedRef = useRef(false);
  const sourcesRef = useRef<ItemSourcesResponse | null>(null);
  const introSkippedForItemRef = useRef<string | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const controlsVisibleRef = useRef(controlsVisible);
  const playingRef = useRef(playing);
  const openPopoverRef = useRef<OpenPopover>(openPopover);
  const lastInputModeRef = useRef<PlayerInputMode>(isTouchDevice() ? 'touch' : 'mouse');
  const lastTouchAtMsRef = useRef(0);

  useEffect(() => { planRef.current = plan; }, [plan]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);
  useEffect(() => { playbackRateRef.current = playbackRate; }, [playbackRate]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => { brightnessRef.current = videoBrightness; }, [videoBrightness]);
  useEffect(() => { controlsVisibleRef.current = controlsVisible; }, [controlsVisible]);
  useEffect(() => { playingRef.current = playing; }, [playing]);
  useEffect(() => { openPopoverRef.current = openPopover; }, [openPopover]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 1600);
  }, []);

  const {
    mediaDetail,
    mediaItems,
    overviewExpanded,
    setOverviewExpanded,
    similarItems,
    watchlistStatus,
    watchlistBusy,
    itemsPageFetching,
    selectedSeasonNum,
    epOrder,
    epSearchInput,
    setEpPage,
    setEpOrder,
    setEpSearchInput,
    adjacent,
    totalSeriesEpisodes,
    isEpisodic,
    handleSelectSeason,
    handleToggleWatchlist,
  } = useWatchCatalogData({
    mediaId,
    itemId,
    isLoggedIn: Boolean(user),
    guestWatchlist: guestState.watchlist,
    showToast,
  });

  const {
    subFileInputRef,
    activeSubIdRef,
    managedSubtitles,
    activeSubId,
    activeCues,
    activeSubtitleLines,
    onlineSubsLoading,
    subLoading,
    subOffsetSec,
    subFontSize,
    subColor,
    subBg,
    subPos,
    setSubFontSize,
    setSubColor,
    setSubBg,
    setSubPos,
    adjustSubOffset,
    selectSubtitleTrack,
    handleLocalSubtitleUpload,
  } = useWatchSubtitles({
    itemId,
    planSubtitles: plan?.subtitles,
    hlsSubTracks,
    attachmentRef,
    currentTimeSec,
    initialPrefs,
    aspectMode,
    showToast,
  });

  const effectiveNextItemId = adjacent.next?.id ?? nextItemId;

  const toggleAutoNext = useCallback(() => {
    setAutoNext((cur) => {
      const next = !cur;
      try { localStorage.setItem('zf_auto_next', next ? '1' : '0'); } catch { /* ignore */ }
      showToast(next ? '已开启自动连播' : '已关闭自动连播');
      return next;
    });
  }, [showToast]);

  const navigateToEpisode = useCallback(
    (targetItemId: string) => {
      setAutoNextCountdown(null);
      setOpenPopover(null);
      const qs = new URLSearchParams();
      if (mediaId) qs.set('mediaId', mediaId);
      const curSource = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])].find(
        (s) => s.id === activeSourceId,
      );
      const tier = curSource?.source_tier ?? preferTierParam;
      const provider = curSource?.provider_slug ?? preferProviderParam;
      if (tier) qs.set('preferTier', tier);
      if (provider) qs.set('preferProvider', provider);
      const queryStr = qs.toString();
      navigate(`/watch/${targetItemId}${queryStr ? `?${queryStr}` : ''}`);
    },
    [mediaId, sources, activeSourceId, preferTierParam, preferProviderParam, navigate],
  );

  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      if (effectiveNextItemId) navigateToEpisode(effectiveNextItemId);
      else setAutoNextCountdown(null);
      return;
    }
    const t = window.setTimeout(() => setAutoNextCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [autoNextCountdown, effectiveNextItemId, navigateToEpisode]);

  const flushPlayingElapsed = useCallback(() => {
    if (playingSinceMsRef.current !== null) {
      const elapsedSec = Math.max(0, (Date.now() - playingSinceMsRef.current) / 1000);
      // Cap single-span accumulation in case browser suspended the tab while playing.
      if (elapsedSec > 0 && elapsedSec < 60) {
        sessionWatchedSecRef.current = Math.max(sessionWatchedSecRef.current, elapsedSec);
      }
      playingSinceMsRef.current = null;
    }
  }, []);

  const sendHeartbeat = useCallback(async (force = false, opts?: { keepalive?: boolean }) => {
    if (!itemId) return;
    const p = planRef.current;
    if (!p || p.delivery_mode !== 'direct_stream') return;

    // Sample live video element when attached (readyState > 0); fall back to ref during post-destroy unmount.
    const v = videoRef.current;
    const livePosMs =
      v && v.readyState > 0 && Number.isFinite(v.currentTime) && v.currentTime > 0
        ? Math.floor(v.currentTime * 1000)
        : Math.floor(currentPosMsRef.current);
    const liveDurMs =
      v && v.readyState > 0 && Number.isFinite(v.duration) && v.duration > 0
        ? Math.floor(v.duration * 1000)
        : Math.floor(durationMsRef.current);

    const posMs = Math.max(0, livePosMs);
    const durMs = Math.max(1000, liveDurMs);
    const posSec = posMs / 1000;
    const durSec = durMs / 1000;

    // Combine timeupdate-accumulated duration with live wall-clock playback duration so
    // closing the page right after ~1–2s of playback is always counted accurately.
    const livePlayingSpanSec =
      playingSinceMsRef.current !== null
        ? Math.min(60, Math.max(0, (Date.now() - playingSinceMsRef.current) / 1000))
        : 0;
    const effectiveWatchedSec = Math.max(sessionWatchedSecRef.current, livePlayingSpanSec);

    if (
      !shouldPersistWatchProgress({
        positionSec: posSec,
        durationSec: durSec,
        sessionWatchedSec: effectiveWatchedSec,
        hasRenderedFrame: (decodedFramesRef.current ?? 1) > 0,
        userSeeked: hasUserSeekedRef.current,
      })
    ) return;
    if (
      !shouldReportProgress({
        positionSec: posSec,
        lastReportedSec: lastReportedSecRef.current,
        minPositionSec: WATCH_MIN_SEC,
        minDeltaSec: 0,
        force,
      })
    ) return;

    // Deduplicate immediate visibilitychange(hidden) + pagehide double-fire at the same position.
    const nowMs = Date.now();
    const prevDispatch = lastDispatchedRef.current;
    if (
      opts?.keepalive &&
      prevDispatch &&
      prevDispatch.itemId === itemId &&
      Math.abs(prevDispatch.posMs - posMs) < 250 &&
      nowMs - prevDispatch.atMs < 1500
    ) {
      return;
    }

    hasReportedInitialRef.current = true;
    lastReportedSecRef.current = posSec;
    lastDispatchedRef.current = { itemId, posMs, atMs: nowMs };

    if (!user) {
      if (mediaDetail || mediaId) {
        updateGuestState((prev) =>
          recordGuestProgressState(prev, {
            media_id: mediaDetail?.id || mediaId || '',
            playable_item_id: itemId,
            position_ms: posMs,
            duration_ms: durMs,
            source_id: p.source_id,
            source_tier: p.source_tier,
            media_title: mediaDetail?.title || p.raw_source_name || '正在播放',
            poster_url: mediaDetail?.poster_url ?? null,
            backdrop_url: mediaDetail?.backdrop_url ?? null,
            still_url: adjacent.current?.still_url ?? null,
            kind: mediaDetail?.kind ?? 'movie',
            content_category: mediaDetail?.content_category ?? 'movie',
            season_number: adjacent.current?.season_number ?? 1,
            episode_number: adjacent.current?.episode_number ?? 1,
            item_title: adjacent.current?.title ?? null,
          }),
        );
      }
      return;
    }
    const seq = heartbeatSeqRef.current++;
    try {
      const res = await api.reportProgress(
        itemId,
        {
          position_ms: posMs,
          duration_ms: durMs,
          source_id: p.source_id,
          client_request_id: `${p.session_id}:seq:${seq}`,
        },
        opts,
      );
      if (res?.next_item_id) setNextItemId(res.next_item_id);
      if (!opts?.keepalive) {
        void queryClient.invalidateQueries({ queryKey: ['history'] });
        void queryClient.invalidateQueries({ queryKey: ['home'] });
      }
    } catch { /* non-blocking */ }
  }, [itemId, user, mediaDetail, mediaId, adjacent.current, queryClient]);

  const resolveStream = useCallback(async (targetSourceId?: string, preserveSec?: number) => {
    if (!itemId) return;
    if (preserveSec !== undefined && preserveSec > 1) pendingSeekSecRef.current = preserveSec;
    setResolving(true);
    setResolveError(null);
    setErrorReason(undefined);
    setErrorMediaCode(undefined);
    setLoadingStage('resolving');
    setHealthState('resolving');
    setActiveVariantId(null);
    setNativeHlsFailed(false);
    streamRefreshCountRef.current = 0;
    const stageTimer = window.setTimeout(() => setLoadingStage('transferring'), 1600);
    try {
      const res = await api.resolvePlayback({ item_id: itemId, source_id: targetSourceId });
      setPlan(res);
      setActiveSourceId(res.source_id);
      const safeVar = pickSafeDefaultVariant(res.quality_variants, res.url);
      setActiveVariantId(safeVar?.id ?? res.quality_variants?.find((v) => v.url === res.url)?.id ?? null);
      setLoadingStage('connecting');
      setHealthState('loading');
      if ((res.delivery_mode === 'bind_quark_required' || res.requires_quark_bind) && user) {
        openQuarkDrawer(() => void resolveStream(targetSourceId, preserveSec));
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '播放解析失败，请切换片源或检查夸克网盘绑定';
      if (isMobileWebDevice() && /mkv/i.test(msg)) {
        const curSrcs = sourcesRef.current;
        const step = advanceFailoverQueue({
          state: failoverStateRef.current,
          currentSourceId: targetSourceId,
          variants: [],
          sources: [...(curSrcs?.quark_sources ?? []), ...(curSrcs?.standard_sources ?? [])],
          sourcePredicate: (s) => !isMkvSource(s),
        });
        failoverStateRef.current = step.nextState;
        if (step.action === 'switch_source') {
          showToast('当前片源为 MKV 原盘，已自动切换手机兼容线路');
          window.clearTimeout(stageTimer);
          void resolveStream(step.source.id, preserveSec);
          return;
        }
      }
      setHealthState('failed');
      setResolveError(msg);
    } finally {
      window.clearTimeout(stageTimer);
      setResolving(false);
    }
  }, [itemId, user, openQuarkDrawer, showToast]);

  // Reset per-episode state & load sources/playback plan
  useEffect(() => {
    if (!itemId) return;
    let cancelled = false;
    setNextItemId(null);
    setNextPrefetchedId(null);
    setNextEpDismissed(false);
    setAutoNextCountdown(null);
    hasAutoHiddenInitialControlsRef.current = false;
    isProgrammaticSeekRef.current = false;
    isUserSeekingRef.current = false;

    const nextAudio = resolveInitialAudioState(loadPlayerPrefs(), isMobileWebDevice());
    volumeRef.current = nextAudio.volume;
    mutedRef.current = nextAudio.muted;
    setVolume(nextAudio.volume);
    setMuted(nextAudio.muted);
    if (videoRef.current) {
      videoRef.current.defaultMuted = nextAudio.muted;
      videoRef.current.muted = nextAudio.muted;
      videoRef.current.volume = nextAudio.volume;
    }

    setNativeHlsFailed(false);
    setStreamRetryNonce(0);
    setErrorReason(undefined);
    setErrorMediaCode(undefined);
    userPausedRef.current = false;
    introSkippedForItemRef.current = null;
    failoverStateRef.current = createFailoverState();
    reloadCountRef.current = 0;
    streamRefreshCountRef.current = 0;
    stallSinceMsRef.current = null;
    decodedFramesRef.current = null;
    sessionWatchedSecRef.current = 0;
    playingSinceMsRef.current = null;
    hasUserSeekedRef.current = false;
    hasReportedInitialRef.current = false;
    lastDispatchedRef.current = null;
    lastProgressTickSecRef.current = 0;
    currentPosMsRef.current = 0;
    lastReportedSecRef.current = null;
    heartbeatSeqRef.current = 1;
    pendingSeekSecRef.current = null;

    const prefetched = getPrefetchedEpisode(itemId);
    if (prefetched && (!sourceIdParam || prefetched.plan.source_id === sourceIdParam)) {
      clearPrefetchedEpisode(itemId);
      setSources(prefetched.sources);
      setSourcesLoading(false);
      setPlan(prefetched.plan);
      setActiveSourceId(prefetched.plan.source_id);
      const safeVar = pickSafeDefaultVariant(prefetched.plan.quality_variants, prefetched.plan.url);
      setActiveVariantId(safeVar?.id ?? prefetched.plan.quality_variants?.find((v) => v.url === prefetched.plan.url)?.id ?? null);
      setResolving(false);
      setResolveError(null);
      return () => { cancelled = true; };
    }

    if (!sourceIdParam && authLoading) return () => { cancelled = true; };

    setSourcesLoading(true);
    const loadSources = () =>
      api.getItemSources(itemId)
        .then((res) => { if (!cancelled) setSources(res); return res; })
        .catch(() => { if (!cancelled) setSources(null); return null; })
        .finally(() => { if (!cancelled) setSourcesLoading(false); });

    if (sourceIdParam) {
      void loadSources();
      void resolveStream(sourceIdParam);
    } else if (preferTierParam || preferProviderParam) {
      setResolving(true);
      void loadSources().then((res) => {
        if (cancelled) return;
        const picked = res
          ? pickPreferredSourceForEpisode(res.quark_sources, res.standard_sources, {
              preferredSourceId: res.preferred_source_id,
              preferTier: preferTierParam,
              preferProvider: preferProviderParam,
            })
          : null;
        void resolveStream(picked?.id);
      });
    } else if (isGuest && !sharedQuark.enabled) {
      setResolving(true);
      void loadSources().then((res) => {
        if (cancelled) return;
        void resolveStream(res ? pickGuestDefaultSource(res.quark_sources, res.standard_sources)?.id : undefined);
      });
    } else {
      void loadSources();
      void resolveStream(undefined);
    }

    return () => { cancelled = true; };
  }, [itemId, sourceIdParam, preferTierParam, preferProviderParam, isGuest, authLoading, sharedQuark.enabled, resolveStream]);

  // Background next-episode prefetcher after 10s of smooth playback
  useEffect(() => {
    if (!effectiveNextItemId || !playing || nextPrefetchedId === effectiveNextItemId) return;
    if (getPrefetchedEpisode(effectiveNextItemId)) { setNextPrefetchedId(effectiveNextItemId); return; }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const nextSources = await api.getItemSources(effectiveNextItemId);
        if (cancelled) return;
        const curSource = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])].find((s) => s.id === activeSourceId);
        const picked = pickPreferredSourceForEpisode(nextSources.quark_sources, nextSources.standard_sources, {
          preferredSourceId: nextSources.preferred_source_id,
          preferTier: curSource?.source_tier ?? preferTierParam,
          preferProvider: curSource?.provider_slug ?? preferProviderParam,
        });
        const nextPlan = await api.resolvePlayback({ item_id: effectiveNextItemId, source_id: picked?.id });
        if (cancelled || nextPlan.delivery_mode !== 'direct_stream' || !nextPlan.url) return;
        setPrefetchedEpisode(effectiveNextItemId, nextSources, nextPlan);
        setNextPrefetchedId(effectiveNextItemId);
        if (nextPlan.protocol === 'hls' || nextPlan.url.toLowerCase().includes('.m3u8')) {
          void fetch(nextPlan.url, { credentials: 'include' }).catch(() => {});
        }
      } catch { /* non-blocking background prefetch */ }
    }, 10_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [effectiveNextItemId, playing, nextPrefetchedId, sources, activeSourceId, preferTierParam, preferProviderParam]);

  const activeStream = useMemo(() => {
    if (!plan || plan.delivery_mode !== 'direct_stream') return null;
    const variant = activeVariantId ? plan.quality_variants?.find((v) => v.id === activeVariantId) : undefined;
    const url = variant?.url ?? plan.url;
    if (!url) return null;
    return {
      url,
      protocol: variant?.protocol ?? plan.protocol ?? (url.toLowerCase().includes('.m3u8') ? 'hls' : 'http_range'),
      qualityLabel: variant?.label ?? plan.selected_quality,
      directCdn: Boolean(variant?.direct_cdn),
      isSameOrigin: isSameOriginStreamUrl(url),
    };
  }, [plan, activeVariantId]);

  useWatchStreamLifecycle({
    videoRef,
    attachmentRef,
    plan,
    activeStream,
    activeVariantId,
    nativeHlsFailed,
    streamRetryNonce,
    sources,
    itemId,
    isLoggedIn: Boolean(user),
    pendingSeekSecRef,
    decodedFramesRef,
    playbackStartSecRef,
    stallSinceMsRef,
    isUserSeekingRef,
    isProgrammaticSeekRef,
    userPausedRef,
    playbackRateRef,
    volumeRef,
    mutedRef,
    activeSubIdRef,
    failoverStateRef,
    reloadCountRef,
    streamRefreshCountRef,
    resolveStream,
    showToast,
    setHlsLevels,
    setHlsCurrentLevel,
    setHlsAudioTracks,
    setHlsAudioTrackIdx,
    setHlsSubTracks,
    setVideoDims,
    setLoadingStage,
    setHealthState,
    setBuffering,
    setActiveVariantId,
    setStreamRetryNonce,
    setNativeHlsFailed,
    setErrorReason,
    setErrorMediaCode,
    setResolveError,
  });

  const caps = useMemo(() => detectPlayerCapabilities(videoRef.current), [activeStream]);
  useEffect(() => { setSideRailTab(isEpisodic ? 'episodes' : 'sources'); }, [isEpisodic]);
  useEffect(() => { setSideRailOpen(false); }, [mediaId]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) { window.clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
  }, []);

  const setControlsShown = useCallback((next: boolean) => {
    controlsVisibleRef.current = next;
    setControlsVisible(next);
  }, []);

  const revealControls = useCallback((interactiveHold = false) => {
    setControlsShown(true);
    clearHideTimer();
    if (!shouldAutoHideControls(lastInputModeRef.current)) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (playingRef.current && !openPopoverRef.current && shouldAutoHideControls(lastInputModeRef.current)) {
        setControlsShown(false);
      }
    }, getControlsHideDelayMs(false, interactiveHold));
  }, [clearHideTimer, setControlsShown]);

  const ensurePlayingIfBuffered = useCallback(() => {
    const v = videoRef.current;
    if (!v || !shouldAttemptAutoPlay({
      userPaused: userPausedRef.current,
      isPaused: v.paused,
      isEnded: v.ended,
      isUserSeeking: isUserSeekingRef.current,
    })) return;
    v.defaultMuted = mutedRef.current;
    v.volume = volumeRef.current;
    v.muted = mutedRef.current;
    v.play().catch(() => {
      // Keep full volume and show controls so user can start playback with sound on one click.
      setControlsShown(true);
    });
  }, [setControlsShown]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      userPausedRef.current = false;
      v.defaultMuted = mutedRef.current;
      v.muted = mutedRef.current;
      v.volume = volumeRef.current;
      v.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      v.pause();
    }
  }, []);

  const seekBy = useCallback((deltaSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    const dur = Number.isFinite(v.duration) ? v.duration : durationSec;
    const next = Math.max(0, Math.min(dur || 99999, v.currentTime + deltaSec));
    v.currentTime = next;
    setCurrentTimeSec(next);
    currentPosMsRef.current = next * 1000;
    playbackStartSecRef.current = next;
    hasUserSeekedRef.current = true;
    stallSinceMsRef.current = null;
    showToast(`${deltaSec > 0 ? '快进' : '快退'} ${Math.abs(deltaSec)} 秒`);
    void sendHeartbeat(true);
  }, [durationSec, sendHeartbeat, showToast]);

  const applyPlaybackRate = useCallback((rate: number) => {
    setPlaybackRate(rate);
    playbackRateRef.current = rate;
    savePlayerPrefs({ playbackRate: rate });
    if (videoRef.current) videoRef.current.playbackRate = rate;
    showToast(`倍速：${rate}x`);
  }, [showToast]);

  const applyVolume = useCallback((nextVol: number, toast = true) => {
    const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
    volumeRef.current = clamped;
    mutedRef.current = clamped === 0;
    setVolume(clamped);
    setMuted(clamped === 0);
    savePlayerPrefs({ volume: clamped, muted: clamped === 0 });
    if (videoRef.current) {
      videoRef.current.defaultMuted = clamped === 0;
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
    if (toast) showToast(`音量 ${Math.round(clamped * 100)}%`);
  }, [showToast]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    mutedRef.current = next;
    setMuted(next);
    savePlayerPrefs({ muted: next });
    if (videoRef.current) {
      videoRef.current.defaultMuted = next;
      videoRef.current.muted = next;
    }
    showToast(next ? '已静音' : `音量 ${Math.round(volume * 100)}%`);
  }, [muted, volume, showToast]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    const v = videoRef.current as WebkitVideoElement | null;
    if (!el) return;
    if (webFullscreen && !getFullscreenElement()) {
      setWebFullscreen(false);
      unlockScreenOrientation();
      return;
    }
    if (getFullscreenElement()) {
      await toggleElementFullscreen(el, false);
      return;
    }
    if (v?.webkitDisplayingFullscreen && v.webkitExitFullscreen) {
      try { v.webkitExitFullscreen(); } catch { /* ignore */ }
      return;
    }
    if (await toggleElementFullscreen(el, true, { lockLandscapeOnTouch: true })) return;
    if (activeSubId && activeCues.length > 0) {
      setWebFullscreen(true);
      showToast('已进入全屏模式（保留外挂字幕）');
      return;
    }
    if (v?.webkitEnterFullscreen) {
      try { v.webkitEnterFullscreen(); return; } catch { /* fall through */ }
    }
    setWebFullscreen(true);
  }, [webFullscreen, activeSubId, activeCues.length, showToast]);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch { showToast('当前浏览器不支持画中画'); }
  }, [showToast]);

  const toggleAirPlay = useCallback(() => {
    const v = videoRef.current as WebkitVideoElement | null;
    if (v && typeof v.webkitShowPlaybackTargetPicker === 'function') {
      try { v.webkitShowPlaybackTargetPicker(); } catch { showToast('AirPlay 设备选择器不可用'); }
    }
  }, [showToast]);

  const anyFullscreen = isFullscreen || webFullscreen;

  const {
    gestureSeekPreview,
    doubleTapFeedback,
    longPressSpeedActive,
    gestureVerticalHud,
    handleVideoTouchStart,
    handleVideoTouchMove,
    finishTouchGesture,
  } = useWatchTouchGestures({
    containerRef, videoRef, durationSec, anyFullscreen, playbackRateRef, volumeRef, brightnessRef,
    controlsVisibleRef, openPopoverRef, isUserSeekingRef, currentPosMsRef, playbackStartSecRef,
    stallSinceMsRef, lastInputModeRef, lastTouchAtMsRef, clearHideTimer, setControlsShown,
    setOpenPopover, setCurrentTimeSec, setVolume, setMuted,
    setVideoBrightness, seekBy, togglePlay,
  });

  useWatchPlatformIntegrations({
    videoRef,
    userPausedRef,
    canMediaSession: caps.canMediaSession,
    canWakeLock: caps.canWakeLock,
    activeStreamKey: activeStream?.url ?? null,
    mediaDetail,
    currentEpisode: adjacent.current,
    prevEpisode: adjacent.prev,
    effectiveNextItemId,
    playing,
    durationSec,
    currentTimeSec,
    playbackRate,
    volume,
    webFullscreen,
    isEpisodic,
    activeSubId,
    managedSubtitles,
    setIsFullscreen,
    setWebFullscreen,
    setOpenPopover,
    setAutoNextCountdown,
    togglePlay,
    seekBy,
    applyVolume,
    toggleMute,
    toggleFullscreen,
    applyPlaybackRate,
    selectSubtitleTrack,
    revealControls,
    navigateToEpisode,
    sendHeartbeat,
  });

  const handleSwitchSource = (src: MediaSourceDto) => {
    const keepSec = videoRef.current?.currentTime ?? currentTimeSec;
    setOpenPopover(null);
    setActiveSourceId(src.id);
    const next = new URLSearchParams(searchParams);
    next.set('sourceId', src.id);
    setSearchParams(next, { replace: true });
    showToast(`切换片源并续播 ${formatDurationMs(keepSec * 1000)}`);
    void resolveStream(src.id, keepSec);
  };

  const handleReportWrongSource = async (src: MediaSourceDto) => {
    if (!itemId || reportingSourceId) return;
    if (!user) { showToast('请先登录账号后再反馈异常片源'); return; }
    setReportingSourceId(src.id);
    try {
      const res = await api.reportSource(src.id, 'wrong_match');
      showToast(res.message || '已屏蔽该异常片源');
      const fresh = await api.getItemSources(itemId, false);
      setSources(fresh);
      const nextList = [...fresh.quark_sources, ...fresh.standard_sources];
      if (src.id === activeSourceId && nextList.length > 0) {
        handleSwitchSource(nextList.find((s) => s.id === fresh.preferred_source_id) ?? nextList[0]);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '屏蔽片源失败');
    } finally {
      setReportingSourceId(null);
    }
  };

  const handleSwitchQuarkVariant = (variant: StreamQualityVariant) => {
    pendingSeekSecRef.current = videoRef.current?.currentTime ?? currentTimeSec;
    setActiveVariantId(variant.id);
    setOpenPopover(null);
    showToast(`切换画质：${variant.label}`);
  };

  const handleSwitchHlsLevel = (levelIdx: number) => {
    const hls = attachmentRef.current?.hls;
    if (!hls) return;
    hls.currentLevel = levelIdx;
    setHlsCurrentLevel(levelIdx);
    setOpenPopover(null);
    showToast(levelIdx === -1 ? '画质：自动适配' : `画质：${hlsLevels.find((l) => l.index === levelIdx)?.label ?? `Level ${levelIdx}`}`);
  };

  const handleSwitchAudioTrack = (trackIdx: number) => {
    const hls = attachmentRef.current?.hls;
    if (hls) hls.audioTrack = trackIdx;
    else if (!selectNativeAudioTrack(videoRef.current, trackIdx)) return;
    setHlsAudioTrackIdx(trackIdx);
    showToast(`音轨：${hlsAudioTracks.find((a) => a.index === trackIdx)?.name ?? trackIdx}`);
  };

  const allSources = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])];

  const currentQualityBadge = useMemo(() => {
    if (activeVariantId && plan?.quality_variants) {
      const v = plan.quality_variants.find((q) => q.id === activeVariantId);
      if (v) return v.label;
    }
    if (hlsLevels.length > 1) {
      if (hlsCurrentLevel === -1) return videoDims ? `自动 ${videoDims.h}p` : '自动画质';
      const lvl = hlsLevels.find((l) => l.index === hlsCurrentLevel);
      if (lvl) return lvl.height ? `${lvl.height}p` : lvl.label;
    }
    if (videoDims && videoDims.h > 0) {
      return videoDims.h >= 2100 ? '4K' : videoDims.h >= 1400 ? '2K' : videoDims.h >= 1000 ? '1080p' : videoDims.h >= 700 ? '720p' : `${videoDims.h}p`;
    }
    return plan?.selected_quality || '画质';
  }, [activeVariantId, plan, hlsLevels, hlsCurrentLevel, videoDims]);

  const videoStyle = useMemo(() => buildVideoStyle(aspectMode, videoBrightness), [aspectMode, videoBrightness]);

  const watchDocTitle = useMemo(() => {
    if (!mediaDetail) return '正在播放';
    const ep = adjacent.current ? formatEpisodeTag(mediaDetail.kind, adjacent.current.season_number, adjacent.current.episode_number) : '';
    return ep ? `${mediaDetail.title} · ${ep}` : mediaDetail.title;
  }, [mediaDetail, adjacent.current]);
  useDocumentTitle(watchDocTitle);

  const showNextEpisodePill = shouldShowNextEpisodeOverlay({
    currentSec: currentTimeSec,
    durationSec,
    hasNextEpisode: Boolean(effectiveNextItemId),
    dismissed: nextEpDismissed,
    hasCountdown: autoNextCountdown !== null,
  });

  const displayTimeSec = scrubberDraftSec ?? currentTimeSec;
  const bufferedPct = durationSec > 0 ? Math.min(100, (bufferedEndSec / durationSec) * 100) : 0;
  const playedPct = durationSec > 0 ? Math.min(100, (displayTimeSec / durationSec) * 100) : 0;

  const commitScrubberSeek = (explicitSec?: number) => {
    const target = explicitSec ?? scrubberDraftRef.current;
    scrubberDraftRef.current = null;
    setScrubberDraftSec(null);
    isUserSeekingRef.current = false;
    if (target === null || !Number.isFinite(target)) return;
    const v = videoRef.current;
    if (!v) return;
    const clamped = Math.max(0, Math.min(durationSec || target, target));
    v.currentTime = clamped;
    setCurrentTimeSec(clamped);
    currentPosMsRef.current = clamped * 1000;
    playbackStartSecRef.current = clamped;
    hasUserSeekedRef.current = true;
    stallSinceMsRef.current = null;
    revealControls(true);
    void sendHeartbeat(true);
  };

  const togglePop = (p: OpenPopover) => { setOpenPopover((cur) => (cur === p ? null : p)); revealControls(true); };
  const overlayControlsShown = controlsVisible || Boolean(openPopover);
  const shortQualityBadge = formatShortQualityLabel(currentQualityBadge);
  const hasSideRailContent = isEpisodic || allSources.length > 0;
  const showDesktopSideRail = sideRailOpen && !anyFullscreen && hasSideRailContent;
  const activeSourceObj = allSources.find((s) => s.id === activeSourceId) ?? null;
  const stableFallbackSource = (sources?.standard_sources ?? []).find((s) => s.id !== activeSourceId) ?? null;
  const compatVariant = (plan?.quality_variants ?? []).find(
    (v) => v.id !== activeVariantId && (v.protocol === 'hls' || v.url.toLowerCase().includes('.m3u8')),
  ) ?? null;
  const isQuarkActive = plan?.source_tier === 'quark_premium' || activeSourceObj?.source_tier === 'quark_premium';
  const stagedLoading = getStagedLoadingText(loadingStage, Boolean(isQuarkActive));
  const diagnosedError = resolveError
    ? classifyPlaybackError(resolveError, { isQuark: Boolean(isQuarkActive), mediaErrorCode: errorMediaCode, reason: errorReason })
    : null;
  const episodeDisplayLabel = formatEpisodeDisplayLabel(mediaDetail, adjacent.current, isEpisodic);
  const handleBackNav = () => (mediaId ? navigate(`/media/${mediaId}`) : navigate(-1));
  const hasNonDirectStage =
    resolving ||
    Boolean(resolveError && diagnosedError) ||
    plan?.delivery_mode === 'bind_quark_required' ||
    Boolean(plan?.requires_quark_bind) ||
    plan?.delivery_mode === 'external_player_only' ||
    plan?.delivery_mode === 'external_platform';

  return (
    <div className="min-h-[100dvh] w-full bg-[#0A0B0E] pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:mx-auto sm:min-h-0 sm:max-w-[1480px] sm:bg-transparent sm:px-6 sm:py-5 lg:px-8">
      <input ref={subFileInputRef} type="file" accept=".srt,.vtt,.ass,.ssa" onChange={handleLocalSubtitleUpload} className="hidden" />

      <WatchHeaderBar
        mediaDetail={mediaDetail}
        episodeDisplayLabel={episodeDisplayLabel}
        plan={plan}
        shortQualityBadge={shortQualityBadge}
        isEpisodic={isEpisodic}
        autoNext={autoNext}
        prevItemId={adjacent.prev?.id ?? null}
        nextItemId={effectiveNextItemId}
        nextPrefetchedId={nextPrefetchedId}
        sourcesCount={allSources.length}
        hasSideRailContent={hasSideRailContent}
        sideRailOpen={sideRailOpen}
        onBack={handleBackNav}
        onToggleAutoNext={toggleAutoNext}
        onNavigateEpisode={navigateToEpisode}
        onOpenSources={() => togglePop('source')}
        onToggleSideRail={() => setSideRailOpen((cur) => !cur)}
      />

      <div className={showDesktopSideRail ? 'xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-5' : ''}>
        <div className={anyFullscreen ? '' : 'sticky top-0 z-40 bg-black pt-[env(safe-area-inset-top,0px)] sm:static sm:z-auto sm:bg-transparent sm:pt-0'}>
          <div
            ref={containerRef}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse') {
                if (Date.now() - lastTouchAtMsRef.current >= TOUCH_MOUSE_GUARD_MS) lastInputModeRef.current = 'mouse';
              } else {
                lastInputModeRef.current = 'touch';
                lastTouchAtMsRef.current = Date.now();
                clearHideTimer();
              }
            }}
            onPointerMove={(e) => {
              if (!shouldRevealControlsOnPointerMove(e.pointerType, Date.now(), lastTouchAtMsRef.current)) return;
              lastInputModeRef.current = 'mouse';
              revealControls(false);
            }}
            className={`zf-player-shell ${
              webFullscreen
                ? 'zf-web-fullscreen'
                : isFullscreen
                  ? 'relative flex h-[100dvh] w-screen items-center justify-center bg-black'
                  : 'relative aspect-video w-full overflow-hidden bg-black sm:rounded-2xl sm:border sm:border-white/10 sm:shadow-2xl'
            }`}
          >
            {hasNonDirectStage ? (
              <WatchStageStates
                resolving={resolving}
                stagedLoading={stagedLoading}
                resolveError={resolveError}
                diagnosedError={diagnosedError}
                plan={plan}
                isLoggedIn={Boolean(user)}
                isQuarkActive={Boolean(isQuarkActive)}
                loginRedirectUrl={loginRedirectUrl}
                compatVariant={compatVariant}
                stableFallbackSource={stableFallbackSource}
                firstStandardSource={sources?.standard_sources?.[0] ?? null}
                activeSourceObj={activeSourceObj}
                reportingSourceId={reportingSourceId}
                onRetry={() => {
                  reloadCountRef.current = 0;
                  failoverStateRef.current = createFailoverState();
                  void resolveStream(activeSourceId, currentTimeSec > 2 ? currentTimeSec : undefined);
                }}
                onSwitchCompatVariant={(v) => { setResolveError(null); handleSwitchQuarkVariant(v); }}
                onSwitchSource={handleSwitchSource}
                onOpenSources={() => setOpenPopover('source')}
                onReportSource={(src) => void handleReportWrongSource(src)}
                onOpenQuarkDrawer={() => openQuarkDrawer(() => void resolveStream(activeSourceId))}
              />
            ) : (
              <>
                <div
                  className="flex h-full w-full items-center justify-center"
                  onTouchStart={handleVideoTouchStart}
                  onTouchMove={handleVideoTouchMove}
                  onTouchEnd={finishTouchGesture}
                  onTouchCancel={() => finishTouchGesture(undefined)}
                  onPointerUp={(e) => {
                    if (e.pointerType !== 'mouse' || Date.now() - lastTouchAtMsRef.current < TOUCH_MOUSE_GUARD_MS) return;
                    lastInputModeRef.current = 'mouse';
                    if (openPopoverRef.current) setOpenPopover(null);
                    else togglePlay();
                  }}
                  onDoubleClick={() => {
                    if (lastInputModeRef.current === 'touch' || Date.now() - lastTouchAtMsRef.current < TOUCH_MOUSE_GUARD_MS) return;
                    void toggleFullscreen();
                  }}
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    preload="auto"
                    onPlay={() => {
                      setPlaying(true);
                      playingRef.current = true;
                      setBuffering(false);
                      if (videoRef.current) lastProgressTickSecRef.current = videoRef.current.currentTime;
                      if (shouldAutoHideControls(lastInputModeRef.current) && controlsVisibleRef.current) revealControls(false);
                    }}
                    onPause={() => {
                      flushPlayingElapsed();
                      setPlaying(false);
                      playingRef.current = false;
                      stallSinceMsRef.current = null;
                      clearHideTimer();
                      setControlsShown(true);
                      void sendHeartbeat(true);
                    }}
                    onWaiting={() => {
                      flushPlayingElapsed();
                      setBuffering(true);
                      setHealthState('buffering');
                      if (stallSinceMsRef.current === null) stallSinceMsRef.current = Date.now();
                    }}
                    onStalled={() => { if (stallSinceMsRef.current === null) stallSinceMsRef.current = Date.now(); }}
                    onLoadedData={ensurePlayingIfBuffered}
                    onCanPlay={() => { setBuffering(false); stallSinceMsRef.current = null; ensurePlayingIfBuffered(); }}
                    onCanPlayThrough={() => { setBuffering(false); stallSinceMsRef.current = null; ensurePlayingIfBuffered(); }}
                    onPlaying={() => {
                      if (playingSinceMsRef.current === null) playingSinceMsRef.current = Date.now();
                      setBuffering(false);
                      setHealthState('playing');
                      stallSinceMsRef.current = null;
                      if (!hasAutoHiddenInitialControlsRef.current && !openPopoverRef.current) {
                        hasAutoHiddenInitialControlsRef.current = true;
                        clearHideTimer();
                        hideTimerRef.current = window.setTimeout(() => {
                          if (playingRef.current && !openPopoverRef.current) setControlsShown(false);
                        }, 900);
                      }
                    }}
                    onSeeking={() => { if (!isProgrammaticSeekRef.current) isUserSeekingRef.current = true; }}
                    onSeeked={() => {
                      const wasUserSeek = !isProgrammaticSeekRef.current;
                      isProgrammaticSeekRef.current = false;
                      isUserSeekingRef.current = false;
                      stallSinceMsRef.current = null;
                      if (videoRef.current) {
                        playbackStartSecRef.current = videoRef.current.currentTime;
                        lastProgressTickSecRef.current = videoRef.current.currentTime;
                        currentPosMsRef.current = videoRef.current.currentTime * 1000;
                      }
                      if (wasUserSeek) {
                        hasUserSeekedRef.current = true;
                        void sendHeartbeat(true);
                      }
                      ensurePlayingIfBuffered();
                    }}
                    onTimeUpdate={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      const nowSec = v.currentTime;
                      const delta = nowSec - lastProgressTickSecRef.current;
                      if (!v.paused && delta > 0 && delta <= 3) sessionWatchedSecRef.current += delta;
                      lastProgressTickSecRef.current = nowSec;
                      setCurrentTimeSec(nowSec);
                      currentPosMsRef.current = nowSec * 1000;
                      if (v.buffered.length > 0) setBufferedEndSec(v.buffered.end(v.buffered.length - 1));
                      // Bilibili-style immediate initial checkpoint as soon as real playback crosses 0.5s
                      if (
                        !hasReportedInitialRef.current &&
                        !v.paused &&
                        shouldPersistWatchProgress({
                          positionSec: nowSec,
                          durationSec: Number.isFinite(v.duration) ? v.duration : durationSec,
                          sessionWatchedSec: sessionWatchedSecRef.current,
                          userSeeked: hasUserSeekedRef.current,
                        })
                      ) {
                        void sendHeartbeat(true);
                      }
                      if (
                        itemId &&
                        shouldAutoSkipIntro({
                          enabled: preferences.auto_skip_intro,
                          isEpisodic,
                          alreadySkipped: introSkippedForItemRef.current === itemId,
                          currentSec: nowSec,
                          durationSec: Number.isFinite(v.duration) ? v.duration : durationSec,
                          skipIntroSec,
                        })
                      ) {
                        introSkippedForItemRef.current = itemId;
                        v.currentTime = skipIntroSec;
                        setCurrentTimeSec(skipIntroSec);
                        currentPosMsRef.current = skipIntroSec * 1000;
                        playbackStartSecRef.current = skipIntroSec;
                        showToast(`已自动跳过片头 (+${skipIntroSec}s)`);
                      }
                    }}
                    onProgress={() => {
                      const v = videoRef.current;
                      if (v && v.buffered.length > 0) setBufferedEndSec(v.buffered.end(v.buffered.length - 1));
                    }}
                    onLoadedMetadata={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      setDurationSec(v.duration || 0);
                      durationMsRef.current = (v.duration || 0) * 1000;
                      v.playbackRate = playbackRateRef.current;
                      v.defaultMuted = mutedRef.current;
                      v.volume = volumeRef.current;
                      v.muted = mutedRef.current;
                      if (v.videoWidth > 0 && v.videoHeight > 0) setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                    }}
                    onResize={() => {
                      const v = videoRef.current;
                      if (v && v.videoWidth > 0 && v.videoHeight > 0) setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                    }}
                    onEnded={() => {
                      flushPlayingElapsed();
                      setPlaying(false);
                      playingRef.current = false;
                      clearHideTimer();
                      setControlsShown(true);
                      void sendHeartbeat(true);
                      if (autoNext && effectiveNextItemId) setAutoNextCountdown(3);
                    }}
                    playsInline
                    webkit-playsinline="true"
                    x-webkit-airplay="allow"
                    crossOrigin={activeStream?.isSameOrigin ? 'anonymous' : undefined}
                    style={videoStyle}
                    className="h-full w-full cursor-pointer select-none"
                  />
                </div>

                <WatchOverlays
                  anyFullscreen={anyFullscreen}
                  overlayControlsShown={overlayControlsShown}
                  watchDocTitle={watchDocTitle}
                  canAirPlay={caps.canAirPlay}
                  buffering={buffering}
                  openPopover={openPopover}
                  playing={playing}
                  healthState={healthState}
                  loadingStage={loadingStage}
                  stagedLoading={stagedLoading}
                  toastMsg={toastMsg}
                  gestureVerticalHud={gestureVerticalHud}
                  longPressSpeedActive={longPressSpeedActive}
                  doubleTapFeedback={doubleTapFeedback}
                  gestureSeekPreview={gestureSeekPreview}
                  durationSec={durationSec}
                  activeSubtitleLines={activeSubtitleLines}
                  subFontSize={subFontSize}
                  subColor={subColor}
                  subBg={subBg}
                  subPos={subPos}
                  showNextEpisodePill={showNextEpisodePill}
                  autoNextCountdown={autoNextCountdown}
                  effectiveNextItemId={effectiveNextItemId}
                  nextEpisode={adjacent.next}
                  onToggleFullscreen={() => void toggleFullscreen()}
                  onBackNav={handleBackNav}
                  onToggleAirPlay={toggleAirPlay}
                  onOpenSettings={() => togglePop('settings')}
                  onSeekBy={(delta) => { seekBy(delta); revealControls(); }}
                  onTogglePlay={() => { togglePlay(); revealControls(); }}
                  onNavigateEpisode={navigateToEpisode}
                  onDismissNextPill={() => setNextEpDismissed(true)}
                  onCancelAutoNext={() => setAutoNextCountdown(null)}
                />

                <WatchControlsBar
                  anyFullscreen={anyFullscreen}
                  overlayControlsShown={overlayControlsShown}
                  playing={playing}
                  muted={muted}
                  volume={volume}
                  displayTimeSec={displayTimeSec}
                  durationSec={durationSec}
                  bufferedPct={bufferedPct}
                  playedPct={playedPct}
                  scrubberHover={scrubberHover}
                  isEpisodic={isEpisodic}
                  skipIntroSec={skipIntroSec}
                  effectiveNextItemId={effectiveNextItemId}
                  openPopover={openPopover}
                  activeSubId={activeSubId}
                  shortQualityBadge={shortQualityBadge}
                  playbackRate={playbackRate}
                  canAirPlay={caps.canAirPlay}
                  canPiP={caps.canPiP}
                  webFullscreen={webFullscreen}
                  onSetScrubberHover={setScrubberHover}
                  onScrubberStart={() => { isUserSeekingRef.current = true; revealControls(true); }}
                  onScrubberChange={(t) => {
                    if (isUserSeekingRef.current) {
                      scrubberDraftRef.current = t;
                      setScrubberDraftSec(t);
                      revealControls(true);
                    } else {
                      commitScrubberSeek(t);
                    }
                  }}
                  onScrubberCommit={() => commitScrubberSeek()}
                  onScrubberBlur={() => { if (scrubberDraftRef.current !== null) commitScrubberSeek(); }}
                  onTogglePlay={() => { togglePlay(); revealControls(true); }}
                  onSeekBy={(delta) => { seekBy(delta); revealControls(true); }}
                  onToggleMute={() => { toggleMute(); revealControls(true); }}
                  onApplyVolume={(v) => applyVolume(v, false)}
                  onTogglePopover={togglePop}
                  onNavigateNext={() => { if (effectiveNextItemId) navigateToEpisode(effectiveNextItemId); }}
                  onToggleAirPlay={toggleAirPlay}
                  onTogglePiP={() => void togglePiP()}
                  onToggleWebFullscreen={() => setWebFullscreen((v) => !v)}
                  onToggleFullscreen={() => void toggleFullscreen()}
                />
              </>
            )}

            {!anyFullscreen && (resolving || Boolean(resolveError) || (plan && plan.delivery_mode !== 'direct_stream')) && (
              <button
                type="button"
                onClick={handleBackNav}
                aria-label="返回"
                className="absolute left-3 top-2.5 z-30 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/95 backdrop-blur-xl sm:hidden"
              >
                <ArrowLeft className="h-[18px] w-[18px]" />
              </button>
            )}

            <WatchPopovers
              openPopover={openPopover}
              anyFullscreen={anyFullscreen}
              playbackRate={playbackRate}
              videoDims={videoDims}
              plan={plan}
              activeVariantId={activeVariantId}
              hlsLevels={hlsLevels}
              hlsCurrentLevel={hlsCurrentLevel}
              allSources={allSources}
              sourcesLoading={sourcesLoading}
              activeSourceId={activeSourceId}
              reportingSourceId={reportingSourceId}
              managedSubtitles={managedSubtitles}
              activeSubId={activeSubId}
              onlineSubsLoading={onlineSubsLoading}
              subLoading={subLoading}
              subOffsetSec={subOffsetSec}
              subFontSize={subFontSize}
              subColor={subColor}
              subBg={subBg}
              subPos={subPos}
              aspectMode={aspectMode}
              hlsAudioTracks={hlsAudioTracks}
              hlsAudioTrackIdx={hlsAudioTrackIdx}
              mediaDetail={mediaDetail}
              mediaItems={mediaItems}
              isEpisodic={isEpisodic}
              selectedSeasonNum={selectedSeasonNum}
              epOrder={epOrder}
              epSearchInput={epSearchInput}
              itemsPageFetching={itemsPageFetching}
              activeItemId={itemId ?? null}
              onClose={() => setOpenPopover(null)}
              onApplyPlaybackRate={applyPlaybackRate}
              onSwitchQuarkVariant={handleSwitchQuarkVariant}
              onSwitchHlsLevel={handleSwitchHlsLevel}
              onSwitchSource={handleSwitchSource}
              onReportSource={(src) => void handleReportWrongSource(src)}
              onTriggerLocalSubUpload={() => subFileInputRef.current?.click()}
              onSelectSubtitleTrack={(id) => void selectSubtitleTrack(id)}
              onAdjustSubOffset={adjustSubOffset}
              onChangeSubFontSize={setSubFontSize}
              onChangeSubColor={setSubColor}
              onChangeSubBg={setSubBg}
              onChangeSubPos={setSubPos}
              onChangeAspectMode={(mode, label) => { setAspectMode(mode); showToast(`画面比例：${label}`); }}
              onSwitchAudioTrack={handleSwitchAudioTrack}
              onSelectSeason={handleSelectSeason}
              onPageChange={setEpPage}
              onSortOrderChange={(nextOrder) => { setEpOrder(nextOrder); setEpPage(1); }}
              onSearchQueryChange={setEpSearchInput}
              onPlayEpisode={(ep) => navigateToEpisode(ep.id)}
            />
          </div>
        </div>

        {showDesktopSideRail && (
          <WatchSideRail
            isEpisodic={isEpisodic}
            sideRailTab={sideRailTab}
            totalSeriesEpisodes={totalSeriesEpisodes}
            allSources={allSources}
            sourcesLoading={sourcesLoading}
            mediaDetail={mediaDetail}
            mediaItems={mediaItems}
            selectedSeasonNum={selectedSeasonNum}
            epOrder={epOrder}
            epSearchInput={epSearchInput}
            itemsPageFetching={itemsPageFetching}
            activeItemId={itemId ?? null}
            plan={plan}
            activeVariantId={activeVariantId}
            activeSourceId={activeSourceId}
            reportingSourceId={reportingSourceId}
            onChangeTab={setSideRailTab}
            onSelectSeason={handleSelectSeason}
            onPageChange={setEpPage}
            onSortOrderChange={(nextOrder) => { setEpOrder(nextOrder); setEpPage(1); }}
            onSearchQueryChange={setEpSearchInput}
            onPlayEpisode={(ep) => navigateToEpisode(ep.id)}
            onSwitchQuarkVariant={handleSwitchQuarkVariant}
            onSwitchSource={handleSwitchSource}
            onReportSource={(src) => void handleReportWrongSource(src)}
          />
        )}
      </div>

      <WatchInfoSheet
        mediaId={mediaId}
        mediaDetail={mediaDetail}
        mediaItems={mediaItems}
        plan={plan}
        episodeDisplayLabel={episodeDisplayLabel}
        shortQualityBadge={shortQualityBadge}
        isEpisodic={isEpisodic}
        showDesktopSideRail={showDesktopSideRail}
        effectiveNextItemId={effectiveNextItemId}
        nextPrefetchedId={nextPrefetchedId}
        sourcesCount={allSources.length}
        playbackRate={playbackRate}
        activeSubId={activeSubId}
        watchlistStatus={watchlistStatus}
        watchlistBusy={watchlistBusy}
        autoNext={autoNext}
        overviewExpanded={overviewExpanded}
        similarItems={similarItems}
        selectedSeasonNum={selectedSeasonNum}
        epOrder={epOrder}
        epSearchInput={epSearchInput}
        itemsPageFetching={itemsPageFetching}
        activeItemId={itemId ?? null}
        onNavigateEpisode={navigateToEpisode}
        onTogglePopover={togglePop}
        onToggleWatchlist={() => void handleToggleWatchlist()}
        onToggleAutoNext={toggleAutoNext}
        onToggleOverview={() => setOverviewExpanded((v) => !v)}
        onSelectSeason={handleSelectSeason}
        onPageChange={setEpPage}
        onSortOrderChange={(nextOrder) => { setEpOrder(nextOrder); setEpPage(1); }}
        onSearchQueryChange={setEpSearchInput}
        onPlayEpisode={(ep) => navigateToEpisode(ep.id)}
      />
    </div>
  );
}
