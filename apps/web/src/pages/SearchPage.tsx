import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Flame,
  Loader2,
  RefreshCw,
  Search as SearchIcon,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { getAvatarGradient } from '../lib/format';
import { generateRandomSeed } from '../lib/homeFeed';
import { DEFAULT_HOT_SEARCH_TERMS, pickRandomHotSearchTerms } from '../lib/playerPrefs';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useSearchHistory } from '../lib/useSearchHistory';
import { useAuth } from '../contexts/AuthContext';
import { PosterMediaCard } from '../components/MediaCard';

const CATEGORIES = [
  { key: 'all', label: '全部' },
  { key: 'movie', label: '电影' },
  { key: 'series', label: '剧集' },
  { key: 'anime', label: '动漫' },
  { key: 'variety', label: '综艺' },
  { key: 'documentary', label: '纪录片' },
];

const INITIAL_HISTORY_VISIBLE = 16;

export function SearchPage() {
  const { preferences } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') || '';
  useDocumentTitle(q ? `搜索：${q}` : '搜索');
  const category = searchParams.get('category') || 'all';
  const year = searchParams.get('year') || '';

  const [inputValue, setInputValue] = useState(q);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [hotSeed, setHotSeed] = useState<string>(() => generateRandomSeed());

  const {
    items: historyItems,
    total: historyTotal,
    hasMore: historyHasMore,
    isLoadingMore: historyLoadingMore,
    isCloudSynced,
    loadMore: loadMoreHistory,
    recordSearch,
    removeEntry: removeHistoryEntry,
    clearAll: clearAllHistory,
    refresh: refreshSearchHistory,
  } = useSearchHistory();

  const {
    data: hotCatalog,
    isLoading: hotLoading,
    isFetching: hotFetching,
    isError: hotError,
  } = useQuery({
    queryKey: ['search-hot-random', hotSeed],
    queryFn: () =>
      api.getCatalog({
        limit: 48,
        seed: hotSeed,
      }),
    staleTime: 0,
    gcTime: 0,
    enabled: !q.trim(),
  });
  const hotTerms = useMemo(() => {
    const titles = (hotCatalog?.items ?? []).map((item) => item.title);
    if (titles.length > 0) {
      return pickRandomHotSearchTerms(titles, 12);
    }
    if (hotError || (!hotLoading && !hotFetching)) {
      return pickRandomHotSearchTerms(DEFAULT_HOT_SEARCH_TERMS, 12);
    }
    return [];
  }, [hotCatalog?.items, hotError, hotLoading, hotFetching]);

  useEffect(() => {
    setInputValue(q);
  }, [q]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const updateParam = (key: string, value: string | boolean) => {
    const next = new URLSearchParams(searchParams);
    if (!value || value === 'all') {
      next.delete(key);
    } else {
      next.set(key, String(value));
    }
    setSearchParams(next);
  };

  const runSearch = (term: string) => {
    const trimmed = term.trim();
    if (trimmed) {
      recordSearch(trimmed);
    }
    setInputValue(trimmed);
    if (trimmed && trimmed === q && error) { void refetch(); return; }
    updateParam('q', trimmed);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(inputValue);
  };

  const { data, isLoading, error, refetch } = useQuery({
    retry: (count, err) => count < 1 && !(err instanceof ApiError && [403, 429].includes(err.status)),
    retryOnMount: false,
    queryKey: ['search', q, category, year, preferences.preferred_locale],
    queryFn: () =>
      api.search({
        q,
        category,
        year: year || undefined,
        locale: preferences.preferred_locale,
      }),
    enabled: q.trim().length > 0,
  });

  useEffect(() => {
    if (isCloudSynced && q.trim() && data) {
      refreshSearchHistory();
    }
  }, [data, isCloudSynced, q, refreshSearchHistory]);

  const visibleHistoryItems = historyExpanded
    ? historyItems
    : historyItems.slice(0, INITIAL_HISTORY_VISIBLE);
  const canToggleExpand = historyItems.length > INITIAL_HISTORY_VISIBLE || historyHasMore;

  const items = data?.items ?? [];
  const people = data?.people ?? [];

  return (
    <div className="mx-auto max-w-[1480px] px-4 py-8 sm:px-6 lg:px-8">
      {/* Search Input Bar */}
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="搜索中英文片名、全拼、拼音首字母 (如 xjcy)、演员、导演或 IMDb/TMDB ID..."
            className={`w-full rounded-2xl border border-white/15 bg-[#141720] py-3 pl-12 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/30 ${
              confirmClear ? 'pr-36' : historyTotal > 0 || inputValue ? 'pr-16' : 'pr-4'
            }`}
          />
          <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1.5">
            {inputValue && !confirmClear && (
              <button
                type="button"
                onClick={() => setInputValue('')}
                aria-label="清除输入"
                className="rounded-full p-1 text-slate-500 transition hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            {historyTotal > 0 && (
              confirmClear ? (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/30 bg-[#1B1318]/95 px-2 py-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmClear(false);
                      setHistoryExpanded(false);
                      void clearAllHistory();
                    }}
                    className="font-semibold text-rose-300 transition hover:text-rose-200"
                  >
                    确认清空
                  </button>
                  <span className="text-white/20">·</span>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-slate-400 transition hover:text-white"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  title="清空全部搜索记录"
                  aria-label="清空全部搜索记录"
                  className="rounded-full p-1 text-slate-500/60 opacity-60 transition hover:opacity-100 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )
            )}
          </div>
        </div>
        <button
          type="submit"
          className="rounded-2xl bg-white px-7 py-3 text-sm font-extrabold text-[#08090C] transition hover:bg-slate-200"
        >
          搜索
        </button>
      </form>

      {/* Filter Pills */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => updateParam('category', c.key)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                category === c.key
                  ? 'bg-white text-[#08090C]'
                  : 'border border-white/12 bg-white/5 text-slate-300 hover:bg-white/12'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="number"
            min="1920"
            max="2030"
            value={year}
            onChange={(e) => updateParam('year', e.target.value)}
            placeholder="年份筛选"
            className="w-28 rounded-xl border border-white/12 bg-[#141720] px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none"
          />
        </div>
      </div>

      {!q.trim() ? (
        <div className="mt-8 space-y-6">
          {historyItems.length > 0 && (
            <section className="rounded-2xl border border-white/10 bg-[#12151E]/90 p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-200">
                    <Clock className="h-3.5 w-3.5 text-[#6E8EFB]" />
                    搜索记录
                  </span>
                  <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-slate-400">
                    {historyTotal}
                  </span>
                </div>
                {confirmClear ? (
                  <div className="inline-flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        setHistoryExpanded(false);
                        void clearAllHistory();
                      }}
                      className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 font-semibold text-rose-200 transition hover:bg-rose-500/30"
                    >
                      确认清空 ({historyTotal})
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="text-slate-400 transition hover:text-white"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 transition hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    清空全部
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {visibleHistoryItems.map((entry) => (
                  <div
                    key={entry.id}
                    className="inline-flex items-center overflow-hidden rounded-full border border-white/12 bg-white/[0.05] text-xs text-slate-200 transition hover:border-white/25 hover:bg-white/10"
                  >
                    <button
                      type="button"
                      onClick={() => runSearch(entry.query)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold hover:text-white"
                    >
                      <span>{entry.query}</span>
                      {entry.search_count > 1 && (
                        <span className="text-[10px] font-medium tabular-nums text-slate-400">
                          ×{entry.search_count}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeHistoryEntry(entry)}
                      aria-label={`删除 ${entry.query}`}
                      className="pr-2.5 text-slate-500 transition hover:text-rose-300"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
              {canToggleExpand && (
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-3">
                  <button
                    type="button"
                    onClick={() => setHistoryExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-300 transition hover:text-white"
                  >
                    {historyExpanded ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" />
                        收起
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        展开全部 ({historyTotal})
                      </>
                    )}
                  </button>
                  {historyExpanded && historyHasMore && (
                    <button
                      type="button"
                      disabled={historyLoadingMore}
                      onClick={() => void loadMoreHistory()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.05] px-3 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
                    >
                      {historyLoadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
                      加载更多记录
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          <section className="rounded-2xl border border-white/10 bg-[#12151E]/90 p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
                <Flame className="h-3.5 w-3.5 text-amber-400" />
                大家都在搜
              </div>
              <button
                type="button"
                disabled={hotFetching}
                onClick={() => setHotSeed(generateRandomSeed())}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 transition hover:text-slate-200 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${hotFetching ? 'animate-spin' : ''}`} />
                换一批
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {hotTerms.length === 0
                ? Array.from({ length: 12 }).map((_, i) => (
                    <span
                      key={i}
                      className="h-7 w-20 animate-pulse rounded-full bg-white/[0.05]"
                    />
                  ))
                : hotTerms.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => runSearch(term)}
                      className="rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-[#6E8EFB]/50 hover:bg-[#6E8EFB]/15 hover:text-white"
                    >
                      {term}
                    </button>
                  ))}
            </div>
          </section>

          <div className="zf-glass rounded-2xl p-8 text-center text-xs text-slate-400">
            支持中英文片名、全拼、拼音首字母（如 <span className="font-mono text-white">xjcy</span>）或导演/演员姓名检索。桌面端随时按 <kbd className="rounded border border-white/15 bg-white/8 px-1.5 py-0.5 font-mono text-[11px] text-white">/</kbd> 快速搜索。
          </div>
        </div>
      ) : error ? (
        <div className="zf-glass mt-7 rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-white">搜索暂时失败</p>
          <p className="mt-1.5 text-xs text-slate-400">
            {error instanceof Error ? error.message : '请稍后重试。'}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-4 rounded-xl bg-white px-4 py-2 text-xs font-bold text-[#08090C] transition hover:bg-slate-200"
          >
            重新搜索
          </button>
        </div>
      ) : isLoading ? (
        <div className="mt-7 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[2/3] animate-pulse rounded-xl bg-[#141720]" />
              <div className="h-3.5 w-3/4 animate-pulse rounded bg-[#141720]" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-[#141720]" />
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-6 space-y-10">
          {/* People Section (clickable cast/director cards) */}
          {people.length > 0 && (
            <section>
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[#6E8EFB]" />
                  <h2 className="text-base font-bold text-white">相关演职员 ({people.length})</h2>
                </div>
                <span className="text-[11px] text-slate-400">点击主创查看其全部作品</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {people.map((person) => (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => runSearch(person.name)}
                    className="zf-glass group flex w-full items-center gap-3 rounded-2xl p-3 text-left transition hover:border-[#6E8EFB]/50 hover:bg-white/[0.08]"
                  >
                    {person.avatar_url ? (
                      <img
                        src={person.avatar_url}
                        alt={person.name}
                        className="h-12 w-12 flex-shrink-0 rounded-full object-cover ring-1 ring-white/10"
                      />
                    ) : (
                      <div
                        className={`flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${getAvatarGradient(
                          person.name,
                        )} text-sm font-black text-white`}
                      >
                        {person.name.slice(0, 1)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-bold text-white group-hover:text-[#93B4FF]">
                        {person.name}
                      </div>
                      {person.original_name && (
                        <div className="truncate text-[11px] text-slate-400">
                          {person.original_name}
                        </div>
                      )}
                      {person.known_for.length > 0 && (
                        <div className="mt-1 truncate text-[11px] text-[#6E8EFB]">
                          代表作: {person.known_for.join(' / ')}
                        </div>
                      )}
                    </div>
                    <ChevronRight className="h-4 w-4 flex-shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-white" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Media Results */}
          <section>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-bold text-white">
                影视结果 ({data?.total ?? items.length})
              </h2>
            </div>

            {items.length === 0 ? (
              <div className="zf-glass rounded-2xl p-12 text-center text-sm text-slate-400">
                未找到与「{q}」匹配的影视作品。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {items.map((item) => (
                  <PosterMediaCard key={item.id} item={item} />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
