import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  CheckCircle2,
  Flag,
  Loader2,
  Pin,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  adminApi,
  type AdminShareBindingDto,
  type DirtySourceAuditReport,
} from '../../lib/adminApi';
import { formatBytes } from '../../lib/format';

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function AdminSourceQualityPanel({
  onToast,
}: {
  onToast: (type: 'ok' | 'err', text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'all' | 'pinned' | 'active' | 'rejected'>('all');
  const [searchQ, setSearchQ] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditReport, setAuditReport] = useState<DirtySourceAuditReport | null>(null);

  const bindingsQuery = useQuery({
    queryKey: ['admin-share-bindings', statusFilter, searchQ],
    queryFn: () => adminApi.listShareBindings({ status: statusFilter, q: searchQ, limit: 150 }),
  });

  const reportsQuery = useQuery({
    queryKey: ['admin-source-reports'],
    queryFn: () => adminApi.listSourceReports(40),
  });

  const refreshData = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin-share-bindings'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-source-reports'] });
  };

  const handleChangeStatus = async (
    binding: AdminShareBindingDto,
    nextStatus: 'pinned' | 'active' | 'rejected',
  ) => {
    setBusyId(binding.id);
    try {
      const res = await adminApi.updateShareBinding(binding.id, { status: nextStatus });
      const label =
        nextStatus === 'pinned' ? '已钉选优先' : nextStatus === 'active' ? '已恢复启用' : '已屏蔽拉黑';
      onToast('ok', `${label}（同步影响 ${res.affected_sources} 条片源）`);
      refreshData();
    } catch (err) {
      onToast('err', err instanceof Error ? err.message : '更新绑定状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteBinding = async (binding: AdminShareBindingDto) => {
    setBusyId(binding.id);
    try {
      await adminApi.deleteShareBinding(binding.id);
      onToast('ok', '已删除绑定记录，下次访问将重新评估');
      refreshData();
    } catch (err) {
      onToast('err', err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunAudit = async (dryRun: boolean) => {
    setAuditRunning(true);
    try {
      const rep = await adminApi.auditDirtySources(dryRun);
      setAuditReport(rep);
      if (dryRun) {
        onToast('ok', `扫描完成：共巡检 ${rep.scanned} 条活跃片源，发现 ${rep.dirty_count} 条异常片源`);
      } else {
        onToast(
          'ok',
          `清理完成：已隐藏 ${rep.disabled_count} 条脏片源，拉黑 ${rep.rejected_bindings_count} 个异常分享包`,
        );
        refreshData();
      }
    } catch (err) {
      onToast('err', err instanceof Error ? err.message : '巡检失败');
    } finally {
      setAuditRunning(false);
    }
  };

  const stats = bindingsQuery.data?.stats;
  const bindings = bindingsQuery.data?.items ?? [];
  const reports = reportsQuery.data ?? [];

  return (
    <div className="space-y-6">
      {/* Stats Row */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-4">
          <div className="text-[11px] font-semibold text-slate-400">绑定分享总数</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-white">{stats?.total ?? '—'}</div>
        </div>
        <div className="rounded-2xl border border-amber-400/25 bg-amber-500/8 p-4">
          <div className="text-[11px] font-semibold text-amber-300">管理员钉选</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-amber-200">{stats?.pinned ?? '—'}</div>
        </div>
        <div className="rounded-2xl border border-emerald-400/25 bg-emerald-500/8 p-4">
          <div className="text-[11px] font-semibold text-emerald-300">算法已验证</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-emerald-200">{stats?.active ?? '—'}</div>
        </div>
        <div className="rounded-2xl border border-rose-400/25 bg-rose-500/8 p-4">
          <div className="text-[11px] font-semibold text-rose-300">熔断 / 已屏蔽</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-rose-200">{stats?.rejected ?? '—'}</div>
        </div>
        <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/8 p-4">
          <div className="text-[11px] font-semibold text-indigo-300">用户纠错反馈</div>
          <div className="mt-1 text-2xl font-black tabular-nums text-indigo-200">{stats?.total_reports ?? '—'}</div>
        </div>
      </div>

      {/* Full-DB Dirty Source Patrol Card */}
      <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-white">
              <ShieldAlert className="h-4 w-4 text-amber-400" />
              全库历史脏片源巡检与清理（5 层匹配规则）
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              扫描全库所有活跃片源，按严格标题边界、年份守卫、微短剧体积与电影/剧集类型冲突规则检出历史脏数据（自动跳过已钉选分享）。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={auditRunning}
              onClick={() => void handleRunAudit(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-3.5 py-2 text-xs font-bold text-slate-100 hover:bg-white/15 disabled:opacity-50"
            >
              {auditRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              预览扫描 (Dry Run)
            </button>
            <button
              type="button"
              disabled={auditRunning}
              onClick={() => void handleRunAudit(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              一键清理脏片源
            </button>
          </div>
        </div>

        {auditReport && (
          <div className="mt-4 space-y-3 rounded-xl border border-white/10 bg-black/30 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-4 text-slate-200">
              <span>模式: <strong>{auditReport.dry_run ? '预览扫描' : '已执行清理'}</strong></span>
              <span>巡检总数: <strong className="tabular-nums">{auditReport.scanned}</strong></span>
              <span>检出脏源: <strong className="tabular-nums text-amber-300">{auditReport.dirty_count}</strong></span>
              {!auditReport.dry_run && (
                <span>已隐藏: <strong className="tabular-nums text-emerald-300">{auditReport.disabled_count}</strong></span>
              )}
            </div>
            {Object.keys(auditReport.by_reason).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {Object.entries(auditReport.by_reason).map(([reason, cnt]) => (
                  <span key={reason} className="rounded-lg bg-white/8 px-2 py-1 font-mono text-[11px] text-slate-300">
                    {reason}: {cnt}
                  </span>
                ))}
              </div>
            )}
            {auditReport.samples.length > 0 && (
              <div className="max-h-56 overflow-y-auto rounded-lg border border-white/8">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-white/5 text-slate-400">
                    <tr>
                      <th className="px-3 py-2">作品</th>
                      <th className="px-2 py-2">协议</th>
                      <th className="px-2 py-2">异常片源名</th>
                      <th className="px-2 py-2">判定原因</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {auditReport.samples.slice(0, 30).map((s) => (
                      <tr key={s.source_id}>
                        <td className="px-3 py-1.5 font-semibold text-white">
                          {s.media_title} {s.season_number > 0 ? `S${s.season_number}E${s.episode_number}` : ''}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-slate-400">{s.protocol}</td>
                        <td className="max-w-xs truncate px-2 py-1.5 text-slate-300" title={s.raw_source_name}>
                          {s.raw_source_name}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-rose-300">{s.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Share Bindings Table */}
      <div className="space-y-3 rounded-2xl border border-white/10 bg-[#0E131E] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-white">夸克分享包绑定与熔断管理</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="搜片名 / 分享名 / pwd_id"
                className="w-56 rounded-xl border border-white/12 bg-black/40 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 outline-none focus:border-[#6E8EFB]"
              />
            </div>
            {(['all', 'pinned', 'active', 'rejected'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  statusFilter === st
                    ? 'bg-[#6E8EFB] text-white'
                    : 'bg-white/6 text-slate-400 hover:bg-white/12 hover:text-white'
                }`}
              >
                {st === 'all' ? '全部' : st === 'pinned' ? '已钉选' : st === 'active' ? '已验证' : '已屏蔽'}
              </button>
            ))}
            <button
              type="button"
              onClick={refreshData}
              className="rounded-lg border border-white/12 bg-white/6 p-1.5 text-slate-300 hover:bg-white/12 hover:text-white"
              title="刷新"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-white/8">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead className="border-b border-white/10 bg-[#121826] text-[11px] font-bold uppercase text-slate-400">
              <tr>
                <th className="px-3 py-2.5">作品 / 季</th>
                <th className="px-3 py-2.5">分享包信息</th>
                <th className="px-2 py-2.5">覆盖与体积</th>
                <th className="px-2 py-2.5">状态 / 原因</th>
                <th className="px-2 py-2.5">更新时间</th>
                <th className="px-3 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {bindings.map((b) => (
                <tr key={b.id} className="hover:bg-white/[0.03]">
                  <td className="px-3 py-2.5">
                    <div className="font-bold text-white">
                      {b.media_title}
                      {b.release_year ? <span className="ml-1 font-normal text-slate-400">({b.release_year})</span> : null}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {b.media_kind === 'series' ? `第 ${b.season_number} 季` : '电影'} · score {b.match_score}
                    </div>
                  </td>
                  <td className="max-w-xs px-3 py-2.5">
                    <div className="truncate font-medium text-slate-200" title={b.share_title}>
                      {b.share_title || '(无标题)'}
                    </div>
                    <div className="font-mono text-[10.5px] text-slate-400">
                      pwd: {b.share_pwd_id} · {b.source_provider}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 tabular-nums text-[11px] text-slate-300">
                    <div>
                      {b.matched_episodes}/{b.expected_episodes || '?'} 集 ({Math.round(b.coverage_ratio * 100)}%)
                    </div>
                    <div className="text-slate-400">
                      中位: {b.median_file_bytes > 0 ? formatBytes(b.median_file_bytes) : '—'}
                    </div>
                  </td>
                  <td className="px-2 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                        b.status === 'pinned'
                          ? 'bg-amber-400/20 text-amber-200'
                          : b.status === 'active'
                            ? 'bg-emerald-400/20 text-emerald-200'
                            : 'bg-rose-500/20 text-rose-200'
                      }`}
                    >
                      {b.status === 'pinned' ? '已钉选' : b.status === 'active' ? '已验证' : '已屏蔽'}
                    </span>
                    {b.report_count > 0 && (
                      <span className="ml-1.5 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-bold text-indigo-200">
                        报错×{b.report_count}
                      </span>
                    )}
                    {b.reject_reason && (
                      <div className="mt-0.5 font-mono text-[10px] text-rose-300/90">{b.reject_reason}</div>
                    )}
                  </td>
                  <td className="px-2 py-2.5 whitespace-nowrap text-[11px] text-slate-400">
                    {formatTime(b.updated_at)}
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {b.status !== 'pinned' && (
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => void handleChangeStatus(b, 'pinned')}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                          title="钉选为最高优先级精品源"
                        >
                          <Pin className="h-3 w-3" />
                          钉选
                        </button>
                      )}
                      {b.status !== 'active' && (
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => void handleChangeStatus(b, 'active')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          恢复
                        </button>
                      )}
                      {b.status !== 'rejected' && (
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => void handleChangeStatus(b, 'rejected')}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
                        >
                          <Ban className="h-3 w-3" />
                          屏蔽
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === b.id}
                        onClick={() => void handleDeleteBinding(b)}
                        className="rounded-lg bg-white/6 p-1 text-slate-400 hover:bg-white/15 hover:text-white disabled:opacity-50"
                        title="删除绑定记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {bindings.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    暂无分享包绑定记录，浏览作品或执行全库巡检后会自动沉淀。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent User Reports */}
      <div className="space-y-3 rounded-2xl border border-white/10 bg-[#0E131E] p-5">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-white">
          <Flag className="h-4 w-4 text-rose-400" />
          近期用户片源纠错记录
        </h3>
        <div className="overflow-x-auto rounded-xl border border-white/8">
          <table className="w-full min-w-[700px] text-left text-xs">
            <thead className="border-b border-white/10 bg-[#121826] text-[11px] font-bold uppercase text-slate-400">
              <tr>
                <th className="px-3 py-2">时间</th>
                <th className="px-3 py-2">作品</th>
                <th className="px-2 py-2">汇报人</th>
                <th className="px-2 py-2">层级 / Key</th>
                <th className="px-3 py-2">片源名称</th>
                <th className="px-2 py-2">原因</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2 whitespace-nowrap text-[11px] text-slate-400">
                    {formatTime(r.created_at)}
                  </td>
                  <td className="px-3 py-2 font-semibold text-white">{r.media_title}</td>
                  <td className="px-2 py-2 text-slate-300">{r.reporter_username || '匿名'}</td>
                  <td className="px-2 py-2 font-mono text-[11px] text-slate-400">
                    {r.source_tier} · {r.source_key.slice(0, 18)}
                  </td>
                  <td className="max-w-xs truncate px-3 py-2 text-slate-300" title={r.raw_source_name}>
                    {r.raw_source_name}
                  </td>
                  <td className="px-2 py-2 font-mono text-[11px] text-rose-300">{r.reason}</td>
                </tr>
              ))}
              {reports.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    暂无用户报错记录。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
