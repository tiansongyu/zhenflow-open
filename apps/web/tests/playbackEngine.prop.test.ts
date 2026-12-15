import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import Hls from 'hls.js';
import {
  advanceFailoverQueue,
  clampResumePosition,
  classifyHlsFatalError,
  createFailoverState,
  getVariantKey,
  isCarPlayableSource,
  isCarPlayableVariant,
  isSameOriginStreamUrl,
  markSourceTried,
  markVariantTried,
  resetTriedVariants,
  shouldReportProgress,
} from '../src/lib/playbackEngine.ts';
import { isCarUnplayableSource } from '../src/lib/playbackAccel.ts';
import type { MediaSourceDto, StreamQualityVariant } from '../src/types/api.ts';

function makeRng(seedStart: number) {
  let s = seedStart >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s;
  };
}

function makeSource(id: string, overrides: Partial<MediaSourceDto> = {}): MediaSourceDto {
  return {
    id,
    playable_item_id: 'item-1',
    provider_slug: 'vod',
    source_tier: 'standard',
    priority_rank: 1,
    protocol: 'hls',
    raw_source_name: `${id}.1080p.m3u8`,
    clean_name: `线路 ${id}`,
    detected_lang_tags: ['中字'],
    quality_label: '1080P',
    resolution_height: 1080,
    is_preferred: false,
    quark_sandbox_cached: false,
    ...overrides,
  };
}

function makeVariant(id: string, url: string, overrides: Partial<StreamQualityVariant> = {}): StreamQualityVariant {
  return {
    id,
    label: '1080P',
    protocol: url.endsWith('.m3u8') ? 'hls' : 'http_range',
    url,
    is_original: false,
    resolution_height: 1080,
    ...overrides,
  };
}

test('Property: failover queue visits each (source, variant) at most once and terminates in <= totalVariants + totalSources steps', () => {
  const rng = makeRng(20261215);

  for (let trial = 0; trial < 400; trial += 1) {
    const numSources = rng() % 10;
    const sources: MediaSourceDto[] = [];
    const variantsBySource = new Map<string, StreamQualityVariant[]>();
    let totalVariants = 0;

    for (let i = 0; i < numSources; i += 1) {
      // Intentionally inject duplicate source IDs 15% of the time to prove cycle immunity
      const id = i > 0 && rng() % 7 === 0 ? sources[rng() % i].id : `src-${trial}-${i}`;
      const tier = rng() % 2 === 0 ? 'quark_premium' : 'standard';
      sources.push(makeSource(id, { source_tier: tier }));

      if (!variantsBySource.has(id)) {
        const vCount = rng() % 7;
        const vList: StreamQualityVariant[] = [];
        for (let j = 0; j < vCount; j += 1) {
          const dup = j > 0 && rng() % 6 === 0;
          const vid = dup ? vList[rng() % j].id : (rng() % 5 === 0 ? '' : `v-${i}-${j}`);
          const vurl = dup ? vList[rng() % j].url : `https://cdn.example.com/${id}/${j}.m3u8`;
          vList.push(makeVariant(vid, vurl, { resolution_height: [480, 720, 1080, 2160][rng() % 4] }));
        }
        variantsBySource.set(id, vList);
        totalVariants += vList.length;
      }
    }

    let state = createFailoverState();
    let currentSourceId: string | null = sources[0]?.id ?? null;
    const initialVariants = currentSourceId ? (variantsBySource.get(currentSourceId) ?? []) : [];
    let currentVariantKey: string | null = initialVariants[0] ? getVariantKey(initialVariants[0]) : null;

    const visitedSources = new Set<string>();
    const visitedPairs = new Set<string>();
    if (currentSourceId) visitedSources.add(currentSourceId);
    if (currentSourceId && currentVariantKey) visitedPairs.add(`${currentSourceId}::${currentVariantKey}`);

    const useScoring = rng() % 2 === 0;
    const useCap = rng() % 2 === 0 ? 2 : undefined;

    const maxAllowedSteps = totalVariants + sources.length;
    let steps = 0;
    let exhausted = false;

    while (steps <= maxAllowedSteps + 2) {
      const prevTriedVarsSnapshot = new Set(state.triedVariantKeys);
      const prevTriedSrcsSnapshot = new Set(state.triedSourceIds);
      const curVariants = currentSourceId ? (variantsBySource.get(currentSourceId) ?? []) : [];

      const res = advanceFailoverQueue({
        state,
        currentSourceId,
        currentVariantKey,
        variants: curVariants,
        sources,
        maxVariantsPerSourceWhenFallbackExists: useCap,
        scoreVariant: useScoring ? (v) => (v.resolution_height ?? 720) : undefined,
      });

      // State immutability invariant
      assert.deepEqual(state.triedVariantKeys, prevTriedVarsSnapshot);
      assert.deepEqual(state.triedSourceIds, prevTriedSrcsSnapshot);

      state = res.nextState;

      if (res.action === 'exhausted') {
        exhausted = true;
        break;
      }

      steps += 1;

      if (res.action === 'switch_variant') {
        const key = getVariantKey(res.variant);
        const pair = `${currentSourceId ?? ''}::${key}`;
        assert.ok(!visitedPairs.has(pair), `repeated (source, variant) pair: ${pair}`);
        visitedPairs.add(pair);
        currentVariantKey = key;
      } else {
        assert.ok(!visitedSources.has(res.source.id), `repeated source: ${res.source.id}`);
        visitedSources.add(res.source.id);
        currentSourceId = res.source.id;
        const nextVars = variantsBySource.get(currentSourceId) ?? [];
        currentVariantKey = nextVars[0] ? getVariantKey(nextVars[0]) : null;
        if (currentVariantKey) {
          const pair = `${currentSourceId}::${currentVariantKey}`;
          assert.ok(!visitedPairs.has(pair), `repeated initial pair on fresh source: ${pair}`);
          visitedPairs.add(pair);
        }
      }
    }

    assert.equal(exhausted, true, `failover did not terminate on trial ${trial}`);
    assert.ok(
      steps <= maxAllowedSteps,
      `exceeded termination bound: ${steps} > ${maxAllowedSteps} (totalVariants=${totalVariants}, sources=${sources.length})`,
    );
  }
});

test('Property: CarMode zero-MKV predicate prevents failover from EVER selecting unplayable sources or variants', () => {
  const rng = makeRng(998877);
  const badSourceTemplates: Array<Partial<MediaSourceDto>> = [
    { container: 'mkv', protocol: 'http_range', raw_source_name: 'Movie.2025.2160p.Remux.mkv' },
    { container: 'avi', protocol: 'http_range', raw_source_name: 'Classic.720p.avi' },
    { protocol: 'http_range', audio_codec: 'truehd', raw_source_name: 'Film.TrueHD.Atmos.mp4' },
    { protocol: 'http_range', audio_codec: 'dts-hd', raw_source_name: 'Film.DTS-HD.MA.mp4' },
    { protocol: 'http_range', raw_source_name: 'Film.Dolby.Vision.2160p.mp4' },
    { protocol: 'http_range', raw_source_name: 'Film.EAC3.DDP5.1.mp4' },
  ];
  const goodSourceTemplates: Array<Partial<MediaSourceDto>> = [
    { container: 'mp4', protocol: 'http_range', video_codec: 'h264', audio_codec: 'aac', raw_source_name: 'Film.1080p.H264.AAC.mp4' },
    { protocol: 'hls', raw_source_name: 'Film.1080p.m3u8', clean_name: '高清专线' },
  ];

  const badVariants: StreamQualityVariant[] = [
    makeVariant('v-mkv', 'https://cdn.example.com/movie.mkv', { protocol: 'http_range', is_original: true, label: '原画 MKV' }),
    makeVariant('tv_compat_proxy', 'https://cdn.example.com/proxy.m3u8', { protocol: 'hls', label: '兼容代理' }),
    makeVariant('v-dv', 'https://cdn.example.com/dv.mp4', { protocol: 'http_range', label: 'Dolby Vision 4K' }),
    makeVariant('v-dts', 'https://cdn.example.com/dts.mp4', { protocol: 'http_range', label: '1080P DTS-HD' }),
    makeVariant('v-empty', '', { protocol: 'hls', label: 'Broken' }),
  ];
  const goodVariants: StreamQualityVariant[] = [
    makeVariant('v-hls-1080', 'https://cdn.example.com/1080.m3u8', { protocol: 'hls', label: '1080P 超清', resolution_height: 1080 }),
    makeVariant('v-hls-720', 'https://cdn.example.com/720.m3u8', { protocol: 'hls', label: '720P 高清', resolution_height: 720 }),
    makeVariant('v-mp4-720', 'https://cdn.example.com/720.mp4', { protocol: 'http_range', label: '720P MP4', resolution_height: 720 }),
  ];

  // Purely unplayable pool must exhaust in 0 switches
  const allBadSources = badSourceTemplates.map((tpl, idx) => makeSource(`bad-${idx}`, tpl));
  const emptyRes = advanceFailoverQueue({
    state: createFailoverState(),
    currentSourceId: allBadSources[0].id,
    currentVariantKey: badVariants[0].id,
    variants: badVariants,
    sources: allBadSources,
    variantPredicate: isCarPlayableVariant,
    sourcePredicate: isCarPlayableSource,
  });
  assert.equal(emptyRes.action, 'exhausted');

  // Randomized mixed pools
  for (let trial = 0; trial < 400; trial += 1) {
    const srcCount = 1 + (rng() % 10);
    const sources: MediaSourceDto[] = [];
    for (let i = 0; i < srcCount; i += 1) {
      const isBad = rng() % 2 === 0;
      const tpl = isBad
        ? badSourceTemplates[rng() % badSourceTemplates.length]
        : goodSourceTemplates[rng() % goodSourceTemplates.length];
      sources.push(makeSource(`s-${trial}-${i}`, tpl));
    }

    const varCount = rng() % 8;
    const variants: StreamQualityVariant[] = [];
    for (let j = 0; j < varCount; j += 1) {
      const isBad = rng() % 2 === 0;
      const base = isBad ? badVariants[rng() % badVariants.length] : goodVariants[rng() % goodVariants.length];
      variants.push({ ...base, id: base.id === 'tv_compat_proxy' ? 'tv_compat_proxy' : `${base.id}-${j}` });
    }

    let state = createFailoverState();
    let curSourceId: string | null = sources[0].id;
    let curVariantKey: string | null = variants[0] ? getVariantKey(variants[0]) : null;

    const expectedEligibleSources = new Set(
      sources.filter((s) => s.id !== curSourceId && !isCarUnplayableSource(s)).map((s) => s.id),
    );
    const seenSources = new Set<string>();

    for (let step = 0; step < 50; step += 1) {
      const res = advanceFailoverQueue({
        state,
        currentSourceId: curSourceId,
        currentVariantKey: curVariantKey,
        variants,
        sources,
        variantPredicate: isCarPlayableVariant,
        sourcePredicate: isCarPlayableSource,
      });
      state = res.nextState;

      if (res.action === 'exhausted') break;
      if (res.action === 'switch_variant') {
        assert.equal(isCarPlayableVariant(res.variant), true, `selected car-unplayable variant: ${res.variant.url}`);
        assert.notEqual(res.variant.id, 'tv_compat_proxy');
        assert.equal(isCarUnplayableSource({ protocol: res.variant.protocol, url: res.variant.url, title: res.variant.label }), false);
        curVariantKey = getVariantKey(res.variant);
      } else {
        assert.equal(isCarUnplayableSource(res.source), false, `selected car-unplayable source: ${res.source.raw_source_name}`);
        seenSources.add(res.source.id);
        curSourceId = res.source.id;
        curVariantKey = null;
      }
    }

    // Completeness: every eligible car-safe fallback source was visited before exhaustion
    assert.deepEqual(seenSources, expectedEligibleSources);
  }
});

test('Property: clampResumePosition stays in [0, duration], rejects near-end & invalid inputs, and is idempotent', () => {
  // Adversarial boundary values
  assert.equal(clampResumePosition(NaN, 120), 0);
  assert.equal(clampResumePosition(Infinity, 120), 0);
  assert.equal(clampResumePosition(-50, 120), 0);
  assert.equal(clampResumePosition(50, NaN), 0);
  assert.equal(clampResumePosition(50, 0), 0);
  assert.equal(clampResumePosition(50, -100), 0);
  assert.equal(clampResumePosition(1.99, 120, { minResumeSec: 2, nearEndThresholdSec: 8 }), 0);
  assert.equal(clampResumePosition(2, 120, { minResumeSec: 2, nearEndThresholdSec: 8 }), 2);
  assert.equal(clampResumePosition(112, 120, { minResumeSec: 2, nearEndThresholdSec: 8 }), 0);
  assert.equal(clampResumePosition(111.9, 120, { minResumeSec: 2, nearEndThresholdSec: 8 }), 111.9);
  assert.equal(clampResumePosition(5, 6, { minResumeSec: 2, nearEndThresholdSec: 8 }), 0);

  const rng = makeRng(314159);
  for (let i = 0; i < 1000; i += 1) {
    const duration = ((rng() % 20000) - 500) / 10; // includes negative, 0, short, and long durations
    const resume = ((rng() % 25000) - 1000) / 10;
    const minResumeSec = (rng() % 100) / 10;
    const nearEndThresholdSec = (rng() % 300) / 10;
    const opts = { minResumeSec, nearEndThresholdSec };

    const clamped = clampResumePosition(resume, duration, opts);
    assert.ok(Number.isFinite(clamped), 'clamped resume must always be finite');
    assert.ok(clamped >= 0, 'clamped resume must never be negative');

    if (duration <= 0) {
      assert.equal(clamped, 0);
    } else {
      assert.ok(clamped <= duration, `clamped ${clamped} exceeded duration ${duration}`);
      if (clamped > 0) {
        assert.ok(clamped >= minResumeSec, `clamped ${clamped} below minResumeSec ${minResumeSec}`);
        assert.ok(
          clamped < duration - nearEndThresholdSec,
          `clamped ${clamped} crossed near-end threshold ${duration - nearEndThresholdSec}`,
        );
      }
    }

    // Idempotence invariant
    assert.equal(clampResumePosition(clamped, duration, opts), clamped);
  }
});

test('Property: shouldReportProgress is strictly monotonic and rate-bounded across random playback timelines', () => {
  assert.equal(shouldReportProgress({ positionSec: NaN, lastReportedSec: null }), false);
  assert.equal(shouldReportProgress({ positionSec: 4.9, lastReportedSec: null, minPositionSec: 5 }), false);
  assert.equal(shouldReportProgress({ positionSec: 4.9, lastReportedSec: null, minPositionSec: 5, force: true }), false);
  assert.equal(shouldReportProgress({ positionSec: 5.0, lastReportedSec: null, minPositionSec: 5 }), true);
  assert.equal(shouldReportProgress({ positionSec: 7.0, lastReportedSec: 5.0, minDeltaSec: 8, force: true }), true);

  const rng = makeRng(271828);
  for (let trial = 0; trial < 300; trial += 1) {
    const minPos = 1 + (rng() % 10);
    const minDelta = 1 + (rng() % 15);
    const minIntervalMs = (rng() % 3 === 0 ? 0 : 1000 + (rng() % 10000));

    let pos = 0;
    let nowMs = 0;
    let lastPos: number | null = null;
    let lastAtMs: number | null = null;
    const reportedPositions: number[] = [];
    const reportedTimes: number[] = [];

    const ticks = 40 + (rng() % 120);
    for (let t = 0; t < ticks; t += 1) {
      pos += (rng() % 50) / 10; // monotonic non-decreasing playback time
      nowMs += 200 + (rng() % 4000);

      if (
        shouldReportProgress({
          positionSec: pos,
          lastReportedSec: lastPos,
          minPositionSec: minPos,
          minDeltaSec: minDelta,
          nowMs,
          lastReportedAtMs: lastAtMs,
          minIntervalMs,
        })
      ) {
        assert.ok(pos >= minPos, `reported below minPos: ${pos} < ${minPos}`);
        if (lastPos !== null) {
          assert.ok(pos - lastPos >= minDelta - 1e-9, `delta bound violated: ${pos - lastPos} < ${minDelta}`);
        }
        if (lastAtMs !== null && minIntervalMs > 0) {
          assert.ok(nowMs - lastAtMs >= minIntervalMs, `interval bound violated: ${nowMs - lastAtMs} < ${minIntervalMs}`);
        }
        reportedPositions.push(pos);
        reportedTimes.push(nowMs);
        lastPos = pos;
        lastAtMs = nowMs;
      }
    }

    // Strict rate-bound law
    const maxExpectedByDelta = pos < minPos ? 0 : 1 + Math.floor((pos - minPos) / minDelta) + 1;
    assert.ok(
      reportedPositions.length <= maxExpectedByDelta,
      `rate bound violated: ${reportedPositions.length} > ${maxExpectedByDelta}`,
    );
    if (minIntervalMs > 0 && reportedTimes.length > 0) {
      const spanMs = reportedTimes[reportedTimes.length - 1] - reportedTimes[0];
      assert.ok(reportedTimes.length <= 1 + Math.floor(spanMs / minIntervalMs));
    }
  }
});

test('Bounded exhaustive check: classifyHlsFatalError enforces finite retry caps and state helpers remain pure', () => {
  for (let maxNet = 0; maxNet <= 4; maxNet += 1) {
    for (let maxMed = 0; maxMed <= 4; maxMed += 1) {
      let netUsed = 0;
      let medUsed = 0;
      for (let i = 0; i <= maxNet + 2; i += 1) {
        const action = classifyHlsFatalError(Hls.ErrorTypes.NETWORK_ERROR, netUsed, medUsed, maxNet, maxMed);
        if (netUsed < maxNet) {
          assert.equal(action, 'retry_network');
          netUsed += 1;
        } else {
          assert.equal(action, 'failover');
        }
      }
      for (let i = 0; i <= maxMed + 2; i += 1) {
        const action = classifyHlsFatalError(Hls.ErrorTypes.MEDIA_ERROR, netUsed, medUsed, maxNet, maxMed);
        if (medUsed < maxMed) {
          assert.equal(action, 'recover_media');
          medUsed += 1;
        } else {
          assert.equal(action, 'failover');
        }
      }
      assert.equal(classifyHlsFatalError('otherError', 0, 0, maxNet, maxMed), 'failover');
    }
  }

  // Helper purity checks
  const s0 = createFailoverState();
  const s1 = markSourceTried(s0, 's1');
  const s2 = markVariantTried(s1, 'v1');
  const s3 = resetTriedVariants(s2);
  assert.equal(s0.triedSourceIds.size, 0);
  assert.equal(s1.triedSourceIds.has('s1'), true);
  assert.equal(s2.triedVariantKeys.has('v1'), true);
  assert.equal(s3.triedVariantKeys.size, 0);
  assert.equal(s3.triedSourceIds.has('s1'), true);
  assert.equal(isSameOriginStreamUrl('/api/v1/stream/123'), true);
  assert.equal(isSameOriginStreamUrl('https://remote.cdn.example/video.m3u8'), false);
});

test('Structural invariants: zero any casts across shared engine & watch modules, and CarPlayerOverlay avoids scrubber-triggered stream reload', () => {
  const webRoot = path.resolve(import.meta.dirname, '..');
  const watchDir = path.join(webRoot, 'src/pages/watch');
  const watchFiles = fs.readdirSync(watchDir).map((f) => path.join(watchDir, f));
  const files = [
    path.join(webRoot, 'src/lib/playbackEngine.ts'),
    path.join(webRoot, 'src/pages/WatchPage.tsx'),
    path.join(webRoot, 'src/pages/car/CarPlayerOverlay.tsx'),
    ...watchFiles,
  ];

  const anyRe = /:\s*any\b|\bas\s+any\b/;
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(anyRe.test(content), false, `${path.relative(webRoot, file)} must contain zero ': any' / 'as any'`);
  }

  // Regression check: CarPlayerOverlay media attach effect must use scrubbingRef, not re-attach on scrubbing state toggle
  const carOverlay = fs.readFileSync(path.join(webRoot, 'src/pages/car/CarPlayerOverlay.tsx'), 'utf8');
  assert.match(carOverlay, /scrubbingRef\.current/);
  assert.doesNotMatch(carOverlay, /\[activeVariant,\s*destroyAttachment,\s*plan,\s*reportCurrentProgress,\s*scrubbing,/);
});
