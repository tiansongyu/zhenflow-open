import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Clock, Flame, Search as SearchIcon, Trash2, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import { getAvatarGradient } from '../lib/format';
import { extractHotSearchTerms } from '../lib/playerPrefs';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  addSearchHistoryTerm,
  clearSearchHistory,
  loadSearchHistory,
  removeSearchHistoryTerm,
} from '../lib/searchHistory';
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

export function SearchPage() {
  const { user, preferences } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') || '';
  useDocumentTitle(q ? `搜索：${q}` : '搜索');
  const category = searchParams.get('category') || 'all';
  const year = searchParams.get('year') || '';

  const [inputValue, setInputValue] = useState(q);
  const [history, setHistory] = useState<string[]>(() => loadSearchHistory(user?.id));

  const { data: homeForHot } = useQuery({
    queryKey: ['home', preferences.preferred_region, preferences.preferred_locale],
    queryFn: () => api.getHome(preferences.preferred_region, preferences.preferred_locale),
    staleTime: 120_000,
    enabled: !q.trim(),
  });
  const hotTerms = useMemo(() => extractHotSearchTerms(homeForHot?.sections, 12), [homeForHot?.sections]);

  useEffect(() => {
    setInputValue(q);
  }, [q]);

  useEffect(() => {
    setHistory(loadSearchHistory(user?.id));
  }, [user?.id]);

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
      setHistory((prev) => addSearchHistoryTerm(trimmed, prev, user?.id));
    }
    setInputValue(trimmed);
    updateParam('q', trimmed);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(inputValue);
  };

  const { data, isLoading } = useQuery({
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
            className="w-full rounded-2xl border border-white/15 bg-[#141720] py-3 pl-12 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/30"
          />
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
          {history.length > 0 && (
            <section className="rounded-2xl border border-white/10 bg-[#12151E]/90 p-5">
              <div className="mb-3 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300">
                  <Clock className="h-3.5 w-3.5 text-[#6E8EFB]" />
                  最近搜索
                </span>
                <button
                  type="button"
                  onClick={() => setHistory(clearSearchHistory(user?.id))}
                  className="inline-flex items-center gap-1 text-xs text-slate-400 transition hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                  清空记录
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {history.map((term) => (
                  <div
                    key={term}
                    className="inline-flex items-center overflow-hidden rounded-full border border-white/12 bg-white/[0.05] text-xs text-slate-200 transition hover:border-white/25 hover:bg-white/10"
                  >
                    <button
                      type="button"
                      onClick={() => runSearch(term)}
                      className="px-3.5 py-1.5 font-semibold hover:text-white"
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistory((prev) => removeSearchHistoryTerm(term, prev, user?.id))}
                      aria-label={`删除 ${term}`}
                      className="pr-2.5 text-slate-500 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="rounded-2xl border border-white/10 bg-[#12151E]/90 p-5">
            <div className="mb-3 flex items-center gap-1.5 text-xs font-bold text-slate-300">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              大家都在搜
            </div>
            <div className="flex flex-wrap gap-2">
              {hotTerms.map((term) => (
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
