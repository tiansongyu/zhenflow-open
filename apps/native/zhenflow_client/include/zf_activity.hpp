#pragma once

#include <borealis/core/activity.hpp>
#include <memory>

namespace zf {

// Only the UI thread accesses the Activity. Background jobs carry a weak reference
// through to their UI callback so a late response cannot revive a closed screen.
class ZfActivity : public brls::Activity {
public:
    std::weak_ptr<int> lifetime() const { return lifetime_; }

    void holdPlaybackRequest(std::shared_ptr<void> lease) { playbackRequest_ = std::move(lease); }
    std::shared_ptr<void> takePlaybackRequest() { return std::move(playbackRequest_); }
    void willDisappear(bool resetState = false) override {
        playbackRequest_.reset();
        brls::Activity::willDisappear(resetState);
    }
private:
    std::shared_ptr<void> playbackRequest_;
    std::shared_ptr<int> lifetime_ = std::make_shared<int>(0);
};

}  // namespace zf
