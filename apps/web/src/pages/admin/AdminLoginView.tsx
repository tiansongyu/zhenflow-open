import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2, ShieldCheck, User as UserIcon } from 'lucide-react';
import { adminApi, AdminApiError, type AdminActor } from '../../lib/adminApi';

interface Props {
  onSuccess: (admin: AdminActor) => void;
}

export function AdminLoginView({ onSuccess }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('请输入管理员用户名和密码');
      return;
    }
    setBusy(true);
    try {
      const res = await adminApi.login(username.trim(), password);
      onSuccess(res.admin);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : '登录失败，请检查网络或凭据');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] items-center justify-center overflow-hidden bg-[#06080D] px-4 py-10 text-slate-100">
      {/* Subtle architectural grid + ambient glow */}
      <div
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 20%, rgba(110,142,251,0.22), transparent 45%), radial-gradient(circle at 80% 80%, rgba(52,211,153,0.16), transparent 45%)',
        }}
      />

      <div className="relative z-10 w-full max-w-md">
        <div className="mb-6 flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回影院前台
          </Link>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Admin Console
          </span>
        </div>

        <div className="rounded-3xl border border-white/12 bg-[#0E121B]/90 p-7 shadow-[0_24px_80px_rgba(0,0,0,0.65)] backdrop-blur-xl sm:p-8">
          <div className="flex items-center gap-3.5">
            <img
              src="/icon-256.jpg"
              alt="ZhenFlow"
              className="h-12 w-12 rounded-2xl border border-white/15 object-cover shadow-lg"
            />
            <div>
              <h1 className="text-xl font-black tracking-tight text-white">ZhenFlow 管理后台</h1>
              <p className="mt-0.5 text-xs text-slate-400">
                全量用户档案 · 设备会话 · 夸克网盘 · 观影数据控制台
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                管理员账号
              </label>
              <div className="relative">
                <UserIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="请输入管理员用户名"
                  className="w-full rounded-xl border border-white/12 bg-[#141925] py-3 pl-10 pr-3.5 text-base text-white placeholder-slate-500 outline-none transition focus:border-[#6E8EFB] focus:ring-2 focus:ring-[#6E8EFB]/25 sm:text-sm"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                管理员密码
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入管理员密码"
                  className="w-full rounded-xl border border-white/12 bg-[#141925] py-3 pl-10 pr-3.5 text-base text-white placeholder-slate-500 outline-none transition focus:border-[#6E8EFB] focus:ring-2 focus:ring-[#6E8EFB]/25 sm:text-sm"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-400/35 bg-rose-950/60 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#6E8EFB] to-[#34D399] py-3 text-sm font-extrabold text-[#06080D] shadow-lg shadow-[#6E8EFB]/20 transition hover:brightness-110 disabled:opacity-60"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  验证管理员身份...
                </>
              ) : (
                '登录管理后台'
              )}
            </button>
          </form>

          <p className="mt-5 text-center text-[11px] text-slate-500">
            独立管理员会话，所有写操作将自动记入审计日志
          </p>
        </div>
      </div>
    </div>
  );
}
