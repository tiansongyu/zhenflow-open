import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Database,
  Loader2,
  PlusCircle,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { MediaCard, PlayableItemDto } from '../types/api';

export function AdminPage() {
  const queryClient = useQueryClient();
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add Source Form State
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResults, setLookupResults] = useState<MediaCard[]>([]);
  const [selectedMedia, setSelectedMedia] = useState<MediaCard | null>(null);
  const [mediaItems, setMediaItems] = useState<PlayableItemDto[]>([]);

  const [playableItemId, setPlayableItemId] = useState('');
  const [sourceTier, setSourceTier] = useState<'quark_premium' | 'standard'>('quark_premium');
  const [protocol, setProtocol] = useState('quark_share');
  const [rawSourceName, setRawSourceName] = useState('');
  const [qualityLabel, setQualityLabel] = useState('4K HDR');
  const [langTags, setLangTags] = useState('中英双字');
  const [locatorJson, setLocatorJson] = useState('{"pwd_id":"","passcode":"","share_fid":""}');

  const { data: registry = [], isLoading: registryLoading } = useQuery({
    queryKey: ['registry'],
    queryFn: () => api.getRegistry(),
  });

  const syncRegistryMut = useMutation({
    mutationFn: () => api.syncRegistry(),
    onSuccess: () => {
      setStatusMsg({ type: 'ok', text: '已触发 Awesome Zhuiju Free 实时目录同步！' });
      queryClient.invalidateQueries({ queryKey: ['registry'] });
    },
    onError: (err) => {
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : '同步 AZF 目录失败',
      });
    },
  });

  const syncCatalogMut = useMutation({
    mutationFn: () => api.syncCatalog(),
    onSuccess: () => {
      setStatusMsg({ type: 'ok', text: '已触发 TMDB / Cinemeta 目录与榜单同步！' });
      queryClient.invalidateQueries({ queryKey: ['home'] });
    },
    onError: (err) => {
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : '目录同步失败',
      });
    },
  });

  const reviewMut = useMutation({
    mutationFn: ({
      id,
      status,
    }: {
      id: string;
      status: 'pending' | 'approved' | 'disabled' | 'rejected';
    }) => api.updateRegistryStatus(id, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['registry'] });
    },
    onError: (err) => {
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : '更新审核状态失败',
      });
    },
  });

  const addSourceMut = useMutation({
    mutationFn: async () => {
      let parsedLocator: Record<string, unknown>;
      try {
        parsedLocator = JSON.parse(locatorJson) as Record<string, unknown>;
      } catch {
        throw new Error('Locator JSON 格式不合法');
      }
      return api.addAdminSource({
        playable_item_id: playableItemId.trim(),
        source_tier: sourceTier,
        protocol,
        raw_source_name: rawSourceName.trim(),
        quality_label: qualityLabel.trim() || undefined,
        detected_lang_tags: langTags
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        locator: parsedLocator,
      });
    },
    onSuccess: () => {
      setStatusMsg({ type: 'ok', text: '片源挂载成功！可在对应作品详情页立即查看与播放' });
      setRawSourceName('');
      queryClient.invalidateQueries({ queryKey: ['item-sources'] });
      queryClient.invalidateQueries({ queryKey: ['media'] });
    },
    onError: (err) => {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '片源挂载失败',
      });
    },
  });

  const handleLookupMedia = async () => {
    if (!lookupQuery.trim()) return;
    try {
      const res = await api.search({ q: lookupQuery.trim() });
      setLookupResults(res.items ?? []);
    } catch {
      setLookupResults([]);
    }
  };

  const handlePickMedia = async (m: MediaCard) => {
    setSelectedMedia(m);
    setLookupResults([]);
    try {
      const itemsRes = await api.getMediaItems(m.id);
      const flat = [
        ...itemsRes.seasons.flatMap((s) => s.items),
        ...itemsRes.specials,
      ];
      setMediaItems(flat);
      if (flat[0]) setPlayableItemId(flat[0].id);
    } catch {
      setMediaItems([]);
    }
  };

  return (
    <div className="mx-auto max-w-[1480px] space-y-8 px-4 py-8 sm:px-6 lg:px-8">
      {/* Header & Sync Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-bold text-[#6E8EFB]">
            <Shield className="h-4 w-4" />
            管理员控制台
          </div>
          <h1 className="mt-1 text-2xl font-black text-white">目录同步 · 导航审核 · 片源挂载</h1>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={syncCatalogMut.isPending}
            onClick={() => syncCatalogMut.mutate()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#6E8EFB]/45 bg-[#6E8EFB]/20 px-4 py-2.5 text-xs font-bold text-indigo-100 hover:bg-[#6E8EFB]/30 disabled:opacity-50"
          >
            {syncCatalogMut.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Database className="h-4 w-4" />
            )}
            触发 TMDB / Cinemeta 目录同步
          </button>

          <button
            type="button"
            disabled={syncRegistryMut.isPending}
            onClick={() => syncRegistryMut.mutate()}
            className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-extrabold text-[#08090C] hover:bg-slate-200 disabled:opacity-50"
          >
            {syncRegistryMut.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            同步 Awesome Zhuiju Free
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-semibold ${
            statusMsg.type === 'ok'
              ? 'border-emerald-400/35 bg-emerald-950/60 text-emerald-200'
              : 'border-rose-400/35 bg-rose-950/60 text-rose-200'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Add Quark / Standard Source Form */}
        <section className="zf-glass rounded-2xl p-6 lg:col-span-5">
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <PlusCircle className="h-5 w-5 text-emerald-400" />
            挂载夸克 / 标准片源到播放单元
          </div>

          {/* Media Search Helper */}
          <div className="mt-4 rounded-xl border border-white/10 bg-black/30 p-3">
            <label className="block text-[11px] font-semibold text-slate-400">
              快速检索影视作品以自动填入 Playable Item ID
            </label>
            <div className="mt-1.5 flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={lookupQuery}
                  onChange={(e) => setLookupQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleLookupMedia()}
                  placeholder="输入片名搜索..."
                  className="w-full rounded-lg border border-white/12 bg-[#141720] py-1.5 pl-8 pr-3 text-xs text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleLookupMedia()}
                className="rounded-lg bg-white/12 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20"
              >
                查找
              </button>
            </div>

            {lookupResults.length > 0 && (
              <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                {lookupResults.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => void handlePickMedia(m)}
                    className="flex w-full items-center justify-between rounded-lg bg-white/6 px-2.5 py-1.5 text-left text-xs hover:bg-white/15"
                  >
                    <span className="truncate font-semibold text-white">{m.title}</span>
                    <span className="text-[11px] text-slate-400">{m.release_year}</span>
                  </button>
                ))}
              </div>
            )}

            {selectedMedia && mediaItems.length > 0 && (
              <div className="mt-2">
                <div className="text-[11px] text-emerald-300">已选: {selectedMedia.title}</div>
                <select
                  value={playableItemId}
                  onChange={(e) => setPlayableItemId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  {mediaItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      S{it.season_number}E{it.episode_number} {it.title || it.kind} ({it.id.slice(0, 8)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addSourceMut.mutate();
            }}
            className="mt-4 space-y-3"
          >
            <div>
              <label className="block text-xs font-semibold text-slate-300">
                Playable Item UUID
              </label>
              <input
                type="text"
                required
                value={playableItemId}
                onChange={(e) => setPlayableItemId(e.target.value)}
                placeholder="输入 playable_item_id"
                className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 font-mono text-xs text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300">片源分层</label>
                <select
                  value={sourceTier}
                  onChange={(e) => {
                    const tier = e.target.value as 'quark_premium' | 'standard';
                    setSourceTier(tier);
                    if (tier === 'quark_premium') {
                      setProtocol('quark_share');
                      setLocatorJson('{"pwd_id":"","passcode":"","share_fid":""}');
                    } else {
                      setProtocol('http_direct');
                      setLocatorJson('{"url":"https://..."}');
                    }
                  }}
                  className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 text-xs text-white"
                >
                  <option value="quark_premium">⚡ 夸克高速 (quark_premium)</option>
                  <option value="standard">🌐 普通备选 (standard)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300">协议类型</label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 text-xs text-white"
                >
                  <option value="quark_share">quark_share</option>
                  <option value="quark_user_file">quark_user_file</option>
                  <option value="http_direct">http_direct</option>
                  <option value="webdav">webdav</option>
                  <option value="emby">emby</option>
                  <option value="stremio">stremio</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300">
                原始片源名称 (raw_source_name)
              </label>
              <input
                type="text"
                required
                value={rawSourceName}
                onChange={(e) => setRawSourceName(e.target.value)}
                placeholder="例如：【4K原盘】星际穿越.2014.2160p.IMAX.中英双字.mkv"
                className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300">画质标签</label>
                <input
                  type="text"
                  value={qualityLabel}
                  onChange={(e) => setQualityLabel(e.target.value)}
                  placeholder="4K DV / 1080p"
                  className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  语言标签 (逗号分隔)
                </label>
                <input
                  type="text"
                  value={langTags}
                  onChange={(e) => setLangTags(e.target.value)}
                  placeholder="中英双字, 留空则标原始片源"
                  className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300">Locator JSON</label>
              <textarea
                rows={3}
                value={locatorJson}
                onChange={(e) => setLocatorJson(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/12 bg-[#0C0E14] p-3 font-mono text-xs text-white"
              />
            </div>

            <button
              type="submit"
              disabled={addSourceMut.isPending}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-[#08090C] hover:bg-emerald-300 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {addSourceMut.isPending ? '提交挂载中...' : '挂载片源'}
            </button>
          </form>
        </section>

        {/* Right: AZF Registry Review Table */}
        <section className="zf-glass rounded-2xl p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-bold text-white">
              Awesome Zhuiju Free 条目审核 ({registry.length})
            </h2>
          </div>

          {registryLoading ? (
            <div className="flex items-center justify-center py-16 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : registry.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              暂无条目，请点击右上角「同步 Awesome Zhuiju Free」。
            </div>
          ) : (
            <div className="max-h-[620px] space-y-2.5 overflow-y-auto pr-1">
              {registry.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-[#141720]/80 p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-bold text-white">{entry.name}</span>
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                        {entry.category}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          entry.review_status === 'approved'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : entry.review_status === 'disabled' ||
                                entry.review_status === 'rejected'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {entry.review_status}
                      </span>
                    </div>
                    <a
                      href={entry.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 block truncate text-[11px] text-[#6E8EFB] hover:underline"
                    >
                      {entry.url}
                    </a>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={reviewMut.isPending}
                      onClick={() => reviewMut.mutate({ id: entry.id, status: 'approved' })}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      通过
                    </button>
                    <button
                      type="button"
                      disabled={reviewMut.isPending}
                      onClick={() => reviewMut.mutate({ id: entry.id, status: 'disabled' })}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/25"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      禁用
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
