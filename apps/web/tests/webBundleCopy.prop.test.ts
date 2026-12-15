import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

const WEB_ROOT = path.resolve(import.meta.dirname, '..');
const DIST_DIR = path.join(WEB_ROOT, 'dist');
const SRC_DIR = path.join(WEB_ROOT, 'src');

const BANNED_BUZZWORDS = [
  '多端同步',
  '多端进度同步',
  '云端同步',
  '全平台通用',
  '多人实时同步',
  '个人片单',
  '保活',
  '滚动续期',
  '零中转',
] as const;

const COMPRESSIBLE_EXTS = new Set([
  '.js',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.webmanifest',
  '.wasm',
]);
const MIN_COMPRESS_BYTES = 1024;

function walkFiles(dir: string, skipDir?: (fullPath: string) => boolean): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDir?.(full)) continue;
      out.push(...walkFiles(full, skipDir));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function createMulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function precompressPayload(
  raw: Buffer,
  ext: string,
): { br: Buffer | null; gz: Buffer | null } {
  if (!COMPRESSIBLE_EXTS.has(ext) || raw.byteLength < MIN_COMPRESS_BYTES) {
    return { br: null, gz: null };
  }
  const mode =
    ext === '.wasm'
      ? zlib.constants.BROTLI_MODE_GENERIC
      : zlib.constants.BROTLI_MODE_TEXT;
  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_MODE]: mode,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
    },
  });
  const gz = zlib.gzipSync(raw, { level: 9 });
  return {
    br: br.byteLength < raw.byteLength ? br : null,
    gz: gz.byteLength < raw.byteLength ? gz : null,
  };
}

test('no banned buzzwords exist in index.html, manifest.webmanifest, or non-car UI sources', () => {
  const carDir = path.join(SRC_DIR, 'pages', 'car');
  const candidateFiles = [
    path.join(WEB_ROOT, 'index.html'),
    path.join(WEB_ROOT, 'public', 'manifest.webmanifest'),
    ...walkFiles(SRC_DIR, (dir) => dir === carDir).filter((file) =>
      /\.(tsx?|css|html|json)$/.test(file),
    ),
  ];

  // Also check built HTML and manifest when dist/ is present.
  for (const built of ['index.html', 'manifest.webmanifest']) {
    const builtPath = path.join(DIST_DIR, built);
    if (fs.existsSync(builtPath)) {
      candidateFiles.push(builtPath);
    }
  }

  assert.ok(candidateFiles.length >= 10, 'expected non-car source files to be scanned');

  const violations: string[] = [];
  for (const file of candidateFiles) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(WEB_ROOT, file);
    for (const buzzword of BANNED_BUZZWORDS) {
      if (text.includes(buzzword)) {
        violations.push(`${rel}: contains banned term "${buzzword}"`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found banned buzzwords:\n${violations.join('\n')}`);

  // Manifest watchlist shortcut stays aligned with Layout/WatchlistPage copy.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(WEB_ROOT, 'public', 'manifest.webmanifest'), 'utf8'),
  ) as { shortcuts?: Array<{ name: string; url: string }> };
  const watchlistShortcut = manifest.shortcuts?.find((s) => s.url === '/watchlist');
  assert.equal(watchlistShortcut?.name, '我的片单');
});

test('App.tsx lazy-loads all non-home routes behind Suspense boundaries', () => {
  const appSource = fs.readFileSync(path.join(SRC_DIR, 'App.tsx'), 'utf8');

  const lazyPages = [
    'LoginPage',
    'DiscoverPage',
    'SearchPage',
    'MediaDetailPage',
    'WatchPage',
    'WatchlistPage',
    'HistoryPage',
    'TvAuthPage',
    'InstallPage',
    'CarModePage',
    'AdminPortalPage',
  ];

  for (const page of lazyPages) {
    assert.ok(
      !new RegExp(`^import\\s+.*\\b${page}\\b`, 'm').test(appSource),
      `${page} must not be statically imported in App.tsx`,
    );
    assert.ok(
      appSource.includes(`import('./pages/`) && appSource.includes(page),
      `${page} must be dynamically imported in App.tsx`,
    );
  }

  assert.ok(appSource.includes('<Suspense fallback={<RouteLoadingFallback />}>'));
});

test('built dist/ enforces route isolation, compact entry chunk, and lossless pre-compression invariants', () => {
  assert.ok(fs.existsSync(DIST_DIR), 'dist/ must exist (run npm run build before testing)');

  const distHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
  const eagerRefs = [...distHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(eagerRefs.length >= 3, 'index.html must reference entry JS, vendor chunks, and CSS');

  const forbiddenEagerPrefixes = [
    'LoginPage-',
    'DiscoverPage-',
    'SearchPage-',
    'MediaDetailPage-',
    'WatchPage-',
    'WatchlistPage-',
    'HistoryPage-',
    'TvAuthPage-',
    'InstallPage-',
    'CarModePage-',
    'AdminPortalPage-',
    'hls-vendor-',
    'cap.min-',
  ];
  for (const ref of eagerRefs) {
    const base = path.basename(ref);
    for (const prefix of forbiddenEagerPrefixes) {
      assert.ok(
        !base.startsWith(prefix),
        `index.html must not eagerly preload/load lazy chunk ${base}`,
      );
    }
  }

  const entryRef = eagerRefs.find((r) => /^\/assets\/index-.*\.js$/.test(r));
  assert.ok(entryRef, 'index.html must reference entry chunk assets/index-*.js');
  const entryRawSize = fs.statSync(path.join(DIST_DIR, entryRef.replace(/^\//, ''))).size;
  assert.ok(
    entryRawSize < 250 * 1024,
    `entry chunk ${entryRef} should stay under 250 KiB raw, got ${entryRawSize} bytes`,
  );

  const allDistFiles = walkFiles(DIST_DIR);
  const brFiles = allDistFiles.filter((f) => f.endsWith('.br'));
  const gzFiles = allDistFiles.filter((f) => f.endsWith('.gz'));
  assert.ok(brFiles.length > 0, 'expected pre-compressed .br sidecars in dist/');
  assert.ok(gzFiles.length > 0, 'expected pre-compressed .gz sidecars in dist/');

  // Invariant 1 & 2: every .br and .gz sidecar is strictly smaller and lossless round-trip.
  for (const brPath of brFiles) {
    const origPath = brPath.slice(0, -3);
    assert.ok(fs.existsSync(origPath), `orphan .br sidecar without source: ${brPath}`);
    const ext = path.extname(origPath).toLowerCase();
    assert.ok(COMPRESSIBLE_EXTS.has(ext), `unexpected .br sidecar for non-compressible ext: ${brPath}`);

    const raw = fs.readFileSync(origPath);
    const br = fs.readFileSync(brPath);
    assert.ok(raw.byteLength >= MIN_COMPRESS_BYTES, `unexpected .br sidecar for small file (<1 KiB): ${origPath}`);
    assert.ok(
      br.byteLength < raw.byteLength,
      `strict size gain violated: ${brPath} (${br.byteLength} B) >= ${origPath} (${raw.byteLength} B)`,
    );
    const roundTripped = zlib.brotliDecompressSync(br);
    assert.equal(
      Buffer.compare(roundTripped, raw),
      0,
      `brotli round-trip mismatch for ${origPath}`,
    );
  }

  for (const gzPath of gzFiles) {
    const origPath = gzPath.slice(0, -3);
    assert.ok(fs.existsSync(origPath), `orphan .gz sidecar without source: ${gzPath}`);
    const ext = path.extname(origPath).toLowerCase();
    assert.ok(COMPRESSIBLE_EXTS.has(ext), `unexpected .gz sidecar for non-compressible ext: ${gzPath}`);

    const raw = fs.readFileSync(origPath);
    const gz = fs.readFileSync(gzPath);
    assert.ok(raw.byteLength >= MIN_COMPRESS_BYTES, `unexpected .gz sidecar for small file (<1 KiB): ${origPath}`);
    assert.ok(
      gz.byteLength < raw.byteLength,
      `strict size gain violated: ${gzPath} (${gz.byteLength} B) >= ${origPath} (${raw.byteLength} B)`,
    );
    const roundTripped = zlib.gunzipSync(gz);
    assert.equal(
      Buffer.compare(roundTripped, raw),
      0,
      `gzip round-trip mismatch for ${origPath}`,
    );
  }

  // Invariant 3: completeness & exclusion on every original file in dist/.
  for (const filePath of allDistFiles) {
    if (filePath.endsWith('.br') || filePath.endsWith('.gz')) continue;
    const ext = path.extname(filePath).toLowerCase();
    const raw = fs.readFileSync(filePath);
    const hasBr = fs.existsSync(`${filePath}.br`);
    const hasGz = fs.existsSync(`${filePath}.gz`);

    if (!COMPRESSIBLE_EXTS.has(ext) || raw.byteLength < MIN_COMPRESS_BYTES) {
      assert.equal(hasBr, false, `must not emit .br for ineligible file: ${filePath}`);
      assert.equal(hasGz, false, `must not emit .gz for ineligible file: ${filePath}`);
      continue;
    }

    const expected = precompressPayload(raw, ext);
    assert.equal(hasBr, expected.br !== null, `.br presence mismatch for ${filePath}`);
    assert.equal(hasGz, expected.gz !== null, `.gz presence mismatch for ${filePath}`);
  }
});

test('property: pre-compression law preserves strict size gain, threshold, and lossless round-trip across random payloads', () => {
  const rand = createMulberry32(0x5a68656e);
  const exts = ['.js', '.css', '.html', '.svg', '.json', '.webmanifest', '.wasm', '.png'];

  for (let i = 0; i < 60; i++) {
    const ext = exts[i % exts.length];
    const isSmall = i % 5 === 0;
    const isRandomEntropy = !isSmall && i % 3 === 0;
    const len = isSmall
      ? Math.floor(rand() * MIN_COMPRESS_BYTES)
      : MIN_COMPRESS_BYTES + Math.floor(rand() * 8192);

    const buf = Buffer.allocUnsafe(len);
    if (isRandomEntropy) {
      for (let j = 0; j < len; j++) {
        buf[j] = Math.floor(rand() * 256);
      }
    } else {
      const alphabet = 'const fn=(x)=>x+1; /* ZhenFlow cinema chunk */ 0123456789\n';
      for (let j = 0; j < len; j++) {
        buf[j] = alphabet.charCodeAt((j + i) % alphabet.length);
      }
    }

    const { br, gz } = precompressPayload(buf, ext);
    if (!COMPRESSIBLE_EXTS.has(ext) || len < MIN_COMPRESS_BYTES) {
      assert.equal(br, null);
      assert.equal(gz, null);
      continue;
    }

    if (br !== null) {
      assert.ok(br.byteLength < buf.byteLength);
      assert.equal(Buffer.compare(zlib.brotliDecompressSync(br), buf), 0);
    }
    if (gz !== null) {
      assert.ok(gz.byteLength < buf.byteLength);
      assert.equal(Buffer.compare(zlib.gunzipSync(gz), buf), 0);
    }
    if (!isRandomEntropy) {
      assert.ok(br !== null && gz !== null, `compressible ${ext} payload (${len} B) must emit both sidecars`);
    }
  }
});
