export type UserRole = 'admin' | 'member';
export type DeviceType = 'web' | 'switch' | 'desktop_native';
export type MediaKind = 'movie' | 'series';
export type ContentCategory = 'movie' | 'series' | 'anime' | 'variety' | 'documentary';
export type WatchlistStatus = 'want_to_watch' | 'watching' | 'watched';
export type QuarkProviderType = 'quark_web' | 'quark_tv';
export type SourceTier = 'quark_premium' | 'standard';
export type DeliveryMode =
  | 'direct_stream'
  | 'external_player_only'
  | 'bind_quark_required'
  | 'external_platform';

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  role: UserRole;
}

export interface AuthResponse {
  user: AuthUser;
  access_token: string;
  refresh_token: string;
}

export interface AuthMethodsResponse {
  sms_enabled: boolean;
  open_registration: boolean;
  sms_cooldown_secs: number;
  sms_valid_secs: number;
}

export interface SendSmsCodeResponse {
  ok: boolean;
  cooldown_secs: number;
  expires_in_secs: number;
  masked_phone: string;
}

export interface SmsAuthResponse extends AuthResponse {
  is_new_user: boolean;
}

export interface UserPreferences {
  preferred_region: string;
  preferred_locale: string;
  prefer_quark_first: boolean;
  auto_skip_intro: boolean;
}

export interface CloudAccountSummary {
  provider_type: QuarkProviderType | string;
  account_hint: string;
  is_vip: boolean;
  auth_status: 'active' | 'reauth_required' | 'revoked' | string;
  sandbox_dir_fid?: string | null;
  sandbox_quota_bytes: number;
  sandbox_used_bytes: number;
  cached_transfer_count: number;
  last_verified_at?: string | null;
}

export interface MeProfile extends AuthUser {
  phone_masked?: string | null;
  preferences?: UserPreferences;
  cloud_accounts?: CloudAccountSummary[];
}

export interface UserSessionDto {
  id: string;
  device_name: string;
  device_type: DeviceType | string;
  ip_address?: string | null;
  last_used_at: string;
  created_at: string;
  expires_at: string;
  is_current?: boolean;
}

export interface MediaCard {
  id: string;
  kind: MediaKind;
  content_category: ContentCategory | string;
  title: string;
  original_title?: string | null;
  release_year?: number | null;
  overview?: string | null;
  poster_url?: string | null;
  backdrop_url?: string | null;
  douban_rating?: number | null;
  imdb_rating?: number | null;
  vote_average?: number | null;
  runtime_minutes?: number | null;
  genres: string[];
  quark_source_count: number;
  standard_source_count: number;
  platforms: string[];
  main_season_count: number;
  main_episode_count: number;
  watchlist_status?: WatchlistStatus | null;
}

export interface ContinueWatchingItem {
  media_id: string;
  item_id: string;
  kind: MediaKind;
  content_category: ContentCategory | string;
  title: string;
  poster_url?: string | null;
  backdrop_url?: string | null;
  still_url?: string | null;
  season_number: number;
  episode_number: number;
  item_title?: string | null;
  position_ms: number;
  duration_ms?: number | null;
  progress_percent: number;
  last_watched_at: string;
}

export interface WatchHistoryEntry {
  id: string;
  media_id: string;
  item_id: string;
  media_title: string;
  poster_url?: string | null;
  kind: MediaKind;
  season_number: number;
  episode_number: number;
  item_title?: string | null;
  source_tier?: SourceTier | string | null;
  position_ms: number;
  duration_ms?: number | null;
  device_type: DeviceType | string;
  watched_at: string;
}

export interface WatchlistItem extends MediaCard {
  list_status: WatchlistStatus;
  added_at?: string;
  updated_at?: string;
}

export interface HomeSection {
  key: string;
  title: string;
  subtitle?: string | null;
  layout: 'poster' | 'landscape' | string;
  source: string;
  items: MediaCard[];
}

export interface HomeResponse {
  region: string;
  locale: string;
  generated_at: string;
  hero?: MediaCard | null;
  continue_watching: ContinueWatchingItem[];
  watchlist: MediaCard[];
  recent_history: WatchHistoryEntry[];
  sections: HomeSection[];
}

export interface CreditDto {
  person_id: string;
  name: string;
  original_name?: string | null;
  role: 'director' | 'writer' | 'actor' | 'voice_actor' | string;
  character_name?: string | null;
  avatar_url?: string | null;
}

export interface PlatformAvailabilityDto {
  platform_id: number;
  slug: string;
  name: string;
  region: string;
  monetization_type: string;
  landing_url?: string | null;
}

export interface SourceSummary {
  quark_count: number;
  standard_count: number;
}

export interface SourceEditionSummary {
  group: string;
  count: number;
}

export interface RelatedMediaVersionDto {
  id: string;
  kind: MediaKind | string;
  content_category: ContentCategory | string;
  title: string;
  release_year?: number | null;
  version_badge: string;
  source_count: number;
  is_current: boolean;
}

export interface MediaDetail {
  id: string;
  kind: MediaKind;
  content_category: ContentCategory | string;
  title: string;
  original_title?: string | null;
  tagline?: string | null;
  overview?: string | null;
  poster_url?: string | null;
  backdrop_url?: string | null;
  release_year?: number | null;
  runtime_minutes?: number | null;
  origin_countries: string[];
  douban_rating?: number | null;
  imdb_rating?: number | null;
  vote_average?: number | null;
  imdb_id?: string | null;
  awards?: string | null;
  studio?: string | null;
  broadcast_schedule?: string | null;
  genres: string[];
  credits: CreditDto[];
  platforms: PlatformAvailabilityDto[];
  watchlist_status?: WatchlistStatus | null;
  continue_state?: ContinueWatchingItem | null;
  main_season_count: number;
  main_episode_count: number;
  special_episode_count: number;
  default_item_id?: string | null;
  source_summary: SourceSummary;
  related_versions?: RelatedMediaVersionDto[];
  initial_items?: MediaItemsResponse | null;
  initial_sources?: ItemSourcesResponse | null;
}

export interface PlayableItemDto {
  id: string;
  media_id: string;
  kind: 'feature' | 'episode' | 'special' | string;
  season_number: number;
  episode_number: number;
  title?: string | null;
  overview?: string | null;
  location_tag?: string | null;
  still_url?: string | null;
  duration_ms?: number | null;
  position_ms: number;
  completed: boolean;
  quark_cached: boolean;
}

export interface SeasonGroup {
  season_number: number;
  title: string;
  episode_count: number;
  items: PlayableItemDto[];
}

export interface MediaItemsPagination {
  season_number: number;
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
  order: 'asc' | 'desc';
  has_prev: boolean;
  has_next: boolean;
  specials_count: number;
  located_item?: PlayableItemDto | null;
  prev_item?: PlayableItemDto | null;
  next_item?: PlayableItemDto | null;
}

export interface MediaItemsResponse {
  seasons: SeasonGroup[];
  specials: PlayableItemDto[];
  recommended_view: 'stills' | 'matrix';
  pagination?: MediaItemsPagination | null;
}

export interface MediaSourceDto {
  id: string;
  playable_item_id: string;
  provider_slug: string;
  source_tier: SourceTier;
  priority_rank: number;
  protocol: string;
  raw_source_name: string;
  clean_name: string;
  detected_lang_tags: string[];
  quality_label?: string | null;
  resolution_height?: number | null;
  container?: string | null;
  video_codec?: string | null;
  audio_codec?: string | null;
  file_size_bytes?: number | null;
  is_preferred: boolean;
  quark_sandbox_cached: boolean;
  probe_latency_ms?: number | null;
  probe_url?: string | null;
  ad_stripped?: boolean;
  is_preview_fallback?: boolean;
  edition_key?: string | null;
  edition_label?: string | null;
  edition_group?: string | null;
  source_context?: string | null;
  episode_coverage_label?: string | null;
}

export interface ItemSourcesResponse {
  item_id: string;
  preferred_source_id?: string | null;
  quark_sources: MediaSourceDto[];
  standard_sources: MediaSourceDto[];
  edition_groups?: SourceEditionSummary[];
  has_preview_fallback?: boolean;
  preview_fallback_count?: number;
  showing_preview_fallback?: boolean;
}

export interface ClientCaps {
  platform: DeviceType;
  max_height: number;
  video_codecs: string[];
  audio_codecs: string[];
  supports_custom_headers: boolean;
  supports_external_player: boolean;
}

export interface SubtitleTrack {
  label: string;
  language: string;
  url: string;
  format: string;
}

export interface StreamQualityVariant {
  id: string;
  label: string;
  resolution_height?: number | null;
  bitrate_kbps?: number | null;
  protocol: 'hls' | 'http_range' | string;
  url: string;
  is_original: boolean;
  direct_cdn?: boolean;
}

export interface QuarkTransferNotice {
  saved_to_own_drive: boolean;
  sandbox_dir_name: string;
  saved_file_name?: string | null;
  saved_video_fid?: string | null;
  from_cache: boolean;
}

export interface ItemSubtitlesResponse {
  item_id: string;
  imdb_id?: string | null;
  subtitles: SubtitleTrack[];
}

export interface ExternalLauncher {
  player: 'iina' | 'potplayer' | 'mpv' | string;
  label: string;
  uri: string;
}

export interface PlaybackPlan {
  session_id: string;
  source_id: string;
  item_id: string;
  delivery_mode: DeliveryMode;
  protocol: 'hls' | 'http_range' | 'none' | string;
  url?: string | null;
  headers: Record<string, string>;
  expires_at: string;
  resume_position_ms: number;
  selected_quality: string;
  source_tier: SourceTier | string;
  raw_source_name: string;
  subtitles: SubtitleTrack[];
  quality_variants?: StreamQualityVariant[];
  quark_transfer?: QuarkTransferNotice | null;
  external_launchers: ExternalLauncher[];
  requires_quark_bind: boolean;
  notice?: string | null;
}

export interface ProgressResponse {
  item_id: string;
  position_ms: number;
  completed: boolean;
  revision: number;
  next_item_id?: string | null;
}

export interface SuggestItem {
  id: string;
  kind: MediaKind;
  content_category: ContentCategory | string;
  title: string;
  original_title?: string | null;
  matched_alias: string;
  release_year?: number | null;
  poster_url?: string | null;
  douban_rating?: number | null;
  has_quark: boolean;
}

export interface PersonCard {
  id: string;
  name: string;
  original_name?: string | null;
  avatar_url?: string | null;
  known_for: string[];
}

export interface SearchResponse {
  query: string;
  items: MediaCard[];
  people: PersonCard[];
  total: number;
}

export interface SearchHistoryEntry {
  id: string;
  query: string;
  search_count: number;
  first_searched_at: string;
  last_searched_at: string;
}

export interface SearchHistoryListResponse {
  items: SearchHistoryEntry[];
  total: number;
  has_more: boolean;
}

export interface CatalogResponse {
  items: MediaCard[];
  total: number;
}

export interface QuarkQrStartResponse {
  session_id: string;
  provider_type: QuarkProviderType;
  qr_url: string;
  qr_svg: string;
  expires_in: number;
  mode: 'live' | 'demo_fallback' | string;
}

export interface QuarkQrPollResponse {
  status: 'pending' | 'scanned' | 'confirmed' | 'expired';
  account?: CloudAccountSummary | null;
}

export interface SandboxPurgeResponse {
  purged_count: number;
  freed_bytes: number;
}

export interface RegistryEntry {
  id: string;
  upstream_id: string;
  name: string;
  url: string;
  category: string;
  summary?: string | null;
  tags: string[];
  scores: Record<string, unknown>;
  risks: Record<string, unknown>;
  verification: Record<string, unknown>;
  review_status: 'pending' | 'approved' | 'disabled' | 'rejected' | 'removed' | string;
  health_status: 'unknown' | 'healthy' | 'degraded' | 'unavailable' | string;
  last_seen_at?: string | null;
}
