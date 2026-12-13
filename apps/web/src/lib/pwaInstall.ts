export type PwaOs = 'ios' | 'android' | 'desktop';
export type InAppBrowserKind = 'wechat' | 'qq' | 'weibo' | 'douyin' | null;
export type IosBrowserKind = 'safari' | 'chrome' | 'edge' | 'firefox' | 'other';

export interface PwaPlatformEnv {
  os: PwaOs;
  inAppBrowser: InAppBrowserKind;
  iosBrowser: IosBrowserKind | null;
  isMobile: boolean;
}

export type PwaInstallMode =
  | 'installed'
  | 'in_app_browser'
  | 'native_prompt'
  | 'ios_safari'
  | 'ios_other_browser'
  | 'android_manual'
  | 'desktop_manual';

export const PWA_DISMISS_STORAGE_KEY = 'zhenflow_pwa_banner_dismissed_until_v1';
export const WECHAT_DISMISS_STORAGE_KEY = 'zhenflow_wechat_banner_dismissed_session_v1';
const DEFAULT_DISMISS_DAYS = 7;

export function detectPwaPlatform(userAgent: string, maxTouchPoints = 0): PwaPlatformEnv {
  const ua = userAgent || '';

  let inAppBrowser: InAppBrowserKind = null;
  if (/MicroMessenger/i.test(ua)) {
    inAppBrowser = 'wechat';
  } else if (/\bQQ\/\d|\bTIM\//i.test(ua)) {
    inAppBrowser = 'qq';
  } else if (/Weibo/i.test(ua)) {
    inAppBrowser = 'weibo';
  } else if (/BytedanceWebview|Aweme/i.test(ua)) {
    inAppBrowser = 'douyin';
  }

  const isIosUa = /iPhone|iPad|iPod/i.test(ua);
  const isIpadOsDesktopUa = /Macintosh/i.test(ua) && maxTouchPoints > 1;
  const isIos = isIosUa || isIpadOsDesktopUa;
  const isAndroid = !isIos && /Android/i.test(ua);

  const os: PwaOs = isIos ? 'ios' : isAndroid ? 'android' : 'desktop';

  let iosBrowser: IosBrowserKind | null = null;
  if (os === 'ios') {
    if (inAppBrowser) {
      iosBrowser = 'other';
    } else if (/CriOS/i.test(ua)) {
      iosBrowser = 'chrome';
    } else if (/EdgiOS/i.test(ua)) {
      iosBrowser = 'edge';
    } else if (/FxiOS/i.test(ua)) {
      iosBrowser = 'firefox';
    } else if (/Safari/i.test(ua) && !/OPT\/|OPiOS|UCBrowser|Quark|baiduboxapp/i.test(ua)) {
      iosBrowser = 'safari';
    } else {
      iosBrowser = 'other';
    }
  }

  return {
    os,
    inAppBrowser,
    iosBrowser,
    isMobile: os === 'ios' || os === 'android',
  };
}

export function resolveInstallMode(
  env: PwaPlatformEnv,
  options: { isInstalled: boolean; hasNativePrompt: boolean },
): PwaInstallMode {
  if (options.isInstalled) {
    return 'installed';
  }
  if (env.inAppBrowser) {
    return 'in_app_browser';
  }
  if (options.hasNativePrompt) {
    return 'native_prompt';
  }
  if (env.os === 'ios') {
    return env.iosBrowser === 'safari' ? 'ios_safari' : 'ios_other_browser';
  }
  if (env.os === 'android') {
    return 'android_manual';
  }
  return 'desktop_manual';
}

export function getInAppBrowserName(kind: InAppBrowserKind): string {
  switch (kind) {
    case 'wechat':
      return '微信';
    case 'qq':
      return 'QQ';
    case 'weibo':
      return '微博';
    case 'douyin':
      return '抖音';
    default:
      return '当前应用';
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches
    );
  } catch {
    return false;
  }
}

export function isPwaBannerDismissed(nowMs = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(PWA_DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > nowMs;
  } catch {
    return false;
  }
}

export function dismissPwaBanner(days = DEFAULT_DISMISS_DAYS, nowMs = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    const until = nowMs + Math.max(1, days) * 24 * 60 * 60 * 1000;
    window.localStorage.setItem(PWA_DISMISS_STORAGE_KEY, String(until));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function buildFriendShareText(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const installUrl = `${cleanOrigin}/install`;
  return [
    '分享一个开源自托管多端影院 ZhenFlow（支持手机安装到桌面与跨端进度同步）：',
    installUrl,
    '',
    '安装方法：点链接后若在微信内，点右上角「···」选「在默认浏览器打开」：',
    '• iPhone：Safari 点底部「分享」→「添加到主屏幕」',
    '• 安卓：直接点页面上的「一键安装」或浏览器菜单「添加到主屏幕」',
  ].join('\n');
}
