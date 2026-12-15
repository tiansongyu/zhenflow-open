import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowUpRight,
  Ban,
  Bookmark,
  CheckCircle2,
  Cloud,
  Crown,
  Database,
  Eye,
  Globe,
  HardDrive,
  History,
  Laptop,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  MonitorSmartphone,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Unlink,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  adminApi,
  AdminApiError,
  type AdminActor,
  type AdminGuestVisitDto,
  type AdminUserListItem,
} from '../../lib/adminApi';
import { formatBytes } from '../../lib/format';
import { AdminPage } from '../AdminPage';
import { AdminCreateUserModal } from './AdminCreateUserModal';
import { AdminLoginView } from './AdminLoginView';
import { AdminSourceQualityPanel } from './AdminSourceQualityPanel';
import { AdminUserDetailDrawer } from './AdminUserDetailDrawer';

type NavSection =
  | 'overview'
  | 'users'
  | 'sessions'
  | 'cloud'
  | 'sources'
  | 'ops'
  | 'audit';

function formatTime(iso?: string | null, emptyLabel = '—'): string {
  if (!iso) return emptyLabel;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return emptyLabel;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function GuestRecentList({
  visits,
  loading,
}: {
  visits: AdminGuestVisitDto[];
  loading: boolean;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-6 text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
      </div>
    );
  }
  if (visits.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/10 bg-[#131926]/60 px-4 py-5 text-center text-xs text-slate-500">
        近 24 小时暂无匿名游客访问记录
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {visits.map((g, idx) => (
        <div
          key={`${g.visit_started_at}-${g.last_seen_at}-${idx}`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/6 bg-[#131926] px-3.5 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                g.online
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'bg-white/10 text-slate-400'
              }`}
            >
              {g.online && <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />}
              {g.online ? '活跃游客' : '已离开'}
            </span>
            <span className="text-[11px] text-slate-400">
              匿名浏览器 #{idx + 1}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] tabular-nums text-slate-400">
            <span className="text-slate-200">
              最近访问：{formatTime(g.last_seen_at)}
            </span>
            <span className="text-slate-500">
              本次进入：{formatTime(g.visit_started_at)}
            </span>
            {g.previous_seen_at && (
              <span className="text-slate-500">
                上次访问：{formatTime(g.previous_seen_at)}
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function AdminPortalPage() {
  const queryClient = useQueryClient();
  const [admin, setAdmin] = useState<AdminActor | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [section, setSection] = useState<NavSection>('users');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Users filters
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'admin' | 'member'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // Sessions filters
  const [sessionSearch, setSessionSearch] = useState('');
  const [sessionFilter, setSessionFilter] = useState<'online' | 'valid' | 'all'>('valid');

  // Toast
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    let active = true;
    adminApi
      .me()
      .then((res) => {
        if (active) setAdmin(res.admin);
      })
      .catch(() => {
        if (active) setAdmin(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminApi.getOverview(),
    enabled: Boolean(admin),
  });

  const guestsQuery = useQuery({
    queryKey: ['admin-guests'],
    queryFn: () => adminApi.getGuests(),
    enabled: Boolean(admin),
    refetchInterval: 30_000,
  });

  const [guestsExpanded, setGuestsExpanded] = useState(false);

  const usersQuery = useQuery({
    queryKey: ['admin-users', userSearch, roleFilter, statusFilter],
    queryFn: () =>
      adminApi.listUsers({
        q: userSearch,
        role: roleFilter,
        status: statusFilter,
        limit: 200,
      }),
    enabled: Boolean(admin),
  });

  const sessionsQuery = useQuery({
    queryKey: ['admin-sessions', sessionSearch, sessionFilter],
    queryFn: () =>
      adminApi.listSessions({
        q: sessionSearch,
        active_only: sessionFilter === 'valid' || sessionFilter === 'online',
        online_only: sessionFilter === 'online',
      }),
    enabled: Boolean(admin) && section === 'sessions',
  });

  const cloudQuery = useQuery({
    queryKey: ['admin-cloud-accounts'],
    queryFn: () => adminApi.listCloudAccounts(),
    enabled: Boolean(admin) && (section === 'cloud' || section === 'overview'),
  });

  const auditQuery = useQuery({
    queryKey: ['admin-audit-logs'],
    queryFn: () => adminApi.listAuditLogs(150),
    enabled: Boolean(admin) && section === 'audit',
  });

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    queryClient.invalidateQueries({ queryKey: ['admin-guests'] });
    queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    queryClient.invalidateQueries({ queryKey: ['admin-sessions'] });
    queryClient.invalidateQueries({ queryKey: ['admin-cloud-accounts'] });
    queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
  };

  const handleLogout = async () => {
    await adminApi.logout();
    setAdmin(null);
    queryClient.clear();
  };

  const handleSetSharedQuark = async (ownerUserId: string | null, ownerLabel?: string) => {
    setActionBusy(true);
    try {
      await adminApi.setSharedQuarkDefault(ownerUserId);
      showToast(
        'ok',
        ownerUserId
          ? `已将 ${ownerLabel || '该账号'} 的夸克会员设为全站默认共享（含游客）`
          : '已一键取消全站默认共享夸克设定',
      );
      refreshAll();
    } catch (err) {
      showToast('err', err instanceof AdminApiError ? err.message : '更新共享夸克设定失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleToggleUserStatus = async (u: AdminUserListItem) => {
    const nextStatus = u.status === 'active' ? 'disabled' : 'active';
    if (
      nextStatus === 'disabled' &&
      !window.confirm(`确定禁用用户「${u.username}」并立即踢下线所有设备吗？`)
    ) {
      return;
    }
    setActionBusy(true);
    try {
      await adminApi.updateUser(u.id, { status: nextStatus });
      showToast('ok', nextStatus === 'disabled' ? `已禁用用户 ${u.username}` : `已恢复启用 ${u.username}`);
      refreshAll();
    } catch (err) {
      showToast('err', err instanceof AdminApiError ? err.message : '更新状态失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteUser = async (u: AdminUserListItem) => {
    if (!window.confirm(`确定永久删除用户「${u.username}」及其全部关联数据？此操作不可撤销！`)) {
      return;
    }
    setActionBusy(true);
    try {
      await adminApi.deleteUser(u.id);
      showToast('ok', `已永久删除用户 ${u.username}`);
      refreshAll();
    } catch (err) {
      showToast('err', err instanceof AdminApiError ? err.message : '删除失败');
    } finally {
      setActionBusy(false);
    }
  };

  if (authChecking) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#06080D] text-slate-300">
        <Loader2 className="h-8 w-8 animate-spin text-[#6E8EFB]" />
        <span className="mt-3 text-xs font-semibold text-slate-400">正在校验管理员会话...</span>
      </div>
    );
  }

  if (!admin) {
    return <AdminLoginView onSuccess={(actor) => setAdmin(actor)} />;
  }

  const guestsData = guestsQuery.data;

  const navItems: { id: NavSection; label: string; icon: typeof Users; badge?: number }[] = [
    { id: 'overview', label: '总览仪表盘', icon: LayoutDashboard },
    { id: 'users', label: '用户管理', icon: Users, badge: overviewQuery.data?.stats.total_users },
    {
      id: 'sessions',
      label: '设备与会话',
      icon: MonitorSmartphone,
      badge: overviewQuery.data?.stats.online_sessions ?? overviewQuery.data?.stats.active_sessions,
    },
    {
      id: 'cloud',
      label: '夸克网盘中心',
      icon: Cloud,
      badge: overviewQuery.data?.stats.total_cloud_accounts,
    },
    { id: 'sources', label: '片源绑定与纠错', icon: Shield },
    { id: 'ops', label: '片源与目录运维', icon: Database },
    { id: 'audit', label: '操作审计日志', icon: Activity },
  ];

  const stats = overviewQuery.data?.stats;
  const sharedDefault = cloudQuery.data?.shared_default;

  return (
    <div className="flex min-h-[100dvh] bg-[#06080D] text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-white/10 bg-[#0B0F17] transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <img
              src="/icon-256.jpg"
              alt="ZhenFlow"
              className="h-8 w-8 rounded-xl border border-white/15 object-cover"
            />
            <div>
              <div className="text-sm font-black tracking-tight text-white">ZhenFlow Admin</div>
              <div className="text-[10px] font-medium text-emerald-400">全量用户管理中心</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-gradient-to-r from-[#6E8EFB]/20 to-[#34D399]/10 text-white ring-1 ring-[#6E8EFB]/35'
                    : 'text-slate-400 hover:bg-white/6 hover:text-slate-100'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className={`h-4 w-4 ${active ? 'text-[#8FA8FF]' : 'text-slate-500'}`} />
                  {item.label}
                </span>
                {typeof item.badge === 'number' && (
                  <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] tabular-nums text-slate-300">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-3 space-y-2">
          <div className="flex items-center gap-2.5 rounded-xl bg-white/5 px-3 py-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#6E8EFB]/25 text-xs font-black text-[#9FB5FF]">
              <Shield className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-bold text-white">{admin.username}</div>
              <div className="truncate text-[10px] text-slate-400">超级管理员会话</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Link
              to="/"
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/5 py-1.5 text-[11px] font-semibold text-slate-300 hover:bg-white/10 hover:text-white"
            >
              影院前台
              <ArrowUpRight className="h-3 w-3" />
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20"
            >
              <LogOut className="h-3 w-3" />
              退出后台
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-white/10 bg-[#06080D]/85 px-4 py-3 backdrop-blur-xl sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-white/10 p-2 text-slate-300 hover:bg-white/10 lg:hidden"
              aria-label="打开导航"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <h1 className="text-base font-extrabold text-white sm:text-lg">
                {navItems.find((n) => n.id === section)?.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refreshAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新数据
            </button>
            {section === 'users' && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#6E8EFB] to-[#34D399] px-3.5 py-1.5 text-xs font-extrabold text-[#06080D] hover:brightness-110"
              >
                <UserPlus className="h-3.5 w-3.5" />
                新建用户
              </button>
            )}
          </div>
        </header>

        {/* Global Toast */}
        {toast && (
          <div className="px-4 pt-4 sm:px-6">
            <div
              className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold ${
                toast.type === 'ok'
                  ? 'border-emerald-400/35 bg-emerald-950/60 text-emerald-200'
                  : 'border-rose-400/35 bg-rose-950/60 text-rose-200'
              }`}
            >
              <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
              <span>{toast.text}</span>
            </div>
          </div>
        )}

        {/* Active Section Body */}
        <main className="flex-1 p-4 sm:p-6">
          {section === 'overview' && (
            <div className="space-y-6">
              {/* KPI Grid */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  {
                    label: '活跃游客 (15m)',
                    value: guestsData?.online_guests ?? '—',
                    sub: `24h 独立游客 ${guestsData?.dau_guests ?? 0} · 按浏览器去重`,
                    color: 'text-cyan-300',
                  },
                  {
                    label: '当前在线账号 (15m)',
                    value: stats?.online_users ?? '—',
                    sub: `24h 活跃 ${stats?.dau_users ?? 0} 人 · 有效凭证 ${stats?.active_sessions ?? 0}`,
                    color: 'text-emerald-400',
                  },
                  {
                    label: '总注册用户',
                    value: stats?.total_users ?? '—',
                    sub: `正常 ${stats?.active_users ?? 0} · 管理员 ${stats?.admin_users ?? 0}`,
                    color: 'text-[#8FA8FF]',
                  },
                  {
                    label: '绑定夸克账号',
                    value: stats?.total_cloud_accounts ?? '—',
                    sub: sharedDefault?.enabled
                      ? `全站共享 @${sharedDefault.owner_username} · SVIP ${stats?.vip_cloud_accounts ?? 0}`
                      : `在线 ${stats?.active_cloud_accounts ?? 0} · SVIP ${stats?.vip_cloud_accounts ?? 0}`,
                    color: 'text-amber-300',
                    onClick: () => setSection('cloud'),
                  },
                  {
                    label: '沙盒转存总量',
                    value: stats ? formatBytes(stats.total_sandbox_bytes) : '—',
                    sub: '/ZhenFlow_Cache',
                    color: 'text-sky-300',
                  },
                  {
                    label: '累计观影记录',
                    value: stats?.total_watch_history ?? '—',
                    sub: `片单收藏 ${stats?.total_watchlist ?? 0}`,
                    color: 'text-violet-300',
                  },
                  {
                    label: '片库作品 / 片源',
                    value: stats?.total_media ?? '—',
                    sub: `有效片源 ${stats?.total_sources ?? 0}`,
                    color: 'text-indigo-300',
                  },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    onClick={kpi.onClick}
                    className={`rounded-2xl border border-white/10 bg-[#0E131E] p-4 ${
                      kpi.onClick ? 'cursor-pointer transition hover:border-[#6E8EFB]/45' : ''
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-slate-400">{kpi.label}</div>
                    <div className={`mt-1.5 text-2xl font-black tabular-nums ${kpi.color}`}>
                      {kpi.value}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">{kpi.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Recent Active Users */}
                <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-5 lg:col-span-7">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white">最近活跃账号</h2>
                    <button
                      type="button"
                      onClick={() => setSection('users')}
                      className="text-xs font-semibold text-[#8FA8FF] hover:underline"
                    >
                      查看全部 →
                    </button>
                  </div>
                  <div className="space-y-2">
                    {(overviewQuery.data?.recent_users ?? []).map((u) => (
                      <div
                        key={u.id}
                        onClick={() => setSelectedUserId(u.id)}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/6 bg-[#131926] px-3.5 py-2.5 transition hover:border-[#6E8EFB]/40"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl text-xs font-black text-white"
                            style={{ backgroundColor: u.avatar_color }}
                          >
                            {u.display_name.slice(0, 1).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                              <span className="truncate">{u.display_name}</span>
                              <span className="font-mono font-normal text-slate-400">
                                @{u.username}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              设备 {u.active_session_count} · 夸克 {u.cloud_account_count} · 历史 {u.watch_history_count}
                            </div>
                          </div>
                        </div>
                        <div className="text-right text-[11px] tabular-nums text-slate-400">
                          <div className="text-slate-200">
                            上次登录：{formatTime(u.last_login_at, '尚未登录')}
                          </div>
                          <span
                            className={
                              u.status === 'active' ? 'text-emerald-400' : 'text-rose-400'
                            }
                          >
                            {u.status === 'active' ? '正常' : '已禁用'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Guest Activity, Device Breakdown & Audits */}
                <div className="space-y-6 lg:col-span-5">
                  <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-5">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Globe className="h-4 w-4 text-cyan-400" />
                        <h2 className="text-sm font-bold text-white">最近活跃游客</h2>
                      </div>
                      <span className="text-[11px] tabular-nums text-cyan-300">
                        15m 在线 {guestsData?.online_guests ?? 0} · 24h {guestsData?.dau_guests ?? 0}
                      </span>
                    </div>
                    <p className="mb-3 text-[11px] text-slate-500">
                      游客无账号登录记录，按匿名浏览器去重并显示最近访问时间。
                    </p>
                    <GuestRecentList
                      visits={guestsData?.recent_guests ?? []}
                      loading={guestsQuery.isLoading}
                    />
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-5">
                    <h2 className="mb-3 text-sm font-bold text-white">终端设备分布</h2>
                    <div className="space-y-2.5">
                      {(overviewQuery.data?.device_breakdown ?? []).map((d) => (
                        <div
                          key={d.device_type}
                          className="flex items-center justify-between rounded-xl bg-[#131926] px-3.5 py-2.5 text-xs"
                        >
                          <span className="inline-flex items-center gap-2 font-semibold text-slate-200">
                            {d.device_type === 'desktop_native' || d.device_type === 'switch' ? (
                              <Laptop className="h-4 w-4 text-[#6E8EFB]" />
                            ) : (
                              <MonitorSmartphone className="h-4 w-4 text-sky-400" />
                            )}
                            {d.device_type === 'switch'
                              ? '终端客户端'
                              : d.device_type === 'desktop_native'
                                ? '桌面客户端'
                                : d.device_type === 'web'
                                  ? 'Web / 车机'
                                  : d.device_type}
                          </span>
                          <span className="tabular-nums text-slate-400">
                            实时 <strong className="text-emerald-400">{d.online_count}</strong> · 凭证{' '}
                            <strong className="text-white">{d.active_count}</strong> / 历史 {d.total_count}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-5">
                    <div className="mb-3 flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white">最近审计记录</h2>
                      <button
                        type="button"
                        onClick={() => setSection('audit')}
                        className="text-xs font-semibold text-[#8FA8FF] hover:underline"
                      >
                        全部 →
                      </button>
                    </div>
                    <div className="space-y-2">
                      {(overviewQuery.data?.recent_audits ?? []).slice(0, 6).map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[#131926] px-3 py-2 text-[11px]"
                        >
                          <span className="truncate font-mono text-[#9FB5FF]">{ev.action}</span>
                          <span className="flex-shrink-0 text-slate-500">
                            {formatTime(ev.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {section === 'users' && (
            <div className="space-y-4">
              {/* Live Visitor & Account Activity Summary */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-cyan-400/20 bg-[#0E131E] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-cyan-200">
                      <Globe className="h-3.5 w-3.5 text-cyan-400" />
                      当前活跃游客 (15m)
                    </span>
                    <button
                      type="button"
                      onClick={() => setGuestsExpanded((prev) => !prev)}
                      className="text-[11px] font-semibold text-cyan-300 hover:underline"
                    >
                      {guestsExpanded ? '收起访问明细' : '查看访问时间'}
                    </button>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2.5">
                    <span className="text-2xl font-black tabular-nums text-cyan-300">
                      {guestsData?.online_guests ?? '—'}
                    </span>
                    <span className="text-[11px] tabular-nums text-slate-400">
                      24h 独立游客 {guestsData?.dau_guests ?? 0} · 按浏览器去重
                    </span>
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-[#0E131E] p-4">
                  <div className="text-[11px] font-semibold text-slate-400">
                    当前在线账号 (15m)
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2.5">
                    <span className="text-2xl font-black tabular-nums text-emerald-400">
                      {stats?.online_users ?? '—'}
                    </span>
                    <span className="text-[11px] tabular-nums text-slate-400">
                      24h 活跃 {stats?.dau_users ?? 0} · 总注册 {stats?.total_users ?? 0}
                    </span>
                  </div>
                </div>
              </div>

              {guestsExpanded && (
                <div className="rounded-2xl border border-cyan-400/20 bg-[#0E131E] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-white">
                        近 24 小时匿名游客访问记录（最近 8 条）
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        游客未登录账号，仅统计最近访问时间与本次进入时间，与下方账号登录时间分开展示。
                      </div>
                    </div>
                    <span className="text-[11px] tabular-nums text-cyan-300">
                      当前活跃 {guestsData?.online_guests ?? 0} / 24h {guestsData?.dau_guests ?? 0}
                    </span>
                  </div>
                  <GuestRecentList
                    visits={guestsData?.recent_guests ?? []}
                    loading={guestsQuery.isLoading}
                  />
                </div>
              )}

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-[#0E131E] p-4">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="搜索用户名、昵称或 UUID..."
                    className="w-full rounded-xl border border-white/12 bg-[#141A27] py-2 pl-9 pr-3 text-sm text-white placeholder-slate-500 outline-none focus:border-[#6E8EFB]"
                  />
                </div>
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as 'all' | 'admin' | 'member')}
                  className="rounded-xl border border-white/12 bg-[#141A27] px-3 py-2 text-xs font-semibold text-slate-200"
                >
                  <option value="all">全部角色</option>
                  <option value="admin">仅管理员</option>
                  <option value="member">仅普通用户</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'disabled')}
                  className="rounded-xl border border-white/12 bg-[#141A27] px-3 py-2 text-xs font-semibold text-slate-200"
                >
                  <option value="all">全部状态</option>
                  <option value="active">仅正常</option>
                  <option value="disabled">仅已禁用</option>
                </select>
                <span className="text-xs text-slate-400">
                  显示 {usersQuery.data?.users.length ?? 0} / 总计 {usersQuery.data?.total ?? 0} 位用户
                </span>
              </div>

              {/* Users Table */}
              <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0E131E]">
                <table className="w-full min-w-[860px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 bg-[#121826] text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-4 py-3">用户</th>
                      <th className="px-3 py-3">角色 / 状态</th>
                      <th className="px-3 py-3">活跃设备</th>
                      <th className="px-3 py-3">夸克网盘 / 缓存</th>
                      <th className="px-3 py-3">历史 / 收藏</th>
                      <th className="px-3 py-3">上次登录时间 / 注册</th>
                      <th className="px-4 py-3 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {usersQuery.isLoading ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-slate-400">
                          <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#6E8EFB]" />
                        </td>
                      </tr>
                    ) : (usersQuery.data?.users ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-slate-500">
                          没有匹配的用户
                        </td>
                      </tr>
                    ) : (
                      (usersQuery.data?.users ?? []).map((u) => (
                        <tr
                          key={u.id}
                          className="transition hover:bg-white/[0.03]"
                        >
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedUserId(u.id)}
                              className="flex items-center gap-3 text-left"
                            >
                              <div
                                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-xs font-black text-white"
                                style={{ backgroundColor: u.avatar_color }}
                              >
                                {u.display_name.slice(0, 1).toUpperCase()}
                              </div>
                              <div>
                                <div className="font-bold text-white hover:text-[#9FB5FF]">
                                  {u.display_name}
                                </div>
                                <div className="font-mono text-[11px] text-slate-400">
                                  @{u.username}
                                </div>
                              </div>
                            </button>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                  u.role === 'admin'
                                    ? 'bg-[#6E8EFB]/20 text-[#9FB5FF]'
                                    : 'bg-white/10 text-slate-300'
                                }`}
                              >
                                {u.role === 'admin' ? '管理员' : '普通用户'}
                              </span>
                              <span
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                  u.status === 'active'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-rose-500/20 text-rose-300'
                                }`}
                              >
                                {u.status === 'active' ? '正常' : '禁用'}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-3 tabular-nums">
                            <span className="font-bold text-white">{u.active_session_count}</span>
                            <span className="text-slate-500"> / {u.total_session_count}</span>
                          </td>
                          <td className="px-3 py-3">
                            {u.cloud_account_count > 0 ? (
                              <div>
                                <div className="flex items-center gap-1.5 text-emerald-300">
                                  <Cloud className="h-3.5 w-3.5" />
                                  <span>{u.cloud_account_count} 个通道</span>
                                  {u.has_vip_quark && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1 py-0.2 text-[10px] font-bold text-amber-300">
                                      <Crown className="h-2.5 w-2.5" />
                                      SVIP
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 text-[11px] tabular-nums text-slate-500">
                                  缓存 {formatBytes(u.sandbox_used_bytes)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-500">未绑定</span>
                            )}
                          </td>
                          <td className="px-3 py-3 tabular-nums text-slate-300">
                            <div className="inline-flex items-center gap-2.5">
                              <span className="inline-flex items-center gap-1">
                                <History className="h-3 w-3 text-slate-500" />
                                {u.watch_history_count}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Bookmark className="h-3 w-3 text-slate-500" />
                                {u.watchlist_count}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-[11px] tabular-nums text-slate-400">
                            <div className="whitespace-nowrap text-slate-200">
                              上次登录：{formatTime(u.last_login_at, '尚未登录')}
                            </div>
                            <div className="whitespace-nowrap text-slate-500">
                              注册时间：{formatTime(u.created_at)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedUserId(u.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#6E8EFB]/35 bg-[#6E8EFB]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#B3C4FF] hover:bg-[#6E8EFB]/25"
                              >
                                <Eye className="h-3 w-3" />
                                管理全部
                              </button>
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleToggleUserStatus(u)}
                                className={`rounded-lg border p-1.5 transition ${
                                  u.status === 'active'
                                    ? 'border-amber-400/25 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                                    : 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                }`}
                                title={u.status === 'active' ? '禁用用户' : '恢复启用'}
                              >
                                {u.status === 'active' ? (
                                  <Ban className="h-3.5 w-3.5" />
                                ) : (
                                  <UserCheck className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleDeleteUser(u)}
                                className="rounded-lg border border-rose-400/25 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/25"
                                title="永久删除"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'sessions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0E131E] p-4">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                    placeholder="搜索用户名、设备名或 IP..."
                    className="w-full rounded-xl border border-white/12 bg-[#141A27] py-2 pl-9 pr-3 text-sm text-white outline-none focus:border-[#6E8EFB]"
                  />
                </div>
                <div className="inline-flex rounded-xl border border-white/10 bg-[#141A27] p-1 text-xs">
                  {(
                    [
                      ['online', '实时在线 (15m)'],
                      ['valid', '有效登录凭证'],
                      ['all', '全部历史'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSessionFilter(key)}
                      className={`rounded-lg px-3 py-1 font-semibold transition ${
                        sessionFilter === key
                          ? 'bg-white text-[#06080D]'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0E131E]">
                <table className="w-full min-w-[780px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 bg-[#121826] text-[11px] font-bold uppercase text-slate-400">
                      <th className="px-4 py-3">所属用户</th>
                      <th className="px-3 py-3">设备</th>
                      <th className="px-3 py-3">IP 地址</th>
                      <th className="px-3 py-3">状态</th>
                      <th className="px-3 py-3">最近活跃 / 过期时间</th>
                      <th className="px-4 py-3 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {(sessionsQuery.data?.sessions ?? []).map((s) => (
                      <tr key={s.id} className="hover:bg-white/[0.03]">
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedUserId(s.user_id)}
                            className="font-bold text-white hover:text-[#9FB5FF]"
                          >
                            {s.display_name}{' '}
                            <span className="font-mono font-normal text-slate-400">
                              @{s.username}
                            </span>
                          </button>
                        </td>
                        <td className="px-3 py-3 text-slate-200">
                          {s.device_name}{' '}
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-400">
                            {s.device_type}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-mono text-slate-400">
                          {s.ip_address || '—'}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold ${
                              s.is_online
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : s.is_active
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-white/10 text-slate-400'
                            }`}
                          >
                            {s.is_online && (
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            )}
                            {s.is_online
                              ? '实时在线'
                              : s.is_active
                                ? '有效凭证'
                                : s.revoked_at
                                  ? '已吊销'
                                  : '已过期'}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-[11px] text-slate-400">
                          <div>活跃：{formatTime(s.last_used_at)}</div>
                          <div className="text-slate-500">到期：{formatTime(s.expires_at)}</div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {s.is_active && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={async () => {
                                setActionBusy(true);
                                try {
                                  await adminApi.revokeSession(s.id);
                                  showToast('ok', `已踢下线 ${s.username} 的 ${s.device_name}`);
                                  refreshAll();
                                } catch (err) {
                                  showToast('err', err instanceof AdminApiError ? err.message : '操作失败');
                                } finally {
                                  setActionBusy(false);
                                }
                              }}
                              className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                            >
                              踢下线
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'cloud' && (
            <div className="space-y-4">
              {/* Global Shared Quark Default Banner */}
              <div
                className={`rounded-2xl border p-4 ${
                  sharedDefault?.enabled
                    ? 'border-amber-400/35 bg-gradient-to-r from-amber-500/12 via-[#0E131E] to-emerald-500/10'
                    : 'border-white/10 bg-[#0E131E]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Crown
                        className={`h-4 w-4 ${
                          sharedDefault?.enabled ? 'text-amber-300' : 'text-slate-500'
                        }`}
                      />
                      <span className="text-sm font-extrabold text-white">
                        全站默认共享夸克会员（含游客）
                      </span>
                      {sharedDefault?.enabled ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          已开启共享
                        </span>
                      ) : (
                        <span className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                          未开启
                        </span>
                      )}
                    </div>

                    {sharedDefault?.enabled ? (
                      <div className="space-y-0.5 text-xs text-slate-300">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            当前共享账号：
                            <strong className="text-amber-200">
                              {sharedDefault.owner_display_name || sharedDefault.owner_username}
                            </strong>{' '}
                            <span className="font-mono text-slate-400">
                              @{sharedDefault.owner_username}
                            </span>
                          </span>
                          {sharedDefault.is_vip && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              SVIP
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400">
                            可用通道：
                            {[
                              sharedDefault.has_web ? 'Web 转存' : null,
                              sharedDefault.has_tv ? 'TV 直连' : null,
                            ]
                              .filter(Boolean)
                              .join(' + ')}
                          </span>
                          {sharedDefault.updated_at && (
                            <span className="text-[11px] tabular-nums text-slate-500">
                              更新于 {formatTime(sharedDefault.updated_at)}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          所有注册账号与匿名游客默认使用该账号的夸克会员播放；若用户自行扫码/登录绑定个人夸克账号，将自动覆盖此默认通道。
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">
                        当前未开启全站共享，所有用户需绑定本人夸克账号。可在下方任意在线夸克账号卡片点击「设为全站共享」一键开启。
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {sharedDefault?.enabled && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleSetSharedQuark(null)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-4 py-2 text-xs font-extrabold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        一键取消全站共享
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0E131E] p-4">
                <div>
                  <div className="text-sm font-bold text-white">全站夸克网盘管理</div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    系统每 6 小时自动检测并刷新所有在线账号的登录状态；也可在此一键刷新或管理缓存空间。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={async () => {
                    setActionBusy(true);
                    try {
                      const res = await adminApi.keepaliveAllCloudAccounts();
                      showToast(
                        'ok',
                        `全部刷新完成：正常 ${res.alive}，已过期 ${res.expired}，网络波动 ${res.transient}`,
                      );
                      refreshAll();
                    } catch (err) {
                      showToast('err', err instanceof AdminApiError ? err.message : '全部刷新失败');
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-4 py-2 text-xs font-extrabold text-[#06080D] hover:brightness-110 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
                  一键刷新全部登录状态
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {(cloudQuery.data?.accounts ?? []).map((acc) => (
                  <div
                    key={acc.id}
                    className="rounded-2xl border border-white/10 bg-[#0E131E] p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => setSelectedUserId(acc.user_id)}
                          className="text-sm font-bold text-white hover:text-[#9FB5FF]"
                        >
                          {acc.display_name}{' '}
                          <span className="font-mono text-xs font-normal text-slate-400">
                            @{acc.username}
                          </span>
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-semibold text-emerald-300">
                            {acc.account_hint || '夸克账号'}
                          </span>
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                            {acc.provider_type}
                          </span>
                          {acc.is_vip && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              <Crown className="h-2.5 w-2.5" />
                              SVIP
                            </span>
                          )}
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              acc.auth_status === 'active'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {acc.auth_status}
                          </span>
                          {sharedDefault?.enabled &&
                            sharedDefault.owner_user_id === acc.user_id && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 ring-1 ring-amber-400/35">
                                全站默认共享
                              </span>
                            )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {sharedDefault?.enabled &&
                        sharedDefault.owner_user_id === acc.user_id ? (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleSetSharedQuark(null)}
                            className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                          >
                            取消共享
                          </button>
                        ) : (
                          acc.auth_status === 'active' && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() =>
                                void handleSetSharedQuark(acc.user_id, acc.username)
                              }
                              className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                            >
                              设为全站共享
                            </button>
                          )
                        )}
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={async () => {
                            setActionBusy(true);
                            try {
                              const r = await adminApi.refreshCloudAccount(acc.id);
                              showToast('ok', `${acc.username} 登录状态检测：${r.status}`);
                              refreshAll();
                            } catch (err) {
                              showToast('err', err instanceof AdminApiError ? err.message : '刷新登录状态失败');
                            } finally {
                              setActionBusy(false);
                            }
                          }}
                          className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20"
                        >
                          刷新状态
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={async () => {
                            if (!window.confirm(`确定解绑 ${acc.username} 的夸克账号？`)) return;
                            setActionBusy(true);
                            try {
                              await adminApi.deleteCloudAccount(acc.id);
                              showToast('ok', `已解绑 ${acc.username} 的夸克通道`);
                              refreshAll();
                            } catch (err) {
                              showToast('err', err instanceof AdminApiError ? err.message : '解绑失败');
                            } finally {
                              setActionBusy(false);
                            }
                          }}
                          className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-1.5 text-rose-200 hover:bg-rose-500/25"
                          title="强制解绑"
                        >
                          <Unlink className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-2.5 text-[11px] text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                        缓存 {formatBytes(acc.sandbox_used_bytes)} ({acc.cached_transfer_count} 文件) /{' '}
                        {acc.sandbox_quota_bytes > 0 ? formatBytes(acc.sandbox_quota_bytes) : '无限制'}
                      </span>
                      <span>最近校验：{formatTime(acc.last_verified_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'sources' && <AdminSourceQualityPanel onToast={showToast} />}

          {section === 'ops' && (
            <div className="-mx-4 -my-4 sm:-mx-6 sm:-my-6">
              <AdminPage />
            </div>
          )}

          {section === 'audit' && (
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0E131E]">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 bg-[#121826] text-[11px] font-bold uppercase text-slate-400">
                    <th className="px-4 py-3">时间</th>
                    <th className="px-3 py-3">操作动作</th>
                    <th className="px-3 py-3">操作人</th>
                    <th className="px-3 py-3">对象</th>
                    <th className="px-4 py-3">详情 Metadata</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {(auditQuery.data?.audit_logs ?? []).map((ev) => (
                    <tr key={ev.id} className="hover:bg-white/[0.03]">
                      <td className="px-4 py-2.5 whitespace-nowrap text-[11px] text-slate-400">
                        {formatTime(ev.created_at)}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold text-[#9FB5FF]">
                        {ev.action}
                      </td>
                      <td className="px-3 py-2.5 text-slate-200">
                        {ev.actor_username || String(ev.metadata?.by || 'admin')}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-400">
                        {ev.object_type}
                        {ev.object_id ? ` · ${ev.object_id.slice(0, 12)}` : ''}
                      </td>
                      <td className="max-w-md truncate px-4 py-2.5 font-mono text-[11px] text-slate-500">
                        {JSON.stringify(ev.metadata)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <AdminCreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          showToast('ok', '新用户已创建');
          refreshAll();
        }}
      />

      <AdminUserDetailDrawer
        userId={selectedUserId}
        onClose={() => setSelectedUserId(null)}
        onChanged={refreshAll}
      />
    </div>
  );
}
