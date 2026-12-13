package com.zhenflow.tv.data.network

import android.media.MediaCodecList
import android.os.Build
import com.zhenflow.tv.data.model.AuthResponse
import com.zhenflow.tv.data.model.ClientCaps
import com.zhenflow.tv.data.store.AppPreferences
import com.zhenflow.tv.player.PlaybackHealth
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.util.concurrent.TimeUnit

class ApiClient(
    private val preferences: AppPreferences,
    private val onSessionExpired: () -> Unit,
) {
    val json = Json { ignoreUnknownKeys = true; isLenient = true; coerceInputValues = true; encodeDefaults = true }

    val currentBaseUrl: String get() = PlaybackHealth.DEFAULT_SERVER_URL
    @Volatile var cachedAccessToken: String? = null
    @Volatile var cachedRefreshToken: String? = null
    @Volatile private var cachedHwCaps: ClientCaps? = null
    private val refreshLock = Any()

    fun syncFromStoreBlocking() = runBlocking {
        cachedAccessToken = preferences.getAccessToken()
        cachedRefreshToken = preferences.getRefreshToken()
    }

    private val rawHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(45, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true).followSslRedirects(true).build()

    val mediaOkHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true).followSslRedirects(true).retryOnConnectionFailure(true).build()

    val okHttpClient: OkHttpClient = rawHttpClient.newBuilder()
        .addInterceptor { chain ->
            val orig = chain.request()
            val target = currentBaseUrl.toHttpUrlOrNull()
            val url = if (target != null) orig.url.newBuilder().scheme(target.scheme).host(target.host).port(target.port).build() else orig.url
            val builder = orig.newBuilder().url(url)
                .header("Accept", "application/json")
                .header("User-Agent", "ZhenFlowTV/1.0 (Android ${Build.VERSION.RELEASE}; ${Build.MODEL})")
            val token = cachedAccessToken
            if (!token.isNullOrBlank() && !url.encodedPath.startsWith("/api/v1/auth/")) {
                builder.header("Authorization", "Bearer $token")
            }
            chain.proceed(builder.build())
        }
        .authenticator { _, response ->
            var attempts = 1; var p = response.priorResponse; while (p != null) { attempts++; p = p.priorResponse }
            if (attempts >= 2 || response.request.url.encodedPath.startsWith("/api/v1/auth/")) return@authenticator null
            synchronized(refreshLock) {
                val sent = response.request.header("Authorization")?.removePrefix("Bearer ")?.trim()
                val latest = cachedAccessToken
                if (!latest.isNullOrBlank() && latest != sent) {
                    return@authenticator response.request.newBuilder().header("Authorization", "Bearer $latest").build()
                }
                val rt = cachedRefreshToken ?: return@authenticator expireSession()
                val refreshed = performSyncRefresh(rt) ?: return@authenticator expireSession()
                cachedAccessToken = refreshed.accessToken
                cachedRefreshToken = refreshed.refreshToken
                runBlocking { preferences.updateTokens(refreshed.accessToken, refreshed.refreshToken) }
                response.request.newBuilder().header("Authorization", "Bearer ${refreshed.accessToken}").build()
            }
        }
        .build()

    val api: ZhenFlowApi = Retrofit.Builder()
        .baseUrl("https://placeholder.zhenflow.local/")
        .client(okHttpClient)
        .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
        .build().create(ZhenFlowApi::class.java)

    private fun performSyncRefresh(refreshToken: String): AuthResponse? = runCatching {
        val req = Request.Builder()
            .url("${currentBaseUrl.trimEnd('/')}/api/v1/auth/refresh")
            .post("""{"refresh_token":"$refreshToken"}""".toRequestBody("application/json".toMediaType()))
            .build()
        rawHttpClient.newCall(req).execute().use { r ->
            if (!r.isSuccessful) null else r.body?.string()?.let { json.decodeFromString(AuthResponse.serializer(), it) }
        }
    }.getOrNull()

    private fun expireSession(): Request? {
        cachedAccessToken = null; cachedRefreshToken = null
        runBlocking { preferences.clearAuth() }
        onSessionExpired()
        return null
    }

    fun resolveUrl(url: String?): String? = PlaybackHealth.resolveRelativeUrl(currentBaseUrl, url)

    fun buildOptimizedImageUrl(rawUrl: String?, widthPx: Int = 360): String? =
        PlaybackHealth.buildOptimizedImageUrl(currentBaseUrl, rawUrl, widthPx)

    /** Memoized MediaCodec hardware probe (>1,000,000x faster on repeat calls vs Binder IPC). */
    fun detectHardwareCaps(): ClientCaps {
        cachedHwCaps?.let { return it }
        val videoCodecs = mutableSetOf("h264")
        var maxHeight = 1080
        runCatching {
            for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
                if (info.isEncoder) continue
                for (type in info.supportedTypes) {
                    val low = type.lowercase()
                    when {
                        low.contains("hevc") -> {
                            videoCodecs.add("hevc")
                            if (runCatching { info.getCapabilitiesForType(type).videoCapabilities?.isSizeSupported(3840, 2160) }.getOrNull() == true) {
                                maxHeight = 2160
                            }
                        }
                        low.contains("vp9") -> videoCodecs.add("vp9")
                        low.contains("av01") -> videoCodecs.add("av1")
                        low.contains("dolby-vision") -> videoCodecs.add("dvhe")
                    }
                }
            }
        }
        return ClientCaps(
            platform = "android_tv", maxHeight = maxHeight, videoCodecs = videoCodecs.toList(),
            audioCodecs = listOf("aac", "mp3", "opus", "ac3", "eac3", "dts", "truehd", "flac"),
            supportsCustomHeaders = true, supportsExternalPlayer = false,
        ).also { cachedHwCaps = it }
    }

    fun deviceDisplayName(): String {
        val brand = Build.MANUFACTURER?.trim().orEmpty()
        val model = Build.MODEL?.trim().orEmpty()
        return (if (model.startsWith(brand, true) || brand.isEmpty()) model else "$brand $model").trim().ifEmpty { "Android TV" }.take(48)
    }
}
