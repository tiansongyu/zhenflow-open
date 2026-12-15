import type { ReactNode } from 'react';
import { Check, Flag, Loader2, Upload } from 'lucide-react';
import { EpisodeSelector } from '../../components/EpisodeSelector';
import type { EpisodeSortOrder } from '../../lib/episodes';
import type {
  MediaDetail, MediaItemsResponse, MediaSourceDto, PlayableItemDto, PlaybackPlan, StreamQualityVariant,
} from '../../types/api';
import {
  ASPECT_OPTIONS, PLAYBACK_RATES,
  type AspectMode, type HlsLevelOption, type HlsTrackOption, type ManagedSubtitleTrack,
  type OpenPopover, type SubBg, type SubColor, type SubFontSize, type SubPos,
} from './types';

function StyleRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="font-bold text-slate-300">{label}</span>
      <div className="flex gap-1">
        {options.map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => onChange(k)}
            className={`rounded-md px-2 py-1 font-bold ${
              value === k ? 'bg-[#6E8EFB] text-white' : 'bg-white/8 text-slate-300 hover:bg-white/15'
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>
    </div>
  );
}

interface SourceCardListProps {
  sources: MediaSourceDto[];
  sourcesLoading: boolean;
  activeSourceId?: string;
  reportingSourceId: string | null;
  compactNames?: boolean;
  onSelectSource: (src: MediaSourceDto) => void;
  onReportSource: (src: MediaSourceDto) => void;
}

/** Shared source switcher card list used by both the source popover and desktop side rail. */
export function SourceCardList({
  sources,
  sourcesLoading,
  activeSourceId,
  reportingSourceId,
  compactNames = false,
  onSelectSource,
  onReportSource,
}: SourceCardListProps) {
  if (sourcesLoading && sources.length === 0) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-2.5 text-xs font-bold text-amber-200"
      >
        <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin text-amber-300" />
        <span>正在搜索可用片源…</span>
      </div>
    );
  }

  if (sources.length === 0) {
    return <p className="py-4 text-center text-xs text-slate-400">暂无其他可选片源</p>;
  }

  return (
    <div className="space-y-2">
      {sources.map((src) => {
        const isQuark = src.source_tier === 'quark_premium';
        const isActive = src.id === activeSourceId;
        return (
          <div
            key={src.id}
            className={`w-full rounded-xl border p-2.5 text-left transition ${
              isActive
                ? 'border-emerald-400/75 bg-emerald-500/16'
                : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.09]'
            }`}
          >
            <button type="button" onClick={() => onSelectSource(src)} className="w-full text-left">
              <div className="flex items-center justify-between gap-1.5 text-[11px] font-bold">
                <span className={isQuark ? 'text-emerald-300' : 'text-slate-300'}>
                  {isQuark ? '⚡ 夸克本人网盘' : '🌐 高速直连'}
                  {!compactNames && src.edition_label ? ` · ${src.edition_label}` : ''}
                </span>
                {src.quality_label && (
                  <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-200">
                    {src.quality_label}
                  </span>
                )}
              </div>
              <div
                className={`mt-1 break-all text-[11px] text-slate-200 ${compactNames ? 'line-clamp-2' : ''}`}
              >
                {compactNames ? src.clean_name || src.raw_source_name : src.raw_source_name}
              </div>
            </button>
            <div className="mt-1.5 flex justify-end">
              <button
                type="button"
                disabled={reportingSourceId === src.id}
                onClick={() => onReportSource(src)}
                className="inline-flex items-center gap-1 rounded-md border border-rose-400/25 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Flag className="h-2.5 w-2.5" />
                {reportingSourceId === src.id ? '屏蔽中…' : '错源屏蔽'}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface WatchPopoversProps {
  openPopover: OpenPopover;
  anyFullscreen: boolean;
  playbackRate: number;
  videoDims: { w: number; h: number } | null;
  plan: PlaybackPlan | null;
  activeVariantId: string | null;
  hlsLevels: HlsLevelOption[];
  hlsCurrentLevel: number;
  allSources: MediaSourceDto[];
  sourcesLoading: boolean;
  activeSourceId?: string;
  reportingSourceId: string | null;
  managedSubtitles: ManagedSubtitleTrack[];
  activeSubId: string | null;
  onlineSubsLoading: boolean;
  subLoading: boolean;
  subOffsetSec: number;
  subFontSize: SubFontSize;
  subColor: SubColor;
  subBg: SubBg;
  subPos: SubPos;
  aspectMode: AspectMode;
  hlsAudioTracks: HlsTrackOption[];
  hlsAudioTrackIdx: number;
  mediaDetail: MediaDetail | null;
  mediaItems: MediaItemsResponse | null;
  isEpisodic: boolean;
  selectedSeasonNum: number | null;
  epOrder: EpisodeSortOrder;
  epSearchInput: string;
  itemsPageFetching: boolean;
  activeItemId: string | null;
  onClose: () => void;
  onApplyPlaybackRate: (rate: number) => void;
  onSwitchQuarkVariant: (variant: StreamQualityVariant) => void;
  onSwitchHlsLevel: (levelIdx: number) => void;
  onSwitchSource: (src: MediaSourceDto) => void;
  onReportSource: (src: MediaSourceDto) => void;
  onTriggerLocalSubUpload: () => void;
  onSelectSubtitleTrack: (trackId: string | null) => void;
  onAdjustSubOffset: (step: number) => void;
  onChangeSubFontSize: (v: SubFontSize) => void;
  onChangeSubColor: (v: SubColor) => void;
  onChangeSubBg: (v: SubBg) => void;
  onChangeSubPos: (v: SubPos) => void;
  onChangeAspectMode: (mode: AspectMode, label: string) => void;
  onSwitchAudioTrack: (idx: number) => void;
  onSelectSeason: (seasonNum: number) => void;
  onPageChange: (page: number) => void;
  onSortOrderChange: (order: EpisodeSortOrder) => void;
  onSearchQueryChange: (q: string) => void;
  onPlayEpisode: (ep: PlayableItemDto) => void;
}

export function WatchPopovers({
  openPopover,
  anyFullscreen,
  playbackRate,
  videoDims,
  plan,
  activeVariantId,
  hlsLevels,
  hlsCurrentLevel,
  allSources,
  sourcesLoading,
  activeSourceId,
  reportingSourceId,
  managedSubtitles,
  activeSubId,
  onlineSubsLoading,
  subLoading,
  subOffsetSec,
  subFontSize,
  subColor,
  subBg,
  subPos,
  aspectMode,
  hlsAudioTracks,
  hlsAudioTrackIdx,
  mediaDetail,
  mediaItems,
  isEpisodic,
  selectedSeasonNum,
  epOrder,
  epSearchInput,
  itemsPageFetching,
  activeItemId,
  onClose,
  onApplyPlaybackRate,
  onSwitchQuarkVariant,
  onSwitchHlsLevel,
  onSwitchSource,
  onReportSource,
  onTriggerLocalSubUpload,
  onSelectSubtitleTrack,
  onAdjustSubOffset,
  onChangeSubFontSize,
  onChangeSubColor,
  onChangeSubBg,
  onChangeSubPos,
  onChangeAspectMode,
  onSwitchAudioTrack,
  onSelectSeason,
  onPageChange,
  onSortOrderChange,
  onSearchQueryChange,
  onPlayEpisode,
}: WatchPopoversProps) {
  if (!openPopover) return null;

  const mobileSheetPos = anyFullscreen
    ? 'absolute bottom-16 right-3 max-h-[74%] max-w-[calc(100%-1.5rem)] rounded-2xl border border-white/15 bg-[#14161D]/95 p-3.5 shadow-2xl backdrop-blur-2xl sm:bottom-20 sm:right-4'
    : 'fixed inset-x-0 bottom-0 z-[110] max-h-[72dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-20 sm:right-4 sm:z-30 sm:max-h-[74%] sm:rounded-2xl sm:border sm:border-white/15 sm:p-3';

  const wrap = (sheet: ReactNode) => (
    <>
      {!anyFullscreen && (
        <div onClick={onClose} className="fixed inset-0 z-[105] bg-black/60 backdrop-blur-[2px] sm:hidden" />
      )}
      {sheet}
    </>
  );

  if (openPopover === 'speed') {
    return wrap(
      <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-44 sm:p-2.5`}>
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-2 flex items-center justify-between px-1 py-0.5 text-xs font-semibold text-[#F5F5F7]">
          <span>播放倍速</span>
          <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] sm:hidden">
            完成
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5 sm:gap-1">
          {PLAYBACK_RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              onClick={() => {
                onApplyPlaybackRate(rate);
                onClose();
              }}
              className={`tabular-nums rounded-xl py-2.5 text-xs font-semibold transition sm:py-2 ${
                playbackRate === rate
                  ? 'bg-[#F5F5F7] text-[#0A0B0E]'
                  : 'bg-white/[0.07] text-[#E5E5EA] hover:bg-white/[0.14]'
              }`}
            >
              {rate}x
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (openPopover === 'quality') {
    return wrap(
      <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-72 sm:p-3`}>
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F5F5F7]">画质与清晰度</span>
          <div className="flex items-center gap-2">
            {videoDims && (
              <span className="tabular-nums rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA]">
                {videoDims.w}×{videoDims.h}
              </span>
            )}
            <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] sm:hidden">
              完成
            </button>
          </div>
        </div>
        {plan?.quality_variants && plan.quality_variants.length > 0 && (
          <div className="mb-3 space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">本人夸克网盘多清晰度</div>
            {plan.quality_variants.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => onSwitchQuarkVariant(v)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${
                  v.id === activeVariantId
                    ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                    : 'bg-white/5 text-slate-200 hover:bg-white/12'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <span>{v.label}</span>
                  {v.direct_cdn && (
                    <span className="rounded bg-emerald-400/20 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                      CDN直连
                    </span>
                  )}
                </span>
                <span className="tabular-nums text-[10px] text-slate-400">
                  {v.bitrate_kbps
                    ? `${(v.bitrate_kbps / 1000).toFixed(1)} Mbps`
                    : v.is_original
                      ? '无损原画'
                      : v.protocol.toUpperCase()}
                </span>
              </button>
            ))}
          </div>
        )}
        {hlsLevels.length > 1 && (
          <div className="mb-3 space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300">HLS 自适应清晰度轨</div>
            {[
              { index: -1, label: '自动（推荐）' },
              ...hlsLevels.slice().sort((a, b) => b.height - a.height || b.bitrate - a.bitrate),
            ].map((lvl) => (
              <button
                key={lvl.index}
                type="button"
                onClick={() => onSwitchHlsLevel(lvl.index)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${
                  hlsCurrentLevel === lvl.index
                    ? 'bg-[#6E8EFB]/30 text-white ring-1 ring-[#6E8EFB]/60'
                    : 'bg-white/5 text-slate-200 hover:bg-white/12'
                }`}
              >
                <span>{lvl.label}</span>
                {hlsCurrentLevel === lvl.index && <Check className="h-3.5 w-3.5 text-[#6E8EFB]" />}
              </button>
            ))}
          </div>
        )}
        {allSources.length > 1 && (
          <div className="space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              无缝切换其他清晰度/片源（保持进度）
            </div>
            {allSources.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => onSwitchSource(src)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${
                  src.id === activeSourceId
                    ? 'bg-white/15 font-bold text-white'
                    : 'bg-white/5 text-slate-300 hover:bg-white/10'
                }`}
              >
                <span className="truncate">
                  {src.source_tier === 'quark_premium' ? '⚡ ' : ''}
                  {src.edition_label ? `[${src.edition_label}] ` : ''}
                  {src.clean_name || src.raw_source_name}
                </span>
                {src.quality_label && (
                  <span className="flex-shrink-0 rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                    {src.quality_label}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (openPopover === 'subtitle') {
    return wrap(
      <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-80`}>
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F5F5F7]">字幕与样式</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTriggerLocalSubUpload}
              className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#E5E5EA] hover:bg-white/[0.15]"
            >
              <Upload className="h-3 w-3" /> 本地字幕
            </button>
            <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] sm:hidden">
              完成
            </button>
          </div>
        </div>
        <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
          <button
            type="button"
            onClick={() => onSelectSubtitleTrack(null)}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs font-semibold ${
              activeSubId === null ? 'bg-[#6E8EFB]/30 text-white' : 'bg-white/5 text-slate-300 hover:bg-white/10'
            }`}
          >
            <span>关闭外挂字幕</span>
            {activeSubId === null && <Check className="h-3.5 w-3.5 text-[#6E8EFB]" />}
          </button>
          {managedSubtitles.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectSubtitleTrack(t.id)}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${
                activeSubId === t.id
                  ? 'bg-emerald-500/25 font-bold text-emerald-200'
                  : 'bg-white/5 text-slate-200 hover:bg-white/10'
              }`}
            >
              <span className="truncate">{t.label}</span>
              {activeSubId === t.id && <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-300" />}
            </button>
          ))}
          {onlineSubsLoading && (
            <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-amber-200">
              <Loader2 className="h-3 w-3 animate-spin" />
              正在自动检索在线字幕...
            </div>
          )}
          {!onlineSubsLoading && managedSubtitles.length === 0 && (
            <p className="px-2 py-1.5 text-[11px] text-slate-400">
              未自动匹配到在线字幕，您可点击右上角加载本地 .srt / .vtt / .ass 字幕文件。
            </p>
          )}
          {subLoading && (
            <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-[#6E8EFB]">
              <Loader2 className="h-3 w-3 animate-spin" />
              正在解析字幕...
            </div>
          )}
        </div>

        <div className="mt-3 border-t border-white/10 pt-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="font-bold text-slate-300">时间轴同步微调</span>
            <span className="tabular-nums font-mono font-bold text-emerald-300">
              {subOffsetSec > 0 ? `+${subOffsetSec.toFixed(1)}s` : `${subOffsetSec.toFixed(1)}s`}
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {[-2, -0.5, 0, 0.5, 2].map((step) => (
              <button
                key={step}
                type="button"
                onClick={() => onAdjustSubOffset(step)}
                className="tabular-nums rounded-lg bg-white/8 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-white/18"
              >
                {step === 0 ? '重置' : step > 0 ? `+${step}s` : `${step}s`}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 space-y-2.5 border-t border-white/10 pt-3 text-[11px]">
          <StyleRow label="字号" value={subFontSize} options={[['sm', '小'], ['md', '中'], ['lg', '大'], ['xl', '超大']]} onChange={onChangeSubFontSize} />
          <StyleRow label="颜色" value={subColor} options={[['white', '纯白'], ['amber', '暖黄'], ['cyan', '冰青']]} onChange={onChangeSubColor} />
          <StyleRow label="底色" value={subBg} options={[['none', '透明'], ['semi', '半透'], ['solid', '黑底']]} onChange={onChangeSubBg} />
          <StyleRow label="位置" value={subPos} options={[['low', '低'], ['mid', '中'], ['high', '高']]} onChange={onChangeSubPos} />
        </div>
      </div>
    );
  }

  if (openPopover === 'settings') {
    return wrap(
      <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-64`}>
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-xs font-semibold text-[#F5F5F7]">画面与音轨</span>
          <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] sm:hidden">
            完成
          </button>
        </div>
        <div className="mb-3">
          <div className="mb-1.5 text-[11px] font-bold text-slate-300">画面比例</div>
          <div className="grid grid-cols-3 gap-1">
            {ASPECT_OPTIONS.map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeAspectMode(mode, label)}
                className={`rounded-lg py-1.5 text-[11px] font-bold ${
                  aspectMode === mode ? 'bg-[#6E8EFB] text-white' : 'bg-white/8 text-slate-200 hover:bg-white/15'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {hlsAudioTracks.length > 1 && (
          <div className="mb-3 border-t border-white/10 pt-2.5">
            <div className="mb-1.5 text-[11px] font-bold text-slate-300">音轨选择</div>
            <div className="space-y-1">
              {hlsAudioTracks.map((tr) => (
                <button
                  key={tr.index}
                  type="button"
                  onClick={() => onSwitchAudioTrack(tr.index)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                    hlsAudioTrackIdx === tr.index
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : 'bg-white/6 text-slate-200 hover:bg-white/12'
                  }`}
                >
                  <span>{tr.name}</span>
                  {hlsAudioTrackIdx === tr.index && <Check className="h-3 w-3" />}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="border-t border-white/10 pt-2.5 text-[10px] leading-relaxed text-slate-400">
          <div>快捷键：空格 播放/暂停 · ←/→ 快退/进 · ↑/↓ 音量</div>
          <div>[ / ] 调倍速 · C 字幕 · E 选集 · N/P 下/上一集 · F 全屏</div>
        </div>
      </div>
    );
  }

  if (openPopover === 'episodes' && mediaItems && isEpisodic) {
    return wrap(
      <div
        className={`${
          anyFullscreen
            ? 'absolute right-3 top-14 max-h-[78%] w-[min(460px,calc(100%-1.5rem))] rounded-2xl border border-white/15 bg-[#14161D]/95 p-4 shadow-2xl backdrop-blur-2xl'
            : 'fixed inset-x-0 bottom-0 z-[110] max-h-[76dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-3 sm:top-3 sm:z-30 sm:max-h-[84%] sm:w-[440px] sm:rounded-2xl sm:border sm:border-white/15 sm:p-4'
        } z-30 overflow-y-auto`}
      >
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-xs font-semibold text-[#F5F5F7]">
            {mediaDetail?.title ? `${mediaDetail.title} · 选集` : '快速选集'}
          </span>
          <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] hover:text-white">
            完成
          </button>
        </div>
        <EpisodeSelector
          variant="drawer"
          seasons={mediaItems.seasons}
          specials={mediaItems.specials}
          selectedSeasonNum={selectedSeasonNum}
          onSelectSeason={onSelectSeason}
          pagination={mediaItems.pagination ?? null}
          onPageChange={onPageChange}
          sortOrder={epOrder}
          onSortOrderChange={onSortOrderChange}
          searchQuery={epSearchInput}
          onSearchQueryChange={onSearchQueryChange}
          pageFetching={itemsPageFetching}
          activeItemId={activeItemId}
          contentCategory={mediaDetail?.content_category}
          onPlayEpisode={onPlayEpisode}
        />
      </div>
    );
  }

  if (openPopover === 'source') {
    return wrap(
      <div
        className={`${
          anyFullscreen
            ? 'absolute right-3 top-14 max-h-[75%] max-w-[calc(100%-1.5rem)] rounded-2xl border border-white/15 bg-[#14161D]/95 p-4 shadow-2xl backdrop-blur-2xl'
            : 'fixed inset-x-0 bottom-0 z-[110] max-h-[74dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-3 sm:top-3 sm:z-30 sm:max-h-[82%] sm:w-80 sm:rounded-2xl sm:border sm:border-white/15 sm:p-4'
        } z-30 overflow-y-auto`}
      >
        {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#F5F5F7]">切换播放片源（自动保留进度）</h3>
          <button type="button" onClick={onClose} className="text-xs font-medium text-[#8E8E93] hover:text-white">
            完成
          </button>
        </div>
        <SourceCardList
          sources={allSources}
          sourcesLoading={sourcesLoading}
          activeSourceId={activeSourceId}
          reportingSourceId={reportingSourceId}
          onSelectSource={onSwitchSource}
          onReportSource={onReportSource}
        />
      </div>
    );
  }

  return null;
}
