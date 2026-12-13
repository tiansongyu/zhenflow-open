package com.zhenflow.tv.data.store

import android.content.Context
import androidx.datastore.preferences.core.*
import androidx.datastore.preferences.preferencesDataStore
import com.zhenflow.tv.data.model.AuthUser
import com.zhenflow.tv.player.PlaybackHealth
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.Json

private val Context.zhenFlowDataStore by preferencesDataStore(name = "zhenflow_tv_prefs")

class AppPreferences(private val context: Context) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    companion object {
        val DEFAULT_SERVER_URL: String get() = PlaybackHealth.DEFAULT_SERVER_URL

        private val KEY_SERVER_URL = stringPreferencesKey("server_url")
        private val KEY_ACCESS_TOKEN = stringPreferencesKey("access_token")
        private val KEY_REFRESH_TOKEN = stringPreferencesKey("refresh_token")
        private val KEY_CACHED_USER = stringPreferencesKey("cached_user_json")
        private val KEY_PLAYBACK_SPEED = floatPreferencesKey("default_playback_speed")
        private val KEY_AUTO_SKIP_INTRO = booleanPreferencesKey("auto_skip_intro")
        private val KEY_SUBTITLE_SCALE = floatPreferencesKey("subtitle_scale")
        private val KEY_PREFER_QUARK_FIRST = booleanPreferencesKey("prefer_quark_first")

        private fun historyKey(userId: String) = stringPreferencesKey("search_history_${userId.ifBlank { "guest" }}")

        /** Pure helper so search history deduplication & 14-item cap can be property-tested directly. */
        fun mergeSearchHistory(existing: List<String>, query: String, maxItems: Int = 14): List<String> {
            val clean = query.trim()
            if (clean.isEmpty()) return existing.take(maxItems)
            return buildList(maxItems) {
                add(clean)
                for (item in existing) {
                    if (size >= maxItems) break
                    if (!item.equals(clean, ignoreCase = true)) add(item)
                }
            }
        }
    }

    val cachedUserFlow: Flow<AuthUser?> = context.zhenFlowDataStore.data.map { p ->
        p[KEY_CACHED_USER]?.let { runCatching { json.decodeFromString(AuthUser.serializer(), it) }.getOrNull() }
    }
    val defaultPlaybackSpeedFlow: Flow<Float> = context.zhenFlowDataStore.data.map { it[KEY_PLAYBACK_SPEED] ?: 1.0f }
    val autoSkipIntroFlow: Flow<Boolean> = context.zhenFlowDataStore.data.map { it[KEY_AUTO_SKIP_INTRO] ?: false }
    val subtitleScaleFlow: Flow<Float> = context.zhenFlowDataStore.data.map { it[KEY_SUBTITLE_SCALE] ?: 1.15f }

    @Volatile
    private var cachedServerUrl: String = DEFAULT_SERVER_URL

    val serverUrlFlow: Flow<String> = context.zhenFlowDataStore.data.map {
        val u = PlaybackHealth.normalizeServerUrl(it[KEY_SERVER_URL] ?: DEFAULT_SERVER_URL)
        cachedServerUrl = u
        u
    }

    fun getServerUrl(): String = cachedServerUrl

    suspend fun setServerUrl(raw: String) {
        val normalized = PlaybackHealth.normalizeServerUrl(raw)
        cachedServerUrl = normalized
        context.zhenFlowDataStore.edit { it[KEY_SERVER_URL] = normalized }
    }
    suspend fun getAccessToken(): String? = context.zhenFlowDataStore.data.first()[KEY_ACCESS_TOKEN]
    suspend fun getRefreshToken(): String? = context.zhenFlowDataStore.data.first()[KEY_REFRESH_TOKEN]
    suspend fun getCachedUser(): AuthUser? = cachedUserFlow.first()

    suspend fun saveAuth(user: AuthUser, accessToken: String, refreshToken: String) {
        context.zhenFlowDataStore.edit {
            it[KEY_ACCESS_TOKEN] = accessToken
            it[KEY_REFRESH_TOKEN] = refreshToken
            it[KEY_CACHED_USER] = json.encodeToString(AuthUser.serializer(), user)
        }
    }

    suspend fun updateTokens(accessToken: String, refreshToken: String) {
        context.zhenFlowDataStore.edit { it[KEY_ACCESS_TOKEN] = accessToken; it[KEY_REFRESH_TOKEN] = refreshToken }
    }

    suspend fun clearAuth() {
        context.zhenFlowDataStore.edit { it.remove(KEY_ACCESS_TOKEN); it.remove(KEY_REFRESH_TOKEN); it.remove(KEY_CACHED_USER) }
    }

    suspend fun setDefaultPlaybackSpeed(speed: Float) { context.zhenFlowDataStore.edit { it[KEY_PLAYBACK_SPEED] = speed.coerceIn(0.5f, 2.0f) } }
    suspend fun setAutoSkipIntro(enabled: Boolean) { context.zhenFlowDataStore.edit { it[KEY_AUTO_SKIP_INTRO] = enabled } }
    suspend fun setSubtitleScale(scale: Float) { context.zhenFlowDataStore.edit { it[KEY_SUBTITLE_SCALE] = scale.coerceIn(0.75f, 1.8f) } }
    suspend fun setPreferQuarkFirst(enabled: Boolean) { context.zhenFlowDataStore.edit { it[KEY_PREFER_QUARK_FIRST] = enabled } }

    fun searchHistoryFlow(userId: String): Flow<List<String>> = context.zhenFlowDataStore.data.map { decodeHistory(it, userId) }

    suspend fun addSearchHistory(userId: String, query: String) {
        context.zhenFlowDataStore.edit { prefs ->
            prefs[historyKey(userId)] = mergeSearchHistory(decodeHistory(prefs, userId), query).joinToString("\n")
        }
    }

    suspend fun clearSearchHistory(userId: String) { context.zhenFlowDataStore.edit { it.remove(historyKey(userId)) } }

    private fun decodeHistory(prefs: Preferences, userId: String): List<String> =
        prefs[historyKey(userId)]?.split("\n")?.map(String::trim)?.filter(String::isNotEmpty) ?: emptyList()
}
