import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  detectPwaPlatform,
  dismissPwaBanner,
  isPwaBannerDismissed,
  isRunningStandalone,
  resolveInstallMode,
  WECHAT_DISMISS_STORAGE_KEY,
  type PwaInstallMode,
  type PwaPlatformEnv,
} from '../lib/pwaInstall';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

interface PwaInstallContextValue {
  env: PwaPlatformEnv;
  installMode: PwaInstallMode;
  isInstalled: boolean;
  canNativePrompt: boolean;
  bannerDismissed: boolean;
  inAppBannerDismissed: boolean;
  guideModalOpen: boolean;
  openGuideModal: () => void;
  closeGuideModal: () => void;
  dismissFloatingBanner: () => void;
  dismissInAppBanner: () => void;
  triggerInstall: () => Promise<'accepted' | 'dismissed' | 'guide'>;
}

const PwaInstallContext = createContext<PwaInstallContextValue | null>(null);

function getInitialEnv(): PwaPlatformEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { os: 'desktop', inAppBrowser: null, iosBrowser: null, isMobile: false };
  }
  return detectPwaPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}

function getInitialInAppDismissed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(WECHAT_DISMISS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function PwaInstallProvider({ children }: { children: React.ReactNode }) {
  const [env] = useState<PwaPlatformEnv>(() => getInitialEnv());
  const [isInstalled, setIsInstalled] = useState<boolean>(() => isRunningStandalone());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => isPwaBannerDismissed());
  const [inAppBannerDismissed, setInAppBannerDismissed] = useState<boolean>(() =>
    getInitialInAppDismissed(),
  );
  const [guideModalOpen, setGuideModalOpen] = useState(false);

  useEffect(() => {
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setGuideModalOpen(false);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);

    let mql: MediaQueryList | null = null;
    const onDisplayModeChange = () => {
      if (isRunningStandalone()) {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    };
    try {
      mql = window.matchMedia('(display-mode: standalone)');
      mql.addEventListener('change', onDisplayModeChange);
    } catch {
      mql = null;
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      mql?.removeEventListener('change', onDisplayModeChange);
    };
  }, []);

  const installMode = useMemo(
    () =>
      resolveInstallMode(env, {
        isInstalled,
        hasNativePrompt: deferredPrompt !== null,
      }),
    [env, isInstalled, deferredPrompt],
  );

  const openGuideModal = useCallback(() => setGuideModalOpen(true), []);
  const closeGuideModal = useCallback(() => setGuideModalOpen(false), []);

  const dismissFloatingBanner = useCallback(() => {
    dismissPwaBanner(7);
    setBannerDismissed(true);
  }, []);

  const dismissInAppBanner = useCallback(() => {
    setInAppBannerDismissed(true);
    try {
      window.sessionStorage.setItem(WECHAT_DISMISS_STORAGE_KEY, '1');
    } catch {
      // Ignore storage error
    }
  }, []);

  const triggerInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'guide'> => {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setDeferredPrompt(null);
          return 'accepted';
        }
        return 'dismissed';
      } catch {
        setDeferredPrompt(null);
        setGuideModalOpen(true);
        return 'guide';
      }
    }
    setGuideModalOpen(true);
    return 'guide';
  }, [deferredPrompt]);

  const value = useMemo<PwaInstallContextValue>(
    () => ({
      env,
      installMode,
      isInstalled,
      canNativePrompt: deferredPrompt !== null,
      bannerDismissed,
      inAppBannerDismissed,
      guideModalOpen,
      openGuideModal,
      closeGuideModal,
      dismissFloatingBanner,
      dismissInAppBanner,
      triggerInstall,
    }),
    [
      env,
      installMode,
      isInstalled,
      deferredPrompt,
      bannerDismissed,
      inAppBannerDismissed,
      guideModalOpen,
      openGuideModal,
      closeGuideModal,
      dismissFloatingBanner,
      dismissInAppBanner,
      triggerInstall,
    ],
  );

  return <PwaInstallContext.Provider value={value}>{children}</PwaInstallContext.Provider>;
}

export function usePwaInstall(): PwaInstallContextValue {
  const ctx = useContext(PwaInstallContext);
  if (!ctx) {
    throw new Error('usePwaInstall must be used within PwaInstallProvider');
  }
  return ctx;
}
