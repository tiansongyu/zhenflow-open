import type { ContentCategory, MediaKind, WatchlistStatus } from '../types/api';

export function formatDurationMs(ms?: number | null): string {
  if (!ms || ms <= 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatEpisodeTag(kind: MediaKind | string, season: number, episode: number): string {
  if (kind === 'movie' || (season === 0 && episode === 0)) {
    return '正片';
  }
  if (season === 0) {
    return `特别篇 E${String(episode).padStart(2, '0')}`;
  }
  return `S${String(season).padStart(2, '0')}·E${String(episode).padStart(2, '0')}`;
}

export function getCategoryLabel(kind: MediaKind | string, category: ContentCategory | string): string {
  if (kind === 'movie' && category === 'anime') return '动画电影';
  if (kind === 'movie' && category === 'documentary') return '纪录电影';
  switch (category) {
    case 'movie':
      return '电影';
    case 'series':
      return '剧集';
    case 'anime':
      return '动漫';
    case 'documentary':
      return '纪录片';
    case 'variety':
      return '综艺';
    default:
      return kind === 'movie' ? '电影' : '剧集';
  }
}

export function getWatchlistLabel(status?: WatchlistStatus | null): string {
  switch (status) {
    case 'want_to_watch':
      return '想看';
    case 'watching':
      return '在追';
    case 'watched':
      return '看过';
    default:
      return '收藏';
  }
}

export function formatDateTime(isoString?: string | null): string {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function formatRelativeTime(isoString?: string | null): string {
  if (!isoString) return '';
  const ts = new Date(isoString).getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-sky-400',
  'from-emerald-500 to-teal-400',
  'from-rose-500 to-amber-400',
  'from-violet-500 to-fuchsia-400',
  'from-blue-600 to-cyan-400',
];

export function getAvatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

export function getBestRating(item: {
  douban_rating?: number | null;
  imdb_rating?: number | null;
  vote_average?: number | null;
}): { label: string; score: string } | null {
  if (item.douban_rating && item.douban_rating > 0) {
    return { label: '豆瓣', score: item.douban_rating.toFixed(1) };
  }
  if (item.imdb_rating && item.imdb_rating > 0) {
    return { label: 'IMDb', score: item.imdb_rating.toFixed(1) };
  }
  if (item.vote_average && item.vote_average > 0) {
    return { label: 'TMDB', score: item.vote_average.toFixed(1) };
  }
  return null;
}

/** Retry the same title's poster once if its still is unavailable. */
export function fallbackToPoster(image: HTMLImageElement, poster?: string | null) {
  if (poster && image.getAttribute('src') !== poster) image.src = poster;
}

function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Converts ZhenFlow's allowlisted `/api/v1/media/image-proxy?url=...` into a static-extension
 * `/api/v1/media/img/{w}/{base64url}.webp` URL with zero query string so Cloudflare Free Plan
 * edge-caches posters automatically (`cf-cache-status: HIT`) and the PWA Service Worker can
 * cache them locally for instant repeat loads. Leaves non-proxy URLs untouched and stays idempotent.
 */
export function optimizeImageUrl(url?: string | null, width = 360): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/v1/media/img/')) return trimmed;
  if (!trimmed.startsWith('/api/v1/media/image-proxy?')) return trimmed;
  if (/[?&]fmt=/.test(trimmed) || /[?&]w=/.test(trimmed)) return trimmed;
  const clampedW = Math.max(64, Math.min(1920, Math.round(width)));
  const qs = trimmed.slice('/api/v1/media/image-proxy?'.length);
  const rawTarget = new URLSearchParams(qs).get('url')?.trim();
  if (rawTarget && rawTarget.startsWith('https://')) {
    try {
      return `/api/v1/media/img/${clampedW}/${encodeBase64Url(rawTarget)}.webp`;
    } catch {
      // Fall back to query-based WebP proxy if encoding fails
    }
  }
  return `${trimmed}&w=${clampedW}&fmt=webp`;
}

/**
 * Builds an ordered, deduplicated fallback candidate list for poster/backdrop artwork
 * (optimized WebP proxy -> raw original -> secondary art), so cards never render broken icons.
 */
export function buildImageCandidates(
  primary?: string | null,
  secondary?: string | null,
  width = 360,
): string[] {
  const out: string[] = [];
  const push = (u?: string | null) => {
    if (!u) return;
    const t = u.trim();
    if (t && !out.includes(t)) out.push(t);
  };
  push(optimizeImageUrl(primary, width));
  push(primary);
  push(optimizeImageUrl(secondary, width));
  push(secondary);
  return out;
}
