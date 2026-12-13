#pragma once

#include "zf_endpoint.hpp"

#include <cstddef>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

namespace zf {

enum class OtaState {
    Idle,
    Checking,
    UpToDate,
    UpdateAvailable,
    Downloading,
    Verifying,
    Installing,
    ReadyToRestart,
    Error,
};

struct OtaSnapshot {
    OtaState state = OtaState::Idle;
    std::string currentVersion;
    std::string latestVersion;
    std::string targetPath;
    std::string message;
    int progressPercent = 0;
    size_t receivedBytes = 0;
    size_t totalBytes = 0;
    double speedBytesPerSec = 0.0;
    bool canHotReload = false;
};

namespace ota {

inline constexpr const char* kUpdatesDir = "sdmc:/switch/ZhenFlow-updates";
inline constexpr const char* kDefaultInstallPath = "sdmc:/switch/ZhenFlow/ZhenFlow.nro";

inline int versionNumber(const std::string& value) {
    int number = 0;
    int parts = 0;
    size_t pos = 0;
    while (pos < value.size() && parts < 3) {
        const size_t start = pos;
        int part = 0;
        while (pos < value.size() && value[pos] >= '0' && value[pos] <= '9') {
            part = part * 10 + (value[pos++] - '0');
            if (pos - start > 3) return -1;
        }
        if (pos == start || (pos - start > 1 && value[start] == '0')) return -1;
        number = number * 1000 + part;
        ++parts;
        if (pos == value.size()) break;
        if (value[pos++] != '.' || pos == value.size()) return -1;
    }
    if (parts < 2 || pos != value.size()) return -1;
    return parts == 2 ? number * 1000 : number;
}

inline char asciiLower(char c) {
    return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
}

inline bool startsWithInsensitive(const std::string& s, const std::string& prefix) {
    if (s.size() < prefix.size()) return false;
    for (size_t i = 0; i < prefix.size(); ++i) {
        if (asciiLower(s[i]) != asciiLower(prefix[i])) return false;
    }
    return true;
}

inline bool endsWithInsensitive(const std::string& s, const std::string& suffix) {
    if (s.size() < suffix.size()) return false;
    const size_t off = s.size() - suffix.size();
    for (size_t i = 0; i < suffix.size(); ++i) {
        if (asciiLower(s[off + i]) != asciiLower(suffix[i])) return false;
    }
    return true;
}

inline bool isUpdatesDirPath(const std::string& path) {
    return startsWithInsensitive(path, std::string(kUpdatesDir) + "/");
}

inline bool isValidSdmcNroPath(const std::string& path) {
    if (path.size() < 11 || path.size() >= 480) return false;
    if (!startsWithInsensitive(path, "sdmc:/")) return false;
    if (!endsWithInsensitive(path, ".nro")) return false;
    if (path.find("..") != std::string::npos) return false;
    return true;
}

inline std::string resolvePrimaryInstallPath(const std::string& argv0,
                                             const std::vector<std::string>& existingCandidates) {
    if (isValidSdmcNroPath(argv0) && !isUpdatesDirPath(argv0)) {
        return argv0;
    }
    for (const auto& cand : existingCandidates) {
        if (isValidSdmcNroPath(cand) && !isUpdatesDirPath(cand)) {
            return cand;
        }
    }
    return kDefaultInstallPath;
}

inline std::string parentDirectory(const std::string& path) {
    const size_t slash = path.rfind('/');
    if (slash == std::string::npos) return {};
    return path.substr(0, slash);
}

inline std::string formatDownloadProgress(size_t received, size_t total) {
    char buf[64];
    if (total == 0) {
        std::snprintf(buf, sizeof(buf), "%.1f MB", static_cast<double>(received) / (1024.0 * 1024.0));
        return buf;
    }
    const size_t clamped = received > total ? total : received;
    const int pct = static_cast<int>((clamped * 100ULL) / total);
    std::snprintf(buf, sizeof(buf), "%d%% (%.1f / %.1f MB)",
                  pct,
                  static_cast<double>(clamped) / (1024.0 * 1024.0),
                  static_cast<double>(total) / (1024.0 * 1024.0));
    return buf;
}

inline std::string formatTransferSpeed(double bytesPerSec) {
    if (bytesPerSec <= 1.0) return "";
    char buf[32];
    if (bytesPerSec >= 1024.0 * 1024.0) {
        std::snprintf(buf, sizeof(buf), "%.2f MB/s", bytesPerSec / (1024.0 * 1024.0));
    } else if (bytesPerSec >= 1024.0) {
        std::snprintf(buf, sizeof(buf), "%.0f KB/s", bytesPerSec / 1024.0);
    } else {
        std::snprintf(buf, sizeof(buf), "%.0f B/s", bytesPerSec);
    }
    return buf;
}

inline bool validateNroBufferHeader(const unsigned char* data, size_t size, size_t expectedSize) {
    if (!data || size < 0x80 || size != expectedSize) return false;
    return std::memcmp(data + 16, "NRO0", 4) == 0;
}

// Startup OTA gate invariant: blocks entering main app until explicitly UpToDate.
inline bool shouldBlockAppStartup(OtaState state) {
    return state != OtaState::UpToDate;
}

inline float otaProgressBarRatio(OtaState state, int progressPercent) {
    if (state == OtaState::Verifying || state == OtaState::Installing ||
        state == OtaState::ReadyToRestart || state == OtaState::UpToDate) {
        return 1.0f;
    }
    if (state != OtaState::Downloading) return 0.0f;
    if (progressPercent <= 0) return 0.0f;
    if (progressPercent >= 100) return 1.0f;
    return static_cast<float>(progressPercent) / 100.0f;
}

inline std::string buildOtaBaseUrl(const std::string& serverUrl) {
    std::string base = serverUrl.empty() ? zf::defaultDirectServerUrl() : serverUrl;
    while (!base.empty() && base.back() == '/') base.pop_back();
    if (base.empty()) base = zf::defaultDirectServerUrl();
    return base + "/downloads/ota/";
}

} // namespace ota

using OtaListener = std::function<void(const OtaSnapshot&)>;

#ifdef __SWITCH__
void initUpdater(int argc, char* argv[]);
void setOtaListener(OtaListener listener);
void startSilentOtaCheck();
void startBlockingOtaCheck();
void finishStartupOta();
void syncAfterOtaRestart();
bool applyInstalledUpdateNow();
OtaSnapshot getOtaSnapshot();
void shutdownUpdater();
#else
inline void initUpdater(int, char*[]) {}
inline void setOtaListener(OtaListener) {}
inline void startSilentOtaCheck() {}
inline void startBlockingOtaCheck() {}
inline void finishStartupOta() {}
inline void syncAfterOtaRestart() {}
inline bool applyInstalledUpdateNow() { return false; }
inline OtaSnapshot getOtaSnapshot() {
    OtaSnapshot s;
    s.state = OtaState::UpToDate;
#ifdef ZF_APP_VERSION
    s.currentVersion = ZF_APP_VERSION;
#else
    s.currentVersion = "0.0.0";
#endif
    s.message = "当前已是最新版本";
    s.progressPercent = 100;
    return s;
}
inline void shutdownUpdater() {}
#endif

} // namespace zf
