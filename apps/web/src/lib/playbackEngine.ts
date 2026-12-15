import Hls, { type ManifestParsedData } from 'hls.js';
import type { MediaSourceDto, StreamQualityVariant } from '../types/api.ts';
import {
  buildAdaptiveHlsConfig,
  filterCarPlayableVariants,
  isCarUnplayableSource,
  shouldPreferNativeHls,
} from './playbackAccel.ts';

// ============================================================================
// 1. Failover Queue State Machine (Pure, Deterministic, Cycle-Free)
// ============================================================================

export interface FailoverQueueState {
  readonly triedVariantKeys: ReadonlySet<string>;
  readonly triedSourceIds: ReadonlySet<string>;
}

export function createFailoverState(): FailoverQueueState {
  return {
    triedVariantKeys: new Set<string>(),
    triedSourceIds: new Set<string>(),
  };
}

export function getVariantKey(variant: Pick<StreamQualityVariant, 'id' | 'url'>): string {
  return variant.id || variant.url || '';
}

export function resetTriedVariants(state: FailoverQueueState): FailoverQueueState {
  if (state.triedVariantKeys.size === 0) return state;
  return {
    triedVariantKeys: new Set<string>(),
    triedSourceIds: new Set<string>(state.triedSourceIds),
  };
}

export function markSourceTried(
  state: FailoverQueueState,
  sourceId?: string | null,
): FailoverQueueState {
  if (!sourceId || state.triedSourceIds.has(sourceId)) return state;
  const nextSources = new Set<string>(state.triedSourceIds);
  nextSources.add(sourceId);
  return {
    triedVariantKeys: new Set<string>(state.triedVariantKeys),
    triedSourceIds: nextSources,
  };
}

export function markVariantTried(
  state: FailoverQueueState,
  variantKey?: string | null,
): FailoverQueueState {
  if (!variantKey || state.triedVariantKeys.has(variantKey)) return state;
  const nextVariants = new Set<string>(state.triedVariantKeys);
  nextVariants.add(variantKey);
  return {
    triedVariantKeys: nextVariants,
    triedSourceIds: new Set<string>(state.triedSourceIds),
  };
}

/**
 * Strict car-safe variant predicate backed by `filterCarPlayableVariants` (zero MKV / bad codec).
 */
export function isCarPlayableVariant(variant: StreamQualityVariant): boolean {
  return filterCarPlayableVariants([variant]).length === 1;
}

/**
 * Strict car-safe source predicate backed by `isCarUnplayableSource` (zero MKV / bad codec).
 */
export function isCarPlayableSource(source: MediaSourceDto): boolean {
  return !isCarUnplayableSource(source);
}

export interface FailoverStepInput {
  readonly state: FailoverQueueState;
  readonly currentSourceId?: string | null;
  readonly currentVariantKey?: string | null;
  readonly variants: readonly StreamQualityVariant[];
  readonly sources: readonly MediaSourceDto[];
  /** Strict predicate restricting selectable variants (e.g. CarMode zero-MKV or browser-safe). */
  readonly variantPredicate?: (variant: StreamQualityVariant) => boolean;
  /** Strict predicate restricting selectable sources (e.g. CarMode zero-MKV or mobile non-MKV). */
  readonly sourcePredicate?: (source: MediaSourceDto) => boolean;
  /** Optional variant priority scorer (higher wins; ties keep original order). */
  readonly scoreVariant?: (variant: StreamQualityVariant) => number;
  /** Cap on distinct variants tried within a source when another eligible source is available. */
  readonly maxVariantsPerSourceWhenFallbackExists?: number;
  /** Optional filter deciding whether the highest-ranked remaining variant is worth trying. */
  readonly isVariantWorthTrying?: (variant: StreamQualityVariant, hasNextSource: boolean) => boolean;
}

export type FailoverStepResult =
  | {
      readonly action: 'switch_variant';
      readonly variant: StreamQualityVariant;
      readonly nextState: FailoverQueueState;
    }
  | {
      readonly action: 'switch_source';
      readonly source: MediaSourceDto;
      readonly nextState: FailoverQueueState;
    }
  | {
      readonly action: 'exhausted';
      readonly nextState: FailoverQueueState;
    };

/**
 * Advances the playback failover queue by one step:
 *   1. Try the highest-priority untried eligible variant within the current source.
 *   2. Escalate to the next untried eligible source (clearing per-source tried variants).
 *   3. Terminate with `exhausted` once no eligible variant or source remains.
 *
 * Invariants:
 * - Never selects an already-tried variant key in the current source or an already-tried source ID.
 * - Never selects any variant/source rejected by `variantPredicate` / `sourcePredicate`.
 * - Strictly terminates in <= totalDistinctVariants + totalDistinctSources transitions.
 */
export function advanceFailoverQueue(input: FailoverStepInput): FailoverStepResult {
  const {
    state,
    currentSourceId,
    currentVariantKey,
    variants,
    sources,
    variantPredicate,
    sourcePredicate,
    scoreVariant,
    maxVariantsPerSourceWhenFallbackExists,
    isVariantWorthTrying,
  } = input;

  const nextTriedVariants = new Set<string>(state.triedVariantKeys);
  if (currentVariantKey) {
    nextTriedVariants.add(currentVariantKey);
  }

  const nextTriedSources = new Set<string>(state.triedSourceIds);
  if (currentSourceId) {
    nextTriedSources.add(currentSourceId);
  }

  const nextSource = sources.find(
    (s) => Boolean(s.id) && !nextTriedSources.has(s.id) && (!sourcePredicate || sourcePredicate(s)),
  );

  // Count distinct variants in the current plan already consumed (prevents duplicate-entry inflation).
  let triedVariantsInPlan = 0;
  const seenPlanKeys = new Set<string>();
  for (const v of variants) {
    const key = getVariantKey(v);
    if (!key || seenPlanKeys.has(key)) continue;
    seenPlanKeys.add(key);
    if (nextTriedVariants.has(key)) triedVariantsInPlan += 1;
  }

  const allowVariantRetry =
    maxVariantsPerSourceWhenFallbackExists === undefined ||
    !nextSource ||
    triedVariantsInPlan < maxVariantsPerSourceWhenFallbackExists;

  if (allowVariantRetry) {
    let bestVariant: StreamQualityVariant | null = null;
    let bestScore = -Infinity;
    const seenCandidateKeys = new Set<string>();

    for (const v of variants) {
      const key = getVariantKey(v);
      if (!key || seenCandidateKeys.has(key) || nextTriedVariants.has(key)) continue;
      seenCandidateKeys.add(key);
      if (variantPredicate && !variantPredicate(v)) continue;

      if (!scoreVariant) {
        bestVariant = v;
        break;
      }
      const score = scoreVariant(v);
      if (bestVariant === null || score > bestScore) {
        bestVariant = v;
        bestScore = score;
      }
    }

    if (bestVariant && (!isVariantWorthTrying || isVariantWorthTrying(bestVariant, Boolean(nextSource)))) {
      nextTriedVariants.add(getVariantKey(bestVariant));
      return {
        action: 'switch_variant',
        variant: bestVariant,
        nextState: {
          triedVariantKeys: nextTriedVariants,
          triedSourceIds: new Set<string>(state.triedSourceIds),
        },
      };
    }
  }

  if (nextSource) {
    nextTriedSources.add(nextSource.id);
    return {
      action: 'switch_source',
      source: nextSource,
      nextState: {
        triedVariantKeys: new Set<string>(),
        triedSourceIds: nextTriedSources,
      },
    };
  }

  return {
    action: 'exhausted',
    nextState: {
      triedVariantKeys: nextTriedVariants,
      triedSourceIds: nextTriedSources,
    },
  };
}

// ============================================================================
// 2. Progress Report Throttle & Resume Clamping (Pure)
// ============================================================================

export interface ClampResumeOptions {
  /** Minimum resume position in seconds; smaller values snap to 0. Default: 2. */
  readonly minResumeSec?: number;
  /** Seconds before EOF treated as already finished (prevents wrap-to-end glitches). Default: 8. */
  readonly nearEndThresholdSec?: number;
}

/**
 * Clamps a resume position into `[0, durationSec]`, returning `0` when the media duration is
 * invalid, the resume position is below `minResumeSec`, or it lies within `nearEndThresholdSec`
 * of the end of the stream.
 */
export function clampResumePosition(
  resumeSec: number,
  durationSec: number,
  options: ClampResumeOptions = {},
): number {
  const minResumeSec = Math.max(0, options.minResumeSec ?? 2);
  const nearEndThresholdSec = Math.max(0, options.nearEndThresholdSec ?? 8);

  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  if (!Number.isFinite(resumeSec) || resumeSec < minResumeSec) return 0;

  const upperSafeSec = durationSec - nearEndThresholdSec;
  if (upperSafeSec <= 0 || resumeSec >= upperSafeSec) return 0;

  return Math.max(0, Math.min(durationSec, resumeSec));
}

export interface ProgressThrottleInput {
  readonly positionSec: number;
  readonly lastReportedSec: number | null;
  /** Minimum playback position (seconds) before any report is allowed. Default: 5. */
  readonly minPositionSec?: number;
  /** Minimum delta (seconds) between non-forced reports. Default: 8. */
  readonly minDeltaSec?: number;
  /** Bypass delta/interval throttle (e.g. on pause/ended/unmount), still enforcing `minPositionSec`. */
  readonly force?: boolean;
  /** Optional wall-clock timestamp (ms) for interval throttling. */
  readonly nowMs?: number;
  /** Optional timestamp (ms) of the previous report. */
  readonly lastReportedAtMs?: number | null;
  /** Optional minimum wall-clock interval (ms) between non-forced reports. Default: 0. */
  readonly minIntervalMs?: number;
}

/**
 * Pure rate-limiter determining whether playback progress should be persisted now.
 * Prevents redundant writes and 0s/accidental opens from polluting watch history.
 */
export function shouldReportProgress(input: ProgressThrottleInput): boolean {
  const {
    positionSec,
    lastReportedSec,
    minPositionSec = 5,
    minDeltaSec = 8,
    force = false,
    nowMs,
    lastReportedAtMs,
    minIntervalMs = 0,
  } = input;

  if (!Number.isFinite(positionSec) || positionSec < minPositionSec) {
    return false;
  }

  if (force) {
    return true;
  }

  if (
    minIntervalMs > 0 &&
    nowMs !== undefined &&
    Number.isFinite(nowMs) &&
    lastReportedAtMs !== undefined &&
    lastReportedAtMs !== null &&
    Number.isFinite(lastReportedAtMs) &&
    nowMs - lastReportedAtMs < minIntervalMs
  ) {
    return false;
  }

  if (lastReportedSec === null || !Number.isFinite(lastReportedSec) || lastReportedSec < 0) {
    return true;
  }

  if (minDeltaSec <= 0) {
    return Math.floor(positionSec * 1000) !== Math.floor(lastReportedSec * 1000);
  }

  return Math.abs(positionSec - lastReportedSec) >= minDeltaSec;
}

// ============================================================================
// 3. HLS Fatal Error Classification & Shared Media Stream Attachment
// ============================================================================

export type HlsFatalAction = 'retry_network' | 'recover_media' | 'failover';

/**
 * Classifies a fatal hls.js error into bounded in-place recovery vs failover.
 * Guarantees in-place recovery never exceeds the configured retry caps.
 */
export function classifyHlsFatalError(
  errorType: string,
  networkRetriesUsed: number,
  mediaRetriesUsed: number,
  maxNetworkRetries: number,
  maxMediaRetries: number,
): HlsFatalAction {
  if (errorType === Hls.ErrorTypes.NETWORK_ERROR && networkRetriesUsed < maxNetworkRetries) {
    return 'retry_network';
  }
  if (errorType === Hls.ErrorTypes.MEDIA_ERROR && mediaRetriesUsed < maxMediaRetries) {
    return 'recover_media';
  }
  return 'failover';
}

export interface AttachMediaStreamOptions {
  readonly video: HTMLVideoElement;
  readonly url: string;
  readonly isHls: boolean;
  readonly isQuark: boolean;
  readonly isMobile: boolean;
  readonly isHighBitrate: boolean;
  readonly directCdn?: boolean;
  readonly nativeHlsFailed?: boolean;
  readonly startPositionSec: number;
  readonly maxNetworkRetries?: number;
  readonly maxMediaRetries?: number;
  readonly onManifestParsed?: (hls: Hls, data: ManifestParsedData) => void;
  readonly onAudioTracksUpdated?: (hls: Hls) => void;
  readonly onSubtitleTracksUpdated?: (hls: Hls) => void;
  readonly onFirstFragBuffered?: () => void;
  readonly onNonFatalError?: () => void;
  readonly onFatalFailover?: (info: { kind: 'hls' | 'native'; mediaErrorCode?: number }) => void;
  readonly onNativeFallbackToHls?: () => void;
  readonly onNativeLoadedMetadata?: () => void;
  readonly onNativeCanPlay?: () => void;
  readonly onNativeTrackAdded?: () => void;
}

export interface MediaStreamAttachment {
  readonly mode: 'hls' | 'native';
  readonly hls: Hls | null;
  readonly destroy: () => void;
}

/**
 * Attaches an HLS or direct HTTP range stream to an HTMLVideoElement using adaptive hls.js config
 * or native browser playback, returning an idempotent cleanup handle.
 */
export function attachMediaStream(options: AttachMediaStreamOptions): MediaStreamAttachment {
  const {
    video,
    url,
    isHls,
    isQuark,
    isMobile,
    isHighBitrate,
    directCdn = false,
    nativeHlsFailed = false,
    startPositionSec,
    maxNetworkRetries = 2,
    maxMediaRetries = 2,
    onManifestParsed,
    onAudioTracksUpdated,
    onSubtitleTracksUpdated,
    onFirstFragBuffered,
    onNonFatalError,
    onFatalFailover,
    onNativeFallbackToHls,
    onNativeLoadedMetadata,
    onNativeCanPlay,
    onNativeTrackAdded,
  } = options;

  const preferNative = shouldPreferNativeHls(isHls, isQuark, nativeHlsFailed, video, directCdn);
  let destroyed = false;

  if (isHls && Hls.isSupported() && !preferNative) {
    const hls = new Hls(
      buildAdaptiveHlsConfig({
        isMobile,
        isHighBitrate,
        isQuark,
        startPositionSec,
      }),
    );

    let networkRetries = 0;
    let mediaRetries = 0;
    let firstFragFired = false;

    hls.loadSource(url);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
      if (!destroyed) onManifestParsed?.(hls, data);
    });
    if (onAudioTracksUpdated) {
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        if (!destroyed) onAudioTracksUpdated(hls);
      });
    }
    if (onSubtitleTracksUpdated) {
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
        if (!destroyed) onSubtitleTracksUpdated(hls);
      });
    }
    if (onFirstFragBuffered) {
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (!destroyed && !firstFragFired) {
          firstFragFired = true;
          onFirstFragBuffered();
        }
      });
    }
    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (destroyed) return;
      if (!data.fatal) {
        onNonFatalError?.();
        return;
      }
      const action = classifyHlsFatalError(
        data.type,
        networkRetries,
        mediaRetries,
        maxNetworkRetries,
        maxMediaRetries,
      );
      if (action === 'retry_network') {
        networkRetries += 1;
        try {
          hls.startLoad();
          return;
        } catch {
          /* fall through to failover */
        }
      } else if (action === 'recover_media') {
        mediaRetries += 1;
        try {
          hls.recoverMediaError();
          return;
        } catch {
          /* fall through to failover */
        }
      }
      onFatalFailover?.({
        kind: 'hls',
        mediaErrorCode: data.type === Hls.ErrorTypes.MEDIA_ERROR ? 3 : 2,
      });
    });

    return {
      mode: 'hls',
      hls,
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        try {
          hls.destroy();
        } catch {
          /* ignore teardown errors on detached media elements */
        }
      },
    };
  }

  const handleMeta = () => {
    if (!destroyed) onNativeLoadedMetadata?.();
  };
  const handleCanPlay = () => {
    if (!destroyed) onNativeCanPlay?.();
  };
  const handleNativeErr = () => {
    if (destroyed) return;
    if (preferNative && Hls.isSupported() && onNativeFallbackToHls) {
      onNativeFallbackToHls();
      return;
    }
    onFatalFailover?.({ kind: 'native', mediaErrorCode: video.error?.code });
  };
  const handleAddTrack = () => {
    if (!destroyed) onNativeTrackAdded?.();
  };

  video.src = url;
  video.load();
  if (onNativeLoadedMetadata) video.addEventListener('loadedmetadata', handleMeta, { once: true });
  if (onNativeCanPlay) video.addEventListener('canplay', handleCanPlay, { once: true });
  if (onFatalFailover || onNativeFallbackToHls) {
    video.addEventListener('error', handleNativeErr, { once: true });
  }
  if (onNativeTrackAdded) {
    video.textTracks?.addEventListener?.('addtrack', handleAddTrack);
  }

  return {
    mode: 'native',
    hls: null,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (onNativeLoadedMetadata) video.removeEventListener('loadedmetadata', handleMeta);
      if (onNativeCanPlay) video.removeEventListener('canplay', handleCanPlay);
      if (onFatalFailover || onNativeFallbackToHls) {
        video.removeEventListener('error', handleNativeErr);
      }
      if (onNativeTrackAdded) {
        video.textTracks?.removeEventListener?.('addtrack', handleAddTrack);
      }
    },
  };
}

// ============================================================================
// 4. Strictly Typed Fullscreen, Orientation & Origin Helpers
// ============================================================================

interface WebkitFullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface WebkitFullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
}

interface LockableScreenOrientation extends ScreenOrientation {
  lock?: (orientation: string) => Promise<void>;
}

export function getFullscreenElement(doc: Document = document): Element | null {
  const webkitDoc = doc as WebkitFullscreenDocument;
  return webkitDoc.fullscreenElement ?? webkitDoc.webkitFullscreenElement ?? null;
}

export function lockLandscapeIfTouch(): void {
  if (typeof window === 'undefined' || !window.matchMedia?.('(pointer: coarse)').matches) return;
  const orient = screen.orientation as LockableScreenOrientation | undefined;
  orient?.lock?.('landscape').catch(() => {});
}

export function unlockScreenOrientation(): void {
  try {
    screen.orientation?.unlock?.();
  } catch {
    /* ignore unsupported orientation unlock */
  }
}

export interface ToggleFullscreenOptions {
  readonly hideNavigationUI?: boolean;
  readonly lockLandscapeOnTouch?: boolean;
}

/**
 * Enters or exits standard/webkit element fullscreen with zero `any` casts.
 * Returns `true` when the requested transition succeeded, `false` when unavailable or rejected.
 */
export async function toggleElementFullscreen(
  node: HTMLElement | null,
  wantFullscreen: boolean,
  options: ToggleFullscreenOptions = {},
): Promise<boolean> {
  const doc = document as WebkitFullscreenDocument;

  if (!wantFullscreen) {
    if (!getFullscreenElement(doc)) {
      unlockScreenOrientation();
      return true;
    }
    const exitFn = doc.exitFullscreen ?? doc.webkitExitFullscreen;
    if (!exitFn) return false;
    try {
      await exitFn.call(doc);
    } catch {
      return false;
    } finally {
      unlockScreenOrientation();
    }
    return true;
  }

  const el = node as WebkitFullscreenElement | null;
  const reqFn = el?.requestFullscreen ?? el?.webkitRequestFullscreen;
  if (!el || !reqFn) return false;

  try {
    if (options.hideNavigationUI) {
      await reqFn.call(el, { navigationUI: 'hide' as FullscreenNavigationUI });
    } else {
      await reqFn.call(el);
    }
    if (options.lockLandscapeOnTouch) lockLandscapeIfTouch();
    return true;
  } catch {
    if (options.hideNavigationUI) {
      try {
        await reqFn.call(el);
        if (options.lockLandscapeOnTouch) lockLandscapeIfTouch();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export function isSameOriginStreamUrl(url: string): boolean {
  if (!url || url.startsWith('/')) return true;
  if (typeof window === 'undefined') return false;
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}
