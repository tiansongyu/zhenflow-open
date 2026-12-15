export type PersistedAspectMode = 'contain' | 'cover' | 'fill' | '16:9' | '4:3' | '21:9';
export type PersistedSubFontSize = 'sm' | 'md' | 'lg' | 'xl';
export type PersistedSubColor = 'white' | 'amber' | 'cyan';
export type PersistedSubBg = 'none' | 'semi' | 'solid';
export type PersistedSubPos = 'low' | 'mid' | 'high';

export interface PlayerPrefs {
  volume: number;
  muted: boolean;
  playbackRate: number;
  aspectMode: PersistedAspectMode;
  subFontSize: PersistedSubFontSize;
  subColor: PersistedSubColor;
  subBg: PersistedSubBg;
  subPos: PersistedSubPos;
  subOffsetSec: number;
  skipIntroSec: number;
}

export const DEFAULT_PLAYER_PREFS: PlayerPrefs = {
  volume: 1,
  muted: false,
  playbackRate: 1,
  aspectMode: 'contain',
  subFontSize: 'md',
  subColor: 'white',
  subBg: 'semi',
  subPos: 'low',
  subOffsetSec: 0,
  skipIntroSec: 90,
};

const STORAGE_KEY = 'zf_player_prefs_v1';

const VALID_ASPECTS: ReadonlySet<string> = new Set(['contain', 'cover', 'fill', '16:9', '4:3', '21:9']);
const VALID_SUB_SIZES: ReadonlySet<string> = new Set(['sm', 'md', 'lg', 'xl']);
const VALID_SUB_COLORS: ReadonlySet<string> = new Set(['white', 'amber', 'cyan']);
const VALID_SUB_BGS: ReadonlySet<string> = new Set(['none', 'semi', 'solid']);
const VALID_SUB_POS: ReadonlySet<string> = new Set(['low', 'mid', 'high']);

export function sanitizePlayerPrefs(raw: Partial<PlayerPrefs> | null | undefined): PlayerPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PLAYER_PREFS };
  const vol = typeof raw.volume === 'number' && Number.isFinite(raw.volume)
    ? Math.max(0, Math.min(1, Math.round(raw.volume * 100) / 100))
    : DEFAULT_PLAYER_PREFS.volume;
  const rate = typeof raw.playbackRate === 'number' && Number.isFinite(raw.playbackRate)
    ? Math.max(0.5, Math.min(3, raw.playbackRate))
    : DEFAULT_PLAYER_PREFS.playbackRate;
  const subOffset = typeof raw.subOffsetSec === 'number' && Number.isFinite(raw.subOffsetSec)
    ? Math.max(-30, Math.min(30, Math.round(raw.subOffsetSec * 10) / 10))
    : DEFAULT_PLAYER_PREFS.subOffsetSec;
  const skipIntro = typeof raw.skipIntroSec === 'number' && Number.isFinite(raw.skipIntroSec)
    ? Math.max(30, Math.min(180, Math.round(raw.skipIntroSec)))
    : DEFAULT_PLAYER_PREFS.skipIntroSec;

  return {
    volume: vol,
    muted: Boolean(raw.muted),
    playbackRate: rate,
    aspectMode: VALID_ASPECTS.has(String(raw.aspectMode))
      ? (raw.aspectMode as PersistedAspectMode)
      : DEFAULT_PLAYER_PREFS.aspectMode,
    subFontSize: VALID_SUB_SIZES.has(String(raw.subFontSize))
      ? (raw.subFontSize as PersistedSubFontSize)
      : DEFAULT_PLAYER_PREFS.subFontSize,
    subColor: VALID_SUB_COLORS.has(String(raw.subColor))
      ? (raw.subColor as PersistedSubColor)
      : DEFAULT_PLAYER_PREFS.subColor,
    subBg: VALID_SUB_BGS.has(String(raw.subBg))
      ? (raw.subBg as PersistedSubBg)
      : DEFAULT_PLAYER_PREFS.subBg,
    subPos: VALID_SUB_POS.has(String(raw.subPos))
      ? (raw.subPos as PersistedSubPos)
      : DEFAULT_PLAYER_PREFS.subPos,
    subOffsetSec: subOffset,
    skipIntroSec: skipIntro,
  };
}

export function loadPlayerPrefs(): PlayerPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PLAYER_PREFS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PLAYER_PREFS };
    return sanitizePlayerPrefs(JSON.parse(raw) as Partial<PlayerPrefs>);
  } catch {
    return { ...DEFAULT_PLAYER_PREFS };
  }
}

export function savePlayerPrefs(patch: Partial<PlayerPrefs>): PlayerPrefs {
  const merged = sanitizePlayerPrefs({ ...loadPlayerPrefs(), ...patch });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    } catch {
      /* ignore quota/private-mode errors */
    }
  }
  return merged;
}

/**
 * Show floating "Next Episode" prompt during the final 20s of a regular episode
 * (only when duration >= 3 min so trailers/clips aren't interrupted immediately).
 */
export const NEXT_EPISODE_LEAD_SEC = 20;

export function shouldShowNextEpisodeOverlay(input: {
  currentSec: number;
  durationSec: number;
  hasNextEpisode: boolean;
  dismissed: boolean;
  hasCountdown: boolean;
}): boolean {
  const { currentSec, durationSec, hasNextEpisode, dismissed, hasCountdown } = input;
  if (!hasNextEpisode || dismissed || hasCountdown) return false;
  if (!Number.isFinite(durationSec) || !Number.isFinite(currentSec) || durationSec < 180) return false;
  const remaining = durationSec - currentSec;
  return remaining <= NEXT_EPISODE_LEAD_SEC && remaining > 0.5;
}

/**
 * Determines whether auto-skip intro should fire at the opening of an episode
 * when the user enabled `auto_skip_intro` in preferences.
 */
export function shouldAutoSkipIntro(input: {
  enabled: boolean;
  isEpisodic: boolean;
  alreadySkipped: boolean;
  currentSec: number;
  durationSec: number;
  skipIntroSec: number;
}): boolean {
  const { enabled, isEpisodic, alreadySkipped, currentSec, durationSec, skipIntroSec } = input;
  if (!enabled || !isEpisodic || alreadySkipped) return false;
  if (!Number.isFinite(durationSec) || durationSec < 300) return false;
  if (skipIntroSec <= 0 || skipIntroSec >= durationSec - 60) return false;
  return currentSec >= 0 && currentSec < 12;
}

/**
 * Web player subtitles are OFF by default across all devices; users opt in explicitly
 * from the subtitle menu (Quark, HLS embedded, online, or local SRT/VTT/ASS tracks).
 */
export function shouldAutoEnableSubtitle(_input: {
  userDisabled: boolean;
  activeSubId: string | null;
  hasQuarkSub: boolean;
}): boolean {
  return false;
}

/**
 * Determines whether buffered readiness (`canplay` / `loadeddata` / `seeked`) should
 * automatically start/resume playback without forcing the user to manually click Play.
 */
export function shouldAttemptAutoPlay(input: {
  userPaused: boolean;
  isPaused: boolean;
  isEnded: boolean;
  isUserSeeking: boolean;
}): boolean {
  if (input.userPaused || input.isEnded || input.isUserSeeking) return false;
  return input.isPaused;
}

/**
 * Resolves initial player volume & mute state when opening a video:
 * - On mobile (iOS / iPadOS / Android), ALWAYS starts at 100% volume (`volume = 1`) and unmuted
 *   (`muted = false`), ignoring any previously persisted mute/low volume.
 * - On desktop, respects the user's persisted volume and mute preferences.
 */
export function resolveInitialAudioState(
  prefs: Pick<PlayerPrefs, 'volume' | 'muted'>,
  isMobile: boolean,
): { volume: number; muted: boolean } {
  if (isMobile) {
    return { volume: 1, muted: false };
  }
  const vol = Number.isFinite(prefs.volume) ? Math.max(0, Math.min(1, prefs.volume)) : 1;
  return { volume: vol, muted: Boolean(prefs.muted) };
}

/**
 * Mobile devices must NEVER silently downgrade unmuted playback to muted autoplay.
 */
export function shouldAllowMutedAutoplayFallback(isMobile: boolean): boolean {
  return !isMobile;
}

/**
 * Computes scrubbed timestamp for desktop hover preview on the progress bar.
 */
export function computeHoverTimeSec(ratio: number, durationSec: number): number | null {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(ratio)) return null;
  const clamped = Math.max(0, Math.min(1, ratio));
  return Math.round(clamped * durationSec);
}

export const DEFAULT_HOT_SEARCH_TERMS = [
  '瑞克和莫蒂',
  '猫和老鼠',
  '庆余年',
  '黑镜',
  '三体',
  '绝命毒师',
  '进击的巨人',
  '葬送的芙莉莲',
  '盗梦空间',
  '星际穿越',
  '千与千寻',
  '让子弹飞',
];

function nextCryptoUnitFloat(): number {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return buf[0] / 0x1_0000_0000;
  }
  return Math.random();
}

function normalizeHotTitleDedupKey(title: string): string {
  return title
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*(?:第\s*[一二三四五六七八九十百千万\d]+\s*季|Season\s*\d+|S\d+)\s*$/i, '')
    .trim()
    .toLowerCase();
}

/**
 * Unbiased Fisher-Yates random sample of search terms with base-title deduplication
 * (prevents multiple seasons of the same series from crowding a single random batch).
 */
export function pickRandomHotSearchTerms(
  titles: readonly string[],
  limit = 12,
  random: () => number = nextCryptoUnitFloat,
): string[] {
  if (limit <= 0) return [];
  const pool: string[] = [];
  const seen = new Set<string>();
  for (const raw of titles) {
    const title = raw?.trim();
    if (!title) continue;
    const key = normalizeHotTitleDedupKey(title) || title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    pool.push(title);
  }
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const r = Math.min(0.999999999999, Math.max(0, random()));
    const j = Math.floor(r * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.slice(0, limit);
}
