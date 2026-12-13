package com.zhenflow.tv.data.repository

import com.zhenflow.tv.data.model.*
import com.zhenflow.tv.data.network.ApiClient
import com.zhenflow.tv.data.store.AppPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.concurrent.ConcurrentHashMap

data class SessionState(
    val initialized: Boolean = false,
    val user: AuthUser? = null,
    val preferences: UserPreferences? = null,
    val cloudAccounts: List<CloudAccountSummary> = emptyList(),
) {
    val isAuthenticated: Boolean get() = user != null
    val hasActiveQuarkTv: Boolean get() = cloudAccounts.any { it.providerType == "quark_tv" && it.authStatus == "active" }
    val hasActiveQuarkWeb: Boolean get() = cloudAccounts.any { it.providerType == "quark_web" && it.authStatus == "active" }
    val hasAnyActiveQuark: Boolean get() = hasActiveQuarkTv || hasActiveQuarkWeb
}

/** Lightweight bounded TTL cache powering instant (<0.01ms) tab & back navigation on TV. */
class TtlCache<V>(private val ttlMs: Long, private val maxEntries: Int = 64) {
    private data class Entry<V>(val value: V, val expiresAt: Long)
    private val map = ConcurrentHashMap<String, Entry<V>>()

    fun get(key: String, nowMs: Long = System.currentTimeMillis()): V? {
        val e = map[key] ?: return null
        return if (nowMs < e.expiresAt) e.value else { map.remove(key); null }
    }

    fun put(key: String, value: V, nowMs: Long = System.currentTimeMillis()) {
        if (map.size >= maxEntries) map.clear()
        map[key] = Entry(value, nowMs + ttlMs)
    }

    fun remove(key: String) { map.remove(key) }
    fun clear() = map.clear()
}

class ZhenFlowRepository(val apiClient: ApiClient, val prefs: AppPreferences) {
    private val _session = MutableStateFlow(SessionState())
    val session: StateFlow<SessionState> = _session.asStateFlow()
    val api get() = apiClient.api

    private val homeCache = TtlCache<HomeResponse>(ttlMs = 30_000L, maxEntries = 4)
    private val detailCache = TtlCache<MediaDetail>(ttlMs = 60_000L, maxEntries = 48)
    private val itemsCache = TtlCache<MediaItemsResponse>(ttlMs = 60_000L, maxEntries = 64)
    private val sourcesCache = TtlCache<ItemSourcesResponse>(ttlMs = 45_000L, maxEntries = 48)

    fun invalidateAllCaches() { homeCache.clear(); detailCache.clear(); itemsCache.clear(); sourcesCache.clear() }

    suspend fun bootstrapSession() {
        apiClient.syncFromStoreBlocking()
        if (apiClient.cachedAccessToken.isNullOrBlank()) {
            _session.value = SessionState(initialized = true); return
        }
        prefs.getCachedUser()?.let { _session.value = SessionState(initialized = true, user = it) }
        runCatching { api.getMe() }
            .onSuccess { me -> _session.value = SessionState(true, me.user, me.preferences, me.cloudAccounts) }
            .onFailure {
                _session.value = if (apiClient.cachedAccessToken.isNullOrBlank()) SessionState(true) else _session.value.copy(initialized = true)
            }
    }

    fun onForcedLogout() { invalidateAllCaches(); _session.value = SessionState(initialized = true) }

    suspend fun login(username: String, password: String): AuthResponse =
        api.login(LoginRequest(username.trim(), password, deviceName = apiClient.deviceDisplayName())).also { applyAuth(it) }

    suspend fun register(username: String, password: String, displayName: String?): AuthResponse =
        api.register(LoginRequest(username.trim(), password, displayName?.trim()?.takeIf(String::isNotEmpty), apiClient.deviceDisplayName())).also { applyAuth(it) }

    suspend fun startTvQrLogin(): TvQrStartResponse = api.startTvQr(mapOf("device_name" to apiClient.deviceDisplayName()))

    suspend fun pollTvQrLogin(sessionId: String): TvQrPollResponse =
        api.pollTvQr(sessionId).also { if (it.status == "approved" && it.auth != null) applyAuth(it.auth) }

    private suspend fun applyAuth(resp: AuthResponse) {
        invalidateAllCaches()
        apiClient.cachedAccessToken = resp.accessToken
        apiClient.cachedRefreshToken = resp.refreshToken
        prefs.saveAuth(resp.user, resp.accessToken, resp.refreshToken)
        _session.value = SessionState(initialized = true, user = resp.user)
        runCatching { api.getMe() }.onSuccess { me -> _session.value = SessionState(true, me.user, me.preferences, me.cloudAccounts) }
    }

    suspend fun logout() {
        runCatching { api.logout() }
        apiClient.cachedAccessToken = null; apiClient.cachedRefreshToken = null
        prefs.clearAuth(); invalidateAllCaches()
        _session.value = SessionState(initialized = true)
    }

    suspend fun getHome(forceRefresh: Boolean = false): HomeResponse {
        val pref = _session.value.preferences
        val key = "${pref?.preferredRegion ?: "US"}|${pref?.preferredLocale ?: "zh-CN"}"
        if (!forceRefresh) homeCache.get(key)?.let { return it }
        return api.getHome(pref?.preferredRegion ?: "US", pref?.preferredLocale ?: "zh-CN").also { homeCache.put(key, it) }
    }

    suspend fun getCatalog(
        category: String? = null, region: String? = null, genre: String? = null,
        year: String? = null, playableOnly: Boolean? = null, sort: String? = null, limit: Int = 30, offset: Int = 0,
    ): CatalogResponse = api.getCatalog(
        category?.takeIf { it != "all" }, region?.takeIf { it != "all" }, genre?.takeIf { it != "all" },
        year?.takeIf { it != "all" }, playableOnly, sort, limit, offset,
    )

    suspend fun searchSuggest(q: String): List<SuggestItem> = if (q.isBlank()) emptyList() else api.searchSuggest(q.trim()).suggestions
    suspend fun search(q: String, category: String? = null): SearchResponse = api.search(q.trim(), category?.takeIf { it != "all" })

    suspend fun getMediaDetail(id: String, forceRefresh: Boolean = false): MediaDetail {
        if (!forceRefresh) detailCache.get(id)?.let { return it }
        return api.getMediaDetail(id).also { detailCache.put(id, it) }
    }

    suspend fun getMediaItems(
        id: String, season: Int? = null, page: Int? = null, pageSize: Int? = 50, order: String? = "asc", locateItemId: String? = null,
    ): MediaItemsResponse {
        val key = "$id|$season|$page|$pageSize|$order|$locateItemId"
        itemsCache.get(key)?.let { return it }
        return api.getMediaItems(id, season, page, pageSize, order, locateItemId).also { itemsCache.put(key, it) }
    }

    suspend fun getWatchlist(): List<Pair<MediaCard, String>> = api.getWatchlist().parseEntries(apiClient.json)
    suspend fun upsertWatchlist(mediaId: String, status: String) {
        api.upsertWatchlist(mediaId, mapOf("list_status" to status)); detailCache.remove(mediaId); homeCache.clear()
    }
    suspend fun removeWatchlist(mediaId: String) {
        api.removeWatchlist(mediaId); detailCache.remove(mediaId); homeCache.clear()
    }

    suspend fun getHistory(limit: Int = 60): List<WatchHistoryEntry> = api.getHistory(limit).items
    suspend fun deleteHistory(id: String) { api.deleteHistory(id); homeCache.clear() }
    suspend fun reportProgress(itemId: String, positionMs: Long, durationMs: Long, sourceId: String?, revision: Int) {
        api.putProgress(itemId, ProgressRequest(positionMs.coerceAtLeast(0), durationMs.coerceAtLeast(1), sourceId, revision))
        homeCache.clear()
    }

    suspend fun getItemSources(itemId: String, refresh: Boolean = false): ItemSourcesResponse {
        if (!refresh) sourcesCache.get(itemId)?.let { return it }
        return api.getItemSources(itemId, if (refresh) true else null).also { sourcesCache.put(itemId, it) }
    }

    suspend fun reportSource(sourceId: String, itemId: String? = null) {
        api.reportSource(sourceId, mapOf("reason" to "wrong_match"))
        if (itemId != null) sourcesCache.remove(itemId) else sourcesCache.clear()
    }

    suspend fun getItemSubtitles(itemId: String): List<SubtitleTrackDto> =
        runCatching { api.getItemSubtitles(itemId).subtitles }.getOrDefault(emptyList())

    suspend fun resolvePlayback(itemId: String, sourceId: String? = null): PlaybackPlan =
        api.resolvePlayback(ResolvePlaybackRequest(itemId, sourceId, apiClient.detectHardwareCaps()))

    suspend fun fetchCloudAccounts(): List<CloudAccountSummary> =
        api.getCloudAccounts().accounts.also { _session.value = _session.value.copy(cloudAccounts = it) }
    suspend fun refreshCloudAccounts(): List<CloudAccountSummary> =
        api.refreshQuarkAccounts().accounts.also { _session.value = _session.value.copy(cloudAccounts = it) }
    suspend fun startQuarkQr(providerType: String): QuarkQrStartResponse = api.startQuarkQr(mapOf("provider_type" to providerType))
    suspend fun pollQuarkQr(sessionId: String): QuarkQrPollResponse =
        api.pollQuarkQr(sessionId).also { if (it.status == "confirmed") runCatching { fetchCloudAccounts() } }
    suspend fun purgeQuarkSandbox(): SandboxPurgeResponse = api.purgeQuarkSandbox().also { runCatching { fetchCloudAccounts() } }
    suspend fun unbindCloudAccount(providerType: String) { api.unbindCloudAccount(providerType); runCatching { fetchCloudAccounts() } }

    suspend fun getSessions(): List<UserSessionDto> = api.getSessions().all()
    suspend fun revokeSession(id: String) = api.revokeSession(id)
    suspend fun updatePreferences(patch: UserPreferencesPatch): UserPreferences =
        api.updatePreferences(patch).also { _session.value = _session.value.copy(preferences = it) }
}
