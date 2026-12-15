import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, type ComponentType } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { api } from './lib/api';
import { resetViewportScrollAndFocus, shouldResetScrollOnRouteChange } from './lib/routeScroll';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { PwaInstallProvider } from './contexts/PwaInstallContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { PwaInstallGuideModal } from './components/PwaInstallPrompt';
import { HomePage } from './pages/HomePage';

/** Lazily loads a named page component so non-home routes stay out of the entry bundle. */
function lazyNamed<K extends string, T extends Record<K, ComponentType>>(
  loader: () => Promise<T>,
  exportName: K,
) {
  return lazy(() => loader().then((m) => ({ default: m[exportName] })));
}

const LoginPage = lazyNamed(() => import('./pages/LoginPage'), 'LoginPage');
const DiscoverPage = lazyNamed(() => import('./pages/DiscoverPage'), 'DiscoverPage');
const SearchPage = lazyNamed(() => import('./pages/SearchPage'), 'SearchPage');
const MediaDetailPage = lazyNamed(() => import('./pages/MediaDetailPage'), 'MediaDetailPage');
const WatchPage = lazyNamed(() => import('./pages/WatchPage'), 'WatchPage');
const WatchlistPage = lazyNamed(() => import('./pages/WatchlistPage'), 'WatchlistPage');
const HistoryPage = lazyNamed(() => import('./pages/HistoryPage'), 'HistoryPage');
const TvAuthPage = lazyNamed(() => import('./pages/TvAuthPage'), 'TvAuthPage');
const InstallPage = lazyNamed(() => import('./pages/InstallPage'), 'InstallPage');
const CarModePage = lazyNamed(() => import('./pages/car/CarModePage'), 'CarModePage');
const AdminPortalPage = lazyNamed(() => import('./pages/admin/AdminPortalPage'), 'AdminPortalPage');

function RouteLoadingFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center text-slate-400">
      <Loader2 className="h-7 w-7 animate-spin text-[#6E8EFB]" />
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function RouteScrollManager() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const prevPathnameRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const prev = prevPathnameRef.current;
    prevPathnameRef.current = location.pathname;
    if (shouldResetScrollOnRouteChange(prev, location.pathname, navigationType)) {
      resetViewportScrollAndFocus();
    }
  }, [location.pathname, navigationType]);

  return null;
}

function ViewerShell({ children }: { children: React.ReactNode }) {
  return (
    <Layout>
      <Suspense fallback={<RouteLoadingFallback />}>{children}</Suspense>
    </Layout>
  );
}

function LazyStandalone({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<RouteLoadingFallback />}>{children}</Suspense>;
}

const GUEST_HEARTBEAT_MS = 4 * 60 * 1000;
const GUEST_VISIBILITY_THROTTLE_MS = 60 * 1000;

function GuestActivityBeacon() {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  const lastPingRef = useRef(0);
  const isAdminRoute = location.pathname.startsWith('/admin');

  useEffect(() => {
    if (isLoading || user || isAdminRoute) return;

    let cancelled = false;
    const sendBeacon = async (allowConfirmRetry: boolean) => {
      if (cancelled || document.visibilityState === 'hidden') return;
      try {
        const status = await api.pingGuestActivity();
        lastPingRef.current = Date.now();
        if (!cancelled && allowConfirmRetry && status === 202) {
          await api.pingGuestActivity();
          lastPingRef.current = Date.now();
        }
      } catch {
        // Best-effort presence ping; never disrupt viewer UX.
      }
    };

    void sendBeacon(true);

    const intervalId = window.setInterval(() => {
      void sendBeacon(false);
    }, GUEST_HEARTBEAT_MS);

    const handleVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastPingRef.current >= GUEST_VISIBILITY_THROTTLE_MS
      ) {
        void sendBeacon(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isLoading, user, isAdminRoute]);

  return null;
}

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#08090C] text-slate-300">
        <Loader2 className="h-8 w-8 animate-spin text-[#6E8EFB]" />
        <span className="mt-3 text-xs font-semibold tracking-wider text-slate-400">
          正在验证 ZhenFlow 会话...
        </span>
      </div>
    );
  }

  if (!user) {
    const dest = `${location.pathname}${location.search}`;
    const target = dest && dest !== '/' ? `/login?redirect=${encodeURIComponent(dest)}` : '/login';
    return <Navigate to={target} replace />;
  }

  return (
    <Layout>
      <Suspense fallback={<RouteLoadingFallback />}>{children}</Suspense>
    </Layout>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <PwaInstallProvider>
            <BrowserRouter>
              <RouteScrollManager />
              <GuestActivityBeacon />
              <Routes>
                <Route path="/login" element={<LazyStandalone><LoginPage /></LazyStandalone>} />
                <Route path="/install" element={<LazyStandalone><InstallPage /></LazyStandalone>} />
                <Route path="/" element={<ViewerShell><HomePage /></ViewerShell>} />
                <Route path="/discover" element={<ViewerShell><DiscoverPage /></ViewerShell>} />
                <Route path="/search" element={<ViewerShell><SearchPage /></ViewerShell>} />
                <Route path="/media/:id" element={<ViewerShell><MediaDetailPage /></ViewerShell>} />
                <Route path="/watch/:itemId" element={<ViewerShell><WatchPage /></ViewerShell>} />
                <Route path="/watchlist" element={<ViewerShell><WatchlistPage /></ViewerShell>} />
                <Route path="/history" element={<ViewerShell><HistoryPage /></ViewerShell>} />
                <Route path="/tv-auth" element={<AuthGuard><TvAuthPage /></AuthGuard>} />
                <Route path="/car/*" element={<LazyStandalone><CarModePage /></LazyStandalone>} />
                <Route path="/car" element={<LazyStandalone><CarModePage /></LazyStandalone>} />
                <Route path="/admin/*" element={<LazyStandalone><AdminPortalPage /></LazyStandalone>} />
                <Route path="/admin" element={<LazyStandalone><AdminPortalPage /></LazyStandalone>} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
              <PwaInstallGuideModal />
            </BrowserRouter>
          </PwaInstallProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
