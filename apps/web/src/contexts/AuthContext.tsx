import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, onUnauthorized } from '../lib/api';
import {
  buildGuestMergePayload,
  clearGuestState,
  countGuestPendingItems,
  hasGuestMergeableData,
  loadGuestState,
  subscribeGuestState,
  updateGuestState,
  type GuestState,
} from '../lib/guestStore';
import { clearSearchHistory, loadSearchHistory } from '../lib/searchHistory';
import type { CloudAccountSummary, MeProfile, UserPreferences } from '../types/api';

export interface SharedQuarkStatus {
  enabled: boolean;
  is_vip: boolean;
  has_tv: boolean;
  has_web: boolean;
}

const DEFAULT_SHARED_QUARK: SharedQuarkStatus = {
  enabled: false,
  is_vip: false,
  has_tv: false,
  has_web: false,
};

interface AuthContextValue {
  user: MeProfile | null;
  isGuest: boolean;
  guestState: GuestState;
  guestPendingCount: number;
  mergeNotice: string | null;
  dismissMergeNotice: () => void;
  preferences: UserPreferences;
  updateGuestPreferences: (patch: Partial<UserPreferences>) => UserPreferences;
  cloudAccounts: CloudAccountSummary[];
  sharedQuark: SharedQuarkStatus;
  isLoading: boolean;
  quarkDrawerOpen: boolean;
  openQuarkDrawer: (onBound?: () => void) => void;
  closeQuarkDrawer: () => void;
  notifyQuarkBound: () => void;
  refreshMe: () => Promise<MeProfile | null>;
  login: (username: string, password: string) => Promise<void>;
  loginWithSms: (phone: string, code: string) => Promise<{ isNewUser: boolean }>;
  register: (username: string, password: string, displayName?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const DEFAULT_PREFS: UserPreferences = {
  preferred_region: 'US',
  preferred_locale: 'zh-CN',
  prefer_quark_first: true,
  auto_skip_intro: false,
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<MeProfile | null>(null);
  const [guestState, setGuestState] = useState<GuestState>(() => loadGuestState());
  const [preferences, setPreferences] = useState<UserPreferences>(
    () => loadGuestState().preferences ?? DEFAULT_PREFS,
  );
  const [cloudAccounts, setCloudAccounts] = useState<CloudAccountSummary[]>([]);
  const [sharedQuark, setSharedQuark] = useState<SharedQuarkStatus>(DEFAULT_SHARED_QUARK);
  const [isLoading, setIsLoading] = useState(true);
  const [quarkDrawerOpen, setQuarkDrawerOpen] = useState(false);
  const [mergeNotice, setMergeNotice] = useState<string | null>(null);
  const onBoundCallbackRef = useRef<(() => void) | null>(null);
  const mergeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return subscribeGuestState(() => {
      setGuestState(loadGuestState());
    });
  }, []);

  const showMergeNotice = useCallback((msg: string) => {
    setMergeNotice(msg);
    if (mergeTimerRef.current !== null) {
      window.clearTimeout(mergeTimerRef.current);
    }
    mergeTimerRef.current = window.setTimeout(() => {
      setMergeNotice(null);
      mergeTimerRef.current = null;
    }, 6500);
  }, []);

  const dismissMergeNotice = useCallback(() => {
    setMergeNotice(null);
    if (mergeTimerRef.current !== null) {
      window.clearTimeout(mergeTimerRef.current);
      mergeTimerRef.current = null;
    }
  }, []);

  const refreshSharedQuark = useCallback(async (): Promise<SharedQuarkStatus> => {
    try {
      const status = await api.getSharedQuarkStatus();
      setSharedQuark(status);
      return status;
    } catch {
      setSharedQuark(DEFAULT_SHARED_QUARK);
      return DEFAULT_SHARED_QUARK;
    }
  }, []);

  const refreshMe = useCallback(async (): Promise<MeProfile | null> => {
    try {
      const me = await api.getMe();
      setUser(me);
      if (me.preferences) {
        setPreferences(me.preferences);
      }
      if (me.cloud_accounts) {
        setCloudAccounts(me.cloud_accounts);
      } else {
        try {
          const accounts = await api.getCloudAccounts();
          setCloudAccounts(accounts);
        } catch {
          setCloudAccounts([]);
        }
      }
      return me;
    } catch {
      setUser(null);
      setCloudAccounts([]);
      const localGuest = loadGuestState();
      setPreferences(localGuest.preferences ?? DEFAULT_PREFS);
      return null;
    }
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      setUser((prev) => {
        if (prev) {
          queryClient.clear();
        }
        return null;
      });
      setCloudAccounts([]);
    });

    (async () => {
      setIsLoading(true);
      await Promise.all([refreshMe(), refreshSharedQuark()]);
      setIsLoading(false);
    })();
  }, [queryClient, refreshMe, refreshSharedQuark]);

  const completeAuthSession = useCallback(
    async (isNewAccount: boolean) => {
      const localGuest = loadGuestState();
      const guestSearchTerms = loadSearchHistory(null);
      let mergedSummary: {
        merged_watchlist: number;
        merged_progress: number;
        merged_history: number;
        merged_search_history: number;
      } | null = null;

      if (hasGuestMergeableData(localGuest) || guestSearchTerms.length > 0) {
        try {
          const payload = {
            ...buildGuestMergePayload(localGuest, isNewAccount),
            search_history: guestSearchTerms,
          };
          const res = await api.mergeGuestData(payload);
          mergedSummary = res;
          clearGuestState();
          clearSearchHistory(null);
        } catch {
          // Keep local guest data intact so a retry or next login never loses records.
        }
      }

      await refreshMe();

      if (mergedSummary) {
        const parts: string[] = [];
        if (mergedSummary.merged_watchlist > 0) {
          parts.push(`${mergedSummary.merged_watchlist} 部片单`);
        }
        if (mergedSummary.merged_progress > 0) {
          parts.push(`${mergedSummary.merged_progress} 条观看进度`);
        }
        if (mergedSummary.merged_search_history > 0) {
          parts.push(`${mergedSummary.merged_search_history} 条搜索记录`);
        }
        if (parts.length > 0) {
          showMergeNotice(`已保留此前的记录（${parts.join('、')}）`);
        }
      }

      queryClient.invalidateQueries();
    },
    [queryClient, refreshMe, showMergeNotice],
  );

  const login = useCallback(
    async (username: string, password: string) => {
      await api.login({ username, password });
      await completeAuthSession(false);
    },
    [completeAuthSession],
  );

  const loginWithSms = useCallback(
    async (phone: string, code: string) => {
      const res = await api.loginWithSms({ phone, code });
      await completeAuthSession(res.is_new_user);
      return { isNewUser: res.is_new_user };
    },
    [completeAuthSession],
  );

  const register = useCallback(
    async (username: string, password: string, displayName?: string) => {
      await api.register({
        username,
        password,
        display_name: displayName?.trim() || undefined,
      });
      await completeAuthSession(true);
    },
    [completeAuthSession],
  );

  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
    setCloudAccounts([]);
    const localGuest = loadGuestState();
    setPreferences(localGuest.preferences ?? DEFAULT_PREFS);
    queryClient.clear();
  }, [queryClient]);

  const updateGuestPreferences = useCallback((patch: Partial<UserPreferences>): UserPreferences => {
    let nextPrefs: UserPreferences = DEFAULT_PREFS;
    updateGuestState((prev) => {
      nextPrefs = {
        ...(prev.preferences ?? DEFAULT_PREFS),
        ...patch,
      };
      return {
        ...prev,
        preferences: nextPrefs,
        preferencesModified: true,
      };
    });
    setPreferences(nextPrefs);
    return nextPrefs;
  }, []);

  const openQuarkDrawer = useCallback((onBound?: () => void) => {
    onBoundCallbackRef.current = onBound ?? null;
    setQuarkDrawerOpen(true);
  }, []);

  const closeQuarkDrawer = useCallback(() => {
    setQuarkDrawerOpen(false);
    onBoundCallbackRef.current = null;
  }, []);

  const notifyQuarkBound = useCallback(() => {
    void refreshMe();
    const cb = onBoundCallbackRef.current;
    onBoundCallbackRef.current = null;
    if (cb) {
      setQuarkDrawerOpen(false);
      cb();
    }
  }, [refreshMe]);

  const guestPendingCount = useMemo(
    () => (user ? 0 : countGuestPendingItems(guestState)),
    [user, guestState],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        isGuest: !user,
        guestState,
        guestPendingCount,
        mergeNotice,
        dismissMergeNotice,
        preferences,
        updateGuestPreferences,
        cloudAccounts,
        sharedQuark,
        isLoading,
        quarkDrawerOpen,
        openQuarkDrawer,
        closeQuarkDrawer,
        notifyQuarkBound,
        refreshMe,
        login,
        loginWithSms,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
