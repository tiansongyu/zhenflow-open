#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <vector>

namespace zf {
namespace spatial {

struct SpatialRect {
    float x = 0.0f;
    float y = 0.0f;
    float w = 0.0f;
    float h = 0.0f;

    float minX() const { return x; }
    float maxX() const { return x + w; }
    float minY() const { return y; }
    float maxY() const { return y + h; }
    float midX() const { return x + w * 0.5f; }
    float midY() const { return y + h * 0.5f; }
};

enum class SpatialAxis {
    VERTICAL,    // UP / DOWN: align horizontally (X overlap & midX distance)
    HORIZONTAL,  // LEFT / RIGHT: align vertically (Y overlap & midY distance)
};

// Picks the candidate index in `candidates` that best aligns spatially with `origin`
// when moving along `axis` (`movingPositive`: true for DOWN/RIGHT, false for UP/LEFT).
inline int pickSpatiallyAlignedIndex(const SpatialRect& origin,
                                     const std::vector<SpatialRect>& candidates,
                                     SpatialAxis axis,
                                     bool movingPositive,
                                     const std::vector<bool>* inViewport = nullptr) {
    if (candidates.empty()) return -1;

    bool anyVisible = false;
    if (inViewport && inViewport->size() == candidates.size()) {
        for (bool v : *inViewport) {
            if (v) {
                anyVisible = true;
                break;
            }
        }
    }

    int bestIdx = -1;
    double bestScore = std::numeric_limits<double>::infinity();

    for (size_t i = 0; i < candidates.size(); ++i) {
        if (anyVisible && !(*inViewport)[i]) continue;

        const SpatialRect& c = candidates[i];
        double primaryDist = 0.0;
        double overlap = 0.0;
        double travelDist = 0.0;

        if (axis == SpatialAxis::VERTICAL) {
            primaryDist = std::fabs(static_cast<double>(c.midX() - origin.midX()));
            overlap = std::max(0.0, static_cast<double>(std::min(origin.maxX(), c.maxX()) -
                                                        std::max(origin.minX(), c.minX())));
            travelDist = movingPositive
                             ? std::max(0.0, static_cast<double>(c.minY() - origin.maxY()))
                             : std::max(0.0, static_cast<double>(origin.minY() - c.maxY()));
        } else {
            primaryDist = std::fabs(static_cast<double>(c.midY() - origin.midY()));
            overlap = std::max(0.0, static_cast<double>(std::min(origin.maxY(), c.maxY()) -
                                                        std::max(origin.minY(), c.minY())));
            travelDist = movingPositive
                             ? std::max(0.0, static_cast<double>(c.minX() - origin.maxX()))
                             : std::max(0.0, static_cast<double>(origin.minX() - c.maxX()));
        }

        double overlapBonus = (overlap > 1.0) ? -500.0 : 0.0;
        double score = travelDist * 4.0 + primaryDist * 2.0 + overlapBonus;

        if (score < bestScore) {
            bestScore = score;
            bestIdx = static_cast<int>(i);
        }
    }

    return bestIdx;
}

// Pure horizontal shelf scroll target: centers focused card smoothly while clamping to
// [0, max(0, contentW - viewportW)]. Guarantees the entire card [itemX, itemX + itemW]
// stays strictly inside [targetScroll, targetScroll + viewportW] whenever itemW <= viewportW.
inline float computeHorizontalScrollTarget(float itemX,
                                           float itemW,
                                           float viewportW,
                                           float contentW) {
    if (viewportW <= 0.0f || contentW <= viewportW) return 0.0f;
    const float rightLimit = std::max(0.0f, contentW - viewportW);
    const float ideal = itemX + itemW * 0.5f - viewportW * 0.5f;
    return std::clamp(ideal, 0.0f, rightLimit);
}

}  // namespace spatial
}  // namespace zf

#ifndef ZF_SPATIAL_NAV_PURE

#include <borealis/core/application.hpp>
#include <borealis/core/box.hpp>
#include <borealis/views/h_scrolling_frame.hpp>
#include <borealis/views/scrolling_frame.hpp>
#include <borealis/views/sidebar.hpp>

namespace zf {

namespace detail {

inline void collectFocusableLeaves(brls::View* node,
                                   bool hasClip,
                                   const brls::Rect& clipRect,
                                   std::vector<brls::View*>& outViews,
                                   std::vector<spatial::SpatialRect>& outRects,
                                   std::vector<bool>& outVisible) {
    if (!node || node->getVisibility() != brls::Visibility::VISIBLE || node->getAlpha() <= 0.0f) {
        return;
    }

    auto* box = dynamic_cast<brls::Box*>(node);
    const size_t beforeCount = outViews.size();

    if (box) {
        bool nextHasClip = hasClip;
        brls::Rect nextClip = clipRect;
        bool actsAsClip = node->getClipsToBounds() ||
                          dynamic_cast<brls::ScrollingFrame*>(node) != nullptr ||
                          dynamic_cast<brls::HScrollingFrame*>(node) != nullptr;
        if (actsAsClip) {
            brls::Rect f = node->getFrame();
            if (f.getWidth() > 0.5f && f.getHeight() > 0.5f) {
                if (!nextHasClip) {
                    nextClip = f;
                    nextHasClip = true;
                } else {
                    float x1 = std::max(nextClip.getMinX(), f.getMinX());
                    float y1 = std::max(nextClip.getMinY(), f.getMinY());
                    float x2 = std::min(nextClip.getMaxX(), f.getMaxX());
                    float y2 = std::min(nextClip.getMaxY(), f.getMaxY());
                    nextClip = brls::Rect(x1, y1, std::max(0.0f, x2 - x1), std::max(0.0f, y2 - y1));
                }
            }
        }

        for (brls::View* child : box->getChildren()) {
            collectFocusableLeaves(child, nextHasClip, nextClip, outViews, outRects, outVisible);
        }
    }

    if (outViews.size() == beforeCount && node->isFocusable()) {
        brls::Rect f = node->getFrame();
        if (f.getWidth() > 0.5f && f.getHeight() > 0.5f) {
            bool visible = true;
            if (hasClip) {
                visible = (f.getMidX() >= clipRect.getMinX() && f.getMidX() <= clipRect.getMaxX() &&
                           f.getMidY() >= clipRect.getMinY() && f.getMidY() <= clipRect.getMaxY());
            }
            outViews.push_back(node);
            outRects.push_back({f.getMinX(), f.getMinY(), f.getWidth(), f.getHeight()});
            outVisible.push_back(visible);
        }
    }
}

inline brls::View* pickAlignedFocusInChild(brls::View* candidate, brls::FocusDirection direction) {
    if (!candidate || candidate->getVisibility() != brls::Visibility::VISIBLE || candidate->getAlpha() <= 0.0f) {
        return nullptr;
    }

    // Preserve active-tab restoration when entering Sidebar
    if (dynamic_cast<brls::Sidebar*>(candidate) != nullptr) {
        return candidate->getDefaultFocus();
    }

    brls::View* origin = brls::Application::getCurrentFocus();
    if (!origin) return candidate->getDefaultFocus();

    brls::Rect of = origin->getFrame();
    if (of.getWidth() <= 0.5f || of.getHeight() <= 0.5f) {
        return candidate->getDefaultFocus();
    }

    std::vector<brls::View*> leaves;
    std::vector<spatial::SpatialRect> rects;
    std::vector<bool> visible;
    collectFocusableLeaves(candidate, false, brls::Rect(), leaves, rects, visible);
    if (leaves.empty()) return nullptr;
    if (leaves.size() == 1) return leaves[0];

    spatial::SpatialRect originRect{of.getMinX(), of.getMinY(), of.getWidth(), of.getHeight()};
    spatial::SpatialAxis axis =
        (direction == brls::FocusDirection::UP || direction == brls::FocusDirection::DOWN)
            ? spatial::SpatialAxis::VERTICAL
            : spatial::SpatialAxis::HORIZONTAL;
    bool positive = (direction == brls::FocusDirection::DOWN || direction == brls::FocusDirection::RIGHT);

    int best = spatial::pickSpatiallyAlignedIndex(originRect, rects, axis, positive, &visible);
    if (best >= 0 && static_cast<size_t>(best) < leaves.size()) {
        return leaves[static_cast<size_t>(best)];
    }

    return candidate->getDefaultFocus();
}

}  // namespace detail

// Box with 2D spatial focus alignment: moving UP/DOWN preserves column X alignment,
// moving LEFT/RIGHT preserves row Y alignment.
class ZfSpatialBox : public brls::Box {
public:
    explicit ZfSpatialBox(brls::Axis axis = brls::Axis::ROW) : brls::Box(axis) {}

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        (void)vg;
        (void)x;
        (void)y;
        (void)width;
        (void)height;
        (void)style;
        constexpr float kCullMargin = 64.0f;
        const float winW = brls::Application::contentWidth;
        const float winH = brls::Application::contentHeight;
        for (brls::View* child : getChildren()) {
            if (!child) continue;
            if (!child->isDetached() && child->isCulled()) {
                const float childW = child->getWidth();
                const float childH = child->getHeight();
                if (childW > 0.5f && childH > 0.5f) {
                    const float childLeft = child->getX();
                    const float childTop = child->getY();
                    const float childRight = childLeft + childW;
                    const float childBottom = childTop + childH;
                    bool visible = true;
                    if (winW > 0.5f && winH > 0.5f) {
                        if (childBottom < -kCullMargin || childTop > winH + kCullMargin ||
                            childRight < -kCullMargin || childLeft > winW + kCullMargin) {
                            visible = false;
                        }
                    }
                    if (visible) {
                        for (brls::Box* bounds = this; bounds != nullptr; bounds = bounds->getParent()) {
                            float top = 0.0f, right = 0.0f, bottom = 0.0f, left = 0.0f;
                            bounds->getCullingBounds(&top, &right, &bottom, &left);
                            if (right <= left || bottom <= top) continue;
                            if (childBottom < top - kCullMargin || childRight < left - kCullMargin ||
                                childLeft > right + kCullMargin || childTop > bottom + kCullMargin) {
                                visible = false;
                                break;
                            }
                        }
                    }
                    if (!visible) continue;
                }
            }
            child->frame(ctx);
        }
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* currentView) override {
        if (currentView == this) {
            brls::View* next = getParentNavigationDecision(this, nullptr, direction);
            if (!next && hasParent()) {
                next = getParent()->getNextFocus(direction, this);
            }
            return next;
        }
        void* parentUserData = currentView->getParentUserData();
        if (!parentUserData) {
            return brls::Box::getNextFocus(direction, currentView);
        }

        brls::Axis ax = getAxis();
        if ((ax == brls::Axis::ROW && direction != brls::FocusDirection::LEFT &&
             direction != brls::FocusDirection::RIGHT) ||
            (ax == brls::Axis::COLUMN && direction != brls::FocusDirection::UP &&
             direction != brls::FocusDirection::DOWN)) {
            brls::View* next = getParentNavigationDecision(this, nullptr, direction);
            if (!next && hasParent()) {
                next = getParent()->getNextFocus(direction, this);
            }
            return next;
        }

        size_t offset = 1;
        if ((ax == brls::Axis::ROW && direction == brls::FocusDirection::LEFT) ||
            (ax == brls::Axis::COLUMN && direction == brls::FocusDirection::UP)) {
            offset = static_cast<size_t>(-1);
        }

        const auto& kids = getChildren();
        size_t idx = *static_cast<size_t*>(parentUserData) + offset;
        brls::View* nextFocus = nullptr;

        while (!nextFocus && idx < kids.size()) {
            nextFocus = detail::pickAlignedFocusInChild(kids[idx], direction);
            idx += offset;
        }

        nextFocus = getParentNavigationDecision(this, nextFocus, direction);
        if (!nextFocus && hasParent()) {
            nextFocus = getParent()->getNextFocus(direction, this);
        }
        return nextFocus;
    }
};

// Vertical ScrollingFrame that centers on the ACTUAL focused descendant (fixing upstream
// ScrollingFrame::updateScrolling which mistakenly scrolled to getDefaultFocus()) and
// never traps boundary navigation in CENTERED mode.
class ZfScrollingFrame : public brls::ScrollingFrame {
public:
    ZfScrollingFrame() {
        setScrollingBehavior(brls::ScrollingBehavior::CENTERED);
        // Never allow the scroll wrapper itself to trap focus while async content is loading.
        setFocusable(false);
    }

    brls::View* getDefaultFocus() override {
        if (getVisibility() != brls::Visibility::VISIBLE || getAlpha() <= 0.0f) {
            return nullptr;
        }
        return this->contentView ? this->contentView->getDefaultFocus() : nullptr;
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* /*currentView*/) override {
        brls::View* next = getParentNavigationDecision(this, nullptr, direction);
        if (!next && hasParent()) {
            next = getParent()->getNextFocus(direction, this);
        }
        return next;
    }

    void setSuppressAnimatedScroll(bool suppress) {
        suppressAnimatedScroll_ = suppress;
    }

    void onChildFocusGained(brls::View* directChild, brls::View* focusedView) override {
        brls::Box::onChildFocusGained(directChild, focusedView);
        this->childFocused = true;
        if (!suppressAnimatedScroll_) {
            scrollToView(focusedView, true);
        }
    }

    void scrollToView(brls::View* target, bool animated) {
        if (!this->contentView || !target || target == this) return;

        bool inside = false;
        for (brls::View* p = target; p != nullptr; p = p->getParent()) {
            if (p == this->contentView) {
                inside = true;
                break;
            }
        }
        if (!inside) return;

        float localY = target->getLocalY();
        float itemH = target->getHeight();
        brls::View* parent = target->getParent();
        while (parent && parent != this->contentView &&
               dynamic_cast<brls::ScrollingFrame*>(parent->getParent()) == nullptr) {
            localY += parent->getLocalY();
            parent = parent->getParent();
        }

        float viewportH = getHeight();
        float contentH = this->contentView->getHeight();
        float bottomLimit = std::max(0.0f, contentH - viewportH);
        float targetScroll = localY + itemH * 0.5f - viewportH * 0.5f;
        targetScroll = std::clamp(targetScroll, 0.0f, bottomLimit);
        setContentOffsetY(targetScroll, animated);
    }

private:
    bool suppressAnimatedScroll_ = false;
};

// Horizontal HScrollingFrame that centers on the ACTUAL focused descendant and
// never traps left/right edge navigation in CENTERED mode.
class ZfHScrollingFrame : public brls::HScrollingFrame {
public:
    ZfHScrollingFrame() {
        setScrollingBehavior(brls::ScrollingBehavior::CENTERED);
        setScrollingIndicatorVisible(false);
        setFocusable(false);
    }

    void setContentView(brls::View* view) {
        zfContentView_ = view;
        brls::HScrollingFrame::setContentView(view);
    }

    void addView(brls::View* view) override {
        zfContentView_ = view;
        brls::HScrollingFrame::addView(view);
    }

    void removeView(brls::View* view, bool free = true) override {
        if (view == zfContentView_) {
            zfContentView_ = nullptr;
        }
        brls::HScrollingFrame::removeView(view, free);
    }

    brls::View* resolveContentView() {
        if (zfContentView_) {
            for (brls::View* k : getChildren()) {
                if (k == zfContentView_) return zfContentView_;
            }
            zfContentView_ = nullptr;
        }
        // Fallback: HScrollingFrame detaches BOTH its internal scrollingIndicator (Rectangle)
        // and its real contentView, so never filter by !k->isDetached()!
        const auto& kids = getChildren();
        for (auto it = kids.rbegin(); it != kids.rend(); ++it) {
            brls::View* k = *it;
            if (k && dynamic_cast<brls::Rectangle*>(k) == nullptr) {
                zfContentView_ = k;
                return k;
            }
        }
        return nullptr;
    }

    brls::View* getDefaultFocus() override {
        if (getVisibility() != brls::Visibility::VISIBLE || getAlpha() <= 0.0f) {
            return nullptr;
        }
        if (brls::View* content = resolveContentView()) {
            return content->getDefaultFocus();
        }
        return nullptr;
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* /*currentView*/) override {
        brls::View* next = getParentNavigationDecision(this, nullptr, direction);
        if (!next && hasParent()) {
            next = getParent()->getNextFocus(direction, this);
        }
        return next;
    }

    void onChildFocusGained(brls::View* directChild, brls::View* focusedView) override {
        brls::Box::onChildFocusGained(directChild, focusedView);
        scrollToView(focusedView, true);
    }

    void scrollToView(brls::View* target, bool animated) {
        brls::View* content = resolveContentView();
        if (!content || !target || target == this) return;

        bool inside = false;
        for (brls::View* p = target; p != nullptr; p = p->getParent()) {
            if (p == content) {
                inside = true;
                break;
            }
        }
        if (!inside) return;

        float localX = target->getLocalX();
        float itemW = target->getWidth();
        brls::View* parent = target->getParent();
        while (parent && parent != content &&
               dynamic_cast<brls::HScrollingFrame*>(parent->getParent()) == nullptr) {
            localX += parent->getLocalX();
            parent = parent->getParent();
        }

        float viewportW = getWidth();
        float contentW = content->getWidth();
        if (viewportW <= 1.0f || contentW <= 1.0f) return;
        float targetScroll = spatial::computeHorizontalScrollTarget(localX, itemW, viewportW, contentW);
        setContentOffsetX(targetScroll, animated);
    }

private:
    brls::View* zfContentView_ = nullptr;
};

}  // namespace zf

#endif  // ZF_SPATIAL_NAV_PURE
