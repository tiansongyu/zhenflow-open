import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  MoreVertical,
  PlusSquare,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePwaInstall } from '../contexts/PwaInstallContext';
import { getInAppBrowserName } from '../lib/pwaInstall';

export function InAppBrowserBanner({ hidden = false }: { hidden?: boolean }) {
  const { env, isInstalled, inAppBannerDismissed, dismissInAppBanner } = usePwaInstall();

  if (hidden || isInstalled || !env.inAppBrowser || inAppBannerDismissed) {
    return null;
  }

  const appName = getInAppBrowserName(env.inAppBrowser);
  const targetBrowser = env.os === 'ios' ? 'Safari 浏览器' : '默认浏览器';

  return (
    <div className="border-b border-amber-400/25 bg-gradient-to-r from-amber-500/18 via-amber-400/10 to-[#6E8EFB]/15 px-3 py-2 text-xs text-amber-100 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-2.5 sm:px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-amber-400/20 text-amber-300">
            <ArrowUpRight className="h-3.5 w-3.5" />
          </span>
          <p className="leading-snug text-amber-100/95">
            当前在 <strong className="font-bold text-white">{appName}</strong> 内打开：点右上角{' '}
            <span className="mx-0.5 inline-flex items-center rounded bg-white/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white">
              ···
            </span>{' '}
            选择「在{targetBrowser}中打开」，可全屏观影并安装到桌面
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <Link
            to="/install"
            className="hidden rounded-full bg-amber-400/20 px-2.5 py-1 text-[11px] font-bold text-amber-200 transition hover:bg-amber-400/30 sm:inline-flex"
          >
            安装教程
          </Link>
          <button
            type="button"
            onClick={dismissInAppBanner}
            aria-label="暂时关闭提示"
            className="rounded-lg p-1 text-amber-200/75 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function PwaFloatingBanner({ hidden = false }: { hidden?: boolean }) {
  const {
    env,
    installMode,
    isInstalled,
    canNativePrompt,
    bannerDismissed,
    dismissFloatingBanner,
    triggerInstall,
  } = usePwaInstall();

  if (
    hidden ||
    isInstalled ||
    bannerDismissed ||
    !env.isMobile ||
    installMode === 'in_app_browser'
  ) {
    return null;
  }

  return (
    <div className="fixed inset-x-3 bottom-[calc(4.4rem+env(safe-area-inset-bottom,0px))] z-40 lg:hidden">
      <div className="zf-glass-strong mx-auto flex max-w-lg items-center justify-between gap-2.5 rounded-2xl border border-white/15 bg-[#121622]/95 p-2.5 shadow-[0_14px_38px_rgba(0,0,0,0.65)]">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src="/icon-192.png"
            alt="ZhenFlow"
            className="h-10 w-10 flex-shrink-0 rounded-xl object-cover ring-1 ring-white/15"
          />
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-white">安装 ZhenFlow 到桌面</div>
            <div className="truncate text-[11px] text-slate-400">
              {canNativePrompt
                ? '一键添加图标，无地址栏沉浸观影'
                : env.os === 'ios'
                  ? 'Safari 2 步添加到主屏幕，永不掉签'
                  : '桌面独立图标打开，更省流量更流畅'}
            </div>
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void triggerInstall()}
            className="inline-flex items-center gap-1 rounded-full bg-[#6E8EFB] px-3 py-1.5 text-xs font-bold text-white shadow-sm transition active:scale-95 hover:bg-[#5B7DF6]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{canNativePrompt ? '一键安装' : '怎么装'}</span>
          </button>
          <button
            type="button"
            onClick={dismissFloatingBanner}
            aria-label="关闭安装提示"
            className="rounded-full p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function PwaInstallGuideModal() {
  const {
    env,
    installMode,
    canNativePrompt,
    guideModalOpen,
    closeGuideModal,
    triggerInstall,
  } = usePwaInstall();
  const [copied, setCopied] = useState(false);

  if (!guideModalOpen) {
    return null;
  }

  const installUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/install`
      : 'https://your-zhenflow-host.example/install';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(installUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center"
      onClick={closeGuideModal}
    >
      <div
        className="zf-glass-strong w-full max-w-md overflow-hidden rounded-3xl border border-white/15 bg-[#10131C] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/icon-192.png"
              alt="ZhenFlow"
              className="h-11 w-11 rounded-2xl object-cover ring-1 ring-white/15"
            />
            <div>
              <h2 className="text-base font-black text-white">安装 ZhenFlow 到桌面</h2>
              <p className="mt-0.5 text-xs text-slate-400">免 App Store 审核 · 永不掉签 · 自动更新</p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeGuideModal}
            aria-label="关闭弹窗"
            className="rounded-full p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs text-slate-200">
          {installMode === 'in_app_browser' ? (
            <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3.5 text-amber-100">
              <div className="flex items-center gap-2 font-bold text-amber-200">
                <ArrowUpRight className="h-4 w-4" />
                请先在系统浏览器中打开
              </div>
              <p className="mt-1.5 leading-relaxed text-amber-100/85">
                {getInAppBrowserName(env.inAppBrowser)}内置浏览器屏蔽了桌面安装入口。请点击右上角{' '}
                <strong className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-white">···</strong>{' '}
                选择「在{env.os === 'ios' ? 'Safari' : '默认浏览器'}中打开」，再按引导添加即可。
              </p>
            </div>
          ) : canNativePrompt ? (
            <div className="rounded-2xl border border-[#6E8EFB]/35 bg-[#6E8EFB]/12 p-4 text-center">
              <p className="text-slate-200">当前浏览器支持一键安装为独立应用图标：</p>
              <button
                type="button"
                onClick={() => void triggerInstall()}
                className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#6E8EFB] px-5 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-[#5B7DF6]"
              >
                <Download className="h-4 w-4" />
                立即安装 ZhenFlow
              </button>
            </div>
          ) : env.os === 'ios' ? (
            <ol className="space-y-2.5">
              {env.iosBrowser !== 'safari' && (
                <li className="rounded-2xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2.5 text-amber-100">
                  建议使用系统自带 <strong className="text-white">Safari 浏览器</strong> 打开本页，桌面全屏体验最稳定。
                </li>
              )}
              <li className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                  1
                </span>
                <div className="leading-relaxed">
                  点击浏览器底部的{' '}
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/12 px-1.5 py-0.5 font-semibold text-white">
                    <Share className="h-3.5 w-3.5 text-[#6E8EFB]" />
                    分享
                  </span>{' '}
                  图标（带向上箭头的方框）
                </div>
              </li>
              <li className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                  2
                </span>
                <div className="leading-relaxed">
                  向上滑菜单，点击{' '}
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/12 px-1.5 py-0.5 font-semibold text-white">
                    <PlusSquare className="h-3.5 w-3.5 text-[#6E8EFB]" />
                    添加到主屏幕
                  </span>
                </div>
              </li>
              <li className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                  3
                </span>
                <div className="leading-relaxed">
                  点右上角 <strong className="text-white">「添加」</strong>，之后直接从手机桌面图标进入即可全屏观影
                </div>
              </li>
            </ol>
          ) : env.os === 'android' ? (
            <ol className="space-y-2.5">
              <li className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                  1
                </span>
                <div className="leading-relaxed">
                  点击浏览器右上角或底部的{' '}
                  <span className="inline-flex items-center gap-0.5 rounded-md bg-white/12 px-1.5 py-0.5 font-semibold text-white">
                    <MoreVertical className="h-3.5 w-3.5 text-[#6E8EFB]" />
                    菜单
                  </span>
                </div>
              </li>
              <li className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#6E8EFB]/25 text-xs font-black text-[#9BB2FF]">
                  2
                </span>
                <div className="leading-relaxed">
                  选择 <strong className="text-white">「安装应用」</strong> 或{' '}
                  <strong className="text-white">「添加到主屏幕」</strong> 并确认
                </div>
              </li>
            </ol>
          ) : (
            <div className="space-y-2.5">
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3 leading-relaxed">
                <strong className="text-white">Chrome / Edge</strong>：点击浏览器地址栏右侧的{' '}
                <strong className="text-[#9BB2FF]">「安装 ZhenFlow」</strong> 图标，或右上角菜单 → 保存和分享 → 安装应用。
              </div>
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3 leading-relaxed">
                <strong className="text-white">macOS Safari</strong>：顶部菜单栏选择{' '}
                <strong className="text-[#9BB2FF]">文件 → 添加到程序坞</strong>。
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between gap-2 border-t border-white/10 pt-3.5">
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/6 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-white/12 hover:text-white"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? '已复制安装页链接' : '复制链接发给朋友'}</span>
          </button>
          <Link
            to="/install"
            onClick={closeGuideModal}
            className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/16"
          >
            <Smartphone className="h-3.5 w-3.5 text-[#6E8EFB]" />
            <span>完整安装页</span>
            <ExternalLink className="h-3 w-3 text-slate-400" />
          </Link>
        </div>
      </div>
    </div>
  );
}
