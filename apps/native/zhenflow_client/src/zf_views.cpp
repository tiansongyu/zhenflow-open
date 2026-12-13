#include "zf_update.hpp"
#include "zf_app.hpp"
#include "zf_api.hpp"
#include "zf_cinema_ui.hpp"
#include "zf_player.hpp"
#include "zf_preferences.hpp"
#include "zf_recommendation_cache.hpp"
#include "zf_shortcuts.hpp"
#include "zf_spatial_nav.hpp"
#include "zf_qr_view.hpp"
#ifdef __SWITCH__
#include "zf_switch_perf.hpp"
#endif

#include <borealis/core/application.hpp>
#include <borealis/core/font.hpp>
#include <borealis/extern/nanovg/stb_image.h>
#include <borealis/core/logger.hpp>
#include <borealis/core/theme.hpp>
#include <borealis/core/thread.hpp>
#include <borealis/views/applet_frame.hpp>
#include <borealis/views/header.hpp>
#include <borealis/views/progress_spinner.hpp>
#include <borealis/views/rectangle.hpp>

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <memory>
#include <mutex>
#include <pthread.h>
#include <sstream>
#include <unordered_set>

#ifdef __SWITCH__
#include <switch.h>
#endif

#ifdef USE_WEBP
#include <webp/decode.h>
#endif

namespace zf {

namespace {

std::string formatBytesHuman(int64_t bytes) {
    if (bytes <= 0) return "0 B";
    char buf[48];
    if (bytes >= 1024LL * 1024LL * 1024LL) {
        std::snprintf(buf, sizeof(buf), "%.2f GB", static_cast<double>(bytes) / (1024.0 * 1024.0 * 1024.0));
    } else if (bytes >= 1024LL * 1024LL) {
        std::snprintf(buf, sizeof(buf), "%.1f MB", static_cast<double>(bytes) / (1024.0 * 1024.0));
    } else if (bytes >= 1024LL) {
        std::snprintf(buf, sizeof(buf), "%.1f KB", static_cast<double>(bytes) / 1024.0);
    } else {
        std::snprintf(buf, sizeof(buf), "%lld B", static_cast<long long>(bytes));
    }
    return std::string(buf);
}

std::string formatDurationMs(int64_t ms) {
    if (ms <= 0) return "";
    int totalSec = static_cast<int>(ms / 1000);
    int h = totalSec / 3600;
    int m = (totalSec % 3600) / 60;
    int s = totalSec % 60;
    char buf[32];
    if (h > 0) {
        std::snprintf(buf, sizeof(buf), "%d:%02d:%02d", h, m, s);
    } else {
        std::snprintf(buf, sizeof(buf), "%02d:%02d", m, s);
    }
    return std::string(buf);
}

int64_t daysFromCivil(int y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = static_cast<unsigned>(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return static_cast<int64_t>(era) * 146097 + static_cast<int64_t>(doe) - 719468;
}

std::string formatWatchedDateTime(const std::string& isoStr) {
    if (isoStr.size() < 16) return "";
    int year = 0, mon = 0, day = 0, hour = 0, min = 0, sec = 0;
    if (std::sscanf(isoStr.c_str(), "%d-%d-%dT%d:%d:%d", &year, &mon, &day, &hour, &min, &sec) < 5) {
        return "";
    }
    int64_t utcEpoch = daysFromCivil(year, static_cast<unsigned>(mon), static_cast<unsigned>(day)) * 86400LL
                       + static_cast<int64_t>(hour) * 3600LL
                       + static_cast<int64_t>(min) * 60LL
                       + static_cast<int64_t>(sec);

    // Handle explicit +/-HH:MM timezone offset if present after 'T'
    size_t tPos = isoStr.find('T');
    if (tPos != std::string::npos) {
        size_t tzPos = isoStr.find_first_of("+-", tPos + 1);
        if (tzPos != std::string::npos && tzPos + 5 < isoStr.size()) {
            int offH = 0, offM = 0;
            if (std::sscanf(isoStr.c_str() + tzPos + 1, "%2d:%2d", &offH, &offM) == 2) {
                int64_t offSec = (offH * 3600LL + offM * 60LL) * (isoStr[tzPos] == '+' ? 1 : -1);
                utcEpoch -= offSec;
            }
        }
    }

    char out[32];
#ifdef __SWITCH__
    TimeCalendarTime cal{};
    TimeCalendarAdditionalInfo info{};
    if (utcEpoch > 0 && R_SUCCEEDED(timeToCalendarTimeWithMyRule(static_cast<u64>(utcEpoch), &cal, &info))) {
        std::snprintf(out, sizeof(out), "%04u-%02u-%02u %02u:%02u",
                      cal.year, cal.month, cal.day, cal.hour, cal.minute);
        return std::string(out);
    }
    // Fallback to UTC+8 if Horizon time service is unavailable
    time_t fallbackTs = static_cast<time_t>(utcEpoch + 8 * 3600);
    struct tm tmBuf{};
    if (gmtime_r(&fallbackTs, &tmBuf)) {
        std::snprintf(out, sizeof(out), "%04d-%02d-%02d %02d:%02d",
                      tmBuf.tm_year + 1900, tmBuf.tm_mon + 1, tmBuf.tm_mday,
                      tmBuf.tm_hour, tmBuf.tm_min);
        return std::string(out);
    }
#else
    time_t ts = static_cast<time_t>(utcEpoch);
    struct tm tmBuf{};
    if (localtime_r(&ts, &tmBuf)) {
        std::snprintf(out, sizeof(out), "%04d-%02d-%02d %02d:%02d",
                      tmBuf.tm_year + 1900, tmBuf.tm_mon + 1, tmBuf.tm_mday,
                      tmBuf.tm_hour, tmBuf.tm_min);
        return std::string(out);
    }
#endif
    return "";
}

std::string joinStrings(const std::vector<std::string>& vec, const std::string& sep, size_t maxCount = 6) {
    std::string out;
    size_t count = std::min(vec.size(), maxCount);
    for (size_t i = 0; i < count; ++i) {
        if (i > 0) out += sep;
        out += vec[i];
    }
    return out;
}

brls::Box* makeBadge(const std::string& text, NVGcolor bgColor, NVGcolor textColor) {
    auto* pill = new brls::Box(brls::Axis::ROW);
    pill->setPadding(4, 10, 4, 10);
    pill->setCornerRadius(6);
    pill->setBackgroundColor(bgColor);
    pill->setMarginRight(8);
    pill->setAlignItems(brls::AlignItems::CENTER);

    auto* lbl = new brls::Label();
    lbl->setText(text);
    lbl->setFontSize(13);
    lbl->setTextColor(textColor);
    lbl->setSingleLine(true);
    pill->addView(lbl);
    return pill;
}

bool usesRecommendationStills(const std::string& section) {
    return section == "hot_random_movies" || section == "netflix_popular" ||
           section == "apple_tv_plus_popular" || section == "anime_and_doc_curated";
}

brls::Box* makeNetflixSpotlightCard(const MediaCard& card, std::function<void()> onClick) {
    const int width = 276;
    const int height = 155;
    auto* box = new ZfCinemaCard();
    box->setWidth(width);
    box->setMarginRight(18);
    box->setHighlightCornerRadius(14.0f);

    auto* posterBox = new brls::Box(brls::Axis::COLUMN);
    posterBox->setWidth(width);
    posterBox->setHeight(height);
    posterBox->setCornerRadius(14.0f);
    posterBox->setBackgroundColor(theme::card());

    auto* img = new ZfImage();
    img->setWidth(width);
    img->setHeight(height);
    img->setCornerRadius(14.0f);
    img->setScalingType(brls::ImageScalingType::FILL);
    img->loadUrl(card.backdrop_url, card.poster_url);
    posterBox->addView(img);

    if (card.quark_source_count > 0) {
        auto* qDot = new brls::Rectangle();
        qDot->setPositionType(brls::PositionType::ABSOLUTE);
        qDot->setPositionTop(10);
        qDot->setPositionLeft(10);
        qDot->setWidth(8);
        qDot->setHeight(8);
        qDot->setCornerRadius(4);
        qDot->setColor(theme::quarkGreen());
        posterBox->addView(qDot);
    }
    double rating = card.bestRating();
    if (rating > 0.0) {
        char rb[16];
        std::snprintf(rb, sizeof(rb), "%.1f", rating);
        auto* rBadge = makeBadge(rb, nvgRGBA(5, 5, 7, 175), nvgRGB(245, 245, 247));
        rBadge->setPositionType(brls::PositionType::ABSOLUTE);
        rBadge->setPositionTop(8);
        rBadge->setPositionRight(8);
        rBadge->setMarginRight(0);
        posterBox->addView(rBadge);
    }

    box->addView(posterBox);

    auto* titleLbl = new brls::Label();
    titleLbl->setText(card.title);
    titleLbl->setFontSize(16);
    titleLbl->setTextColor(nvgRGB(174, 174, 182));
    titleLbl->setSingleLine(true);
    titleLbl->setMarginTop(9);
    box->bindTitleLabel(titleLbl);
    box->addView(titleLbl);

    std::string meta;
    if (card.release_year > 0) meta += std::to_string(card.release_year);
    if (!card.genres.empty()) {
        if (!meta.empty()) meta += " · ";
        meta += joinStrings(card.genres, "/", 2);
    }
    if (meta.empty()) meta = card.kind == "movie" ? "电影" : "剧集";
    auto* metaLbl = new brls::Label();
    metaLbl->setText(meta);
    metaLbl->setFontSize(12);
    metaLbl->setTextColor(theme::muted());
    metaLbl->setSingleLine(true);
    metaLbl->setMarginTop(3);
    box->addView(metaLbl);

    box->registerClickAction([onClick](brls::View*) {
        if (onClick) onClick();
        return true;
    });
    return box;
}

brls::Box* makeMediaPosterCard(const MediaCard& card, std::function<void()> onClick, bool landscape = false) {
    const int width = landscape ? 252 : 166;
    const int height = landscape ? 142 : 238;
    auto* box = new ZfCinemaCard();
    box->setWidth(width);
    box->setMarginRight(16);
    box->setHighlightCornerRadius(14.0f);

    auto* posterBox = new brls::Box(brls::Axis::COLUMN);
    posterBox->setWidth(width);
    posterBox->setHeight(height);
    posterBox->setCornerRadius(14.0f);
    posterBox->setBackgroundColor(theme::card());

    auto* img = new ZfImage();
    img->setWidth(width);
    img->setHeight(height);
    img->setCornerRadius(14.0f);
    img->setScalingType(brls::ImageScalingType::FILL);
    img->loadUrl(landscape ? card.backdrop_url : card.poster_url,
                 landscape ? card.poster_url : card.backdrop_url);
    posterBox->addView(img);

    if (card.quark_source_count > 0) {
        auto* qDot = new brls::Rectangle();
        qDot->setPositionType(brls::PositionType::ABSOLUTE);
        qDot->setPositionTop(10);
        qDot->setPositionLeft(10);
        qDot->setWidth(8);
        qDot->setHeight(8);
        qDot->setCornerRadius(4);
        qDot->setColor(theme::quarkGreen());
        posterBox->addView(qDot);
    }

    box->addView(posterBox);

    auto* titleLbl = new brls::Label();
    titleLbl->setText(card.title);
    titleLbl->setFontSize(15);
    titleLbl->setTextColor(nvgRGB(174, 174, 182));
    titleLbl->setSingleLine(true);
    titleLbl->setMarginTop(9);
    box->bindTitleLabel(titleLbl);
    box->addView(titleLbl);

    std::string sub;
    if (card.release_year > 0) sub += std::to_string(card.release_year);
    double rating = card.bestRating();
    if (rating > 0.0) {
        char rbuf[16];
        std::snprintf(rbuf, sizeof(rbuf), "%.1f", rating);
        if (!sub.empty()) sub += "  ·  ";
        sub += rbuf;
    }
    if (sub.empty()) {
        sub = card.kind == "movie" ? "电影" : "剧集";
    }

    auto* subLbl = new brls::Label();
    subLbl->setText(sub);
    subLbl->setFontSize(12);
    subLbl->setTextColor(theme::muted());
    subLbl->setSingleLine(true);
    subLbl->setMarginTop(3);
    box->addView(subLbl);

    box->registerClickAction([onClick](brls::View*) {
        if (onClick) onClick();
        return true;
    });
    return box;
}

class RecommendationActivity : public ZfActivity {
public:
    RecommendationActivity(std::string section, std::string title)
        : section_(std::move(section)),
          title_(std::move(title)),
          sort_(defaultRecommendationSort(section_)) {}

    brls::View* createContentView() override {
        auto* root = new ZfSpatialBox(brls::Axis::COLUMN);
        root->setBackgroundColor(theme::bg());
        root->setPadding(18, 28, 12, 28);
        auto* bar = new ZfSpatialBox(brls::Axis::ROW);
        bar->setAlignItems(brls::AlignItems::CENTER);
        bar->setMarginBottom(10);
        status_ = new brls::Label();
        status_->setFontSize(18);
        status_->setTextColor(theme::text());
        status_->setSingleLine(true);
        status_->setGrow(1);
        bar->addView(status_);
        auto button = [bar](const std::string& label, auto action) {
            auto* b = new ZfPillButton(label, ZfPillButton::Style::FilterChip, 36.0f);
            b->setMarginLeft(8);
            b->registerClickAction([action](brls::View*) { action(); return true; });
            bar->addView(b);
            return b;
        };
        const bool platform = isPlatformRecommendationSection(section_);
        if (platform) {
            popularBtn_ = button("按热度", [this] { load(0, "popular", true); });
            primarySortBtn_ = button("按年份", [this] { load(0, "release_date", true); });
        } else {
            primarySortBtn_ = button("按评分", [this] { load(0, "rating", true); });
            popularBtn_ = button("按热度", [this] { load(0, "popular", true); });
        }
        prev_ = button("上一页", [this] { if (page_ > 0) load(page_ - 1, sort_, true); });
        next_ = button("下一页", [this] { if (failed_) load(target_, targetSort_, true); else if (more_) load(page_ + 1, sort_, true); });
        root->addView(bar);
        scroll_ = new ZfScrollingFrame();
        scroll_->setGrow(1);
        grid_ = new ZfSpatialBox(brls::Axis::COLUMN);
        grid_->setPaddingBottom(16);
        scroll_->setContentView(grid_);
        root->addView(scroll_);
        return new brls::AppletFrame(root);
    }

    void onContentAvailable() override {
        static_cast<brls::AppletFrame*>(getContentView())->setHeaderVisibility(brls::Visibility::GONE);
        getContentView()->registerAction("返回", brls::BUTTON_B, [](brls::View*) {
            brls::Application::popActivity(); return true;
        }, false, false, brls::SOUND_BACK);
        getContentView()->registerAction("上页", brls::BUTTON_LB, [this](brls::View*) {
            if (page_ > 0) {
                load(page_ - 1, sort_, true);
            } else {
                brls::Application::notify("已是第 1 页");
            }
            return true;
        }, false, false, brls::SOUND_FOCUS_CHANGE);
        getContentView()->registerAction("下页", brls::BUTTON_RB, [this](brls::View*) {
            if (failed_) {
                load(target_, targetSort_, true);
            } else if (more_) {
                load(page_ + 1, sort_, true);
            } else {
                brls::Application::notify("已是最后一页");
            }
            return true;
        }, false, false, brls::SOUND_FOCUS_CHANGE);
        getContentView()->registerAction("首页", brls::BUTTON_LT, [this](brls::View*) {
            if (page_ > 0) {
                load(0, sort_, true);
            } else {
                brls::Application::notify("已在第 1 页");
            }
            return true;
        }, true, false, brls::SOUND_FOCUS_CHANGE);
        {
            const bool platform = isPlatformRecommendationSection(section_);
            getContentView()->registerAction("排序", brls::BUTTON_Y, [this, platform](brls::View*) {
                std::string primary = platform ? "release_date" : "rating";
                std::string nextSort = (sort_ == primary) ? "popular" : primary;
                load(0, nextSort, true);
                return true;
            }, false, false, brls::SOUND_CLICK);
        }
        getContentView()->registerAction("回顶", brls::BUTTON_START, [this](brls::View*) {
            if (scroll_) scroll_->setContentOffsetY(0.0f, true);
            if (firstCard_) {
                brls::Application::giveFocus(firstCard_);
            } else if (grid_ && !grid_->getChildren().empty()) {
                brls::Application::giveFocus(grid_);
            }
            return true;
        }, false, false, brls::SOUND_FOCUS_CHANGE);
        updateSortButtonStyles();
        load(0, sort_, true);
    }

    void onPause() override {
        pages_.clear();
        if (pending_) {
            pending_.reset();
            showRetry("已暂停加载");
        }
        ZfActivity::onPause();
    }

    void willDisappear(bool resetState = false) override {
        pending_.reset();
        ZfActivity::willDisappear(resetState);
    }

private:
    void updateSortButtonStyles() {
        const bool platform = isPlatformRecommendationSection(section_);
        const std::string primary = platform ? "release_date" : "rating";
        if (primarySortBtn_) {
            bool active = (sort_ == primary);
            primarySortBtn_->setActive(active);
            primarySortBtn_->setText(platform ? "按年份" : "按评分");
        }
        if (popularBtn_) {
            bool active = (sort_ == "popular");
            popularBtn_->setActive(active);
            popularBtn_->setText("按热度");
        }
    }

    void load(int target, const std::string& order, bool focusGrid = false) {
        if (pending_) return;
        target_ = target;
        targetSort_ = order;
        if (const auto* cached = pages_.find(target, order)) {
            if (failed_ || target != page_ || order != sort_) showPage(target, order, *cached, focusGrid);
            return;
        }

        pending_ = std::make_shared<int>(0);
        std::weak_ptr<void> request = pending_;
        status_->setText(title_ + " · 正在加载第 " + std::to_string(target + 1) + " 页...");
        brls::async([this, request, section = section_, target, order, focusGrid] {
            if (request.expired()) return;
            auto res = ZhenFlowApi::instance().recommendationPage(section, order, target, request);
            brls::sync([this, request, target, order, focusGrid, res = std::move(res)]() mutable {
                if (request.expired()) return;
                pending_.reset();
                if (!res.ok) {
                    showRetry("加载失败 · " + res.error);
                    return;
                }
                showPage(target, order, pages_.store(target, order, std::move(res.data)), focusGrid);
            });
        });
    }

    void showRetry(const std::string& message) {
        failed_ = true;
        status_->setText(message);
        next_->setEnabled(true);
        next_->setText("重试");
    }

    void showPage(int target, const std::string& order, const CatalogResponse& data, bool focusGrid = false) {
        failed_ = false;
        page_ = target;
        sort_ = order;
        more_ = data.hasMore;
        updateSortButtonStyles();
        prev_->setEnabled(page_ > 0);
        next_->setText(more_ ? "下一页" : "已到末页");
        next_->setEnabled(more_);
        std::string orderText = data.chartPreview ? "精选" :
            (order == "release_date" ? "按年份" : order == "rating" ? "按评分" : "按热度");
        const bool hasKnownTotal = !isPlatformRecommendationSection(section_) && data.total > 0 &&
                                   (data.total > static_cast<int64_t>(data.items.size()) || !data.hasMore);
        std::string pageLabel;
        if (hasKnownTotal) {
            int totalPages = std::max(1, static_cast<int>((data.total + 11) / 12));
            pageLabel = "第 " + std::to_string(page_ + 1) + " / " + std::to_string(totalPages) +
                        " 页（共 " + std::to_string(data.total) + " 部）";
        } else {
            pageLabel = "第 " + std::to_string(page_ + 1) + " 页" + (more_ ? " · L/R 翻页" : " · 已到末页");
        }
        status_->setText(title_ + " · " + orderText + " · " + pageLabel);

        // Move focus off outgoing grid children before clearing to prevent dangling currentFocus.
        bool refocus = focusGrid;
        for (auto* view = brls::Application::getCurrentFocus(); view; view = view->getParent()) {
            if (view == grid_) {
                brls::Application::giveFocus(prev_ && page_ > 0 ? static_cast<brls::View*>(prev_) : static_cast<brls::View*>(next_));
                refocus = true;
                break;
            }
        }
        firstCard_ = nullptr;
        grid_->clearViews();
        const bool landscape = usesRecommendationStills(section_);
        const size_t columns = landscape ? 4 : 6;
        brls::Box* row = nullptr;
        for (size_t i = 0; i < data.items.size(); ++i) {
            if (i % columns == 0) {
                row = new brls::Box(brls::Axis::ROW);
                row->setMarginTop(8);
                grid_->addView(row);
            }
            auto* card = makeMediaPosterCard(data.items[i], [preview = data.items[i]] {
                brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
            }, landscape);
            if (!firstCard_) firstCard_ = card;
            row->addView(card);
        }

        // Bottom pagination dock so scrolling down a page lets the user flip directly to next/prev page.
        if (!data.items.empty()) {
            auto* pagerRow = new ZfSpatialBox(brls::Axis::ROW);
            pagerRow->setAlignItems(brls::AlignItems::CENTER);
            pagerRow->setJustifyContent(brls::JustifyContent::CENTER);
            pagerRow->setMarginTop(18);
            pagerRow->setMarginBottom(10);

            auto* bPrev = new ZfPillButton("◀ 上一页 (L)", ZfPillButton::Style::Glass, 40.0f);
            bPrev->setMarginRight(14);
            bPrev->setEnabled(page_ > 0);
            bPrev->registerClickAction([this](brls::View*) {
                if (page_ > 0) load(page_ - 1, sort_, true);
                return true;
            });
            pagerRow->addView(bPrev);

            auto* pInfo = new brls::Label();
            pInfo->setText(pageLabel);
            pInfo->setFontSize(15);
            pInfo->setTextColor(theme::muted());
            pInfo->setMarginRight(14);
            pagerRow->addView(pInfo);

            auto* bNext = new ZfPillButton(more_ ? "下一页 (R) ▶" : "已到末页",
                                           more_ ? ZfPillButton::Style::Primary : ZfPillButton::Style::Glass, 40.0f);
            bNext->setEnabled(more_);
            bNext->registerClickAction([this](brls::View*) {
                if (more_) load(page_ + 1, sort_, true);
                return true;
            });
            pagerRow->addView(bNext);

            grid_->addView(pagerRow);
        }

        if (scroll_) scroll_->setContentOffsetY(0.0f, false);
        if (refocus) brls::Application::giveFocus(firstCard_ ? firstCard_ : getContentView());
        if (data.items.empty()) status_->setText(title_ + " · 暂无更多内容");
    }

    RecommendationPageCache pages_;
    std::shared_ptr<int> pending_;
    std::string section_, title_, sort_ = "popular", targetSort_;
    int page_ = -1, target_ = 0;
    bool more_ = false, failed_ = false;
    brls::ScrollingFrame* scroll_ = nullptr;
    brls::Label* status_ = nullptr;
    brls::Box* grid_ = nullptr;
    brls::View* firstCard_ = nullptr;
    ZfPillButton *primarySortBtn_ = nullptr, *popularBtn_ = nullptr;
    ZfPillButton *prev_ = nullptr, *next_ = nullptr;
};

void resolveAndPlayItem(const std::string& itemId,
                        const std::string& sourceId,
                        const std::string& mediaTitle,
                        const std::string& episodeSubtitle,
                        std::function<void()> onQuarkBoundRefresh = nullptr,
                        std::vector<MediaSourceDto> alternateSources = {},
                        MediaItemsResponse seriesItems = {},
                        std::string contentCategory = "") {
    auto stack = brls::Application::getActivitiesStack();
    auto* owner = stack.empty() ? nullptr : dynamic_cast<ZfActivity*>(stack.back());
    if (!owner) return;
    auto priority = ZhenFlowApi::instance().beginPlayback();
    if (!priority) return;
    owner->holdPlaybackRequest(priority);
    std::weak_ptr<void> request = priority;
    ZfImage::releaseForPlayback();
    brls::Application::notify("正在解析播放地址...");
    brls::async([life = owner->lifetime(), owner, request, itemId, sourceId, mediaTitle, episodeSubtitle,
                 onQuarkBoundRefresh, alternateSources = std::move(alternateSources),
                 seriesItems = std::move(seriesItems), contentCategory = std::move(contentCategory)]() mutable {
        auto res = ZhenFlowApi::instance().resolvePlayback(itemId, sourceId, request);
        brls::sync([life, owner, request, res, itemId, sourceId, mediaTitle, episodeSubtitle,
                    onQuarkBoundRefresh, alternateSources = std::move(alternateSources),
                    seriesItems = std::move(seriesItems), contentCategory = std::move(contentCategory)]() mutable {
            if (life.expired() || request.expired()) return;
            auto priority = owner->takePlaybackRequest();
            if (!res.ok) {
                brls::Application::notify("解析失败: " + res.error);
                return;
            }
            if (res.data.requires_quark_bind || res.data.delivery_mode == "bind_quark_required") {
                brls::Application::notify("请先扫码绑定夸克网盘以播放该高速片源");
                brls::Application::pushActivity(new ZfQuarkBindActivity([onQuarkBoundRefresh](bool bound) {
                    if (bound && onQuarkBoundRefresh) onQuarkBoundRefresh();
                }));
                return;
            }
            if (res.data.url.empty()) {
                brls::Application::notify(res.data.notice.empty() ? "暂无可播放直链" : res.data.notice);
                return;
            }
            brls::Application::pushActivity(
                new ZfPlayerActivity(res.data, mediaTitle, episodeSubtitle, std::move(alternateSources),
                                     priority, std::move(seriesItems), std::move(contentCategory)));
        });
    });
}

bool isGenericEpisodeTitle(const std::string& raw, int epNum) {
    if (raw.empty()) return true;
    std::string s;
    for (char c : raw) {
        if (c != ' ' && c != '\t') s.push_back(c);
    }
    if (s == ("第" + std::to_string(epNum) + "集") ||
        s == ("第" + std::to_string(epNum) + "期") ||
        s == ("第" + std::to_string(epNum) + "话") ||
        s == std::to_string(epNum)) {
        return true;
    }
    if (s.size() >= 2 && (s[0] == 'E' || s[0] == 'e')) {
        size_t pos = (s.size() >= 3 && (s[1] == 'P' || s[1] == 'p')) ? 2 : 1;
        bool allDigits = pos < s.size();
        for (size_t i = pos; i < s.size(); ++i) {
            if (s[i] < '0' || s[i] > '9') { allDigits = false; break; }
        }
        if (allDigits) return true;
    }
    return false;
}

bool looksDateLikeTitle(const std::string& raw) {
    if (raw.size() < 8) return false;
    if ((raw[0] == '2' && raw[1] == '0') || (raw[0] == '1' && raw[1] == '9')) {
        return raw[2] >= '0' && raw[2] <= '9' && raw[3] >= '0' && raw[3] <= '9';
    }
    return false;
}

std::string truncateUtf8Short(const std::string& s, size_t maxChars) {
    size_t count = 0;
    size_t i = 0;
    while (i < s.size()) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t step = (c < 0x80) ? 1 : ((c & 0xE0) == 0xC0 ? 2 : ((c & 0xF0) == 0xE0 ? 3 : 4));
        if (count >= maxChars) return s.substr(0, i) + "…";
        i += std::min(step, s.size() - i);
        ++count;
    }
    return s;
}

std::string formatSwitchEpisodeChip(const PlayableItemDto& ep, const std::string& contentCategory, bool isCurrent) {
    bool isSpecial = (ep.season_number == 0);
    bool isVariety = (contentCategory == "variety");
    bool named = !isGenericEpisodeTitle(ep.title, ep.episode_number) &&
                 (looksDateLikeTitle(ep.title) || isVariety || isSpecial);

    std::string base;
    if (named) {
        base = truncateUtf8Short(ep.title, 10);
    } else if (isSpecial) {
        base = "特别篇 " + std::to_string(ep.episode_number);
    } else {
        base = "第 " + std::to_string(ep.episode_number) + " 集";
    }

    std::string out;
    if (isCurrent) out += "▶ ";
    else if (ep.completed) out += "✓ ";
    out += base;
    if (ep.quark_cached) out += " ⚡";
    return out;
}

std::string formatSwitchEpisodeSub(const PlayableItemDto& ep) {
    std::string epTitle = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
    if (ep.season_number == 0) return "特别篇 " + epTitle;
    return "S" + std::to_string(ep.season_number) + "E" + std::to_string(ep.episode_number) + " " + epTitle;
}

}  // namespace

// ============================================================================
// Theme
// ============================================================================

void applyZhenFlowTheme() {
    auto style = brls::getStyle();
    style.addMetric("brls/tab_frame/sidebar_width", 168);
    style.addMetric("brls/sidebar/padding_top", 8);
    style.addMetric("brls/sidebar/padding_bottom", 8);
    style.addMetric("brls/sidebar/padding_left", 8);
    style.addMetric("brls/sidebar/padding_right", 8);
    style.addMetric("brls/sidebar/item_height", 54);
    style.addMetric("brls/applet_frame/footer_height", 44);
    style.addMetric("brls/applet_frame/footer_padding_top_bottom", 6);
    style.addMetric("brls/sidebar/item_font_size", 20);
    style.addMetric("brls/highlight/stroke_width", 2.5f);
    style.addMetric("brls/highlight/shadow_opacity", 150.0f);
    style.addMetric("brls/highlight/shadow_feather", 16.0f);

    auto& dark = brls::Theme::getDarkTheme();
    dark.addColor("brls/clear", theme::bg());
    dark.addColor("brls/background", theme::bg());
    dark.addColor("brls/text", theme::text());
    dark.addColor("brls/text_disabled", nvgRGB(96, 96, 104));
    dark.addColor("brls/accent", theme::accent());
    dark.addColor("brls/backdrop", nvgRGBA(4, 4, 7, 210));

    // Tactile Apple TV+ pure white specular focus ring (zero neon cyan/green clutter).
    // IMPORTANT: Borealis View::drawHighlight() ignores the color's alpha channel and renders
    // brls/highlight/background at opaque highlightAlpha=1.0, so it MUST be an elevated dark
    // graphite (never white with low alpha, which turns solid #FFFFFF and obscures white text
    // in brls::Dialog borderless buttons).
    dark.addColor("brls/highlight/background", nvgRGB(32, 32, 40));
    dark.addColor("brls/click_pulse", nvgRGBA(255, 255, 255, 24));
    dark.addColor("brls/highlight/color1", nvgRGB(255, 255, 255));
    dark.addColor("brls/highlight/color2", nvgRGB(228, 228, 234));

    dark.addColor("brls/sidebar/background", theme::sidebar());
    dark.addColor("brls/sidebar/active_item", theme::accent());
    dark.addColor("brls/sidebar/separator", nvgRGBA(255, 255, 255, 18));

    dark.addColor("brls/applet_frame/separator", nvgRGBA(255, 255, 255, 18));
    dark.addColor("brls/header/border", nvgRGBA(255, 255, 255, 20));
    dark.addColor("brls/header/rectangle", theme::accent());
    dark.addColor("brls/header/subtitle", theme::muted());

    dark.addColor("brls/button/primary_enabled_background", nvgRGB(255, 255, 255));
    dark.addColor("brls/button/primary_disabled_background", nvgRGB(56, 56, 64));
    dark.addColor("brls/button/primary_enabled_text", nvgRGB(5, 5, 7));
    dark.addColor("brls/button/primary_disabled_text", nvgRGB(142, 142, 147));

    dark.addColor("brls/button/default_enabled_background", theme::surfaceTile());
    dark.addColor("brls/button/default_disabled_background", nvgRGB(14, 14, 18));
    dark.addColor("brls/button/default_enabled_text", theme::text());
    dark.addColor("brls/button/default_disabled_text", theme::muted());

    dark.addColor("brls/button/highlight_enabled_text", theme::accent());
    dark.addColor("brls/button/highlight_disabled_text", theme::muted());
    dark.addColor("brls/button/enabled_border_color", theme::border());
    dark.addColor("brls/button/disabled_border_color", nvgRGBA(255, 255, 255, 16));

    dark.addColor("brls/list/listItem_value_color", theme::quarkGreen());
}

// ============================================================================
// ZfImage (Dedicated 4-worker pool + libwebp decoding so brls::async stays fast)
// ============================================================================

namespace {

class ImageFetchPool {
public:
    static ImageFetchPool& instance() {
        static auto* pool = new ImageFetchPool();
        return *pool;
    }

    void enqueue(std::weak_ptr<int> token, std::function<void()> task) {
        {
            std::lock_guard<std::mutex> lock(mu_);
            if (stopping_) return;
            if (!started_) {
                started_ = true;
#ifdef __SWITCH__
                constexpr int kWorkers = 2;
#else
                constexpr int kWorkers = 4;
#endif
                for (int i = 0; i < kWorkers; ++i) {
                    pthread_t tid{};
                    pthread_attr_t attr{};
                    pthread_attr_init(&attr);
                    pthread_attr_setstacksize(&attr, 512 * 1024);
                    if (pthread_create(&tid, &attr, &ImageFetchPool::workerEntry, this) == 0) {
                        workers_.push_back(tid);
                    }
                    pthread_attr_destroy(&attr);
                }
            }
            // Prune already-cancelled tasks from abandoned tabs so rapid ZL/ZR never bloats queue_.
            if (queue_.size() >= 16) {
                std::deque<QueueItem> live;
                for (auto& item : queue_) {
                    if (!item.token.expired()) live.push_back(std::move(item));
                }
                queue_.swap(live);
            }
            queue_.push_back(QueueItem{std::move(token), std::move(task)});
        }
        cv_.notify_one();
    }

    void pruneExpired() {
        std::lock_guard<std::mutex> lock(mu_);
        std::deque<QueueItem> live;
        for (auto& item : queue_) {
            if (!item.token.expired()) live.push_back(std::move(item));
        }
        queue_.swap(live);
    }

    void shutdown() {
        std::vector<pthread_t> toJoin;
        {
            std::lock_guard<std::mutex> lock(mu_);
            stopping_ = true;
            queue_.clear();
            toJoin.swap(workers_);
        }
        cv_.notify_all();
        for (pthread_t tid : toJoin) {
            pthread_join(tid, nullptr);
        }
    }

private:
    struct QueueItem {
        std::weak_ptr<int> token;
        std::function<void()> task;
    };

    static void* workerEntry(void* arg) {
        static_cast<ImageFetchPool*>(arg)->workerLoop();
        return nullptr;
    }

    void workerLoop() {
        while (true) {
            QueueItem item;
            {
                std::unique_lock<std::mutex> lock(mu_);
                cv_.wait(lock, [this]() { return stopping_ || !queue_.empty(); });
                if (stopping_) break;
                item = std::move(queue_.front());
                queue_.pop_front();
            }
            if (item.token.expired()) continue;
            if (item.task) {
                try {
                    item.task();
                } catch (...) {
                }
            }
        }
    }

    std::mutex mu_;
    std::condition_variable cv_;
    std::deque<QueueItem> queue_;
    std::vector<pthread_t> workers_;
    bool started_ = false;
    bool stopping_ = false;
};

// Only the UI thread touches the registry or a texture.
std::unordered_set<ZfImage*> posterViews;

struct PosterPixels {
    int width = 0;
    int height = 0;
    std::vector<uint8_t> rgba;
};

PosterPixels decodePoster(const std::string& bytes) {
    const auto* data = reinterpret_cast<const uint8_t*>(bytes.data());
    int w = 0, h = 0, channels = 0;
    bool webp = false;
#ifdef USE_WEBP
    webp = WebPGetInfo(data, bytes.size(), &w, &h);
#endif
    if (!webp && !stbi_info_from_memory(data, bytes.size(), &w, &h, &channels)) return {};
    if (w <= 0 || h <= 0 || w > 16384 || h > 16384 || static_cast<int64_t>(w) * h > 8 * 1024 * 1024) return {};

    float scale = std::min({1.0f, 384.0f / w, 576.0f / h});
    PosterPixels out;
    out.width = std::max(1, static_cast<int>(w * scale));
    out.height = std::max(1, static_cast<int>(h * scale));
    out.rgba.resize(out.width * out.height * 4);
#ifdef USE_WEBP
    if (webp) {
        WebPDecoderConfig config{};
        if (!WebPInitDecoderConfig(&config)) return {};
        config.options.use_scaling = 1;
        config.options.scaled_width = out.width;
        config.options.scaled_height = out.height;
        config.output.colorspace = MODE_RGBA;
        config.output.is_external_memory = 1;
        config.output.u.RGBA = {out.rgba.data(), out.width * 4, out.rgba.size()};
        const auto status = WebPDecode(data, bytes.size(), &config);
        WebPFreeDecBuffer(&config.output);
        if (status != VP8_STATUS_OK) return {};
        return out;
    }
#endif
    std::unique_ptr<uint8_t, decltype(&stbi_image_free)> pixels(
        stbi_load_from_memory(data, bytes.size(), &w, &h, &channels, 4), stbi_image_free);
    if (!pixels) return {};
    if (w == out.width && h == out.height) {
        std::memcpy(out.rgba.data(), pixels.get(), out.rgba.size());
    } else {
        // Box filter into the bounded upload buffer. Discard the source before queueing UI work.
        for (int y = 0; y < out.height; ++y) {
            for (int x = 0; x < out.width; ++x) {
                unsigned sums[4]{}, count = 0;
                for (int sy = y * h / out.height; sy < (y + 1) * h / out.height; ++sy) {
                    for (int sx = x * w / out.width; sx < (x + 1) * w / out.width; ++sx) {
                        const auto* p = pixels.get() + (static_cast<size_t>(sy) * w + sx) * 4;
                        for (int c = 0; c < 4; ++c) sums[c] += p[c];
                        ++count;
                    }
                }
                for (int c = 0; c < 4; ++c)
                    out.rgba[(y * out.width + x) * 4 + c] = sums[c] / count;
            }
        }
    }
    return out;
}

}  // namespace

ZfImage::ZfImage() {
    setCornerRadius(12);
    posterViews.insert(this);
}

ZfImage::~ZfImage() {
    posterViews.erase(this);
}

void ZfImage::releaseForPlayback() {
    for (auto* poster : posterViews) {
        poster->pending_.reset();
        poster->clear();
        poster->attempts_ = 0;
        poster->retryAt_ = {};
    }
    ImageFetchPool::instance().pruneExpired();
}

void ZfImage::releaseSubtree(brls::View* root) {
    if (!root) return;
    for (auto* poster : posterViews) {
        if (ZfGlidingCursorRenderer::isDescendantOf(poster, root)) {
            poster->pending_.reset();
            poster->clear();
            poster->attempts_ = 0;
            poster->retryAt_ = {};
        }
    }
    ImageFetchPool::instance().pruneExpired();
}

void ZfImage::willDisappear(bool resetState) {
    brls::Image::willDisappear(resetState);
    if (resetState) {
        pending_.reset();
        clear();
        attempts_ = 0;
        retryAt_ = {};
    }
}

void ZfImage::loadUrl(const std::string& url, const std::string& fallback) {
    const auto& primary = url.empty() ? fallback : url;
    const std::string alternate = fallback != primary ? fallback : "";
    if (primary == requestedUrl_ && alternate == fallbackUrl_) return;
    requestedUrl_ = primary;
    fallbackUrl_ = alternate;
    pending_.reset();
    clear();
    attempts_ = 0;
    retryAt_ = {};
}

void ZfImage::startFetch() {
    if (ZhenFlowApi::instance().isShuttingDown() || !getParent()) return;
    ++attempts_;
    pending_ = std::make_shared<int>(0);
    std::weak_ptr<int> pending = pending_;
    ImageFetchPool::instance().enqueue(pending, [this, pending, url = attempts_ > 1 && !fallbackUrl_.empty() ? fallbackUrl_ : requestedUrl_]() {
        auto& api = ZhenFlowApi::instance();
        if (pending.expired() || api.isShuttingDown()) return;
        auto generation = api.browseGeneration();
        bool retry = true;
        auto result = std::make_shared<PosterPixels>();
        try {
            auto bytes = api.fetchImageBytes(url, pending, retry);
            if (pending.expired() || api.isShuttingDown()) return;
            if (bytes) {
                *result = decodePoster(*bytes);
                if (!result->rgba.empty() && !api.isShuttingDown()) api.cacheDecodedImage(url, bytes, generation);
            }
        } catch (const std::exception& e) {
            brls::Logger::warning("Poster fetch failed: {}", e.what());
        }
        if (pending.expired() || api.isShuttingDown()) return;
        brls::sync([this, pending, result, retry] {
            if (pending.expired() || !getParent() || ZhenFlowApi::instance().isShuttingDown()) return;
            pending_.reset();
            if (!result->rgba.empty()) {
                int tex = nvgCreateImageRGBA(brls::Application::getNVGContext(),
                    result->width, result->height, 0, result->rgba.data());
                if (tex > 0) { innerSetImage(tex); return; }
            }
            const bool hasAlternate = attempts_ == 1 && !fallbackUrl_.empty();
            if (!retry && !hasAlternate) attempts_ = 3;
            retryAt_ = std::chrono::steady_clock::now() + std::chrono::milliseconds(hasAlternate ? 0 : 400 * attempts_);
        });
    });
}

void shutdownImageFetchPool() {
    ImageFetchPool::instance().shutdown();
}

void ZfImage::draw(NVGcontext* vg, float x, float y, float width, float height,
                   brls::Style style, brls::FrameContext* ctx) {
    if (!getTexture() && !requestedUrl_.empty() && !pending_ && attempts_ < 3 &&
        !ZhenFlowApi::instance().playbackActive() && !ZhenFlowApi::instance().isShuttingDown() &&
        std::chrono::steady_clock::now() >= retryAt_)
        startFetch();
    if (getTexture() == 0) {
        nvgBeginPath(vg);
        nvgRoundedRect(vg, x, y, width, height, getCornerRadius());
        nvgFillColor(vg, nvgRGB(20, 20, 24));
        nvgFill(vg);
        return;
    }
    brls::Image::draw(vg, x, y, width, height, style, ctx);
}

// ============================================================================
// ZfAppletWarningActivity
// ============================================================================

ZfAppletWarningActivity::ZfAppletWarningActivity(std::function<void()> onContinue)
    : onContinue_(std::move(onContinue)) {}

brls::View* ZfAppletWarningActivity::createContentView() {
    auto* root = new brls::Box(brls::Axis::COLUMN);
    root->setJustifyContent(brls::JustifyContent::CENTER);
    root->setAlignItems(brls::AlignItems::CENTER);
    root->setBackgroundColor(theme::bg());

    auto* card = new brls::Box(brls::Axis::COLUMN);
    card->setWidth(720);
    card->setPadding(36);
    card->setCornerRadius(18);
    card->setBackgroundColor(theme::card());
    card->setBorderColor(nvgRGBA(251, 191, 36, 160));
    card->setBorderThickness(2.0f);

    auto* title = new brls::Label();
    title->setText("⚠ 检测到 Switch Applet（相册）受限模式");
    title->setFontSize(26);
    title->setTextColor(theme::warn());
    title->setMarginBottom(16);
    card->addView(title);

    auto* body = new brls::Label();
    body->setText(
        "当前 ZhenFlow 运行在 Switch Applet 模式下（仅约 440MB 可用内存）。\n"
        "高码率 1080p 视频解码和图片缓存可能出现内存不足。\n\n"
        "建议：从桌面按住 R 键启动任意游戏进入 hbmenu，以获取完整 3.2GB 内存。");
    body->setFontSize(18);
    body->setTextColor(theme::text());
    body->setLineHeight(1.45f);
    body->setMarginBottom(28);
    card->addView(body);

    auto* btnRow = new ZfSpatialBox(brls::Axis::ROW);
    btnRow->setJustifyContent(brls::JustifyContent::FLEX_END);

    continueBtn_ = new ZfPillButton("仍要继续使用", ZfPillButton::Style::Primary, 46.0f);
    continueBtn_->setMarginRight(14);
    btnRow->addView(continueBtn_);

    exitBtn_ = new ZfPillButton("退出应用", ZfPillButton::Style::Glass, 46.0f);
    btnRow->addView(exitBtn_);

    card->addView(btnRow);
    root->addView(card);
    return root;
}

void ZfAppletWarningActivity::onContentAvailable() {
    if (continueBtn_) {
        continueBtn_->registerClickAction([this](brls::View*) {
            if (onContinue_) onContinue_();
            return true;
        });
        brls::Application::giveFocus(continueBtn_);
    }
    if (exitBtn_) {
        exitBtn_->registerClickAction([](brls::View*) {
            brls::Application::quit();
            return true;
        });
    }
}

// ============================================================================
// ZfStartupOtaActivity (Dedicated Blocking Startup OTA Gate)
// ============================================================================

class ZfOtaProgressBar : public brls::Box {
public:
    ZfOtaProgressBar() : brls::Box(brls::Axis::ROW) {
        setHeight(18);
        setCornerRadius(9);
        startedAt_ = std::chrono::steady_clock::now();
    }

    void setProgress(float ratio, bool indeterminate, NVGcolor fillColor) {
        ratio_ = std::clamp(ratio, 0.0f, 1.0f);
        indeterminate_ = indeterminate;
        fillColor_ = fillColor;
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        (void)style;
        (void)ctx;
        const float r = height * 0.5f;

        // Track background
        nvgBeginPath(vg);
        nvgRoundedRect(vg, x, y, width, height, r);
        nvgFillColor(vg, nvgRGB(22, 27, 40));
        nvgFill(vg);
        nvgStrokeWidth(vg, 1.2f);
        nvgStrokeColor(vg, nvgRGBA(110, 142, 251, 52));
        nvgStroke(vg);

        if (indeterminate_) {
            const double sec = std::chrono::duration<double>(
                std::chrono::steady_clock::now() - startedAt_).count();
            const float segW = std::max(72.0f, width * 0.28f);
            const float travel = std::max(0.0f, width - segW);
            const float phase = static_cast<float>(std::fmod(sec * 0.85, 2.0));
            const float norm = phase <= 1.0f ? phase : (2.0f - phase);
            const float sx = x + travel * norm;

            nvgBeginPath(vg);
            nvgRoundedRect(vg, sx, y + 1.0f, segW, height - 2.0f, r);
            NVGpaint paint = nvgLinearGradient(
                vg, sx, y, sx + segW, y,
                nvgRGBA(110, 142, 251, 45),
                nvgRGBA(110, 142, 251, 235));
            nvgFillPaint(vg, paint);
            nvgFill(vg);
            return;
        }

        if (ratio_ > 0.001f) {
            const float fillW = std::max(height, width * ratio_);
            nvgBeginPath(vg);
            nvgRoundedRect(vg, x, y, std::min(width, fillW), height, r);
            nvgFillColor(vg, fillColor_);
            nvgFill(vg);
        }
    }

private:
    float ratio_ = 0.0f;
    bool indeterminate_ = true;
    NVGcolor fillColor_ = theme::accent();
    std::chrono::steady_clock::time_point startedAt_{};
};

ZfStartupOtaActivity::ZfStartupOtaActivity(std::function<void()> onProceed, bool modalPrompt)
    : onProceed_(std::move(onProceed)), modalPrompt_(modalPrompt) {}

ZfStartupOtaActivity::~ZfStartupOtaActivity() {
    zf::setOtaListener(nullptr);
}

brls::View* ZfStartupOtaActivity::createContentView() {
    auto* root = new ZfSpatialBox(brls::Axis::COLUMN);
    root->setJustifyContent(brls::JustifyContent::CENTER);
    root->setAlignItems(brls::AlignItems::CENTER);
    root->setBackgroundColor(modalPrompt_ ? nvgRGBA(4, 4, 7, 214) : theme::bg());

    card_ = new ZfSpatialBox(brls::Axis::COLUMN);
    card_->setWidth(760);
    card_->setPadding(36);
    card_->setCornerRadius(20);
    card_->setBackgroundColor(theme::card());
    card_->setBorderColor(theme::border());
    card_->setBorderThickness(1.5f);

    // Top brand + version row
    auto* headerRow = new brls::Box(brls::Axis::ROW);
    headerRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    headerRow->setAlignItems(brls::AlignItems::CENTER);
    headerRow->setMarginBottom(18);

    auto* brandBox = new brls::Box(brls::Axis::ROW);
    brandBox->setAlignItems(brls::AlignItems::CENTER);

    auto* brandLbl = new brls::Label();
    brandLbl->setText("ZhenFlow.");
    brandLbl->setFontSize(24);
    brandLbl->setTextColor(theme::accent());
    brandLbl->setMarginRight(12);
    brandBox->addView(brandLbl);

    auto* badgeLbl = new brls::Label();
    badgeLbl->setText("应用更新");
    badgeLbl->setFontSize(15);
    badgeLbl->setTextColor(theme::muted());
    brandBox->addView(badgeLbl);
    headerRow->addView(brandBox);

    auto* verLbl = new brls::Label();
    verLbl->setText("当前 v" ZF_APP_VERSION);
    verLbl->setFontSize(15);
    verLbl->setTextColor(theme::muted());
    headerRow->addView(verLbl);
    card_->addView(headerRow);

    // Main title
    titleLabel_ = new brls::Label();
    titleLabel_->setText("正在检查新版本...");
    titleLabel_->setFontSize(26);
    titleLabel_->setTextColor(theme::text());
    titleLabel_->setMarginBottom(10);
    card_->addView(titleLabel_);

    // Subtitle / version comparison / error detail
    detailLabel_ = new brls::Label();
    detailLabel_->setText("正在确认最新可用版本");
    detailLabel_->setFontSize(17);
    detailLabel_->setTextColor(theme::muted());
    detailLabel_->setMarginBottom(22);
    card_->addView(detailLabel_);

    // Visual progress bar
    progressBar_ = new ZfOtaProgressBar();
    progressBar_->setWidthPercentage(100);
    progressBar_->setMarginBottom(12);
    card_->addView(progressBar_);

    // Live progress metrics row
    auto* metricsRow = new brls::Box(brls::Axis::ROW);
    metricsRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    metricsRow->setAlignItems(brls::AlignItems::CENTER);
    metricsRow->setMarginBottom(20);

    progressLeftLabel_ = new brls::Label();
    progressLeftLabel_->setText("检查版本中...");
    progressLeftLabel_->setFontSize(16);
    progressLeftLabel_->setTextColor(theme::text());
    metricsRow->addView(progressLeftLabel_);

    progressRightLabel_ = new brls::Label();
    progressRightLabel_->setText("");
    progressRightLabel_->setFontSize(16);
    progressRightLabel_->setTextColor(theme::accent());
    metricsRow->addView(progressRightLabel_);
    card_->addView(metricsRow);

    // Guidance hint
    hintLabel_ = new brls::Label();
    hintLabel_->setText("下载完成后自动校验签名并写入 SD 卡。");
    hintLabel_->setFontSize(14);
    hintLabel_->setTextColor(theme::muted());
    hintLabel_->setLineHeight(1.45f);
    card_->addView(hintLabel_);

    // Action buttons
    btnRow_ = new ZfSpatialBox(brls::Axis::ROW);
    btnRow_->setJustifyContent(brls::JustifyContent::FLEX_END);
    btnRow_->setMarginTop(26);
    btnRow_->setVisibility(brls::Visibility::GONE);

    primaryBtn_ = new ZfPillButton("立即更新", ZfPillButton::Style::Primary, 46.0f);
    primaryBtn_->setMarginRight(14);
    btnRow_->addView(primaryBtn_);

    secondaryBtn_ = new ZfPillButton("稍后再说", ZfPillButton::Style::Glass, 46.0f);
    btnRow_->addView(secondaryBtn_);

    card_->addView(btnRow_);
    root->addView(card_);
    return root;
}

void ZfStartupOtaActivity::onContentAvailable() {
    if (auto* root = getContentView()) {
        root->registerAction("返回", brls::BUTTON_B, [this](brls::View*) {
            auto snap = zf::getOtaSnapshot();
            // Never interrupt active download / verification / SD card write!
            if (snap.state == zf::OtaState::Downloading ||
                snap.state == zf::OtaState::Verifying ||
                snap.state == zf::OtaState::Installing) {
                return true;
            }
            if (modalPrompt_) {
                proceedToApp();
            }
            return true;
        }, true, false, brls::SOUND_BACK);
    }

    if (primaryBtn_) {
        primaryBtn_->registerClickAction([this](brls::View*) {
            auto snap = zf::getOtaSnapshot();
            if (snap.state == zf::OtaState::ReadyToRestart) {
                if (snap.canHotReload) {
                    zf::applyInstalledUpdateNow();
                } else {
                    brls::Application::quit();
                }
                return true;
            }
            if (snap.state == zf::OtaState::UpdateAvailable || snap.state == zf::OtaState::Error) {
                lastRenderedState_ = -1;
                zf::startBlockingOtaCheck();
                applySnapshot(zf::getOtaSnapshot());
                return true;
            }
            if (snap.state == zf::OtaState::UpToDate && modalPrompt_) {
                proceedToApp();
                return true;
            }
            return true;
        });
    }

    if (secondaryBtn_) {
        secondaryBtn_->registerClickAction([this](brls::View*) {
            auto snap = zf::getOtaSnapshot();
            if (snap.state == zf::OtaState::ReadyToRestart) {
                brls::Application::quit();
                return true;
            }
            if (snap.state == zf::OtaState::UpdateAvailable ||
                snap.state == zf::OtaState::Error ||
                snap.state == zf::OtaState::UpToDate) {
                proceedToApp();
                return true;
            }
            return true;
        });
    }

    zf::setOtaListener([this, life = lifetime()](const zf::OtaSnapshot& snap) {
        if (!life.expired()) applySnapshot(snap);
    });
    auto cur = zf::getOtaSnapshot();
    applySnapshot(cur);
    if (modalPrompt_) {
        if (cur.state != zf::OtaState::UpdateAvailable &&
            cur.state != zf::OtaState::Downloading &&
            cur.state != zf::OtaState::Verifying &&
            cur.state != zf::OtaState::Installing &&
            cur.state != zf::OtaState::ReadyToRestart) {
            zf::startSilentOtaCheck();
        }
    } else {
        zf::startBlockingOtaCheck();
    }
}

void ZfStartupOtaActivity::willDisappear(bool resetState) {
    zf::setOtaListener(nullptr);
    ZfActivity::willDisappear(resetState);
}

void ZfStartupOtaActivity::proceedToApp() {
    if (proceeded_) return;
    proceeded_ = true;
    // Guarantee OTA worker pthread is completely joined before returning to cinema UI.
    zf::finishStartupOta();
    if (onProceed_) {
        onProceed_();
    } else if (modalPrompt_) {
        brls::Application::popActivity(brls::TransitionAnimation::FADE);
    }
}

void ZfStartupOtaActivity::applySnapshot(const zf::OtaSnapshot& snap) {
    if (proceeded_) return;
    const int stateInt = static_cast<int>(snap.state);
    const bool stateChanged = (stateInt != lastRenderedState_);
    lastRenderedState_ = stateInt;

    const float ratio = zf::ota::otaProgressBarRatio(snap.state, snap.progressPercent);

    switch (snap.state) {
        case zf::OtaState::Idle:
        case zf::OtaState::Checking: {
            if (stateChanged) {
                if (card_) card_->setBorderColor(theme::border());
                if (titleLabel_) {
                    titleLabel_->setText("正在检查新版本...");
                    titleLabel_->setTextColor(theme::text());
                }
                if (progressBar_) progressBar_->setProgress(0.0f, true, theme::accent());
                if (progressLeftLabel_) progressLeftLabel_->setText("等待服务器响应...");
                if (progressRightLabel_) progressRightLabel_->setText("");
                if (hintLabel_) hintLabel_->setText("正在确认最新可用版本，按 B 可随时返回。");
                if (btnRow_) btnRow_->setVisibility(brls::Visibility::GONE);
            }
            if (detailLabel_) {
                detailLabel_->setText(snap.message.empty() ? "正在连接更新服务..." : snap.message);
                detailLabel_->setTextColor(theme::muted());
            }
            break;
        }

        case zf::OtaState::UpdateAvailable: {
            if (card_) card_->setBorderColor(nvgRGBA(255, 255, 255, 86));
            if (titleLabel_) {
                titleLabel_->setText("发现新版本 v" + snap.latestVersion);
                titleLabel_->setTextColor(theme::text());
            }
            if (detailLabel_) {
                std::string det = "当前 v" + snap.currentVersion + "  →  最新 v" + snap.latestVersion;
                if (snap.totalBytes > 0) {
                    det += "  ·  安装包 " + formatBytesHuman(static_cast<int64_t>(snap.totalBytes));
                }
                detailLabel_->setText(det);
                detailLabel_->setTextColor(theme::textSecondary());
            }
            if (progressBar_) progressBar_->setProgress(0.0f, false, theme::accent());
            if (progressLeftLabel_) progressLeftLabel_->setText("新版本已就绪");
            if (progressRightLabel_) {
                progressRightLabel_->setText("v" + snap.latestVersion);
                progressRightLabel_->setTextColor(theme::quarkGreen());
            }
            if (hintLabel_) {
                hintLabel_->setText("点击「立即更新」下载并自动校验安装，或选择「稍后再说」先看片。");
            }
            if (primaryBtn_) {
                primaryBtn_->setText("立即更新");
                primaryBtn_->setMarginRight(14);
            }
            if (secondaryBtn_) {
                secondaryBtn_->setText("稍后再说");
                secondaryBtn_->setVisibility(brls::Visibility::VISIBLE);
            }
            if (btnRow_) btnRow_->setVisibility(brls::Visibility::VISIBLE);
            if (stateChanged && primaryBtn_) {
                brls::Application::giveFocus(primaryBtn_);
            }
            break;
        }

        case zf::OtaState::Downloading: {
            if (stateChanged) {
                if (card_) card_->setBorderColor(nvgRGBA(110, 142, 251, 140));
                if (titleLabel_) {
                    titleLabel_->setText("发现新版本 v" + snap.latestVersion + "，正在下载更新");
                    titleLabel_->setTextColor(theme::text());
                }
                if (detailLabel_) {
                    detailLabel_->setText("当前 v" + snap.currentVersion + "  →  最新 v" + snap.latestVersion +
                                          "  ·  单次完整下载，校验后直接更新");
                    detailLabel_->setTextColor(theme::muted());
                }
                if (hintLabel_) {
                    hintLabel_->setText("正在实时下载新版本安装包，请勿关闭电源或拔出 SD 卡。");
                }
                if (btnRow_) btnRow_->setVisibility(brls::Visibility::GONE);
            }
            if (progressBar_) progressBar_->setProgress(ratio, false, theme::accent());
            if (progressLeftLabel_) {
                progressLeftLabel_->setText(
                    snap.totalBytes > 0
                        ? zf::ota::formatDownloadProgress(snap.receivedBytes, snap.totalBytes)
                        : (std::to_string(snap.progressPercent) + "%"));
            }
            if (progressRightLabel_) {
                std::string spd = zf::ota::formatTransferSpeed(snap.speedBytesPerSec);
                progressRightLabel_->setText(spd.empty() ? "连接中..." : spd);
                progressRightLabel_->setTextColor(theme::accent());
            }
            break;
        }

        case zf::OtaState::Verifying:
        case zf::OtaState::Installing: {
            const bool isInstalling = (snap.state == zf::OtaState::Installing);
            if (card_) card_->setBorderColor(theme::quarkBorder());
            if (titleLabel_) {
                titleLabel_->setText(isInstalling ? "正在安全写入新版本..." : "下载完成，正在校验完整性...");
                titleLabel_->setTextColor(theme::text());
            }
            if (detailLabel_) {
                detailLabel_->setText(snap.message);
                detailLabel_->setTextColor(theme::muted());
            }
            if (progressBar_) progressBar_->setProgress(1.0f, false, theme::quarkGreen());
            if (progressLeftLabel_) {
                progressLeftLabel_->setText(
                    snap.totalBytes > 0
                        ? zf::ota::formatDownloadProgress(snap.totalBytes, snap.totalBytes)
                        : "100%");
            }
            if (progressRightLabel_) {
                progressRightLabel_->setText(isInstalling ? "写入 SD 卡" : "SHA-256 校验中");
                progressRightLabel_->setTextColor(theme::quarkGreen());
            }
            if (hintLabel_) {
                hintLabel_->setText("即将完成，请勿关闭电源或拔出 SD 卡。");
            }
            if (btnRow_) btnRow_->setVisibility(brls::Visibility::GONE);
            break;
        }

        case zf::OtaState::ReadyToRestart: {
            if (card_) card_->setBorderColor(nvgRGBA(52, 211, 153, 180));
            if (titleLabel_) {
                titleLabel_->setText("✓ 已更新至 ZhenFlow v" + snap.latestVersion);
                titleLabel_->setTextColor(theme::quarkGreen());
            }
            if (detailLabel_) {
                detailLabel_->setText("新版本已完整下载并校验写入完成，请重新启动应用以生效。");
                detailLabel_->setTextColor(theme::text());
            }
            if (progressBar_) progressBar_->setProgress(1.0f, false, theme::quarkGreen());
            if (progressLeftLabel_) progressLeftLabel_->setText("100%  ·  更新已完成");
            if (progressRightLabel_) {
                progressRightLabel_->setText("等待重启");
                progressRightLabel_->setTextColor(theme::quarkGreen());
            }
            if (hintLabel_) {
                hintLabel_->setText(
                    snap.canHotReload
                        ? "点击下方「立即重启应用」将自动切换到新版本，也可手动关闭后重新打开。"
                        : "请点击下方「关闭应用」或按 HOME 键退出后，重新打开 ZhenFlow 即可进入新版本。");
            }
            if (primaryBtn_) {
                primaryBtn_->setText(snap.canHotReload ? "立即重启应用" : "关闭应用（随后重新打开）");
                primaryBtn_->setMarginRight(snap.canHotReload ? 14 : 0);
            }
            if (secondaryBtn_) {
                if (snap.canHotReload) {
                    secondaryBtn_->setText("关闭应用");
                    secondaryBtn_->setVisibility(brls::Visibility::VISIBLE);
                } else {
                    secondaryBtn_->setVisibility(brls::Visibility::GONE);
                }
            }
            if (btnRow_) btnRow_->setVisibility(brls::Visibility::VISIBLE);
            if (stateChanged && primaryBtn_) {
                brls::Application::giveFocus(primaryBtn_);
            }
            break;
        }

        case zf::OtaState::UpToDate: {
            if (card_) card_->setBorderColor(theme::quarkBorder());
            if (titleLabel_) {
                titleLabel_->setText("✓ 当前已是最新版本");
                titleLabel_->setTextColor(theme::quarkGreen());
            }
            if (detailLabel_) {
                detailLabel_->setText("ZhenFlow v" + snap.currentVersion + (modalPrompt_ ? " 无需更新" : " 已验证，正在进入应用..."));
                detailLabel_->setTextColor(theme::muted());
            }
            if (progressBar_) progressBar_->setProgress(1.0f, false, theme::quarkGreen());
            if (progressLeftLabel_) progressLeftLabel_->setText("已是最新");
            if (progressRightLabel_) {
                progressRightLabel_->setText("v" + snap.currentVersion);
                progressRightLabel_->setTextColor(theme::quarkGreen());
            }
            if (modalPrompt_) {
                if (hintLabel_) hintLabel_->setText("你正在使用最新的 ZhenFlow 版本。");
                if (primaryBtn_) {
                    primaryBtn_->setText("知道了");
                    primaryBtn_->setMarginRight(0);
                }
                if (secondaryBtn_) secondaryBtn_->setVisibility(brls::Visibility::GONE);
                if (btnRow_) btnRow_->setVisibility(brls::Visibility::VISIBLE);
                if (stateChanged && primaryBtn_) brls::Application::giveFocus(primaryBtn_);
            } else {
                if (btnRow_) btnRow_->setVisibility(brls::Visibility::GONE);
                brls::sync([this, life = lifetime()]() {
                    if (!life.expired()) proceedToApp();
                });
            }
            break;
        }

        case zf::OtaState::Error: {
            if (card_) card_->setBorderColor(nvgRGBA(251, 191, 36, 170));
            if (titleLabel_) {
                titleLabel_->setText("⚠ 检查或下载更新失败");
                titleLabel_->setTextColor(theme::warn());
            }
            if (detailLabel_) {
                detailLabel_->setText(snap.message.empty() ? "请检查网络连接后重试" : snap.message);
                detailLabel_->setTextColor(theme::text());
            }
            if (progressBar_) progressBar_->setProgress(0.0f, false, theme::warn());
            if (progressLeftLabel_) progressLeftLabel_->setText("更新未完成");
            if (progressRightLabel_) {
                progressRightLabel_->setText("可重试或跳过");
                progressRightLabel_->setTextColor(theme::warn());
            }
            if (hintLabel_) {
                hintLabel_->setText("请确认 Switch 网络畅通后点击「重试更新」，或先跳过以当前版本进入。");
            }
            if (primaryBtn_) {
                primaryBtn_->setText("重试更新");
                primaryBtn_->setMarginRight(14);
            }
            if (secondaryBtn_) {
                secondaryBtn_->setText("跳过，进入当前版本");
                secondaryBtn_->setVisibility(brls::Visibility::VISIBLE);
            }
            if (btnRow_) btnRow_->setVisibility(brls::Visibility::VISIBLE);
            if (stateChanged && primaryBtn_) {
                brls::Application::giveFocus(primaryBtn_);
            }
            break;
        }
    }
}

// ============================================================================
// ZfLoginActivity
// ============================================================================

namespace {

class ZfLoginBackdrop : public brls::Box {
public:
    ZfLoginBackdrop() : brls::Box(brls::Axis::COLUMN) {}

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        // Obsidian cinema base
        nvgBeginPath(vg);
        nvgRect(vg, x, y, width, height);
        nvgFillColor(vg, nvgRGB(8, 9, 13));
        nvgFill(vg);

        // Soft upper-left Indigo ambient glow
        NVGpaint indigoGlow = nvgRadialGradient(
            vg, x + width * 0.18f, y + height * 0.24f, 24.0f, width * 0.56f,
            nvgRGBA(110, 142, 251, 52), nvgRGBA(110, 142, 251, 0));
        nvgBeginPath(vg);
        nvgRect(vg, x, y, width, height);
        nvgFillPaint(vg, indigoGlow);
        nvgFill(vg);

        // Subtle lower-right Emerald cinema glow
        NVGpaint emeraldGlow = nvgRadialGradient(
            vg, x + width * 0.84f, y + height * 0.82f, 20.0f, width * 0.44f,
            nvgRGBA(52, 211, 153, 34), nvgRGBA(52, 211, 153, 0));
        nvgBeginPath(vg);
        nvgRect(vg, x, y, width, height);
        nvgFillPaint(vg, emeraldGlow);
        nvgFill(vg);

        // Delicate top & bottom letterbox hairlines
        nvgBeginPath(vg);
        nvgRect(vg, x + 56.0f, y + 66.0f, width - 112.0f, 1.0f);
        nvgFillColor(vg, nvgRGBA(255, 255, 255, 16));
        nvgFill(vg);

        nvgBeginPath(vg);
        nvgRect(vg, x + 56.0f, y + height - 58.0f, width - 112.0f, 1.0f);
        nvgFillColor(vg, nvgRGBA(255, 255, 255, 14));
        nvgFill(vg);

        brls::Box::draw(vg, x, y, width, height, style, ctx);
    }
};

class ZfLoginCardBox : public brls::Box {
public:
    ZfLoginCardBox() : brls::Box(brls::Axis::COLUMN) {}

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        // Soft drop shadow behind card
        NVGpaint shadow = nvgBoxGradient(
            vg, x, y + 10.0f, width, height, 22.0f, 36.0f,
            nvgRGBA(0, 0, 0, 145), nvgRGBA(0, 0, 0, 0));
        nvgBeginPath(vg);
        nvgRect(vg, x - 36.0f, y - 20.0f, width + 72.0f, height + 72.0f);
        nvgFillPaint(vg, shadow);
        nvgFill(vg);

        brls::Box::draw(vg, x, y, width, height, style, ctx);

        // Signature top Indigo -> Emerald luminous hairline bar
        NVGpaint bar = nvgLinearGradient(
            vg, x + 24.0f, y, x + width - 24.0f, y,
            nvgRGBA(110, 142, 251, 210), nvgRGBA(52, 211, 153, 190));
        nvgBeginPath(vg);
        nvgRoundedRect(vg, x + 28.0f, y + 1.5f, width - 56.0f, 2.5f, 1.5f);
        nvgFillPaint(vg, bar);
        nvgFill(vg);
    }
};

class ZfLoginInputField : public brls::Box {
public:
    ZfLoginInputField(const std::string& caption,
                      brls::Label*& outValueLabel,
                      brls::Label*& outBadgeLabel)
        : brls::Box(brls::Axis::ROW) {
        setFocusable(true);
        setHeight(66);
        setCornerRadius(14);
        setPadding(10, 18, 10, 18);
        setAlignItems(brls::AlignItems::CENTER);
        setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

        auto* leftCol = new brls::Box(brls::Axis::COLUMN);
        leftCol->setGrow(1.0f);
        leftCol->setShrink(1.0f);
        leftCol->setMarginRight(12);
        leftCol->setJustifyContent(brls::JustifyContent::CENTER);

        captionLabel_ = new brls::Label();
        captionLabel_->setText(caption);
        captionLabel_->setFontSize(12);
        captionLabel_->setTextColor(nvgRGB(148, 163, 184));
        captionLabel_->setMarginBottom(4);
        leftCol->addView(captionLabel_);

        outValueLabel = new brls::Label();
        outValueLabel->setFontSize(19);
        outValueLabel->setSingleLine(true);
        leftCol->addView(outValueLabel);
        addView(leftCol);

        badgePill_ = new brls::Box(brls::Axis::ROW);
        badgePill_->setPadding(5, 11, 5, 11);
        badgePill_->setCornerRadius(8);
        badgePill_->setAlignItems(brls::AlignItems::CENTER);

        outBadgeLabel = new brls::Label();
        outBadgeLabel->setFontSize(13);
        badgePill_->addView(outBadgeLabel);
        addView(badgePill_);

        applyVisualState();
    }

    void setFilled(bool filled) {
        filled_ = filled;
        applyVisualState();
    }

    void onFocusGained() override {
        brls::Box::onFocusGained();
        focused_ = true;
        applyVisualState();
    }

    void onFocusLost() override {
        brls::Box::onFocusLost();
        focused_ = false;
        applyVisualState();
    }

private:
    void applyVisualState() {
        if (focused_) {
            setBackgroundColor(nvgRGB(24, 32, 52));
            setBorderColor(theme::accent());
            setBorderThickness(2.0f);
            if (captionLabel_) captionLabel_->setTextColor(nvgRGB(154, 178, 255));
            if (badgePill_) badgePill_->setBackgroundColor(nvgRGBA(110, 142, 251, 52));
        } else if (filled_) {
            setBackgroundColor(nvgRGB(13, 18, 29));
            setBorderColor(nvgRGBA(52, 211, 153, 88));
            setBorderThickness(1.3f);
            if (captionLabel_) captionLabel_->setTextColor(nvgRGB(148, 163, 184));
            if (badgePill_) badgePill_->setBackgroundColor(nvgRGBA(52, 211, 153, 34));
        } else {
            setBackgroundColor(nvgRGB(10, 13, 21));
            setBorderColor(nvgRGBA(255, 255, 255, 32));
            setBorderThickness(1.2f);
            if (captionLabel_) captionLabel_->setTextColor(nvgRGB(148, 163, 184));
            if (badgePill_) badgePill_->setBackgroundColor(nvgRGBA(255, 255, 255, 16));
        }
    }

    brls::Label* captionLabel_ = nullptr;
    brls::Box* badgePill_ = nullptr;
    bool focused_ = false;
    bool filled_ = false;
};

brls::Box* makeLoginFeatureItem(const std::string& title, const std::string& desc, NVGcolor dotColor) {
    auto* row = new brls::Box(brls::Axis::ROW);
    row->setAlignItems(brls::AlignItems::FLEX_START);
    row->setMarginBottom(16);

    auto* dot = new brls::Rectangle(dotColor);
    dot->setWidth(9);
    dot->setHeight(9);
    dot->setCornerRadius(5);
    dot->setMarginTop(7);
    dot->setMarginRight(14);
    row->addView(dot);

    auto* textCol = new brls::Box(brls::Axis::COLUMN);
    textCol->setGrow(1.0f);
    textCol->setShrink(1.0f);

    auto* t = new brls::Label();
    t->setText(title);
    t->setFontSize(16);
    t->setTextColor(theme::text());
    t->setMarginBottom(2);
    textCol->addView(t);

    auto* d = new brls::Label();
    d->setText(desc);
    d->setFontSize(14);
    d->setTextColor(theme::muted());
    textCol->addView(d);

    row->addView(textCol);
    return row;
}

std::string buildPasswordMask(const std::string& raw) {
    size_t n = std::min<size_t>(raw.size(), 18);
    std::string out;
    out.reserve(n * 3);
    for (size_t i = 0; i < n; ++i) {
        out += "•";
    }
    if (raw.size() > 18) out += "…";
    return out;
}

}  // namespace

ZfLoginActivity::ZfLoginActivity() = default;

ZfLoginActivity::~ZfLoginActivity() {
    tvQrPollTimer_.stop();
}

brls::View* ZfLoginActivity::createContentView() {
    auto* root = new ZfLoginBackdrop();
    root->setPadding(24, 56, 20, 56);
    root->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

    // Top Minimal Header Bar
    auto* headerRow = new brls::Box(brls::Axis::ROW);
    headerRow->setHeight(34);
    headerRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    headerRow->setAlignItems(brls::AlignItems::CENTER);

    auto* headerLeft = new brls::Label();
    headerLeft->setText("ZHENFLOW  ·  NINTENDO SWITCH");
    headerLeft->setFontSize(13);
    headerLeft->setTextColor(nvgRGB(148, 163, 184));
    headerRow->addView(headerLeft);

    auto* headerRight = new brls::Label();
    headerRight->setText("高速直连通道");
    headerRight->setFontSize(13);
    headerRight->setTextColor(nvgRGB(148, 163, 184));
    headerRow->addView(headerRight);
    root->addView(headerRow);

    // Main Asymmetric Two-Column Showcase + Login Card
    auto* mainRow = new brls::Box(brls::Axis::ROW);
    mainRow->setGrow(1.0f);
    mainRow->setAlignItems(brls::AlignItems::CENTER);
    mainRow->setJustifyContent(brls::JustifyContent::CENTER);

    // Left Brand Showcase Column
    auto* brandCol = new brls::Box(brls::Axis::COLUMN);
    brandCol->setWidth(460);
    brandCol->setMarginRight(60);

    auto* brandHeader = new brls::Box(brls::Axis::ROW);
    brandHeader->setAlignItems(brls::AlignItems::CENTER);
    brandHeader->setMarginBottom(26);

    auto* iconFrame = new brls::Box(brls::Axis::ROW);
    iconFrame->setWidth(72);
    iconFrame->setHeight(72);
    iconFrame->setCornerRadius(18);
    iconFrame->setBackgroundColor(nvgRGB(18, 22, 34));
    iconFrame->setBorderColor(nvgRGBA(110, 142, 251, 110));
    iconFrame->setBorderThickness(1.5f);
    iconFrame->setMarginRight(18);
    iconFrame->setAlignItems(brls::AlignItems::CENTER);
    iconFrame->setJustifyContent(brls::JustifyContent::CENTER);

    auto* appIcon = new brls::Image();
    appIcon->setWidth(66);
    appIcon->setHeight(66);
    appIcon->setCornerRadius(15);
    appIcon->setScalingType(brls::ImageScalingType::FILL);
    appIcon->setImageFromRes("icon/icon.png");
    iconFrame->addView(appIcon);
    brandHeader->addView(iconFrame);

    auto* brandTitleCol = new brls::Box(brls::Axis::COLUMN);
    auto* wordmark = new brls::Label();
    wordmark->setText("ZhenFlow.");
    wordmark->setFontSize(38);
    wordmark->setTextColor(theme::text());
    brandTitleCol->addView(wordmark);

    auto* subTag = new brls::Label();
    subTag->setText("帧流 · 原生高清影院");
    subTag->setFontSize(15);
    subTag->setTextColor(theme::accent());
    brandTitleCol->addView(subTag);
    brandHeader->addView(brandTitleCol);
    brandCol->addView(brandHeader);

    auto* heroHeadline = new brls::Label();
    heroHeadline->setText("每一帧，\n在掌机与客厅间无缝流转");
    heroHeadline->setFontSize(26);
    heroHeadline->setLineHeight(1.38f);
    heroHeadline->setTextColor(theme::text());
    heroHeadline->setMarginBottom(28);
    brandCol->addView(heroHeadline);

    brandCol->addView(makeLoginFeatureItem(
        "夸克网盘高速直连 · 1080P HLS 优先",
        "本人网盘账号专属通道，异步双缓冲防卡顿",
        theme::quarkGreen()));
    brandCol->addView(makeLoginFeatureItem(
        "Deko3D 硬件解码 · 播放自动加速",
        "自动启用 1.785 GHz 合法加速并轻量化字幕渲染",
        theme::accent()));
    brandCol->addView(makeLoginFeatureItem(
        "全端统一账号 · 无需额外审批",
        "登录后即刻同步个人片单、观看历史与续播进度",
        nvgRGB(244, 114, 182)));

    mainRow->addView(brandCol);

    // Right Glass Login Card (OLED Cinema style: Phone QR / 6-digit code primary, Password fallback)
    auto* loginCard = new ZfLoginCardBox();
    loginCard->setWidth(540);
    loginCard->setPadding(30, 36, 26, 36);
    loginCard->setCornerRadius(22);
    loginCard->setBackgroundColor(nvgRGB(16, 16, 22));
    loginCard->setBorderColor(nvgRGBA(255, 255, 255, 42));
    loginCard->setBorderThickness(1.2f);

    // ── Pane A: Phone QR / 6-Digit Pairing Code (Primary Default) ──
    qrPane_ = new ZfSpatialBox(brls::Axis::COLUMN);
    qrPane_->setAlignItems(brls::AlignItems::CENTER);

    auto* qrTitle = new brls::Label();
    qrTitle->setText("手机扫码登录");
    qrTitle->setFontSize(26);
    qrTitle->setTextColor(theme::text());
    qrTitle->setMarginBottom(6);
    qrPane_->addView(qrTitle);

    auto* qrSub = new brls::Label();
    qrSub->setText("使用手机扫码，或在已登录网页输入下方 6 位配对码");
    qrSub->setFontSize(14);
    qrSub->setTextColor(theme::muted());
    qrSub->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    qrSub->setMarginBottom(18);
    qrPane_->addView(qrSub);

    tvQrView_ = new ZfQrView();
    tvQrView_->setWidth(196);
    tvQrView_->setHeight(196);
    tvQrView_->setMarginBottom(14);
    qrPane_->addView(tvQrView_);

    auto* codePill = new brls::Box(brls::Axis::COLUMN);
    codePill->setWidthPercentage(100.0f);
    codePill->setPadding(10, 18, 10, 18);
    codePill->setCornerRadius(14);
    codePill->setBackgroundColor(nvgRGB(10, 10, 14));
    codePill->setBorderColor(nvgRGBA(255, 255, 255, 26));
    codePill->setBorderThickness(1.0f);
    codePill->setAlignItems(brls::AlignItems::CENTER);
    codePill->setMarginBottom(10);

    qrCodeLabel_ = new brls::Label();
    qrCodeLabel_->setText("• • • • • •");
    qrCodeLabel_->setFontSize(28);
    qrCodeLabel_->setTextColor(theme::warn());
    qrCodeLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    codePill->addView(qrCodeLabel_);

    qrUrlLabel_ = new brls::Label();
    qrUrlLabel_->setText("<your-zhenflow-host>/tv-auth");
    qrUrlLabel_->setFontSize(13);
    qrUrlLabel_->setTextColor(theme::muted());
    qrUrlLabel_->setMarginTop(4);
    qrUrlLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    codePill->addView(qrUrlLabel_);
    qrPane_->addView(codePill);

    qrStatusLabel_ = new brls::Label();
    qrStatusLabel_->setText("正在生成安全配对二维码...");
    qrStatusLabel_->setFontSize(14);
    qrStatusLabel_->setTextColor(theme::textSecondary());
    qrStatusLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    qrStatusLabel_->setMarginBottom(18);
    qrPane_->addView(qrStatusLabel_);

    auto* qrBtnRow = new ZfSpatialBox(brls::Axis::ROW);
    qrBtnRow->setWidthPercentage(100.0f);
    qrBtnRow->setJustifyContent(brls::JustifyContent::CENTER);

    qrRefreshBtn_ = new ZfPillButton("刷新二维码", ZfPillButton::Style::Primary, 44.0f);
    qrRefreshBtn_->setGrow(1.0f);
    qrRefreshBtn_->setMarginRight(12);
    qrBtnRow->addView(qrRefreshBtn_);

    switchToPassBtn_ = new ZfPillButton("账号密码登录", ZfPillButton::Style::Glass, 44.0f);
    switchToPassBtn_->setGrow(1.0f);
    qrBtnRow->addView(switchToPassBtn_);
    qrPane_->addView(qrBtnRow);

    loginCard->addView(qrPane_);

    // ── Pane B: Controller Username & Password (Secondary Fallback) ──
    passPane_ = new ZfSpatialBox(brls::Axis::COLUMN);
    passPane_->setVisibility(brls::Visibility::GONE);

    auto* cardTitle = new brls::Label();
    cardTitle->setText("账号密码登录");
    cardTitle->setFontSize(26);
    cardTitle->setTextColor(theme::text());
    cardTitle->setMarginBottom(6);
    passPane_->addView(cardTitle);

    auto* cardSub = new brls::Label();
    cardSub->setText("分别点选下方输入框填写用户名与密码");
    cardSub->setFontSize(14);
    cardSub->setTextColor(theme::muted());
    cardSub->setMarginBottom(20);
    passPane_->addView(cardSub);

    // Row 1: Username input field
    auto* userField = new ZfLoginInputField("用户名", usernameValueLabel_, usernameBadgeLabel_);
    userField->setMarginBottom(14);
    usernameField_ = userField;
    passPane_->addView(userField);

    // Row 2: Password input field
    auto* passField = new ZfLoginInputField("密码", passwordValueLabel_, passwordBadgeLabel_);
    passField->setMarginBottom(20);
    passwordField_ = passField;
    passPane_->addView(passField);

    // Primary Login Button
    loginBtn_ = new ZfPillButton("立即登录", ZfPillButton::Style::Primary, 50.0f);
    loginBtn_->setMarginBottom(12);
    passPane_->addView(loginBtn_);

    // Secondary Utility Row (Show/Hide Password + Back to QR)
    auto* utilRow = new ZfSpatialBox(brls::Axis::ROW);
    utilRow->setJustifyContent(brls::JustifyContent::CENTER);
    utilRow->setMarginBottom(14);

    togglePassBtn_ = new ZfPillButton("显示密码", ZfPillButton::Style::Glass, 42.0f);
    togglePassBtn_->setGrow(1.0f);
    togglePassBtn_->setMarginRight(10);
    utilRow->addView(togglePassBtn_);

    switchToQrBtn_ = new ZfPillButton("返回扫码登录", ZfPillButton::Style::Glass, 42.0f);
    switchToQrBtn_->setGrow(1.0f);
    utilRow->addView(switchToQrBtn_);
    passPane_->addView(utilRow);

    // Status Feedback Label
    statusLabel_ = new brls::Label();
    statusLabel_->setText("按 A 键编辑当前选中项，完成后点击「立即登录」");
    statusLabel_->setFontSize(14);
    statusLabel_->setTextColor(theme::muted());
    statusLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    passPane_->addView(statusLabel_);

    loginCard->addView(passPane_);
    mainRow->addView(loginCard);
    root->addView(mainRow);

    // Footer
    auto* footerRow = new brls::Box(brls::Axis::ROW);
    footerRow->setHeight(28);
    footerRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    footerRow->setAlignItems(brls::AlignItems::CENTER);

    auto* footerHint = new brls::Label();
    footerHint->setText("推荐手机扫码秒登  ·  A 键确认  ·  也可切换账号密码登录");
    footerHint->setFontSize(13);
    footerHint->setTextColor(nvgRGB(113, 128, 150));
    footerRow->addView(footerHint);

    auto* footerVer = new brls::Label();
    footerVer->setText("ZhenFlow " ZF_APP_VERSION);
    footerVer->setFontSize(13);
    footerVer->setTextColor(nvgRGB(113, 128, 150));
    footerRow->addView(footerVer);
    root->addView(footerRow);

    refreshInputDisplays();
    return root;
}

void ZfLoginActivity::setAuthMode(bool qrMode) {
    qrMode_ = qrMode;
    if (qrPane_) qrPane_->setVisibility(qrMode_ ? brls::Visibility::VISIBLE : brls::Visibility::GONE);
    if (passPane_) passPane_->setVisibility(qrMode_ ? brls::Visibility::GONE : brls::Visibility::VISIBLE);
    if (qrMode_) {
        if (qrRefreshBtn_) brls::Application::giveFocus(qrRefreshBtn_);
        if (tvQrSessionId_.empty()) {
            startTvQr();
        } else {
            tvQrPollTimer_.start();
        }
    } else {
        tvQrPollTimer_.stop();
        if (usernameField_) brls::Application::giveFocus(usernameField_);
    }
}

void ZfLoginActivity::startTvQr() {
    if (completed_) return;
    tvQrPollTimer_.stop();
    tvQrPollBusy_ = false;
    tvQrSessionId_.clear();
    if (qrStatusLabel_) {
        qrStatusLabel_->setText("正在生成安全配对二维码...");
        qrStatusLabel_->setTextColor(theme::textSecondary());
    }
    if (qrCodeLabel_) qrCodeLabel_->setText("• • • • • •");

    brls::async([this, life = lifetime()]() {
        auto res = ZhenFlowApi::instance().startTvQrLogin();
        brls::sync([this, life, res]() {
            if (life.expired() || completed_) return;
            if (!res.ok) {
                if (qrStatusLabel_) {
                    qrStatusLabel_->setText("二维码获取失败: " + res.error + "（可切换账号密码登录）");
                    qrStatusLabel_->setTextColor(theme::warn());
                }
                return;
            }
            tvQrSessionId_ = res.data.session_id;
            if (tvQrView_) {
                tvQrView_->setQrContent(res.data.verify_url);
            }
            if (qrCodeLabel_) {
                std::string spaced;
                for (size_t i = 0; i < res.data.short_code.size(); ++i) {
                    if (i > 0) spaced += " ";
                    spaced.push_back(res.data.short_code[i]);
                }
                qrCodeLabel_->setText(spaced.empty() ? res.data.short_code : spaced);
            }
            if (qrUrlLabel_ && !res.data.verify_url.empty()) {
                std::string displayUrl = res.data.verify_url;
                size_t qPos = displayUrl.find('?');
                if (qPos != std::string::npos) displayUrl = displayUrl.substr(0, qPos);
                if (displayUrl.rfind("https://", 0) == 0) displayUrl = displayUrl.substr(8);
                else if (displayUrl.rfind("http://", 0) == 0) displayUrl = displayUrl.substr(7);
                qrUrlLabel_->setText("或手机访问 " + displayUrl);
            }
            if (qrStatusLabel_) {
                qrStatusLabel_->setText("等待手机扫码确认授权...");
                qrStatusLabel_->setTextColor(theme::quarkGreen());
            }
            if (qrMode_) {
                tvQrPollTimer_.setPeriod(2000);
                tvQrPollTimer_.setCallback([this]() { pollTvQr(); });
                tvQrPollTimer_.start();
            }
        });
    });
}

void ZfLoginActivity::pollTvQr() {
    if (!qrMode_ || tvQrSessionId_.empty() || tvQrPollBusy_ || completed_) return;
    tvQrPollBusy_ = true;
    std::string sid = tvQrSessionId_;
    brls::async([this, life = lifetime(), sid]() {
        auto res = ZhenFlowApi::instance().pollTvQrLogin(sid);
        brls::sync([this, life, sid, res]() {
            if (life.expired()) return;
            tvQrPollBusy_ = false;
            if (completed_ || sid != tvQrSessionId_) return;
            if (!res.ok) return;
            if (res.data.status == "approved" && res.data.has_auth) {
                tvQrPollTimer_.stop();
                if (qrStatusLabel_) {
                    qrStatusLabel_->setText("✓ 授权成功，正在进入影院...");
                    qrStatusLabel_->setTextColor(theme::quarkGreen());
                }
                onLoginSuccess();
            } else if (res.data.status == "expired") {
                tvQrPollTimer_.stop();
                tvQrSessionId_.clear();
                if (qrStatusLabel_) {
                    qrStatusLabel_->setText("二维码已过期，请点击「刷新二维码」");
                    qrStatusLabel_->setTextColor(theme::warn());
                }
            }
        });
    });
}

void ZfLoginActivity::onContentAvailable() {
    if (qrRefreshBtn_) {
        qrRefreshBtn_->registerClickAction([this](brls::View*) {
            startTvQr();
            return true;
        });
    }
    if (switchToPassBtn_) {
        switchToPassBtn_->registerClickAction([this](brls::View*) {
            setAuthMode(false);
            return true;
        });
    }
    if (switchToQrBtn_) {
        switchToQrBtn_->registerClickAction([this](brls::View*) {
            setAuthMode(true);
            return true;
        });
    }
    if (usernameField_) {
        usernameField_->registerClickAction([this](brls::View*) {
            openUsernameInput();
            return true;
        });
    }
    if (passwordField_) {
        passwordField_->registerClickAction([this](brls::View*) {
            openPasswordInput();
            return true;
        });
    }
    if (loginBtn_) {
        loginBtn_->registerClickAction([this](brls::View*) {
            submitLogin();
            return true;
        });
    }
    if (togglePassBtn_) {
        togglePassBtn_->registerClickAction([this](brls::View*) {
            togglePasswordVisibility();
            return true;
        });
    }

    setAuthMode(true);
}

void ZfLoginActivity::willDisappear(bool resetState) {
    tvQrPollTimer_.stop();
    ZfActivity::willDisappear(resetState);
}

void ZfLoginActivity::refreshInputDisplays() {
    if (auto* uf = dynamic_cast<ZfLoginInputField*>(usernameField_)) {
        uf->setFilled(!username_.empty());
    }
    if (usernameValueLabel_) {
        if (username_.empty()) {
            usernameValueLabel_->setText("点击输入用户名");
            usernameValueLabel_->setTextColor(nvgRGB(100, 116, 139));
        } else {
            usernameValueLabel_->setText(username_);
            usernameValueLabel_->setTextColor(theme::text());
        }
    }
    if (usernameBadgeLabel_) {
        if (username_.empty()) {
            usernameBadgeLabel_->setText("A 输入");
            usernameBadgeLabel_->setTextColor(nvgRGB(165, 180, 252));
        } else {
            usernameBadgeLabel_->setText("已填写");
            usernameBadgeLabel_->setTextColor(theme::quarkGreen());
        }
    }

    if (auto* pf = dynamic_cast<ZfLoginInputField*>(passwordField_)) {
        pf->setFilled(!password_.empty());
    }
    if (passwordValueLabel_) {
        if (password_.empty()) {
            passwordValueLabel_->setText("点击输入密码");
            passwordValueLabel_->setTextColor(nvgRGB(100, 116, 139));
        } else {
            passwordValueLabel_->setText(showPassword_ ? password_ : buildPasswordMask(password_));
            passwordValueLabel_->setTextColor(theme::text());
        }
    }
    if (passwordBadgeLabel_) {
        if (password_.empty()) {
            passwordBadgeLabel_->setText("A 输入");
            passwordBadgeLabel_->setTextColor(nvgRGB(165, 180, 252));
        } else {
            passwordBadgeLabel_->setText(std::to_string(password_.size()) + " 位");
            passwordBadgeLabel_->setTextColor(theme::quarkGreen());
        }
    }

    if (togglePassBtn_) {
        togglePassBtn_->setText(showPassword_ ? "隐藏密码" : "显示密码");
    }
}

void ZfLoginActivity::openUsernameInput() {
    if (submitting_) return;
    brls::Application::getImeManager()->openForText(
        [this](std::string text) {
            // Trim surrounding whitespace on username
            size_t start = text.find_first_not_of(" \t\r\n");
            size_t end = text.find_last_not_of(" \t\r\n");
            username_ = (start == std::string::npos) ? "" : text.substr(start, end - start + 1);
            refreshInputDisplays();
            if (!username_.empty()) {
                if (statusLabel_) {
                    statusLabel_->setText(password_.empty()
                                              ? "用户名已填写，请接着点选「密码」输入框"
                                              : "账号与密码已就绪，点击「立即登录」即可进入");
                    statusLabel_->setTextColor(theme::muted());
                }
                if (password_.empty() && passwordField_) {
                    brls::Application::giveFocus(passwordField_);
                } else if (!password_.empty() && loginBtn_) {
                    brls::Application::giveFocus(loginBtn_);
                }
            }
        },
        "输入用户名", "请输入 ZhenFlow 账号用户名", 32, username_);
}

void ZfLoginActivity::openPasswordInput() {
    if (submitting_) return;
    brls::Application::getImeManager()->openForText(
        [this](std::string text) {
            password_ = std::move(text);
            refreshInputDisplays();
            if (!password_.empty()) {
                if (statusLabel_) {
                    statusLabel_->setText(username_.empty()
                                              ? "密码已填写，请补填「用户名」"
                                              : "账号与密码已就绪，点击「立即登录」即可进入");
                    statusLabel_->setTextColor(theme::muted());
                }
                if (!username_.empty() && loginBtn_) {
                    brls::Application::giveFocus(loginBtn_);
                } else if (username_.empty() && usernameField_) {
                    brls::Application::giveFocus(usernameField_);
                }
            }
        },
        "输入密码",
        username_.empty() ? "请输入账号密码" : ("请输入账号 " + username_ + " 的密码"),
        64, password_);
}

void ZfLoginActivity::togglePasswordVisibility() {
    showPassword_ = !showPassword_;
    refreshInputDisplays();
}

void ZfLoginActivity::submitLogin() {
    if (submitting_ || completed_) return;
    if (username_.empty()) {
        if (statusLabel_) {
            statusLabel_->setText("请先点选「用户名」输入框填写账号");
            statusLabel_->setTextColor(theme::warn());
        }
        if (usernameField_) brls::Application::giveFocus(usernameField_);
        return;
    }
    if (password_.empty()) {
        if (statusLabel_) {
            statusLabel_->setText("请先点选「密码」输入框填写密码");
            statusLabel_->setTextColor(theme::warn());
        }
        if (passwordField_) brls::Application::giveFocus(passwordField_);
        return;
    }
    performPasswordLogin(username_, password_);
}

void ZfLoginActivity::performPasswordLogin(const std::string& user, const std::string& pass) {
    submitting_ = true;
    if (loginBtn_) loginBtn_->setText("正在登录...");
    if (statusLabel_) {
        statusLabel_->setText("正在验证账号并连接服务器...");
        statusLabel_->setTextColor(theme::accent());
    }
    brls::async([this, life = lifetime(), user, pass]() {
        auto res = ZhenFlowApi::instance().login(user, pass);
        brls::sync([this, life, res]() {
            if (life.expired()) return;
            submitting_ = false;
            if (loginBtn_) loginBtn_->setText("立即登录");
            if (completed_) return;
            if (!res.ok) {
                brls::Application::notify("登录失败: " + res.error);
                if (statusLabel_) {
                    statusLabel_->setText("登录失败: " + res.error);
                    statusLabel_->setTextColor(nvgRGB(251, 113, 133));
                }
                return;
            }
            onLoginSuccess();
        });
    });
}

void ZfLoginActivity::onLoginSuccess() {
    if (completed_) return;
    completed_ = true;
    if (statusLabel_) {
        statusLabel_->setText("登录成功，正在进入影院...");
        statusLabel_->setTextColor(theme::quarkGreen());
    }
    brls::Application::notify("欢迎回来，" + ZhenFlowApi::instance().getCurrentUser().display_name);
    brls::Application::pushActivity(new ZfMainActivity(0));
}

// ============================================================================
// ZfQuarkBindActivity
// ============================================================================

ZfQuarkBindActivity::ZfQuarkBindActivity(std::function<void(bool)> onFinished,
                                         std::string initialProvider)
    : onFinished_(std::move(onFinished)),
      providerType_(initialProvider == "quark_web" ? "quark_web" : "quark_tv") {}

ZfQuarkBindActivity::~ZfQuarkBindActivity() {
    pollTimer_.stop();
}

brls::View* ZfQuarkBindActivity::createContentView() {
    auto* backdrop = new brls::Box(brls::Axis::COLUMN);
    backdrop->setJustifyContent(brls::JustifyContent::CENTER);
    backdrop->setAlignItems(brls::AlignItems::CENTER);
    backdrop->setBackgroundColor(nvgRGBA(4, 5, 8, 210));

    auto* card = new brls::Box(brls::Axis::COLUMN);
    card->setWidth(620);
    card->setPadding(28);
    card->setCornerRadius(18);
    card->setBackgroundColor(theme::card());
    card->setBorderColor(theme::quarkBorder());
    card->setBorderThickness(2.0f);
    card->setAlignItems(brls::AlignItems::CENTER);

    titleLabel_ = new brls::Label();
    titleLabel_->setText("⚡ 绑定 QuarkTV 直连通道");
    titleLabel_->setFontSize(24);
    titleLabel_->setTextColor(theme::quarkGreen());
    titleLabel_->setMarginBottom(10);
    card->addView(titleLabel_);

    qrView_ = new ZfQrView();
    qrView_->setWidth(240);
    qrView_->setHeight(240);
    qrView_->setMarginBottom(12);
    card->addView(qrView_);

    statusLabel_ = new brls::Label();
    statusLabel_->setText("正在生成夸克扫码会话...");
    statusLabel_->setFontSize(17);
    statusLabel_->setTextColor(theme::text());
    statusLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    statusLabel_->setMarginBottom(6);
    card->addView(statusLabel_);

    hintLabel_ = new brls::Label();
    hintLabel_->setText("QuarkTV 零中转 CDN 直连（搭配 Web 转存通道可自动秒存公开分享）");
    hintLabel_->setFontSize(14);
    hintLabel_->setTextColor(theme::muted());
    hintLabel_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
    hintLabel_->setMarginBottom(18);
    card->addView(hintLabel_);

    auto* btnRow = new ZfSpatialBox(brls::Axis::ROW);
    btnRow->setJustifyContent(brls::JustifyContent::CENTER);

    channelBtn_ = new ZfPillButton("切到 Web 转存通道", ZfPillButton::Style::Glass, 42.0f);
    channelBtn_->setMarginRight(10);
    btnRow->addView(channelBtn_);

    demoBtn_ = new ZfPillButton("模拟扫码 (Dev)", ZfPillButton::Style::Primary, 42.0f);
    demoBtn_->setMarginRight(10);
    demoBtn_->setVisibility(brls::Visibility::GONE);
    btnRow->addView(demoBtn_);

    refreshBtn_ = new ZfPillButton("刷新二维码", ZfPillButton::Style::Primary, 42.0f);
    refreshBtn_->setMarginRight(10);
    btnRow->addView(refreshBtn_);

    closeBtn_ = new ZfPillButton("关闭", ZfPillButton::Style::Glass, 42.0f);
    btnRow->addView(closeBtn_);

    card->addView(btnRow);
    backdrop->addView(card);
    updateChannelUi();
    return backdrop;
}

void ZfQuarkBindActivity::updateChannelUi() {
    bool isTv = (providerType_ == "quark_tv");
    if (titleLabel_) {
        titleLabel_->setText(isTv ? "⚡ 绑定 QuarkTV 直连通道（推荐）" : "绑定夸克 Web 转存通道");
    }
    if (hintLabel_) {
        hintLabel_->setText(isTv
                                ? "免 Cookie 零中转直连夸克 CDN，自动静默续期"
                                : "用于自动转存公开分享到 /ZhenFlow_Cache 并协同 TV 直连");
    }
    if (channelBtn_) {
        channelBtn_->setText(isTv ? "切到 Web 转存通道" : "切到 QuarkTV 直连");
    }
}

void ZfQuarkBindActivity::onContentAvailable() {
    getContentView()->registerAction("关闭", brls::BUTTON_B, [this](brls::View*) {
        pollTimer_.stop();
        auto cb = onFinished_;
        bool ok = bound_;
        brls::Application::popActivity(brls::TransitionAnimation::FADE, [cb, ok]() {
            if (cb) cb(ok);
        });
        return true;
    }, false, false, brls::SOUND_BACK);

    if (channelBtn_) {
        channelBtn_->registerClickAction([this](brls::View*) {
            providerType_ = (providerType_ == "quark_tv") ? "quark_web" : "quark_tv";
            sessionId_.clear();
            updateChannelUi();
            startQr();
            return true;
        });
    }
    if (demoBtn_) {
        demoBtn_->registerClickAction([this](brls::View*) {
            confirmDemo();
            return true;
        });
    }
    if (refreshBtn_) {
        refreshBtn_->registerClickAction([this](brls::View*) {
            startQr();
            return true;
        });
        brls::Application::giveFocus(refreshBtn_);
    }
    if (closeBtn_) {
        closeBtn_->registerClickAction([this](brls::View*) {
            pollTimer_.stop();
            auto cb = onFinished_;
            bool ok = bound_;
            brls::Application::popActivity(brls::TransitionAnimation::FADE, [cb, ok]() {
                if (cb) cb(ok);
            });
            return true;
        });
    }

    startQr();

    pollTimer_.setPeriod(2500);
    pollTimer_.setCallback([this]() { pollQr(); });
    pollTimer_.start();
}

void ZfQuarkBindActivity::willDisappear(bool resetState) {
    brls::Activity::willDisappear(resetState);
    pollTimer_.stop();
}

void ZfQuarkBindActivity::startQr() {
    std::string targetProvider = providerType_;
    if (statusLabel_) {
        statusLabel_->setText(targetProvider == "quark_tv"
                                  ? "正在请求 QuarkTV 授权二维码..."
                                  : "正在请求夸克 Web 转存二维码...");
    }
    brls::async([this, life = lifetime(), targetProvider]() {
        auto res = ZhenFlowApi::instance().startQuarkQr(targetProvider);
        brls::sync([this, life, res, targetProvider]() {
            if (life.expired()) return;
            if (bound_ || providerType_ != targetProvider) return;
            if (!res.ok) {
                if (statusLabel_) statusLabel_->setText("请求失败: " + res.error);
                return;
            }
            sessionId_ = res.data.session_id;
            if (qrView_) qrView_->setQrContent(res.data.qr_url);
            bool isDemoFallback = (res.data.mode == "demo_fallback");
            if (demoBtn_) {
                demoBtn_->setVisibility(isDemoFallback ? brls::Visibility::VISIBLE : brls::Visibility::GONE);
            }
            if (statusLabel_) {
                statusLabel_->setText(isDemoFallback
                                          ? "等待扫码（离线回退模式）"
                                          : (targetProvider == "quark_tv"
                                                 ? "请用手机夸克 App 扫码授权 QuarkTV 直连"
                                                 : "请用手机夸克 App 扫码绑定 Web 转存通道"));
            }
        });
    });
}

void ZfQuarkBindActivity::pollQr() {
    if (bound_ || pollBusy_ || sessionId_.empty()) return;
    pollBusy_ = true;
    std::string sid = sessionId_;
    brls::async([this, life = lifetime(), sid]() {
        auto res = ZhenFlowApi::instance().pollQuarkQr(sid);
        brls::sync([this, life, res]() {
            if (life.expired()) return;
            pollBusy_ = false;
            if (bound_ || !res.ok) return;
            if (res.data.status == "scanned") {
                if (statusLabel_) statusLabel_->setText("已扫码，请在手机端确认授权...");
            } else if (res.data.status == "confirmed") {
                bound_ = true;
                pollTimer_.stop();
                brls::Application::notify("夸克网盘绑定成功！");
                auto cb = onFinished_;
                brls::Application::popActivity(brls::TransitionAnimation::FADE, [cb]() {
                    if (cb) cb(true);
                });
            } else if (res.data.status == "expired") {
                if (statusLabel_) statusLabel_->setText("二维码已过期，请点击刷新");
                sessionId_.clear();
            }
        });
    });
}

void ZfQuarkBindActivity::confirmDemo() {
    if (sessionId_.empty()) {
        brls::Application::notify("会话未就绪，请先刷新二维码");
        return;
    }
    if (statusLabel_) statusLabel_->setText("正在执行沙盒绑定...");
    std::string sid = sessionId_;
    brls::async([this, life = lifetime(), sid]() {
        auto res = ZhenFlowApi::instance().confirmQuarkDemo(sid);
        brls::sync([this, life, res]() {
            if (life.expired()) return;
            if (!res.ok) {
                brls::Application::notify("绑定失败: " + res.error);
                if (statusLabel_) statusLabel_->setText("绑定失败: " + res.error);
                return;
            }
            bound_ = true;
            pollTimer_.stop();
            brls::Application::notify("夸克网盘（沙盒演示模式）绑定成功！");
            auto cb = onFinished_;
            brls::Application::popActivity(brls::TransitionAnimation::FADE, [cb]() {
                if (cb) cb(true);
            });
        });
    });
}

// ============================================================================
// ZfMediaDetailActivity
// ============================================================================

namespace {

// Root shell for ZfMediaDetailActivity: keeps sourceDrawerBackdrop_ painted on top while
// preventing focus from leaking into the hidden drawer when closed, and trapping focus inside when open.
class ZfDetailShellRoot : public brls::Box {
public:
    ZfDetailShellRoot(std::function<bool()> isDrawerOpen,
                      std::function<brls::View*()> getContentFocus,
                      std::function<brls::View*()> getDrawerFocus)
        : brls::Box(brls::Axis::COLUMN),
          isDrawerOpen_(std::move(isDrawerOpen)),
          getContentFocus_(std::move(getContentFocus)),
          getDrawerFocus_(std::move(getDrawerFocus)) {}

    void requestSoftEmerge() { cursor_.requestSoftEmerge(); }

    brls::View* getDefaultFocus() override {
        if (isDrawerOpen_ && isDrawerOpen_()) {
            return getDrawerFocus_ ? getDrawerFocus_() : nullptr;
        }
        return getContentFocus_ ? getContentFocus_() : nullptr;
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* /*currentView*/) override {
        // Neither main scroll content nor modal drawer should cross into each other via D-pad edges.
        cursor_.triggerBump(direction);
        return nullptr;
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        brls::Box::draw(vg, x, y, width, height, style, ctx);
        cursor_.drawOverlay(vg, this);
    }

private:
    std::function<bool()> isDrawerOpen_;
    std::function<brls::View*()> getContentFocus_;
    std::function<brls::View*()> getDrawerFocus_;
    ZfGlidingCursorRenderer cursor_{};
};

// Root shell for ZfMainActivity: keeps floating topNavBar_ painted ABOVE tabContentHost_
// (correct Z-order over full-bleed Hero backdrops) while routing UP/DOWN logically,
// animating directional page slide-fade, and drawing the unified Magic Morph cursor ring.
class ZfMainShellRoot : public brls::Box {
public:
    ZfMainShellRoot(brls::View** tabHostPtr,
                    brls::View** topNavPtr,
                    ZfFocusSink** transitionSinkPtr,
                    std::function<brls::View*()> getActiveNavFocus,
                    std::function<brls::View*()> getTabContentFocus)
        : brls::Box(brls::Axis::COLUMN),
          tabHostPtr_(tabHostPtr),
          topNavPtr_(topNavPtr),
          transitionSinkPtr_(transitionSinkPtr),
          getActiveNavFocus_(std::move(getActiveNavFocus)),
          getTabContentFocus_(std::move(getTabContentFocus)) {}

    void requestSoftEmerge() { cursor_.requestSoftEmerge(); }

    void startPageTransition(int dir) { pageTransition_.start(dir); }

    brls::View* getDefaultFocus() override {
        if (getTabContentFocus_) {
            if (auto* v = getTabContentFocus_()) return v;
        }
        return getActiveNavFocus_ ? getActiveNavFocus_() : nullptr;
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* currentView) override {
        brls::View* tabHost = tabHostPtr_ ? *tabHostPtr_ : nullptr;
        brls::View* topNav = topNavPtr_ ? *topNavPtr_ : nullptr;
        brls::View* sink = transitionSinkPtr_ ? static_cast<brls::View*>(*transitionSinkPtr_) : nullptr;

        if (currentView == tabHost || currentView == sink) {
            if (direction == brls::FocusDirection::UP) {
                return getActiveNavFocus_ ? getActiveNavFocus_() : nullptr;
            }
            if (currentView == sink && direction == brls::FocusDirection::DOWN) {
                return getTabContentFocus_ ? getTabContentFocus_() : nullptr;
            }
            cursor_.triggerBump(direction);
            return nullptr;
        }
        if (currentView == topNav) {
            if (direction == brls::FocusDirection::DOWN) {
                return getTabContentFocus_ ? getTabContentFocus_() : nullptr;
            }
            cursor_.triggerBump(direction);
            return nullptr;
        }
        cursor_.triggerBump(direction);
        return nullptr;
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        auto now = std::chrono::steady_clock::now();
        float dt = 0.016f;
        if (hasLastFrame_) {
            dt = std::chrono::duration<float>(now - lastFrame_).count();
        }
        lastFrame_ = now;
        hasLastFrame_ = true;

        if (tabHostPtr_ && *tabHostPtr_) {
            if (pageTransition_.active) {
                pageTransition_.update(dt);
                (*tabHostPtr_)->setTranslationX(pageTransition_.offsetX);
                (*tabHostPtr_)->setAlpha(pageTransition_.alpha);
            } else {
                (*tabHostPtr_)->setTranslationX(0.0f);
                (*tabHostPtr_)->setAlpha(1.0f);
            }
        }

        brls::Box::draw(vg, x, y, width, height, style, ctx);
        cursor_.drawOverlay(vg, this);
    }

private:
    brls::View** tabHostPtr_ = nullptr;
    brls::View** topNavPtr_ = nullptr;
    ZfFocusSink** transitionSinkPtr_ = nullptr;
    std::function<brls::View*()> getActiveNavFocus_;
    std::function<brls::View*()> getTabContentFocus_;
    cursor::PageTransitionState pageTransition_{};
    ZfGlidingCursorRenderer cursor_{};
    bool hasLastFrame_ = false;
    std::chrono::steady_clock::time_point lastFrame_{};
};

}  // namespace

ZfMediaDetailActivity::ZfMediaDetailActivity(const std::string& mediaId, MediaCard previewCard)
    : mediaId_(mediaId), previewCard_(std::move(previewCard)) {}

void ZfMediaDetailActivity::renderPreviewHero() {
    if (!body_ || previewCard_.title.empty()) return;
    body_->clearViews();
    loadingLabel_ = nullptr;

    if (backdropImg_) {
        backdropImg_->loadUrl(previewCard_.backdrop_url, previewCard_.poster_url);
    }

    auto* heroRow = new brls::Box(brls::Axis::ROW);
    heroRow->setAlignItems(brls::AlignItems::FLEX_END);
    heroRow->setMarginTop(8);
    heroRow->setMarginBottom(28);

    auto* poster = new ZfImage();
    poster->setWidth(174);
    poster->setHeight(248);
    poster->setCornerRadius(14.0f);
    poster->setMarginRight(32);
    poster->setScalingType(brls::ImageScalingType::FILL);
    poster->loadUrl(previewCard_.poster_url, previewCard_.backdrop_url);
    heroRow->addView(poster);

    auto* infoCol = new brls::Box(brls::Axis::COLUMN);
    infoCol->setGrow(1.0f);
    infoCol->setShrink(1.0f);

    auto* titleLbl = new brls::Label();
    titleLbl->setText(previewCard_.title);
    titleLbl->setFontSize(34);
    titleLbl->setTextColor(nvgRGB(255, 255, 255));
    titleLbl->setSingleLine(true);
    titleLbl->setMarginBottom(8);
    infoCol->addView(titleLbl);

    std::string meta;
    auto addPart = [&meta](const std::string& p) {
        if (p.empty()) return;
        if (!meta.empty()) meta += "  ·  ";
        meta += p;
    };
    if (previewCard_.release_year > 0) addPart(std::to_string(previewCard_.release_year));
    double rating = previewCard_.bestRating();
    if (rating > 0.0) {
        char rb[24];
        std::snprintf(rb, sizeof(rb), "豆瓣 %.1f", rating);
        addPart(rb);
    }
    if (!previewCard_.genres.empty()) addPart(joinStrings(previewCard_.genres, " / ", 2));
    if (previewCard_.quark_source_count > 0) addPart("极速直连");

    auto* metaLbl = new brls::Label();
    metaLbl->setText(meta.empty() ? (previewCard_.kind == "movie" ? "电影" : "剧集") : meta);
    metaLbl->setFontSize(15);
    metaLbl->setTextColor(theme::textSecondary());
    metaLbl->setSingleLine(true);
    metaLbl->setMarginBottom(14);
    infoCol->addView(metaLbl);

    if (!previewCard_.overview.empty()) {
        auto* ov = new brls::Label();
        ov->setText(truncateUtf8Short(previewCard_.overview, 110));
        ov->setFontSize(15);
        ov->setTextColor(theme::muted());
        ov->setLineHeight(1.45f);
        ov->setMarginBottom(16);
        infoCol->addView(ov);
    }

    loadingLabel_ = new brls::Label();
    loadingLabel_->setText("正在同步选集与高速片源...");
    loadingLabel_->setFontSize(15);
    loadingLabel_->setTextColor(theme::muted());
    infoCol->addView(loadingLabel_);

    heroRow->addView(infoCol);
    body_->addView(heroRow);
}

brls::View* ZfMediaDetailActivity::createContentView() {
    auto* root = new ZfDetailShellRoot(
        [this]() { return sourceDrawerOpen_; },
        [this]() -> brls::View* {
            if (playBtn_) return playBtn_;
            return scroll_ ? scroll_->getDefaultFocus() : nullptr;
        },
        [this]() -> brls::View* {
            if (firstQuarkSourceBtn_) return firstQuarkSourceBtn_;
            if (firstStandardSourceBtn_) return firstStandardSourceBtn_;
            return refreshSourcesBtn_;
        });
    root->setBackgroundColor(theme::bg());
    requestDetailCursorSoftEmerge_ = [root]() { root->requestSoftEmerge(); };
    backdropImg_ = new ZfImage();
    backdropImg_->setPositionType(brls::PositionType::ABSOLUTE);
    backdropImg_->setPositionTop(0);
    backdropImg_->setPositionLeft(0);
    backdropImg_->setPositionRight(0);
    backdropImg_->setHeight(440);
    backdropImg_->setCornerRadius(0.0f);
    backdropImg_->setScalingType(brls::ImageScalingType::FILL);
    root->addView(backdropImg_);

    auto* scrim = new ZfGradientScrim(ZfGradientScrim::Mode::DetailBackdrop);
    scrim->setPositionType(brls::PositionType::ABSOLUTE);
    scrim->setPositionTop(0);
    scrim->setPositionLeft(0);
    scrim->setPositionRight(0);
    scrim->setHeight(445);
    root->addView(scrim);

    // 2. Floating minimalist top header bar (Back pill + ZhenFlow wordmark | Wireless + Battery + Clock)
    auto* topBar = new brls::Box(brls::Axis::ROW);
    topBar->setHeight(58);
    topBar->setPadding(12, 48, 0, 48);
    topBar->setAlignItems(brls::AlignItems::CENTER);
    topBar->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

    auto* leftCluster = new brls::Box(brls::Axis::ROW);
    leftCluster->setAlignItems(brls::AlignItems::CENTER);

    auto* backPill = new brls::Box(brls::Axis::ROW);
    backPill->setHeight(32);
    backPill->setPadding(0, 14, 0, 14);
    backPill->setCornerRadius(16);
    backPill->setBackgroundColor(nvgRGBA(24, 24, 30, 190));
    backPill->setBorderColor(nvgRGBA(255, 255, 255, 34));
    backPill->setBorderThickness(1.0f);
    backPill->setAlignItems(brls::AlignItems::CENTER);
    backPill->setFocusable(false);
    backPill->registerClickAction([this](brls::View*) {
        if (sourceDrawerOpen_) closeSourceDrawer();
        else brls::Application::popActivity();
        return true;
    });
    auto* backLbl = new brls::Label();
    backLbl->setText("B 返回");
    backLbl->setFontSize(14);
    backLbl->setTextColor(nvgRGB(228, 228, 234));
    backPill->addView(backLbl);
    leftCluster->addView(backPill);

    auto* brandLbl = new brls::Label();
    brandLbl->setText("ZhenFlow");
    brandLbl->setFontSize(16);
    brandLbl->setTextColor(nvgRGBA(235, 235, 240, 210));
    brandLbl->setMarginLeft(16);
    leftCluster->addView(brandLbl);
    topBar->addView(leftCluster);

    topBar->addView(new ZfTopStatusCluster());
    root->addView(topBar);

    // 3. Scrollable frameless content body
    scroll_ = new ZfScrollingFrame();
    scroll_->setGrow(1.0f);

    body_ = new ZfSpatialBox(brls::Axis::COLUMN);
    body_->setPadding(18, 48, 28, 48);

    if (!previewCard_.title.empty()) {
        renderPreviewHero();
    } else {
        loadingLabel_ = new brls::Label();
        loadingLabel_->setText("正在加载影片详情...");
        loadingLabel_->setFontSize(19);
        loadingLabel_->setTextColor(theme::muted());
        body_->addView(loadingLabel_);
    }

    scroll_->setContentView(body_);
    root->addView(scroll_);

    // 4. Ultra-quiet bottom hint strip (zero divider line, low-contrast typography)
    auto* hintBar = new brls::Box(brls::Axis::ROW);
    hintBar->setHeight(34);
    hintBar->setPadding(0, 48, 6, 48);
    hintBar->setAlignItems(brls::AlignItems::CENTER);
    hintBar->setBackgroundColor(theme::bg());

    auto* hintLbl = new brls::Label();
    hintLbl->setText("A 播放    Y 切换线路    X 片单    L/R 分段    B 返回");
    hintLbl->setFontSize(13);
    hintLbl->setTextColor(nvgRGB(118, 118, 126));
    hintBar->addView(hintLbl);
    root->addView(hintBar);

    // 5. On-demand Slide-Over Source Drawer (hides codecs / filenames / tiers until user wants to switch)
    sourceDrawerBackdrop_ = new brls::Box(brls::Axis::ROW);
    sourceDrawerBackdrop_->setPositionType(brls::PositionType::ABSOLUTE);
    sourceDrawerBackdrop_->setPositionTop(0);
    sourceDrawerBackdrop_->setPositionLeft(0);
    sourceDrawerBackdrop_->setPositionRight(0);
    sourceDrawerBackdrop_->setPositionBottom(0);
    sourceDrawerBackdrop_->setJustifyContent(brls::JustifyContent::FLEX_END);
    sourceDrawerBackdrop_->setBackgroundColor(nvgRGBA(4, 4, 7, 185));
    sourceDrawerBackdrop_->setVisibility(brls::Visibility::GONE);

    auto* drawerPanel = new brls::Box(brls::Axis::COLUMN);
    drawerPanel->setWidth(540);
    drawerPanel->setHeightPercentage(100.0f);
    drawerPanel->setPadding(28, 28, 24, 28);
    drawerPanel->setBackgroundColor(nvgRGBA(14, 14, 19, 252));
    drawerPanel->setLineLeft(1.0f);
    drawerPanel->setLineColor(nvgRGBA(255, 255, 255, 28));

    auto* drawerHdr = new brls::Box(brls::Axis::ROW);
    drawerHdr->setAlignItems(brls::AlignItems::CENTER);
    drawerHdr->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    drawerHdr->setMarginBottom(16);

    auto* drawerTitle = new brls::Label();
    drawerTitle->setText("切换播放线路");
    drawerTitle->setFontSize(22);
    drawerTitle->setTextColor(theme::text());
    drawerHdr->addView(drawerTitle);

    refreshSourcesBtn_ = new ZfPillButton("重新探测", ZfPillButton::Style::Glass, 36.0f);
    refreshSourcesBtn_->setFontSize(14.0f);
    refreshSourcesBtn_->registerClickAction([this](brls::View*) {
        if (!selectedItemId_.empty()) {
            autoRefreshedQuark_ = true;
            loadSourcesForItem(selectedItemId_, selectedItemSubtitle_, true);
            brls::Application::notify("正在重新探测高速片源...");
        }
        return true;
    });
    drawerHdr->addView(refreshSourcesBtn_);
    drawerPanel->addView(drawerHdr);

    auto* drawerScroll = new ZfScrollingFrame();
    drawerScroll->setGrow(1.0f);
    sourceDockBox_ = new ZfSpatialBox(brls::Axis::COLUMN);
    sourceDockBox_->setPaddingBottom(16);
    drawerScroll->setContentView(sourceDockBox_);
    drawerPanel->addView(drawerScroll);

    auto* fullBar = new brls::Box(brls::Axis::ROW);
    fullBar->setMarginTop(12);
    fullBar->setPadding(10, 14, 10, 14);
    fullBar->setCornerRadius(10);
    fullBar->setBackgroundColor(nvgRGB(22, 22, 28));

    fullSourceNameLabel_ = new brls::Label();
    fullSourceNameLabel_->setText("聚焦上方线路查看详细片源信息");
    fullSourceNameLabel_->setFontSize(13);
    fullSourceNameLabel_->setTextColor(theme::muted());
    fullSourceNameLabel_->setSingleLine(false);
    fullSourceNameLabel_->setGrow(1.0f);
    fullBar->addView(fullSourceNameLabel_);
    drawerPanel->addView(fullBar);

    auto* drawerFoot = new brls::Label();
    drawerFoot->setText("方向键选择  ·  A 立即播放  ·  Y / B 关闭");
    drawerFoot->setFontSize(13);
    drawerFoot->setTextColor(nvgRGB(118, 118, 126));
    drawerFoot->setMarginTop(12);
    drawerPanel->addView(drawerFoot);

    sourceDrawerBackdrop_->addView(drawerPanel);
    root->addView(sourceDrawerBackdrop_);

    return root;
}

void ZfMediaDetailActivity::onContentAvailable() {
    auto* root = getContentView();
    root->registerAction("返回", brls::BUTTON_B, [this](brls::View*) {
        if (sourceDrawerOpen_) {
            closeSourceDrawer();
            return true;
        }
        brls::Application::popActivity();
        return true;
    }, false, false, brls::SOUND_BACK);

    root->registerAction("切换线路", brls::BUTTON_Y, [this](brls::View*) {
        if (sourceDrawerOpen_) {
            closeSourceDrawer();
        } else {
            openSourceDrawer();
        }
        return true;
    }, false, false, brls::SOUND_CLICK);

    root->registerAction("上段", brls::BUTTON_LB, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        stepEpisodePage(-1);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("下段", brls::BUTTON_RB, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        stepEpisodePage(1);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("上一季", brls::BUTTON_LT, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        stepSeason(-1);
        return true;
    }, true, false, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("下一季", brls::BUTTON_RT, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        stepSeason(1);
        return true;
    }, true, false, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("片单", brls::BUTTON_X, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        if (hasDetail_) toggleWatchlist();
        return true;
    }, false, false, brls::SOUND_CLICK);

    root->registerAction("播放", brls::BUTTON_START, [this](brls::View*) {
        if (sourceDrawerOpen_) return true;
        triggerPrimaryPlay();
        return true;
    }, false, false, brls::SOUND_CLICK);

    root->registerAction("刷新片源", brls::BUTTON_BACK, [this](brls::View*) {
        if (!selectedItemId_.empty()) {
            autoRefreshedQuark_ = true;
            loadSourcesForItem(selectedItemId_, selectedItemSubtitle_, true);
            brls::Application::notify("正在重新探测高速片源...");
        }
        return true;
    }, true, false, brls::SOUND_CLICK);

    loadDetail();
}

void ZfMediaDetailActivity::openSourceDrawer() {
    if (!sourceDrawerBackdrop_ || sourceDrawerOpen_) return;
    drawerReturnFocus_ = brls::Application::getCurrentFocus();
    sourceDrawerOpen_ = true;
    sourceDrawerBackdrop_->setVisibility(brls::Visibility::VISIBLE);
    if (requestDetailCursorSoftEmerge_) requestDetailCursorSoftEmerge_();
    brls::View* target = firstQuarkSourceBtn_
                             ? firstQuarkSourceBtn_
                             : (firstStandardSourceBtn_ ? firstStandardSourceBtn_
                                                        : static_cast<brls::View*>(refreshSourcesBtn_));
    if (target) {
        brls::Application::giveFocus(target);
    }
}

void ZfMediaDetailActivity::closeSourceDrawer() {
    if (!sourceDrawerBackdrop_ || !sourceDrawerOpen_) return;
    sourceDrawerOpen_ = false;
    sourceDrawerBackdrop_->setVisibility(brls::Visibility::GONE);
    if (requestDetailCursorSoftEmerge_) requestDetailCursorSoftEmerge_();
    brls::View* backTarget = sourceDrawerBtn_ ? static_cast<brls::View*>(sourceDrawerBtn_)
                                              : static_cast<brls::View*>(playBtn_);
    if (drawerReturnFocus_ && drawerReturnFocus_->getParent() != nullptr &&
        drawerReturnFocus_->isFocusable()) {
        backTarget = drawerReturnFocus_;
    }
    drawerReturnFocus_ = nullptr;
    if (backTarget) {
        brls::Application::giveFocus(backTarget);
    }
}

void ZfMediaDetailActivity::updatePrimaryActionLabels() {
    if (playBtn_) {
        std::string playText = "▶ 立即播放";
        if (detail_.isSeriesLike()) {
            if (detail_.has_continue && detail_.continue_state.episode_number > 0) {
                playText = "▶ 继续播放 第 " + std::to_string(detail_.continue_state.episode_number) + " 集";
            } else if (!selectedItemSubtitle_.empty()) {
                playText = "▶ 立即播放 " + selectedItemSubtitle_;
            }
        }
        playBtn_->setText(playText);
    }
    if (sourceDrawerBtn_) {
        if (!hasSourcesResp_) {
            sourceDrawerBtn_->setText("线路 · 匹配中 ▼");
        } else if (!latestSourcesResp_.quark_sources.empty()) {
            std::string q = latestSourcesResp_.quark_sources[0].quality_label;
            if (q.empty()) q = "1080P";
            sourceDrawerBtn_->setText("线路 · 极速 " + q + " ▼");
        } else if (!latestSourcesResp_.standard_sources.empty()) {
            sourceDrawerBtn_->setText("线路 · 稳定线路 (" + std::to_string(latestSourcesResp_.standard_sources.size()) + ") ▼");
        } else {
            sourceDrawerBtn_->setText("线路 · 暂无片源 ▼");
        }
    }
}

void ZfMediaDetailActivity::triggerPrimaryPlay() {
    if (selectedItemId_.empty()) {
        brls::Application::notify("该条目暂无可播放分集");
        return;
    }
    playItemSource(selectedItemId_, "", selectedItemSubtitle_);
}

void ZfMediaDetailActivity::stepSeason(int delta) {
    int seasonCount = static_cast<int>(items_.seasons.size());
    bool hasSpecials = !items_.specials.empty();
    int totalGroups = seasonCount + (hasSpecials ? 1 : 0);
    if (detail_.isSeriesLike() && totalGroups > 1) {
        int nextSeason = shortcuts::cycleSeasonIndex(selectedSeasonIdx_, delta, seasonCount, hasSpecials);
        if (nextSeason != selectedSeasonIdx_) {
            selectedSeasonIdx_ = nextSeason;
            episodeRangePage_ = 0;
            brls::sync([this, life = lifetime()]() {
                if (!life.expired()) renderSeriesArea();
            });
            std::string label = (nextSeason == -1)
                                    ? "特别篇"
                                    : (items_.seasons[static_cast<size_t>(nextSeason)].title.empty()
                                           ? ("第 " + std::to_string(items_.seasons[static_cast<size_t>(nextSeason)].season_number) + " 季")
                                           : items_.seasons[static_cast<size_t>(nextSeason)].title);
            brls::Application::notify("已切换至 " + label);
        }
        return;
    }
    // Single season or movie: use ZL/ZR to fast-scroll vertically by ~1 screen
    if (scroll_) {
        float nextY = std::max(0.0f, scroll_->getContentOffsetY() + static_cast<float>(delta) * 460.0f);
        scroll_->setContentOffsetY(nextY, true);
    }
}

void ZfMediaDetailActivity::stepEpisodePage(int delta) {
    if (detail_.isSeriesLike() && hasItems_) {
        const std::vector<PlayableItemDto>* rawList = nullptr;
        if (selectedSeasonIdx_ == -1) {
            rawList = &items_.specials;
        } else if (selectedSeasonIdx_ >= 0 && static_cast<size_t>(selectedSeasonIdx_) < items_.seasons.size()) {
            rawList = &items_.seasons[static_cast<size_t>(selectedSeasonIdx_)].items;
        }
        constexpr size_t kChunkSize = 48;
        if (rawList && rawList->size() > kChunkSize) {
            int pageCount = static_cast<int>((rawList->size() + kChunkSize - 1) / kChunkSize);
            int nextPage = shortcuts::stepPage(episodeRangePage_, delta, pageCount);
            if (nextPage != episodeRangePage_) {
                episodeRangePage_ = nextPage;
                int seasonIdx = selectedSeasonIdx_;
                brls::sync([this, life = lifetime(), seasonIdx]() {
                    if (!life.expired()) renderSeasonEpisodes(seasonIdx, true);
                });
                brls::Application::notify("选集分段 " + std::to_string(nextPage + 1) + " / " + std::to_string(pageCount));
            } else {
                brls::Application::notify(delta < 0 ? "已是第一段选集" : "已是最后一段选集");
            }
            return;
        }
        int totalGroups = static_cast<int>(items_.seasons.size()) + (items_.specials.empty() ? 0 : 1);
        if (totalGroups > 1) {
            stepSeason(delta);
            return;
        }
    }

    // Fallback for movies / single-page series: jump focus between Quark row and Standard row
    if (hasSourcesResp_) {
        selectedSourceTier_ = (selectedSourceTier_ == 0) ? 1 : 0;
        brls::View* targetBtn = (selectedSourceTier_ == 0)
                                    ? (firstQuarkSourceBtn_ ? firstQuarkSourceBtn_ : firstStandardSourceBtn_)
                                    : (firstStandardSourceBtn_ ? firstStandardSourceBtn_ : firstQuarkSourceBtn_);
        if (targetBtn) {
            brls::Application::giveFocus(targetBtn);
        }
        brls::Application::notify(selectedSourceTier_ == 0 ? "片源栏: 夸克原画" : "片源栏: 稳定线路");
    }
}

void ZfMediaDetailActivity::loadDetail() {
    std::string id = mediaId_;
    if (!body_) return;
    brls::Logger::info("ZfMediaDetailActivity::loadDetail mediaId={}", id);
    brls::async([this, life = lifetime(), id]() {
        auto detailRes = ZhenFlowApi::instance().getMediaDetail(id);
        auto itemsRes = ZhenFlowApi::instance().getMediaItems(id);
        brls::sync([this, life, id, detailRes, itemsRes]() {
            if (life.expired()) return;
            if (!detailRes.ok) {
                brls::Logger::error("ZfMediaDetailActivity::loadDetail failed mediaId={} err={}", id, detailRes.error);
                if (loadingLabel_) loadingLabel_->setText("加载失败: " + detailRes.error);
                return;
            }
            brls::Logger::info("ZfMediaDetailActivity::loadDetail ok title={} seasons={} specials={}",
                               detailRes.data.title,
                               itemsRes.ok ? itemsRes.data.seasons.size() : 0,
                               itemsRes.ok ? itemsRes.data.specials.size() : 0);
            detail_ = detailRes.data;
            hasDetail_ = true;
            if (itemsRes.ok) {
                items_ = itemsRes.data;
                hasItems_ = true;
            }
            renderDetail();
        });
    });
}

void ZfMediaDetailActivity::renderDetail() {
    if (!body_ || !hasDetail_) return;
    body_->clearViews();
    loadingLabel_ = nullptr;
    quarkBadgeBox_ = nullptr;
    quarkBadgeLabel_ = nullptr;

    if (backdropImg_) {
        backdropImg_->loadUrl(detail_.backdrop_url, detail_.poster_url);
    }

    // 1. Frameless Editorial Hero Stage (Poster + Pure Typography + 3 Capsule Actions, ZERO outer boxes!)
    auto* heroRow = new brls::Box(brls::Axis::ROW);
    heroRow->setAlignItems(brls::AlignItems::FLEX_END);
    heroRow->setMarginTop(8);
    heroRow->setMarginBottom(34);

    auto* poster = new ZfImage();
    poster->setWidth(174);
    poster->setHeight(248);
    poster->setCornerRadius(14.0f);
    poster->setMarginRight(32);
    poster->setScalingType(brls::ImageScalingType::FILL);
    poster->loadUrl(detail_.poster_url, detail_.backdrop_url);
    heroRow->addView(poster);

    auto* infoCol = new brls::Box(brls::Axis::COLUMN);
    infoCol->setGrow(1.0f);
    infoCol->setShrink(1.0f);

    auto* titleLbl = new brls::Label();
    titleLbl->setText(detail_.title);
    titleLbl->setFontSize(34);
    titleLbl->setTextColor(nvgRGB(255, 255, 255));
    titleLbl->setSingleLine(true);
    titleLbl->setMarginBottom(8);
    infoCol->addView(titleLbl);

    // Single clean typographic metadata row (zero rainbow boxy tags!)
    auto* metaRow = new brls::Box(brls::Axis::ROW);
    metaRow->setAlignItems(brls::AlignItems::CENTER);
    metaRow->setMarginBottom(14);

    std::string metaText;
    auto appendMeta = [&metaText](const std::string& part) {
        if (part.empty()) return;
        if (!metaText.empty()) metaText += "  ·  ";
        metaText += part;
    };
    if (detail_.release_year > 0) appendMeta(std::to_string(detail_.release_year));
    if (detail_.douban_rating > 0.0) {
        char b[32];
        std::snprintf(b, sizeof(b), "豆瓣 %.1f", detail_.douban_rating);
        appendMeta(b);
    } else if (detail_.imdb_rating > 0.0) {
        char b[32];
        std::snprintf(b, sizeof(b), "IMDb %.1f", detail_.imdb_rating);
        appendMeta(b);
    }
    if (!detail_.genres.empty()) appendMeta(joinStrings(detail_.genres, " / ", 2));
    if (detail_.isSeriesLike()) {
        size_t epTotal = 0;
        for (const auto& s : items_.seasons) epTotal += s.items.size();
        if (epTotal > 0) appendMeta("共 " + std::to_string(epTotal) + " 集");
        else appendMeta("剧集");
    } else if (detail_.runtime_minutes > 0) {
        appendMeta(std::to_string(detail_.runtime_minutes) + " 分钟");
    }

    auto* metaLbl = new brls::Label();
    metaLbl->setText(metaText.empty() ? (detail_.isSeriesLike() ? "剧集" : "电影") : metaText);
    metaLbl->setFontSize(15);
    metaLbl->setTextColor(theme::textSecondary());
    metaLbl->setSingleLine(true);
    metaRow->addView(metaLbl);

    // Subtle emerald status dot + "极速直连" (only when Quark高速源 available)
    {
        auto* qRow = new brls::Box(brls::Axis::ROW);
        qRow->setAlignItems(brls::AlignItems::CENTER);
        qRow->setMarginLeft(12);

        auto* sep = new brls::Label();
        sep->setText("·  ");
        sep->setFontSize(15);
        sep->setTextColor(theme::muted());
        qRow->addView(sep);

        auto* qLbl = new brls::Label();
        qLbl->setText("极速直连");
        qLbl->setFontSize(15);
        qLbl->setTextColor(theme::textSecondary());
        qLbl->setMarginRight(7);
        qRow->addView(qLbl);

        auto* dot = new brls::Rectangle();
        dot->setWidth(8);
        dot->setHeight(8);
        dot->setCornerRadius(4);
        dot->setColor(theme::quarkGreen());
        qRow->addView(dot);

        if (detail_.quark_count <= 0) {
            qRow->setVisibility(brls::Visibility::GONE);
        }
        quarkBadgeBox_ = qRow;
        quarkBadgeLabel_ = qLbl;
        metaRow->addView(qRow);
    }
    infoCol->addView(metaRow);

    std::string overview = detail_.overview.empty() ? "暂无剧情简介" : detail_.overview;
    auto* synLbl = new brls::Label();
    synLbl->setText(overview);
    synLbl->setFontSize(15);
    synLbl->setTextColor(theme::textSecondary());
    synLbl->setLineHeight(1.48f);
    synLbl->setMaxHeight(72);
    synLbl->setMarginBottom(22);
    infoCol->addView(synLbl);

    // Primary Actions: 1 unmistakable pure white CTA + 2 quiet frosted glass pills
    auto* actionsRow = new ZfSpatialBox(brls::Axis::ROW);
    actionsRow->setAlignItems(brls::AlignItems::CENTER);

    playBtn_ = new ZfPillButton("▶ 立即播放", ZfPillButton::Style::Primary, 46.0f);
    playBtn_->setMarginRight(14);
    actionsRow->addView(playBtn_);

    watchlistBtn_ = new ZfPillButton(detail_.watchlist_status.empty() ? "+ 加入片单" : "✓ 已在片单",
                                     ZfPillButton::Style::Glass, 46.0f);
    watchlistBtn_->setMarginRight(14);
    actionsRow->addView(watchlistBtn_);

    sourceDrawerBtn_ = new ZfPillButton("线路 · 自动优选 ▼", ZfPillButton::Style::Glass, 46.0f);
    sourceDrawerBtn_->registerClickAction([this](brls::View*) {
        openSourceDrawer();
        return true;
    });
    actionsRow->addView(sourceDrawerBtn_);

    infoCol->addView(actionsRow);
    heroRow->addView(infoCol);
    body_->addView(heroRow);

    // 2. Kind-first content directly on pure obsidian black (zero nested outer boxes)
    kindSectionBox_ = new ZfSpatialBox(brls::Axis::COLUMN);
    body_->addView(kindSectionBox_);

    // Determine initial target item & season
    if (detail_.has_continue && !detail_.continue_state.item_id.empty()) {
        selectedItemId_ = detail_.continue_state.item_id;
        if (detail_.isSeriesLike()) {
            selectedItemSubtitle_ = "S" + std::to_string(detail_.continue_state.season_number) +
                                    "E" + std::to_string(detail_.continue_state.episode_number);
            if (detail_.continue_state.season_number == 0 && !items_.specials.empty()) {
                selectedSeasonIdx_ = -1;
            } else {
                for (size_t i = 0; i < items_.seasons.size(); ++i) {
                    if (items_.seasons[i].season_number == detail_.continue_state.season_number) {
                        selectedSeasonIdx_ = static_cast<int>(i);
                        break;
                    }
                }
            }
        }
    } else if (!detail_.default_item_id.empty()) {
        selectedItemId_ = detail_.default_item_id;
    } else if (hasItems_ && !items_.seasons.empty() && !items_.seasons[0].items.empty()) {
        selectedItemId_ = items_.seasons[0].items[0].id;
        selectedItemSubtitle_ = "S" + std::to_string(items_.seasons[0].items[0].season_number) +
                                "E" + std::to_string(items_.seasons[0].items[0].episode_number);
    } else if (hasItems_ && !items_.specials.empty()) {
        selectedItemId_ = items_.specials[0].id;
        selectedItemSubtitle_ = "特别篇";
        selectedSeasonIdx_ = -1;
    }

    updatePrimaryActionLabels();

    if (playBtn_) {
        playBtn_->registerClickAction([this](brls::View*) {
            triggerPrimaryPlay();
            return true;
        });
        brls::Application::giveFocus(playBtn_);
    }

    if (watchlistBtn_) {
        watchlistBtn_->registerClickAction([this](brls::View*) {
            toggleWatchlist();
            return true;
        });
    }

    if (detail_.isSeriesLike()) {
        renderSeriesArea();
    } else {
        renderMovieArea();
    }

    if (!selectedItemId_.empty()) {
        loadSourcesForItem(selectedItemId_, selectedItemSubtitle_);
    } else if (sourceDockBox_) {
        auto* emptyLbl = new brls::Label();
        emptyLbl->setText("暂无可用播放条目");
        emptyLbl->setFontSize(15);
        emptyLbl->setTextColor(theme::muted());
        sourceDockBox_->addView(emptyLbl);
    }
}

void ZfMediaDetailActivity::loadSourcesForItem(const std::string& itemId,
                                               const std::string& itemLabel,
                                               bool refresh) {
    sourceRequest_ = std::make_shared<int>(0);
    std::weak_ptr<void> owner = sourceRequest_;
    selectedItemId_ = itemId;
    selectedItemSubtitle_ = itemLabel;
    if (!refresh) autoRefreshedQuark_ = false;
    if (!sourceDockBox_) return;
    sourceDockBox_->clearViews();

    auto* loading = new brls::Label();
    loading->setText(refresh ? "正在重新全力搜索夸克与高清片源..." : "正在全力搜索夸克网盘与高清片源...");
    loading->setFontSize(16);
    loading->setTextColor(theme::muted());
    sourceDockBox_->addView(loading);

    brls::async([this, life = lifetime(), owner, itemId, refresh]() {
        auto res = ZhenFlowApi::instance().getItemSources(itemId, refresh, true, owner);
        brls::sync([this, life, owner, res, itemId, refresh]() {
            if (owner.expired() || life.expired() || itemId != selectedItemId_) return;
            if (!res.ok) {
                sourceDockBox_->clearViews();
                auto* err = new brls::Label();
                err->setText("片源加载失败: " + res.error);
                err->setFontSize(16);
                err->setTextColor(theme::warn());
                sourceDockBox_->addView(err);
                return;
            }
            latestSources_.clear();
            for (const auto& s : res.data.quark_sources) latestSources_.push_back(s);
            for (const auto& s : res.data.standard_sources) latestSources_.push_back(s);
            renderSources(res.data);

            // Silent non-blocking background re-check if cold Quark search finished asynchronously
            if (!refresh && !autoRefreshedQuark_ && res.data.quark_sources.empty()) {
                autoRefreshedQuark_ = true;
                pollQuarkSources(owner, itemId, 4);
            }

            const char* autoPlay = std::getenv("ZHENFLOW_AUTO_PLAY");
            bool shouldAutoPlay = (autoPlay && *autoPlay && std::string(autoPlay) != "0") ||
                                  ZhenFlowApi::instance().getStartupRouteOverride().auto_play;
            if (shouldAutoPlay && !latestSources_.empty()) {
                static bool autoPlayedOnce = false;
                if (!autoPlayedOnce) {
                    autoPlayedOnce = true;
                    playItemSource(itemId, res.data.preferred_source_id, selectedItemSubtitle_);
                }
            }
        });
    });
}

void ZfMediaDetailActivity::pollQuarkSources(std::weak_ptr<void> owner, const std::string& itemId,
                                          int remaining) {
    const auto generation = ZhenFlowApi::instance().browseGeneration();
    brls::delay(remaining == 4 ? 7000 : 15000, [this, life = lifetime(), owner, generation, itemId, remaining]() {
        if (owner.expired() || life.expired() || generation != ZhenFlowApi::instance().browseGeneration()) return;
        brls::async([this, life, owner, itemId, remaining, generation]() {
            auto res = ZhenFlowApi::instance().getItemSources(itemId, false, true, owner);
            brls::sync([this, life, owner, itemId, remaining, generation, res]() {
                if (owner.expired() || life.expired() || generation != ZhenFlowApi::instance().browseGeneration()) return;
                if (res.ok && !res.data.quark_sources.empty()) {
                    latestSources_ = res.data.quark_sources;
                    latestSources_.insert(latestSources_.end(), res.data.standard_sources.begin(), res.data.standard_sources.end());
                    renderSources(res.data);
                } else if (remaining > 1) {
                    pollQuarkSources(owner, itemId, remaining - 1);
                }
            });
        });
    });
}

void ZfMediaDetailActivity::renderSources(const ItemSourcesResponse& sources) {
    if (!sourceDockBox_) return;
    latestSourcesResp_ = sources;
    hasSourcesResp_ = true;

    // Synchronize quiet emerald status dot + primary Play & Source Drawer pill labels
    if (quarkBadgeBox_) {
        quarkBadgeBox_->setVisibility(sources.quark_sources.empty()
                                          ? brls::Visibility::GONE
                                          : brls::Visibility::VISIBLE);
    }
    updatePrimaryActionLabels();

    auto* curFocus = brls::Application::getCurrentFocus();
    if (curFocus && curFocus->getParent() != nullptr) {
        for (brls::View* v = curFocus; v != nullptr; v = v->getParent()) {
            if (v == sourceDockBox_) {
                brls::View* safeTarget = sourceDrawerOpen_
                                             ? static_cast<brls::View*>(refreshSourcesBtn_)
                                             : static_cast<brls::View*>(playBtn_);
                brls::Application::giveFocus(safeTarget ? safeTarget : getContentView());
                break;
            }
        }
    }
    firstQuarkSourceBtn_ = nullptr;
    firstStandardSourceBtn_ = nullptr;
    sourceDockBox_->clearViews();

    auto renderSourceList = [this](bool isQuarkTier,
                                   const std::vector<MediaSourceDto>& list,
                                   const std::string& emptyMsg,
                                   brls::View** outFirstBtn,
                                   bool updateDefaultFullName) {
        if (list.empty()) {
            auto* none = new brls::Label();
            none->setText(emptyMsg);
            none->setFontSize(14);
            none->setTextColor(theme::muted());
            none->setMarginBottom(14);
            sourceDockBox_->addView(none);
            return;
        }

        for (size_t i = 0; i < list.size(); ++i) {
            const auto& src = list[i];
            std::string tagsText = joinStrings(src.detected_lang_tags, "·", 3);
            if (tagsText.empty()) tagsText = isQuarkTier ? "夸克原画" : "稳定直连";
            std::string labelText = tagsText;
            if (!src.quality_label.empty()) labelText += "  ·  " + src.quality_label;
            if (!src.video_codec.empty()) labelText += "  " + src.video_codec;
            if (src.file_size_bytes > 0) labelText += "  ·  " + formatBytesHuman(src.file_size_bytes);
            if (src.quark_sandbox_cached) labelText += "  ·  秒播";

            auto* rowBtn = new brls::Box(brls::Axis::ROW);
            rowBtn->setHeight(46);
            rowBtn->setPadding(0, 16, 0, 16);
            rowBtn->setMarginBottom(8);
            rowBtn->setCornerRadius(10);
            rowBtn->setAlignItems(brls::AlignItems::CENTER);
            rowBtn->setBackgroundColor(theme::surfaceTile());
            rowBtn->setBorderThickness(0.0f);
            rowBtn->setFocusable(true);
            rowBtn->setHideHighlightBackground(true);
            rowBtn->setHighlightCornerRadius(10);

            if (isQuarkTier) {
                auto* dot = new brls::Rectangle();
                dot->setWidth(7);
                dot->setHeight(7);
                dot->setCornerRadius(3.5f);
                dot->setColor(theme::quarkGreen());
                dot->setMarginRight(10);
                rowBtn->addView(dot);
            }

            auto* lbl = new brls::Label();
            lbl->setText(labelText);
            lbl->setFontSize(15);
            lbl->setTextColor(theme::text());
            lbl->setSingleLine(true);
            lbl->setGrow(1.0f);
            rowBtn->addView(lbl);

            std::string rawName = src.raw_source_name.empty() ? src.clean_name : src.raw_source_name;
            rowBtn->getFocusEvent()->subscribe([this, rawName](brls::View*) {
                if (fullSourceNameLabel_) {
                    fullSourceNameLabel_->setText(rawName);
                }
            });

            std::string srcId = src.id;
            std::string itemId = src.playable_item_id.empty() ? selectedItemId_ : src.playable_item_id;
            rowBtn->registerClickAction([this, itemId, srcId](brls::View*) {
                closeSourceDrawer();
                playItemSource(itemId, srcId, selectedItemSubtitle_);
                return true;
            });

            sourceDockBox_->addView(rowBtn);
            if (i == 0 && outFirstBtn) {
                *outFirstBtn = rowBtn;
            }
            if (i == 0 && updateDefaultFullName && fullSourceNameLabel_) {
                fullSourceNameLabel_->setText(rawName);
            }
        }
    };

    auto renderTier = [&](const std::string& tierTitle,
                          bool isQuarkTier,
                          const std::vector<MediaSourceDto>& list,
                          const std::string& emptyMsg,
                          brls::View** outFirstBtn,
                          bool updateDefaultFullName) {
        auto* tierLbl = new brls::Label();
        tierLbl->setText(tierTitle);
        tierLbl->setFontSize(14);
        tierLbl->setTextColor(isQuarkTier ? theme::quarkGreen() : theme::muted());
        tierLbl->setMarginBottom(8);
        tierLbl->setMarginTop(8);
        sourceDockBox_->addView(tierLbl);
        renderSourceList(isQuarkTier, list, emptyMsg, outFirstBtn, updateDefaultFullName);
    };

    renderTier("夸克极速原画 (" + std::to_string(sources.quark_sources.size()) + ")",
               true,
               sources.quark_sources,
               "当前集暂未匹配到夸克原画源",
               &firstQuarkSourceBtn_,
               !sources.quark_sources.empty());
    renderTier("稳定直连线路 (" + std::to_string(sources.standard_sources.size()) + ")",
               false,
               sources.standard_sources,
               "当前集暂无稳定直连线路",
               &firstStandardSourceBtn_,
               sources.quark_sources.empty());

    if (sourceDrawerOpen_) {
        brls::View* target = firstQuarkSourceBtn_
                                 ? firstQuarkSourceBtn_
                                 : (firstStandardSourceBtn_ ? firstStandardSourceBtn_
                                                            : static_cast<brls::View*>(refreshSourcesBtn_));
        if (target) brls::Application::giveFocus(target);
    }
}

void ZfMediaDetailActivity::renderSeriesArea() {
    if (!kindSectionBox_) return;
    // Safely move focus off any child about to be destroyed
    if (auto* cur = brls::Application::getCurrentFocus()) {
        for (brls::View* v = cur; v != nullptr; v = v->getParent()) {
            if (v == kindSectionBox_) {
                brls::Application::giveFocus(playBtn_ ? static_cast<brls::View*>(playBtn_) : getContentView());
                break;
            }
        }
    }
    kindSectionBox_->clearViews();

    auto* container = new ZfSpatialBox(brls::Axis::COLUMN);
    container->setBackground(brls::ViewBackground::NONE);

    const std::vector<PlayableItemDto>* curSeasonEps = nullptr;
    if (selectedSeasonIdx_ == -1) {
        curSeasonEps = &items_.specials;
    } else if (selectedSeasonIdx_ >= 0 && static_cast<size_t>(selectedSeasonIdx_) < items_.seasons.size()) {
        curSeasonEps = &items_.seasons[static_cast<size_t>(selectedSeasonIdx_)].items;
    }
    size_t epTotal = curSeasonEps ? curSeasonEps->size() : 0;

    // Header Row: "选集 共 N 集" + Sort Toggle + Matrix/List Toggle
    auto* headerRow = new brls::Box(brls::Axis::ROW);
    headerRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    headerRow->setAlignItems(brls::AlignItems::CENTER);
    headerRow->setMarginBottom(10);

    auto* titleBox = new brls::Box(brls::Axis::ROW);
    titleBox->setAlignItems(brls::AlignItems::CENTER);
    auto* title = new brls::Label();
    title->setText("选集");
    title->setFontSize(22);
    title->setTextColor(theme::text());
    titleBox->addView(title);

    auto* countLbl = new brls::Label();
    countLbl->setText("  共 " + std::to_string(epTotal) + " 集");
    countLbl->setFontSize(15);
    countLbl->setTextColor(theme::muted());
    titleBox->addView(countLbl);
    headerRow->addView(titleBox);

    auto* ctrlRow = new brls::Box(brls::Axis::ROW);
    ctrlRow->setAlignItems(brls::AlignItems::CENTER);

    if (epTotal > 1) {
        auto* sortBtn = new ZfPillButton(episodeSortDesc_ ? "倒序 ↓" : "正序 ↑",
                                         ZfPillButton::Style::FilterChip, 34.0f);
        sortBtn->setMarginRight(10);
        sortBtn->registerClickAction([this](brls::View*) {
            episodeSortDesc_ = !episodeSortDesc_;
            episodeRangePage_ = 0;
            brls::sync([this, life = lifetime()]() {
                if (!life.expired()) renderSeriesArea();
            });
            return true;
        });
        ctrlRow->addView(sortBtn);
    }

    auto* viewBtn = new ZfPillButton(episodeMatrixMode_ ? "列表视图" : "选集矩阵",
                                     ZfPillButton::Style::FilterChip, 34.0f);
    viewBtn->registerClickAction([this](brls::View*) {
        episodeMatrixMode_ = !episodeMatrixMode_;
        brls::sync([this, life = lifetime()]() {
            if (!life.expired()) renderSeriesArea();
        });
        return true;
    });
    ctrlRow->addView(viewBtn);
    headerRow->addView(ctrlRow);
    container->addView(headerRow);

    // Live Focused Episode Info Strip (quiet silver typography)
    episodeFocusInfoLabel_ = new brls::Label();
    episodeFocusInfoLabel_->setText("A 播放  ·  Y 切换线路  ·  L/R 分段  ·  ZL/ZR 切季");
    episodeFocusInfoLabel_->setFontSize(13);
    episodeFocusInfoLabel_->setTextColor(theme::muted());
    episodeFocusInfoLabel_->setSingleLine(true);
    episodeFocusInfoLabel_->setMarginBottom(14);
    container->addView(episodeFocusInfoLabel_);

    // Season tabs row (only shown when > 1 season or specials exist)
    if (items_.seasons.size() > 1 || !items_.specials.empty()) {
        auto* tabsScroll = new ZfHScrollingFrame();
        tabsScroll->setHeight(46);
        tabsScroll->setMarginBottom(10);
        auto* tabsRow = new ZfSpatialBox(brls::Axis::ROW);
        tabsRow->setAlignItems(brls::AlignItems::CENTER);

        for (size_t i = 0; i < items_.seasons.size(); ++i) {
            const auto& sg = items_.seasons[i];
            bool on = (static_cast<int>(i) == selectedSeasonIdx_);
            std::string label = sg.title.empty() ? ("第 " + std::to_string(sg.season_number) + " 季") : sg.title;
            label += " (" + std::to_string(sg.episode_count) + ")";
            auto* tabBtn = new ZfPillButton(label, ZfPillButton::Style::FilterChip, 36.0f);
            tabBtn->setActive(on);
            tabBtn->setMarginRight(10);
            int idx = static_cast<int>(i);
            tabBtn->registerClickAction([this, idx](brls::View*) {
                selectedSeasonIdx_ = idx;
                episodeRangePage_ = 0;
                brls::sync([this, life = lifetime()]() {
                    if (!life.expired()) renderSeriesArea();
                });
                return true;
            });
            tabsRow->addView(tabBtn);
        }

        if (!items_.specials.empty()) {
            auto* spBtn = new ZfPillButton("特别篇 (" + std::to_string(items_.specials.size()) + ")",
                                           ZfPillButton::Style::FilterChip, 36.0f);
            spBtn->setActive(selectedSeasonIdx_ == -1);
            spBtn->setMarginRight(10);
            spBtn->registerClickAction([this](brls::View*) {
                selectedSeasonIdx_ = -1;
                episodeRangePage_ = 0;
                brls::sync([this, life = lifetime()]() {
                    if (!life.expired()) renderSeriesArea();
                });
                return true;
            });
            tabsRow->addView(spBtn);
        }

        tabsScroll->setContentView(tabsRow);
        container->addView(tabsScroll);
    }

    episodesListBox_ = new ZfSpatialBox(brls::Axis::COLUMN);
    container->addView(episodesListBox_);
    kindSectionBox_->addView(container);

    renderSeasonEpisodes(selectedSeasonIdx_);
}

void ZfMediaDetailActivity::renderSeasonEpisodes(int seasonIndex, bool focusFirstEpisode) {
    if (!episodesListBox_) return;
    if (auto* cur = brls::Application::getCurrentFocus()) {
        for (brls::View* v = cur; v != nullptr; v = v->getParent()) {
            if (v == episodesListBox_) {
                brls::Application::giveFocus(playBtn_ ? static_cast<brls::View*>(playBtn_) : getContentView());
                break;
            }
        }
    }
    episodesListBox_->clearViews();

    const std::vector<PlayableItemDto>* rawList = nullptr;
    if (seasonIndex == -1) {
        rawList = &items_.specials;
    } else if (seasonIndex >= 0 && static_cast<size_t>(seasonIndex) < items_.seasons.size()) {
        rawList = &items_.seasons[static_cast<size_t>(seasonIndex)].items;
    }

    if (!rawList || rawList->empty()) {
        auto* empty = new brls::Label();
        empty->setText("当前分季暂无剧集条目");
        empty->setFontSize(16);
        empty->setTextColor(theme::muted());
        episodesListBox_->addView(empty);
        return;
    }

    std::vector<const PlayableItemDto*> ordered;
    ordered.reserve(rawList->size());
    for (const auto& ep : *rawList) ordered.push_back(&ep);
    std::sort(ordered.begin(), ordered.end(), [this](const PlayableItemDto* a, const PlayableItemDto* b) {
        if (a->episode_number != b->episode_number) {
            return episodeSortDesc_ ? (a->episode_number > b->episode_number)
                                    : (a->episode_number < b->episode_number);
        }
        return a->id < b->id;
    });

    constexpr size_t kChunkSize = 48;  // 8 rows x 6 cols on 720p Switch
    const size_t total = ordered.size();
    const size_t pageCount = (total + kChunkSize - 1) / kChunkSize;
    if (episodeRangePage_ < 0 || static_cast<size_t>(episodeRangePage_) >= pageCount) {
        episodeRangePage_ = 0;
        // Auto-jump to page containing selectedItemId_
        for (size_t i = 0; i < total; ++i) {
            if (ordered[i]->id == selectedItemId_) {
                episodeRangePage_ = static_cast<int>(i / kChunkSize);
                break;
            }
        }
    }

    // Range chunk tabs when > 48 episodes
    if (pageCount > 1) {
        auto* rangeScroll = new ZfHScrollingFrame();
        rangeScroll->setHeight(46);
        rangeScroll->setMarginBottom(10);
        auto* rangeRow = new brls::Box(brls::Axis::ROW);
        rangeRow->setAlignItems(brls::AlignItems::CENTER);

        for (size_t p = 0; p < pageCount; ++p) {
            size_t st = p * kChunkSize;
            size_t en = std::min(total, st + kChunkSize);
            int firstNo = ordered[st]->episode_number;
            int lastNo = ordered[en - 1]->episode_number;
            std::string lbl = (firstNo == lastNo)
                                  ? std::to_string(firstNo)
                                  : (std::to_string(firstNo) + "–" + std::to_string(lastNo));
            auto* rBtn = new ZfPillButton(lbl, ZfPillButton::Style::FilterChip, 34.0f);
            bool on = (static_cast<int>(p) == episodeRangePage_);
            rBtn->setActive(on);
            rBtn->setMarginRight(8);
            int targetPage = static_cast<int>(p);
            rBtn->registerClickAction([this, targetPage, seasonIndex](brls::View*) {
                episodeRangePage_ = targetPage;
                brls::sync([this, life = lifetime(), seasonIndex]() {
                    if (!life.expired()) renderSeasonEpisodes(seasonIndex);
                });
                return true;
            });
            rangeRow->addView(rBtn);
        }

        rangeScroll->setContentView(rangeRow);
        episodesListBox_->addView(rangeScroll);
    }

    size_t sliceStart = static_cast<size_t>(episodeRangePage_) * kChunkSize;
    size_t sliceEnd = std::min(total, sliceStart + kChunkSize);

    auto makeFocusText = [](const PlayableItemDto& ep) {
        std::string epTitle = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
        std::string info = (ep.season_number == 0 ? "特别篇 " : ("第 " + std::to_string(ep.episode_number) + " 集"));
        if (!isGenericEpisodeTitle(ep.title, ep.episode_number)) info += " · " + epTitle;
        if (ep.duration_ms > 0) info += "  •  " + formatDurationMs(ep.duration_ms);
        if (ep.completed) info += "  •  ✓ 已看完";
        else if (ep.position_ms > 0) info += "  •  上次看到 " + formatDurationMs(ep.position_ms);
        if (ep.quark_cached) info += "  •  ⚡ 夸克秒播";
        info += "   [A 播放 / Y 查源]";
        return info;
    };

    if (episodeMatrixMode_) {
        // Sleek 6-Column Episode Matrix (matches Web & tv.nspojie.com grid density for 1280x720)
        brls::View* firstEpisodeView = nullptr;
        constexpr size_t kCols = 6;
        for (size_t idx = sliceStart; idx < sliceEnd; idx += kCols) {
            auto* row = new brls::Box(brls::Axis::ROW);
            row->setWidthPercentage(100.0f);
            row->setMarginBottom(8);

            for (size_t c = 0; c < kCols; ++c) {
                size_t curIdx = idx + c;
                if (curIdx >= sliceEnd) {
                    auto* spacer = new brls::Box(brls::Axis::COLUMN);
                    spacer->setWidth(0.0f);
                    spacer->setGrow(1.0f);
                    spacer->setShrink(1.0f);
                    spacer->setPadding(4, 8, 4, 8);
                    spacer->setHeight(52);
                    if (c + 1 < kCols) spacer->setMarginRight(8);
                    row->addView(spacer);
                    continue;
                }

                const PlayableItemDto& ep = *ordered[curIdx];
                bool isCurrent = (ep.id == selectedItemId_);

                auto* tile = new brls::Box(brls::Axis::COLUMN);
                if (!firstEpisodeView) firstEpisodeView = tile;
                // Definite 0px width + equal padding makes Yoga compute an identical flex-basis
                // for every column regardless of label length or watch-progress bar presence.
                tile->setWidth(0.0f);
                tile->setGrow(1.0f);
                tile->setShrink(1.0f);
                tile->setHeight(52);
                if (c + 1 < kCols) tile->setMarginRight(8);
                tile->setCornerRadius(10);
                tile->setJustifyContent(brls::JustifyContent::CENTER);
                tile->setAlignItems(brls::AlignItems::CENTER);
                tile->setPadding(4, 8, 4, 8);
                tile->setClipsToBounds(true);
                tile->setFocusable(true);
                tile->setHighlightCornerRadius(10);

                if (isCurrent) {
                    tile->setBackgroundColor(nvgRGB(30, 30, 38));
                    tile->setBorderColor(nvgRGB(255, 255, 255));
                    tile->setBorderThickness(1.5f);
                } else if (ep.completed) {
                    tile->setBackgroundColor(theme::surfaceTile());
                    tile->setBorderThickness(0.0f);
                } else if (ep.position_ms > 0) {
                    tile->setBackgroundColor(nvgRGB(26, 26, 33));
                    tile->setBorderThickness(0.0f);
                } else {
                    tile->setBackgroundColor(theme::surfaceTile());
                    tile->setBorderThickness(0.0f);
                }
                tile->setHideHighlightBackground(true);

                auto* lbl = new brls::Label();
                lbl->setText(formatSwitchEpisodeChip(ep, detail_.content_category, isCurrent));
                lbl->setFontSize(15);
                lbl->setSingleLine(true);
                lbl->setHorizontalAlign(brls::HorizontalAlign::CENTER);
                lbl->setAlignSelf(brls::AlignSelf::STRETCH);
                lbl->setTextColor(isCurrent
                                      ? nvgRGB(255, 255, 255)
                                      : (ep.completed ? theme::muted() : theme::text()));
                tile->addView(lbl);

                // Subtle bottom watch progress indicator (STRETCH avoids Yoga 100% flex-basis blowup)
                if (ep.position_ms > 0 && ep.duration_ms > 0) {
                    float pct = static_cast<float>(std::min(100LL, ep.position_ms * 100LL / ep.duration_ms));
                    auto* barBg = new brls::Box(brls::Axis::ROW);
                    barBg->setAlignSelf(brls::AlignSelf::STRETCH);
                    barBg->setHeight(2.5f);
                    barBg->setMarginTop(5);
                    barBg->setCornerRadius(1.25f);
                    barBg->setBackgroundColor(nvgRGBA(255, 255, 255, 36));
                    auto* barFill = new brls::Rectangle();
                    barFill->setWidthPercentage(pct);
                    barFill->setHeight(2.5f);
                    barFill->setCornerRadius(1.25f);
                    barFill->setColor(nvgRGB(255, 255, 255));
                    barBg->addView(barFill);
                    tile->addView(barBg);
                }

                std::string epId = ep.id;
                std::string epSub = formatSwitchEpisodeSub(ep);
                std::string focusInfo = makeFocusText(ep);

                tile->getFocusEvent()->subscribe([this, focusInfo](brls::View*) {
                    if (episodeFocusInfoLabel_) {
                        episodeFocusInfoLabel_->setText(focusInfo);
                    }
                });

                // A button: play immediately!
                tile->registerClickAction([this, epId, epSub](brls::View*) {
                    selectedItemId_ = epId;
                    selectedItemSubtitle_ = epSub;
                    playItemSource(epId, "", epSub);
                    return true;
                });

                // Y button: load sources for this episode and open the slide-over source drawer
                tile->registerAction(
                    "切换线路", brls::ControllerButton::BUTTON_Y,
                    [this, epId, epSub](brls::View*) {
                        loadSourcesForItem(epId, epSub);
                        openSourceDrawer();
                        return true;
                    },
                    false);

                row->addView(tile);
            }

            episodesListBox_->addView(row);
        }
        if (focusFirstEpisode && firstEpisodeView) {
            brls::Application::giveFocus(firstEpisodeView);
        }
        return;
    }

    // List View (for users who want full episode descriptions/durations)
    brls::View* firstListRow = nullptr;
    for (size_t idx = sliceStart; idx < sliceEnd; ++idx) {
        const PlayableItemDto& ep = *ordered[idx];
        auto* row = new brls::Box(brls::Axis::ROW);
        if (!firstListRow) firstListRow = row;
        row->setPadding(12, 16, 12, 16);
        row->setMarginBottom(8);
        row->setCornerRadius(12);
        row->setBackgroundColor(ep.id == selectedItemId_ ? nvgRGB(30, 30, 38) : theme::surfaceTile());
        row->setBorderColor(ep.id == selectedItemId_ ? nvgRGB(255, 255, 255) : nvgRGBA(0, 0, 0, 0));
        row->setBorderThickness(ep.id == selectedItemId_ ? 1.5f : 0.0f);
        row->setHideHighlightBackground(true);
        row->setAlignItems(brls::AlignItems::CENTER);
        row->setFocusable(true);
        row->setHighlightCornerRadius(12);

        std::string epPrefix = (ep.season_number == 0)
                                   ? ("SP" + std::to_string(ep.episode_number))
                                   : ("E" + std::to_string(ep.episode_number));
        auto* numBadge = makeBadge(epPrefix, nvgRGBA(255, 255, 255, 22), theme::text());
        numBadge->setMarginRight(14);
        row->addView(numBadge);

        auto* mid = new brls::Box(brls::Axis::COLUMN);
        mid->setGrow(1.0f);

        std::string epTitle = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
        auto* tLbl = new brls::Label();
        tLbl->setText(epTitle);
        tLbl->setFontSize(17);
        tLbl->setTextColor(theme::text());
        tLbl->setSingleLine(true);
        mid->addView(tLbl);

        std::string metaStr;
        if (ep.duration_ms > 0) metaStr += "时长 " + formatDurationMs(ep.duration_ms);
        if (ep.completed) {
            metaStr += (metaStr.empty() ? "" : "  •  ") + std::string("✓ 已看完");
        } else if (ep.position_ms > 0 && ep.duration_ms > 0) {
            int pct = static_cast<int>(std::min(100LL, ep.position_ms * 100LL / ep.duration_ms));
            metaStr += (metaStr.empty() ? "" : "  •  ") + std::string("已看 ") + std::to_string(pct) + "%";
        }
        if (ep.quark_cached) {
            metaStr += (metaStr.empty() ? "" : "  •  ") + std::string("⚡ 夸克秒播");
        }
        if (!metaStr.empty()) {
            auto* mLbl = new brls::Label();
            mLbl->setText(metaStr);
            mLbl->setFontSize(13);
            mLbl->setTextColor(ep.quark_cached ? theme::quarkGreen() : theme::muted());
            mLbl->setMarginTop(4);
            mid->addView(mLbl);
        }
        row->addView(mid);

        auto* playHint = new brls::Label();
        playHint->setText("A 播放 ▶");
        playHint->setFontSize(14);
        playHint->setTextColor(theme::textSecondary());
        playHint->setMarginLeft(12);
        row->addView(playHint);

        std::string epId = ep.id;
        std::string epSub = formatSwitchEpisodeSub(ep);
        std::string focusInfo = makeFocusText(ep);

        row->getFocusEvent()->subscribe([this, focusInfo](brls::View*) {
            if (episodeFocusInfoLabel_) episodeFocusInfoLabel_->setText(focusInfo);
        });
        row->registerClickAction([this, epId, epSub](brls::View*) {
            selectedItemId_ = epId;
            selectedItemSubtitle_ = epSub;
            playItemSource(epId, "", epSub);
            return true;
        });
        row->registerAction(
            "切换线路", brls::ControllerButton::BUTTON_Y,
            [this, epId, epSub](brls::View*) {
                loadSourcesForItem(epId, epSub);
                openSourceDrawer();
                return true;
            },
            false);

        episodesListBox_->addView(row);
    }
    if (focusFirstEpisode && firstListRow) {
        brls::Application::giveFocus(firstListRow);
    }
}

void ZfMediaDetailActivity::renderMovieArea() {
    if (!kindSectionBox_) return;
    kindSectionBox_->clearViews();

    auto* container = new brls::Box(brls::Axis::COLUMN);
    container->setBackground(brls::ViewBackground::NONE);

    auto* infoTitle = new brls::Label();
    infoTitle->setText("演职员与影片资料");
    infoTitle->setFontSize(20);
    infoTitle->setTextColor(theme::text());
    infoTitle->setMarginBottom(12);
    container->addView(infoTitle);

    std::string facts;
    if (detail_.runtime_minutes > 0) facts += "片长: " + std::to_string(detail_.runtime_minutes) + " 分钟";
    if (!detail_.studio.empty()) {
        if (!facts.empty()) facts += "   •   ";
        facts += "制作: " + detail_.studio;
    }
    if (!detail_.awards.empty()) {
        if (!facts.empty()) facts += "\n";
        facts += "奖项: " + detail_.awards;
    }
    if (!facts.empty()) {
        auto* fLbl = new brls::Label();
        fLbl->setText(facts);
        fLbl->setFontSize(15);
        fLbl->setTextColor(theme::muted());
        fLbl->setLineHeight(1.4f);
        fLbl->setMarginBottom(14);
        container->addView(fLbl);
    }

    if (!detail_.credits.empty()) {
        auto* hScroll = new ZfHScrollingFrame();
        hScroll->setHeight(96);
        auto* row = new brls::Box(brls::Axis::ROW);

        size_t maxCredits = std::min<size_t>(detail_.credits.size(), 16);
        for (size_t i = 0; i < maxCredits; ++i) {
            const auto& c = detail_.credits[i];
            auto* chip = new brls::Box(brls::Axis::COLUMN);
            chip->setWidth(180);
            chip->setPadding(12);
            chip->setMarginRight(12);
            chip->setCornerRadius(12);
            chip->setBackgroundColor(theme::surfaceTile());
            chip->setBorderThickness(0.0f);
            chip->setHideHighlightBackground(true);
            chip->setHighlightCornerRadius(12);
            chip->setFocusable(true);

            auto* nLbl = new brls::Label();
            nLbl->setText(c.name);
            nLbl->setFontSize(15);
            nLbl->setTextColor(theme::text());
            nLbl->setSingleLine(true);
            chip->addView(nLbl);

            std::string roleText = c.character_name.empty() ? c.role : (c.role + ": " + c.character_name);
            auto* rLbl = new brls::Label();
            rLbl->setText(roleText);
            rLbl->setFontSize(13);
            rLbl->setTextColor(theme::muted());
            rLbl->setSingleLine(true);
            rLbl->setMarginTop(4);
            chip->addView(rLbl);

            row->addView(chip);
        }
        hScroll->setContentView(row);
        container->addView(hScroll);
    }

    if (!detail_.platforms.empty()) {
        auto* pTitle = new brls::Label();
        pTitle->setText("正版流媒体平台");
        pTitle->setFontSize(16);
        pTitle->setTextColor(theme::text());
        pTitle->setMarginTop(14);
        pTitle->setMarginBottom(8);
        container->addView(pTitle);

        auto* pRow = new brls::Box(brls::Axis::ROW);
        for (size_t i = 0; i < std::min<size_t>(detail_.platforms.size(), 6); ++i) {
            const auto& p = detail_.platforms[i];
            pRow->addView(makeBadge(p.name + " (" + p.region + ")",
                                    nvgRGBA(110, 142, 251, 35), theme::accent()));
        }
        container->addView(pRow);
    }

    kindSectionBox_->addView(container);
}

void ZfMediaDetailActivity::playItemSource(const std::string& itemId,
                                           const std::string& sourceId,
                                           const std::string& episodeSubtitle) {
    resolveAndPlayItem(
        itemId,
        sourceId,
        detail_.title,
        episodeSubtitle,
        [this, life = lifetime()]() { if (!life.expired()) loadSourcesForItem(selectedItemId_, selectedItemSubtitle_, false); },
        latestSources_,
        detail_.isSeriesLike() ? items_ : MediaItemsResponse{},
        detail_.content_category);
}

void ZfMediaDetailActivity::toggleWatchlist() {
    bool removing = !detail_.watchlist_status.empty();
    std::string id = detail_.id;
    brls::async([this, life = lifetime(), id, removing]() {
        VoidResult res = removing
                             ? ZhenFlowApi::instance().removeWatchlist(id)
                             : ZhenFlowApi::instance().setWatchlist(id, "want_to_watch");
        brls::sync([this, life, res, removing]() {
            if (life.expired()) return;
            if (!res.ok) {
                brls::Application::notify("片单操作失败: " + res.error);
                return;
            }
            detail_.watchlist_status = removing ? "" : "want_to_watch";
            if (watchlistBtn_) {
                watchlistBtn_->setText(removing ? "+ 加入片单" : "✓ 已在片单");
            }
            brls::Application::notify(removing ? "已从片单移除" : "已加入我的片单");
        });
    });
}

// ============================================================================
// ZfMainActivity
// ============================================================================

namespace {

int findAnchorIndex(const std::vector<brls::View*>& anchors, brls::View* currentFocus) {
    if (anchors.empty() || !currentFocus) return -1;
    for (size_t i = 0; i < anchors.size(); ++i) {
        brls::View* anchor = anchors[i];
        if (!anchor) continue;
        brls::View* rowParent = anchor->getParent();
        for (brls::View* v = currentFocus; v != nullptr; v = v->getParent()) {
            if (v == anchor || (rowParent && v == rowParent)) {
                return static_cast<int>(i);
            }
        }
    }
    return -1;
}

void moveFocusOutOf(brls::View* container, brls::View* fallback, bool* wasInsideOut = nullptr) {
    bool inside = false;
    for (auto* v = brls::Application::getCurrentFocus(); v; v = v->getParent()) {
        if (v == container) {
            inside = true;
            if (fallback) brls::Application::giveFocus(fallback);
            break;
        }
    }
    if (wasInsideOut) *wasInsideOut = inside;
}

}  // namespace

ZfMainActivity::ZfMainActivity(int initialTab, const std::string& initialSearchQuery)
    : initialTab_(initialTab >= 4 ? 3 : std::clamp(initialTab, 0, 3)),
      activeTabIdx_(initialTab >= 4 ? 3 : std::clamp(initialTab, 0, 3)),
      searchQuery_(initialSearchQuery),
      profileSectionMode_(initialTab == 4 ? 1 : 0) {
    tabCtrl_.activeTab = activeTabIdx_;
    tabCtrl_.visualTab = activeTabIdx_;
}

brls::View* ZfMainActivity::createContentView() {
    auto* root = new ZfMainShellRoot(
        reinterpret_cast<brls::View**>(&tabContentHost_),
        reinterpret_cast<brls::View**>(&topNavBar_),
        &transitionSink_,
        [this]() -> brls::View* {
            // User explicitly navigated UP into top nav: cancel any pending auto-focus into content.
            pendingFocusToContent_ = false;
            int idx = tabCtrl_.visualTab;
            if (idx >= 0 && static_cast<size_t>(idx) < navTabButtons_.size()) {
                return navTabButtons_[static_cast<size_t>(idx)];
            }
            return navTabButtons_.empty() ? nullptr : static_cast<brls::View*>(navTabButtons_[0]);
        },
        [this]() -> brls::View* {
            // If user pressed DOWN from top nav while a debounced tab switch is pending, commit immediately.
            if (tabCtrl_.pendingCommit) {
                flushPendingTabCommit(true);
            }
            return resolveActiveTabFirstFocus();
        });
    root->setBackgroundColor(theme::bg());
    requestCursorSoftEmerge_ = [root]() { root->requestSoftEmerge(); };
    startPageTransition_ = [root](int dir) { root->startPageTransition(dir); };

    // Silent off-flow focus sink used during tab swaps / async loads so focus never flashes top nav.
    transitionSink_ = new ZfFocusSink();
    transitionSink_->setPositionType(brls::PositionType::ABSOLUTE);
    transitionSink_->setPositionTop(0);
    transitionSink_->setPositionLeft(0);
    root->addView(transitionSink_);

    // 1. Full-bleed tab viewport (1280px wide — zero 168px sidebar!)
    tabContentHost_ = new brls::Box(brls::Axis::COLUMN);
    tabContentHost_->setGrow(1.0f);
    root->addView(tabContentHost_);

    // 2. Ultra-quiet bottom hint strip (zero divider line)
    auto* hintBar = new brls::Box(brls::Axis::ROW);
    hintBar->setHeight(32);
    hintBar->setPadding(0, 48, 6, 48);
    hintBar->setAlignItems(brls::AlignItems::CENTER);
    hintBar->setJustifyContent(brls::JustifyContent::CENTER);
    hintBar->setBackgroundColor(theme::bg());

    bottomHintLabel_ = new brls::Label();
    bottomHintLabel_->setText("A 播放    X 换一批    Y 展开全部    ZL/ZR 切栏    − 搜索");
    bottomHintLabel_->setFontSize(13);
    bottomHintLabel_->setTextColor(nvgRGB(118, 118, 126));
    bottomHintLabel_->setSingleLine(true);
    hintBar->addView(bottomHintLabel_);
    root->addView(hintBar);

    // 3. Floating Top Navigation Overlay (transparent over Hero backdrop, gentle vignette mask when scrolled)
    topNavBar_ = new ZfSpatialBox(brls::Axis::ROW);
    topNavBar_->setPositionType(brls::PositionType::ABSOLUTE);
    topNavBar_->setPositionTop(0);
    topNavBar_->setPositionLeft(0);
    topNavBar_->setPositionRight(0);
    topNavBar_->setHeight(70);
    topNavBar_->setPadding(14, 48, 6, 48);
    topNavBar_->setAlignItems(brls::AlignItems::CENTER);
    topNavBar_->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

    auto* navScrim = new ZfGradientScrim(ZfGradientScrim::Mode::PlayerTopVignette);
    navScrim->setPositionType(brls::PositionType::ABSOLUTE);
    navScrim->setPositionTop(0);
    navScrim->setPositionLeft(0);
    navScrim->setPositionRight(0);
    navScrim->setPositionBottom(0);
    topNavBar_->addView(navScrim);

    navRow_ = new ZfLiquidNavRow(&navTabButtons_);

    // Visible ZL keycap badge on left of tabs
    auto* zlBadge = makeKeycapBadge("ZL");
    zlBadge->setMarginRight(12);
    navRow_->addView(zlBadge);

    static const char* kNavNames[4] = {"首页", "影视库", "搜索", "我的"};
    navTabButtons_.clear();
    for (int i = 0; i < 4; ++i) {
        auto* tabBtn = new ZfPillButton(kNavNames[i], ZfPillButton::Style::NavTab, 38.0f);
        tabBtn->setMarginRight(i < 3 ? 10.0f : 12.0f);

        // Moving cursor onto a tab pill glides the liquid capsule immediately and switches
        // tabs with 120ms rapid-scan debounce while keeping focus calmly on the top nav pill.
        tabBtn->getFocusEvent()->subscribe([this, i](brls::View* view) {
            if (suppressNavFocusSwitch_) return;
            pendingFocusToContent_ = false;
            if (tabCtrl_.visualTab == i) return;
            brls::sync([this, life = lifetime(), i, view]() {
                if (life.expired() || suppressNavFocusSwitch_) return;
                if (brls::Application::getCurrentFocus() == view && tabCtrl_.visualTab != i) {
                    uint64_t seq = tabCtrl_.requestDirect(i, true, false);
                    updateTopNavVisuals();
                    if (tabCtrl_.pendingCommit) {
                        scheduleDebouncedTabCommit(seq);
                    } else {
                        cancelPendingTabDebounce();
                    }
                }
            });
        });

        // Clicking A on a tab pill commits immediately (if pending) and enters its first item.
        tabBtn->registerClickAction([this, i](brls::View*) {
            if (tabCtrl_.activeTab != i || tabCtrl_.pendingCommit) {
                int dir = cursor::TabSwitchController::shortestDirection(tabCtrl_.activeTab, i);
                activateTab(i, true, dir);
            } else {
                focusActiveTabContent();
            }
            return true;
        });
        navTabButtons_.push_back(tabBtn);
        navRow_->addView(tabBtn);
    }

    // Visible ZR keycap badge on right of tabs
    auto* zrBadge = makeKeycapBadge("ZR");
    navRow_->addView(zrBadge);

    topNavBar_->addView(navRow_);
    topNavBar_->addView(new ZfTopStatusCluster());
    root->addView(topNavBar_);

    // Pressing B on the main shell confirms exit instead of popping back to startup OTA/Login.
    root->registerAction("退出", brls::BUTTON_B, [](brls::View*) {
        auto* dialog = new brls::Dialog("确定要退出 ZhenFlow 吗？");
        dialog->addButton("取消", []() {});
        dialog->addButton("退出应用", []() { brls::Application::quit(); });
        dialog->open();
        return true;
    }, false, false, brls::SOUND_BACK);

    return root;
}

void ZfMainActivity::willDisappear(bool resetState) {
    cancelPendingTabDebounce();
    resetTabTransientState();
    ZfActivity::willDisappear(resetState);
}

void ZfMainActivity::resetTabTransientState() {
    // Cancel all in-flight HTTP & async UI tasks belonging to the departing tab.
    tabRequest_.reset();
    discoverRequest_.reset();
    searchRequest_.reset();
    activeTabFirstFocus_ = nullptr;
    homeScroll_ = nullptr;
    libraryScroll_ = nullptr;
    homeRowAnchors_.clear();
    homeRowTargets_.clear();
    homeHeroCards_.clear();
    homeHeroIdx_ = 0;
    homeHeroBackdrop_ = nullptr;
    homeHeroEyebrow_ = nullptr;
    homeHeroTitle_ = nullptr;
    homeHeroMeta_ = nullptr;
    homeHeroPlayBtn_ = nullptr;
    homeHeroDetailBtn_ = nullptr;
    homeHeroWatchlistBtn_ = nullptr;
    homeHeroShuffleBtn_ = nullptr;
    librarySectionAnchors_.clear();
}

bool ZfMainActivity::isFocusInTopNav() const {
    return topNavBar_ && ZfGlidingCursorRenderer::isDescendantOf(brls::Application::getCurrentFocus(), topNavBar_);
}

void ZfMainActivity::cancelPendingTabDebounce() {
    if (hasTabDebounce_) {
        brls::cancelDelay(tabDebounceHandle_);
        hasTabDebounce_ = false;
        tabDebounceHandle_ = 0;
    }
}

void ZfMainActivity::scheduleDebouncedTabCommit(uint64_t seq) {
    cancelPendingTabDebounce();
    hasTabDebounce_ = true;
    tabDebounceHandle_ = brls::delay(cursor::TabSwitchController::kDebounceMs, [this, life = lifetime(), seq]() {
        if (life.expired()) return;
        hasTabDebounce_ = false;
        tabDebounceHandle_ = 0;
        if (!tabCtrl_.shouldCommit(seq)) return;
        int target = tabCtrl_.visualTab;
        int dir = tabCtrl_.pendingDirection;
        bool moveToContent = tabCtrl_.pendingMoveToContent && !isFocusInTopNav();
        activateTab(target, moveToContent, dir);
    });
}

void ZfMainActivity::flushPendingTabCommit(bool moveFocusToContent) {
    if (!tabCtrl_.pendingCommit) return;
    int target = tabCtrl_.visualTab;
    int dir = tabCtrl_.pendingDirection;
    cancelPendingTabDebounce();
    activateTab(target, moveFocusToContent, dir);
}

brls::View* ZfMainActivity::resolveActiveTabFirstFocus() {
    if (activeTabFirstFocus_ && activeTabFirstFocus_->getParent() != nullptr &&
        activeTabFirstFocus_->isFocusable()) {
        return activeTabFirstFocus_;
    }
    if (activeTabIdx_ == 0 && homeHeroPlayBtn_ && homeHeroPlayBtn_->getParent() != nullptr) {
        return homeHeroPlayBtn_;
    }
    if (tabContentHost_) {
        if (auto* def = tabContentHost_->getDefaultFocus()) {
            return def;
        }
    }
    return nullptr;
}

void ZfMainActivity::focusActiveTabContent() {
    if (tabCtrl_.pendingCommit) {
        flushPendingTabCommit(true);
        return;
    }
    if (auto* target = resolveActiveTabFirstFocus()) {
        pendingFocusToContent_ = false;
        brls::Application::giveFocus(target);
    } else {
        // Async tab still loading: auto-focus first item once its data arrives.
        pendingFocusToContent_ = true;
    }
}

void ZfMainActivity::updateTopNavVisuals() {
    const int vis = tabCtrl_.visualTab;
    if (navRow_) {
        navRow_->setTargetTab(vis);
    }
    for (size_t i = 0; i < navTabButtons_.size(); ++i) {
        if (navTabButtons_[i]) {
            navTabButtons_[i]->setActive(static_cast<int>(i) == vis);
        }
    }
    if (bottomHintLabel_) {
        switch (vis) {
            case 0:
                bottomHintLabel_->setText("A 播放/详情    X 换一批    Y 展开全部    ZL/ZR 切栏    − 搜索");
                break;
            case 1:
                bottomHintLabel_->setText("A 详情/筛选    L/R 翻页    X 切大类    Y 切排序    ZL/ZR 切栏");
                break;
            case 2:
                bottomHintLabel_->setText("A 输入/打开    L 退格    R 跳结果    X 中文键盘    Y 清空");
                break;
            default:
                bottomHintLabel_->setText("A 续播/打开    Y 移出片单    X 刷新    ZL/ZR 切栏");
                break;
        }
    }
}

void ZfMainActivity::activateTab(int idx, bool moveFocusToContent, int transitionDir) {
    if (!tabContentHost_) return;
    cancelPendingTabDebounce();
    int clamped = cursor::TabSwitchController::wrapTab(idx);
    activeTabIdx_ = clamped;
    tabCtrl_.activeTab = clamped;
    tabCtrl_.visualTab = clamped;
    tabCtrl_.markCommitted();
    tabGeneration_++;
    resetTabTransientState();
    tabRequest_ = std::make_shared<int>(0);
    pendingFocusToContent_ = moveFocusToContent;
    updateTopNavVisuals();

    brls::View* safeNavBtn =
        (!navTabButtons_.empty() && clamped < static_cast<int>(navTabButtons_.size()))
            ? static_cast<brls::View*>(navTabButtons_[static_cast<size_t>(clamped)])
            : getContentView();
    brls::View* fallbackFocus =
        (moveFocusToContent && transitionSink_) ? static_cast<brls::View*>(transitionSink_) : safeNavBtn;

    if (moveFocusToContent && requestCursorSoftEmerge_) {
        requestCursorSoftEmerge_();
    }
    suppressNavFocusSwitch_ = true;
    moveFocusOutOf(tabContentHost_, fallbackFocus);
    suppressNavFocusSwitch_ = false;
    // Immediately cancel poster downloads & release Deko3D GPU textures of the departing tab
    // before scheduling view destruction, preventing GPU pool exhaustion under rapid ZL/ZR.
    ZfImage::releaseSubtree(tabContentHost_);
    tabContentHost_->clearViews();

    if (startPageTransition_ && (transitionDir != 0 || tabGeneration_ > 1)) {
        startPageTransition_(transitionDir);
    }

    brls::View* page = nullptr;
    switch (clamped) {
        case 0: page = buildHomeTab(); break;
        case 1: page = buildDiscoverTab(); break;
        case 2: page = buildSearchTab(); break;
        default: page = buildProfileTab(); break;
    }
    if (page) {
        page->setGrow(1.0f);
        tabContentHost_->addView(page);
    }

    if (moveFocusToContent && page) {
        uint64_t gen = tabGeneration_;
        brls::sync([this, life = lifetime(), gen]() {
            if (life.expired() || gen != tabGeneration_ || isFocusInTopNav()) return;
            if (auto* target = resolveActiveTabFirstFocus()) {
                // Keep pendingFocusToContent_=true if target is only a loading ZfFocusSink so
                // real content takes over smoothly once async data arrives.
                if (dynamic_cast<ZfFocusSink*>(target) == nullptr) {
                    pendingFocusToContent_ = false;
                    if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
                }
                brls::Application::giveFocus(target);
            }
        });
    } else if (safeNavBtn && brls::Application::getCurrentFocus() != safeNavBtn) {
        suppressNavFocusSwitch_ = true;
        brls::Application::giveFocus(safeNavBtn);
        suppressNavFocusSwitch_ = false;
    }
}

void ZfMainActivity::focusTabSafe(int idx) {
    int clamped = cursor::TabSwitchController::wrapTab(idx);
    int dir = cursor::TabSwitchController::shortestDirection(tabCtrl_.visualTab, clamped);
    brls::sync([this, life = lifetime(), clamped, dir]() {
        if (life.expired()) return;
        activateTab(clamped, true, dir);
    });
}

void ZfMainActivity::switchTabByDelta(int delta) {
    const bool inTopNav = isFocusInTopNav();
    const uint64_t seq = tabCtrl_.requestStep(delta, inTopNav);
    updateTopNavVisuals();

    if (inTopNav) {
        // Already browsing top nav: glide focus horizontally along top nav pills,
        // never auto-dropping into content until the user presses DOWN or A.
        pendingFocusToContent_ = false;
        if (tabCtrl_.visualTab >= 0 &&
            static_cast<size_t>(tabCtrl_.visualTab) < navTabButtons_.size()) {
            suppressNavFocusSwitch_ = true;
            brls::Application::giveFocus(navTabButtons_[static_cast<size_t>(tabCtrl_.visualTab)]);
            suppressNavFocusSwitch_ = false;
        }
    } else {
        // In content area (Scheme 1): liquid top-nav pill slides immediately to confirm
        // the step; content focus stays calm (never flashing up to top nav) and softly
        // emerges in place once rapid ZL/ZR tapping settles (120ms debounce).
        if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
    }

    if (tabCtrl_.pendingCommit) {
        scheduleDebouncedTabCommit(seq);
    } else {
        cancelPendingTabDebounce();
    }
}

void ZfMainActivity::onContentAvailable() {
    if (auto* root = getContentView()) {
        root->registerAction("上栏", brls::BUTTON_LT, [this](brls::View*) {
            switchTabByDelta(-1);
            return true;
        }, true, false, brls::SOUND_FOCUS_SIDEBAR);

        root->registerAction("切栏", brls::BUTTON_RT, [this](brls::View*) {
            switchTabByDelta(1);
            return true;
        }, false, false, brls::SOUND_FOCUS_SIDEBAR);

        root->registerAction("搜索", brls::BUTTON_BACK, [this](brls::View*) {
            if (tabCtrl_.visualTab != 2) {
                focusTabSafe(2);
            }
            return true;
        }, true, false, brls::SOUND_CLICK);
    }

    activateTab(initialTab_, true, 0);
}

brls::View* ZfMainActivity::buildHomeTab() {
    activeTabIdx_ = 0;
    searchRequest_.reset();
    homeRowAnchors_.clear();
    homeRowTargets_.clear();
    homeHeroCards_.clear();
    homeHeroIdx_ = 0;
    homeHeroBackdrop_ = nullptr;
    homeHeroEyebrow_ = nullptr;
    homeHeroTitle_ = nullptr;
    homeHeroMeta_ = nullptr;
    homeHeroPlayBtn_ = nullptr;
    homeHeroDetailBtn_ = nullptr;
    homeHeroWatchlistBtn_ = nullptr;
    homeHeroShuffleBtn_ = nullptr;
    homeSnapshotRendered_ = false;

    auto* scroll = new ZfScrollingFrame();
    homeScroll_ = scroll;

    auto* container = new ZfSpatialBox(brls::Axis::COLUMN);
    container->setPadding(0, 0, 28, 0);

    auto* loadingWrap = new ZfSpatialBox(brls::Axis::COLUMN);
    loadingWrap->setPadding(96, 48, 24, 48);
    auto* loadingSink = new ZfFocusSink();
    loadingWrap->addView(loadingSink);
    auto* loading = new brls::Label();
    loading->setText("正在同步 ZhenFlow 首页推荐...");
    loading->setFontSize(18);
    loading->setTextColor(theme::muted());
    loadingWrap->addView(loading);
    container->addView(loadingWrap);
    activeTabFirstFocus_ = loadingSink;

    scroll->setContentView(container);

    scroll->registerAction("上行", brls::BUTTON_LB, [this, scroll](brls::View*) {
        if (homeRowAnchors_.empty()) return true;
        int cur = findAnchorIndex(homeRowAnchors_, brls::Application::getCurrentFocus());
        int target = (cur <= 0) ? 0 : shortcuts::jumpListIndex(cur, -1, static_cast<int>(homeRowAnchors_.size()));
        if (target == 0) scroll->setContentOffsetY(0.0f, true);
        brls::Application::giveFocus(homeRowAnchors_[static_cast<size_t>(target)]);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("下行", brls::BUTTON_RB, [this](brls::View*) {
        if (homeRowAnchors_.empty()) return true;
        int cur = findAnchorIndex(homeRowAnchors_, brls::Application::getCurrentFocus());
        int target = (cur < 0) ? 0 : shortcuts::jumpListIndex(cur, 1, static_cast<int>(homeRowAnchors_.size()));
        brls::Application::giveFocus(homeRowAnchors_[static_cast<size_t>(target)]);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("换批", brls::BUTTON_X, [this, life = lifetime(), container, expectedGen = tabGeneration_, tabToken = std::weak_ptr<void>(tabRequest_)](brls::View*) {
        brls::Application::notify("正在为你换一批今日精选...");
        brls::sync([this, life, container, expectedGen, tabToken]() {
            if (life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                !container->getParent() || (container->deletionToken && *container->deletionToken)) return;
            reloadHomeTab(container, true);
        });
        return true;
    }, false, false, brls::SOUND_CLICK);

    scroll->registerAction("展开全部", brls::BUTTON_Y, [this](brls::View*) {
        int cur = findAnchorIndex(homeRowAnchors_, brls::Application::getCurrentFocus());
        if (cur >= 0 && static_cast<size_t>(cur) < homeRowTargets_.size()) {
            const auto& t = homeRowTargets_[static_cast<size_t>(cur)];
            if (t.openLibraryTab) {
                profileSectionMode_ = 0;
                focusTabSafe(3);
                return true;
            }
            if (!t.sectionKey.empty()) {
                brls::Application::pushActivity(new RecommendationActivity(t.sectionKey, t.title));
                return true;
            }
        }
        for (const auto& t : homeRowTargets_) {
            if (!t.sectionKey.empty()) {
                brls::Application::pushActivity(new RecommendationActivity(t.sectionKey, t.title));
                return true;
            }
        }
        brls::Application::pushActivity(new RecommendationActivity("global_trending_movies", "近期热门电影"));
        return true;
    }, false, false, brls::SOUND_CLICK);

    scroll->registerAction("回顶", brls::BUTTON_START, [this, scroll](brls::View*) {
        scroll->setContentOffsetY(0.0f, true);
        if (homeHeroPlayBtn_) {
            brls::Application::giveFocus(homeHeroPlayBtn_);
        } else if (!homeRowAnchors_.empty()) {
            brls::Application::giveFocus(homeRowAnchors_[0]);
        }
        return true;
    }, true, false, brls::SOUND_FOCUS_CHANGE);

    // Stale-While-Revalidate: render local Home snapshot at 0ms for instant cold start,
    // while silently refreshing fresh Home recommendations in the background.
    if (auto cachedHome = ZhenFlowApi::instance().loadCachedHomeSnapshot();
        cachedHome && (!cachedHome->sections.empty() || !cachedHome->continue_watching.empty())) {
        homeSnapshotRendered_ = true;
        populateHomeTab(container, *cachedHome, false);
    }

    reloadHomeTab(container, false);
    return scroll;
}

void ZfMainActivity::applyHomeHero(size_t idx) {
    if (homeHeroCards_.empty()) return;
    homeHeroIdx_ = idx % homeHeroCards_.size();
    const auto& hero = homeHeroCards_[homeHeroIdx_];

    if (homeHeroBackdrop_) {
        homeHeroBackdrop_->loadUrl(hero.backdrop_url, hero.poster_url);
    }
    if (homeHeroEyebrow_) {
        std::string eye = "今日精选";
        if (!hero.genres.empty()) {
            eye += " · " + joinStrings(hero.genres, " / ", 2);
        }
        homeHeroEyebrow_->setText(eye);
    }
    if (homeHeroTitle_) {
        homeHeroTitle_->setText(hero.title);
    }
    if (homeHeroMeta_) {
        std::string meta;
        auto addPart = [&meta](const std::string& p) {
            if (p.empty()) return;
            if (!meta.empty()) meta += "  ·  ";
            meta += p;
        };
        if (hero.release_year > 0) addPart(std::to_string(hero.release_year));
        double rating = hero.bestRating();
        if (rating > 0.0) {
            char rb[24];
            std::snprintf(rb, sizeof(rb), "豆瓣 %.1f", rating);
            addPart(rb);
        }
        if (hero.quark_source_count > 0) addPart("1080P 极速");
        if (meta.empty()) addPart(hero.kind == "movie" ? "热门电影" : "热门剧集");
        homeHeroMeta_->setText(meta);
    }
    if (homeHeroWatchlistBtn_) {
        homeHeroWatchlistBtn_->setText("+ 片单");
    }
}

void ZfMainActivity::playHeroMedia(const MediaCard& card) {
    if (card.id.empty()) return;
    brls::Application::notify("正在准备播放《" + card.title + "》...");
    MediaCard cardCopy = card;
    brls::async([this, life = lifetime(), cardCopy]() {
        auto detailRes = ZhenFlowApi::instance().getMediaDetail(cardCopy.id);
        auto itemsRes = ZhenFlowApi::instance().getMediaItems(cardCopy.id);
        brls::sync([life, cardCopy, detailRes, itemsRes]() mutable {
            if (life.expired()) return;
            if (!detailRes.ok || !itemsRes.ok) {
                brls::Application::pushActivity(new ZfMediaDetailActivity(cardCopy.id, cardCopy));
                return;
            }
            const auto& detail = detailRes.data;
            const auto& items = itemsRes.data;
            std::string targetItemId;
            std::string epSub;
            if (detail.has_continue && !detail.continue_state.item_id.empty()) {
                targetItemId = detail.continue_state.item_id;
                if (detail.isSeriesLike() && detail.continue_state.episode_number > 0) {
                    epSub = "S" + std::to_string(std::max(1, detail.continue_state.season_number)) +
                            "E" + std::to_string(detail.continue_state.episode_number);
                }
            }
            if (targetItemId.empty()) {
                if (detail.isSeriesLike()) {
                    for (const auto& sg : items.seasons) {
                        if (!sg.items.empty()) {
                            targetItemId = sg.items[0].id;
                            epSub = formatSwitchEpisodeSub(sg.items[0]);
                            break;
                        }
                    }
                    if (targetItemId.empty() && !items.specials.empty()) {
                        targetItemId = items.specials[0].id;
                        epSub = formatSwitchEpisodeSub(items.specials[0]);
                    }
                } else {
                    if (!detail.default_item_id.empty()) {
                        targetItemId = detail.default_item_id;
                    } else if (!items.seasons.empty() && !items.seasons[0].items.empty()) {
                        targetItemId = items.seasons[0].items[0].id;
                    } else if (!items.specials.empty()) {
                        targetItemId = items.specials[0].id;
                    }
                }
            }
            if (targetItemId.empty()) {
                brls::Application::pushActivity(new ZfMediaDetailActivity(cardCopy.id, cardCopy));
                return;
            }
            resolveAndPlayItem(
                targetItemId,
                "",
                detail.title.empty() ? cardCopy.title : detail.title,
                epSub,
                nullptr,
                {},
                detail.isSeriesLike() ? items : MediaItemsResponse{},
                detail.content_category);
        });
    });
}

void ZfMainActivity::playContinueWatchingItem(const ContinueWatchingItem& cw) {
    if (cw.item_id.empty()) {
        if (!cw.media_id.empty()) {
            MediaCard preview;
            preview.id = cw.media_id;
            preview.title = cw.title;
            preview.kind = cw.kind;
            preview.content_category = cw.content_category;
            preview.poster_url = cw.poster_url;
            preview.backdrop_url = cw.backdrop_url;
            brls::Application::pushActivity(new ZfMediaDetailActivity(cw.media_id, std::move(preview)));
        }
        return;
    }
    const bool isSeries = (cw.kind != "movie");
    std::string epSub = isSeries
                            ? ("S" + std::to_string(std::max(1, cw.season_number)) +
                               "E" + std::to_string(std::max(1, cw.episode_number)) +
                               (cw.item_title.empty() ? "" : (" " + cw.item_title)))
                            : "";
    if (!isSeries || cw.media_id.empty()) {
        resolveAndPlayItem(cw.item_id, "", cw.title, epSub, nullptr, {}, {}, cw.content_category);
        return;
    }
    brls::Application::notify("正在续播《" + cw.title + "》...");
    brls::async([life = lifetime(), cw, epSub]() {
        auto itemsRes = ZhenFlowApi::instance().getMediaItems(cw.media_id);
        brls::sync([life, cw, epSub, itemsRes]() mutable {
            if (life.expired()) return;
            resolveAndPlayItem(
                cw.item_id,
                "",
                cw.title,
                epSub,
                nullptr,
                {},
                itemsRes.ok ? std::move(itemsRes.data) : MediaItemsResponse{},
                cw.content_category);
        });
    });
}

void ZfMainActivity::playHistoryEntry(const WatchHistoryEntry& h) {
    if (h.item_id.empty()) {
        if (!h.media_id.empty()) {
            MediaCard preview;
            preview.id = h.media_id;
            preview.title = h.media_title;
            preview.kind = h.kind;
            preview.poster_url = h.poster_url;
            brls::Application::pushActivity(new ZfMediaDetailActivity(h.media_id, std::move(preview)));
        }
        return;
    }
    const bool isSeries = (h.kind != "movie");
    std::string epSub = isSeries
                            ? ("S" + std::to_string(std::max(1, h.season_number)) +
                               "E" + std::to_string(std::max(1, h.episode_number)) +
                               (h.item_title.empty() ? "" : (" " + h.item_title)))
                            : "";
    if (!isSeries || h.media_id.empty()) {
        resolveAndPlayItem(h.item_id, "", h.media_title, epSub);
        return;
    }
    brls::Application::notify("正在续播《" + h.media_title + "》...");
    brls::async([life = lifetime(), h, epSub]() {
        auto itemsRes = ZhenFlowApi::instance().getMediaItems(h.media_id);
        brls::sync([life, h, epSub, itemsRes]() mutable {
            if (life.expired()) return;
            resolveAndPlayItem(
                h.item_id,
                "",
                h.media_title,
                epSub,
                nullptr,
                {},
                itemsRes.ok ? std::move(itemsRes.data) : MediaItemsResponse{},
                "");
        });
    });
}

void ZfMainActivity::reloadHomeTab(brls::Box* container, bool moveFocus) {
    if (!container) return;
    if (!tabRequest_) tabRequest_ = std::make_shared<int>(0);
    std::weak_ptr<void> tabToken = tabRequest_;
    const uint64_t expectedGen = tabGeneration_;
    container->ptrLock();
    brls::async([this, life = lifetime(), tabToken, expectedGen, container, moveFocus]() {
        ApiResult<HomeResponse> res{};
        if (!tabToken.expired() && !life.expired()) {
            res = ZhenFlowApi::instance().getHome("US", "zh-CN", tabToken);
        }
        brls::sync([this, life, tabToken, expectedGen, container, moveFocus, res]() {
            bool dead = life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                        !container->getParent() || (container->deletionToken && *container->deletionToken);
            container->ptrUnlock();
            if (dead) return;
            if (!res.ok) {
                if (homeSnapshotRendered_) {
                    return;
                }
                bool focusWasInside = false;
                moveFocusOutOf(container, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView(), &focusWasInside);
                ZfImage::releaseSubtree(container);
                container->clearViews();
                auto* errWrap = new ZfSpatialBox(brls::Axis::COLUMN);
                errWrap->setPadding(96, 48, 24, 48);
                auto* err = new brls::Label();
                err->setText("首页加载失败: " + res.error);
                err->setFontSize(18);
                err->setTextColor(theme::warn());
                err->setMarginBottom(16);
                errWrap->addView(err);
                auto* retryBtn = new ZfPillButton("重新加载", ZfPillButton::Style::Glass, 42.0f);
                retryBtn->registerClickAction([this, container](brls::View*) {
                    homeSnapshotRendered_ = false;
                    reloadHomeTab(container, true);
                    return true;
                });
                errWrap->addView(retryBtn);
                container->addView(errWrap);
                activeTabFirstFocus_ = retryBtn;
                if (cursor::TabSwitchController::shouldAsyncAutoFocus(
                        pendingFocusToContent_, moveFocus, focusWasInside, isFocusInTopNav())) {
                    pendingFocusToContent_ = false;
                    if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
                    brls::Application::giveFocus(retryBtn);
                }
                return;
            }
            auto freshHot = prefs::extractHotSearchTitles(res.data, 8);
            if (!freshHot.empty()) searchHotTitles_ = std::move(freshHot);
            if (homeSnapshotRendered_ && !moveFocus && homeScroll_ && homeScroll_->getContentOffsetY() > 24.0f) {
                return;
            }
            homeSnapshotRendered_ = true;
            populateHomeTab(container, res.data, moveFocus);
        });
    });
}

void ZfMainActivity::populateHomeTab(brls::Box* container, const HomeResponse& home, bool refocus) {
    bool focusWasInside = false;
    moveFocusOutOf(container, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView(), &focusWasInside);
    ZfImage::releaseSubtree(container);
    container->clearViews();
    homeRowAnchors_.clear();
    homeRowTargets_.clear();
    homeHeroCards_.clear();
    homeHeroBackdrop_ = nullptr;
    homeHeroEyebrow_ = nullptr;
    homeHeroTitle_ = nullptr;
    homeHeroMeta_ = nullptr;
    homeHeroPlayBtn_ = nullptr;
    homeHeroDetailBtn_ = nullptr;
    homeHeroWatchlistBtn_ = nullptr;
    homeHeroShuffleBtn_ = nullptr;
    brls::View* firstCardFocus = nullptr;

    auto hotTitles = prefs::extractHotSearchTitles(home, 8);
    if (!hotTitles.empty()) searchHotTitles_ = std::move(hotTitles);

    // 1. Full-Bleed Cinema Hero Stage (Steve Jobs / Apple TV+ edge-to-edge backdrop)
    const HomeSection* hotRandom = nullptr;
    for (const auto& sec : home.sections) {
        if (sec.key == "hot_random_movies" && !sec.items.empty()) {
            hotRandom = &sec;
            break;
        }
    }
    if (hotRandom) {
        homeHeroCards_ = hotRandom->items;
    } else {
        for (const auto& sec : home.sections) {
            if (!sec.items.empty()) {
                homeHeroCards_ = sec.items;
                break;
            }
        }
    }

    if (!homeHeroCards_.empty()) {
        auto* heroStage = new brls::Box(brls::Axis::COLUMN);
        heroStage->setHeight(412);
        heroStage->setMarginBottom(4);

        homeHeroBackdrop_ = new ZfImage();
        homeHeroBackdrop_->setPositionType(brls::PositionType::ABSOLUTE);
        homeHeroBackdrop_->setPositionTop(0);
        homeHeroBackdrop_->setPositionLeft(0);
        homeHeroBackdrop_->setPositionRight(0);
        homeHeroBackdrop_->setPositionBottom(0);
        homeHeroBackdrop_->setCornerRadius(0.0f);
        homeHeroBackdrop_->setScalingType(brls::ImageScalingType::FILL);
        heroStage->addView(homeHeroBackdrop_);

        auto* heroScrim = new ZfGradientScrim(ZfGradientScrim::Mode::HeroStage);
        heroScrim->setPositionType(brls::PositionType::ABSOLUTE);
        heroScrim->setPositionTop(0);
        heroScrim->setPositionLeft(0);
        heroScrim->setPositionRight(0);
        heroScrim->setPositionBottom(0);
        heroStage->addView(heroScrim);

        auto* heroContent = new ZfSpatialBox(brls::Axis::COLUMN);
        heroContent->setPadding(128, 48, 28, 48);
        heroContent->setMaxWidth(680);

        homeHeroEyebrow_ = new brls::Label();
        homeHeroEyebrow_->setFontSize(15);
        homeHeroEyebrow_->setTextColor(nvgRGB(210, 204, 194));
        homeHeroEyebrow_->setSingleLine(true);
        homeHeroEyebrow_->setMarginBottom(8);
        heroContent->addView(homeHeroEyebrow_);

        homeHeroTitle_ = new brls::Label();
        homeHeroTitle_->setFontSize(42);
        homeHeroTitle_->setTextColor(nvgRGB(255, 255, 255));
        homeHeroTitle_->setSingleLine(true);
        homeHeroTitle_->setMarginBottom(10);
        heroContent->addView(homeHeroTitle_);

        homeHeroMeta_ = new brls::Label();
        homeHeroMeta_->setFontSize(15);
        homeHeroMeta_->setTextColor(theme::textSecondary());
        homeHeroMeta_->setSingleLine(true);
        homeHeroMeta_->setMarginBottom(24);
        heroContent->addView(homeHeroMeta_);

        auto* ctaRow = new ZfSpatialBox(brls::Axis::ROW);
        ctaRow->setAlignItems(brls::AlignItems::CENTER);

        homeHeroPlayBtn_ = new ZfPillButton("▶ 立即播放", ZfPillButton::Style::Primary, 46.0f);
        homeHeroPlayBtn_->setMarginRight(12);
        homeHeroPlayBtn_->registerClickAction([this](brls::View*) {
            if (homeHeroIdx_ < homeHeroCards_.size()) {
                playHeroMedia(homeHeroCards_[homeHeroIdx_]);
            }
            return true;
        });
        ctaRow->addView(homeHeroPlayBtn_);

        homeHeroDetailBtn_ = new ZfPillButton("查看详情", ZfPillButton::Style::Glass, 46.0f);
        homeHeroDetailBtn_->setMarginRight(12);
        homeHeroDetailBtn_->registerClickAction([this](brls::View*) {
            if (homeHeroIdx_ < homeHeroCards_.size()) {
                const auto& c = homeHeroCards_[homeHeroIdx_];
                brls::Application::pushActivity(new ZfMediaDetailActivity(c.id, c));
            }
            return true;
        });
        ctaRow->addView(homeHeroDetailBtn_);

        homeHeroWatchlistBtn_ = new ZfPillButton("+ 片单", ZfPillButton::Style::Glass, 46.0f);
        homeHeroWatchlistBtn_->setMarginRight(12);
        homeHeroWatchlistBtn_->registerClickAction([this](brls::View*) {
            if (homeHeroIdx_ >= homeHeroCards_.size()) return true;
            std::string mid = homeHeroCards_[homeHeroIdx_].id;
            brls::async([this, life = lifetime(), mid]() {
                auto res = ZhenFlowApi::instance().setWatchlist(mid, "want_to_watch");
                brls::sync([this, life, res]() {
                    if (life.expired()) return;
                    if (!res.ok) {
                        brls::Application::notify("片单操作失败: " + res.error);
                        return;
                    }
                    if (homeHeroWatchlistBtn_) homeHeroWatchlistBtn_->setText("✓ 已在片单");
                    brls::Application::notify("已加入我的片单");
                });
            });
            return true;
        });
        ctaRow->addView(homeHeroWatchlistBtn_);

        homeHeroShuffleBtn_ = new ZfPillButton("⇄ 换一部", ZfPillButton::Style::Glass, 46.0f);
        homeHeroShuffleBtn_->registerClickAction([this](brls::View*) {
            if (homeHeroCards_.size() > 1) {
                applyHomeHero(homeHeroIdx_ + 1);
            }
            return true;
        });
        ctaRow->addView(homeHeroShuffleBtn_);

        heroContent->addView(ctaRow);
        heroStage->addView(heroContent);
        container->addView(heroStage);

        applyHomeHero(0);
        homeRowAnchors_.push_back(homeHeroPlayBtn_);
        homeRowTargets_.push_back(HomeRowTarget{"global_trending_movies", "全球今日热门电影", false});
        firstCardFocus = homeHeroPlayBtn_;
    }

    // Flatten shelf headers and rows directly inside `container` (with 48px horizontal margins)
    // so ZfSpatialBox(COLUMN) steps strictly one row at a time (Hero -> Shelf 1 -> Shelf 2 -> ...).
    auto addShelfHeader = [container](const std::string& titleText,
                                      const std::string& rightHint,
                                      std::function<void()> onRightClick = nullptr) {
        auto* heading = new brls::Box(brls::Axis::ROW);
        heading->setAlignItems(brls::AlignItems::CENTER);
        heading->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
        heading->setMarginLeft(48);
        heading->setMarginRight(48);
        heading->setMarginBottom(14);
        heading->setMarginTop(8);

        auto* tLbl = new brls::Label();
        tLbl->setText(titleText);
        tLbl->setFontSize(21);
        tLbl->setTextColor(nvgRGB(255, 255, 255));
        tLbl->setSingleLine(true);
        heading->addView(tLbl);

        if (!rightHint.empty()) {
            auto* hintPill = new brls::Box(brls::Axis::ROW);
            hintPill->setPadding(4, 10, 4, 10);
            hintPill->setCornerRadius(10);
            hintPill->setBackgroundColor(nvgRGBA(255, 255, 255, 16));
            hintPill->setFocusable(false);
            if (onRightClick) {
                hintPill->registerClickAction([onRightClick](brls::View*) {
                    onRightClick();
                    return true;
                });
            }
            auto* hLbl = new brls::Label();
            hLbl->setText(rightHint);
            hLbl->setFontSize(13);
            hLbl->setTextColor(theme::textSecondary());
            hintPill->addView(hLbl);
            heading->addView(hintPill);
        }
        container->addView(heading);
    };

    // 2. Continue Watching (Frameless OLED widescreen cards with inset 2.5px white progress bar)
    if (!home.continue_watching.empty()) {
        addShelfHeader("继续观看", "Y 展开全部", [this]() {
            profileSectionMode_ = 0;
            focusTabSafe(3);
        });

        auto* hScroll = new ZfHScrollingFrame();
        hScroll->setHeight(210);
        hScroll->setMarginLeft(48);
        hScroll->setMarginRight(48);
        hScroll->setMarginBottom(18);
        auto* row = new ZfSpatialBox(brls::Axis::ROW);

        for (const auto& cw : home.continue_watching) {
            auto* card = new ZfCinemaCard();
            card->setWidth(268);
            card->setMarginRight(18);

            auto* thumbWrap = new brls::Box(brls::Axis::COLUMN);
            thumbWrap->setWidth(268);
            thumbWrap->setHeight(150);
            thumbWrap->setCornerRadius(14.0f);
            thumbWrap->setBackgroundColor(theme::card());

            auto* thumb = new ZfImage();
            thumb->setWidth(268);
            thumb->setHeight(150);
            thumb->setCornerRadius(14.0f);
            thumb->setScalingType(brls::ImageScalingType::FILL);
            const std::string& primaryArt = !cw.still_url.empty() ? cw.still_url
                                            : (!cw.backdrop_url.empty() ? cw.backdrop_url : cw.poster_url);
            thumb->loadUrl(primaryArt, cw.poster_url);
            thumbWrap->addView(thumb);

            auto* progBar = new ZfInsetProgressBar(
                static_cast<float>(std::clamp(cw.progress_percent, 2.0, 100.0) / 100.0), 12.0f);
            progBar->setPositionType(brls::PositionType::ABSOLUTE);
            progBar->setPositionLeft(0);
            progBar->setPositionRight(0);
            progBar->setPositionBottom(6);
            thumbWrap->addView(progBar);
            card->addView(thumbWrap);

            auto* tLbl = new brls::Label();
            tLbl->setText(cw.title);
            tLbl->setFontSize(15);
            tLbl->setTextColor(nvgRGB(174, 174, 182));
            tLbl->setSingleLine(true);
            tLbl->setMarginTop(9);
            card->bindTitleLabel(tLbl);
            card->addView(tLbl);

            std::string epStr = cw.kind == "movie"
                                    ? "电影"
                                    : ("S" + std::to_string(cw.season_number) + "E" + std::to_string(cw.episode_number));
            char pb[24];
            std::snprintf(pb, sizeof(pb), " · %.0f%%", cw.progress_percent);
            auto* sLbl = new brls::Label();
            sLbl->setText(epStr + pb);
            sLbl->setFontSize(12);
            sLbl->setTextColor(theme::muted());
            sLbl->setSingleLine(true);
            sLbl->setMarginTop(3);
            card->addView(sLbl);

            ContinueWatchingItem cwCopy = cw;
            card->registerClickAction([this, cwCopy](brls::View*) {
                playContinueWatchingItem(cwCopy);
                return true;
            });
            if (row->getChildren().empty()) {
                homeRowAnchors_.push_back(card);
                homeRowTargets_.push_back(HomeRowTarget{"", "继续观看", true});
            }
            if (!firstCardFocus) firstCardFocus = card;
            row->addView(card);
        }
        hScroll->setContentView(row);
        container->addView(hScroll);
    }

    // 3. Today's Random Spotlight Row (remaining picks from hot_random_movies)
    if (hotRandom && hotRandom->items.size() > 1) {
        addShelfHeader(hotRandom->title, "Y 展开全部 · 翻页 ▶", []() {
            brls::Application::pushActivity(new RecommendationActivity("global_trending_movies", "全球今日热门电影"));
        });

        auto* hScroll = new ZfHScrollingFrame();
        hScroll->setHeight(222);
        hScroll->setMarginLeft(48);
        hScroll->setMarginRight(48);
        hScroll->setMarginBottom(18);
        auto* row = new ZfSpatialBox(brls::Axis::ROW);
        for (size_t i = 0; i < std::min<size_t>(10, hotRandom->items.size()); ++i) {
            const auto& m = hotRandom->items[i];
            auto* card = makeNetflixSpotlightCard(m, [preview = m]() {
                brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
            });
            if (i == 0) {
                homeRowAnchors_.push_back(card);
                homeRowTargets_.push_back(HomeRowTarget{"global_trending_movies", "全球今日热门电影", false});
            }
            if (!firstCardFocus) firstCardFocus = card;
            row->addView(card);
        }
        hScroll->setContentView(row);
        container->addView(hScroll);
    }

    // 4. Personal Watchlist
    if (!home.watchlist.empty()) {
        addShelfHeader("我的片单", "Y 展开全部", [this]() {
            profileSectionMode_ = 0;
            focusTabSafe(3);
        });

        auto* hScroll = new ZfHScrollingFrame();
        hScroll->setHeight(300);
        hScroll->setMarginLeft(48);
        hScroll->setMarginRight(48);
        hScroll->setMarginBottom(18);
        auto* row = new ZfSpatialBox(brls::Axis::ROW);

        for (const auto& m : home.watchlist) {
            auto* card = makeMediaPosterCard(m, [preview = m]() {
                brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
            });
            if (row->getChildren().empty()) {
                homeRowAnchors_.push_back(card);
                homeRowTargets_.push_back(HomeRowTarget{"", "我的片单", true});
            }
            if (!firstCardFocus) firstCardFocus = card;
            row->addView(card);
        }
        hScroll->setContentView(row);
        container->addView(hScroll);
    }

    // 5. Discovery Sections (Global / Netflix / Apple TV+ etc.)
    for (const auto& sec : home.sections) {
        if (sec.key == "hot_random_movies" || sec.items.empty()) continue;
        addShelfHeader(sec.title, "Y 展开全部 · 翻页 ▶", [key = sec.key, title = sec.title]() {
            brls::Application::pushActivity(new RecommendationActivity(key, title));
        });

        auto* hScroll = new ZfHScrollingFrame();
        const bool landscape = usesRecommendationStills(sec.key);
        hScroll->setHeight(landscape ? 208 : 300);
        hScroll->setMarginLeft(48);
        hScroll->setMarginRight(48);
        hScroll->setMarginBottom(18);
        auto* row = new ZfSpatialBox(brls::Axis::ROW);

        for (size_t i = 0; i < std::min<size_t>(6, sec.items.size()); ++i) {
            const auto& m = sec.items[i];
            auto* card = makeMediaPosterCard(m, [preview = m]() {
                brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
            }, landscape);
            if (i == 0) {
                homeRowAnchors_.push_back(card);
                homeRowTargets_.push_back(HomeRowTarget{sec.key, sec.title, false});
            }
            if (!firstCardFocus) firstCardFocus = card;
            row->addView(card);
        }

        // Sleek frameless graphite "展开全部" end-of-row card
        auto* moreCard = new brls::Box(brls::Axis::COLUMN);
        moreCard->setWidth(landscape ? 252 : 166);
        moreCard->setHeight(landscape ? 142 : 238);
        moreCard->setMarginRight(16);
        moreCard->setCornerRadius(14.0f);
        moreCard->setBackgroundColor(theme::surfaceTile());
        moreCard->setBorderThickness(0.0f);
        moreCard->setHideHighlightBackground(true);
        moreCard->setJustifyContent(brls::JustifyContent::CENTER);
        moreCard->setAlignItems(brls::AlignItems::CENTER);
        moreCard->setFocusable(true);
        moreCard->setHighlightCornerRadius(14.0f);

        auto* moreIcon = new brls::Label();
        moreIcon->setText("▶");
        moreIcon->setFontSize(24);
        moreIcon->setTextColor(nvgRGB(255, 255, 255));
        moreCard->addView(moreIcon);

        auto* moreLbl = new brls::Label();
        moreLbl->setText("展开全部");
        moreLbl->setFontSize(16);
        moreLbl->setTextColor(theme::text());
        moreLbl->setMarginTop(6);
        moreCard->addView(moreLbl);

        auto* moreSub = new brls::Label();
        moreSub->setText("翻页看更多 (Y)");
        moreSub->setFontSize(12);
        moreSub->setTextColor(theme::muted());
        moreSub->setMarginTop(4);
        moreCard->addView(moreSub);

        moreCard->registerClickAction([key = sec.key, title = sec.title](brls::View*) {
            brls::Application::pushActivity(new RecommendationActivity(key, title));
            return true;
        });
        row->addView(moreCard);

        hScroll->setContentView(row);
        container->addView(hScroll);
    }

    activeTabFirstFocus_ = firstCardFocus;
    if (firstCardFocus && cursor::TabSwitchController::shouldAsyncAutoFocus(
                              pendingFocusToContent_, refocus, focusWasInside, isFocusInTopNav())) {
        pendingFocusToContent_ = false;
        if (homeScroll_) homeScroll_->setContentOffsetY(0.0f, false);
        if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
        brls::Application::giveFocus(firstCardFocus);
    }
}

brls::View* ZfMainActivity::buildDiscoverTab() {
    activeTabIdx_ = 1;
    searchRequest_.reset();
    discoverRequest_.reset();
    discover_.category = discover::normalizeCategory(discover_.category);
    discover_.sort = discover::normalizeSort(discover_.sort);

    auto* scroll = new ZfScrollingFrame();

    auto* container = new ZfSpatialBox(brls::Axis::COLUMN);
    container->setPadding(72, 48, 28, 48);

    auto* statusLbl = new brls::Label();
    statusLbl->setText("正在加载影视库...");
    statusLbl->setFontSize(13.5f);
    statusLbl->setTextColor(theme::muted());
    statusLbl->setSingleLine(true);
    statusLbl->setMarginBottom(10);

    auto* gridBox = new ZfSpatialBox(brls::Axis::COLUMN);
    auto* pageLbl = new brls::Label();
    pageLbl->setText("第 1 页");
    pageLbl->setFontSize(14.5f);
    pageLbl->setTextColor(theme::text());
    pageLbl->setMarginRight(16);
    pageLbl->setMarginLeft(16);

    // Compact frosted OLED filter dock (3 sleek rows, ~132px total; scrolls away smoothly as you browse cards)
    auto* filterDock = new ZfSpatialBox(brls::Axis::COLUMN);
    filterDock->setPadding(10, 14, 10, 14);
    filterDock->setMarginBottom(10);
    filterDock->setCornerRadius(14.0f);
    filterDock->setBackgroundColor(nvgRGBA(16, 16, 22, 220));
    filterDock->setBorderColor(nvgRGBA(255, 255, 255, 24));
    filterDock->setBorderThickness(1.0f);

    // Row 1: Primary categories (left) + Sort / Year / Reset quick pills (right)
    auto* topRow = new ZfSpatialBox(brls::Axis::ROW);
    topRow->setAlignItems(brls::AlignItems::CENTER);
    topRow->setHeight(34.0f);
    topRow->setMarginBottom(8.0f);

    auto catButtons = std::make_shared<std::vector<std::pair<std::string, ZfPillButton*>>>();
    auto regionButtons = std::make_shared<std::vector<std::pair<std::string, ZfPillButton*>>>();
    auto genreButtons = std::make_shared<std::vector<std::pair<std::string, ZfPillButton*>>>();

    // Row 2: Tailored Region chips
    auto* regionLine = new brls::Box(brls::Axis::ROW);
    regionLine->setAlignItems(brls::AlignItems::CENTER);
    regionLine->setHeight(32.0f);
    regionLine->setMarginBottom(6.0f);

    auto* regionTag = new brls::Label();
    regionTag->setText("地区");
    regionTag->setFontSize(13.0f);
    regionTag->setTextColor(nvgRGB(132, 132, 144));
    regionTag->setWidth(42.0f);
    regionTag->setSingleLine(true);
    regionLine->addView(regionTag);

    auto* regionScroll = new ZfHScrollingFrame();
    regionScroll->setGrow(1.0f);
    regionScroll->setHeight(32.0f);
    auto* regionRow = new brls::Box(brls::Axis::ROW);
    regionRow->setAlignItems(brls::AlignItems::CENTER);
    regionScroll->setContentView(regionRow);
    regionLine->addView(regionScroll);

    // Row 3: Tailored Genre chips
    auto* genreLine = new brls::Box(brls::Axis::ROW);
    genreLine->setAlignItems(brls::AlignItems::CENTER);
    genreLine->setHeight(32.0f);

    auto* genreTag = new brls::Label();
    genreTag->setText("类型");
    genreTag->setFontSize(13.0f);
    genreTag->setTextColor(nvgRGB(132, 132, 144));
    genreTag->setWidth(42.0f);
    genreTag->setSingleLine(true);
    genreLine->addView(genreTag);

    auto* genreScroll = new ZfHScrollingFrame();
    genreScroll->setGrow(1.0f);
    genreScroll->setHeight(32.0f);
    auto* genreRow = new brls::Box(brls::Axis::ROW);
    genreRow->setAlignItems(brls::AlignItems::CENTER);
    genreScroll->setContentView(genreRow);
    genreLine->addView(genreScroll);

    auto* sortBtn = new ZfPillButton("排序: 热度", ZfPillButton::Style::FilterChip, 30.0f);
    sortBtn->setFontSize(13.0f);
    sortBtn->setMarginRight(8.0f);

    auto* yearBtn = new ZfPillButton("年代: 全部", ZfPillButton::Style::FilterChip, 30.0f);
    yearBtn->setFontSize(13.0f);
    yearBtn->setMarginRight(8.0f);

    auto* resetBtn = new ZfPillButton("重置", ZfPillButton::Style::FilterChip, 30.0f);
    resetBtn->setFontSize(13.0f);

    auto syncTopAndChipStates = [this, catButtons, regionButtons, genreButtons, sortBtn, yearBtn, resetBtn]() {
        for (const auto& pair : *catButtons) {
            pair.second->setActive(pair.first == discover_.category);
        }
        for (const auto& pair : *regionButtons) {
            pair.second->setActive(pair.first == discover_.region);
        }
        for (const auto& pair : *genreButtons) {
            pair.second->setActive(pair.first == discover_.genre);
        }
        sortBtn->setText("排序: " + discover::findLabel(discover::sorts(), discover_.sort));
        sortBtn->setActive(discover_.sort != "popularity");
        std::string yearLabel = discover::findLabel(discover::years(), discover_.year);
        yearBtn->setText(discover_.year == "all" ? "年代: 全部" : ("年代: " + yearLabel));
        yearBtn->setActive(discover_.year != "all");
        resetBtn->setAlpha(discover_.hasNarrowFilter() ? 1.0f : 0.45f);
    };

    auto activeCatButton = [this, catButtons]() -> brls::View* {
        for (const auto& pair : *catButtons) {
            if (pair.first == discover_.category) return pair.second;
        }
        return catButtons->empty() ? nullptr : static_cast<brls::View*>((*catButtons)[0].second);
    };

    auto rebuildSubFilters = std::make_shared<std::function<void(brls::View*)>>();
    *rebuildSubFilters = [this, regionButtons, genreButtons, regionRow, genreRow, regionScroll, genreScroll,
                          syncTopAndChipStates, activeCatButton, gridBox, statusLbl, pageLbl, scroll](brls::View* safeFallback) {
        brls::View* fallback = safeFallback ? safeFallback : activeCatButton();
        if (!fallback) fallback = transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView();

        // Crash-safety: always evacuate focus before clearing dynamic chip rows.
        moveFocusOutOf(regionRow, fallback);
        moveFocusOutOf(genreRow, fallback);
        regionButtons->clear();
        genreButtons->clear();
        regionRow->clearViews();
        genreRow->clearViews();
        regionScroll->setContentOffsetX(0.0f, false);
        genreScroll->setContentOffsetX(0.0f, false);

        for (const auto& opt : discover::regionsForCategory(discover_.category)) {
            auto* chip = new ZfPillButton(opt.label, ZfPillButton::Style::FilterChip, 28.0f);
            chip->setFontSize(13.0f);
            chip->setMarginRight(7.0f);
            chip->setActive(discover_.region == opt.value);
            std::string regVal = opt.value;
            chip->registerClickAction([this, regVal, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
                if (discover_.region == regVal) return true;
                discover_.selectRegion(regVal);
                syncTopAndChipStates();
                loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
                return true;
            });
            regionButtons->push_back({regVal, chip});
            regionRow->addView(chip);
        }

        for (const auto& opt : discover::genresForCategory(discover_.category)) {
            auto* chip = new ZfPillButton(opt.label, ZfPillButton::Style::FilterChip, 28.0f);
            chip->setFontSize(13.0f);
            chip->setMarginRight(7.0f);
            chip->setActive(discover_.genre == opt.value);
            std::string genreVal = opt.value;
            chip->registerClickAction([this, genreVal, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
                if (discover_.genre == genreVal) return true;
                discover_.selectGenre(genreVal);
                syncTopAndChipStates();
                loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
                return true;
            });
            genreButtons->push_back({genreVal, chip});
            genreRow->addView(chip);
        }

        syncTopAndChipStates();
    };

    for (const auto& kv : discover::categories()) {
        auto* btn = new ZfPillButton(kv.label, ZfPillButton::Style::FilterChip, 32.0f);
        btn->setFontSize(14.5f);
        btn->setPadding(0.0f, 15.0f, 0.0f, 15.0f);
        btn->setMarginRight(8.0f);
        btn->setActive(discover_.category == kv.value);
        std::string catKey = kv.value;
        btn->registerClickAction([this, catKey, btn, rebuildSubFilters, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
            if (discover_.category == catKey) return true;
            discover_.selectCategory(catKey);
            activeTabFirstFocus_ = btn;
            (*rebuildSubFilters)(btn);
            loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
            return true;
        });
        catButtons->push_back({catKey, btn});
        topRow->addView(btn);
    }

    auto* topSpacer = new brls::Box();
    topSpacer->setGrow(1.0f);
    topRow->addView(topSpacer);

    sortBtn->registerClickAction([this, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        discover_.cycleSort();
        syncTopAndChipStates();
        loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
        return true;
    });
    topRow->addView(sortBtn);

    yearBtn->registerClickAction([this, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        discover_.cycleYear();
        syncTopAndChipStates();
        loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
        return true;
    });
    topRow->addView(yearBtn);

    resetBtn->registerClickAction([this, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        if (!discover_.hasNarrowFilter()) {
            brls::Application::notify("已是默认筛选");
            return true;
        }
        discover_.resetNarrowFilters();
        syncTopAndChipStates();
        brls::Application::notify("已重置筛选条件");
        loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
        return true;
    });
    topRow->addView(resetBtn);

    filterDock->addView(topRow);
    filterDock->addView(regionLine);
    filterDock->addView(genreLine);
    container->addView(filterDock);

    activeTabFirstFocus_ = activeCatButton();
    (*rebuildSubFilters)(activeTabFirstFocus_);

    container->addView(statusLbl);
    container->addView(gridBox);

    // Pagination controls
    auto* pagerRow = new ZfSpatialBox(brls::Axis::ROW);
    pagerRow->setAlignItems(brls::AlignItems::CENTER);
    pagerRow->setJustifyContent(brls::JustifyContent::CENTER);
    pagerRow->setMarginTop(14);

    auto* prevBtn = new ZfPillButton("◀ 上一页", ZfPillButton::Style::Glass, 38.0f);
    prevBtn->setFontSize(14.5f);
    prevBtn->registerClickAction([this, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        if (discover_.page > 0) {
            discover_.page--;
            loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        }
        return true;
    });
    pagerRow->addView(prevBtn);
    pagerRow->addView(pageLbl);

    auto* nextBtn = new ZfPillButton("下一页 ▶", ZfPillButton::Style::Primary, 38.0f);
    nextBtn->setFontSize(14.5f);
    nextBtn->registerClickAction([this, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        if ((discover_.page + 1) * 24 < discoverTotal_ || discoverTotal_ == 0) {
            discover_.page++;
            loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        }
        return true;
    });
    pagerRow->addView(nextBtn);
    container->addView(pagerRow);

    scroll->setContentView(container);

    // Switch fast-browsing shortcuts for Discover catalog
    scroll->registerAction("上页", brls::BUTTON_LB, [this, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        int nextPage = shortcuts::stepPage(discover_.page, -1, 0, true);
        if (nextPage != discover_.page) {
            discover_.page = nextPage;
            loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        } else {
            brls::Application::notify("已是第 1 页");
        }
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("下页", brls::BUTTON_RB, [this, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        constexpr int kPageSize = 24;
        int totalPages = discoverTotal_ > 0
                             ? std::max(1, static_cast<int>((discoverTotal_ + kPageSize - 1) / kPageSize))
                             : 0;
        int nextPage = shortcuts::stepPage(discover_.page, 1, totalPages, discoverTotal_ == 0);
        if (nextPage != discover_.page) {
            discover_.page = nextPage;
            loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        } else {
            brls::Application::notify("已是最后一页");
        }
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("切大类", brls::BUTTON_X, [this, activeCatButton, rebuildSubFilters, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        discover_.cycleCategory();
        brls::View* targetCat = activeCatButton();
        activeTabFirstFocus_ = targetCat;
        (*rebuildSubFilters)(targetCat);
        brls::Application::notify("分类: " + discover::findLabel(discover::categories(), discover_.category));
        loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        return true;
    }, false, false, brls::SOUND_CLICK);

    scroll->registerAction("切排序", brls::BUTTON_Y, [this, syncTopAndChipStates, gridBox, statusLbl, pageLbl, scroll](brls::View*) {
        discover_.cycleSort();
        syncTopAndChipStates();
        brls::Application::notify("排序: " + discover::findLabel(discover::sorts(), discover_.sort));
        loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, true);
        return true;
    }, false, false, brls::SOUND_CLICK);

    scroll->registerAction("回顶", brls::BUTTON_START, [scroll, activeCatButton](brls::View*) {
        scroll->setContentOffsetY(0.0f, true);
        if (auto* btn = activeCatButton()) {
            brls::Application::giveFocus(btn);
        }
        return true;
    }, true, false, brls::SOUND_FOCUS_CHANGE);

    loadDiscoverPage(gridBox, statusLbl, pageLbl, scroll, false);
    return scroll;
}

void ZfMainActivity::loadDiscoverPage(brls::Box* gridBox, brls::Label* statusLbl, brls::Label* pageLbl,
                                      brls::ScrollingFrame* scroll, bool focusFirstCard) {
    if (!gridBox || !statusLbl || !pageLbl) return;
    if (!tabRequest_) tabRequest_ = std::make_shared<int>(0);
    // Cancel any previous in-flight catalog request immediately on rapid filter/page changes.
    discoverRequest_ = std::make_shared<int>(0);
    std::weak_ptr<void> tabToken = tabRequest_;
    std::weak_ptr<void> reqToken = discoverRequest_;
    const uint64_t expectedGen = tabGeneration_;
    constexpr int kPageSize = 24;
    const discover::DiscoverFilterState snap = discover_;
    statusLbl->setText(snap.activeSummary() + "  •  正在加载第 " + std::to_string(snap.page + 1) + " 页...");
    pageLbl->setText("第 " + std::to_string(snap.page + 1) + " 页");

    gridBox->ptrLock();
    statusLbl->ptrLock();
    pageLbl->ptrLock();
    if (scroll) scroll->ptrLock();
    brls::async([this, life = lifetime(), tabToken, reqToken, expectedGen, snap, gridBox, statusLbl, pageLbl, scroll, focusFirstCard]() {
        ApiResult<CatalogResponse> res{};
        if (!tabToken.expired() && !reqToken.expired() && !life.expired()) {
            res = ZhenFlowApi::instance().getCatalog(
                snap.category, snap.sort, kPageSize, snap.page * kPageSize, "zh-CN",
                reqToken, snap.region, snap.genre, snap.year);
        }
        brls::sync([this, life, tabToken, reqToken, expectedGen, snap, res, gridBox, statusLbl, pageLbl, scroll, focusFirstCard]() {
            bool dead = life.expired() || tabToken.expired() || reqToken.expired() || expectedGen != tabGeneration_ ||
                        !gridBox->getParent() || (gridBox->deletionToken && *gridBox->deletionToken) ||
                        (statusLbl->deletionToken && *statusLbl->deletionToken) ||
                        (pageLbl->deletionToken && *pageLbl->deletionToken) ||
                        (scroll && scroll->deletionToken && *scroll->deletionToken);
            gridBox->ptrUnlock();
            statusLbl->ptrUnlock();
            pageLbl->ptrUnlock();
            if (scroll) scroll->ptrUnlock();
            if (dead || snap != discover_) return;

            bool focusWasInsideGrid = false;
            moveFocusOutOf(gridBox, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView(), &focusWasInsideGrid);
            ZfImage::releaseSubtree(gridBox);
            gridBox->clearViews();
            if (!res.ok) {
                statusLbl->setText(snap.activeSummary() + "  •  加载失败: " + res.error);
                return;
            }
            discoverTotal_ = res.data.total;
            int totalPages = std::max(1, static_cast<int>((discoverTotal_ + kPageSize - 1) / kPageSize));
            statusLbl->setText(snap.activeSummary() + "  •  第 " + std::to_string(snap.page + 1) + " / " +
                               std::to_string(totalPages) + " 页  •  约 " + std::to_string(discoverTotal_) + " 部");
            pageLbl->setText("第 " + std::to_string(snap.page + 1) + " / " + std::to_string(totalPages) + " 页");

            if (res.data.items.empty()) {
                auto* empty = new brls::Label();
                empty->setText("当前筛选条件下暂无影片，可点右上角「重置」放宽条件");
                empty->setFontSize(16);
                empty->setTextColor(theme::muted());
                empty->setMarginTop(18);
                gridBox->addView(empty);
                return;
            }

            brls::View* firstCard = nullptr;
            constexpr size_t kCols = 6;
            for (size_t i = 0; i < res.data.items.size(); i += kCols) {
                auto* row = new brls::Box(brls::Axis::ROW);
                row->setMarginBottom(16);
                for (size_t c = 0; c < kCols && (i + c) < res.data.items.size(); ++c) {
                    const auto& m = res.data.items[i + c];
                    auto* card = makeMediaPosterCard(m, [preview = m]() {
                        brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
                    });
                    if (!firstCard) firstCard = card;
                    row->addView(card);
                }
                gridBox->addView(row);
            }
            if (scroll && (focusFirstCard || focusWasInsideGrid)) {
                scroll->setContentOffsetY(0.0f, false);
            }
            if ((focusFirstCard || focusWasInsideGrid) && firstCard) {
                if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
                brls::Application::giveFocus(firstCard);
            }
        });
    });
}

brls::View* ZfMainActivity::buildSearchTab() {
    activeTabIdx_ = 2;
    searchRequest_.reset();
    auto* root = new ZfSpatialBox(brls::Axis::ROW);
    root->setPadding(78, 48, 20, 48);

    // Left: Built-in 6x6 Controller Keyboard (A-Z, 0-9) + Actions
    auto* leftCol = new ZfSpatialBox(brls::Axis::COLUMN);
    leftCol->setWidth(338);
    leftCol->setPadding(16);
    leftCol->setMarginRight(22);
    leftCol->setCornerRadius(16);
    leftCol->setBackgroundColor(theme::card());
    leftCol->setBorderThickness(0.0f);

    auto* kTitle = new brls::Label();
    kTitle->setText("拼音首字母 / 英文直搜");
    kTitle->setFontSize(17);
    kTitle->setTextColor(theme::text());
    kTitle->setMarginBottom(10);
    leftCol->addView(kTitle);

    auto* queryPill = new brls::Box(brls::Axis::ROW);
    queryPill->setPadding(10, 14, 10, 14);
    queryPill->setCornerRadius(10);
    queryPill->setBackgroundColor(theme::bg());
    queryPill->setBorderColor(theme::glassBorder());
    queryPill->setBorderThickness(1.0f);
    queryPill->setMarginBottom(14);

    auto* queryLabel = new brls::Label();
    queryLabel->setText(searchQuery_.empty() ? "输入如 LLDQ / ST / 007 ..." : searchQuery_);
    queryLabel->setFontSize(18);
    queryLabel->setTextColor(searchQuery_.empty() ? theme::muted() : theme::accent());
    queryLabel->setSingleLine(true);
    queryPill->addView(queryLabel);
    leftCol->addView(queryPill);

    // Right column setup ahead so keyboard callbacks reference it cleanly
    auto* rightCol = new ZfSpatialBox(brls::Axis::COLUMN);
    rightCol->setGrow(1.0f);

    auto* statusLbl = new brls::Label();
    statusLbl->setText("点选右侧热门词秒搜，或用左侧键盘输入拼音首字母");
    statusLbl->setFontSize(15);
    statusLbl->setTextColor(theme::muted());
    statusLbl->setMarginBottom(10);
    rightCol->addView(statusLbl);

    // Compact result category filter row (shown when query is active)
    auto* catRow = new ZfSpatialBox(brls::Axis::ROW);
    catRow->setAlignItems(brls::AlignItems::CENTER);
    catRow->setMarginBottom(10);
    catRow->setVisibility(searchQuery_.empty() ? brls::Visibility::GONE : brls::Visibility::VISIBLE);

    struct SearchCatOpt { const char* id; const char* label; };
    static const SearchCatOpt kSearchCats[5] = {
        {"all", "全部"}, {"movie", "电影"}, {"series", "剧集"}, {"anime", "动漫"}, {"other", "其他"}
    };
    auto catBtns = std::make_shared<std::vector<std::pair<std::string, ZfPillButton*>>>();

    auto* scroll = new ZfScrollingFrame();
    scroll->setGrow(1.0f);
    auto* resultsBox = new ZfSpatialBox(brls::Axis::COLUMN);
    scroll->setContentView(resultsBox);

    auto updateQueryDisplay = std::make_shared<std::function<void()>>();
    auto pickChipQuery = [this, updateQueryDisplay](const std::string& q) {
        searchQuery_ = q;
        prefs::PreferencesStore::instance().recordSearch(q);
        if (*updateQueryDisplay) (*updateQueryDisplay)();
    };

    for (const auto& opt : kSearchCats) {
        auto* chip = new ZfPillButton(opt.label, ZfPillButton::Style::FilterChip, 30.0f);
        chip->setActive(searchCategoryFilter_ == opt.id);
        chip->setMarginRight(8);
        std::string cid = opt.id;
        chip->registerClickAction([this, cid, catBtns, resultsBox, statusLbl](brls::View*) {
            if (searchCategoryFilter_ == cid) return true;
            searchCategoryFilter_ = cid;
            for (const auto& kv : *catBtns) {
                if (kv.second) kv.second->setActive(kv.first == searchCategoryFilter_);
            }
            if (!searchQuery_.empty()) {
                triggerSearch(searchQuery_, resultsBox, statusLbl);
            }
            return true;
        });
        catBtns->push_back({cid, chip});
        catRow->addView(chip);
    }
    rightCol->addView(catRow);
    rightCol->addView(scroll);

    *updateQueryDisplay = [this, queryLabel, resultsBox, statusLbl, catRow, root, pickChipQuery]() {
        if (searchQuery_.empty()) {
            searchRequest_.reset();
            queryLabel->setText("输入如 LLDQ / ST / 007 ...");
            queryLabel->setTextColor(theme::muted());
            catRow->setVisibility(brls::Visibility::GONE);
            moveFocusOutOf(resultsBox, root);
            renderSearchIdleDiscovery(resultsBox, statusLbl, pickChipQuery);
        } else {
            queryLabel->setText(searchQuery_);
            queryLabel->setTextColor(theme::accent());
            catRow->setVisibility(brls::Visibility::VISIBLE);
            triggerSearch(searchQuery_, resultsBox, statusLbl);
        }
    };

    // 6x6 Grid: A-Z (26) + 0-9 (10) = 36 keys!
    static const char* kKeys[36] = {
        "A", "B", "C", "D", "E", "F",
        "G", "H", "I", "J", "K", "L",
        "M", "N", "O", "P", "Q", "R",
        "S", "T", "U", "V", "W", "X",
        "Y", "Z", "0", "1", "2", "3",
        "4", "5", "6", "7", "8", "9",
    };

    brls::View* firstKeyCell = nullptr;
    for (int r = 0; r < 6; ++r) {
        auto* rowBox = new brls::Box(brls::Axis::ROW);
        rowBox->setMarginBottom(8);
        for (int c = 0; c < 6; ++c) {
            std::string ch = kKeys[r * 6 + c];
            auto* keyCell = new brls::Box(brls::Axis::COLUMN);
            if (!firstKeyCell) firstKeyCell = keyCell;
            keyCell->setWidth(46);
            keyCell->setHeight(44);
            keyCell->setCornerRadius(8);
            keyCell->setBackgroundColor(theme::surfaceTile());
            keyCell->setBorderThickness(0.0f);
            keyCell->setHideHighlightBackground(true);
            keyCell->setJustifyContent(brls::JustifyContent::CENTER);
            keyCell->setAlignItems(brls::AlignItems::CENTER);
            keyCell->setFocusable(true);
            keyCell->setHighlightCornerRadius(8);
            if (c < 5) keyCell->setMarginRight(5);

            auto* keyLbl = new brls::Label();
            keyLbl->setText(ch);
            keyLbl->setFontSize(19);
            keyLbl->setTextColor(theme::text());
            keyLbl->setHorizontalAlign(brls::HorizontalAlign::CENTER);
            keyCell->addView(keyLbl);

            keyCell->registerClickAction([this, ch, updateQueryDisplay](brls::View*) {
                if (searchQuery_.size() < 24) {
                    searchQuery_ += ch;
                    if (*updateQueryDisplay) (*updateQueryDisplay)();
                }
                return true;
            });
            rowBox->addView(keyCell);
        }
        leftCol->addView(rowBox);
    }

    auto* utilRow = new ZfSpatialBox(brls::Axis::ROW);
    utilRow->setMarginTop(8);

    auto* backBtn = new ZfPillButton("◀ 退格", ZfPillButton::Style::Glass, 40.0f);
    backBtn->setFontSize(14.0f);
    backBtn->setPadding(0, 10, 0, 10);
    backBtn->setGrow(1.0f);
    backBtn->setMarginRight(6);
    backBtn->registerClickAction([this, updateQueryDisplay](brls::View*) {
        if (shortcuts::popUtf8Char(searchQuery_)) {
            if (*updateQueryDisplay) (*updateQueryDisplay)();
        }
        return true;
    });
    utilRow->addView(backBtn);

    auto* clearBtn = new ZfPillButton("清空", ZfPillButton::Style::Glass, 40.0f);
    clearBtn->setFontSize(14.0f);
    clearBtn->setPadding(0, 10, 0, 10);
    clearBtn->setGrow(1.0f);
    clearBtn->setMarginRight(6);
    clearBtn->registerClickAction([this, updateQueryDisplay](brls::View*) {
        searchQuery_.clear();
        if (*updateQueryDisplay) (*updateQueryDisplay)();
        return true;
    });
    utilRow->addView(clearBtn);

    auto* imeBtn = new ZfPillButton("中文输入", ZfPillButton::Style::Primary, 40.0f);
    imeBtn->setFontSize(14.0f);
    imeBtn->setPadding(0, 10, 0, 10);
    imeBtn->setGrow(1.0f);
    imeBtn->registerClickAction([this, updateQueryDisplay](brls::View*) {
        brls::Application::getImeManager()->openForText(
            [this, updateQueryDisplay](std::string text) {
                searchQuery_ = prefs::trimQuery(text);
                if (!searchQuery_.empty()) {
                    prefs::PreferencesStore::instance().recordSearch(searchQuery_);
                }
                if (*updateQueryDisplay) (*updateQueryDisplay)();
            },
            "搜索影视", "支持片名、拼音首字母、演职员", 48, searchQuery_);
        return true;
    });
    utilRow->addView(imeBtn);

    leftCol->addView(utilRow);

    root->addView(leftCol);
    root->addView(rightCol);

    auto openIme = [this, updateQueryDisplay]() {
        brls::Application::getImeManager()->openForText(
            [this, updateQueryDisplay](std::string text) {
                searchQuery_ = prefs::trimQuery(text);
                if (!searchQuery_.empty()) {
                    prefs::PreferencesStore::instance().recordSearch(searchQuery_);
                }
                if (*updateQueryDisplay) (*updateQueryDisplay)();
            },
            "搜索影视", "支持片名、拼音首字母、演职员", 48, searchQuery_);
    };

    // Switch shortcuts for Search Tab:
    // L = backspace (or page up inside results), R = jump to results / page down 4 rows,
    // X = Chinese system keyboard, Y = clear search
    root->registerAction("退格", brls::BUTTON_LB, [this, updateQueryDisplay, resultsBox, firstKeyCell](brls::View*) {
        const auto& rows = resultsBox->getChildren();
        int curIdx = -1;
        auto* focus = brls::Application::getCurrentFocus();
        for (size_t i = 0; i < rows.size(); ++i) {
            for (brls::View* v = focus; v != nullptr; v = v->getParent()) {
                if (v == rows[i]) {
                    curIdx = static_cast<int>(i);
                    break;
                }
            }
            if (curIdx >= 0) break;
        }
        if (curIdx > 0) {
            int target = shortcuts::jumpListIndex(curIdx, -4, static_cast<int>(rows.size()));
            brls::Application::giveFocus(rows[static_cast<size_t>(target)]);
            return true;
        }
        if (curIdx == 0 && firstKeyCell) {
            brls::Application::giveFocus(firstKeyCell);
            return true;
        }
        if (shortcuts::popUtf8Char(searchQuery_)) {
            if (*updateQueryDisplay) (*updateQueryDisplay)();
        }
        return true;
    }, false, true, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("结果", brls::BUTTON_RB, [resultsBox](brls::View*) {
        const auto& rows = resultsBox->getChildren();
        if (rows.empty()) {
            brls::Application::notify("暂无搜索结果");
            return true;
        }
        int curIdx = -1;
        auto* focus = brls::Application::getCurrentFocus();
        for (size_t i = 0; i < rows.size(); ++i) {
            for (brls::View* v = focus; v != nullptr; v = v->getParent()) {
                if (v == rows[i]) {
                    curIdx = static_cast<int>(i);
                    break;
                }
            }
            if (curIdx >= 0) break;
        }
        int target = (curIdx < 0) ? 0 : shortcuts::jumpListIndex(curIdx, 4, static_cast<int>(rows.size()));
        brls::Application::giveFocus(rows[static_cast<size_t>(target)]);
        return true;
    }, false, true, brls::SOUND_FOCUS_CHANGE);

    root->registerAction("键盘", brls::BUTTON_X, [openIme](brls::View*) {
        openIme();
        return true;
    }, false, false, brls::SOUND_CLICK);

    root->registerAction("清空", brls::BUTTON_Y, [this, updateQueryDisplay, firstKeyCell](brls::View*) {
        if (!searchQuery_.empty()) {
            searchQuery_.clear();
            if (*updateQueryDisplay) (*updateQueryDisplay)();
        }
        if (firstKeyCell) brls::Application::giveFocus(firstKeyCell);
        return true;
    }, false, false, brls::SOUND_BACK);

    if (firstKeyCell) {
        activeTabFirstFocus_ = firstKeyCell;
    }

    if (!searchQuery_.empty()) {
        triggerSearch(searchQuery_, resultsBox, statusLbl);
    } else {
        renderSearchIdleDiscovery(resultsBox, statusLbl, pickChipQuery);
    }

    return root;
}

void ZfMainActivity::renderSearchIdleDiscovery(brls::Box* resultsBox,
                                               brls::Label* statusLbl,
                                               std::function<void(const std::string&)> onPickQuery) {
    if (!resultsBox) return;
    ZfImage::releaseSubtree(resultsBox);
    resultsBox->clearViews();
    if (statusLbl) {
        statusLbl->setText("点选下方最近搜索或热搜词，也可在左侧输入首字母 / 按 X 中文输入");
    }

    auto prefs = prefs::PreferencesStore::instance().get();

    auto addChipGrid = [resultsBox, onPickQuery](const std::vector<std::string>& items, size_t perRow) {
        for (size_t i = 0; i < items.size(); i += perRow) {
            auto* row = new ZfSpatialBox(brls::Axis::ROW);
            row->setAlignItems(brls::AlignItems::CENTER);
            row->setMarginBottom(10);
            for (size_t c = 0; c < perRow && (i + c) < items.size(); ++c) {
                std::string q = items[i + c];
                auto* chip = new ZfPillButton(truncateUtf8Short(q, 11), ZfPillButton::Style::Glass, 38.0f);
                chip->setFontSize(14.5f);
                chip->setPadding(0, 16, 0, 16);
                chip->setMarginRight(10);
                chip->registerClickAction([onPickQuery, q](brls::View*) {
                    if (onPickQuery) onPickQuery(q);
                    return true;
                });
                row->addView(chip);
            }
            resultsBox->addView(row);
        }
    };

    // 1. Recent Searches (persistent up to 8 queries)
    if (!prefs.recentSearches.empty()) {
        auto* recHdr = new ZfSpatialBox(brls::Axis::ROW);
        recHdr->setAlignItems(brls::AlignItems::CENTER);
        recHdr->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
        recHdr->setMarginBottom(12);

        auto* recTitle = new brls::Label();
        recTitle->setText("最近搜索");
        recTitle->setFontSize(19);
        recTitle->setTextColor(nvgRGB(255, 255, 255));
        recHdr->addView(recTitle);

        auto* clearHistBtn = new ZfPillButton("清空记录", ZfPillButton::Style::FilterChip, 30.0f);
        clearHistBtn->registerClickAction([this, resultsBox, statusLbl, onPickQuery](brls::View*) {
            prefs::PreferencesStore::instance().clearRecentSearches();
            moveFocusOutOf(resultsBox, activeTabFirstFocus_ ? activeTabFirstFocus_ : getContentView());
            renderSearchIdleDiscovery(resultsBox, statusLbl, onPickQuery);
            brls::Application::notify("已清空最近搜索记录");
            return true;
        });
        recHdr->addView(clearHistBtn);
        resultsBox->addView(recHdr);

        addChipGrid(prefs.recentSearches, 4);
    }

    // 2. Hot Searches ("大家都在搜", populated from Home trending titles with fallback)
    auto hotList = searchHotTitles_.empty() ? prefs::defaultHotSearchTitles() : searchHotTitles_;
    auto* hotTitle = new brls::Label();
    hotTitle->setText("大家都在搜");
    hotTitle->setFontSize(19);
    hotTitle->setTextColor(nvgRGB(255, 255, 255));
    hotTitle->setMarginTop(prefs.recentSearches.empty() ? 0 : 12);
    hotTitle->setMarginBottom(12);
    resultsBox->addView(hotTitle);

    addChipGrid(hotList, 4);
}

void ZfMainActivity::triggerSearch(const std::string& query,
                                   brls::Box* resultsBox,
                                   brls::Label* statusLbl) {
    if (!resultsBox || !statusLbl) return;
    searchRequest_ = std::make_shared<int>(0);
    std::weak_ptr<void> owner = searchRequest_;
    const uint64_t expectedGen = tabGeneration_;
    moveFocusOutOf(resultsBox, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView());
    ZfImage::releaseSubtree(resultsBox);
    resultsBox->clearViews();
    statusLbl->setText("停止输入后自动搜索");
    brls::delay(300, [this, life = lifetime(), owner, expectedGen, query, resultsBox, statusLbl]() {
        if (owner.expired() || life.expired() || expectedGen != tabGeneration_ || !resultsBox->getParent()) return;
        statusLbl->setText("正在搜索「" + query + "」，可继续输入");
        resultsBox->ptrLock();
        statusLbl->ptrLock();
        brls::async([this, life, owner, expectedGen, query, resultsBox, statusLbl]() {
            ApiResult<std::vector<SuggestItem>> suggestRes{};
            ApiResult<SearchResponse> fullRes{};
            if (!owner.expired() && !life.expired()) {
                suggestRes = ZhenFlowApi::instance().searchSuggest(query, "zh-CN", owner);
            }
            if (!owner.expired() && !life.expired()) {
                fullRes = ZhenFlowApi::instance().search(query, "", "zh-CN", owner);
            }
            brls::sync([this, life, owner, expectedGen, query, suggestRes, fullRes, resultsBox, statusLbl]() {
                bool dead = owner.expired() || life.expired() || expectedGen != tabGeneration_ ||
                            !resultsBox->getParent() || (resultsBox->deletionToken && *resultsBox->deletionToken) ||
                            (statusLbl->deletionToken && *statusLbl->deletionToken);
                resultsBox->ptrUnlock();
                statusLbl->ptrUnlock();
                if (dead) return;

                moveFocusOutOf(resultsBox, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView());
                ZfImage::releaseSubtree(resultsBox);
                resultsBox->clearViews();
                if (!suggestRes.ok && !fullRes.ok) {
                    statusLbl->setText("搜索失败: " + (fullRes.error.empty() ? suggestRes.error : fullRes.error));
                    return;
                }

                // Merge deduplicated worldwide search results (full search + local pinyin suggest)
                struct MergedRow {
                    std::string id;
                    std::string title;
                    std::string kind;
                    std::string content_category;
                    std::string matched_alias;
                    std::string poster_url;
                    std::string backdrop_url;
                    std::string overview;
                    int release_year = 0;
                    double rating = 0.0;
                    bool has_quark = false;
                };
                std::vector<MergedRow> merged;
                std::unordered_map<std::string, bool> seen;

                if (fullRes.ok) {
                    for (const auto& card : fullRes.data.items) {
                        if (card.id.empty() || seen.count(card.id)) continue;
                        if (!prefs::matchesSearchCategory(card.kind, card.content_category, searchCategoryFilter_)) continue;
                        seen[card.id] = true;
                        merged.push_back(MergedRow{
                            card.id, card.title, card.kind, card.content_category, card.original_title,
                            card.poster_url, card.backdrop_url, card.overview, card.release_year, card.bestRating(),
                            card.quark_source_count > 0});
                    }
                }
                if (suggestRes.ok) {
                    for (const auto& item : suggestRes.data) {
                        if (item.id.empty() || seen.count(item.id)) continue;
                        if (!prefs::matchesSearchCategory(item.kind, item.content_category, searchCategoryFilter_)) continue;
                        seen[item.id] = true;
                        merged.push_back(MergedRow{
                            item.id, item.title, item.kind, item.content_category, item.matched_alias,
                            item.poster_url, "", "", item.release_year, item.douban_rating,
                            item.has_quark});
                    }
                }

                if (merged.empty()) {
                    if (!fullRes.ok) {
                        statusLbl->setText("搜索服务暂时不可用，本地联想无匹配");
                        return;
                    }
                    statusLbl->setText("未找到与 \"" + query + "\" 匹配的影片");
                    return;
                }

                statusLbl->setText("找到 " + std::to_string(merged.size()) + (fullRes.ok ? " 条影视结果" : " 条本地联想，在线搜索暂时不可用"));
                for (const auto& item : merged) {
                    auto* row = new brls::Box(brls::Axis::ROW);
                    row->setPadding(12, 14, 12, 14);
                    row->setMarginBottom(10);
                    row->setCornerRadius(12);
                    row->setBackgroundColor(theme::surfaceTile());
                    row->setBorderThickness(0.0f);
                    row->setHideHighlightBackground(true);
                    row->setAlignItems(brls::AlignItems::CENTER);
                    row->setFocusable(true);
                    row->setHighlightCornerRadius(12);

                    auto* pWrap = new brls::Box(brls::Axis::COLUMN);
                    pWrap->setWidth(62);
                    pWrap->setHeight(88);
                    pWrap->setCornerRadius(8);
                    pWrap->setClipsToBounds(true);
                    pWrap->setMarginRight(14);
                    pWrap->setBackgroundColor(nvgRGB(14, 16, 24));
                    auto* pImg = new ZfImage();
                    pImg->setWidth(62);
                    pImg->setHeight(88);
                    pImg->setScalingType(brls::ImageScalingType::FILL);
                    if (!item.poster_url.empty()) pImg->loadUrl(item.poster_url);
                    pWrap->addView(pImg);
                    row->addView(pWrap);

                    auto* mid = new brls::Box(brls::Axis::COLUMN);
                    mid->setGrow(1.0f);

                    auto* tLbl = new brls::Label();
                    tLbl->setText(item.title);
                    tLbl->setFontSize(18);
                    tLbl->setTextColor(theme::text());
                    tLbl->setSingleLine(true);
                    mid->addView(tLbl);

                    std::string meta;
                    if (item.release_year > 0) meta += std::to_string(item.release_year);
                    if (!item.matched_alias.empty() && item.matched_alias != item.title) {
                        if (!meta.empty()) meta += "  •  ";
                        meta += item.matched_alias;
                    }
                    if (item.rating > 0.0) {
                        char rb[20];
                        std::snprintf(rb, sizeof(rb), "★ %.1f", item.rating);
                        if (!meta.empty()) meta += "  •  ";
                        meta += rb;
                    }
                    auto* mLbl = new brls::Label();
                    mLbl->setText(meta.empty() ? item.kind : meta);
                    mLbl->setFontSize(14);
                    mLbl->setTextColor(theme::muted());
                    mLbl->setMarginTop(4);
                    mid->addView(mLbl);
                    row->addView(mid);

                    if (item.has_quark) {
                        row->addView(makeBadge("★ 夸克", nvgRGBA(52, 211, 153, 50), theme::quarkGreen()));
                    }

                    MediaCard preview;
                    preview.id = item.id;
                    preview.title = item.title;
                    preview.kind = item.kind;
                    preview.content_category = item.content_category;
                    preview.poster_url = item.poster_url;
                    preview.backdrop_url = item.backdrop_url;
                    preview.overview = item.overview;
                    preview.release_year = item.release_year;
                    preview.douban_rating = item.rating;
                    preview.quark_source_count = item.has_quark ? 1 : 0;
                    row->registerClickAction([preview, query](brls::View*) {
                        prefs::PreferencesStore::instance().recordSearch(preview.title.empty() ? query : preview.title);
                        brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
                        return true;
                    });
                    resultsBox->addView(row);
                }
            });
        });
    });
}

brls::View* ZfMainActivity::buildProfileTab() {
    activeTabIdx_ = 3;
    searchRequest_.reset();
    librarySectionAnchors_.clear();
    auto* scroll = new ZfScrollingFrame();
    libraryScroll_ = scroll;

    auto* container = new ZfSpatialBox(brls::Axis::COLUMN);
    container->setPadding(78, 48, 28, 48);

    auto* loadingSink = new ZfFocusSink();
    container->addView(loadingSink);
    auto* loading = new brls::Label();
    loading->setText("正在加载片单、历史与账号...");
    loading->setFontSize(18);
    loading->setTextColor(theme::muted());
    container->addView(loading);
    activeTabFirstFocus_ = loadingSink;
    scroll->setContentView(container);

    scroll->registerAction("上翻", brls::BUTTON_LB, [this, scroll](brls::View*) {
        if (librarySectionAnchors_.empty()) return true;
        int cur = findAnchorIndex(librarySectionAnchors_, brls::Application::getCurrentFocus());
        int target = (cur <= 0) ? 0 : shortcuts::jumpListIndex(cur, -2, static_cast<int>(librarySectionAnchors_.size()));
        if (target == 0) scroll->setContentOffsetY(0.0f, true);
        brls::Application::giveFocus(librarySectionAnchors_[static_cast<size_t>(target)]);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("下翻", brls::BUTTON_RB, [this](brls::View*) {
        if (librarySectionAnchors_.empty()) return true;
        int cur = findAnchorIndex(librarySectionAnchors_, brls::Application::getCurrentFocus());
        int target = (cur < 0) ? 0 : shortcuts::jumpListIndex(cur, 2, static_cast<int>(librarySectionAnchors_.size()));
        brls::Application::giveFocus(librarySectionAnchors_[static_cast<size_t>(target)]);
        return true;
    }, false, false, brls::SOUND_FOCUS_CHANGE);

    scroll->registerAction("刷新", brls::BUTTON_X, [this, life = lifetime(), container, expectedGen = tabGeneration_, tabToken = std::weak_ptr<void>(tabRequest_)](brls::View*) {
        brls::Application::notify("正在刷新个人中心...");
        brls::sync([this, life, container, expectedGen, tabToken]() {
            if (life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                !container->getParent() || (container->deletionToken && *container->deletionToken)) return;
            populateProfileTab(container, true);
        });
        return true;
    }, false, false, brls::SOUND_CLICK);

    scroll->registerAction("回顶", brls::BUTTON_START, [this, scroll](brls::View*) {
        scroll->setContentOffsetY(0.0f, true);
        if (!librarySectionAnchors_.empty()) {
            brls::Application::giveFocus(librarySectionAnchors_[0]);
        }
        return true;
    }, true, false, brls::SOUND_FOCUS_CHANGE);

    populateProfileTab(container, false);
    return scroll;
}

void ZfMainActivity::populateProfileTab(brls::Box* container, bool refocus) {
    if (!container) return;
    if (!tabRequest_) tabRequest_ = std::make_shared<int>(0);
    std::weak_ptr<void> tabToken = tabRequest_;
    const uint64_t expectedGen = tabGeneration_;
    int mode = profileSectionMode_;

    auto buildSegmentBar = [this, container, mode]() -> brls::Box* {
        auto* segRow = new ZfSpatialBox(brls::Axis::ROW);
        segRow->setAlignItems(brls::AlignItems::CENTER);
        segRow->setMarginBottom(22);

        struct SegDef { int id; const char* label; };
        static const SegDef kSegs[3] = {
            {0, "片单与历史"},
            {1, "账号与夸克"},
            {2, "偏好设置"},
        };
        for (const auto& s : kSegs) {
            auto* pill = new ZfPillButton(s.label, ZfPillButton::Style::Glass, 40.0f);
            pill->setActive(mode == s.id);
            pill->setMarginRight(12);
            int targetMode = s.id;
            pill->registerClickAction([this, container, targetMode](brls::View*) {
                if (profileSectionMode_ != targetMode) {
                    profileSectionMode_ = targetMode;
                    populateProfileTab(container, true);
                }
                return true;
            });
            segRow->addView(pill);
        }
        return segRow;
    };

    // Mode 2: Preferences (renders at 0ms locally, zero network wait!)
    if (mode == 2) {
        bool focusWasInside = false;
        moveFocusOutOf(container, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView(), &focusWasInside);
        ZfImage::releaseSubtree(container);
        container->clearViews();
        librarySectionAnchors_.clear();
        container->addView(buildSegmentBar());

        auto prefs = prefs::PreferencesStore::instance().get();
        brls::View* firstSettingBtn = nullptr;

        auto addPrefRow = [&](const std::string& title,
                              const std::string& desc,
                              const std::string& actionLabel,
                              bool primaryStyle,
                              std::function<void()> onClick) {
            auto* row = new ZfSpatialBox(brls::Axis::ROW);
            row->setAlignItems(brls::AlignItems::CENTER);
            row->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
            row->setPadding(16, 22, 16, 22);
            row->setMarginBottom(12);
            row->setCornerRadius(14);
            row->setBackgroundColor(theme::surfaceTile());

            auto* textCol = new brls::Box(brls::Axis::COLUMN);
            textCol->setGrow(1.0f);
            textCol->setMarginRight(20);

            auto* tLbl = new brls::Label();
            tLbl->setText(title);
            tLbl->setFontSize(18);
            tLbl->setTextColor(nvgRGB(255, 255, 255));
            textCol->addView(tLbl);

            auto* dLbl = new brls::Label();
            dLbl->setText(desc);
            dLbl->setFontSize(13.5f);
            dLbl->setTextColor(theme::muted());
            dLbl->setMarginTop(4);
            textCol->addView(dLbl);
            row->addView(textCol);

            auto* btn = new ZfPillButton(
                actionLabel,
                primaryStyle ? ZfPillButton::Style::Primary : ZfPillButton::Style::Glass,
                38.0f);
            btn->setFontSize(14.5f);
            btn->registerClickAction([onClick](brls::View*) {
                if (onClick) onClick();
                return true;
            });
            row->addView(btn);
            container->addView(row);
            librarySectionAnchors_.push_back(btn);
            if (!firstSettingBtn) firstSettingBtn = btn;
        };

        // 1. Performance / Battery Mode
        {
            std::string perfDesc = prefs.perfBoostEnabled
                                       ? "已开启整机性能提升，1080P 硬解与界面切换最流畅"
                                       : "标准续航模式，掌机外出更省电、机身更凉爽";
#ifdef __SWITCH__
            perfDesc += "（" + SwitchPerf::formatStatusText() + "）";
#endif
            addPrefRow(
                "性能与续航模式",
                perfDesc,
                prefs.perfBoostEnabled ? "性能模式 · 开" : "续航模式 · 省电",
                prefs.perfBoostEnabled,
                [this, container]() {
                    auto next = prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) {
                        p.perfBoostEnabled = !p.perfBoostEnabled;
                    });
#ifdef __SWITCH__
                    SwitchPerf::setBoostEnabled(next.perfBoostEnabled);
                    brls::Application::notify(next.perfBoostEnabled
                                                  ? ("已切换至性能模式（" + SwitchPerf::formatStatusText() + "）")
                                                  : ("已切换至续航省电模式（" + SwitchPerf::formatStatusText() + "）"));
#else
                    brls::Application::notify(next.perfBoostEnabled ? "已开启性能模式" : "已切换至续航模式");
#endif
                    populateProfileTab(container, true);
                });
        }

        // 2. Auto-play Next Episode
        addPrefRow(
            "自动播放下一集",
            "剧集或动漫播完当前一集后自动无缝切换并播放下一集",
            prefs.autoPlayNext ? "已开启" : "已关闭",
            prefs.autoPlayNext,
            [this, container]() {
                auto next = prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) {
                    p.autoPlayNext = !p.autoPlayNext;
                });
                brls::Application::notify(next.autoPlayNext ? "已开启自动播放下一集" : "已关闭自动播放");
                populateProfileTab(container, true);
            });

        // 3. Default Subtitles
        addPrefRow(
            "默认开启字幕",
            "开启后播放时自动匹配中文字幕；默认关闭，保持画面纯净",
            prefs.defaultSubtitlesOn ? "已开启" : "已关闭",
            prefs.defaultSubtitlesOn,
            [this, container]() {
                auto next = prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) {
                    p.defaultSubtitlesOn = !p.defaultSubtitlesOn;
                });
                brls::Application::notify(next.defaultSubtitlesOn ? "已开启默认字幕" : "已关闭默认字幕");
                populateProfileTab(container, true);
            });

        // 4. Skip Intro Duration
        addPrefRow(
            "一键跳过片头时长",
            "播放时按 + 键或控制菜单点击「跳过片头」快进的秒数",
            std::to_string(prefs.skipIntroSeconds) + " 秒",
            false,
            [this, container]() {
                auto next = prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) {
                    p.skipIntroSeconds = prefs::cycleSkipIntroSeconds(p.skipIntroSeconds);
                });
                brls::Application::notify("跳过片头已设为 +" + std::to_string(next.skipIntroSeconds) + " 秒");
                populateProfileTab(container, true);
            });

        // 5. Clear Local Poster & Snapshot Cache
        addPrefRow(
            "清理本地封面与首页缓存",
            "释放海报内存缓存与本地快照（不影响片单、历史和账号）",
            "立即清理",
            false,
            []() {
                auto [cnt, bytes] = ZhenFlowApi::instance().clearImageCacheWithStats();
                ZhenFlowApi::instance().clearResponseCache();
                prefs::PreferencesStore::instance().clearHomeSnapshot();
                brls::Application::notify(
                    "已清理 " + std::to_string(cnt) + " 张缓存封面，释放 " +
                    formatBytesHuman(static_cast<int64_t>(bytes)));
            });

        // 6. Manual Version Check
        addPrefRow(
            "应用版本与更新",
            "当前已安装 ZhenFlow v" ZF_APP_VERSION "（启动时自动静默检测新版本）",
            "检查新版本",
            false,
            []() {
                brls::Application::pushActivity(
                    new ZfStartupOtaActivity(nullptr, true),
                    brls::TransitionAnimation::FADE);
            });

        activeTabFirstFocus_ = firstSettingBtn;
        if (activeTabFirstFocus_ && cursor::TabSwitchController::shouldAsyncAutoFocus(
                                        pendingFocusToContent_, refocus, focusWasInside, isFocusInTopNav())) {
            pendingFocusToContent_ = false;
            if (libraryScroll_) libraryScroll_->setContentOffsetY(0.0f, false);
            if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
            brls::Application::giveFocus(activeTabFirstFocus_);
        }
        return;
    }

    container->ptrLock();
    brls::async([this, life = lifetime(), tabToken, expectedGen, container, refocus, mode]() {
        ApiResult<MeResponse> meRes{};
        ApiResult<std::vector<MediaCard>> wlRes{};
        ApiResult<std::vector<WatchHistoryEntry>> histRes{};
        if (!tabToken.expired() && !life.expired()) {
            meRes = ZhenFlowApi::instance().getMe(tabToken);
        }
        if (mode == 0 && !tabToken.expired() && !life.expired()) {
            wlRes = ZhenFlowApi::instance().getWatchlist(tabToken);
        }
        if (mode == 0 && !tabToken.expired() && !life.expired()) {
            histRes = ZhenFlowApi::instance().getHistory(30, tabToken);
        }
        brls::sync([this, life, tabToken, expectedGen, container, refocus, mode, meRes, wlRes, histRes]() {
            bool dead = life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                        !container->getParent() || (container->deletionToken && *container->deletionToken);
            container->ptrUnlock();
            if (dead) return;
            bool focusWasInside = false;
            moveFocusOutOf(container, transitionSink_ ? static_cast<brls::View*>(transitionSink_) : getContentView(), &focusWasInside);
            ZfImage::releaseSubtree(container);
            container->clearViews();
            librarySectionAnchors_.clear();

            // Clean top 3-segment switcher pills: 片单与历史 | 账号与夸克 | 偏好设置
            auto* segRow = new ZfSpatialBox(brls::Axis::ROW);
            segRow->setAlignItems(brls::AlignItems::CENTER);
            segRow->setMarginBottom(22);

            auto* libPill = new ZfPillButton("片单与历史", ZfPillButton::Style::Glass, 40.0f);
            libPill->setActive(mode == 0);
            libPill->setMarginRight(12);
            libPill->registerClickAction([this, container](brls::View*) {
                if (profileSectionMode_ != 0) {
                    profileSectionMode_ = 0;
                    populateProfileTab(container, true);
                }
                return true;
            });
            segRow->addView(libPill);

            auto* accPill = new ZfPillButton("账号与夸克", ZfPillButton::Style::Glass, 40.0f);
            accPill->setActive(mode == 1);
            accPill->setMarginRight(12);
            accPill->registerClickAction([this, container](brls::View*) {
                if (profileSectionMode_ != 1) {
                    profileSectionMode_ = 1;
                    populateProfileTab(container, true);
                }
                return true;
            });
            segRow->addView(accPill);

            auto* prefPill = new ZfPillButton("偏好设置", ZfPillButton::Style::Glass, 40.0f);
            prefPill->setActive(mode == 2);
            prefPill->registerClickAction([this, container](brls::View*) {
                if (profileSectionMode_ != 2) {
                    profileSectionMode_ = 2;
                    populateProfileTab(container, true);
                }
                return true;
            });
            segRow->addView(prefPill);
            container->addView(segRow);

            if (mode == 0) {
                auto* wlHdr = new brls::Box(brls::Axis::ROW);
                wlHdr->setAlignItems(brls::AlignItems::CENTER);
                wlHdr->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
                wlHdr->setMarginBottom(10);

                auto* wlTitle = new brls::Label();
                wlTitle->setText("我的片单");
                wlTitle->setFontSize(22);
                wlTitle->setTextColor(nvgRGB(255, 255, 255));
                wlHdr->addView(wlTitle);

                auto* wlHint = new brls::Label();
                wlHint->setText("A 查看详情  ·  Y 快捷移出片单");
                wlHint->setFontSize(13);
                wlHint->setTextColor(theme::muted());
                wlHdr->addView(wlHint);
                container->addView(wlHdr);

                if (!wlRes.ok || wlRes.data.empty()) {
                    auto* empty = new brls::Label();
                    empty->setText(wlRes.ok ? "片单为空，去首页添加想看的影片吧" : ("加载失败: " + wlRes.error));
                    empty->setFontSize(15);
                    empty->setTextColor(theme::muted());
                    empty->setMarginBottom(26);
                    container->addView(empty);
                } else {
                    // Watchlist Category Filter Chips
                    auto* wlFilterRow = new ZfSpatialBox(brls::Axis::ROW);
                    wlFilterRow->setAlignItems(brls::AlignItems::CENTER);
                    wlFilterRow->setMarginBottom(14);
                    struct WlCat { const char* id; const char* label; };
                    static const WlCat kWlCats[5] = {
                        {"all", "全部"}, {"movie", "电影"}, {"series", "剧集"}, {"anime", "动漫"}, {"other", "其他"}
                    };
                    for (const auto& c : kWlCats) {
                        size_t cnt = 0;
                        for (const auto& m : wlRes.data) {
                            if (prefs::matchesWatchlistCategory(m, c.id)) ++cnt;
                        }
                        if (std::string(c.id) != "all" && cnt == 0 && watchlistCategoryFilter_ != c.id) continue;
                        std::string label = std::string(c.label) + " (" + std::to_string(cnt) + ")";
                        auto* chip = new ZfPillButton(label, ZfPillButton::Style::FilterChip, 32.0f);
                        chip->setActive(watchlistCategoryFilter_ == c.id);
                        chip->setMarginRight(8);
                        std::string cid = c.id;
                        chip->registerClickAction([this, container, cid](brls::View*) {
                            if (watchlistCategoryFilter_ != cid) {
                                watchlistCategoryFilter_ = cid;
                                populateProfileTab(container, true);
                            }
                            return true;
                        });
                        wlFilterRow->addView(chip);
                    }
                    container->addView(wlFilterRow);

                    std::vector<MediaCard> filteredWl;
                    for (const auto& m : wlRes.data) {
                        if (prefs::matchesWatchlistCategory(m, watchlistCategoryFilter_)) {
                            filteredWl.push_back(m);
                        }
                    }

                    if (filteredWl.empty()) {
                        auto* emptyCat = new brls::Label();
                        emptyCat->setText("该分类下暂无片单影片");
                        emptyCat->setFontSize(15);
                        emptyCat->setTextColor(theme::muted());
                        emptyCat->setMarginBottom(22);
                        container->addView(emptyCat);
                    } else {
                        auto* hScroll = new ZfHScrollingFrame();
                        hScroll->setHeight(300);
                        hScroll->setMarginBottom(26);
                        auto* row = new ZfSpatialBox(brls::Axis::ROW);
                        for (const auto& m : filteredWl) {
                            auto* card = makeMediaPosterCard(m, [preview = m]() {
                                brls::Application::pushActivity(new ZfMediaDetailActivity(preview.id, preview));
                            });
                            std::string mid = m.id;
                            std::string mtitle = m.title;
                            card->registerAction("移出片单", brls::BUTTON_Y,
                                                 [this, container, mid, mtitle, expectedGen, tabToken](brls::View*) {
                                container->ptrLock();
                                brls::async([this, life = lifetime(), tabToken, expectedGen, container, mid, mtitle]() {
                                    auto res = ZhenFlowApi::instance().removeWatchlist(mid);
                                    brls::sync([this, life, tabToken, expectedGen, container, mtitle, res]() {
                                        bool dead = life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                                                    !container->getParent() || (container->deletionToken && *container->deletionToken);
                                        container->ptrUnlock();
                                        if (dead) return;
                                        if (!res.ok) {
                                            brls::Application::notify("移出失败: " + res.error);
                                            return;
                                        }
                                        brls::Application::notify("已从片单移出《" + mtitle + "》");
                                        populateProfileTab(container, true);
                                    });
                                });
                                return true;
                            }, false, false, brls::SOUND_BACK);
                            if (row->getChildren().empty()) librarySectionAnchors_.push_back(card);
                            row->addView(card);
                        }
                        hScroll->setContentView(row);
                        container->addView(hScroll);
                    }
                }

                auto* histHdr = new brls::Box(brls::Axis::ROW);
                histHdr->setAlignItems(brls::AlignItems::CENTER);
                histHdr->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
                histHdr->setMarginBottom(14);

                auto* histTitle = new brls::Label();
                histTitle->setText("最近观看");
                histTitle->setFontSize(22);
                histTitle->setTextColor(nvgRGB(255, 255, 255));
                histHdr->addView(histTitle);

                auto* histHint = new brls::Label();
                histHint->setText("A 一键续播  ·  Y 查看详情");
                histHint->setFontSize(13);
                histHint->setTextColor(theme::muted());
                histHdr->addView(histHint);
                container->addView(histHdr);

                if (!histRes.ok || histRes.data.empty()) {
                    auto* emptyH = new brls::Label();
                    emptyH->setText(histRes.ok ? "暂无观看历史" : ("历史加载失败: " + histRes.error));
                    emptyH->setFontSize(15);
                    emptyH->setTextColor(theme::muted());
                    container->addView(emptyH);
                } else {
                    constexpr size_t kHistCols = 5;
                    brls::Box* gridRow = nullptr;
                    for (size_t i = 0; i < histRes.data.size(); ++i) {
                        const auto& h = histRes.data[i];
                        if (i % kHistCols == 0) {
                            gridRow = new brls::Box(brls::Axis::ROW);
                            gridRow->setMarginBottom(20);
                            container->addView(gridRow);
                        }

                        auto* card = new ZfCinemaCard();
                        card->setWidth(212);
                        card->setMarginRight(20);

                        auto* posterWrap = new brls::Box(brls::Axis::COLUMN);
                        posterWrap->setWidth(212);
                        posterWrap->setHeight(292);
                        posterWrap->setCornerRadius(14.0f);
                        posterWrap->setBackgroundColor(theme::card());

                        auto* poster = new ZfImage();
                        poster->setWidth(212);
                        poster->setHeight(292);
                        poster->setCornerRadius(14.0f);
                        poster->setScalingType(brls::ImageScalingType::FILL);
                        if (!h.poster_url.empty()) poster->loadUrl(h.poster_url);
                        posterWrap->addView(poster);

                        if (h.source_tier == "quark_premium") {
                            auto* qDot = new brls::Rectangle();
                            qDot->setPositionType(brls::PositionType::ABSOLUTE);
                            qDot->setPositionTop(10);
                            qDot->setPositionLeft(10);
                            qDot->setWidth(8);
                            qDot->setHeight(8);
                            qDot->setCornerRadius(4);
                            qDot->setColor(theme::quarkGreen());
                            posterWrap->addView(qDot);
                        }

                        float ratio = 0.0f;
                        if (h.duration_ms > 0 && h.position_ms > 0) {
                            ratio = static_cast<float>(std::clamp(
                                static_cast<double>(h.position_ms) / static_cast<double>(h.duration_ms),
                                0.02, 1.0));
                        }
                        if (ratio > 0.0f) {
                            auto* progBar = new ZfInsetProgressBar(ratio, 10.0f);
                            progBar->setPositionType(brls::PositionType::ABSOLUTE);
                            progBar->setPositionLeft(0);
                            progBar->setPositionRight(0);
                            progBar->setPositionBottom(6);
                            posterWrap->addView(progBar);
                        }
                        card->addView(posterWrap);

                        auto* tLbl = new brls::Label();
                        tLbl->setText(h.media_title);
                        tLbl->setFontSize(15);
                        tLbl->setTextColor(nvgRGB(174, 174, 182));
                        tLbl->setSingleLine(true);
                        tLbl->setMarginTop(9);
                        card->bindTitleLabel(tLbl);
                        card->addView(tLbl);

                        std::string epTag = h.kind == "movie"
                                                ? "电影"
                                                : ("S" + std::to_string(h.season_number) + "E" + std::to_string(h.episode_number));
                        std::string progText = epTag;
                        if (h.position_ms > 0) progText += " · " + formatDurationMs(h.position_ms);
                        auto* pLbl = new brls::Label();
                        pLbl->setText(progText);
                        pLbl->setFontSize(12);
                        pLbl->setTextColor(theme::muted());
                        pLbl->setSingleLine(true);
                        pLbl->setMarginTop(3);
                        card->addView(pLbl);

                        WatchHistoryEntry hCopy = h;
                        card->registerClickAction([this, hCopy](brls::View*) {
                            playHistoryEntry(hCopy);
                            return true;
                        });
                        card->registerAction("详情", brls::BUTTON_Y, [hCopy](brls::View*) {
                            if (!hCopy.media_id.empty()) {
                                MediaCard preview;
                                preview.id = hCopy.media_id;
                                preview.title = hCopy.media_title;
                                preview.kind = hCopy.kind;
                                preview.poster_url = hCopy.poster_url;
                                brls::Application::pushActivity(new ZfMediaDetailActivity(hCopy.media_id, std::move(preview)));
                            }
                            return true;
                        }, false, false, brls::SOUND_CLICK);
                        if (i % kHistCols == 0) librarySectionAnchors_.push_back(card);
                        gridRow->addView(card);
                    }
                }
                activeTabFirstFocus_ = !librarySectionAnchors_.empty()
                                           ? librarySectionAnchors_[0]
                                           : static_cast<brls::View*>(libPill);
                if (activeTabFirstFocus_ && cursor::TabSwitchController::shouldAsyncAutoFocus(
                                                pendingFocusToContent_, refocus, focusWasInside, isFocusInTopNav())) {
                    pendingFocusToContent_ = false;
                    if (libraryScroll_) libraryScroll_->setContentOffsetY(0.0f, false);
                    if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
                    brls::Application::giveFocus(activeTabFirstFocus_);
                }
                return;
            }

            // Mode 1: Account + Quark BYOA + Software Version + Logout
            auto user = meRes.ok ? meRes.data.user : ZhenFlowApi::instance().getCurrentUser();

            auto* userCard = new brls::Box(brls::Axis::COLUMN);
            userCard->setPadding(24);
            userCard->setCornerRadius(16);
            userCard->setBackgroundColor(theme::surfaceTile());
            userCard->setMarginBottom(18);

            auto* uTitle = new brls::Label();
            uTitle->setText(user.display_name + "  (@" + user.username + ")");
            uTitle->setFontSize(22);
            uTitle->setTextColor(nvgRGB(255, 255, 255));
            uTitle->setMarginBottom(8);
            userCard->addView(uTitle);

            auto* uSrv = new brls::Label();
            uSrv->setText(std::string("全端云同步已启用  ·  ZhenFlow v" ZF_APP_VERSION) +
                          (meRes.ok ? ("  ·  片单 " + std::to_string(meRes.data.watchlist_count) +
                                       "  ·  历史 " + std::to_string(meRes.data.history_count))
                                    : ""));
            uSrv->setFontSize(14);
            uSrv->setTextColor(theme::muted());
            userCard->addView(uSrv);
            container->addView(userCard);

            // Quark BYOA Card
            auto* quarkCard = new brls::Box(brls::Axis::COLUMN);
            quarkCard->setPadding(24);
            quarkCard->setCornerRadius(16);
            quarkCard->setBackgroundColor(theme::surfaceTile());
            quarkCard->setMarginBottom(18);

            auto* qTitle = new brls::Label();
            qTitle->setText("夸克网盘高速通道");
            qTitle->setFontSize(20);
            qTitle->setTextColor(nvgRGB(255, 255, 255));
            qTitle->setMarginBottom(12);
            quarkCard->addView(qTitle);

            if (!meRes.ok || meRes.data.cloud_accounts.empty()) {
                auto* noAcc = new brls::Label();
                noAcc->setText("尚未绑定夸克网盘账号。绑定后可解锁夸克 1080P 高速直连与自动沙盒转存。");
                noAcc->setFontSize(15);
                noAcc->setTextColor(theme::muted());
                noAcc->setMarginBottom(16);
                quarkCard->addView(noAcc);
            } else {
                for (const auto& acc : meRes.data.cloud_accounts) {
                    auto* row = new brls::Box(brls::Axis::COLUMN);
                    row->setPadding(14);
                    row->setMarginBottom(10);
                    row->setCornerRadius(10);
                    row->setBackgroundColor(theme::bg());

                    std::string providerLabel =
                        (acc.provider_type == "quark_tv") ? "QuarkTV 直连通道" : "夸克 Web 转存通道";
                    std::string line1 = providerLabel + "  ·  " +
                                        (acc.account_hint.empty() ? "已授权" : acc.account_hint) +
                                        (acc.is_vip ? "  [SVIP]" : "") +
                                        "  ·  " + acc.auth_status;
                    auto* l1 = new brls::Label();
                    l1->setText(line1);
                    l1->setFontSize(15);
                    l1->setTextColor(theme::text());
                    row->addView(l1);

                    std::string line2 = "沙盒已用: " + formatBytesHuman(acc.sandbox_used_bytes) +
                                        " / " + (acc.sandbox_quota_bytes > 0 ? formatBytesHuman(acc.sandbox_quota_bytes) : "无限制") +
                                        "  ·  缓存文件: " + std::to_string(acc.cached_transfer_count);
                    auto* l2 = new brls::Label();
                    l2->setText(line2);
                    l2->setFontSize(13);
                    l2->setTextColor(theme::muted());
                    l2->setMarginTop(4);
                    row->addView(l2);
                    quarkCard->addView(row);
                }
            }

            auto* qBtnRow = new ZfSpatialBox(brls::Axis::ROW);
            qBtnRow->setMarginTop(8);

            auto* bindTvBtn = new ZfPillButton("扫码绑定 QuarkTV", ZfPillButton::Style::Primary, 44.0f);
            bindTvBtn->setMarginRight(12);
            bindTvBtn->registerClickAction([this, container](brls::View*) {
                brls::Application::pushActivity(new ZfQuarkBindActivity([this, life = lifetime(), container](bool bound) {
                    if (!life.expired() && bound) populateProfileTab(container, true);
                }, "quark_tv"));
                return true;
            });
            qBtnRow->addView(bindTvBtn);

            auto* bindWebBtn = new ZfPillButton("绑定 Web 转存", ZfPillButton::Style::Glass, 44.0f);
            bindWebBtn->setMarginRight(12);
            bindWebBtn->registerClickAction([this, container](brls::View*) {
                brls::Application::pushActivity(new ZfQuarkBindActivity([this, life = lifetime(), container](bool bound) {
                    if (!life.expired() && bound) populateProfileTab(container, true);
                }, "quark_web"));
                return true;
            });
            qBtnRow->addView(bindWebBtn);

            auto* purgeBtn = new ZfPillButton("清理沙盒缓存", ZfPillButton::Style::Glass, 44.0f);
            purgeBtn->registerClickAction([this, container, expectedGen = tabGeneration_, tabToken = std::weak_ptr<void>(tabRequest_)](brls::View*) {
                container->ptrLock();
                brls::async([this, life = lifetime(), tabToken, expectedGen, container]() {
                    auto res = ZhenFlowApi::instance().purgeQuarkSandbox();
                    brls::sync([this, life, tabToken, expectedGen, container, res]() {
                        bool dead = life.expired() || tabToken.expired() || expectedGen != tabGeneration_ ||
                                    !container->getParent() || (container->deletionToken && *container->deletionToken);
                        container->ptrUnlock();
                        if (dead) return;
                        if (!res.ok) {
                            brls::Application::notify("清理失败: " + res.error);
                            return;
                        }
                        brls::Application::notify(
                            "已清理 " + std::to_string(res.data.purged_count) +
                            " 个沙盒文件，释放 " + formatBytesHuman(res.data.freed_bytes));
                        populateProfileTab(container, true);
                    });
                });
                return true;
            });
            qBtnRow->addView(purgeBtn);
            quarkCard->addView(qBtnRow);
            container->addView(quarkCard);

            // Software Version & Logout row
            auto* footRow = new ZfSpatialBox(brls::Axis::ROW);
            footRow->setAlignItems(brls::AlignItems::CENTER);
            footRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
            footRow->setPadding(18, 24, 18, 24);
            footRow->setCornerRadius(16);
            footRow->setBackgroundColor(theme::surfaceTile());

            auto* otaInfoLbl = new brls::Label();
            otaInfoLbl->setText("ZhenFlow v" ZF_APP_VERSION "  ·  启动时自动检查并更新至最新版本");
            otaInfoLbl->setFontSize(14);
            otaInfoLbl->setTextColor(theme::muted());
            footRow->addView(otaInfoLbl);

            auto* logoutBtn = new ZfPillButton("退出登录", ZfPillButton::Style::Glass, 42.0f);
            logoutBtn->registerClickAction([](brls::View*) {
                brls::async([]() {
                    ZhenFlowApi::instance().logout();
                    brls::sync([]() {
                        brls::Application::notify("已退出登录");
                        brls::Application::pushActivity(new ZfLoginActivity());
                    });
                });
                return true;
            });
            footRow->addView(logoutBtn);
            container->addView(footRow);

            activeTabFirstFocus_ = bindTvBtn;
            if (cursor::TabSwitchController::shouldAsyncAutoFocus(
                    pendingFocusToContent_, refocus, focusWasInside, isFocusInTopNav())) {
                pendingFocusToContent_ = false;
                if (libraryScroll_) libraryScroll_->setContentOffsetY(0.0f, false);
                if (requestCursorSoftEmerge_) requestCursorSoftEmerge_();
                brls::Application::giveFocus(bindTvBtn);
            }
        });
    });
}

// ============================================================================
// Startup & Headless E2E Deep-Link Routing
// ============================================================================

namespace {

void openPostLoginDestination() {
    auto ov = ZhenFlowApi::instance().getStartupRouteOverride();
    const char* openMediaTitle = std::getenv("ZHENFLOW_OPEN_MEDIA_TITLE");
    const char* openSearch = std::getenv("ZHENFLOW_OPEN_SEARCH");
    const char* openTab = std::getenv("ZHENFLOW_OPEN_TAB");
    const char* openQuark = std::getenv("ZHENFLOW_OPEN_QUARK_BIND");

    std::string mediaQuery = (openMediaTitle && *openMediaTitle) ? std::string(openMediaTitle) : ov.media_title;
    if (!mediaQuery.empty()) {
        brls::async([mediaQuery]() {
            auto res = ZhenFlowApi::instance().search(mediaQuery, "", "zh-CN");
            brls::sync([res, mediaQuery]() {
                if (res.ok && !res.data.items.empty()) {
                    brls::Application::pushActivity(new ZfMediaDetailActivity(res.data.items[0].id));
                } else {
                    brls::Application::notify("未找到自动打开的影片: " + mediaQuery);
                    brls::Application::pushActivity(new ZfMainActivity(0));
                }
            });
        });
        return;
    }

    std::string searchQ = (openSearch && *openSearch && std::string(openSearch) != "0")
                              ? ((std::string(openSearch) == "1") ? "" : std::string(openSearch))
                              : ov.search_query;
    if ((openSearch && *openSearch && std::string(openSearch) != "0") || !ov.search_query.empty()) {
        brls::Application::pushActivity(new ZfMainActivity(2, searchQ));
        return;
    }

    int tabIdx = 0;
    if (openTab && *openTab) {
        tabIdx = std::clamp(std::atoi(openTab), 0, 4);
    } else if (ov.tab >= 0) {
        tabIdx = std::clamp(ov.tab, 0, 4);
    }
    brls::Application::pushActivity(new ZfMainActivity(tabIdx));

    if ((openQuark && *openQuark && std::string(openQuark) != "0") || ov.open_quark_qr) {
        brls::Application::pushActivity(new ZfQuarkBindActivity());
    }
}

}  // namespace

void launchStartupActivity() {
    const char* autoUser = std::getenv("ZHENFLOW_AUTO_USER");
    const char* autoPass = std::getenv("ZHENFLOW_AUTO_PASS");

    if (autoUser && *autoUser && autoPass && *autoPass) {
        std::string user = autoUser;
        std::string pass = autoPass;

        auto* splash = new brls::Box(brls::Axis::COLUMN);
        splash->setJustifyContent(brls::JustifyContent::CENTER);
        splash->setAlignItems(brls::AlignItems::CENTER);
        splash->setBackgroundColor(theme::bg());

        auto* lbl = new brls::Label();
        lbl->setText("ZhenFlow. 正在自动登录...");
        lbl->setFontSize(24);
        lbl->setTextColor(theme::accent());
        splash->addView(lbl);

        brls::Application::pushActivity(new brls::Activity(splash));
        brls::async([user, pass]() {
            auto res = ZhenFlowApi::instance().login(user, pass);
            brls::sync([res]() {
                if (!res.ok) {
                    brls::Application::notify("自动登录失败: " + res.error);
                    brls::Application::pushActivity(new ZfLoginActivity());
                    return;
                }
                openPostLoginDestination();
            });
        });
        return;
    }

    if (ZhenFlowApi::instance().isLoggedIn()) {
        openPostLoginDestination();
    } else {
        brls::Application::pushActivity(new ZfLoginActivity());
    }
}

}  // namespace zf
