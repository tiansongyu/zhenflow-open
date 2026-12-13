package com.zhenflow.tv

import android.app.Application
import coil3.*
import coil3.disk.*
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import com.zhenflow.tv.data.network.ApiClient
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.data.store.AppPreferences
import java.io.File

class ZhenFlowTvApp : Application(), SingletonImageLoader.Factory {
    lateinit var preferences: AppPreferences; private set
    lateinit var apiClient: ApiClient; private set
    lateinit var repository: ZhenFlowRepository; private set

    override fun onCreate() {
        super.onCreate()
        preferences = AppPreferences(this)
        apiClient = ApiClient(preferences) { if (::repository.isInitialized) repository.onForcedLogout() }
        repository = ZhenFlowRepository(apiClient, preferences)
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components { add(OkHttpNetworkFetcherFactory(callFactory = { apiClient.okHttpClient })) }
        .memoryCache { MemoryCache.Builder().maxSizePercent(context, 0.18).build() }
        .diskCache { DiskCache.Builder().directory(File(cacheDir, "zf_image_cache")).maxSizeBytes(96L * 1024 * 1024).build() }
        .build()
}
