#pragma once

#include "zf_models.hpp"

#include <atomic>
#include <chrono>
#include <memory>
#include <optional>
#include <list>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace zf {

template <typename T>
struct ApiResult {
    bool ok = false;
    long statusCode = 0;
    std::string error;
    T data{};
};

struct VoidResult {
    bool ok = false;
    long statusCode = 0;
    std::string error;
};

class ZhenFlowApi {
public:
    static ZhenFlowApi& instance();

    std::string getServerUrl() const;
    std::string resolveUrl(const std::string& pathOrUrl) const;

    bool isLoggedIn() const;
    AuthUser getCurrentUser() const;
    std::string getAccessToken() const;
    void setSession(const AuthUser& user, const std::string& accessToken, const std::string& refreshToken);
    void clearSession();

    // Optional automated test route fields loaded from session.json (empty in normal use)
    struct StartupRouteOverride {
        int tab = -1;
        std::string search_query;
        std::string media_title;
        bool open_quark_qr = false;
        bool auto_play = false;
        bool auto_open_menu = false;
    };
    StartupRouteOverride getStartupRouteOverride() const;

    // Auth
    ApiResult<AuthResponse> login(const std::string& username, const std::string& password);
    ApiResult<TvQrStartResponse> startTvQrLogin();
    ApiResult<TvQrPollResponse> pollTvQrLogin(const std::string& sessionId);
    VoidResult logout();

    // User & Profile
    ApiResult<MeResponse> getMe(std::optional<std::weak_ptr<void>> owner = {});
    ApiResult<std::vector<MediaCard>> getWatchlist(std::optional<std::weak_ptr<void>> owner = {});
    VoidResult setWatchlist(const std::string& mediaId, const std::string& listStatus = "want_to_watch");
    VoidResult removeWatchlist(const std::string& mediaId);
    ApiResult<ProgressResponse> reportProgress(const std::string& itemId,
                                               int64_t positionMs,
                                               int64_t durationMs,
                                               const std::string& sourceId = "",
                                               int64_t revision = 1);
    ApiResult<std::vector<WatchHistoryEntry>> getHistory(int limit = 50, std::optional<std::weak_ptr<void>> owner = {});

    // Discovery & Search
    ApiResult<CatalogResponse> recommendationPage(const std::string& section, const std::string& sort, int page,
                                                   std::weak_ptr<void> owner);
    ApiResult<HomeResponse> getHome(const std::string& region = "US",
                                    const std::string& locale = "zh-CN",
                                    std::optional<std::weak_ptr<void>> owner = {});
    std::optional<HomeResponse> loadCachedHomeSnapshot() const;
    ApiResult<CatalogResponse> getCatalog(const std::string& category = "",
                                          const std::string& sort = "popularity",
                                          int limit = 24,
                                          int offset = 0,
                                          const std::string& locale = "zh-CN",
                                          std::optional<std::weak_ptr<void>> owner = {},
                                          const std::string& region = "",
                                          const std::string& genre = "",
                                          const std::string& year = "");
    ApiResult<std::vector<SuggestItem>> searchSuggest(const std::string& query, const std::string& locale = "zh-CN", std::optional<std::weak_ptr<void>> owner = {});
    ApiResult<SearchResponse> search(const std::string& query,
                                     const std::string& category = "",
                                     const std::string& locale = "zh-CN", std::optional<std::weak_ptr<void>> owner = {});

    // Media & Playback
    ApiResult<MediaDetail> getMediaDetail(const std::string& mediaId, const std::string& locale = "zh-CN");
    ApiResult<MediaItemsResponse> getMediaItems(const std::string& mediaId);
    ApiResult<ItemSourcesResponse> getItemSources(const std::string& itemId, bool refresh = false, bool browsing = true, std::optional<std::weak_ptr<void>> owner = {});
    ApiResult<ItemSubtitlesResponse> getItemSubtitles(const std::string& itemId, bool forceRefresh = false);
    ApiResult<std::string> fetchSubtitleText(const std::string& pathOrUrl);
    ApiResult<PlaybackPlan> resolvePlayback(const std::string& itemId, const std::string& sourceId = "",
                                            std::optional<std::weak_ptr<void>> owner = {});

    // Quark Cloud BYOA
    ApiResult<QuarkQrStartResponse> startQuarkQr(const std::string& providerType = "quark_tv");
    ApiResult<QuarkQrPollResponse> pollQuarkQr(const std::string& sessionId);
    ApiResult<QuarkQrPollResponse> confirmQuarkDemo(const std::string& sessionId);
    ApiResult<std::vector<CloudAccountSummary>> getCloudAccounts();
    ApiResult<PurgeSandboxResponse> purgeQuarkSandbox();

    // Image fetcher with bounded LRU cache (6 MB cap on Switch)
    using ImageBytes = std::shared_ptr<const std::string>;
    ImageBytes fetchImageBytes(const std::string& url, std::weak_ptr<int> pending, bool& retryable);
    void cacheDecodedImage(const std::string& url, ImageBytes bytes, uint64_t generation);

    uint64_t browseGeneration() const { return browseGeneration_.load(); }
    bool playbackActive() const { return browseGeneration() % 2 != 0; }
    std::shared_ptr<void> beginPlayback();
    void beginShutdown();
    bool isShuttingDown() const { return shuttingDown_.load(std::memory_order_acquire); }
    void closeIdleConnections();
    void clearImageCache();
    std::pair<size_t, size_t> clearImageCacheWithStats();
    void clearResponseCache();

    static std::string urlEncode(const std::string& value);

private:
    ZhenFlowApi();
    ZhenFlowApi(const ZhenFlowApi&) = delete;
    ZhenFlowApi& operator=(const ZhenFlowApi&) = delete;

    struct HttpResponseData {
        bool transportOk = false;
        long statusCode = 0;
        std::string body;
        std::string error;
    };

    HttpResponseData request(const std::string& method,
                             const std::string& path,
                             const std::string& jsonBody = "",
                             bool withAuth = true,
                             int timeoutMs = 15000, bool browsing = false,
                             std::optional<std::weak_ptr<void>> owner = {});
    bool getCachedJson(const std::string& key, std::string& outBody);
    void putCachedJson(const std::string& key, const std::string& body, int ttlSeconds);
    static std::string extractErrorMessage(const HttpResponseData& resp);
    void loadPersistedSession();
    void savePersistedSession() const;
    std::string sessionFilePath() const;

    std::atomic<uint64_t> browseGeneration_{0};
    std::atomic<bool> shuttingDown_{false};
    mutable std::mutex authMutex_;
    std::string serverUrl_;
    std::string accessToken_;
    std::string refreshToken_;
    AuthUser currentUser_;
    bool loggedIn_ = false;
    StartupRouteOverride startupOverride_;

    // Short-TTL JSON cache for instant Switch UI back/forward navigation
    struct JsonCacheEntry {
        std::string body;
        std::chrono::steady_clock::time_point expiresAt;
    };
    std::mutex jsonCacheMutex_;
    std::unordered_map<std::string, JsonCacheEntry> jsonCache_;
    static constexpr size_t kMaxJsonCacheEntries = 128;

    // LRU image cache
    struct CacheEntry {
        std::string key;
        ImageBytes bytes;
    };
    std::mutex imageCacheMutex_;
    std::list<CacheEntry> imageCacheList_;
    std::unordered_map<std::string, std::list<CacheEntry>::iterator> imageCacheMap_;
    size_t imageCacheBytes_ = 0;
#ifdef __SWITCH__
    static constexpr size_t kMaxImageCacheBytes = 6ULL * 1024ULL * 1024ULL;
#else
    static constexpr size_t kMaxImageCacheBytes = 64ULL * 1024ULL * 1024ULL;
#endif
};

}  // namespace zf
