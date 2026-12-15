import { useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { CheckCircle2, Loader2, ShieldCheck, Tv2, XCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export function TvAuthPage() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const initialCode = (searchParams.get('code') || '').trim().toUpperCase();
  const [code, setCode] = useState(initialCode);
  const [submitting, setSubmitting] = useState(false);
  const [approvedDevice, setApprovedDevice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleApprove = async () => {
    const clean = code.trim().toUpperCase();
    if (!clean) {
      setError('请输入电视屏幕上的 6 位授权码');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const token = window.sessionStorage.getItem('zf_access_token_cache');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/v1/me/tv-qr/approve', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ short_code: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || `授权失败 (${res.status})`);
      }
      setApprovedDevice(data.device_name || 'Android TV');
    } catch (err) {
      setError(err instanceof Error ? err.message : '授权失败，请刷新电视二维码后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[75vh] max-w-md flex-col items-center justify-center px-4 py-10">
      <div className="w-full rounded-3xl border border-white/10 bg-[#12141B]/95 p-7 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#F59E0B] to-[#EA580C] text-black shadow-lg">
            <Tv2 className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">电视端扫码登录授权</h1>
            <p className="text-xs text-slate-400">
              将以当前账号 <span className="font-semibold text-amber-300">{user?.display_name || user?.username}</span> 登录电视
            </p>
          </div>
        </div>

        {approvedDevice ? (
          <div className="space-y-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center">
            <CheckCircle2 className="mx-auto h-11 w-11 text-emerald-400" />
            <div className="text-base font-bold text-white">已授权登录「{approvedDevice}」</div>
            <p className="text-xs leading-relaxed text-slate-300">
              电视端将在 2 秒内自动进入首页，您的观影记录、收藏和夸克直连通道均已自动同步。
            </p>
            <Link
              to="/"
              className="inline-flex items-center justify-center rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/20"
            >
              返回首页
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-400">电视屏幕授权码</label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="例如：8K4M9P"
                maxLength={8}
                className="w-full rounded-xl border border-white/15 bg-black/40 px-4 py-3 text-center font-mono text-xl font-bold tracking-[0.28em] text-amber-300 outline-none focus:border-amber-400"
              />
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleApprove}
              disabled={submitting || !code.trim()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-5 py-3.5 text-sm font-bold text-black shadow-lg transition hover:brightness-105 disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldCheck className="h-4 w-4" />
              )}
              确认授权此电视登录
            </button>

            <p className="text-center text-[11px] text-slate-500">
              若非本人操作，请直接关闭此页面，切勿确认。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
