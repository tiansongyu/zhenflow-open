import {
  Airplay, ArrowLeft, FastForward, Loader2, MoreHorizontal, Pause, Play,
  RotateCcw, RotateCw, SkipForward, Sun, Volume2, VolumeX, X,
} from 'lucide-react';
import { formatDurationMs } from '../../lib/format';
import type { LoadingStage, PlaybackHealthState } from '../../lib/playbackHealth';
import type { PlayableItemDto } from '../../types/api';
import {
  SUB_BG_CLASS, SUB_COLOR_CLASS, SUB_POS_CLASS, SUB_SIZE_CLASS,
  type OpenPopover, type SubBg, type SubColor, type SubFontSize, type SubPos,
} from './types';

interface WatchOverlaysProps {
  anyFullscreen: boolean;
  overlayControlsShown: boolean;
  watchDocTitle: string;
  canAirPlay: boolean;
  buffering: boolean;
  openPopover: OpenPopover;
  playing: boolean;
  healthState: PlaybackHealthState;
  loadingStage: LoadingStage;
  stagedLoading: { title: string; hint: string };
  toastMsg: string | null;
  autoplayMutedFallback: boolean;
  muted: boolean;
  gestureVerticalHud: { kind: 'brightness' | 'volume'; pct: number } | null;
  longPressSpeedActive: boolean;
  doubleTapFeedback: { side: 'left' | 'right'; sec: number; nonce: number } | null;
  gestureSeekPreview: { targetSec: number; deltaSec: number } | null;
  durationSec: number;
  activeSubtitleLines: string[];
  subFontSize: SubFontSize;
  subColor: SubColor;
  subBg: SubBg;
  subPos: SubPos;
  showNextEpisodePill: boolean;
  autoNextCountdown: number | null;
  effectiveNextItemId: string | null;
  nextEpisode: PlayableItemDto | null;
  onRestoreSound: () => void;
  onToggleFullscreen: () => void;
  onBackNav: () => void;
  onToggleAirPlay: () => void;
  onOpenSettings: () => void;
  onSeekBy: (deltaSec: number) => void;
  onTogglePlay: () => void;
  onNavigateEpisode: (itemId: string) => void;
  onDismissNextPill: () => void;
  onCancelAutoNext: () => void;
}

export function WatchOverlays({
  anyFullscreen,
  overlayControlsShown,
  watchDocTitle,
  canAirPlay,
  buffering,
  openPopover,
  playing,
  healthState,
  loadingStage,
  stagedLoading,
  toastMsg,
  autoplayMutedFallback,
  muted,
  gestureVerticalHud,
  longPressSpeedActive,
  doubleTapFeedback,
  gestureSeekPreview,
  durationSec,
  activeSubtitleLines,
  subFontSize,
  subColor,
  subBg,
  subPos,
  showNextEpisodePill,
  autoNextCountdown,
  effectiveNextItemId,
  nextEpisode,
  onRestoreSound,
  onToggleFullscreen,
  onBackNav,
  onToggleAirPlay,
  onOpenSettings,
  onSeekBy,
  onTogglePlay,
  onNavigateEpisode,
  onDismissNextPill,
  onCancelAutoNext,
}: WatchOverlaysProps) {
  return (
    <>
      {autoplayMutedFallback && muted && (
        <button
          type="button"
          onClick={onRestoreSound}
          className="absolute left-1/2 top-3 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/70 px-3.5 py-1.5 text-[11px] font-medium text-white shadow-xl ring-1 ring-white/20 backdrop-blur-xl transition active:scale-95"
        >
          <VolumeX className="h-3.5 w-3.5 text-amber-300" />
          轻触恢复声音
        </button>
      )}

      {gestureVerticalHud && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-2xl border border-white/15 bg-black/82 px-5 py-3 text-white shadow-2xl backdrop-blur-md">
          {gestureVerticalHud.kind === 'brightness' ? (
            <Sun className="h-5 w-5 text-amber-300" />
          ) : (
            <Volume2 className="h-5 w-5 text-[#6E8EFB]" />
          )}
          <div className="text-xs font-bold">
            {gestureVerticalHud.kind === 'brightness' ? '亮度' : '音量'}{' '}
            <span className="tabular-nums text-sm font-black">{gestureVerticalHud.pct}%</span>
          </div>
        </div>
      )}

      {longPressSpeedActive && (
        <div className="pointer-events-none absolute left-1/2 top-5 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-amber-400/50 bg-black/80 px-4 py-1.5 text-xs font-extrabold text-amber-200 shadow-2xl backdrop-blur-md">
          <FastForward className="h-3.5 w-3.5 animate-pulse text-amber-300" />
          2.0x 倍速播放中 »»
        </div>
      )}

      {doubleTapFeedback && (
        <div
          key={doubleTapFeedback.nonce}
          className={`pointer-events-none absolute inset-y-0 z-25 flex w-[38%] items-center justify-center bg-white/10 backdrop-blur-[1px] ${
            doubleTapFeedback.side === 'left' ? 'left-0 rounded-r-full' : 'right-0 rounded-l-full'
          }`}
        >
          <div className="flex flex-col items-center gap-1 rounded-2xl bg-black/75 px-4 py-2.5 text-white shadow-xl">
            {doubleTapFeedback.side === 'left' ? (
              <RotateCcw className="h-6 w-6 text-amber-300" />
            ) : (
              <RotateCw className="h-6 w-6 text-amber-300" />
            )}
            <span className="tabular-nums text-xs font-extrabold">
              {doubleTapFeedback.side === 'left' ? `-${doubleTapFeedback.sec}s` : `+${doubleTapFeedback.sec}s`}
            </span>
          </div>
        </div>
      )}

      {gestureSeekPreview && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-white/15 bg-black/82 px-5 py-3 text-center shadow-2xl backdrop-blur-md">
          <div className="tabular-nums text-lg font-black text-white">
            {formatDurationMs(gestureSeekPreview.targetSec * 1000)}
            <span className="text-xs font-semibold text-slate-400">
              {' '}/ {formatDurationMs(durationSec * 1000)}
            </span>
          </div>
          <div className={`tabular-nums mt-0.5 text-xs font-bold ${gestureSeekPreview.deltaSec >= 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
            {gestureSeekPreview.deltaSec >= 0 ? '+' : '-'}{formatDurationMs(Math.abs(gestureSeekPreview.deltaSec) * 1000)}
          </div>
        </div>
      )}

      {/* Top Overlay Bar: Fullscreen Header vs Mobile Inline Whisper Controls */}
      {anyFullscreen ? (
        <div
          className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 pb-6 pt-[max(0.75rem,env(safe-area-inset-top))] transition-opacity duration-200 ${
            overlayControlsShown ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-xl ring-1 ring-white/15 active:scale-95"
          >
            <ArrowLeft className="h-4 w-4" /> 退出全屏
          </button>
          <p className="min-w-0 flex-1 truncate text-right text-xs font-medium text-white/85">{watchDocTitle}</p>
          {canAirPlay && (
            <button
              type="button"
              onClick={onToggleAirPlay}
              aria-label="AirPlay 投屏"
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-xl ring-1 ring-white/15 active:scale-95"
            >
              <Airplay className="h-4 w-4" />
            </button>
          )}
        </div>
      ) : (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/70 via-black/25 to-transparent px-3 pb-7 pt-2.5 transition-opacity duration-200 sm:hidden ${
            overlayControlsShown ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <button
            type="button"
            onClick={onBackNav}
            aria-label="返回"
            className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${
              overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            <ArrowLeft className="h-[18px] w-[18px]" />
          </button>
          <div className="flex items-center gap-2">
            {canAirPlay && (
              <button
                type="button"
                onClick={onToggleAirPlay}
                aria-label="AirPlay 投屏"
                className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${
                  overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
              >
                <Airplay className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="画面与音轨设置"
              className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${
                overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              <MoreHorizontal className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      )}

      {/* Mobile Center Touch Transport Controls */}
      {!buffering && !openPopover && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 ${
            anyFullscreen ? 'bottom-16' : 'bottom-12'
          } z-15 flex items-center justify-center gap-9 transition-opacity duration-200 sm:hidden ${
            overlayControlsShown ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <button
            type="button"
            onClick={() => onSeekBy(-10)}
            aria-label="快退 10 秒"
            className={`flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white/95 backdrop-blur-xl transition active:scale-90 ${
              overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            <RotateCcw className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? '暂停' : '播放'}
            className={`flex h-[52px] w-[52px] items-center justify-center rounded-full bg-black/55 text-white shadow-2xl ring-1 ring-white/20 backdrop-blur-2xl transition active:scale-90 ${
              overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            {playing ? <Pause className="h-5 w-5 fill-white" /> : <Play className="ml-0.5 h-5 w-5 fill-white" />}
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(10)}
            aria-label="快进 10 秒"
            className={`flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white/95 backdrop-blur-xl transition active:scale-90 ${
              overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            <RotateCw className="h-[18px] w-[18px]" />
          </button>
        </div>
      )}

      {buffering && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <div className="rounded-full bg-black/65 p-3 shadow-xl backdrop-blur-md">
            <Loader2 className="h-8 w-8 animate-spin text-amber-300" />
          </div>
          <div className="rounded-full bg-black/65 px-3.5 py-1 text-[11px] font-semibold text-slate-200 backdrop-blur-md">
            {healthState === 'recovering'
              ? '正在自动切换兼容流并恢复进度…'
              : healthState === 'draining'
                ? '网络短暂波动，正在平滑缓冲…'
                : stagedLoading.title}
          </div>
          {loadingStage === 'slow_buffering' && (
            <p className="max-w-xs rounded-lg bg-black/65 px-3 py-1 text-[10px] text-amber-200 backdrop-blur-md">
              {stagedLoading.hint}
            </p>
          )}
        </div>
      )}

      {toastMsg && (
        <div className="pointer-events-none absolute left-1/2 top-5 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-black/80 px-4 py-1.5 text-xs font-bold text-white shadow-xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}

      {activeSubtitleLines.length > 0 && (
        <div
          className={`pointer-events-none absolute inset-x-4 z-15 flex flex-col items-center gap-1 text-center transition-all ${
            overlayControlsShown && subPos === 'low' ? 'bottom-14 sm:bottom-20' : SUB_POS_CLASS[subPos]
          }`}
        >
          {activeSubtitleLines.map((line, idx) => (
            <div
              key={idx}
              className={`max-w-[90%] whitespace-pre-line rounded-lg px-3.5 py-1 font-bold leading-snug tracking-wide ${SUB_SIZE_CLASS[subFontSize]} ${SUB_COLOR_CLASS[subColor]} ${SUB_BG_CLASS[subBg]}`}
              style={{ textShadow: '0 2px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)' }}
            >
              {line}
            </div>
          ))}
        </div>
      )}

      {/* 20s Pre-EOF Floating Next Episode Capsule */}
      {showNextEpisodePill && effectiveNextItemId && (
        <div className="zf-glass-strong absolute bottom-20 right-4 z-30 flex items-center gap-2.5 rounded-2xl border border-amber-400/45 px-3.5 py-2.5 shadow-2xl">
          <div className="text-xs">
            <div className="font-extrabold text-white">即将结束 · 下一集已就绪</div>
            {nextEpisode && (
              <div className="mt-0.5 max-w-[180px] truncate text-[11px] text-slate-300">
                第 {nextEpisode.episode_number} 集{nextEpisode.title ? ` · ${nextEpisode.title}` : ''}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigateEpisode(effectiveNextItemId)}
            className="inline-flex items-center gap-1 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-[#08090C] hover:bg-amber-300"
          >
            <SkipForward className="h-3.5 w-3.5" />
            立即下一集
          </button>
          <button
            type="button"
            onClick={onDismissNextPill}
            aria-label="关闭下一集提示"
            className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Post-EOF Auto-Next Countdown Capsule */}
      {autoNextCountdown !== null && effectiveNextItemId && (
        <div className="zf-glass-strong absolute bottom-20 right-4 z-30 flex items-center gap-3 rounded-2xl border border-amber-400/40 px-4 py-3 shadow-2xl">
          <div className="text-xs">
            <div className="font-extrabold text-amber-200">
              <span className="tabular-nums">{autoNextCountdown}</span> 秒后自动播放下一集
            </div>
            {nextEpisode && (
              <div className="mt-0.5 text-[11px] text-slate-300">
                第 {nextEpisode.episode_number} 集{nextEpisode.title ? ` · ${nextEpisode.title}` : ''}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigateEpisode(effectiveNextItemId)}
            className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-[#08090C] hover:bg-amber-300"
          >
            立即播放
          </button>
          <button
            type="button"
            onClick={onCancelAutoNext}
            className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/20"
          >
            取消
          </button>
        </div>
      )}
    </>
  );
}
