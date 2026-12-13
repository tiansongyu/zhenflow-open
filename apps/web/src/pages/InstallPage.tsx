import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Laptop,
  MoreVertical,
  Play,
  PlusSquare,
  Share,
  Share2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Zap,
} from 'lucide-react';
import { usePwaInstall } from '../contexts/PwaInstallContext';
import { buildFriendShareText, getInAppBrowserName, type PwaOs } from '../lib/pwaInstall';

export function InstallPage() {
  const { env, installMode, isInstalled, canNativePrompt, triggerInstall } = usePwaInstall();
  const [activeTab, setActiveTab] = useState<PwaOs>(() => env.os);
  const [copiedTarget, setCopiedTarget] = useState<'url' | 'text' | null>(null);
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-zhenflow-host.example';
  const installUrl = `${origin}/install`;
  const shareText = buildFriendShareText(origin);

  const copyToClipboard = async (value: string, kind: 'url' | 'text') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTarget(kind);
      window.setTimeout(() => setCopiedTarget((cur) => (cur === kind ? null : cur)), 2200);
    } catch {
      setCopiedTarget(null);
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'ZhenFlow 帧流影院 · 桌面版安装',
          text: '开源自托管多端影院框架，支持 iPhone / 安卓直接安装到桌面',
          url: installUrl,
        });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to copy
      }
    }
    await copyToClipboard(shareText, 'text');
  };

  const handleInstallClick = async () => {
    const result = await triggerInstall();
    if (result === 'accepted') {
      setInstallFeedback('正在添加到桌面，请稍候片刻查看主屏幕图标。');
    } else if (result === 'dismissed') {
      setInstallFeedback('你取消了安装弹窗，随时可以再次点击安装或按下方步骤添加。');
    }
  };

  const appName = getInAppBrowserName(env.inAppBrowser);
  const systemBrowserLabel = env.os === 'ios' ? 'Safari 浏览器' : '默认浏览器（Chrome / 系统浏览器）';

  return (
    <div className="relative min-h-[100dvh] overflow-x-hidden bg-[#08090C] pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] text-[#F8FAFC]">
      {/* Subtle cinema radial ambient backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(110,142,251,0.18),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgba(52,211,153,0.08),transparent_50%)]"
      />

      {/* Top minimal bar */}
      <header className="relative z-10 border-b border-white/8 bg-[#08090C]/80 pt-[env(safe-area-inset-top,0px)] backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4 sm:px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-bold text-slate-300 transition hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回影院首页</span>
          </Link>
          <span className="text-xs font-semibold text-slate-400">PWA 桌面应用安装指南</span>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-3xl px-4 pt-6 sm:px-6 sm:pt-10">
        {/* In-App Browser (WeChat / QQ) Urgent Step-0 Callout */}
        {installMode === 'in_app_browser' && (
          <section className="mb-6 rounded-3xl border border-amber-400/40 bg-gradient-to-br from-amber-500/20 via-amber-500/10 to-[#121622] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                  重要 · 第 0 步
                </div>
                <h2 className="mt-2 text-lg font-black text-white">
                  请先跳出{appName}，用系统浏览器打开
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-amber-100/90 sm:text-sm">
                  {appName}内置网页隐藏了「添加到主屏幕」功能。请点击手机屏幕右上角的{' '}
                  <span className="mx-0.5 inline-flex items-center rounded bg-white/20 px-2 py-0.5 font-mono text-xs font-black text-white">
                    ···
                  </span>{' '}
                  按钮，然后选择 <strong className="text-white">「在{systemBrowserLabel}中打开」</strong>。
                </p>
              </div>
              <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-amber-400/25 text-amber-200">
                <ArrowUpRight className="h-6 w-6 animate-pulse" />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void copyToClipboard(installUrl, 'url')}
                className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-extrabold text-[#08090C] transition hover:bg-slate-200"
              >
                {copiedTarget === 'url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedTarget === 'url' ? '链接已复制，去浏览器粘贴即可' : '复制本页链接'}</span>
              </button>
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/8 px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>先直接在线看片</span>
              </Link>
            </div>
          </section>
        )}

        {/* App Hero Card */}
        <section className="zf-glass-strong overflow-hidden rounded-3xl border border-white/12 p-6 shadow-2xl sm:p-8">
          <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            <img
              src="/icon.png"
              alt="ZhenFlow 帧流影院"
              className="h-20 w-20 rounded-[22px] object-cover shadow-[0_12px_36px_rgba(110,142,251,0.35)] ring-1 ring-white/20 sm:h-24 sm:w-24"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">
                  ZhenFlow<span className="text-[#6E8EFB]">.</span> 帧流影院
                </h1>
                <span className="rounded-full border border-[#6E8EFB]/35 bg-[#6E8EFB]/15 px-2.5 py-0.5 text-[11px] font-bold text-indigo-200">
                  轻量桌面版 (PWA)
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                不用下载安装包，不用通过应用商店，3 秒添加到手机或电脑桌面。无地址栏全屏播放，支持游客免登秒看与手机验证码云同步。
              </p>
              <div className="mt-3.5 flex flex-wrap gap-2 text-[11px] font-semibold text-slate-300">
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  免商店 · 永不掉签
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1">
                  <Zap className="h-3.5 w-3.5 text-amber-300" />
                  免更新 · 始终最新
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1">
                  <Sparkles className="h-3.5 w-3.5 text-[#6E8EFB]" />
                  占内存极小
                </span>
              </div>
            </div>
          </div>

          {/* Primary Smart CTA */}
          <div className="mt-6 border-t border-white/10 pt-5">
            {isInstalled ? (
              <div className="flex flex-col items-start justify-between gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-500/12 p-4 sm:flex-row sm:items-center">
                <div className="flex items-center gap-2.5 text-sm font-bold text-emerald-200">
                  <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-emerald-400" />
                  <span>你已经安装完成，当前正在桌面独立 App 模式下运行</span>
                </div>
                <Link
                  to="/"
                  className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-5 py-2 text-xs font-black text-[#08090C] transition hover:bg-emerald-300"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  立即观影
                </Link>
              </div>
            ) : canNativePrompt ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={() => void handleInstallClick()}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[#6E8EFB] px-6 py-3.5 text-sm font-black text-white shadow-[0_10px_30px_rgba(110,142,251,0.4)] transition active:scale-[0.98] hover:bg-[#5B7DF6]"
                >
                  <Download className="h-4 w-4" />
                  <span>一键安装 ZhenFlow 到桌面</span>
                </button>
                <Link
                  to="/"
                  className="inline-flex items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/6 px-5 py-3.5 text-sm font-semibold text-slate-200 transition hover:bg-white/12 hover:text-white"
                >
                  直接网页看片
                </Link>
              </div>
            ) : (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex-1 text-xs leading-relaxed text-slate-300">
                  {env.os === 'ios'
                    ? '已识别到你是 iPhone / iPad：按下方 3 步通过 Safari 添加到主屏幕即可。'
                    : env.os === 'android'
                      ? '已识别到你是安卓设备：点浏览器菜单「安装应用 / 添加到主屏幕」即可。'
                      : '已识别到你是电脑浏览器：点地址栏右侧安装图标或按下方步骤添加到桌面/程序坞。'}
                </div>
                <Link
                  to="/"
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-white px-5 py-2.5 text-xs font-black text-[#08090C] transition hover:bg-slate-200"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  直接开始观影
                </Link>
              </div>
            )}

            {installFeedback && (
              <p className="mt-3 text-xs font-medium text-indigo-200">{installFeedback}</p>
            )}
          </div>
        </section>

        {/* Platform Step-by-Step Guide */}
        <section className="mt-6 rounded-3xl border border-white/10 bg-[#10131C]/90 p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-base font-black text-white">分设备安装步骤</h2>
            <div className="inline-flex rounded-full border border-white/12 bg-white/[0.04] p-1 text-xs font-semibold">
              {(
                [
                  { key: 'ios', label: 'iPhone / iPad', icon: Smartphone },
                  { key: 'android', label: 'Android 手机', icon: Smartphone },
                  { key: 'desktop', label: '电脑桌面', icon: Laptop },
                ] as const
              ).map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition ${
                    activeTab === key
                      ? 'bg-white text-[#08090C] shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5">
            {activeTab === 'ios' && (
              <ol className="space-y-3 text-sm text-slate-200">
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    1
                  </span>
                  <div className="leading-relaxed">
                    使用苹果自带的 <strong className="text-white">Safari 浏览器</strong> 打开本页（若在微信里，先点右上角{' '}
                    <code className="rounded bg-white/12 px-1.5 py-0.5 text-xs text-white">···</code> → 在默认浏览器中打开）。
                  </div>
                </li>
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    2
                  </span>
                  <div className="leading-relaxed">
                    点击 Safari 底部中间的{' '}
                    <span className="inline-flex items-center gap-1 rounded-lg bg-white/12 px-2 py-0.5 text-xs font-bold text-white">
                      <Share className="h-3.5 w-3.5 text-[#6E8EFB]" />
                      分享按钮
                    </span>
                    （带向上箭头的方框），然后向上滑动弹出菜单。
                  </div>
                </li>
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    3
                  </span>
                  <div className="leading-relaxed">
                    点击{' '}
                    <span className="inline-flex items-center gap-1 rounded-lg bg-white/12 px-2 py-0.5 text-xs font-bold text-white">
                      <PlusSquare className="h-3.5 w-3.5 text-[#6E8EFB]" />
                      添加到主屏幕
                    </span>{' '}
                    → 点击右上角 <strong className="text-white">「添加」</strong>，桌面即刻生成 ZhenFlow 图标。
                  </div>
                </li>
              </ol>
            )}

            {activeTab === 'android' && (
              <ol className="space-y-3 text-sm text-slate-200">
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    1
                  </span>
                  <div className="leading-relaxed">
                    用 <strong className="text-white">Chrome / Edge / 手机自带浏览器</strong> 打开本页（微信内先点右上角{' '}
                    <code className="rounded bg-white/12 px-1.5 py-0.5 text-xs text-white">···</code> 用浏览器打开）。
                  </div>
                </li>
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    2
                  </span>
                  <div className="leading-relaxed">
                    若页面上方出现 <strong className="text-[#9BB2FF]">「一键安装 ZhenFlow 到桌面」</strong> 按钮，直接点击确认即可自动安装。
                  </div>
                </li>
                <li className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                    3
                  </span>
                  <div className="leading-relaxed">
                    若未弹出按钮，点浏览器菜单{' '}
                    <span className="inline-flex items-center gap-0.5 rounded-lg bg-white/12 px-1.5 py-0.5 text-xs font-bold text-white">
                      <MoreVertical className="h-3.5 w-3.5 text-[#6E8EFB]" />
                      更多
                    </span>{' '}
                    → 选择 <strong className="text-white">「安装应用」</strong> 或{' '}
                    <strong className="text-white">「添加到主屏幕」</strong>。
                  </div>
                </li>
              </ol>
            )}

            {activeTab === 'desktop' && (
              <div className="space-y-3 text-sm text-slate-200">
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 leading-relaxed">
                  <div className="font-bold text-white">Chrome / Edge（Windows & macOS）</div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    点击浏览器地址栏最右侧的「安装 ZhenFlow」小图标，或点右上角菜单 → 「投放、保存和分享」→「安装应用」，就会像独立软件一样出现在桌面或程序坞。
                  </p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 leading-relaxed">
                  <div className="font-bold text-white">macOS Safari（macOS Sonoma 及以上）</div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    在屏幕顶部菜单栏点击「文件」→「添加到程序坞…」，即可获得独立窗口的桌面影院应用。
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Share With Friends Card */}
        <section className="mt-6 rounded-3xl border border-white/10 bg-[#10131C]/90 p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-black text-white">发给朋友一起装</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                把安装页链接或现成文案直接发到微信，朋友点开会自动识别他的手机型号给出步骤
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-xs font-bold text-white transition hover:bg-white/16"
            >
              <Share2 className="h-3.5 w-3.5 text-[#6E8EFB]" />
              <span>系统分享</span>
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            <div className="flex flex-1 items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/30 px-3.5 py-2.5">
              <span className="truncate font-mono text-xs text-slate-300">{installUrl}</span>
              <button
                type="button"
                onClick={() => void copyToClipboard(installUrl, 'url')}
                className="inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white transition hover:bg-white/20"
              >
                {copiedTarget === 'url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedTarget === 'url' ? '已复制' : '复制链接'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void copyToClipboard(shareText, 'text')}
              className="inline-flex items-center justify-center gap-1.5 rounded-2xl border border-[#6E8EFB]/35 bg-[#6E8EFB]/15 px-4 py-2.5 text-xs font-bold text-indigo-100 transition hover:bg-[#6E8EFB]/25"
            >
              {copiedTarget === 'text' ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-[#9BB2FF]" />
              )}
              <span>{copiedTarget === 'text' ? '微信文案已复制' : '复制微信推荐文案'}</span>
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

export default InstallPage;
