import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { DEFAULT_EPISODE_PAGE_SIZE, findAdjacentEpisodes, type EpisodeSortOrder } from '../../lib/episodes';
import {
  removeGuestWatchlistState,
  updateGuestState,
  upsertGuestWatchlistState,
  type GuestWatchlistEntry,
} from '../../lib/guestStore';
import type {
  MediaCard, MediaDetail, MediaItemsResponse, PlayableItemDto, WatchlistStatus,
} from '../../types/api';

interface UseWatchCatalogDataOptions {
  mediaId: string | null;
  itemId?: string;
  isLoggedIn: boolean;
  guestWatchlist: Record<string, GuestWatchlistEntry>;
  showToast: (msg: string) => void;
}

export function useWatchCatalogData({
  mediaId,
  itemId,
  isLoggedIn,
  guestWatchlist,
  showToast,
}: UseWatchCatalogDataOptions) {
  const [mediaDetail, setMediaDetail] = useState<MediaDetail | null>(null);
  const [mediaItems, setMediaItems] = useState<MediaItemsResponse | null>(null);
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [similarItems, setSimilarItems] = useState<MediaCard[]>([]);
  const [watchlistStatus, setWatchlistStatus] = useState<WatchlistStatus | null>(null);
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const [itemsPageFetching, setItemsPageFetching] = useState(false);
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number | null>(null);
  const [epPage, setEpPage] = useState<number | undefined>(undefined);
  const [epOrder, setEpOrder] = useState<EpisodeSortOrder>('asc');
  const [epSearchInput, setEpSearchInput] = useState('');
  const [epSearchDebounced, setEpSearchDebounced] = useState('');
  const [serverAdjacent, setServerAdjacent] = useState<{
    current: PlayableItemDto | null;
    prev: PlayableItemDto | null;
    next: PlayableItemDto | null;
    seasonNumber: number | null;
  }>({ current: null, prev: null, next: null, seasonNumber: null });

  useEffect(() => {
    if (!mediaId) {
      setMediaDetail(null);
      setMediaItems(null);
      setSimilarItems([]);
      setOverviewExpanded(false);
      return;
    }
    let cancelled = false;
    setOverviewExpanded(false);
    api.getMediaDetail(mediaId).then((d) => { if (!cancelled) setMediaDetail(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, [mediaId]);

  useEffect(() => {
    if (!mediaDetail) {
      setWatchlistStatus(null);
      return;
    }
    setWatchlistStatus(
      isLoggedIn ? (mediaDetail.watchlist_status ?? null) : (guestWatchlist[mediaDetail.id]?.list_status ?? null),
    );
  }, [mediaDetail, isLoggedIn, guestWatchlist]);

  useEffect(() => {
    if (!mediaDetail) {
      setSimilarItems([]);
      return;
    }
    let cancelled = false;
    api
      .getCatalog({
        category: mediaDetail.content_category || 'all',
        genre: mediaDetail.genres?.[0] || undefined,
        sort: 'popularity',
        limit: 17,
        offset: 0,
      })
      .then((res) => {
        if (!cancelled) setSimilarItems((res.items ?? []).filter((m) => m.id !== mediaDetail.id).slice(0, 16));
      })
      .catch(() => { if (!cancelled) setSimilarItems([]); });
    return () => { cancelled = true; };
  }, [mediaDetail?.id, mediaDetail?.content_category, mediaDetail?.genres?.[0]]);

  const handleToggleWatchlist = useCallback(async () => {
    if (!mediaDetail || watchlistBusy) return;
    const currentlySaved = Boolean(watchlistStatus);
    const nextStatus: WatchlistStatus | null = currentlySaved
      ? null
      : mediaDetail.kind === 'series'
        ? 'watching'
        : 'want_to_watch';
    setWatchlistBusy(true);
    setWatchlistStatus(nextStatus);
    try {
      if (!isLoggedIn) {
        if (currentlySaved) {
          updateGuestState((prev) => removeGuestWatchlistState(prev, mediaDetail.id));
          showToast('已移出片单');
        } else {
          const card: MediaCard = {
            id: mediaDetail.id,
            kind: mediaDetail.kind,
            content_category: mediaDetail.content_category,
            title: mediaDetail.title,
            original_title: mediaDetail.original_title,
            release_year: mediaDetail.release_year,
            overview: mediaDetail.overview,
            poster_url: mediaDetail.poster_url,
            backdrop_url: mediaDetail.backdrop_url,
            douban_rating: mediaDetail.douban_rating,
            imdb_rating: mediaDetail.imdb_rating,
            vote_average: mediaDetail.vote_average,
            runtime_minutes: mediaDetail.runtime_minutes,
            genres: mediaDetail.genres,
            quark_source_count: mediaDetail.source_summary?.quark_count ?? 0,
            standard_source_count: mediaDetail.source_summary?.standard_count ?? 0,
            platforms: mediaDetail.platforms?.map((p) => p.name) ?? [],
            main_season_count: mediaDetail.main_season_count,
            main_episode_count: mediaDetail.main_episode_count,
            watchlist_status: nextStatus,
          };
          updateGuestState((prev) => upsertGuestWatchlistState(prev, card, nextStatus!));
          showToast('已加入片单');
        }
      } else if (currentlySaved) {
        await api.removeWatchlist(mediaDetail.id);
        showToast('已移出片单');
      } else {
        await api.upsertWatchlist(mediaDetail.id, nextStatus!);
        showToast('已加入片单');
      }
    } catch {
      setWatchlistStatus(currentlySaved ? (watchlistStatus ?? 'want_to_watch') : null);
      showToast('片单更新失败');
    } finally {
      setWatchlistBusy(false);
    }
  }, [mediaDetail, watchlistBusy, watchlistStatus, isLoggedIn, showToast]);

  useEffect(() => {
    setSelectedSeasonNum(null);
    setEpPage(undefined);
    setEpSearchInput('');
    setEpSearchDebounced('');
  }, [mediaId, itemId]);

  useEffect(() => {
    const trimmed = epSearchInput.trim();
    if (!trimmed) { setEpSearchDebounced(''); return; }
    const timer = window.setTimeout(() => { setEpSearchDebounced(trimmed); setEpPage(1); }, 220);
    return () => window.clearTimeout(timer);
  }, [epSearchInput]);

  useEffect(() => {
    if (!mediaId) return;
    let cancelled = false;
    setItemsPageFetching(true);
    const shouldLocate = selectedSeasonNum === null && epPage === undefined && !epSearchDebounced;
    api
      .getMediaItems(mediaId, {
        season: selectedSeasonNum ?? undefined,
        page: epPage,
        page_size: DEFAULT_EPISODE_PAGE_SIZE,
        order: epOrder,
        q: epSearchDebounced || undefined,
        locate_item_id: shouldLocate ? itemId : undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setMediaItems(res);
        if (res.pagination) {
          if (selectedSeasonNum === null) setSelectedSeasonNum(res.pagination.season_number);
          if (epPage === undefined) setEpPage(res.pagination.page);
          if (shouldLocate && res.pagination.located_item) {
            setServerAdjacent({
              current: res.pagination.located_item,
              prev: res.pagination.prev_item ?? null,
              next: res.pagination.next_item ?? null,
              seasonNumber: res.pagination.located_item.season_number,
            });
          }
        }
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setItemsPageFetching(false); });
    return () => { cancelled = true; };
  }, [mediaId, itemId, selectedSeasonNum, epPage, epOrder, epSearchDebounced]);

  const localAdjacent = useMemo(
    () => findAdjacentEpisodes(mediaItems?.seasons ?? [], mediaItems?.specials ?? [], itemId),
    [mediaItems, itemId],
  );
  const adjacent = useMemo(() => {
    if (serverAdjacent.current?.id === itemId) {
      return {
        current: serverAdjacent.current,
        prev: serverAdjacent.prev ?? localAdjacent.prev,
        next: serverAdjacent.next ?? localAdjacent.next,
        seasonNumber: serverAdjacent.seasonNumber ?? localAdjacent.seasonNumber,
      };
    }
    return localAdjacent;
  }, [serverAdjacent, localAdjacent, itemId]);

  const totalSeriesEpisodes = useMemo(
    () =>
      (mediaItems?.seasons.reduce((acc, s) => acc + (s.episode_count || s.items.length), 0) ?? 0) +
      (mediaItems?.pagination?.specials_count ?? mediaItems?.specials.length ?? 0),
    [mediaItems],
  );
  const isEpisodic = (mediaDetail?.kind === 'series' || totalSeriesEpisodes > 1) && totalSeriesEpisodes > 0;

  const handleSelectSeason = useCallback((sNum: number) => {
    setSelectedSeasonNum(sNum);
    setEpPage(1);
    setEpSearchInput('');
    setEpSearchDebounced('');
  }, []);

  return {
    mediaDetail,
    mediaItems,
    overviewExpanded,
    setOverviewExpanded,
    similarItems,
    watchlistStatus,
    watchlistBusy,
    itemsPageFetching,
    selectedSeasonNum,
    epOrder,
    epSearchInput,
    setEpPage,
    setEpOrder,
    setEpSearchInput,
    adjacent,
    totalSeriesEpisodes,
    isEpisodic,
    handleSelectSeason,
    handleToggleWatchlist,
  };
}
