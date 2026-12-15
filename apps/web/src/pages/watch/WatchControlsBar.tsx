import {
  Airplay, FastForward, Gauge, ListVideo, Maximize, Minimize, Monitor, Pause,
  PictureInPicture2, Play, RotateCcw, RotateCw, Settings2, SkipForward,
  SlidersHorizontal, Subtitles, Volume2, VolumeX,
} from 'lucide-react';
import { formatDurationMs } from '../../lib/format';
import { computeHoverTimeSec } from '../../lib/playerPrefs';
import type { OpenPopover } from './types';

interface WatchControlsBarProps {
  anyFullscreen: boolean;
  overlayControlsShown: boolean;
  playing: boolean;
  muted: boolean;
  volume: number;
  displayTimeSec: number;
  durationSec: number;
  bufferedPct: number;
  playedPct: number;
  scrubberHover: { pct: number; sec: number } | null;
  isEpisodic: boolean;
  skipIntroSec: number;
  effectiveNextItemId: string | null;
  openPopover: OpenPopover;
  activeSubId: string | null;
  shortQualityBadge: string;
  playbackRate: number;
  canAirPlay: boolean;
  canPiP: boolean;
  webFullscreen: boolean;
  onSetScrubberHover: (hover: { pct: number; sec: number } | null) => void;
  onScrubberStart: () => void;
  onScrubberChange: (targetSec: number) => void;
  onScrubberCommit: () => void;
  onScrubberBlur: () => void;
  onTogglePlay: () => void;
  onSeekBy: (deltaSec: number) => void;
  onToggleMute: () => void;
  onApplyVolume: (vol: number) => void;
  onTogglePopover: (p: OpenPopover) => void;
  onNavigateNext: () => void;
  onToggleAirPlay: () => void;
  onTogglePiP: () => void;
  onToggleWebFullscreen: () => void;
  onToggleFullscreen: () => void;
}

export function WatchControlsBar({
  anyFullscreen,
  overlayControlsShown,
  playing,
  muted,
  volume,
  displayTimeSec,
  durationSec,
  bufferedPct,
  playedPct,
  scrubberHover,
  isEpisodic,
  skipIntroSec,
  effectiveNextItemId,
  openPopover,
  activeSubId,
  shortQualityBadge,
  playbackRate,
  canAirPlay,
  canPiP,
  webFullscreen,
  onSetScrubberHover,
  onScrubberStart,
  onScrubberChange,
  onScrubberCommit,
  onScrubberBlur,
  onTogglePlay,
  onSeekBy,
  onToggleMute,
  onApplyVolume,
  onTogglePopover,
  onNavigateNext,
  onToggleAirPlay,
  onTogglePiP,
  onToggleWebFullscreen,
  onToggleFullscreen,
}: WatchControlsBarProps) {
  return (
    <div
      className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent transition-opacity duration-200 ${
        anyFullscreen
          ? 'px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-10 sm:px-6'
          : 'px-3 pb-1.5 pt-8 sm:px-5 sm:pb-3.5 sm:pt-12'
      } ${overlayControlsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
    >
      {/* Mobile Inline Minimalist Row: Time + Fullscreen above Hairline Scrubber */}
      {!anyFullscreen && (
        <div className="mb-0.5 flex items-center justify-between sm:hidden">
          <div className="flex items-center gap-2">
            <span className="tabular-nums text-[11px] font-medium tracking-tight text-white/95">
              {formatDurationMs(displayTimeSec * 1000)}
              <span className="text-white/45"> / {formatDurationMs(durationSec * 1000)}</span>
            </span>
            {isEpisodic && (
              <button
                type="button"
                onClick={() => onSeekBy(skipIntroSec)}
                className="rounded-full bg-white/14 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-md active:scale-95"
              >
                +{skipIntroSec}s
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label="全屏"
            className="flex h-8 w-8 items-center justify-center rounded-full text-white/95 active:scale-90 active:bg-white/15"
          >
            <Maximize className="h-[17px] w-[17px]" />
          </button>
        </div>
      )}

      {/* Precision Hairline Scrubber */}
      <div
        className={`relative flex items-center ${anyFullscreen ? 'mb-2' : 'sm:mb-2.5'}`}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse' || durationSec <= 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const sec = computeHoverTimeSec(ratio, durationSec);
          if (sec !== null) onSetScrubberHover({ pct: ratio * 100, sec });
        }}
        onPointerLeave={() => onSetScrubberHover(null)}
      >
        {scrubberHover && (
          <div
            className="pointer-events-none absolute -top-8 z-20 -translate-x-1/2 rounded-lg border border-white/15 bg-black/90 px-2 py-0.5 tabular-nums text-[11px] font-semibold text-white shadow-lg"
            style={{ left: `${Math.max(4, Math.min(96, scrubberHover.pct))}%` }}
          >
            {formatDurationMs(scrubberHover.sec * 1000)}
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 h-[3px] overflow-hidden rounded-full bg-white/22 sm:h-1">
          <div className="h-full bg-white/35 transition-all" style={{ width: `${bufferedPct}%` }} />
          <div className="absolute inset-y-0 left-0 rounded-full bg-white" style={{ width: `${playedPct}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={durationSec || 100}
          step={0.5}
          value={displayTimeSec}
          aria-label="播放进度"
          onPointerDown={onScrubberStart}
          onTouchStart={onScrubberStart}
          onPointerUp={onScrubberCommit}
          onPointerCancel={onScrubberCommit}
          onTouchEnd={onScrubberCommit}
          onBlur={onScrubberBlur}
          onChange={(e) => {
            const t = Number(e.target.value);
            if (Number.isFinite(t)) onScrubberChange(t);
          }}
          className="zf-scrubber-input relative z-10 w-full cursor-pointer"
        />
      </div>

      {/* Desktop & Fullscreen Pro Cinema Bar */}
      <div className={`${anyFullscreen ? 'flex' : 'hidden sm:flex'} items-center justify-between gap-2`}>
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? '暂停' : '播放'}
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-white text-[#0A0B0E] transition hover:bg-white/90 sm:h-9 sm:w-9"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5 fill-[#0A0B0E] sm:h-4 sm:w-4" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-[#0A0B0E] sm:h-4 sm:w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(-10)}
            className="hidden rounded-lg p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex"
            title="快退 10 秒"
            aria-label="快退 10 秒"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(10)}
            className="hidden rounded-lg p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex"
            title="快进 10 秒"
            aria-label="快进 10 秒"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          {isEpisodic && (
            <button
              type="button"
              onClick={() => onSeekBy(skipIntroSec)}
              title={`跳过片头 (+${skipIntroSec} 秒)`}
              className="inline-flex items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-[11px] font-medium text-white/90 transition hover:bg-white/20"
            >
              <FastForward className="h-3 w-3" />
              <span className="hidden sm:inline">跳片头</span>
              <span className="sm:hidden">+{skipIntroSec}s</span>
            </button>
          )}
          <div className="hidden items-center gap-1.5 sm:flex">
            <button
              type="button"
              onClick={onToggleMute}
              className="rounded-lg p-1.5 text-white/85 hover:bg-white/12"
              aria-label={muted ? '取消静音' : '静音'}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              aria-label="音量"
              onChange={(e) => onApplyVolume(Number(e.target.value))}
              className="w-18 cursor-pointer accent-white"
            />
          </div>
          <span className="tabular-nums whitespace-nowrap text-[11px] font-medium text-white/90 sm:text-xs">
            {formatDurationMs(displayTimeSec * 1000)}
            <span className="text-white/45"> / {formatDurationMs(durationSec * 1000)}</span>
          </span>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1 sm:gap-1.5">
          {isEpisodic && (
            <button
              type="button"
              onClick={() => onTogglePopover('episodes')}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${
                openPopover === 'episodes'
                  ? 'bg-white text-[#0A0B0E]'
                  : 'bg-white/12 text-white/95 hover:bg-white/20'
              }`}
              title="选集 (E)"
            >
              <ListVideo className="h-3.5 w-3.5" />
              <span>选集</span>
            </button>
          )}
          {effectiveNextItemId && (
            <button
              type="button"
              onClick={onNavigateNext}
              className="hidden items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-xs font-medium text-white/95 transition hover:bg-white/20 md:inline-flex"
              title="下一集 (N)"
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onTogglePopover('subtitle')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${
              openPopover === 'subtitle' || activeSubId
                ? 'bg-white text-[#0A0B0E]'
                : 'bg-white/12 text-white/95 hover:bg-white/20'
            }`}
          >
            <Subtitles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">字幕</span>
          </button>
          <button
            type="button"
            onClick={() => onTogglePopover('quality')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${
              openPopover === 'quality'
                ? 'bg-white text-[#0A0B0E]'
                : 'bg-white/12 text-white/95 hover:bg-white/20'
            }`}
          >
            <SlidersHorizontal className="hidden h-3.5 w-3.5 sm:inline" />
            <span>{shortQualityBadge}</span>
          </button>
          <button
            type="button"
            onClick={() => onTogglePopover('speed')}
            className={`tabular-nums inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${
              openPopover === 'speed' || playbackRate !== 1
                ? 'bg-white text-[#0A0B0E]'
                : 'bg-white/12 text-white/95 hover:bg-white/20'
            }`}
          >
            <Gauge className="hidden h-3.5 w-3.5 sm:inline" />
            <span>{playbackRate}x</span>
          </button>
          <button
            type="button"
            onClick={() => onTogglePopover('settings')}
            title="画面比例与音轨设置"
            aria-label="更多设置"
            className={`rounded-full p-1.5 transition ${
              openPopover === 'settings' ? 'bg-white/25 text-white' : 'text-white/85 hover:bg-white/12'
            }`}
          >
            <Settings2 className="h-4 w-4" />
          </button>
          {canAirPlay && (
            <button
              type="button"
              onClick={onToggleAirPlay}
              className="hidden rounded-full p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex"
              title="AirPlay 隔空播放"
              aria-label="AirPlay 投屏"
            >
              <Airplay className="h-4 w-4" />
            </button>
          )}
          {canPiP && (
            <button
              type="button"
              onClick={onTogglePiP}
              className="hidden rounded-full p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex"
              title="画中画"
              aria-label="画中画"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleWebFullscreen}
            title="网页全屏"
            aria-label="网页全屏"
            className={`hidden rounded-full p-1.5 sm:inline-flex ${
              webFullscreen ? 'bg-white/25 text-white' : 'text-white/85 hover:bg-white/12'
            }`}
          >
            <Monitor className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="rounded-full p-1.5 text-white/90 hover:bg-white/12"
            title="全屏 (F)"
            aria-label="全屏"
          >
            {anyFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
