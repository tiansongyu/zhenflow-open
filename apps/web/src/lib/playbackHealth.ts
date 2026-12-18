import type { MediaSourceDto, StreamQualityVariant } from '../types/api';
import { isSafeBrowserVariant, isTouchDevice } from './playbackAccel.ts';

/**
 * Minimum real playback seconds required before writing to watch history / continue watching.
 * Kept short (0.5s, Bilibili-style) so brief 1–2s views are reliably persisted while 0s
 * load failures or unplayed opens still never pollute history.
 */
export const WATCH_MIN_SEC = 0.5;

/**
 * Seconds of audio/timeline progression with 0 decoded video frames before declaring a
 * black-screen codec incompatibility (typical HEVC / Dolby Vision in unsupported browsers).
 */
export const BLACK_SCREEN_AUDIO_ADVANCE_SEC = 3.5;

/**
 * Milliseconds stuck in `waiting`/`stalled` (while neither paused nor user-seeking) before
 * automatic failover kicks in.
 */
export const STALL_FAILOVER_TIMEOUT_MS = 15_000;
/** Faster failover budget on mobile networks so users aren't stuck spinning on a dead/slow relay. */
export const STALL_FAILOVER_TIMEOUT_MOBILE_MS = 9_000;
/**
 * Maximum wait (ms) for a direct-CDN Quark stream (often raw H.265 MP4 or UA-restricted TV link)
 * to render its first video frame before automatically downgrading to a browser-safe HLS stream.
 */
export const DIRECT_CDN_FIRST_FRAME_TIMEOUT_MS = 6_000;

/**
 * Hard per-episode recovery budget to guarantee we never enter an infinite reload loop,
 * while leaving enough headroom to try a compat variant AND escalate across fallback sources.
 */
export const MAX_EPISODE_RELOADS = 6;

/** Control bar auto-hide durations (desktop mouse auto-hides; touch uses explicit tap-to-toggle). */
export const CONTROLS_HIDE_DESKTOP_MS = 1800;
export const CONTROLS_HIDE_TOUCH_MS = 7000;
export const CONTROLS_INTERACTION_HOLD_MS = 4500;
/** Guard window (ms) after a touch event during which synthesized mouse events are ignored. */
export const TOUCH_MOUSE_GUARD_MS = 800;

export type PlayerInputMode = 'mouse' | 'touch';

export type PlaybackHealthState =
  | 'resolving'
  | 'loading'
  | 'playing'
  | 'buffering'
  | 'draining'
  | 'black_screen'
  | 'recovering'
  | 'failed';

export type LoadingStage =
  | 'resolving'
  | 'transferring'
  | 'connecting'
  | 'buffering'
  | 'slow_buffering';

export type RecoveryReason = 'black_screen' | 'stall' | 'fatal_error';

export type RecoveryDecision =
  | { action: 'refresh_stream'; reason: RecoveryReason; message: string }
  | { action: 'switch_variant'; variant: StreamQualityVariant; reason: RecoveryReason; message: string }
  | { action: 'switch_source'; source: MediaSourceDto; reason: RecoveryReason; message: string }
  | { action: 'exhausted'; reason: RecoveryReason; message: string };

export interface WatchProgressGateInput {
  positionSec: number;
  durationSec: number;
  sessionWatchedSec: number;
  hasRenderedFrame?: boolean;
  /** True when the user explicitly scrubbed or jumped to a new timestamp in this session. */
  userSeeked?: boolean;
}

/**
 * Determines whether playback has crossed the valid-watch threshold and may persist
 * to watch history / continue watching.
 * - Rejects 0s / broken loads (position < 0.5s or zero real playback without an explicit seek).
 * - Persists brief 1–2s plays reliably so closing the page right after starting still saves progress.
 */
export function shouldPersistWatchProgress(input: WatchProgressGateInput): boolean {
  const { positionSec, sessionWatchedSec, userSeeked = false } = input;
  if (!Number.isFinite(positionSec) || positionSec < WATCH_MIN_SEC) return false;
  if (userSeeked) return true;
  if (!Number.isFinite(sessionWatchedSec) || sessionWatchedSec < WATCH_MIN_SEC) return false;
  return true;
}

export interface BlackScreenCheckInput {
  playbackStartedAtSec: number;
  currentSec: number;
  decodedFrames: number | null;
  videoWidth: number;
  isPaused: boolean;
}

/**
 * Returns true when audio/timeline has advanced past the black-screen threshold while
 * zero video frames have been decoded/rendered.
 */
export function evaluateBlackScreen(input: BlackScreenCheckInput): boolean {
  const { playbackStartedAtSec, currentSec, decodedFrames, videoWidth, isPaused } = input;
  if (isPaused) return false;
  const advancedSec = currentSec - playbackStartedAtSec;
  if (!Number.isFinite(advancedSec) || advancedSec < BLACK_SCREEN_AUDIO_ADVANCE_SEC) {
    return false;
  }
  if (decodedFrames !== null && decodedFrames === 0) {
    return true;
  }
  if (videoWidth === 0 && advancedSec >= BLACK_SCREEN_AUDIO_ADVANCE_SEC + 1) {
    return true;
  }
  return false;
}

export interface StallEvaluationInput {
  stallDurationMs: number;
  isPaused: boolean;
  isUserSeeking: boolean;
  bufferAheadSec: number;
  reloadCount: number;
  maxReloads?: number;
  isMobile?: boolean;
}

/**
 * Evaluates whether a buffering/stalled video should keep waiting, smoothly drain its
 * remaining buffer, trigger automatic recovery, or report exhausted.
 */
export function evaluateStallRecovery(
  input: StallEvaluationInput,
): 'wait' | 'draining' | 'recover' | 'exhausted' {
  const {
    stallDurationMs,
    isPaused,
    isUserSeeking,
    bufferAheadSec,
    reloadCount,
    maxReloads = MAX_EPISODE_RELOADS,
    isMobile = false,
  } = input;

  if (isPaused || isUserSeeking) return 'wait';

  const timeoutMs = isMobile ? STALL_FAILOVER_TIMEOUT_MOBILE_MS : STALL_FAILOVER_TIMEOUT_MS;

  // If there is still playable buffer ahead (> 0.25s) and we haven't timed out hard,
  // let the player gracefully drain what is already buffered instead of interrupting.
  if (bufferAheadSec > 0.25 && stallDurationMs < timeoutMs * 1.5) {
    return 'draining';
  }

  if (stallDurationMs < timeoutMs) {
    return 'wait';
  }

  if (reloadCount >= maxReloads) {
    return 'exhausted';
  }

  return 'recover';
}

export interface DirectCdnDowngradeCheckInput {
  isDirectCdn: boolean;
  firstFrameSeen: boolean;
  elapsedMs: number;
  hasHlsFallback: boolean;
}

/**
 * Returns true when a direct-CDN Quark stream has failed to render its first frame within
 * `DIRECT_CDN_FIRST_FRAME_TIMEOUT_MS` (6s) and a compatible HLS fallback exists.
 */
export function shouldAutoDowngradeDirectCdn(input: DirectCdnDowngradeCheckInput): boolean {
  const { isDirectCdn, firstFrameSeen, elapsedMs, hasHlsFallback } = input;
  return (
    isDirectCdn &&
    !firstFrameSeen &&
    hasHlsFallback &&
    Number.isFinite(elapsedMs) &&
    elapsedMs >= DIRECT_CDN_FIRST_FRAME_TIMEOUT_MS
  );
}

/**
 * Picks the best untried browser-safe HLS fallback variant (preferring 1080p/720p non-direct HLS)
 * when a `direct_cdn` stream stalls before rendering its first frame.
 */
export function findHlsDowngradeVariant(
  currentVariantId: string | null,
  variants: StreamQualityVariant[] | undefined,
  triedKeys: ReadonlySet<string>,
): StreamQualityVariant | null {
  if (!variants || variants.length === 0) return null;
  const candidates = variants.filter((v) => {
    if (v.id === currentVariantId) return false;
    if (v.is_original || v.direct_cdn) return false;
    if (triedKeys.has(`var:${v.id}`)) return false;
    const isHls = v.protocol === 'hls' || v.url.toLowerCase().includes('.m3u8');
    return isHls && isSafeBrowserVariant(v);
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const aCompatPenalty = a.id === 'tv_compat_proxy' ? -200 : 0;
    const bCompatPenalty = b.id === 'tv_compat_proxy' ? -200 : 0;
    const aH = a.resolution_height ?? 720;
    const bH = b.resolution_height ?? 720;
    const aScore = (aH >= 720 && aH <= 1080 ? 2000 + aH : aH > 1080 ? 1500 : 1000 + aH) + aCompatPenalty;
    const bScore = (bH >= 720 && bH <= 1080 ? 2000 + bH : bH > 1080 ? 1500 : 1000 + bH) + bCompatPenalty;
    return bScore - aScore;
  });
  return candidates[0];
}

export interface RecoveryActionInput {
  reason: RecoveryReason;
  currentVariantId: string | null;
  variants: StreamQualityVariant[];
  activeSourceId?: string;
  sources: MediaSourceDto[];
  triedKeys: ReadonlySet<string>;
  reloadCount: number;
  maxReloads?: number;
  streamRefreshedCount: number;
}

/**
 * Deterministic multi-tier failover chain:
 * 1. For transient stalls (never black-screen), try refreshing current stream at most once.
 * 2. Switch to an untried safe H.264 / HLS variant within the current playback plan.
 * 3. Switch to the next untried available source (preferring safe/stable alternatives).
 * 4. Exhausted -> show actionable error UI without infinite loops.
 */
export function chooseRecoveryAction(input: RecoveryActionInput): RecoveryDecision {
  const {
    reason,
    currentVariantId,
    variants,
    activeSourceId,
    sources,
    triedKeys,
    reloadCount,
    maxReloads = MAX_EPISODE_RELOADS,
    streamRefreshedCount,
  } = input;

  if (reloadCount >= maxReloads) {
    return {
      action: 'exhausted',
      reason,
      message:
        reason === 'black_screen'
          ? '当前视频编码（如 HEVC / 杜比视界）浏览器无法渲染画面，且暂无更多兼容画质可切换。'
          : '已多次尝试自动恢复仍无法流畅播放，建议切换其他片源或使用本地播放器打开。',
    };
  }

  // Tier 1: Single soft refresh on transient network stall
  if (reason === 'stall' && streamRefreshedCount < 1) {
    return {
      action: 'refresh_stream',
      reason,
      message: '网络缓冲停滞，正在自动刷新流连接并保留进度…',
    };
  }

  const nextSource = sources.find(
    (s) => s.id !== activeSourceId && !triedKeys.has(`src:${s.id}`),
  );

  // Tier 2: Safe H.264 / HLS variant inside the current plan.
  // When another healthy fallback source is available, cap per-source variant retries at 2
  // (never burn the entire recovery budget grinding down to broken 480p/360p fMP4 streams
  // while clean HD standard lines are waiting right behind it).
  const triedVariantsInPlan = variants.filter(
    (v) => v.id === currentVariantId || triedKeys.has(`var:${v.id}`),
  ).length;
  const allowMoreVariantRetries = !nextSource || triedVariantsInPlan < 2;

  const safeCandidates = allowMoreVariantRetries
    ? variants
        .filter(
          (v) =>
            v.id !== currentVariantId &&
            isSafeBrowserVariant(v) &&
            !triedKeys.has(`var:${v.id}`),
        )
        .sort((a, b) => {
          // On black screen or decode fatal_error, strongly prefer HLS (.m3u8) over raw container streams
          const aHls = a.protocol === 'hls' || a.url.toLowerCase().includes('.m3u8') ? 1 : 0;
          const bHls = b.protocol === 'hls' || b.url.toLowerCase().includes('.m3u8') ? 1 : 0;
          if ((reason === 'black_screen' || reason === 'fatal_error') && aHls !== bHls) {
            return bHls - aHls;
          }
          // Prefer moderate 1080p/720p compat bitrate over 4K or low 480p when recovering
          const aH = a.resolution_height ?? 720;
          const bH = b.resolution_height ?? 720;
          const aCompatScore = aH >= 720 && aH <= 1080 ? 1000 + aH : aH <= 1080 ? 600 + aH : 500;
          const bCompatScore = bH >= 720 && bH <= 1080 ? 1000 + bH : bH <= 1080 ? 600 + bH : 500;
          return bCompatScore - aCompatScore;
        })
    : [];

  // If another source exists and the only remaining variants on this broken source are <720p non-HLS,
  // jump straight to the next source instead of downgrading to blurry/broken 480p.
  const bestVariant = safeCandidates[0];
  const variantWorthTrying =
    bestVariant &&
    (!nextSource ||
      bestVariant.protocol === 'hls' ||
      bestVariant.url.toLowerCase().includes('.m3u8') ||
      (bestVariant.resolution_height ?? 720) >= 720);

  if (variantWorthTrying && bestVariant) {
    return {
      action: 'switch_variant',
      variant: bestVariant,
      reason,
      message:
        reason === 'black_screen'
          ? `检测到当前编码有声黑屏，已自动切换 H.264 兼容画质（${bestVariant.label}）`
          : reason === 'fatal_error'
            ? `当前画质不兼容，已自动切换至 ${bestVariant.label}`
            : `当前画质卡顿，已自动切换至 ${bestVariant.label}`,
    };
  }

  // Tier 3: Next untried source in the episode's source list
  if (nextSource) {
    const tierHint = nextSource.source_tier === 'quark_premium' ? '另一条夸克高速源' : '稳定直连线路';
    return {
      action: 'switch_source',
      source: nextSource,
      reason,
      message:
        reason === 'black_screen' || reason === 'fatal_error'
          ? `当前片源编码不兼容，已自动切换至${tierHint}`
          : `当前线路响应较慢，已自动切换至${tierHint}`,
    };
  }

  return {
    action: 'exhausted',
    reason,
    message:
      reason === 'black_screen'
        ? '当前视频编码在浏览器中无画面输出，请尝试一键切换稳定线路或其他片源。'
        : '所有可用线路均未能顺利起播，您可以重试当前集、检查夸克绑定或标记错源。',
  };
}

/**
 * Staged Chinese loading messages reducing perceived latency during Quark transfer & buffering.
 */
export function getStagedLoadingText(
  stage: LoadingStage,
  isQuark: boolean,
): { title: string; hint: string } {
  switch (stage) {
    case 'resolving':
      return {
        title: isQuark ? '正在解析夸克网盘片源…' : '正在解析高清视频地址…',
        hint: '自动匹配最佳清晰度与可用线路',
      };
    case 'transferring':
      return {
        title: '正在转存至您的夸克网盘 /ZhenFlow_Cache…',
        hint: '首次播放需要 2–5 秒获取专属高速通道',
      };
    case 'connecting':
      return {
        title: '已获取片源，正在建立视频连接…',
        hint: '正在拉取首段媒体分片',
      };
    case 'buffering':
      return {
        title: '正在缓冲首帧画面…',
        hint: '即将开始播放，请稍候',
      };
    case 'slow_buffering':
      return {
        title: '当前线路缓冲较慢，正在持续尝试…',
        hint: '您可随时点击右上角「切换片源」改用稳定线路，或等待自动切换',
      };
  }
}

export interface DiagnosedPlaybackError {
  title: string;
  detail: string;
  suggestedAction: 'retry' | 'switch_quality' | 'switch_source' | 'bind_quark';
}

/**
 * Translates raw network/media/API errors into actionable Chinese diagnostics.
 */
export function classifyPlaybackError(
  rawMessage: string,
  context?: { isQuark?: boolean; mediaErrorCode?: number; reason?: RecoveryReason },
): DiagnosedPlaybackError {
  const lower = (rawMessage || '').toLowerCase();

  if (context?.reason === 'black_screen' || /黑屏|hevc|dolby|杜比|无视频画面/i.test(rawMessage)) {
    return {
      title: '当前视频编码浏览器不支持画面解码',
      detail: '该片源为 HEVC / 杜比视界或特殊封装，可切换 1080P 兼容画质、换其他片源，或唤起本地播放器满速观看。',
      suggestedAction: 'switch_quality',
    };
  }

  if (/未绑定|重新绑定|reauth|cookie|登录失效|unauthorized|401/.test(lower)) {
    return {
      title: '夸克网盘授权已失效或未绑定',
      detail: '请重新扫码绑定夸克网盘，或直接切换为免绑定高速稳定线路播放。',
      suggestedAction: 'bind_quark',
    };
  }

  if (/403|410|expired|过期|forbidden|denied/.test(lower)) {
    return {
      title: '播放地址已过期或上游拒绝访问',
      detail: '点「重试当前集」可重新签发最新流地址；若仍失败建议切换其他片源。',
      suggestedAction: 'retry',
    };
  }

  if (/404|not found|不存在|未找到|分享已失效|取消分享/.test(lower)) {
    return {
      title: '该网盘分享或视频文件已失效',
      detail: '您可以直接切换其他可用片源，并点击「错源屏蔽」将其永久剔除。',
      suggestedAction: 'switch_source',
    };
  }

  if (/network|timeout|超时|aborted|failed to fetch|中断|停滞/.test(lower) || context?.mediaErrorCode === 2) {
    return {
      title: '网络连接波动或线路响应超时',
      detail: '已保留您的观看进度。可尝试重新加载，或一键切换为其他高速稳定线路。',
      suggestedAction: 'switch_source',
    };
  }

  if (context?.mediaErrorCode === 3 || context?.mediaErrorCode === 4 || /decode|format|codec|编码|格式/.test(lower)) {
    return {
      title: '当前片源视频编码浏览器无法直接解码',
      detail: '请点击「一键切稳定线路」或「切换其他片源」继续流畅观看。',
      suggestedAction: 'switch_quality',
    };
  }

  if (/quota|容量|空间不足|上限|limit/.test(lower)) {
    return {
      title: '夸克网盘临时缓存空间不足',
      detail: '请前往顶部「夸克网盘管理」一键清理 /ZhenFlow_Cache 缓存目录，或切换稳定直连线路。',
      suggestedAction: 'bind_quark',
    };
  }

  return {
    title: context?.isQuark ? '夸克片源暂时无法起播' : '视频流加载失败',
    detail: rawMessage || '请重试当前集，或切换其他片源继续观看。',
    suggestedAction: 'switch_source',
  };
}

/**
 * Reads decoded video frame count from standard or WebKit video APIs.
 */
export function readDecodedVideoFrames(video: HTMLVideoElement | null): number | null {
  if (!video) return null;
  const anyVideo = video as HTMLVideoElement & {
    webkitDecodedFrameCount?: number;
  };
  if (typeof video.getVideoPlaybackQuality === 'function') {
    const q = video.getVideoPlaybackQuality();
    if (typeof q?.totalVideoFrames === 'number' && Number.isFinite(q.totalVideoFrames)) {
      return q.totalVideoFrames;
    }
  }
  if (typeof anyVideo.webkitDecodedFrameCount === 'number') {
    return anyVideo.webkitDecodedFrameCount;
  }
  return null;
}

/**
 * Calculates playable buffered seconds ahead of `video.currentTime`.
 */
export function getBufferAheadSec(video: HTMLVideoElement | null): number {
  if (!video || !video.buffered || video.buffered.length === 0) return 0;
  const cur = video.currentTime;
  for (let i = 0; i < video.buffered.length; i += 1) {
    const start = video.buffered.start(i);
    const end = video.buffered.end(i);
    if (cur >= start - 0.5 && cur <= end + 0.5) {
      return Math.max(0, end - cur);
    }
  }
  return 0;
}

export interface PlayerCapabilities {
  canAirPlay: boolean;
  canPiP: boolean;
  isTouch: boolean;
  canWakeLock: boolean;
  canMediaSession: boolean;
}

/**
 * Detects real runtime browser capabilities so unsupported buttons are pruned cleanly.
 */
export function detectPlayerCapabilities(video?: HTMLVideoElement | null): PlayerCapabilities {
  const isTouch = isTouchDevice();
  const anyVideo = video as (HTMLVideoElement & {
    webkitShowPlaybackTargetPicker?: () => void;
    disablePictureInPicture?: boolean;
  }) | null;

  const canAirPlay =
    typeof window !== 'undefined' &&
    (typeof anyVideo?.webkitShowPlaybackTargetPicker === 'function' ||
      'WebKitPlaybackTargetAvailabilityEvent' in window);

  const canPiP =
    typeof document !== 'undefined' &&
    Boolean(document.pictureInPictureEnabled) &&
    !anyVideo?.disablePictureInPicture;

  const canWakeLock =
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'wakeLock' in navigator;

  const canMediaSession =
    typeof navigator !== 'undefined' && 'mediaSession' in navigator;

  return { canAirPlay, canPiP, isTouch, canWakeLock, canMediaSession };
}

/**
 * Returns the control auto-hide timeout tailored to pointer type (desktop vs touch).
 */
export function getControlsHideDelayMs(isTouch: boolean, interactiveHold = false): number {
  if (interactiveHold) {
    return isTouch ? CONTROLS_HIDE_TOUCH_MS : CONTROLS_INTERACTION_HOLD_MS;
  }
  return isTouch ? CONTROLS_HIDE_TOUCH_MS : CONTROLS_HIDE_DESKTOP_MS;
}

/**
 * Only genuine mouse pointer movement (outside the post-touch synthetic-mouse guard window)
 * should trigger hover-reveal of the control overlay. This prevents mobile browsers' synthetic
 * `mousemove` events from racing with tap-to-toggle on touchscreens.
 */
export function shouldRevealControlsOnPointerMove(
  pointerType: string,
  nowMs: number,
  lastTouchAtMs: number,
): boolean {
  if (pointerType !== 'mouse') return false;
  if (lastTouchAtMs > 0 && nowMs - lastTouchAtMs < TOUCH_MOUSE_GUARD_MS) return false;
  return true;
}

/**
 * Desktop mouse controls auto-hide after inactivity; touch controls stay persistently visible
 * once tapped open until the user taps the video surface again.
 */
export function shouldAutoHideControls(inputMode: PlayerInputMode): boolean {
  return inputMode === 'mouse';
}

/**
 * Pure state transition for a single tap on the video surface in touch mode:
 * - If a popover is open, dismiss it while keeping the control bar visible.
 * - Otherwise strictly toggle visibility (hidden -> persistently visible, visible -> hidden).
 */
export function nextControlsVisibilityOnTouchTap(
  currentVisible: boolean,
  hasOpenPopover: boolean,
): { visible: boolean; closePopover: boolean } {
  if (hasOpenPopover) {
    return { visible: true, closePopover: true };
  }
  return { visible: !currentVisible, closePopover: false };
}

export interface NativeAudioTrackInfo {
  index: number;
  name: string;
  lang: string;
  enabled: boolean;
}

/**
 * Reads native HTML5 `<video>.audioTracks` (supported by Safari / Apple Native HLS).
 */
export function readNativeAudioTracks(video: HTMLVideoElement | null): NativeAudioTrackInfo[] {
  if (!video) return [];
  const trackList = (video as HTMLVideoElement & {
    audioTracks?: {
      length: number;
      [idx: number]: { label?: string; language?: string; enabled: boolean };
    };
  }).audioTracks;
  if (!trackList || trackList.length <= 1) return [];
  const out: NativeAudioTrackInfo[] = [];
  for (let i = 0; i < trackList.length; i += 1) {
    const tr = trackList[i];
    if (!tr) continue;
    const lang = tr.language || '';
    const name = tr.label || (lang ? `音轨 (${lang})` : `音轨 ${i + 1}`);
    out.push({ index: i, name, lang, enabled: Boolean(tr.enabled) });
  }
  return out;
}

export function selectNativeAudioTrack(video: HTMLVideoElement | null, targetIdx: number): boolean {
  if (!video) return false;
  const trackList = (video as HTMLVideoElement & {
    audioTracks?: {
      length: number;
      [idx: number]: { enabled: boolean };
    };
  }).audioTracks;
  if (!trackList || targetIdx < 0 || targetIdx >= trackList.length) return false;
  for (let i = 0; i < trackList.length; i += 1) {
    if (trackList[i]) trackList[i].enabled = i === targetIdx;
  }
  return true;
}
