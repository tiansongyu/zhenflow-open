#pragma once

#include "zf_models.hpp"

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

namespace zf::prefs {

inline constexpr size_t kMaxRecentSearches = 8;
inline constexpr double kNextEpisodePromptLeadSec = 20.0;
inline constexpr double kMinDurationForNextEpPromptSec = 90.0;

inline int normalizeSkipIntroSeconds(int seconds) {
    if (seconds <= 60) return 60;
    if (seconds <= 90) return 90;
    return 120;
}

inline int cycleSkipIntroSeconds(int current) {
    const int norm = normalizeSkipIntroSeconds(current);
    if (norm == 60) return 90;
    if (norm == 90) return 120;
    return 60;
}

inline std::string trimQuery(const std::string& raw) {
    const size_t start = raw.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) return {};
    const size_t end = raw.find_last_not_of(" \t\r\n");
    return raw.substr(start, end - start + 1);
}

struct ClientPreferences {
    bool perfBoostEnabled = true;      // Switch whole-device perf boost (default ON)
    bool autoPlayNext = true;          // Auto-play next episode on EOF (default ON)
    bool defaultSubtitlesOn = false;   // Default subtitles OFF unless user enables in Settings
    int skipIntroSeconds = 90;         // 60 / 90 / 120
    std::vector<std::string> recentSearches;

    void addRecentSearch(const std::string& rawQuery) {
        std::string q = trimQuery(rawQuery);
        if (q.empty()) return;
        recentSearches.erase(
            std::remove(recentSearches.begin(), recentSearches.end(), q),
            recentSearches.end());
        recentSearches.insert(recentSearches.begin(), std::move(q));
        if (recentSearches.size() > kMaxRecentSearches) {
            recentSearches.resize(kMaxRecentSearches);
        }
    }

    void clearRecentSearches() {
        recentSearches.clear();
    }

    nlohmann::json toJson() const {
        return nlohmann::json{
            {"perf_boost_enabled", perfBoostEnabled},
            {"auto_play_next", autoPlayNext},
            {"default_subtitles_on", defaultSubtitlesOn},
            {"skip_intro_seconds", normalizeSkipIntroSeconds(skipIntroSeconds)},
            {"recent_searches", recentSearches},
        };
    }

    static ClientPreferences fromJson(const nlohmann::json& j) {
        ClientPreferences p;
        if (!j.is_object()) return p;
        p.perfBoostEnabled = json_util::flag(j, "perf_boost_enabled", true);
        p.autoPlayNext = json_util::flag(j, "auto_play_next", true);
        p.defaultSubtitlesOn = json_util::flag(j, "default_subtitles_on", false);
        p.skipIntroSeconds = normalizeSkipIntroSeconds(json_util::num_int(j, "skip_intro_seconds", 90));
        auto rawList = json_util::str_vec(j, "recent_searches");
        for (const auto& q : rawList) {
            std::string trimmed = trimQuery(q);
            if (trimmed.empty()) continue;
            if (std::find(p.recentSearches.begin(), p.recentSearches.end(), trimmed) != p.recentSearches.end()) {
                continue;
            }
            p.recentSearches.push_back(std::move(trimmed));
            if (p.recentSearches.size() >= kMaxRecentSearches) break;
        }
        return p;
    }
};

// Pure progressive seek accelerator (10s -> 30s -> 60s on rapid repeated left/right presses)
struct ProgressiveSeekState {
    int lastDir = 0;  // -1 = backward, +1 = forward
    int streak = 0;
    int64_t lastEventMs = -100000;

    static constexpr int64_t kChainWindowMs = 1100;

    double stepSeconds(int dir, int64_t nowMs) {
        if (dir == 0) return 0.0;
        const int normDir = dir > 0 ? 1 : -1;
        if (normDir == lastDir && (nowMs - lastEventMs) >= 0 && (nowMs - lastEventMs) <= kChainWindowMs) {
            ++streak;
        } else {
            lastDir = normDir;
            streak = 1;
        }
        lastEventMs = nowMs;

        double mag = 10.0;
        if (streak >= 5) {
            mag = 60.0;
        } else if (streak >= 3) {
            mag = 30.0;
        }
        return static_cast<double>(normDir) * mag;
    }

    void reset() {
        lastDir = 0;
        streak = 0;
        lastEventMs = -100000;
    }
};

// Pure decision: should the pre-EOF "Next Episode" floating pill be visible?
inline bool shouldShowNextEpisodePill(double posSec,
                                      double durSec,
                                      bool hasNextEpisode,
                                      bool dismissed,
                                      bool autoAdvancing) {
    if (!hasNextEpisode || dismissed || autoAdvancing) return false;
    if (durSec < kMinDurationForNextEpPromptSec) return false;
    const double remaining = durSec - posSec;
    return remaining > 0.5 && remaining <= kNextEpisodePromptLeadSec;
}

// Pure decision: should the subtle "Skip Intro" prompt be visible in OSD/player?
inline bool shouldShowSkipIntroPrompt(double posSec,
                                      double durSec,
                                      int skipIntroSeconds,
                                      bool isSeriesLike) {
    if (!isSeriesLike) return false;
    const int skip = normalizeSkipIntroSeconds(skipIntroSeconds);
    if (durSec < static_cast<double>(skip) + 60.0) return false;
    return posSec >= 1.0 && posSec < static_cast<double>(skip);
}

// Pure calculation for safe skip-intro jump delta (never overshoots EOF)
inline double computeSkipIntroDelta(double posSec, double durSec, int skipIntroSeconds) {
    const double step = static_cast<double>(normalizeSkipIntroSeconds(skipIntroSeconds));
    if (durSec <= 0.0) return step;
    const double maxTarget = std::max(posSec, durSec - 5.0);
    return std::max(0.0, std::min(step, maxTarget - posSec));
}

// Pure watchlist category filter matcher ("all" | "movie" | "series" | "anime" | "other")
inline bool matchesWatchlistCategory(const MediaCard& card, const std::string& filter) {
    if (filter.empty() || filter == "all") return true;
    const std::string& cat = !card.content_category.empty() ? card.content_category : card.kind;
    if (filter == "movie") return cat == "movie";
    if (filter == "series") return cat == "series" || cat == "tv";
    if (filter == "anime") return cat == "anime";
    if (filter == "other") {
        return cat != "movie" && cat != "series" && cat != "tv" && cat != "anime";
    }
    return true;
}

// Pure search result category filter matcher ("all" | "movie" | "series" | "anime" | "other")
inline bool matchesSearchCategory(const std::string& kind,
                                  const std::string& contentCategory,
                                  const std::string& filter) {
    if (filter.empty() || filter == "all") return true;
    const std::string& cat = !contentCategory.empty() ? contentCategory : kind;
    if (filter == "movie") return cat == "movie";
    if (filter == "series") return cat == "series" || cat == "tv";
    if (filter == "anime") return cat == "anime";
    if (filter == "other") {
        return cat != "movie" && cat != "series" && cat != "tv" && cat != "anime";
    }
    return true;
}

// Helper: extract up to N unique hot search titles from HomeResponse (with clean fallback)
inline std::vector<std::string> extractHotSearchTitles(const HomeResponse& home, size_t maxCount = 8) {
    std::vector<std::string> out;
    auto pushUnique = [&](const std::string& title) {
        std::string t = trimQuery(title);
        if (t.empty() || out.size() >= maxCount) return;
        if (std::find(out.begin(), out.end(), t) == out.end()) {
            out.push_back(std::move(t));
        }
    };
    if (home.has_hero) pushUnique(home.hero.title);
    for (const auto& sec : home.sections) {
        for (const auto& item : sec.items) {
            pushUnique(item.title);
            if (out.size() >= maxCount) return out;
        }
    }
    return out;
}

inline std::vector<std::string> defaultHotSearchTitles() {
    return {"流浪地球", "猫和老鼠", "瑞克和莫蒂", "进击的巨人", "权力的游戏", "三体", "沙丘", "海贼王"};
}

inline std::string configDirPath() {
#ifdef __SWITCH__
    return "sdmc:/config/zhenflow";
#else
    const char* home = std::getenv("HOME");
    return (home && *home) ? (std::string(home) + "/.config/zhenflow") : ".";
#endif
}

class PreferencesStore {
public:
    static PreferencesStore& instance() {
        static PreferencesStore store;
        return store;
    }

    ClientPreferences get() const {
        std::lock_guard<std::mutex> lock(mu_);
        return prefs_;
    }

    template <typename Fn>
    ClientPreferences update(Fn&& mutator) {
        ClientPreferences copy;
        {
            std::lock_guard<std::mutex> lock(mu_);
            mutator(prefs_);
            prefs_.skipIntroSeconds = normalizeSkipIntroSeconds(prefs_.skipIntroSeconds);
            copy = prefs_;
        }
        saveCopy(copy);
        return copy;
    }

    void recordSearch(const std::string& query) {
        update([&](ClientPreferences& p) { p.addRecentSearch(query); });
    }

    void clearRecentSearches() {
        update([](ClientPreferences& p) { p.clearRecentSearches(); });
    }

    // Home Stale-While-Revalidate local snapshot (scoped per userId)
    void saveHomeSnapshot(const std::string& userId, const std::string& rawJson) const {
        if (userId.empty() || rawJson.empty()) return;
        std::string path = homeSnapshotPath();
        std::error_code ec;
        std::filesystem::create_directories(std::filesystem::path(path).parent_path(), ec);
        std::ofstream out(path, std::ios::trunc);
        if (!out.is_open()) return;
        try {
            nlohmann::json envelope = {
                {"user_id", userId},
                {"payload", nlohmann::json::parse(rawJson)},
            };
            out << envelope.dump();
        } catch (...) {
            // Ignore serialization errors
        }
    }

    std::optional<HomeResponse> loadHomeSnapshot(const std::string& userId) const {
        if (userId.empty()) return std::nullopt;
        std::ifstream in(homeSnapshotPath());
        if (!in.is_open()) return std::nullopt;
        try {
            nlohmann::json envelope;
            in >> envelope;
            if (!envelope.is_object()) return std::nullopt;
            if (json_util::str(envelope, "user_id") != userId) return std::nullopt;
            if (!envelope.contains("payload") || !envelope["payload"].is_object()) return std::nullopt;
            return HomeResponse::fromJson(envelope["payload"]);
        } catch (...) {
            return std::nullopt;
        }
    }

    void clearHomeSnapshot() const {
        std::error_code ec;
        std::filesystem::remove(homeSnapshotPath(), ec);
    }

private:
    PreferencesStore() {
        load();
    }

    std::string prefsPath() const {
        return configDirPath() + "/preferences.json";
    }

    std::string homeSnapshotPath() const {
        return configDirPath() + "/home_snapshot.json";
    }

    void load() {
        std::ifstream in(prefsPath());
        if (!in.is_open()) return;
        try {
            nlohmann::json j;
            in >> j;
            std::lock_guard<std::mutex> lock(mu_);
            prefs_ = ClientPreferences::fromJson(j);
        } catch (...) {
            // Ignore corrupt preferences file
        }
    }

    void saveCopy(const ClientPreferences& copy) const {
        std::string path = prefsPath();
        std::error_code ec;
        std::filesystem::create_directories(std::filesystem::path(path).parent_path(), ec);
        std::ofstream out(path, std::ios::trunc);
        if (!out.is_open()) return;
        out << copy.toJson().dump(2);
    }

    mutable std::mutex mu_;
    ClientPreferences prefs_{};
};

}  // namespace zf::prefs
