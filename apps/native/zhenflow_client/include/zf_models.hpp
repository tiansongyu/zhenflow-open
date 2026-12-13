#pragma once

#include <cstdint>
#include <map>
#include <limits>
#include <nlohmann/json.hpp>
#include <string>
#include <tuple>
#include <vector>

namespace zf {

namespace json_util {

inline std::string str(const nlohmann::json& j, const char* key, const std::string& def = "") {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    if (it == j.end() || it->is_null()) return def;
    if (it->is_string()) return it->get<std::string>();
    if (it->is_number_integer()) return std::to_string(it->get<int64_t>());
    if (it->is_number_float()) return std::to_string(it->get<double>());
    if (it->is_boolean()) return it->get<bool>() ? "true" : "false";
    return def;
}

inline int num_int(const nlohmann::json& j, const char* key, int def = 0) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    if (it == j.end() || it->is_null()) return def;
    if (it->is_number_integer()) return it->get<int>();
    if (it->is_number_float()) return static_cast<int>(it->get<double>());
    return def;
}

inline int64_t num_i64(const nlohmann::json& j, const char* key, int64_t def = 0) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    if (it == j.end() || it->is_null()) return def;
    if (it->is_number_integer()) return it->get<int64_t>();
    if (it->is_number_float()) return static_cast<int64_t>(it->get<double>());
    return def;
}

inline double num_double(const nlohmann::json& j, const char* key, double def = 0.0) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    if (it == j.end() || it->is_null()) return def;
    if (it->is_number()) return it->get<double>();
    return def;
}

inline bool flag(const nlohmann::json& j, const char* key, bool def = false) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    if (it == j.end() || it->is_null()) return def;
    if (it->is_boolean()) return it->get<bool>();
    return def;
}

inline std::vector<std::string> str_vec(const nlohmann::json& j, const char* key) {
    std::vector<std::string> out;
    if (!j.is_object()) return out;
    auto it = j.find(key);
    if (it == j.end() || !it->is_array()) return out;
    for (const auto& v : *it) {
        if (v.is_string()) out.push_back(v.get<std::string>());
    }
    return out;
}

}  // namespace json_util

struct AuthUser {
    std::string id;
    std::string username;
    std::string display_name;
    std::string avatar_color;
    std::string role;

    static AuthUser fromJson(const nlohmann::json& j) {
        AuthUser u;
        u.id = json_util::str(j, "id");
        u.username = json_util::str(j, "username");
        u.display_name = json_util::str(j, "display_name", u.username);
        u.avatar_color = json_util::str(j, "avatar_color", "#6E8EFB");
        u.role = json_util::str(j, "role", "member");
        return u;
    }
};

struct UserPreferences {
    std::string preferred_region = "US";
    std::string preferred_locale = "zh-CN";
    bool prefer_quark_first = true;
    bool auto_skip_intro = false;

    static UserPreferences fromJson(const nlohmann::json& j) {
        UserPreferences p;
        p.preferred_region = json_util::str(j, "preferred_region", "US");
        p.preferred_locale = json_util::str(j, "preferred_locale", "zh-CN");
        p.prefer_quark_first = json_util::flag(j, "prefer_quark_first", true);
        p.auto_skip_intro = json_util::flag(j, "auto_skip_intro", false);
        return p;
    }
};

struct CloudAccountSummary {
    std::string provider_type;
    std::string account_hint;
    bool is_vip = false;
    std::string auth_status;
    std::string sandbox_dir_fid;
    int64_t sandbox_quota_bytes = 0;
    int64_t sandbox_used_bytes = 0;
    int64_t cached_transfer_count = 0;

    static CloudAccountSummary fromJson(const nlohmann::json& j) {
        CloudAccountSummary c;
        c.provider_type = json_util::str(j, "provider_type", "quark_web");
        c.account_hint = json_util::str(j, "account_hint");
        c.is_vip = json_util::flag(j, "is_vip", false);
        c.auth_status = json_util::str(j, "auth_status", "unknown");
        c.sandbox_dir_fid = json_util::str(j, "sandbox_dir_fid");
        c.sandbox_quota_bytes = json_util::num_i64(j, "sandbox_quota_bytes", 0);
        c.sandbox_used_bytes = json_util::num_i64(j, "sandbox_used_bytes", 0);
        c.cached_transfer_count = json_util::num_i64(j, "cached_transfer_count", 0);
        return c;
    }
};

struct MeResponse {
    AuthUser user;
    UserPreferences preferences;
    std::vector<CloudAccountSummary> cloud_accounts;
    int64_t watchlist_count = 0;
    int64_t history_count = 0;
    int64_t continue_count = 0;

    static MeResponse fromJson(const nlohmann::json& j) {
        MeResponse m;
        if (j.contains("user") && j["user"].is_object()) m.user = AuthUser::fromJson(j["user"]);
        if (j.contains("preferences") && j["preferences"].is_object()) {
            m.preferences = UserPreferences::fromJson(j["preferences"]);
        }
        if (j.contains("cloud_accounts") && j["cloud_accounts"].is_array()) {
            for (const auto& item : j["cloud_accounts"]) {
                m.cloud_accounts.push_back(CloudAccountSummary::fromJson(item));
            }
        }
        if (j.contains("stats") && j["stats"].is_object()) {
            m.watchlist_count = json_util::num_i64(j["stats"], "watchlist_count");
            m.history_count = json_util::num_i64(j["stats"], "history_count");
            m.continue_count = json_util::num_i64(j["stats"], "continue_count");
        }
        return m;
    }
};

struct AuthResponse {
    AuthUser user;
    std::string access_token;
    std::string refresh_token;

    static AuthResponse fromJson(const nlohmann::json& j) {
        AuthResponse r;
        if (j.contains("user") && j["user"].is_object()) r.user = AuthUser::fromJson(j["user"]);
        r.access_token = json_util::str(j, "access_token");
        r.refresh_token = json_util::str(j, "refresh_token");
        return r;
    }
};

struct MediaCard {
    std::string id;
    std::string kind;
    std::string content_category;
    std::string title;
    std::string original_title;
    int release_year = 0;
    std::string overview;
    std::string poster_url;
    std::string backdrop_url;
    double douban_rating = 0.0;
    double imdb_rating = 0.0;
    double vote_average = 0.0;
    int runtime_minutes = 0;
    std::vector<std::string> genres;
    int64_t quark_source_count = 0;
    int64_t standard_source_count = 0;
    std::vector<std::string> platforms;
    int64_t main_season_count = 0;
    int64_t main_episode_count = 0;
    std::string watchlist_status;

    static MediaCard fromJson(const nlohmann::json& j) {
        MediaCard c;
        c.id = json_util::str(j, "id");
        c.kind = json_util::str(j, "kind", "movie");
        c.content_category = json_util::str(j, "content_category", "movie");
        c.title = json_util::str(j, "title");
        c.original_title = json_util::str(j, "original_title");
        c.release_year = json_util::num_int(j, "release_year", 0);
        c.overview = json_util::str(j, "overview");
        c.poster_url = json_util::str(j, "poster_url");
        c.backdrop_url = json_util::str(j, "backdrop_url");
        c.douban_rating = json_util::num_double(j, "douban_rating", 0.0);
        c.imdb_rating = json_util::num_double(j, "imdb_rating", 0.0);
        c.vote_average = json_util::num_double(j, "vote_average", 0.0);
        c.runtime_minutes = json_util::num_int(j, "runtime_minutes", 0);
        c.genres = json_util::str_vec(j, "genres");
        c.quark_source_count = json_util::num_i64(j, "quark_source_count", 0);
        c.standard_source_count = json_util::num_i64(j, "standard_source_count", 0);
        c.platforms = json_util::str_vec(j, "platforms");
        c.main_season_count = json_util::num_i64(j, "main_season_count", 0);
        c.main_episode_count = json_util::num_i64(j, "main_episode_count", 0);
        c.watchlist_status = json_util::str(j, "watchlist_status");
        return c;
    }

    double bestRating() const {
        if (douban_rating > 0.0) return douban_rating;
        if (imdb_rating > 0.0) return imdb_rating;
        return vote_average;
    }
};

struct ContinueWatchingItem {
    std::string media_id;
    std::string item_id;
    std::string kind;
    std::string content_category;
    std::string title;
    std::string poster_url;
    std::string backdrop_url;
    std::string still_url;
    int season_number = 1;
    int episode_number = 1;
    std::string item_title;
    int64_t position_ms = 0;
    int64_t duration_ms = 0;
    double progress_percent = 0.0;
    std::string last_watched_at;

    static ContinueWatchingItem fromJson(const nlohmann::json& j) {
        ContinueWatchingItem c;
        c.media_id = json_util::str(j, "media_id");
        c.item_id = json_util::str(j, "item_id");
        c.kind = json_util::str(j, "kind", "movie");
        c.content_category = json_util::str(j, "content_category", "movie");
        c.title = json_util::str(j, "title");
        c.poster_url = json_util::str(j, "poster_url");
        c.backdrop_url = json_util::str(j, "backdrop_url");
        c.still_url = json_util::str(j, "still_url");
        c.season_number = json_util::num_int(j, "season_number", 1);
        c.episode_number = json_util::num_int(j, "episode_number", 1);
        c.item_title = json_util::str(j, "item_title");
        c.position_ms = json_util::num_i64(j, "position_ms", 0);
        c.duration_ms = json_util::num_i64(j, "duration_ms", 0);
        c.progress_percent = json_util::num_double(j, "progress_percent", 0.0);
        c.last_watched_at = json_util::str(j, "last_watched_at");
        return c;
    }
};

struct WatchHistoryEntry {
    std::string id;
    std::string media_id;
    std::string item_id;
    std::string media_title;
    std::string poster_url;
    std::string kind;
    int season_number = 1;
    int episode_number = 1;
    std::string item_title;
    std::string source_tier;
    int64_t position_ms = 0;
    int64_t duration_ms = 0;
    std::string device_type;
    std::string watched_at;

    static WatchHistoryEntry fromJson(const nlohmann::json& j) {
        WatchHistoryEntry h;
        h.id = json_util::str(j, "id");
        h.media_id = json_util::str(j, "media_id");
        h.item_id = json_util::str(j, "item_id");
        h.media_title = json_util::str(j, "media_title");
        h.poster_url = json_util::str(j, "poster_url");
        h.kind = json_util::str(j, "kind", "movie");
        h.season_number = json_util::num_int(j, "season_number", 1);
        h.episode_number = json_util::num_int(j, "episode_number", 1);
        h.item_title = json_util::str(j, "item_title");
        h.source_tier = json_util::str(j, "source_tier");
        h.position_ms = json_util::num_i64(j, "position_ms", 0);
        h.duration_ms = json_util::num_i64(j, "duration_ms", 0);
        h.device_type = json_util::str(j, "device_type");
        h.watched_at = json_util::str(j, "watched_at");
        return h;
    }
};

struct HomeSection {
    std::string key;
    std::string title;
    std::string subtitle;
    std::string layout;
    std::string source;
    std::vector<MediaCard> items;

    static HomeSection fromJson(const nlohmann::json& j) {
        HomeSection s;
        s.key = json_util::str(j, "key");
        s.title = json_util::str(j, "title");
        s.subtitle = json_util::str(j, "subtitle");
        s.layout = json_util::str(j, "layout", "rail");
        s.source = json_util::str(j, "source");
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& it : j["items"]) {
                s.items.push_back(MediaCard::fromJson(it));
            }
        }
        return s;
    }
};

struct HomeResponse {
    std::string region;
    std::string locale;
    bool has_hero = false;
    MediaCard hero;
    std::vector<ContinueWatchingItem> continue_watching;
    std::vector<MediaCard> watchlist;
    std::vector<WatchHistoryEntry> recent_history;
    std::vector<HomeSection> sections;

    static HomeResponse fromJson(const nlohmann::json& j) {
        HomeResponse r;
        r.region = json_util::str(j, "region", "US");
        r.locale = json_util::str(j, "locale", "zh-CN");
        if (j.contains("hero") && j["hero"].is_object()) {
            r.has_hero = true;
            r.hero = MediaCard::fromJson(j["hero"]);
        }
        if (j.contains("continue_watching") && j["continue_watching"].is_array()) {
            for (const auto& it : j["continue_watching"]) {
                r.continue_watching.push_back(ContinueWatchingItem::fromJson(it));
            }
        }
        if (j.contains("watchlist") && j["watchlist"].is_array()) {
            for (const auto& it : j["watchlist"]) {
                r.watchlist.push_back(MediaCard::fromJson(it));
            }
        }
        if (j.contains("recent_history") && j["recent_history"].is_array()) {
            for (const auto& it : j["recent_history"]) {
                r.recent_history.push_back(WatchHistoryEntry::fromJson(it));
            }
        }
        if (j.contains("sections") && j["sections"].is_array()) {
            for (const auto& it : j["sections"]) {
                r.sections.push_back(HomeSection::fromJson(it));
            }
        }
        return r;
    }
};

struct SuggestItem {
    std::string id;
    std::string kind;
    std::string content_category;
    std::string title;
    std::string original_title;
    std::string matched_alias;
    int release_year = 0;
    std::string poster_url;
    double douban_rating = 0.0;
    bool has_quark = false;

    static SuggestItem fromJson(const nlohmann::json& j) {
        SuggestItem s;
        s.id = json_util::str(j, "id");
        s.kind = json_util::str(j, "kind", "movie");
        s.content_category = json_util::str(j, "content_category", "movie");
        s.title = json_util::str(j, "title");
        s.original_title = json_util::str(j, "original_title");
        s.matched_alias = json_util::str(j, "matched_alias");
        s.release_year = json_util::num_int(j, "release_year", 0);
        s.poster_url = json_util::str(j, "poster_url");
        s.douban_rating = json_util::num_double(j, "douban_rating", 0.0);
        s.has_quark = json_util::flag(j, "has_quark", false);
        return s;
    }
};

struct CatalogResponse {
    bool chartPreview = false;
    bool hasMore = false;
    std::vector<MediaCard> items;
    int64_t total = 0;

    static CatalogResponse fromJson(const nlohmann::json& j, size_t limit = std::numeric_limits<size_t>::max()) {
        CatalogResponse r;
        r.hasMore = json_util::flag(j, "has_more");
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& it : j["items"]) {
                if (r.items.size() == limit) break;
                r.items.push_back(MediaCard::fromJson(it));
            }
        }
        r.total = json_util::num_i64(j, "total", static_cast<int64_t>(r.items.size()));
        return r;
    }
};

struct SearchResponse {
    std::string query;
    std::vector<MediaCard> items;
    int64_t total = 0;

    static SearchResponse fromJson(const nlohmann::json& j) {
        SearchResponse r;
        r.query = json_util::str(j, "query");
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& it : j["items"]) {
                r.items.push_back(MediaCard::fromJson(it));
            }
        }
        r.total = json_util::num_i64(j, "total", static_cast<int64_t>(r.items.size()));
        return r;
    }
};

struct CreditDto {
    std::string person_id;
    std::string name;
    std::string original_name;
    std::string role;
    std::string character_name;
    std::string avatar_url;

    static CreditDto fromJson(const nlohmann::json& j) {
        CreditDto c;
        c.person_id = json_util::str(j, "person_id");
        c.name = json_util::str(j, "name");
        c.original_name = json_util::str(j, "original_name");
        c.role = json_util::str(j, "role");
        c.character_name = json_util::str(j, "character_name");
        c.avatar_url = json_util::str(j, "avatar_url");
        return c;
    }
};

struct PlatformAvailabilityDto {
    int platform_id = 0;
    std::string slug;
    std::string name;
    std::string region;
    std::string monetization_type;
    std::string landing_url;

    static PlatformAvailabilityDto fromJson(const nlohmann::json& j) {
        PlatformAvailabilityDto p;
        p.platform_id = json_util::num_int(j, "platform_id");
        p.slug = json_util::str(j, "slug");
        p.name = json_util::str(j, "name");
        p.region = json_util::str(j, "region");
        p.monetization_type = json_util::str(j, "monetization_type");
        p.landing_url = json_util::str(j, "landing_url");
        return p;
    }
};

struct MediaDetail {
    std::string id;
    std::string kind;
    std::string content_category;
    std::string title;
    std::string original_title;
    std::string tagline;
    std::string overview;
    std::string poster_url;
    std::string backdrop_url;
    int release_year = 0;
    int runtime_minutes = 0;
    std::vector<std::string> origin_countries;
    double douban_rating = 0.0;
    double imdb_rating = 0.0;
    double vote_average = 0.0;
    std::string imdb_id;
    std::string awards;
    std::string studio;
    std::string broadcast_schedule;
    std::vector<std::string> genres;
    std::vector<CreditDto> credits;
    std::vector<PlatformAvailabilityDto> platforms;
    std::string watchlist_status;
    bool has_continue = false;
    ContinueWatchingItem continue_state;
    int64_t main_season_count = 0;
    int64_t main_episode_count = 0;
    int64_t special_episode_count = 0;
    std::string default_item_id;
    int64_t quark_count = 0;
    int64_t standard_count = 0;

    static MediaDetail fromJson(const nlohmann::json& j) {
        MediaDetail d;
        d.id = json_util::str(j, "id");
        d.kind = json_util::str(j, "kind", "movie");
        d.content_category = json_util::str(j, "content_category", "movie");
        d.title = json_util::str(j, "title");
        d.original_title = json_util::str(j, "original_title");
        d.tagline = json_util::str(j, "tagline");
        d.overview = json_util::str(j, "overview");
        d.poster_url = json_util::str(j, "poster_url");
        d.backdrop_url = json_util::str(j, "backdrop_url");
        d.release_year = json_util::num_int(j, "release_year");
        d.runtime_minutes = json_util::num_int(j, "runtime_minutes");
        d.origin_countries = json_util::str_vec(j, "origin_countries");
        d.douban_rating = json_util::num_double(j, "douban_rating");
        d.imdb_rating = json_util::num_double(j, "imdb_rating");
        d.vote_average = json_util::num_double(j, "vote_average");
        d.imdb_id = json_util::str(j, "imdb_id");
        d.awards = json_util::str(j, "awards");
        d.studio = json_util::str(j, "studio");
        d.broadcast_schedule = json_util::str(j, "broadcast_schedule");
        d.genres = json_util::str_vec(j, "genres");
        if (j.contains("credits") && j["credits"].is_array()) {
            for (const auto& c : j["credits"]) {
                d.credits.push_back(CreditDto::fromJson(c));
            }
        }
        if (j.contains("platforms") && j["platforms"].is_array()) {
            for (const auto& p : j["platforms"]) {
                d.platforms.push_back(PlatformAvailabilityDto::fromJson(p));
            }
        }
        d.watchlist_status = json_util::str(j, "watchlist_status");
        if (j.contains("continue_state") && j["continue_state"].is_object()) {
            d.has_continue = true;
            d.continue_state = ContinueWatchingItem::fromJson(j["continue_state"]);
        }
        d.main_season_count = json_util::num_i64(j, "main_season_count");
        d.main_episode_count = json_util::num_i64(j, "main_episode_count");
        d.special_episode_count = json_util::num_i64(j, "special_episode_count");
        d.default_item_id = json_util::str(j, "default_item_id");
        if (j.contains("source_summary") && j["source_summary"].is_object()) {
            d.quark_count = json_util::num_i64(j["source_summary"], "quark_count");
            d.standard_count = json_util::num_i64(j["source_summary"], "standard_count");
        }
        return d;
    }

    bool isSeriesLike() const {
        return kind != "movie";
    }
};

struct PlayableItemDto {
    std::string id;
    std::string media_id;
    std::string kind;
    int season_number = 1;
    int episode_number = 1;
    std::string title;
    std::string overview;
    std::string location_tag;
    std::string still_url;
    int64_t duration_ms = 0;
    int64_t position_ms = 0;
    bool completed = false;
    bool quark_cached = false;

    static PlayableItemDto fromJson(const nlohmann::json& j) {
        PlayableItemDto p;
        p.id = json_util::str(j, "id");
        p.media_id = json_util::str(j, "media_id");
        p.kind = json_util::str(j, "kind", "episode");
        p.season_number = json_util::num_int(j, "season_number", 1);
        p.episode_number = json_util::num_int(j, "episode_number", 1);
        p.title = json_util::str(j, "title");
        p.overview = json_util::str(j, "overview");
        p.location_tag = json_util::str(j, "location_tag");
        p.still_url = json_util::str(j, "still_url");
        p.duration_ms = json_util::num_i64(j, "duration_ms", 0);
        p.position_ms = json_util::num_i64(j, "position_ms", 0);
        p.completed = json_util::flag(j, "completed", false);
        p.quark_cached = json_util::flag(j, "quark_cached", false);
        return p;
    }
};

struct SeasonGroup {
    int season_number = 1;
    std::string title;
    size_t episode_count = 0;
    std::vector<PlayableItemDto> items;

    static SeasonGroup fromJson(const nlohmann::json& j) {
        SeasonGroup g;
        g.season_number = json_util::num_int(j, "season_number", 1);
        g.title = json_util::str(j, "title");
        if (j.contains("items") && j["items"].is_array()) {
            for (const auto& it : j["items"]) {
                g.items.push_back(PlayableItemDto::fromJson(it));
            }
        }
        g.episode_count = g.items.size();
        return g;
    }
};

struct MediaItemsResponse {
    std::vector<SeasonGroup> seasons;
    std::vector<PlayableItemDto> specials;
    std::string recommended_view;

    static MediaItemsResponse fromJson(const nlohmann::json& j) {
        MediaItemsResponse r;
        r.recommended_view = json_util::str(j, "recommended_view", "stills");
        if (j.contains("seasons") && j["seasons"].is_array()) {
            for (const auto& s : j["seasons"]) {
                auto sg = SeasonGroup::fromJson(s);
                if (sg.season_number >= 1) {
                    r.seasons.push_back(std::move(sg));
                } else {
                    for (const auto& sp : sg.items) r.specials.push_back(sp);
                }
            }
        }
        if (j.contains("specials") && j["specials"].is_array()) {
            for (const auto& sp : j["specials"]) {
                r.specials.push_back(PlayableItemDto::fromJson(sp));
            }
        }
        return r;
    }
};

struct MediaSourceDto {
    std::string id;
    std::string playable_item_id;
    std::string provider_slug;
    std::string source_tier;  // "quark_premium" | "standard"
    int priority_rank = 100;
    std::string protocol;
    std::string raw_source_name;
    std::string clean_name;
    std::vector<std::string> detected_lang_tags;
    std::string quality_label;
    int resolution_height = 0;
    std::string container;
    std::string video_codec;
    std::string audio_codec;
    int64_t file_size_bytes = 0;
    bool is_preferred = false;
    bool quark_sandbox_cached = false;

    static MediaSourceDto fromJson(const nlohmann::json& j) {
        MediaSourceDto s;
        s.id = json_util::str(j, "id");
        s.playable_item_id = json_util::str(j, "playable_item_id");
        s.provider_slug = json_util::str(j, "provider_slug");
        s.source_tier = json_util::str(j, "source_tier", "standard");
        s.priority_rank = json_util::num_int(j, "priority_rank", 100);
        s.protocol = json_util::str(j, "protocol");
        s.raw_source_name = json_util::str(j, "raw_source_name");
        s.clean_name = json_util::str(j, "clean_name", s.raw_source_name);
        s.detected_lang_tags = json_util::str_vec(j, "detected_lang_tags");
        s.quality_label = json_util::str(j, "quality_label");
        s.resolution_height = json_util::num_int(j, "resolution_height", 0);
        s.container = json_util::str(j, "container");
        s.video_codec = json_util::str(j, "video_codec");
        s.audio_codec = json_util::str(j, "audio_codec");
        s.file_size_bytes = json_util::num_i64(j, "file_size_bytes", 0);
        s.is_preferred = json_util::flag(j, "is_preferred", false);
        s.quark_sandbox_cached = json_util::flag(j, "quark_sandbox_cached", false);
        return s;
    }
};

struct ItemSourcesResponse {
    std::string item_id;
    std::string preferred_source_id;
    std::vector<MediaSourceDto> quark_sources;
    std::vector<MediaSourceDto> standard_sources;

    static ItemSourcesResponse fromJson(const nlohmann::json& j) {
        ItemSourcesResponse r;
        r.item_id = json_util::str(j, "item_id");
        r.preferred_source_id = json_util::str(j, "preferred_source_id");
        if (j.contains("quark_sources") && j["quark_sources"].is_array()) {
            for (const auto& s : j["quark_sources"]) {
                r.quark_sources.push_back(MediaSourceDto::fromJson(s));
            }
        }
        if (j.contains("standard_sources") && j["standard_sources"].is_array()) {
            for (const auto& s : j["standard_sources"]) {
                r.standard_sources.push_back(MediaSourceDto::fromJson(s));
            }
        }
        return r;
    }
};

struct ClientCaps {
    std::string platform;
    uint32_t max_height = 1080;
    std::vector<std::string> video_codecs = {"h264", "hevc"};
    std::vector<std::string> audio_codecs = {"aac", "mp3", "opus", "flac", "ac3"};
    bool supports_custom_headers = true;
    bool supports_external_player = false;

    static ClientCaps forCurrentPlatform() {
        ClientCaps c;
#ifdef __SWITCH__
        c.platform = "switch";
        c.supports_external_player = false;
#else
        c.platform = "desktop_native";
        c.supports_external_player = true;
#endif
        c.max_height = 1080;
        c.video_codecs = {"h264", "hevc"};
        c.audio_codecs = {"aac", "mp3", "opus", "flac", "ac3"};
        c.supports_custom_headers = true;
        return c;
    }

    nlohmann::json toJson() const {
        return nlohmann::json{
            {"platform", platform},
            {"max_height", max_height},
            {"video_codecs", video_codecs},
            {"audio_codecs", audio_codecs},
            {"supports_custom_headers", supports_custom_headers},
            {"supports_external_player", supports_external_player},
        };
    }
};

struct SubtitleTrack {
    std::string label;
    std::string language;
    std::string url;
    std::string format;

    static SubtitleTrack fromJson(const nlohmann::json& j) {
        SubtitleTrack s;
        s.label = json_util::str(j, "label");
        s.language = json_util::str(j, "language");
        s.url = json_util::str(j, "url");
        s.format = json_util::str(j, "format");
        return s;
    }
};

struct ItemSubtitlesResponse {
    std::string item_id;
    std::string imdb_id;
    std::vector<SubtitleTrack> subtitles;

    static ItemSubtitlesResponse fromJson(const nlohmann::json& j) {
        ItemSubtitlesResponse r;
        r.item_id = json_util::str(j, "item_id");
        r.imdb_id = json_util::str(j, "imdb_id");
        if (j.contains("subtitles") && j["subtitles"].is_array()) {
            for (const auto& s : j["subtitles"]) {
                r.subtitles.push_back(SubtitleTrack::fromJson(s));
            }
        }
        return r;
    }
};

struct StreamQualityVariant {
    std::string id;
    std::string label;
    int resolution_height = 0;
    int bitrate_kbps = 0;
    std::string protocol;  // "hls" | "http_range"
    std::string url;
    bool is_original = false;
    bool direct_cdn = false;

    static StreamQualityVariant fromJson(const nlohmann::json& j) {
        StreamQualityVariant v;
        v.id = json_util::str(j, "id");
        v.label = json_util::str(j, "label");
        v.resolution_height = json_util::num_int(j, "resolution_height", 0);
        v.bitrate_kbps = json_util::num_int(j, "bitrate_kbps", 0);
        v.protocol = json_util::str(j, "protocol", "hls");
        v.url = json_util::str(j, "url");
        v.is_original = json_util::flag(j, "is_original", false);
        v.direct_cdn = json_util::flag(j, "direct_cdn", false);
        return v;
    }
};

struct QuarkTransferNotice {
    bool saved_to_own_drive = false;
    std::string sandbox_dir_name;
    std::string saved_file_name;
    std::string saved_video_fid;
    bool from_cache = false;

    static QuarkTransferNotice fromJson(const nlohmann::json& j) {
        QuarkTransferNotice q;
        q.saved_to_own_drive = json_util::flag(j, "saved_to_own_drive", false);
        q.sandbox_dir_name = json_util::str(j, "sandbox_dir_name", "ZhenFlow_Cache");
        q.saved_file_name = json_util::str(j, "saved_file_name");
        q.saved_video_fid = json_util::str(j, "saved_video_fid");
        q.from_cache = json_util::flag(j, "from_cache", false);
        return q;
    }
};

struct ExternalLauncher {
    std::string player;
    std::string label;
    std::string uri;

    static ExternalLauncher fromJson(const nlohmann::json& j) {
        ExternalLauncher e;
        e.player = json_util::str(j, "player");
        e.label = json_util::str(j, "label");
        e.uri = json_util::str(j, "uri");
        return e;
    }
};

struct PlaybackPlan {
    std::string session_id;
    std::string source_id;
    std::string item_id;
    std::string delivery_mode;
    std::string protocol;
    std::string url;
    std::map<std::string, std::string> headers;
    std::string expires_at;
    int64_t resume_position_ms = 0;
    std::string selected_quality;
    std::string source_tier;
    std::string raw_source_name;
    std::vector<SubtitleTrack> subtitles;
    std::vector<StreamQualityVariant> quality_variants;
    bool has_quark_transfer = false;
    QuarkTransferNotice quark_transfer;
    std::vector<ExternalLauncher> external_launchers;
    bool requires_quark_bind = false;
    std::string notice;

    static bool isLikelyUnsafeOriginalForCap(const StreamQualityVariant& v,
                                             const std::string& rawSourceName,
                                             int maxHeight,
                                             bool hasHigherVariant) {
        if (!v.is_original) return false;
        if (v.resolution_height > maxHeight) return true;
        if (hasHigherVariant) return true;
        if (maxHeight > 1080) return false;
        auto containsInsensitive = [](const std::string& hay, const char* needle) {
            std::string lower = hay;
            for (char& c : lower) {
                if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
            }
            return lower.find(needle) != std::string::npos;
        };
        const std::string hint = v.label + " " + rawSourceName;
        static const char* kMarkers[] = {
            "2160p", "2160", "4k", "uhd", "1440p", "remux", "av1", "hi10p", "hi10"
        };
        for (const char* m : kMarkers) {
            if (containsInsensitive(hint, m)) return true;
        }
        return false;
    }

    void preferQuarkVariant(int maxHeight, bool preferHls = false) {
        if (source_tier != "quark_premium") return;
        bool hasHigherVariant = false;
        for (const auto& v : quality_variants) {
            if (v.resolution_height > maxHeight) {
                hasHigherVariant = true;
                break;
            }
        }

        std::vector<StreamQualityVariant> safe;
        safe.reserve(quality_variants.size());
        for (const auto& v : quality_variants) {
            if (v.url.empty()) continue;
            if (v.resolution_height > maxHeight) continue;
            if (isLikelyUnsafeOriginalForCap(v, raw_source_name, maxHeight, hasHigherVariant)) continue;
            safe.push_back(v);
        }

        if (preferHls) {
            quality_variants = safe;
        }

        if (safe.empty()) {
            if (preferHls && (!url.empty() || !quality_variants.empty() || hasHigherVariant)) {
                url.clear();
                notice = "该片源仅提供 4K/超规格原画，Switch 已拦截以防软解卡顿，请切换其他片源";
            }
            return;
        }

        auto rankOf = [preferHls](const StreamQualityVariant& v) -> std::tuple<int, int, int> {
            const bool isHls = (v.protocol == "hls");
            const int h = v.resolution_height > 0 ? v.resolution_height : 0;
            const int direct = v.direct_cdn ? 1 : 0;
            if (preferHls) {
                int tier = 1;
                if (!v.is_original && isHls && h >= 720) tier = 4;
                else if (!v.is_original && isHls) tier = 3;
                else if (!v.is_original) tier = 2;
                return {tier, h, direct};
            }
            int tier = v.is_original ? 1 : 2;
            return {tier, h, direct};
        };

        const StreamQualityVariant* best = nullptr;
        std::tuple<int, int, int> bestRank{-1, -1, -1};
        for (const auto& v : safe) {
            auto r = rankOf(v);
            if (!best || r > bestRank || (r == bestRank && v.url == url)) {
                best = &v;
                bestRank = r;
            }
        }
        if (!best) return;
        url = best->url;
        protocol = best->protocol;
        selected_quality = best->label;
    }

    static PlaybackPlan fromJson(const nlohmann::json& j) {
        PlaybackPlan p;
        p.session_id = json_util::str(j, "session_id");
        p.source_id = json_util::str(j, "source_id");
        p.item_id = json_util::str(j, "item_id");
        p.delivery_mode = json_util::str(j, "delivery_mode");
        p.protocol = json_util::str(j, "protocol");
        p.url = json_util::str(j, "url");
        if (j.contains("headers") && j["headers"].is_object()) {
            for (auto it = j["headers"].begin(); it != j["headers"].end(); ++it) {
                if (it.value().is_string()) {
                    p.headers[it.key()] = it.value().get<std::string>();
                }
            }
        }
        p.expires_at = json_util::str(j, "expires_at");
        p.resume_position_ms = json_util::num_i64(j, "resume_position_ms", 0);
        p.selected_quality = json_util::str(j, "selected_quality");
        p.source_tier = json_util::str(j, "source_tier");
        p.raw_source_name = json_util::str(j, "raw_source_name");
        if (j.contains("subtitles") && j["subtitles"].is_array()) {
            for (const auto& s : j["subtitles"]) {
                p.subtitles.push_back(SubtitleTrack::fromJson(s));
            }
        }
        if (j.contains("quality_variants") && j["quality_variants"].is_array()) {
            for (const auto& qv : j["quality_variants"]) {
                p.quality_variants.push_back(StreamQualityVariant::fromJson(qv));
            }
        }
        if (j.contains("quark_transfer") && j["quark_transfer"].is_object()) {
            p.has_quark_transfer = true;
            p.quark_transfer = QuarkTransferNotice::fromJson(j["quark_transfer"]);
        }
        if (j.contains("external_launchers") && j["external_launchers"].is_array()) {
            for (const auto& l : j["external_launchers"]) {
                p.external_launchers.push_back(ExternalLauncher::fromJson(l));
            }
        }
        p.requires_quark_bind = json_util::flag(j, "requires_quark_bind", false);
        p.notice = json_util::str(j, "notice");
        return p;
    }
};

struct ProgressResponse {
    std::string item_id;
    int64_t position_ms = 0;
    int64_t duration_ms = 0;
    bool completed = false;
    int64_t revision = 0;
    std::string next_item_id;

    static ProgressResponse fromJson(const nlohmann::json& j) {
        ProgressResponse p;
        p.item_id = json_util::str(j, "item_id");
        p.position_ms = json_util::num_i64(j, "position_ms", 0);
        p.duration_ms = json_util::num_i64(j, "duration_ms", 0);
        p.completed = json_util::flag(j, "completed", false);
        p.revision = json_util::num_i64(j, "revision", 0);
        p.next_item_id = json_util::str(j, "next_item_id");
        return p;
    }
};

struct QuarkQrStartResponse {
    std::string session_id;
    std::string provider_type;
    std::string qr_url;
    std::string qr_svg;
    int64_t expires_in = 120;
    std::string mode;

    static QuarkQrStartResponse fromJson(const nlohmann::json& j) {
        QuarkQrStartResponse r;
        r.session_id = json_util::str(j, "session_id");
        r.provider_type = json_util::str(j, "provider_type", "quark_web");
        r.qr_url = json_util::str(j, "qr_url");
        r.qr_svg = json_util::str(j, "qr_svg");
        r.expires_in = json_util::num_i64(j, "expires_in", 120);
        r.mode = json_util::str(j, "mode", "live");
        return r;
    }
};

struct QuarkQrPollResponse {
    std::string status = "pending";
    bool has_account = false;
    CloudAccountSummary account;

    static QuarkQrPollResponse fromJson(const nlohmann::json& j) {
        QuarkQrPollResponse r;
        r.status = json_util::str(j, "status", "pending");
        if (j.contains("account") && j["account"].is_object()) {
            r.has_account = true;
            r.account = CloudAccountSummary::fromJson(j["account"]);
        }
        return r;
    }
};

struct PurgeSandboxResponse {
    int64_t purged_count = 0;
    int64_t freed_bytes = 0;

    static PurgeSandboxResponse fromJson(const nlohmann::json& j) {
        PurgeSandboxResponse r;
        r.purged_count = json_util::num_i64(j, "purged_count", 0);
        r.freed_bytes = json_util::num_i64(j, "freed_bytes", 0);
        return r;
    }
};

struct TvQrStartResponse {
    std::string session_id;
    std::string short_code;
    std::string verify_url;
    int64_t expires_in_sec = 300;

    static TvQrStartResponse fromJson(const nlohmann::json& j) {
        TvQrStartResponse r;
        r.session_id = json_util::str(j, "session_id");
        r.short_code = json_util::str(j, "short_code");
        r.verify_url = json_util::str(j, "verify_url");
        r.expires_in_sec = json_util::num_i64(j, "expires_in_sec", 300);
        return r;
    }
};

struct TvQrPollResponse {
    std::string status = "pending";  // "pending" | "approved" | "expired"
    std::string short_code;
    bool has_auth = false;
    AuthResponse auth;

    static TvQrPollResponse fromJson(const nlohmann::json& j) {
        TvQrPollResponse r;
        r.status = json_util::str(j, "status", "pending");
        r.short_code = json_util::str(j, "short_code");
        if (j.contains("auth") && j["auth"].is_object()) {
            r.has_auth = true;
            r.auth = AuthResponse::fromJson(j["auth"]);
        }
        return r;
    }
};

// Finds the previous (-1) or next (+1) playable episode in canonical ascending order.
// Season 0 specials remain quarantined within specials; regular seasons advance
// seamlessly across season boundaries and return nullptr on the very last episode.
inline const PlayableItemDto* findAdjacentPlayableItem(const MediaItemsResponse& seriesItems,
                                                       const std::string& currentItemId,
                                                       int delta) {
    if (currentItemId.empty() || delta == 0) return nullptr;

    // 1. Check Season 0 specials first (quarantined within specials)
    if (!seriesItems.specials.empty()) {
        std::vector<const PlayableItemDto*> specials;
        specials.reserve(seriesItems.specials.size());
        for (const auto& ep : seriesItems.specials) specials.push_back(&ep);
        std::stable_sort(specials.begin(), specials.end(),
                         [](const PlayableItemDto* a, const PlayableItemDto* b) {
                             return a->episode_number < b->episode_number;
                         });
        for (size_t i = 0; i < specials.size(); ++i) {
            if (specials[i]->id == currentItemId) {
                int target = static_cast<int>(i) + delta;
                if (target >= 0 && static_cast<size_t>(target) < specials.size()) {
                    return specials[static_cast<size_t>(target)];
                }
                return nullptr;
            }
        }
    }

    // 2. Regular seasons (>= 1) sorted stably by (season_number, episode_number)
    std::vector<const PlayableItemDto*> timeline;
    for (const auto& s : seriesItems.seasons) {
        if (s.season_number < 1) continue;
        for (const auto& ep : s.items) timeline.push_back(&ep);
    }
    std::stable_sort(timeline.begin(), timeline.end(),
                     [](const PlayableItemDto* a, const PlayableItemDto* b) {
                         if (a->season_number != b->season_number) {
                             return a->season_number < b->season_number;
                         }
                         return a->episode_number < b->episode_number;
                     });
    for (size_t i = 0; i < timeline.size(); ++i) {
        if (timeline[i]->id == currentItemId) {
            int target = static_cast<int>(i) + delta;
            if (target >= 0 && static_cast<size_t>(target) < timeline.size()) {
                return timeline[static_cast<size_t>(target)];
            }
            return nullptr;
        }
    }
    return nullptr;
}

struct EofAutoPlayDecision {
    enum class Action {
        None,
        AdvanceToEpisode,
        AdvanceToItemId,
        ShowEnded
    };
    Action action = Action::None;
    const PlayableItemDto* nextEpisode = nullptr;
    std::string nextItemId;
};

// Pure decision rule for playback completion (EOF):
// - Never fires while loading, already advancing, or already handled for currentItemId.
// - Automatically advances to the next episode (preferring local seriesItems timeline,
//   falling back to serverNextItemId if different from currentItemId).
// - Stops cleanly with ShowEnded only when there is no next episode (last episode or movie).
inline EofAutoPlayDecision decideEofAutoPlay(bool playbackCompleted,
                                             bool autoAdvancing,
                                             const std::string& currentItemId,
                                             const std::string& eofHandledItemId,
                                             const MediaItemsResponse& seriesItems,
                                             const std::string& serverNextItemId) {
    EofAutoPlayDecision out;
    if (!playbackCompleted || autoAdvancing || currentItemId.empty() ||
        eofHandledItemId == currentItemId) {
        return out;
    }
    if (const auto* adj = findAdjacentPlayableItem(seriesItems, currentItemId, +1)) {
        if (!adj->id.empty() && adj->id != currentItemId) {
            out.action = EofAutoPlayDecision::Action::AdvanceToEpisode;
            out.nextEpisode = adj;
            out.nextItemId = adj->id;
            return out;
        }
    }
    if (!serverNextItemId.empty() && serverNextItemId != currentItemId) {
        out.action = EofAutoPlayDecision::Action::AdvanceToItemId;
        out.nextItemId = serverNextItemId;
        return out;
    }
    out.action = EofAutoPlayDecision::Action::ShowEnded;
    return out;
}

}  // namespace zf
