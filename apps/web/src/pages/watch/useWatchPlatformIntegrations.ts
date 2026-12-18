import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { formatEpisodeTag, optimizeImageUrl } from '../../lib/format';
import {
  getFullscreenElement,
  toggleElementFullscreen,
  unlockScreenOrientation,
} from '../../lib/playbackEngine';
import type { MediaDetail, PlayableItemDto } from '../../types/api';
import {
  PLAYBACK_RATES,
  type ManagedSubtitleTrack,
  type OpenPopover,
  type WakeLockSentinelLike,
  type WebkitVideoElement,
} from './types';

interface UseWatchPlatformIntegrationsOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  userPausedRef: MutableRefObject<boolean>;
  canMediaSession: boolean;
  canWakeLock: boolean;
  activeStreamKey: string | null;
  mediaDetail: MediaDetail | null;
  currentEpisode: PlayableItemDto | null;
  prevEpisode: PlayableItemDto | null;
  effectiveNextItemId: string | null;
  playing: boolean;
  durationSec: number;
  currentTimeSec: number;
  playbackRate: number;
  volume: number;
  webFullscreen: boolean;
  isEpisodic: boolean;
  activeSubId: string | null;
  managedSubtitles: ManagedSubtitleTrack[];
  setIsFullscreen: (fs: boolean) => void;
  setWebFullscreen: (fs: boolean) => void;
  setOpenPopover: (updater: OpenPopover | ((cur: OpenPopover) => OpenPopover)) => void;
  setAutoNextCountdown: (n: number | null) => void;
  togglePlay: () => void;
  seekBy: (deltaSec: number) => void;
  applyVolume: (vol: number, toast?: boolean) => void;
  toggleMute: () => void;
  toggleFullscreen: () => Promise<void>;
  applyPlaybackRate: (rate: number) => void;
  selectSubtitleTrack: (trackId: string | null) => Promise<void>;
  revealControls: (interactiveHold?: boolean) => void;
  navigateToEpisode: (itemId: string) => void;
  sendHeartbeat: (force?: boolean, options?: { keepalive?: boolean }) => Promise<void>;
}

/**
 * Integrates browser platform APIs for WatchPage: heartbeat flush, fullscreen listeners,
 * web-fullscreen scroll lock, MediaSession lock-screen controls, Screen Wake Lock, and hotkeys.
 */
export function useWatchPlatformIntegrations({
  videoRef,
  userPausedRef,
  canMediaSession,
  canWakeLock,
  activeStreamKey,
  mediaDetail,
  currentEpisode,
  prevEpisode,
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
}: UseWatchPlatformIntegrationsOptions) {
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);

  // Periodic watch progress heartbeat (10s) + reliable visibilitychange/pagehide/beforeunload/unmount keepalive flush
  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      if (v && !v.paused && !v.ended) void sendHeartbeat(false);
    }, 10_000);
    const flushExit = () => void sendHeartbeat(true, { keepalive: true });
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushExit();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushExit);
    window.addEventListener('beforeunload', flushExit);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flushExit);
      window.removeEventListener('beforeunload', flushExit);
      flushExit();
    };
  }, [sendHeartbeat, videoRef]);

  // Fullscreen state synchronization + unmount cleanup
  useEffect(() => {
    const syncFs = () => {
      const active = Boolean(getFullscreenElement());
      setIsFullscreen(active);
      if (!active) unlockScreenOrientation();
    };
    const v = videoRef.current as WebkitVideoElement | null;
    const onWebkitBegin = () => setIsFullscreen(true);
    const onWebkitEnd = () => { setIsFullscreen(false); unlockScreenOrientation(); };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    v?.addEventListener('webkitbeginfullscreen', onWebkitBegin);
    v?.addEventListener('webkitendfullscreen', onWebkitEnd);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
      v?.removeEventListener('webkitbeginfullscreen', onWebkitBegin);
      v?.removeEventListener('webkitendfullscreen', onWebkitEnd);
    };
  }, [activeStreamKey, setIsFullscreen, videoRef]);

  useEffect(() => {
    return () => {
      if (getFullscreenElement()) void toggleElementFullscreen(null, false);
      else unlockScreenOrientation();
    };
  }, []);

  useEffect(() => {
    if (!webFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prevOverflow; };
  }, [webFullscreen]);

  // MediaSession metadata & transport handlers
  useEffect(() => {
    if (!canMediaSession || !mediaDetail) return;
    try {
      const epStr = currentEpisode
        ? formatEpisodeTag(mediaDetail.kind, currentEpisode.season_number, currentEpisode.episode_number)
        : '';
      const artSrc = optimizeImageUrl(mediaDetail.poster_url || mediaDetail.backdrop_url, 512) || mediaDetail.poster_url;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: mediaDetail.title,
        artist: epStr ? `${epStr}${currentEpisode?.title ? ` · ${currentEpisode.title}` : ''}` : 'ZhenFlow 帧流影院',
        album: 'ZhenFlow',
        artwork: artSrc ? [{ src: artSrc, sizes: '512x512', type: 'image/webp' }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () => {
        userPausedRef.current = false;
        videoRef.current?.play().catch(() => {});
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        userPausedRef.current = true;
        videoRef.current?.pause();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
      navigator.mediaSession.setActionHandler('previoustrack', prevEpisode ? () => navigateToEpisode(prevEpisode.id) : null);
      navigator.mediaSession.setActionHandler('nexttrack', effectiveNextItemId ? () => navigateToEpisode(effectiveNextItemId) : null);
    } catch { /* ignore unsupported MediaSession actions */ }
    return () => {
      for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack'] as const) {
        try { navigator.mediaSession.setActionHandler(a, null); } catch { /* ignore */ }
      }
    };
  }, [canMediaSession, mediaDetail, currentEpisode, prevEpisode, effectiveNextItemId, seekBy, navigateToEpisode, userPausedRef, videoRef]);

  const positionBucket = Math.floor(currentTimeSec / 5);
  useEffect(() => {
    if (!canMediaSession) return;
    try {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      if (durationSec > 0 && Number.isFinite(durationSec) && typeof navigator.mediaSession.setPositionState === 'function') {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate,
          position: Math.min(durationSec, Math.max(0, currentTimeSec)),
        });
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canMediaSession, playing, durationSec, playbackRate, positionBucket]);

  // Screen Wake Lock while actively playing
  useEffect(() => {
    if (!canWakeLock) return;
    let cancelled = false;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } };
    const acquire = async () => {
      if (!playing || document.visibilityState !== 'visible' || cancelled) return;
      try {
        if (!wakeLockRef.current || wakeLockRef.current.released) {
          wakeLockRef.current = (await nav.wakeLock?.request('screen')) ?? null;
        }
      } catch { /* ignore */ }
    };
    const release = () => {
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        void wakeLockRef.current.release().catch(() => {});
      }
      wakeLockRef.current = null;
    };
    if (playing) void acquire();
    else release();
    const onVis = () => {
      if (document.visibilityState === 'visible' && playing) void acquire();
      else release();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      release();
    };
  }, [canWakeLock, playing]);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === ' ' || key === 'k' || key === 'K') { e.preventDefault(); togglePlay(); revealControls(); }
      else if (key === 'ArrowLeft') { e.preventDefault(); seekBy(e.shiftKey ? -30 : -5); revealControls(); }
      else if (key === 'ArrowRight') { e.preventDefault(); seekBy(e.shiftKey ? 30 : 5); revealControls(); }
      else if (key === 'ArrowUp') { e.preventDefault(); applyVolume(volume + 0.1); }
      else if (key === 'ArrowDown') { e.preventDefault(); applyVolume(volume - 0.1); }
      else if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); }
      else if (key === 'f' || key === 'F') { e.preventDefault(); void toggleFullscreen(); }
      else if (key === '[') {
        e.preventDefault();
        const idx = PLAYBACK_RATES.indexOf(playbackRate as (typeof PLAYBACK_RATES)[number]);
        applyPlaybackRate(PLAYBACK_RATES[Math.max(0, idx - 1)]);
      } else if (key === ']') {
        e.preventDefault();
        const idx = PLAYBACK_RATES.indexOf(playbackRate as (typeof PLAYBACK_RATES)[number]);
        applyPlaybackRate(PLAYBACK_RATES[Math.min(PLAYBACK_RATES.length - 1, idx + 1)]);
      } else if (key === '0') { e.preventDefault(); applyPlaybackRate(1); }
      else if (key === 'c' || key === 'C') {
        e.preventDefault();
        if (activeSubId) void selectSubtitleTrack(null);
        else if (managedSubtitles.length > 0) void selectSubtitleTrack(managedSubtitles[0].id);
        else setOpenPopover('subtitle');
      } else if ((key === 'e' || key === 'E') && isEpisodic) {
        e.preventDefault();
        setOpenPopover((cur) => (cur === 'episodes' ? null : 'episodes'));
        revealControls();
      } else if ((key === 'n' || key === 'N') && effectiveNextItemId) {
        e.preventDefault();
        navigateToEpisode(effectiveNextItemId);
      } else if ((key === 'p' || key === 'P') && prevEpisode) {
        e.preventDefault();
        navigateToEpisode(prevEpisode.id);
      } else if (key === 'Escape') {
        setOpenPopover(null);
        setWebFullscreen(false);
        setAutoNextCountdown(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    togglePlay, seekBy, volume, applyVolume, toggleMute, toggleFullscreen, playbackRate, applyPlaybackRate,
    activeSubId, managedSubtitles, selectSubtitleTrack, revealControls, isEpisodic, effectiveNextItemId,
    prevEpisode, navigateToEpisode, setOpenPopover, setWebFullscreen, setAutoNextCountdown,
  ]);
}
