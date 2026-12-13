import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpDown, Compass, Loader2, Sparkles, Star } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import {
  getGuestWatchlistItems,
  updateGuestState,
  upsertGuestWatchlistState,
} from '../lib/guestStore';
import { getWatchlistLabel } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  computeFavoriteCounts,
  filterAndSortFavorites,
  type FavoriteCategoryFilter,
  type FavoriteSortKey,
} from '../lib/taxonomy';
import { PosterMediaCard } from '../components/MediaCard';
import type { MediaCard, WatchlistStatus } from '../types/api';

const CATEGORY_CHIPS: Array<{ key: FavoriteCategoryFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'movie', label: '电影' },
  { key: 'series', label: '剧集' },
  { key: 'anime', label: '动漫' },
  { key: 'variety', label: '综艺' },
];

const STATUS_FILTERS: Array<{ key: 'all' | WatchlistStatus; label: string }> = [
  { key: 'all', label: '全部状态' },
  { key: 'want_to_watch', label: '想看' },
  { key: 'watching', label: '在追' },
  { key: 'watched', label: '看过' },
];

const SORT_TABS: Array<{ key: FavoriteSortKey; label: string }> = [
  { key: 'recent', label: '最近收藏' },
  { key: 'rating', label: '按评分' },
  { key: 'year', label: '按年份' },
  { key: 'name', label: '按名称' },
];

const NEXT_STATUS: Record<WatchlistStatus, WatchlistStatus> = {
  want_to_watch: 'watching',
  watching: 'watched',
  watched: 'want_to_watch',
};

const STATUS_PILL_STYLE: Record<WatchlistStatus, string> = {
  want_to_watch: 'border-[#6E8EFB]/35 bg-[#6E8EFB]/15 text-indigo-200 hover:bg-[#6E8EFB]/25',
  watching: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25',
  watched: 'border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25',
};

function PosterMosaicCollage({ items }: { items: MediaCard[] }) {
  const picks = items.filter((m) => m.poster_url || m.backdrop_url).slice(0, 6);

  if (picks.length === 0) {
    return (
      <div className="relative flex min-h-[200px] items-center justify-center overflow-hidden bg-gradient-to-br from-[#191E2E] via-[#12151F] to-[#0B0D14] p-6">
        <div className="text-center">
          <Star className="mx-auto h-10 w-10 text-amber-300/35" />
          <p className="mt-2 text-xs font-semibold text-slate-400">
            点亮任意海报右上角星标，打造专属电影海报墙
          </p>
        </div>
      </div>
    );
  }

  if (picks.length <= 2) {
    return (
      <div
        className={`relative grid min-h-[220px] gap-1 overflow-hidden bg-[#0E1119] ${
          picks.length === 2 ? 'grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {picks.map((m) => (
          <img
            key={m.id}
            src={m.backdrop_url || m.poster_url || ''}
            alt={m.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="h-full max-h-[300px] w-full object-cover"
          />
        ))}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#12151E] via-transparent to-transparent lg:w-20" />
      </div>
    );
  }

  return (
    <div className="relative grid min-h-[220px] grid-cols-3 gap-1 overflow-hidden bg-[#0B0D14]">
      {picks.map((m) => (
        <div key={m.id} className="relative overflow-hidden bg-[#141720]">
          <img
            src={m.poster_url || m.backdrop_url || ''}
            alt={m.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="h-full max-h-[155px] w-full object-cover transition-transform duration-500 hover:scale-105"
          />
        </div>
      ))}
      {/* Soft left blend into the controls panel */}
      <div className="pointer-events-none absolute inset-y-0 left-0 hidden w-16 bg-gradient-to-r from-[#12151E] to-transparent lg:block" />
    </div>
  );
}

export function WatchlistPage() {
  useDocumentTitle('我的片单');
  const { user, isGuest, guestState } = useAuth();
  const [catFilter, setCatFilter] = useState<FavoriteCategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | WatchlistStatus>('all');
  const [sortKey, setSortKey] = useState<FavoriteSortKey>('recent');
  const queryClient = useQueryClient();

  const { data: cloudItems = [], isLoading: cloudLoading } = useQuery({
    queryKey: ['watchlist', user?.id],
    queryFn: () => api.getWatchlist(),
    enabled: Boolean(user),
  });

  const guestItems = useMemo(() => getGuestWatchlistItems(guestState), [guestState]);
  const items = user ? cloudItems : guestItems;
  const isLoading = user ? cloudLoading : false;

  const updateStatusMutation = useMutation({
    mutationFn: async ({ mediaId, status }: { mediaId: string; status: WatchlistStatus }) => {
      if (!user) {
        const target = guestState.watchlist[mediaId];
        if (target) {
          updateGuestState((prev) => upsertGuestWatchlistState(prev, target.card, status));
        }
        return;
      }
      await api.upsertWatchlist(mediaId, status);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['watchlist'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
    },
  });

  const counts = useMemo(() => computeFavoriteCounts(items), [items]);
  const effectiveCatFilter: FavoriteCategoryFilter =
    catFilter !== 'all' && counts[catFilter] === 0 ? 'all' : catFilter;

  const filtered = useMemo(
    () => filterAndSortFavorites(items, effectiveCatFilter, statusFilter, sortKey),
    [items, effectiveCatFilter, statusFilter, sortKey],
  );

  const collageItems = filtered.length > 0 ? filtered : items;
  const activeCatLabel =
    CATEGORY_CHIPS.find((c) => c.key === effectiveCatFilter)?.label ?? '全部';

  return (
    <div className="mx-auto max-w-[1480px] px-4 py-7 sm:px-6 lg:px-8">
      {/* Split Showcase Hero (Left: Controls & Category Chips | Right: 3x2 Live Poster Mosaic) */}
      <section className="grid overflow-hidden rounded-3xl border border-white/10 bg-[#12151E] shadow-2xl lg:grid-cols-[1.1fr_0.9fr]">
        <div className="flex flex-col justify-center gap-4 p-6 sm:p-8">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
              <Sparkles className="h-3 w-3" />
              {isGuest ? '游客本地片单 · 登录后自动合并' : '个人片单 · 多端实时同步'}
            </div>
            <h1 className="mt-2.5 text-2xl font-black tracking-tight text-white sm:text-3xl">
              我的片单
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-400 sm:text-sm">
              已加入 <b className="tabular-nums text-white">{items.length}</b> 部影视内容，
              支持按分类、观影状态与评分快速整理。
            </p>
            {isGuest && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-400/25 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-100">
                <span>当前收藏暂存在本机浏览器，登录或注册后将自动同步至云端。</span>
                <Link
                  to="/login?redirect=%2Fwatchlist"
                  className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#08090C] hover:bg-slate-200"
                >
                  登录合并
                </Link>
              </div>
            )}
          </div>

          {/* Category Filter Chips with Live Counts */}
          <div className="flex flex-wrap items-center gap-2">
            {CATEGORY_CHIPS.map((chip) => {
              const count = counts[chip.key];
              const active = effectiveCatFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setCatFilter(chip.key)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'bg-white text-[#08090C] shadow'
                      : 'border border-white/12 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`tabular-nums rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                      active ? 'bg-black/15 text-[#08090C]' : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Sort + Watch Status Row */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/8 pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <ArrowUpDown className="mr-0.5 h-3.5 w-3.5 text-slate-500" />
              {SORT_TABS.map((s) => {
                const active = sortKey === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSortKey(s.key)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-[#6E8EFB] text-white'
                        : 'bg-white/[0.04] text-slate-400 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>

            <span className="hidden text-slate-700 sm:inline">|</span>

            <div className="flex flex-wrap items-center gap-1.5">
              {STATUS_FILTERS.map((st) => {
                const active = statusFilter === st.key;
                return (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => setStatusFilter(st.key)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                        : 'bg-white/[0.04] text-slate-400 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <PosterMosaicCollage items={collageItems} />
      </section>

      {/* Grid Section Header */}
      <div className="mt-8 flex items-center justify-between border-b border-white/8 pb-3">
        <h2 className="text-lg font-extrabold text-white">
          {effectiveCatFilter === 'all' ? '全部片单' : `${activeCatLabel}片单`}
        </h2>
        <span className="tabular-nums text-xs font-semibold text-slate-400">
          共 {filtered.length} 部 · 点击海报右上角 ★ 可快捷移出
        </span>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-[#6E8EFB]" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="zf-glass mt-8 rounded-2xl p-12 text-center">
          <Star className="mx-auto h-9 w-9 text-amber-300/40" />
          <p className="mt-3 text-sm font-semibold text-slate-300">
            {items.length === 0
              ? '还没有收藏任何影视，去片库点亮喜欢的海报星标吧'
              : `当前筛选条件下暂无${statusFilter === 'all' ? '' : `「${getWatchlistLabel(statusFilter)}」`}${activeCatLabel === '全部' ? '' : activeCatLabel}作品`}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCatFilter('all');
                  setStatusFilter('all');
                }}
                className="rounded-xl border border-white/15 bg-white/8 px-4 py-2 text-xs font-bold text-white hover:bg-white/15"
              >
                显示全部收藏
              </button>
            )}
            <Link
              to="/discover?category=movie"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200"
            >
              <Compass className="h-3.5 w-3.5" />
              去分类片库发现好片
            </Link>
          </div>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {filtered.map((item) => {
            const nextStatus = NEXT_STATUS[item.list_status];
            return (
              <div key={item.id} className="flex flex-col">
                <PosterMediaCard item={{ ...item, watchlist_status: item.list_status }} />
                <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
                  <button
                    type="button"
                    disabled={updateStatusMutation.isPending}
                    onClick={() =>
                      updateStatusMutation.mutate({ mediaId: item.id, status: nextStatus })
                    }
                    title={`点击切换为「${getWatchlistLabel(nextStatus)}」`}
                    className={`rounded-md border px-2 py-0.5 text-[10.5px] font-bold transition ${STATUS_PILL_STYLE[item.list_status]}`}
                  >
                    {getWatchlistLabel(item.list_status)}
                  </button>
                  <span className="text-[10.5px] text-slate-500">点击切状态</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
