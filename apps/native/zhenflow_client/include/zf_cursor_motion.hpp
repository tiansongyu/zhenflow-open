#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace zf {
namespace cursor {

struct CursorRect {
    float x = 0.0f;
    float y = 0.0f;
    float w = 0.0f;
    float h = 0.0f;
    float r = 12.0f;

    bool valid() const { return w >= 2.0f && h >= 2.0f; }
    float cx() const { return x + w * 0.5f; }
    float cy() const { return y + h * 0.5f; }
};

inline float clampDt(float dt) {
    if (!(dt > 0.0f)) return 0.0f;
    return std::min(dt, 0.05f);
}

// Frame-rate independent exponential damping (zero overshoot, silky at 60fps).
inline float expDamp(float current, float target, float speed, float dt) {
    float cdt = clampDt(dt);
    if (cdt <= 0.0f) return current;
    float alpha = 1.0f - std::exp(-speed * cdt);
    return current + (target - current) * alpha;
}

inline float centerDistance(const CursorRect& a, const CursorRect& b) {
    float dx = a.cx() - b.cx();
    float dy = a.cy() - b.cy();
    return std::sqrt(dx * dx + dy * dy);
}

// Unified Magic Morph focus ring physics:
// - Short/medium focus hops glide & morph smoothly (x, y, w, h, radius).
// - Long cross-screen hops or explicit tab transitions switch to a calm
//   in-place soft emerge (fade 0->1 + subtle scale 0.965->1.0), never streaking
//   across half the viewport.
// - Once settled on a target, locks 1:1 to scrolling/lifting frames with zero lag.
struct GlidingCursorState {
    static constexpr float kMaxGlideDistance = 540.0f;
    static constexpr float kGlideSpeed       = 24.0f;
    static constexpr float kOpacitySpeed     = 16.0f;
    static constexpr float kScaleSpeed       = 18.0f;
    static constexpr float kBumpReturnSpeed  = 26.0f;
    static constexpr float kSoftEmergeScale  = 0.965f;
    static constexpr float kSettleEpsilon    = 0.75f;

    bool initialized = false;
    bool gliding = false;
    bool softEmergePending = false;
    bool lastTransitionWasSoftEmerge = false;
    uintptr_t lastTargetId = 0;
    CursorRect current{};
    float opacity = 0.0f;
    float scale = 1.0f;
    float bumpX = 0.0f;
    float bumpY = 0.0f;

    void requestSoftEmerge() {
        softEmergePending = true;
    }

    void triggerBump(int dx, int dy) {
        bumpX = static_cast<float>(std::clamp(dx, -1, 1)) * 5.0f;
        bumpY = static_cast<float>(std::clamp(dy, -1, 1)) * 5.0f;
    }

    void hide() {
        initialized = false;
        gliding = false;
        lastTargetId = 0;
        opacity = 0.0f;
        scale = 1.0f;
        bumpX = 0.0f;
        bumpY = 0.0f;
    }

    void update(uintptr_t targetId, const CursorRect& target, float dt) {
        if (!target.valid() || targetId == 0) {
            return;
        }
        float cdt = clampDt(dt);

        if (!initialized) {
            current = target;
            initialized = true;
            gliding = false;
            lastTargetId = targetId;
            softEmergePending = false;
            lastTransitionWasSoftEmerge = true;
            opacity = 0.0f;
            scale = kSoftEmergeScale;
        } else if (targetId != lastTargetId) {
            float dist = centerDistance(current, target);
            if (softEmergePending || dist > kMaxGlideDistance) {
                current = target;
                gliding = false;
                opacity = 0.0f;
                scale = kSoftEmergeScale;
                lastTransitionWasSoftEmerge = true;
            } else {
                gliding = true;
                lastTransitionWasSoftEmerge = false;
                if (opacity < 0.35f) opacity = 0.35f;
                scale = 1.0f;
            }
            softEmergePending = false;
            lastTargetId = targetId;
        } else {
            softEmergePending = false;
        }

        if (gliding) {
            current.x = expDamp(current.x, target.x, kGlideSpeed, cdt);
            current.y = expDamp(current.y, target.y, kGlideSpeed, cdt);
            current.w = expDamp(current.w, target.w, kGlideSpeed, cdt);
            current.h = expDamp(current.h, target.h, kGlideSpeed, cdt);
            current.r = expDamp(current.r, target.r, kGlideSpeed, cdt);

            float maxErr = std::max({
                std::fabs(current.x - target.x),
                std::fabs(current.y - target.y),
                std::fabs(current.w - target.w),
                std::fabs(current.h - target.h),
                std::fabs(current.r - target.r)
            });
            if (maxErr <= kSettleEpsilon) {
                current = target;
                gliding = false;
            }
        } else {
            // Pixel-locked tracking once settled so scrolling & card lift have zero lag.
            current = target;
        }

        opacity = expDamp(opacity, 1.0f, kOpacitySpeed, cdt);
        if (opacity > 0.995f) opacity = 1.0f;

        scale = expDamp(scale, 1.0f, kScaleSpeed, cdt);
        if (std::fabs(1.0f - scale) < 0.001f) scale = 1.0f;

        bumpX = expDamp(bumpX, 0.0f, kBumpReturnSpeed, cdt);
        bumpY = expDamp(bumpY, 0.0f, kBumpReturnSpeed, cdt);
        if (std::fabs(bumpX) < 0.05f) bumpX = 0.0f;
        if (std::fabs(bumpY) < 0.05f) bumpY = 0.0f;
    }

    CursorRect renderedRect() const {
        float sw = current.w * scale;
        float sh = current.h * scale;
        CursorRect out;
        out.x = current.cx() - sw * 0.5f + bumpX;
        out.y = current.cy() - sh * 0.5f + bumpY;
        out.w = sw;
        out.h = sh;
        out.r = std::min(current.r * scale, std::min(sw, sh) * 0.5f);
        return out;
    }
};

// Shared liquid capsule sliding behind the active top navigation tab.
struct LiquidPillState {
    static constexpr float kSlideSpeed = 19.0f;
    static constexpr float kBoostSpeed = 16.0f;

    bool initialized = false;
    float x = 0.0f;
    float y = 0.0f;
    float w = 0.0f;
    float h = 0.0f;
    float focusBoost = 0.0f;  // 0 = content focused, 1 = active nav tab focused

    void update(float targetX, float targetY, float targetW, float targetH, bool navFocused, float dt) {
        if (targetW < 2.0f || targetH < 2.0f) return;
        float cdt = clampDt(dt);
        if (!initialized) {
            x = targetX;
            y = targetY;
            w = targetW;
            h = targetH;
            focusBoost = navFocused ? 1.0f : 0.0f;
            initialized = true;
            return;
        }
        x = expDamp(x, targetX, kSlideSpeed, cdt);
        y = expDamp(y, targetY, kSlideSpeed, cdt);
        w = expDamp(w, targetW, kSlideSpeed, cdt);
        h = expDamp(h, targetH, kSlideSpeed, cdt);
        focusBoost = expDamp(focusBoost, navFocused ? 1.0f : 0.0f, kBoostSpeed, cdt);
    }
};

// Subtle directional page slide-fade when switching main tabs.
struct PageTransitionState {
    static constexpr float kSlideDistance = 24.0f;
    static constexpr float kSlideSpeed    = 20.0f;
    static constexpr float kFadeSpeed     = 18.0f;

    bool active = false;
    float offsetX = 0.0f;
    float alpha = 1.0f;

    // dir: +1 = moving right (ZR), -1 = moving left (ZL), 0 = pure soft fade
    void start(int dir) {
        active = true;
        offsetX = static_cast<float>(std::clamp(dir, -1, 1)) * kSlideDistance;
        alpha = 0.08f;
    }

    void update(float dt) {
        if (!active) return;
        float cdt = clampDt(dt);
        offsetX = expDamp(offsetX, 0.0f, kSlideSpeed, cdt);
        alpha = expDamp(alpha, 1.0f, kFadeSpeed, cdt);
        if (std::fabs(offsetX) < 0.25f && alpha > 0.992f) {
            offsetX = 0.0f;
            alpha = 1.0f;
            active = false;
        }
    }
};

// Smooth vertical lift easing for cinema media cards (0 -> -5px on focus).
struct CardLiftState {
    static constexpr float kFocusedLiftY = -5.0f;
    static constexpr float kLiftSpeed    = 22.0f;

    float currentY = 0.0f;
    float targetY = 0.0f;

    void setFocused(bool focused) {
        targetY = focused ? kFocusedLiftY : 0.0f;
    }

    float update(float dt) {
        float cdt = clampDt(dt);
        currentY = expDamp(currentY, targetY, kLiftSpeed, cdt);
        if (std::fabs(currentY - targetY) < 0.08f) {
            currentY = targetY;
        }
        return currentY;
    }
};

// Scheme 1 ZL/ZR Tab Switch Controller:
// - Instant visualTab feedback for the liquid top-nav capsule.
// - 120ms rapid-tap debounce so tapping ZR multiple times glides straight to
//   the final tab without flashing intermediate pages.
// - Preserves user's zone: pressing ZL/ZR while in content keeps focus in
//   content (soft in-place emerge, never flashing top nav); pressing ZL/ZR
//   while in top nav keeps focus calmly in top nav until DOWN / A.
// - Anti-focus-steal guard: if user manually moved into top nav during async
//   content loading, async completion never yanks focus back down.
struct TabSwitchController {
    static constexpr int kTabCount  = 4;
    static constexpr int kDebounceMs = 120;

    int activeTab = 0;
    int visualTab = 0;
    bool pendingCommit = false;
    int pendingDirection = 0;
    bool pendingMoveToContent = true;
    uint64_t commitSeq = 0;

    static int wrapTab(int idx) {
        int r = idx % kTabCount;
        return r < 0 ? r + kTabCount : r;
    }

    static int shortestDirection(int fromIdx, int toIdx) {
        if (fromIdx == toIdx) return 0;
        int rightSteps = (toIdx - fromIdx + kTabCount) % kTabCount;
        int leftSteps  = (fromIdx - toIdx + kTabCount) % kTabCount;
        return (rightSteps <= leftSteps) ? 1 : -1;
    }

    // Triggered by ZL (-1) or ZR (+1). Returns new commitSeq to schedule after kDebounceMs.
    uint64_t requestStep(int delta, bool currentlyInTopNav) {
        int step = (delta >= 0) ? 1 : -1;
        visualTab = wrapTab(visualTab + step);
        pendingDirection = step;
        pendingMoveToContent = !currentlyInTopNav;
        pendingCommit = (visualTab != activeTab);
        ++commitSeq;
        return commitSeq;
    }

    // Triggered by cursor hovering a top-nav pill (currentlyInTopNav=true) or shortcut (immediate=true).
    uint64_t requestDirect(int idx, bool currentlyInTopNav, bool immediate = false) {
        int clamped = wrapTab(idx);
        pendingDirection = shortestDirection(visualTab, clamped);
        visualTab = clamped;
        pendingMoveToContent = !currentlyInTopNav;
        ++commitSeq;
        pendingCommit = !immediate && (visualTab != activeTab);
        if (immediate) {
            activeTab = visualTab;
        }
        return commitSeq;
    }

    bool shouldCommit(uint64_t seq) const {
        return pendingCommit && seq == commitSeq;
    }

    bool flushPending() {
        if (!pendingCommit) return false;
        pendingCommit = false;
        activeTab = visualTab;
        return true;
    }

    void markCommitted() {
        pendingCommit = false;
        activeTab = visualTab;
    }

    // Anti-focus-steal rule for async Home / Profile tabs.
    static bool shouldAsyncAutoFocus(bool pendingFocusToContent,
                                     bool explicitRefocus,
                                     bool focusWasInsideContainer,
                                     bool focusCurrentlyInTopNav) {
        if (explicitRefocus) return true;
        if (focusCurrentlyInTopNav) return false;
        return pendingFocusToContent || focusWasInsideContainer;
    }
};

}  // namespace cursor
}  // namespace zf
