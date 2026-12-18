import type {
  AuthMethodsResponse,
  AuthResponse,
  CatalogResponse,
  ClientCaps,
  CloudAccountSummary,
  HomeResponse,
  ItemSourcesResponse,
  ItemSubtitlesResponse,
  MediaDetail,
  MediaItemsResponse,
  MeProfile,
  PlaybackPlan,
  ProgressResponse,
  QuarkProviderType,
  QuarkQrPollResponse,
  QuarkQrStartResponse,
  RegistryEntry,
  SandboxPurgeResponse,
  SearchHistoryEntry,
  SearchHistoryListResponse,
  SearchResponse,
  SendSmsCodeResponse,
  SmsAuthResponse,
  SuggestItem,
  UserPreferences,
  UserSessionDto,
  WatchHistoryEntry,
  WatchlistItem,
  WatchlistStatus,
} from '../types/api';
import {
  DEFAULT_EPISODE_PAGE_SIZE,
  EpisodePageStore,
  episodePageStore,
  type EpisodeSortOrder,
} from './episodes';
import { filterSourcesForDevice, isMobileWebDevice } from './playbackAccel';
import type { GuestMergePayload } from './guestStore';

const TOKEN_STORAGE_KEY = 'zf_access_token_cache';
const REFRESH_STORAGE_KEY = 'zf_refresh_token_cache';

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let accessTokenCache: string | null =
  typeof window !== 'undefined' ? window.sessionStorage.getItem(TOKEN_STORAGE_KEY) : null;
let refreshTokenCache: string | null =
  typeof window !== 'undefined' ? window.sessionStorage.getItem(REFRESH_STORAGE_KEY) : null;

let unauthorizedHandler: (() => void) | null = null;
let refreshPromise: Promise<boolean> | null = null;

export function setAuthTokens(accessToken: string | null, refreshToken?: string | null) {
  accessTokenCache = accessToken;
  if (typeof window !== 'undefined') {
    if (accessToken) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, accessToken);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    if (refreshToken !== undefined) {
      refreshTokenCache = refreshToken;
      if (refreshToken) {
        window.sessionStorage.setItem(REFRESH_STORAGE_KEY, refreshToken);
      } else {
        window.sessionStorage.removeItem(REFRESH_STORAGE_KEY);
      }
    }
  }
}

export function onUnauthorized(handler: () => void) {
  unauthorizedHandler = handler;
}

async function tryRefreshToken(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(refreshTokenCache ? { refresh_token: refreshTokenCache } : {}),
      });
      if (!res.ok) {
        setAuthTokens(null, null);
        return false;
      }
      const data = (await res.json()) as AuthResponse;
      if (data.access_token) {
        setAuthTokens(data.access_token, data.refresh_token);
      }
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function request<T>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean; skipUnauthorizedCallback?: boolean } = {},
): Promise<T> {
  const { skipAuthRefresh, skipUnauthorizedCallback, headers: customHeaders, ...rest } = options;
  const headers = new Headers(customHeaders);
  if (rest.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (accessTokenCache && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessTokenCache}`);
  }

  const res = await fetch(path, {
    ...rest,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && !skipAuthRefresh && !path.startsWith('/api/v1/auth/')) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return request<T>(path, { ...options, skipAuthRefresh: true });
    }
    setAuthTokens(null, null);
    if (!skipUnauthorizedCallback) {
      unauthorizedHandler?.();
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const message =
      (errObj?.message as string) ||
      (errObj?.error as string) ||
      (typeof parsed === 'string' && parsed) ||
      `请求失败 (${res.status})`;
    throw new ApiError(res.status, message, errObj?.code as string | undefined, parsed);
  }

  return parsed as T;
}

export const api = {
  // 1. Auth & Account
  async register(payload: { username: string; password: string; display_name?: string }) {
    const res = await request<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setAuthTokens(res.access_token, res.refresh_token);
    return res;
  },

  async login(payload: { username: string; password: string; device_name?: string }) {
    const res = await request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        device_name: payload.device_name || navigator.userAgent.slice(0, 64),
        device_type: 'web',
      }),
    });
    setAuthTokens(res.access_token, res.refresh_token);
    return res;
  },

  async getAuthMethods(): Promise<AuthMethodsResponse> {
    return request<AuthMethodsResponse>('/api/v1/auth/methods', {
      skipAuthRefresh: true,
      skipUnauthorizedCallback: true,
    });
  },

  async sendSmsCode(phone: string): Promise<SendSmsCodeResponse> {
    return request<SendSmsCodeResponse>('/api/v1/auth/sms/send', {
      method: 'POST',
      body: JSON.stringify({ phone }),
      skipAuthRefresh: true,
      skipUnauthorizedCallback: true,
    });
  },

  async loginWithSms(payload: { phone: string; code: string; device_name?: string }) {
    const res = await request<SmsAuthResponse>('/api/v1/auth/sms/login', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        device_name: payload.device_name || navigator.userAgent.slice(0, 64),
        device_type: 'web',
      }),
      skipAuthRefresh: true,
      skipUnauthorizedCallback: true,
    });
    setAuthTokens(res.access_token, res.refresh_token);
    return res;
  },

  async logout() {
    try {
      await request<void>('/api/v1/auth/logout', { method: 'POST', skipAuthRefresh: true });
    } finally {
      setAuthTokens(null, null);
    }
  },

  async getMe(): Promise<MeProfile> {
    const raw = await request<Record<string, unknown>>('/api/v1/me', {
      skipUnauthorizedCallback: true,
    });
    if (raw && typeof raw === 'object' && 'user' in raw && raw.user && typeof raw.user === 'object') {
      const userObj = raw.user as Record<string, unknown>;
      return {
        ...(userObj as unknown as MeProfile),
        phone_masked: (raw.phone_masked as string | null | undefined) ?? undefined,
        preferences: raw.preferences as UserPreferences | undefined,
        cloud_accounts: raw.cloud_accounts as CloudAccountSummary[] | undefined,
      };
    }
    return raw as unknown as MeProfile;
  },

  async mergeGuestData(payload: GuestMergePayload): Promise<{
    merged_watchlist: number;
    merged_progress: number;
    merged_history: number;
    merged_search_history: number;
    preferences_applied: boolean;
  }> {
    return request('/api/v1/me/merge-guest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async updateProfile(patch: { display_name?: string; avatar_color?: string }) {
    return request<MeProfile>('/api/v1/me', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  async changePassword(current_password: string, new_password: string) {
    return request<void>('/api/v1/me/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    });
  },

  async getPreferences() {
    return request<UserPreferences>('/api/v1/me/preferences');
  },

  async updatePreferences(patch: Partial<UserPreferences>) {
    return request<UserPreferences>('/api/v1/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  async getSessions(): Promise<UserSessionDto[]> {
    const raw = await request<UserSessionDto[] | { sessions?: UserSessionDto[]; items?: UserSessionDto[] }>(
      '/api/v1/me/sessions',
    );
    if (Array.isArray(raw)) return raw;
    return raw.sessions ?? raw.items ?? [];
  },

  async revokeSession(id: string) {
    return request<void>(`/api/v1/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Watchlist, History, Progress
  async getWatchlist(): Promise<WatchlistItem[]> {
    const raw = await request<{ items: Array<WatchlistItem | { media: WatchlistItem; list_status: WatchlistStatus; added_at?: string; updated_at?: string }> }>(
      '/api/v1/me/watchlist',
    );
    return (raw.items ?? []).map((entry) => {
      if ('media' in entry && entry.media) {
        return {
          ...entry.media,
          list_status: entry.list_status,
          added_at: entry.added_at,
          updated_at: entry.updated_at,
        };
      }
      return entry as WatchlistItem;
    });
  },

  async upsertWatchlist(mediaId: string, list_status: WatchlistStatus) {
    return request<unknown>(`/api/v1/me/watchlist/${encodeURIComponent(mediaId)}`, {
      method: 'PUT',
      body: JSON.stringify({ list_status }),
    });
  },

  async removeWatchlist(mediaId: string) {
    return request<void>(`/api/v1/me/watchlist/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
    });
  },

  async getHistory(limit = 50): Promise<WatchHistoryEntry[]> {
    const res = await request<{ items: WatchHistoryEntry[] }>(`/api/v1/me/history?limit=${limit}`);
    return res.items ?? [];
  },

  async deleteHistoryEntry(id: string) {
    return request<void>(`/api/v1/me/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async clearHistory() {
    return request<void>('/api/v1/me/history', { method: 'DELETE' });
  },

  async getSearchHistory(limit = 200, offset = 0): Promise<SearchHistoryListResponse> {
    const qs = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    return request<SearchHistoryListResponse>(`/api/v1/me/search-history?${qs.toString()}`);
  },

  async addSearchHistory(query: string): Promise<SearchHistoryEntry> {
    return request<SearchHistoryEntry>('/api/v1/me/search-history', {
      method: 'POST',
      body: JSON.stringify({ query }),
    });
  },

  async deleteSearchHistoryEntry(id: string) {
    return request<void>(`/api/v1/me/search-history/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async clearSearchHistory() {
    return request<void>('/api/v1/me/search-history', { method: 'DELETE' });
  },

  async reportProgress(
    itemId: string,
    payload: {
      position_ms: number;
      duration_ms: number;
      source_id?: string;
      revision?: number;
      client_request_id?: string;
    },
    options?: { keepalive?: boolean },
  ): Promise<ProgressResponse | undefined> {
    const url = `/api/v1/me/progress/${encodeURIComponent(itemId)}`;
    const body = JSON.stringify({
      ...payload,
      device_type: 'web',
    });

    if (options?.keepalive) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (accessTokenCache) {
        headers.Authorization = `Bearer ${accessTokenCache}`;
      }
      const sendViaBeacon = () => {
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          try {
            navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
          } catch { /* ignore */ }
        }
      };
      try {
        // Initiate synchronously so the browser preserves the request across tab close / pagehide.
        void fetch(url, {
          method: 'PUT',
          headers,
          body,
          credentials: 'include',
          keepalive: true,
        }).catch(() => {
          sendViaBeacon();
        });
      } catch {
        sendViaBeacon();
      }
      return undefined;
    }

    return request<ProgressResponse>(url, {
      method: 'PUT',
      body,
    });
  },

  // 2. Quark Cloud BYOA
  async startQuarkQr(provider_type: QuarkProviderType) {
    return request<QuarkQrStartResponse>('/api/v1/me/cloud/quark/qr/start', {
      method: 'POST',
      body: JSON.stringify({ provider_type }),
    });
  },

  async pollQuarkQr(sessionId: string) {
    return request<QuarkQrPollResponse>(`/api/v1/me/cloud/quark/qr/${encodeURIComponent(sessionId)}`);
  },

  async confirmQuarkQrDemo(sessionId: string) {
    return request<QuarkQrPollResponse>(
      `/api/v1/me/cloud/quark/qr/${encodeURIComponent(sessionId)}/confirm-demo`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  async bindQuarkCookie(cookie: string, provider_type: QuarkProviderType) {
    return request<{ account?: CloudAccountSummary }>('/api/v1/me/cloud/quark/cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie, provider_type }),
    });
  },

  async getCloudAccounts(): Promise<CloudAccountSummary[]> {
    const res = await request<{ accounts: CloudAccountSummary[] }>('/api/v1/me/cloud/accounts');
    return res.accounts ?? [];
  },

  async getSharedQuarkStatus(): Promise<{
    enabled: boolean;
    is_vip: boolean;
    has_tv: boolean;
    has_web: boolean;
  }> {
    return request<{
      enabled: boolean;
      is_vip: boolean;
      has_tv: boolean;
      has_web: boolean;
    }>('/api/v1/cloud/shared-status', {
      skipAuthRefresh: true,
      skipUnauthorizedCallback: true,
    });
  },

  async refreshQuarkAccounts(): Promise<CloudAccountSummary[]> {
    const res = await request<{ accounts: CloudAccountSummary[] }>('/api/v1/me/cloud/quark/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return res.accounts ?? [];
  },

  async purgeQuarkSandbox() {
    return request<SandboxPurgeResponse>('/api/v1/me/cloud/quark/sandbox/purge', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async unbindCloudAccount(providerType: string) {
    return request<void>(`/api/v1/me/cloud/accounts/${encodeURIComponent(providerType)}`, {
      method: 'DELETE',
    });
  },

  // 3. Home, Catalog, Search, Media, Playback
  async getHome(region = 'US', locale = 'zh-CN', seed?: string) {
    const qs = new URLSearchParams({ region, locale });
    if (seed) qs.set('seed', seed);
    return request<HomeResponse>(`/api/v1/home?${qs.toString()}`);
  },

  async getCatalog(params: {
    category?: string;
    region?: string;
    genre?: string;
    year?: string;
    platform?: string;
    playable_only?: boolean;
    sort?: string;
    seed?: string;
    limit?: number;
    offset?: number;
  }) {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.region && params.region !== 'all') qs.set('region', params.region);
    if (params.genre && params.genre !== 'all') qs.set('genre', params.genre);
    if (params.year) qs.set('year', params.year);
    if (params.platform) qs.set('platform', params.platform);
    if (params.playable_only !== undefined) qs.set('playable_only', String(params.playable_only));
    if (params.sort) qs.set('sort', params.sort);
    if (params.seed) qs.set('seed', params.seed);
    qs.set('limit', String(params.limit ?? 24));
    qs.set('offset', String(params.offset ?? 0));
    return request<CatalogResponse>(`/api/v1/catalog?${qs.toString()}`);
  },

  async searchSuggest(
    q: string,
    locale = 'zh-CN',
    signal?: AbortSignal,
  ): Promise<{ query: string; suggestions: SuggestItem[] }> {
    const qs = new URLSearchParams({ q, locale });
    return request<{ query: string; suggestions: SuggestItem[] }>(
      `/api/v1/search/suggest?${qs.toString()}`,
      { signal },
    );
  },

  async search(params: {
    q: string;
    category?: string;
    year?: string;
    playable_only?: boolean;
    locale?: string;
  }) {
    const qs = new URLSearchParams({
      q: params.q,
      locale: params.locale ?? 'zh-CN',
    });
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.year) qs.set('year', params.year);
    if (params.playable_only) qs.set('playable_only', 'true');
    return request<SearchResponse>(`/api/v1/search?${qs.toString()}`);
  },

  async getMediaDetail(id: string, locale = 'zh-CN', opts?: { bundle?: boolean }) {
    const qs = new URLSearchParams({ locale });
    if (opts?.bundle) qs.set('bundle', 'true');
    return request<MediaDetail>(`/api/v1/media/${encodeURIComponent(id)}?${qs.toString()}`);
  },

  async getMediaItems(
    id: string,
    params?: {
      season?: number;
      page?: number;
      page_size?: number;
      order?: EpisodeSortOrder;
      q?: string;
      locate_item_id?: string;
      bypassCache?: boolean;
    },
  ) {
    const qs = new URLSearchParams();
    if (params) {
      if (params.season !== undefined && params.season !== null) qs.set('season', String(params.season));
      if (params.page !== undefined) qs.set('page', String(params.page));
      if (params.page_size !== undefined) qs.set('page_size', String(params.page_size));
      if (params.order) qs.set('order', params.order);
      if (params.q && params.q.trim()) qs.set('q', params.q.trim());
      if (params.locate_item_id) qs.set('locate_item_id', params.locate_item_id);
    }

    const canUsePageCache =
      Boolean(params) &&
      !params?.bypassCache &&
      params?.season !== undefined &&
      params?.page !== undefined &&
      !params?.q?.trim() &&
      !params?.locate_item_id;

    const pageSize = params?.page_size ?? DEFAULT_EPISODE_PAGE_SIZE;
    const order: EpisodeSortOrder = params?.order ?? 'asc';
    const cacheKey = canUsePageCache
      ? EpisodePageStore.makeKey(id, params!.season!, params!.page!, pageSize, order)
      : null;

    if (cacheKey) {
      const cached = episodePageStore.get(cacheKey);
      if (cached) return cached;
    }

    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await request<MediaItemsResponse>(`/api/v1/media/${encodeURIComponent(id)}/items${suffix}`);

    // Store every clean 50-episode page in the paginated client store
    if (res.pagination && !params?.q?.trim()) {
      const storeKey = EpisodePageStore.makeKey(
        id,
        res.pagination.season_number,
        res.pagination.page,
        res.pagination.page_size,
        res.pagination.order,
      );
      episodePageStore.set(storeKey, res);
    }
    return res;
  },

  async getItemSources(itemId: string, refresh = false, includePreview = false) {
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', 'true');
    if (includePreview) params.set('include_preview', 'true');
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await request<ItemSourcesResponse>(`/api/v1/items/${encodeURIComponent(itemId)}/sources${qs}`);
    return filterSourcesForDevice(res);
  },

  async reportSource(sourceId: string, reason = 'wrong_match') {
    return request<{
      ok: boolean;
      disabled_sources: number;
      share_pwd_id?: string | null;
      message: string;
    }>(`/api/v1/sources/${encodeURIComponent(sourceId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  async pingGuestActivity(): Promise<number> {
    const headers = new Headers();
    if (accessTokenCache) {
      headers.set('Authorization', `Bearer ${accessTokenCache}`);
    }
    const res = await fetch('/api/v1/guest/activity', {
      method: 'POST',
      headers,
      credentials: 'include',
    });
    return res.status;
  },

  async getItemSubtitles(itemId: string) {
    return request<ItemSubtitlesResponse>(`/api/v1/items/${encodeURIComponent(itemId)}/subtitles`);
  },

  async resolvePlayback(payload: { item_id: string; source_id?: string; caps?: ClientCaps }) {
    const isMobile = isMobileWebDevice();
    const defaultCaps: ClientCaps = isMobile
      ? {
          platform: 'web',
          max_height: 1080,
          video_codecs: ['h264', 'hevc'],
          audio_codecs: ['aac', 'mp3'],
          supports_custom_headers: false,
          supports_external_player: false,
        }
      : {
          platform: 'web',
          max_height: 2160,
          video_codecs: ['h264', 'hevc', 'vp9', 'av1'],
          audio_codecs: ['aac', 'mp3', 'opus'],
          supports_custom_headers: false,
          supports_external_player: true,
        };
    return request<PlaybackPlan>('/api/v1/playback/resolve', {
      method: 'POST',
      body: JSON.stringify({
        item_id: payload.item_id,
        source_id: payload.source_id,
        caps: payload.caps ?? defaultCaps,
      }),
    });
  },

  // 4. Registry & Admin
  async getRegistry(category?: string): Promise<RegistryEntry[]> {
    const qs = category && category !== 'all' ? `?category=${encodeURIComponent(category)}` : '';
    const raw = await request<
      RegistryEntry[] | { entries?: RegistryEntry[]; items?: RegistryEntry[] }
    >(`/api/v1/registry${qs}`);
    if (Array.isArray(raw)) return raw;
    return raw.entries ?? raw.items ?? [];
  },

  async syncRegistry() {
    return request<Record<string, unknown>>('/api/v1/admin/registry/sync', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async updateRegistryStatus(
    id: string,
    review_status: 'pending' | 'approved' | 'disabled' | 'rejected',
  ) {
    return request<RegistryEntry>(`/api/v1/admin/registry/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ review_status }),
    });
  },

  async syncCatalog() {
    return request<Record<string, unknown>>('/api/v1/admin/catalog/sync', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async addAdminSource(payload: {
    playable_item_id: string;
    source_tier: 'quark_premium' | 'standard';
    protocol: string;
    raw_source_name: string;
    quality_label?: string;
    detected_lang_tags?: string[];
    file_size_bytes?: number;
    locator: Record<string, unknown>;
  }) {
    return request<Record<string, unknown>>('/api/v1/admin/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
