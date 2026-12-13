import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  Monitor,
  Sliders,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { loadPlayerPrefs, savePlayerPrefs } from '../lib/playerPrefs';
import { useAuth } from '../contexts/AuthContext';
import type { UserPreferences, UserSessionDto } from '../types/api';

const AVATAR_SWATCHES = [
  '#6E8EFB',
  '#34D399',
  '#F59E0B',
  '#F43F5E',
  '#A855F7',
  '#06B6D4',
];

const SKIP_INTRO_CHOICES = [60, 90, 120] as const;

function DeviceIcon({ type }: { type: string }) {
  if (type === 'desktop_native' || type === 'switch') return <Monitor className="h-4 w-4 text-emerald-400" />;
  return <Laptop className="h-4 w-4 text-[#6E8EFB]" />;
}

export function ProfileModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, refreshMe } = useAuth();
  const [tab, setTab] = useState<'profile' | 'password'>('profile');
  const [displayName, setDisplayName] = useState(user?.display_name || '');
  const [avatarColor, setAvatarColor] = useState(user?.avatar_color || '#6E8EFB');
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  useEffect(() => {
    if (open && user) {
      setDisplayName(user.display_name || user.username);
      setAvatarColor(user.avatar_color || '#6E8EFB');
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setFeedback(null);
    }
  }, [open, user]);

  if (!open || !user) return null;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed || trimmed.length > 32) {
      setFeedback({ type: 'err', msg: '昵称需为 1–32 个字符' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await api.updateProfile({ display_name: trimmed, avatar_color: avatarColor });
      await refreshMe();
      setFeedback({ type: 'ok', msg: '个人资料已更新' });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof ApiError ? err.message : '保存资料失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 6) {
      setFeedback({ type: 'err', msg: '新密码至少需要 6 个字符' });
      return;
    }
    if (newPwd !== confirmPwd) {
      setFeedback({ type: 'err', msg: '两次输入的新密码不一致' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await api.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setFeedback({ type: 'ok', msg: '密码已修改成功' });
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof ApiError ? err.message : '修改密码失败' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <div className="zf-glass-strong relative z-10 w-full max-w-md rounded-2xl p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <UserIcon className="h-4 w-4 text-[#6E8EFB]" />
            <h2 className="text-lg font-bold text-white">个人资料与安全</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 rounded-xl bg-black/45 p-1">
          <button
            type="button"
            onClick={() => {
              setTab('profile');
              setFeedback(null);
            }}
            className={`rounded-lg py-1.5 text-xs font-bold transition ${
              tab === 'profile' ? 'bg-white text-[#08090C]' : 'text-slate-400 hover:text-white'
            }`}
          >
            昵称与头像
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('password');
              setFeedback(null);
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold transition ${
              tab === 'password' ? 'bg-white text-[#08090C]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            修改密码
          </button>
        </div>

        {tab === 'profile' ? (
          <form onSubmit={handleSaveProfile} className="mt-4 space-y-4">
            <div className="flex items-center gap-3.5 rounded-xl border border-white/10 bg-white/[0.04] p-3">
              <span
                className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full text-lg font-black text-white shadow-lg"
                style={{ backgroundColor: avatarColor }}
              >
                {(displayName.trim() || user.username).slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-white">
                  {displayName.trim() || user.username}
                </div>
                <div className="text-xs text-slate-400">
                  @{user.username}
                  {user.phone_masked && (
                    <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      {user.phone_masked}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300">显示昵称</label>
              <input
                type="text"
                maxLength={32}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="输入新昵称"
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3.5 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300">头像主题色</label>
              <div className="mt-2 flex items-center gap-2.5">
                {AVATAR_SWATCHES.map((hex) => {
                  const active = avatarColor.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setAvatarColor(hex)}
                      aria-label={`选择颜色 ${hex}`}
                      className={`flex h-8 w-8 items-center justify-center rounded-full transition ${
                        active ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0E1119]' : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: hex }}
                    >
                      {active && <Check className="h-4 w-4 text-white" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {feedback && (
              <p className={`text-xs font-medium ${feedback.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}>
                {feedback.msg}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/10"
              >
                关闭
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200 disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存资料'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSavePassword} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-300">当前密码</label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={currentPwd}
                onChange={(e) => setCurrentPwd(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3.5 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300">新密码（至少 6 位）</label>
              <input
                type="password"
                required
                minLength={6}
                autoComplete="new-password"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3.5 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300">确认新密码</label>
              <input
                type="password"
                required
                minLength={6}
                autoComplete="new-password"
                value={confirmPwd}
                onChange={(e) => setConfirmPwd(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3.5 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
              />
            </div>

            {feedback && (
              <p className={`text-xs font-medium ${feedback.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}>
                {feedback.msg}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/10"
              >
                关闭
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200 disabled:opacity-50"
              >
                {saving ? '提交中...' : '更新密码'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function SessionsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState<UserSessionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.getSessions();
      setSessions(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '无法加载设备会话');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  if (!open) return null;

  const handleRevoke = async (session: UserSessionDto) => {
    try {
      await api.revokeSession(session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      if (session.is_current) {
        onClose();
        await logout();
        navigate('/login', { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '下线设备失败');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <div className="zf-glass-strong relative z-10 w-full max-w-lg rounded-2xl p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div>
            <h2 className="text-lg font-bold text-white">已登录设备</h2>
            <p className="text-xs text-slate-400">查看当前账号的所有活跃设备，可随时安全下线</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-rose-400/30 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        <div className="mt-4 max-h-80 space-y-2.5 overflow-y-auto pr-1">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : sessions.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">暂无活跃设备记录</div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#141720]/80 px-4 py-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-white/5">
                    <DeviceIcon type={s.device_type} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-white">
                        {s.device_name}
                      </span>
                      {s.is_current && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                          当前设备
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                      <span>{s.ip_address || '未知 IP'}</span>
                      <span>·</span>
                      <span>最近活跃 {formatRelativeTime(s.last_used_at)}</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRevoke(s)}
                  className="inline-flex flex-shrink-0 items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {s.is_current ? '退出' : '下线'}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function PreferencesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, preferences, updateGuestPreferences, refreshMe } = useAuth();
  const [form, setForm] = useState<UserPreferences>(preferences);
  const [skipIntroSec, setSkipIntroSec] = useState<number>(() => loadPlayerPrefs().skipIntroSec);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setForm(preferences);
      setSkipIntroSec(loadPlayerPrefs().skipIntroSec);
      setSavedMsg(null);
    }
  }, [open, preferences]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      savePlayerPrefs({ skipIntroSec });
      if (!user) {
        updateGuestPreferences(form);
        setSavedMsg('游客偏好已保存本地，注册账号后将自动同步');
      } else {
        await api.updatePreferences(form);
        await refreshMe();
        setSavedMsg('观影偏好已保存');
      }
    } catch {
      setSavedMsg('保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <form
        onSubmit={handleSave}
        className="zf-glass-strong relative z-10 w-full max-w-md rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-[#6E8EFB]" />
            <h2 className="text-lg font-bold text-white">观影与片库偏好</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
              <Globe className="h-3.5 w-3.5 text-[#6E8EFB]" />
              热门榜单地区
            </label>
            <select
              value={form.preferred_region}
              onChange={(e) => setForm({ ...form, preferred_region: e.target.value })}
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
            >
              <option value="US">美国（Netflix / Apple TV+ 热门）</option>
              <option value="HK">中国香港</option>
              <option value="TW">中国台湾</option>
              <option value="JP">日本</option>
              <option value="GB">英国</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300">片名与简介语言</label>
            <select
              value={form.preferred_locale}
              onChange={(e) => setForm({ ...form, preferred_locale: e.target.value })}
              className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#141720] px-3 py-2 text-sm text-white focus:border-[#6E8EFB] focus:outline-none"
            >
              <option value="zh-CN">简体中文</option>
              <option value="zh-TW">繁體中文</option>
              <option value="en-US">English（原版英文片名）</option>
            </select>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3.5 py-3">
            <div>
              <div className="text-sm font-semibold text-white">优先使用夸克高速源</div>
              <div className="text-xs text-slate-400">有夸克原画通道时默认优先起播</div>
            </div>
            <input
              type="checkbox"
              checked={form.prefer_quark_first}
              onChange={(e) => setForm({ ...form, prefer_quark_first: e.target.checked })}
              className="h-4 w-4 accent-[#34D399]"
            />
          </label>

          <div className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-3">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-white">剧集自动跳过片头</div>
                <div className="text-xs text-slate-400">从头播放剧集时自动跳过片头曲</div>
              </div>
              <input
                type="checkbox"
                checked={form.auto_skip_intro}
                onChange={(e) => setForm({ ...form, auto_skip_intro: e.target.checked })}
                className="h-4 w-4 accent-[#6E8EFB]"
              />
            </label>
            <div className="mt-2.5 flex items-center justify-between border-t border-white/8 pt-2.5">
              <span className="text-xs text-slate-400">跳过时长</span>
              <div className="flex items-center gap-1.5">
                {SKIP_INTRO_CHOICES.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setSkipIntroSec(sec)}
                    className={`tabular-nums rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                      skipIntroSec === sec
                        ? 'bg-[#6E8EFB] text-white'
                        : 'bg-white/8 text-slate-300 hover:bg-white/15'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {savedMsg && <p className="mt-3 text-xs font-medium text-emerald-300">{savedMsg}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/10"
          >
            关闭
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-white px-5 py-2 text-xs font-bold text-[#08090C] hover:bg-slate-200 disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存设置'}
          </button>
        </div>
      </form>
    </div>
  );
}
