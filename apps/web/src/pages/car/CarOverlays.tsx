import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { collectCarDiagnostics, type CarDiagnosticReport } from '../../lib/carNav';
import { useAuth } from '../../contexts/AuthContext';
import type { QuarkProviderType, QuarkQrStartResponse } from '../../types/api';

function svgToDataUri(svgText: string): string {
  const normalized = svgText.includes('xmlns=')
    ? svgText
    : svgText.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
}

/* ==========================================================================
   1. 车机内登录面板（贴左，登录完留在车机版）
   ========================================================================== */
export function CarLoginOverlay({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      window.setTimeout(() => userInputRef.current?.focus(), 60);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await login(username.trim(), password);
      setPassword('');
      onSuccess();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请检查账号和密码');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="zf-car-overlay" data-car-overlay="true" role="dialog" aria-modal="true">
      <form
        className="zf-car-modal-card"
        data-car-group="car-login"
        data-car-group-type="row"
        onSubmit={handleSubmit}
      >
        <h2>登录 ZhenFlow</h2>
        <p style={{ margin: 0, color: 'var(--car-text-2)', fontSize: 'var(--car-fs-sm)' }}>
          使用同一账号登录，片单、播放历史与偏好设置自动全端同步
        </p>

        <label className="zf-car-field-lbl" htmlFor="zfCarLoginUser">
          用户名
        </label>
        <input
          ref={userInputRef}
          id="zfCarLoginUser"
          className="zf-car-input"
          type="text"
          autoComplete="username"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="输入用户名"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />

        <label className="zf-car-field-lbl" htmlFor="zfCarLoginPass">
          密码
        </label>
        <input
          id="zfCarLoginPass"
          className="zf-car-input"
          type="password"
          autoComplete="current-password"
          enterKeyHint="go"
          placeholder="输入密码"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        {error && (
          <div style={{ color: 'var(--car-danger)', fontWeight: 700, fontSize: 'var(--car-fs-sm)' }}>
            {error}
          </div>
        )}

        <div className="zf-car-modal-actions">
          <button type="submit" className="zf-car-btn primary" disabled={submitting}>
            {submitting ? <Loader2 className="h-6 w-6 animate-spin" /> : null}
            {submitting ? '登录中…' : '立即登录'}
          </button>
          <button type="button" className="zf-car-btn" onClick={onClose}>
            返回
          </button>
        </div>
      </form>
    </div>
  );
}

/* ==========================================================================
   2. 车机双大码并排扫码绑定夸克（60~80cm 车内清晰可扫）
   ========================================================================== */
interface QrSlotState {
  session: QuarkQrStartResponse | null;
  statusText: string;
  loading: boolean;
  bound: boolean;
}

export function CarQuarkBindOverlay({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { cloudAccounts, refreshMe } = useAuth();

  const hasTv = cloudAccounts.some((a) => a.provider_type === 'quark_tv' && a.auth_status === 'active');
  const hasWeb = cloudAccounts.some((a) => a.provider_type === 'quark_web' && a.auth_status === 'active');

  const [tvSlot, setTvSlot] = useState<QrSlotState>({
    session: null,
    statusText: '准备生成直连码…',
    loading: false,
    bound: hasTv,
  });
  const [webSlot, setWebSlot] = useState<QrSlotState>({
    session: null,
    statusText: '准备生成网盘码…',
    loading: false,
    bound: hasWeb,
  });

  const tvPollRef = useRef<number | null>(null);
  const webPollRef = useRef<number | null>(null);

  const stopPolls = useCallback(() => {
    if (tvPollRef.current) {
      window.clearInterval(tvPollRef.current);
      tvPollRef.current = null;
    }
    if (webPollRef.current) {
      window.clearInterval(webPollRef.current);
      webPollRef.current = null;
    }
  }, []);

  const startQrFor = useCallback(
    async (provider: QuarkProviderType) => {
      const setSlot = provider === 'quark_tv' ? setTvSlot : setWebSlot;
      const pollRef = provider === 'quark_tv' ? tvPollRef : webPollRef;
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }

      setSlot((prev) => ({
        ...prev,
        loading: true,
        statusText: '正在向夸克请求二维码…',
      }));

      try {
        const res = await api.startQuarkQr(provider);
        setSlot({
          session: res,
          loading: false,
          bound: false,
          statusText: '请打开夸克 App 扫一扫确认',
        });

        pollRef.current = window.setInterval(async () => {
          try {
            const poll = await api.pollQuarkQr(res.session_id);
            if (poll.status === 'scanned') {
              setSlot((prev) => ({ ...prev, statusText: '已扫码，请在手机上点确认…' }));
            } else if (poll.status === 'confirmed') {
              if (pollRef.current) {
                window.clearInterval(pollRef.current);
                pollRef.current = null;
              }
              setSlot({
                session: null,
                loading: false,
                bound: true,
                statusText: '✅ 已绑定并永久云端保活',
              });
              await refreshMe();
            } else if (poll.status === 'expired') {
              if (pollRef.current) {
                window.clearInterval(pollRef.current);
                pollRef.current = null;
              }
              setSlot((prev) => ({ ...prev, statusText: '二维码已过期，请点下方刷新' }));
            }
          } catch {
            // Keep polling across transient network blips
          }
        }, 2000);
      } catch (err) {
        setSlot((prev) => ({
          ...prev,
          loading: false,
          statusText: err instanceof ApiError ? err.message : '生成二维码失败，请重试',
        }));
      }
    },
    [refreshMe],
  );

  useEffect(() => {
    if (!open) {
      stopPolls();
      return;
    }
    setTvSlot((prev) => ({
      ...prev,
      bound: hasTv,
      statusText: hasTv ? '✅ 高清 CDN 直连已开启' : prev.statusText,
    }));
    setWebSlot((prev) => ({
      ...prev,
      bound: hasWeb,
      statusText: hasWeb ? '✅ 夸克网盘转存已绑定' : prev.statusText,
    }));
    if (!hasTv) void startQrFor('quark_tv');
    if (!hasWeb) void startQrFor('quark_web');
    return () => stopPolls();
  }, [open, hasTv, hasWeb, startQrFor, stopPolls]);

  if (!open) return null;

  return (
    <div className="zf-car-overlay" data-car-overlay="true" role="dialog" aria-modal="true">
      <div className="zf-car-modal-card wide" data-car-group="car-bind" data-car-group-type="grid">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ paddingRight: 16 }}>
            <h2>绑定夸克 · 高清零中转直连</h2>
            <p style={{ margin: '6px 0 0', color: 'var(--car-text-2)', fontSize: 'var(--car-fs-sm)' }}>
              用同一个夸克账号依次扫描下方两张大码：左侧开启 QuarkTV CDN 直连播放，右侧支持自动转存分享资源。
            </p>
          </div>
          <button type="button" className="zf-car-btn" onClick={onClose}>
            <X className="h-6 w-6" />
            返回
          </button>
        </div>

        <div className="zf-car-qr-grid">
          {/* ① QuarkTV 直连授权 */}
          <section className="zf-car-qr-panel">
            <h3>① 高清 CDN 直连授权（QuarkTV）</h3>
            <div className="zf-car-qr-box">
              {tvSlot.bound ? (
                <div style={{ textAlign: 'center', color: '#059669' }}>
                  <CheckCircle2 className="mx-auto h-16 w-16" />
                  <div style={{ marginTop: 10, fontWeight: 800, fontSize: 20 }}>已开启直连</div>
                </div>
              ) : tvSlot.loading ? (
                <Loader2 className="h-12 w-12 animate-spin text-slate-500" />
              ) : tvSlot.session?.qr_svg ? (
                <img src={svgToDataUri(tvSlot.session.qr_svg)} alt="QuarkTV 直连二维码" />
              ) : (
                <span style={{ fontSize: 16, fontWeight: 700, color: '#64748b' }}>点击下方生成</span>
              )}
            </div>
            <div style={{ fontSize: 'var(--car-fs-sm)', color: 'var(--car-text-2)', textAlign: 'center' }}>
              {tvSlot.statusText}
            </div>
            <button
              type="button"
              className="zf-car-btn"
              onClick={() => void startQrFor('quark_tv')}
              disabled={tvSlot.loading}
            >
              <RefreshCw className="h-5 w-5" />
              {tvSlot.bound ? '重新扫码换绑' : '刷新直连码'}
            </button>
          </section>

          {/* ② 夸克网盘网页转存 */}
          <section className="zf-car-qr-panel">
            <h3>② 夸克网盘登录（自动转存）</h3>
            <div className="zf-car-qr-box">
              {webSlot.bound ? (
                <div style={{ textAlign: 'center', color: '#059669' }}>
                  <CheckCircle2 className="mx-auto h-16 w-16" />
                  <div style={{ marginTop: 10, fontWeight: 800, fontSize: 20 }}>已绑定网盘</div>
                </div>
              ) : webSlot.loading ? (
                <Loader2 className="h-12 w-12 animate-spin text-slate-500" />
              ) : webSlot.session?.qr_svg ? (
                <img src={svgToDataUri(webSlot.session.qr_svg)} alt="夸克网盘二维码" />
              ) : (
                <span style={{ fontSize: 16, fontWeight: 700, color: '#64748b' }}>点击下方生成</span>
              )}
            </div>
            <div style={{ fontSize: 'var(--car-fs-sm)', color: 'var(--car-text-2)', textAlign: 'center' }}>
              {webSlot.statusText}
            </div>
            <button
              type="button"
              className="zf-car-btn"
              onClick={() => void startQrFor('quark_web')}
              disabled={webSlot.loading}
            >
              <RefreshCw className="h-5 w-5" />
              {webSlot.bound ? '重新扫码换绑' : '刷新网盘码'}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   3. 车机硬件与链路诊断面板
   ========================================================================== */
export function CarDiagOverlay({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [report, setReport] = useState<CarDiagnosticReport | null>(null);
  const [serverRtt, setServerRtt] = useState<string>('检测中…');

  const runProbe = useCallback(async () => {
    setReport(collectCarDiagnostics());
    setServerRtt('测速中…');
    const t0 = performance.now();
    try {
      const res = await fetch('/api/v1/health/ready', { cache: 'no-store' });
      const ms = Math.round(performance.now() - t0);
      setServerRtt(res.ok ? `正常 · ${ms} ms` : `HTTP ${res.status} (${ms} ms)`);
    } catch {
      setServerRtt('连接失败');
    }
  }, []);

  useEffect(() => {
    if (open) void runProbe();
  }, [open, runProbe]);

  if (!open || !report) return null;

  return (
    <div className="zf-car-overlay" data-car-overlay="true" role="dialog" aria-modal="true">
      <div className="zf-car-modal-card wide" data-car-group="car-diag" data-car-group-type="row">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2>车机环境诊断</h2>
          <div className="zf-car-modal-actions" style={{ marginTop: 0 }}>
            <button type="button" className="zf-car-btn" onClick={() => void runProbe()}>
              <RefreshCw className="h-5 w-5" />
              重新检测
            </button>
            <button type="button" className="zf-car-btn primary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <dl className="zf-car-diag-grid" style={{ margin: 0 }}>
          <div className="zf-car-diag-item">
            <dt>视口尺寸 / 像素比 / 宽高比</dt>
            <dd>
              {report.viewport} · {report.dpr}x · {report.aspectRatio}
            </dd>
          </div>
          <div className="zf-car-diag-item">
            <dt>服务器接口延迟</dt>
            <dd>{serverRtt}</dd>
          </div>
          <div className="zf-car-diag-item">
            <dt>视频播放引擎支持</dt>
            <dd>
              HLS原生: {report.nativeHls ? '支持' : '否'} · MSE(hls.js):{' '}
              {report.mseSupported ? '支持' : '否'}
            </dd>
          </div>
          <div className="zf-car-diag-item">
            <dt>硬解编码支持</dt>
            <dd>
              H.264: {report.h264Supported ? '✓' : '✗'} · HEVC: {report.hevcSupported ? '✓' : '✗'} ·
              AV1: {report.av1Supported ? '✓' : '✗'}
            </dd>
          </div>
          <div className="zf-car-diag-item">
            <dt>触控与车机能力</dt>
            <dd>
              {report.pointerCoarse ? '粗指针触控' : '桌面指针'}（{report.maxTouchPoints}点）· 全屏
              {report.fullscreenSupported ? '可用' : '受限'} · 防息屏
              {report.wakeLockSupported ? '可用' : '不支持'}
            </dd>
          </div>
          <div className="zf-car-diag-item">
            <dt>网络与方向盘媒体键</dt>
            <dd>
              {report.networkLabel} · MediaSession {report.mediaSessionSupported ? '已接入' : '不支持'}
            </dd>
          </div>
        </dl>

        <div
          style={{
            padding: '12px 16px',
            borderRadius: 14,
            background: 'rgba(255,255,255,0.04)',
            color: 'var(--car-muted)',
            fontSize: 15,
            wordBreak: 'break-all',
          }}
        >
          UA: {report.userAgent}
        </div>
      </div>
    </div>
  );
}
