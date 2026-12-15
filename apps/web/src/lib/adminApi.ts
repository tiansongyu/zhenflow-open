export interface AdminActor {
  username: string;
  display_name: string;
  source: string;
  actor_user_id: string | null;
}

export interface AdminOverviewStats {
  total_users: number;
  active_users: number;
  disabled_users: number;
  admin_users: number;
  active_sessions: number;
  online_users: number;
  online_sessions: number;
  dau_users: number;
  total_cloud_accounts: number;
  active_cloud_accounts: number;
  vip_cloud_accounts: number;
  total_sandbox_bytes: number;
  total_watch_history: number;
  total_watchlist: number;
  total_media: number;
  total_sources: number;
}

export interface DeviceCountRow {
  device_type: string;
  online_count: number;
  active_count: number;
  total_count: number;
}

export interface AdminUserListItem {
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  active_session_count: number;
  total_session_count: number;
  cloud_account_count: number;
  has_vip_quark: boolean;
  sandbox_used_bytes: number;
  watch_history_count: number;
  watchlist_count: number;
}

export interface AdminUserRecord {
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminUserPreferences {
  preferred_region: string;
  preferred_locale: string;
  prefer_quark_first: boolean;
  auto_skip_intro: boolean;
  updated_at: string;
}

export interface AdminSessionDto {
  id: string;
  user_id: string;
  username: string;
  display_name: string;
  device_name: string;
  device_type: string;
  ip_address: string | null;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string;
  created_at: string;
  is_active: boolean;
  is_online: boolean;
}

export interface AdminCloudAccountDto {
  id: string;
  user_id: string;
  username: string;
  display_name: string;
  provider_type: string;
  account_hint: string | null;
  is_vip: boolean;
  pinned_user_agent: string;
  sandbox_dir_fid: string | null;
  sandbox_quota_bytes: number;
  sandbox_used_bytes: number;
  cached_transfer_count: number;
  auth_status: 'active' | 'reauth_required' | 'revoked' | string;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminSharedQuarkStatus {
  enabled: boolean;
  owner_user_id: string | null;
  owner_username: string | null;
  owner_display_name: string | null;
  active_channels: number;
  has_tv: boolean;
  has_web: boolean;
  is_vip: boolean;
  updated_at: string | null;
}

export interface AdminTransferDto {
  id: string;
  cloud_account_id: string;
  source_id: string;
  source_name: string | null;
  media_title: string | null;
  sandbox_dir_fid: string;
  saved_video_fid: string;
  file_size_bytes: number;
  last_accessed_at: string;
  created_at: string;
}

export interface AdminHistoryDto {
  id: string;
  media_id: string;
  media_title: string;
  poster_url: string | null;
  playable_item_id: string;
  season_number: number;
  episode_number: number;
  episode_title: string | null;
  source_tier: string | null;
  position_ms: number;
  duration_ms: number | null;
  device_type: string;
  watched_at: string;
}

export interface AdminWatchlistDto {
  media_id: string;
  media_title: string;
  poster_url: string | null;
  kind: string;
  release_year: number | null;
  list_status: 'want_to_watch' | 'watching' | 'watched';
  added_at: string;
  updated_at: string;
}

export interface AdminAuditEventDto {
  id: string;
  actor_user_id: string | null;
  actor_username: string | null;
  action: string;
  object_type: string;
  object_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminOverviewResponse {
  stats: AdminOverviewStats;
  device_breakdown: DeviceCountRow[];
  recent_users: AdminUserListItem[];
  recent_audits: AdminAuditEventDto[];
}

export interface AdminGuestVisitDto {
  visit_started_at: string;
  last_seen_at: string;
  previous_seen_at: string | null;
  online: boolean;
}

export interface AdminGuestsResponse {
  online_guests: number;
  dau_guests: number;
  recent_guests: AdminGuestVisitDto[];
}

export interface AdminUserDetailResponse {
  user: AdminUserRecord;
  preferences: AdminUserPreferences | null;
  sessions: AdminSessionDto[];
  cloud_accounts: AdminCloudAccountDto[];
  transfers: AdminTransferDto[];
  watch_history: AdminHistoryDto[];
  watchlist: AdminWatchlistDto[];
  audit_events: AdminAuditEventDto[];
}

const ADMIN_TOKEN_KEY = 'zf_admin_token';

export class AdminApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getStoredAdminToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredAdminToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token);
    else localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const token = getStoredAdminToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (resp.status === 204) {
    return undefined as T;
  }

  let body: unknown = null;
  const ct = resp.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    body = await resp.json().catch(() => null);
  } else {
    body = await resp.text().catch(() => null);
  }

  if (!resp.ok) {
    const msg =
      (typeof body === 'object' &&
        body !== null &&
        ('message' in body
          ? String((body as { message?: unknown }).message)
          : 'error' in body
            ? String((body as { error?: unknown }).error)
            : null)) ||
      (typeof body === 'string' && body.trim()) ||
      `请求失败 (${resp.status})`;
    throw new AdminApiError(resp.status, msg);
  }

  return body as T;
}

export const adminApi = {
  async login(username: string, password: string) {
    const res = await adminRequest<{ admin: AdminActor; token: string }>(
      '/api/v1/admin/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
    );
    setStoredAdminToken(res.token);
    return res;
  },

  async logout() {
    try {
      await adminRequest<void>('/api/v1/admin/auth/logout', { method: 'POST' });
    } finally {
      setStoredAdminToken(null);
    }
  },

  async me() {
    return adminRequest<{ admin: AdminActor }>('/api/v1/admin/auth/me');
  },

  async getOverview() {
    return adminRequest<AdminOverviewResponse>('/api/v1/admin/overview');
  },

  async getGuests() {
    return adminRequest<AdminGuestsResponse>('/api/v1/admin/guests');
  },

  async listUsers(params: { q?: string; role?: string; status?: string; limit?: number; offset?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.role && params.role !== 'all') qs.set('role', params.role);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const qstr = qs.toString();
    return adminRequest<{ users: AdminUserListItem[]; total: number }>(
      `/api/v1/admin/users${qstr ? `?${qstr}` : ''}`,
    );
  },

  async createUser(payload: {
    username: string;
    password: string;
    display_name?: string;
    role: 'admin' | 'member';
    status: 'active' | 'disabled';
    avatar_color?: string;
  }) {
    return adminRequest<{ id: string; username: string }>('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getUserDetail(userId: string) {
    return adminRequest<AdminUserDetailResponse>(`/api/v1/admin/users/${encodeURIComponent(userId)}`);
  },

  async updateUser(
    userId: string,
    payload: {
      username?: string;
      display_name?: string;
      avatar_color?: string;
      role?: 'admin' | 'member';
      status?: 'active' | 'disabled';
      preferred_region?: string;
      preferred_locale?: string;
      prefer_quark_first?: boolean;
      auto_skip_intro?: boolean;
    },
  ) {
    return adminRequest<{ user: AdminUserRecord }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },

  async resetUserPassword(userId: string, new_password: string, revoke_sessions = true) {
    return adminRequest<{ ok: boolean; revoked_sessions: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ new_password, revoke_sessions }),
      },
    );
  },

  async deleteUser(userId: string) {
    return adminRequest<void>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  },

  async listSessions(params: { q?: string; active_only?: boolean; online_only?: boolean } = {}) {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.active_only) qs.set('active_only', 'true');
    if (params.online_only) qs.set('online_only', 'true');
    const qstr = qs.toString();
    return adminRequest<{ sessions: AdminSessionDto[] }>(
      `/api/v1/admin/sessions${qstr ? `?${qstr}` : ''}`,
    );
  },

  async revokeSession(sessionId: string) {
    return adminRequest<void>(`/api/v1/admin/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  async revokeAllUserSessions(userId: string) {
    return adminRequest<{ revoked_count: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions`,
      { method: 'DELETE' },
    );
  },

  async listCloudAccounts() {
    return adminRequest<{
      accounts: AdminCloudAccountDto[];
      shared_default: AdminSharedQuarkStatus;
    }>('/api/v1/admin/cloud-accounts');
  },

  async setSharedQuarkDefault(ownerUserId: string | null) {
    return adminRequest<{ shared_default: AdminSharedQuarkStatus }>(
      '/api/v1/admin/cloud-accounts/shared-default',
      {
        method: 'PUT',
        body: JSON.stringify({ owner_user_id: ownerUserId }),
      },
    );
  },

  async keepaliveAllCloudAccounts() {
    return adminRequest<{ alive: number; expired: number; transient: number }>(
      '/api/v1/admin/cloud-accounts/keepalive-all',
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  async refreshCloudAccount(accountId: string) {
    return adminRequest<{ status: string }>(
      `/api/v1/admin/cloud-accounts/${encodeURIComponent(accountId)}/refresh`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  async updateCloudAccount(
    accountId: string,
    payload: { sandbox_quota_bytes?: number; auth_status?: string },
  ) {
    return adminRequest<{ ok: boolean }>(
      `/api/v1/admin/cloud-accounts/${encodeURIComponent(accountId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },

  async deleteCloudAccount(accountId: string) {
    return adminRequest<void>(`/api/v1/admin/cloud-accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
  },

  async purgeUserSandbox(userId: string) {
    return adminRequest<{ purged_count: number; freed_bytes: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/cloud-sandbox/purge`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  async clearUserHistory(userId: string) {
    return adminRequest<{ deleted_history: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/history`,
      { method: 'DELETE' },
    );
  },

  async deleteUserHistoryItem(userId: string, historyId: string) {
    return adminRequest<void>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/history/${encodeURIComponent(historyId)}`,
      { method: 'DELETE' },
    );
  },

  async updateUserWatchlist(
    userId: string,
    mediaId: string,
    list_status: 'want_to_watch' | 'watching' | 'watched',
  ) {
    return adminRequest<{ ok: boolean }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/watchlist/${encodeURIComponent(mediaId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ list_status }),
      },
    );
  },

  async deleteUserWatchlistItem(userId: string, mediaId: string) {
    return adminRequest<void>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/watchlist/${encodeURIComponent(mediaId)}`,
      { method: 'DELETE' },
    );
  },

  async listAuditLogs(limit = 100) {
    return adminRequest<{ audit_logs: AdminAuditEventDto[] }>(
      `/api/v1/admin/audit-logs?limit=${limit}`,
    );
  },

  async listShareBindings(params: { status?: string; q?: string; limit?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.limit) qs.set('limit', String(params.limit));
    const qstr = qs.toString();
    return adminRequest<AdminShareBindingsResponse>(
      `/api/v1/admin/share-bindings${qstr ? `?${qstr}` : ''}`,
    );
  },

  async updateShareBinding(
    bindingId: string,
    payload: { status: 'pinned' | 'active' | 'rejected'; reject_reason?: string },
  ) {
    return adminRequest<{ ok: boolean; status: string; affected_sources: number }>(
      `/api/v1/admin/share-bindings/${encodeURIComponent(bindingId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },

  async deleteShareBinding(bindingId: string) {
    return adminRequest<{ ok: boolean }>(
      `/api/v1/admin/share-bindings/${encodeURIComponent(bindingId)}`,
      { method: 'DELETE' },
    );
  },

  async listSourceReports(limit = 60) {
    return adminRequest<AdminSourceReportDto[]>(
      `/api/v1/admin/source-reports?limit=${limit}`,
    );
  },

  async auditDirtySources(dryRun: boolean) {
    return adminRequest<DirtySourceAuditReport>('/api/v1/admin/sources/audit-dirty', {
      method: 'POST',
      body: JSON.stringify({ dry_run: dryRun }),
    });
  },
};

export interface AdminShareBindingDto {
  id: string;
  media_id: string;
  media_title: string;
  media_kind: string;
  release_year?: number | null;
  season_number: number;
  share_pwd_id: string;
  share_title: string;
  source_provider: string;
  match_score: number;
  coverage_ratio: number;
  matched_episodes: number;
  expected_episodes: number;
  median_file_bytes: number;
  status: 'pinned' | 'active' | 'rejected';
  reject_reason?: string | null;
  report_count: number;
  expires_at?: string | null;
  updated_at: string;
}

export interface AdminShareBindingsResponse {
  stats: {
    total: number;
    pinned: number;
    active: number;
    rejected: number;
    total_reports: number;
  };
  items: AdminShareBindingDto[];
}

export interface AdminSourceReportDto {
  id: string;
  media_id: string;
  media_title: string;
  source_tier: string;
  source_key: string;
  raw_source_name: string;
  reason: string;
  status: string;
  reporter_username?: string | null;
  created_at: string;
}

export interface DirtySourceSample {
  source_id: string;
  media_id: string;
  media_title: string;
  season_number: number;
  episode_number: number;
  protocol: string;
  raw_source_name: string;
  share_title?: string | null;
  share_pwd_id?: string | null;
  file_size_bytes?: number | null;
  reason: string;
}

export interface DirtySourceAuditReport {
  dry_run: boolean;
  scanned: number;
  dirty_count: number;
  disabled_count: number;
  rejected_bindings_count: number;
  by_reason: Record<string, number>;
  samples: DirtySourceSample[];
}
