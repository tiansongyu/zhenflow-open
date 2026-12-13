// ZhenFlow Lightweight PWA Service Worker
// Safety invariants:
// 1. NEVER intercept auth/data /api/*, /downloads/*, cross-origin, non-GET, or Range media requests.
// 2. Always Network-First for HTML navigations so deployments take effect immediately.
// 3. Cache-First ONLY for immutable Vite /assets/* bundles and static /api/v1/media/img/*.webp posters
//    (bounded LRU cap of 320 posters ≈ 4-6 MB so PWA opens instantly with zero storage bloat).

const CACHE_NAME = 'zhenflow-pwa-v2';
const IMAGE_CACHE_NAME = 'zhenflow-img-v1';
const MAX_CACHED_IMAGES = 320;
const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>ZhenFlow · 当前离线</title>
  <style>
    body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#08090C;color:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;padding:24px;box-sizing:border-box}
    .card{max-width:360px;width:100%;text-align:center;background:#12151E;border:1px solid rgba(255,255,255,.12);border-radius:24px;padding:32px 24px;box-shadow:0 24px 60px rgba(0,0,0,.5)}
    h1{margin:0 0 10px;font-size:20px}
    p{margin:0 0 22px;font-size:13px;line-height:1.6;color:#94A3B8}
    button{background:#6E8EFB;color:#fff;border:0;border-radius:999px;padding:10px 24px;font-size:14px;font-weight:700;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>当前网络已断开</h1>
    <p>ZhenFlow 需要网络连接加载影视内容，请恢复网络后点击重试。</p>
    <button onclick="location.reload()">重新连接</button>
  </div>
</body>
</html>`;

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_CACHED_IMAGES) return;
    const excess = keys.length - MAX_CACHED_IMAGES;
    await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
  } catch {
    // Ignore storage trimming failures
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(['/icon-192.png', '/apple-touch-icon.png', '/manifest.webmanifest']).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== IMAGE_CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/downloads/')) return;

  // Bounded Cache-First for immutable static-extension poster thumbnails (`/api/v1/media/img/*.webp`)
  if (url.pathname.startsWith('/api/v1/media/img/')) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          cache
            .put(request, response.clone())
            .then(() => trimImageCache(cache))
            .catch(() => {});
        }
        return response;
      }),
    );
    return;
  }

  // Never intercept any other /api/* requests (auth, playback streams, search, progress)
  if (url.pathname.startsWith('/api/')) return;

  // Navigation requests: Network-First, offline fallback only when truly offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }),
      ),
    );
    return;
  }

  // Immutable Vite hashed bundles: Cache-First
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      }),
    );
  }
});
