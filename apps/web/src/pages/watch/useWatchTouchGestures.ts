import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject, type TouchEvent } from 'react';
import { nextControlsVisibilityOnTouchTap, type PlayerInputMode } from '../../lib/playbackHealth';
import { savePlayerPrefs } from '../../lib/playerPrefs';
import type { OpenPopover } from './types';

interface TouchGestureState {
  startX: number;
  startY: number;
  startTimeMs: number;
  startVideoSec: number;
  startVolume: number;
  startBrightness: number;
  side: 'left' | 'right';
  mode: 'pending' | 'seek' | 'longpress' | 'vertical' | 'brightness' | 'volume';
  longPressTimer: number | null;
  prevRate: number;
  previewSec: number | null;
}

interface UseWatchTouchGesturesOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  durationSec: number;
  anyFullscreen: boolean;
  playbackRateRef: MutableRefObject<number>;
  volumeRef: MutableRefObject<number>;
  brightnessRef: MutableRefObject<number>;
  controlsVisibleRef: MutableRefObject<boolean>;
  openPopoverRef: MutableRefObject<OpenPopover>;
  isUserSeekingRef: MutableRefObject<boolean>;
  currentPosMsRef: MutableRefObject<number>;
  playbackStartSecRef: MutableRefObject<number>;
  stallSinceMsRef: MutableRefObject<number | null>;
  lastInputModeRef: MutableRefObject<PlayerInputMode>;
  lastTouchAtMsRef: MutableRefObject<number>;
  clearHideTimer: () => void;
  setControlsShown: (next: boolean) => void;
  setOpenPopover: (p: OpenPopover) => void;
  setCurrentTimeSec: (sec: number) => void;
  setVolume: (vol: number) => void;
  setMuted: (muted: boolean) => void;
  setAutoplayMutedFallback: (fallback: boolean) => void;
  setVideoBrightness: (b: number) => void;
  seekBy: (deltaSec: number) => void;
  togglePlay: () => void;
}

export function useWatchTouchGestures({
  containerRef,
  videoRef,
  durationSec,
  anyFullscreen,
  playbackRateRef,
  volumeRef,
  brightnessRef,
  controlsVisibleRef,
  openPopoverRef,
  isUserSeekingRef,
  currentPosMsRef,
  playbackStartSecRef,
  stallSinceMsRef,
  lastInputModeRef,
  lastTouchAtMsRef,
  clearHideTimer,
  setControlsShown,
  setOpenPopover,
  setCurrentTimeSec,
  setVolume,
  setMuted,
  setAutoplayMutedFallback,
  setVideoBrightness,
  seekBy,
  togglePlay,
}: UseWatchTouchGesturesOptions) {
  const [gestureSeekPreview, setGestureSeekPreview] = useState<{ targetSec: number; deltaSec: number } | null>(null);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<{ side: 'left' | 'right'; sec: number; nonce: number } | null>(null);
  const [longPressSpeedActive, setLongPressSpeedActive] = useState(false);
  const [gestureVerticalHud, setGestureVerticalHud] = useState<{ kind: 'brightness' | 'volume'; pct: number } | null>(null);

  const touchGestureRef = useRef<TouchGestureState | null>(null);
  const lastTapRef = useRef<{ timeMs: number; side: 'left' | 'center' | 'right'; timer: number | null }>({
    timeMs: 0,
    side: 'center',
    timer: null,
  });
  const doubleTapTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (doubleTapTimerRef.current) window.clearTimeout(doubleTapTimerRef.current);
      if (lastTapRef.current.timer) window.clearTimeout(lastTapRef.current.timer);
      if (touchGestureRef.current?.longPressTimer) window.clearTimeout(touchGestureRef.current.longPressTimer);
    };
  }, []);

  const triggerDoubleTapCue = useCallback((side: 'left' | 'right', sec: number) => {
    setDoubleTapFeedback({ side, sec, nonce: Date.now() });
    if (doubleTapTimerRef.current) window.clearTimeout(doubleTapTimerRef.current);
    doubleTapTimerRef.current = window.setTimeout(() => setDoubleTapFeedback(null), 650);
  }, []);

  const handleVideoTouchStart = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) return;
      lastInputModeRef.current = 'touch';
      lastTouchAtMsRef.current = Date.now();
      clearHideTimer();
      const touch = e.touches[0];
      const v = videoRef.current;
      if (!v) return;
      if (touchGestureRef.current?.longPressTimer) {
        window.clearTimeout(touchGestureRef.current.longPressTimer);
      }
      const rect = containerRef.current?.getBoundingClientRect();
      const ratioX = rect && rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
      const state: TouchGestureState = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTimeMs: Date.now(),
        startVideoSec: v.currentTime || 0,
        startVolume: volumeRef.current,
        startBrightness: brightnessRef.current,
        side: ratioX < 0.5 ? 'left' : 'right',
        mode: 'pending',
        longPressTimer: null,
        prevRate: playbackRateRef.current,
        previewSec: null,
      };
      state.longPressTimer = window.setTimeout(() => {
        if (touchGestureRef.current === state && state.mode === 'pending' && !v.paused) {
          state.mode = 'longpress';
          v.playbackRate = 2;
          setLongPressSpeedActive(true);
        }
      }, 380);
      touchGestureRef.current = state;
    },
    [brightnessRef, clearHideTimer, containerRef, lastInputModeRef, lastTouchAtMsRef, playbackRateRef, videoRef, volumeRef],
  );

  const handleVideoTouchMove = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      const g = touchGestureRef.current;
      if (!g || e.touches.length !== 1) return;
      lastTouchAtMsRef.current = Date.now();
      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (g.mode === 'pending' && (absX > 12 || absY > 12)) {
        if (g.longPressTimer) {
          window.clearTimeout(g.longPressTimer);
          g.longPressTimer = null;
        }
        if (absX > absY * 1.25 && absX >= 18) {
          g.mode = 'seek';
          isUserSeekingRef.current = true;
        } else if (absY > 18) {
          g.mode = anyFullscreen ? (g.side === 'left' ? 'brightness' : 'volume') : 'vertical';
        }
      }

      if (g.mode === 'seek') {
        const width = containerRef.current?.clientWidth || window.innerWidth || 360;
        const dur = durationSec > 0 ? durationSec : 3600;
        const spanSec = Math.min(180, Math.max(45, dur * 0.35));
        const deltaSec = Math.round((dx / width) * spanSec);
        const targetSec = Math.max(0, Math.min(dur, g.startVideoSec + deltaSec));
        g.previewSec = targetSec;
        setGestureSeekPreview({ targetSec, deltaSec: Math.round(targetSec - g.startVideoSec) });
      } else if (g.mode === 'brightness') {
        const height = containerRef.current?.clientHeight || window.innerHeight || 360;
        const delta = (-dy / Math.max(200, height * 0.7)) * 0.9;
        const nextB = Math.max(0.35, Math.min(1.25, Math.round((g.startBrightness + delta) * 100) / 100));
        setVideoBrightness(nextB);
        setGestureVerticalHud({ kind: 'brightness', pct: Math.round(((nextB - 0.35) / 0.9) * 100) });
      } else if (g.mode === 'volume') {
        const height = containerRef.current?.clientHeight || window.innerHeight || 360;
        const delta = -dy / Math.max(200, height * 0.65);
        const nextV = Math.max(0, Math.min(1, Math.round((g.startVolume + delta) * 100) / 100));
        setVolume(nextV);
        setMuted(nextV === 0);
        setAutoplayMutedFallback(false);
        savePlayerPrefs({ volume: nextV, muted: nextV === 0 });
        if (videoRef.current) {
          videoRef.current.volume = nextV;
          videoRef.current.muted = nextV === 0;
        }
        setGestureVerticalHud({ kind: 'volume', pct: Math.round(nextV * 100) });
      }
    },
    [
      anyFullscreen, containerRef, durationSec, isUserSeekingRef, lastTouchAtMsRef,
      setAutoplayMutedFallback, setMuted, setVideoBrightness, setVolume, videoRef,
    ],
  );

  const finishTouchGesture = useCallback(
    (e?: TouchEvent<HTMLDivElement>) => {
      const g = touchGestureRef.current;
      touchGestureRef.current = null;
      if (!g) return;
      lastInputModeRef.current = 'touch';
      lastTouchAtMsRef.current = Date.now();
      clearHideTimer();
      if (g.longPressTimer) window.clearTimeout(g.longPressTimer);

      if (g.mode === 'longpress') {
        if (videoRef.current) videoRef.current.playbackRate = g.prevRate;
        setLongPressSpeedActive(false);
        return;
      }

      if (g.mode === 'brightness' || g.mode === 'volume') {
        setGestureVerticalHud(null);
        return;
      }

      if (g.mode === 'seek') {
        isUserSeekingRef.current = false;
        setGestureSeekPreview(null);
        if (g.previewSec !== null && videoRef.current) {
          videoRef.current.currentTime = g.previewSec;
          setCurrentTimeSec(g.previewSec);
          currentPosMsRef.current = g.previewSec * 1000;
          playbackStartSecRef.current = g.previewSec;
          stallSinceMsRef.current = null;
        }
        return;
      }

      if (g.mode === 'vertical' || !e) return;

      if (openPopoverRef.current) {
        const decision = nextControlsVisibilityOnTouchTap(controlsVisibleRef.current, true);
        if (decision.closePopover) setOpenPopover(null);
        setControlsShown(decision.visible);
        return;
      }

      const rect = containerRef.current?.getBoundingClientRect();
      const ratioX = rect && rect.width > 0 ? (g.startX - rect.left) / rect.width : 0.5;
      const side: 'left' | 'center' | 'right' = ratioX < 0.38 ? 'left' : ratioX > 0.62 ? 'right' : 'center';
      const now = Date.now();
      const prev = lastTapRef.current;

      if (now - prev.timeMs <= 280 && prev.side === side) {
        if (prev.timer) window.clearTimeout(prev.timer);
        lastTapRef.current = { timeMs: 0, side: 'center', timer: null };
        if (side === 'left') {
          seekBy(-10);
          triggerDoubleTapCue('left', 10);
        } else if (side === 'right') {
          seekBy(10);
          triggerDoubleTapCue('right', 10);
        } else {
          togglePlay();
        }
      } else {
        if (prev.timer) window.clearTimeout(prev.timer);
        const timer = window.setTimeout(() => {
          clearHideTimer();
          const decision = nextControlsVisibilityOnTouchTap(
            controlsVisibleRef.current,
            Boolean(openPopoverRef.current),
          );
          if (decision.closePopover) setOpenPopover(null);
          setControlsShown(decision.visible);
        }, 240);
        lastTapRef.current = { timeMs: now, side, timer };
      }
    },
    [
      clearHideTimer, containerRef, controlsVisibleRef, currentPosMsRef, isUserSeekingRef,
      lastInputModeRef, lastTouchAtMsRef, openPopoverRef, playbackStartSecRef, seekBy,
      setControlsShown, setCurrentTimeSec, setOpenPopover, stallSinceMsRef, togglePlay,
      triggerDoubleTapCue, videoRef,
    ],
  );

  return {
    gestureSeekPreview,
    doubleTapFeedback,
    longPressSpeedActive,
    gestureVerticalHud,
    handleVideoTouchStart,
    handleVideoTouchMove,
    finishTouchGesture,
  };
}
