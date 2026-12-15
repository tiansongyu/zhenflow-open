import { Link } from 'react-router-dom';
import { AlertTriangle, Cloud, ExternalLink, Flag, Globe, Loader2, RefreshCw } from 'lucide-react';
import type { DiagnosedPlaybackError } from '../../lib/playbackHealth';
import type { MediaSourceDto, PlaybackPlan, StreamQualityVariant } from '../../types/api';

interface WatchStageStatesProps {
  resolving: boolean;
  stagedLoading: { title: string; hint: string };
  resolveError: string | null;
  diagnosedError: DiagnosedPlaybackError | null;
  plan: PlaybackPlan | null;
  isLoggedIn: boolean;
  isQuarkActive: boolean;
  loginRedirectUrl: string;
  compatVariant: StreamQualityVariant | null;
  stableFallbackSource: MediaSourceDto | null;
  firstStandardSource: MediaSourceDto | null;
  activeSourceObj: MediaSourceDto | null;
  reportingSourceId: string | null;
  onRetry: () => void;
  onSwitchCompatVariant: (variant: StreamQualityVariant) => void;
  onSwitchSource: (src: MediaSourceDto) => void;
  onOpenSources: () => void;
  onReportSource: (src: MediaSourceDto) => void;
  onOpenQuarkDrawer: () => void;
}

export function WatchStageStates({
  resolving,
  stagedLoading,
  resolveError,
  diagnosedError,
  plan,
  isLoggedIn,
  isQuarkActive,
  loginRedirectUrl,
  compatVariant,
  stableFallbackSource,
  firstStandardSource,
  activeSourceObj,
  reportingSourceId,
  onRetry,
  onSwitchCompatVariant,
  onSwitchSource,
  onOpenSources,
  onReportSource,
  onOpenQuarkDrawer,
}: WatchStageStatesProps) {
  if (resolving) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-6 text-center text-slate-300">
        <Loader2 className="h-10 w-10 animate-spin text-amber-400" />
        <p className="text-sm font-bold text-amber-200">{stagedLoading.title}</p>
        <p className="max-w-md text-xs text-slate-400">{stagedLoading.hint}</p>
      </div>
    );
  }

  if (resolveError && diagnosedError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6 text-center sm:p-8">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-400/30 bg-rose-500/15 text-rose-300">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <div className="max-w-lg">
          <h2 className="text-base font-extrabold text-white">{diagnosedError.title}</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{diagnosedError.detail}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-[#08090C] hover:bg-slate-200"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试当前集
          </button>
          {compatVariant && (
            <button
              type="button"
              onClick={() => onSwitchCompatVariant(compatVariant)}
              className="rounded-xl border border-[#6E8EFB]/50 bg-[#6E8EFB]/20 px-4 py-2 text-xs font-bold text-indigo-100 hover:bg-[#6E8EFB]/30"
            >
              切兼容画质（{compatVariant.label}）
            </button>
          )}
          {stableFallbackSource && (
            <button
              type="button"
              onClick={() => onSwitchSource(stableFallbackSource)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25"
            >
              <Globe className="h-3.5 w-3.5" />
              一键切稳定线路
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSources}
            className="rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-xs font-bold text-white hover:bg-white/15"
          >
            切换其他片源
          </button>
          {activeSourceObj && (
            <button
              type="button"
              disabled={reportingSourceId === activeSourceObj.id}
              onClick={() => onReportSource(activeSourceObj)}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
            >
              <Flag className="h-3.5 w-3.5" />
              报错屏蔽此源
            </button>
          )}
          {(diagnosedError.suggestedAction === 'bind_quark' || isQuarkActive) && (
            isLoggedIn ? (
              <button
                type="button"
                onClick={onOpenQuarkDrawer}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-950/70 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-900/70"
              >
                <Cloud className="h-3.5 w-3.5" /> 检查夸克绑定
              </button>
            ) : (
              <Link
                to={loginRedirectUrl}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-950/70 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-900/70"
              >
                <Cloud className="h-3.5 w-3.5" /> 登录解锁夸克原画
              </Link>
            )
          )}
        </div>
      </div>
    );
  }

  if (plan?.delivery_mode === 'bind_quark_required' || plan?.requires_quark_bind) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
        <Cloud className="h-12 w-12 text-emerald-400" />
        <div>
          <h2 className="text-lg font-bold text-white">
            {isLoggedIn ? '请先绑定您的夸克网盘账号' : '夸克原画通道需登录账号后绑定'}
          </h2>
          <p className="mt-1 max-w-md text-xs text-slate-400">
            {isLoggedIn
              ? '绑定后，播放夸克片源时会自动将影片转存到您本人夸克网盘的 /ZhenFlow_Cache 目录，并使用您的网盘直连播放。'
              : '游客可直接播放免费高速直连线路；登录或注册账号并绑定个人夸克网盘后，可解锁 4K 原画直连且自动同步游客记录。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {isLoggedIn ? (
            <button
              type="button"
              onClick={onOpenQuarkDrawer}
              className="rounded-xl bg-emerald-400 px-6 py-2.5 text-xs font-extrabold text-[#08090C] hover:bg-emerald-300"
            >
              立即扫码绑定夸克
            </button>
          ) : (
            <Link
              to={loginRedirectUrl}
              className="rounded-xl bg-white px-6 py-2.5 text-xs font-extrabold text-[#08090C] hover:bg-slate-200"
            >
              登录解锁夸克原画
            </Link>
          )}
          {firstStandardSource && (
            <button
              type="button"
              onClick={() => onSwitchSource(firstStandardSource)}
              className="rounded-xl border border-white/20 bg-white/10 px-5 py-2.5 text-xs font-bold text-white hover:bg-white/18"
            >
              切换高速直连线路播放
            </button>
          )}
        </div>
      </div>
    );
  }

  if (plan?.delivery_mode === 'external_player_only') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-5 p-8 text-center">
        <div className="rounded-full border border-amber-400/40 bg-amber-500/15 px-3.5 py-1 text-xs font-bold text-amber-200">
          原画直连流
        </div>
        <div className="max-w-lg">
          <h2 className="text-xl font-bold text-white">请使用本地桌面播放器满速播放</h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-300">
            {plan.notice || '点击下方任意本地播放器即可直连播放：'}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {plan.external_launchers.map((launcher) => (
            <a
              key={launcher.player}
              href={launcher.uri}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-extrabold text-[#08090C] shadow-lg transition hover:scale-[1.03] hover:bg-slate-200"
            >
              <ExternalLink className="h-4 w-4 text-[#6E8EFB]" />
              {launcher.label || `使用 ${launcher.player.toUpperCase()} 打开`}
            </a>
          ))}
        </div>
      </div>
    );
  }

  if (plan?.delivery_mode === 'external_platform') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
        <Globe className="h-10 w-10 text-[#6E8EFB]" />
        <h2 className="text-lg font-bold text-white">外部正版平台片源</h2>
        <p className="max-w-md text-xs text-slate-300">
          {plan.notice || '请点击下方链接前往正版流媒体平台观看。'}
        </p>
        {plan.url && (
          <a
            href={plan.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-2.5 text-xs font-extrabold text-[#08090C]"
          >
            前往平台观看 <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>
    );
  }

  return null;
}
