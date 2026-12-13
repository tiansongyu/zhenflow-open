#pragma once

#include "zf_models.hpp"

#include <chrono>
#include <list>
#include <string>

namespace zf {

inline bool isPlatformRecommendationSection(const std::string& section) {
    return section == "netflix_popular" || section == "apple_tv_plus_popular";
}

inline std::string recommendationCatalogCategory(const std::string& section) {
    if (section == "global_trending_movies" || section == "hot_random_movies") return "movie";
    if (section == "global_trending_series") return "series";
    if (section == "global_trending_anime") return "anime";
    if (section == "global_trending_variety") return "variety";
    if (section == "anime_and_doc_curated") return "documentary";
    return "";
}

inline std::string defaultRecommendationSort(const std::string& section) {
    return isPlatformRecommendationSection(section) ? "popular" : "rating";
}

// Scoped to a single recommendation screen. Stores only completed pages of metadata.
class RecommendationPageCache {
public:
    using Clock = std::chrono::steady_clock;

    const CatalogResponse* find(int page, const std::string& sort, Clock::time_point now = Clock::now()) {
        for (auto it = pages_.begin(); it != pages_.end(); ++it) {
            if (it->page != page || it->sort != sort) continue;
            if (now >= it->expires) {
                pages_.erase(it);
                return nullptr;
            }
            pages_.splice(pages_.begin(), pages_, it);
            return &pages_.front().data;
        }
        return nullptr;
    }

    // Called on the UI thread after a cache miss and a successful request.
    const CatalogResponse& store(int page, const std::string& sort, CatalogResponse data,
                                 Clock::time_point now = Clock::now()) {
        if (pages_.size() == 2) pages_.pop_back();
        pages_.push_front({page, sort, now + std::chrono::seconds(60), std::move(data)});
        return pages_.front().data;
    }

    void clear() { pages_.clear(); }

private:
    struct Entry {
        int page;
        std::string sort;
        Clock::time_point expires;
        CatalogResponse data;
    };
    std::list<Entry> pages_;
};

} // namespace zf
