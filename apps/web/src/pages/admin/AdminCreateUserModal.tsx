import React, { useState } from 'react';
import { Loader2, UserPlus, X } from 'lucide-react';
import { adminApi, AdminApiError } from '../../lib/adminApi';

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

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export function AdminCreateUserModal({ open, onClose, onCreated }: Props) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [status, setStatus] = useState<'active' | 'disabled'>('active');
  const [avatarColor, setAvatarColor] = useState(PALETTE[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await adminApi.createUser({
        username: username.trim(),
        password,
        display_name: displayName.trim() || undefined,
        role,
        status,
        avatar_color: avatarColor,
      });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('member');
      setStatus('active');
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : '创建用户失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <div className="relative z-10 w-full max-w-md rounded-2xl border border-white/12 bg-[#101520] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <UserPlus className="h-4 w-4 text-emerald-400" />
            新建用户账号
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">用户名 *</label>
            <input
              type="text"
              required
              minLength={3}
              maxLength={32}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="3-32 位字母/数字/下划线"
              className="w-full rounded-xl border border-white/12 bg-[#161C2B] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">显示昵称</label>
            <input
              type="text"
              maxLength={64}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="留空默认与用户名一致"
              className="w-full rounded-xl border border-white/12 bg-[#161C2B] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">初始密码 *</label>
            <input
              type="password"
              required
              minLength={4}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 4 位字符"
              className="w-full rounded-xl border border-white/12 bg-[#161C2B] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">角色</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
                className="w-full rounded-xl border border-white/12 bg-[#161C2B] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
              >
                <option value="member">普通用户 (member)</option>
                <option value="admin">管理员 (admin)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">状态</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'active' | 'disabled')}
                className="w-full rounded-xl border border-white/12 bg-[#161C2B] px-3 py-2 text-sm text-white outline-none focus:border-[#6E8EFB]"
              >
                <option value="active">正常启用</option>
                <option value="disabled">禁用</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">头像徽标色</label>
            <div className="flex flex-wrap gap-2">
              {PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setAvatarColor(c)}
                  className={`h-7 w-7 rounded-full border-2 transition ${
                    avatarColor === c ? 'scale-110 border-white' : 'border-transparent opacity-75 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-400/35 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/12 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/10"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#6E8EFB] px-4 py-2 text-xs font-bold text-[#06080D] hover:brightness-110 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              创建账号
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
