import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  Car,
  CheckCircle2,
  Cloud,
  Film,
  KeyRound,
  Loader2,
  Lock,
  Smartphone,
  Sparkles,
  User,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, api } from '../lib/api';
import {
  isValidChinaPhone,
  isValidOtpCode,
  normalizeChinaPhone,
  normalizeOtpCode,
} from '../lib/phoneAuth';
import { useDocumentTitle } from '../lib/useDocumentTitle';

type AuthMode = 'sms' | 'login' | 'register';

export function LoginPage() {
  useDocumentTitle('登录');
  const { user, isLoading, guestPendingCount, login, loginWithSms, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [smsEnabled, setSmsEnabled] = useState(true);
  const [mode, setMode] = useState<AuthMode>('sms');

  // Phone OTP states
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [sentHint, setSentHint] = useState<string | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  // Username/password states
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAuthMethods()
      .then((res) => {
        if (!active) return;
        setSmsEnabled(res.sms_enabled);
        if (!res.sms_enabled) {
          setMode((prev) => (prev === 'sms' ? 'login' : prev));
        }
      })
      .catch(() => {
        // Keep optimistic default when methods probe fails transiently.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const searchParams = new URLSearchParams(location.search);
  const redirectTarget = searchParams.get('redirect') || '/';

  if (!isLoading && user) {
    return <Navigate to={redirectTarget} replace />;
  }

  const handleSendSmsCode = async () => {
    setError(null);
    const normalized = normalizeChinaPhone(phone);
    if (!normalized) {
      setError('请输入正确的 11 位中国大陆手机号');
      return;
    }

    setSendingCode(true);
    try {
      const res = await api.sendSmsCode(normalized);
      const waitSecs = Math.max(30, res.cooldown_secs || 60);
      const validMins = Math.max(1, Math.round((res.expires_in_secs || 300) / 60));
      setCooldown(waitSecs);
      setSentHint(`验证码已发送至 ${res.masked_phone}，${validMins} 分钟内有效`);
      window.setTimeout(() => {
        codeInputRef.current?.focus();
      }, 60);
    } catch (err) {
      setSentHint(null);
      setError(err instanceof ApiError ? err.message : '验证码发送失败，请稍后重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'sms') {
      const normalizedPhone = normalizeChinaPhone(phone);
      if (!normalizedPhone) {
        setError('请输入正确的 11 位中国大陆手机号');
        return;
      }
      if (!isValidOtpCode(smsCode)) {
        setError('请输入 6 位数字短信验证码');
        return;
      }

      setSubmitting(true);
      try {
        await loginWithSms(normalizedPhone, smsCode.trim());
        navigate(redirectTarget, { replace: true });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '验证码错误或已过期，请重试');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedUser = username.trim();
    if (trimmedUser.length < 3 || trimmedUser.length > 32) {
      setError('用户名长度需在 3 到 32 个字符之间');
      return;
    }
    if (password.length < 6) {
      setError('密码长度至少需要 6 个字符');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(trimmedUser, password);
      } else {
        await register(trimmedUser, password, displayName);
      }
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : mode === 'login'
            ? '登录失败，请检查用户名与密码'
            : '注册失败，该用户名可能已被占用',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const phoneReady = isValidChinaPhone(phone);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#08090C] px-4 py-12">
      {/* Cinematic ambient backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-75"
        style={{
          background:
            'radial-gradient(circle at 20% 20%, rgba(110, 142, 251, 0.22), transparent 45%), radial-gradient(circle at 80% 75%, rgba(52, 211, 153, 0.14), transparent 45%), radial-gradient(circle at 50% 50%, rgba(20, 23, 32, 0.9), #08090C 75%)',
        }}
      />

      <div className="relative z-10 grid w-full max-w-4xl grid-cols-1 items-center gap-10 lg:grid-cols-12">
        {/* Left Cinema Brand Showcase */}
        <div className="space-y-6 lg:col-span-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/6 px-3.5 py-1.5 text-xs font-semibold text-slate-200 backdrop-blur-md">
            <Sparkles className="h-3.5 w-3.5 text-[#6E8EFB]" />
            ZhenFlow · 帧流私人影院
          </div>

          <div>
            <h1 className="text-4xl font-black tracking-tight text-white sm:text-5xl">
              ZhenFlow<span className="text-[#6E8EFB]">.</span>
            </h1>
            <p className="mt-2 text-lg font-medium text-slate-300">
              每一帧，在桌面、移动、客厅与车机间无缝流转
            </p>
          </div>

          <div className="space-y-3 text-sm text-slate-400">
            <div className="flex items-center gap-3 rounded-xl border border-white/8 bg-[#141720]/70 p-3 backdrop-blur">
              <Cloud className="h-5 w-5 flex-shrink-0 text-emerald-400" />
              <div>
                <div className="font-semibold text-slate-100">可插拔自有媒体库接入</div>
                <div className="text-xs text-slate-400">扫码连接个人网盘，独享原画流畅观影体验</div>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-white/8 bg-[#141720]/70 p-3 backdrop-blur">
              <Film className="h-5 w-5 flex-shrink-0 text-[#6E8EFB]" />
              <div>
                <div className="font-semibold text-slate-100">全球热榜 & 拼音首字母秒搜</div>
                <div className="text-xs text-slate-400">搜片名、导演或演员，个人片单与观看记录实时同步</div>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-white/8 bg-[#141720]/70 p-3 backdrop-blur">
              <Car className="h-5 w-5 flex-shrink-0 text-sky-400" />
              <div>
                <div className="font-semibold text-slate-100">多端接力续播</div>
                <div className="text-xs text-slate-400">手机、平板、电脑、Switch 与车机一处登录、进度无缝续看</div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Auth Card */}
        <div className="zf-glass-strong rounded-3xl p-7 shadow-2xl lg:col-span-6">
          {/* Tab Switch */}
          <div
            className={`grid rounded-2xl bg-black/50 p-1 ${
              smsEnabled ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {smsEnabled && (
              <button
                type="button"
                onClick={() => {
                  setMode('sms');
                  setError(null);
                }}
                className={`rounded-xl py-2.5 text-xs font-bold transition sm:text-sm ${
                  mode === 'sms' ? 'bg-white text-[#08090C] shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                手机验证码
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`rounded-xl py-2.5 text-xs font-bold transition sm:text-sm ${
                mode === 'login' ? 'bg-white text-[#08090C] shadow' : 'text-slate-400 hover:text-white'
              }`}
            >
              账号登录
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`rounded-xl py-2.5 text-xs font-bold transition sm:text-sm ${
                mode === 'register'
                  ? 'bg-white text-[#08090C] shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              极简注册
            </button>
          </div>

          <div className="mt-5">
            <h2 className="text-xl font-bold text-white">
              {mode === 'sms'
                ? '手机号一键登录'
                : mode === 'login'
                  ? '欢迎回到帧流放映室'
                  : '创建 ZhenFlow 个人账号'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {mode === 'sms'
                ? '未注册手机号验证通过后将自动创建账号，免记密码秒进影院。'
                : mode === 'login'
                  ? '使用您的用户名与密码登录，解锁跨端同步与个性化片单。'
                  : '仅需用户名与密码即可创建账号，随时多端同步片单与进度。'}
            </p>
            {guestPendingCount > 0 && (
              <div className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-[11px] font-medium text-emerald-200">
                检测到当前浏览器有 <strong className="text-white">{guestPendingCount}</strong> 条游客片单 / 观看记录，登录后将自动无缝合并到云端账号。
              </div>
            )}
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode === 'sms' ? (
              <>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    手机号码 <span className="text-slate-500">(+86 中国大陆)</span>
                  </label>
                  <div className="relative">
                    <Smartphone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="tel"
                      inputMode="tel"
                      required
                      autoComplete="tel"
                      value={phone}
                      onChange={(e) => {
                        setPhone(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="请输入 11 位手机号"
                      className="w-full rounded-xl border border-white/15 bg-[#0C0E14] py-2.5 pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    短信验证码 <span className="text-slate-500">(6 位数字)</span>
                  </label>
                  <div className="flex items-stretch gap-2">
                    <div className="relative flex-1">
                      <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        ref={codeInputRef}
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        required
                        value={smsCode}
                        onChange={(e) => {
                          setSmsCode(normalizeOtpCode(e.target.value));
                          if (error) setError(null);
                        }}
                        placeholder="6 位验证码"
                        className="w-full rounded-xl border border-white/15 bg-[#0C0E14] py-2.5 pl-10 pr-4 font-mono text-sm tracking-[0.2em] text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleSendSmsCode}
                      disabled={sendingCode || cooldown > 0 || !phoneReady}
                      className="flex min-w-[112px] items-center justify-center gap-1.5 rounded-xl border border-[#6E8EFB]/40 bg-[#6E8EFB]/15 px-3.5 text-xs font-bold text-[#AFC2FF] transition hover:bg-[#6E8EFB]/25 hover:text-white disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/5 disabled:text-slate-500"
                    >
                      {sendingCode ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : cooldown > 0 ? (
                        `${cooldown}s 后重发`
                      ) : (
                        '获取验证码'
                      )}
                    </button>
                  </div>
                </div>

                {sentHint && !error && (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-emerald-400" />
                    <span>{sentHint}</span>
                  </div>
                )}
              </>
            ) : (
              <>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    用户名 <span className="text-slate-500">(3–32 位字母/数字/下划线)</span>
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="例如: cinema_fan"
                      className="w-full rounded-xl border border-white/15 bg-[#0C0E14] py-2.5 pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25"
                    />
                  </div>
                </div>

                {mode === 'register' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                      显示名称 <span className="text-slate-500">(可选)</span>
                    </label>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="例如: 帧流影迷"
                      className="w-full rounded-xl border border-white/15 bg-[#0C0E14] px-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    密码 <span className="text-slate-500">(至少 6 位)</span>
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="password"
                      required
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="输入密码"
                      className="w-full rounded-xl border border-white/15 bg-[#0C0E14] py-2.5 pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-[#6E8EFB] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25"
                    />
                  </div>
                </div>
              </>
            )}

            {error && (
              <div className="rounded-xl border border-rose-400/35 bg-rose-950/60 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || (mode === 'sms' && (!phoneReady || !isValidOtpCode(smsCode)))}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-white py-3 text-sm font-extrabold text-[#08090C] shadow-lg transition hover:bg-slate-200 disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === 'sms'
                ? '验证并登录'
                : mode === 'login'
                  ? '进入 ZhenFlow'
                  : '完成注册并登录'}
            </button>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => navigate(redirectTarget.startsWith('/tv-auth') ? '/' : redirectTarget)}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/6 py-2.5 text-xs font-bold text-slate-200 transition hover:bg-white/12 hover:text-white"
              >
                <Film className="h-3.5 w-3.5 text-[#6E8EFB]" />
                先以游客身份看片
              </button>
              <button
                type="button"
                onClick={() => navigate('/car')}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/12 py-2.5 text-xs font-bold text-sky-200 transition hover:bg-sky-500/20 hover:text-white"
              >
                <Car className="h-3.5 w-3.5" />
                车机影院模式
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
