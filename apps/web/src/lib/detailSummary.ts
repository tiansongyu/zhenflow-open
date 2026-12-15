import type { ItemSourcesResponse, MediaSourceDto } from '../types/api';

export function shouldFetchMediaItems(input: {
  hasDetail: boolean;
  detailKind?: string;
  hasDefaultItemId: boolean;
  hasBundledInitialItems: boolean;
  isDefaultItemsQuery: boolean;
}): boolean {
  if (!input.hasDetail) return false;
  if (input.detailKind === 'movie' && input.hasDefaultItemId) return false;
  if (input.hasBundledInitialItems && input.isDefaultItemsQuery) return false;
  return true;
}

export function resolveBundledItemSources(
  detail: { initial_sources?: ItemSourcesResponse | null } | undefined,
  effectiveItemId: string | undefined,
  includePreview: boolean,
): ItemSourcesResponse | undefined {
  if (includePreview || !effectiveItemId || !detail?.initial_sources) return undefined;
  return detail.initial_sources.item_id === effectiveItemId ? detail.initial_sources : undefined;
}

export function shouldRunStandardSpeedProbe(input: {
  standardProbeCandidateCount: number;
  quarkCount: number;
  isGuest: boolean;
  sharedQuarkEnabled: boolean;
  sourceDrawerOpen: boolean;
}): boolean {
  if (input.standardProbeCandidateCount < 2) return false;
  if (input.sourceDrawerOpen) return true;
  if (input.quarkCount === 0) return true;
  return input.isGuest && !input.sharedQuarkEnabled;
}

function formatCompactFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

export interface SourceTriggerSummary {
  /** Short primary label shown inside the quiet Hero source switcher pill */
  label: string;
  /** Subtle secondary detail such as quality/size or total count */
  meta: string | null;
  /** Visual status tone for the status dot / spinner */
  tone: 'quark' | 'standard' | 'empty' | 'loading';
  /** Total available playable lines */
  totalCount: number;
}

export interface SourceSearchStateInput {
  hasEffectiveItemId: boolean;
  itemsLoading: boolean;
  sourcesLoading: boolean;
  sourcesFetching: boolean;
  refreshingSources: boolean;
  hasSourcesData: boolean;
  hasSourcesError: boolean;
  loadedSourceCount: number;
  emptyProbeSettled: boolean;
}

/**
 * Determines whether source discovery is still in flight so the UI shows
 * "正在搜索片源…" instead of prematurely concluding "暂无可用片源".
 */
export function isSourceSearchInProgress(input: SourceSearchStateInput): boolean {
  if (input.loadedSourceCount > 0) {
    return false;
  }
  if (input.refreshingSources || input.sourcesLoading || input.sourcesFetching) {
    return true;
  }
  if (!input.hasEffectiveItemId) {
    return input.itemsLoading;
  }
  if (!input.hasSourcesData && !input.hasSourcesError) {
    return true;
  }
  if (input.hasSourcesData && !input.hasSourcesError && !input.emptyProbeSettled) {
    return true;
  }
  return false;
}

export function buildSourceTriggerSummary(
  selectedSource: MediaSourceDto | null,
  quarkCount: number,
  standardCount: number,
  loading: boolean,
): SourceTriggerSummary {
  const totalCount = quarkCount + standardCount;
  if (loading && !selectedSource) {
    return {
      label: '正在搜索片源…',
      meta: null,
      tone: 'loading',
      totalCount,
    };
  }

  if (!selectedSource || totalCount === 0) {
    return {
      label: '暂无可用片源',
      meta: '查看线路',
      tone: 'empty',
      totalCount: 0,
    };
  }

  const isQuark = selectedSource.source_tier === 'quark_premium';
  const tierName = isQuark ? '夸克原画' : '高速直连';
  const quality = selectedSource.quality_label || (isQuark ? '原画' : '高清');
  const parts: string[] = [quality];
  if (selectedSource.file_size_bytes && selectedSource.file_size_bytes > 0) {
    parts.push(formatCompactFileSize(selectedSource.file_size_bytes));
  } else if (totalCount > 1) {
    parts.push(`${totalCount} 条线路`);
  }

  return {
    label: tierName,
    meta: parts.join(' · '),
    tone: isQuark ? 'quark' : 'standard',
    totalCount,
  };
}
