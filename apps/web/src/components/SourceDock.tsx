import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Flag,
  FolderOpen,
  Globe,
  HardDrive,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { MediaSourceDto, SourceTier } from '../types/api';
import { formatBytes } from '../lib/format';
import type { SourceSpeedResult } from '../lib/playbackAccel';

interface SourceDockProps {
  quarkSources: MediaSourceDto[];
  standardSources: MediaSourceDto[];
  selectedSourceId?: string;
  onSelectSource: (source: MediaSourceDto) => void;
  onPlaySource?: (source: MediaSourceDto) => void;
  onRefreshSources?: () => void;
  onReportSource?: (source: MediaSourceDto) => void;
  reportingSourceId?: string | null;
  loading?: boolean;
  refreshing?: boolean;
  /** 'compact' renders sleek Hero-integrated route tabs + gold line pills */
  variant?: 'expanded' | 'compact';
  episodeCountLabel?: string;
  speedMap?: Record<string, SourceSpeedResult>;
  speedTesting?: boolean;
  hasPreviewFallback?: boolean;
  previewFallbackCount?: number;
  showingPreviewFallback?: boolean;
  onLoadPreviewFallback?: () => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  cc_open_demo: 'CC-BY 演示源',
  local_nas: '本地 NAS',
  jellyfin: 'Jellyfin',
  emby: 'Emby',
  plex: 'Plex',
  webdav: 'WebDAV',
  hls_direct: 'HLS 直连',
  custom_storage: '自定义存储',
  quark_auto_share: '夸克网盘',
  quark_user_share: '夸克网盘',
  quark_byoa: '夸克网盘',
};

function SpeedBadge({ speed }: { speed?: SourceSpeedResult }) {
  if (!speed) return null;
  if (speed.status === 'testing') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        测速
      </span>
    );
  }
  if (speed.status === 'failed') {
    return (
      <span className="rounded bg-rose-500/18 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
        超时
      </span>
    );
  }
  if (speed.mbps !== undefined) {
    const fast = speed.mbps >= 8;
    const med = speed.mbps >= 2.5;
    return (
      <span
        className={`tabular-nums rounded px-1.5 py-0.5 text-[10px] font-bold ${
          fast
            ? 'bg-emerald-500/20 text-emerald-300'
            : med
              ? 'bg-sky-500/20 text-sky-200'
              : 'bg-amber-500/20 text-amber-200'
        }`}
      >
        {speed.mbps.toFixed(1)} Mbps
      </span>
    );
  }
  if (speed.ttfbMs !== undefined) {
    return (
      <span className="tabular-nums rounded bg-sky-500/18 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
        {speed.ttfbMs}ms
      </span>
    );
  }
  return null;
}

function getProviderLabel(slug: string, isQuark: boolean, index: number): string {
  if (PROVIDER_LABELS[slug]) return PROVIDER_LABELS[slug];
  return isQuark ? (index === 0 ? '夸克首选' : `夸克 #${index + 1}`) : `线路 #${index + 1}`;
}

function getEditionBadgeStyle(group?: string | null): string {
  switch (group) {
    case '方言配音':
      return 'bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-400/30';
    case '粤语配音':
      return 'bg-violet-500/20 text-violet-200 border border-violet-400/30';
    case '国语/中配':
      return 'bg-sky-500/20 text-sky-200 border border-sky-400/30';
    case '4K修复/珍藏':
      return 'bg-amber-500/20 text-amber-200 border border-amber-400/30';
    case '特色/剪辑版':
      return 'bg-rose-500/20 text-rose-200 border border-rose-400/30';
    case '字幕组/简繁':
      return 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30';
    case '抢先版(兜底)':
      return 'bg-orange-500/25 text-orange-200 border border-orange-400/40';
    default:
      return 'bg-white/10 text-slate-200 border border-white/10';
  }
}

function SourceTile({
  source,
  index,
  selected,
  isQuark,
  onSelect,
  onDoubleClickPlay,
}: {
  source: MediaSourceDto;
  index: number;
  selected: boolean;
  isQuark: boolean;
  onSelect: () => void;
  onDoubleClickPlay?: () => void;
}) {
  const hasDetectedLang = source.detected_lang_tags.length > 0;
  const isAdFreeVerified = source.raw_source_name.includes('无广告');
  const providerTitle = getProviderLabel(source.provider_slug, isQuark, index);

  return (
    <button
      type="button"
      onClick={onSelect}
      onDoubleClick={onDoubleClickPlay}
      className={`group flex flex-col gap-2 rounded-xl border p-3 text-left transition ${
        selected
          ? isQuark
            ? 'border-emerald-400 bg-emerald-500/16 shadow-[0_0_20px_rgba(52,211,153,0.18)]'
            : 'border-[#6E8EFB] bg-[#6E8EFB]/15 shadow-[0_0_20px_rgba(110,142,251,0.18)]'
          : 'border-white/10 bg-white/5 hover:border-white/25 hover:bg-white/8'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-auto inline-flex items-center gap-1 text-xs font-bold text-white">
          {selected && <Check className="h-3.5 w-3.5 text-emerald-400" />}
          {providerTitle}
          <span className="text-[10px] font-normal text-slate-400">#{index + 1}</span>
        </span>

        {source.is_preferred && (
          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-400/25 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-200">
            <Sparkles className="h-2.5 w-2.5" />
            推荐
          </span>
        )}

        {isAdFreeVerified && (
          <span className="inline-flex items-center gap-0.5 rounded bg-sky-400/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
            <ShieldCheck className="h-2.5 w-2.5" />
            无广告
          </span>
        )}

        {source.edition_label && (
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEditionBadgeStyle(source.edition_group)}`}
          >
            {source.edition_label}
          </span>
        )}

        {source.episode_coverage_label && (
          <span className="tabular-nums rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200">
            {source.episode_coverage_label}
          </span>
        )}

        {source.quality_label && (
          <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
            {source.quality_label}
          </span>
        )}

        {hasDetectedLang ? (
          source.detected_lang_tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="rounded bg-[#6E8EFB]/25 px-1.5 py-0.5 text-[10px] font-bold text-indigo-100"
            >
              {tag}
            </span>
          ))
        ) : (
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
            原始片源
          </span>
        )}

        {source.file_size_bytes && source.file_size_bytes > 0 && (
          <span className="tabular-nums rounded bg-emerald-500/18 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200">
            {formatBytes(source.file_size_bytes)}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-slate-200" title={source.raw_source_name}>
          {source.clean_name || source.raw_source_name}
        </span>
        {isQuark && (
          <span className="inline-flex flex-shrink-0 items-center gap-0.5 rounded bg-emerald-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
            <HardDrive className="h-2.5 w-2.5" />
            {source.quark_sandbox_cached ? '已存本人网盘' : '转存本人网盘播'}
          </span>
        )}
      </div>
    </button>
  );
}

export function SourceDock({
  quarkSources,
  standardSources,
  selectedSourceId,
  onSelectSource,
  onPlaySource,
  onRefreshSources,
  onReportSource,
  reportingSourceId,
  loading,
  refreshing,
  variant = 'expanded',
  episodeCountLabel,
  speedMap,
  speedTesting,
  hasPreviewFallback,
  previewFallbackCount,
  showingPreviewFallback,
  onLoadPreviewFallback,
}: SourceDockProps) {
  const allSources = [...quarkSources, ...standardSources];
  const selectedSource =
    allSources.find((s) => s.id === selectedSourceId) ?? allSources[0] ?? null;

  const hasQuark = quarkSources.length > 0;
  const hasStandard = standardSources.length > 0;

  const [activeTier, setActiveTier] = useState<SourceTier>(
    selectedSource?.source_tier === 'standard' && !hasQuark ? 'standard' : 'quark_premium',
  );
  const [activeEditionGroup, setActiveEditionGroup] = useState<string>('ALL');
  const [showRawInfo, setShowRawInfo] = useState(false);

  const editionGroupsForTier = useMemo(() => {
    const list =
      variant === 'compact'
        ? activeTier === 'quark_premium'
          ? quarkSources
          : standardSources
        : [...quarkSources, ...standardSources];
    const counts = new Map<string, number>();
    for (const s of list) {
      const grp = s.edition_group || '原版/标准';
      counts.set(grp, (counts.get(grp) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([group, count]) => ({ group, count }));
  }, [variant, activeTier, quarkSources, standardSources]);

  useEffect(() => {
    if (
      activeEditionGroup !== 'ALL' &&
      !editionGroupsForTier.some((g) => g.group === activeEditionGroup)
    ) {
      setActiveEditionGroup('ALL');
    }
  }, [activeEditionGroup, editionGroupsForTier]);

  useEffect(() => {
    if (selectedSource?.source_tier === 'quark_premium' && hasQuark) {
      setActiveTier('quark_premium');
    } else if (selectedSource?.source_tier === 'standard' && hasStandard) {
      setActiveTier('standard');
    } else if (hasQuark) {
      setActiveTier('quark_premium');
    } else if (hasStandard) {
      setActiveTier('standard');
    }
  }, [selectedSource?.source_tier, hasQuark, hasStandard]);

  if (loading || (refreshing && quarkSources.length === 0 && standardSources.length === 0)) {
    return (
      <div className="flex items-center gap-2.5 rounded-xl border border-amber-300/70 bg-amber-400/20 px-4 py-3 text-xs font-semibold text-amber-50 shadow-[0_0_24px_rgba(251,191,36,0.2)]">
        <Loader2 className="h-4 w-4 animate-spin text-amber-300" />
        <span className="tracking-wide">正在搜索可用片源…</span>
      </div>
    );
  }

  if (variant === 'compact') {
    const rawTierSources = activeTier === 'quark_premium' ? quarkSources : standardSources;
    const tierSources =
      activeEditionGroup === 'ALL'
        ? rawTierSources
        : rawTierSources.filter((s) => (s.edition_group || '原版/标准') === activeEditionGroup);
    const handleSwitchTier = (tier: SourceTier) => {
      setActiveTier(tier);
      setActiveEditionGroup('ALL');
      const list = tier === 'quark_premium' ? quarkSources : standardSources;
      if (list.length > 0 && selectedSource?.source_tier !== tier) {
        onSelectSource(list.find((s) => s.is_preferred) ?? list[0]);
      }
    };
    const handleSelectEditionGroup = (group: string) => {
      setActiveEditionGroup(group);
      const filtered =
        group === 'ALL'
          ? rawTierSources
          : rawTierSources.filter((s) => (s.edition_group || '原版/标准') === group);
      if (filtered.length > 0 && !filtered.some((s) => s.id === selectedSource?.id)) {
        onSelectSource(filtered[0]);
      }
    };

    return (
      <div className="space-y-3">
        {/* Underline Tier Tabs (modeled after clean TV route tabs) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10">
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => handleSwitchTier('quark_premium')}
              className={`relative pb-2.5 text-left transition ${
                activeTier === 'quark_premium'
                  ? 'text-amber-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="inline-flex items-baseline gap-1.5">
                <span className="text-xs font-extrabold sm:text-sm">夸克原画</span>
                <span className="tabular-nums text-[11px] font-medium opacity-75">
                  ({quarkSources.length})
                </span>
              </span>
              {activeTier === 'quark_premium' && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-amber-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => handleSwitchTier('standard')}
              className={`relative pb-2.5 text-left transition ${
                activeTier === 'standard'
                  ? 'text-amber-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="inline-flex items-baseline gap-1.5">
                <span className="text-xs font-extrabold sm:text-sm">高速直连</span>
                <span className="tabular-nums text-[11px] font-medium opacity-75">
                  {speedTesting ? '测速中…' : `(${standardSources.length})`}
                </span>
              </span>
              {activeTier === 'standard' && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-amber-400" />
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 pb-1.5">
            {selectedSource && (
              <button
                type="button"
                onClick={() => setShowRawInfo((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:bg-white/8 hover:text-slate-200"
              >
                片源详情
                {showRawInfo ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
            {onRefreshSources && (
              <button
                type="button"
                disabled={refreshing}
                onClick={onRefreshSources}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                重新探测
              </button>
            )}
          </div>
        </div>

        {/* Edition Classification Filter Bar (when 2+ distinct editions exist for this episode) */}
        {editionGroupsForTier.length >= 2 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
              <Layers className="h-3 w-3 text-amber-300/80" />
              版本分类
            </span>
            <button
              type="button"
              onClick={() => handleSelectEditionGroup('ALL')}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                activeEditionGroup === 'ALL'
                  ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                  : 'bg-white/6 text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
            >
              全部版本 ({rawTierSources.length})
            </button>
            {editionGroupsForTier.map((grp) => (
              <button
                key={grp.group}
                type="button"
                onClick={() => handleSelectEditionGroup(grp.group)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  activeEditionGroup === grp.group
                    ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                    : 'bg-white/6 text-slate-400 hover:bg-white/10 hover:text-slate-200'
                }`}
              >
                {grp.group} ({grp.count})
              </button>
            ))}
          </div>
        )}

        {/* Gold-Accented Sub-Line Pills */}
        {tierSources.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/8 bg-white/4 px-3.5 py-2.5 text-xs text-slate-400">
            <span>
              {activeTier === 'quark_premium'
                ? '当前剧集暂未匹配到夸克网盘原画，可切换到「稳定线路」观看或点击「重新探测」。'
                : '当前剧集暂无纯净直连线路，可切换到「夸克原画」或点击「重新探测」。'}
            </span>
            {hasPreviewFallback && !showingPreviewFallback && onLoadPreviewFallback && (
              <button
                type="button"
                onClick={onLoadPreviewFallback}
                className="inline-flex items-center gap-1.5 rounded-lg border border-orange-400/40 bg-orange-500/15 px-3 py-1 text-[11px] font-bold text-orange-200 transition hover:bg-orange-500/25"
              >
                加载抢先版（低画质兜底{previewFallbackCount ? ` · ${previewFallbackCount}条` : ''}）
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {tierSources.slice(0, 16).map((src, idx) => {
              const isSelected = selectedSource?.id === src.id;
              const isQuark = src.source_tier === 'quark_premium';
              const label = getProviderLabel(src.provider_slug, isQuark, idx);
              const qual = src.quality_label || (isQuark ? '原画' : '高清');
              const spd = !isQuark ? speedMap?.[src.id] : undefined;
              const showEditionTag =
                src.edition_label &&
                (editionGroupsForTier.length >= 2 || src.edition_group !== '原版/标准');
              return (
                <button
                  key={src.id}
                  type="button"
                  title={
                    src.source_context
                      ? `${src.edition_label ? `[${src.edition_label}] ` : ''}${src.source_context} · ${src.raw_source_name}`
                      : src.raw_source_name
                  }
                  onClick={() => onSelectSource(src)}
                  onDoubleClick={onPlaySource ? () => onPlaySource(src) : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                    isSelected
                      ? 'border-amber-400/85 bg-amber-400/14 text-amber-200 shadow-[0_0_16px_rgba(251,191,36,0.14)]'
                      : 'border-amber-200/15 bg-white/4 text-slate-300 hover:border-amber-300/45 hover:bg-white/8 hover:text-white'
                  }`}
                >
                  <span>
                    {label}·{qual}
                  </span>
                  {showEditionTag && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${getEditionBadgeStyle(src.edition_group)}`}
                    >
                      {src.edition_label}
                    </span>
                  )}
                  {src.episode_coverage_label && (
                    <span className="tabular-nums rounded bg-white/8 px-1.5 py-0.5 text-[9.5px] font-semibold text-slate-200">
                      {src.episode_coverage_label}
                    </span>
                  )}
                  {src.ad_stripped && (
                    <span className="rounded bg-sky-500/20 px-1 py-0.5 text-[9.5px] font-bold text-sky-200">
                      去广告
                    </span>
                  )}
                  {spd ? (
                    <SpeedBadge speed={spd} />
                  ) : src.file_size_bytes && src.file_size_bytes > 0 ? (
                    <span className="tabular-nums text-[10.5px] font-medium opacity-70">
                      {formatBytes(src.file_size_bytes)}
                    </span>
                  ) : !isQuark && src.probe_latency_ms ? (
                    <span className="tabular-nums text-[10.5px] font-medium opacity-70">
                      {src.probe_latency_ms}ms
                    </span>
                  ) : episodeCountLabel ? (
                    <span className="tabular-nums text-[10.5px] font-medium opacity-70">
                      {episodeCountLabel}
                    </span>
                  ) : null}
                  {src.quark_sandbox_cached && (
                    <Zap className="h-3 w-3 fill-emerald-300 text-emerald-300" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Optional Expandable Raw Source Inspector */}
        {showRawInfo && selectedSource && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/45 px-3 py-2 text-[11px] text-slate-300">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedSource.edition_label && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEditionBadgeStyle(selectedSource.edition_group)}`}
                  >
                    {selectedSource.edition_group} · {selectedSource.edition_label}
                  </span>
                )}
                <span className="min-w-0 break-all font-mono select-all text-slate-100">
                  {selectedSource.raw_source_name}
                </span>
              </div>
              {selectedSource.source_context && (
                <div className="flex items-center gap-1 text-[10.5px] text-slate-400">
                  <FolderOpen className="h-3 w-3 flex-shrink-0 text-amber-300/75" />
                  <span className="break-all">{selectedSource.source_context}</span>
                </div>
              )}
            </div>
            <div className="flex flex-shrink-0 items-center gap-1.5">
              {onReportSource && (
                <button
                  type="button"
                  disabled={reportingSourceId === selectedSource.id}
                  onClick={() => onReportSource(selectedSource)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-400/30 bg-rose-500/12 px-2 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                  title="内容错误或剧集不对？点击屏蔽此异常片源"
                >
                  <Flag className="h-3 w-3" />
                  {reportingSourceId === selectedSource.id ? '屏蔽中…' : '错源屏蔽'}
                </button>
              )}
              {onPlaySource && (
                <button
                  type="button"
                  onClick={() => onPlaySource(selectedSource)}
                  className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-[11px] font-bold text-[#08090C] hover:bg-slate-200"
                >
                  <Play className="h-3 w-3 fill-[#08090C]" />
                  用此源播
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  const filteredQuark =
    activeEditionGroup === 'ALL'
      ? quarkSources
      : quarkSources.filter((s) => (s.edition_group || '原版/标准') === activeEditionGroup);
  const filteredStandard =
    activeEditionGroup === 'ALL'
      ? standardSources
      : standardSources.filter((s) => (s.edition_group || '原版/标准') === activeEditionGroup);

  return (
    <div className="space-y-3">
      {/* Clean Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-white">
          全部可用片源（共 {allSources.length} 条）
        </span>

        {onRefreshSources && (
          <button
            type="button"
            disabled={refreshing}
            onClick={onRefreshSources}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/8 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-white/15 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            重新探测片源
          </button>
        )}
      </div>

      {/* Edition Category Filter Bar (Expanded Mode) */}
      {editionGroupsForTier.length >= 2 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
            <Layers className="h-3 w-3 text-amber-300/80" />
            版本分类
          </span>
          <button
            type="button"
            onClick={() => setActiveEditionGroup('ALL')}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
              activeEditionGroup === 'ALL'
                ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                : 'bg-white/6 text-slate-400 hover:bg-white/10 hover:text-slate-200'
            }`}
          >
            全部版本 ({allSources.length})
          </button>
          {editionGroupsForTier.map((grp) => (
            <button
              key={grp.group}
              type="button"
              onClick={() => setActiveEditionGroup(grp.group)}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                activeEditionGroup === grp.group
                  ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                  : 'bg-white/6 text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
            >
              {grp.group} ({grp.count})
            </button>
          ))}
        </div>
      )}

      {!hasQuark && !hasStandard ? (
        <div className="zf-glass flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 p-4 text-xs text-slate-300">
          <span>
            {hasPreviewFallback && !showingPreviewFallback
              ? '暂未探测到高清/纯净正片源，当前有院线抢先版可用（默认隐藏）。'
              : '暂未探测到可用片源，您可以点击上方「重新探测片源」再次尝试。'}
          </span>
          {hasPreviewFallback && !showingPreviewFallback && onLoadPreviewFallback && (
            <button
              type="button"
              onClick={onLoadPreviewFallback}
              className="inline-flex items-center gap-1.5 rounded-lg border border-orange-400/40 bg-orange-500/15 px-3.5 py-1.5 text-xs font-bold text-orange-200 transition hover:bg-orange-500/25"
            >
              加载抢先版（低画质兜底{previewFallbackCount ? ` · ${previewFallbackCount}条` : ''}）
            </button>
          )}
        </div>
      ) : (
        <>
          {/* All Available Sources Side-by-Side */}
          <div
            className={`grid gap-3 ${
              filteredQuark.length > 0 && filteredStandard.length > 0
                ? 'grid-cols-1 lg:grid-cols-12'
                : 'grid-cols-1'
            }`}
          >
            {filteredQuark.length > 0 && (
              <div
                className={`rounded-2xl border border-emerald-400/35 bg-[#0A1F1C]/80 p-3.5 backdrop-blur-xl ${
                  filteredStandard.length > 0 ? 'lg:col-span-5' : 'w-full'
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-emerald-300">
                    <Zap className="h-4 w-4 fill-emerald-300" />
                    夸克网盘片源（先转存至本人网盘再播放）
                  </div>
                  <span className="text-[11px] font-medium text-emerald-200/75">
                    {filteredQuark.length} 条
                  </span>
                </div>
                <div className="grid max-h-[340px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  {filteredQuark.map((src, idx) => (
                    <SourceTile
                      key={src.id}
                      source={src}
                      index={idx}
                      selected={selectedSource?.id === src.id}
                      isQuark={true}
                      onSelect={() => onSelectSource(src)}
                      onDoubleClickPlay={onPlaySource ? () => onPlaySource(src) : undefined}
                    />
                  ))}
                </div>
              </div>
            )}

            {filteredStandard.length > 0 && (
              <div
                className={`rounded-2xl border border-white/12 bg-[#12151E]/85 p-3.5 backdrop-blur-xl ${
                  filteredQuark.length > 0 ? 'lg:col-span-7' : 'w-full'
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-200">
                    <Globe className="h-4 w-4 text-sky-400" />
                    高速直连片源
                  </div>
                  <span className="text-[11px] font-medium text-slate-400">
                    {filteredStandard.length} 条
                  </span>
                </div>
                <div
                  className={`grid max-h-[340px] gap-2 overflow-y-auto pr-1 ${
                    filteredQuark.length > 0
                      ? 'grid-cols-1 sm:grid-cols-2'
                      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                  }`}
                >
                  {filteredStandard.map((src, idx) => (
                    <SourceTile
                      key={src.id}
                      source={src}
                      index={idx}
                      selected={selectedSource?.id === src.id}
                      isQuark={false}
                      onSelect={() => onSelectSource(src)}
                      onDoubleClickPlay={onPlaySource ? () => onPlaySource(src) : undefined}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Anti-Truncation Full-Name Inspector Bar */}
          {selectedSource && (
            <div className="flex flex-col gap-2 rounded-xl border border-emerald-400/25 bg-[#0C1018]/90 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-extrabold text-emerald-300">当前片源完整原始信息:</span>
                  <span className="break-all font-mono text-slate-100 select-all">
                    {selectedSource.raw_source_name}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                  <span>
                    来源:{' '}
                    {getProviderLabel(
                      selectedSource.provider_slug,
                      selectedSource.source_tier === 'quark_premium',
                      0,
                    )}
                  </span>
                  <span>· 协议: {selectedSource.protocol}</span>
                  {selectedSource.container && (
                    <span>· 容器: {selectedSource.container.toUpperCase()}</span>
                  )}
                  {selectedSource.video_codec && (
                    <span>· 视频: {selectedSource.video_codec.toUpperCase()}</span>
                  )}
                  {selectedSource.audio_codec && (
                    <span>· 音频: {selectedSource.audio_codec.toUpperCase()}</span>
                  )}
                  {selectedSource.file_size_bytes && selectedSource.file_size_bytes > 0 && (
                    <span className="tabular-nums">
                      · 体积: {formatBytes(selectedSource.file_size_bytes)}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-shrink-0 items-center gap-2">
                {onReportSource && (
                  <button
                    type="button"
                    disabled={reportingSourceId === selectedSource.id}
                    onClick={() => onReportSource(selectedSource)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                    title="内容错误或剧集不对？点击屏蔽此异常片源"
                  >
                    <Flag className="h-3.5 w-3.5" />
                    {reportingSourceId === selectedSource.id ? '屏蔽中…' : '错源屏蔽'}
                  </button>
                )}
                {onPlaySource && (
                  <button
                    type="button"
                    onClick={() => onPlaySource(selectedSource)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200"
                  >
                    <Play className="h-3.5 w-3.5 fill-[#08090C]" />
                    用此源播放
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
