package com.zhenflow.tv.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class AuthUser(
    val id: String, val username: String, @SerialName("display_name") val displayName: String,
    @SerialName("avatar_color") val avatarColor: String = "#F5A524", val role: String = "member",
)

@Serializable
data class AuthResponse(
    val user: AuthUser, @SerialName("access_token") val accessToken: String, @SerialName("refresh_token") val refreshToken: String,
)

@Serializable
data class LoginRequest(
    val username: String, val password: String, @SerialName("display_name") val displayName: String? = null,
    @SerialName("device_name") val deviceName: String, @SerialName("device_type") val deviceType: String = "android_tv",
)

@Serializable
data class TvQrStartResponse(
    @SerialName("session_id") val sessionId: String, @SerialName("short_code") val shortCode: String,
    @SerialName("verify_url") val verifyUrl: String, @SerialName("expires_in_sec") val expiresInSec: Long = 300,
)

@Serializable
data class TvQrPollResponse(val status: String, @SerialName("short_code") val shortCode: String? = null, val auth: AuthResponse? = null)

@Serializable
data class UserPreferences(
    @SerialName("preferred_region") val preferredRegion: String = "US", @SerialName("preferred_locale") val preferredLocale: String = "zh-CN",
    @SerialName("prefer_quark_first") val preferQuarkFirst: Boolean = true, @SerialName("auto_skip_intro") val autoSkipIntro: Boolean = false,
)

@Serializable
data class UserPreferencesPatch(@SerialName("prefer_quark_first") val preferQuarkFirst: Boolean? = null, @SerialName("auto_skip_intro") val autoSkipIntro: Boolean? = null)

@Serializable
data class CloudAccountSummary(
    @SerialName("provider_type") val providerType: String, @SerialName("account_hint") val accountHint: String = "",
    @SerialName("is_vip") val isVip: Boolean = false, @SerialName("auth_status") val authStatus: String = "active",
    @SerialName("cached_transfer_count") val cachedTransferCount: Int = 0,
)

@Serializable data class CloudAccountsResponse(val accounts: List<CloudAccountSummary> = emptyList())
@Serializable data class MeResponse(val user: AuthUser, val preferences: UserPreferences? = null, @SerialName("cloud_accounts") val cloudAccounts: List<CloudAccountSummary> = emptyList())

@Serializable
data class UserSessionDto(
    val id: String, @SerialName("device_name") val deviceName: String = "", @SerialName("device_type") val deviceType: String = "web",
    @SerialName("ip_address") val ipAddress: String? = null, @SerialName("is_current") val isCurrent: Boolean = false,
)

@Serializable
data class SessionsResponse(val sessions: List<UserSessionDto> = emptyList(), val items: List<UserSessionDto> = emptyList()) {
    fun all(): List<UserSessionDto> = sessions.ifEmpty { items }
}

@Serializable
data class MediaCard(
    val id: String, val kind: String = "movie", @SerialName("content_category") val contentCategory: String = "movie",
    val title: String, @SerialName("original_title") val originalTitle: String? = null, @SerialName("release_year") val releaseYear: Int? = null,
    val overview: String? = null, @SerialName("poster_url") val posterUrl: String? = null, @SerialName("backdrop_url") val backdropUrl: String? = null,
    @SerialName("douban_rating") val doubanRating: Double? = null, @SerialName("imdb_rating") val imdbRating: Double? = null,
    @SerialName("vote_average") val voteAverage: Double? = null, val genres: List<String> = emptyList(),
    @SerialName("quark_source_count") val quarkSourceCount: Int = 0, @SerialName("standard_source_count") val standardSourceCount: Int = 0,
    @SerialName("main_episode_count") val mainEpisodeCount: Int = 0, @SerialName("watchlist_status") val watchlistStatus: String? = null,
) {
    val bestRating: Double? get() = doubanRating ?: imdbRating ?: voteAverage
}

@Serializable
data class ContinueWatchingItem(
    @SerialName("media_id") val mediaId: String, @SerialName("item_id") val itemId: String, val kind: String = "movie", val title: String,
    @SerialName("poster_url") val posterUrl: String? = null, @SerialName("backdrop_url") val backdropUrl: String? = null,
    @SerialName("still_url") val stillUrl: String? = null, @SerialName("season_number") val seasonNumber: Int = 1,
    @SerialName("episode_number") val episodeNumber: Int = 1, @SerialName("position_ms") val positionMs: Long = 0,
    @SerialName("duration_ms") val durationMs: Long? = null, @SerialName("progress_percent") val progressPercent: Double = 0.0,
)

@Serializable
data class WatchHistoryEntry(
    val id: String, @SerialName("media_id") val mediaId: String, @SerialName("item_id") val itemId: String,
    @SerialName("media_title") val mediaTitle: String, @SerialName("poster_url") val posterUrl: String? = null, val kind: String = "movie",
    @SerialName("season_number") val seasonNumber: Int = 1, @SerialName("episode_number") val episodeNumber: Int = 1,
    @SerialName("position_ms") val positionMs: Long = 0, @SerialName("duration_ms") val durationMs: Long? = null,
    @SerialName("device_type") val deviceType: String = "web",
)

@Serializable data class HistoryResponse(val items: List<WatchHistoryEntry> = emptyList())

/** Supports both flat WatchlistItem (live backend) and nested { media, list_status } shapes with zero field duplication. */
@Serializable
data class WatchlistResponse(val items: List<JsonObject> = emptyList()) {
    fun parseEntries(json: Json): List<Pair<MediaCard, String>> = items.mapNotNull { obj ->
        val nested = obj["media"] as? JsonObject
        val card = runCatching { json.decodeFromJsonElement(MediaCard.serializer(), nested ?: obj) }.getOrNull() ?: return@mapNotNull null
        val status = obj["list_status"]?.jsonPrimitive?.contentOrNull ?: obj["watchlist_status"]?.jsonPrimitive?.contentOrNull ?: card.watchlistStatus ?: "want_to_watch"
        card.copy(watchlistStatus = status) to status
    }
}

@Serializable data class HomeSection(val key: String, val title: String, val subtitle: String? = null, val items: List<MediaCard> = emptyList())
@Serializable data class HomeResponse(val hero: MediaCard? = null, @SerialName("continue_watching") val continueWatching: List<ContinueWatchingItem> = emptyList(), val watchlist: List<MediaCard> = emptyList(), val sections: List<HomeSection> = emptyList())
@Serializable data class CatalogResponse(val items: List<MediaCard> = emptyList(), val total: Int = 0)
@Serializable data class SuggestItem(val id: String, val title: String, @SerialName("release_year") val releaseYear: Int? = null)
@Serializable data class SuggestResponse(val suggestions: List<SuggestItem> = emptyList())
@Serializable data class PersonCard(val id: String, val name: String, @SerialName("known_for") val knownFor: List<String> = emptyList())
@Serializable data class SearchResponse(val items: List<MediaCard> = emptyList(), val people: List<PersonCard> = emptyList(), val total: Int = 0)
@Serializable data class CreditDto(@SerialName("person_id") val personId: String = "", val name: String, val role: String = "actor", @SerialName("character_name") val characterName: String? = null)

@Serializable
data class MediaDetail(
    val id: String, val kind: String = "movie", val title: String, @SerialName("original_title") val originalTitle: String? = null,
    val overview: String? = null, @SerialName("poster_url") val posterUrl: String? = null, @SerialName("backdrop_url") val backdropUrl: String? = null,
    @SerialName("release_year") val releaseYear: Int? = null, @SerialName("runtime_minutes") val runtimeMinutes: Int? = null,
    @SerialName("douban_rating") val doubanRating: Double? = null, @SerialName("imdb_rating") val imdbRating: Double? = null,
    val genres: List<String> = emptyList(), val credits: List<CreditDto> = emptyList(),
    @SerialName("watchlist_status") val watchlistStatus: String? = null, @SerialName("continue_state") val continueState: ContinueWatchingItem? = null,
    @SerialName("main_episode_count") val mainEpisodeCount: Int = 0, @SerialName("default_item_id") val defaultItemId: String? = null,
)

@Serializable
data class PlayableItemDto(
    val id: String, @SerialName("media_id") val mediaId: String, val kind: String = "episode",
    @SerialName("season_number") val seasonNumber: Int = 1, @SerialName("episode_number") val episodeNumber: Int = 1,
    val title: String? = null, @SerialName("position_ms") val positionMs: Long = 0, val completed: Boolean = false,
)

@Serializable data class SeasonGroup(@SerialName("season_number") val seasonNumber: Int, val title: String = "", @SerialName("episode_count") val episodeCount: Int = 0, val items: List<PlayableItemDto> = emptyList())

@Serializable
data class MediaItemsPagination(
    @SerialName("season_number") val seasonNumber: Int = 1, val page: Int = 1, @SerialName("page_size") val pageSize: Int = 50,
    @SerialName("total_items") val totalItems: Int = 0, @SerialName("total_pages") val totalPages: Int = 1,
    @SerialName("located_item") val locatedItem: PlayableItemDto? = null, @SerialName("next_item") val nextItem: PlayableItemDto? = null,
)

@Serializable data class MediaItemsResponse(val seasons: List<SeasonGroup> = emptyList(), val pagination: MediaItemsPagination? = null)

@Serializable
data class MediaSourceDto(
    val id: String, @SerialName("playable_item_id") val playableItemId: String, @SerialName("source_tier") val sourceTier: String = "standard",
    @SerialName("raw_source_name") val rawSourceName: String = "", @SerialName("clean_name") val cleanName: String = "",
    @SerialName("quality_label") val qualityLabel: String? = null, @SerialName("file_size_bytes") val fileSizeBytes: Long? = null,
    @SerialName("ad_stripped") val adStripped: Boolean = false,
)

@Serializable
data class ItemSourcesResponse(
    @SerialName("preferred_source_id") val preferredSourceId: String? = null,
    @SerialName("quark_sources") val quarkSources: List<MediaSourceDto> = emptyList(),
    @SerialName("standard_sources") val standardSources: List<MediaSourceDto> = emptyList(),
) {
    fun allOrdered(): List<MediaSourceDto> = quarkSources + standardSources
}

@Serializable data class SubtitleTrackDto(val label: String, val language: String = "zh", val url: String, val format: String = "vtt")
@Serializable data class ItemSubtitlesResponse(val subtitles: List<SubtitleTrackDto> = emptyList())

@Serializable
data class ClientCaps(
    val platform: String = "android_tv", @SerialName("max_height") val maxHeight: Int = 2160,
    @SerialName("video_codecs") val videoCodecs: List<String> = listOf("h264", "hevc", "vp9", "av1"),
    @SerialName("audio_codecs") val audioCodecs: List<String> = listOf("aac", "mp3", "opus", "ac3", "eac3", "dts", "flac"),
    @SerialName("supports_custom_headers") val supportsCustomHeaders: Boolean = true,
    @SerialName("supports_external_player") val supportsExternalPlayer: Boolean = false,
)

@Serializable data class ResolvePlaybackRequest(@SerialName("item_id") val itemId: String, @SerialName("source_id") val sourceId: String? = null, val caps: ClientCaps = ClientCaps())

@Serializable
data class StreamQualityVariant(
    val id: String, val label: String, @SerialName("resolution_height") val resolutionHeight: Int? = null,
    @SerialName("bitrate_kbps") val bitrateKbps: Int? = null, val protocol: String = "hls", val url: String,
    @SerialName("is_original") val isOriginal: Boolean = false, @SerialName("direct_cdn") val directCdn: Boolean = false,
)

@Serializable
data class PlaybackPlan(
    @SerialName("session_id") val sessionId: String, @SerialName("source_id") val sourceId: String, @SerialName("item_id") val itemId: String,
    @SerialName("delivery_mode") val deliveryMode: String, val protocol: String = "hls", val url: String? = null,
    val headers: Map<String, String> = emptyMap(), @SerialName("resume_position_ms") val resumePositionMs: Long = 0,
    @SerialName("source_tier") val sourceTier: String = "standard", @SerialName("raw_source_name") val rawSourceName: String = "",
    val subtitles: List<SubtitleTrackDto> = emptyList(), @SerialName("quality_variants") val qualityVariants: List<StreamQualityVariant> = emptyList(),
    @SerialName("requires_quark_bind") val requiresQuarkBind: Boolean = false, val notice: String? = null,
)

@Serializable
data class ProgressRequest(
    @SerialName("position_ms") val positionMs: Long, @SerialName("duration_ms") val durationMs: Long,
    @SerialName("source_id") val sourceId: String? = null, val revision: Int = 1, @SerialName("device_type") val deviceType: String = "android_tv",
)

@Serializable data class QuarkQrStartResponse(@SerialName("session_id") val sessionId: String, @SerialName("qr_url") val qrUrl: String)
@Serializable data class QuarkQrPollResponse(val status: String, val account: CloudAccountSummary? = null)
@Serializable data class SandboxPurgeResponse(@SerialName("purged_count") val purgedCount: Int = 0, @SerialName("freed_bytes") val freedBytes: Long = 0)
