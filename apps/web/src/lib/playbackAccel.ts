import type { HlsConfig } from 'hls.js';
import type { ItemSourcesResponse, MediaSourceDto, PlaybackPlan, StreamQualityVariant } from '../types/api';

export interface SourceSpeedResult {
  status: 'testing' | 'ok' | 'slow' | 'failed';
  mbps?: number;
  ttfbMs?: number;
  via?: 'segment' | 'manifest';
}

export interface AdaptiveHlsOptions {
  isMobile: boolean;
  isHighBitrate: boolean;
  isQuark: boolean;
  startPositionSec: number;
}

/**
 * Builds an adaptive hls.js configuration modeled after tv.nspojie.com's production tuning:
 * - Passes `startPosition` directly so resumed playback fetches the target segment first
 *   instead of downloading segment 0 and discarding it.
 * - Scales buffer length & byte caps by device class (mobile vs desktop) and bitrate tier.
 * - Uses bounded timeouts/retries to prevent "stutter-every-few-seconds" retry storms.
 */
export function buildAdaptiveHlsConfig(opts: AdaptiveHlsOptions): Partial<HlsConfig> {
  const { isMobile, isHighBitrate, isQuark, startPositionSec } = opts;
  const maxBufferLength = isHighBitrate ? (isMobile ? 24 : 60) : (isMobile ? 20 : 45);
  const maxMaxBufferLength = isHighBitrate ? (isMobile ? 60 : 180) : (isMobile ? 45 : 120);
  const maxBufferSize = (isHighBitrate ? (isMobile ? 72 : 192) : (isMobile ? 28 : 60)) * 1000 * 1000;

  return {
    ...(startPositionSec > 1 ? { startPosition: startPositionSec } : {}),
    enableWorker: true,
    lowLatencyMode: false,
    startFragPrefetch: true,
    startLevel: -1,
    capLevelToPlayerSize: isMobile,
    maxBufferLength,
    maxMaxBufferLength,
    maxBufferSize,
    backBufferLength: isMobile ? 20 : 30,
    manifestLoadingTimeOut: isQuark ? (isMobile ? 18000 : 35000) : (isMobile ? 8000 : 12000),
    manifestLoadingMaxRetry: 2,
    manifestLoadingRetryDelay: 600,
    levelLoadingTimeOut: isQuark ? (isMobile ? 16000 : 25000) : (isMobile ? 8000 : 12000),
    levelLoadingMaxRetry: 2,
    fragLoadingTimeOut: isQuark ? (isMobile ? 20000 : 40000) : (isMobile ? 14000 : 25000),
    fragLoadingMaxRetry: isQuark ? 3 : 2,
    nudgeOffset: 0.1,
    nudgeMaxRetry: 5,
    // Keep audio/video clocks locked across HLS segment boundaries & seeks
    stretchShortVideoTrack: true,
    maxAudioFramesDrift: 2,
    maxStarvationDelay: 4,
    maxFragLookUpTolerance: 0.25,
  };
}

export function isHighBitrateLabel(label?: string | null): boolean {
  if (!label) return false;
  return /(?:4k|2k|2160|1440|remux|原画|蓝光)/i.test(label);
}

/**
 * Returns true if a stream variant is reliably decodable in standard Web browsers
 * (prevents auto-picking raw .mkv / Dolby Vision / HEVC 10-bit files when an HLS/H.264 stream exists).
 */
export function isSafeBrowserVariant(variant: Pick<StreamQualityVariant, 'protocol' | 'url' | 'label' | 'is_original'>): boolean {
  const proto = (variant.protocol || '').toLowerCase();
  const url = (variant.url || '').toLowerCase();
  const label = (variant.label || '').toLowerCase();
  if (proto === 'hls' || url.includes('.m3u8')) return true;
  if (/(?:\.mkv\b|\.avi\b|\.wmv\b|\.flv\b|dolby\s*vision|\bdv\b|dovi|hevc|h\.?265|x265|10\s*bit|remux)/i.test(`${url} ${label}`)) {
    return false;
  }
  return !variant.is_original;
}

/**
 * Chooses the best initial variant for Web playback:
 * - On iOS / mobile touch devices (`preferMobileHls`), strongly prefers <=1080p transcoded HLS
 *   streams (direct CDN first, then Web HLS) so 4K/Dolby Vision/MKV/raw multi-GB movies start
 *   smoothly inside iOS Safari / PWA while keeping 2K/4K available in the quality switcher.
 * - On desktop, prefers QuarkTV direct CDN safe variants (zero server bandwidth) and safe HLS
 *   variants at highest quality.
 */
export function pickSafeDefaultVariant(
  variants: StreamQualityVariant[] | undefined,
  serverUrl?: string | null,
  preferMobileHls = isAppleNativeHlsBrowser() || isTouchDevice(),
): StreamQualityVariant | null {
  if (!variants || variants.length === 0) return null;
  const serverMatch = serverUrl ? variants.find((v) => v.url === serverUrl) : undefined;
  const isHlsVariant = (v: StreamQualityVariant) =>
    v.protocol === 'hls' || v.url.toLowerCase().includes('.m3u8');

  if (preferMobileHls) {
    const mobileSafeHls = variants
      .filter(
        (v) =>
          !v.is_original &&
          v.id !== 'tv_compat_proxy' &&
          isHlsVariant(v) &&
          isSafeBrowserVariant(v) &&
          (v.resolution_height ?? 0) <= 1080,
      )
      .sort((a, b) => {
        const resDiff = (b.resolution_height ?? 0) - (a.resolution_height ?? 0);
        if (resDiff !== 0) return resDiff;
        // At identical resolution on mobile/iPad, prefer proxied HLS (proper Quark UA/Referer)
        // over unproxied direct_cdn; never let non-VIP 480p direct_cdn beat 1080p HLS.
        return Number(Boolean(a.direct_cdn)) - Number(Boolean(b.direct_cdn));
      });
    if (mobileSafeHls.length > 0) return mobileSafeHls[0];

    const anySafeHls = variants
      .filter((v) => !v.is_original && v.id !== 'tv_compat_proxy' && isHlsVariant(v) && isSafeBrowserVariant(v))
      .sort((a, b) => {
        const aH = a.resolution_height ?? 720;
        const bH = b.resolution_height ?? 720;
        return aH - bH;
      });
    if (anySafeHls.length > 0) return anySafeHls[0];
  }

  if (serverMatch && isSafeBrowserVariant(serverMatch)) return serverMatch;
  const directSafeHd = variants.filter(
    (v) => v.direct_cdn && isSafeBrowserVariant(v) && (v.resolution_height ?? 0) >= 720,
  );
  if (directSafeHd.length > 0) {
    return [...directSafeHd].sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0))[0];
  }
  const safeHls = variants.filter(
    (v) =>
      v.id !== 'tv_compat_proxy' &&
      isSafeBrowserVariant(v) &&
      isHlsVariant(v),
  );
  if (safeHls.length > 0) {
    return [...safeHls].sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0))[0];
  }
  const directSafe = variants.filter((v) => v.direct_cdn && isSafeBrowserVariant(v));
  if (directSafe.length > 0) {
    return [...directSafe].sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0))[0];
  }
  const safeAny = variants.find((v) => isSafeBrowserVariant(v));
  return safeAny ?? serverMatch ?? variants[0];
}

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(hover: none), (pointer: coarse)').matches ?? false;
}

/**
 * Returns true ONLY for iOS (iPhone/iPad/iPod, including iPadOS desktop UA) and Android mobile browsers.
 * Always returns false on macOS / Windows / Linux desktop browsers so desktop MKV playback is untouched.
 */
export function isMobileWebDevice(
  ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0,
): boolean {
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  return isIos || isAndroid;
}

/**
 * Detects sources packaged in containers that iOS Safari cannot demux and Android browsers
 * routinely fail or lose audio on (.mkv / .avi / .wmv / .flv). Standard HLS (.m3u8) is never flagged.
 */
export function isMkvSource(
  src: Pick<MediaSourceDto, 'container' | 'raw_source_name' | 'clean_name' | 'protocol'>,
): boolean {
  const proto = (src.protocol || '').toLowerCase();
  if (proto === 'hls' || proto === 'm3u8') return false;
  const container = (src.container || '').trim().toLowerCase();
  if (container === 'mkv' || container === 'avi' || container === 'wmv' || container === 'flv') {
    return true;
  }
  const names = `${src.raw_source_name || ''} ${src.clean_name || ''}`;
  return /\.(?:mkv|avi|wmv|flv)(?=$|[^a-z0-9])/i.test(names);
}

// ============================================================================
// Strict Car WebView Source & Variant Filter (ZERO MKV / Unplayable Formats)
// ============================================================================

export interface CarSourceLike {
  protocol?: string | null;
  container?: string | null;
  format?: string | null;
  video_codec?: string | null;
  audio_codec?: string | null;
  raw_source_name?: string | null;
  clean_name?: string | null;
  quality_label?: string | null;
  title?: string | null;
  probe_url?: string | null;
  url?: string | null;
  is_original?: boolean | null;
}

const CAR_BAD_CONTAINER_RE = /^(?:mkv|matroska|avi|wmv|flv|rmvb|rm|vob|mpe?g|m2ts|mts|ts)$/;
const CAR_BAD_EXT_RE = /\.(?:mkv|avi|wmv|flv|rmvb|vob|mpe?g|m2ts|mts|ts)(?=$|[?#\s)\]}'"/,])/i;
const CAR_BAD_AUDIO_FIELD_RE = /(?:truehd|dts|e-?ac-?3|ac-?3|dd\+|ddp|atmos)/i;
const CAR_BAD_AUDIO_TEXT_RE =
  /(?:^|[\s._\-[(\/+])(?:truehd|dts(?:-?hd)?(?:\s*ma)?|e-?ac-?3|ac-?3|dd\+|ddp[\d.]*|dolby[\s._-]*atmos)(?=$|[\s._\-\])/+])/i;
const CAR_BAD_HDR_ALWAYS_RE = /(?:dolby[\s._-]*vision|\bdovi\b|\bdvhe\b|\bdvh1\b)/i;
const CAR_BAD_DV_TOKEN_RE = /(?:^|[\s._\-[(\/+])dv(?=$|[\s._\-\])/+])/i;

function stripUrlQueryAndHash(raw?: string | null): string {
  if (!raw) return '';
  return raw.split(/[?#]/, 1)[0] || '';
}

function isExplicitHlsStream(src: CarSourceLike): boolean {
  const proto = (src.protocol || '').trim().toLowerCase();
  if (proto === 'hls' || proto === 'm3u8') return true;
  const urlPath = stripUrlQueryAndHash(src.url).toLowerCase();
  const probePath = stripUrlQueryAndHash(src.probe_url).toLowerCase();
  return urlPath.endsWith('.m3u8') || probePath.endsWith('.m3u8');
}

/**
 * Strictly rejects sources/variants that car WebViews cannot reliably decode:
 * - Raw containers: .mkv, .avi, .wmv, .flv, .rmvb, .vob, .mpg, .mpeg, .m2ts, .mts, raw .ts
 * - Surround/object audio codecs: TrueHD, DTS, DTS-HD, AC3, EAC3/E-AC-3, DD+/DDP, Dolby Atmos
 * - Unplayable HDR profiles: Dolby Vision / DoVi / DV (when not transcoded HLS)
 *
 * Pure predicate with zero fallback: callers must never fall back to a rejected source.
 */
export function isCarUnplayableSource(src: CarSourceLike): boolean {
  const container = (src.container || '').trim().toLowerCase();
  const format = (src.format || '').trim().toLowerCase();
  if (CAR_BAD_CONTAINER_RE.test(container) || CAR_BAD_CONTAINER_RE.test(format)) {
    return true;
  }

  const cleanUrl = stripUrlQueryAndHash(src.url);
  const cleanProbeUrl = stripUrlQueryAndHash(src.probe_url);
  const extTargets = [src.raw_source_name, src.clean_name, src.title, cleanUrl, cleanProbeUrl];
  for (const field of extTargets) {
    if (field && CAR_BAD_EXT_RE.test(field)) {
      return true;
    }
  }

  const audioCodec = (src.audio_codec || '').trim();
  if (audioCodec && CAR_BAD_AUDIO_FIELD_RE.test(audioCodec)) {
    return true;
  }

  const textMeta = [
    src.raw_source_name,
    src.clean_name,
    src.title,
    src.quality_label,
    cleanUrl,
    cleanProbeUrl,
  ]
    .filter(Boolean)
    .join(' ');

  if (textMeta && CAR_BAD_AUDIO_TEXT_RE.test(textMeta)) {
    return true;
  }

  const videoCodec = (src.video_codec || '').trim();
  const hdrText = `${videoCodec} ${textMeta}`;
  if (CAR_BAD_HDR_ALWAYS_RE.test(hdrText)) {
    return true;
  }

  const isHls = isExplicitHlsStream(src);
  if (!isHls && CAR_BAD_DV_TOKEN_RE.test(hdrText)) {
    return true;
  }

  return false;
}

/**
 * Filters a source list to strictly car-WebView-playable entries.
 * Preserves relative priority order, is idempotent, and NEVER falls back to unplayable MKV sources.
 */
export function filterCarPlayableSources<T extends CarSourceLike>(sources: readonly T[]): T[] {
  if (!sources || sources.length === 0) return [];
  return sources.filter((src) => !isCarUnplayableSource(src));
}

/**
 * Filters an `ItemSourcesResponse` for car WebView playback without any MKV fallback.
 */
export function filterCarSourcesResponse(res: ItemSourcesResponse): {
  quarkSources: MediaSourceDto[];
  standardSources: MediaSourceDto[];
  preferredSourceId: string | null;
  filteredOutCount: number;
} {
  const rawQuark = res.quark_sources ?? [];
  const rawStandard = res.standard_sources ?? [];
  const quarkSources = filterCarPlayableSources(rawQuark);
  const standardSources = filterCarPlayableSources(rawStandard);
  const filteredOutCount =
    rawQuark.length - quarkSources.length + (rawStandard.length - standardSources.length);
  const remaining = [...quarkSources, ...standardSources];
  const preferredStillValid =
    Boolean(res.preferred_source_id) && remaining.some((s) => s.id === res.preferred_source_id);
  const preferredSourceId = preferredStillValid
    ? (res.preferred_source_id ?? null)
    : (remaining[0]?.id ?? null);
  return { quarkSources, standardSources, preferredSourceId, filteredOutCount };
}

/**
 * Filters resolved playback quality variants for car WebViews (excludes proxy shim & raw unplayable files).
 */
export function filterCarPlayableVariants(
  variants: readonly StreamQualityVariant[] | undefined,
): StreamQualityVariant[] {
  if (!variants || variants.length === 0) return [];
  return variants.filter((v) => {
    if (v.id === 'tv_compat_proxy' || !v.url) return false;
    const isHls = v.protocol === 'hls' || stripUrlQueryAndHash(v.url).toLowerCase().endsWith('.m3u8');
    if (isHls) {
      return !isCarUnplayableSource({ protocol: 'hls', url: v.url, title: v.label });
    }
    return (
      !isCarUnplayableSource({
        protocol: v.protocol,
        url: v.url,
        title: v.label,
        is_original: v.is_original,
      }) && isSafeBrowserVariant(v)
    );
  });
}

/**
 * Picks the best car-safe playback variant (prefers <=1080p HLS, then any safe HLS/MP4).
 * Returns `null` if no car-safe variant exists — NEVER falls back to an unplayable MKV stream.
 */
export function pickCarSafeVariant(
  variants: readonly StreamQualityVariant[] | undefined,
  fallbackUrl?: string | null,
  fallbackProtocol?: string | null,
  fallbackLabel?: string | null,
): StreamQualityVariant | null {
  const safe = filterCarPlayableVariants(variants);
  if (safe.length > 0) {
    const isHls = (v: StreamQualityVariant) =>
      v.protocol === 'hls' || stripUrlQueryAndHash(v.url).toLowerCase().endsWith('.m3u8');
    const hls1080 = safe
      .filter((v) => !v.is_original && isHls(v) && (v.resolution_height ?? 0) <= 1080)
      .sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0));
    if (hls1080.length > 0) return hls1080[0];

    const anyHls = safe
      .filter((v) => isHls(v))
      .sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0));
    if (anyHls.length > 0) return anyHls[0];

    return [...safe].sort((a, b) => (b.resolution_height ?? 0) - (a.resolution_height ?? 0))[0];
  }

  if (fallbackUrl) {
    const candidate: StreamQualityVariant = {
      id: 'default',
      label: fallbackLabel || '标清',
      protocol: fallbackProtocol || 'http_range',
      url: fallbackUrl,
      is_original: false,
    };
    const [ok] = filterCarPlayableVariants([candidate]);
    return ok ?? null;
  }

  return null;
}

/**
 * Mobile-only source list pre-filter:
 * - On Desktop (`isMobile === false`): 100% no-op, preserving every MKV source untouched.
 * - On iOS / Android (`isMobile === true`): strips MKV/AVI/WMV/FLV sources upfront whenever at least
 *   one compatible non-MKV source (MP4 or HLS) exists, and updates `preferred_source_id` accordingly.
 * - Safety net: if a title ONLY has MKV Quark sources and zero MP4/HLS alternatives, keeps them so
 *   Quark cloud HLS transcode still has a chance to play.
 */
export function filterSourcesForDevice(
  res: ItemSourcesResponse,
  isMobile = isMobileWebDevice(),
): ItemSourcesResponse {
  if (!isMobile) return res;
  const quarkPlayable = (res.quark_sources ?? []).filter((s) => !isMkvSource(s));
  const standardPlayable = (res.standard_sources ?? []).filter((s) => !isMkvSource(s));
  if (quarkPlayable.length + standardPlayable.length === 0) {
    return res;
  }
  const remaining = [...quarkPlayable, ...standardPlayable];
  const preferredStillValid =
    res.preferred_source_id && remaining.some((s) => s.id === res.preferred_source_id);
  const nextPreferredId = preferredStillValid ? res.preferred_source_id : (remaining[0]?.id ?? null);
  return {
    ...res,
    preferred_source_id: nextPreferredId,
    quark_sources: quarkPlayable.map((s) => ({
      ...s,
      is_preferred: s.id === nextPreferredId,
    })),
    standard_sources: standardPlayable.map((s) => ({
      ...s,
      is_preferred: s.id === nextPreferredId,
    })),
  };
}

export function isAppleNativeHlsBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/(?:Chrome|CriOS|FxiOS|Edg|OPR|Android)/i.test(ua);
  return isIOS || isSafari;
}

export function shouldPreferNativeHls(
  isHls: boolean,
  _isQuark: boolean,
  nativeFailed: boolean,
  video: HTMLVideoElement | null,
  _isDirectCdn = false,
): boolean {
  if (!isHls || nativeFailed || !video) return false;
  if (!isAppleNativeHlsBrowser()) return false;
  // Both direct CDN HLS and our same-origin `/api/v1/playback/quark-stream/{tok}.m3u8`
  // require zero custom headers/cookies, so Apple CoreMedia native AVPlayer handles them
  // with hardware A/V clock sync (avoiding iOS ManagedMediaSource + hls.js A/V desync).
  // Any native playback error automatically falls back to hls.js via `nativeFailed`.
  return Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
}

/**
 * Extracts either a child variant playlist URL (when given a master playlist) or
 * the first non-gap media segment URL (when given a media playlist).
 */
export function parseFirstM3u8Target(
  manifestText: string,
  baseUrl: string,
): { kind: 'master' | 'segment'; url: string } | null {
  const resolve = (raw: string): string | null => {
    try {
      return new URL(raw.trim(), baseUrl).toString();
    } catch {
      return null;
    }
  };

  const lines = manifestText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    let bestUrl: string | null = null;
    let bestBw = -1;
    let pendingBw = 0;
    let expecting = false;
    for (const line of lines) {
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        const m = line.match(/BANDWIDTH=(\d+)/i);
        pendingBw = m ? Number(m[1]) : 0;
        expecting = true;
      } else if (expecting && !line.startsWith('#')) {
        expecting = false;
        const resolved = resolve(line);
        if (resolved && pendingBw >= bestBw) {
          bestBw = pendingBw;
          bestUrl = resolved;
        }
      }
    }
    return bestUrl ? { kind: 'master', url: bestUrl } : null;
  }

  let skipGap = false;
  let expectingSeg = false;
  for (const line of lines) {
    if (line === '#EXT-X-GAP') {
      skipGap = true;
    } else if (line.startsWith('#EXTINF:')) {
      expectingSeg = true;
    } else if (expectingSeg && !line.startsWith('#')) {
      expectingSeg = false;
      if (skipGap) {
        skipGap = false;
        continue;
      }
      const resolved = resolve(line);
      if (resolved) return { kind: 'segment', url: resolved };
    }
  }
  return null;
}

const SAMPLE_MAX_BYTES = 192 * 1024; // 192 KB sample — accurate Mbps without stealing bandwidth

async function measureSegmentThroughput(
  segUrl: string,
  signal: AbortSignal,
): Promise<{ mbps: number; ttfbMs: number } | null> {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal.aborted) return null;
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = window.setTimeout(() => ctrl.abort(), 3200);
  try {
    const t0 = performance.now();
    const res = await fetch(segUrl, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const ttfbMs = Math.max(1, Math.round(performance.now() - t0));
    const reader = res.body?.getReader();
    if (!reader) return null;

    let bytes = 0;
    const dlStart = performance.now();
    while (bytes < SAMPLE_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) bytes += value.byteLength;
    }
    try {
      await reader.cancel();
    } catch { /* ignore */ }

    const elapsedSec = Math.max(0.02, (performance.now() - dlStart) / 1000);
    if (bytes < 4096) return null;
    const mbps = Number(((bytes * 8) / (elapsedSec * 1_000_000)).toFixed(1));
    return { mbps, ttfbMs };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Probes a standard HLS source's real browser-to-CDN bandwidth (192 KB sample on first media segment).
 * Immediately aborts if `signal` fires (e.g., user hits Play or switches episode).
 */
export async function probeSourceBandwidth(
  probeUrl: string,
  signal: AbortSignal,
): Promise<SourceSpeedResult> {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal.aborted) return { status: 'failed' };
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = window.setTimeout(() => ctrl.abort(), 4800);

  try {
    const absProbe = new URL(probeUrl, window.location.origin).toString();
    const t0 = performance.now();
    const r1 = await fetch(absProbe, { signal: ctrl.signal, cache: 'no-store' });
    if (!r1.ok) return { status: 'failed' };
    const manifestTtfb = Math.max(1, Math.round(performance.now() - t0));
    const text1 = await r1.text();
    let target = parseFirstM3u8Target(text1, absProbe);

    if (target?.kind === 'master') {
      const r2 = await fetch(target.url, { signal: ctrl.signal, cache: 'no-store' });
      if (!r2.ok) return { status: 'failed' };
      const text2 = await r2.text();
      target = parseFirstM3u8Target(text2, target.url);
    }

    if (target?.kind === 'segment') {
      const measured = await measureSegmentThroughput(target.url, ctrl.signal);
      if (measured) {
        return {
          status: measured.mbps >= 1.5 ? 'ok' : 'slow',
          mbps: measured.mbps,
          ttfbMs: measured.ttfbMs,
          via: 'segment',
        };
      }
    }

    // Fallback when upstream CDN lacks CORS for direct segment read: use manifest TTFB
    return {
      status: manifestTtfb <= 1500 ? 'ok' : 'slow',
      ttfbMs: manifestTtfb,
      via: 'manifest',
    };
  } catch {
    return { status: 'failed' };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Ranks standard sources fastest-first using client-measured Mbps (primary) and
 * server probe latency (fallback), pushing failed sources to the end.
 */
export function rankStandardSourcesBySpeed(
  sources: MediaSourceDto[],
  speedMap: Record<string, SourceSpeedResult>,
): MediaSourceDto[] {
  if (sources.length <= 1) return sources;
  return [...sources].sort((a, b) => {
    const sa = speedMap[a.id];
    const sb = speedMap[b.id];
    const tierScore = (s?: SourceSpeedResult): number => {
      if (!s || s.status === 'testing') return 1;
      if (s.status === 'ok') return 0;
      if (s.status === 'slow') return 2;
      return 3; // failed
    };
    const ta = tierScore(sa);
    const tb = tierScore(sb);
    if (ta !== tb) return ta - tb;
    if (sa?.mbps !== undefined && sb?.mbps !== undefined && sa.mbps !== sb.mbps) {
      return sb.mbps - sa.mbps; // higher Mbps first
    }
    if (sa?.mbps !== undefined && sb?.mbps === undefined) return -1;
    if (sb?.mbps !== undefined && sa?.mbps === undefined) return 1;
    const la = sa?.ttfbMs ?? a.probe_latency_ms ?? 9999;
    const lb = sb?.ttfbMs ?? b.probe_latency_ms ?? 9999;
    if (la !== lb) return la - lb;
    return a.priority_rank - b.priority_rank;
  });
}

// ============================================================================
// Next-Episode Prefetch Cache (0ms episode transition)
// ============================================================================

interface PrefetchedEpisodeEntry {
  itemId: string;
  sources: ItemSourcesResponse;
  plan: PlaybackPlan;
  cachedAt: number;
}

const PREFETCH_TTL_MS = 85_000;
const prefetchedEpisodes = new Map<string, PrefetchedEpisodeEntry>();

export function getPrefetchedEpisode(itemId: string): PrefetchedEpisodeEntry | null {
  const entry = prefetchedEpisodes.get(itemId);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > PREFETCH_TTL_MS) {
    prefetchedEpisodes.delete(itemId);
    return null;
  }
  return entry;
}

export function setPrefetchedEpisode(itemId: string, sources: ItemSourcesResponse, plan: PlaybackPlan) {
  if (prefetchedEpisodes.size >= 6) {
    const oldestKey = prefetchedEpisodes.keys().next().value;
    if (oldestKey) prefetchedEpisodes.delete(oldestKey);
  }
  prefetchedEpisodes.set(itemId, { itemId, sources, plan, cachedAt: Date.now() });
}

export function clearPrefetchedEpisode(itemId: string) {
  prefetchedEpisodes.delete(itemId);
}
