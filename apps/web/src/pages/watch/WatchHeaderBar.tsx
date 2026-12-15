import {
  ArrowLeft, Layers, PanelRightClose, PanelRightOpen, Repeat, SkipBack, SkipForward, Zap,
} from 'lucide-react';
import type { MediaDetail, PlaybackPlan } from '../../types/api';

interface WatchHeaderBarProps {
  mediaDetail: MediaDetail | null;
  episodeDisplayLabel: string | null;
  plan: PlaybackPlan | null;
  shortQualityBadge: string;
  isEpisodic: boolean;
  autoNext: boolean;
  prevItemId: string | null;
  nextItemId: string | null;
  nextPrefetchedId: string | null;
  sourcesCount: number;
  hasSideRailContent: boolean;
  sideRailOpen: boolean;
  onBack: () => void;
  onToggleAutoNext: () => void;
  onNavigateEpisode: (itemId: string) => void;
  onOpenSources: () => void;
  onToggleSideRail: () => void;
}

export function WatchHeaderBar({
  mediaDetail,
  episodeDisplayLabel,
  plan,
  shortQualityBadge,
  isEpisodic,
  autoNext,
  prevItemId,
  nextItemId,
  nextPrefetchedId,
  sourcesCount,
  hasSideRailContent,
  sideRailOpen,
  onBack,
  onToggleAutoNext,
  onNavigateEpisode,
  onOpenSources,
  onToggleSideRail,
}: WatchHeaderBarProps) {
  return (
    <div className="mb-4 hidden flex-wrap items-center justify-between gap-2.5 sm:flex">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-[#F5F5F7] transition hover:bg-white/[0.12]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> 返回
        </button>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {mediaDetail && (
              <span className="truncate text-base font-semibold tracking-[-0.015em] text-[#F5F5F7]">
                {mediaDetail.title}
              </span>
            )}
            {episodeDisplayLabel && (
              <span className="tabular-nums rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[11px] font-medium text-[#E5E5EA]">
                {episodeDisplayLabel}
              </span>
            )}
            {plan && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    plan.source_tier === 'quark_premium' ? 'bg-emerald-400' : 'bg-white/50'
                  }`}
                />
                {plan.source_tier === 'quark_premium' ? '夸克云播' : '高速直连'} · {shortQualityBadge}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {isEpisodic && (
          <button
            type="button"
            onClick={onToggleAutoNext}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              autoNext
                ? 'border-white/20 bg-white/[0.12] text-[#F5F5F7]'
                : 'border-white/10 bg-white/[0.04] text-[#8E8E93] hover:bg-white/[0.08] hover:text-[#F5F5F7]'
            }`}
            title="播放结束自动连播下一集"
          >
            <Repeat className="h-3.5 w-3.5" />
            自动连播 · {autoNext ? '开' : '关'}
          </button>
        )}
        {prevItemId && (
          <button
            type="button"
            onClick={() => onNavigateEpisode(prevItemId)}
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#E5E5EA] transition hover:bg-white/[0.12]"
          >
            <SkipBack className="h-3.5 w-3.5" /> 上一集
          </button>
        )}
        {nextItemId && (
          <button
            type="button"
            onClick={() => onNavigateEpisode(nextItemId)}
            title={nextPrefetchedId === nextItemId ? '下一集已预热，点击秒开' : '播放下一集'}
            className="inline-flex items-center gap-1 rounded-full bg-[#F5F5F7] px-3.5 py-1.5 text-xs font-semibold text-[#0A0B0E] transition hover:bg-white"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>下一集</span>
            {nextPrefetchedId === nextItemId && <Zap className="h-3 w-3 fill-[#0A0B0E]" />}
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSources}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-[#F5F5F7] transition hover:bg-white/[0.12]"
        >
          <Layers className="h-3.5 w-3.5 text-emerald-400" /> 换源 ({sourcesCount})
        </button>
        {hasSideRailContent && (
          <button
            type="button"
            onClick={onToggleSideRail}
            title={sideRailOpen ? '收起右侧边栏进入宽屏剧场' : '展开右侧选集与片源边栏'}
            className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-[#E5E5EA] transition hover:bg-white/[0.12] hover:text-white xl:inline-flex"
          >
            {sideRailOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
            {sideRailOpen ? '收起边栏' : '展开边栏'}
          </button>
        )}
      </div>
    </div>
  );
}
