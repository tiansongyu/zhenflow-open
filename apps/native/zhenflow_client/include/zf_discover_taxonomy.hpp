#pragma once

#include <algorithm>
#include <string>
#include <vector>

namespace zf {
namespace discover {

struct FilterOption {
    std::string value;
    std::string label;
};

inline std::string normalizeCategory(const std::string& raw) {
    if (raw == "movie" || raw == "series" || raw == "anime" ||
        raw == "documentary" || raw == "variety") {
        return raw;
    }
    if (raw == "tv") return "series";
    return "all";
}

inline std::string normalizeSort(const std::string& raw) {
    if (raw == "rating") return "rating";
    if (raw == "release_date" || raw == "newest") return "release_date";
    return "popularity";
}

inline const std::vector<FilterOption>& categories() {
    static const std::vector<FilterOption> kCats = {
        {"all", "全部"},
        {"movie", "电影"},
        {"series", "电视剧"},
        {"anime", "动漫"},
        {"documentary", "纪录片"},
        {"variety", "综艺"},
    };
    return kCats;
}

inline const std::vector<FilterOption>& sorts() {
    static const std::vector<FilterOption> kSorts = {
        {"popularity", "热度"},
        {"rating", "高分"},
        {"release_date", "最新"},
    };
    return kSorts;
}

inline const std::vector<FilterOption>& years() {
    static const std::vector<FilterOption> kYears = {
        {"all", "全部"},
        {"recent3", "近三年"},
        {"2026", "2026"},
        {"2025", "2025"},
        {"2024", "2024"},
        {"2020s", "2020年代"},
        {"2010s", "2010年代"},
        {"earlier", "更早"},
    };
    return kYears;
}

// Tailored per-category regions (every API value is verified against backend /api/v1/catalog & Douban).
inline const std::vector<FilterOption>& regionsForCategory(const std::string& category) {
    const std::string cat = normalizeCategory(category);
    if (cat == "anime") {
        static const std::vector<FilterOption> kAnimeRegions = {
            {"all", "全部"},
            {"中国大陆", "国产"},
            {"日本", "日本"},
            {"美国", "美国"},
            {"英国", "英国"},
            {"欧美", "欧美"},
        };
        return kAnimeRegions;
    }
    if (cat == "movie") {
        static const std::vector<FilterOption> kMovieRegions = {
            {"all", "全部"},
            {"华语", "华语"},
            {"美国", "美国"},
            {"日本", "日本"},
            {"韩国", "韩国"},
            {"英国", "英国"},
            {"香港", "香港"},
            {"法国", "法国"},
        };
        return kMovieRegions;
    }
    if (cat == "series") {
        static const std::vector<FilterOption> kSeriesRegions = {
            {"all", "全部"},
            {"中国大陆", "国产"},
            {"美国", "美国"},
            {"英国", "英国"},
            {"韩国", "韩国"},
            {"日本", "日本"},
            {"香港", "港剧"},
            {"台湾", "台剧"},
        };
        return kSeriesRegions;
    }
    if (cat == "documentary") {
        static const std::vector<FilterOption> kDocRegions = {
            {"all", "全部"},
            {"中国大陆", "国产"},
            {"英国", "英国"},
            {"美国", "美国"},
            {"日本", "日本"},
            {"法国", "法国"},
        };
        return kDocRegions;
    }
    if (cat == "variety") {
        static const std::vector<FilterOption> kVarietyRegions = {
            {"all", "全部"},
            {"中国大陆", "国产"},
            {"韩国", "韩国"},
            {"日本", "日本"},
            {"美国", "美国"},
            {"英国", "英国"},
            {"台湾", "台湾"},
        };
        return kVarietyRegions;
    }
    static const std::vector<FilterOption> kAllRegions = {
        {"all", "全部"},
        {"华语", "华语"},
        {"欧美", "欧美"},
        {"日本", "日本"},
        {"韩国", "韩国"},
        {"美国", "美国"},
        {"英国", "英国"},
    };
    return kAllRegions;
}

// Tailored per-category genres (compact Switch selection; every API tag verified to return abundant titles).
inline const std::vector<FilterOption>& genresForCategory(const std::string& category) {
    const std::string cat = normalizeCategory(category);
    if (cat == "anime") {
        static const std::vector<FilterOption> kAnimeGenres = {
            {"all", "全部"},
            {"热血", "热血"},
            {"冒险", "冒险"},
            {"剧情", "剧情"},
            {"日常", "日常休闲"},
            {"治愈", "治愈"},
            {"奇幻", "奇幻"},
            {"科幻", "科幻"},
            {"喜剧", "喜剧"},
            {"悬疑", "悬疑"},
            {"动作", "动作"},
        };
        return kAnimeGenres;
    }
    if (cat == "movie") {
        static const std::vector<FilterOption> kMovieGenres = {
            {"all", "全部"},
            {"动作", "动作"},
            {"科幻", "科幻"},
            {"悬疑", "悬疑"},
            {"喜剧", "喜剧"},
            {"剧情", "剧情"},
            {"爱情", "爱情"},
            {"犯罪", "犯罪"},
            {"奇幻", "奇幻"},
            {"惊悚", "惊悚"},
            {"战争", "战争"},
            {"冒险", "冒险"},
        };
        return kMovieGenres;
    }
    if (cat == "series") {
        static const std::vector<FilterOption> kSeriesGenres = {
            {"all", "全部"},
            {"剧情", "剧情"},
            {"古装", "古装"},
            {"悬疑", "悬疑"},
            {"喜剧", "喜剧"},
            {"爱情", "爱情"},
            {"犯罪", "犯罪"},
            {"科幻", "科幻"},
            {"动作", "动作"},
            {"武侠", "武侠"},
            {"历史", "历史"},
            {"家庭", "家庭"},
        };
        return kSeriesGenres;
    }
    if (cat == "documentary") {
        static const std::vector<FilterOption> kDocGenres = {
            {"all", "全部"},
            {"自然", "自然"},
            {"历史", "历史"},
            {"人文", "人文"},
            {"科学", "科学"},
            {"犯罪", "犯罪"},
            {"美食", "美食"},
        };
        return kDocGenres;
    }
    if (cat == "variety") {
        static const std::vector<FilterOption> kVarietyGenres = {
            {"all", "全部"},
            {"真人秀", "真人秀"},
            {"脱口秀", "脱口秀"},
            {"喜剧", "喜剧"},
            {"音乐", "音乐"},
            {"旅行", "旅行"},
            {"文化", "文化"},
            {"推理", "推理"},
            {"访谈", "访谈"},
        };
        return kVarietyGenres;
    }
    static const std::vector<FilterOption> kAllGenres = {
        {"all", "全部"},
        {"剧情", "剧情"},
        {"科幻", "科幻"},
        {"悬疑", "悬疑"},
        {"喜剧", "喜剧"},
        {"动作", "动作"},
        {"犯罪", "犯罪"},
        {"爱情", "爱情"},
        {"奇幻", "奇幻"},
        {"动画", "动画"},
    };
    return kAllGenres;
}

inline bool containsValue(const std::vector<FilterOption>& opts, const std::string& value) {
    return std::any_of(opts.begin(), opts.end(), [&](const FilterOption& o) { return o.value == value; });
}

inline std::string findLabel(const std::vector<FilterOption>& opts, const std::string& value) {
    for (const auto& o : opts) {
        if (o.value == value) return o.label;
    }
    return value;
}

inline std::string nextCyclicValue(const std::vector<FilterOption>& opts, const std::string& current) {
    if (opts.empty()) return current;
    for (size_t i = 0; i < opts.size(); ++i) {
        if (opts[i].value == current) {
            return opts[(i + 1) % opts.size()].value;
        }
    }
    return opts[0].value;
}

struct DiscoverFilterState {
    std::string category = "all";
    std::string region = "all";
    std::string genre = "all";
    std::string year = "all";
    std::string sort = "popularity";
    int page = 0;

    bool operator==(const DiscoverFilterState& o) const {
        return category == o.category && region == o.region && genre == o.genre &&
               year == o.year && sort == o.sort && page == o.page;
    }

    bool operator!=(const DiscoverFilterState& o) const { return !(*this == o); }

    void selectCategory(const std::string& newCat) {
        category = normalizeCategory(newCat);
        if (!containsValue(regionsForCategory(category), region)) {
            region = "all";
        }
        // Reset genre on category switch so incompatible tags never strand users.
        genre = "all";
        page = 0;
    }

    void selectRegion(const std::string& newRegion) {
        const auto& regs = regionsForCategory(category);
        region = containsValue(regs, newRegion) ? newRegion : "all";
        page = 0;
    }

    void selectGenre(const std::string& newGenre) {
        const auto& gens = genresForCategory(category);
        genre = containsValue(gens, newGenre) ? newGenre : "all";
        page = 0;
    }

    void selectYear(const std::string& newYear) {
        year = containsValue(years(), newYear) ? newYear : "all";
        page = 0;
    }

    void selectSort(const std::string& newSort) {
        sort = normalizeSort(newSort);
        page = 0;
    }

    void cycleCategory() { selectCategory(nextCyclicValue(categories(), category)); }
    void cycleSort() { selectSort(nextCyclicValue(sorts(), sort)); }
    void cycleYear() { selectYear(nextCyclicValue(years(), year)); }

    bool hasNarrowFilter() const {
        return region != "all" || genre != "all" || year != "all" || sort != "popularity";
    }

    void resetNarrowFilters() {
        region = "all";
        genre = "all";
        year = "all";
        sort = "popularity";
        page = 0;
    }

    std::string activeSummary() const {
        std::string s = findLabel(categories(), category);
        if (category == "all") s = "全部片库";
        if (region != "all") s += " · " + findLabel(regionsForCategory(category), region);
        if (genre != "all") s += " · " + findLabel(genresForCategory(category), genre);
        if (year != "all") s += " · " + findLabel(years(), year);
        return s;
    }
};

}  // namespace discover
}  // namespace zf
