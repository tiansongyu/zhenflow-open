import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Hls from 'hls.js';
import {
  Airplay, AlertTriangle, ArrowLeft, Bookmark, BookmarkCheck, Check, ChevronDown, ChevronRight, ChevronUp,
  Cloud, ExternalLink, FastForward, Flag, Gauge, Globe, Layers, ListVideo, Loader2, Maximize, Minimize,
  Monitor, MoreHorizontal, PanelRightClose, PanelRightOpen, Pause, PictureInPicture2, Play, RefreshCw,
  Repeat, RotateCcw, RotateCw, Settings2, SkipBack, SkipForward, SlidersHorizontal, Star, Subtitles, Sun,
  Upload, Volume2, VolumeX, X, Zap,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import {
  buildImageCandidates, formatDurationMs, formatEpisodeTag, getAvatarGradient, getBestRating,
  getCategoryLabel, optimizeImageUrl,
} from '../lib/format';
import {
  computeHoverTimeSec,
  loadPlayerPrefs,
  resolveInitialAudioState,
  savePlayerPrefs,
  shouldAllowMutedAutoplayFallback,
  shouldAttemptAutoPlay,
  shouldAutoEnableSubtitle,
  shouldAutoSkipIntro,
  shouldShowNextEpisodeOverlay,
} from '../lib/playerPrefs';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  DEFAULT_EPISODE_PAGE_SIZE,
  findAdjacentEpisodes,
  pickPreferredSourceForEpisode,
  type EpisodeSortOrder,
} from '../lib/episodes';
import {
  buildAdaptiveHlsConfig,
  clearPrefetchedEpisode,
  getPrefetchedEpisode,
  isHighBitrateLabel,
  isMkvSource,
  isMobileWebDevice,
  isTouchDevice,
  pickSafeDefaultVariant,
  setPrefetchedEpisode,
  shouldPreferNativeHls,
} from '../lib/playbackAccel';
import {
  chooseRecoveryAction,
  classifyPlaybackError,
  detectPlayerCapabilities,
  evaluateBlackScreen,
  evaluateStallRecovery,
  findHlsDowngradeVariant,
  getBufferAheadSec,
  getControlsHideDelayMs,
  getStagedLoadingText,
  MAX_EPISODE_RELOADS,
  nextControlsVisibilityOnTouchTap,
  readDecodedVideoFrames,
  readNativeAudioTracks,
  selectNativeAudioTrack,
  shouldAutoDowngradeDirectCdn,
  shouldAutoHideControls,
  shouldPersistWatchProgress,
  shouldRevealControlsOnPointerMove,
  TOUCH_MOUSE_GUARD_MS,
  type LoadingStage,
  type PlaybackHealthState,
  type PlayerInputMode,
  type RecoveryReason,
} from '../lib/playbackHealth';
import { findActiveSubtitleTexts, parseSubtitleText, readLocalSubtitleFile, type SubtitleCue } from '../lib/subtitles';
import { useAuth } from '../contexts/AuthContext';
import {
  loadGuestState,
  pickGuestDefaultSource,
  recordGuestProgressState,
  removeGuestWatchlistState,
  updateGuestState,
  upsertGuestWatchlistState,
} from '../lib/guestStore';
import { EpisodeSelector } from '../components/EpisodeSelector';
import { PosterMediaCard, ResilientImage } from '../components/MediaCard';
import type {
  ItemSourcesResponse,
  MediaCard,
  MediaDetail,
  MediaItemsResponse,
  MediaSourceDto,
  PlayableItemDto,
  PlaybackPlan,
  StreamQualityVariant,
  SubtitleTrack,
  WatchlistStatus,
} from '../types/api';

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const ASPECT_OPTIONS = [
  ['contain', '默认'], ['cover', '铺满'], ['fill', '拉伸'], ['16:9', '16:9'], ['4:3', '4:3'], ['21:9', '21:9'],
] as const;

type AspectMode = (typeof ASPECT_OPTIONS)[number][0];
type SubFontSize = 'sm' | 'md' | 'lg' | 'xl';
type SubColor = 'white' | 'amber' | 'cyan';
type SubBg = 'none' | 'semi' | 'solid';
type SubPos = 'low' | 'mid' | 'high';
type OpenPopover = null | 'speed' | 'quality' | 'subtitle' | 'settings' | 'source' | 'episodes';

function readAutoNextPref(): boolean {
  try {
    return localStorage.getItem('zf_auto_next') !== '0';
  } catch {
    return true;
  }
}

function readSideRailPref(): boolean {
  try {
    return localStorage.getItem('zf_side_rail') !== '0';
  } catch {
    return true;
  }
}

interface HlsLevelOption { index: number; height: number; width: number; bitrate: number; label: string; }
interface HlsTrackOption { index: number; name: string; lang: string; }
interface ManagedSubtitleTrack {
  id: string; label: string; language: string;
  origin: 'quark' | 'online' | 'local' | 'hls';
  url?: string; hlsTrackIndex?: number; cues?: SubtitleCue[];
}

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type WebkitVideoElement = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
  webkitShowPlaybackTargetPicker?: () => void;
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
};

function getFullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function lockLandscapeIfTouch() {
  if (typeof window === 'undefined' || !window.matchMedia('(pointer: coarse)').matches) return;
  const orient = screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
  orient?.lock?.('landscape').catch(() => {});
}

function unlockOrientation() {
  try {
    screen.orientation?.unlock?.();
  } catch { /* ignore */ }
}

const SUB_SIZE_CLASS: Record<SubFontSize, string> = {
  sm: 'text-sm sm:text-base', md: 'text-base sm:text-xl', lg: 'text-xl sm:text-2xl', xl: 'text-2xl sm:text-4xl',
};
const SUB_COLOR_CLASS: Record<SubColor, string> = { white: 'text-white', amber: 'text-amber-200', cyan: 'text-cyan-200' };
const SUB_BG_CLASS: Record<SubBg, string> = { none: 'bg-transparent', semi: 'bg-black/65 backdrop-blur-sm', solid: 'bg-black/90' };
const SUB_POS_CLASS: Record<SubPos, string> = {
  low: 'bottom-4 sm:bottom-16',
  mid: 'bottom-10 sm:bottom-24',
  high: 'bottom-16 sm:bottom-36',
};

function formatShortQualityLabel(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '画质';
  const upper = s.toUpperCase();
  if (upper.includes('4K') || upper.includes('2160')) return '4K';
  if (upper.includes('2K') || upper.includes('1440')) return '2K';
  if (upper.includes('1080')) return '1080P';
  if (upper.includes('720')) return '720P';
  if (upper.includes('480')) return '480P';
  if (s.includes('原画')) return '原画';
  if (s.includes('超清')) return '超清';
  if (s.includes('高清')) return '高清';
  if (s.includes('标清')) return '标清';
  if (s.includes('自动')) return '自动';
  return s.length > 6 ? s.slice(0, 6) : s;
}

function mapTracks(tracks: Array<{ name?: string; lang?: string }>, prefix: string): HlsTrackOption[] {
  return tracks.map((t, i) => ({ index: i, name: t.name || `${prefix} ${i + 1}`, lang: t.lang || '' }));
}

function StyleRow<T extends string>({
  label, value, options, onChange,
}: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="font-bold text-slate-300">{label}</span>
      <div className="flex gap-1">
        {options.map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => onChange(k)}
            className={`rounded-md px-2 py-1 font-bold ${value === k ? 'bg-[#6E8EFB] text-white' : 'bg-white/8 text-slate-300 hover:bg-white/15'}`}
          >
            {lbl}
          </button>
        ))}
      </div>
    </div>
  );
}

export function WatchPage() {
  const { itemId } = useParams<{ itemId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const { user, isGuest, guestState, openQuarkDrawer, preferences } = useAuth();
  const loginRedirectUrl = `/login?redirect=${encodeURIComponent(`${routerLocation.pathname}${routerLocation.search}`)}`;
  const initialPrefs = useMemo(() => loadPlayerPrefs(), []);

  const mediaId = searchParams.get('mediaId');
  const sourceIdParam = searchParams.get('sourceId') || undefined;
  const preferTierParam = searchParams.get('preferTier') || undefined;
  const preferProviderParam = searchParams.get('preferProvider') || undefined;

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subFileInputRef = useRef<HTMLInputElement>(null);

  const [plan, setPlan] = useState<PlaybackPlan | null>(null);
  const [sources, setSources] = useState<ItemSourcesResponse | null>(null);
  const [mediaDetail, setMediaDetail] = useState<MediaDetail | null>(null);
  const [mediaItems, setMediaItems] = useState<MediaItemsResponse | null>(null);
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [similarItems, setSimilarItems] = useState<MediaCard[]>([]);
  const [watchlistStatus, setWatchlistStatus] = useState<WatchlistStatus | null>(null);
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const [itemsPageFetching, setItemsPageFetching] = useState(false);
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number | null>(null);
  const [epPage, setEpPage] = useState<number | undefined>(undefined);
  const [epOrder, setEpOrder] = useState<EpisodeSortOrder>('asc');
  const [epSearchInput, setEpSearchInput] = useState('');
  const [epSearchDebounced, setEpSearchDebounced] = useState('');
  const [serverAdjacent, setServerAdjacent] = useState<{
    current: PlayableItemDto | null;
    prev: PlayableItemDto | null;
    next: PlayableItemDto | null;
    seasonNumber: number | null;
  }>({ current: null, prev: null, next: null, seasonNumber: null });
  const [autoNext, setAutoNext] = useState<boolean>(readAutoNextPref);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | undefined>(sourceIdParam);
  const [resolving, setResolving] = useState(true);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [nextPrefetchedId, setNextPrefetchedId] = useState<string | null>(null);
  const [nativeHlsFailed, setNativeHlsFailed] = useState(false);
  const [streamRetryNonce, setStreamRetryNonce] = useState(0);
  const [loadingStage, setLoadingStage] = useState<LoadingStage>('resolving');
  const [healthState, setHealthState] = useState<PlaybackHealthState>('resolving');
  const [errorReason, setErrorReason] = useState<RecoveryReason | undefined>(undefined);
  const [errorMediaCode, setErrorMediaCode] = useState<number | undefined>(undefined);
  const [sideRailOpen, setSideRailOpen] = useState<boolean>(readSideRailPref);
  const [sideRailTab, setSideRailTab] = useState<'episodes' | 'sources'>('episodes');

  // Touch gesture visual overlays
  const [gestureSeekPreview, setGestureSeekPreview] = useState<{ targetSec: number; deltaSec: number } | null>(null);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<{ side: 'left' | 'right'; sec: number; nonce: number } | null>(null);
  const [longPressSpeedActive, setLongPressSpeedActive] = useState(false);

  const autoFallbackTriedRef = useRef<Set<string>>(new Set());
  const reloadCountRef = useRef(0);
  const streamRefreshCountRef = useRef(0);
  const stallSinceMsRef = useRef<number | null>(null);
  const isUserSeekingRef = useRef(false);
  const isProgrammaticSeekRef = useRef(false);
  const autoplayMutedRef = useRef(false);
  const hasAutoHiddenInitialControlsRef = useRef(false);
  const decodedFramesRef = useRef<number | null>(null);
  const playbackStartSecRef = useRef(0);
  const lastProgressTickSecRef = useRef(0);
  const sessionWatchedSecRef = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);

  // Touch gesture tracking refs
  const touchGestureRef = useRef<{
    startX: number;
    startY: number;
    startTimeMs: number;
    startVideoSec: number;
    startVolume: number;
    startBrightness: number;
    side: 'left' | 'right';
    mode: 'pending' | 'seek' | 'longpress' | 'vertical' | 'brightness' | 'volume';
    longPressTimer: number | null;
    prevRate: number;
    previewSec: number | null;
  } | null>(null);
  const lastTapRef = useRef<{ timeMs: number; side: 'left' | 'center' | 'right'; timer: number | null }>({
    timeMs: 0,
    side: 'center',
    timer: null,
  });
  const doubleTapTimerRef = useRef<number | null>(null);

  const initialAudio = useMemo(
    () => resolveInitialAudioState(initialPrefs, isMobileWebDevice()),
    [initialPrefs],
  );
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [muted, setMuted] = useState<boolean>(initialAudio.muted);
  const [volume, setVolume] = useState<number>(initialAudio.volume);
  const [autoplayMutedFallback, setAutoplayMutedFallback] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [scrubberDraftSec, setScrubberDraftSec] = useState<number | null>(null);
  const scrubberDraftRef = useRef<number | null>(null);
  const [bufferedEndSec, setBufferedEndSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(initialPrefs.playbackRate);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [aspectMode, setAspectMode] = useState<AspectMode>(initialPrefs.aspectMode);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [nextItemId, setNextItemId] = useState<string | null>(null);
  const [nextEpDismissed, setNextEpDismissed] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [scrubberHover, setScrubberHover] = useState<{ pct: number; sec: number } | null>(null);
  const [videoBrightness, setVideoBrightness] = useState(1);
  const [gestureVerticalHud, setGestureVerticalHud] = useState<{ kind: 'brightness' | 'volume'; pct: number } | null>(null);

  const [hlsLevels, setHlsLevels] = useState<HlsLevelOption[]>([]);
  const [hlsCurrentLevel, setHlsCurrentLevel] = useState(-1);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<HlsTrackOption[]>([]);
  const [hlsAudioTrackIdx, setHlsAudioTrackIdx] = useState(0);
  const [hlsSubTracks, setHlsSubTracks] = useState<HlsTrackOption[]>([]);

  const [onlineSubs, setOnlineSubs] = useState<SubtitleTrack[]>([]);
  const [onlineSubsLoading, setOnlineSubsLoading] = useState(false);
  const [localSubs, setLocalSubs] = useState<ManagedSubtitleTrack[]>([]);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [activeCues, setActiveCues] = useState<SubtitleCue[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const [subOffsetSec, setSubOffsetSec] = useState<number>(initialPrefs.subOffsetSec);
  const [subFontSize, setSubFontSize] = useState<SubFontSize>(initialPrefs.subFontSize);
  const [subColor, setSubColor] = useState<SubColor>(initialPrefs.subColor);
  const [subBg, setSubBg] = useState<SubBg>(initialPrefs.subBg);
  const [subPos, setSubPos] = useState<SubPos>(initialPrefs.subPos);
  const skipIntroSec = initialPrefs.skipIntroSec;

  const revisionRef = useRef(1);
  const lastReportedPosRef = useRef(-1);
  const currentPosMsRef = useRef(0);
  const durationMsRef = useRef(0);
  const planRef = useRef<PlaybackPlan | null>(null);
  const playbackRateRef = useRef(initialPrefs.playbackRate);
  const volumeRef = useRef(initialAudio.volume);
  const mutedRef = useRef(initialAudio.muted);
  const brightnessRef = useRef(1);
  const userPausedRef = useRef(false);
  const subtitleUserDisabledRef = useRef(true);
  const activeSubIdRef = useRef<string | null>(null);
  const sourcesRef = useRef<ItemSourcesResponse | null>(null);
  const introSkippedForItemRef = useRef<string | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const subCueCacheRef = useRef<Map<string, SubtitleCue[]>>(new Map());
  const controlsVisibleRef = useRef(controlsVisible);
  const playingRef = useRef(playing);
  const openPopoverRef = useRef<OpenPopover>(openPopover);
  const lastInputModeRef = useRef<PlayerInputMode>(isTouchDevice() ? 'touch' : 'mouse');
  const lastTouchAtMsRef = useRef(0);

  useEffect(() => { planRef.current = plan; }, [plan]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);
  useEffect(() => { activeSubIdRef.current = activeSubId; }, [activeSubId]);
  useEffect(() => { playbackRateRef.current = playbackRate; }, [playbackRate]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => { brightnessRef.current = videoBrightness; }, [videoBrightness]);
  useEffect(() => { controlsVisibleRef.current = controlsVisible; }, [controlsVisible]);
  useEffect(() => { playingRef.current = playing; }, [playing]);
  useEffect(() => { openPopoverRef.current = openPopover; }, [openPopover]);

  // Persist subtitle appearance & aspect preferences
  useEffect(() => {
    savePlayerPrefs({ aspectMode, subFontSize, subColor, subBg, subPos, subOffsetSec });
  }, [aspectMode, subFontSize, subColor, subBg, subPos, subOffsetSec]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (doubleTapTimerRef.current) window.clearTimeout(doubleTapTimerRef.current);
      if (lastTapRef.current.timer) window.clearTimeout(lastTapRef.current.timer);
      if (touchGestureRef.current?.longPressTimer) window.clearTimeout(touchGestureRef.current.longPressTimer);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 1600);
  }, []);

  useEffect(() => {
    if (!mediaId) {
      setMediaDetail(null);
      setMediaItems(null);
      setSimilarItems([]);
      setOverviewExpanded(false);
      return;
    }
    let cancelled = false;
    setOverviewExpanded(false);
    api.getMediaDetail(mediaId).then((d) => { if (!cancelled) setMediaDetail(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, [mediaId]);

  useEffect(() => {
    if (!mediaDetail) {
      setWatchlistStatus(null);
      return;
    }
    if (user) {
      setWatchlistStatus(mediaDetail.watchlist_status ?? null);
    } else {
      setWatchlistStatus(guestState.watchlist[mediaDetail.id]?.list_status ?? null);
    }
  }, [mediaDetail, user, guestState.watchlist]);

  useEffect(() => {
    if (!mediaDetail) {
      setSimilarItems([]);
      return;
    }
    let cancelled = false;
    api
      .getCatalog({
        category: mediaDetail.content_category || 'all',
        genre: mediaDetail.genres?.[0] || undefined,
        sort: 'popularity',
        limit: 11,
        offset: 0,
      })
      .then((res) => {
        if (cancelled) return;
        setSimilarItems((res.items ?? []).filter((m) => m.id !== mediaDetail.id).slice(0, 10));
      })
      .catch(() => {
        if (!cancelled) setSimilarItems([]);
      });
    return () => { cancelled = true; };
  }, [mediaDetail?.id, mediaDetail?.content_category, mediaDetail?.genres?.[0]]);

  const handleToggleWatchlist = useCallback(async () => {
    if (!mediaDetail || watchlistBusy) return;
    const currentlySaved = Boolean(watchlistStatus);
    const nextStatus: WatchlistStatus | null = currentlySaved ? null : (mediaDetail.kind === 'series' ? 'watching' : 'want_to_watch');
    setWatchlistBusy(true);
    setWatchlistStatus(nextStatus);
    try {
      if (!user) {
        if (currentlySaved) {
          updateGuestState((prev) => removeGuestWatchlistState(prev, mediaDetail.id));
          showToast('已移出片单');
        } else {
          const card: MediaCard = {
            id: mediaDetail.id,
            kind: mediaDetail.kind,
            content_category: mediaDetail.content_category,
            title: mediaDetail.title,
            original_title: mediaDetail.original_title,
            release_year: mediaDetail.release_year,
            overview: mediaDetail.overview,
            poster_url: mediaDetail.poster_url,
            backdrop_url: mediaDetail.backdrop_url,
            douban_rating: mediaDetail.douban_rating,
            imdb_rating: mediaDetail.imdb_rating,
            vote_average: mediaDetail.vote_average,
            runtime_minutes: mediaDetail.runtime_minutes,
            genres: mediaDetail.genres,
            quark_source_count: mediaDetail.source_summary?.quark_count ?? 0,
            standard_source_count: mediaDetail.source_summary?.standard_count ?? 0,
            platforms: mediaDetail.platforms?.map((p) => p.name) ?? [],
            main_season_count: mediaDetail.main_season_count,
            main_episode_count: mediaDetail.main_episode_count,
            watchlist_status: nextStatus,
          };
          updateGuestState((prev) => upsertGuestWatchlistState(prev, card, nextStatus!));
          showToast('已加入片单');
        }
      } else {
        if (currentlySaved) {
          await api.removeWatchlist(mediaDetail.id);
          showToast('已移出片单');
        } else {
          await api.upsertWatchlist(mediaDetail.id, nextStatus!);
          showToast('已加入片单');
        }
      }
    } catch {
      setWatchlistStatus(currentlySaved ? (watchlistStatus ?? 'want_to_watch') : null);
      showToast('片单更新失败');
    } finally {
      setWatchlistBusy(false);
    }
  }, [mediaDetail, watchlistBusy, watchlistStatus, user, showToast]);

  // Reset pagination locator whenever the playing episode changes so we jump straight to its 50-ep page
  useEffect(() => {
    setSelectedSeasonNum(null);
    setEpPage(undefined);
    setEpSearchInput('');
    setEpSearchDebounced('');
  }, [mediaId, itemId]);

  useEffect(() => {
    const trimmed = epSearchInput.trim();
    if (!trimmed) {
      setEpSearchDebounced('');
      return;
    }
    const timer = window.setTimeout(() => {
      setEpSearchDebounced(trimmed);
      setEpPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [epSearchInput]);

  useEffect(() => {
    if (!mediaId) return;
    let cancelled = false;
    setItemsPageFetching(true);
    const shouldLocate = selectedSeasonNum === null && epPage === undefined && !epSearchDebounced;
    api
      .getMediaItems(mediaId, {
        season: selectedSeasonNum ?? undefined,
        page: epPage,
        page_size: DEFAULT_EPISODE_PAGE_SIZE,
        order: epOrder,
        q: epSearchDebounced || undefined,
        locate_item_id: shouldLocate ? itemId : undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setMediaItems(res);
        if (res.pagination) {
          if (selectedSeasonNum === null) {
            setSelectedSeasonNum(res.pagination.season_number);
          }
          if (epPage === undefined) {
            setEpPage(res.pagination.page);
          }
          if (shouldLocate && res.pagination.located_item) {
            setServerAdjacent({
              current: res.pagination.located_item,
              prev: res.pagination.prev_item ?? null,
              next: res.pagination.next_item ?? null,
              seasonNumber: res.pagination.located_item.season_number,
            });
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setItemsPageFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId, itemId, selectedSeasonNum, epPage, epOrder, epSearchDebounced]);

  const localAdjacent = useMemo(
    () => findAdjacentEpisodes(mediaItems?.seasons ?? [], mediaItems?.specials ?? [], itemId),
    [mediaItems, itemId],
  );
  const adjacent = useMemo(() => {
    if (serverAdjacent.current?.id === itemId) {
      return {
        current: serverAdjacent.current,
        prev: serverAdjacent.prev ?? localAdjacent.prev,
        next: serverAdjacent.next ?? localAdjacent.next,
        seasonNumber: serverAdjacent.seasonNumber ?? localAdjacent.seasonNumber,
      };
    }
    return localAdjacent;
  }, [serverAdjacent, localAdjacent, itemId]);

  const effectiveNextItemId = adjacent.next?.id ?? nextItemId;
  const totalSeriesEpisodes = useMemo(
    () =>
      (mediaItems?.seasons.reduce((acc, s) => acc + (s.episode_count || s.items.length), 0) ?? 0) +
      (mediaItems?.pagination?.specials_count ?? mediaItems?.specials.length ?? 0),
    [mediaItems],
  );
  const isEpisodic = (mediaDetail?.kind === 'series' || totalSeriesEpisodes > 1) && totalSeriesEpisodes > 0;

  const toggleAutoNext = useCallback(() => {
    setAutoNext((cur) => {
      const next = !cur;
      try { localStorage.setItem('zf_auto_next', next ? '1' : '0'); } catch { /* ignore */ }
      showToast(next ? '已开启自动连播' : '已关闭自动连播');
      return next;
    });
  }, [showToast]);

  const navigateToEpisode = useCallback(
    (targetItemId: string) => {
      setAutoNextCountdown(null);
      setOpenPopover(null);
      const qs = new URLSearchParams();
      if (mediaId) qs.set('mediaId', mediaId);
      const curSource = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])].find(
        (s) => s.id === activeSourceId,
      );
      const tier = curSource?.source_tier ?? preferTierParam;
      const provider = curSource?.provider_slug ?? preferProviderParam;
      if (tier) qs.set('preferTier', tier);
      if (provider) qs.set('preferProvider', provider);
      const queryStr = qs.toString();
      navigate(`/watch/${targetItemId}${queryStr ? `?${queryStr}` : ''}`);
    },
    [mediaId, sources, activeSourceId, preferTierParam, preferProviderParam, navigate],
  );

  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      if (effectiveNextItemId) navigateToEpisode(effectiveNextItemId);
      else setAutoNextCountdown(null);
      return;
    }
    const t = window.setTimeout(() => setAutoNextCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [autoNextCountdown, effectiveNextItemId, navigateToEpisode]);

  useEffect(() => {
    if (!itemId) return;
    setOnlineSubsLoading(true);
    api.getItemSubtitles(itemId)
      .then((res) => setOnlineSubs(res.subtitles ?? []))
      .catch(() => setOnlineSubs([]))
      .finally(() => setOnlineSubsLoading(false));
  }, [itemId]);

  const sendHeartbeat = useCallback(async (force = false) => {
    if (!itemId) return;
    const p = planRef.current;
    if (!p || p.delivery_mode !== 'direct_stream') return;
    const posMs = Math.max(0, Math.floor(currentPosMsRef.current));
    const durMs = Math.max(1000, Math.floor(durationMsRef.current));
    // P0-3: Enforce 8-second valid watch threshold so failed/0s opens never pollute history
    if (
      !shouldPersistWatchProgress({
        positionSec: posMs / 1000,
        durationSec: durMs / 1000,
        sessionWatchedSec: sessionWatchedSecRef.current,
        hasRenderedFrame: (decodedFramesRef.current ?? 1) > 0,
      })
    ) {
      return;
    }
    if (!force && posMs === lastReportedPosRef.current) return;
    lastReportedPosRef.current = posMs;
    if (!user) {
      if (mediaDetail || mediaId) {
        updateGuestState((prev) =>
          recordGuestProgressState(prev, {
            media_id: mediaDetail?.id || mediaId || '',
            playable_item_id: itemId,
            position_ms: posMs,
            duration_ms: durMs,
            source_id: p.source_id,
            source_tier: p.source_tier,
            media_title: mediaDetail?.title || p.raw_source_name || '正在播放',
            poster_url: mediaDetail?.poster_url ?? null,
            backdrop_url: mediaDetail?.backdrop_url ?? null,
            still_url: adjacent.current?.still_url ?? null,
            kind: mediaDetail?.kind ?? 'movie',
            content_category: mediaDetail?.content_category ?? 'movie',
            season_number: adjacent.current?.season_number ?? 1,
            episode_number: adjacent.current?.episode_number ?? 1,
            item_title: adjacent.current?.title ?? null,
          }),
        );
      }
      return;
    }
    const rev = revisionRef.current++;
    try {
      const res = await api.reportProgress(itemId, {
        position_ms: posMs, duration_ms: durMs, source_id: p.source_id, revision: rev,
        client_request_id: `${p.session_id}-${rev}`,
      });
      if (res.next_item_id) setNextItemId(res.next_item_id);
    } catch { /* non-blocking */ }
  }, [itemId, user, mediaDetail, mediaId, adjacent.current]);

  const resolveStream = useCallback(async (targetSourceId?: string, preserveSec?: number) => {
    if (!itemId) return;
    if (preserveSec !== undefined && preserveSec > 1) pendingSeekSecRef.current = preserveSec;
    setResolving(true);
    setResolveError(null);
    setErrorReason(undefined);
    setErrorMediaCode(undefined);
    setLoadingStage('resolving');
    setHealthState('resolving');
    setActiveVariantId(null);
    setNativeHlsFailed(false);
    streamRefreshCountRef.current = 0;
    const stageTimer = window.setTimeout(() => setLoadingStage('transferring'), 1600);
    try {
      const res = await api.resolvePlayback({ item_id: itemId, source_id: targetSourceId });
      setPlan(res);
      setActiveSourceId(res.source_id);
      const safeVar = pickSafeDefaultVariant(res.quality_variants, res.url);
      setActiveVariantId(safeVar?.id ?? res.quality_variants?.find((v) => v.url === res.url)?.id ?? null);
      setLoadingStage('connecting');
      setHealthState('loading');
      if (res.delivery_mode === 'bind_quark_required' || res.requires_quark_bind) {
        if (user) {
          openQuarkDrawer(() => void resolveStream(targetSourceId, preserveSec));
        }
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '播放解析失败，请切换片源或检查夸克网盘绑定';
      // On iOS/Android mobile web, if a pinned/legacy MKV source has no cloud HLS transcode,
      // seamlessly auto-switch once to an available compatible MP4/HLS source.
      if (isMobileWebDevice() && /mkv/i.test(msg)) {
        const curSrcs = sourcesRef.current;
        const candidates = [
          ...(curSrcs?.quark_sources ?? []),
          ...(curSrcs?.standard_sources ?? []),
        ].filter(
          (s) =>
            s.id !== targetSourceId &&
            !isMkvSource(s) &&
            !autoFallbackTriedRef.current.has(`src:${s.id}`),
        );
        if (candidates.length > 0) {
          if (targetSourceId) autoFallbackTriedRef.current.add(`src:${targetSourceId}`);
          autoFallbackTriedRef.current.add(`src:${candidates[0].id}`);
          showToast('当前片源为 MKV 原盘，已自动切换手机兼容线路');
          window.clearTimeout(stageTimer);
          void resolveStream(candidates[0].id, preserveSec);
          return;
        }
      }
      setHealthState('failed');
      setResolveError(msg);
    } finally {
      window.clearTimeout(stageTimer);
      setResolving(false);
    }
  }, [itemId, user, openQuarkDrawer, showToast]);

  useEffect(() => {
    if (!itemId) return;
    let cancelled = false;
    setNextItemId(null);
    setNextPrefetchedId(null);
    setNextEpDismissed(false);
    setAutoNextCountdown(null);
    setAutoplayMutedFallback(false);
    autoplayMutedRef.current = false;
    hasAutoHiddenInitialControlsRef.current = false;
    isProgrammaticSeekRef.current = false;
    isUserSeekingRef.current = false;
    // Restore audio state for each new episode/movie (mobile always forces 100% unmuted)
    const savedPrefs = loadPlayerPrefs();
    const nextAudio = resolveInitialAudioState(savedPrefs, isMobileWebDevice());
    volumeRef.current = nextAudio.volume;
    mutedRef.current = nextAudio.muted;
    setVolume(nextAudio.volume);
    setMuted(nextAudio.muted);
    if (videoRef.current) {
      videoRef.current.defaultMuted = nextAudio.muted;
      videoRef.current.muted = nextAudio.muted;
      videoRef.current.volume = nextAudio.volume;
    }
    setNativeHlsFailed(false);
    setStreamRetryNonce(0);
    setErrorReason(undefined);
    setErrorMediaCode(undefined);
    userPausedRef.current = false;
    subtitleUserDisabledRef.current = true;
    setActiveSubId(null);
    setActiveCues([]);
    introSkippedForItemRef.current = null;
    autoFallbackTriedRef.current.clear();
    reloadCountRef.current = 0;
    streamRefreshCountRef.current = 0;
    stallSinceMsRef.current = null;
    decodedFramesRef.current = null;
    sessionWatchedSecRef.current = 0;
    lastProgressTickSecRef.current = 0;
    currentPosMsRef.current = 0;
    lastReportedPosRef.current = -1;
    revisionRef.current = 1;
    pendingSeekSecRef.current = null;

    // Instant 0ms playback startup if next episode was already prefetched while watching the previous one
    const prefetched = getPrefetchedEpisode(itemId);
    if (prefetched && (!sourceIdParam || prefetched.plan.source_id === sourceIdParam)) {
      clearPrefetchedEpisode(itemId);
      setSources(prefetched.sources);
      setPlan(prefetched.plan);
      setActiveSourceId(prefetched.plan.source_id);
      const safeVar = pickSafeDefaultVariant(prefetched.plan.quality_variants, prefetched.plan.url);
      setActiveVariantId(safeVar?.id ?? prefetched.plan.quality_variants?.find((v) => v.url === prefetched.plan.url)?.id ?? null);
      setResolving(false);
      setResolveError(null);
      return () => { cancelled = true; };
    }

    if (sourceIdParam) {
      api.getItemSources(itemId).then((res) => { if (!cancelled) setSources(res); }).catch(() => { if (!cancelled) setSources(null); });
      void resolveStream(sourceIdParam);
    } else if (preferTierParam || preferProviderParam) {
      setResolving(true);
      api.getItemSources(itemId)
        .then((res) => {
          if (cancelled) return;
          setSources(res);
          const picked = pickPreferredSourceForEpisode(res.quark_sources, res.standard_sources, {
            preferredSourceId: res.preferred_source_id,
            preferTier: preferTierParam,
            preferProvider: preferProviderParam,
          });
          void resolveStream(picked?.id);
        })
        .catch(() => {
          if (cancelled) return;
          setSources(null);
          void resolveStream(undefined);
        });
    } else if (isGuest) {
      setResolving(true);
      api.getItemSources(itemId)
        .then((res) => {
          if (cancelled) return;
          setSources(res);
          const picked = pickGuestDefaultSource(res.quark_sources, res.standard_sources);
          void resolveStream(picked?.id);
        })
        .catch(() => {
          if (cancelled) return;
          setSources(null);
          void resolveStream(undefined);
        });
    } else {
      api.getItemSources(itemId).then((res) => { if (!cancelled) setSources(res); }).catch(() => { if (!cancelled) setSources(null); });
      void resolveStream(undefined);
    }

    return () => { cancelled = true; };
  }, [itemId, sourceIdParam, preferTierParam, preferProviderParam, isGuest, resolveStream]);

  // Background Next-Episode Prefetcher (inspired by tv.nspojie.com _ppvodPrefetched):
  // Once current episode has played smoothly for 10s, silently pre-resolve the next episode's
  // sources, playback plan, and HLS manifest so clicking "下一集" or auto-next starts instantly.
  useEffect(() => {
    if (!effectiveNextItemId || !playing || nextPrefetchedId === effectiveNextItemId) return;
    if (getPrefetchedEpisode(effectiveNextItemId)) {
      setNextPrefetchedId(effectiveNextItemId);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const nextSources = await api.getItemSources(effectiveNextItemId);
        if (cancelled) return;
        const curSource = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])].find(
          (s) => s.id === activeSourceId,
        );
        const picked = pickPreferredSourceForEpisode(nextSources.quark_sources, nextSources.standard_sources, {
          preferredSourceId: nextSources.preferred_source_id,
          preferTier: curSource?.source_tier ?? preferTierParam,
          preferProvider: curSource?.provider_slug ?? preferProviderParam,
        });
        const nextPlan = await api.resolvePlayback({
          item_id: effectiveNextItemId,
          source_id: picked?.id,
        });
        if (cancelled || nextPlan.delivery_mode !== 'direct_stream' || !nextPlan.url) return;
        setPrefetchedEpisode(effectiveNextItemId, nextSources, nextPlan);
        setNextPrefetchedId(effectiveNextItemId);
        // Pre-warm the next episode's HLS manifest so server cache & TCP pool are hot
        if (nextPlan.protocol === 'hls' || nextPlan.url.toLowerCase().includes('.m3u8')) {
          void fetch(nextPlan.url, { credentials: 'include' }).catch(() => {});
        }
      } catch { /* non-blocking background prefetch */ }
    }, 10_000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [effectiveNextItemId, playing, nextPrefetchedId, sources, activeSourceId, preferTierParam, preferProviderParam]);

  const activeStream = useMemo(() => {
    if (!plan || plan.delivery_mode !== 'direct_stream') return null;
    const variant = activeVariantId ? plan.quality_variants?.find((v) => v.id === activeVariantId) : undefined;
    const url = variant?.url ?? plan.url;
    if (!url) return null;
    const isSameOrigin = url.startsWith('/');
    return {
      url,
      protocol: variant?.protocol ?? plan.protocol ?? (url.toLowerCase().includes('.m3u8') ? 'hls' : 'http_range'),
      qualityLabel: variant?.label ?? plan.selected_quality,
      directCdn: Boolean(variant?.direct_cdn),
      isSameOrigin,
    };
  }, [plan, activeVariantId]);

  useEffect(() => {
    const video = videoRef.current as WebkitVideoElement | null;
    if (!video || !plan || !activeStream) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setHlsLevels([]); setHlsCurrentLevel(-1); setHlsAudioTracks([]); setHlsAudioTrackIdx(0); setHlsSubTracks([]); setVideoDims(null);
    setLoadingStage('connecting');
    setHealthState('loading');

    const guestSavedMs = !user && itemId ? (loadGuestState().progress[itemId]?.position_ms ?? 0) : 0;
    const effectiveResumeMs = plan.resume_position_ms > 0 ? plan.resume_position_ms : guestSavedMs;
    const targetResumeSec = pendingSeekSecRef.current ?? (effectiveResumeMs > 0 ? effectiveResumeMs / 1000 : 0);
    pendingSeekSecRef.current = null;
    const isHls = activeStream.protocol === 'hls' || activeStream.url.toLowerCase().includes('.m3u8');
    const isQuark = plan.source_tier === 'quark_premium';
    const isHighBitrate = isHighBitrateLabel(activeStream.qualityLabel || plan.selected_quality);

    decodedFramesRef.current = 0;
    playbackStartSecRef.current = targetResumeSec > 0 ? targetResumeSec : 0;
    stallSinceMsRef.current = Date.now();
    let recoveredThisMount = false;
    let firstFrameSeen = false;
    let rvfcId: number | null = null;
    let lastWatchdogTime = -1;

    const syncNativeAudioTracks = () => {
      if (hlsRef.current) return;
      const tracks = readNativeAudioTracks(video);
      if (tracks.length > 1) {
        setHlsAudioTracks(tracks.map((t) => ({ index: t.index, name: t.name, lang: t.lang })));
        const enabledIdx = tracks.find((t) => t.enabled)?.index ?? 0;
        setHlsAudioTrackIdx(enabledIdx);
      }
    };

    const attemptAutoPlay = async () => {
      if (
        !shouldAttemptAutoPlay({
          userPaused: userPausedRef.current,
          isPaused: video.paused,
          isEnded: video.ended,
          isUserSeeking: isUserSeekingRef.current,
        })
      ) {
        return;
      }
      const isMobile = isMobileWebDevice();
      const targetVol = isMobile ? 1 : volumeRef.current;
      const shouldStartMuted = isMobile ? false : (mutedRef.current || autoplayMutedRef.current);
      video.defaultMuted = shouldStartMuted;
      video.volume = targetVol;
      video.muted = shouldStartMuted;
      try {
        await video.play();
        if (!shouldStartMuted) {
          autoplayMutedRef.current = false;
          setAutoplayMutedFallback(false);
        }
      } catch (err) {
        // Desktop-only fallback: if browser autoplay policy blocks unmuted playback,
        // fall back to muted autoplay with a one-tap unmute pill. Mobile NEVER forces mute.
        const name = (err as { name?: string } | null)?.name;
        if (name === 'NotAllowedError' && shouldAllowMutedAutoplayFallback(isMobile) && !video.muted) {
          try {
            mutedRef.current = true;
            autoplayMutedRef.current = true;
            video.defaultMuted = true;
            video.muted = true;
            setMuted(true);
            setAutoplayMutedFallback(true);
            await video.play();
          } catch {
            /* keep controls visible so user can tap Play */
          }
        }
      }
    };

    const applyResumeAndRate = (skipSeek = false) => {
      const isMobile = isMobileWebDevice();
      video.playbackRate = playbackRateRef.current;
      video.volume = isMobile ? 1 : volumeRef.current;
      const nextMuted = isMobile ? false : (mutedRef.current || autoplayMutedRef.current);
      video.defaultMuted = nextMuted;
      video.muted = nextMuted;
      if (!skipSeek && targetResumeSec > 0 && Number.isFinite(video.duration) && targetResumeSec < video.duration - 2) {
        isProgrammaticSeekRef.current = true;
        isUserSeekingRef.current = false;
        video.currentTime = targetResumeSec;
        playbackStartSecRef.current = targetResumeSec;
      }
      void attemptAutoPlay();
    };

    const triggerAutoRecovery = (reason: RecoveryReason, mediaCode?: number): boolean => {
      if (recoveredThisMount) return true;
      const curPos = video.currentTime > 2 ? video.currentTime : targetResumeSec;
      const allSrcs = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])];
      const decision = chooseRecoveryAction({
        reason,
        currentVariantId: activeVariantId,
        variants: plan.quality_variants ?? [],
        activeSourceId: plan.source_id,
        sources: allSrcs,
        triedKeys: autoFallbackTriedRef.current,
        reloadCount: reloadCountRef.current,
        maxReloads: MAX_EPISODE_RELOADS,
        streamRefreshedCount: streamRefreshCountRef.current,
      });

      if (decision.action === 'refresh_stream') {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        streamRefreshCountRef.current += 1;
        if (curPos > 1) pendingSeekSecRef.current = curPos;
        setHealthState('recovering');
        showToast(decision.message);
        setStreamRetryNonce((n) => n + 1);
        return true;
      }
      if (decision.action === 'switch_variant') {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        if (activeVariantId) autoFallbackTriedRef.current.add(`var:${activeVariantId}`);
        autoFallbackTriedRef.current.add(`var:${decision.variant.id}`);
        if (curPos > 1) pendingSeekSecRef.current = curPos;
        setHealthState('recovering');
        setActiveVariantId(decision.variant.id);
        showToast(decision.message);
        return true;
      }
      if (decision.action === 'switch_source') {
        recoveredThisMount = true;
        reloadCountRef.current += 1;
        // Clear per-source `var:*` keys when moving to a fresh source so its own variants aren't masked
        for (const k of Array.from(autoFallbackTriedRef.current)) {
          if (k.startsWith('var:')) autoFallbackTriedRef.current.delete(k);
        }
        autoFallbackTriedRef.current.add(`src:${plan.source_id}`);
        autoFallbackTriedRef.current.add(`src:${decision.source.id}`);
        setHealthState('recovering');
        showToast(decision.message);
        void resolveStream(decision.source.id, curPos);
        return true;
      }

      recoveredThisMount = true;
      setHealthState('failed');
      setErrorReason(reason);
      setErrorMediaCode(mediaCode);
      setResolveError(decision.message);
      return false;
    };

    // Frame callback watchdog (detects real rendered frames vs HEVC/DV audio-only black screen)
    const onVideoFrame = () => {
      firstFrameSeen = true;
      decodedFramesRef.current = (decodedFramesRef.current ?? 0) + 1;
      stallSinceMsRef.current = null;
      setHealthState('playing');
      setBuffering(false);
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      rvfcId = video.requestVideoFrameCallback(onVideoFrame);
    }

    // Staged loading messages while waiting for first frame
    const bufferingStageTimer = window.setTimeout(() => {
      if (!firstFrameSeen) setLoadingStage('buffering');
    }, 2200);
    const slowStageTimer = window.setTimeout(() => {
      if (!firstFrameSeen) setLoadingStage('slow_buffering');
    }, 8000);
    const mountStartedAtMs = Date.now();

    // 1-second Playback Health Watchdog: 6s direct-CDN auto-downgrade + black-screen + stall failover
    const watchdogInterval = window.setInterval(() => {
      if (recoveredThisMount) return;
      const qualityFrames = readDecodedVideoFrames(video);
      if (qualityFrames !== null && qualityFrames > (decodedFramesRef.current ?? 0)) {
        decodedFramesRef.current = qualityFrames;
        if (qualityFrames > 0) firstFrameSeen = true;
      }
      if (!firstFrameSeen && video.readyState >= 2 && video.videoWidth > 0 && !video.paused) {
        firstFrameSeen = true;
      }

      // 0) Direct-CDN first-frame protection: if a raw/CDN stream produces no video frame within 6s,
      //    immediately fall back to a browser-safe HLS stream instead of spinning indefinitely.
      if (activeStream.directCdn && !firstFrameSeen) {
        const hlsFallback = findHlsDowngradeVariant(
          activeVariantId,
          plan.quality_variants,
          autoFallbackTriedRef.current,
        );
        if (
          shouldAutoDowngradeDirectCdn({
            isDirectCdn: activeStream.directCdn,
            firstFrameSeen,
            elapsedMs: Date.now() - mountStartedAtMs,
            hasHlsFallback: Boolean(hlsFallback),
          }) &&
          hlsFallback
        ) {
          recoveredThisMount = true;
          if (activeVariantId) autoFallbackTriedRef.current.add(`var:${activeVariantId}`);
          const curPos = video.currentTime > 2 ? video.currentTime : targetResumeSec;
          if (curPos > 1) pendingSeekSecRef.current = curPos;
          setHealthState('recovering');
          setActiveVariantId(hlsFallback.id);
          showToast(`CDN 直连 6 秒未出画，已自动切换至 ${hlsFallback.label} (HLS)`);
          return;
        }
      }

      // Track whether timeline genuinely moved since last tick
      if (!video.paused && !video.ended && Math.abs(video.currentTime - lastWatchdogTime) > 0.15) {
        lastWatchdogTime = video.currentTime;
        stallSinceMsRef.current = null;
        if (firstFrameSeen || (decodedFramesRef.current ?? 0) > 0) {
          setHealthState('playing');
        }
      } else if (!video.paused && !video.ended && !isUserSeekingRef.current) {
        if (stallSinceMsRef.current === null) {
          stallSinceMsRef.current = Date.now();
        }
      }

      // 1) Black-screen check (audio playing / timeline advancing >= 3.5s, 0 video frames)
      if (
        !firstFrameSeen &&
        evaluateBlackScreen({
          playbackStartedAtSec: playbackStartSecRef.current,
          currentSec: video.currentTime,
          decodedFrames: decodedFramesRef.current,
          videoWidth: video.videoWidth,
          isPaused: video.paused,
        })
      ) {
        setHealthState('black_screen');
        triggerAutoRecovery('black_screen');
        return;
      }

      // 2) Stall / starvation watchdog (15s timeout -> auto-recover)
      if (stallSinceMsRef.current !== null && !video.paused && !video.ended) {
        const stallMs = Date.now() - stallSinceMsRef.current;
        const ahead = getBufferAheadSec(video);
        const verdict = evaluateStallRecovery({
          stallDurationMs: stallMs,
          isPaused: video.paused,
          isUserSeeking: isUserSeekingRef.current,
          bufferAheadSec: ahead,
          reloadCount: reloadCountRef.current,
          maxReloads: MAX_EPISODE_RELOADS,
          isMobile: isMobileWebDevice(),
        });
        if (verdict === 'draining') {
          setHealthState('draining');
        } else if (verdict === 'recover' || verdict === 'exhausted') {
          triggerAutoRecovery('stall');
        }
      }
    }, 1000);

    const preferNative = shouldPreferNativeHls(isHls, isQuark, nativeHlsFailed, video, activeStream.directCdn);
    let nativeCleanup: (() => void) | null = null;

    if (isHls && Hls.isSupported() && !preferNative) {
      const hlsCfg = buildAdaptiveHlsConfig({
        isMobile: isTouchDevice(),
        isHighBitrate,
        isQuark,
        startPositionSec: targetResumeSec,
      });
      const hls = new Hls(hlsCfg);
      hlsRef.current = hls;
      hls.loadSource(activeStream.url);
      hls.attachMedia(video);

      const syncAudio = () => {
        if (hls.audioTracks.length > 1) {
          setHlsAudioTracks(mapTracks(hls.audioTracks, '音轨'));
          setHlsAudioTrackIdx(hls.audioTrack);
        }
      };
      const syncSubs = () => {
        setHlsSubTracks(mapTracks(hls.subtitleTracks, '内封字幕'));
        if (!activeSubIdRef.current) {
          hls.subtitleDisplay = false;
          hls.subtitleTrack = -1;
        }
      };

      let fatalRetries = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        setHlsLevels((data.levels ?? []).map((lvl, idx) => {
          const h = lvl.height || 0;
          const kbps = lvl.bitrate ? Math.round(lvl.bitrate / 1000) : 0;
          const res = h >= 2160 ? '4K (2160p)' : h >= 1440 ? '2K (1440p)' : h >= 1080 ? '1080p 超清' : h >= 720 ? '720p 高清' : h > 0 ? `${h}p` : `画质 #${idx + 1}`;
          return { index: idx, height: h, width: lvl.width || 0, bitrate: lvl.bitrate || 0, label: kbps > 0 ? `${res} · ${(kbps / 1000).toFixed(1)} Mbps` : res };
        }));
        setHlsCurrentLevel(-1);
        syncAudio();
        if (!activeSubIdRef.current) {
          hls.subtitleDisplay = false;
          hls.subtitleTrack = -1;
        }
        if (hls.subtitleTracks.length > 0) syncSubs();
        // When hls.js already started directly at `startPosition`, skip duplicate seek on manifest parse
        applyResumeAndRate(targetResumeSec > 1);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncAudio);
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncSubs);
      let firstFragAutoPlayed = false;
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (!firstFragAutoPlayed) {
          firstFragAutoPlayed = true;
          void attemptAutoPlay();
        }
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) {
          // Non-fatal fragment hiccup while buffer remains -> gracefully drain without interrupting
          if (getBufferAheadSec(video) > 0.25) setHealthState('draining');
          return;
        }
        fatalRetries += 1;
        if (fatalRetries <= 2 && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (fatalRetries <= 2 && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          triggerAutoRecovery('fatal_error', data.type === Hls.ErrorTypes.MEDIA_ERROR ? 3 : 2);
        }
      });
    } else {
      // Safari / iOS Native HLS & Direct HTTP Range:
      // Seek to the resume position immediately on `loadedmetadata` when duration is known so
      // Safari fetches the target segment directly instead of buffering 0s first and discarding it.
      let resumeApplied = false;
      const disableNativeTextTracksIfOff = () => {
        if (activeSubIdRef.current || !video.textTracks) return;
        for (let i = 0; i < video.textTracks.length; i += 1) {
          const tr = video.textTracks[i];
          if (tr && tr.mode !== 'disabled') tr.mode = 'disabled';
        }
      };
      const onMetadata = () => {
        disableNativeTextTracksIfOff();
        syncNativeAudioTracks();
        video.playbackRate = playbackRateRef.current;
        const canSeekNow =
          targetResumeSec <= 1 ||
          (Number.isFinite(video.duration) && targetResumeSec < video.duration - 2);
        if (canSeekNow) {
          resumeApplied = true;
          applyResumeAndRate(false);
        } else {
          void attemptAutoPlay();
        }
      };
      const onCanPlayResume = () => {
        disableNativeTextTracksIfOff();
        syncNativeAudioTracks();
        if (!resumeApplied && targetResumeSec > 1) {
          resumeApplied = true;
          applyResumeAndRate(false);
        } else {
          void attemptAutoPlay();
        }
      };
      const onNativeErr = () => {
        if (preferNative && Hls.isSupported()) {
          setNativeHlsFailed(true);
          return;
        }
        triggerAutoRecovery('fatal_error', video.error?.code);
      };
      video.src = activeStream.url;
      video.load();
      video.addEventListener('loadedmetadata', onMetadata, { once: true });
      video.addEventListener('canplay', onCanPlayResume, { once: true });
      video.addEventListener('error', onNativeErr, { once: true });
      video.textTracks?.addEventListener?.('addtrack', disableNativeTextTracksIfOff);
      nativeCleanup = () => {
        video.removeEventListener('loadedmetadata', onMetadata);
        video.removeEventListener('canplay', onCanPlayResume);
        video.removeEventListener('error', onNativeErr);
        video.textTracks?.removeEventListener?.('addtrack', disableNativeTextTracksIfOff);
      };
    }

    // Bounded startup autoplay kicks: catch any missed canplay/seeked race on iOS/Android/Chrome
    const autoKick1 = window.setTimeout(() => {
      if (video.paused && !userPausedRef.current && video.readyState >= 2) {
        void attemptAutoPlay();
      }
    }, 350);
    const autoKick2 = window.setTimeout(() => {
      if (video.paused && !userPausedRef.current && video.readyState >= 2) {
        void attemptAutoPlay();
      }
    }, 1100);

    return () => {
      window.clearTimeout(autoKick1);
      window.clearTimeout(autoKick2);
      window.clearInterval(watchdogInterval);
      window.clearTimeout(bufferingStageTimer);
      window.clearTimeout(slowStageTimer);
      if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
        try { video.cancelVideoFrameCallback(rvfcId); } catch { /* ignore */ }
      }
      nativeCleanup?.();
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [plan, activeStream, activeVariantId, nativeHlsFailed, streamRetryNonce, sources, resolveStream, showToast]);

  const managedSubtitles: ManagedSubtitleTrack[] = useMemo(() => [
    ...localSubs,
    ...(plan?.subtitles ?? []).map((s, i) => ({ id: `quark-${i}-${s.url}`, label: s.label, language: s.language, origin: 'quark' as const, url: s.url })),
    ...hlsSubTracks.map((h) => ({ id: `hls-${h.index}`, label: `内封 · ${h.name}`, language: h.lang || 'und', origin: 'hls' as const, hlsTrackIndex: h.index })),
    ...onlineSubs.map((s, i) => ({ id: `online-${i}-${s.url}`, label: s.label, language: s.language, origin: 'online' as const, url: s.url })),
  ], [localSubs, plan?.subtitles, hlsSubTracks, onlineSubs]);

  const selectSubtitleTrack = useCallback(async (trackId: string | null) => {
    setActiveSubId(trackId);
    const hls = hlsRef.current;
    if (!trackId) {
      subtitleUserDisabledRef.current = true;
      setActiveCues([]);
      if (hls) hls.subtitleTrack = -1;
      showToast('字幕已关闭');
      return;
    }
    subtitleUserDisabledRef.current = false;
    const track = managedSubtitles.find((t) => t.id === trackId);
    if (!track) return;
    if (track.origin === 'hls' && track.hlsTrackIndex !== undefined) {
      setActiveCues([]);
      if (hls) { hls.subtitleDisplay = true; hls.subtitleTrack = track.hlsTrackIndex; }
      showToast(`字幕：${track.label}`);
      return;
    }
    if (hls) hls.subtitleTrack = -1;
    if (track.cues) { setActiveCues(track.cues); showToast(`字幕：${track.label}`); return; }
    if (!track.url) return;
    const cached = subCueCacheRef.current.get(track.url);
    if (cached) { setActiveCues(cached); showToast(`字幕：${track.label}`); return; }
    setSubLoading(true);
    try {
      const resp = await fetch(track.url, { credentials: 'include' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const cues = parseSubtitleText(await resp.text());
      subCueCacheRef.current.set(track.url, cues);
      setActiveCues(cues);
      showToast(`已加载字幕（${cues.length} 条）`);
    } catch {
      setActiveCues([]);
      showToast('字幕加载失败，请尝试其他字幕轨或上传本地字幕');
    } finally {
      setSubLoading(false);
    }
  }, [managedSubtitles, showToast]);

  useEffect(() => {
    const quarkSub = managedSubtitles.find((t) => t.origin === 'quark');
    if (
      shouldAutoEnableSubtitle({
        userDisabled: subtitleUserDisabledRef.current,
        activeSubId,
        hasQuarkSub: Boolean(quarkSub),
      }) &&
      quarkSub
    ) {
      void selectSubtitleTrack(quarkSub.id);
    }
  }, [managedSubtitles, activeSubId, selectSubtitleTrack]);

  const handleLocalSubtitleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const cues = parseSubtitleText(await readLocalSubtitleFile(file));
      if (cues.length === 0) { showToast('未能解析出有效字幕条目，请确认文件为 SRT / VTT / ASS 格式'); return; }
      const id = `local-${Date.now()}-${file.name}`;
      setLocalSubs((prev) => [{ id, label: `本地 · ${file.name}`, language: 'zh', origin: 'local', cues }, ...prev]);
      setActiveSubId(id);
      setActiveCues(cues);
      if (hlsRef.current) hlsRef.current.subtitleTrack = -1;
      showToast(`已加载本地字幕：${file.name}（${cues.length} 条）`);
    } catch { showToast('读取本地字幕文件失败'); }
  };

  const activeSubtitleLines = useMemo(
    () => findActiveSubtitleTexts(activeCues, currentTimeSec, subOffsetSec),
    [activeCues, currentTimeSec, subOffsetSec],
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      if (v && !v.paused && !v.ended) void sendHeartbeat(false);
    }, 20000);
    const flush = () => void sendHeartbeat(true);
    window.addEventListener('pagehide', flush);
    return () => { window.clearInterval(timer); window.removeEventListener('pagehide', flush); flush(); };
  }, [sendHeartbeat]);

  useEffect(() => {
    const syncFs = () => {
      const active = Boolean(getFullscreenElement());
      setIsFullscreen(active);
      if (!active) unlockOrientation();
    };
    const v = videoRef.current as WebkitVideoElement | null;
    const onWebkitBegin = () => setIsFullscreen(true);
    const onWebkitEnd = () => { setIsFullscreen(false); unlockOrientation(); };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    v?.addEventListener('webkitbeginfullscreen', onWebkitBegin);
    v?.addEventListener('webkitendfullscreen', onWebkitEnd);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
      v?.removeEventListener('webkitbeginfullscreen', onWebkitBegin);
      v?.removeEventListener('webkitendfullscreen', onWebkitEnd);
    };
  }, [activeStream]);

  // Safe exitFullscreen on unmount so leaving a fullscreen player never freezes clicks on destination page
  useEffect(() => {
    return () => {
      const doc = document as WebkitDocument;
      if (getFullscreenElement()) {
        try {
          if (doc.exitFullscreen) void doc.exitFullscreen();
          else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen();
        } catch { /* ignore */ }
      }
      unlockOrientation();
    };
  }, []);

  useEffect(() => {
    if (!webFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prevOverflow; };
  }, [webFullscreen]);

  const caps = useMemo(() => detectPlayerCapabilities(videoRef.current), [activeStream]);

  useEffect(() => {
    setSideRailTab(isEpisodic ? 'episodes' : 'sources');
  }, [isEpisodic]);

  const toggleSideRail = useCallback(() => {
    setSideRailOpen((cur) => {
      const next = !cur;
      try { localStorage.setItem('zf_side_rail', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const setControlsShown = useCallback((next: boolean) => {
    controlsVisibleRef.current = next;
    setControlsVisible(next);
  }, []);

  const revealControls = useCallback((interactiveHold = false) => {
    setControlsShown(true);
    clearHideTimer();
    if (!shouldAutoHideControls(lastInputModeRef.current)) {
      // Touch mode: controls stay persistently visible until the user taps the video surface again
      return;
    }
    const delayMs = getControlsHideDelayMs(false, interactiveHold);
    hideTimerRef.current = window.setTimeout(() => {
      if (playingRef.current && !openPopoverRef.current && shouldAutoHideControls(lastInputModeRef.current)) {
        setControlsShown(false);
      }
    }, delayMs);
  }, [clearHideTimer, setControlsShown]);

  const ensurePlayingIfBuffered = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (
      !shouldAttemptAutoPlay({
        userPaused: userPausedRef.current,
        isPaused: v.paused,
        isEnded: v.ended,
        isUserSeeking: isUserSeekingRef.current,
      })
    ) {
      return;
    }
    v.volume = volumeRef.current;
    v.muted = mutedRef.current || autoplayMutedRef.current;
    v.play().catch((err) => {
      const name = (err as { name?: string } | null)?.name;
      if ((name === 'NotAllowedError' || name === 'NotSupportedError') && !v.muted) {
        mutedRef.current = true;
        autoplayMutedRef.current = true;
        v.defaultMuted = true;
        v.muted = true;
        setMuted(true);
        setAutoplayMutedFallback(true);
        v.play().catch(() => {});
      }
    });
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      userPausedRef.current = false;
      v.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      v.pause();
    }
  }, []);

  const seekBy = useCallback((deltaSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    const dur = Number.isFinite(v.duration) ? v.duration : durationSec;
    const next = Math.max(0, Math.min(dur || 99999, v.currentTime + deltaSec));
    v.currentTime = next;
    setCurrentTimeSec(next);
    currentPosMsRef.current = next * 1000;
    playbackStartSecRef.current = next;
    stallSinceMsRef.current = null;
    showToast(`${deltaSec > 0 ? '快进' : '快退'} ${Math.abs(deltaSec)} 秒`);
  }, [durationSec, showToast]);

  // System MediaSession API (lock-screen artwork, headphone buttons, keyboard media keys)
  useEffect(() => {
    if (!caps.canMediaSession || !mediaDetail) return;
    try {
      const epStr = adjacent.current
        ? formatEpisodeTag(mediaDetail.kind, adjacent.current.season_number, adjacent.current.episode_number)
        : '';
      const artSrc = optimizeImageUrl(mediaDetail.poster_url || mediaDetail.backdrop_url, 512) || mediaDetail.poster_url;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: mediaDetail.title,
        artist: epStr ? `${epStr}${adjacent.current?.title ? ` · ${adjacent.current.title}` : ''}` : 'ZhenFlow 帧流影院',
        album: 'ZhenFlow',
        artwork: artSrc ? [{ src: artSrc, sizes: '512x512', type: 'image/webp' }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () => {
        userPausedRef.current = false;
        videoRef.current?.play().catch(() => {});
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        userPausedRef.current = true;
        videoRef.current?.pause();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
      navigator.mediaSession.setActionHandler(
        'previoustrack',
        adjacent.prev ? () => navigateToEpisode(adjacent.prev!.id) : null,
      );
      navigator.mediaSession.setActionHandler(
        'nexttrack',
        effectiveNextItemId ? () => navigateToEpisode(effectiveNextItemId) : null,
      );
    } catch { /* ignore unsupported MediaSession actions */ }
    return () => {
      try {
        navigator.mediaSession.setActionHandler('play', null);
        navigator.mediaSession.setActionHandler('pause', null);
        navigator.mediaSession.setActionHandler('seekbackward', null);
        navigator.mediaSession.setActionHandler('seekforward', null);
        navigator.mediaSession.setActionHandler('previoustrack', null);
        navigator.mediaSession.setActionHandler('nexttrack', null);
      } catch { /* ignore */ }
    };
  }, [caps.canMediaSession, mediaDetail, adjacent.current, adjacent.prev, effectiveNextItemId, seekBy, navigateToEpisode]);

  useEffect(() => {
    if (!caps.canMediaSession) return;
    try {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      if (durationSec > 0 && Number.isFinite(durationSec) && typeof navigator.mediaSession.setPositionState === 'function') {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate,
          position: Math.min(durationSec, Math.max(0, currentTimeSec)),
        });
      }
    } catch { /* ignore */ }
  }, [caps.canMediaSession, playing, durationSec, playbackRate, Math.floor(currentTimeSec / 5)]);

  // Screen Wake Lock (prevents mobile screen dim/sleep while playing in HTTPS secure context)
  useEffect(() => {
    if (!caps.canWakeLock) return;
    let cancelled = false;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } };

    const acquire = async () => {
      if (!playing || document.visibilityState !== 'visible' || cancelled) return;
      try {
        if (!wakeLockRef.current || wakeLockRef.current.released) {
          wakeLockRef.current = (await nav.wakeLock?.request('screen')) ?? null;
        }
      } catch { /* ignore */ }
    };
    const release = () => {
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        void wakeLockRef.current.release().catch(() => {});
      }
      wakeLockRef.current = null;
    };

    if (playing) void acquire();
    else release();

    const onVis = () => {
      if (document.visibilityState === 'visible' && playing) void acquire();
      else release();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      release();
    };
  }, [caps.canWakeLock, playing]);

  // Mobile Touch Gesture Handlers (double-tap ±10s, long-press 2.0x speed, horizontal swipe seek)
  const triggerDoubleTapCue = useCallback((side: 'left' | 'right', sec: number) => {
    setDoubleTapFeedback({ side, sec, nonce: Date.now() });
    if (doubleTapTimerRef.current) window.clearTimeout(doubleTapTimerRef.current);
    doubleTapTimerRef.current = window.setTimeout(() => setDoubleTapFeedback(null), 650);
  }, []);

  const handleVideoTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    lastInputModeRef.current = 'touch';
    lastTouchAtMsRef.current = Date.now();
    clearHideTimer();
    const touch = e.touches[0];
    const v = videoRef.current;
    if (!v) return;
    if (touchGestureRef.current?.longPressTimer) {
      window.clearTimeout(touchGestureRef.current.longPressTimer);
    }
    const prevRate = playbackRateRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    const ratioX = rect && rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
    const state = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTimeMs: Date.now(),
      startVideoSec: v.currentTime || 0,
      startVolume: volumeRef.current,
      startBrightness: brightnessRef.current,
      side: (ratioX < 0.5 ? 'left' : 'right') as 'left' | 'right',
      mode: 'pending' as 'pending' | 'seek' | 'longpress' | 'vertical' | 'brightness' | 'volume',
      longPressTimer: null as number | null,
      prevRate,
      previewSec: null as number | null,
    };
    state.longPressTimer = window.setTimeout(() => {
      if (touchGestureRef.current === state && state.mode === 'pending' && !v.paused) {
        state.mode = 'longpress';
        v.playbackRate = 2;
        setLongPressSpeedActive(true);
      }
    }, 380);
    touchGestureRef.current = state;
  }, [clearHideTimer]);

  const handleVideoTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const g = touchGestureRef.current;
    if (!g || e.touches.length !== 1) return;
    lastTouchAtMsRef.current = Date.now();
    const touch = e.touches[0];
    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (g.mode === 'pending') {
      if (absX > 12 || absY > 12) {
        if (g.longPressTimer) {
          window.clearTimeout(g.longPressTimer);
          g.longPressTimer = null;
        }
        if (absX > absY * 1.25 && absX >= 18) {
          g.mode = 'seek';
          isUserSeekingRef.current = true;
        } else if (absY > 18) {
          if (isFullscreen || webFullscreen) {
            g.mode = g.side === 'left' ? 'brightness' : 'volume';
          } else {
            g.mode = 'vertical';
          }
        }
      }
    }

    if (g.mode === 'seek') {
      const width = containerRef.current?.clientWidth || window.innerWidth || 360;
      const dur = durationSec > 0 ? durationSec : 3600;
      // Full-width swipe scrubs up to min(180s, 35% of duration) for precise fine control
      const spanSec = Math.min(180, Math.max(45, dur * 0.35));
      const deltaSec = Math.round((dx / width) * spanSec);
      const targetSec = Math.max(0, Math.min(dur, g.startVideoSec + deltaSec));
      g.previewSec = targetSec;
      setGestureSeekPreview({ targetSec, deltaSec: Math.round(targetSec - g.startVideoSec) });
    } else if (g.mode === 'brightness') {
      const height = containerRef.current?.clientHeight || window.innerHeight || 360;
      const delta = (-dy / Math.max(200, height * 0.7)) * 0.9;
      const nextB = Math.max(0.35, Math.min(1.25, Math.round((g.startBrightness + delta) * 100) / 100));
      setVideoBrightness(nextB);
      setGestureVerticalHud({ kind: 'brightness', pct: Math.round(((nextB - 0.35) / 0.9) * 100) });
    } else if (g.mode === 'volume') {
      const height = containerRef.current?.clientHeight || window.innerHeight || 360;
      const delta = -dy / Math.max(200, height * 0.65);
      const nextV = Math.max(0, Math.min(1, Math.round((g.startVolume + delta) * 100) / 100));
      setVolume(nextV);
      setMuted(nextV === 0);
      setAutoplayMutedFallback(false);
      savePlayerPrefs({ volume: nextV, muted: nextV === 0 });
      if (videoRef.current) {
        videoRef.current.volume = nextV;
        videoRef.current.muted = nextV === 0;
      }
      setGestureVerticalHud({ kind: 'volume', pct: Math.round(nextV * 100) });
    }
  }, [durationSec, isFullscreen, webFullscreen]);

  const finishTouchGesture = useCallback((e?: React.TouchEvent<HTMLDivElement>) => {
    const g = touchGestureRef.current;
    touchGestureRef.current = null;
    if (!g) return;
    lastInputModeRef.current = 'touch';
    lastTouchAtMsRef.current = Date.now();
    clearHideTimer();
    if (g.longPressTimer) window.clearTimeout(g.longPressTimer);

    if (g.mode === 'longpress') {
      if (videoRef.current) videoRef.current.playbackRate = g.prevRate;
      setLongPressSpeedActive(false);
      return;
    }

    if (g.mode === 'brightness' || g.mode === 'volume') {
      setGestureVerticalHud(null);
      return;
    }

    if (g.mode === 'seek') {
      isUserSeekingRef.current = false;
      setGestureSeekPreview(null);
      if (g.previewSec !== null && videoRef.current) {
        videoRef.current.currentTime = g.previewSec;
        setCurrentTimeSec(g.previewSec);
        currentPosMsRef.current = g.previewSec * 1000;
        playbackStartSecRef.current = g.previewSec;
        stallSinceMsRef.current = null;
      }
      return;
    }

    if (g.mode === 'vertical' || !e) return;

    // Tap (short press without drag) -> distinguish single-tap (persistent toggle) vs double-tap
    if (openPopoverRef.current) {
      const decision = nextControlsVisibilityOnTouchTap(controlsVisibleRef.current, true);
      if (decision.closePopover) setOpenPopover(null);
      setControlsShown(decision.visible);
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const ratioX = rect && rect.width > 0 ? (g.startX - rect.left) / rect.width : 0.5;
    const side: 'left' | 'center' | 'right' = ratioX < 0.38 ? 'left' : ratioX > 0.62 ? 'right' : 'center';
    const now = Date.now();
    const prev = lastTapRef.current;

    if (now - prev.timeMs <= 280 && prev.side === side) {
      if (prev.timer) window.clearTimeout(prev.timer);
      lastTapRef.current = { timeMs: 0, side: 'center', timer: null };
      if (side === 'left') {
        seekBy(-10);
        triggerDoubleTapCue('left', 10);
      } else if (side === 'right') {
        seekBy(10);
        triggerDoubleTapCue('right', 10);
      } else {
        togglePlay();
      }
    } else {
      if (prev.timer) window.clearTimeout(prev.timer);
      const timer = window.setTimeout(() => {
        clearHideTimer();
        const decision = nextControlsVisibilityOnTouchTap(
          controlsVisibleRef.current,
          Boolean(openPopoverRef.current),
        );
        if (decision.closePopover) setOpenPopover(null);
        setControlsShown(decision.visible);
      }, 240);
      lastTapRef.current = { timeMs: now, side, timer };
    }
  }, [clearHideTimer, seekBy, setControlsShown, togglePlay, triggerDoubleTapCue]);

  const applyPlaybackRate = useCallback((rate: number) => {
    setPlaybackRate(rate);
    playbackRateRef.current = rate;
    savePlayerPrefs({ playbackRate: rate });
    if (videoRef.current) videoRef.current.playbackRate = rate;
    showToast(`倍速：${rate}x`);
  }, [showToast]);

  const applyVolume = useCallback((nextVol: number, toast = true) => {
    const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
    volumeRef.current = clamped;
    mutedRef.current = clamped === 0;
    autoplayMutedRef.current = false;
    setVolume(clamped);
    setMuted(clamped === 0);
    setAutoplayMutedFallback(false);
    savePlayerPrefs({ volume: clamped, muted: clamped === 0 });
    if (videoRef.current) {
      videoRef.current.defaultMuted = clamped === 0;
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
    if (toast) showToast(`音量 ${Math.round(clamped * 100)}%`);
  }, [showToast]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    mutedRef.current = next;
    autoplayMutedRef.current = false;
    setMuted(next);
    setAutoplayMutedFallback(false);
    savePlayerPrefs({ muted: next });
    if (videoRef.current) {
      videoRef.current.defaultMuted = next;
      videoRef.current.muted = next;
    }
    showToast(next ? '已静音' : `音量 ${Math.round(volume * 100)}%`);
  }, [muted, volume, showToast]);

  // If browser autoplay policy forced muted startup, automatically unmute on the user's very first gesture
  useEffect(() => {
    if (!autoplayMutedFallback) return;
    const unmuteOnGesture = () => {
      if (!autoplayMutedRef.current) return;
      const restoreVol = volumeRef.current > 0 ? volumeRef.current : 1;
      applyVolume(restoreVol, false);
    };
    window.addEventListener('pointerdown', unmuteOnGesture, { once: true, capture: true });
    window.addEventListener('keydown', unmuteOnGesture, { once: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', unmuteOnGesture, { capture: true });
      window.removeEventListener('keydown', unmuteOnGesture, { capture: true });
    };
  }, [autoplayMutedFallback, applyVolume]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current as WebkitElement | null;
    const v = videoRef.current as WebkitVideoElement | null;
    const doc = document as WebkitDocument;
    if (!el) return;

    // 1. Exit web fullscreen if active (and not in native fullscreen)
    if (webFullscreen && !getFullscreenElement()) {
      setWebFullscreen(false);
      unlockOrientation();
      return;
    }

    // 2. Exit native fullscreen if active
    if (getFullscreenElement()) {
      try {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      } catch { /* ignore */ }
      unlockOrientation();
      return;
    }

    // 3. Exit iOS native <video> fullscreen if active
    if (v?.webkitDisplayingFullscreen && v.webkitExitFullscreen) {
      try { v.webkitExitFullscreen(); } catch { /* ignore */ }
      return;
    }

    // 4. Enter native container fullscreen (Android Chrome, Desktop, iPadOS)
    const reqFs = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
    if (reqFs) {
      try {
        await reqFs();
        lockLandscapeIfTouch();
        return;
      } catch { /* fall through to mobile fallbacks */ }
    }

    // 5. iOS Safari / WebView fallback:
    //    - If custom web subtitles are active, use full-viewport web fullscreen so subtitles remain visible.
    //    - Otherwise prefer native iOS <video> fullscreen for full-bleed landscape playback.
    if (activeSubId && activeCues.length > 0) {
      setWebFullscreen(true);
      showToast('已进入全屏模式（保留外挂字幕）');
      return;
    }
    if (v?.webkitEnterFullscreen) {
      try {
        v.webkitEnterFullscreen();
        return;
      } catch { /* fall through */ }
    }

    // 6. Universal fallback (WeChat / restricted mobile WebViews)
    setWebFullscreen(true);
  }, [webFullscreen, activeSubId, activeCues.length, showToast]);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch { showToast('当前浏览器不支持画中画'); }
  }, [showToast]);

  const toggleAirPlay = useCallback(() => {
    const v = videoRef.current as WebkitVideoElement | null;
    if (v && typeof v.webkitShowPlaybackTargetPicker === 'function') {
      try {
        v.webkitShowPlaybackTargetPicker();
      } catch {
        showToast('AirPlay 设备选择器不可用');
      }
    }
  }, [showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === ' ' || key === 'k' || key === 'K') { e.preventDefault(); togglePlay(); revealControls(); }
      else if (key === 'ArrowLeft') { e.preventDefault(); seekBy(e.shiftKey ? -30 : -5); revealControls(); }
      else if (key === 'ArrowRight') { e.preventDefault(); seekBy(e.shiftKey ? 30 : 5); revealControls(); }
      else if (key === 'ArrowUp') { e.preventDefault(); applyVolume(volume + 0.1); }
      else if (key === 'ArrowDown') { e.preventDefault(); applyVolume(volume - 0.1); }
      else if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); }
      else if (key === 'f' || key === 'F') { e.preventDefault(); toggleFullscreen(); }
      else if (key === '[') { e.preventDefault(); applyPlaybackRate(PLAYBACK_RATES[Math.max(0, PLAYBACK_RATES.indexOf(playbackRate) - 1)]); }
      else if (key === ']') { e.preventDefault(); applyPlaybackRate(PLAYBACK_RATES[Math.min(PLAYBACK_RATES.length - 1, PLAYBACK_RATES.indexOf(playbackRate) + 1)]); }
      else if (key === '0') { e.preventDefault(); applyPlaybackRate(1); }
      else if (key === 'c' || key === 'C') {
        e.preventDefault();
        if (activeSubId) void selectSubtitleTrack(null);
        else if (managedSubtitles.length > 0) void selectSubtitleTrack(managedSubtitles[0].id);
        else setOpenPopover('subtitle');
      } else if ((key === 'e' || key === 'E') && isEpisodic) {
        e.preventDefault();
        setOpenPopover((cur) => (cur === 'episodes' ? null : 'episodes'));
        revealControls();
      } else if ((key === 'n' || key === 'N') && effectiveNextItemId) {
        e.preventDefault();
        navigateToEpisode(effectiveNextItemId);
      } else if ((key === 'p' || key === 'P') && adjacent.prev) {
        e.preventDefault();
        navigateToEpisode(adjacent.prev.id);
      } else if (key === 'Escape') { setOpenPopover(null); setWebFullscreen(false); setAutoNextCountdown(null); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, seekBy, volume, applyVolume, toggleMute, toggleFullscreen, playbackRate, applyPlaybackRate, activeSubId, managedSubtitles, selectSubtitleTrack, revealControls, isEpisodic, effectiveNextItemId, adjacent.prev, navigateToEpisode]);

  const [reportingSourceId, setReportingSourceId] = useState<string | null>(null);

  const handleReportWrongSource = async (src: MediaSourceDto) => {
    if (!itemId || reportingSourceId) return;
    if (!user) {
      showToast('请先登录账号后再反馈异常片源');
      return;
    }
    setReportingSourceId(src.id);
    try {
      const res = await api.reportSource(src.id, 'wrong_match');
      showToast(res.message || '已屏蔽该异常片源');
      const fresh = await api.getItemSources(itemId, false);
      setSources(fresh);
      const nextList = [...fresh.quark_sources, ...fresh.standard_sources];
      if (src.id === activeSourceId && nextList.length > 0) {
        const nextSrc = nextList.find((s) => s.id === fresh.preferred_source_id) ?? nextList[0];
        handleSwitchSource(nextSrc);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '屏蔽片源失败');
    } finally {
      setReportingSourceId(null);
    }
  };

  const handleSwitchSource = (src: MediaSourceDto) => {
    const keepSec = videoRef.current?.currentTime ?? currentTimeSec;
    setOpenPopover(null);
    setActiveSourceId(src.id);
    const next = new URLSearchParams(searchParams);
    next.set('sourceId', src.id);
    setSearchParams(next, { replace: true });
    showToast(`切换片源并续播 ${formatDurationMs(keepSec * 1000)}`);
    void resolveStream(src.id, keepSec);
  };

  const handleSwitchQuarkVariant = (variant: StreamQualityVariant) => {
    pendingSeekSecRef.current = videoRef.current?.currentTime ?? currentTimeSec;
    setActiveVariantId(variant.id);
    setOpenPopover(null);
    showToast(`切换画质：${variant.label}`);
  };

  const handleSwitchHlsLevel = (levelIdx: number) => {
    if (!hlsRef.current) return;
    hlsRef.current.currentLevel = levelIdx;
    setHlsCurrentLevel(levelIdx);
    setOpenPopover(null);
    showToast(levelIdx === -1 ? '画质：自动适配' : `画质：${hlsLevels.find((l) => l.index === levelIdx)?.label ?? `Level ${levelIdx}`}`);
  };

  const handleSwitchAudioTrack = (trackIdx: number) => {
    if (hlsRef.current) {
      hlsRef.current.audioTrack = trackIdx;
    } else if (!selectNativeAudioTrack(videoRef.current, trackIdx)) {
      return;
    }
    setHlsAudioTrackIdx(trackIdx);
    showToast(`音轨：${hlsAudioTracks.find((a) => a.index === trackIdx)?.name ?? trackIdx}`);
  };

  const allSources = [...(sources?.quark_sources ?? []), ...(sources?.standard_sources ?? [])];

  const currentQualityBadge = useMemo(() => {
    if (activeVariantId && plan?.quality_variants) {
      const v = plan.quality_variants.find((q) => q.id === activeVariantId);
      if (v) return v.label;
    }
    if (hlsLevels.length > 1) {
      if (hlsCurrentLevel === -1) return videoDims ? `自动 ${videoDims.h}p` : '自动画质';
      const lvl = hlsLevels.find((l) => l.index === hlsCurrentLevel);
      if (lvl) return lvl.height ? `${lvl.height}p` : lvl.label;
    }
    if (videoDims && videoDims.h > 0) {
      return videoDims.h >= 2100 ? '4K' : videoDims.h >= 1400 ? '2K' : videoDims.h >= 1000 ? '1080p' : videoDims.h >= 700 ? '720p' : `${videoDims.h}p`;
    }
    return plan?.selected_quality || '画质';
  }, [activeVariantId, plan, hlsLevels, hlsCurrentLevel, videoDims]);

  const videoStyle: React.CSSProperties = useMemo(() => {
    const filter = videoBrightness !== 1 ? `brightness(${videoBrightness})` : undefined;
    if (aspectMode === 'cover' || aspectMode === 'fill' || aspectMode === 'contain') {
      return { objectFit: aspectMode, filter };
    }
    return { objectFit: 'fill', aspectRatio: aspectMode.replace(':', ' / '), maxHeight: '100%', maxWidth: '100%', filter };
  }, [aspectMode, videoBrightness]);

  const watchDocTitle = useMemo(() => {
    if (!mediaDetail) return '正在播放';
    const ep = adjacent.current
      ? formatEpisodeTag(mediaDetail.kind, adjacent.current.season_number, adjacent.current.episode_number)
      : '';
    return ep ? `${mediaDetail.title} · ${ep}` : mediaDetail.title;
  }, [mediaDetail, adjacent.current]);
  useDocumentTitle(watchDocTitle);

  const showNextEpisodePill = shouldShowNextEpisodeOverlay({
    currentSec: currentTimeSec,
    durationSec,
    hasNextEpisode: Boolean(effectiveNextItemId),
    dismissed: nextEpDismissed,
    hasCountdown: autoNextCountdown !== null,
  });

  const displayTimeSec = scrubberDraftSec ?? currentTimeSec;
  const bufferedPct = durationSec > 0 ? Math.min(100, (bufferedEndSec / durationSec) * 100) : 0;
  const playedPct = durationSec > 0 ? Math.min(100, (displayTimeSec / durationSec) * 100) : 0;
  const commitScrubberSeek = (explicitSec?: number) => {
    const target = explicitSec ?? scrubberDraftRef.current;
    scrubberDraftRef.current = null;
    setScrubberDraftSec(null);
    isUserSeekingRef.current = false;
    if (target === null || !Number.isFinite(target)) return;
    const v = videoRef.current;
    if (!v) return;
    const clamped = Math.max(0, Math.min(durationSec || target, target));
    v.currentTime = clamped;
    setCurrentTimeSec(clamped);
    currentPosMsRef.current = clamped * 1000;
    playbackStartSecRef.current = clamped;
    stallSinceMsRef.current = null;
    revealControls(true);
  };
  const togglePop = (p: OpenPopover) => {
    setOpenPopover((cur) => (cur === p ? null : p));
    revealControls(true);
  };
  const anyFullscreen = isFullscreen || webFullscreen;
  const overlayControlsShown = controlsVisible || Boolean(openPopover);
  const shortQualityBadge = formatShortQualityLabel(currentQualityBadge);
  const mobileSheetPos = anyFullscreen
    ? 'absolute bottom-16 right-3 max-h-[74%] max-w-[calc(100%-1.5rem)] rounded-2xl border border-white/15 bg-[#14161D]/95 p-3.5 shadow-2xl backdrop-blur-2xl sm:bottom-20 sm:right-4'
    : 'fixed inset-x-0 bottom-0 z-[110] max-h-[72dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-20 sm:right-4 sm:z-30 sm:max-h-[74%] sm:rounded-2xl sm:border sm:border-white/15 sm:p-3';

  const hasSideRailContent = isEpisodic || allSources.length > 0;
  const showDesktopSideRail = sideRailOpen && !anyFullscreen && hasSideRailContent;
  const activeSourceObj = allSources.find((s) => s.id === activeSourceId) ?? null;
  const stableFallbackSource = (sources?.standard_sources ?? []).find((s) => s.id !== activeSourceId) ?? null;
  const compatVariant = (plan?.quality_variants ?? []).find(
    (v) => v.id !== activeVariantId && (v.protocol === 'hls' || v.url.toLowerCase().includes('.m3u8')),
  ) ?? null;
  const isQuarkActive = plan?.source_tier === 'quark_premium' || activeSourceObj?.source_tier === 'quark_premium';
  const stagedLoading = getStagedLoadingText(loadingStage, Boolean(isQuarkActive));
  const diagnosedError = resolveError
    ? classifyPlaybackError(resolveError, {
        isQuark: Boolean(isQuarkActive),
        mediaErrorCode: errorMediaCode,
        reason: errorReason,
      })
    : null;
  const mediaRating = mediaDetail ? getBestRating(mediaDetail) : null;
  const showEpisodeBadge = Boolean(
    mediaDetail && adjacent.current && (isEpisodic || adjacent.current.kind !== 'feature'),
  );
  const episodeDisplayLabel = showEpisodeBadge && mediaDetail && adjacent.current
    ? `${formatEpisodeTag(mediaDetail.kind, adjacent.current.season_number, adjacent.current.episode_number)}${
        adjacent.current.title && !/^第?\s*\d+\s*集$/.test(adjacent.current.title.trim())
          ? ` · ${adjacent.current.title}`
          : ''
      }`
    : null;
  const displayCredits = (mediaDetail?.credits ?? []).slice(0, 10);
  const handleBackNav = () => (mediaId ? navigate(`/media/${mediaId}`) : navigate(-1));

  return (
    <div className="min-h-[100dvh] w-full bg-[#0A0B0E] pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:mx-auto sm:min-h-0 sm:max-w-[1480px] sm:bg-transparent sm:px-6 sm:py-5 lg:px-8">
      <input ref={subFileInputRef} type="file" accept=".srt,.vtt,.ass,.ssa" onChange={handleLocalSubtitleUpload} className="hidden" />

      {/* Desktop Theatre Header Bar (hidden on mobile for pure edge-to-edge focus) */}
      <div className="mb-4 hidden flex-wrap items-center justify-between gap-2.5 sm:flex">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" onClick={handleBackNav}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-[#F5F5F7] transition hover:bg-white/[0.12]">
            <ArrowLeft className="h-3.5 w-3.5" /> 返回
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {mediaDetail && (
                <span className="truncate text-base font-semibold tracking-[-0.015em] text-[#F5F5F7]">{mediaDetail.title}</span>
              )}
              {episodeDisplayLabel && (
                <span className="tabular-nums rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[11px] font-medium text-[#E5E5EA]">
                  {episodeDisplayLabel}
                </span>
              )}
              {plan && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-[#A1A1AA]">
                  <span className={`h-1.5 w-1.5 rounded-full ${plan.source_tier === 'quark_premium' ? 'bg-emerald-400' : 'bg-white/50'}`} />
                  {plan.source_tier === 'quark_premium' ? '夸克云播' : '高速直连'} · {shortQualityBadge}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isEpisodic && (
            <button
              type="button"
              onClick={toggleAutoNext}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                autoNext
                  ? 'border-white/20 bg-white/[0.12] text-[#F5F5F7]'
                  : 'border-white/10 bg-white/[0.04] text-[#8E8E93] hover:bg-white/[0.08] hover:text-[#F5F5F7]'
              }`}
              title="播放结束自动连播下一集"
            >
              <Repeat className="h-3.5 w-3.5" />
              自动连播 · {autoNext ? '开' : '关'}
            </button>
          )}
          {adjacent.prev && (
            <button
              type="button"
              onClick={() => navigateToEpisode(adjacent.prev!.id)}
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#E5E5EA] transition hover:bg-white/[0.12]"
            >
              <SkipBack className="h-3.5 w-3.5" /> 上一集
            </button>
          )}
          {effectiveNextItemId && (
            <button type="button" onClick={() => navigateToEpisode(effectiveNextItemId)}
              title={nextPrefetchedId === effectiveNextItemId ? '下一集已预热，点击秒开' : '播放下一集'}
              className="inline-flex items-center gap-1 rounded-full bg-[#F5F5F7] px-3.5 py-1.5 text-xs font-semibold text-[#0A0B0E] transition hover:bg-white">
              <SkipForward className="h-3.5 w-3.5" />
              <span>下一集</span>
              {nextPrefetchedId === effectiveNextItemId && (
                <Zap className="h-3 w-3 fill-[#0A0B0E]" />
              )}
            </button>
          )}
          <button type="button" onClick={() => togglePop('source')}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-[#F5F5F7] transition hover:bg-white/[0.12]">
            <Layers className="h-3.5 w-3.5 text-emerald-400" /> 换源 ({allSources.length})
          </button>
          {hasSideRailContent && (
            <button
              type="button"
              onClick={toggleSideRail}
              title={sideRailOpen ? '收起右侧边栏进入宽屏剧场' : '展开右侧选集与片源边栏'}
              className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-[#E5E5EA] transition hover:bg-white/[0.12] hover:text-white xl:inline-flex"
            >
              {sideRailOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
              {sideRailOpen ? '收起边栏' : '展开边栏'}
            </button>
          )}
        </div>
      </div>

      {/* Main Split Cinema Grid (Desktop >= 1280px side-by-side player + collapsible side rail) */}
      <div className={showDesktopSideRail ? 'xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-5' : ''}>
      {/* Mobile Sticky Pure-Black Safe-Area Cap + Edge-to-Edge Cinema Stage */}
      <div className={anyFullscreen ? '' : 'sticky top-0 z-40 bg-black pt-[env(safe-area-inset-top,0px)] sm:static sm:z-auto sm:bg-transparent sm:pt-0'}>
      {/* Main Theatre Player Surface */}
      <div
        ref={containerRef}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') {
            if (Date.now() - lastTouchAtMsRef.current >= TOUCH_MOUSE_GUARD_MS) {
              lastInputModeRef.current = 'mouse';
            }
          } else {
            lastInputModeRef.current = 'touch';
            lastTouchAtMsRef.current = Date.now();
            clearHideTimer();
          }
        }}
        onPointerMove={(e) => {
          if (!shouldRevealControlsOnPointerMove(e.pointerType, Date.now(), lastTouchAtMsRef.current)) return;
          lastInputModeRef.current = 'mouse';
          revealControls(false);
        }}
        className={`zf-player-shell ${
          webFullscreen
            ? 'zf-web-fullscreen'
            : isFullscreen
              ? 'relative flex h-[100dvh] w-screen items-center justify-center bg-black'
              : 'relative aspect-video w-full overflow-hidden bg-black sm:rounded-2xl sm:border sm:border-white/10 sm:shadow-2xl'
        }`}
      >
        {resolving ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-6 text-center text-slate-300">
            <Loader2 className="h-10 w-10 animate-spin text-[#6E8EFB]" />
            <p className="text-sm font-bold text-white">{stagedLoading.title}</p>
            <p className="max-w-md text-xs text-slate-400">{stagedLoading.hint}</p>
          </div>
        ) : resolveError && diagnosedError ? (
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
                onClick={() => {
                  reloadCountRef.current = 0;
                  autoFallbackTriedRef.current.clear();
                  void resolveStream(activeSourceId, currentTimeSec > 2 ? currentTimeSec : undefined);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-[#08090C] hover:bg-slate-200"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重试当前集
              </button>
              {compatVariant && (
                <button
                  type="button"
                  onClick={() => {
                    setResolveError(null);
                    handleSwitchQuarkVariant(compatVariant);
                  }}
                  className="rounded-xl border border-[#6E8EFB]/50 bg-[#6E8EFB]/20 px-4 py-2 text-xs font-bold text-indigo-100 hover:bg-[#6E8EFB]/30"
                >
                  切兼容画质（{compatVariant.label}）
                </button>
              )}
              {stableFallbackSource && (
                <button
                  type="button"
                  onClick={() => handleSwitchSource(stableFallbackSource)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25"
                >
                  <Globe className="h-3.5 w-3.5" />
                  一键切稳定线路
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpenPopover('source')}
                className="rounded-xl border border-white/20 bg-white/10 px-4 py-2 text-xs font-bold text-white hover:bg-white/15"
              >
                切换其他片源
              </button>
              {activeSourceObj && (
                <button
                  type="button"
                  disabled={reportingSourceId === activeSourceObj.id}
                  onClick={() => void handleReportWrongSource(activeSourceObj)}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                >
                  <Flag className="h-3.5 w-3.5" />
                  报错屏蔽此源
                </button>
              )}
              {(diagnosedError.suggestedAction === 'bind_quark' || isQuarkActive) && (
                user ? (
                  <button
                    type="button"
                    onClick={() => openQuarkDrawer(() => void resolveStream(activeSourceId))}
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
        ) : plan?.delivery_mode === 'bind_quark_required' || plan?.requires_quark_bind ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
            <Cloud className="h-12 w-12 text-emerald-400" />
            <div>
              <h2 className="text-lg font-bold text-white">
                {user ? '请先绑定您的夸克网盘账号' : '夸克原画通道需登录账号后绑定'}
              </h2>
              <p className="mt-1 max-w-md text-xs text-slate-400">
                {user
                  ? '绑定后，播放夸克片源时会自动将影片转存到您本人夸克网盘的 /ZhenFlow_Cache 目录，并使用您的网盘直连播放。'
                  : '游客可直接播放免费高速直连线路；登录或注册账号并绑定个人夸克网盘后，可解锁 4K 原画直连且自动同步游客记录。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {user ? (
                <button type="button" onClick={() => openQuarkDrawer(() => void resolveStream(activeSourceId))}
                  className="rounded-xl bg-emerald-400 px-6 py-2.5 text-xs font-extrabold text-[#08090C] hover:bg-emerald-300">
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
              {sources && sources.standard_sources.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleSwitchSource(sources.standard_sources[0])}
                  className="rounded-xl border border-white/20 bg-white/10 px-5 py-2.5 text-xs font-bold text-white hover:bg-white/18"
                >
                  切换高速直连线路播放
                </button>
              )}
            </div>
          </div>
        ) : plan?.delivery_mode === 'external_player_only' ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-5 p-8 text-center">
            <div className="rounded-full border border-amber-400/40 bg-amber-500/15 px-3.5 py-1 text-xs font-bold text-amber-200">原画直连流</div>
            <div className="max-w-lg">
              <h2 className="text-xl font-bold text-white">请使用本地桌面播放器满速播放</h2>
              <p className="mt-2 text-xs leading-relaxed text-slate-300">{plan.notice || '点击下方任意本地播放器即可直连播放：'}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              {plan.external_launchers.map((l) => (
                <a key={l.player} href={l.uri} className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-extrabold text-[#08090C] shadow-lg transition hover:scale-[1.03] hover:bg-slate-200">
                  <ExternalLink className="h-4 w-4 text-[#6E8EFB]" /> {l.label || `使用 ${l.player.toUpperCase()} 打开`}
                </a>
              ))}
            </div>
          </div>
        ) : plan?.delivery_mode === 'external_platform' ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
            <Globe className="h-10 w-10 text-[#6E8EFB]" />
            <h2 className="text-lg font-bold text-white">外部正版平台片源</h2>
            <p className="max-w-md text-xs text-slate-300">{plan.notice || '请点击下方链接前往正版流媒体平台观看。'}</p>
            {plan.url && (
              <a href={plan.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-2.5 text-xs font-extrabold text-[#08090C]">
                前往平台观看 <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>
        ) : (
          <>
            <div
              className="flex h-full w-full items-center justify-center"
              onTouchStart={handleVideoTouchStart}
              onTouchMove={handleVideoTouchMove}
              onTouchEnd={finishTouchGesture}
              onTouchCancel={() => finishTouchGesture(undefined)}
              onPointerUp={(e) => {
                if (e.pointerType !== 'mouse' || Date.now() - lastTouchAtMsRef.current < TOUCH_MOUSE_GUARD_MS) return;
                lastInputModeRef.current = 'mouse';
                if (openPopoverRef.current) setOpenPopover(null);
                else togglePlay();
              }}
              onDoubleClick={() => {
                if (lastInputModeRef.current === 'touch' || Date.now() - lastTouchAtMsRef.current < TOUCH_MOUSE_GUARD_MS) return;
                void toggleFullscreen();
              }}
            >
              <video
                ref={videoRef}
                autoPlay
                preload="auto"
                onPlay={() => {
                  setPlaying(true);
                  playingRef.current = true;
                  setBuffering(false);
                  if (videoRef.current) lastProgressTickSecRef.current = videoRef.current.currentTime;
                  if (shouldAutoHideControls(lastInputModeRef.current) && controlsVisibleRef.current) {
                    revealControls(false);
                  }
                }}
                onPause={() => {
                  setPlaying(false);
                  playingRef.current = false;
                  stallSinceMsRef.current = null;
                  clearHideTimer();
                  setControlsShown(true);
                  void sendHeartbeat(true);
                }}
                onWaiting={() => {
                  setBuffering(true);
                  setHealthState('buffering');
                  if (stallSinceMsRef.current === null) stallSinceMsRef.current = Date.now();
                }}
                onStalled={() => {
                  if (stallSinceMsRef.current === null) stallSinceMsRef.current = Date.now();
                }}
                onLoadedData={() => {
                  ensurePlayingIfBuffered();
                }}
                onCanPlay={() => {
                  setBuffering(false);
                  stallSinceMsRef.current = null;
                  ensurePlayingIfBuffered();
                }}
                onCanPlayThrough={() => {
                  setBuffering(false);
                  stallSinceMsRef.current = null;
                  ensurePlayingIfBuffered();
                }}
                onPlaying={() => {
                  setBuffering(false);
                  setHealthState('playing');
                  stallSinceMsRef.current = null;
                  // On fresh playback start, smoothly dismiss initial controls so the viewer enters pure cinema
                  if (!hasAutoHiddenInitialControlsRef.current && !openPopoverRef.current) {
                    hasAutoHiddenInitialControlsRef.current = true;
                    clearHideTimer();
                    hideTimerRef.current = window.setTimeout(() => {
                      if (playingRef.current && !openPopoverRef.current) {
                        setControlsShown(false);
                      }
                    }, 900);
                  }
                }}
                onSeeking={() => {
                  if (!isProgrammaticSeekRef.current) {
                    isUserSeekingRef.current = true;
                  }
                }}
                onSeeked={() => {
                  isProgrammaticSeekRef.current = false;
                  isUserSeekingRef.current = false;
                  stallSinceMsRef.current = null;
                  if (videoRef.current) {
                    playbackStartSecRef.current = videoRef.current.currentTime;
                    lastProgressTickSecRef.current = videoRef.current.currentTime;
                  }
                  ensurePlayingIfBuffered();
                }}
                onTimeUpdate={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  const nowSec = v.currentTime;
                  const delta = nowSec - lastProgressTickSecRef.current;
                  if (!v.paused && delta > 0 && delta <= 3) {
                    sessionWatchedSecRef.current += delta;
                  }
                  lastProgressTickSecRef.current = nowSec;
                  setCurrentTimeSec(nowSec);
                  currentPosMsRef.current = nowSec * 1000;
                  if (v.buffered.length > 0) setBufferedEndSec(v.buffered.end(v.buffered.length - 1));

                  // Wire user preference `auto_skip_intro` for real on regular series episodes
                  if (
                    itemId &&
                    shouldAutoSkipIntro({
                      enabled: preferences.auto_skip_intro,
                      isEpisodic,
                      alreadySkipped: introSkippedForItemRef.current === itemId,
                      currentSec: nowSec,
                      durationSec: Number.isFinite(v.duration) ? v.duration : durationSec,
                      skipIntroSec,
                    })
                  ) {
                    introSkippedForItemRef.current = itemId;
                    v.currentTime = skipIntroSec;
                    setCurrentTimeSec(skipIntroSec);
                    currentPosMsRef.current = skipIntroSec * 1000;
                    playbackStartSecRef.current = skipIntroSec;
                    showToast(`已自动跳过片头 (+${skipIntroSec}s)`);
                  }
                }}
                onProgress={() => {
                  const v = videoRef.current;
                  if (v && v.buffered.length > 0) setBufferedEndSec(v.buffered.end(v.buffered.length - 1));
                }}
                onLoadedMetadata={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  setDurationSec(v.duration || 0);
                  durationMsRef.current = (v.duration || 0) * 1000;
                  v.playbackRate = playbackRateRef.current;
                  v.volume = volumeRef.current;
                  v.muted = mutedRef.current || autoplayMutedRef.current;
                  if (v.videoWidth > 0 && v.videoHeight > 0) setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                }}
                onResize={() => {
                  const v = videoRef.current;
                  if (v && v.videoWidth > 0 && v.videoHeight > 0) setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                }}
                onEnded={() => {
                  setPlaying(false);
                  playingRef.current = false;
                  clearHideTimer();
                  setControlsShown(true);
                  void sendHeartbeat(true);
                  if (autoNext && effectiveNextItemId) {
                    setAutoNextCountdown(3);
                  }
                }}
                playsInline
                webkit-playsinline="true"
                x-webkit-airplay="allow"
                crossOrigin={activeStream?.isSameOrigin ? 'anonymous' : undefined}
                style={videoStyle}
                className="h-full w-full cursor-pointer select-none"
              />
            </div>

            {/* Touch Gesture Visual Overlays: Long-Press 2x, Double-Tap ±10s, Horizontal Seek, Fullscreen Brightness/Volume */}
            {autoplayMutedFallback && muted && (
              <button
                type="button"
                onClick={() => {
                  const restoreVol = volumeRef.current > 0 ? volumeRef.current : 1;
                  applyVolume(restoreVol, true);
                }}
                className="absolute left-1/2 top-3 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/70 px-3.5 py-1.5 text-[11px] font-medium text-white shadow-xl ring-1 ring-white/20 backdrop-blur-xl transition active:scale-95"
              >
                <VolumeX className="h-3.5 w-3.5 text-amber-300" />
                轻触恢复声音
              </button>
            )}

            {gestureVerticalHud && (
              <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-2xl border border-white/15 bg-black/82 px-5 py-3 text-white shadow-2xl backdrop-blur-md">
                {gestureVerticalHud.kind === 'brightness' ? (
                  <Sun className="h-5 w-5 text-amber-300" />
                ) : (
                  <Volume2 className="h-5 w-5 text-[#6E8EFB]" />
                )}
                <div className="text-xs font-bold">
                  {gestureVerticalHud.kind === 'brightness' ? '亮度' : '音量'}{' '}
                  <span className="tabular-nums text-sm font-black">{gestureVerticalHud.pct}%</span>
                </div>
              </div>
            )}

            {longPressSpeedActive && (
              <div className="pointer-events-none absolute left-1/2 top-5 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-amber-400/50 bg-black/80 px-4 py-1.5 text-xs font-extrabold text-amber-200 shadow-2xl backdrop-blur-md">
                <FastForward className="h-3.5 w-3.5 animate-pulse text-amber-300" />
                2.0x 倍速播放中 »»
              </div>
            )}

            {doubleTapFeedback && (
              <div
                key={doubleTapFeedback.nonce}
                className={`pointer-events-none absolute inset-y-0 z-25 flex w-[38%] items-center justify-center bg-white/10 backdrop-blur-[1px] ${
                  doubleTapFeedback.side === 'left' ? 'left-0 rounded-r-full' : 'right-0 rounded-l-full'
                }`}
              >
                <div className="flex flex-col items-center gap-1 rounded-2xl bg-black/75 px-4 py-2.5 text-white shadow-xl">
                  {doubleTapFeedback.side === 'left' ? (
                    <RotateCcw className="h-6 w-6 text-amber-300" />
                  ) : (
                    <RotateCw className="h-6 w-6 text-amber-300" />
                  )}
                  <span className="tabular-nums text-xs font-extrabold">
                    {doubleTapFeedback.side === 'left' ? `-${doubleTapFeedback.sec}s` : `+${doubleTapFeedback.sec}s`}
                  </span>
                </div>
              </div>
            )}

            {gestureSeekPreview && (
              <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-white/15 bg-black/82 px-5 py-3 text-center shadow-2xl backdrop-blur-md">
                <div className="tabular-nums text-lg font-black text-white">
                  {formatDurationMs(gestureSeekPreview.targetSec * 1000)}
                  <span className="text-xs font-semibold text-slate-400">
                    {' '}/ {formatDurationMs(durationSec * 1000)}
                  </span>
                </div>
                <div className={`tabular-nums mt-0.5 text-xs font-bold ${gestureSeekPreview.deltaSec >= 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {gestureSeekPreview.deltaSec >= 0 ? '+' : '-'}{formatDurationMs(Math.abs(gestureSeekPreview.deltaSec) * 1000)}
                </div>
              </div>
            )}

            {/* Top Overlay Bar: Mobile Inline Whisper Controls & Fullscreen Header */}
            {anyFullscreen ? (
              <div className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 pb-6 pt-[max(0.75rem,env(safe-area-inset-top))] transition-opacity duration-200 ${overlayControlsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
                <button type="button" onClick={() => void toggleFullscreen()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-xl ring-1 ring-white/15 active:scale-95">
                  <ArrowLeft className="h-4 w-4" /> 退出全屏
                </button>
                <p className="min-w-0 flex-1 truncate text-right text-xs font-medium text-white/85">{watchDocTitle}</p>
                {caps.canAirPlay && (
                  <button type="button" onClick={toggleAirPlay} aria-label="AirPlay 投屏"
                    className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-black/45 text-white/90 backdrop-blur-xl ring-1 ring-white/15 active:scale-95">
                    <Airplay className="h-4 w-4" />
                  </button>
                )}
              </div>
            ) : (
              <div className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/70 via-black/25 to-transparent px-3 pb-7 pt-2.5 transition-opacity duration-200 sm:hidden ${overlayControlsShown ? 'opacity-100' : 'opacity-0'}`}>
                <button type="button" onClick={handleBackNav} aria-label="返回"
                  className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                  <ArrowLeft className="h-[18px] w-[18px]" />
                </button>
                <div className="flex items-center gap-2">
                  {caps.canAirPlay && (
                    <button type="button" onClick={toggleAirPlay} aria-label="AirPlay 投屏"
                      className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                      <Airplay className="h-4 w-4" />
                    </button>
                  )}
                  <button type="button" onClick={() => togglePop('settings')} aria-label="画面与音轨设置"
                    className={`flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white/95 backdrop-blur-xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                    <MoreHorizontal className="h-[18px] w-[18px]" />
                  </button>
                </div>
              </div>
            )}

            {/* Mobile Center Touch Transport Controls (positioned cleanly in upper clear zone, zero scrubber collision) */}
            {!buffering && !openPopover && (
              <div className={`pointer-events-none absolute inset-x-0 top-0 ${anyFullscreen ? 'bottom-16' : 'bottom-12'} z-15 flex items-center justify-center gap-9 transition-opacity duration-200 sm:hidden ${overlayControlsShown ? 'opacity-100' : 'opacity-0'}`}>
                <button type="button" onClick={() => { seekBy(-10); revealControls(); }} aria-label="快退 10 秒"
                  className={`flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white/95 backdrop-blur-xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                  <RotateCcw className="h-[18px] w-[18px]" />
                </button>
                <button type="button" onClick={() => { togglePlay(); revealControls(); }} aria-label={playing ? '暂停' : '播放'}
                  className={`flex h-[52px] w-[52px] items-center justify-center rounded-full bg-black/55 text-white shadow-2xl ring-1 ring-white/20 backdrop-blur-2xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                  {playing ? <Pause className="h-5 w-5 fill-white" /> : <Play className="ml-0.5 h-5 w-5 fill-white" />}
                </button>
                <button type="button" onClick={() => { seekBy(10); revealControls(); }} aria-label="快进 10 秒"
                  className={`flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white/95 backdrop-blur-xl transition active:scale-90 ${overlayControlsShown ? 'pointer-events-auto' : 'pointer-events-none'}`}>
                  <RotateCw className="h-[18px] w-[18px]" />
                </button>
              </div>
            )}

            {/* Mobile Bottom-Sheet Backdrop when popover open outside fullscreen */}
            {openPopover && !anyFullscreen && (
              <div onClick={() => setOpenPopover(null)} className="fixed inset-0 z-[105] bg-black/60 backdrop-blur-[2px] sm:hidden" />
            )}

            {buffering && (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-4 text-center">
                <div className="rounded-full bg-black/65 p-3 shadow-xl backdrop-blur-md">
                  <Loader2 className="h-8 w-8 animate-spin text-white" />
                </div>
                <div className="rounded-full bg-black/65 px-3.5 py-1 text-[11px] font-semibold text-slate-200 backdrop-blur-md">
                  {healthState === 'recovering'
                    ? '正在自动切换兼容流并恢复进度…'
                    : healthState === 'draining'
                      ? '网络短暂波动，正在平滑缓冲…'
                      : stagedLoading.title}
                </div>
                {loadingStage === 'slow_buffering' && (
                  <p className="max-w-xs rounded-lg bg-black/65 px-3 py-1 text-[10px] text-amber-200 backdrop-blur-md">
                    {stagedLoading.hint}
                  </p>
                )}
              </div>
            )}
            {toastMsg && (
              <div className="pointer-events-none absolute left-1/2 top-5 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-black/80 px-4 py-1.5 text-xs font-bold text-white shadow-xl backdrop-blur-md">
                {toastMsg}
              </div>
            )}
            {activeSubtitleLines.length > 0 && (
              <div className={`pointer-events-none absolute inset-x-4 z-15 flex flex-col items-center gap-1 text-center transition-all ${overlayControlsShown && subPos === 'low' ? 'bottom-14 sm:bottom-20' : SUB_POS_CLASS[subPos]}`}>
                {activeSubtitleLines.map((line, idx) => (
                  <div key={idx}
                    className={`max-w-[90%] whitespace-pre-line rounded-lg px-3.5 py-1 font-bold leading-snug tracking-wide ${SUB_SIZE_CLASS[subFontSize]} ${SUB_COLOR_CLASS[subColor]} ${SUB_BG_CLASS[subBg]}`}
                    style={{ textShadow: '0 2px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)' }}>
                    {line}
                  </div>
                ))}
              </div>
            )}

            {openPopover === 'speed' && (
              <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-44 sm:p-2.5`}>
                {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
                <div className="mb-2 flex items-center justify-between px-1 py-0.5 text-xs font-semibold text-[#F5F5F7]">
                  <span>播放倍速</span>
                  <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] sm:hidden">完成</button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 sm:gap-1">
                  {PLAYBACK_RATES.map((rate) => (
                    <button key={rate} type="button" onClick={() => { applyPlaybackRate(rate); setOpenPopover(null); }}
                      className={`tabular-nums rounded-xl py-2.5 text-xs font-semibold transition sm:py-2 ${playbackRate === rate ? 'bg-[#F5F5F7] text-[#0A0B0E]' : 'bg-white/[0.07] text-[#E5E5EA] hover:bg-white/[0.14]'}`}>
                      {rate}x
                    </button>
                  ))}
                </div>
              </div>
            )}

            {openPopover === 'quality' && (
              <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-72 sm:p-3`}>
                {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F5F5F7]">画质与清晰度</span>
                  <div className="flex items-center gap-2">
                    {videoDims && <span className="tabular-nums rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA]">{videoDims.w}×{videoDims.h}</span>}
                    <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] sm:hidden">完成</button>
                  </div>
                </div>
                {plan?.quality_variants && plan.quality_variants.length > 0 && (
                  <div className="mb-3 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">本人夸克网盘多清晰度</div>
                    {plan.quality_variants.map((v) => (
                      <button key={v.id} type="button" onClick={() => handleSwitchQuarkVariant(v)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${v.id === activeVariantId ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50' : 'bg-white/5 text-slate-200 hover:bg-white/12'}`}>
                        <span className="flex items-center gap-1.5">
                          <span>{v.label}</span>
                          {v.direct_cdn && (
                            <span className="rounded bg-emerald-400/20 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                              CDN直连
                            </span>
                          )}
                        </span>
                        <span className="tabular-nums text-[10px] text-slate-400">{v.bitrate_kbps ? `${(v.bitrate_kbps / 1000).toFixed(1)} Mbps` : v.is_original ? '无损原画' : v.protocol.toUpperCase()}</span>
                      </button>
                    ))}
                  </div>
                )}
                {hlsLevels.length > 1 && (
                  <div className="mb-3 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300">HLS 自适应清晰度轨</div>
                    {[{ index: -1, label: '自动（推荐）' }, ...hlsLevels.slice().sort((a, b) => b.height - a.height || b.bitrate - a.bitrate)].map((lvl) => (
                      <button key={lvl.index} type="button" onClick={() => handleSwitchHlsLevel(lvl.index)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${hlsCurrentLevel === lvl.index ? 'bg-[#6E8EFB]/30 text-white ring-1 ring-[#6E8EFB]/60' : 'bg-white/5 text-slate-200 hover:bg-white/12'}`}>
                        <span>{lvl.label}</span>
                        {hlsCurrentLevel === lvl.index && <Check className="h-3.5 w-3.5 text-[#6E8EFB]" />}
                      </button>
                    ))}
                  </div>
                )}
                {allSources.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">无缝切换其他清晰度/片源（保持进度）</div>
                    {allSources.map((src) => (
                      <button key={src.id} type="button" onClick={() => handleSwitchSource(src)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${src.id === activeSourceId ? 'bg-white/15 font-bold text-white' : 'bg-white/5 text-slate-300 hover:bg-white/10'}`}>
                        <span className="truncate">
                          {src.source_tier === 'quark_premium' ? '⚡ ' : ''}
                          {src.edition_label ? `[${src.edition_label}] ` : ''}
                          {src.clean_name || src.raw_source_name}
                        </span>
                        {src.quality_label && <span className="flex-shrink-0 rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">{src.quality_label}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {openPopover === 'subtitle' && (
              <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-80`}>
                {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F5F5F7]">字幕与样式</span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => subFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#E5E5EA] hover:bg-white/[0.15]">
                      <Upload className="h-3 w-3" /> 本地字幕
                    </button>
                    <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] sm:hidden">完成</button>
                  </div>
                </div>
                <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
                  <button type="button" onClick={() => void selectSubtitleTrack(null)}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs font-semibold ${activeSubId === null ? 'bg-[#6E8EFB]/30 text-white' : 'bg-white/5 text-slate-300 hover:bg-white/10'}`}>
                    <span>关闭外挂字幕</span>
                    {activeSubId === null && <Check className="h-3.5 w-3.5 text-[#6E8EFB]" />}
                  </button>
                  {managedSubtitles.map((t) => (
                    <button key={t.id} type="button" onClick={() => void selectSubtitleTrack(t.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${activeSubId === t.id ? 'bg-emerald-500/25 font-bold text-emerald-200' : 'bg-white/5 text-slate-200 hover:bg-white/10'}`}>
                      <span className="truncate">{t.label}</span>
                      {activeSubId === t.id && <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-300" />}
                    </button>
                  ))}
                  {onlineSubsLoading && <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-slate-400"><Loader2 className="h-3 w-3 animate-spin" />正在自动检索在线字幕...</div>}
                  {!onlineSubsLoading && managedSubtitles.length === 0 && <p className="px-2 py-1.5 text-[11px] text-slate-400">未自动匹配到在线字幕，您可点击右上角加载本地 .srt / .vtt / .ass 字幕文件。</p>}
                  {subLoading && <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-[#6E8EFB]"><Loader2 className="h-3 w-3 animate-spin" />正在解析字幕...</div>}
                </div>

                <div className="mt-3 border-t border-white/10 pt-3">
                  <div className="mb-1.5 flex items-center justify-between text-[11px]">
                    <span className="font-bold text-slate-300">时间轴同步微调</span>
                    <span className="tabular-nums font-mono font-bold text-emerald-300">{subOffsetSec > 0 ? `+${subOffsetSec.toFixed(1)}s` : `${subOffsetSec.toFixed(1)}s`}</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[-2, -0.5, 0, 0.5, 2].map((step) => (
                      <button key={step} type="button" onClick={() => {
                        const next = step === 0 ? 0 : Math.round(Math.max(-30, Math.min(30, subOffsetSec + step)) * 10) / 10;
                        setSubOffsetSec(next);
                        showToast(`字幕同步：${next > 0 ? `+${next}` : next}s`);
                      }} className="tabular-nums rounded-lg bg-white/8 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-white/18">
                        {step === 0 ? '重置' : step > 0 ? `+${step}s` : `${step}s`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3 space-y-2.5 border-t border-white/10 pt-3 text-[11px]">
                  <StyleRow label="字号" value={subFontSize} options={[['sm', '小'], ['md', '中'], ['lg', '大'], ['xl', '超大']]} onChange={setSubFontSize} />
                  <StyleRow label="颜色" value={subColor} options={[['white', '纯白'], ['amber', '暖黄'], ['cyan', '冰青']]} onChange={setSubColor} />
                  <StyleRow label="底色" value={subBg} options={[['none', '透明'], ['semi', '半透'], ['solid', '黑底']]} onChange={setSubBg} />
                  <StyleRow label="位置" value={subPos} options={[['low', '低'], ['mid', '中'], ['high', '高']]} onChange={setSubPos} />
                </div>
              </div>
            )}

            {openPopover === 'settings' && (
              <div className={`${mobileSheetPos} z-30 overflow-y-auto sm:w-64`}>
                {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#F5F5F7]">画面与音轨</span>
                  <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] sm:hidden">完成</button>
                </div>
                <div className="mb-3">
                  <div className="mb-1.5 text-[11px] font-bold text-slate-300">画面比例</div>
                  <div className="grid grid-cols-3 gap-1">
                    {ASPECT_OPTIONS.map(([mode, label]) => (
                      <button key={mode} type="button" onClick={() => { setAspectMode(mode); showToast(`画面比例：${label}`); }}
                        className={`rounded-lg py-1.5 text-[11px] font-bold ${aspectMode === mode ? 'bg-[#6E8EFB] text-white' : 'bg-white/8 text-slate-200 hover:bg-white/15'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {hlsAudioTracks.length > 1 && (
                  <div className="mb-3 border-t border-white/10 pt-2.5">
                    <div className="mb-1.5 text-[11px] font-bold text-slate-300">音轨选择</div>
                    <div className="space-y-1">
                      {hlsAudioTracks.map((tr) => (
                        <button key={tr.index} type="button" onClick={() => handleSwitchAudioTrack(tr.index)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${hlsAudioTrackIdx === tr.index ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/6 text-slate-200 hover:bg-white/12'}`}>
                          <span>{tr.name}</span>
                          {hlsAudioTrackIdx === tr.index && <Check className="h-3 w-3" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="border-t border-white/10 pt-2.5 text-[10px] leading-relaxed text-slate-400">
                  <div>快捷键：空格 播放/暂停 · ←/→ 快退/进 · ↑/↓ 音量</div>
                  <div>[ / ] 调倍速 · C 字幕 · E 选集 · N/P 下/上一集 · F 全屏</div>
                </div>
              </div>
            )}

            {/* Theatre Control Overlay (Pure Apple TV minimalism on mobile inline; pro cinema bar on desktop & fullscreen) */}
            <div className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent transition-opacity duration-200 ${
              anyFullscreen
                ? 'px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-10 sm:px-6'
                : 'px-3 pb-1.5 pt-8 sm:px-5 sm:pb-3.5 sm:pt-12'
            } ${overlayControlsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
              {/* Mobile Inline Minimalist Row: Time + Fullscreen above Hairline Scrubber */}
              {!anyFullscreen && (
                <div className="mb-0.5 flex items-center justify-between sm:hidden">
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-[11px] font-medium tracking-tight text-white/95">
                      {formatDurationMs(displayTimeSec * 1000)}
                      <span className="text-white/45"> / {formatDurationMs(durationSec * 1000)}</span>
                    </span>
                    {isEpisodic && (
                      <button
                        type="button"
                        onClick={() => { seekBy(skipIntroSec); revealControls(true); }}
                        className="rounded-full bg-white/14 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-md active:scale-95"
                      >
                        +{skipIntroSec}s
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    aria-label="全屏"
                    className="flex h-8 w-8 items-center justify-center rounded-full text-white/95 active:scale-90 active:bg-white/15"
                  >
                    <Maximize className="h-[17px] w-[17px]" />
                  </button>
                </div>
              )}

              {/* Precision Hairline Scrubber (Pure white played rail, zero neon clutter) */}
              <div
                className={`relative flex items-center ${anyFullscreen ? 'mb-2' : 'sm:mb-2.5'}`}
                onPointerMove={(e) => {
                  if (e.pointerType !== 'mouse' || durationSec <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  const sec = computeHoverTimeSec(ratio, durationSec);
                  if (sec !== null) setScrubberHover({ pct: ratio * 100, sec });
                }}
                onPointerLeave={() => setScrubberHover(null)}
              >
                {scrubberHover && (
                  <div
                    className="pointer-events-none absolute -top-8 z-20 -translate-x-1/2 rounded-lg border border-white/15 bg-black/90 px-2 py-0.5 tabular-nums text-[11px] font-semibold text-white shadow-lg"
                    style={{ left: `${Math.max(4, Math.min(96, scrubberHover.pct))}%` }}
                  >
                    {formatDurationMs(scrubberHover.sec * 1000)}
                  </div>
                )}
                <div className="pointer-events-none absolute inset-x-0 h-[3px] overflow-hidden rounded-full bg-white/22 sm:h-1">
                  <div className="h-full bg-white/35 transition-all" style={{ width: `${bufferedPct}%` }} />
                  <div className="absolute inset-y-0 left-0 rounded-full bg-white" style={{ width: `${playedPct}%` }} />
                </div>
                <input
                  type="range"
                  min={0}
                  max={durationSec || 100}
                  step={0.5}
                  value={displayTimeSec}
                  aria-label="播放进度"
                  onPointerDown={() => {
                    isUserSeekingRef.current = true;
                    revealControls(true);
                  }}
                  onTouchStart={() => {
                    isUserSeekingRef.current = true;
                    revealControls(true);
                  }}
                  onPointerUp={() => commitScrubberSeek()}
                  onPointerCancel={() => commitScrubberSeek()}
                  onTouchEnd={() => commitScrubberSeek()}
                  onBlur={() => {
                    if (scrubberDraftRef.current !== null) commitScrubberSeek();
                  }}
                  onChange={(e) => {
                    const t = Number(e.target.value);
                    if (!Number.isFinite(t)) return;
                    if (isUserSeekingRef.current) {
                      // Preview smoothly during drag; commit a single seek on release so
                      // rapid slider drags never flood HLS/iOS decoders into A/V desync.
                      scrubberDraftRef.current = t;
                      setScrubberDraftSec(t);
                      revealControls(true);
                    } else {
                      commitScrubberSeek(t);
                    }
                  }}
                  className="zf-scrubber-input relative z-10 w-full cursor-pointer"
                />
              </div>

              {/* Desktop & Fullscreen Pro Cinema Bar */}
              <div className={`${anyFullscreen ? 'flex' : 'hidden sm:flex'} items-center justify-between gap-2`}>
                <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                  <button type="button" onClick={() => { togglePlay(); revealControls(true); }} aria-label={playing ? '暂停' : '播放'}
                    className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-white text-[#0A0B0E] transition hover:bg-white/90 sm:h-9 sm:w-9">
                    {playing ? <Pause className="h-3.5 w-3.5 fill-[#0A0B0E] sm:h-4 sm:w-4" /> : <Play className="ml-0.5 h-3.5 w-3.5 fill-[#0A0B0E] sm:h-4 sm:w-4" />}
                  </button>
                  <button type="button" onClick={() => { seekBy(-10); revealControls(true); }} className="hidden rounded-lg p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex" title="快退 10 秒" aria-label="快退 10 秒"><RotateCcw className="h-4 w-4" /></button>
                  <button type="button" onClick={() => { seekBy(10); revealControls(true); }} className="hidden rounded-lg p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex" title="快进 10 秒" aria-label="快进 10 秒"><RotateCw className="h-4 w-4" /></button>
                  {isEpisodic && (
                    <button
                      type="button"
                      onClick={() => { seekBy(skipIntroSec); revealControls(true); }}
                      title={`跳过片头 (+${skipIntroSec} 秒)`}
                      className="inline-flex items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-[11px] font-medium text-white/90 transition hover:bg-white/20"
                    >
                      <FastForward className="h-3 w-3" />
                      <span className="hidden sm:inline">跳片头</span>
                      <span className="sm:hidden">+{skipIntroSec}s</span>
                    </button>
                  )}
                  <div className="hidden items-center gap-1.5 sm:flex">
                    <button type="button" onClick={() => { toggleMute(); revealControls(true); }} className="rounded-lg p-1.5 text-white/85 hover:bg-white/12" aria-label={muted ? '取消静音' : '静音'}>
                      {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                    </button>
                    <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label="音量"
                      onChange={(e) => applyVolume(Number(e.target.value), false)} className="w-18 cursor-pointer accent-white" />
                  </div>
                  <span className="tabular-nums whitespace-nowrap text-[11px] font-medium text-white/90 sm:text-xs">
                    {formatDurationMs(displayTimeSec * 1000)}
                    <span className="text-white/45"> / {formatDurationMs(durationSec * 1000)}</span>
                  </span>
                </div>

                <div className="flex flex-shrink-0 items-center gap-1 sm:gap-1.5">
                  {isEpisodic && (
                    <button type="button" onClick={() => togglePop('episodes')}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${openPopover === 'episodes' ? 'bg-white text-[#0A0B0E]' : 'bg-white/12 text-white/95 hover:bg-white/20'}`}
                      title="选集 (E)">
                      <ListVideo className="h-3.5 w-3.5" /><span>选集</span>
                    </button>
                  )}
                  {effectiveNextItemId && (
                    <button type="button" onClick={() => navigateToEpisode(effectiveNextItemId)}
                      className="hidden items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-xs font-medium text-white/95 transition hover:bg-white/20 md:inline-flex"
                      title="下一集 (N)">
                      <SkipForward className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button type="button" onClick={() => togglePop('subtitle')}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${openPopover === 'subtitle' || activeSubId ? 'bg-white text-[#0A0B0E]' : 'bg-white/12 text-white/95 hover:bg-white/20'}`}>
                    <Subtitles className="h-3.5 w-3.5" /><span className="hidden sm:inline">字幕</span>
                  </button>
                  <button type="button" onClick={() => togglePop('quality')}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${openPopover === 'quality' ? 'bg-white text-[#0A0B0E]' : 'bg-white/12 text-white/95 hover:bg-white/20'}`}>
                    <SlidersHorizontal className="hidden h-3.5 w-3.5 sm:inline" /><span>{shortQualityBadge}</span>
                  </button>
                  <button type="button" onClick={() => togglePop('speed')}
                    className={`tabular-nums inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition sm:text-xs ${openPopover === 'speed' || playbackRate !== 1 ? 'bg-white text-[#0A0B0E]' : 'bg-white/12 text-white/95 hover:bg-white/20'}`}>
                    <Gauge className="hidden h-3.5 w-3.5 sm:inline" /><span>{playbackRate}x</span>
                  </button>
                  <button type="button" onClick={() => togglePop('settings')} title="画面比例与音轨设置" aria-label="更多设置"
                    className={`rounded-full p-1.5 transition ${openPopover === 'settings' ? 'bg-white/25 text-white' : 'text-white/85 hover:bg-white/12'}`}>
                    <Settings2 className="h-4 w-4" />
                  </button>
                  {caps.canAirPlay && (
                    <button type="button" onClick={toggleAirPlay} className="hidden rounded-full p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex" title="AirPlay 隔空播放" aria-label="AirPlay 投屏">
                      <Airplay className="h-4 w-4" />
                    </button>
                  )}
                  {caps.canPiP && (
                    <button type="button" onClick={() => void togglePiP()} className="hidden rounded-full p-1.5 text-white/85 hover:bg-white/12 sm:inline-flex" title="画中画" aria-label="画中画">
                      <PictureInPicture2 className="h-4 w-4" />
                    </button>
                  )}
                  <button type="button" onClick={() => setWebFullscreen((v) => !v)} title="网页全屏" aria-label="网页全屏"
                    className={`hidden rounded-full p-1.5 sm:inline-flex ${webFullscreen ? 'bg-white/25 text-white' : 'text-white/85 hover:bg-white/12'}`}>
                    <Monitor className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => void toggleFullscreen()} className="rounded-full p-1.5 text-white/90 hover:bg-white/12" title="全屏 (F)" aria-label="全屏">
                    {anyFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Mobile Back Fallback Button when loading / error / non-direct screen is shown */}
        {!anyFullscreen && (resolving || Boolean(resolveError) || (plan && plan.delivery_mode !== 'direct_stream')) && (
          <button
            type="button"
            onClick={handleBackNav}
            aria-label="返回"
            className="absolute left-3 top-2.5 z-30 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/95 backdrop-blur-xl sm:hidden"
          >
            <ArrowLeft className="h-[18px] w-[18px]" />
          </button>
        )}

        {/* 20s Pre-EOF Floating Next Episode Capsule */}
        {showNextEpisodePill && effectiveNextItemId && (
          <div className="zf-glass-strong absolute bottom-20 right-4 z-30 flex items-center gap-2.5 rounded-2xl border border-amber-400/45 px-3.5 py-2.5 shadow-2xl">
            <div className="text-xs">
              <div className="font-extrabold text-white">即将结束 · 下一集已就绪</div>
              {adjacent.next && (
                <div className="mt-0.5 max-w-[180px] truncate text-[11px] text-slate-300">
                  第 {adjacent.next.episode_number} 集{adjacent.next.title ? ` · ${adjacent.next.title}` : ''}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => navigateToEpisode(effectiveNextItemId)}
              className="inline-flex items-center gap-1 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-[#08090C] hover:bg-amber-300"
            >
              <SkipForward className="h-3.5 w-3.5" />
              立即下一集
            </button>
            <button
              type="button"
              onClick={() => setNextEpDismissed(true)}
              aria-label="关闭下一集提示"
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {autoNextCountdown !== null && effectiveNextItemId && (
          <div className="zf-glass-strong absolute bottom-20 right-4 z-30 flex items-center gap-3 rounded-2xl border border-amber-400/40 px-4 py-3 shadow-2xl">
            <div className="text-xs">
              <div className="font-extrabold text-amber-200">
                <span className="tabular-nums">{autoNextCountdown}</span> 秒后自动播放下一集
              </div>
              {adjacent.next && (
                <div className="mt-0.5 text-[11px] text-slate-300">
                  第 {adjacent.next.episode_number} 集{adjacent.next.title ? ` · ${adjacent.next.title}` : ''}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => navigateToEpisode(effectiveNextItemId)}
              className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-[#08090C] hover:bg-amber-300"
            >
              立即播放
            </button>
            <button
              type="button"
              onClick={() => setAutoNextCountdown(null)}
              className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/20"
            >
              取消
            </button>
          </div>
        )}

        {openPopover === 'episodes' && mediaItems && isEpisodic && (
          <div className={`${anyFullscreen ? 'absolute right-3 top-14 max-h-[78%] w-[min(460px,calc(100%-1.5rem))] rounded-2xl border border-white/15 bg-[#14161D]/95 p-4 shadow-2xl backdrop-blur-2xl' : 'fixed inset-x-0 bottom-0 z-[110] max-h-[76dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-3 sm:top-3 sm:z-30 sm:max-h-[84%] sm:w-[440px] sm:rounded-2xl sm:border sm:border-white/15 sm:p-4'} z-30 overflow-y-auto`}>
            {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F5F5F7]">
                {mediaDetail?.title ? `${mediaDetail.title} · 选集` : '快速选集'}
              </span>
              <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] hover:text-white">完成</button>
            </div>
            <EpisodeSelector
              variant="drawer"
              seasons={mediaItems.seasons}
              specials={mediaItems.specials}
              selectedSeasonNum={selectedSeasonNum}
              onSelectSeason={(sNum) => {
                setSelectedSeasonNum(sNum);
                setEpPage(1);
                setEpSearchInput('');
                setEpSearchDebounced('');
              }}
              pagination={mediaItems.pagination ?? null}
              onPageChange={(nextPage) => setEpPage(nextPage)}
              sortOrder={epOrder}
              onSortOrderChange={(nextOrder) => {
                setEpOrder(nextOrder);
                setEpPage(1);
              }}
              searchQuery={epSearchInput}
              onSearchQueryChange={setEpSearchInput}
              pageFetching={itemsPageFetching}
              activeItemId={itemId ?? null}
              contentCategory={mediaDetail?.content_category}
              onPlayEpisode={(ep: PlayableItemDto) => navigateToEpisode(ep.id)}
            />
          </div>
        )}

        {openPopover === 'source' && (
          <div className={`${anyFullscreen ? 'absolute right-3 top-14 max-h-[75%] max-w-[calc(100%-1.5rem)] rounded-2xl border border-white/15 bg-[#14161D]/95 p-4 shadow-2xl backdrop-blur-2xl' : 'fixed inset-x-0 bottom-0 z-[110] max-h-[74dvh] rounded-t-[24px] border-t border-white/12 bg-[#14161D]/96 px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-20px_60px_rgba(0,0,0,0.88)] backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-3 sm:top-3 sm:z-30 sm:max-h-[82%] sm:w-80 sm:rounded-2xl sm:border sm:border-white/15 sm:p-4'} z-30 overflow-y-auto`}>
            {!anyFullscreen && <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />}
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#F5F5F7]">切换播放片源（自动保留进度）</h3>
              <button type="button" onClick={() => setOpenPopover(null)} className="text-xs font-medium text-[#8E8E93] hover:text-white">完成</button>
            </div>
            <div className="space-y-2">
              {allSources.map((src) => {
                const isQuark = src.source_tier === 'quark_premium';
                return (
                  <div key={src.id}
                    className={`w-full rounded-xl border p-2.5 text-left transition ${src.id === activeSourceId ? 'border-emerald-400 bg-emerald-500/18' : 'border-white/10 bg-white/5 hover:bg-white/10'}`}>
                    <button type="button" onClick={() => handleSwitchSource(src)} className="w-full text-left">
                      <div className="flex items-center justify-between gap-1.5 text-[11px] font-bold">
                        <span className={isQuark ? 'text-emerald-300' : 'text-slate-300'}>
                          {isQuark ? '⚡ 夸克本人网盘' : '🌐 高速直连'}
                          {src.edition_label ? ` · ${src.edition_label}` : ''}
                        </span>
                        {src.quality_label && <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-200">{src.quality_label}</span>}
                      </div>
                      <div className="mt-1 break-all text-[11px] text-slate-200">{src.raw_source_name}</div>
                    </button>
                    <div className="mt-1.5 flex justify-end">
                      <button
                        type="button"
                        disabled={reportingSourceId === src.id}
                        onClick={() => void handleReportWrongSource(src)}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-400/25 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <Flag className="h-2.5 w-2.5" />
                        {reportingSourceId === src.id ? '屏蔽中…' : '错源屏蔽'}
                      </button>
                    </div>
                  </div>
                );
              })}
              {allSources.length === 0 && <p className="text-xs text-slate-400">暂无其他可选片源</p>}
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Desktop Split Cinema Right Side Rail (>= 1280px): Episodes + Sources & Quality */}
      {showDesktopSideRail && (
        <aside className="hidden flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#10131B]/95 shadow-2xl xl:flex xl:max-h-[600px] 2xl:max-h-[640px]">
          <div className="flex items-center gap-1 border-b border-white/10 p-2">
            {isEpisodic && (
              <button
                type="button"
                onClick={() => setSideRailTab('episodes')}
                className={`flex-1 rounded-xl py-2 text-xs font-extrabold transition ${
                  sideRailTab === 'episodes'
                    ? 'bg-white text-[#08090C] shadow'
                    : 'text-slate-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                选集 ({totalSeriesEpisodes})
              </button>
            )}
            <button
              type="button"
              onClick={() => setSideRailTab('sources')}
              className={`flex-1 rounded-xl py-2 text-xs font-extrabold transition ${
                sideRailTab === 'sources' || !isEpisodic
                  ? 'bg-white text-[#08090C] shadow'
                  : 'text-slate-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              片源与画质 ({allSources.length})
            </button>
          </div>

          <div className="zf-rail-scroll flex-1 overflow-y-auto p-3.5">
            {isEpisodic && sideRailTab === 'episodes' && mediaItems ? (
              <EpisodeSelector
                variant="drawer"
                seasons={mediaItems.seasons}
                specials={mediaItems.specials}
                selectedSeasonNum={selectedSeasonNum}
                onSelectSeason={(sNum) => {
                  setSelectedSeasonNum(sNum);
                  setEpPage(1);
                  setEpSearchInput('');
                  setEpSearchDebounced('');
                }}
                pagination={mediaItems.pagination ?? null}
                onPageChange={(nextPage) => setEpPage(nextPage)}
                sortOrder={epOrder}
                onSortOrderChange={(nextOrder) => {
                  setEpOrder(nextOrder);
                  setEpPage(1);
                }}
                searchQuery={epSearchInput}
                onSearchQueryChange={setEpSearchInput}
                pageFetching={itemsPageFetching}
                activeItemId={itemId ?? null}
                contentCategory={mediaDetail?.content_category}
                onPlayEpisode={(ep: PlayableItemDto) => navigateToEpisode(ep.id)}
              />
            ) : (
              <div className="space-y-4">
                {plan?.quality_variants && plan.quality_variants.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-emerald-300">清晰度切换</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {plan.quality_variants.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => handleSwitchQuarkVariant(v)}
                          className={`rounded-xl px-2.5 py-2 text-left text-xs font-bold transition ${
                            v.id === activeVariantId
                              ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                              : 'bg-white/5 text-slate-200 hover:bg-white/12'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate">{v.label}</span>
                            {v.direct_cdn && <Zap className="h-2.5 w-2.5 flex-shrink-0 fill-emerald-300 text-emerald-300" />}
                          </div>
                          <div className="tabular-nums mt-0.5 text-[10px] font-normal text-slate-400">
                            {v.bitrate_kbps ? `${(v.bitrate_kbps / 1000).toFixed(1)} Mbps` : v.direct_cdn ? 'CDN直连' : v.protocol.toUpperCase()}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-[11px] font-bold text-slate-400">可选播放片源（切换自动续播）</div>
                  {allSources.map((src) => {
                    const isQuark = src.source_tier === 'quark_premium';
                    return (
                      <div
                        key={src.id}
                        className={`rounded-xl border p-2.5 transition ${
                          src.id === activeSourceId
                            ? 'border-emerald-400/70 bg-emerald-500/15'
                            : 'border-white/8 bg-white/[0.03] hover:bg-white/[0.08]'
                        }`}
                      >
                        <button type="button" onClick={() => handleSwitchSource(src)} className="w-full text-left">
                          <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
                            <span className={isQuark ? 'text-emerald-300' : 'text-slate-300'}>
                              {isQuark ? '⚡ 夸克本人网盘' : '🌐 高速直连'}
                            </span>
                            {src.quality_label && (
                              <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-200">
                                {src.quality_label}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 line-clamp-2 break-all text-[11px] text-slate-200">
                            {src.clean_name || src.raw_source_name}
                          </div>
                        </button>
                        <div className="mt-1.5 flex justify-end">
                          <button
                            type="button"
                            disabled={reportingSourceId === src.id}
                            onClick={() => void handleReportWrongSource(src)}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-400/25 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                          >
                            <Flag className="h-2.5 w-2.5" />
                            {reportingSourceId === src.id ? '屏蔽中…' : '错源屏蔽'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {allSources.length === 0 && (
                    <p className="py-4 text-center text-xs text-slate-500">暂无其他可选片源</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
      </div>

      {/* Cinema Info & Control Sheet below the video stage */}
      <div className="px-4 pt-4 sm:px-0 sm:pt-5">
        {/* Editorial Title & Restrained Metadata */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-[#F5F5F7] sm:text-2xl">
              {mediaDetail?.title || plan?.raw_source_name || '正在播放'}
            </h1>
            {episodeDisplayLabel ? (
              <p className="mt-1 text-[13px] font-medium text-[#A1A1AA]">{episodeDisplayLabel}</p>
            ) : mediaDetail?.original_title && mediaDetail.original_title !== mediaDetail.title ? (
              <p className="mt-0.5 truncate text-[13px] text-[#71717A]">{mediaDetail.original_title}</p>
            ) : null}

            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#8E8E93]">
              {mediaRating && (
                <span className="inline-flex items-center gap-1 font-medium text-[#F5F5F7]">
                  <Star className="h-3.5 w-3.5 fill-[#F5C451] text-[#F5C451]" />
                  <span className="tabular-nums">{mediaRating.score}</span>
                </span>
              )}
              {mediaDetail?.release_year && <span className="tabular-nums">{mediaDetail.release_year}</span>}
              {mediaDetail?.runtime_minutes && (
                <span className="tabular-nums">{mediaDetail.runtime_minutes} 分钟</span>
              )}
              {mediaDetail && (
                <span>
                  {mediaDetail.genres.length > 0
                    ? mediaDetail.genres.slice(0, 3).join(' / ')
                    : getCategoryLabel(mediaDetail.kind, mediaDetail.content_category)}
                </span>
              )}
              {plan && (
                <span className="inline-flex items-center gap-1.5 text-[#A1A1AA]">
                  <span className={`h-1.5 w-1.5 rounded-full ${plan.source_tier === 'quark_premium' ? 'bg-emerald-400' : 'bg-white/45'}`} />
                  <span>{plan.source_tier === 'quark_premium' ? '夸克云播' : '高速直连'}</span>
                  <span className="tabular-nums text-[#F5F5F7]/80">{shortQualityBadge}</span>
                </span>
              )}
            </div>
          </div>

          {mediaId && (
            <Link
              to={`/media/${mediaId}`}
              className="mt-0.5 inline-flex flex-shrink-0 items-center gap-0.5 rounded-full bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#D4D4D8] transition hover:bg-white/[0.12] hover:text-white active:scale-95"
            >
              详情
              <ChevronRight className="h-3.5 w-3.5 text-[#8E8E93]" />
            </Link>
          )}
        </div>

        {/* Thumb-Friendly Tactile Cinema Utility Strip (offloads clutter out of mobile player frame) */}
        <div className="zf-no-scrollbar -mx-4 mt-4 flex items-center gap-2 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:px-0">
          {effectiveNextItemId && (
            <button
              type="button"
              onClick={() => navigateToEpisode(effectiveNextItemId)}
              className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#F5F5F7] px-4 text-[13px] font-semibold text-[#0A0B0E] transition active:scale-[0.97] sm:hidden"
            >
              <SkipForward className="h-3.5 w-3.5" />
              <span>下一集</span>
              {nextPrefetchedId === effectiveNextItemId && <Zap className="h-3 w-3 fill-[#0A0B0E]" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => togglePop('quality')}
            className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span className="tabular-nums">{shortQualityBadge}</span>
          </button>
          <button
            type="button"
            onClick={() => togglePop('source')}
            className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
          >
            <Layers className="h-3.5 w-3.5 text-emerald-400" />
            <span>换源</span>
            {allSources.length > 0 && <span className="tabular-nums text-xs text-[#8E8E93]">{allSources.length}</span>}
          </button>
          <button
            type="button"
            onClick={() => togglePop('speed')}
            className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
              playbackRate !== 1
                ? 'bg-white text-[#0A0B0E] ring-white'
                : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
            }`}
          >
            <Gauge className={`h-3.5 w-3.5 ${playbackRate !== 1 ? 'text-[#0A0B0E]' : 'text-[#A1A1AA]'}`} />
            <span className="tabular-nums">{playbackRate}x</span>
          </button>
          <button
            type="button"
            onClick={() => togglePop('subtitle')}
            className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
              activeSubId
                ? 'bg-white text-[#0A0B0E] ring-white'
                : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
            }`}
          >
            <Subtitles className={`h-3.5 w-3.5 ${activeSubId ? 'text-[#0A0B0E]' : 'text-[#A1A1AA]'}`} />
            <span>{activeSubId ? '字幕开' : '字幕'}</span>
          </button>
          {mediaDetail && (
            <button
              type="button"
              disabled={watchlistBusy}
              onClick={() => void handleToggleWatchlist()}
              className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] ${
                watchlistStatus
                  ? 'bg-white text-[#0A0B0E] ring-white'
                  : 'bg-[#16181F] text-[#E5E5EA] ring-white/[0.08] hover:bg-[#1E2029]'
              }`}
            >
              {watchlistStatus ? <BookmarkCheck className="h-3.5 w-3.5" /> : <Bookmark className="h-3.5 w-3.5 text-[#A1A1AA]" />}
              <span>{watchlistStatus ? '已收藏' : '加入片单'}</span>
            </button>
          )}
          {isEpisodic && (
            <button
              type="button"
              onClick={toggleAutoNext}
              className={`inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium ring-1 transition active:scale-[0.97] sm:hidden ${
                autoNext
                  ? 'bg-white/[0.14] text-[#F5F5F7] ring-white/20'
                  : 'bg-[#16181F] text-[#8E8E93] ring-white/[0.08]'
              }`}
            >
              <Repeat className="h-3.5 w-3.5" />
              <span>{autoNext ? '连播开' : '连播关'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => togglePop('settings')}
            className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-full bg-[#16181F] px-3.5 text-[13px] font-medium text-[#E5E5EA] ring-1 ring-white/[0.08] transition hover:bg-[#1E2029] active:scale-[0.97] sm:hidden"
          >
            <Settings2 className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span>画面</span>
          </button>
        </div>

        {/* Stacked Episode Matrix (shown on < 1280px, or on desktop when side rail is collapsed) */}
        {isEpisodic && mediaItems && (
          <div className={`mt-5 rounded-2xl bg-[#12141A] p-4 ring-1 ring-white/[0.07] sm:p-5 ${showDesktopSideRail ? 'xl:hidden' : ''}`}>
            <EpisodeSelector
              variant="inline"
              seasons={mediaItems.seasons}
              specials={mediaItems.specials}
              selectedSeasonNum={selectedSeasonNum}
              onSelectSeason={(sNum) => {
                setSelectedSeasonNum(sNum);
                setEpPage(1);
                setEpSearchInput('');
                setEpSearchDebounced('');
              }}
              pagination={mediaItems.pagination ?? null}
              onPageChange={(nextPage) => setEpPage(nextPage)}
              sortOrder={epOrder}
              onSortOrderChange={(nextOrder) => {
                setEpOrder(nextOrder);
                setEpPage(1);
              }}
              searchQuery={epSearchInput}
              onSearchQueryChange={setEpSearchInput}
              pageFetching={itemsPageFetching}
              activeItemId={itemId ?? null}
              contentCategory={mediaDetail?.content_category}
              onPlayEpisode={(ep: PlayableItemDto) => navigateToEpisode(ep.id)}
            />
          </div>
        )}

        {/* Synopsis & Cast Editorial Block */}
        {mediaDetail && (mediaDetail.overview || displayCredits.length > 0) && (
          <section className="mt-5 border-t border-white/[0.07] pt-5">
            {mediaDetail.overview && (
              <div>
                <p className={`text-[14px] leading-[1.7] text-[#A1A1AA] ${overviewExpanded ? '' : 'line-clamp-3'}`}>
                  {mediaDetail.overview}
                </p>
                {mediaDetail.overview.length > 80 && (
                  <button
                    type="button"
                    onClick={() => setOverviewExpanded((v) => !v)}
                    className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[#D4D4D8] transition hover:text-white"
                  >
                    <span>{overviewExpanded ? '收起简介' : '展开简介'}</span>
                    {overviewExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
            )}

            {displayCredits.length > 0 && (
              <div className="mt-5">
                <h2 className="mb-3 text-[13px] font-semibold text-[#F5F5F7]">演职人员</h2>
                <div className="zf-no-scrollbar -mx-4 flex gap-3.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
                  {displayCredits.map((person) => {
                    const grad = getAvatarGradient(person.name);
                    return (
                      <div key={`${person.person_id}-${person.role}`} className="flex w-[68px] flex-shrink-0 flex-col items-center text-center">
                        <div className="h-12 w-12 overflow-hidden rounded-full bg-[#181A22] ring-1 ring-white/10">
                          <ResilientImage
                            candidates={buildImageCandidates(person.avatar_url, null, 160)}
                            alt={person.name}
                            className="h-full w-full object-cover"
                            fallback={
                              <div className={`flex h-full w-full items-center justify-center bg-gradient-to-br ${grad} text-xs font-semibold text-white/90`}>
                                {person.name.slice(0, 1)}
                              </div>
                            }
                          />
                        </div>
                        <span className="mt-1.5 w-full truncate text-[11px] font-medium text-[#E5E5EA]">{person.name}</span>
                        <span className="w-full truncate text-[10px] text-[#71717A]">
                          {person.role === 'director' ? '导演' : person.character_name || (person.role === 'writer' ? '编剧' : '演员')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Curated More-Like-This Rail (eliminates dead bottom void on movies) */}
        {similarItems.length > 0 && (
          <section className="mt-6 border-t border-white/[0.07] pt-5">
            <div className="mb-3.5 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#F5F5F7]">更多推荐</h2>
              {mediaId && (
                <Link to={`/media/${mediaId}`} className="inline-flex items-center gap-0.5 text-xs font-medium text-[#8E8E93] hover:text-[#F5F5F7]">
                  作品详情
                  <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
            <div className="zf-no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
              {similarItems.map((item) => (
                <div key={item.id} className="w-[116px] flex-shrink-0 sm:w-[146px]">
                  <PosterMediaCard item={item} compact />
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
