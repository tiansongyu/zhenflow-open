import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ArrowLeft,
  FastForward,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Rewind,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import {
  buildAdaptiveHlsConfig,
  isHighBitrateLabel,
  pickSafeDefaultVariant,
  shouldPreferNativeHls,
} from '../../lib/playbackAccel';
import {
  clampCarSeekTime,
  formatCarMediaTime,
  formatCarSourcePill,
} from '../../lib/carNav';
import type {
  MediaDetail,
  MediaSourceDto,
  PlayableItemDto,
  PlaybackPlan,
  StreamQualityVariant,
} from '../../types/api';

const FS_BAR_AUTO_HIDE_MS = 3000;

interface CarPlayerOverlayProps {
  detail: MediaDetail;
  episodes: PlayableItemDto[];
  initialItem: PlayableItemDto;
  initialSourceId?: string | null;
  initialTier?: 'quark_premium' | 'standard';
  onClose: () => void;
  onRequireQuarkBind: () => void;
  onEpisodeChanged?: (item: PlayableItemDto) => void;
  onToast: (msg: string) => void;
}

function getScreenFullscreenElement(): Element | null {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

function requestNodeFullscreen(node: HTMLElement | null) {
  if (!node) return;
  const el = node as HTMLElement & {
    webkitRequestFullscreen?: (opts?: unknown) => Promise<void> | void;
  };
  const fn = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!fn) return;
  try {
    const res = fn.call(el, { navigationUI: 'hide' });
    if (res && typeof res.catch === 'function') {
      res.catch(() => {
        /* Theater layout stays active even if browser declines OS fullscreen */
      });
    }
  } catch {
    try {
      fn.call(el);
    } catch {
      /* ignore */
    }
  }
}

function exitScreenFullscreen() {
  if (!getScreenFullscreenElement()) return;
  const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
  const fn = doc.exitFullscreen || doc.webkitExitFullscreen;
  if (!fn) return;
  try {
    const res = fn.call(doc);
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch {
    /* ignore */
  }
}

export function CarPlayerOverlay({
  detail,
  episodes,
  initialItem,
  initialSourceId,
  initialTier,
  onClose,
  onRequireQuarkBind,
  onEpisodeChanged,
  onToast,
}: CarPlayerOverlayProps) {
  const [currentItem, setCurrentItem] = useState<PlayableItemDto>(initialItem);
  const [quarkSources, setQuarkSources] = useState<MediaSourceDto[]>([]);
  const [standardSources, setStandardSources] = useState<MediaSourceDto[]>([]);
  const [activeTier, setActiveTier] = useState<'quark_premium' | 'standard'>(
    initialTier ?? 'quark_premium',
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | undefined>(
    initialSourceId ?? undefined,
  );
  const [plan, setPlan] = useState<PlaybackPlan | null>(null);
  const [activeVariant, setActiveVariant] = useState<StreamQualityVariant | null>(null);

  const [statusKind, setStatusKind] = useState<'idle' | 'loading' | 'error'>('loading');
  const [statusMain, setStatusMain] = useState('正在解析最佳播放线路…');
  const [statusHint, setStatusHint] = useState('');
  const [showStatusCard, setShowStatusCard] = useState(true);
  const [needsGesture, setNeedsGesture] = useState(false);

  const [theater, setTheater] = useState(false);
  const [fsBarVisible, setFsBarVisible] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const fsBarRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const fsBarTimerRef = useRef<number | null>(null);
  const bufferTimerRef = useRef<number | null>(null);
  const revisionRef = useRef<number>(1);
  const lastSavedSecRef = useRef<number>(0);
  const triedVariantsRef = useRef<Set<string>>(new Set());
  const triedSourcesRef = useRef<Set<string>>(new Set());
  const resumeOverrideSecRef = useRef<number | null>(null);
  const resolveSeqRef = useRef<number>(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const currentEpIndex = useMemo(
    () => episodes.findIndex((e) => e.id === currentItem.id),
    [episodes, currentItem.id],
  );
  const hasPrev = currentEpIndex > 0;
  const hasNext = currentEpIndex >= 0 && currentEpIndex < episodes.length - 1;

  const isSameOriginStream = useMemo(() => {
    const url = activeVariant?.url || plan?.url || '';
    if (!url) return true;
    if (url.startsWith('/')) return true;
    try {
      return new URL(url, window.location.origin).origin === window.location.origin;
    } catch {
      return false;
    }
  }, [activeVariant?.url, plan?.url]);

  const destroyHls = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        /* ignore */
      }
      hlsRef.current = null;
    }
  }, []);

  const reportCurrentProgress = useCallback(
    (force = false) => {
      const video = videoRef.current;
      if (!video || !currentItem.id) return;
      const posSec = video.currentTime;
      const durSec = video.duration;
      if (!Number.isFinite(posSec) || posSec < 3) return;
      if (!force && Math.abs(posSec - lastSavedSecRef.current) < 8) return;

      lastSavedSecRef.current = posSec;
      revisionRef.current += 1;
      void api
        .reportProgress(currentItem.id, {
          position_ms: Math.floor(posSec * 1000),
          duration_ms: Number.isFinite(durSec) && durSec > 0 ? Math.floor(durSec * 1000) : 0,
          source_id: plan?.source_id || selectedSourceId,
          revision: revisionRef.current,
        })
        .catch(() => {
          /* non-fatal */
        });
    },
    [currentItem.id, plan?.source_id, selectedSourceId],
  );

  // Fullscreen floating bar auto-hide (3s, keeps visible while keyboard focus is inside)
  const scheduleHideFsBar = useCallback((ms = FS_BAR_AUTO_HIDE_MS) => {
    if (fsBarTimerRef.current) {
      window.clearTimeout(fsBarTimerRef.current);
      fsBarTimerRef.current = null;
    }
    fsBarTimerRef.current = window.setTimeout(() => {
      const bar = fsBarRef.current;
      const root = panelRef.current?.closest('.zf-car-app');
      const isKbd = Boolean(root?.classList.contains('zf-car-kbd'));
      if (isKbd && bar && bar.contains(document.activeElement)) {
        scheduleHideFsBar(1000);
        return;
      }
      if (bar && bar.contains(document.activeElement)) {
        videoRef.current?.focus({ preventScroll: true });
      }
      setFsBarVisible(false);
    }, ms);
  }, []);

  const wakeFsBar = useCallback(() => {
    if (!theater) return;
    setFsBarVisible(true);
    scheduleHideFsBar(FS_BAR_AUTO_HIDE_MS);
  }, [theater, scheduleHideFsBar]);

  const setPlayerTheater = useCallback(
    (on: boolean) => {
      setTheater(on);
      if (on) {
        requestNodeFullscreen(panelRef.current);
        setFsBarVisible(true);
        scheduleHideFsBar(FS_BAR_AUTO_HIDE_MS);
      } else {
        if (fsBarTimerRef.current) {
          window.clearTimeout(fsBarTimerRef.current);
          fsBarTimerRef.current = null;
        }
        setFsBarVisible(false);
        exitScreenFullscreen();
      }
    },
    [scheduleHideFsBar],
  );

  // Sync theater state when user exits native fullscreen via Esc / system gesture
  useEffect(() => {
    const onFsChange = () => {
      if (!getScreenFullscreenElement() && theater) {
        setTheater(false);
        setFsBarVisible(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange as EventListener);
    };
  }, [theater]);

  // Wake floating bar on pointer/touch/key inside theater fullscreen
  useEffect(() => {
    if (!theater) return;
    const onAct = () => wakeFsBar();
    document.addEventListener('pointermove', onAct, { passive: true });
    document.addEventListener('pointerdown', onAct, { passive: true });
    document.addEventListener('touchstart', onAct, { passive: true });
    document.addEventListener('keydown', onAct);
    return () => {
      document.removeEventListener('pointermove', onAct);
      document.removeEventListener('pointerdown', onAct);
      document.removeEventListener('touchstart', onAct);
      document.removeEventListener('keydown', onAct);
    };
  }, [theater, wakeFsBar]);

  // Screen Wake Lock during car playback
  useEffect(() => {
    let active = true;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock) {
      nav.wakeLock
        .request('screen')
        .then((lock) => {
          if (!active) {
            void lock.release().catch(() => {});
          } else {
            wakeLockRef.current = lock;
          }
        })
        .catch(() => {
          /* ignore if unsupported or tab hidden */
        });
    }
    return () => {
      active = false;
      void wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, []);

  // Load sources whenever episode changes
  useEffect(() => {
    let cancelled = false;
    triedSourcesRef.current.clear();
    triedVariantsRef.current.clear();

    (async () => {
      try {
        const res = await api.getItemSources(currentItem.id);
        if (cancelled) return;
        const qList = res.quark_sources ?? [];
        const sList = res.standard_sources ?? [];
        setQuarkSources(qList);
        setStandardSources(sList);

        // Pick tier & source
        const all = [...qList, ...sList];
        const explicit = selectedSourceId && all.find((s) => s.id === selectedSourceId);
        if (explicit) {
          setActiveTier(explicit.source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
          return;
        }
        if (activeTier === 'quark_premium' && qList.length > 0) {
          setSelectedSourceId(qList[0].id);
        } else if (activeTier === 'standard' && sList.length > 0) {
          setSelectedSourceId(sList[0].id);
        } else if (res.preferred_source_id) {
          const pref = all.find((s) => s.id === res.preferred_source_id);
          if (pref) {
            setActiveTier(pref.source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
            setSelectedSourceId(pref.id);
          } else if (all[0]) {
            setActiveTier(all[0].source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
            setSelectedSourceId(all[0].id);
          }
        } else if (all[0]) {
          setActiveTier(all[0].source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
          setSelectedSourceId(all[0].id);
        } else {
          setSelectedSourceId(undefined);
        }
      } catch (err) {
        if (!cancelled) {
          setStatusKind('error');
          setStatusMain('获取播放线路失败');
          setStatusHint(err instanceof ApiError ? err.message : '请检查网络或切换剧集');
          setShowStatusCard(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem.id]);

  // Resolve playback plan whenever item or selected source changes
  useEffect(() => {
    const seq = ++resolveSeqRef.current;
    let cancelled = false;

    setStatusKind('loading');
    setStatusMain('正在调度高速流地址…');
    setStatusHint('优先启用 QuarkTV CDN 零中转直连');
    setShowStatusCard(true);
    setNeedsGesture(false);

    (async () => {
      try {
        const resolved = await api.resolvePlayback({
          item_id: currentItem.id,
          source_id: selectedSourceId,
        });
        if (cancelled || seq !== resolveSeqRef.current) return;
        setPlan(resolved);
        triedVariantsRef.current.clear();

        if (resolved.requires_quark_bind || resolved.delivery_mode === 'bind_quark_required') {
          setActiveVariant(null);
          setStatusKind('error');
          setStatusMain('当前夸克原画线路需要绑定夸克账号');
          setStatusHint(resolved.notice || '请扫码绑定夸克，或在左侧切换到「稳定线路」');
          setShowStatusCard(true);
          return;
        }

        const chosen = pickSafeDefaultVariant(resolved.quality_variants, resolved.url);
        if (chosen) {
          setActiveVariant(chosen);
        } else if (resolved.url) {
          setActiveVariant({
            id: 'default',
            label: resolved.selected_quality || '默认画质',
            protocol: resolved.protocol,
            url: resolved.url,
            is_original: false,
          });
        } else {
          setActiveVariant(null);
          setStatusKind('error');
          setStatusMain('该线路暂无可播流地址');
          setStatusHint(resolved.notice || '请在左侧换源区点击其他线路');
          setShowStatusCard(true);
        }
      } catch (err) {
        if (cancelled || seq !== resolveSeqRef.current) return;
        setStatusKind('error');
        setStatusMain('解析播放地址失败');
        setStatusHint(err instanceof ApiError ? err.message : '请切换其他线路重试');
        setShowStatusCard(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentItem.id, selectedSourceId]);

  const tryFailover = useCallback(
    (reason: string) => {
      // 1. Try next untried variant in current plan (includes tv_compat_proxy CORS safety net!)
      const variants = plan?.quality_variants ?? [];
      if (activeVariant) {
        triedVariantsRef.current.add(activeVariant.id || activeVariant.url);
      }
      const nextVar = variants.find(
        (v) => !triedVariantsRef.current.has(v.id || v.url) && v.url !== activeVariant?.url,
      );
      if (nextVar) {
        const video = videoRef.current;
        if (video && Number.isFinite(video.currentTime) && video.currentTime > 2) {
          resumeOverrideSecRef.current = video.currentTime;
        }
        onToast(`正在自动切换至「${nextVar.label}」…`);
        setActiveVariant(nextVar);
        return;
      }

      // 2. Try next untried source across current tier then opposite tier
      const curId = plan?.source_id || selectedSourceId;
      if (curId) triedSourcesRef.current.add(curId);
      const candidates =
        activeTier === 'quark_premium'
          ? [...quarkSources, ...standardSources]
          : [...standardSources, ...quarkSources];
      const nextSrc = candidates.find((s) => !triedSourcesRef.current.has(s.id));
      if (nextSrc) {
        const video = videoRef.current;
        if (video && Number.isFinite(video.currentTime) && video.currentTime > 2) {
          resumeOverrideSecRef.current = video.currentTime;
        }
        const nextTier = nextSrc.source_tier === 'quark_premium' ? 'quark_premium' : 'standard';
        setActiveTier(nextTier);
        setSelectedSourceId(nextSrc.id);
        onToast(`当前线路异常，已自动切至「${nextSrc.clean_name || '备用线路'}」`);
        return;
      }

      setStatusKind('error');
      setStatusMain('播放遇到异常');
      setStatusHint(reason || '请尝试在左侧换源区选择其他线路');
      setShowStatusCard(true);
    },
    [activeTier, activeVariant, onToast, plan, quarkSources, selectedSourceId, standardSources],
  );

  // Attach media stream (Native HLS / hls.js / Direct MP4) whenever activeVariant changes
  useEffect(() => {
    const video = videoRef.current;
    const url = activeVariant?.url;
    if (!video || !url || !plan) return;

    destroyHls();
    setNeedsGesture(false);
    setStatusKind('loading');
    setStatusMain(activeVariant.direct_cdn ? '正在直连夸克高速 CDN…' : '正在缓冲视频流…');
    setStatusHint(activeVariant.label || '');
    setShowStatusCard(true);

    const startSec =
      resumeOverrideSecRef.current !== null
        ? resumeOverrideSecRef.current
        : plan.resume_position_ms > 4000
          ? plan.resume_position_ms / 1000
          : 0;
    resumeOverrideSecRef.current = null;

    const isHls =
      activeVariant.protocol === 'hls' || url.toLowerCase().includes('.m3u8');
    const isQuark = plan.source_tier === 'quark_premium';

    const startPlayback = () => {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err: Error) => {
          if (err?.name === 'NotAllowedError') {
            setNeedsGesture(true);
            setShowStatusCard(false);
          }
        });
      }
    };

    const onLoadedMeta = () => {
      if (startSec > 2 && Number.isFinite(video.duration) && startSec < video.duration - 8) {
        try {
          video.currentTime = startSec;
        } catch {
          /* ignore */
        }
      }
      startPlayback();
    };

    const onPlaying = () => {
      if (bufferTimerRef.current) {
        window.clearTimeout(bufferTimerRef.current);
        bufferTimerRef.current = null;
      }
      setStatusKind('idle');
      setShowStatusCard(false);
      setNeedsGesture(false);
    };

    const onWaiting = () => {
      // Quiet brief buffering: only surface overlay if stalled > 1.2s
      if (bufferTimerRef.current) window.clearTimeout(bufferTimerRef.current);
      bufferTimerRef.current = window.setTimeout(() => {
        setStatusKind('loading');
        setStatusMain('正在缓冲…');
        setStatusHint(activeVariant.label || '');
        setShowStatusCard(true);
      }, 1200);
    };

    const onVideoError = () => {
      tryFailover('视频流加载失败，正在尝试备用线路');
    };

    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', onVideoError);

    if (
      isHls &&
      !shouldPreferNativeHls(isHls, isQuark, false, video, Boolean(activeVariant.direct_cdn)) &&
      Hls.isSupported()
    ) {
      const cfg = buildAdaptiveHlsConfig({
        isMobile: false,
        isHighBitrate: isHighBitrateLabel(activeVariant.label),
        isQuark,
        startPositionSec: startSec,
      });
      const hls = new Hls(cfg);
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        startPlayback();
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          tryFailover(`网络流异常 (${data.details})`);
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          try {
            hls.recoverMediaError();
          } catch {
            tryFailover(`媒体解码异常 (${data.details})`);
          }
        } else {
          tryFailover(`播放中断 (${data.details})`);
        }
      });
    } else {
      video.src = url;
      video.load();
    }

    return () => {
      if (bufferTimerRef.current) {
        window.clearTimeout(bufferTimerRef.current);
        bufferTimerRef.current = null;
      }
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', onVideoError);
      destroyHls();
    };
  }, [activeVariant, destroyHls, plan, tryFailover]);

  // Periodic progress reporting
  useEffect(() => {
    const timer = window.setInterval(() => reportCurrentProgress(false), 10_000);
    return () => {
      window.clearInterval(timer);
      reportCurrentProgress(true);
    };
  }, [reportCurrentProgress]);

  const handleSeek = useCallback((deltaSec: number) => {
    const video = videoRef.current;
    if (!video) return;
    const next = clampCarSeekTime(video.currentTime, deltaSec, video.duration);
    video.currentTime = next;
    onToast(`${deltaSec > 0 ? '快进' : '快退'} ${Math.abs(deltaSec)} 秒 · ${formatCarMediaTime(next)}`);
  }, [onToast]);

  const handleStepEpisode = useCallback(
    (delta: number) => {
      if (currentEpIndex < 0) return;
      const nextEp = episodes[currentEpIndex + delta];
      if (!nextEp) return;
      reportCurrentProgress(true);
      resumeOverrideSecRef.current = 0;
      setSelectedSourceId(undefined);
      setCurrentItem(nextEp);
      onEpisodeChanged?.(nextEp);
    },
    [currentEpIndex, episodes, onEpisodeChanged, reportCurrentProgress],
  );

  const handleClose = useCallback(() => {
    reportCurrentProgress(true);
    setPlayerTheater(false);
    destroyHls();
    onClose();
  }, [destroyHls, onClose, reportCurrentProgress, setPlayerTheater]);

  // Steering wheel / hardware MediaSession integration
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title:
          detail.kind === 'series'
            ? `${detail.title} · 第${currentItem.episode_number}集`
            : detail.title,
        artist: 'ZhenFlow 车机影院',
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => handleSeek(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => handleSeek(15));
      navigator.mediaSession.setActionHandler(
        'previoustrack',
        hasPrev ? () => handleStepEpisode(-1) : null,
      );
      navigator.mediaSession.setActionHandler(
        'nexttrack',
        hasNext ? () => handleStepEpisode(1) : null,
      );
    } catch {
      /* ignore unsupported action handlers */
    }
    return () => {
      try {
        navigator.mediaSession.setActionHandler('seekbackward', null);
        navigator.mediaSession.setActionHandler('seekforward', null);
        navigator.mediaSession.setActionHandler('previoustrack', null);
        navigator.mediaSession.setActionHandler('nexttrack', null);
      } catch {
        /* ignore */
      }
    };
  }, [detail.kind, detail.title, currentItem.episode_number, handleSeek, handleStepEpisode, hasPrev, hasNext]);

  // Keyboard shortcuts inside player (Escape exits fullscreen first, then closes player)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (theater) {
          setPlayerTheater(false);
        } else {
          handleClose();
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setPlayerTheater(!theater);
      } else if (document.activeElement === videoRef.current) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          handleSeek(-15);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          handleSeek(15);
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          const v = videoRef.current;
          if (v) {
            if (v.paused) void v.play().catch(() => {});
            else v.pause();
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleClose, handleSeek, setPlayerTheater, theater]);

  const displayedSources = activeTier === 'quark_premium' ? quarkSources : standardSources;
  const qualityVariants = (plan?.quality_variants ?? []).filter((v) => v.id !== 'tv_compat_proxy');

  return (
    <div
      ref={panelRef}
      data-car-overlay="true"
      className={`zf-car-player${theater ? ' zf-car-theater' : ''}${fsBarVisible ? ' zf-car-fs-bar-on' : ''}`}
    >
      <div className="zf-car-play-body">
        {/* 左侧 30% 控制与选集栏 */}
        <aside className="zf-car-play-side">
          <div>
            <div className="zf-car-play-title">
              {detail.title}
              {detail.kind === 'series' ? ` · 第 ${currentItem.episode_number} 集` : ''}
            </div>
            <div className="zf-car-play-sub">
              <span>{activeVariant?.label || plan?.selected_quality || '正在解析'}</span>
              {activeVariant?.direct_cdn && (
                <span className="zf-car-direct-tag">⚡ QuarkTV 零中转直连</span>
              )}
            </div>
          </div>

          {/* 3 × 2 驾驶者左手顺手操作网格 */}
          <div className="zf-car-play-actions" data-car-group="playhead" data-car-group-type="grid">
            <button type="button" className="zf-car-pbtn" onClick={handleClose}>
              <ArrowLeft className="h-5 w-5" />
              <b>返回选集</b>
            </button>
            <button
              type="button"
              className="zf-car-pbtn"
              disabled={!hasPrev}
              onClick={() => handleStepEpisode(-1)}
            >
              <SkipBack className="h-5 w-5" />
              <b>上一集</b>
            </button>
            <button type="button" className="zf-car-pbtn" onClick={() => handleSeek(-15)}>
              <Rewind className="h-5 w-5" />
              <b>快退15秒</b>
            </button>
            <button type="button" className="zf-car-pbtn" onClick={() => handleSeek(15)}>
              <FastForward className="h-5 w-5" />
              <b>快进15秒</b>
            </button>
            <button
              type="button"
              className="zf-car-pbtn"
              disabled={!hasNext}
              onClick={() => handleStepEpisode(1)}
            >
              <SkipForward className="h-5 w-5" />
              <b>下一集</b>
            </button>
            <button
              type="button"
              className="zf-car-pbtn primary"
              onClick={() => setPlayerTheater(!theater)}
            >
              {theater ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
              <b>{theater ? '退出全屏' : '全屏'}</b>
            </button>
          </div>

          {/* 换源与画质区 */}
          <section className="zf-car-side-block">
            <div className="zf-car-side-head">
              <span>换源与画质</span>
              <small>
                夸克 {quarkSources.length} · 稳定 {standardSources.length}
              </small>
            </div>
            <div className="zf-car-seg-tabs" data-car-group="playtabs" data-car-group-type="row">
              <button
                type="button"
                className={`zf-car-seg-tab quark${activeTier === 'quark_premium' ? ' on' : ''}`}
                onClick={() => {
                  setActiveTier('quark_premium');
                  if (quarkSources[0]) {
                    const v = videoRef.current;
                    if (v && v.currentTime > 2) resumeOverrideSecRef.current = v.currentTime;
                    setSelectedSourceId(quarkSources[0].id);
                  }
                }}
              >
                💎 夸克直连 ({quarkSources.length})
              </button>
              <button
                type="button"
                className={`zf-car-seg-tab${activeTier === 'standard' ? ' on' : ''}`}
                onClick={() => {
                  setActiveTier('standard');
                  if (standardSources[0]) {
                    const v = videoRef.current;
                    if (v && v.currentTime > 2) resumeOverrideSecRef.current = v.currentTime;
                    setSelectedSourceId(standardSources[0].id);
                  }
                }}
              >
                ⚡ 稳定线路 ({standardSources.length})
              </button>
            </div>

            <div className="zf-car-side-pills" data-car-group="playlines" data-car-group-type="row">
              {displayedSources.map((src, idx) => {
                const pill = formatCarSourcePill(src, idx);
                const isOn = (plan?.source_id || selectedSourceId) === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    data-car-active={isOn ? 'true' : undefined}
                    className={`zf-car-pill${src.source_tier === 'quark_premium' ? ' quark' : ''}${isOn ? ' on' : ''}`}
                    onClick={() => {
                      const v = videoRef.current;
                      if (v && v.currentTime > 2) resumeOverrideSecRef.current = v.currentTime;
                      setSelectedSourceId(src.id);
                    }}
                  >
                    <span>{pill.title}</span>
                    {pill.meta && <small>{pill.meta}</small>}
                  </button>
                );
              })}
              {displayedSources.length === 0 && (
                <span style={{ fontSize: 16, color: 'var(--car-muted)' }}>当前分类暂无可用线路</span>
              )}
            </div>

            {qualityVariants.length > 1 && (
              <div className="zf-car-side-pills" data-car-group="playquality" data-car-group-type="row">
                {qualityVariants.map((v) => {
                  const isOn = activeVariant?.id === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`zf-car-pill${v.direct_cdn ? ' quark' : ''}${isOn ? ' on' : ''}`}
                      onClick={() => {
                        const vid = videoRef.current;
                        if (vid && vid.currentTime > 2) resumeOverrideSecRef.current = vid.currentTime;
                        setActiveVariant(v);
                      }}
                    >
                      {v.direct_cdn ? '⚡ ' : ''}
                      {v.label}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 选集区 */}
          {episodes.length > 1 && (
            <section className="zf-car-side-block" style={{ flex: '1 1 0', minHeight: 120 }}>
              <div className="zf-car-side-head">
                <span>选集</span>
                <small>共 {episodes.length} 集</small>
              </div>
              <div className="zf-car-side-eps" data-car-group="playeps" data-car-group-type="grid">
                {episodes.map((ep) => {
                  const isOn = ep.id === currentItem.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      data-car-active={isOn ? 'true' : undefined}
                      className={`zf-car-ep-btn${isOn ? ' on' : ''}${ep.quark_cached ? ' cached' : ''}`}
                      onClick={() => {
                        if (ep.id === currentItem.id) return;
                        reportCurrentProgress(true);
                        resumeOverrideSecRef.current = 0;
                        setSelectedSourceId(undefined);
                        setCurrentItem(ep);
                        onEpisodeChanged?.(ep);
                      }}
                    >
                      {ep.episode_number}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </aside>

        {/* 右侧 70% 纯净 16:9 播放舞台 */}
        <div className="zf-car-play-stage" data-car-group="playstage" data-car-group-type="row">
          <video
            ref={videoRef}
            controls
            playsInline
            preload="metadata"
            tabIndex={0}
            crossOrigin={isSameOriginStream ? 'anonymous' : undefined}
            onPause={() => reportCurrentProgress(true)}
            onEnded={() => {
              reportCurrentProgress(true);
              if (hasNext) {
                onToast('本集播放结束，即将自动连播下一集');
                handleStepEpisode(1);
              }
            }}
          >
            {(plan?.subtitles ?? []).map((sub, i) => (
              <track
                key={`${sub.url}-${i}`}
                kind="subtitles"
                label={sub.label}
                srcLang={sub.language}
                src={sub.url}
              />
            ))}
          </video>

          {needsGesture && (
            <button
              type="button"
              className="zf-car-play-start"
              onClick={() => {
                setNeedsGesture(false);
                void videoRef.current?.play().catch(() => {});
              }}
            >
              <Play className="h-9 w-9 fill-white" />
              <span>开始播放</span>
            </button>
          )}

          {showStatusCard && statusKind !== 'idle' && (
            <div className={`zf-car-play-status${statusKind === 'error' ? ' error' : ''}`} role="status">
              {statusKind === 'loading' && (
                <Loader2 className="h-8 w-8 flex-shrink-0 animate-spin text-[#769aff]" />
              )}
              <div>
                <div className="zf-car-play-status-main">{statusMain}</div>
                {statusHint && <div className="zf-car-play-status-hint">{statusHint}</div>}
                {statusKind === 'error' && plan?.requires_quark_bind && (
                  <div className="zf-car-modal-actions" style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="zf-car-btn teal"
                      style={{ minHeight: 46, fontSize: 18, padding: '0 20px' }}
                      onClick={onRequireQuarkBind}
                    >
                      立即扫码绑定夸克
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 全屏模式 3 秒自动隐藏顶部浮条 */}
      <div
        ref={fsBarRef}
        className="zf-car-fs-bar"
        data-car-group={theater ? 'playfs' : undefined}
        data-car-group-type="row"
        onFocus={wakeFsBar}
      >
        <button type="button" className="zf-car-btn" onClick={() => handleSeek(-15)}>
          快退15秒
        </button>
        <button type="button" className="zf-car-btn" onClick={() => handleSeek(15)}>
          快进15秒
        </button>
        <button
          type="button"
          className="zf-car-btn primary"
          onClick={() => setPlayerTheater(false)}
        >
          退出全屏
        </button>
      </div>
    </div>
  );
}
