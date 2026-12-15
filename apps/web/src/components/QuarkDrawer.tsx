import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Crown,
  HardDrive,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useAuth } from '../contexts/AuthContext';
import type { QuarkProviderType, QuarkQrStartResponse } from '../types/api';

function buildSvgDataUri(svgText: string): string {
  const normalized = svgText.includes('xmlns=')
    ? svgText
    : svgText.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;utf8,${encodeURIComponent(normalized)}`;
}

function formatVerifiedTime(iso?: string | null): string {
  if (!iso) return '刚刚';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '刚刚';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function QuarkDrawer() {
  const {
    quarkDrawerOpen,
    closeQuarkDrawer,
    cloudAccounts,
    sharedQuark,
    notifyQuarkBound,
    refreshMe,
  } = useAuth();

  const [providerType, setProviderType] = useState<QuarkProviderType>('quark_tv');
  const [bindMethod, setBindMethod] = useState<'qr' | 'cookie'>('qr');
  const [qrSession, setQrSession] = useState<QuarkQrStartResponse | null>(null);
  const [qrStatus, setQrStatus] = useState<'idle' | 'pending' | 'scanned' | 'confirmed' | 'expired'>('idle');
  const [countdown, setCountdown] = useState(0);
  const [cookieInput, setCookieInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const startQrFlow = async (targetProvider: QuarkProviderType = providerType) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.startQuarkQr(targetProvider);
      setQrSession(res);
      setQrStatus('pending');
      setCountdown(res.expires_in || 120);
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : '发起夸克扫码会话失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const hasActiveTv = cloudAccounts.some((a) => a.provider_type === 'quark_tv' && a.auth_status === 'active');
  const hasActiveWeb = cloudAccounts.some((a) => a.provider_type === 'quark_web' && a.auth_status === 'active');

  useEffect(() => {
    if (!quarkDrawerOpen) {
      setQrSession(null);
      setQrStatus('idle');
      setFeedback(null);
      return;
    }
    const desiredProvider: QuarkProviderType = hasActiveTv && !hasActiveWeb ? 'quark_web' : 'quark_tv';
    setProviderType(desiredProvider);
    setBindMethod('qr');
    void startQrFlow(desiredProvider);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quarkDrawerOpen]);

  // Countdown timer
  useEffect(() => {
    if (!quarkDrawerOpen || qrStatus === 'confirmed' || qrStatus === 'expired' || countdown <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          setQrStatus('expired');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [quarkDrawerOpen, qrStatus, countdown]);

  // Poll QR status every 2s
  useEffect(() => {
    if (
      !quarkDrawerOpen ||
      bindMethod !== 'qr' ||
      !qrSession ||
      (qrStatus !== 'pending' && qrStatus !== 'scanned')
    ) {
      return;
    }
    let inFlight = false;
    const interval = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await api.pollQuarkQr(qrSession.session_id);
        setQrStatus(res.status);
        if (res.status === 'confirmed') {
          setFeedback({ type: 'ok', msg: '夸克账号绑定成功！已初始化 /ZhenFlow_Cache 沙盒目录' });
          notifyQuarkBound();
        }
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 600 && err.status !== 408) {
          setFeedback({ type: 'err', msg: err.message || '夸克扫码状态同步失败，请刷新重试' });
        }
      } finally {
        inFlight = false;
      }
    }, 2000);
    return () => window.clearInterval(interval);
  }, [quarkDrawerOpen, bindMethod, qrSession, qrStatus, notifyQuarkBound]);

  if (!quarkDrawerOpen) return null;

  const handleProviderChange = (next: QuarkProviderType) => {
    setProviderType(next);
    if (next === 'quark_tv') {
      setBindMethod('qr');
    }
    setQrSession(null);
    setQrStatus('idle');
    setFeedback(null);
    if (next === 'quark_tv' || bindMethod === 'qr') {
      void startQrFlow(next);
    }
  };

  const handleConfirmDemo = async () => {
    if (!qrSession) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.confirmQuarkQrDemo(qrSession.session_id);
      if (res.status === 'confirmed') {
        setQrStatus('confirmed');
        setFeedback({ type: 'ok', msg: '本地模拟扫码确认成功！已绑定加密凭据并初始化沙盒' });
        notifyQuarkBound();
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : '模拟确认失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCookieBind = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cookieInput.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.bindQuarkCookie(cookieInput.trim(), providerType);
      setCookieInput('');
      setFeedback({ type: 'ok', msg: 'Cookie 绑定成功，已通过 AES-256-GCM 加密托管' });
      notifyQuarkBound();
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : 'Cookie 校验或绑定失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeSandbox = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.purgeQuarkSandbox();
      setFeedback({
        type: 'ok',
        msg: `沙盒清理完成：移除 ${res.purged_count} 项缓存，释放 ${formatBytes(res.freed_bytes)}`,
      });
      await refreshMe();
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : '沙盒缓存清理失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshKeepalive = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const updated = await api.refreshQuarkAccounts();
      await refreshMe();
      const expiredCount = updated.filter((a) => a.auth_status !== 'active').length;
      if (expiredCount > 0) {
        setFeedback({
          type: 'err',
          msg: '夸克登录已过期，请重新扫码连接',
        });
      } else {
        setFeedback({
          type: 'ok',
          msg: '夸克连接正常，登录状态已更新',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : '刷新登录状态失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnbind = async (type: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.unbindCloudAccount(type);
      setFeedback({ type: 'ok', msg: `已解绑 ${type} 并销毁服务端加密凭据` });
      await refreshMe();
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : '解绑失败',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={closeQuarkDrawer} aria-hidden="true" />
      <aside className="zf-glass-strong relative z-10 flex h-full w-full max-w-lg flex-col overflow-y-auto border-l border-white/12 p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-400">
              <Cloud className="h-4 w-4" />
              BYOA 自携账号直连 · 夸克网盘
            </div>
            <h2 className="mt-1 text-xl font-bold text-white">QuarkTV 直连与通道管理</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              扫码绑定后可直接播放夸克高清原画片源，系统会自动保持登录有效。
            </p>
          </div>
          <button
            type="button"
            onClick={closeQuarkDrawer}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`mt-4 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              feedback.type === 'ok'
                ? 'border-emerald-400/35 bg-emerald-950/60 text-emerald-200'
                : 'border-rose-400/35 bg-rose-950/60 text-rose-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-rose-400" />
            )}
            <span>{feedback.msg}</span>
          </div>
        )}

        {/* Dual-Channel Synergy Status Banner */}
        <div
          className={`mt-4 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
            hasActiveTv && hasActiveWeb
              ? 'border-emerald-400/35 bg-emerald-950/50 text-emerald-200'
              : hasActiveTv || hasActiveWeb
                ? 'border-indigo-400/35 bg-indigo-950/45 text-indigo-200'
                : 'border-white/10 bg-white/5 text-slate-300'
          }`}
        >
          {hasActiveTv && hasActiveWeb ? (
            <span className="font-semibold">
              ⚡ 已开启 QuarkTV 满血直连模式：Web 通道负责自动转存与沙盒清理，TV 通道直连夸克 CDN 播放（零服务器流量）。
            </span>
          ) : hasActiveTv ? (
            <div className="flex items-center justify-between gap-2">
              <span>⚡ TV 直连通道已就绪！再扫一次 Web 转存通道即可自动转存公开分享链接。</span>
              {providerType !== 'quark_web' && (
                <button
                  type="button"
                  onClick={() => handleProviderChange('quark_web')}
                  className="flex-shrink-0 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/25"
                >
                  绑定 Web 转存
                </button>
              )}
            </div>
          ) : hasActiveWeb ? (
            <div className="flex items-center justify-between gap-2">
              <span>⚡ 建议扫码绑定 QuarkTV 直连通道，播放立即切换为免中转 CDN 直连加速！</span>
              {providerType !== 'quark_tv' && (
                <button
                  type="button"
                  onClick={() => handleProviderChange('quark_tv')}
                  className="flex-shrink-0 rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-bold text-[#08090C] hover:bg-emerald-300"
                >
                  开启 TV 直连
                </button>
              )}
            </div>
          ) : sharedQuark.enabled ? (
            <span>
              当前已默认启用<strong>全站共享夸克会员通道</strong>，可直接播放夸克原画片源；若您扫码登录自己的夸克账号，将自动覆盖默认共享通道。
            </span>
          ) : (
            <span>
              推荐先扫 <strong>QuarkTV 直连通道</strong>（免中转高速直连），再扫 <strong>Web 转存通道</strong>（自动转存分享资源）。
            </span>
          )}
        </div>

        {/* Bound Accounts */}
        {cloudAccounts.length > 0 && (
          <div className="mt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                已绑定夸克通道 ({cloudAccounts.length})
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRefreshKeepalive}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                  刷新登录状态
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePurgeSandbox}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清理缓存
                </button>
              </div>
            </div>

            {cloudAccounts.map((acc) => {
              const quota = acc.sandbox_quota_bytes;
              const pct = quota > 0 ? Math.min(100, Math.round((acc.sandbox_used_bytes / quota) * 100)) : null;
              const isActive = acc.auth_status === 'active';
              return (
                <div
                  key={acc.provider_type}
                  className="rounded-xl border border-white/10 bg-[#141720]/90 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          isActive
                            ? 'bg-emerald-400 shadow-[0_0_8px_#34D399]'
                            : 'bg-amber-400 shadow-[0_0_8px_#FBBF24]'
                        }`}
                      />
                      <span className="text-sm font-bold text-white">
                        {acc.account_hint || '夸克用户'}
                      </span>
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                        {acc.provider_type === 'quark_tv' ? '⚡ TV 直连通道' : 'Web 转存通道'}
                      </span>
                      {acc.is_vip && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                          <Crown className="h-2.5 w-2.5" />
                          SVIP
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleUnbind(acc.provider_type)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-rose-300 transition hover:bg-rose-500/15"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      解绑
                    </button>
                  </div>

                  <div className="mt-3">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                        沙盒缓存 ({acc.cached_transfer_count} 部)
                      </span>
                      <span className="tabular-nums text-slate-200">
                        {formatBytes(acc.sandbox_used_bytes)} / {pct === null ? '无限制' : `${formatBytes(quota)} (${pct}%)`}
                      </span>
                    </div>
                    {pct !== null && <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-[#6E8EFB]"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>}
                    <div className="mt-2 flex items-center justify-between text-[11px]">
                      <span className={isActive ? 'text-emerald-300/90' : 'text-amber-300'}>
                        {isActive ? '登录有效（自动保持在线）' : '登录已过期，请重新扫码'}
                      </span>
                      <span className="tabular-nums text-slate-500">
                        校验于 {formatVerifiedTime(acc.last_verified_at)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* New Bind / Rebind Section */}
        <div className="mt-6 rounded-2xl border border-white/10 bg-[#141720]/70 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">
              {cloudAccounts.length > 0 ? '新增或重新绑定夸克通道' : '绑定您的夸克账号'}
            </h3>
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5" />
              零密码托管
            </span>
          </div>

          {/* Channel Selector (QuarkTV Direct First) */}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleProviderChange('quark_tv')}
              className={`rounded-xl border p-2.5 text-left transition ${
                providerType === 'quark_tv'
                  ? 'border-emerald-400/65 bg-emerald-500/15 text-white'
                  : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span>⚡ QuarkTV 直连</span>
                <span className="rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                  主推直连
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">零服务器带宽 · 免 Cookie 直连 CDN</p>
            </button>

            <button
              type="button"
              onClick={() => handleProviderChange('quark_web')}
              className={`rounded-xl border p-2.5 text-left transition ${
                providerType === 'quark_web'
                  ? 'border-[#6E8EFB]/70 bg-[#6E8EFB]/15 text-white'
                  : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span>夸克 Web 转存</span>
                <span className="rounded bg-[#6E8EFB]/25 px-1.5 py-0.5 text-[10px] text-indigo-200">
                  自动转存
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">分享秒存沙盒 + 缓存自动清理</p>
            </button>
          </div>

          {/* Bind Method Tabs (QuarkTV uses OAuth QR only; Web supports QR or Cookie) */}
          {providerType === 'quark_web' && (
            <div className="mt-4 flex rounded-xl bg-black/40 p-1">
              <button
                type="button"
                onClick={() => {
                  setBindMethod('qr');
                  if (!qrSession) void startQrFlow(providerType);
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
                  bindMethod === 'qr' ? 'bg-white text-[#08090C]' : 'text-slate-300 hover:text-white'
                }`}
              >
                <QrCode className="h-3.5 w-3.5" />
                手机夸克扫码
              </button>
              <button
                type="button"
                onClick={() => setBindMethod('cookie')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
                  bindMethod === 'cookie' ? 'bg-white text-[#08090C]' : 'text-slate-300 hover:text-white'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                手动填入 Cookie
              </button>
            </div>
          )}

          {bindMethod === 'qr' ? (
            <div className="mt-4 flex flex-col items-center">
              <div className="relative flex h-52 w-52 items-center justify-center overflow-hidden rounded-2xl bg-white p-3 shadow-lg">
                {busy && !qrSession ? (
                  <Loader2 className="h-8 w-8 animate-spin text-slate-700" />
                ) : qrSession?.qr_svg ? (
                  <img
                    src={buildSvgDataUri(qrSession.qr_svg)}
                    alt="夸克扫码登录二维码"
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="text-center text-xs text-slate-600">
                    二维码加载失败
                    <button
                      type="button"
                      onClick={() => void startQrFlow(providerType)}
                      className="mt-2 block text-[#6E8EFB] underline"
                    >
                      点击重试
                    </button>
                  </div>
                )}

                {(qrStatus === 'expired' || qrStatus === 'confirmed') && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 p-4 text-center text-white backdrop-blur-sm">
                    {qrStatus === 'confirmed' ? (
                      <>
                        <CheckCircle2 className="h-9 w-9 text-emerald-400" />
                        <span className="mt-2 text-sm font-bold">扫码绑定成功</span>
                      </>
                    ) : (
                      <>
                        <span className="text-sm font-bold text-amber-300">二维码已过期</span>
                        <button
                          type="button"
                          onClick={() => void startQrFlow(providerType)}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-[#08090C]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          刷新二维码
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-3 flex items-center gap-3 text-xs text-slate-300">
                <span className="tabular-nums">
                  {qrStatus === 'scanned'
                    ? '已扫码，请在手机确认登录...'
                    : qrStatus === 'confirmed'
                      ? '已完成绑定'
                      : qrStatus === 'expired'
                        ? '已失效'
                        : `等待扫码 · ${countdown}s`}
                </span>
                {qrSession?.mode === 'demo_fallback' && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    本地 Demo 模式
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void startQrFlow(providerType)}
                  className="inline-flex items-center gap-1 text-[#6E8EFB] hover:underline"
                >
                  <RefreshCw className="h-3 w-3" />
                  换一张
                </button>
              </div>

              {qrSession?.mode === 'demo_fallback' && qrStatus !== 'confirmed' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleConfirmDemo}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4 text-emerald-300" />
                  本地测试一键模拟扫码确认
                </button>
              )}
            </div>
          ) : (
            <form onSubmit={handleCookieBind} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  夸克网页端 Cookie（含 __pus / __kp 等字段）
                </label>
                <textarea
                  value={cookieInput}
                  onChange={(e) => setCookieInput(e.target.value)}
                  rows={4}
                  placeholder="粘贴完整 Cookie 字符串，后端将以 AES-256-GCM 加密保存..."
                  className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/50 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy || !cookieInput.trim()}
                className="w-full rounded-xl bg-white py-2.5 text-xs font-bold text-[#08090C] transition hover:bg-slate-200 disabled:opacity-50"
              >
                {busy ? '验证并加密存储中...' : '验证并绑定 Cookie'}
              </button>
            </form>
          )}
        </div>
      </aside>
    </div>
  );
}
