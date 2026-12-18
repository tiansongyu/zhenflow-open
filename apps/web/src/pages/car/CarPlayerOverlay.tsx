import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowLeft, FastForward, Layers, Loader2, Maximize2, Minimize2,
  Pause, Play, Rewind, SkipBack, SkipForward, X,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import {
  filterCarPlayableVariants,
  filterCarSourcesResponse,
  isHighBitrateLabel,
  pickCarSafeVariant,
} from '../../lib/playbackAccel';
import {
  advanceFailoverQueue,
  attachMediaStream,
  clampResumePosition,
  createFailoverState,
  getFullscreenElement,
  getVariantKey,
  isCarPlayableSource,
  isCarPlayableVariant,
  isSameOriginStreamUrl,
  markSourceTried,
  resetTriedVariants,
  shouldReportProgress,
  toggleElementFullscreen,
  type FailoverQueueState,
  type MediaStreamAttachment,
} from '../../lib/playbackEngine';
import { clampCarSeekTime, formatCarMediaTime, formatCarSourcePill } from '../../lib/carNav';
import { WATCH_MIN_SEC } from '../../lib/playbackHealth';
import { pickGuestDefaultSource, recordGuestProgressState, updateGuestState } from '../../lib/guestStore';
import { useAuth } from '../../contexts/AuthContext';
import type {
  ClientCaps, MediaDetail, MediaSourceDto, PlayableItemDto, PlaybackPlan, StreamQualityVariant,
} from '../../types/api';

const HUD_AUTO_HIDE_MS = 3500;
const CAR_PLAYBACK_CAPS: ClientCaps = {
  platform: 'web',
  max_height: 1080,
  video_codecs: ['h264', 'hevc'],
  audio_codecs: ['aac', 'mp3'],
  supports_custom_headers: false,
  supports_external_player: false,
};

interface CarPlayerOverlayProps {
  detail: MediaDetail;
  episodes: PlayableItemDto[];
  initialItem: PlayableItemDto;
  initialSourceId?: string | null;
  initialTier?: 'quark_premium' | 'standard';
  initialQuarkSources?: MediaSourceDto[];
  initialStandardSources?: MediaSourceDto[];
  initialFilteredOutCount?: number;
  onClose: () => void;
  onRequireQuarkBind: () => void;
  onEpisodeChanged?: (item: PlayableItemDto) => void;
  onToast: (msg: string) => void;
}

export function CarPlayerOverlay({
  detail,
  episodes,
  initialItem,
  initialSourceId,
  initialTier,
  initialQuarkSources,
  initialStandardSources,
  initialFilteredOutCount,
  onClose,
  onRequireQuarkBind,
  onEpisodeChanged,
  onToast,
}: CarPlayerOverlayProps) {
  const { user, sharedQuark } = useAuth();
  const queryClient = useQueryClient();
  const hasSeedSources =
    (initialQuarkSources?.length ?? 0) + (initialStandardSources?.length ?? 0) > 0;
  const seedConsumedRef = useRef(false);
  const [currentItem, setCurrentItem] = useState<PlayableItemDto>(initialItem);
  const [quarkSources, setQuarkSources] = useState<MediaSourceDto[]>(initialQuarkSources ?? []);
  const [standardSources, setStandardSources] = useState<MediaSourceDto[]>(initialStandardSources ?? []);
  const [filteredOutCount, setFilteredOutCount] = useState(initialFilteredOutCount ?? 0);
  const [sourcesReady, setSourcesReady] = useState(hasSeedSources);
  const [activeTier, setActiveTier] = useState<'quark_premium' | 'standard'>(
    initialTier ?? (!user && !sharedQuark.enabled ? 'standard' : 'quark_premium'),
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | undefined>(initialSourceId ?? undefined);
  const [plan, setPlan] = useState<PlaybackPlan | null>(null);
  const [activeVariant, setActiveVariant] = useState<StreamQualityVariant | null>(null);

  const [statusKind, setStatusKind] = useState<'idle' | 'loading' | 'error'>('loading');
  const [statusMain, setStatusMain] = useState('正在搜索可用片源…');
  const [statusHint, setStatusHint] = useState('');
  const [needsGesture, setNeedsGesture] = useState(false);

  // Full-bleed cinema stage: drawer collapsed by default, HUD auto-hides while playing
  const [hudVisible, setHudVisible] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'sources' | 'episodes'>('sources');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const attachmentRef = useRef<MediaStreamAttachment | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const bufferTimerRef = useRef<number | null>(null);
  const heartbeatSeqRef = useRef(1);
  const lastSavedSecRef = useRef<number | null>(null);
  const hasReportedInitialRef = useRef(false);
  const lastDispatchedRef = useRef<{ itemId: string; posMs: number; atMs: number } | null>(null);
  const latestPosSecRef = useRef(0);
  const latestDurSecRef = useRef(0);
  const failoverStateRef = useRef<FailoverQueueState>(createFailoverState());
  const resumeOverrideSecRef = useRef<number | null>(null);
  const resolveSeqRef = useRef(0);
  const scrubbingRef = useRef(false);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  useEffect(() => { scrubbingRef.current = scrubbing; }, [scrubbing]);

  const currentEpIndex = useMemo(() => episodes.findIndex((e) => e.id === currentItem.id), [episodes, currentItem.id]);
  const hasPrev = currentEpIndex > 0;
  const hasNext = currentEpIndex >= 0 && currentEpIndex < episodes.length - 1;
  const qualityVariants = useMemo(() => filterCarPlayableVariants(plan?.quality_variants), [plan?.quality_variants]);
  const isSameOriginStream = useMemo(
    () => isSameOriginStreamUrl(activeVariant?.url || plan?.url || ''),
    [activeVariant?.url, plan?.url],
  );

  const destroyAttachment = useCallback(() => {
    attachmentRef.current?.destroy();
    attachmentRef.current = null;
  }, []);

  const scheduleHideHud = useCallback(
    (ms = HUD_AUTO_HIDE_MS) => {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
      if (!isPlaying || drawerOpen || scrubbing || statusKind !== 'idle') return;
      hudTimerRef.current = window.setTimeout(() => setHudVisible(false), ms);
    },
    [drawerOpen, isPlaying, scrubbing, statusKind],
  );

  const revealHud = useCallback(() => {
    setHudVisible(true);
    scheduleHideHud(HUD_AUTO_HIDE_MS);
  }, [scheduleHideHud]);

  useEffect(() => {
    if (isPlaying && !drawerOpen && !scrubbing && statusKind === 'idle') {
      scheduleHideHud(HUD_AUTO_HIDE_MS);
    } else {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
      setHudVisible(true);
    }
    return () => { if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current); };
  }, [drawerOpen, isPlaying, scheduleHideHud, scrubbing, statusKind]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs as EventListener);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then((lock) => {
      if (!active) void lock.release().catch(() => {});
      else wakeLockRef.current = lock;
    }).catch(() => {});
    return () => {
      active = false;
      void wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, []);

  const reportCurrentProgress = useCallback(
    (force = false, opts?: { keepalive?: boolean }) => {
      if (!currentItem.id) return;
      const video = videoRef.current;
      const posSec =
        video && video.readyState > 0 && Number.isFinite(video.currentTime) && video.currentTime > 0
          ? video.currentTime
          : latestPosSecRef.current;
      const durSec =
        video && video.readyState > 0 && Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : latestDurSecRef.current;
      if (
        !shouldReportProgress({
          positionSec: posSec,
          lastReportedSec: lastSavedSecRef.current,
          minPositionSec: WATCH_MIN_SEC,
          minDeltaSec: 5,
          force,
        })
      ) {
        return;
      }

      const posMs = Math.floor(posSec * 1000);
      const durMs = Number.isFinite(durSec) && durSec > 0 ? Math.floor(durSec * 1000) : 1000;
      const nowMs = Date.now();
      const prevDispatch = lastDispatchedRef.current;
      if (
        opts?.keepalive &&
        prevDispatch &&
        prevDispatch.itemId === currentItem.id &&
        Math.abs(prevDispatch.posMs - posMs) < 250 &&
        nowMs - prevDispatch.atMs < 1500
      ) {
        return;
      }

      hasReportedInitialRef.current = true;
      lastSavedSecRef.current = posSec;
      lastDispatchedRef.current = { itemId: currentItem.id, posMs, atMs: nowMs };

      if (!user) {
        if (durMs > 0) {
          updateGuestState((prev) =>
            recordGuestProgressState(prev, {
              media_id: detail.id,
              playable_item_id: currentItem.id,
              position_ms: posMs,
              duration_ms: durMs,
              source_id: plan?.source_id || selectedSourceId,
              source_tier: plan?.source_tier || activeTier,
              media_title: detail.title,
              poster_url: detail.poster_url ?? null,
              backdrop_url: detail.backdrop_url ?? null,
              still_url: currentItem.still_url ?? null,
              kind: detail.kind,
              content_category: detail.content_category,
              season_number: currentItem.season_number,
              episode_number: currentItem.episode_number,
              item_title: currentItem.title ?? null,
            }),
          );
        }
        return;
      }

      const seq = heartbeatSeqRef.current++;
      const sessionId = plan?.session_id || currentItem.id;
      void api
        .reportProgress(
          currentItem.id,
          {
            position_ms: posMs,
            duration_ms: durMs,
            source_id: plan?.source_id || selectedSourceId,
            client_request_id: `${sessionId}:seq:${seq}`,
          },
          opts,
        )
        .then(() => {
          if (!opts?.keepalive) {
            void queryClient.invalidateQueries({ queryKey: ['history'] });
            void queryClient.invalidateQueries({ queryKey: ['home'] });
          }
        })
        .catch(() => {});
    },
    [activeTier, currentItem, detail, plan?.session_id, plan?.source_id, plan?.source_tier, queryClient, selectedSourceId, user],
  );

  // Load and strictly filter car-playable sources when episode changes
  useEffect(() => {
    let cancelled = false;
    failoverStateRef.current = createFailoverState();
    lastSavedSecRef.current = null;
    hasReportedInitialRef.current = false;
    lastDispatchedRef.current = null;
    latestPosSecRef.current = 0;
    latestDurSecRef.current = 0;
    heartbeatSeqRef.current = 1;
    setPlan(null);
    setActiveVariant(null);

    const applySourceLists = (
      qList: MediaSourceDto[],
      sList: MediaSourceDto[],
      filteredCount: number,
      preferredId?: string | null,
    ) => {
      setQuarkSources(qList);
      setStandardSources(sList);
      setFilteredOutCount(filteredCount);
      const all = [...qList, ...sList];
      if (all.length === 0) return false;
      const explicit = selectedSourceId && all.find((s) => s.id === selectedSourceId);
      const pick =
        explicit ||
        (!user && !sharedQuark.enabled
          ? pickGuestDefaultSource(qList, sList)
          : activeTier === 'quark_premium' && qList[0]
            ? qList[0]
            : activeTier === 'standard' && sList[0]
              ? sList[0]
              : (preferredId ? all.find((s) => s.id === preferredId) : undefined) ?? all[0]);
      if (pick) {
        setActiveTier(pick.source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
        setSelectedSourceId(pick.id);
      }
      return true;
    };

    // Reuse already-filtered detail sources on initial launch to avoid a duplicate network round trip.
    if (!seedConsumedRef.current && currentItem.id === initialItem.id && hasSeedSources) {
      seedConsumedRef.current = true;
      applySourceLists(initialQuarkSources ?? [], initialStandardSources ?? [], initialFilteredOutCount ?? 0);
      setSourcesReady(true);
      setStatusKind('loading');
      setStatusMain('正在解析播放地址…');
      setStatusHint('');
      return () => { cancelled = true; };
    }
    seedConsumedRef.current = true;

    setSourcesReady(false);
    setStatusKind('loading');
    setStatusMain('正在搜索可用片源…');
    setStatusHint('');

    (async () => {
      try {
        const res = await api.getItemSources(currentItem.id);
        if (cancelled) return;
        const filtered = filterCarSourcesResponse(res);
        const hasPlayable = applySourceLists(
          filtered.quarkSources,
          filtered.standardSources,
          filtered.filteredOutCount,
          filtered.preferredSourceId,
        );
        if (!hasPlayable) {
          setSelectedSourceId(undefined);
          setSourcesReady(true);
          setStatusKind('error');
          setStatusMain(filtered.filteredOutCount > 0 ? '当前片源格式不兼容车机浏览器' : '暂无可用车机片源');
          setStatusHint(
            filtered.filteredOutCount > 0
              ? `已自动过滤 ${filtered.filteredOutCount} 条 MKV / 不兼容音频格式片源`
              : '请返回尝试其他剧集或稍后刷新',
          );
          return;
        }
        setSourcesReady(true);
      } catch (err) {
        if (!cancelled) {
          setSourcesReady(true);
          setStatusKind('error');
          setStatusMain('获取播放线路失败');
          setStatusHint(err instanceof ApiError ? err.message : '请检查网络后重试');
        }
      }
    })();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem.id]);

  const tryFailover = useCallback(
    (reason: string) => {
      const candidates =
        activeTier === 'quark_premium'
          ? [...quarkSources, ...standardSources]
          : [...standardSources, ...quarkSources];

      const step = advanceFailoverQueue({
        state: failoverStateRef.current,
        currentSourceId: plan?.source_id || selectedSourceId,
        currentVariantKey: activeVariant ? getVariantKey(activeVariant) : null,
        variants: qualityVariants,
        sources: candidates,
        variantPredicate: isCarPlayableVariant,
        sourcePredicate: isCarPlayableSource,
      });
      failoverStateRef.current = step.nextState;

      const video = videoRef.current;
      const preservePos = () => {
        if (video && Number.isFinite(video.currentTime) && video.currentTime > 2) {
          resumeOverrideSecRef.current = video.currentTime;
        }
      };

      if (step.action === 'switch_variant') {
        preservePos();
        onToast(`切换画质：${step.variant.label}`);
        setActiveVariant(step.variant);
        return;
      }

      if (step.action === 'switch_source') {
        preservePos();
        setActiveTier(step.source.source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
        setSelectedSourceId(step.source.id);
        onToast(`自动切换线路：${step.source.clean_name || '备用线路'}`);
        return;
      }

      setStatusKind('error');
      setStatusMain(reason || '当前片源格式不兼容车机浏览器');
      setStatusHint('可在「选集/换源」中切换其他线路');
    },
    [activeTier, activeVariant, onToast, plan?.source_id, qualityVariants, quarkSources, selectedSourceId, standardSources],
  );

  // Resolve playback plan for selected car-playable source
  useEffect(() => {
    if (!sourcesReady || !selectedSourceId) return;
    const seq = ++resolveSeqRef.current;
    let cancelled = false;
    setStatusKind('loading');
    setStatusMain('正在准备播放…');
    setStatusHint('');
    setNeedsGesture(false);

    (async () => {
      try {
        const resolved = await api.resolvePlayback({
          item_id: currentItem.id,
          source_id: selectedSourceId,
          caps: CAR_PLAYBACK_CAPS,
        });
        if (cancelled || seq !== resolveSeqRef.current) return;
        setPlan(resolved);
        failoverStateRef.current = resetTriedVariants(failoverStateRef.current);

        if (resolved.requires_quark_bind || resolved.delivery_mode === 'bind_quark_required') {
          setActiveVariant(null);
          if (standardSources[0] && !failoverStateRef.current.triedSourceIds.has(standardSources[0].id)) {
            failoverStateRef.current = markSourceTried(failoverStateRef.current, selectedSourceId);
            setActiveTier('standard');
            setSelectedSourceId(standardSources[0].id);
            onToast('已切换至标准线路播放');
            return;
          }
          setStatusKind('error');
          setStatusMain('该高清线路需要连接夸克账号');
          setStatusHint(resolved.notice || '可在「选集/换源」中切换到标准线路');
          return;
        }

        const safeVariant = pickCarSafeVariant(
          resolved.quality_variants,
          resolved.url,
          resolved.protocol,
          resolved.selected_quality,
        );
        if (safeVariant) setActiveVariant(safeVariant);
        else {
          setActiveVariant(null);
          tryFailover('当前片源格式不兼容车机浏览器');
        }
      } catch (err) {
        if (cancelled || seq !== resolveSeqRef.current) return;
        tryFailover(err instanceof ApiError ? err.message : '解析播放地址失败');
      }
    })();

    return () => { cancelled = true; };
  }, [currentItem.id, onToast, selectedSourceId, sourcesReady, standardSources, tryFailover]);

  // Attach HLS / MP4 stream via shared headless playback engine
  useEffect(() => {
    const video = videoRef.current;
    const url = activeVariant?.url;
    if (!video || !url || !plan) return;

    destroyAttachment();
    setNeedsGesture(false);
    setStatusKind('loading');
    setStatusMain('正在缓冲视频…');
    setStatusHint(activeVariant.label || '');

    const rawStartSec =
      resumeOverrideSecRef.current !== null
        ? resumeOverrideSecRef.current
        : plan.resume_position_ms >= 1000
          ? plan.resume_position_ms / 1000
          : 0;
    resumeOverrideSecRef.current = null;

    const isHls = activeVariant.protocol === 'hls' || url.toLowerCase().includes('.m3u8');
    const isQuark = plan.source_tier === 'quark_premium';

    const startPlayback = () => {
      video.defaultMuted = false;
      video.muted = false;
      video.volume = 1;
      video.play()?.catch?.((err: Error) => {
        if (err?.name === 'NotAllowedError') {
          setNeedsGesture(true);
          setStatusKind('idle');
        }
      });
    };

    const onLoadedMeta = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      setDurationSec(dur);
      if (dur > 0) latestDurSecRef.current = dur;
      const safeResume = clampResumePosition(rawStartSec, dur, { minResumeSec: 1, nearEndThresholdSec: 8 });
      if (safeResume > 0) {
        try { video.currentTime = safeResume; } catch { /* ignore */ }
        latestPosSecRef.current = safeResume;
      }
      startPlayback();
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => { setIsPlaying(false); reportCurrentProgress(true); };
    const onEnded = () => { setIsPlaying(false); reportCurrentProgress(true); };
    const onPlaying = () => {
      if (bufferTimerRef.current) { window.clearTimeout(bufferTimerRef.current); bufferTimerRef.current = null; }
      setIsPlaying(true);
      setStatusKind('idle');
      setNeedsGesture(false);
    };
    const onWaiting = () => {
      if (bufferTimerRef.current) window.clearTimeout(bufferTimerRef.current);
      bufferTimerRef.current = window.setTimeout(() => {
        setStatusKind('loading');
        setStatusMain('正在缓冲…');
        setStatusHint(activeVariant.label || '');
      }, 1200);
    };
    const onTimeUpdate = () => {
      if (Number.isFinite(video.currentTime)) {
        latestPosSecRef.current = video.currentTime;
        if (!scrubbingRef.current) setCurrentSec(video.currentTime);
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        latestDurSecRef.current = video.duration;
        setDurationSec(video.duration);
      }
      if (!hasReportedInitialRef.current && !video.paused && video.currentTime >= WATCH_MIN_SEC) {
        reportCurrentProgress(true);
      }
    };

    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('timeupdate', onTimeUpdate);

    attachmentRef.current = attachMediaStream({
      video,
      url,
      isHls,
      isQuark,
      isMobile: false,
      isHighBitrate: isHighBitrateLabel(activeVariant.label),
      directCdn: Boolean(activeVariant.direct_cdn),
      startPositionSec: rawStartSec,
      maxNetworkRetries: 0,
      maxMediaRetries: 1,
      onManifestParsed: () => startPlayback(),
      onFatalFailover: ({ kind }) =>
        tryFailover(kind === 'hls' ? '当前线路播放异常' : '当前片源加载失败，正在切换备用线路'),
    });

    return () => {
      if (bufferTimerRef.current) { window.clearTimeout(bufferTimerRef.current); bufferTimerRef.current = null; }
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('timeupdate', onTimeUpdate);
      destroyAttachment();
    };
  }, [activeVariant, destroyAttachment, plan, reportCurrentProgress, tryFailover]);

  useEffect(() => {
    const t = window.setInterval(() => reportCurrentProgress(false), 10_000);
    const flushExit = () => reportCurrentProgress(true, { keepalive: true });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushExit();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushExit);
    window.addEventListener('beforeunload', flushExit);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushExit);
      window.removeEventListener('beforeunload', flushExit);
      flushExit();
    };
  }, [reportCurrentProgress]);

  const togglePlayPause = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
    revealHud();
  }, [revealHud]);

  const handleSeek = useCallback(
    (deltaSec: number) => {
      const video = videoRef.current;
      if (!video) return;
      const next = clampCarSeekTime(video.currentTime, deltaSec, video.duration);
      video.currentTime = next;
      latestPosSecRef.current = next;
      setCurrentSec(next);
      revealHud();
      onToast(`${deltaSec > 0 ? '快进' : '快退'} ${Math.abs(deltaSec)} 秒`);
      reportCurrentProgress(true);
    },
    [onToast, reportCurrentProgress, revealHud],
  );

  const handleStepEpisode = useCallback(
    (delta: number) => {
      const nextEp = currentEpIndex >= 0 ? episodes[currentEpIndex + delta] : null;
      if (!nextEp) return;
      reportCurrentProgress(true);
      resumeOverrideSecRef.current = 0;
      setSelectedSourceId(undefined);
      setCurrentItem(nextEp);
      setDrawerOpen(false);
      onEpisodeChanged?.(nextEp);
    },
    [currentEpIndex, episodes, onEpisodeChanged, reportCurrentProgress],
  );

  const handleToggleFullscreen = useCallback((wantFs: boolean) => {
    void toggleElementFullscreen(rootRef.current, wantFs, { hideNavigationUI: true });
  }, []);

  const handleClose = useCallback(() => {
    reportCurrentProgress(true);
    handleToggleFullscreen(false);
    destroyAttachment();
    onClose();
  }, [destroyAttachment, handleToggleFullscreen, onClose, reportCurrentProgress]);

  // Steering-wheel MediaSession controls
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: detail.kind === 'series' ? `${detail.title} · 第 ${currentItem.episode_number} 集` : detail.title,
        artist: 'ZhenFlow',
      });
      navigator.mediaSession.setActionHandler('play', () => void videoRef.current?.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => videoRef.current?.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => handleSeek(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => handleSeek(15));
      navigator.mediaSession.setActionHandler('previoustrack', hasPrev ? () => handleStepEpisode(-1) : null);
      navigator.mediaSession.setActionHandler('nexttrack', hasNext ? () => handleStepEpisode(1) : null);
    } catch { /* ignore */ }
    return () => {
      for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack'] as const) {
        try { navigator.mediaSession.setActionHandler(a, null); } catch { /* ignore */ }
      }
    };
  }, [currentItem.episode_number, detail.kind, detail.title, handleSeek, handleStepEpisode, hasNext, hasPrev]);

  // Keyboard shortcuts: Escape closes drawer -> exits fullscreen -> closes player
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (drawerOpen) setDrawerOpen(false);
        else if (isFullscreen) handleToggleFullscreen(false);
        else handleClose();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        handleToggleFullscreen(!isFullscreen);
      } else if (!drawerOpen && e.key === ' ') {
        e.preventDefault();
        togglePlayPause();
      } else if (!drawerOpen && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSeek(-15);
      } else if (!drawerOpen && e.key === 'ArrowRight') {
        e.preventDefault();
        handleSeek(15);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, handleClose, handleSeek, handleToggleFullscreen, isFullscreen, togglePlayPause]);

  const displayedSources = activeTier === 'quark_premium' ? quarkSources : standardSources;
  const progressPct = durationSec > 0 ? Math.min(100, Math.max(0, (currentSec / durationSec) * 100)) : 0;

  return (
    <div ref={rootRef} data-car-overlay="true" className={`zf-car-player${hudVisible || drawerOpen ? ' hud-on' : ''}`}>
      {/* 100% Full-Bleed Cinema Video Stage */}
      <div
        className="zf-car-play-stage"
        onClick={() => {
          if (drawerOpen) return setDrawerOpen(false);
          if (hudVisible && isPlaying && statusKind === 'idle') setHudVisible(false);
          else revealHud();
        }}
      >
        <video
          ref={videoRef}
          playsInline
          preload="metadata"
          crossOrigin={isSameOriginStream ? 'anonymous' : undefined}
          onEnded={() => {
            reportCurrentProgress(true);
            if (hasNext) { onToast('即将自动连播下一集'); handleStepEpisode(1); }
          }}
        >
          {(plan?.subtitles ?? []).map((sub, i) => (
            <track key={`${sub.url}-${i}`} kind="subtitles" label={sub.label} srcLang={sub.language} src={sub.url} />
          ))}
        </video>

        {hudVisible && !drawerOpen && statusKind === 'idle' && !needsGesture && (
          <div className="zf-car-play-center" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="zf-car-play-circle" aria-label="快退15秒" onClick={() => handleSeek(-15)}>
              <Rewind className="h-7 w-7" />
            </button>
            <button type="button" className="zf-car-play-circle main" aria-label={isPlaying ? '暂停' : '播放'} onClick={togglePlayPause}>
              {isPlaying ? <Pause className="h-9 w-9" /> : <Play className="h-9 w-9 fill-white" />}
            </button>
            <button type="button" className="zf-car-play-circle" aria-label="快进15秒" onClick={() => handleSeek(15)}>
              <FastForward className="h-7 w-7" />
            </button>
          </div>
        )}

        {needsGesture && (
          <button
            type="button"
            className="zf-car-play-start"
            onClick={(e) => {
              e.stopPropagation();
              setNeedsGesture(false);
              const v = videoRef.current;
              if (v) {
                v.defaultMuted = false;
                v.muted = false;
                v.volume = 1;
                void v.play().catch(() => {});
              }
            }}
          >
            <Play className="h-8 w-8 fill-white" />
            <span>点击开始播放</span>
          </button>
        )}

        {statusKind !== 'idle' && (
          <div className={`zf-car-play-status${statusKind === 'error' ? ' error' : ''}`} role="status" onClick={(e) => e.stopPropagation()}>
            {statusKind === 'loading' ? (
              <Loader2 className="h-7 w-7 flex-shrink-0 animate-spin text-amber-400" />
            ) : (
              <AlertTriangle className="h-7 w-7 flex-shrink-0 text-rose-400" />
            )}
            <div className="zf-car-play-status-copy">
              <div className="zf-car-play-status-main">{statusMain}</div>
              {statusHint && <div className="zf-car-play-status-hint">{statusHint}</div>}
              {statusKind === 'error' && (
                <div className="zf-car-wrap-row" style={{ marginTop: 10 }}>
                  {plan?.requires_quark_bind && user && (
                    <button type="button" className="zf-car-btn teal compact" onClick={onRequireQuarkBind}>连接夸克账号</button>
                  )}
                  {quarkSources.length + standardSources.length > 0 && (
                    <button type="button" className="zf-car-btn primary compact" onClick={() => { setDrawerTab('sources'); setDrawerOpen(true); }}>切换线路</button>
                  )}
                  <button type="button" className="zf-car-btn compact" onClick={handleClose}>返回详情</button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Top Auto-Hiding HUD Bar */}
        <header className="zf-car-hud-top" data-car-group={hudVisible && !drawerOpen ? 'hud-top' : undefined} data-car-group-type="row" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="zf-car-hud-pill" onClick={handleClose}>
            <ArrowLeft className="h-5 w-5" />
            <span>返回</span>
          </button>
          <div className="zf-car-hud-title">
            <strong>{detail.title}</strong>
            {detail.kind === 'series' && <span>第 {currentItem.episode_number} 集</span>}
          </div>
          <div className="zf-car-row-inline">
            {(activeVariant?.label || plan?.selected_quality) && (
              <button type="button" className="zf-car-hud-pill subtle" onClick={() => { setDrawerTab('sources'); setDrawerOpen(true); }}>
                {activeVariant?.label || plan?.selected_quality}
              </button>
            )}
            <button type="button" className="zf-car-hud-pill" onClick={() => { setDrawerTab(episodes.length > 1 ? 'episodes' : 'sources'); setDrawerOpen((v) => !v); }}>
              <Layers className="h-5 w-5" />
              <span>选集/换源</span>
            </button>
            <button type="button" className="zf-car-hud-pill icon-only" aria-label={isFullscreen ? '退出全屏' : '全屏'} onClick={() => handleToggleFullscreen(!isFullscreen)}>
              {isFullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
            </button>
          </div>
        </header>

        {/* Bottom Auto-Hiding Scrubber & Touch Transport Bar */}
        <footer className="zf-car-hud-bottom" data-car-group={hudVisible && !drawerOpen ? 'hud-bottom' : undefined} data-car-group-type="row" onClick={(e) => e.stopPropagation()}>
          <div className="zf-car-scrubber-row">
            <span className="zf-car-time">{formatCarMediaTime(currentSec)}</span>
            <div className="zf-car-scrubber-wrap">
              <div className="zf-car-scrubber-track">
                <div className="zf-car-scrubber-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <input
                type="range"
                className="zf-car-scrubber-input"
                aria-label="播放进度"
                min={0}
                max={durationSec > 0 ? durationSec : 100}
                step={0.5}
                value={Math.min(currentSec, durationSec > 0 ? durationSec : 100)}
                onPointerDown={() => setScrubbing(true)}
                onPointerUp={() => { setScrubbing(false); revealHud(); }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setCurrentSec(val);
                  if (videoRef.current && Number.isFinite(val)) videoRef.current.currentTime = val;
                }}
              />
            </div>
            <span className="zf-car-time">{formatCarMediaTime(durationSec)}</span>
          </div>

          <div className="zf-car-hud-controls">
            <div className="zf-car-row-inline">
              <button type="button" className="zf-car-hud-pill" onClick={togglePlayPause}>
                {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 fill-white" />}
                <span>{isPlaying ? '暂停' : '播放'}</span>
              </button>
              <button type="button" className="zf-car-hud-pill" onClick={() => handleSeek(-15)}><Rewind className="h-5 w-5" /><span>-15s</span></button>
              <button type="button" className="zf-car-hud-pill" onClick={() => handleSeek(15)}><FastForward className="h-5 w-5" /><span>+15s</span></button>
              {hasPrev && <button type="button" className="zf-car-hud-pill" onClick={() => handleStepEpisode(-1)}><SkipBack className="h-5 w-5" /><span>上一集</span></button>}
              {hasNext && <button type="button" className="zf-car-hud-pill" onClick={() => handleStepEpisode(1)}><SkipForward className="h-5 w-5" /><span>下一集</span></button>}
            </div>
            <button type="button" className="zf-car-hud-pill" onClick={() => { setDrawerTab('sources'); setDrawerOpen(true); }}>
              <Layers className="h-5 w-5" />
              <span>换源</span>
            </button>
          </div>
        </footer>
      </div>

      {/* Right-Side Translucent Glass Slide-Over Drawer (Collapsed by Default) */}
      {drawerOpen && (
        <div className="zf-car-drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <aside className="zf-car-drawer" role="dialog" aria-label="选集与换源" onClick={(e) => e.stopPropagation()}>
            <div className="zf-car-drawer-head">
              <div className="zf-car-seg-tabs">
                <button type="button" className={`zf-car-seg-tab${drawerTab === 'sources' ? ' on' : ''}`} onClick={() => setDrawerTab('sources')}>
                  线路 ({quarkSources.length + standardSources.length})
                </button>
                {episodes.length > 1 && (
                  <button type="button" className={`zf-car-seg-tab${drawerTab === 'episodes' ? ' on' : ''}`} onClick={() => setDrawerTab('episodes')}>
                    选集 ({episodes.length})
                  </button>
                )}
              </div>
              <button type="button" className="zf-car-icon-btn" aria-label="关闭抽屉" onClick={() => setDrawerOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="zf-car-drawer-body">
              {drawerTab === 'sources' ? (
                <div className="zf-car-stack">
                  <div className="zf-car-seg-tabs" data-car-group="drawer-tier" data-car-group-type="row">
                    <button type="button" className={`zf-car-seg-tab quark${activeTier === 'quark_premium' ? ' on' : ''}`} onClick={() => setActiveTier('quark_premium')}>
                      夸克高清 ({quarkSources.length})
                    </button>
                    <button type="button" className={`zf-car-seg-tab${activeTier === 'standard' ? ' on' : ''}`} onClick={() => setActiveTier('standard')}>
                      标准线路 ({standardSources.length})
                    </button>
                  </div>

                  {filteredOutCount > 0 && (
                    <div className="zf-car-drawer-note">已自动隐藏 {filteredOutCount} 条不兼容车机的 MKV / 特殊编码片源</div>
                  )}

                  <div className="zf-car-stack-sm" data-car-group="drawer-lines" data-car-group-type="row">
                    {!sourcesReady ? (
                      <div className="zf-car-searching-pill" role="status" aria-live="polite">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>正在搜索可用片源…</span>
                      </div>
                    ) : displayedSources.length === 0 ? (
                      <div className="zf-car-drawer-note">该分类暂无兼容车机的线路</div>
                    ) : (
                      displayedSources.map((src, idx) => {
                        const pill = formatCarSourcePill(src, idx);
                        const isOn = (plan?.source_id || selectedSourceId) === src.id;
                        return (
                          <button
                            key={src.id}
                            type="button"
                            data-car-active={isOn ? 'true' : undefined}
                            className={`zf-car-drawer-item${isOn ? ' on' : ''}`}
                            onClick={() => {
                              const v = videoRef.current;
                              if (v && v.currentTime > 2) resumeOverrideSecRef.current = v.currentTime;
                              setSelectedSourceId(src.id);
                              setDrawerOpen(false);
                            }}
                          >
                            <span>{pill.title}</span>
                            {pill.meta && <small>{pill.meta}</small>}
                          </button>
                        );
                      })
                    )}
                  </div>

                  {qualityVariants.length > 1 && (
                    <div className="zf-car-drawer-section">
                      <div className="zf-car-drawer-label">画质</div>
                      <div className="zf-car-wrap-row" data-car-group="drawer-quality" data-car-group-type="row">
                        {qualityVariants.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            className={`zf-car-pill${activeVariant?.id === v.id ? ' on' : ''}`}
                            onClick={() => {
                              const vid = videoRef.current;
                              if (vid && vid.currentTime > 2) resumeOverrideSecRef.current = vid.currentTime;
                              setActiveVariant(v);
                              setDrawerOpen(false);
                            }}
                          >
                            {v.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="zf-car-drawer-eps" data-car-group="drawer-eps" data-car-group-type="grid">
                  {episodes.map((ep) => {
                    const isOn = ep.id === currentItem.id;
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        data-car-active={isOn ? 'true' : undefined}
                        className={`zf-car-ep-btn${isOn ? ' on' : ''}${ep.quark_cached ? ' cached' : ''}`}
                        onClick={() => {
                          if (ep.id === currentItem.id) return setDrawerOpen(false);
                          reportCurrentProgress(true);
                          resumeOverrideSecRef.current = 0;
                          setSelectedSourceId(undefined);
                          setCurrentItem(ep);
                          setDrawerOpen(false);
                          onEpisodeChanged?.(ep);
                        }}
                      >
                        {ep.episode_number}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
