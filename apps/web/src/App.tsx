import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { PwaInstallProvider } from './contexts/PwaInstallContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { PwaInstallGuideModal } from './components/PwaInstallPrompt';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { DiscoverPage } from './pages/DiscoverPage';
import { SearchPage } from './pages/SearchPage';
import { MediaDetailPage } from './pages/MediaDetailPage';
import { WatchlistPage } from './pages/WatchlistPage';
import { HistoryPage } from './pages/HistoryPage';

const WatchPage = lazy(() => import('./pages/WatchPage').then((m) => ({ default: m.WatchPage })));
const CarModePage = lazy(() =>
  import('./pages/car/CarModePage').then((m) => ({ default: m.CarModePage })),
);
const AdminPortalPage = lazy(() =>
  import('./pages/admin/AdminPortalPage').then((m) => ({ default: m.AdminPortalPage })),
);
const TvAuthPage = lazy(() =>
  import('./pages/TvAuthPage').then((m) => ({ default: m.TvAuthPage })),
);
const InstallPage = lazy(() =>
  import('./pages/InstallPage').then((m) => ({ default: m.InstallPage })),
);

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

function ViewerShell({ children }: { children: React.ReactNode }) {
  return <Layout>{children}</Layout>;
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

  return <Layout>{children}</Layout>;
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <PwaInstallProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route
                  path="/install"
                  element={
                    <Suspense fallback={<RouteLoadingFallback />}>
                      <InstallPage />
                    </Suspense>
                  }
                />
            <Route
              path="/"
              element={
                <ViewerShell>
                  <HomePage />
                </ViewerShell>
              }
            />
            <Route
              path="/discover"
              element={
                <ViewerShell>
                  <DiscoverPage />
                </ViewerShell>
              }
            />
            <Route
              path="/search"
              element={
                <ViewerShell>
                  <SearchPage />
                </ViewerShell>
              }
            />
            <Route
              path="/media/:id"
              element={
                <ViewerShell>
                  <MediaDetailPage />
                </ViewerShell>
              }
            />
            <Route
              path="/watch/:itemId"
              element={
                <ViewerShell>
                  <Suspense fallback={<RouteLoadingFallback />}>
                    <WatchPage />
                  </Suspense>
                </ViewerShell>
              }
            />
            <Route
              path="/watchlist"
              element={
                <ViewerShell>
                  <WatchlistPage />
                </ViewerShell>
              }
            />
            <Route
              path="/history"
              element={
                <ViewerShell>
                  <HistoryPage />
                </ViewerShell>
              }
            />
            <Route
              path="/tv-auth"
              element={
                <AuthGuard>
                  <Suspense fallback={<RouteLoadingFallback />}>
                    <TvAuthPage />
                  </Suspense>
                </AuthGuard>
              }
            />
            <Route
              path="/car/*"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <CarModePage />
                </Suspense>
              }
            />
            <Route
              path="/car"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <CarModePage />
                </Suspense>
              }
            />
            <Route
              path="/admin/*"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <AdminPortalPage />
                </Suspense>
              }
            />
            <Route
              path="/admin"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <AdminPortalPage />
                </Suspense>
              }
            />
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
