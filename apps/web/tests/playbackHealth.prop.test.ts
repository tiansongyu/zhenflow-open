import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLACK_SCREEN_AUDIO_ADVANCE_SEC,
  MAX_EPISODE_RELOADS,
  STALL_FAILOVER_TIMEOUT_MS,
  TOUCH_MOUSE_GUARD_MS,
  WATCH_MIN_SEC,
  chooseRecoveryAction,
  classifyPlaybackError,
  DIRECT_CDN_FIRST_FRAME_TIMEOUT_MS,
  evaluateBlackScreen,
  evaluateStallRecovery,
  findHlsDowngradeVariant,
  getControlsHideDelayMs,
  getStagedLoadingText,
  nextControlsVisibilityOnTouchTap,
  shouldAutoDowngradeDirectCdn,
  shouldAutoHideControls,
  shouldPersistWatchProgress,
  shouldRevealControlsOnPointerMove,
} from '../src/lib/playbackHealth.ts';
import { buildImageCandidates, optimizeImageUrl } from '../src/lib/format.ts';
import { addSearchHistoryTerm, removeSearchHistoryTerm } from '../src/lib/searchHistory.ts';
import {
  buildAdaptiveHlsConfig,
  filterSourcesForDevice,
  isMkvSource,
  isMobileWebDevice,
  pickSafeDefaultVariant,
} from '../src/lib/playbackAccel.ts';
import type { ItemSourcesResponse, MediaSourceDto, StreamQualityVariant } from '../src/types/api.ts';

function makeVariant(
  id: string,
  protocol: string,
  url: string,
  label: string,
  height = 1080,
  isOriginal = false,
): StreamQualityVariant {
  return {
    id,
    label,
    protocol,
    url,
    resolution_height: height,
    is_original: isOriginal,
  };
}

function makeSource(
  id: string,
  tier: 'quark_premium' | 'standard',
  provider: string,
): MediaSourceDto {
  return {
    id,
    playable_item_id: 'ep-1',
    provider_slug: provider,
    source_tier: tier,
    priority_rank: 1,
    protocol: 'hls',
    raw_source_name: `${provider}-${id}`,
    clean_name: provider,
    detected_lang_tags: [],
    is_preferred: false,
    quark_sandbox_cached: false,
  };
}

test('Bilibili-style valid watch threshold records brief 1-2s playback while blocking 0s failed opens', () => {
  // 0s / failed open must NEVER persist
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 0, durationSec: 2700, sessionWatchedSec: 0 }),
    false,
  );
  // Resumed position that never played a frame and wasn't explicitly seeked must NOT persist
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 500, durationSec: 2700, sessionWatchedSec: 0 }),
    false,
  );
  // Sub-threshold flicker (< 0.5s) does not pollute history
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 0.3, durationSec: 2700, sessionWatchedSec: 0.3 }),
    false,
  );
  // Brief 2-second playback (new or resumed) MUST persist cleanly
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 2, durationSec: 2700, sessionWatchedSec: 2 }),
    true,
  );
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 502, durationSec: 2700, sessionWatchedSec: 2 }),
    true,
  );
  assert.equal(
    shouldPersistWatchProgress({ positionSec: WATCH_MIN_SEC, durationSec: 2700, sessionWatchedSec: WATCH_MIN_SEC }),
    true,
  );
  // Explicit user seek persists immediately even before additional playback time accumulates
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 120, durationSec: 2700, sessionWatchedSec: 0, userSeeked: true }),
    true,
  );
  assert.equal(
    shouldPersistWatchProgress({ positionSec: 0.2, durationSec: 2700, sessionWatchedSec: 0, userSeeked: true }),
    false,
  );
});

test('black-screen frame watchdog detects HEVC/DV audio-only playback without false positives', () => {
  // Paused never triggers black screen
  assert.equal(
    evaluateBlackScreen({
      playbackStartedAtSec: 0,
      currentSec: 12,
      decodedFrames: 0,
      videoWidth: 0,
      isPaused: true,
    }),
    false,
  );
  // Below threshold never triggers
  assert.equal(
    evaluateBlackScreen({
      playbackStartedAtSec: 100,
      currentSec: 100 + BLACK_SCREEN_AUDIO_ADVANCE_SEC - 0.2,
      decodedFrames: 0,
      videoWidth: 0,
      isPaused: false,
    }),
    false,
  );
  // Real decoded frames >= 1 never triggers
  assert.equal(
    evaluateBlackScreen({
      playbackStartedAtSec: 100,
      currentSec: 120,
      decodedFrames: 42,
      videoWidth: 1920,
      isPaused: false,
    }),
    false,
  );
  // Audio/timeline advanced >= 3.5s with 0 decoded frames triggers black-screen recovery
  assert.equal(
    evaluateBlackScreen({
      playbackStartedAtSec: 100,
      currentSec: 100 + BLACK_SCREEN_AUDIO_ADVANCE_SEC + 0.1,
      decodedFrames: 0,
      videoWidth: 1920,
      isPaused: false,
    }),
    true,
  );
});

test('stall watchdog respects pause, user seeking, draining buffer, and hard reload budget', () => {
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: 60_000,
      isPaused: true,
      isUserSeeking: false,
      bufferAheadSec: 0,
      reloadCount: 0,
    }),
    'wait',
  );
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: 60_000,
      isPaused: false,
      isUserSeeking: true,
      bufferAheadSec: 0,
      reloadCount: 0,
    }),
    'wait',
  );
  // Transient stall while buffer still has playable video ahead -> drain smoothly
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: 5_000,
      isPaused: false,
      isUserSeeking: false,
      bufferAheadSec: 3.2,
      reloadCount: 0,
    }),
    'draining',
  );
  // True starvation past 15s triggers auto-recovery
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: STALL_FAILOVER_TIMEOUT_MS,
      isPaused: false,
      isUserSeeking: false,
      bufferAheadSec: 0,
      reloadCount: 1,
    }),
    'recover',
  );
  // Budget exhaustion guarantees termination (no infinite reload loops)
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: STALL_FAILOVER_TIMEOUT_MS,
      isPaused: false,
      isUserSeeking: false,
      bufferAheadSec: 0,
      reloadCount: MAX_EPISODE_RELOADS,
    }),
    'exhausted',
  );
});

test('multi-tier recovery chooses H.264 compat variant immediately on black screen and exhausts cleanly', () => {
  const variants = [
    makeVariant('v-orig', 'http_range', 'https://cdn.example/movie.mkv', '4K HEVC 原画', 2160, true),
    makeVariant('v-1080', 'hls', 'https://cdn.example/1080.m3u8', '1080P 超清', 1080, false),
    makeVariant('v-720', 'hls', 'https://cdn.example/720.m3u8', '720P 高清', 720, false),
  ];
  const sources = [
    makeSource('s-quark', 'quark_premium', 'quark'),
    makeSource('s-vod', 'standard', 'jellyfin'),
  ];

  // Black screen must NOT waste a refresh_stream — immediately switch to safe 1080P HLS
  const d1 = chooseRecoveryAction({
    reason: 'black_screen',
    currentVariantId: 'v-orig',
    variants,
    activeSourceId: 's-quark',
    sources,
    triedKeys: new Set(),
    reloadCount: 0,
    streamRefreshedCount: 0,
  });
  assert.equal(d1.action, 'switch_variant');
  if (d1.action === 'switch_variant') {
    assert.equal(d1.variant.id, 'v-1080');
  }

  // Transient stall tries a single refresh_stream first
  const dStall = chooseRecoveryAction({
    reason: 'stall',
    currentVariantId: 'v-1080',
    variants,
    activeSourceId: 's-quark',
    sources,
    triedKeys: new Set(),
    reloadCount: 0,
    streamRefreshedCount: 0,
  });
  assert.equal(dStall.action, 'refresh_stream');

  // When all safe variants are tried, escalates to next untried source
  const dSrc = chooseRecoveryAction({
    reason: 'fatal_error',
    currentVariantId: 'v-720',
    variants,
    activeSourceId: 's-quark',
    sources,
    triedKeys: new Set(['var:v-1080', 'var:v-720']),
    reloadCount: 2,
    streamRefreshedCount: 1,
  });
  assert.equal(dSrc.action, 'switch_source');
  if (dSrc.action === 'switch_source') {
    assert.equal(dSrc.source.id, 's-vod');
  }

  // Exhausted when reload budget is reached
  const dEnd = chooseRecoveryAction({
    reason: 'fatal_error',
    currentVariantId: 'v-720',
    variants,
    activeSourceId: 's-quark',
    sources,
    triedKeys: new Set(),
    reloadCount: MAX_EPISODE_RELOADS,
    streamRefreshedCount: 1,
  });
  assert.equal(dEnd.action, 'exhausted');
});

test('error classification, staged loading text, and touch hide delays cover all key failure modes', () => {
  assert.equal(classifyPlaybackError('HTTP 401 unauthorized').suggestedAction, 'bind_quark');
  assert.equal(classifyPlaybackError('upstream 403 expired').suggestedAction, 'retry');
  assert.equal(classifyPlaybackError('分享已失效 404').suggestedAction, 'switch_source');
  assert.equal(
    classifyPlaybackError('decode err', { reason: 'black_screen' }).suggestedAction,
    'switch_quality',
  );
  assert.ok(getStagedLoadingText('slow_buffering', true).hint.includes('切换'));
  assert.ok(getControlsHideDelayMs(true, false) > getControlsHideDelayMs(false, false));
  assert.ok(getControlsHideDelayMs(false, true) > getControlsHideDelayMs(false, false));
});

test('WebP proxy URL helper and image fallback candidate chain stay idempotent and deduplicated', () => {
  const raw = '/api/v1/media/image-proxy?url=https%3A%2F%2Fimg9.doubanio.com%2Fp1.jpg';
  const opt = optimizeImageUrl(raw, 360);
  assert.ok(opt && opt.startsWith('/api/v1/media/img/360/') && opt.endsWith('.webp'));
  assert.ok(!opt.includes('?'), 'static .webp proxy URL must have no query string for Cloudflare edge caching');
  // Decode base64url token back to original https URL
  const token = opt.slice('/api/v1/media/img/360/'.length, -'.webp'.length);
  const decoded = Buffer.from(token, 'base64url').toString('utf8');
  assert.equal(decoded, 'https://img9.doubanio.com/p1.jpg');
  // Idempotent on second call
  assert.equal(optimizeImageUrl(opt, 360), opt);
  // External non-proxy URLs are untouched
  assert.equal(optimizeImageUrl('https://cdn.example/a.jpg', 360), 'https://cdn.example/a.jpg');
  // Candidate chain: optimized .webp primary -> raw proxy fallback -> secondary
  const cands = buildImageCandidates(raw, 'https://cdn.example/bg.jpg', 360);
  assert.deepEqual(cands, [opt, raw, 'https://cdn.example/bg.jpg']);
});

test('search history deduplicates case-insensitively and caps at 12 entries', () => {
  let list: string[] = [];
  for (let i = 1; i <= 15; i += 1) {
    list = addSearchHistoryTerm(`片名${i}`, list, 'test-user');
  }
  assert.equal(list.length, 12);
  assert.equal(list[0], '片名15');
  list = addSearchHistoryTerm('片名10', list, 'test-user');
  assert.equal(list[0], '片名10');
  assert.equal(list.filter((x) => x === '片名10').length, 1);
  list = removeSearchHistoryTerm('片名10', list, 'test-user');
  assert.equal(list.includes('片名10'), false);
});

test('QuarkTV direct CDN variant is chosen first and gracefully fails over to compat proxy on fatal error', () => {
  const variants: StreamQualityVariant[] = [
    {
      id: 'tv_super',
      label: '1080P 超清',
      resolution_height: 1080,
      protocol: 'hls',
      url: 'https://cdn.quark.cn/1080.m3u8',
      is_original: false,
      direct_cdn: true,
    },
    {
      id: 'tv_high',
      label: '720P 高清',
      resolution_height: 720,
      protocol: 'http_range',
      url: 'https://cdn.quark.cn/720.mp4',
      is_original: false,
      direct_cdn: true,
    },
    {
      id: 'tv_compat_proxy',
      label: '1080P 超清 · 兼容代理',
      resolution_height: 1080,
      protocol: 'hls',
      url: '/api/v1/playback/quark-stream/tok_fallback',
      is_original: false,
      direct_cdn: false,
    },
  ];

  // Initial pick prefers QuarkTV direct CDN over compat proxy
  const picked = pickSafeDefaultVariant(variants, 'https://cdn.quark.cn/1080.m3u8', false);
  assert.equal(picked?.id, 'tv_super');
  assert.equal(picked?.direct_cdn, true);

  // Mobile/iOS PWA prefers <=1080p HLS over 4K http_range and raw original
  const mobilePicked = pickSafeDefaultVariant(
    [
      {
        id: 'tv_4k',
        label: '4K 超高清',
        resolution_height: 2160,
        protocol: 'http_range',
        url: 'https://cdn.quark.cn/4k.mp4',
        is_original: false,
        direct_cdn: true,
      },
      {
        id: 'super',
        label: '1080P 超清',
        resolution_height: 1080,
        protocol: 'hls',
        url: '/api/v1/playback/quark-stream/tok1080.m3u8',
        is_original: false,
        direct_cdn: false,
      },
      {
        id: 'tv_original',
        label: '原画直连',
        resolution_height: 2160,
        protocol: 'http_range',
        url: 'https://cdn.quark.cn/raw.mp4',
        is_original: true,
        direct_cdn: true,
      },
    ],
    'https://cdn.quark.cn/4k.mp4',
    true,
  );
  assert.equal(mobilePicked?.id, 'super');

  // If tv_super hits CORS/fatal error and refresh was already tried, recovery steps to untried safe variant
  const tried = new Set<string>(['var:tv_super']);
  const d1 = chooseRecoveryAction({
    reason: 'fatal_error',
    currentVariantId: 'tv_super',
    variants,
    activeSourceId: 'src-1',
    sources: [],
    triedKeys: tried,
    reloadCount: 0,
    streamRefreshedCount: 1,
  });
  assert.equal(d1.action, 'switch_variant');
  if (d1.action === 'switch_variant') {
    assert.ok(d1.variant.id === 'tv_compat_proxy' || d1.variant.id === 'tv_high');
  }
});

test('touch controls use persistent tap-to-toggle and ignore synthetic post-touch mousemove', () => {
  // Touch and pen pointer moves must NEVER trigger mouse hover-reveal
  assert.equal(shouldRevealControlsOnPointerMove('touch', 5000, 0), false);
  assert.equal(shouldRevealControlsOnPointerMove('pen', 5000, 0), false);

  // Synthetic mousemove right after touch lift (within TOUCH_MOUSE_GUARD_MS) must be blocked
  // so it cannot flip controlsVisible=true before the single-tap toggle runs
  assert.equal(shouldRevealControlsOnPointerMove('mouse', 1050, 1000), false);
  assert.equal(shouldRevealControlsOnPointerMove('mouse', 1000 + TOUCH_MOUSE_GUARD_MS - 1, 1000), false);

  // Genuine desktop mouse movement (no recent touch, or after guard window) reveals controls
  assert.equal(shouldRevealControlsOnPointerMove('mouse', 1000, 0), true);
  assert.equal(shouldRevealControlsOnPointerMove('mouse', 1000 + TOUCH_MOUSE_GUARD_MS, 1000), true);

  // Touch mode stays persistently visible until tapped again; mouse mode auto-hides
  assert.equal(shouldAutoHideControls('touch'), false);
  assert.equal(shouldAutoHideControls('mouse'), true);

  // Single tap on video toggles cleanly (hidden -> visible -> hidden)
  const showStep = nextControlsVisibilityOnTouchTap(false, false);
  assert.deepEqual(showStep, { visible: true, closePopover: false });
  const hideStep = nextControlsVisibilityOnTouchTap(showStep.visible, false);
  assert.deepEqual(hideStep, { visible: false, closePopover: false });

  // Tap while a popover is open dismisses only the popover and keeps controls visible
  const popoverStep = nextControlsVisibilityOnTouchTap(true, true);
  assert.deepEqual(popoverStep, { visible: true, closePopover: true });
});

test('mobile-only MKV filter hides MKV on iOS/Android when MP4/HLS exist, while leaving Desktop 100% untouched', () => {
  // Platform classification: strictly iOS/Android only; Desktop macOS/Windows/Linux must return false
  assert.equal(isMobileWebDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 5), true);
  assert.equal(isMobileWebDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', 5), true);
  assert.equal(isMobileWebDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5), true); // iPadOS desktop mode
  assert.equal(isMobileWebDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0', 0), false);
  assert.equal(isMobileWebDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0', 0), false);

  const mkvSrc: MediaSourceDto = {
    ...makeSource('q-mkv', 'quark_premium', 1),
    container: 'mkv',
    protocol: 'quark_share',
    raw_source_name: '肖申克的救赎.1994.2160p.HEVC.mkv',
    clean_name: '肖申克的救赎 4K',
    is_preferred: true,
  };
  const mp4Src: MediaSourceDto = {
    ...makeSource('q-mp4', 'quark_premium', 2),
    container: 'mp4',
    protocol: 'quark_share',
    raw_source_name: '肖申克的救赎.1994.1080p.mp4',
    clean_name: '肖申克的救赎 1080P',
    is_preferred: false,
  };
  const hlsSrc: MediaSourceDto = {
    ...makeSource('s-hls', 'standard', 10),
    container: 'm3u8',
    protocol: 'http_direct',
    raw_source_name: '高清直连',
    clean_name: '高清直连',
    is_preferred: false,
  };

  assert.equal(isMkvSource(mkvSrc), true);
  assert.equal(isMkvSource(mp4Src), false);
  assert.equal(isMkvSource(hlsSrc), false);

  const resp: ItemSourcesResponse = {
    item_id: 'item-1',
    preferred_source_id: 'q-mkv',
    quark_sources: [mkvSrc, mp4Src],
    standard_sources: [hlsSrc],
  };

  // Desktop: 100% untouched (MKV kept & stays preferred)
  const desktopFiltered = filterSourcesForDevice(resp, false);
  assert.equal(desktopFiltered.quark_sources.length, 2);
  assert.equal(desktopFiltered.preferred_source_id, 'q-mkv');

  // Mobile (iOS/Android): MKV filtered out, preferred seamlessly promoted to MP4
  const mobileFiltered = filterSourcesForDevice(resp, true);
  assert.deepEqual(mobileFiltered.quark_sources.map((s) => s.id), ['q-mp4']);
  assert.deepEqual(mobileFiltered.standard_sources.map((s) => s.id), ['s-hls']);
  assert.equal(mobileFiltered.preferred_source_id, 'q-mp4');
  assert.equal(mobileFiltered.quark_sources[0].is_preferred, true);

  // Mobile safety fallback: if ONLY MKV sources exist, keep them so Quark cloud HLS transcode can still try
  const mkvOnlyResp: ItemSourcesResponse = {
    item_id: 'item-2',
    preferred_source_id: 'q-mkv',
    quark_sources: [mkvSrc],
    standard_sources: [],
  };
  const mobileFallback = filterSourcesForDevice(mkvOnlyResp, true);
  assert.equal(mobileFallback.quark_sources.length, 1);
  assert.equal(mobileFallback.quark_sources[0].id, 'q-mkv');
});

test('adaptive HLS config enforces strict A/V clock sync and mobile fast-start parameters', () => {
  const cfg = buildAdaptiveHlsConfig({
    isMobile: true,
    isHighBitrate: false,
    isQuark: true,
    startPositionSec: 45,
  });
  assert.equal(cfg.stretchShortVideoTrack, true);
  assert.equal(cfg.maxAudioFramesDrift, 2);
  assert.equal(cfg.startPosition, 45);
  assert.equal(cfg.capLevelToPlayerSize, true);
  assert.equal(cfg.maxBufferLength, 20);
  assert.equal(cfg.fragLoadingTimeOut, 20000);

  // Mobile uses 9s stall failover timeout while desktop keeps 15s
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: 10_000,
      isPaused: false,
      isUserSeeking: false,
      bufferAheadSec: 0,
      reloadCount: 0,
      isMobile: true,
    }),
    'recover',
  );
  assert.equal(
    evaluateStallRecovery({
      stallDurationMs: 10_000,
      isPaused: false,
      isUserSeeking: false,
      bufferAheadSec: 0,
      reloadCount: 0,
      isMobile: false,
    }),
    'wait',
  );
});

test('recovery escalates to healthy fallback source instead of grinding down to broken 480p non-HLS variants', () => {
  const brokenQuarkVariants: StreamQualityVariant[] = [
    makeVariant('tv_super', 'http_range', 'https://cdn.example/1080.mp4', '1080P', 1080),
    makeVariant('tv_high', 'http_range', 'https://cdn.example/720.mp4', '720P', 720),
    makeVariant('tv_low', 'http_range', 'https://cdn.example/480.mp4', '480P', 480),
  ];
  const sources: MediaSourceDto[] = [
    makeSource('s-quark', 'quark_premium', 1),
    makeSource('s-vod', 'standard', 10),
  ];

  // After trying 1080p and 720p on the broken Quark source, jump straight to s-vod instead of trying 480p
  const d = chooseRecoveryAction({
    reason: 'fatal_error',
    currentVariantId: 'tv_high',
    variants: brokenQuarkVariants,
    activeSourceId: 's-quark',
    sources,
    triedKeys: new Set(['var:tv_super', 'var:tv_high']),
    reloadCount: 2,
    streamRefreshedCount: 0,
  });
  assert.equal(d.action, 'switch_source');
  if (d.action === 'switch_source') {
    assert.equal(d.source.id, 's-vod');
  }
});

test('mobile pickSafeDefaultVariant prefers 1080p HLS over non-VIP 480p direct_cdn and raw 4K direct_cdn', () => {
  const variants: StreamQualityVariant[] = [
    {
      id: 'tv_low',
      label: '480P 标清',
      resolution_height: 480,
      protocol: 'hls',
      url: 'https://cdn.quark.cn/480.m3u8',
      is_original: false,
      direct_cdn: true,
    },
    {
      id: 'tv_original',
      label: '原画直连 · 原文件/可能卡顿',
      resolution_height: 2160,
      protocol: 'http_range',
      url: 'https://cdn.quark.cn/raw-4k-hevc.mp4',
      is_original: true,
      direct_cdn: true,
    },
    {
      id: 'web_super',
      label: '1080P 超清',
      resolution_height: 1080,
      protocol: 'hls',
      url: 'https://media.example.com/api/v1/playback/quark-stream/tok1080.m3u8',
      is_original: false,
      direct_cdn: false,
    },
  ];
  const picked = pickSafeDefaultVariant(variants, variants[0].url, true);
  assert.equal(picked?.id, 'web_super');
});

test('6s direct-CDN first-frame watchdog automatically downgrades to best browser-safe HLS variant', () => {
  assert.equal(DIRECT_CDN_FIRST_FRAME_TIMEOUT_MS, 6_000);
  assert.equal(
    shouldAutoDowngradeDirectCdn({
      isDirectCdn: true,
      firstFrameSeen: false,
      elapsedMs: 5_999,
      hasHlsFallback: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoDowngradeDirectCdn({
      isDirectCdn: true,
      firstFrameSeen: false,
      elapsedMs: 6_000,
      hasHlsFallback: true,
    }),
    true,
  );
  assert.equal(
    shouldAutoDowngradeDirectCdn({
      isDirectCdn: true,
      firstFrameSeen: true,
      elapsedMs: 8_000,
      hasHlsFallback: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoDowngradeDirectCdn({
      isDirectCdn: false,
      firstFrameSeen: false,
      elapsedMs: 8_000,
      hasHlsFallback: true,
    }),
    false,
  );

  const variants: StreamQualityVariant[] = [
    {
      id: 'tv_original',
      label: '原画直连',
      resolution_height: 2160,
      protocol: 'http_range',
      url: 'https://cdn.quark.cn/raw.mp4',
      is_original: true,
      direct_cdn: true,
    },
    {
      id: 'tv_compat_proxy',
      label: '1080P · 兼容代理',
      resolution_height: 1080,
      protocol: 'hls',
      url: 'https://media.example.com/api/v1/playback/quark-stream/compat.m3u8',
      is_original: false,
      direct_cdn: false,
    },
    {
      id: 'web_4k',
      label: '4K 超清',
      resolution_height: 2160,
      protocol: 'hls',
      url: 'https://media.example.com/api/v1/playback/quark-stream/4k.m3u8',
      is_original: false,
      direct_cdn: false,
    },
    {
      id: 'web_1080',
      label: '1080P 超清',
      resolution_height: 1080,
      protocol: 'hls',
      url: 'https://media.example.com/api/v1/playback/quark-stream/1080.m3u8',
      is_original: false,
      direct_cdn: false,
    },
  ];
  const downgraded = findHlsDowngradeVariant('tv_original', variants, new Set());
  assert.equal(downgraded?.id, 'web_1080');
});
