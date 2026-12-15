import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity, AlertTriangle, ArrowLeft, Bookmark, BookmarkCheck, Clock, Compass, Home,
  Loader2, LogIn, LogOut, Mic, Monitor, Play, RefreshCw, Search, Shuffle, X, Zap,
} from 'lucide-react';
import { ResilientImage } from '../../components/MediaCard';
import { api } from '../../lib/api';
import { buildImageCandidates, formatEpisodeTag } from '../../lib/format';
import {
  buildHomeScopeKey, generateRandomSeed, getCurrentHourBucket,
  msUntilNextHour, resolveDiscoverVisitSeed, resolveHomeVisitSeed,
} from '../../lib/homeFeed';
import {
  getGuestContinueWatching, getGuestHistoryEntries, getGuestWatchlistItems,
  pickGuestDefaultSource, removeGuestWatchlistState, updateGuestState, upsertGuestWatchlistState,
} from '../../lib/guestStore';
import { filterCarSourcesResponse } from '../../lib/playbackAccel';
import { DEFAULT_HOT_SEARCH_TERMS, pickRandomHotSearchTerms } from '../../lib/playerPrefs';
import {
  ALL_CATALOG_CATEGORIES, getCategoryMeta, getGenreOptionsForCategory,
  REGION_OPTIONS, SORT_OPTIONS, type CatalogCategoryKey,
} from '../../lib/taxonomy';
import { useSearchHistory } from '../../lib/useSearchHistory';
import {
  computeCarQuarkBadge, computeCarSourceUiState, dedupeWatchHistory, formatCarClock,
  formatCarMediaTime, formatCarSourcePill, resolveCarDetailEpisodes, runCarDomArrowNavigation,
  type ArrowDirection,
} from '../../lib/carNav';
import { useAuth } from '../../contexts/AuthContext';
import type {
  ContinueWatchingItem, HomeResponse, MediaCard as MediaCardDto, MediaDetail,
  MediaItemsResponse, MediaSourceDto, PlayableItemDto, WatchHistoryEntry, WatchlistItem,
} from '../../types/api';
import { CarDiagOverlay, CarLoginOverlay, CarQuarkBindOverlay } from './CarOverlays';
import { CarPlayerOverlay } from './CarPlayerOverlay';
import './car.css';

type CarTabKey = 'home' | 'discover' | 'search' | 'history' | 'watchlist' | 'detail';

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
}

function getSpeechCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function cardBadge(item: MediaCardDto): string | null {
  if (item.kind === 'series' && item.main_episode_count > 1) return `共 ${item.main_episode_count} 集`;
  return item.release_year ? String(item.release_year) : null;
}

function CarPosterCard({
  title, posterUrl, rating, badgeBottom, progressPercent, onClick,
}: {
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  badgeBottom?: string | null;
  progressPercent?: number | null;
  onClick: () => void;
}) {
  return (
    <button type="button" className="zf-car-card" onClick={onClick}>
      <div className="zf-car-card-poster">
        <div className="zf-car-card-poster-inner">
          <ResilientImage
            candidates={buildImageCandidates(posterUrl, null, 360)}
            alt={title}
            className="zf-car-poster-img"
            fallback={<div className="zf-car-poster-fallback">{title}</div>}
          />
          {rating && rating > 0 ? <span className="zf-car-badge-tr">★ {rating.toFixed(1)}</span> : null}
          {badgeBottom && <span className="zf-car-badge-bl">{badgeBottom}</span>}
          {typeof progressPercent === 'number' && progressPercent > 0 && (
            <div className="zf-car-progress-track">
              <div className="zf-car-progress-bar" style={{ width: `${Math.min(100, Math.max(4, Math.round(progressPercent)))}%` }} />
            </div>
          )}
        </div>
      </div>
      <div className="zf-car-card-title">{title}</div>
    </button>
  );
}

function MediaPosterGrid({ items, groupId, onOpen }: { items: MediaCardDto[]; groupId: string; onOpen: (id: string) => void }) {
  return (
    <div className="zf-car-grid" data-car-group={groupId} data-car-group-type="grid">
      {items.map((item) => (
        <CarPosterCard
          key={item.id}
          title={item.title}
          posterUrl={item.poster_url}
          rating={item.douban_rating ?? item.vote_average}
          badgeBottom={cardBadge(item)}
          onClick={() => onOpen(item.id)}
        />
      ))}
    </div>
  );
}

export function CarModePage() {
  const { user, guestState, preferences, cloudAccounts, sharedQuark, logout } = useAuth();
  const navigate = useNavigate();

  const appRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [kbdMode, setKbdMode] = useState(false);
  const [clock, setClock] = useState(() => formatCarClock(new Date()));
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [loginOpen, setLoginOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [tab, setTab] = useState<CarTabKey>('home');
  const [prevTab, setPrevTab] = useState<CarTabKey>('home');

  const [hourBucket, setHourBucket] = useState<number>(() => getCurrentHourBucket());
  const scopeKey = buildHomeScopeKey(user?.id, hourBucket);
  const [homeSeed, setHomeSeed] = useState<string>(() => resolveHomeVisitSeed(scopeKey));
  const [discoverSeed, setDiscoverSeed] = useState<string>(() => resolveDiscoverVisitSeed(scopeKey));

  const [homeData, setHomeData] = useState<HomeResponse | null>(null);
  const [homeLoading, setHomeLoading] = useState(false);

  const [discoverCat, setDiscoverCat] = useState<CatalogCategoryKey>('all');
  const [discoverSort, setDiscoverSort] = useState('popularity');
  const [discoverRegion, setDiscoverRegion] = useState('all');
  const [discoverGenre, setDiscoverGenre] = useState('all');
  const [discoverItems, setDiscoverItems] = useState<MediaCardDto[]>([]);
  const [discoverTotal, setDiscoverTotal] = useState(0);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const discoverOffsetRef = useRef(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchExecutedQuery, setSearchExecutedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MediaCardDto[]>([]);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchSeqRef = useRef(0);
  const [hotSeed, setHotSeed] = useState<string>(() => generateRandomSeed());
  const [hotTerms, setHotTerms] = useState<string[]>(() => pickRandomHotSearchTerms(DEFAULT_HOT_SEARCH_TERMS, 12));
  const [hotLoading, setHotLoading] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const speechAvailable = useMemo(() => Boolean(getSpeechCtor()), []);
  const { terms: searchHistory, recordSearch, clearAll: clearAllSearchHistory, refresh: refreshSearchHistory } = useSearchHistory();

  const [cloudHistory, setCloudHistory] = useState<WatchHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [cloudWatchlist, setCloudWatchlist] = useState<WatchlistItem[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);

  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [itemsResp, setItemsResp] = useState<MediaItemsResponse | null>(null);
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [episodePage, setEpisodePage] = useState(1);
  const [activeEpisode, setActiveEpisode] = useState<PlayableItemDto | null>(null);
  const [quarkSources, setQuarkSources] = useState<MediaSourceDto[]>([]);
  const [standardSources, setStandardSources] = useState<MediaSourceDto[]>([]);
  const [filteredOutCount, setFilteredOutCount] = useState(0);
  const [sourceTier, setSourceTier] = useState<'quark_premium' | 'standard'>('standard');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesSettled, setSourcesSettled] = useState(false);
  const [playerOpen, setPlayerOpen] = useState(false);

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), ms);
  }, []);

  useEffect(() => {
    const clockId = window.setInterval(() => setClock(formatCarClock(new Date())), 15_000);
    let hourTimer: number | null = null;
    const scheduleHour = () => {
      hourTimer = window.setTimeout(() => { setHourBucket(getCurrentHourBucket()); scheduleHour(); }, msUntilNextHour());
    };
    scheduleHour();
    return () => { window.clearInterval(clockId); if (hourTimer !== null) window.clearTimeout(hourTimer); };
  }, []);

  useEffect(() => {
    setHomeSeed(resolveHomeVisitSeed(scopeKey));
    setDiscoverSeed(resolveDiscoverVisitSeed(scopeKey));
  }, [scopeKey]);

  const loadHome = useCallback(
    async (seedOverride?: string) => {
      setHomeLoading(true);
      try {
        setHomeData(await api.getHome(preferences.preferred_region, preferences.preferred_locale, seedOverride ?? homeSeed));
      } catch { showToast('加载首页失败，请检查网络'); } finally { setHomeLoading(false); }
    },
    [homeSeed, preferences.preferred_locale, preferences.preferred_region, showToast],
  );

  useEffect(() => { if (tab === 'home') void loadHome(homeSeed); }, [tab, homeSeed, loadHome]);

  const loadDiscover = useCallback(
    async (opts: { cat: CatalogCategoryKey; sort: string; region: string; genre: string; seed?: string; append?: boolean }) => {
      setDiscoverLoading(true);
      const offset = opts.append ? discoverOffsetRef.current : 0;
      try {
        const res = await api.getCatalog({
          category: opts.cat === 'all' ? undefined : opts.cat,
          sort: opts.sort,
          region: opts.region,
          genre: opts.genre,
          seed: opts.sort === 'popularity' ? (opts.seed ?? discoverSeed) : undefined,
          limit: 24,
          offset,
        });
        const incoming = res.items ?? [];
        setDiscoverItems((prev) => (opts.append ? [...prev, ...incoming] : incoming));
        setDiscoverTotal(res.total ?? incoming.length);
        discoverOffsetRef.current = offset + incoming.length;
      } catch { showToast('加载片库失败，请稍后重试'); } finally { setDiscoverLoading(false); }
    },
    [discoverSeed, showToast],
  );

  useEffect(() => {
    if (tab !== 'discover') return;
    discoverOffsetRef.current = 0;
    void loadDiscover({ cat: discoverCat, sort: discoverSort, region: discoverRegion, genre: discoverGenre, seed: discoverSeed });
  }, [tab, discoverCat, discoverSort, discoverRegion, discoverGenre, discoverSeed, loadDiscover]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || tab !== 'discover') return;
    const onScroll = () => {
      if (discoverLoading || discoverItems.length >= discoverTotal) return;
      if (stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 280) {
        void loadDiscover({ cat: discoverCat, sort: discoverSort, region: discoverRegion, genre: discoverGenre, append: true });
      }
    };
    stage.addEventListener('scroll', onScroll, { passive: true });
    return () => stage.removeEventListener('scroll', onScroll);
  }, [discoverCat, discoverGenre, discoverItems.length, discoverLoading, discoverRegion, discoverSort, discoverTotal, loadDiscover, tab]);

  useEffect(() => {
    if (tab !== 'search') return;
    let active = true;
    setHotLoading(true);
    api.getCatalog({ limit: 48, seed: hotSeed })
      .then((res) => {
        if (!active) return;
        const titles = (res.items ?? []).map((item) => item.title);
        setHotTerms(pickRandomHotSearchTerms(titles.length > 0 ? titles : DEFAULT_HOT_SEARCH_TERMS, 12));
      })
      .catch(() => { if (active) setHotTerms(pickRandomHotSearchTerms(DEFAULT_HOT_SEARCH_TERMS, 12)); })
      .finally(() => { if (active) setHotLoading(false); });
    return () => { active = false; };
  }, [tab, hotSeed]);

  const loadHistory = useCallback(async () => {
    if (!user) return;
    setHistoryLoading(true);
    try { setCloudHistory(await api.getHistory(60)); } catch { showToast('加载观看历史失败'); } finally { setHistoryLoading(false); }
  }, [showToast, user]);

  const loadWatchlist = useCallback(async () => {
    if (!user) return;
    setWatchlistLoading(true);
    try { setCloudWatchlist(await api.getWatchlist()); } catch { showToast('加载收藏列表失败'); } finally { setWatchlistLoading(false); }
  }, [showToast, user]);

  useEffect(() => {
    if (tab === 'history' && user) void loadHistory();
    if (tab === 'watchlist' && user) void loadWatchlist();
  }, [tab, user, loadHistory, loadWatchlist]);

  const runSearch = useCallback(
    async (term: string) => {
      const q = term.trim();
      if (!q) return;
      setSearchQuery(q);
      setSearchExecutedQuery(q);
      recordSearch(q);
      const seq = ++searchSeqRef.current;
      setSearchError(null);
      setSearchLoading(true);
      try {
        const res = await api.search({ q, locale: preferences.preferred_locale });
        if (searchSeqRef.current === seq) {
          setSearchResults(res.items ?? []);
          refreshSearchHistory();
        }
      } catch (err) {
        if (searchSeqRef.current === seq) setSearchError(err);
      } finally {
        if (searchSeqRef.current === seq) setSearchLoading(false);
      }
    },
    [preferences.preferred_locale, recordSearch, refreshSearchHistory],
  );

  const startVoiceSearch = useCallback(() => {
    const Ctor = getSpeechCtor();
    if (!Ctor || voiceListening) return;
    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      setVoiceListening(true);
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) void runSearch(transcript);
      };
      rec.onerror = () => setVoiceListening(false);
      rec.onend = () => setVoiceListening(false);
      rec.start();
    } catch { setVoiceListening(false); }
  }, [runSearch, voiceListening]);

  const applyFilteredSources = useCallback(
    (res: Parameters<typeof filterCarSourcesResponse>[0]) => {
      const filtered = filterCarSourcesResponse(res);
      setQuarkSources(filtered.quarkSources);
      setStandardSources(filtered.standardSources);
      setFilteredOutCount(filtered.filteredOutCount);

      const pick =
        !user && !sharedQuark.enabled
          ? pickGuestDefaultSource(filtered.quarkSources, filtered.standardSources)
          : filtered.quarkSources[0] ?? filtered.standardSources[0];
      if (pick) {
        setSourceTier(pick.source_tier === 'quark_premium' ? 'quark_premium' : 'standard');
        setSelectedSourceId(pick.id);
      } else {
        setSelectedSourceId(null);
      }
    },
    [sharedQuark.enabled, user],
  );

  const loadItemSources = useCallback(
    async (itemId: string, refresh = false) => {
      setSourcesLoading(true);
      setSourcesSettled(false);
      try { applyFilteredSources(await api.getItemSources(itemId, refresh)); }
      catch { setQuarkSources([]); setStandardSources([]); setFilteredOutCount(0); setSelectedSourceId(null); }
      finally { setSourcesLoading(false); setSourcesSettled(true); }
    },
    [applyFilteredSources],
  );

  // Single-roundtrip ?bundle=true detail fetch
  const openDetail = useCallback(
    async (mediaId: string, preferredItemId?: string | null) => {
      if (tab !== 'detail') setPrevTab(tab);
      setTab('detail');
      setDetailLoading(true);
      setDetail(null);
      setItemsResp(null);
      setActiveEpisode(null);
      setQuarkSources([]);
      setStandardSources([]);
      setFilteredOutCount(0);
      setSelectedSourceId(null);
      setSourcesLoading(true);
      setSourcesSettled(false);
      stageRef.current?.scrollTo({ top: 0 });

      try {
        const bundled = await api.getMediaDetail(mediaId, preferences.preferred_locale, { bundle: true });
        setDetail(bundled);

        let items = bundled.initial_items ?? null;
        const missingTarget =
          !items ||
          (Boolean(preferredItemId) &&
            !(items.seasons ?? []).some((s) => s.items.some((i) => i.id === preferredItemId)) &&
            !(items.specials ?? []).some((i) => i.id === preferredItemId));
        if (missingTarget) {
          items = await api.getMediaItems(mediaId, { page: 1, page_size: 50, order: 'asc', locate_item_id: preferredItemId ?? undefined });
        }
        setItemsResp(items);

        const reqSeason = items?.pagination?.season_number ?? (items && items.seasons.length > 0 ? items.seasons[0].season_number : 0);
        setEpisodePage(items?.pagination?.page ?? 1);
        const resolved = resolveCarDetailEpisodes(bundled, items, reqSeason, preferredItemId);
        setSelectedSeason(resolved.resolvedSeason);
        setActiveEpisode(resolved.initialEpisode);

        if (resolved.initialEpisode) {
          const bundledSrc = bundled.initial_sources?.item_id === resolved.initialEpisode.id ? bundled.initial_sources : null;
          if (bundledSrc) {
            applyFilteredSources(bundledSrc);
            setSourcesLoading(false);
            setSourcesSettled(true);
          } else {
            void loadItemSources(resolved.initialEpisode.id, false);
          }
        } else {
          setSourcesLoading(false);
          setSourcesSettled(true);
        }
      } catch {
        setSourcesLoading(false);
        setSourcesSettled(true);
        showToast('加载影片详情失败');
      } finally { setDetailLoading(false); }
    },
    [applyFilteredSources, loadItemSources, preferences.preferred_locale, showToast, tab],
  );

  const loadDetailSeasonPage = useCallback(
    async (mediaId: string, season: number, pageNum: number) => {
      try {
        const res = await api.getMediaItems(mediaId, { season, page: pageNum, page_size: 50, order: 'asc' });
        setItemsResp(res);
        const resolved = resolveCarDetailEpisodes(detail, res, season, null);
        setSelectedSeason(resolved.resolvedSeason);
        setEpisodePage(pageNum);
        if (resolved.initialEpisode) {
          setActiveEpisode(resolved.initialEpisode);
          void loadItemSources(resolved.initialEpisode.id, false);
        }
      } catch { showToast('切换分集失败'); }
    },
    [detail, loadItemSources, showToast],
  );

  const isDetailBookmarked = useMemo(
    () => (detail ? (user ? Boolean(detail.watchlist_status) : Boolean(guestState.watchlist[detail.id])) : false),
    [detail, guestState.watchlist, user],
  );

  const toggleDetailWatchlist = useCallback(async () => {
    if (!detail) return;
    if (!user) {
      if (guestState.watchlist[detail.id]) {
        updateGuestState((prev) => removeGuestWatchlistState(prev, detail.id));
        showToast('已取消收藏');
      } else {
        updateGuestState((prev) =>
          upsertGuestWatchlistState(prev, {
            id: detail.id, kind: detail.kind, content_category: detail.content_category,
            title: detail.title, original_title: detail.original_title, release_year: detail.release_year,
            overview: detail.overview, poster_url: detail.poster_url, backdrop_url: detail.backdrop_url,
            douban_rating: detail.douban_rating, imdb_rating: detail.imdb_rating, vote_average: detail.vote_average,
            runtime_minutes: detail.runtime_minutes, genres: detail.genres,
            quark_source_count: detail.source_summary?.quark_count ?? 0,
            standard_source_count: detail.source_summary?.standard_count ?? 0,
            platforms: detail.platforms?.map((p) => p.name) ?? [],
            main_season_count: detail.main_season_count, main_episode_count: detail.main_episode_count,
            watchlist_status: 'want_to_watch',
          }, 'want_to_watch'),
        );
        showToast('已加入本地收藏');
      }
      return;
    }
    try {
      if (detail.watchlist_status) {
        await api.removeWatchlist(detail.id);
        setDetail((prev) => (prev ? { ...prev, watchlist_status: null } : prev));
        showToast('已取消收藏');
      } else {
        await api.upsertWatchlist(detail.id, 'want_to_watch');
        setDetail((prev) => (prev ? { ...prev, watchlist_status: 'want_to_watch' } : prev));
        showToast('已加入收藏');
      }
    } catch { showToast('更新收藏失败'); }
  }, [detail, guestState.watchlist, showToast, user]);

  // Global D-pad / Keyboard navigation
  useEffect(() => {
    const onPointer = () => setKbdMode(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.zf-search-dialog[open]')) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea';
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (playerOpen || (inInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) return;
        setKbdMode(true);
        if (appRef.current && runCarDomArrowNavigation(appRef.current, e.key as ArrowDirection)) e.preventDefault();
        return;
      }
      if (e.key === 'Tab') return setKbdMode(true);
      if ((e.key === 'Escape' || e.key === 'Backspace') && !inInput && !playerOpen) {
        if (diagOpen) { e.preventDefault(); setDiagOpen(false); }
        else if (bindOpen) { e.preventDefault(); setBindOpen(false); }
        else if (loginOpen) { e.preventDefault(); setLoginOpen(false); }
        else if (tab === 'detail') { e.preventDefault(); setTab(prevTab); }
      }
    };
    window.addEventListener('pointerdown', onPointer, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener('pointerdown', onPointer); window.removeEventListener('keydown', onKeyDown); };
  }, [bindOpen, diagOpen, loginOpen, playerOpen, prevTab, tab]);

  const quarkBadge = useMemo(() => computeCarQuarkBadge(cloudAccounts), [cloudAccounts]);
  const continueItems: ContinueWatchingItem[] = useMemo(
    () => (user ? (homeData?.continue_watching ?? []) : getGuestContinueWatching(guestState, 12)),
    [guestState, homeData?.continue_watching, user],
  );
  const historyItems = useMemo(
    () => dedupeWatchHistory(user ? cloudHistory : getGuestHistoryEntries(guestState)),
    [cloudHistory, guestState, user],
  );
  const watchlistItems = useMemo(
    () => (user ? cloudWatchlist : getGuestWatchlistItems(guestState)),
    [cloudWatchlist, guestState, user],
  );
  const currentSeasonEpisodes = useMemo(
    () => resolveCarDetailEpisodes(detail, itemsResp, selectedSeason, activeEpisode?.id ?? null).episodes,
    [detail, itemsResp, selectedSeason, activeEpisode?.id],
  );
  const sourceUiState = useMemo(
    () => computeCarSourceUiState({
      isSearching: detailLoading || sourcesLoading || !sourcesSettled,
      playableCount: quarkSources.length + standardSources.length,
      filteredOutCount,
    }),
    [detailLoading, filteredOutCount, quarkSources.length, sourcesLoading, sourcesSettled, standardSources.length],
  );

  const displayedDetailSources = sourceTier === 'quark_premium' ? quarkSources : standardSources;
  const discoverMeta = getCategoryMeta(discoverCat);
  const discoverGenres = useMemo(() => getGenreOptionsForCategory(discoverCat), [discoverCat]);

  const switchTab = (next: CarTabKey) => {
    setTab(next);
    stageRef.current?.scrollTo({ top: 0 });
    if (next === 'search') window.setTimeout(() => searchInputRef.current?.focus(), 60);
  };

  const navItems: Array<{ key: CarTabKey; label: string; icon: typeof Home }> = [
    { key: 'home', label: '首页', icon: Home },
    { key: 'discover', label: '片库', icon: Compass },
    { key: 'search', label: '搜索', icon: Search },
    { key: 'history', label: '历史', icon: Clock },
    { key: 'watchlist', label: '收藏', icon: Bookmark },
  ];

  return (
    <div ref={appRef} className={`zf-car-app${kbdMode ? ' zf-car-kbd' : ''}`}>
      <header className="zf-car-topbar" data-car-group="topbar" data-car-zone="status" data-car-group-type="row">
        <div className="zf-car-topbar-left">
          <span className="zf-car-clock">{clock}</span>
          <nav className="zf-car-nav-tabs" aria-label="车机主导航">
            {navItems.map(({ key, label, icon: Icon }) => {
              const active = tab === key || (tab === 'detail' && prevTab === key);
              return (
                <button
                  key={key}
                  type="button"
                  data-car-active={active ? 'true' : undefined}
                  className={`zf-car-nav-pill${active ? ' on' : ''}`}
                  onClick={() => switchTab(key)}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="zf-car-topbar-right">
          {user && (
            <button
              type="button"
              className={`zf-car-chip ${quarkBadge.tone === 'ready' ? 'qk-ready' : quarkBadge.tone === 'partial' ? 'qk-partial' : 'qk-pulse'}`}
              onClick={() => setBindOpen(true)}
            >
              <Zap className="h-4 w-4" />
              <span>{quarkBadge.label}</span>
            </button>
          )}
          {user ? (
            <button
              type="button"
              className="zf-car-chip"
              title="点击退出登录"
              onClick={async () => { await logout(); setCloudHistory([]); setCloudWatchlist([]); showToast('已退出登录'); }}
            >
              <LogOut className="h-4 w-4" />
              <span>{user.display_name || user.username}</span>
            </button>
          ) : (
            <button type="button" className="zf-car-chip primary" onClick={() => setLoginOpen(true)}>
              <LogIn className="h-4 w-4" />
              <span>登录</span>
            </button>
          )}
          <button type="button" className="zf-car-icon-btn" aria-label="环境检测" title="环境检测" onClick={() => setDiagOpen(true)}>
            <Activity className="h-4 w-4" />
          </button>
          <button type="button" className="zf-car-chip" onClick={() => navigate('/')}>
            <Monitor className="h-4 w-4" />
            <span>切换桌面版</span>
          </button>
        </div>
      </header>

      <main ref={stageRef} className="zf-car-stage">
        {tab === 'home' && (
          <section className="zf-car-section">
            <div className="zf-car-heading">
              <h1>精选推荐</h1>
              <button
                type="button"
                className="zf-car-btn compact"
                disabled={homeLoading}
                onClick={() => { const next = resolveHomeVisitSeed(scopeKey, true); setHomeSeed(next); void loadHome(next); }}
              >
                <Shuffle className={`h-4 w-4${homeLoading ? ' animate-spin' : ''}`} />
                <span>换一批</span>
              </button>
            </div>

            {homeLoading && !homeData ? (
              <div className="zf-car-loading-row"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /><span>正在加载精选片单…</span></div>
            ) : (
              <div className="zf-car-rows">
                {continueItems.length > 0 && (
                  <div>
                    <div className="zf-car-row-head"><h2>继续观看</h2><span>{continueItems.length} 部</span></div>
                    <div className="zf-car-row-track" data-car-group="home-continue" data-car-group-type="row">
                      {continueItems.map((cw) => (
                        <CarPosterCard
                          key={`${cw.media_id}-${cw.item_id}`}
                          title={cw.title}
                          posterUrl={cw.poster_url}
                          badgeBottom={cw.kind === 'series' ? formatEpisodeTag(cw.kind, cw.season_number, cw.episode_number) : formatCarMediaTime(cw.position_ms / 1000)}
                          progressPercent={cw.progress_percent}
                          onClick={() => void openDetail(cw.media_id, cw.item_id)}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {(homeData?.sections ?? []).filter((s) => s.items?.length > 0).map((sec) => (
                  <div key={sec.key}>
                    <div className="zf-car-row-head"><h2>{sec.title}</h2><span>{sec.items.length} 部</span></div>
                    <div className="zf-car-row-track" data-car-group={`home-${sec.key}`} data-car-group-type="row">
                      {sec.items.map((item) => (
                        <CarPosterCard
                          key={item.id}
                          title={item.title}
                          posterUrl={item.poster_url}
                          rating={item.douban_rating ?? item.vote_average}
                          badgeBottom={cardBadge(item)}
                          onClick={() => void openDetail(item.id)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'discover' && (
          <section className="zf-car-section">
            <div className="zf-car-heading">
              <div><h1>{discoverMeta.label}</h1><span className="zf-car-heading-sub">共 {discoverTotal} 部</span></div>
              {discoverSort === 'popularity' && (
                <button type="button" className="zf-car-btn compact" disabled={discoverLoading} onClick={() => setDiscoverSeed(resolveDiscoverVisitSeed(scopeKey, true))}>
                  <Shuffle className={`h-4 w-4${discoverLoading ? ' animate-spin' : ''}`} />
                  <span>换一批</span>
                </button>
              )}
            </div>

            <div className="zf-car-stack-sm">
              <div className="zf-car-chip-row" data-car-group="disc-cat" data-car-group-type="row">
                {ALL_CATALOG_CATEGORIES.map((c) => (
                  <button key={c.key} type="button" className={`zf-car-pill${discoverCat === c.key ? ' on' : ''}`} onClick={() => { setDiscoverCat(c.key); setDiscoverGenre('all'); }}>
                    {c.shortLabel}
                  </button>
                ))}
              </div>
              <div className="zf-car-chip-row" data-car-group="disc-sort" data-car-group-type="row">
                {SORT_OPTIONS.map((o) => (
                  <button key={`s-${o.value}`} type="button" className={`zf-car-pill${discoverSort === o.value ? ' on' : ''}`} onClick={() => setDiscoverSort(o.value)}>{o.label}</button>
                ))}
                {REGION_OPTIONS.slice(0, 7).map((o) => (
                  <button key={`r-${o.value}`} type="button" className={`zf-car-pill${discoverRegion === o.value ? ' on' : ''}`} onClick={() => setDiscoverRegion(o.value)}>
                    {o.value === 'all' ? '全部地区' : o.label}
                  </button>
                ))}
              </div>
              <div className="zf-car-chip-row" data-car-group="disc-genre" data-car-group-type="row">
                {discoverGenres.map((o) => (
                  <button key={`g-${o.value}`} type="button" className={`zf-car-pill${discoverGenre === o.value ? ' on' : ''}`} onClick={() => setDiscoverGenre(o.value)}>
                    {o.value === 'all' ? '全部类型' : o.label}
                  </button>
                ))}
              </div>
            </div>

            <MediaPosterGrid items={discoverItems} groupId="disc-grid" onOpen={(id) => void openDetail(id)} />

            <div className="zf-car-more-wrap">
              {discoverLoading ? (
                <div className="zf-car-loading-row"><Loader2 className="h-5 w-5 animate-spin text-amber-400" /><span>正在加载…</span></div>
              ) : discoverItems.length < discoverTotal ? (
                <button type="button" className="zf-car-btn compact" onClick={() => void loadDiscover({ cat: discoverCat, sort: discoverSort, region: discoverRegion, genre: discoverGenre, append: true })}>
                  加载更多（{discoverItems.length} / {discoverTotal}）
                </button>
              ) : null}
            </div>
          </section>
        )}

        {tab === 'search' && (
          <section className="zf-car-section">
            <form className="zf-car-row-inline" data-car-group="car-searchbar" data-car-group-type="row" onSubmit={(e) => { e.preventDefault(); void runSearch(searchQuery); }}>
              <div className="zf-car-search-input-wrap">
                <input
                  ref={searchInputRef}
                  type="search"
                  className="zf-car-input"
                  inputMode="search"
                  enterKeyHint="search"
                  placeholder="搜索片名、演员或拼音首字母（如 xjcy）"
                  autoComplete="off"
                  spellCheck={false}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="zf-car-input-clear"
                    aria-label="清空输入"
                    onClick={() => { setSearchQuery(''); setSearchExecutedQuery(''); setSearchResults([]); setSearchError(null); searchInputRef.current?.focus(); }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {speechAvailable && (
                <button type="button" className={`zf-car-btn${voiceListening ? ' amber' : ''}`} aria-label="语音输入" onClick={startVoiceSearch}>
                  <Mic className="h-5 w-5" />
                  <span>{voiceListening ? '聆听中…' : '语音'}</span>
                </button>
              )}
              <button type="submit" className="zf-car-btn primary" disabled={searchLoading}>
                {searchLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Search className="h-5 w-5" />}
                <span>搜索</span>
              </button>
            </form>

            {searchHistory.length > 0 && (
              <div>
                <div className="zf-car-row-head">
                  <h2>最近搜索</h2>
                  <button type="button" className="zf-car-text-btn" onClick={() => { void clearAllSearchHistory(); showToast('已清空搜索历史'); }}>清空</button>
                </div>
                <div className="zf-car-chip-row" data-car-group="search-hist" data-car-group-type="row">
                  {searchHistory.slice(0, 10).map((term) => (
                    <button key={`h-${term}`} type="button" className={`zf-car-pill${searchExecutedQuery === term ? ' on' : ''}`} onClick={() => void runSearch(term)}>{term}</button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="zf-car-row-head">
                <h2>大家都在搜</h2>
                <button type="button" className="zf-car-text-btn" disabled={hotLoading} onClick={() => setHotSeed(generateRandomSeed())}>
                  <Shuffle className={`h-3.5 w-3.5${hotLoading ? ' animate-spin' : ''}`} />
                  <span>换一批</span>
                </button>
              </div>
              <div className="zf-car-chip-row" data-car-group="search-hot" data-car-group-type="row">
                {hotTerms.map((term) => (
                  <button key={`hot-${term}`} type="button" className={`zf-car-pill${searchExecutedQuery === term ? ' on' : ''}`} onClick={() => void runSearch(term)}>{term}</button>
                ))}
              </div>
            </div>

            {searchError != null && !playerOpen && searchQuery.trim() === searchExecutedQuery && (
              <div className="zf-car-empty-box">
                <span>{searchError instanceof Error ? searchError.message : '搜索暂时失败，请稍后重试'}</span>
                <button
                  type="button"
                  className="zf-car-btn compact"
                  style={{ marginLeft: 12 }}
                  onClick={() => void runSearch(searchExecutedQuery)}
                >
                  重试
                </button>
              </div>
            )}
            {searchExecutedQuery && searchError == null && (
              <div className="zf-car-empty-box">
                {searchLoading ? `正在搜索「${searchExecutedQuery}」…` : `「${searchExecutedQuery}」共找到 ${searchResults.length} 部影片`}
              </div>
            )}
            {searchResults.length > 0 && <MediaPosterGrid items={searchResults} groupId="search-results" onOpen={(id) => void openDetail(id)} />}
          </section>
        )}

        {tab === 'history' && (
          <section className="zf-car-section">
            <div className="zf-car-heading">
              <div><h1>观看历史</h1><span className="zf-car-heading-sub">{user ? `共 ${historyItems.length} 部` : `本地记录 ${historyItems.length} 部`}</span></div>
              {user && historyItems.length > 0 && (
                <button type="button" className="zf-car-btn compact" onClick={async () => { await api.clearHistory(); setCloudHistory([]); showToast('已清空观看历史'); }}>清空历史</button>
              )}
            </div>
            {!user && (
              <div className="zf-car-guest-banner">
                <span>登录后可长期保留观看历史与播放进度</span>
                <button type="button" className="zf-car-btn primary compact" onClick={() => setLoginOpen(true)}><LogIn className="h-4 w-4" /><span>登录账号</span></button>
              </div>
            )}
            {historyLoading ? (
              <div className="zf-car-loading-row"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /><span>正在加载观看历史…</span></div>
            ) : historyItems.length === 0 ? (
              <div className="zf-car-empty-box">暂无观看历史，播放任意影片后会记录在这里</div>
            ) : (
              <div className="zf-car-grid" data-car-group="car-history" data-car-group-type="grid">
                {historyItems.map((entry) => (
                  <CarPosterCard
                    key={entry.media_id}
                    title={entry.media_title}
                    posterUrl={entry.poster_url}
                    badgeBottom={
                      entry.kind === 'series'
                        ? `${formatEpisodeTag(entry.kind, entry.season_number, entry.episode_number)} · ${formatCarMediaTime(entry.position_ms / 1000)}`
                        : `已看 ${formatCarMediaTime(entry.position_ms / 1000)}`
                    }
                    progressPercent={entry.duration_ms && entry.duration_ms > 0 ? (entry.position_ms / entry.duration_ms) * 100 : 0}
                    onClick={() => void openDetail(entry.media_id, entry.item_id)}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'watchlist' && (
          <section className="zf-car-section">
            <div className="zf-car-heading">
              <div><h1>我的收藏</h1><span className="zf-car-heading-sub">共 {watchlistItems.length} 部</span></div>
            </div>
            {!user && (
              <div className="zf-car-guest-banner">
                <span>当前使用本地收藏，登录后可永久保存收藏列表</span>
                <button type="button" className="zf-car-btn primary compact" onClick={() => setLoginOpen(true)}><LogIn className="h-4 w-4" /><span>登录账号</span></button>
              </div>
            )}
            {watchlistLoading ? (
              <div className="zf-car-loading-row"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /><span>正在加载收藏…</span></div>
            ) : watchlistItems.length === 0 ? (
              <div className="zf-car-empty-box">暂无收藏影片，打开任意影片点击收藏即可添加</div>
            ) : (
              <MediaPosterGrid items={watchlistItems} groupId="car-watchlist" onOpen={(id) => void openDetail(id)} />
            )}
          </section>
        )}

        {tab === 'detail' && (
          <section className="zf-car-stack">
            {detailLoading || !detail ? (
              <div className="zf-car-loading-row"><Loader2 className="h-6 w-6 animate-spin text-amber-400" /><span>正在加载影片详情…</span></div>
            ) : (
              <>
                <div className="zf-car-detail-head">
                  <div className="zf-car-detail-poster">
                    <ResilientImage
                      candidates={buildImageCandidates(detail.poster_url, null, 240)}
                      alt={detail.title}
                      className="zf-car-poster-img"
                      fallback={<div className="zf-car-poster-fallback">{detail.title}</div>}
                    />
                  </div>
                  <div className="zf-car-detail-meta">
                    <h1>{detail.title}</h1>
                    <div className="zf-car-detail-sub">
                      {[
                        detail.release_year,
                        detail.douban_rating ? `豆瓣 ${detail.douban_rating.toFixed(1)}` : null,
                        detail.genres.slice(0, 3).join(' / '),
                        detail.kind === 'series' && detail.main_episode_count > 1
                          ? `共 ${detail.main_episode_count} 集`
                          : detail.runtime_minutes
                            ? `${detail.runtime_minutes} 分钟`
                            : null,
                      ].filter(Boolean).join(' · ')}
                    </div>
                    {detail.overview && <p className="zf-car-detail-overview">{detail.overview}</p>}
                    <div className="zf-car-wrap-row" style={{ marginTop: 10 }} data-car-group="detail-head" data-car-group-type="row">
                      <button
                        type="button"
                        className="zf-car-btn primary"
                        disabled={!activeEpisode || sourceUiState.kind === 'incompatible'}
                        onClick={() => setPlayerOpen(true)}
                      >
                        <Play className="h-5 w-5 fill-white" />
                        <span>
                          {detail.continue_state
                            ? `继续播放 ${detail.kind === 'series' ? formatEpisodeTag(detail.kind, detail.continue_state.season_number, detail.continue_state.episode_number) : formatCarMediaTime(detail.continue_state.position_ms / 1000)}`
                            : '立即播放'}
                        </span>
                      </button>
                      <button type="button" className="zf-car-btn" onClick={() => void toggleDetailWatchlist()}>
                        {isDetailBookmarked ? <BookmarkCheck className="h-5 w-5 text-emerald-400" /> : <Bookmark className="h-5 w-5" />}
                        <span>{isDetailBookmarked ? '已收藏' : '收藏'}</span>
                      </button>
                      <button type="button" className="zf-car-btn" onClick={() => setTab(prevTab)}>
                        <ArrowLeft className="h-5 w-5" />
                        <span>返回</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="zf-car-sources-bar">
                  {sourceUiState.kind === 'searching' ? (
                    <div className="zf-car-source-searching" role="status">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span>{sourceUiState.message}</span>
                    </div>
                  ) : sourceUiState.kind === 'incompatible' || sourceUiState.kind === 'empty' ? (
                    <div className="zf-car-source-warn" role="status">
                      <AlertTriangle className="h-5 w-5 flex-shrink-0" />
                      <span>{sourceUiState.message}</span>
                      {activeEpisode && (
                        <button type="button" className="zf-car-btn compact" onClick={() => void loadItemSources(activeEpisode.id, true)}>
                          <RefreshCw className="h-4 w-4" />
                          <span>重新搜索</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="zf-car-lines-row">
                      <div className="zf-car-seg-tabs" data-car-group="detail-tabs" data-car-group-type="row">
                        <button
                          type="button"
                          className={`zf-car-seg-tab quark${sourceTier === 'quark_premium' ? ' on' : ''}`}
                          onClick={() => { setSourceTier('quark_premium'); if (quarkSources[0]) setSelectedSourceId(quarkSources[0].id); }}
                        >
                          夸克高清 ({quarkSources.length})
                        </button>
                        <button
                          type="button"
                          className={`zf-car-seg-tab${sourceTier === 'standard' ? ' on' : ''}`}
                          onClick={() => { setSourceTier('standard'); if (standardSources[0]) setSelectedSourceId(standardSources[0].id); }}
                        >
                          标准线路 ({standardSources.length})
                        </button>
                        {activeEpisode && (
                          <button type="button" className="zf-car-seg-tab" disabled={sourcesLoading} onClick={() => void loadItemSources(activeEpisode.id, true)}>
                            <RefreshCw className={`h-4 w-4${sourcesLoading ? ' animate-spin' : ''}`} />
                            <span>刷新</span>
                          </button>
                        )}
                      </div>
                      <div className="zf-car-chip-row zf-car-lines-pills" data-car-group="detail-lines" data-car-group-type="row">
                        {displayedDetailSources.length === 0 ? (
                          <span className="zf-car-drawer-note">当前分类暂无兼容车机的线路</span>
                        ) : (
                          displayedDetailSources.map((src, idx) => {
                            const pill = formatCarSourcePill(src, idx);
                            const isOn = selectedSourceId === src.id;
                            return (
                              <button
                                key={src.id}
                                type="button"
                                data-car-active={isOn ? 'true' : undefined}
                                className={`zf-car-pill${src.source_tier === 'quark_premium' ? ' quark' : ''}${isOn ? ' on' : ''}`}
                                onClick={() => setSelectedSourceId(src.id)}
                              >
                                <span>{pill.title}</span>
                                {pill.meta && <small>{pill.meta}</small>}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {itemsResp && (itemsResp.seasons.length > 1 || ((itemsResp.pagination?.specials_count ?? 0) > 0 && itemsResp.seasons.length > 0) || (itemsResp.pagination?.total_pages ?? 1) > 1) && (
                  <div className="zf-car-chip-row" data-car-group="detail-pages" data-car-group-type="row">
                    {itemsResp.seasons.length > 1 && itemsResp.seasons.map((s) => (
                      <button key={`s-${s.season_number}`} type="button" className={`zf-car-pill${selectedSeason === s.season_number ? ' on' : ''}`} onClick={() => void loadDetailSeasonPage(detail.id, s.season_number, 1)}>
                        {s.title || `第 ${s.season_number} 季`}
                      </button>
                    ))}
                    {(itemsResp.pagination?.specials_count ?? 0) > 0 && itemsResp.seasons.length > 0 && (
                      <button type="button" className={`zf-car-pill${selectedSeason === 0 ? ' on' : ''}`} onClick={() => void loadDetailSeasonPage(detail.id, 0, 1)}>
                        特别篇 ({itemsResp.pagination?.specials_count})
                      </button>
                    )}
                    {itemsResp.pagination && itemsResp.pagination.total_pages > 1 && Array.from({ length: itemsResp.pagination.total_pages }, (_, idx) => {
                      const p = idx + 1;
                      const start = idx * itemsResp.pagination!.page_size + 1;
                      const end = Math.min(itemsResp.pagination!.total_items, (idx + 1) * itemsResp.pagination!.page_size);
                      return (
                        <button key={`p-${p}`} type="button" className={`zf-car-pill${episodePage === p ? ' on' : ''}`} onClick={() => void loadDetailSeasonPage(detail.id, selectedSeason, p)}>
                          {start}–{end} 集
                        </button>
                      );
                    })}
                  </div>
                )}

                {currentSeasonEpisodes.length > 1 && (
                  <div>
                    <div className="zf-car-row-head">
                      <h2>选集（共 {itemsResp?.pagination?.total_items ?? currentSeasonEpisodes.length} 集）</h2>
                      <span>点击即播</span>
                    </div>
                    <div className="zf-car-eps-grid" data-car-group="detail-eps" data-car-group-type="grid">
                      {currentSeasonEpisodes.map((ep) => {
                        const isOn = activeEpisode?.id === ep.id;
                        return (
                          <button
                            key={ep.id}
                            type="button"
                            data-car-active={isOn ? 'true' : undefined}
                            className={`zf-car-ep-btn${isOn ? ' on' : ''}${ep.quark_cached ? ' cached' : ''}`}
                            onClick={() => { setActiveEpisode(ep); setPlayerOpen(true); }}
                          >
                            {selectedSeason === 0 ? ep.title || `特别篇 ${ep.episode_number}` : `第 ${ep.episode_number} 集`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </main>

      {playerOpen && detail && activeEpisode && (
        <CarPlayerOverlay
          detail={detail}
          episodes={currentSeasonEpisodes.length > 0 ? currentSeasonEpisodes : [activeEpisode]}
          initialItem={activeEpisode}
          initialSourceId={selectedSourceId}
          initialTier={sourceTier}
          initialQuarkSources={quarkSources}
          initialStandardSources={standardSources}
          initialFilteredOutCount={filteredOutCount}
          onClose={() => { setPlayerOpen(false); if (user) { void loadHome(); if (tab === 'history') void loadHistory(); } }}
          onRequireQuarkBind={() => setBindOpen(true)}
          onEpisodeChanged={(ep) => setActiveEpisode(ep)}
          onToast={showToast}
        />
      )}

      <CarLoginOverlay
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSuccess={() => {
          setLoginOpen(false);
          void loadHome();
          if (tab === 'history') void loadHistory();
          if (tab === 'watchlist') void loadWatchlist();
          showToast('登录成功');
        }}
      />
      <CarQuarkBindOverlay open={bindOpen} onClose={() => setBindOpen(false)} />
      <CarDiagOverlay open={diagOpen} onClose={() => setDiagOpen(false)} />
      {toastMsg && <div className="zf-car-toast" role="status" aria-live="polite">{toastMsg}</div>}
    </div>
  );
}

export default CarModePage;
