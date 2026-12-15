import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Compass, Loader2, RefreshCw, RotateCcw, Shuffle, SlidersHorizontal } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import {
  buildHomeScopeKey,
  getCurrentHourBucket,
  msUntilNextHour,
  resolveDiscoverVisitSeed,
} from '../lib/homeFeed';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  ALL_CATALOG_CATEGORIES,
  getCategoryMeta,
  getGenreOptionsForCategory,
  normalizeCatalogCategory,
  REGION_OPTIONS,
  SORT_OPTIONS,
  YEAR_OPTIONS,
  type CatalogCategoryKey,
  type FilterOption,
} from '../lib/taxonomy';
import { PosterMediaCard } from '../components/MediaCard';
import type { MediaCard } from '../types/api';

const PAGE_SIZE = 24;

const PLATFORM_OPTIONS: FilterOption[] = [
  { value: '', label: '全部平台' },
  { value: 'netflix', label: 'Netflix' },
  { value: 'apple-tv-plus', label: 'Apple TV+' },
  { value: 'disney-plus', label: 'Disney+' },
  { value: 'max', label: 'Max' },
  { value: 'prime-video', label: 'Prime Video' },
];

function FilterRow({
  label,
  options,
  active,
  onSelect,
}: {
  label: string;
  options: FilterOption[];
  active: string;
  onSelect: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
      <span className="w-12 flex-shrink-0 pt-1 text-[11px] font-bold tracking-wider text-slate-500">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {options.map((opt) => {
          const isOn = active === opt.value;
          return (
            <button
              key={opt.value || '__empty'}
              type="button"
              onClick={() => onSelect(opt.value)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                isOn
                  ? 'bg-white text-[#08090C] shadow-sm'
                  : 'border border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:bg-white/10 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DiscoverPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const category: CatalogCategoryKey = normalizeCatalogCategory(searchParams.get('category'));
  const region = searchParams.get('region') || 'all';
  const genre = searchParams.get('genre') || 'all';
  const year = searchParams.get('year') || 'all';
  const platform = searchParams.get('platform') || '';
  const sort = searchParams.get('sort') || 'popularity';
  const isRandomizedSort = sort === 'popularity';

  const [hourBucket, setHourBucket] = useState<number>(() => getCurrentHourBucket());
  const scopeKey = buildHomeScopeKey(user?.id, hourBucket);
  const [discoverSeed, setDiscoverSeed] = useState<string>(() => resolveDiscoverVisitSeed(scopeKey));

  useEffect(() => {
    setDiscoverSeed(resolveDiscoverVisitSeed(scopeKey));
  }, [scopeKey]);

  // Automatically roll into a fresh ordering at the top of every hour & on returning to an old tab
  useEffect(() => {
    let timerId: number | null = null;
    const scheduleNextHour = () => {
      timerId = window.setTimeout(() => {
        setHourBucket(getCurrentHourBucket());
        scheduleNextHour();
      }, msUntilNextHour());
    };
    scheduleNextHour();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const cur = getCurrentHourBucket();
        setHourBucket((prev) => (prev === cur ? prev : cur));
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const catMeta = getCategoryMeta(category);
  useDocumentTitle(`${catMeta.label} · 片库`);
  const genreOptions = useMemo(() => getGenreOptionsForCategory(category), [category]);
  const scrollStorageKey = `zf_discover_scroll:${searchParams.toString() || 'default'}`;

  const activeFilterChips = useMemo(() => {
    const chips: string[] = [];
    const findLabel = (opts: FilterOption[], val: string) => opts.find((o) => o.value === val)?.label;
    if (sort !== 'popularity') chips.push(findLabel(SORT_OPTIONS, sort) || sort);
    if (year !== 'all') chips.push(findLabel(YEAR_OPTIONS, year) || year);
    if (region !== 'all') chips.push(findLabel(REGION_OPTIONS, region) || region);
    if (genre !== 'all') chips.push(findLabel(genreOptions, genre) || genre);
    if (platform) chips.push(findLabel(PLATFORM_OPTIONS, platform) || platform);
    return chips;
  }, [sort, year, region, genre, platform, genreOptions]);

  const updateParam = (key: string, value: string | boolean) => {
    const next = new URLSearchParams(searchParams);
    if (!value || value === 'all') {
      next.delete(key);
    } else {
      next.set(key, String(value));
    }
    if (key === 'category') {
      // Reset genre when switching top-level category so incompatible genre tags never strand users
      next.delete('genre');
    }
    setSearchParams(next);
  };

  const resetFilters = () => {
    const next = new URLSearchParams();
    if (category !== 'all') next.set('category', category);
    setSearchParams(next);
  };

  const hasActiveNarrowFilter =
    region !== 'all' ||
    genre !== 'all' ||
    year !== 'all' ||
    Boolean(platform) ||
    sort !== 'popularity';

  const handleShuffle = () => {
    const nextSeed = resolveDiscoverVisitSeed(scopeKey, true);
    setDiscoverSeed(nextSeed);
    try {
      sessionStorage.removeItem(scrollStorageKey);
    } catch { /* ignore */ }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const activeSeed = isRandomizedSort ? discoverSeed : undefined;

  const {
    data,
    isLoading,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
  } = useInfiniteQuery({
    queryKey: ['catalog-infinite', category, region, genre, year, platform, sort, activeSeed ?? 'fixed'],
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) =>
      api.getCatalog({
        category,
        region,
        genre,
        year: year === 'all' ? undefined : year,
        platform: platform || undefined,
        sort,
        seed: activeSeed,
        limit: PAGE_SIZE,
        offset: pageParam,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage || lastPage.items.length === 0) return undefined;
      const loadedRaw = allPages.reduce((sum, p) => sum + p.items.length, 0);
      if (loadedRaw >= lastPage.total || lastPage.items.length < PAGE_SIZE) {
        return undefined;
      }
      return allPages.length * PAGE_SIZE;
    },
  });

  const { items, total } = useMemo(() => {
    const pages = data?.pages ?? [];
    const seen = new Set<string>();
    const deduped: MediaCard[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          deduped.push(item);
        }
      }
    }
    const latestTotal = pages.length > 0 ? pages[pages.length - 1].total : 0;
    return { items: deduped, total: Math.max(latestTotal, deduped.length) };
  }, [data]);

  // Persist & restore scroll position when returning from MediaDetailPage
  useEffect(() => {
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        try {
          sessionStorage.setItem(scrollStorageKey, String(Math.round(window.scrollY)));
        } catch { /* ignore */ }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
    };
  }, [scrollStorageKey]);

  useEffect(() => {
    if (isLoading || items.length === 0) return;
    if (restoredKeyRef.current === scrollStorageKey) return;
    restoredKeyRef.current = scrollStorageKey;
    try {
      const saved = Number(sessionStorage.getItem(scrollStorageKey) || '0');
      if (Number.isFinite(saved) && saved > 80) {
        window.requestAnimationFrame(() => window.scrollTo({ top: saved, behavior: 'instant' as ScrollBehavior }));
      }
    } catch { /* ignore */ }
  }, [isLoading, items.length, scrollStorageKey]);

  // Automatic infinite scroll via IntersectionObserver (pre-fetches 420px before viewport bottom)
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { root: null, rootMargin: '420px 0px', threshold: 0.01 },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, items.length]);

  return (
    <div className="mx-auto max-w-[1480px] px-4 py-7 sm:px-6 lg:px-8">
      {/* Header Bar */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#6E8EFB]">
            <Compass className="h-3.5 w-3.5" />
            ZhenFlow 分类片库
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-3">
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">
              {catMeta.label}
            </h1>
            <span className="tabular-nums text-xs font-semibold text-slate-400">
              约 {total.toLocaleString()} 部作品
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">{catMeta.tagline}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRandomizedSort && (
            <button
              type="button"
              onClick={handleShuffle}
              disabled={isFetching && !isFetchingNextPage}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-white/30 hover:bg-white/12 hover:text-white disabled:opacity-50"
            >
              <Shuffle className={`h-3.5 w-3.5 ${isFetching && !isFetchingNextPage ? 'animate-spin' : ''}`} />
              换一批
            </button>
          )}
          {hasActiveNarrowFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-white/12 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置筛选
            </button>
          )}
        </div>
      </div>

      {/* Top Category Switcher: 电影 · 剧集 · 动漫 · 综艺 · 纪录片 · 全部 */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {ALL_CATALOG_CATEGORIES.map((c) => {
          const active = category === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => updateParam('category', c.key)}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                active
                  ? 'bg-[#6E8EFB] text-white shadow-lg shadow-[#6E8EFB]/25'
                  : 'border border-white/10 bg-[#141720] text-slate-300 hover:border-white/25 hover:text-white'
              }`}
            >
              {c.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Mobile Collapsible Filter Toggle + Selected Summary Chips (< sm) */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 sm:hidden">
        <button
          type="button"
          onClick={() => setMobileFiltersOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-[#141720] px-3.5 py-2 text-xs font-bold text-white"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#6E8EFB]" />
          {mobileFiltersOpen ? '收起筛选条件' : '展开筛选条件'}
          {activeFilterChips.length > 0 && (
            <span className="rounded-full bg-[#6E8EFB] px-1.5 py-0.5 text-[10px] font-extrabold text-white">
              {activeFilterChips.length}
            </span>
          )}
          {mobileFiltersOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        {!mobileFiltersOpen && activeFilterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {activeFilterChips.map((chip) => (
              <span
                key={chip}
                className="rounded-full border border-[#6E8EFB]/40 bg-[#6E8EFB]/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-100"
              >
                {chip}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Multi-Dimensional Filter Matrix (排序 / 年代 / 地区 / 类型 / 平台) */}
      <div className={`mt-3 space-y-3 rounded-2xl border border-white/8 bg-[#12151E]/90 p-4 sm:mt-4 sm:block sm:p-5 ${mobileFiltersOpen ? 'block' : 'hidden'}`}>
        <FilterRow
          label="排序"
          options={SORT_OPTIONS}
          active={sort}
          onSelect={(v) => updateParam('sort', v)}
        />
        <FilterRow
          label="年代"
          options={YEAR_OPTIONS}
          active={year}
          onSelect={(v) => updateParam('year', v)}
        />
        <FilterRow
          label="地区"
          options={REGION_OPTIONS}
          active={region}
          onSelect={(v) => updateParam('region', v)}
        />
        <FilterRow
          label="类型"
          options={genreOptions}
          active={genre}
          onSelect={(v) => updateParam('genre', v)}
        />
        <div className="flex flex-col gap-1.5 border-t border-white/6 pt-2.5 sm:flex-row sm:items-center sm:gap-3">
          <span className="inline-flex w-12 flex-shrink-0 items-center gap-1 text-[11px] font-bold tracking-wider text-slate-500">
            <SlidersHorizontal className="h-3 w-3" />
            平台
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {PLATFORM_OPTIONS.map((opt) => {
              const isOn = platform === opt.value;
              return (
                <button
                  key={opt.value || '__all_plat'}
                  type="button"
                  onClick={() => updateParam('platform', opt.value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                    isOn
                      ? 'bg-[#6E8EFB]/25 text-indigo-100 ring-1 ring-[#6E8EFB]/60'
                      : 'border border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Results Grid */}
      {isLoading ? (
        <div className="mt-7 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 18 }).map((_, i) => (
            <div key={i} className="aspect-[2/3] animate-pulse rounded-xl bg-[#141720]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="zf-glass mt-10 rounded-2xl p-12 text-center">
          <p className="text-sm font-semibold text-slate-300">
            没有符合当前筛选条件的{catMeta.shortLabel}作品
          </p>
          <p className="mt-1 text-xs text-slate-500">
            可以尝试放宽年代/地区条件，或直接在顶部搜索栏检索片名。
          </p>
          {hasActiveNarrowFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              清除筛选条件
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {items.map((item) => (
              <PosterMediaCard key={item.id} item={item} />
            ))}
          </div>

          {isFetchingNextPage && (
            <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="aspect-[2/3] animate-pulse rounded-xl bg-[#141720]" />
              ))}
            </div>
          )}

          {/* Infinite Scroll Sentinel */}
          <div ref={sentinelRef} className="mt-8 flex min-h-[48px] items-center justify-center">
            {isFetchingNextPage ? (
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#6E8EFB]" />
                正在自动加载更多影片…（已加载 {items.length} / 约 {total} 部）
              </span>
            ) : isFetchNextPageError ? (
              <button
                type="button"
                onClick={() => void fetchNextPage()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/20"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                加载失败，点击重试
              </button>
            ) : hasNextPage ? (
              <span className="tabular-nums text-[11px] text-slate-500">
                下滑自动加载更多 · 已展示 {items.length} / 约 {total} 部
              </span>
            ) : (
              <span className="tabular-nums text-xs text-slate-500">
                已展示全部 {items.length} 部影片
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
