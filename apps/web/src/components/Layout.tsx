import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Bookmark,
  Car,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  Compass,
  Download,
  Home,
  Laptop,
  LogIn,
  LogOut,
  QrCode,
  Search,
  Shield,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  User as UserIcon,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { buildImageCandidates, getCategoryLabel } from '../lib/format';
import { useSearchHistory } from '../lib/useSearchHistory';
import { useAuth } from '../contexts/AuthContext';
import { usePwaInstall } from '../contexts/PwaInstallContext';
import type { SuggestItem } from '../types/api';
import { ResilientImage } from './MediaCard';
import { QuarkDrawer } from './QuarkDrawer';
import { PreferencesModal, ProfileModal, SessionsModal } from './AccountModals';
import { InAppBrowserBanner, PwaFloatingBanner } from './PwaInstallPrompt';

export function Layout({ children }: { children: React.ReactNode }) {
  const {
    user,
    isGuest,
    guestPendingCount,
    mergeNotice,
    dismissMergeNotice,
    preferences,
    cloudAccounts,
    sharedQuark,
    openQuarkDrawer,
    logout,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { isInstalled, canNativePrompt, triggerInstall } = usePwaInstall();
  const loginRedirectUrl = `/login?redirect=${encodeURIComponent(`${location.pathname}${location.search}`)}`;

  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<SuggestItem[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [searchFocused, setSearchFocused] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const {
    items: searchHistoryItems,
    total: searchHistoryTotal,
    recordSearch,
    removeEntry: removeSearchHistoryEntry,
    clearAll: clearAllSearchHistory,
    refresh: refreshSearchHistory,
  } = useSearchHistory();

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);

  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const suggestSeqRef = useRef(0);

  const isWatchRoute = location.pathname.startsWith('/watch/');
  const isSearchRoute = location.pathname === '/search';

  // Global `/` and Cmd/Ctrl+K hotkey to focus top search bar from anywhere
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
      if ((e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !inEditable) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
          searchInputRef.current.focus();
          searchInputRef.current.select();
        } else {
          navigate('/search');
        }
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [navigate]);

  // Sync top search bar if on /search
  useEffect(() => {
    if (isSearchRoute) {
      const sp = new URLSearchParams(location.search);
      setQuery(sp.get('q') ?? '');
    }
  }, [isSearchRoute, location.search]);

  // Debounced 220ms suggest with AbortController + sequence guard (zero stale overwrite)
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      suggestSeqRef.current += 1;
      setSuggestions([]);
      setSuggestOpen(false);
      setSuggestLoading(false);
      setActiveIdx(-1);
      return;
    }

    const controller = new AbortController();
    const seq = ++suggestSeqRef.current;

    const timer = window.setTimeout(async () => {
      setSuggestLoading(true);
      try {
        const res = await api.searchSuggest(trimmed, preferences.preferred_locale, controller.signal);
        if (controller.signal.aborted || seq !== suggestSeqRef.current) return;
        setSuggestions(res.suggestions ?? []);
        setSuggestOpen(true);
        setActiveIdx(-1);
      } catch {
        if (!controller.signal.aborted && seq === suggestSeqRef.current) {
          setSuggestions([]);
        }
      } finally {
        if (!controller.signal.aborted && seq === suggestSeqRef.current) {
          setSuggestLoading(false);
        }
      }
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, preferences.preferred_locale]);

  // Auto-reset 2-step search history clear confirmation
  useEffect(() => {
    if (!confirmClearHistory) return;
    const timer = window.setTimeout(() => setConfirmClearHistory(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClearHistory]);

  useEffect(() => {
    if (searchHistoryTotal === 0) setConfirmClearHistory(false);
  }, [searchHistoryTotal]);

  // Outside click closes dropdowns
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
        setSearchFocused(false);
        setConfirmClearHistory(false);
      }
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const executeSearch = (term: string) => {
    const trimmed = term.trim();
    if (!trimmed) return;
    recordSearch(trimmed);
    setQuery(trimmed);
    setSuggestOpen(false);
    setSearchFocused(false);
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    executeSearch(query);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!suggestOpen || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      const picked = suggestions[activeIdx];
      recordSearch(picked.title, { persist: true });
      setSuggestOpen(false);
      setSearchFocused(false);
      navigate(`/media/${picked.id}`);
    } else if (e.key === 'Escape') {
      setSuggestOpen(false);
    }
  };

  const activeTv = cloudAccounts.find((a) => a.provider_type === 'quark_tv' && a.auth_status === 'active');
  const activeWeb = cloudAccounts.find((a) => a.provider_type === 'quark_web' && a.auth_status === 'active');
  const activeQuark = activeTv ?? activeWeb ?? cloudAccounts.find((a) => a.auth_status === 'active');
  const reauthQuark = cloudAccounts.find((a) => a.auth_status === 'reauth_required');
  const showCloudDriveUi = cloudAccounts.length > 0 || sharedQuark.enabled;

  const navLinkClass = (isActive: boolean) =>
    `whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
      isActive ? 'bg-white text-[#08090C] shadow-sm' : 'text-slate-300 hover:bg-white/8 hover:text-white'
    }`;

  return (
    <div className="min-h-[100dvh] bg-[#08090C] text-[#F8FAFC]">
      {/* Slim Single-Row Cinema Glass Header (hidden on mobile during focused playback) */}
      <header className={`sticky top-0 z-40 border-b border-white/8 bg-[#08090C]/85 pt-[env(safe-area-inset-top,0px)] backdrop-blur-2xl ${isWatchRoute ? 'hidden sm:block' : ''}`}>
        <div className="mx-auto flex h-14 max-w-[1480px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          {/* Left: Brand & Minimal 4-Item Primary Nav */}
          <div className="flex items-center gap-6">
            <Link to="/" className="flex items-center gap-2 text-lg font-black tracking-tight text-white">
              <img
                src="/icon.png"
                alt="ZhenFlow"
                className="h-7 w-7 rounded-lg object-cover ring-1 ring-white/15"
              />
              <span>
                ZhenFlow<span className="text-[#6E8EFB]">.</span>
              </span>
            </Link>

            <nav className="hidden items-center gap-1 lg:flex" aria-label="主导航">
              <NavLink to="/" end className={({ isActive }) => navLinkClass(isActive)}>
                首页
              </NavLink>
              <NavLink to="/discover" className={({ isActive }) => navLinkClass(isActive)}>
                片库
              </NavLink>
              <NavLink to="/watchlist" className={({ isActive }) => navLinkClass(isActive)}>
                我的片单
              </NavLink>
              <NavLink to="/history" className={({ isActive }) => navLinkClass(isActive)}>
                观看历史
              </NavLink>
            </nav>
          </div>

          {/* Right: Inline Search (sm+, hidden on /search to avoid duplicate bars), Compact Search Trigger (mobile), Quark Pill, Account */}
          <div className="flex items-center gap-2 sm:gap-2.5">
            {/* Desktop & Tablet Inline Search */}
            {!isSearchRoute && (
            <div ref={searchBoxRef} className="relative hidden sm:block sm:w-64 lg:w-80">
              <form onSubmit={handleSearchSubmit} className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onFocus={() => {
                    setSearchFocused(true);
                    refreshSearchHistory();
                    if (suggestions.length > 0) setSuggestOpen(true);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="搜片名、演员或拼音首字母…"
                  className={`w-full rounded-full border border-white/12 bg-[#141720]/90 py-1.5 pl-9 text-xs text-white placeholder:text-slate-400 transition focus:border-[#6E8EFB] focus:bg-[#141720] focus:outline-none focus:ring-2 focus:ring-[#6E8EFB]/25 ${
                    !query && searchHistoryTotal > 0 ? 'pr-14' : 'pr-9'
                  }`}
                />
                {!query && (
                  <div className="absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center gap-1.5">
                    {searchHistoryTotal > 0 && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setSearchFocused(true);
                          setConfirmClearHistory(true);
                        }}
                        title="清空全部搜索记录"
                        aria-label="清空全部搜索记录"
                        className="rounded p-0.5 text-slate-500/70 opacity-50 transition hover:opacity-100 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                    <kbd className="pointer-events-none rounded border border-white/15 bg-white/6 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-400">
                      /
                    </kbd>
                  </div>
                )}
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setSuggestions([]);
                      setSuggestOpen(false);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    aria-label="清除搜索"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </form>

              {/* Recent Search History Dropdown */}
              {searchFocused && !query.trim() && searchHistoryItems.length > 0 && (
                <div className="zf-glass-strong absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl p-3 shadow-2xl">
                  <div className="mb-2 flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-bold text-slate-400">
                      <Clock className="h-3 w-3" />
                      最近搜索
                      {searchHistoryTotal > 0 && (
                        <span className="font-normal tabular-nums text-slate-500">
                          ({searchHistoryTotal})
                        </span>
                      )}
                    </span>
                    {confirmClearHistory ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmClearHistory(false);
                            void clearAllSearchHistory();
                          }}
                          className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-200 transition hover:bg-rose-500/30"
                        >
                          确认清空
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearHistory(false)}
                          className="text-slate-400 transition hover:text-white"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearHistory(true)}
                        className="inline-flex items-center gap-1 text-slate-500/80 transition hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        清空
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {searchHistoryItems.slice(0, 10).map((entry) => (
                      <div
                        key={entry.id}
                        className="inline-flex items-center overflow-hidden rounded-full border border-white/12 bg-white/[0.05] text-xs text-slate-200 transition hover:border-white/25 hover:bg-white/10"
                      >
                        <button
                          type="button"
                          onClick={() => executeSearch(entry.query)}
                          className="px-2.5 py-1 font-medium hover:text-white"
                        >
                          {entry.query}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeSearchHistoryEntry(entry)}
                          aria-label={`删除历史记录 ${entry.query}`}
                          className="pr-2 text-slate-500 hover:text-rose-300"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  {searchHistoryTotal > 10 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchFocused(false);
                        navigate('/search');
                      }}
                      className="mt-2.5 flex w-full items-center justify-center rounded-xl bg-white/[0.04] py-1.5 text-[11px] font-semibold text-[#93B4FF] transition hover:bg-white/[0.08]"
                    >
                      查看全部 {searchHistoryTotal} 条搜索记录 →
                    </button>
                  )}
                </div>
              )}

              {/* Live Suggest Dropdown */}
              {suggestOpen && (
                <div className="zf-glass-strong absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl shadow-2xl">
                  {suggestLoading ? (
                    <div className="px-4 py-3 text-xs text-slate-400">正在检索联想…</div>
                  ) : suggestions.length === 0 ? (
                    <div className="px-4 py-3 text-xs text-slate-400">
                      按回车键在全库中深度搜索「{query.trim()}」
                    </div>
                  ) : (
                    <div className="max-h-[420px] divide-y divide-white/6 overflow-y-auto">
                      {suggestions.map((item, idx) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            recordSearch(item.title, { persist: true });
                            setSuggestOpen(false);
                            setSearchFocused(false);
                            navigate(`/media/${item.id}`);
                          }}
                          className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${
                            idx === activeIdx ? 'bg-white/12' : 'hover:bg-white/8'
                          }`}
                        >
                          <div className="h-12 w-8 flex-shrink-0 overflow-hidden rounded-md bg-slate-800">
                            <ResilientImage
                              candidates={buildImageCandidates(item.poster_url, null, 120)}
                              alt={item.title}
                              className="h-full w-full object-cover"
                              fallback={
                                <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-slate-400">
                                  {item.title.slice(0, 1)}
                                </div>
                              }
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-bold text-white">
                                {item.title}
                              </span>
                              {item.has_quark && (
                                <Zap className="h-3 w-3 flex-shrink-0 fill-emerald-400 text-emerald-400" />
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              <span>{getCategoryLabel(item.kind, item.content_category)}</span>
                              {item.release_year && <span>· {item.release_year}</span>}
                              {item.douban_rating && (
                                <span className="tabular-nums text-amber-300">
                                  · ★ {item.douban_rating.toFixed(1)}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => executeSearch(query)}
                        className="flex w-full items-center justify-center gap-1 bg-white/5 py-2.5 text-xs font-semibold text-[#6E8EFB] hover:bg-white/10"
                      >
                        查看「{query.trim()}」的全部结果 →
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Mobile quick search button */}
            {!isSearchRoute && (
              <button
                type="button"
                onClick={() => navigate('/search')}
                aria-label="搜索影片"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-white/6 text-slate-200 hover:bg-white/12 sm:hidden"
              >
                <Search className="h-4 w-4" />
              </button>
            )}

            {/* Install PWA quick action (hidden once running in standalone app mode) */}
            {!isInstalled && (
              <button
                type="button"
                onClick={() => void triggerInstall()}
                title={canNativePrompt ? '一键安装 ZhenFlow 到桌面' : '安装 ZhenFlow 到桌面'}
                aria-label="安装 App 到桌面"
                className="inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-full border border-[#6E8EFB]/35 bg-[#6E8EFB]/15 px-2.5 text-xs font-semibold text-indigo-100 transition hover:bg-[#6E8EFB]/25 hover:text-white sm:px-3"
              >
                <Download className="h-3.5 w-3.5 text-[#9BB2FF]" />
                <span className="hidden md:inline">安装 App</span>
              </button>
            )}

            {/* Optional Cloud Drive Status Capsule (shown only when cloud backend is configured) */}
            {user && showCloudDriveUi && (
              <button
                type="button"
                onClick={() => openQuarkDrawer()}
                title={
                  activeQuark
                    ? '个人夸克网盘已连接'
                    : sharedQuark.enabled
                      ? '已默认使用全站共享夸克会员，点击可登录个人夸克覆盖'
                      : '绑定夸克网盘'
                }
                className={`inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${
                  activeQuark
                    ? 'border-emerald-400/35 bg-emerald-950/70 text-emerald-200 hover:bg-emerald-900/75'
                    : sharedQuark.enabled
                      ? 'border-amber-400/35 bg-amber-950/55 text-amber-200 hover:bg-amber-900/65'
                      : reauthQuark
                        ? 'border-amber-400/45 bg-amber-950/75 text-amber-200 hover:bg-amber-900/80'
                        : 'border-white/15 bg-white/6 text-slate-300 hover:bg-white/12 hover:text-white'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    activeQuark
                      ? 'bg-emerald-400 shadow-[0_0_8px_#34D399]'
                      : sharedQuark.enabled
                        ? 'bg-amber-400 shadow-[0_0_8px_#FBBF24]'
                        : reauthQuark
                          ? 'bg-amber-400 shadow-[0_0_8px_#FBBF24]'
                          : 'bg-slate-400'
                  }`}
                />
                <Cloud className="h-3.5 w-3.5" />
                <span className="hidden md:inline">
                  {activeQuark
                    ? '夸克已连'
                    : sharedQuark.enabled
                      ? '共享夸克'
                      : reauthQuark
                        ? '需重绑夸克'
                        : '绑定夸克'}
                </span>
              </button>
            )}

            {/* Guest Controls: Lightweight Prefs + Login/Merge Pill */}
            {isGuest && (
              <div className="flex items-center gap-1.5">
                {sharedQuark.enabled && (
                  <Link
                    to={loginRedirectUrl}
                    title="游客当前默认使用全站共享夸克会员播放；登录并绑定个人夸克后可覆盖默认通道"
                    className="hidden items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-950/55 px-2.5 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/65 md:inline-flex"
                  >
                    <span className="h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_8px_#FBBF24]" />
                    <Cloud className="h-3.5 w-3.5" />
                    <span>共享夸克</span>
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => setPrefsOpen(true)}
                  title="观影与片库偏好"
                  aria-label="观影与片库偏好"
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-white/6 text-slate-300 transition hover:bg-white/12 hover:text-white"
                >
                  <Sliders className="h-3.5 w-3.5" />
                </button>
                <Link
                  to={loginRedirectUrl}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-extrabold text-[#08090C] shadow transition hover:bg-slate-200"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录</span>
                  {guestPendingCount > 0 && (
                    <span className="rounded-full bg-[#6E8EFB] px-1.5 py-0.2 text-[10px] font-black text-white">
                      {guestPendingCount > 99 ? '99+' : guestPendingCount}
                    </span>
                  )}
                </Link>
              </div>
            )}

            {/* User Account Dropdown */}
            {user && (
              <div ref={accountMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((o) => !o)}
                  aria-label="账号菜单"
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/6 py-1 pl-1 pr-2 text-xs font-semibold text-white transition hover:bg-white/12 sm:pl-1.5 sm:pr-2.5"
                >
                  <span
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-black text-white shadow"
                    style={{ backgroundColor: user.avatar_color || '#6E8EFB' }}
                  >
                    {(user.display_name || user.username).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="hidden max-w-[92px] truncate md:inline">
                    {user.display_name || user.username}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                </button>

                {accountMenuOpen && (
                  <div className="zf-glass-strong absolute right-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-2xl p-1.5 shadow-2xl">
                    <div className="border-b border-white/10 px-3 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-bold text-white">
                          {user.display_name || user.username}
                        </span>
                        {user.role === 'admin' && (
                          <span className="rounded bg-[#6E8EFB]/25 px-1.5 py-0.5 text-[10px] font-bold text-indigo-200">
                            管理员
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">@{user.username}</div>
                    </div>

                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setProfileOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-white/10"
                      >
                        <UserIcon className="h-4 w-4 text-slate-300" />
                        个人资料与密码
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setPrefsOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-white/10"
                      >
                        <Sliders className="h-4 w-4 text-slate-300" />
                        观影与片库偏好
                      </button>
                      {showCloudDriveUi && (
                        <button
                          type="button"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            openQuarkDrawer();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-white/10"
                        >
                          <Sparkles className="h-4 w-4 text-emerald-400" />
                          网盘通道管理
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setSessionsOpen(true);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-white/10"
                      >
                        <Laptop className="h-4 w-4 text-[#6E8EFB]" />
                        已登录设备
                      </button>
                    </div>

                    <div className="border-t border-white/10 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          navigate('/install');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-indigo-200 hover:bg-[#6E8EFB]/15"
                      >
                        <Smartphone className="h-4 w-4 text-[#6E8EFB]" />
                        安装桌面版 / 分享给朋友
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          navigate('/tv-auth');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-white/10"
                      >
                        <QrCode className="h-4 w-4 text-amber-300" />
                        TV / Switch 扫码登录
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          navigate('/car');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-sky-200 hover:bg-sky-500/15"
                      >
                        <Car className="h-4 w-4 text-sky-400" />
                        车机影院模式
                      </button>
                      {user.role === 'admin' && (
                        <button
                          type="button"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            navigate('/admin');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-indigo-200 hover:bg-[#6E8EFB]/15"
                        >
                          <Shield className="h-4 w-4 text-[#6E8EFB]" />
                          管理后台
                        </button>
                      )}
                    </div>

                    <div className="border-t border-white/10 pt-1">
                      <button
                        type="button"
                        onClick={async () => {
                          setAccountMenuOpen(false);
                          await logout();
                          navigate('/');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-semibold text-rose-300 hover:bg-rose-500/15"
                      >
                        <LogOut className="h-4 w-4" />
                        退出登录
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <InAppBrowserBanner hidden={isWatchRoute} />

      <main className={isWatchRoute ? 'min-h-[100dvh] sm:min-h-[calc(100dvh-56px)]' : 'min-h-[calc(100dvh-56px)] pb-20 lg:pb-0'}>
        {children}
      </main>

      <PwaFloatingBanner hidden={isWatchRoute} />

      {/* Native-Style Mobile Bottom Tab Bar (hidden on desktop and during theatre playback) */}
      {!isWatchRoute && (
        <nav
          aria-label="底部导航"
          className="zf-glass-strong fixed inset-x-0 bottom-0 z-40 border-t border-white/10 pb-[env(safe-area-inset-bottom,0px)] lg:hidden"
        >
          <div className="mx-auto grid max-w-lg grid-cols-5">
            {[
              { to: '/', label: '首页', icon: Home, end: true },
              { to: '/discover', label: '片库', icon: Compass, end: false },
              { to: '/search', label: '搜索', icon: Search, end: false },
              { to: '/watchlist', label: '片单', icon: Bookmark, end: false },
              { to: '/history', label: '历史', icon: Clock, end: false },
            ].map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-semibold transition ${
                    isActive ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`h-5 w-5 ${isActive ? 'text-[#6E8EFB]' : ''}`} />
                    <span>{label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </nav>
      )}

      {mergeNotice && (
        <div className="fixed left-1/2 top-16 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2">
          <div className="zf-glass-strong flex items-center justify-between gap-3 rounded-2xl border border-emerald-400/35 bg-emerald-950/85 px-4 py-2.5 text-xs font-semibold text-emerald-100 shadow-2xl">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-emerald-400" />
              {mergeNotice}
            </span>
            <button
              type="button"
              onClick={dismissMergeNotice}
              aria-label="关闭提示"
              className="rounded-lg p-1 text-emerald-200/80 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {user && showCloudDriveUi && <QuarkDrawer />}
      {user && <ProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} />}
      {user && <SessionsModal open={sessionsOpen} onClose={() => setSessionsOpen(false)} />}
      <PreferencesModal open={prefsOpen} onClose={() => setPrefsOpen(false)} />
    </div>
  );
}
