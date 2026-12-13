#pragma once

#include "zf_models.hpp"
#include "zf_activity.hpp"
#include "zf_player_volume.hpp"
#include "zf_preferences.hpp"

#include <borealis.hpp>
#include <mpv/client.h>
#include <mpv/render.h>

#ifdef BOREALIS_USE_DEKO3D
#include <deko3d.hpp>
#include <mpv/render_dk3d.h>
#elif defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
#include <glad/glad.h>
#include <mpv/render_gl.h>
#endif

#include <atomic>
#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace zf {

struct RangeRequest;

struct MpvTrackInfo {
    int64_t id = 0;
    std::string type;  // "sub" | "audio"
    std::string title;
    std::string lang;
    std::string externalFilename;
    bool selected = false;
    bool external = false;
};

class ZfScrollingFrame;

class ZfVideoView : public brls::View {
public:
    ZfVideoView();
    ~ZfVideoView() override;

    bool initPlayer();
    void shutdownPlayer();

    void playPlan(const PlaybackPlan& plan, const std::string& mediaTitle, double overrideResumeSec = -1.0);
    void stopForSwitch(const std::string& statusMsg = "正在切换片源...");
    void markSwitchFailed(const std::string& statusMsg);
    void switchStreamUrl(const std::string& rawUrl,
                         const std::map<std::string, std::string>& headers,
                         double resumeSec);

    void togglePause();
    void setPaused(bool paused);
    void seekRelative(double seconds);

    // Cinema controls
    void setSpeed(double speed);
    double getSpeed() const { return speed_; }

    void setVolume(int volume);
    int getVolume() const { return volumeState_.volume; }
    void setMuted(bool muted);
    bool isMuted() const { return volumeState_.muted; }
    void toggleMute();
    int stepVolume(int delta);
    PlayerVolumeState getVolumeState() const { return volumeState_; }

    void setSubtitleDelay(double sec);
    double getSubtitleDelay() const { return subDelaySec_; }

    void setSubtitleScale(double scale);
    double getSubtitleScale() const { return subScale_; }

    void setAspectMode(const std::string& mode);  // "auto" | "fill" | "16:9" | "4:3" | "21:9"
    std::string getAspectMode() const { return aspectMode_; }

    void setHwdecEnabled(bool enabled);
    bool isHwdecEnabled() const { return hwdecEnabled_; }

    void addAndSelectExternalSubtitle(const std::string& resolvedUrl, const std::string& label);
    void setExternalSubtitle(const std::string& key, const std::string& sourcePathOrUrl, const std::string& label);
    void clearExternalSubtitlePreference();
    void setSubtitleLoadCallback(std::function<void(bool ok, const std::string& key, const std::string& label, const std::string& error)> cb);
    void selectSubtitleTrack(int64_t sid);  // 0 = off
    void selectAudioTrack(int64_t aid);
    std::vector<MpvTrackInfo> queryTracks(const std::string& trackType) const;
    void setScreenKeepAwake(bool keepAwake, bool forceReassert = false);
    void refreshScreenKeepAwake();
    bool isScreenKeepAwake() const { return screenKeepAwake_; }

    const std::string& playingQuality() const { return playingQuality_; }
    const std::string& getHwdecCurrent() const { return hwdecCurrent_; }
    int64_t getFrameDropCount() const { return frameDropCount_; }
    int64_t getDecoderFrameDropCount() const { return decoderFrameDropCount_; }
    bool isPaused() const { return paused_; }
    bool isEofReached() const { return eofReached_; }
    bool isPlaybackCompleted() const { return eofReached_ && fileLoaded_ && !loadingActive_ && !stoppingForSwitch_; }
    bool isActiveOrLoading() const { return streamActive_ || fileLoaded_ || loadingActive_ || stoppingForSwitch_; }
    bool isRenderReady() const { return renderReady_; }
    double getPositionSeconds() const { return positionSec_; }
    double getDurationSeconds() const { return durationSec_; }
    int getVideoWidth() const { return videoWidth_; }
    int getVideoHeight() const { return videoHeight_; }
    std::string getStatusText() const { return statusText_; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override;

private:
    static void onMpvUpdate(void* ctx);
    static void onMpvWakeup(void* ctx);

    void pollMpvEvents();
    void initRenderContext();
    void ensureFbo(float width, float height);
    void destroyFbo();
    void applyStreamHeaders(const std::map<std::string, std::string>& headers);
    void resetStreamHeaders();
    void dispatchLoadStreamNow(const std::string& rawUrl,
                               const std::map<std::string, std::string>& headers,
                               double resumeSec);
    void applyVolumeToMpv();
    void attachDesiredExternalSubtitle();
    void drawFallbackOverlay(NVGcontext* vg, float x, float y, float width, float height);
    void updatePlaybackPowerState();
    void updateCachedTrackList(const mpv_node& node);
    bool tryAdaptiveDowngrade(const char* reason);
    bool enforceSwitchResolutionGuard();

#ifdef __SWITCH__
    bool initSoftwareOutput();
    void drawSoftwareFrame(NVGcontext* vg, float x, float y, float width, float height);
    uint8_t* softwarePixels_ = nullptr;
    int softwareTexture_ = 0;
#endif
    mpv_handle* mpv_ = nullptr;
    mpv_render_context* mpvCtx_ = nullptr;

    bool initialized_ = false;
    bool renderReady_ = false;
    bool paused_ = false;
    bool eofReached_ = false;
    bool autoStartPending_ = false;
    double positionSec_ = 0.0;
    double durationSec_ = 0.0;
    double pendingResumeSec_ = 0.0;
    double speed_ = 1.0;
    PlayerVolumeState volumeState_{};
    double subDelaySec_ = 0.0;
    double subScale_ = 1.0;
    int videoWidth_ = 0;
    int videoHeight_ = 0;
    std::string aspectMode_ = "auto";
    std::string mediaTitle_;
    std::string statusText_ = "正在初始化播放器...";
    PlaybackPlan currentPlan_;
    std::vector<std::string> attemptedUrls_;
    std::shared_ptr<const RangeRequest> rangeRequest_;
    std::string activeUrl_;
    uint64_t rangeSequence_ = 0;
    bool fileLoaded_ = false;
    bool loadingActive_ = false;
    bool streamActive_ = false;
    bool stoppingForSwitch_ = false;
    struct PendingStreamLoad {
        std::string rawUrl;
        std::map<std::string, std::string> headers;
        double resumeSec = 0.0;
        std::chrono::steady_clock::time_point queuedAt{};
    };
    std::optional<PendingStreamLoad> pendingSwitchLoad_;
    std::string playingQuality_;
    bool hwdecEnabled_ = true;
    std::string hwdecCurrent_;
    int64_t frameDropCount_ = 0;
    int64_t decoderFrameDropCount_ = 0;
    bool screenKeepAwake_ = false;
    bool bufferingNow_ = false;
    std::chrono::steady_clock::time_point bufferingSince_{};
    std::chrono::steady_clock::time_point rebufferWindowStart_{};
    int rebufferCount_ = 0;
    std::chrono::steady_clock::time_point lastDowngradeAt_{};

    struct ActiveExternalSub {
        std::string key;
        std::string source;
        std::string label;
    };
    struct PendingSubAdd {
        std::string key;
        std::string source;
        std::string label;
    };
    std::optional<ActiveExternalSub> desiredExternalSub_;
    std::map<std::string, int64_t> externalSubSids_;
    std::map<std::string, std::string> externalSubSources_;
    std::map<uint64_t, PendingSubAdd> pendingSubAdds_;
    std::vector<MpvTrackInfo> cachedSubTracks_;
    std::vector<MpvTrackInfo> cachedAudioTracks_;
    uint64_t nextSubReplyId_ = 1000;
    std::function<void(bool ok, const std::string& key, const std::string& label, const std::string& error)> onSubtitleLoadResult_;

#ifdef BOREALIS_USE_DEKO3D
    DkFence readyFence_{};
    DkFence doneFence_{};
    mpv_deko3d_fbo dkFbo_{nullptr, &readyFence_, &doneFence_, 1280, 720, DkImageFormat_RGBA8_Unorm};
    mpv_render_param dkRenderParams_[2]{};
#elif defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
    GLint defaultFbo_ = 0;
    GLuint mediaFbo_ = 0;
    GLuint mediaTex_ = 0;
    GLuint shaderProg_ = 0;
    GLuint vbo_ = 0;
    GLuint ebo_ = 0;
    GLuint vao_ = 0;
    int fboWidth_ = 0;
    int fboHeight_ = 0;
    mpv_opengl_fbo mpvFbo_{0, 0, 0, 0};
    int flipY_ = 1;
    int blockForTargetTime_ = 0;
    mpv_render_param renderParams_[4]{};
#endif

    std::shared_ptr<std::atomic<bool>> alive_ = std::make_shared<std::atomic<bool>>(true);
    std::atomic<bool> framePending_{false};
    std::atomic<bool> eventsPending_{false};
};

class ZfCinemaScrubber;
class ZfPlayPauseBadge;
class ZfSpeakerIcon;
class ZfVolumeBar;
class ZfPillButton;

class ZfPlayerActivity : public ZfActivity {
public:
    ZfPlayerActivity(const PlaybackPlan& plan,
                     const std::string& mediaTitle,
                     const std::string& episodeSubtitle = "",
                     std::vector<MediaSourceDto> alternateSources = {},
                     std::shared_ptr<void> playbackPriority = {},
                     MediaItemsResponse seriesItems = {},
                     std::string contentCategory = "");
    ~ZfPlayerActivity() override;

    brls::View* createContentView() override;
    void onContentAvailable() override;
    void willDisappear(bool resetState = false) override;

private:
    void syncProgressNow(bool forceSync);
    void refreshOsd();
    void showOsdTemporarily();
    void updateMetaLabel();
    void updateTitleLabel();
    void fetchOnlineSubtitles(bool userInitiated = false);
    void fetchAlternateSourcesIfNeeded();
    void selectExternalSubtitle(size_t idx, bool showToast = true);

    void toggleControlMenu();
    void closeControlMenu();
    void scheduleRebuildControlMenu(const std::string& focusKey = "");
    void rebuildControlMenu(const std::string& focusKey = "");
    void updateControlMenuStatesInPlace();
    void stepSpeed(int delta);
    void adjustVolume(int delta);
    void setVolumeLevel(int volume);
    void toggleMuteAction();
    void showVolumeHud();
    void triggerProgressiveSeek(int dir);
    void skipIntroAction();
    void showSeekHud(double deltaSec);
    void updateSmartOverlays();
    void switchVariant(size_t variantIdx);
    void switchSource(const std::string& sourceId);
    void switchToEpisode(const PlayableItemDto& ep, bool autoAdvance = false);
    void autoAdvanceToNextEpisode();
    void handlePlaybackEof();
    void syncDrawerEpisodeSelectionToCurrent();
    const PlayableItemDto* findAdjacentEpisode(int delta) const;

    std::shared_ptr<void> playbackPriority_;
    bool searchingSources_ = false;
    bool searchingSubtitles_ = false;
    bool subtitleUserDisabled_ = true;
    PlaybackPlan plan_;
    std::string mediaTitle_;
    std::string episodeSubtitle_;
    std::string contentCategory_;
    MediaItemsResponse seriesItems_;
    int drawerSeasonIdx_ = 0;      // -1 = specials
    int drawerRangePage_ = 0;
    bool drawerSortDesc_ = false;
    std::vector<MediaSourceDto> alternateSources_;
    std::vector<SubtitleTrack> externalSubtitles_;
    std::map<std::string, std::string> cachedSubFiles_;
    int activeExternalSubIdx_ = -1;
    int loadingExternalSubIdx_ = -1;
    int64_t activeEmbeddedSubId_ = 0;
    int64_t activeAudioTrackId_ = 0;
    std::string activeExternalSubUrl_;
    std::string activeQualityLabel_;
    std::string nextItemId_;
    std::string eofHandledItemId_;
    bool autoAdvancing_ = false;
    uint64_t switchGeneration_ = 0;
    bool menuRebuildScheduled_ = false;
    std::string pendingFocusKey_;

    ZfVideoView* videoView_ = nullptr;
    brls::Box* osdContainer_ = nullptr;
    brls::Label* titleLabel_ = nullptr;
    brls::Label* metaLabel_ = nullptr;
    brls::Label* timeLabel_ = nullptr;
    brls::Label* remainLabel_ = nullptr;
    brls::Label* stateLabel_ = nullptr;
    ZfPlayPauseBadge* playBadge_ = nullptr;
    ZfCinemaScrubber* scrubber_ = nullptr;
    brls::Box* volumeHudBox_ = nullptr;
    ZfSpeakerIcon* volumeSpeakerIcon_ = nullptr;
    ZfVolumeBar* volumeBar_ = nullptr;
    brls::Label* volumeHudLabel_ = nullptr;
    int volumeHudHideTicks_ = 0;

    // Progressive seek target preview capsule
    brls::Box* seekHudBox_ = nullptr;
    brls::Label* seekHudLabel_ = nullptr;
    int seekHudHideTicks_ = 0;
    prefs::ProgressiveSeekState seekState_{};

    // Pre-EOF 20s Next Episode floating pill & Skip Intro floating pill
    brls::Box* nextEpBannerBox_ = nullptr;
    brls::Label* nextEpBannerLabel_ = nullptr;
    bool nextEpBannerVisible_ = false;
    bool nextEpBannerDismissed_ = false;

    brls::Box* skipIntroBannerBox_ = nullptr;
    brls::Label* skipIntroBannerLabel_ = nullptr;

    // Controller-friendly cinema control drawer (Speed / Quality / Subtitles / Aspect / Audio)
    brls::Box* menuBackdrop_ = nullptr;
    ZfScrollingFrame* drawerScroll_ = nullptr;
    brls::Box* menuContent_ = nullptr;
    std::map<std::string, ZfPillButton*> menuButtons_;
    std::map<std::string, std::string> menuButtonBaseLabels_;
    std::map<std::string, brls::Label*> menuSectionLabels_;
    std::vector<int64_t> drawerEmbeddedSubIds_;
    std::vector<int64_t> drawerAudioTrackIds_;
    bool menuOpen_ = false;

    brls::RepeatingTimer uiTimer_;
    brls::Event<bool>::Subscription windowFocusSub_{};
    bool hasWindowFocusSub_ = false;
    int64_t revision_ = 1;
    int ticksSinceProgressSync_ = 0;
    int ticksSinceWakeKeepAlive_ = 0;
    int osdAutoHideTicks_ = 12;  // 500ms ticks -> 6s visible initially
    bool osdVisible_ = true;
    bool syncedOnExit_ = false;
};

}  // namespace zf
