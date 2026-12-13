#pragma once

#include "zf_models.hpp"
#include "zf_activity.hpp"
#include "zf_cursor_motion.hpp"
#include "zf_discover_taxonomy.hpp"

#include <borealis.hpp>

#include <chrono>
#include <functional>
#include <string>
#include <vector>

namespace zf {

class ZfQrView;
class ZfPillButton;
class ZfLiquidNavRow;
class ZfFocusSink;

namespace theme {
inline NVGcolor bg()            { return nvgRGB(5, 5, 7); }          // #050507 Pure OLED Obsidian
inline NVGcolor card()          { return nvgRGB(20, 20, 24); }       // #141418 Neutral Graphite
inline NVGcolor cardHover()     { return nvgRGB(32, 32, 38); }       // #202026 Elevated Graphite
inline NVGcolor surfaceTile()   { return nvgRGB(22, 22, 26); }       // #16161A Episode/Grid Tile
inline NVGcolor sidebar()       { return nvgRGB(10, 10, 13); }       // #0A0A0D Deep Drawer
inline NVGcolor accent()        { return nvgRGB(255, 255, 255); }    // #FFFFFF Specular White Focus
inline NVGcolor quarkGreen()    { return nvgRGB(52, 211, 153); }     // #34D399 Subtle Status Dot
inline NVGcolor text()          { return nvgRGB(245, 245, 247); }    // #F5F5F7 Apple White
inline NVGcolor textSecondary() { return nvgRGB(184, 184, 192); }    // #B8B8C0 Soft Silver
inline NVGcolor muted()         { return nvgRGB(142, 142, 147); }    // #8E8E93 Muted Gray
inline NVGcolor border()        { return nvgRGBA(255, 255, 255, 28); }
inline NVGcolor glassBg()       { return nvgRGBA(24, 24, 30, 204); }
inline NVGcolor glassBorder()   { return nvgRGBA(255, 255, 255, 40); }
inline NVGcolor quarkBorder()   { return nvgRGBA(52, 211, 153, 88); }
inline NVGcolor warn()          { return nvgRGB(251, 191, 36); }     // #FBBF24 Warm Gold
}  // namespace theme

void applyZhenFlowTheme();

// Safe async remote image loader with cancellation token.
class ZfImage : public brls::Image {
public:
    ZfImage();
    ~ZfImage() override;
    static void releaseForPlayback();
    static void releaseSubtree(brls::View* root);
    void loadUrl(const std::string& url, const std::string& fallback = {});
    void willDisappear(bool resetState = false) override;
    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override;

private:
    void startFetch();
    std::string requestedUrl_;
    std::string fallbackUrl_;
    std::shared_ptr<int> pending_;
    unsigned attempts_ = 0;
    std::chrono::steady_clock::time_point retryAt_{};
};

// Switch Applet Mode warning screen
class ZfAppletWarningActivity : public ZfActivity {
public:
    explicit ZfAppletWarningActivity(std::function<void()> onContinue);
    brls::View* createContentView() override;
    void onContentAvailable() override;

private:
    std::function<void()> onContinue_;
    ZfPillButton* continueBtn_ = nullptr;
    ZfPillButton* exitBtn_ = nullptr;
};

// OLED Update Prompt / Download Activity (modal when triggered by silent check or Settings)
struct OtaSnapshot;
class ZfOtaProgressBar;
class ZfStartupOtaActivity : public ZfActivity {
public:
    explicit ZfStartupOtaActivity(std::function<void()> onProceed, bool modalPrompt = false);
    ~ZfStartupOtaActivity() override;

    bool isTranslucent() override { return modalPrompt_; }
    brls::View* createContentView() override;
    void onContentAvailable() override;
    void willDisappear(bool resetState = false) override;

private:
    void applySnapshot(const OtaSnapshot& snap);
    void proceedToApp();

    std::function<void()> onProceed_;
    bool modalPrompt_ = false;
    brls::Box* card_ = nullptr;
    brls::Label* titleLabel_ = nullptr;
    brls::Label* detailLabel_ = nullptr;
    ZfOtaProgressBar* progressBar_ = nullptr;
    brls::Label* progressLeftLabel_ = nullptr;
    brls::Label* progressRightLabel_ = nullptr;
    brls::Label* hintLabel_ = nullptr;
    brls::Box* btnRow_ = nullptr;
    ZfPillButton* primaryBtn_ = nullptr;
    ZfPillButton* secondaryBtn_ = nullptr;

    int lastRenderedState_ = -1;
    bool proceeded_ = false;
};

// Login Activity (Phone QR / 6-Digit Pairing Primary + Controller Password Fallback)
class ZfLoginActivity : public ZfActivity {
public:
    ZfLoginActivity();
    ~ZfLoginActivity() override;

    brls::View* createContentView() override;
    void onContentAvailable() override;
    void willDisappear(bool resetState = false) override;

private:
    void setAuthMode(bool qrMode);
    void startTvQr();
    void pollTvQr();
    void openUsernameInput();
    void openPasswordInput();
    void submitLogin();
    void togglePasswordVisibility();
    void refreshInputDisplays();
    void performPasswordLogin(const std::string& user, const std::string& pass);
    void onLoginSuccess();

    // QR / 6-digit pairing pane
    brls::Box* qrPane_ = nullptr;
    ZfQrView* tvQrView_ = nullptr;
    brls::Label* qrCodeLabel_ = nullptr;
    brls::Label* qrUrlLabel_ = nullptr;
    brls::Label* qrStatusLabel_ = nullptr;
    ZfPillButton* qrRefreshBtn_ = nullptr;
    ZfPillButton* switchToPassBtn_ = nullptr;
    std::string tvQrSessionId_;
    brls::RepeatingTimer tvQrPollTimer_;
    bool tvQrPollBusy_ = false;

    // Password pane (secondary)
    brls::Box* passPane_ = nullptr;
    brls::Box* usernameField_ = nullptr;
    brls::Label* usernameValueLabel_ = nullptr;
    brls::Label* usernameBadgeLabel_ = nullptr;

    brls::Box* passwordField_ = nullptr;
    brls::Label* passwordValueLabel_ = nullptr;
    brls::Label* passwordBadgeLabel_ = nullptr;

    ZfPillButton* loginBtn_ = nullptr;
    ZfPillButton* togglePassBtn_ = nullptr;
    ZfPillButton* switchToQrBtn_ = nullptr;
    brls::Label* statusLabel_ = nullptr;

    bool qrMode_ = true;
    std::string username_;
    std::string password_;
    bool showPassword_ = false;
    bool submitting_ = false;
    bool completed_ = false;
};

// Quark BYOA QR Binding Modal Activity (QuarkTV Direct + Web Transfer dual-channel)
class ZfQuarkBindActivity : public ZfActivity {
public:
    explicit ZfQuarkBindActivity(std::function<void(bool)> onFinished = nullptr,
                                 std::string initialProvider = "quark_tv");
    ~ZfQuarkBindActivity() override;

    bool isTranslucent() override { return true; }
    brls::View* createContentView() override;
    void onContentAvailable() override;
    void willDisappear(bool resetState = false) override;

private:
    void startQr();
    void pollQr();
    void confirmDemo();
    void updateChannelUi();

    std::function<void(bool)> onFinished_;
    std::string providerType_ = "quark_tv";
    ZfQrView* qrView_ = nullptr;
    brls::Label* titleLabel_ = nullptr;
    brls::Label* statusLabel_ = nullptr;
    brls::Label* hintLabel_ = nullptr;
    ZfPillButton* channelBtn_ = nullptr;
    ZfPillButton* demoBtn_ = nullptr;
    ZfPillButton* refreshBtn_ = nullptr;
    ZfPillButton* closeBtn_ = nullptr;

    std::string sessionId_;
    brls::RepeatingTimer pollTimer_;
    bool pollBusy_ = false;
    bool bound_ = false;
};

// Media Detail Activity (Full-Bleed Cinema Backdrop + 0ms Preview + On-Demand Source Drawer)
class ZfMediaDetailActivity : public ZfActivity {
public:
    explicit ZfMediaDetailActivity(const std::string& mediaId, MediaCard previewCard = {});

    brls::View* createContentView() override;
    void onContentAvailable() override;

private:
    void renderPreviewHero();
    void loadDetail();
    void renderDetail();
    void loadSourcesForItem(const std::string& itemId, const std::string& itemLabel, bool refresh = false);
    void pollQuarkSources(std::weak_ptr<void> owner, const std::string& itemId, int remaining);
    void renderSources(const ItemSourcesResponse& sources);
    void openSourceDrawer();
    void closeSourceDrawer();
    void updatePrimaryActionLabels();
    void renderSeriesArea();
    void renderMovieArea();
    void renderSeasonEpisodes(int seasonIndex, bool focusFirstEpisode = false);  // -1 = specials
    void stepEpisodePage(int delta);
    void stepSeason(int delta);
    void triggerPrimaryPlay();
    void playItemSource(const std::string& itemId,
                        const std::string& sourceId,
                        const std::string& episodeSubtitle);
    void toggleWatchlist();

    std::string mediaId_;
    MediaCard previewCard_;
    MediaDetail detail_;
    MediaItemsResponse items_;
    ItemSourcesResponse latestSourcesResp_;
    std::vector<MediaSourceDto> latestSources_;
    bool hasDetail_ = false;
    bool hasItems_ = false;
    bool hasSourcesResp_ = false;
    bool autoRefreshedQuark_ = false;
    bool sourceDrawerOpen_ = false;
    std::shared_ptr<void> sourceRequest_;
    std::string selectedItemId_;
    std::string selectedItemSubtitle_;
    int selectedSeasonIdx_ = 0;
    int selectedSourceTier_ = 0;  // 0 = quark_premium, 1 = standard
    bool episodeSortDesc_ = false;
    bool episodeMatrixMode_ = true;
    int episodeRangePage_ = 0;

    ZfImage* backdropImg_ = nullptr;
    brls::ScrollingFrame* scroll_ = nullptr;
    brls::Box* body_ = nullptr;
    brls::Label* loadingLabel_ = nullptr;
    brls::Box* quarkBadgeBox_ = nullptr;
    brls::Label* quarkBadgeLabel_ = nullptr;
    ZfPillButton* playBtn_ = nullptr;
    ZfPillButton* watchlistBtn_ = nullptr;
    ZfPillButton* sourceDrawerBtn_ = nullptr;
    brls::Box* sourceDrawerBackdrop_ = nullptr;
    brls::View* drawerReturnFocus_ = nullptr;
    ZfPillButton* refreshSourcesBtn_ = nullptr;
    brls::Box* sourceDockBox_ = nullptr;
    brls::View* firstQuarkSourceBtn_ = nullptr;
    brls::View* firstStandardSourceBtn_ = nullptr;
    brls::Label* fullSourceNameLabel_ = nullptr;
    brls::Box* kindSectionBox_ = nullptr;
    brls::Box* episodesListBox_ = nullptr;
    brls::Label* episodeFocusInfoLabel_ = nullptr;
    std::function<void()> requestDetailCursorSoftEmerge_;
};

// Main Home Floating Top-Nav Activity ("ZhenFlow.")
class ZfMainActivity : public ZfActivity {
public:
    explicit ZfMainActivity(int initialTab = 0, const std::string& initialSearchQuery = "");

    brls::View* createContentView() override;
    void onContentAvailable() override;
    void willDisappear(bool resetState = false) override;

private:
    brls::View* buildHomeTab();
    brls::View* buildDiscoverTab();
    brls::View* buildSearchTab();
    brls::View* buildProfileTab();

    bool isFocusInTopNav() const;
    void resetTabTransientState();
    void cancelPendingTabDebounce();
    void scheduleDebouncedTabCommit(uint64_t seq);
    void flushPendingTabCommit(bool moveFocusToContent);
    void switchTabByDelta(int delta);
    void focusTabSafe(int idx);
    void activateTab(int idx, bool moveFocusToContent = true, int transitionDir = 0);
    void updateTopNavVisuals();
    brls::View* resolveActiveTabFirstFocus();
    void focusActiveTabContent();
    void reloadHomeTab(brls::Box* container, bool moveFocus = false);
    void populateHomeTab(brls::Box* container, const HomeResponse& home, bool refocus = false);
    void applyHomeHero(size_t idx);
    void playHeroMedia(const MediaCard& card);
    void playContinueWatchingItem(const ContinueWatchingItem& cw);
    void playHistoryEntry(const WatchHistoryEntry& h);
    void loadDiscoverPage(brls::Box* gridBox, brls::Label* statusLbl, brls::Label* pageLbl,
                          brls::ScrollingFrame* scroll = nullptr, bool focusFirstCard = false);
    void triggerSearch(const std::string& query, brls::Box* resultsBox, brls::Label* statusLbl);
    void renderSearchIdleDiscovery(brls::Box* resultsBox,
                                   brls::Label* statusLbl,
                                   std::function<void(const std::string&)> onPickQuery);
    void populateProfileTab(brls::Box* container, bool refocus = false);

    int initialTab_ = 0;
    int activeTabIdx_ = 0;
    cursor::TabSwitchController tabCtrl_{};
    size_t tabDebounceHandle_ = 0;
    bool hasTabDebounce_ = false;
    uint64_t tabGeneration_ = 0;
    bool pendingFocusToContent_ = false;
    bool suppressNavFocusSwitch_ = false;
    brls::View* activeTabFirstFocus_ = nullptr;
    ZfFocusSink* transitionSink_ = nullptr;
    brls::Box* topNavBar_ = nullptr;
    ZfLiquidNavRow* navRow_ = nullptr;
    std::vector<ZfPillButton*> navTabButtons_;
    brls::Box* tabContentHost_ = nullptr;
    brls::Label* bottomHintLabel_ = nullptr;
    std::function<void()> requestCursorSoftEmerge_;
    std::function<void(int)> startPageTransition_;
    std::shared_ptr<int> tabRequest_;
    std::shared_ptr<int> discoverRequest_;
    std::shared_ptr<void> searchRequest_;
    std::string searchQuery_;
    std::string searchCategoryFilter_ = "all";
    std::vector<std::string> searchHotTitles_;
    discover::DiscoverFilterState discover_{};
    int64_t discoverTotal_ = 0;
    struct HomeRowTarget {
        std::string sectionKey;
        std::string title;
        bool openLibraryTab = false;
    };
    std::vector<brls::View*> homeRowAnchors_;
    std::vector<HomeRowTarget> homeRowTargets_;
    brls::ScrollingFrame* homeScroll_ = nullptr;
    std::vector<MediaCard> homeHeroCards_;
    size_t homeHeroIdx_ = 0;
    ZfImage* homeHeroBackdrop_ = nullptr;
    brls::Label* homeHeroEyebrow_ = nullptr;
    brls::Label* homeHeroTitle_ = nullptr;
    brls::Label* homeHeroMeta_ = nullptr;
    ZfPillButton* homeHeroPlayBtn_ = nullptr;
    ZfPillButton* homeHeroDetailBtn_ = nullptr;
    ZfPillButton* homeHeroWatchlistBtn_ = nullptr;
    ZfPillButton* homeHeroShuffleBtn_ = nullptr;
    std::vector<brls::View*> librarySectionAnchors_;
    brls::ScrollingFrame* libraryScroll_ = nullptr;
    int profileSectionMode_ = 0;  // 0 = 片单与历史, 1 = 账号与夸克, 2 = 偏好设置
    std::string watchlistCategoryFilter_ = "all";
    bool homeSnapshotRendered_ = false;
};

// Launches headless auto-login or normal startup route
void launchStartupActivity();

// Stops & joins the background poster image fetch worker pool cleanly before exit
void shutdownImageFetchPool();

}  // namespace zf
