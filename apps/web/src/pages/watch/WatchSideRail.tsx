import { Zap } from 'lucide-react';
import { EpisodeSelector } from '../../components/EpisodeSelector';
import type { EpisodeSortOrder } from '../../lib/episodes';
import type {
  MediaDetail, MediaItemsResponse, MediaSourceDto, PlayableItemDto, PlaybackPlan, StreamQualityVariant,
} from '../../types/api';
import { SourceCardList } from './WatchPopovers';

interface WatchSideRailProps {
  isEpisodic: boolean;
  sideRailTab: 'episodes' | 'sources';
  totalSeriesEpisodes: number;
  allSources: MediaSourceDto[];
  sourcesLoading: boolean;
  mediaDetail: MediaDetail | null;
  mediaItems: MediaItemsResponse | null;
  selectedSeasonNum: number | null;
  epOrder: EpisodeSortOrder;
  epSearchInput: string;
  itemsPageFetching: boolean;
  activeItemId: string | null;
  plan: PlaybackPlan | null;
  activeVariantId: string | null;
  activeSourceId?: string;
  reportingSourceId: string | null;
  onChangeTab: (tab: 'episodes' | 'sources') => void;
  onSelectSeason: (seasonNum: number) => void;
  onPageChange: (page: number) => void;
  onSortOrderChange: (order: EpisodeSortOrder) => void;
  onSearchQueryChange: (q: string) => void;
  onPlayEpisode: (ep: PlayableItemDto) => void;
  onSwitchQuarkVariant: (variant: StreamQualityVariant) => void;
  onSwitchSource: (src: MediaSourceDto) => void;
  onReportSource: (src: MediaSourceDto) => void;
}

export function WatchSideRail({
  isEpisodic,
  sideRailTab,
  totalSeriesEpisodes,
  allSources,
  sourcesLoading,
  mediaDetail,
  mediaItems,
  selectedSeasonNum,
  epOrder,
  epSearchInput,
  itemsPageFetching,
  activeItemId,
  plan,
  activeVariantId,
  activeSourceId,
  reportingSourceId,
  onChangeTab,
  onSelectSeason,
  onPageChange,
  onSortOrderChange,
  onSearchQueryChange,
  onPlayEpisode,
  onSwitchQuarkVariant,
  onSwitchSource,
  onReportSource,
}: WatchSideRailProps) {
  return (
    <aside className="hidden flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#10131B]/95 shadow-2xl xl:flex xl:max-h-[600px] 2xl:max-h-[640px]">
      <div className="flex items-center gap-1 border-b border-white/10 p-2">
        {isEpisodic && (
          <button
            type="button"
            onClick={() => onChangeTab('episodes')}
            className={`flex-1 rounded-xl py-2 text-xs font-extrabold transition ${
              sideRailTab === 'episodes'
                ? 'bg-white text-[#08090C] shadow'
                : 'text-slate-300 hover:bg-white/8 hover:text-white'
            }`}
          >
            选集 ({totalSeriesEpisodes})
          </button>
        )}
        <button
          type="button"
          onClick={() => onChangeTab('sources')}
          className={`flex-1 rounded-xl py-2 text-xs font-extrabold transition ${
            sideRailTab === 'sources' || !isEpisodic
              ? 'bg-white text-[#08090C] shadow'
              : 'text-slate-300 hover:bg-white/8 hover:text-white'
          }`}
        >
          片源与画质 ({allSources.length})
        </button>
      </div>

      <div className="zf-rail-scroll flex-1 overflow-y-auto p-3.5">
        {isEpisodic && sideRailTab === 'episodes' && mediaItems ? (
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
        ) : (
          <div className="space-y-4">
            {plan?.quality_variants && plan.quality_variants.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-emerald-300">清晰度切换</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {plan.quality_variants.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => onSwitchQuarkVariant(v)}
                      className={`rounded-xl px-2.5 py-2 text-left text-xs font-bold transition ${
                        v.id === activeVariantId
                          ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                          : 'bg-white/5 text-slate-200 hover:bg-white/12'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate">{v.label}</span>
                        {v.direct_cdn && <Zap className="h-2.5 w-2.5 flex-shrink-0 fill-emerald-300 text-emerald-300" />}
                      </div>
                      <div className="tabular-nums mt-0.5 text-[10px] font-normal text-slate-400">
                        {v.bitrate_kbps
                          ? `${(v.bitrate_kbps / 1000).toFixed(1)} Mbps`
                          : v.direct_cdn
                            ? 'CDN直连'
                            : v.protocol.toUpperCase()}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-[11px] font-bold text-slate-400">可选播放片源（切换自动续播）</div>
              <SourceCardList
                sources={allSources}
                sourcesLoading={sourcesLoading}
                activeSourceId={activeSourceId}
                reportingSourceId={reportingSourceId}
                compactNames
                onSelectSource={onSwitchSource}
                onReportSource={onReportSource}
              />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
