import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Film,
  Home,
  Loader2,
  LogIn,
  LogOut,
  Monitor,
  Play,
  RefreshCw,
  Search,
  Smile,
  Sparkles,
  Tv,
  Zap,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { buildImageCandidates, formatEpisodeTag } from '../../lib/format';
import {
  getCategoryMeta,
  getGenreOptionsForCategory,
  REGION_OPTIONS,
  SORT_OPTIONS,
  type PrimaryCategoryKey,
} from '../../lib/taxonomy';
import { addSearchHistoryTerm, loadSearchHistory } from '../../lib/searchHistory';
import {
  computeCarQuarkBadge,
  formatCarClock,
  formatCarMediaTime,
  formatCarSourcePill,
  resolveCarDetailEpisodes,
  runCarDomArrowNavigation,
  type ArrowDirection,
} from '../../lib/carNav';
import { useAuth } from '../../contexts/AuthContext';
import { ResilientImage } from '../../components/MediaCard';
import type {
  ContinueWatchingItem,
  HomeResponse,
  MediaCard as MediaCardDto,
  MediaDetail,
  MediaItemsResponse,
  MediaSourceDto,
  PlayableItemDto,
  WatchlistItem,
} from '../../types/api';
import { CarDiagOverlay, CarLoginOverlay, CarQuarkBindOverlay } from './CarOverlays';
import { CarPlayerOverlay } from './CarPlayerOverlay';
import './car.css';

type CarPageKey = 'home' | 'search' | 'cat' | 'watchlist' | 'detail';

const HOT_SEARCH_TERMS = ['狂飙', '庆余年', '繁花', '漫长的季节', '海贼王', '奥本海默', '周处除三害', '哪吒'];

function CarPosterCard({
  title,
  posterUrl,
  rating,
  hasQuark,
  badgeBottom,
  progressPercent,
  onClick,
}: {
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  hasQuark?: boolean;
  badgeBottom?: string | null;
  progressPercent?: number | null;
  onClick: () => void;
}) {
  return (
    <button type="button" className="zf-car-card" onClick={onClick}>
      <div className="zf-car-card-poster">
        <div className="zf-car-card-poster-inner">
          <ResilientImage
            candidates={buildImageCandidates(posterUrl, null, 380)}
            alt={title}
            className="zf-car-poster-img"
            fallback={
              <div className="zf-car-poster-fallback">
                {title}
              </div>
            }
          />
          {hasQuark && <span className="zf-car-badge-tl">夸克</span>}
          {rating && rating > 0 ? (
            <span className="zf-car-badge-tr">★ {rating.toFixed(1)}</span>
          ) : null}
          {badgeBottom && <span className="zf-car-badge-bl">{badgeBottom}</span>}
          {typeof progressPercent === 'number' && progressPercent > 0 && (
            <div className="zf-car-progress-track">
              <div
                className="zf-car-progress-bar"
                style={{ width: `${Math.min(100, Math.max(4, Math.round(progressPercent)))}%` }}
              />
            </div>
          )}
        </div>
      </div>
      <div className="zf-car-card-title">{title}</div>
    </button>
  );
}

export function CarModePage() {
  const { user, preferences, cloudAccounts, isLoading: authLoading, logout } = useAuth();
  const navigate = useNavigate();

  const appRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [kbdMode, setKbdMode] = useState(false);
  const [clock, setClock] = useState(() => formatCarClock(new Date()));
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Overlays
  const [loginOpen, setLoginOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);

  // Page state
  const [page, setPage] = useState<CarPageKey>('home');
  const [prevPage, setPrevPage] = useState<CarPageKey>('home');
  const [activeCat, setActiveCat] = useState<PrimaryCategoryKey>('movie');

  // Home data
  const [homeData, setHomeData] = useState<HomeResponse | null>(null);
  const [homeLoading, setHomeLoading] = useState(false);

  // Search data
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MediaCardDto[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchExecutedQuery, setSearchExecutedQuery] = useState('');
  const [searchHistory, setSearchHistory] = useState<string[]>(() => loadSearchHistory(user?.id));

  // Category catalog data
  const [catSort, setCatSort] = useState('popularity');
  const [catRegion, setCatRegion] = useState('all');
  const [catGenre, setCatGenre] = useState('all');
  const [catItems, setCatItems] = useState<MediaCardDto[]>([]);
  const [catTotal, setCatTotal] = useState(0);
  const [catLoading, setCatLoading] = useState(false);
  const catOffsetRef = useRef(0);

  // Watchlist data
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);

  // Detail & episode state
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [itemsResp, setItemsResp] = useState<MediaItemsResponse | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [episodePage, setEpisodePage] = useState<number>(1);
  const [activeEpisode, setActiveEpisode] = useState<PlayableItemDto | null>(null);
  const [quarkSources, setQuarkSources] = useState<MediaSourceDto[]>([]);
  const [standardSources, setStandardSources] = useState<MediaSourceDto[]>([]);
  const [sourceTier, setSourceTier] = useState<'quark_premium' | 'standard'>('quark_premium');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);

  // Player overlay
  const [playerOpen, setPlayerOpen] = useState(false);

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), ms);
  }, []);

  // Clock & network listeners
  useEffect(() => {
    const tick = () => setClock(formatCarClock(new Date()));
    tick();
    const t = window.setInterval(tick, 15_000);
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    setSearchHistory(loadSearchHistory(user?.id));
  }, [user?.id]);

  // Load home (supports both guest and signed-in browsing)
  const loadHome = useCallback(async () => {
    setHomeLoading(true);
    try {
      const data = await api.getHome(preferences.preferred_region, preferences.preferred_locale);
      setHomeData(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setLoginOpen(true);
      } else {
        showToast('加载首页失败，请检查网络');
      }
    } finally {
      setHomeLoading(false);
    }
  }, [preferences.preferred_locale, preferences.preferred_region, showToast]);

  useEffect(() => {
    if (!authLoading && page === 'home' && !homeData) {
      void loadHome();
    }
  }, [authLoading, page, homeData, loadHome]);

  // Load watchlist
  const loadWatchlist = useCallback(async () => {
    if (!user) return;
    setWatchlistLoading(true);
    try {
      const items = await api.getWatchlist();
      setWatchlist(items);
    } catch {
      showToast('加载收藏列表失败');
    } finally {
      setWatchlistLoading(false);
    }
  }, [showToast, user]);

  useEffect(() => {
    if (user && page === 'watchlist') {
      void loadWatchlist();
    }
  }, [user, page, loadWatchlist]);

  // Load category catalog
  const loadCategory = useCallback(
    async (
      cat: PrimaryCategoryKey,
      opts: { sort: string; region: string; genre: string; append?: boolean },
    ) => {
      if (!user) return;
      setCatLoading(true);
      const offset = opts.append ? catOffsetRef.current : 0;
      try {
        const res = await api.getCatalog({
          category: cat,
          sort: opts.sort,
          region: opts.region,
          genre: opts.genre,
          limit: 24,
          offset,
        });
        const incoming = res.items ?? [];
        setCatItems((prev) => (opts.append ? [...prev, ...incoming] : incoming));
        setCatTotal(res.total ?? incoming.length);
        catOffsetRef.current = offset + incoming.length;
      } catch {
        showToast('加载分类片单失败');
      } finally {
        setCatLoading(false);
      }
    },
    [showToast, user],
  );

  useEffect(() => {
    if (user && page === 'cat') {
      catOffsetRef.current = 0;
      void loadCategory(activeCat, {
        sort: catSort,
        region: catRegion,
        genre: catGenre,
        append: false,
      });
    }
  }, [user, page, activeCat, catSort, catRegion, catGenre, loadCategory]);

  // Auto-load more category items when scrolling near bottom
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || page !== 'cat') return;
    const onScroll = () => {
      if (catLoading || catItems.length >= catTotal) return;
      if (stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 260) {
        void loadCategory(activeCat, {
          sort: catSort,
          region: catRegion,
          genre: catGenre,
          append: true,
        });
      }
    };
    stage.addEventListener('scroll', onScroll, { passive: true });
    return () => stage.removeEventListener('scroll', onScroll);
  }, [activeCat, catGenre, catItems.length, catLoading, catRegion, catSort, catTotal, loadCategory, page]);

  // Execute search
  const runSearch = useCallback(
    async (term: string) => {
      const q = term.trim();
      if (!q) return;
      if (!user) {
        setLoginOpen(true);
        return;
      }
      setSearchQuery(q);
      setSearchExecutedQuery(q);
      setSearchHistory((prev) => addSearchHistoryTerm(q, prev, user.id));
      setSearchLoading(true);
      try {
        const res = await api.search({ q, locale: preferences.preferred_locale });
        setSearchResults(res.items ?? []);
      } catch {
        showToast('搜索失败，请重试');
      } finally {
        setSearchLoading(false);
      }
    },
    [preferences.preferred_locale, showToast, user],
  );

  // Load sources for active episode
  const loadItemSources = useCallback(
    async (itemId: string, refresh = false) => {
      setSourcesLoading(true);
      try {
        const res = await api.getItemSources(itemId, refresh);
        const qList = res.quark_sources ?? [];
        const sList = res.standard_sources ?? [];
        setQuarkSources(qList);
        setStandardSources(sList);
        if (qList.length > 0) {
          setSourceTier('quark_premium');
          setSelectedSourceId(qList[0].id);
        } else if (sList.length > 0) {
          setSourceTier('standard');
          setSelectedSourceId(sList[0].id);
        } else {
          setSelectedSourceId(null);
        }
      } catch {
        setQuarkSources([]);
        setStandardSources([]);
        setSelectedSourceId(null);
      } finally {
        setSourcesLoading(false);
      }
    },
    [],
  );

  // Open detail view for any media item
  const openDetail = useCallback(
    async (mediaId: string, preferredItemId?: string | null) => {
      if (!user) {
        setLoginOpen(true);
        return;
      }
      if (page !== 'detail') setPrevPage(page);
      setPage('detail');
      setDetailLoading(true);
      setDetail(null);
      setItemsResp(null);
      setActiveEpisode(null);
      setQuarkSources([]);
      setStandardSources([]);
      setSelectedSourceId(null);
      stageRef.current?.scrollTo({ top: 0 });

      try {
        const [d, items] = await Promise.all([
          api.getMediaDetail(mediaId, preferences.preferred_locale),
          api.getMediaItems(mediaId, {
            page: 1,
            page_size: 50,
            order: 'asc',
            locate_item_id: preferredItemId ?? undefined,
          }),
        ]);
        setDetail(d);
        setItemsResp(items);
        const requestedSeason =
          items.pagination?.season_number ??
          (items.seasons.length > 0 ? items.seasons[0].season_number : 0);
        setEpisodePage(items.pagination?.page ?? 1);

        const resolved = resolveCarDetailEpisodes(d, items, requestedSeason, preferredItemId);
        setSelectedSeason(resolved.resolvedSeason);
        setActiveEpisode(resolved.initialEpisode);
        if (resolved.initialEpisode) {
          void loadItemSources(resolved.initialEpisode.id, false);
        }
      } catch {
        showToast('加载影片详情失败');
      } finally {
        setDetailLoading(false);
      }
    },
    [loadItemSources, page, preferences.preferred_locale, showToast, user],
  );

  // Auto-recheck once after background PanSou hydration if initial probe returned 0 Quark sources
  useEffect(() => {
    if (page !== 'detail' || !activeEpisode || sourcesLoading || quarkSources.length > 0) return;
    const t = window.setTimeout(() => {
      void loadItemSources(activeEpisode.id, false);
    }, 4500);
    return () => window.clearTimeout(t);
  }, [page, activeEpisode, sourcesLoading, quarkSources.length, loadItemSources]);

  // Switch season or 50-episode page inside Detail
  const loadDetailSeasonPage = useCallback(
    async (mediaId: string, season: number, pageNum: number) => {
      try {
        const res = await api.getMediaItems(mediaId, {
          season,
          page: pageNum,
          page_size: 50,
          order: 'asc',
        });
        setItemsResp(res);
        const resolved = resolveCarDetailEpisodes(detail, res, season, null);
        setSelectedSeason(resolved.resolvedSeason);
        setEpisodePage(pageNum);
        if (resolved.initialEpisode) {
          setActiveEpisode(resolved.initialEpisode);
          void loadItemSources(resolved.initialEpisode.id, false);
        }
      } catch {
        showToast('切换分集页失败');
      }
    },
    [detail, loadItemSources, showToast],
  );

  const toggleDetailWatchlist = useCallback(async () => {
    if (!detail) return;
    try {
      if (detail.watchlist_status) {
        await api.removeWatchlist(detail.id);
        setDetail((prev) => (prev ? { ...prev, watchlist_status: null } : prev));
        showToast('已移出我的收藏');
      } else {
        await api.upsertWatchlist(detail.id, 'want_to_watch');
        setDetail((prev) => (prev ? { ...prev, watchlist_status: 'want_to_watch' } : prev));
        showToast('已加入我的收藏');
      }
    } catch {
      showToast('更新收藏状态失败');
    }
  }, [detail, showToast]);

  // Global D-pad / Keyboard spatial navigation & touch mode detector
  useEffect(() => {
    const onPointer = () => setKbdMode(false);
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea';

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (inInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
        // Let <video> handle Left/Right seek inside player
        if (tag === 'video' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
        setKbdMode(true);
        if (appRef.current && runCarDomArrowNavigation(appRef.current, e.key as ArrowDirection)) {
          e.preventDefault();
        }
        return;
      }

      if (e.key === 'Tab') {
        setKbdMode(true);
        return;
      }

      if ((e.key === 'Escape' || e.key === 'Backspace') && !inInput) {
        if (playerOpen) return; // CarPlayerOverlay owns Escape
        if (diagOpen) {
          e.preventDefault();
          setDiagOpen(false);
          return;
        }
        if (bindOpen) {
          e.preventDefault();
          setBindOpen(false);
          return;
        }
        if (loginOpen) {
          e.preventDefault();
          setLoginOpen(false);
          return;
        }
        if (page === 'detail') {
          e.preventDefault();
          setPage(prevPage);
        }
      }
    };

    window.addEventListener('pointerdown', onPointer, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [bindOpen, diagOpen, loginOpen, page, playerOpen, prevPage]);

  const quarkBadge = useMemo(() => computeCarQuarkBadge(cloudAccounts), [cloudAccounts]);

  const currentSeasonEpisodes: PlayableItemDto[] = useMemo(
    () => resolveCarDetailEpisodes(detail, itemsResp, selectedSeason, activeEpisode?.id ?? null).episodes,
    [detail, itemsResp, selectedSeason, activeEpisode?.id],
  );

  const displayedDetailSources = sourceTier === 'quark_premium' ? quarkSources : standardSources;
  const catMeta = getCategoryMeta(activeCat);
  const catGenreOptions = useMemo(() => getGenreOptionsForCategory(activeCat), [activeCat]);

  const selectRailPage = (nextPage: CarPageKey, cat?: PrimaryCategoryKey) => {
    if (cat) {
      setActiveCat(cat);
      setCatGenre('all');
    }
    setPage(nextPage);
    stageRef.current?.scrollTo({ top: 0 });
    if (nextPage === 'search') {
      window.setTimeout(() => searchInputRef.current?.focus(), 60);
    }
  };

  return (
    <div ref={appRef} className={`zf-car-app${kbdMode ? ' zf-car-kbd' : ''}`}>
      {/* ── 顶部玻璃状态条：全部挤在左侧（驾驶者顺手区） ── */}
      <header className="zf-car-statusbar">
        <div className="zf-car-clock">{clock}</div>
        <div className="zf-car-stat">
          <i className={`zf-car-led${online ? '' : ' off'}`} />
          <span>{online ? '网络正常' : '离线'}</span>
        </div>
        <div className="zf-car-stat zf-car-stat-user">
          <span>{authLoading ? '读取账号…' : user ? user.display_name || user.username : '未登录'}</span>
        </div>

        <div
          className="zf-car-topbar-actions"
          data-car-group="status"
          data-car-zone="status"
          data-car-group-type="row"
        >
          {user ? (
            <>
              <button
                type="button"
                className={`zf-car-chip ${
                  quarkBadge.tone === 'ready'
                    ? 'qk-ready'
                    : quarkBadge.tone === 'partial'
                      ? 'qk-partial'
                      : 'qk-pulse'
                }`}
                onClick={() => setBindOpen(true)}
              >
                <Zap className="h-4 w-4" />
                {quarkBadge.label}
              </button>
              <button
                type="button"
                className="zf-car-chip"
                onClick={async () => {
                  await logout();
                  setHomeData(null);
                  setLoginOpen(true);
                  showToast('已退出登录');
                }}
              >
                <LogOut className="h-4 w-4" />
                登出
              </button>
            </>
          ) : (
            <button type="button" className="zf-car-chip primary" onClick={() => setLoginOpen(true)}>
              <LogIn className="h-4 w-4" />
              登录
            </button>
          )}

          <button
            type="button"
            className="zf-car-icon-btn"
            aria-label="车机诊断"
            title="车机诊断"
            onClick={() => setDiagOpen(true)}
          >
            <Activity className="h-5 w-5" />
          </button>

          <button
            type="button"
            className="zf-car-chip"
            onClick={() => navigate('/')}
            title="返回桌面网页版"
          >
            <Monitor className="h-4 w-4" />
            网页版
          </button>
        </div>

        <div className="zf-car-grow" />
      </header>

      <div className="zf-car-shell">
        {/* ── 左侧驾驶者控制带 ── */}
        <nav
          className="zf-car-rail"
          data-car-group="rail"
          data-car-zone="rail"
          data-car-group-type="row"
        >
          <button
            type="button"
            className={`zf-car-nav${page === 'home' ? ' on' : ''}`}
            data-car-active={page === 'home' ? 'true' : undefined}
            onClick={() => selectRailPage('home')}
          >
            <Home />
            <span>首页</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'search' ? ' on' : ''}`}
            data-car-active={page === 'search' ? 'true' : undefined}
            onClick={() => selectRailPage('search')}
          >
            <Search />
            <span>搜索</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'cat' && activeCat === 'movie' ? ' on' : ''}`}
            data-car-active={page === 'cat' && activeCat === 'movie' ? 'true' : undefined}
            onClick={() => selectRailPage('cat', 'movie')}
          >
            <Film />
            <span>电影</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'cat' && activeCat === 'series' ? ' on' : ''}`}
            data-car-active={page === 'cat' && activeCat === 'series' ? 'true' : undefined}
            onClick={() => selectRailPage('cat', 'series')}
          >
            <Tv />
            <span>剧集</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'cat' && activeCat === 'anime' ? ' on' : ''}`}
            data-car-active={page === 'cat' && activeCat === 'anime' ? 'true' : undefined}
            onClick={() => selectRailPage('cat', 'anime')}
          >
            <Smile />
            <span>动漫</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'cat' && activeCat === 'variety' ? ' on' : ''}`}
            data-car-active={page === 'cat' && activeCat === 'variety' ? 'true' : undefined}
            onClick={() => selectRailPage('cat', 'variety')}
          >
            <Sparkles />
            <span>综艺</span>
          </button>
          <button
            type="button"
            className={`zf-car-nav${page === 'watchlist' ? ' on' : ''}`}
            data-car-active={page === 'watchlist' ? 'true' : undefined}
            onClick={() => selectRailPage('watchlist')}
          >
            <Bookmark />
            <span>收藏</span>
          </button>
        </nav>

        {/* ── 右侧主内容舞台 ── */}
        <main ref={stageRef} className="zf-car-stage">
          {/* 1. 首页：无巨型横幅，首屏直接展示大海报行 */}
          {page === 'home' && (
            <section>
              <div className="zf-car-heading">
                <h1>选一部，慢慢看</h1>
                <span className="zf-car-heading-brand">ZhenFlow · 车机影院</span>
              </div>

              {homeLoading && !homeData ? (
                <div className="flex items-center gap-3 py-16 text-slate-400">
                  <Loader2 className="h-8 w-8 animate-spin text-[#6E8EFB]" />
                  <span>正在加载影院片单…</span>
                </div>
              ) : (
                <div className="zf-car-rows">
                  {homeData && homeData.continue_watching.length > 0 && (
                    <div>
                      <div className="zf-car-row-head">
                        <h3>最近播放 · 继续观看</h3>
                        <span>点击直接进入选集续播</span>
                      </div>
                      <div
                        className="zf-car-row-track"
                        data-car-group="home-continue"
                        data-car-group-type="row"
                      >
                        {homeData.continue_watching.map((cw: ContinueWatchingItem) => (
                          <CarPosterCard
                            key={`${cw.media_id}-${cw.item_id}`}
                            title={cw.title}
                            posterUrl={cw.poster_url}
                            badgeBottom={
                              cw.kind === 'series'
                                ? formatEpisodeTag(cw.kind, cw.season_number, cw.episode_number)
                                : formatCarMediaTime(cw.position_ms / 1000)
                            }
                            progressPercent={cw.progress_percent}
                            onClick={() => void openDetail(cw.media_id, cw.item_id)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {(homeData?.sections ?? [])
                    .filter((sec) => sec.items && sec.items.length > 0)
                    .map((sec) => (
                      <div key={sec.key}>
                        <div className="zf-car-row-head">
                          <h3>{sec.title}</h3>
                          <span>{sec.items.length} 部</span>
                        </div>
                        <div
                          className="zf-car-row-track"
                          data-car-group={`home-${sec.key}`}
                          data-car-group-type="row"
                        >
                          {sec.items.map((item) => (
                            <CarPosterCard
                              key={item.id}
                              title={item.title}
                              posterUrl={item.poster_url}
                              rating={item.douban_rating ?? item.vote_average}
                              hasQuark={item.quark_source_count > 0}
                              badgeBottom={
                                item.kind === 'series' && item.main_episode_count > 1
                                  ? `共 ${item.main_episode_count} 集`
                                  : item.release_year
                                    ? String(item.release_year)
                                    : null
                              }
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

          {/* 2. 搜索页：主搜索按钮靠左 + 输入框吃满右侧 */}
          {page === 'search' && (
            <section>
              <div className="zf-car-heading">
                <h1>找一部想看的</h1>
                <span className="zf-car-heading-brand">支持片名 / 导演 / 演员 / 拼音首字母</span>
              </div>

              <form
                className="zf-car-searchbar"
                data-car-group="car-searchbar"
                data-car-group-type="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runSearch(searchQuery);
                }}
              >
                <button type="submit" className="zf-car-btn primary" disabled={searchLoading}>
                  {searchLoading ? <Loader2 className="h-6 w-6 animate-spin" /> : <Search className="h-6 w-6" />}
                  搜索
                </button>
                <input
                  ref={searchInputRef}
                  type="search"
                  className="zf-car-input"
                  inputMode="search"
                  enterKeyHint="search"
                  placeholder="输入片名、演员或首字母（如 xjcy）后按回车"
                  autoComplete="off"
                  spellCheck={false}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </form>

              <div className="zf-car-chip-row" data-car-group="car-hot" data-car-group-type="row">
                {[...new Set([...searchHistory.slice(0, 5), ...HOT_SEARCH_TERMS])].map((term) => (
                  <button
                    key={term}
                    type="button"
                    className={`zf-car-pill${searchExecutedQuery === term ? ' on' : ''}`}
                    onClick={() => void runSearch(term)}
                  >
                    {term}
                  </button>
                ))}
              </div>

              {searchExecutedQuery && (
                <div className="zf-car-info-bar">
                  {searchLoading
                    ? `正在搜索「${searchExecutedQuery}」…`
                    : `「${searchExecutedQuery}」共找到 ${searchResults.length} 部影片`}
                </div>
              )}

              <div className="zf-car-grid" data-car-group="car-results" data-car-group-type="grid">
                {searchResults.map((item) => (
                  <CarPosterCard
                    key={item.id}
                    title={item.title}
                    posterUrl={item.poster_url}
                    rating={item.douban_rating ?? item.vote_average}
                    hasQuark={item.quark_source_count > 0}
                    badgeBottom={item.release_year ? String(item.release_year) : null}
                    onClick={() => void openDetail(item.id)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* 3. 分类页：单行紧凑筛选 + 大海报网格 + 自动懒加载 */}
          {page === 'cat' && (
            <section>
              <div className="zf-car-heading">
                <h1>{catMeta.label}</h1>
                <span className="zf-car-heading-brand">
                  共 {catTotal} 部 · {catMeta.tagline}
                </span>
              </div>

              <div className="zf-car-cat-filters">
                <div className="zf-car-chip-row" data-car-group="cat-sort-region" data-car-group-type="row">
                  {SORT_OPTIONS.map((opt) => (
                    <button
                      key={`sort-${opt.value}`}
                      type="button"
                      className={`zf-car-pill${catSort === opt.value ? ' on' : ''}`}
                      onClick={() => setCatSort(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                  {REGION_OPTIONS.slice(0, 6).map((opt) => (
                    <button
                      key={`reg-${opt.value}`}
                      type="button"
                      className={`zf-car-pill${catRegion === opt.value ? ' on' : ''}`}
                      onClick={() => setCatRegion(opt.value)}
                    >
                      {opt.value === 'all' ? '全部地区' : opt.label}
                    </button>
                  ))}
                </div>

                <div className="zf-car-chip-row" data-car-group="cat-genre" data-car-group-type="row">
                  {catGenreOptions.map((opt) => (
                    <button
                      key={`genre-${opt.value}`}
                      type="button"
                      className={`zf-car-pill${catGenre === opt.value ? ' on' : ''}`}
                      onClick={() => setCatGenre(opt.value)}
                    >
                      {opt.value === 'all' ? '全部类型' : opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="zf-car-grid" data-car-group="car-catgrid" data-car-group-type="grid">
                {catItems.map((item) => (
                  <CarPosterCard
                    key={item.id}
                    title={item.title}
                    posterUrl={item.poster_url}
                    rating={item.douban_rating ?? item.vote_average}
                    hasQuark={item.quark_source_count > 0}
                    badgeBottom={
                      item.kind === 'series' && item.main_episode_count > 1
                        ? `共 ${item.main_episode_count} 集`
                        : item.release_year
                          ? String(item.release_year)
                          : null
                    }
                    onClick={() => void openDetail(item.id)}
                  />
                ))}
              </div>

              <div className="zf-car-more-wrap" data-car-group="car-catmore" data-car-group-type="row">
                {catLoading ? (
                  <div className="flex items-center gap-3 text-slate-400">
                    <Loader2 className="h-6 w-6 animate-spin text-[#6E8EFB]" />
                    <span>加载中…</span>
                  </div>
                ) : catItems.length < catTotal ? (
                  <button
                    type="button"
                    className="zf-car-btn"
                    onClick={() =>
                      void loadCategory(activeCat, {
                        sort: catSort,
                        region: catRegion,
                        genre: catGenre,
                        append: true,
                      })
                    }
                  >
                    加载更多（已显示 {catItems.length} / {catTotal}）
                  </button>
                ) : null}
              </div>
            </section>
          )}

          {/* 4. 我的收藏 */}
          {page === 'watchlist' && (
            <section>
              <div className="zf-car-heading">
                <h1>我的收藏</h1>
                <span className="zf-car-heading-brand">全端云同步 · 共 {watchlist.length} 部</span>
              </div>

              {watchlistLoading ? (
                <div className="flex items-center gap-3 py-12 text-slate-400">
                  <Loader2 className="h-7 w-7 animate-spin text-[#6E8EFB]" />
                  <span>加载收藏片单…</span>
                </div>
              ) : watchlist.length === 0 ? (
                <div className="zf-car-info-bar">还没有收藏影片，打开任意影片点击收藏即可同步到这里</div>
              ) : (
                <div className="zf-car-grid" data-car-group="car-watchlist" data-car-group-type="grid">
                  {watchlist.map((item) => (
                    <CarPosterCard
                      key={item.id}
                      title={item.title}
                      posterUrl={item.poster_url}
                      rating={item.douban_rating ?? item.vote_average}
                      hasQuark={item.quark_source_count > 0}
                      badgeBottom={item.release_year ? String(item.release_year) : null}
                      onClick={() => void openDetail(item.id)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 5. 选集详情页 */}
          {page === 'detail' && (
            <section className="zf-car-detail">
              {detailLoading || !detail ? (
                <div className="flex items-center gap-3 py-16 text-slate-400">
                  <Loader2 className="h-8 w-8 animate-spin text-[#6E8EFB]" />
                  <span>正在加载影片与片源信息…</span>
                </div>
              ) : (
                <>
                  <div className="zf-car-detail-head">
                    <div className="zf-car-detail-poster">
                      <ResilientImage
                        candidates={buildImageCandidates(detail.poster_url, null, 240)}
                        alt={detail.title}
                        className="h-full w-full object-cover"
                        fallback={null}
                      />
                    </div>
                    <div className="zf-car-detail-meta">
                      <h2>{detail.title}</h2>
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
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      <div
                        className="zf-car-detail-actions"
                        data-car-group="detail-head"
                        data-car-group-type="row"
                      >
                        <button
                          type="button"
                          className="zf-car-btn primary"
                          disabled={!activeEpisode}
                          onClick={() => setPlayerOpen(true)}
                        >
                          <Play className="h-6 w-6 fill-white" />
                          {detail.continue_state
                            ? `继续播放 ${
                                detail.kind === 'series'
                                  ? formatEpisodeTag(
                                      detail.kind,
                                      detail.continue_state.season_number,
                                      detail.continue_state.episode_number,
                                    )
                                  : formatCarMediaTime(detail.continue_state.position_ms / 1000)
                              }`
                            : '立即播放'}
                        </button>
                        <button
                          type="button"
                          className="zf-car-btn"
                          onClick={() => void toggleDetailWatchlist()}
                        >
                          {detail.watchlist_status ? (
                            <BookmarkCheck className="h-6 w-6 text-emerald-400" />
                          ) : (
                            <Bookmark className="h-6 w-6" />
                          )}
                          {detail.watchlist_status ? '已收藏' : '收藏'}
                        </button>
                        <button
                          type="button"
                          className="zf-car-btn"
                          onClick={() => setPage(prevPage)}
                        >
                          <ArrowLeft className="h-6 w-6" />
                          返回
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 双层选源条：夸克直连 vs 稳定线路 */}
                  <div className="zf-car-lines-row">
                    <div
                      className="zf-car-seg-tabs"
                      data-car-group="detail-tabs"
                      data-car-group-type="row"
                    >
                      <button
                        type="button"
                        className={`zf-car-seg-tab quark${sourceTier === 'quark_premium' ? ' on' : ''}`}
                        onClick={() => {
                          setSourceTier('quark_premium');
                          if (quarkSources[0]) setSelectedSourceId(quarkSources[0].id);
                        }}
                      >
                        💎 夸克直连 ({quarkSources.length})
                      </button>
                      <button
                        type="button"
                        className={`zf-car-seg-tab${sourceTier === 'standard' ? ' on' : ''}`}
                        onClick={() => {
                          setSourceTier('standard');
                          if (standardSources[0]) setSelectedSourceId(standardSources[0].id);
                        }}
                      >
                        ⚡ 稳定线路 ({standardSources.length})
                      </button>
                      {activeEpisode && (
                        <button
                          type="button"
                          className="zf-car-seg-tab"
                          disabled={sourcesLoading}
                          onClick={() => void loadItemSources(activeEpisode.id, true)}
                        >
                          <RefreshCw className={`inline h-4 w-4${sourcesLoading ? ' animate-spin' : ''}`} />{' '}
                          刷新
                        </button>
                      )}
                    </div>

                    <div
                      className="zf-car-chip-row"
                      style={{ flex: '1 1 0', paddingBottom: 0 }}
                      data-car-group="detail-lines"
                      data-car-group-type="row"
                    >
                      {sourcesLoading ? (
                        <span style={{ color: 'var(--car-muted)', fontSize: 18 }}>正在探测片源…</span>
                      ) : displayedDetailSources.length === 0 ? (
                        <span style={{ color: 'var(--car-muted)', fontSize: 18 }}>
                          该分类暂无线路，可切换到另一线路或点刷新
                        </span>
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

                  {/* 多季切换 + 番外 + 50 集分页标签 */}
                  {itemsResp &&
                    (itemsResp.seasons.length > 1 ||
                      (itemsResp.pagination?.specials_count ?? 0) > 0 && itemsResp.seasons.length > 0 ||
                      (itemsResp.pagination?.total_pages ?? 1) > 1) && (
                      <div className="zf-car-chip-row" data-car-group="detail-pages" data-car-group-type="row">
                        {itemsResp.seasons.length > 1 &&
                          itemsResp.seasons.map((s) => (
                            <button
                              key={`season-${s.season_number}`}
                              type="button"
                              className={`zf-car-pill${selectedSeason === s.season_number ? ' on' : ''}`}
                              onClick={() => void loadDetailSeasonPage(detail.id, s.season_number, 1)}
                            >
                              {s.title || `第 ${s.season_number} 季`}
                            </button>
                          ))}
                        {(itemsResp.pagination?.specials_count ?? 0) > 0 && itemsResp.seasons.length > 0 && (
                          <button
                            key="season-0"
                            type="button"
                            className={`zf-car-pill${selectedSeason === 0 ? ' on' : ''}`}
                            onClick={() => void loadDetailSeasonPage(detail.id, 0, 1)}
                          >
                            番外 / 特别篇 ({itemsResp.pagination?.specials_count})
                          </button>
                        )}
                        {itemsResp.pagination &&
                          itemsResp.pagination.total_pages > 1 &&
                          Array.from({ length: itemsResp.pagination.total_pages }, (_, idx) => {
                            const p = idx + 1;
                            const start = idx * itemsResp.pagination!.page_size + 1;
                            const end = Math.min(
                              itemsResp.pagination!.total_items,
                              (idx + 1) * itemsResp.pagination!.page_size,
                            );
                            return (
                              <button
                                key={`page-${p}`}
                                type="button"
                                className={`zf-car-pill${episodePage === p ? ' on' : ''}`}
                                onClick={() => void loadDetailSeasonPage(detail.id, selectedSeason, p)}
                              >
                                {start}–{end} 集
                              </button>
                            );
                          })}
                      </div>
                    )}

                  {/* 选集矩阵（点击直接拉起 3:7 车机播放器） */}
                  <div className="zf-car-eps-head">
                    <span>
                      {detail.kind === 'series'
                        ? `选集列表（共 ${itemsResp?.pagination?.total_items ?? currentSeasonEpisodes.length} 集）`
                        : '正片'}
                    </span>
                    <span>
                      {detail.kind === 'series'
                        ? '点击任意一集立即进入 3:7 车机播放'
                        : '点击下方立即进入 3:7 车机播放'}
                    </span>
                  </div>

                  {currentSeasonEpisodes.length === 0 ? (
                    <div className="zf-car-empty-eps">
                      <span>暂未获取到可播分集</span>
                      <button
                        type="button"
                        className="zf-car-btn"
                        onClick={() => void openDetail(detail.id, activeEpisode?.id ?? null)}
                      >
                        <RefreshCw className="h-5 w-5" />
                        重新加载
                      </button>
                    </div>
                  ) : detail.kind === 'movie' && currentSeasonEpisodes.length === 1 ? (
                    <div className="zf-car-movie-play-row" data-car-group="detail-eps" data-car-group-type="row">
                      <button
                        type="button"
                        data-car-active="true"
                        className="zf-car-ep-btn on zf-car-movie-ep-btn"
                        onClick={() => {
                          setActiveEpisode(currentSeasonEpisodes[0]);
                          setPlayerOpen(true);
                        }}
                      >
                        <Play className="h-5 w-5 fill-white" />
                        <span>
                          {detail.continue_state
                            ? `继续播放正片 · ${formatCarMediaTime(detail.continue_state.position_ms / 1000)}`
                            : `立即播放正片 · ${detail.title}`}
                        </span>
                      </button>
                    </div>
                  ) : (
                    <div className="zf-car-eps-grid" data-car-group="detail-eps" data-car-group-type="grid">
                      {currentSeasonEpisodes.map((ep) => {
                        const isOn = activeEpisode?.id === ep.id;
                        return (
                          <button
                            key={ep.id}
                            type="button"
                            data-car-active={isOn ? 'true' : undefined}
                            className={`zf-car-ep-btn${isOn ? ' on' : ''}${ep.quark_cached ? ' cached' : ''}`}
                            onClick={() => {
                              setActiveEpisode(ep);
                              setPlayerOpen(true);
                            }}
                          >
                            {detail.kind === 'series'
                              ? selectedSeason === 0
                                ? ep.title || `特别篇 ${ep.episode_number}`
                                : `第 ${ep.episode_number} 集`
                              : ep.title || '播放正片'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </main>
      </div>

      {/* 3:7 分屏零黑边车机播放器 */}
      {playerOpen && detail && activeEpisode && (
        <CarPlayerOverlay
          detail={detail}
          episodes={currentSeasonEpisodes.length > 0 ? currentSeasonEpisodes : [activeEpisode]}
          initialItem={activeEpisode}
          initialSourceId={selectedSourceId}
          initialTier={sourceTier}
          onClose={() => {
            setPlayerOpen(false);
            void loadHome();
          }}
          onRequireQuarkBind={() => setBindOpen(true)}
          onEpisodeChanged={(ep) => setActiveEpisode(ep)}
          onToast={showToast}
        />
      )}

      {/* 车机内登录 / 双码夸克绑定 / 硬件诊断面板 */}
      <CarLoginOverlay
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSuccess={() => {
          setLoginOpen(false);
          setHomeData(null);
          showToast('登录成功，欢迎进入 ZhenFlow 车机影院');
        }}
      />
      <CarQuarkBindOverlay open={bindOpen} onClose={() => setBindOpen(false)} />
      <CarDiagOverlay open={diagOpen} onClose={() => setDiagOpen(false)} />

      {toastMsg && (
        <div className="zf-car-toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </div>
  );
}

export default CarModePage;
