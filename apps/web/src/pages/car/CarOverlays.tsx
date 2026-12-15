import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { collectCarDiagnostics, type CarDiagnosticReport } from '../../lib/carNav';
import {
  isValidChinaPhone,
  isValidOtpCode,
  normalizeChinaPhone,
  normalizeOtpCode,
} from '../../lib/phoneAuth';
import { useAuth } from '../../contexts/AuthContext';
import type { QuarkProviderType, QuarkQrStartResponse } from '../../types/api';

function svgToDataUri(svgText: string): string {
  const normalized = svgText.includes('xmlns=')
    ? svgText
    : svgText.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
}

/** Shared non-clipping modal shell (fixed header + scrollable body, safe on 1024x600). */
function CarModalShell({
  title,
  subtitle,
  wide,
  headerExtra,
  bodyGroup,
  bodyGroupType = 'row',
  onClose,
  asForm,
  onSubmit,
  children,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  headerExtra?: React.ReactNode;
  bodyGroup: string;
  bodyGroupType?: 'row' | 'grid';
  onClose: () => void;
  asForm?: boolean;
  onSubmit?: (e: React.FormEvent) => void;
  children: React.ReactNode;
}) {
  const content = (
    <>
      <div className="zf-car-modal-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p className="zf-car-modal-sub">{subtitle}</p>}
        </div>
        <div className="zf-car-row-inline">
          {headerExtra}
          <button type="button" className="zf-car-icon-btn" aria-label="关闭" onClick={onClose}>
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>
      <div className="zf-car-modal-body" data-car-group={bodyGroup} data-car-group-type={bodyGroupType}>
        {children}
      </div>
    </>
  );

  return (
    <div
      className="zf-car-overlay"
      data-car-overlay="true"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {asForm ? (
        <form className={`zf-car-modal-card${wide ? ' wide' : ''}`} onSubmit={onSubmit}>
          {content}
        </form>
      ) : (
        <div className={`zf-car-modal-card${wide ? ' wide' : ''}`}>{content}</div>
      )}
    </div>
  );
}

/* 1. Optional Account Sign-In Modal (Phone SMS OTP + Username/Password) */
export function CarLoginOverlay({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { login, loginWithSms } = useAuth();
  const [smsEnabled, setSmsEnabled] = useState(true);
  const [mode, setMode] = useState<'sms' | 'password'>('sms');
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [sentHint, setSentHint] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const primaryRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(null);
    setSentHint(null);
    api.getAuthMethods().then((res) => {
      if (!active) return;
      setSmsEnabled(res.sms_enabled);
      if (!res.sms_enabled) setMode('password');
    }).catch(() => {});
    const t = window.setTimeout(() => primaryRef.current?.focus(), 60);
    return () => {
      active = false;
      window.clearTimeout(t);
    };
  }, [open]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => setCooldown((c) => (c <= 1 ? 0 : c - 1)), 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  if (!open) return null;

  const handleSendCode = async () => {
    setError(null);
    const normalized = normalizeChinaPhone(phone);
    if (!normalized) return setError('请输入正确的 11 位手机号');
    setSendingCode(true);
    try {
      const res = await api.sendSmsCode(normalized);
      setCooldown(Math.max(30, res.cooldown_secs || 60));
      setSentHint(`验证码已发送至 ${res.masked_phone}`);
      window.setTimeout(() => codeRef.current?.focus(), 60);
    } catch (err) {
      setSentHint(null);
      setError(err instanceof ApiError ? err.message : '发送验证码失败，请稍后重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'sms') {
      const normalized = normalizeChinaPhone(phone);
      if (!normalized) return setError('请输入正确的 11 位手机号');
      if (!isValidOtpCode(smsCode)) return setError('请输入 6 位数字验证码');
      setSubmitting(true);
      try {
        await loginWithSms(normalized, smsCode.trim());
        setSmsCode('');
        onSuccess();
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '验证码错误或已过期');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!username.trim() || !password) return setError('请输入用户名和密码');
    setSubmitting(true);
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
    <CarModalShell
      title="登录账号"
      subtitle="登录后可保留观看历史、收藏与夸克高清线路"
      bodyGroup="car-login"
      onClose={onClose}
      asForm
      onSubmit={handleSubmit}
    >
      {smsEnabled && (
        <div className="zf-car-seg-tabs">
          <button
            type="button"
            className={`zf-car-seg-tab${mode === 'sms' ? ' on' : ''}`}
            onClick={() => { setMode('sms'); setError(null); }}
          >
            手机验证码
          </button>
          <button
            type="button"
            className={`zf-car-seg-tab${mode === 'password' ? ' on' : ''}`}
            onClick={() => { setMode('password'); setError(null); }}
          >
            密码登录
          </button>
        </div>
      )}

      {mode === 'sms' ? (
        <>
          <label className="zf-car-field-lbl" htmlFor="zfCarPhone">手机号</label>
          <div className="zf-car-row-inline">
            <input
              ref={primaryRef}
              id="zfCarPhone"
              className="zf-car-input"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              placeholder="输入 11 位手机号"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <button
              type="button"
              className="zf-car-btn"
              disabled={sendingCode || cooldown > 0 || !isValidChinaPhone(phone)}
              onClick={() => void handleSendCode()}
            >
              {sendingCode ? '发送中…' : cooldown > 0 ? `${cooldown}s` : '获取验证码'}
            </button>
          </div>
          {sentHint && <div className="zf-car-hint-ok">{sentHint}</div>}

          <label className="zf-car-field-lbl" htmlFor="zfCarSmsCode">短信验证码</label>
          <input
            ref={codeRef}
            id="zfCarSmsCode"
            className="zf-car-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="输入 6 位验证码"
            value={smsCode}
            onChange={(e) => setSmsCode(normalizeOtpCode(e.target.value))}
          />
        </>
      ) : (
        <>
          <label className="zf-car-field-lbl" htmlFor="zfCarUser">用户名</label>
          <input
            ref={primaryRef}
            id="zfCarUser"
            className="zf-car-input"
            type="text"
            autoComplete="username"
            spellCheck={false}
            placeholder="输入用户名"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <label className="zf-car-field-lbl" htmlFor="zfCarPass">密码</label>
          <input
            id="zfCarPass"
            className="zf-car-input"
            type="password"
            autoComplete="current-password"
            placeholder="输入密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </>
      )}

      {error && <div className="zf-car-hint-err">{error}</div>}

      <div className="zf-car-row-inline" style={{ paddingTop: 4 }}>
        <button type="submit" className="zf-car-btn primary" disabled={submitting}>
          {submitting && <Loader2 className="h-5 w-5 animate-spin" />}
          <span>{submitting ? '登录中…' : '登录'}</span>
        </button>
        <button type="button" className="zf-car-btn" onClick={onClose}>先逛逛</button>
      </div>
    </CarModalShell>
  );
}

/* 2. Quark QR Binding Modal */
interface QrSlotState {
  session: QuarkQrStartResponse | null;
  statusText: string;
  loading: boolean;
  bound: boolean;
}

export function CarQuarkBindOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { cloudAccounts, refreshMe } = useAuth();
  const hasTv = cloudAccounts.some((a) => a.provider_type === 'quark_tv' && a.auth_status === 'active');
  const hasWeb = cloudAccounts.some((a) => a.provider_type === 'quark_web' && a.auth_status === 'active');

  const [slots, setSlots] = useState<Record<QuarkProviderType, QrSlotState>>({
    quark_tv: { session: null, statusText: '准备生成二维码…', loading: false, bound: hasTv },
    quark_web: { session: null, statusText: '准备生成二维码…', loading: false, bound: hasWeb },
  });
  const pollsRef = useRef<Partial<Record<QuarkProviderType, number>>>({});

  const stopPolls = useCallback(() => {
    for (const key of ['quark_tv', 'quark_web'] as const) {
      if (pollsRef.current[key]) {
        window.clearInterval(pollsRef.current[key]);
        delete pollsRef.current[key];
      }
    }
  }, []);

  const startQrFor = useCallback(
    async (provider: QuarkProviderType) => {
      if (pollsRef.current[provider]) {
        window.clearInterval(pollsRef.current[provider]);
        delete pollsRef.current[provider];
      }
      setSlots((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], loading: true, statusText: '正在获取二维码…' },
      }));
      try {
        const res = await api.startQuarkQr(provider);
        setSlots((prev) => ({
          ...prev,
          [provider]: { session: res, loading: false, bound: false, statusText: '打开夸克 App 扫一扫确认' },
        }));
        pollsRef.current[provider] = window.setInterval(async () => {
          try {
            const poll = await api.pollQuarkQr(res.session_id);
            if (poll.status === 'scanned') {
              setSlots((prev) => ({ ...prev, [provider]: { ...prev[provider], statusText: '已扫码，请在手机确认…' } }));
            } else if (poll.status === 'confirmed') {
              window.clearInterval(pollsRef.current[provider]);
              delete pollsRef.current[provider];
              setSlots((prev) => ({ ...prev, [provider]: { session: null, loading: false, bound: true, statusText: '已连接' } }));
              await refreshMe();
            } else if (poll.status === 'expired') {
              window.clearInterval(pollsRef.current[provider]);
              delete pollsRef.current[provider];
              setSlots((prev) => ({ ...prev, [provider]: { ...prev[provider], statusText: '二维码已过期，请刷新' } }));
            }
          } catch { /* retry next tick */ }
        }, 2000);
      } catch (err) {
        setSlots((prev) => ({
          ...prev,
          [provider]: {
            ...prev[provider],
            loading: false,
            statusText: err instanceof ApiError ? err.message : '获取二维码失败',
          },
        }));
      }
    },
    [refreshMe],
  );

  useEffect(() => {
    if (!open) return stopPolls();
    setSlots((prev) => ({
      quark_tv: { ...prev.quark_tv, bound: hasTv, statusText: hasTv ? '已授权高清播放' : prev.quark_tv.statusText },
      quark_web: { ...prev.quark_web, bound: hasWeb, statusText: hasWeb ? '已授权网盘转存' : prev.quark_web.statusText },
    }));
    if (!hasTv) void startQrFor('quark_tv');
    if (!hasWeb) void startQrFor('quark_web');
    return stopPolls;
  }, [open, hasTv, hasWeb, startQrFor, stopPolls]);

  if (!open) return null;

  const items: Array<{ key: QuarkProviderType; title: string; alt: string }> = [
    { key: 'quark_tv', title: '1. 高清播放授权', alt: '夸克高清播放二维码' },
    { key: 'quark_web', title: '2. 网盘转存授权', alt: '夸克网盘二维码' },
  ];

  return (
    <CarModalShell
      title="连接夸克网盘"
      subtitle="使用同一夸克账号扫描两张二维码即可开启高清片源"
      wide
      bodyGroup="car-bind"
      bodyGroupType="grid"
      onClose={onClose}
    >
      <div className="zf-car-qr-grid">
        {items.map(({ key, title, alt }) => {
          const slot = slots[key];
          return (
            <section key={key} className="zf-car-qr-panel">
              <h3>{title}</h3>
              <div className="zf-car-qr-box">
                {slot.bound ? (
                  <div className="zf-car-qr-done">
                    <CheckCircle2 className="h-12 w-12" />
                    <span>已连接</span>
                  </div>
                ) : slot.loading ? (
                  <Loader2 className="h-10 w-10 animate-spin text-slate-500" />
                ) : slot.session?.qr_svg ? (
                  <img src={svgToDataUri(slot.session.qr_svg)} alt={alt} />
                ) : (
                  <span className="zf-car-qr-status">点击刷新</span>
                )}
              </div>
              <div className="zf-car-qr-status">{slot.statusText}</div>
              <button type="button" className="zf-car-btn compact" onClick={() => void startQrFor(key)} disabled={slot.loading}>
                <RefreshCw className="h-4 w-4" />
                <span>{slot.bound ? '重新扫码' : '刷新二维码'}</span>
              </button>
            </section>
          );
        })}
      </div>
    </CarModalShell>
  );
}

/* 3. Compact Car Environment Diagnostics Modal */
export function CarDiagOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [report, setReport] = useState<CarDiagnosticReport | null>(null);
  const [serverRtt, setServerRtt] = useState('检测中…');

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

  const rows: Array<[string, string]> = [
    ['屏幕分辨率', `${report.viewport} · ${report.dpr}x · ${report.aspectRatio}`],
    ['服务延迟', serverRtt],
    ['播放引擎', `原生 HLS: ${report.nativeHls ? '支持' : '否'} · MSE: ${report.mseSupported ? '支持' : '否'}`],
    ['硬件解码', `H.264 ${report.h264Supported ? '✓' : '✗'} · HEVC ${report.hevcSupported ? '✓' : '✗'} · AV1 ${report.av1Supported ? '✓' : '✗'}`],
    ['网络与媒体键', `${report.networkLabel} · MediaSession ${report.mediaSessionSupported ? '可用' : '不可用'}`],
    ['全屏与防息屏', `全屏 ${report.fullscreenSupported ? '可用' : '受限'} · WakeLock ${report.wakeLockSupported ? '可用' : '不支持'}`],
  ];

  return (
    <CarModalShell
      title="车机环境检测"
      wide
      bodyGroup="car-diag"
      onClose={onClose}
      headerExtra={
        <button type="button" className="zf-car-btn compact" onClick={() => void runProbe()}>
          <RefreshCw className="h-4 w-4" />
          <span>重测</span>
        </button>
      }
    >
      <dl className="zf-car-diag-grid">
        {rows.map(([label, val]) => (
          <div key={label} className="zf-car-diag-item">
            <dt>{label}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
      <div className="zf-car-ua-box">{report.userAgent}</div>
    </CarModalShell>
  );
}
