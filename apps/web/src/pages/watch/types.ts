import type { CSSProperties } from 'react';
import { formatEpisodeTag } from '../../lib/format';
import type { SubtitleCue } from '../../lib/subtitles';
import type { MediaDetail, PlayableItemDto } from '../../types/api';

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export const ASPECT_OPTIONS = [
  ['contain', '默认'],
  ['cover', '铺满'],
  ['fill', '拉伸'],
  ['16:9', '16:9'],
  ['4:3', '4:3'],
  ['21:9', '21:9'],
] as const;

export type AspectMode = (typeof ASPECT_OPTIONS)[number][0];
export type SubFontSize = 'sm' | 'md' | 'lg' | 'xl';
export type SubColor = 'white' | 'amber' | 'cyan';
export type SubBg = 'none' | 'semi' | 'solid';
export type SubPos = 'low' | 'mid' | 'high';
export type OpenPopover = null | 'speed' | 'quality' | 'subtitle' | 'settings' | 'source' | 'episodes';

export interface HlsLevelOption {
  index: number;
  height: number;
  width: number;
  bitrate: number;
  label: string;
}

export interface HlsTrackOption {
  index: number;
  name: string;
  lang: string;
}

export interface ManagedSubtitleTrack {
  id: string;
  label: string;
  language: string;
  origin: 'quark' | 'online' | 'local' | 'hls';
  url?: string;
  hlsTrackIndex?: number;
  cues?: SubtitleCue[];
}

export type WebkitVideoElement = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
  webkitShowPlaybackTargetPicker?: () => void;
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

export const SUB_SIZE_CLASS: Record<SubFontSize, string> = {
  sm: 'text-sm sm:text-base',
  md: 'text-base sm:text-xl',
  lg: 'text-xl sm:text-2xl',
  xl: 'text-2xl sm:text-4xl',
};

export const SUB_COLOR_CLASS: Record<SubColor, string> = {
  white: 'text-white',
  amber: 'text-amber-200',
  cyan: 'text-cyan-200',
};

export const SUB_BG_CLASS: Record<SubBg, string> = {
  none: 'bg-transparent',
  semi: 'bg-black/65 backdrop-blur-sm',
  solid: 'bg-black/90',
};

export const SUB_POS_CLASS: Record<SubPos, string> = {
  low: 'bottom-4 sm:bottom-16',
  mid: 'bottom-10 sm:bottom-24',
  high: 'bottom-16 sm:bottom-36',
};

export function readAutoNextPref(): boolean {
  try {
    return localStorage.getItem('zf_auto_next') !== '0';
  } catch {
    return true;
  }
}

export function formatShortQualityLabel(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '画质';
  const upper = s.toUpperCase();
  if (upper.includes('4K') || upper.includes('2160')) return '4K';
  if (upper.includes('2K') || upper.includes('1440')) return '2K';
  if (upper.includes('1080')) return '1080P';
  if (upper.includes('720')) return '720P';
  if (upper.includes('480')) return '480P';
  if (s.includes('原画')) return '原画';
  if (s.includes('超清')) return '超清';
  if (s.includes('高清')) return '高清';
  if (s.includes('标清')) return '标清';
  if (s.includes('自动')) return '自动';
  return s.length > 6 ? s.slice(0, 6) : s;
}

export function mapHlsTracks(
  tracks: Array<{ name?: string; lang?: string }>,
  prefix: string,
): HlsTrackOption[] {
  return tracks.map((t, i) => ({
    index: i,
    name: t.name || `${prefix} ${i + 1}`,
    lang: t.lang || '',
  }));
}

export function buildVideoStyle(aspectMode: AspectMode, brightness: number): CSSProperties {
  const filter = brightness !== 1 ? `brightness(${brightness})` : undefined;
  if (aspectMode === 'cover' || aspectMode === 'fill' || aspectMode === 'contain') {
    return { objectFit: aspectMode, filter };
  }
  return {
    objectFit: 'fill',
    aspectRatio: aspectMode.replace(':', ' / '),
    maxHeight: '100%',
    maxWidth: '100%',
    filter,
  };
}

export function formatEpisodeDisplayLabel(
  mediaDetail: MediaDetail | null,
  currentItem: PlayableItemDto | null,
  isEpisodic: boolean,
): string | null {
  if (!mediaDetail || !currentItem || (!isEpisodic && currentItem.kind === 'feature')) {
    return null;
  }
  const tag = formatEpisodeTag(mediaDetail.kind, currentItem.season_number, currentItem.episode_number);
  const hasDistinctTitle = Boolean(
    currentItem.title && !/^第?\s*\d+\s*集$/.test(currentItem.title.trim()),
  );
  return hasDistinctTitle ? `${tag} · ${currentItem.title}` : tag;
}
