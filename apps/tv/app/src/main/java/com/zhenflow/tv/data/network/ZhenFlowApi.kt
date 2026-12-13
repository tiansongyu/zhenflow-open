package com.zhenflow.tv.data.network

import com.zhenflow.tv.data.model.*
import retrofit2.http.*

interface ZhenFlowApi {
    @POST("api/v1/auth/login") suspend fun login(@Body req: LoginRequest): AuthResponse
    @POST("api/v1/auth/register") suspend fun register(@Body req: LoginRequest): AuthResponse
    @POST("api/v1/auth/logout") suspend fun logout()
    @POST("api/v1/auth/tv-qr/start") suspend fun startTvQr(@Body req: Map<String, String>): TvQrStartResponse
    @GET("api/v1/auth/tv-qr/{id}") suspend fun pollTvQr(@Path("id") id: String): TvQrPollResponse

    @GET("api/v1/me") suspend fun getMe(): MeResponse
    @PATCH("api/v1/me/preferences") suspend fun updatePreferences(@Body patch: UserPreferencesPatch): UserPreferences
    @GET("api/v1/me/sessions") suspend fun getSessions(): SessionsResponse
    @DELETE("api/v1/me/sessions/{id}") suspend fun revokeSession(@Path("id") id: String)

    @GET("api/v1/me/watchlist") suspend fun getWatchlist(): WatchlistResponse
    @PUT("api/v1/me/watchlist/{id}") suspend fun upsertWatchlist(@Path("id") id: String, @Body req: Map<String, String>)
    @DELETE("api/v1/me/watchlist/{id}") suspend fun removeWatchlist(@Path("id") id: String)
    @GET("api/v1/me/history") suspend fun getHistory(@Query("limit") limit: Int = 60): HistoryResponse
    @DELETE("api/v1/me/history/{id}") suspend fun deleteHistory(@Path("id") id: String)
    @PUT("api/v1/me/progress/{id}") suspend fun putProgress(@Path("id") id: String, @Body req: ProgressRequest)

    @GET("api/v1/me/cloud/accounts") suspend fun getCloudAccounts(): CloudAccountsResponse
    @POST("api/v1/me/cloud/quark/qr/start") suspend fun startQuarkQr(@Body req: Map<String, String>): QuarkQrStartResponse
    @GET("api/v1/me/cloud/quark/qr/{id}") suspend fun pollQuarkQr(@Path("id") id: String): QuarkQrPollResponse
    @POST("api/v1/me/cloud/quark/refresh") suspend fun refreshQuarkAccounts(): CloudAccountsResponse
    @POST("api/v1/me/cloud/quark/sandbox/purge") suspend fun purgeQuarkSandbox(): SandboxPurgeResponse
    @DELETE("api/v1/me/cloud/accounts/{type}") suspend fun unbindCloudAccount(@Path("type") type: String)

    @GET("api/v1/home") suspend fun getHome(@Query("region") region: String = "US", @Query("locale") locale: String = "zh-CN"): HomeResponse
    @GET("api/v1/catalog") suspend fun getCatalog(
        @Query("category") category: String? = null, @Query("region") region: String? = null,
        @Query("genre") genre: String? = null, @Query("year") year: String? = null,
        @Query("playable_only") playableOnly: Boolean? = null, @Query("sort") sort: String? = null,
        @Query("limit") limit: Int = 30, @Query("offset") offset: Int = 0,
    ): CatalogResponse
    @GET("api/v1/search/suggest") suspend fun searchSuggest(@Query("q") q: String, @Query("locale") locale: String = "zh-CN"): SuggestResponse
    @GET("api/v1/search") suspend fun search(
        @Query("q") q: String, @Query("category") category: String? = null, @Query("locale") locale: String = "zh-CN",
    ): SearchResponse

    @GET("api/v1/media/{id}") suspend fun getMediaDetail(@Path("id") id: String, @Query("locale") locale: String = "zh-CN"): MediaDetail
    @GET("api/v1/media/{id}/items") suspend fun getMediaItems(
        @Path("id") id: String, @Query("season") season: Int? = null, @Query("page") page: Int? = null,
        @Query("page_size") pageSize: Int? = 50, @Query("order") order: String? = null, @Query("locate_item_id") locateItemId: String? = null,
    ): MediaItemsResponse
    @GET("api/v1/items/{id}/sources") suspend fun getItemSources(@Path("id") id: String, @Query("refresh") refresh: Boolean? = null): ItemSourcesResponse
    @POST("api/v1/sources/{id}/report") suspend fun reportSource(@Path("id") id: String, @Body req: Map<String, String>)
    @GET("api/v1/items/{id}/subtitles") suspend fun getItemSubtitles(@Path("id") id: String): ItemSubtitlesResponse
    @POST("api/v1/playback/resolve") suspend fun resolvePlayback(@Body req: ResolvePlaybackRequest): PlaybackPlan
}
