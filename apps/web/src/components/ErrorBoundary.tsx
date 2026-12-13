import React from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || '页面渲染出现意外异常',
    };
  }

  componentDidCatch(error: Error) {
    // Surface in browser console for diagnostics without crashing the entire tab blank
    console.error('[ZhenFlow ErrorBoundary]', error);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#08090C] px-6 text-center text-white">
        <div className="zf-glass-strong max-w-md rounded-3xl p-8 shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-500/15 text-amber-300">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-extrabold text-white">放映室遇到了一点小状况</h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            {this.state.errorMessage}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-5 py-2.5 text-xs font-extrabold text-[#08090C] transition hover:bg-slate-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新页面
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                window.location.href = '/';
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-5 py-2.5 text-xs font-bold text-white transition hover:bg-white/15"
            >
              <Home className="h-3.5 w-3.5" />
              返回首页
            </button>
          </div>
        </div>
      </div>
    );
  }
}
