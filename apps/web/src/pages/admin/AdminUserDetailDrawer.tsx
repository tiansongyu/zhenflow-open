import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bookmark,
  CheckCircle2,
  Clock,
  Cloud,
  Crown,
  HardDrive,
  History,
  KeyRound,
  Laptop,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Unlink,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  adminApi,
  AdminApiError,
  type AdminCloudAccountDto,
} from '../../lib/adminApi';
import { formatBytes } from '../../lib/format';

const PALETTE = [
  '#6E8EFB',
  '#34D399',
  '#A78BFA',
  '#38BDF8',
  '#FB7185',
  '#FBBF24',
  '#2DD4BF',
  '#F472B6',
];

type DetailTab = 'profile' | 'sessions' | 'cloud' | 'history' | 'watchlist' | 'audit';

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

function formatDurationMs(ms?: number | null): string {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface Props {
  userId: string | null;
  onClose: () => void;
  onChanged: () => void;
}

export function AdminUserDetailDrawer({ userId, onClose, onChanged }: Props) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<DetailTab>('profile');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Editable profile & preferences state
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [avatarColor, setAvatarColor] = useState('#6E8EFB');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [status, setStatus] = useState<'active' | 'disabled'>('active');
  const [preferredRegion, setPreferredRegion] = useState('US');
  const [preferredLocale, setPreferredLocale] = useState('zh-CN');
  const [preferQuarkFirst, setPreferQuarkFirst] = useState(true);
  const [autoSkipIntro, setAutoSkipIntro] = useState(false);

  // Reset password state
  const [newPassword, setNewPassword] = useState('');
  const [revokeOnReset, setRevokeOnReset] = useState(true);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['admin-user-detail', userId],
    queryFn: () => adminApi.getUserDetail(userId!),
    enabled: Boolean(userId),
  });

  useEffect(() => {
    setNotice(null);
    setNewPassword('');
    setTab('profile');
  }, [userId]);

  useEffect(() => {
    if (!data) return;
    setUsername(data.user.username);
    setDisplayName(data.user.display_name);
    setAvatarColor(data.user.avatar_color);
    setRole(data.user.role);
    setStatus(data.user.status);
    if (data.preferences) {
      setPreferredRegion(data.preferences.preferred_region);
      setPreferredLocale(data.preferences.preferred_locale);
      setPreferQuarkFirst(data.preferences.prefer_quark_first);
      setAutoSkipIntro(data.preferences.auto_skip_intro);
    } else {
      setPreferredRegion('US');
      setPreferredLocale('zh-CN');
      setPreferQuarkFirst(true);
      setAutoSkipIntro(false);
    }
  }, [data]);

  if (!userId) return null;

  const runAction = async (fn: () => Promise<string>) => {
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn();
      setNotice({ type: 'ok', text: msg });
      await refetch();
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-sessions'] });
      queryClient.invalidateQueries({ queryKey: ['admin-cloud-accounts'] });
      onChanged();
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof AdminApiError ? err.message : '操作失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfile = () =>
    runAction(async () => {
      await adminApi.updateUser(userId, {
        username: username.trim(),
        display_name: displayName.trim(),
        avatar_color: avatarColor,
        role,
        status,
        preferred_region: preferredRegion,
        preferred_locale: preferredLocale,
        prefer_quark_first: preferQuarkFirst,
        auto_skip_intro: autoSkipIntro,
      });
      return '用户资料与偏好设置已保存生效';
    });

  const handleResetPassword = () =>
    runAction(async () => {
      if (newPassword.length < 4) throw new AdminApiError(400, '新密码至少 4 位');
      const res = await adminApi.resetUserPassword(userId, newPassword, revokeOnReset);
      setNewPassword('');
      return `密码已重置（同步下线 ${res.revoked_sessions} 台设备）`;
    });

  const handleDeleteUser = async () => {
    if (!data) return;
    if (
      !window.confirm(
        `确定永久删除用户「${data.user.username}」吗？\n该用户的所有会话、夸克绑定、观影历史和收藏将全部级联删除，无法恢复！`,
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await adminApi.deleteUser(userId);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      onChanged();
      onClose();
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof AdminApiError ? err.message : '删除用户失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateCloudQuota = (acc: AdminCloudAccountDto) => {
    const curGb = acc.sandbox_quota_bytes > 0 ? Math.round(acc.sandbox_quota_bytes / 1024 ** 3) : 0;
    const raw = window.prompt(
      '请输入新的沙盒缓存上限（单位 GB，填 0 表示无限制）：',
      String(curGb),
    );
    if (raw === null) return;
    const gb = Number(raw);
    if (!Number.isFinite(gb) || gb < 0) {
      setNotice({ type: 'err', text: '请输入有效的非负数字' });
      return;
    }
    void runAction(async () => {
      await adminApi.updateCloudAccount(acc.id, {
        sandbox_quota_bytes: Math.round(gb * 1024 ** 3),
      });
      return gb === 0 ? '已将沙盒配额设为无限制' : `已将沙盒配额更新为 ${gb} GB`;
    });
  };

  const tabs: { id: DetailTab; label: string; count?: number }[] = [
    { id: 'profile', label: '资料与密码' },
    { id: 'sessions', label: '登录设备', count: data?.sessions.filter((s) => s.is_active).length },
    { id: 'cloud', label: '夸克网盘', count: data?.cloud_accounts.length },
    { id: 'history', label: '观影历史', count: data?.watch_history.length },
    { id: 'watchlist', label: '收藏片单', count: data?.watchlist.length },
    { id: 'audit', label: '操作审计', count: data?.audit_events.length },
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-white/12 bg-[#0C1018] shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-4">
          {data ? (
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl text-base font-black text-white shadow-inner"
                style={{ backgroundColor: data.user.avatar_color }}
              >
                {data.user.display_name.slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-extrabold text-white">
                    {data.user.display_name}
                  </h2>
                  <span className="font-mono text-xs text-slate-400">@{data.user.username}</span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                      data.user.role === 'admin'
                        ? 'bg-[#6E8EFB]/20 text-[#9FB5FF]'
                        : 'bg-white/10 text-slate-300'
                    }`}
                  >
                    {data.user.role === 'admin' ? '管理员' : '普通用户'}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                      data.user.status === 'active'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {data.user.status === 'active' ? '正常' : '已禁用'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                  <span className="font-mono">{data.user.id}</span>
                  <span className="tabular-nums">注册：{formatTime(data.user.created_at)}</span>
                  <span className="tabular-nums text-slate-300">
                    上次登录：{formatTime(data.user.last_login_at, '尚未登录')}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-[#6E8EFB]" />
              加载用户完整档案...
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tab Strip */}
        <div className="zf-no-scrollbar flex gap-1 overflow-x-auto border-b border-white/10 bg-[#0A0D14] px-6 py-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-[#6E8EFB]/20 text-white ring-1 ring-[#6E8EFB]/45'
                  : 'text-slate-400 hover:bg-white/6 hover:text-slate-200'
              }`}
            >
              {t.label}
              {typeof t.count === 'number' && (
                <span className="rounded bg-white/10 px-1.5 py-0.2 text-[10px] tabular-nums text-slate-300">
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Feedback Banner */}
        {notice && (
          <div
            className={`mx-6 mt-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              notice.type === 'ok'
                ? 'border-emerald-400/35 bg-emerald-950/60 text-emerald-200'
                : 'border-rose-400/35 bg-rose-950/60 text-rose-200'
            }`}
          >
            <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
            <span>{notice.text}</span>
          </div>
        )}

        {/* Drawer Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {isLoading || !data ? (
            <div className="flex h-52 items-center justify-center text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-[#6E8EFB]" />
            </div>
          ) : tab === 'profile' ? (
            <div className="space-y-6">
              {/* Account Fields */}
              <section className="rounded-2xl border border-white/10 bg-[#121724] p-5">
                <div className="mb-4 flex items-center gap-2 text-sm font-bold text-white">
                  <UserIcon className="h-4 w-4 text-[#6E8EFB]" />
                  基础资料与权限
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-400">用户名</label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-400">显示昵称</label>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-400">账号角色</label>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as 'admin' | 'member')}
                      className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
                    >
                      <option value="member">普通用户 (member)</option>
                      <option value="admin">管理员 (admin)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-400">账号状态</label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value as 'active' | 'disabled')}
                      className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
                    >
                      <option value="active">正常启用 (active)</option>
                      <option value="disabled">禁用并踢下线 (disabled)</option>
                    </select>
                  </div>
                </div>

                <div className="mt-4">
                  <label className="mb-1.5 block text-xs font-semibold text-slate-400">头像徽标色</label>
                  <div className="flex flex-wrap gap-2">
                    {PALETTE.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setAvatarColor(c)}
                        className={`h-7 w-7 rounded-full border-2 transition ${
                          avatarColor === c ? 'scale-110 border-white' : 'border-transparent opacity-70 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>

                {/* Preferences */}
                <div className="mt-5 border-t border-white/10 pt-4">
                  <div className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
                    用户播放与片单偏好
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-slate-400">默认地区 (Region)</label>
                      <select
                        value={preferredRegion}
                        onChange={(e) => setPreferredRegion(e.target.value)}
                        className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white"
                      >
                        <option value="US">US (全球/北美)</option>
                        <option value="CN">CN (中国大陆)</option>
                        <option value="HK">HK (中国香港)</option>
                        <option value="TW">TW (中国台湾)</option>
                        <option value="JP">JP (日本)</option>
                        <option value="KR">KR (韩国)</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-400">首选语言 (Locale)</label>
                      <select
                        value={preferredLocale}
                        onChange={(e) => setPreferredLocale(e.target.value)}
                        className="w-full rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white"
                      >
                        <option value="zh-CN">简体中文 (zh-CN)</option>
                        <option value="zh-TW">繁體中文 (zh-TW)</option>
                        <option value="en-US">English (en-US)</option>
                      </select>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-5 text-xs text-slate-200">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={preferQuarkFirst}
                        onChange={(e) => setPreferQuarkFirst(e.target.checked)}
                        className="h-4 w-4 rounded accent-[#34D399]"
                      />
                      优先使用夸克网盘高码率片源
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={autoSkipIntro}
                        onChange={(e) => setAutoSkipIntro(e.target.checked)}
                        className="h-4 w-4 rounded accent-[#6E8EFB]"
                      />
                      自动跳过片头
                    </label>
                  </div>
                </div>

                <div className="mt-5 flex justify-end">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveProfile}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#6E8EFB] px-4 py-2 text-xs font-extrabold text-[#06080D] hover:brightness-110 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存资料与偏好
                  </button>
                </div>
              </section>

              {/* Reset Password */}
              <section className="rounded-2xl border border-white/10 bg-[#121724] p-5">
                <div className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
                  <KeyRound className="h-4 w-4 text-amber-400" />
                  管理员重置密码
                </div>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="输入新密码（至少 4 位）"
                    className="flex-1 rounded-xl border border-white/12 bg-[#0B0F18] px-3 py-2 text-sm text-white outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    disabled={busy || newPassword.length < 4}
                    onClick={handleResetPassword}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-[#06080D] hover:brightness-110 disabled:opacity-50"
                  >
                    重置密码
                  </button>
                </div>
                <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                  <input
                    type="checkbox"
                    checked={revokeOnReset}
                    onChange={(e) => setRevokeOnReset(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-amber-400"
                  />
                  重置后强制下线该用户的全部已登录设备
                </label>
              </section>

              {/* Danger Zone */}
              <section className="rounded-2xl border border-rose-500/25 bg-rose-950/20 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold text-rose-300">危险操作：永久删除用户</div>
                    <p className="mt-0.5 text-xs text-rose-200/70">
                      级联清空该用户的全部会话、夸克凭证、观影历史与收藏，操作不可撤销。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDeleteUser}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/20 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/35 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    永久删除此用户
                  </button>
                </div>
              </section>
            </div>
          ) : tab === 'sessions' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  共 {data.sessions.length} 条会话记录（实时在线 {data.sessions.filter((s) => s.is_online).length} · 有效凭证 {data.sessions.filter((s) => s.is_active).length} 条）
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      const res = await adminApi.revokeAllUserSessions(userId);
                      return `已强制下线 ${res.revoked_count} 个活跃会话`;
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  全部强制下线
                </button>
              </div>

              {data.sessions.length === 0 ? (
                <div className="rounded-xl border border-white/10 p-8 text-center text-xs text-slate-500">
                  暂无登录设备记录
                </div>
              ) : (
                <div className="space-y-2.5">
                  {data.sessions.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121724] p-3.5"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/8 text-slate-300">
                          {s.device_type === 'desktop_native' || s.device_type === 'switch' ? (
                            <Laptop className="h-4 w-4 text-[#6E8EFB]" />
                          ) : (
                            <MonitorSmartphone className="h-4 w-4 text-sky-400" />
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 text-sm font-semibold text-white">
                            {s.device_name}
                            <span
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                s.is_online
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : s.is_active
                                    ? 'bg-sky-500/15 text-sky-300'
                                    : 'bg-white/10 text-slate-400'
                              }`}
                            >
                              {s.is_online
                                ? '实时在线'
                                : s.is_active
                                  ? '有效凭证'
                                  : s.revoked_at
                                    ? '已吊销'
                                    : '已过期'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            类型：{s.device_type} · IP：{s.ip_address || '未知'} · 最近活跃：{formatTime(s.last_used_at)} · 到期：{formatTime(s.expires_at)}
                          </div>
                        </div>
                      </div>
                      {s.is_active && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await adminApi.revokeSession(s.id);
                              return `已下线设备「${s.device_name}」`;
                            })
                          }
                          className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                        >
                          踢下线
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : tab === 'cloud' ? (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  绑定夸克通道 {data.cloud_accounts.length} 个 · 沙盒转存缓存 {data.transfers.length} 个文件
                </span>
                {data.transfers.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        const res = await adminApi.purgeUserSandbox(userId);
                        return `已清理 ${res.purged_count} 条转存缓存，释放 ${formatBytes(res.freed_bytes)}`;
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    清空 /ZhenFlow_Cache
                  </button>
                )}
              </div>

              {data.cloud_accounts.length === 0 ? (
                <div className="rounded-xl border border-white/10 p-8 text-center text-xs text-slate-500">
                  该用户尚未绑定夸克网盘
                </div>
              ) : (
                <div className="space-y-3">
                  {data.cloud_accounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="rounded-xl border border-white/10 bg-[#121724] p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Cloud className="h-4 w-4 text-emerald-400" />
                          <span className="text-sm font-bold text-white">
                            {acc.account_hint || '夸克账号'}
                          </span>
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                            {acc.provider_type}
                          </span>
                          {acc.is_vip && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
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
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                const res = await adminApi.refreshCloudAccount(acc.id);
                                return `登录状态检测结果：${res.status}`;
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20"
                          >
                            <RefreshCw className="h-3 w-3" />
                            刷新登录状态
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleUpdateCloudQuota(acc)}
                            className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-white/15"
                          >
                            改配额
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              if (!window.confirm('确认强制解绑该夸克账号并销毁加密凭证？')) return;
                              void runAction(async () => {
                                await adminApi.deleteCloudAccount(acc.id);
                                return '已强制解绑该夸克通道';
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                          >
                            <Unlink className="h-3 w-3" />
                            解绑
                          </button>
                        </div>
                      </div>
                      <div className="mt-2.5 grid grid-cols-1 gap-1 text-[11px] text-slate-400 sm:grid-cols-2">
                        <span>
                          沙盒已用：{formatBytes(acc.sandbox_used_bytes)} /{' '}
                          {acc.sandbox_quota_bytes > 0 ? formatBytes(acc.sandbox_quota_bytes) : '无限制'}（{acc.cached_transfer_count} 文件）
                        </span>
                        <span>上次检测：{formatTime(acc.last_verified_at)}</span>
                        <span className="truncate font-mono text-slate-500">
                          Sandbox FID: {acc.sandbox_dir_fid || '未创建'}
                        </span>
                        <span>绑定时间：{formatTime(acc.created_at)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {data.transfers.length > 0 && (
                <div>
                  <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                    <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                    沙盒已转存文件 ({data.transfers.length})
                  </h4>
                  <div className="space-y-1.5">
                    {data.transfers.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-white/8 bg-[#121724]/80 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-200">
                            {t.media_title || t.source_name || t.saved_video_fid}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            {t.source_name || '—'} · FID: {t.saved_video_fid}
                          </div>
                        </div>
                        <div className="flex-shrink-0 text-right tabular-nums text-slate-400">
                          <div>{formatBytes(t.file_size_bytes)}</div>
                          <div className="text-[10px] text-slate-500">{formatTime(t.last_accessed_at)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : tab === 'history' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  最近 {data.watch_history.length} 部影片观影记录（每部仅保留最新进度）
                </span>
                {data.watch_history.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm('确认清空该用户的全部观影历史与播放进度？')) return;
                      void runAction(async () => {
                        const res = await adminApi.clearUserHistory(userId);
                        return `已清空 ${res.deleted_history} 条观影历史`;
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    清空全部历史
                  </button>
                )}
              </div>

              {data.watch_history.length === 0 ? (
                <div className="rounded-xl border border-white/10 p-8 text-center text-xs text-slate-500">
                  暂无观影历史
                </div>
              ) : (
                <div className="space-y-2">
                  {data.watch_history.map((h) => {
                    const pct =
                      h.duration_ms && h.duration_ms > 0
                        ? Math.min(100, Math.round((h.position_ms / h.duration_ms) * 100))
                        : 0;
                    return (
                      <div
                        key={h.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121724] p-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {h.poster_url ? (
                            <img
                              src={h.poster_url}
                              alt={h.media_title}
                              className="h-12 w-9 flex-shrink-0 rounded-md object-cover"
                            />
                          ) : (
                            <div className="flex h-12 w-9 flex-shrink-0 items-center justify-center rounded-md bg-white/10 text-slate-500">
                              <History className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-white">
                              {h.media_title}
                              {h.episode_number > 0 && (
                                <span className="ml-1.5 text-xs text-slate-400">
                                  S{h.season_number}E{h.episode_number}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                              <span>
                                进度 {formatDurationMs(h.position_ms)} / {formatDurationMs(h.duration_ms)} ({pct}%)
                              </span>
                              <span>· {h.device_type}</span>
                              <span>· {formatTime(h.watched_at)}</span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await adminApi.deleteUserHistoryItem(userId, h.id);
                              return '已删除该条观影历史';
                            })
                          }
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                          title="删除"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : tab === 'watchlist' ? (
            <div className="space-y-3">
              {data.watchlist.length === 0 ? (
                <div className="rounded-xl border border-white/10 p-8 text-center text-xs text-slate-500">
                  暂无片单收藏
                </div>
              ) : (
                data.watchlist.map((w) => (
                  <div
                    key={w.media_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121724] p-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {w.poster_url ? (
                        <img
                          src={w.poster_url}
                          alt={w.media_title}
                          className="h-12 w-9 flex-shrink-0 rounded-md object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-9 flex-shrink-0 items-center justify-center rounded-md bg-white/10 text-slate-500">
                          <Bookmark className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-white">
                          {w.media_title}{' '}
                          {w.release_year && (
                            <span className="text-xs text-slate-400">({w.release_year})</span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {w.kind} · 更新于 {formatTime(w.updated_at)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        value={w.list_status}
                        disabled={busy}
                        onChange={(e) =>
                          void runAction(async () => {
                            await adminApi.updateUserWatchlist(
                              userId,
                              w.media_id,
                              e.target.value as 'want_to_watch' | 'watching' | 'watched',
                            );
                            return '已更新收藏状态';
                          })
                        }
                        className="rounded-lg border border-white/12 bg-[#0B0F18] px-2.5 py-1 text-xs text-white"
                      >
                        <option value="want_to_watch">想看</option>
                        <option value="watching">在看</option>
                        <option value="watched">已看</option>
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            await adminApi.deleteUserWatchlistItem(userId, w.media_id);
                            return '已从片单移除';
                          })
                        }
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {data.audit_events.length === 0 ? (
                <div className="rounded-xl border border-white/10 p-8 text-center text-xs text-slate-500">
                  暂无关联的操作审计记录
                </div>
              ) : (
                data.audit_events.map((ev) => (
                  <div
                    key={ev.id}
                    className="rounded-xl border border-white/10 bg-[#121724] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono font-bold text-[#9FB5FF]">
                        <Activity className="h-3.5 w-3.5" />
                        {ev.action}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <Clock className="h-3 w-3" />
                        {formatTime(ev.created_at)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Shield className="h-3 w-3 text-emerald-400" />
                        操作人：{ev.actor_username || String(ev.metadata?.by || 'admin')}
                      </span>
                      <span className="truncate font-mono text-slate-500">
                        {JSON.stringify(ev.metadata)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
