import { useEffect, type MutableRefObject, type RefObject } from 'react';
import { loadGuestState } from '../../lib/guestStore';
import { isHighBitrateLabel, isMobileWebDevice, isSafeBrowserVariant, isTouchDevice } from '../../lib/playbackAccel';
import {
  advanceFailoverQueue,
  attachMediaStream,
  clampResumePosition,
  markVariantTried,
  type FailoverQueueState,
  type MediaStreamAttachment,
} from '../../lib/playbackEngine';
import {
  evaluateBlackScreen,
  evaluateStallRecovery,
  findHlsDowngradeVariant,
  getBufferAheadSec,
  MAX_EPISODE_RELOADS,
  readDecodedVideoFrames,
  readNativeAudioTracks,
  shouldAutoDowngradeDirectCdn,
  type LoadingStage,
  type PlaybackHealthState,
  type RecoveryReason,
} from '../../lib/playbackHealth';
import { shouldAllowMutedAutoplayFallback, shouldAttemptAutoPlay } from '../../lib/playerPrefs';
import type { ItemSourcesResponse, PlaybackPlan } from '../../types/api';
import { mapHlsTracks, type HlsLevelOption, type HlsTrackOption, type WebkitVideoElement } from './types';

export interface ActiveStreamDescriptor {
  readonly url: string;
  readonly protocol: string;
  readonly qualityLabel?: string | null;
  readonly directCdn: boolean;
  readonly isSameOrigin: boolean;
}

interface UseWatchStreamLifecycleOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  attachmentRef: MutableRefObject<MediaStreamAttachment | null>;
  plan: PlaybackPlan | null;
  activeStream: ActiveStreamDescriptor | null;
  activeVariantId: string | null;
  nativeHlsFailed: boolean;
  streamRetryNonce: number;
  sources: ItemSourcesResponse | null;
  itemId?: string;
  isLoggedIn: boolean;
  pendingSeekSecRef: MutableRefObject<number | null>;
  decodedFramesRef: MutableRefObject<number | null>;
  playbackStartSecRef: MutableRefObject<number>;
  stallSinceMsRef: MutableRefObject<number | null>;
  isUserSeekingRef: MutableRefObject<boolean>;
  isProgrammaticSeekRef: MutableRefObject<boolean>;
  userPausedRef: MutableRefObject<boolean>;
  playbackRateRef: MutableRefObject<number>;
  volumeRef: MutableRefObject<number>;
  mutedRef: MutableRefObject<boolean>;
  autoplayMutedRef: MutableRefObject<boolean>;
  activeSubIdRef: MutableRefObject<string | null>;
  failoverStateRef: MutableRefObject<FailoverQueueState>;
  reloadCountRef: MutableRefObject<number>;
  streamRefreshCountRef: MutableRefObject<number>;
  resolveStream: (targetSourceId?: string, preserveSec?: number) => Promise<void>;
  showToast: (msg: string) => void;
  setHlsLevels: (levels: HlsLevelOption[]) => void;
  setHlsCurrentLevel: (lvl: number) => void;
  setHlsAudioTracks: (tracks: HlsTrackOption[]) => void;
  setHlsAudioTrackIdx: (idx: number) => void;
  setHlsSubTracks: (tracks: HlsTrackOption[]) => void;
  setVideoDims: (dims: { w: number; h: number } | null) => void;
  setLoadingStage: (stage: LoadingStage) => void;
  setHealthState: (state: PlaybackHealthState) => void;
  setBuffering: (b: boolean) => void;
  setMuted: (m: boolean) => void;
  setAutoplayMutedFallback: (f: boolean) => void;
  setActiveVariantId: (id: string | null) => void;
  setStreamRetryNonce: (updater: (n: number) => number) => void;
  setNativeHlsFailed: (f: boolean) => void;
  setErrorReason: (r: RecoveryReason | undefined) => void;
  setErrorMediaCode: (code: number | undefined) => void;
  setResolveError: (err: string | null) => void;
}

export function useWatchStreamLifecycle({
  videoRef,
  attachmentRef,
  plan,
  activeStream,
  activeVariantId,
  nativeHlsFailed,
  streamRetryNonce,
  sources,
  itemId,
  isLoggedIn,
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
  autoplayMutedRef,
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
  setMuted,
  setAutoplayMutedFallback,
  setActiveVariantId,
  setStreamRetryNonce,
  setNativeHlsFailed,
  setErrorReason,
  setErrorMediaCode,
  setResolveError,
}: UseWatchStreamLifecycleOptions) {
  useEffect(() => {
    const video = videoRef.current as WebkitVideoElement | null;
    if (!video || !plan || !activeStream) return;
    attachmentRef.current?.destroy();
    attachmentRef.current = null;
    setHlsLevels([]); setHlsCurrentLevel(-1); setHlsAudioTracks([]); setHlsAudioTrackIdx(0); setHlsSubTracks([]); setVideoDims(null);
    setLoadingStage('connecting');
    setHealthState('loading');

    const guestSavedMs = !isLoggedIn && itemId ? (loadGuestState().progress[itemId]?.position_ms ?? 0) : 0;
    const effectiveResumeMs = plan.resume_position_ms > 0 ? plan.resume_position_ms : guestSavedMs;
    const targetResumeSec = pendingSeekSecRef.current ?? (effectiveResumeMs > 0 ? effectiveResumeMs / 1000 : 0);
    pendingSeekSecRef.current = null;
    const isHls = activeStream.protocol === 'hls' || activeStream.url.toLowerCase().includes('.m3u8');
    const isQuark = plan.source_tier === 'quark_premium';
    const isHighBitrate = isHighBitrateLabel(activeStream.qualityLabel || plan.selected_quality);

    decodedFramesRef.current = 0;
    playbackStartSecRef.current = targetResumeSec > 0 ? targetResumeSec : 0;
    stallSinceMsRef.current = Date.now();
    let recoveredThisMount = false;
    let firstFrameSeen = false;
    let rvfcId: number | null = null;
    let lastWatchdogTime = -1;
    let resumeApplied = false;

    const syncNativeAudioTracks = () => {
      if (attachmentRef.current?.hls) return;
      const tracks = readNativeAudioTracks(video);
      if (tracks.length > 1) {
        setHlsAudioTracks(tracks.map((t) => ({ index: t.index, name: t.name, lang: t.lang })));
        setHlsAudioTrackIdx(tracks.find((t) => t.enabled)?.index ?? 0);
      }
    };

    const disableNativeTextTracksIfOff = () => {
      if (activeSubIdRef.current || !video.textTracks) return;
      for (let i = 0; i < video.textTracks.length; i += 1) {
        const tr = video.textTracks[i];
        if (tr && tr.mode !== 'disabled') tr.mode = 'disabled';
      }
    };

    const attemptAutoPlay = async () => {
      if (!shouldAttemptAutoPlay({
        userPaused: userPausedRef.current,
        isPaused: video.paused,
        isEnded: video.ended,
        isUserSeeking: isUserSeekingRef.current,
      })) return;
      const isMobile = isMobileWebDevice();
      const shouldStartMuted = isMobile ? false : (mutedRef.current || autoplayMutedRef.current);
      video.defaultMuted = shouldStartMuted;
      video.volume = isMobile ? 1 : volumeRef.current;
      video.muted = shouldStartMuted;
      try {
        await video.play();
        if (!shouldStartMuted) {
          autoplayMutedRef.current = false;
          setAutoplayMutedFallback(false);
        }
      } catch (err) {
        const name = (err as { name?: string } | null)?.name;
        if (name === 'NotAllowedError' && shouldAllowMutedAutoplayFallback(isMobile) && !video.muted) {
          try {
            mutedRef.current = true;
            autoplayMutedRef.current = true;
            video.defaultMuted = true;
            video.muted = true;
            setMuted(true);
            setAutoplayMutedFallback(true);
            await video.play();
          } catch { /* keep controls visible so user can tap Play */ }
        }
      }
    };

    const applyResumeAndRate = (skipSeek = false) => {
      const isMobile = isMobileWebDevice();
      video.playbackRate = playbackRateRef.current;
      video.volume = isMobile ? 1 : volumeRef.current;
      const nextMuted = isMobile ? false : (mutedRef.current || autoplayMutedRef.current);
      video.defaultMuted = nextMuted;
      video.muted = nextMuted;
      if (!skipSeek) {
        const safeSeek = clampResumePosition(targetResumeSec, video.duration, {
          minResumeSec: 0.001,
          nearEndThresholdSec: 2,
        });
        if (safeSeek > 0) {
          isProgrammaticSeekRef.current = true;
          isUserSeekingRef.current = false;
          video.currentTime = safeSeek;
          playbackStartSecRef.current = safeSeek;
        }
      }
      void attemptAutoPlay();
    };

    const triggerAutoRecovery = (reason: RecoveryReason, mediaCode?: number): boolean => {
      if (recoveredThisMount) return true;
      const curPos = video.currentTime > 2 ? video.currentTime : targetResumeSec;

      if (reloadCountRef.current >= MAX_EPISODE_RELOADS) {
        recoveredThisMount = true;
        setHealthState('failed');
        setErrorReason(reason);
        setErrorMediaCode(mediaCode);
        setResolveError(
          reason === 'black_screen'
            ? '当前视频编码（如 HEVC / 杜比视界）浏览器无法渲染画面，且暂无更多兼容画质可切换。'
            : '已多次尝试自动恢复仍无法流畅播放，建议切换其他片源或使用本地播放器打开。',
        );
        return false;
      }

      if (reason === 'stall' && streamRefreshCountRef.current < 1) {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        streamRefreshCountRef.current += 1;
        if (curPos > 1) pendingSeekSecRef.current = curPos;
        setHealthState('recovering');
        showToast('网络缓冲停滞，正在自动刷新流连接并保留进度…');
        setStreamRetryNonce((n) => n + 1);
        return true;
      }

      const allSrcs = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])];
      const step = advanceFailoverQueue({
        state: failoverStateRef.current,
        currentSourceId: plan.source_id,
        currentVariantKey: activeVariantId,
        variants: plan.quality_variants ?? [],
        sources: allSrcs,
        variantPredicate: (v) => isSafeBrowserVariant(v),
        maxVariantsPerSourceWhenFallbackExists: 2,
        scoreVariant: (v) => {
          const hlsBonus =
            (reason === 'black_screen' || reason === 'fatal_error') &&
            (v.protocol === 'hls' || v.url.toLowerCase().includes('.m3u8'))
              ? 10_000
              : 0;
          const h = v.resolution_height ?? 720;
          const compat = h >= 720 && h <= 1080 ? 1000 + h : h <= 1080 ? 600 + h : 500;
          return hlsBonus + compat;
        },
        isVariantWorthTrying: (v, hasNext) =>
          !hasNext ||
          v.protocol === 'hls' ||
          v.url.toLowerCase().includes('.m3u8') ||
          (v.resolution_height ?? 720) >= 720,
      });
      failoverStateRef.current = step.nextState;

      if (step.action === 'switch_variant') {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        if (curPos > 1) pendingSeekSecRef.current = curPos;
        setHealthState('recovering');
        setActiveVariantId(step.variant.id);
        showToast(
          reason === 'black_screen'
            ? `检测到当前编码有声黑屏，已自动切换 H.264 兼容画质（${step.variant.label}）`
            : reason === 'fatal_error'
              ? `当前画质不兼容，已自动切换至 ${step.variant.label}`
              : `当前画质卡顿，已自动切换至 ${step.variant.label}`,
        );
        return true;
      }
      if (step.action === 'switch_source') {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        setHealthState('recovering');
        const tierHint = step.source.source_tier === 'quark_premium' ? '另一条夸克高速源' : '稳定直连线路';
        showToast(
          reason === 'black_screen' || reason === 'fatal_error'
            ? `当前片源编码不兼容，已自动切换至${tierHint}`
            : `当前线路响应较慢，已自动切换至${tierHint}`,
        );
        void resolveStream(step.source.id, curPos);
        return true;
      }

      recoveredThisMount = true;
      setHealthState('failed');
      setErrorReason(reason);
      setErrorMediaCode(mediaCode);
      setResolveError(
        reason === 'black_screen'
          ? '当前视频编码在浏览器中无画面输出，请尝试一键切换稳定线路或其他片源。'
          : '所有可用线路均未能顺利起播，您可以重试当前集、检查夸克绑定或标记错源。',
      );
      return false;
    };

    const onVideoFrame = () => {
      firstFrameSeen = true;
      decodedFramesRef.current = (decodedFramesRef.current ?? 0) + 1;
      stallSinceMsRef.current = null;
      setHealthState('playing');
      setBuffering(false);
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      rvfcId = video.requestVideoFrameCallback(onVideoFrame);
    }

    const bufferingStageTimer = window.setTimeout(() => { if (!firstFrameSeen) setLoadingStage('buffering'); }, 2200);
    const slowStageTimer = window.setTimeout(() => { if (!firstFrameSeen) setLoadingStage('slow_buffering'); }, 8000);
    const mountStartedAtMs = Date.now();

    const watchdogInterval = window.setInterval(() => {
      if (recoveredThisMount) return;
      const qualityFrames = readDecodedVideoFrames(video);
      if (qualityFrames !== null && qualityFrames > (decodedFramesRef.current ?? 0)) {
        decodedFramesRef.current = qualityFrames;
        if (qualityFrames > 0) firstFrameSeen = true;
      }
      if (!firstFrameSeen && video.readyState >= 2 && video.videoWidth > 0 && !video.paused) {
        firstFrameSeen = true;
      }

      if (activeStream.directCdn && !firstFrameSeen) {
        const triedVarKeys = new Set(Array.from(failoverStateRef.current.triedVariantKeys, (k) => `var:${k}`));
        const hlsFallback = findHlsDowngradeVariant(activeVariantId, plan.quality_variants, triedVarKeys);
        if (
          shouldAutoDowngradeDirectCdn({
            isDirectCdn: activeStream.directCdn,
            firstFrameSeen,
            elapsedMs: Date.now() - mountStartedAtMs,
            hasHlsFallback: Boolean(hlsFallback),
          }) &&
          hlsFallback
        ) {
          recoveredThisMount = true;
          failoverStateRef.current = markVariantTried(failoverStateRef.current, activeVariantId);
          const curPos = video.currentTime > 2 ? video.currentTime : targetResumeSec;
          if (curPos > 1) pendingSeekSecRef.current = curPos;
          setHealthState('recovering');
          setActiveVariantId(hlsFallback.id);
          showToast(`CDN 直连 6 秒未出画，已自动切换至 ${hlsFallback.label} (HLS)`);
          return;
        }
      }

      if (!video.paused && !video.ended && Math.abs(video.currentTime - lastWatchdogTime) > 0.15) {
        lastWatchdogTime = video.currentTime;
        stallSinceMsRef.current = null;
        if (firstFrameSeen || (decodedFramesRef.current ?? 0) > 0) setHealthState('playing');
      } else if (!video.paused && !video.ended && !isUserSeekingRef.current && stallSinceMsRef.current === null) {
        stallSinceMsRef.current = Date.now();
      }

      if (
        !firstFrameSeen &&
        evaluateBlackScreen({
          playbackStartedAtSec: playbackStartSecRef.current,
          currentSec: video.currentTime,
          decodedFrames: decodedFramesRef.current,
          videoWidth: video.videoWidth,
          isPaused: video.paused,
        })
      ) {
        setHealthState('black_screen');
        triggerAutoRecovery('black_screen');
        return;
      }

      if (stallSinceMsRef.current !== null && !video.paused && !video.ended) {
        const verdict = evaluateStallRecovery({
          stallDurationMs: Date.now() - stallSinceMsRef.current,
          isPaused: video.paused,
          isUserSeeking: isUserSeekingRef.current,
          bufferAheadSec: getBufferAheadSec(video),
          reloadCount: reloadCountRef.current,
          maxReloads: MAX_EPISODE_RELOADS,
          isMobile: isMobileWebDevice(),
        });
        if (verdict === 'draining') setHealthState('draining');
        else if (verdict === 'recover' || verdict === 'exhausted') triggerAutoRecovery('stall');
      }
    }, 1000);

    attachmentRef.current = attachMediaStream({
      video,
      url: activeStream.url,
      isHls,
      isQuark,
      isMobile: isTouchDevice(),
      isHighBitrate,
      directCdn: activeStream.directCdn,
      nativeHlsFailed,
      startPositionSec: targetResumeSec,
      maxNetworkRetries: 2,
      maxMediaRetries: 2,
      onManifestParsed: (hls, data) => {
        setHlsLevels(
          (data.levels ?? []).map((lvl, idx) => {
            const h = lvl.height || 0;
            const kbps = lvl.bitrate ? Math.round(lvl.bitrate / 1000) : 0;
            const res =
              h >= 2160 ? '4K (2160p)' : h >= 1440 ? '2K (1440p)' : h >= 1080 ? '1080p 超清' : h >= 720 ? '720p 高清' : h > 0 ? `${h}p` : `画质 #${idx + 1}`;
            return {
              index: idx,
              height: h,
              width: lvl.width || 0,
              bitrate: lvl.bitrate || 0,
              label: kbps > 0 ? `${res} · ${(kbps / 1000).toFixed(1)} Mbps` : res,
            };
          }),
        );
        setHlsCurrentLevel(-1);
        if (hls.audioTracks.length > 1) {
          setHlsAudioTracks(mapHlsTracks(hls.audioTracks, '音轨'));
          setHlsAudioTrackIdx(hls.audioTrack);
        }
        if (!activeSubIdRef.current) {
          hls.subtitleDisplay = false;
          hls.subtitleTrack = -1;
        }
        if (hls.subtitleTracks.length > 0) setHlsSubTracks(mapHlsTracks(hls.subtitleTracks, '内封字幕'));
        applyResumeAndRate(targetResumeSec > 1);
      },
      onAudioTracksUpdated: (hls) => {
        if (hls.audioTracks.length > 1) {
          setHlsAudioTracks(mapHlsTracks(hls.audioTracks, '音轨'));
          setHlsAudioTrackIdx(hls.audioTrack);
        }
      },
      onSubtitleTracksUpdated: (hls) => {
        setHlsSubTracks(mapHlsTracks(hls.subtitleTracks, '内封字幕'));
        if (!activeSubIdRef.current) {
          hls.subtitleDisplay = false;
          hls.subtitleTrack = -1;
        }
      },
      onFirstFragBuffered: () => void attemptAutoPlay(),
      onNonFatalError: () => {
        if (getBufferAheadSec(video) > 0.25) setHealthState('draining');
      },
      onFatalFailover: ({ mediaErrorCode }) => triggerAutoRecovery('fatal_error', mediaErrorCode),
      onNativeFallbackToHls: () => setNativeHlsFailed(true),
      onNativeTrackAdded: disableNativeTextTracksIfOff,
      onNativeLoadedMetadata: () => {
        disableNativeTextTracksIfOff();
        syncNativeAudioTracks();
        video.playbackRate = playbackRateRef.current;
        const canSeekNow =
          targetResumeSec <= 1 ||
          clampResumePosition(targetResumeSec, video.duration, { minResumeSec: 0.001, nearEndThresholdSec: 2 }) > 0;
        if (canSeekNow) {
          resumeApplied = true;
          applyResumeAndRate(false);
        } else {
          void attemptAutoPlay();
        }
      },
      onNativeCanPlay: () => {
        disableNativeTextTracksIfOff();
        syncNativeAudioTracks();
        if (!resumeApplied && targetResumeSec > 1) {
          resumeApplied = true;
          applyResumeAndRate(false);
        } else {
          void attemptAutoPlay();
        }
      },
    });

    const autoKick1 = window.setTimeout(() => {
      if (video.paused && !userPausedRef.current && video.readyState >= 2) void attemptAutoPlay();
    }, 350);
    const autoKick2 = window.setTimeout(() => {
      if (video.paused && !userPausedRef.current && video.readyState >= 2) void attemptAutoPlay();
    }, 1100);

    return () => {
      window.clearTimeout(autoKick1);
      window.clearTimeout(autoKick2);
      window.clearInterval(watchdogInterval);
      window.clearTimeout(bufferingStageTimer);
      window.clearTimeout(slowStageTimer);
      if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
        try { video.cancelVideoFrameCallback(rvfcId); } catch { /* ignore */ }
      }
      attachmentRef.current?.destroy();
      attachmentRef.current = null;
    };
  }, [
    plan, activeStream, activeVariantId, nativeHlsFailed, streamRetryNonce, sources, resolveStream, showToast,
    itemId, isLoggedIn, videoRef, attachmentRef, pendingSeekSecRef, decodedFramesRef, playbackStartSecRef,
    stallSinceMsRef, isUserSeekingRef, isProgrammaticSeekRef, userPausedRef, playbackRateRef, volumeRef,
    mutedRef, autoplayMutedRef, activeSubIdRef, failoverStateRef, reloadCountRef, streamRefreshCountRef,
    setHlsLevels, setHlsCurrentLevel, setHlsAudioTracks, setHlsAudioTrackIdx, setHlsSubTracks, setVideoDims,
    setLoadingStage, setHealthState, setBuffering, setMuted, setAutoplayMutedFallback, setActiveVariantId,
    setStreamRetryNonce, setNativeHlsFailed, setErrorReason, setErrorMediaCode, setResolveError,
  ]);
}
