import { Link } from 'react-router-dom';
import {
  Bookmark, BookmarkCheck, ChevronDown, ChevronRight, ChevronUp, Gauge, Layers,
  Repeat, Settings2, SkipForward, SlidersHorizontal, Star, Subtitles, Zap,
} from 'lucide-react';
import { EpisodeSelector } from '../../components/EpisodeSelector';
import { PosterMediaCard } from '../../components/MediaCard';
import type { EpisodeSortOrder } from '../../lib/episodes';
import { getBestRating, getCategoryLabel } from '../../lib/format';
import type {
  MediaCard, MediaDetail, MediaItemsResponse, PlayableItemDto, PlaybackPlan, WatchlistStatus,
} from '../../types/api';
import type { OpenPopover } from './types';

interface WatchInfoSheetProps {
  mediaId: string | null;
  mediaDetail: MediaDetail | null;
  mediaItems: MediaItemsResponse | null;
  plan: PlaybackPlan | null;
  episodeDisplayLabel: string | null;
  shortQualityBadge: string;
  isEpisodic: boolean;
  showDesktopSideRail: boolean;
  effectiveNextItemId: string | null;
  nextPrefetchedId: string | null;
  sourcesCount: number;
  playbackRate: number;
  activeSubId: string | null;
  watchlistStatus: WatchlistStatus | null;
  watchlistBusy: boolean;
  autoNext: boolean;
  overviewExpanded: boolean;
  similarItems: MediaCard[];
  selectedSeasonNum: number | null;
  epOrder: EpisodeSortOrder;
  epSearchInput: string;
  itemsPageFetching: boolean;
  activeItemId: string | null;
  onNavigateEpisode: (itemId: string) => void;
  onTogglePopover: (p: OpenPopover) => void;
  onToggleWatchlist: () => void;
  onToggleAutoNext: () => void;
  onToggleOverview: () => void;
  onSelectSeason: (seasonNum: number) => void;
  onPageChange: (page: number) => void;
  onSortOrderChange: (order: EpisodeSortOrder) => void;
  onSearchQueryChange: (q: string) => void;
  onPlayEpisode: (ep: PlayableItemDto) => void;
}

export function WatchInfoSheet({
  mediaId,
  mediaDetail,
  mediaItems,
  plan,
  episodeDisplayLabel,
  shortQualityBadge,
  isEpisodic,
  showDesktopSideRail,
  effectiveNextItemId,
  nextPrefetchedId,
  sourcesCount,
  playbackRate,
  activeSubId,
  watchlistStatus,
  watchlistBusy,
  autoNext,
  overviewExpanded,
  similarItems,
  selectedSeasonNum,
  epOrder,
  epSearchInput,
  itemsPageFetching,
  activeItemId,
  onNavigateEpisode,
  onTogglePopover,
  onToggleWatchlist,
  onToggleAutoNext,
  onToggleOverview,
  onSelectSeason,
  onPageChange,
  onSortOrderChange,
  onSearchQueryChange,
  onPlayEpisode,
}: WatchInfoSheetProps) {
  const mediaRating = mediaDetail ? getBestRating(mediaDetail) : null;

  return (
    <div className="px-4 pt-4 sm:px-0 sm:pt-5">
      {/* Editorial Title & Restrained Metadata */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-[#F5F5F7] sm:text-2xl">
            {mediaDetail?.title || plan?.raw_source_name || '正在播放'}
          </h1>
          {episodeDisplayLabel ? (
            <p className="mt-1 text-[13px] font-medium text-[#A1A1AA]">{episodeDisplayLabel}</p>
          ) : mediaDetail?.original_title && mediaDetail.original_title !== mediaDetail.title ? (
            <p className="mt-0.5 truncate text-[13px] text-[#71717A]">{mediaDetail.original_title}</p>
          ) : null}

          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#8E8E93]">
            {mediaRating && (
              <span className="inline-flex items-center gap-1 font-medium text-[#F5F5F7]">
                <Star className="h-3.5 w-3.5 fill-[#F5C451] text-[#F5C451]" />
                <span className="tabular-nums">{mediaRating.score}</span>
              </span>
            )}
            {mediaDetail?.release_year && <span className="tabular-nums">{mediaDetail.release_year}</span>}
            {mediaDetail?.runtime_minutes && <span className="tabular-nums">{mediaDetail.runtime_minutes} 分钟</span>}
            {mediaDetail && (
              <span>
                {mediaDetail.genres.length > 0
                  ? mediaDetail.genres.slice(0, 3).join(' / ')
                  : getCategoryLabel(mediaDetail.kind, mediaDetail.content_category)}
              </span>
            )}
            {plan && (
              <span className="inline-flex items-center gap-1.5 text-[#A1A1AA]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    plan.source_tier === 'quark_premium' ? 'bg-emerald-400' : 'bg-white/45'
                  }`}
                />
                <span>{plan.source_tier === 'quark_premium' ? '夸克云播' : '高速直连'}</span>
                <span className="tabular-nums text-[#F5F5F7]/80">{shortQualityBadge}</span>
              </span>
            )}
          </div>
        </div>

        {mediaId && (
          <Link
            to={`/media/${mediaId}`}
            className="mt-0.5 inline-flex flex-shrink-0 items-center gap-0.5 rounded-full bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] transition hover:bg-white/[0.12] hover:text-white active:scale-95"
          >
            详情
            <ChevronRight className="h-3.5 w-3.5 text-[#8E8E93]" />
          </Link>
        )}
      </div>

      {/* Thumb-Friendly Tactile Cinema Utility Strip */}
      <div className="zf-no-scrollbar -mx-4 mt-4 flex items-center gap-2 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:px-0">
        {effectiveNextItemId && (
          <button
            type="button"
            onClick={() => onNavigateEpisode(effectiveNextItemId)}
            className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#F5F5F7] px-4 text-[13px] font-semibold text-[#0A0B0E] transition active:scale-[0.97] sm:hidden"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>下一集</span>
            {nextPrefetchedId === effectiveNextItemId && <Zap className="h-3 w-3 fill-[#0A0B0E]" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => onTogglePopover('quality')}
          className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#A1A1AA]" />
          <span className="tabular-nums">{shortQualityBadge}</span>
        </button>
        <button
          type="button"
          onClick={() => onTogglePopover('source')}
          className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
        >
          <Layers className="h-3.5 w-3.5 text-emerald-400" />
          <span>换源</span>
          {sourcesCount > 0 && <span className="tabular-nums text-xs text-[#8E8E93]">{sourcesCount}</span>}
        </button>
        <button
          type="button"
          onClick={() => onTogglePopover('speed')}
          className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
            playbackRate !== 1
              ? 'bg-white text-[#0A0B0E] ring-white'
              : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
          }`}
        >
          <Gauge className={`h-3.5 w-3.5 ${playbackRate !== 1 ? 'text-[#0A0B0E]' : 'text-[#A1A1AA]'}`} />
          <span className="tabular-nums">{playbackRate}x</span>
        </button>
        <button
          type="button"
          onClick={() => onTogglePopover('subtitle')}
          className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
            activeSubId
              ? 'bg-white text-[#0A0B0E] ring-white'
              : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
          }`}
        >
          <Subtitles className={`h-3.5 w-3.5 ${activeSubId ? 'text-[#0A0B0E]' : 'text-[#A1A1AA]'}`} />
          <span>{activeSubId ? '字幕开' : '字幕'}</span>
        </button>
        {mediaDetail && (
          <button
            type="button"
            disabled={watchlistBusy}
            onClick={onToggleWatchlist}
            className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] ${
              watchlistStatus
                ? 'bg-white text-[#0A0B0E] ring-white'
                : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
            }`}
          >
            {watchlistStatus ? (
              <BookmarkCheck className="h-3.5 w-3.5" />
            ) : (
              <Bookmark className="h-3.5 w-3.5 text-[#A1A1AA]" />
            )}
            <span>{watchlistStatus ? '已收藏' : '加入片单'}</span>
          </button>
        )}
        {isEpisodic && (
          <button
            type="button"
            onClick={onToggleAutoNext}
            className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
              autoNext
                ? 'bg-white/[0.14] text-[#F5F5F7] ring-white/20'
                : 'bg-[#16181F] text-[#8E8E93] ring-white/[0.08]'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>{autoNext ? '连播开' : '连播关'}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onTogglePopover('settings')}
          className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
        >
          <Settings2 className="h-3.5 w-3.5 text-[#A1A1AA]" />
          <span>画面</span>
        </button>
      </div>

      {/* Stacked Episode Matrix (shown on < 1280px, or on desktop when side rail is collapsed) */}
      {isEpisodic && mediaItems && (
        <div
          className={`mt-5 rounded-2xl bg-[#12141A] p-4 ring-1 ring-white/[0.07] sm:p-5 ${
            showDesktopSideRail ? 'xl:hidden' : ''
          }`}
        >
          <EpisodeSelector
            variant="inline"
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
      )}

      {/* Synopsis Editorial Block */}
      {mediaDetail?.overview && (
        <section className="mt-5 border-t border-white/[0.07] pt-5">
          <div>
            <p className={`text-[14px] leading-[1.7] text-[#A1A1AA] ${overviewExpanded ? '' : 'line-clamp-3'}`}>
              {mediaDetail.overview}
            </p>
            {mediaDetail.overview.length > 80 && (
              <button
                type="button"
                onClick={onToggleOverview}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[#D4D4D8] transition hover:text-white"
              >
                <span>{overviewExpanded ? '收起简介' : '展开简介'}</span>
                {overviewExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </section>
      )}

      {/* Curated More-Like-This Rail */}
      {similarItems.length > 0 && (
        <section className="mt-6 border-t border-white/[0.07] pt-5">
          <div className="mb-3.5 flex items-center justify-between">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#F5F5F7]">更多推荐</h2>
            {mediaId && (
              <Link
                to={`/media/${mediaId}`}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-[#8E8E93] hover:text-[#F5F5F7]"
              >
                作品详情
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
          <div className="zf-no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
            {similarItems.map((item) => (
              <div key={item.id} className="w-[116px] flex-shrink-0 sm:w-[146px]">
                <PosterMediaCard item={item} compact variant="cinema" />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
