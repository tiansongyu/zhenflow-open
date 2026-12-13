import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  Clock,
  Globe,
  Info,
  Laptop,
  Loader2,
  Monitor,
  Play,
  Search,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../lib/api';
import {
  clearGuestHistoryState,
  getGuestHistoryEntries,
  removeGuestHistoryState,
  updateGuestState,
} from '../lib/guestStore';
import {
  buildImageCandidates,
  formatDateTime,
  formatDurationMs,
  formatEpisodeTag,
} from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { ResilientImage } from '../components/MediaCard';

function DeviceBadge({ type }: { type: string }) {
  if (type === 'desktop_native' || type === 'switch') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/80 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
        <Monitor className="h-2.5 w-2.5" />
        客户端
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 backdrop-blur-md">
      <Laptop className="h-2.5 w-2.5" />
      Web
    </span>
  );
}

export function HistoryPage() {
  useDocumentTitle('观看历史');
  const { user, isGuest, guestState } = useAuth();
  const queryClient = useQueryClient();
  const [filterQuery, setFilterQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const { data: cloudItems = [], isLoading: cloudLoading } = useQuery({
    queryKey: ['history', user?.id],
    queryFn: () => api.getHistory(50),
    enabled: Boolean(user),
  });

  const guestItems = useMemo(() => getGuestHistoryEntries(guestState), [guestState]);
  const items = user ? cloudItems : guestItems;
  const isLoading = user ? cloudLoading : false;

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!user) {
        updateGuestState((prev) => removeGuestHistoryState(prev, id));
        return;
      }
      await api.deleteHistoryEntry(id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['history'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: async () => {
      if (!user) {
        updateGuestState((prev) => clearGuestHistoryState(prev));
        return;
      }
      await api.clearHistory();
    },
    onSuccess: () => {
      setConfirmClear(false);
      void queryClient.invalidateQueries({ queryKey: ['history'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
    },
  });

  const filteredItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (entry) =>
        entry.media_title.toLowerCase().includes(q) ||
        (entry.item_title?.toLowerCase().includes(q) ?? false),
    );
  }, [items, filterQuery]);

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-bold text-[#6E8EFB]">
            <Clock className="h-4 w-4" />
            {isGuest ? '游客本地播放记录' : '播放记录'}
          </div>
          <h1 className="mt-1 text-2xl font-black text-white">观看历史</h1>
          <p className="mt-1 text-xs text-slate-400">
            点击封面即可一键续播，点击片名或角标查看详情
          </p>
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="筛选历史记录…"
                className="w-44 rounded-full border border-white/12 bg-[#141720] py-1.5 pl-8 pr-7 text-xs text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none sm:w-52"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  aria-label="清除筛选"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {confirmClear ? (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/40 bg-rose-950/60 px-3 py-1 text-xs">
                <span className="font-semibold text-rose-200">确认清空全部？</span>
                <button
                  type="button"
                  disabled={clearAllMutation.isPending}
                  onClick={() => clearAllMutation.mutate()}
                  className="rounded-full bg-rose-500 px-2.5 py-0.5 font-bold text-white hover:bg-rose-400 disabled:opacity-50"
                >
                  {clearAllMutation.isPending ? '清空中…' : '确认'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-full bg-white/10 px-2.5 py-0.5 font-semibold text-slate-200 hover:bg-white/20"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/5 px-3.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-rose-400/40 hover:bg-rose-500/15 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空历史
              </button>
            )}
          </div>
        )}
      </div>

      {isGuest && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-400/25 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-100">
          <span>当前为游客本地观看记录，登录或注册账号后将自动合并同步至云端。</span>
          <Link
            to="/login?redirect=%2Fhistory"
            className="rounded-lg bg-white px-3 py-1 text-[11px] font-extrabold text-[#08090C] hover:bg-slate-200"
          >
            登录合并
          </Link>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center py-20 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-[#6E8EFB]" />
        </div>
      ) : items.length === 0 ? (
        <div className="zf-glass mt-10 rounded-2xl p-12 text-center">
          <p className="text-sm text-slate-300">暂无观看历史记录</p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C]"
          >
            去首页看看热门影视
          </Link>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="zf-glass mt-10 rounded-2xl p-10 text-center">
          <p className="text-sm text-slate-300">没有匹配「{filterQuery}」的观看记录</p>
          <button
            type="button"
            onClick={() => setFilterQuery('')}
            className="mt-4 rounded-xl bg-white/10 px-4 py-1.5 text-xs font-bold text-white hover:bg-white/20"
          >
            显示全部记录
          </button>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filteredItems.map((entry) => {
            const pct =
              entry.duration_ms && entry.duration_ms > 0
                ? Math.min(100, Math.max(2, Math.round((entry.position_ms / entry.duration_ms) * 100)))
                : 0;
            const watchedAtText = formatDateTime(entry.watched_at);
            const watchUrl = `/watch/${entry.item_id}?mediaId=${encodeURIComponent(entry.media_id)}`;
            const posterCandidates = buildImageCandidates(entry.poster_url, null, 360);

            return (
              <div
                key={entry.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#141720] shadow-lg transition-all duration-200 hover:-translate-y-1 hover:border-[#6E8EFB]/60"
              >
                {/* 2:3 Poster Cover — 1-click resume directly into player */}
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-slate-900">
                  <Link to={watchUrl} className="block h-full w-full">
                    <ResilientImage
                      candidates={posterCandidates}
                      alt={entry.media_title}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                      fallback={
                        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1d2438] to-[#0d1018] p-4 text-center text-sm font-bold text-white/35">
                          {entry.media_title}
                        </div>
                      }
                    />

                    <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-transparent to-black/35" />

                    {/* Center play CTA on hover */}
                    <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-[#08090C] shadow-2xl">
                        <Play className="ml-0.5 h-5 w-5 fill-[#08090C]" />
                      </span>
                    </div>

                    {/* Top-left episode & source badges */}
                    <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1">
                      <span className="tabular-nums rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-bold text-white backdrop-blur-md">
                        {formatEpisodeTag(entry.kind, entry.season_number, entry.episode_number)}
                      </span>
                      {entry.source_tier === 'quark_premium' ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-950/85 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 backdrop-blur-md">
                          <Zap className="h-2.5 w-2.5 fill-emerald-300" />
                          夸克
                        </span>
                      ) : entry.source_tier ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 backdrop-blur-md">
                          <Globe className="h-2.5 w-2.5" />
                          直连
                        </span>
                      ) : null}
                    </div>

                    {/* Bottom-left device badge + progress timestamp */}
                    <div className="absolute inset-x-2 bottom-2.5 flex items-center justify-between gap-1.5">
                      <DeviceBadge type={entry.device_type} />
                      {entry.position_ms > 0 && (
                        <span className="tabular-nums rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 backdrop-blur-md">
                          {formatDurationMs(entry.position_ms)}
                          {entry.duration_ms ? ` / ${formatDurationMs(entry.duration_ms)}` : ''}
                        </span>
                      )}
                    </div>

                    {/* Bottom progress bar */}
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
                      <div
                        className="h-full bg-gradient-to-r from-[#6E8EFB] to-[#34D399]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </Link>

                  {/* Top-right detail & delete actions (always accessible on touch) */}
                  <div className="absolute right-2 top-2 flex items-center gap-1">
                    <Link
                      to={`/media/${entry.media_id}`}
                      title="影片详情"
                      aria-label="影片详情"
                      className="rounded-lg border border-white/15 bg-black/65 p-1.5 text-slate-200 opacity-90 backdrop-blur-md transition hover:bg-white hover:text-[#08090C] sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </Link>
                    <button
                      type="button"
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(entry.id)}
                      className="rounded-lg border border-white/15 bg-black/65 p-1.5 text-slate-300 opacity-90 backdrop-blur-md transition hover:border-rose-400/50 hover:bg-rose-500/80 hover:text-white sm:opacity-0 sm:group-hover:opacity-100"
                      title="删除此条记录"
                      aria-label="删除此条记录"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Card Footer: Title + Exact Last Watched Date & Time */}
                <div className="flex flex-1 flex-col justify-between p-3">
                  <div>
                    <Link
                      to={`/media/${entry.media_id}`}
                      className="block truncate text-sm font-bold text-white hover:text-[#6E8EFB]"
                    >
                      {entry.media_title}
                    </Link>
                    {entry.item_title && entry.kind === 'series' && (
                      <p className="mt-0.5 truncate text-[11px] text-slate-400">{entry.item_title}</p>
                    )}
                  </div>

                  <div className="mt-2 flex items-center gap-1.5 border-t border-white/8 pt-2 text-[11px] text-slate-400">
                    <CalendarClock className="h-3.5 w-3.5 flex-shrink-0 text-[#6E8EFB]" />
                    <span className="tabular-nums truncate" title={watchedAtText}>
                      {watchedAtText || '未知时间'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
