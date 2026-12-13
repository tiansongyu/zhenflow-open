#include "zf_api.hpp"
#include "zf_preferences.hpp"
#include "zf_recommendation_cache.hpp"
#include "zf_endpoint.hpp"

#include <borealis/core/logger.hpp>
#include <cpr/cpr.h>
#include <curl/curl.h>

#include <cctype>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <sstream>
#include <vector>

namespace zf {

namespace {

// Switch-safe keep-alive cpr::Session pool (NEVER uses thread_local because
// libnx/Borealis spawns raw Switch threads where C++ TLS destructors are unsafe).
class KeepAliveSessionPool {
public:
    class Lease {
    public:
        Lease(KeepAliveSessionPool& pool, std::unique_ptr<cpr::Session> sess)
            : pool_(pool), sess_(std::move(sess)) {}
        ~Lease() {
            if (sess_) pool_.release(std::move(sess_));
        }
        cpr::Session& operator*() { return *sess_; }
        cpr::Session* operator->() { return sess_.get(); }
    private:
        KeepAliveSessionPool& pool_;
        std::unique_ptr<cpr::Session> sess_;
    };

    static KeepAliveSessionPool& apiPool() {
        static auto* pool = new KeepAliveSessionPool(6);
        return *pool;
    }

    static KeepAliveSessionPool& imagePool() {
        static auto* pool = new KeepAliveSessionPool(6);
        return *pool;
    }

    explicit KeepAliveSessionPool(size_t maxIdle) : maxIdle_(maxIdle) {}

    Lease acquire() {
        std::unique_ptr<cpr::Session> s;
        {
            std::lock_guard<std::mutex> lock(mu_);
            if (!idle_.empty()) {
                s = std::move(idle_.back());
                idle_.pop_back();
            }
        }
        if (!s) {
            s = std::make_unique<cpr::Session>();
            if (auto holder = s->GetCurlHolder(); holder && holder->handle) {
                curl_easy_setopt(holder->handle, CURLOPT_NOSIGNAL, 1L);
            }
        }
        return Lease(*this, std::move(s));
    }

    void release(std::unique_ptr<cpr::Session> s) {
        std::lock_guard<std::mutex> lock(mu_);
        if (!closed_ && idle_.size() < maxIdle_) {
            idle_.push_back(std::move(s));
        }
    }

    void closeAll() {
        std::vector<std::unique_ptr<cpr::Session>> toDestroy;
        {
            std::lock_guard<std::mutex> lock(mu_);
            closed_ = true;
            toDestroy.swap(idle_);
        }
        toDestroy.clear();
    }

private:
    size_t maxIdle_;
    bool closed_ = false;
    std::mutex mu_;
    std::vector<std::unique_ptr<cpr::Session>> idle_;
};

std::string trimTrailingSlash(std::string s) {
    while (!s.empty() && s.back() == '/') {
        s.pop_back();
    }
    return s;
}

std::string defaultPlatformDeviceName() {
#ifdef __SWITCH__
    return "Nintendo Switch";
#else
    return "ZhenFlow Desktop";
#endif
}

std::string defaultPlatformDeviceType() {
#ifdef __SWITCH__
    return "switch";
#else
    return "desktop_native";
#endif
}

}  // namespace

ZhenFlowApi& ZhenFlowApi::instance() {
    static ZhenFlowApi api;
    return api;
}

ZhenFlowApi::ZhenFlowApi() {
#ifdef __SWITCH__
    // Always lock Switch builds to the fixed direct endpoint without exposing raw IP.
    serverUrl_ = defaultDirectServerUrl();
#else
    const char* envUrl = std::getenv("ZHENFLOW_SERVER_URL");
    if (envUrl && *envUrl) {
        serverUrl_ = trimTrailingSlash(envUrl);
    } else {
        serverUrl_ = defaultDirectServerUrl();
    }
#endif
    loadPersistedSession();
}

std::string ZhenFlowApi::getServerUrl() const {
    std::lock_guard<std::mutex> lock(authMutex_);
    return serverUrl_;
}

std::string ZhenFlowApi::resolveUrl(const std::string& pathOrUrl) const {
    if (pathOrUrl.empty()) return "";
    if (pathOrUrl.rfind("http://", 0) == 0 || pathOrUrl.rfind("https://", 0) == 0) {
        return pathOrUrl;
    }
    std::string base = getServerUrl();
    if (pathOrUrl.front() == '/') {
        return base + pathOrUrl;
    }
    return base + "/" + pathOrUrl;
}

bool ZhenFlowApi::isLoggedIn() const {
    std::lock_guard<std::mutex> lock(authMutex_);
    return loggedIn_ && !accessToken_.empty();
}

AuthUser ZhenFlowApi::getCurrentUser() const {
    std::lock_guard<std::mutex> lock(authMutex_);
    return currentUser_;
}

std::string ZhenFlowApi::getAccessToken() const {
    std::lock_guard<std::mutex> lock(authMutex_);
    return accessToken_;
}

void ZhenFlowApi::setSession(const AuthUser& user,
                             const std::string& accessToken,
                             const std::string& refreshToken) {
    {
        std::lock_guard<std::mutex> lock(authMutex_);
        currentUser_ = user;
        accessToken_ = accessToken;
        refreshToken_ = refreshToken;
        loggedIn_ = !accessToken.empty();
    }
    savePersistedSession();
}

void ZhenFlowApi::clearSession() {
    {
        std::lock_guard<std::mutex> lock(authMutex_);
        currentUser_ = AuthUser{};
        accessToken_.clear();
        refreshToken_.clear();
        loggedIn_ = false;
    }
    clearResponseCache();
    prefs::PreferencesStore::instance().clearHomeSnapshot();
    std::error_code ec;
    std::filesystem::remove(sessionFilePath(), ec);
}

std::string ZhenFlowApi::sessionFilePath() const {
#ifdef __SWITCH__
    return "sdmc:/config/zhenflow/session.json";
#else
    const char* home = std::getenv("HOME");
    std::string dir = home && *home ? (std::string(home) + "/.config/zhenflow") : ".";
    return dir + "/session.json";
#endif
}

ZhenFlowApi::StartupRouteOverride ZhenFlowApi::getStartupRouteOverride() const {
    std::lock_guard<std::mutex> lock(authMutex_);
    return startupOverride_;
}

void ZhenFlowApi::loadPersistedSession() {
    // Skip restoring persisted session when headless auto-login credentials are explicitly supplied.
    const char* autoUser = std::getenv("ZHENFLOW_AUTO_USER");
    const char* autoPass = std::getenv("ZHENFLOW_AUTO_PASS");
    if (autoUser && *autoUser && autoPass && *autoPass) {
        return;
    }
    std::ifstream in(sessionFilePath());
    if (!in.is_open()) return;
    try {
        nlohmann::json j;
        in >> j;
        const std::string savedSrv = json_util::str(j, "server_url");
        const bool serverCompatible = savedSrv.empty() || savedSrv == "direct" || savedSrv == serverUrl_;
        if (serverCompatible && !json_util::str(j, "access_token").empty()) {
            accessToken_ = json_util::str(j, "access_token");
            refreshToken_ = json_util::str(j, "refresh_token");
            if (j.contains("user") && j["user"].is_object()) {
                currentUser_ = AuthUser::fromJson(j["user"]);
            }
            loggedIn_ = true;
            if (j.contains("test_tab")) startupOverride_.tab = json_util::num_int(j, "test_tab", -1);
            startupOverride_.search_query = json_util::str(j, "test_search");
            startupOverride_.media_title = json_util::str(j, "test_media_title");
            startupOverride_.open_quark_qr = json_util::flag(j, "test_quark_qr", false);
            startupOverride_.auto_play = json_util::flag(j, "test_auto_play", false);
            startupOverride_.auto_open_menu = json_util::flag(j, "test_open_menu", false);
        }
    } catch (...) {
        // Ignore malformed local session cache
    }
}

void ZhenFlowApi::savePersistedSession() const {
    std::string path = sessionFilePath();
    std::error_code ec;
    std::filesystem::create_directories(std::filesystem::path(path).parent_path(), ec);
    std::ofstream out(path, std::ios::trunc);
    if (!out.is_open()) return;
    std::lock_guard<std::mutex> lock(authMutex_);
    nlohmann::json j = {
        {"endpoint_mode", "direct"},
        {"access_token", accessToken_},
        {"refresh_token", refreshToken_},
        {"user", {
            {"id", currentUser_.id},
            {"username", currentUser_.username},
            {"display_name", currentUser_.display_name},
            {"avatar_color", currentUser_.avatar_color},
            {"role", currentUser_.role},
        }},
    };
    out << j.dump(2);
}

std::string ZhenFlowApi::urlEncode(const std::string& value) {
    std::ostringstream escaped;
    escaped.fill('0');
    escaped << std::hex;
    for (unsigned char c : value) {
        if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
            escaped << c;
        } else {
            escaped << std::uppercase;
            escaped << '%' << std::setw(2) << int(c);
            escaped << std::nouppercase;
        }
    }
    return escaped.str();
}

bool ZhenFlowApi::getCachedJson(const std::string& key, std::string& outBody) {
    std::lock_guard<std::mutex> lock(jsonCacheMutex_);
    auto it = jsonCache_.find(key);
    if (it == jsonCache_.end()) return false;
    if (std::chrono::steady_clock::now() > it->second.expiresAt) {
        jsonCache_.erase(it);
        return false;
    }
    outBody = it->second.body;
    return true;
}

void ZhenFlowApi::putCachedJson(const std::string& key, const std::string& body, int ttlSeconds) {
    if (body.empty() || ttlSeconds <= 0) return;
    std::lock_guard<std::mutex> lock(jsonCacheMutex_);
    auto now = std::chrono::steady_clock::now();
    if (jsonCache_.size() >= kMaxJsonCacheEntries) {
        for (auto it = jsonCache_.begin(); it != jsonCache_.end();) {
            if (now > it->second.expiresAt) it = jsonCache_.erase(it);
            else ++it;
        }
        if (jsonCache_.size() >= kMaxJsonCacheEntries) {
            jsonCache_.erase(jsonCache_.begin());
        }
    }
    jsonCache_[key] = JsonCacheEntry{body, now + std::chrono::seconds(ttlSeconds)};
}

void ZhenFlowApi::clearResponseCache() {
    std::lock_guard<std::mutex> lock(jsonCacheMutex_);
    jsonCache_.clear();
}

ZhenFlowApi::HttpResponseData ZhenFlowApi::request(const std::string& method,
                                                   const std::string& path,
                                                   const std::string& jsonBody,
                                                   bool withAuth,
                                                   int timeoutMs, bool browsing,
                                                   std::optional<std::weak_ptr<void>> owner) {
    if (isShuttingDown()) return {false, 0, "", "应用正在退出"};
    auto generation = browseGeneration();
    if ((owner && owner->expired()) || (browsing && generation % 2)) return {false, 0, "", "播放期间已暂停搜索"};
    std::string url;
    std::string token;
    {
        std::lock_guard<std::mutex> lock(authMutex_);
        url = serverUrl_ + path;
        token = accessToken_;
    }

    cpr::Header headers{
        {"Accept", "application/json"},
        {"Connection", "keep-alive"},
    };
    if (!jsonBody.empty()) {
        headers["Content-Type"] = "application/json";
    }
    if (withAuth && !token.empty()) {
        headers["Authorization"] = "Bearer " + token;
    }

    try {
        auto session = KeepAliveSessionPool::apiPool().acquire();
        session->SetProgressCallback(cpr::ProgressCallback{[this, browsing, generation, owner](auto, auto, auto, auto, intptr_t) {
            return !isShuttingDown() && (!browsing || generation == browseGeneration()) && (!owner || !owner->expired());
        }});
        session->SetUrl(cpr::Url{url});
        session->SetHeader(headers);
        session->SetTimeout(cpr::Timeout{timeoutMs});
        session->SetConnectTimeout(cpr::ConnectTimeout{7000});

        cpr::Response r;
        if (method == "GET") {
            session->SetBody(cpr::Body{});
            r = session->Get();
        } else if (method == "POST") {
            session->SetBody(cpr::Body{jsonBody});
            r = session->Post();
        } else if (method == "PUT") {
            session->SetBody(cpr::Body{jsonBody});
            r = session->Put();
        } else if (method == "DELETE") {
            session->SetBody(cpr::Body{});
            r = session->Delete();
        } else {
            return {false, 0, "", "Unsupported HTTP method"};
        }

        HttpResponseData out;
        if (r.error) {
            out.transportOk = false;
            out.statusCode = r.status_code;
            out.error = sanitizeNetworkError(r.error.message);
            return out;
        }
        out.transportOk = true;
        out.statusCode = r.status_code;
        out.body = std::move(r.text);
        return out;
    } catch (const std::exception& e) {
        return {false, 0, "", sanitizeNetworkError(e.what())};
    } catch (...) {
        return {false, 0, "", "网络连接异常，请稍后重试"};
    }
}

std::string ZhenFlowApi::extractErrorMessage(const HttpResponseData& resp) {
    if (!resp.transportOk) {
        return sanitizeNetworkError(resp.error);
    }
    if (!resp.body.empty()) {
        try {
            auto j = nlohmann::json::parse(resp.body);
            std::string msg = json_util::str(j, "message");
            if (msg.empty()) msg = json_util::str(j, "error");
            if (!msg.empty()) return sanitizeNetworkError(msg);
        } catch (...) {
        }
    }
    return "HTTP " + std::to_string(resp.statusCode);
}

ApiResult<AuthResponse> ZhenFlowApi::login(const std::string& username, const std::string& password) {
    nlohmann::json req = {
        {"username", username},
        {"password", password},
        {"device_name", defaultPlatformDeviceName()},
        {"device_type", defaultPlatformDeviceType()},
    };
    auto resp = request("POST", "/api/v1/auth/login", req.dump(), false);
    ApiResult<AuthResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto j = nlohmann::json::parse(resp.body);
        res.data = AuthResponse::fromJson(j);
        setSession(res.data.user, res.data.access_token, res.data.refresh_token);
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<TvQrStartResponse> ZhenFlowApi::startTvQrLogin() {
    nlohmann::json req = {
        {"device_name", defaultPlatformDeviceName()},
    };
    auto resp = request("POST", "/api/v1/auth/tv-qr/start", req.dump(), false, 10000);
    ApiResult<TvQrStartResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = TvQrStartResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = !res.data.session_id.empty() && !res.data.short_code.empty();
        if (!res.ok) res.error = "无效的扫码会话响应";
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<TvQrPollResponse> ZhenFlowApi::pollTvQrLogin(const std::string& sessionId) {
    auto resp = request("GET", "/api/v1/auth/tv-qr/" + urlEncode(sessionId), "", false, 10000);
    ApiResult<TvQrPollResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = TvQrPollResponse::fromJson(nlohmann::json::parse(resp.body));
        if (res.data.status == "approved" && res.data.has_auth && !res.data.auth.access_token.empty()) {
            setSession(res.data.auth.user, res.data.auth.access_token, res.data.auth.refresh_token);
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

VoidResult ZhenFlowApi::logout() {
    auto resp = request("POST", "/api/v1/auth/logout", "{}", true);
    clearSession();
    VoidResult res;
    res.statusCode = resp.statusCode;
    res.ok = resp.transportOk;
    if (!res.ok) res.error = extractErrorMessage(resp);
    return res;
}

ApiResult<MeResponse> ZhenFlowApi::getMe(std::optional<std::weak_ptr<void>> owner) {
    auto resp = request("GET", "/api/v1/me", "", true, 15000, false, owner);
    ApiResult<MeResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = MeResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<std::vector<MediaCard>> ZhenFlowApi::getWatchlist(std::optional<std::weak_ptr<void>> owner) {
    auto resp = request("GET", "/api/v1/me/watchlist", "", true, 15000, false, owner);
    ApiResult<std::vector<MediaCard>> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto j = nlohmann::json::parse(resp.body);
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& item : j["items"]) {
                res.data.push_back(MediaCard::fromJson(item));
            }
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

VoidResult ZhenFlowApi::setWatchlist(const std::string& mediaId, const std::string& listStatus) {
    nlohmann::json req = {{"list_status", listStatus}};
    auto resp = request("PUT", "/api/v1/me/watchlist/" + urlEncode(mediaId), req.dump());
    VoidResult res;
    res.statusCode = resp.statusCode;
    res.ok = resp.transportOk && resp.statusCode >= 200 && resp.statusCode < 300;
    if (!res.ok) res.error = extractErrorMessage(resp);
    return res;
}

VoidResult ZhenFlowApi::removeWatchlist(const std::string& mediaId) {
    auto resp = request("DELETE", "/api/v1/me/watchlist/" + urlEncode(mediaId));
    VoidResult res;
    res.statusCode = resp.statusCode;
    res.ok = resp.transportOk && resp.statusCode >= 200 && resp.statusCode < 300;
    if (!res.ok) res.error = extractErrorMessage(resp);
    return res;
}

ApiResult<ProgressResponse> ZhenFlowApi::reportProgress(const std::string& itemId,
                                                        int64_t positionMs,
                                                        int64_t durationMs,
                                                        const std::string& sourceId,
                                                        int64_t revision) {
    nlohmann::json req = {
        {"position_ms", positionMs},
        {"duration_ms", durationMs},
        {"device_type", defaultPlatformDeviceType()},
        {"revision", revision},
    };
    if (!sourceId.empty()) {
        req["source_id"] = sourceId;
    }
    auto resp = request("PUT", "/api/v1/me/progress/" + urlEncode(itemId), req.dump());
    ApiResult<ProgressResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = ProgressResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<std::vector<WatchHistoryEntry>> ZhenFlowApi::getHistory(int limit, std::optional<std::weak_ptr<void>> owner) {
    auto resp = request("GET", "/api/v1/me/history?limit=" + std::to_string(limit), "", true, 15000, false, owner);
    ApiResult<std::vector<WatchHistoryEntry>> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto j = nlohmann::json::parse(resp.body);
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& item : j["items"]) {
                res.data.push_back(WatchHistoryEntry::fromJson(item));
            }
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<CatalogResponse> ZhenFlowApi::recommendationPage(const std::string& section, const std::string& sort, int page,
                                                              std::weak_ptr<void> owner) {
    constexpr int pageSize = 12;
    int offset = page * pageSize;
    const std::string catalogCat = recommendationCatalogCategory(section);
    if (!catalogCat.empty()) {
        auto res = getCatalog(catalogCat, sort, pageSize, offset, "zh-CN", owner);
        res.data.hasMore = !res.data.items.empty() && offset + pageSize < res.data.total;
        return res;
    }
    const bool platform = isPlatformRecommendationSection(section);
    std::string path = platform ? "/api/v1/recommendations/" +
        std::string(section == "netflix_popular" ? "netflix" : "apple-tv-plus")
        : "/api/v1/charts/" + urlEncode(section);
    path += "?sort=" + urlEncode(sort) + "&limit=12&offset=" + std::to_string(offset);
    auto response = request("GET", path, "", true, 15000, true, owner);
    const bool preview = platform && response.transportOk && response.statusCode == 404;
    if (preview) {
        // Servers predating the platform catalog can still page through their chart snapshot.
        path = "/api/v1/charts/" + urlEncode(section) + "?limit=12&offset=" + std::to_string(offset);
        response = request("GET", path, "", true, 15000, true, owner);
    }
    ApiResult<CatalogResponse> res;
    if (!response.transportOk || response.statusCode != 200) {
        res.error = extractErrorMessage(response);
        return res;
    }
    try {
        res.data = CatalogResponse::fromJson(nlohmann::json::parse(response.body), pageSize);
        res.data.chartPreview = preview;
        if (!platform || preview) res.data.hasMore = offset + pageSize < res.data.total;
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<HomeResponse> ZhenFlowApi::getHome(const std::string& region,
                                               const std::string& locale,
                                               std::optional<std::weak_ptr<void>> owner) {
    std::string path = "/api/v1/home?region=" + urlEncode(region) + "&locale=" + urlEncode(locale);
    auto resp = request("GET", path, "", true, 15000, true, owner);
    ApiResult<HomeResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = HomeResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
        const std::string uid = getCurrentUser().id;
        if (!uid.empty()) {
            prefs::PreferencesStore::instance().saveHomeSnapshot(uid, resp.body);
        }
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

std::optional<HomeResponse> ZhenFlowApi::loadCachedHomeSnapshot() const {
    const std::string uid = getCurrentUser().id;
    if (uid.empty()) return std::nullopt;
    return prefs::PreferencesStore::instance().loadHomeSnapshot(uid);
}

ApiResult<CatalogResponse> ZhenFlowApi::getCatalog(const std::string& category,
                                                   const std::string& sort,
                                                   int limit,
                                                   int offset,
                                                   const std::string& locale,
                                                   std::optional<std::weak_ptr<void>> owner,
                                                   const std::string& region,
                                                   const std::string& genre,
                                                   const std::string& year) {
    std::string normSort = sort;
    if (normSort == "popular") normSort = "popularity";
    else if (normSort == "newest") normSort = "release_date";

    std::string path = "/api/v1/catalog?limit=" + std::to_string(limit) +
                       "&offset=" + std::to_string(offset) +
                       "&locale=" + urlEncode(locale);
    if (!category.empty() && category != "all") {
        path += "&category=" + urlEncode(category);
    }
    if (!region.empty() && region != "all") {
        path += "&region=" + urlEncode(region);
    }
    if (!genre.empty() && genre != "all") {
        path += "&genre=" + urlEncode(genre);
    }
    if (!year.empty() && year != "all") {
        path += "&year=" + urlEncode(year);
    }
    if (!normSort.empty()) {
        path += "&sort=" + urlEncode(normSort);
    }

    ApiResult<CatalogResponse> res;
    if (owner && owner->expired()) {
        res.error = "cancelled";
        return res;
    }
    std::string cached;
    if (getCachedJson(path, cached)) {
        try {
            auto json = nlohmann::json::parse(cached);
            res.data = owner ? CatalogResponse::fromJson(json, limit) : CatalogResponse::fromJson(json);
            res.statusCode = 200;
            res.ok = true;
            return res;
        } catch (...) {
        }
    }

    auto resp = request("GET", path, "", true, 18000, true, owner);
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto json = nlohmann::json::parse(resp.body);
        res.data = owner ? CatalogResponse::fromJson(json, limit) : CatalogResponse::fromJson(json);
        putCachedJson(path, resp.body, 45);
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<std::vector<SuggestItem>> ZhenFlowApi::searchSuggest(const std::string& query,
                                                               const std::string& locale, std::optional<std::weak_ptr<void>> owner) {
    std::string path = "/api/v1/search/suggest?q=" + urlEncode(query) + "&locale=" + urlEncode(locale);
    auto resp = request("GET", path, "", true, 15000, true, owner);
    ApiResult<std::vector<SuggestItem>> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto j = nlohmann::json::parse(resp.body);
        if (j.contains("suggestions") && j["suggestions"].is_array()) {
            for (const auto& item : j["suggestions"]) {
                res.data.push_back(SuggestItem::fromJson(item));
            }
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<SearchResponse> ZhenFlowApi::search(const std::string& query,
                                              const std::string& category,
                                              const std::string& locale, std::optional<std::weak_ptr<void>> owner) {
    std::string path = "/api/v1/search?q=" + urlEncode(query) + "&locale=" + urlEncode(locale);
    if (!category.empty()) {
        path += "&category=" + urlEncode(category);
    }
    auto resp = request("GET", path, "", true, 15000, true, owner);
    ApiResult<SearchResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = SearchResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<MediaDetail> ZhenFlowApi::getMediaDetail(const std::string& mediaId, const std::string& locale) {
    std::string path = "/api/v1/media/" + urlEncode(mediaId) + "?locale=" + urlEncode(locale);
    ApiResult<MediaDetail> res;
    std::string cached;
    if (getCachedJson(path, cached)) {
        try {
            res.data = MediaDetail::fromJson(nlohmann::json::parse(cached));
            res.statusCode = 200;
            res.ok = true;
            return res;
        } catch (...) {
        }
    }
    auto resp = request("GET", path, "", true, 15000, true);
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = MediaDetail::fromJson(nlohmann::json::parse(resp.body));
        putCachedJson(path, resp.body, 30);
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<MediaItemsResponse> ZhenFlowApi::getMediaItems(const std::string& mediaId) {
    std::string path = "/api/v1/media/" + urlEncode(mediaId) + "/items";
    ApiResult<MediaItemsResponse> res;
    std::string cached;
    if (getCachedJson(path, cached)) {
        try {
            res.data = MediaItemsResponse::fromJson(nlohmann::json::parse(cached));
            res.statusCode = 200;
            res.ok = true;
            return res;
        } catch (...) {
        }
    }
    auto resp = request("GET", path, "", true, 15000, true);
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = MediaItemsResponse::fromJson(nlohmann::json::parse(resp.body));
        putCachedJson(path, resp.body, 30);
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<ItemSourcesResponse> ZhenFlowApi::getItemSources(const std::string& itemId, bool refresh, bool browsing, std::optional<std::weak_ptr<void>> owner) {
    std::string path = "/api/v1/items/" + urlEncode(itemId) + "/sources";
    if (refresh) path += "?refresh=true";
    auto resp = request("GET", path, "", true, 35000, browsing, owner);
    ApiResult<ItemSourcesResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = ItemSourcesResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<ItemSubtitlesResponse> ZhenFlowApi::getItemSubtitles(const std::string& itemId, bool forceRefresh) {
    std::string path = "/api/v1/items/" + urlEncode(itemId) + "/subtitles";
    ApiResult<ItemSubtitlesResponse> res;
    std::string cached;
    if (!forceRefresh && getCachedJson(path, cached)) {
        try {
            res.data = ItemSubtitlesResponse::fromJson(nlohmann::json::parse(cached));
            res.statusCode = 200;
            res.ok = true;
            return res;
        } catch (...) {
        }
    }
    auto resp = request("GET", path, "", true, 12000);
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = ItemSubtitlesResponse::fromJson(nlohmann::json::parse(resp.body));
        if (!res.data.subtitles.empty()) {
            putCachedJson(path, resp.body, 120);
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<std::string> ZhenFlowApi::fetchSubtitleText(const std::string& pathOrUrl) {
    ApiResult<std::string> res;
    const auto fullUrl = resolveUrl(pathOrUrl);
    if (fullUrl.empty()) {
        res.error = "字幕地址为空";
        return res;
    }
    constexpr size_t maxSubBytes = 4 * 1024 * 1024;
    try {
        auto session = KeepAliveSessionPool::apiPool().acquire();
        session->SetUrl(cpr::Url{fullUrl});
        cpr::Header headers{
            {"User-Agent", "ZhenFlow-Native/" ZF_APP_VERSION},
            {"Accept", "text/vtt,text/plain,*/*"},
        };
        if (fullUrl.rfind(getServerUrl(), 0) == 0) {
            auto tok = getAccessToken();
            if (!tok.empty()) headers["Authorization"] = "Bearer " + tok;
        }
        session->SetHeader(headers);
        session->SetBody(cpr::Body{});
        session->SetTimeout(cpr::Timeout{15000});
        session->SetConnectTimeout(cpr::ConnectTimeout{7000});
        session->SetProgressCallback(cpr::ProgressCallback{[](auto total, auto now, auto, auto, intptr_t) {
            return now <= static_cast<int64_t>(maxSubBytes) && total <= static_cast<int64_t>(maxSubBytes);
        }});
        auto r = session->Get();
        res.statusCode = r.status_code;
        if (r.error) {
            res.error = sanitizeNetworkError(r.error.message);
            return res;
        }
        if (r.status_code < 200 || r.status_code >= 300) {
            res.error = "HTTP " + std::to_string(r.status_code);
            return res;
        }
        if (r.text.empty()) {
            res.error = "字幕内容为空";
            return res;
        }
        res.data = std::move(r.text);
        res.ok = true;
        return res;
    } catch (const std::exception& e) {
        res.error = sanitizeNetworkError(e.what());
        return res;
    }
}

ApiResult<PlaybackPlan> ZhenFlowApi::resolvePlayback(const std::string& itemId, const std::string& sourceId,
                                                          std::optional<std::weak_ptr<void>> owner) {
    nlohmann::json req = {
        {"item_id", itemId},
        {"caps", ClientCaps::forCurrentPlatform().toJson()},
    };
    if (!sourceId.empty()) {
        req["source_id"] = sourceId;
    }
    auto resp = request("POST", "/api/v1/playback/resolve", req.dump(), true, 80000, false, owner);
    ApiResult<PlaybackPlan> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = PlaybackPlan::fromJson(nlohmann::json::parse(resp.body));
#ifdef __SWITCH__
        res.data.preferQuarkVariant(ClientCaps::forCurrentPlatform().max_height, true);
#endif
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<QuarkQrStartResponse> ZhenFlowApi::startQuarkQr(const std::string& providerType) {
    nlohmann::json req = {{"provider_type", providerType}};
    auto resp = request("POST", "/api/v1/me/cloud/quark/qr/start", req.dump());
    ApiResult<QuarkQrStartResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = QuarkQrStartResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<QuarkQrPollResponse> ZhenFlowApi::pollQuarkQr(const std::string& sessionId) {
    auto resp = request("GET", "/api/v1/me/cloud/quark/qr/" + urlEncode(sessionId));
    ApiResult<QuarkQrPollResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = QuarkQrPollResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<QuarkQrPollResponse> ZhenFlowApi::confirmQuarkDemo(const std::string& sessionId) {
    auto resp = request("POST", "/api/v1/me/cloud/quark/qr/" + urlEncode(sessionId) + "/confirm-demo", "{}");
    ApiResult<QuarkQrPollResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = QuarkQrPollResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<std::vector<CloudAccountSummary>> ZhenFlowApi::getCloudAccounts() {
    auto resp = request("GET", "/api/v1/me/cloud/accounts");
    ApiResult<std::vector<CloudAccountSummary>> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        auto j = nlohmann::json::parse(resp.body);
        if (j.contains("accounts") && j["accounts"].is_array()) {
            for (const auto& a : j["accounts"]) {
                res.data.push_back(CloudAccountSummary::fromJson(a));
            }
        }
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

ApiResult<PurgeSandboxResponse> ZhenFlowApi::purgeQuarkSandbox() {
    auto resp = request("POST", "/api/v1/me/cloud/quark/sandbox/purge", "{}");
    ApiResult<PurgeSandboxResponse> res;
    res.statusCode = resp.statusCode;
    if (!resp.transportOk || resp.statusCode < 200 || resp.statusCode >= 300) {
        res.error = extractErrorMessage(resp);
        return res;
    }
    try {
        res.data = PurgeSandboxResponse::fromJson(nlohmann::json::parse(resp.body));
        res.ok = true;
    } catch (const std::exception& e) {
        res.error = e.what();
    }
    return res;
}

std::shared_ptr<void> ZhenFlowApi::beginPlayback() {
    auto previous = browseGeneration();
    if (previous % 2 || !browseGeneration_.compare_exchange_strong(previous, previous + 1)) return {};
    clearImageCache();
    clearResponseCache();
    return std::shared_ptr<void>(this, [this](void*) {
        ++browseGeneration_;
    });
}

void ZhenFlowApi::beginShutdown() {
    if (!shuttingDown_.exchange(true, std::memory_order_acq_rel)) {
        // Bump generation so any in-flight browsing/image transfers abort immediately.
        ++browseGeneration_;
    }
}

void ZhenFlowApi::closeIdleConnections() {
    KeepAliveSessionPool::apiPool().closeAll();
    KeepAliveSessionPool::imagePool().closeAll();
}

ZhenFlowApi::ImageBytes ZhenFlowApi::fetchImageBytes(const std::string& url,
                                                     std::weak_ptr<int> pending,
                                                     bool& retryable) {
    if (isShuttingDown()) return {};
    const auto fullUrl = resolveUrl(url);
    const auto generation = browseGeneration();
    if (fullUrl.empty() || generation % 2 || pending.expired()) return {};
    {
        std::lock_guard<std::mutex> lock(imageCacheMutex_);
        auto it = imageCacheMap_.find(fullUrl);
        if (it != imageCacheMap_.end()) {
            imageCacheList_.splice(imageCacheList_.begin(), imageCacheList_, it->second);
            return it->second->bytes;
        }
    }
    constexpr size_t maxBytes = 6 * 1024 * 1024;
    auto session = KeepAliveSessionPool::imagePool().acquire();
    session->SetUrl(cpr::Url{fullUrl});
    session->SetHeader(cpr::Header{{"User-Agent", "ZhenFlow-Native/" ZF_APP_VERSION}});
    session->SetTimeout(cpr::Timeout{12000});
    session->SetConnectTimeout(cpr::ConnectTimeout{5000});
    session->SetProgressCallback(cpr::ProgressCallback{[this, generation, pending](auto total, auto now, auto, auto, intptr_t) {
        return !isShuttingDown() && !pending.expired() && generation == browseGeneration() && now <= static_cast<int64_t>(maxBytes) && total <= static_cast<int64_t>(maxBytes);
    }});
    auto r = session->Get();
    retryable = r.error || r.status_code == 408 || r.status_code == 429 || r.status_code >= 500;
    if (r.error || r.status_code < 200 || r.status_code >= 300 || r.text.empty() || r.text.size() > maxBytes)
        return {};
    retryable = true;  // a successful HTTP response can still be an HTML error page
    return std::make_shared<const std::string>(std::move(r.text));
}

void ZhenFlowApi::cacheDecodedImage(const std::string& url, ImageBytes bytes, uint64_t generation) {
    if (bytes->size() > kMaxImageCacheBytes / 2) return;
    auto fullUrl = resolveUrl(url);
    std::lock_guard<std::mutex> lock(imageCacheMutex_);
    if (generation != browseGeneration() || imageCacheMap_.count(fullUrl)) return;
    while (imageCacheBytes_ + bytes->size() > kMaxImageCacheBytes && !imageCacheList_.empty()) {
        const auto& tail = imageCacheList_.back();
        imageCacheBytes_ -= tail.bytes->size();
        imageCacheMap_.erase(tail.key);
        imageCacheList_.pop_back();
    }
    imageCacheBytes_ += bytes->size();
    imageCacheList_.push_front(CacheEntry{fullUrl, std::move(bytes)});
    imageCacheMap_[fullUrl] = imageCacheList_.begin();
}

void ZhenFlowApi::clearImageCache() {
    (void)clearImageCacheWithStats();
}

std::pair<size_t, size_t> ZhenFlowApi::clearImageCacheWithStats() {
    std::lock_guard<std::mutex> lock(imageCacheMutex_);
    const size_t count = imageCacheList_.size();
    const size_t bytes = imageCacheBytes_;
    imageCacheList_.clear();
    imageCacheMap_.clear();
    imageCacheBytes_ = 0;
    return {count, bytes};
}

}  // namespace zf
