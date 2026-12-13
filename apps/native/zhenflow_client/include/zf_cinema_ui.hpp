#pragma once

#include "zf_cursor_motion.hpp"
#include "zf_spatial_nav.hpp"

#include <borealis.hpp>
#include <borealis/views/widgets/battery.hpp>
#include <borealis/views/widgets/wireless.hpp>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <string>
#include <vector>

#ifdef __SWITCH__
#include <switch.h>
#endif

namespace zf {

// Pure NanoVG directional gradient scrims for OLED cinema framing (zero blur overhead, <0.1ms on Deko3D).
class ZfGradientScrim : public brls::View {
public:
    enum class Mode {
        HeroStage,           // Full-bleed Home hero: left + bottom + gentle top vignette melting into #050507
        DetailBackdrop,      // Full-bleed Detail hero: left + bottom + top vignette melting into #050507
        PlayerTopVignette,   // Cinema player top atmospheric scrim
        PlayerBottomVignette // Cinema player bottom atmospheric scrim
    };

    explicit ZfGradientScrim(Mode mode) : mode_(mode) {
        setFocusable(false);
        setBackground(brls::ViewBackground::NONE);
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        if (width <= 0.0f || height <= 0.0f) return;

        switch (mode_) {
            case Mode::HeroStage: {
                // 1. Left-to-right editorial readability fade into pure obsidian #050507
                NVGpaint leftFade = a(nvgLinearGradient(
                    vg, x + width * 0.16f, y, x + width * 0.66f, y,
                    nvgRGBA(5, 5, 7, 250), nvgRGBA(5, 5, 7, 0)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, leftFade);
                nvgFill(vg);

                // 2. Bottom-to-top silky melt into #050507 shelf canvas
                NVGpaint bottomFade = a(nvgLinearGradient(
                    vg, x, y + height * 0.42f, x, y + height,
                    nvgRGBA(5, 5, 7, 0), nvgRGBA(5, 5, 7, 255)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, bottomFade);
                nvgFill(vg);

                // 3. Subtle top vignette for floating nav contrast
                NVGpaint topFade = a(nvgLinearGradient(
                    vg, x, y, x, y + height * 0.24f,
                    nvgRGBA(5, 5, 7, 170), nvgRGBA(5, 5, 7, 0)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, topFade);
                nvgFill(vg);
                break;
            }
            case Mode::DetailBackdrop: {
                NVGpaint leftFade = a(nvgLinearGradient(
                    vg, x + width * 0.06f, y, x + width * 0.72f, y,
                    nvgRGBA(5, 5, 7, 232), nvgRGBA(5, 5, 7, 45)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, leftFade);
                nvgFill(vg);

                NVGpaint bottomFade = a(nvgLinearGradient(
                    vg, x, y + height * 0.36f, x, y + height,
                    nvgRGBA(5, 5, 7, 0), nvgRGBA(5, 5, 7, 255)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, bottomFade);
                nvgFill(vg);

                NVGpaint topFade = a(nvgLinearGradient(
                    vg, x, y, x, y + height * 0.25f,
                    nvgRGBA(5, 5, 7, 175), nvgRGBA(5, 5, 7, 0)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, topFade);
                nvgFill(vg);
                break;
            }
            case Mode::PlayerTopVignette: {
                NVGpaint p = a(nvgLinearGradient(
                    vg, x, y, x, y + height,
                    nvgRGBA(5, 5, 7, 200), nvgRGBA(5, 5, 7, 0)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, p);
                nvgFill(vg);
                break;
            }
            case Mode::PlayerBottomVignette: {
                NVGpaint p = a(nvgLinearGradient(
                    vg, x, y, x, y + height,
                    nvgRGBA(5, 5, 7, 0), nvgRGBA(5, 5, 7, 228)));
                nvgBeginPath(vg);
                nvgRect(vg, x, y, width, height);
                nvgFillPaint(vg, p);
                nvgFill(vg);
                break;
            }
        }
    }

private:
    Mode mode_;
};

// Apple TV+ style ultra-thin 4px rounded cinema progress scrubber with glowing white playhead knob.
class ZfCinemaScrubber : public brls::View {
public:
    ZfCinemaScrubber() {
        setFocusable(false);
        setHeight(18.0f);
        setBackground(brls::ViewBackground::NONE);
    }

    void setProgress(float ratio) {
        progress_ = std::clamp(ratio, 0.0f, 1.0f);
    }

    float progress() const { return progress_; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        if (width <= 0.0f || height <= 0.0f) return;
        const float trackH = 4.0f;
        const float trackY = y + (height - trackH) * 0.5f;
        const float r = trackH * 0.5f;

        // Track
        nvgBeginPath(vg);
        nvgRoundedRect(vg, x, trackY, width, trackH, r);
        nvgFillColor(vg, nvgRGBA(255, 255, 255, 58));
        nvgFill(vg);

        // Filled progress
        const float fillW = std::max(0.0f, width * progress_);
        if (fillW > 0.5f) {
            nvgBeginPath(vg);
            nvgRoundedRect(vg, x, trackY, fillW, trackH, r);
            nvgFillColor(vg, nvgRGB(255, 255, 255));
            nvgFill(vg);
        }

        // Playhead knob + subtle radial glow
        const float knobX = std::clamp(x + fillW, x + 5.0f, x + width - 5.0f);
        const float knobY = y + height * 0.5f;
        NVGpaint glow = nvgRadialGradient(
            vg, knobX, knobY, 3.0f, 11.0f,
            nvgRGBA(255, 255, 255, 115), nvgRGBA(255, 255, 255, 0));
        nvgBeginPath(vg);
        nvgCircle(vg, knobX, knobY, 11.0f);
        nvgFillPaint(vg, glow);
        nvgFill(vg);

        nvgBeginPath(vg);
        nvgCircle(vg, knobX, knobY, 5.5f);
        nvgFillColor(vg, nvgRGB(255, 255, 255));
        nvgFill(vg);
    }

private:
    float progress_ = 0.0f;
};

// Inset rounded 2.5px white progress bar drawn directly via NanoVG (avoids rectangular scissor corner overflow).
class ZfInsetProgressBar : public brls::View {
public:
    explicit ZfInsetProgressBar(float progressRatio = 0.0f, float insetX = 10.0f)
        : progress_(std::clamp(progressRatio, 0.0f, 1.0f)), insetX_(insetX) {
        setFocusable(false);
        setHeight(12.0f);
        setBackground(brls::ViewBackground::NONE);
    }

    void setProgress(float ratio) { progress_ = std::clamp(ratio, 0.0f, 1.0f); }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        const float usableW = width - insetX_ * 2.0f;
        if (usableW <= 4.0f) return;
        const float barH = 3.0f;
        const float barX = x + insetX_;
        const float barY = y + (height - barH) * 0.5f;

        nvgBeginPath(vg);
        nvgRoundedRect(vg, barX, barY, usableW, barH, 1.5f);
        nvgFillColor(vg, nvgRGBA(255, 255, 255, 68));
        nvgFill(vg);

        const float fillW = std::max(4.0f, usableW * progress_);
        if (progress_ > 0.0f) {
            nvgBeginPath(vg);
            nvgRoundedRect(vg, barX, barY, std::min(usableW, fillW), barH, 1.5f);
            nvgFillColor(vg, nvgRGB(255, 255, 255));
            nvgFill(vg);
        }
    }

private:
    float progress_ = 0.0f;
    float insetX_ = 10.0f;
};

// Tactile Steve Jobs / Apple TV+ capsule button (Primary pure white, Glass frosted dark, or NavTab pill).
class ZfPillButton : public brls::Box {
public:
    enum class Style {
        Primary,
        Glass,
        NavTab,
        FilterChip
    };

    ZfPillButton(const std::string& text, Style style = Style::Glass, float height = 44.0f)
        : brls::Box(brls::Axis::ROW), style_(style), pillHeight_(height) {
        setHeight(height);
        setCornerRadius(height * 0.5f);
        setHighlightCornerRadius(height * 0.5f);
        setHideHighlightBackground(true);
        setAlignItems(brls::AlignItems::CENTER);
        setJustifyContent(brls::JustifyContent::CENTER);
        float hPad = 22.0f;
        float fontSz = 16.0f;
        if (style == Style::NavTab) {
            hPad = 18.0f;
            fontSz = 18.0f;
        } else if (style == Style::FilterChip) {
            hPad = 13.0f;
            fontSz = 13.5f;
        }
        setPadding(0.0f, hPad, 0.0f, hPad);
        setFocusable(true);

        label_ = new brls::Label();
        label_->setText(text);
        label_->setFontSize(fontSz);
        label_->setSingleLine(true);
        label_->setHorizontalAlign(brls::HorizontalAlign::CENTER);
        label_->setVerticalAlign(brls::VerticalAlign::CENTER);
        addView(label_);

        applyVisuals();
    }

    void setText(const std::string& text) {
        if (label_) label_->setText(text);
    }

    std::string getText() const {
        return label_ ? label_->getFullText() : std::string{};
    }

    void setFontSize(float size) {
        if (label_) label_->setFontSize(size);
    }

    void setActive(bool active) {
        active_ = active;
        applyVisuals();
    }

    bool isActive() const { return active_; }

    void setPillStyle(Style style) {
        style_ = style;
        applyVisuals();
    }

    void setEnabled(bool enabled) {
        enabled_ = enabled;
        setFocusable(enabled);
        applyVisuals();
    }

    bool isEnabled() const { return enabled_; }

    void onFocusGained() override {
        brls::Box::onFocusGained();
        focused_ = true;
        applyVisuals();
    }

    void onFocusLost() override {
        brls::Box::onFocusLost();
        focused_ = false;
        applyVisuals();
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* currentView) override {
        if (currentView == this && hasParent()) {
            return getParent()->getNextFocus(direction, this);
        }
        return brls::Box::getNextFocus(direction, currentView);
    }

private:
    void applyVisuals() {
        if (!enabled_) {
            setBackgroundColor(nvgRGBA(24, 24, 30, 110));
            setBorderColor(nvgRGBA(255, 255, 255, 16));
            setBorderThickness(1.0f);
            if (label_) label_->setTextColor(nvgRGB(96, 96, 106));
            return;
        }
        switch (style_) {
            case Style::Primary:
                setBackgroundColor(focused_ ? nvgRGB(255, 255, 255) : nvgRGB(242, 242, 247));
                setBorderThickness(0.0f);
                if (label_) label_->setTextColor(nvgRGB(5, 5, 7));
                break;
            case Style::Glass:
                if (active_) {
                    setBackgroundColor(nvgRGB(255, 255, 255));
                    setBorderThickness(0.0f);
                    if (label_) label_->setTextColor(nvgRGB(5, 5, 7));
                } else if (focused_) {
                    setBackgroundColor(nvgRGBA(48, 48, 58, 232));
                    setBorderColor(nvgRGBA(255, 255, 255, 110));
                    setBorderThickness(1.0f);
                    if (label_) label_->setTextColor(nvgRGB(255, 255, 255));
                } else {
                    setBackgroundColor(nvgRGBA(24, 24, 30, 198));
                    setBorderColor(nvgRGBA(255, 255, 255, 38));
                    setBorderThickness(1.0f);
                    if (label_) label_->setTextColor(nvgRGB(240, 240, 245));
                }
                break;
            case Style::NavTab:
                // Active frosted capsule is drawn smoothly behind tabs by ZfLiquidNavRow.
                if (active_) {
                    setBackgroundColor(nvgRGBA(0, 0, 0, 0));
                    setBorderThickness(0.0f);
                    if (label_) label_->setTextColor(nvgRGB(255, 255, 255));
                } else if (focused_) {
                    setBackgroundColor(nvgRGBA(255, 255, 255, 16));
                    setBorderThickness(0.0f);
                    if (label_) label_->setTextColor(nvgRGB(255, 255, 255));
                } else {
                    setBackgroundColor(nvgRGBA(0, 0, 0, 0));
                    setBorderThickness(0.0f);
                    if (label_) label_->setTextColor(nvgRGB(148, 148, 156));
                }
                break;
            case Style::FilterChip:
                if (active_) {
                    setBackgroundColor(nvgRGB(255, 255, 255));
                    setBorderThickness(0.0f);
                    if (label_) label_->setTextColor(nvgRGB(5, 5, 7));
                } else if (focused_) {
                    setBackgroundColor(nvgRGBA(255, 255, 255, 36));
                    setBorderColor(nvgRGBA(255, 255, 255, 96));
                    setBorderThickness(1.0f);
                    if (label_) label_->setTextColor(nvgRGB(255, 255, 255));
                } else {
                    setBackgroundColor(nvgRGBA(255, 255, 255, 10));
                    setBorderColor(nvgRGBA(255, 255, 255, 22));
                    setBorderThickness(1.0f);
                    if (label_) label_->setTextColor(nvgRGB(186, 186, 196));
                }
                break;
        }
    }

    Style style_;
    float pillHeight_ = 44.0f;
    bool active_ = false;
    bool focused_ = false;
    bool enabled_ = true;
    brls::Label* label_ = nullptr;
};

// Frameless OLED cinema media card: zero borders when idle, damped vertical lift + gliding white ring + bright title on focus.
class ZfCinemaCard : public brls::Box {
public:
    ZfCinemaCard() : brls::Box(brls::Axis::COLUMN) {
        setBackground(brls::ViewBackground::NONE);
        setBorderThickness(0.0f);
        setCornerRadius(14.0f);
        setFocusable(true);
        setHideHighlightBackground(true);
        setHighlightCornerRadius(14.0f);
        setHighlightPadding(2.0f);
    }

    void bindTitleLabel(brls::Label* lbl) { titleLabel_ = lbl; }

    void onFocusGained() override {
        brls::Box::onFocusGained();
        lift_.setFocused(true);
        if (titleLabel_) titleLabel_->setTextColor(nvgRGB(255, 255, 255));
    }

    void onFocusLost() override {
        brls::Box::onFocusLost();
        lift_.setFocused(false);
        if (titleLabel_) titleLabel_->setTextColor(nvgRGB(174, 174, 182));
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

        float nextY = lift_.update(dt);
        if (std::fabs(nextY - appliedY_) > 0.02f) {
            appliedY_ = nextY;
            setTranslationY(nextY);
        }
        brls::Box::draw(vg, x, y, width, height, style, ctx);
    }

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* currentView) override {
        if (currentView == this && hasParent()) {
            return getParent()->getNextFocus(direction, this);
        }
        return brls::Box::getNextFocus(direction, currentView);
    }

private:
    brls::Label* titleLabel_ = nullptr;
    cursor::CardLiftState lift_{};
    float appliedY_ = 0.0f;
    bool hasLastFrame_ = false;
    std::chrono::steady_clock::time_point lastFrame_{};
};

// Silent invisible focus placeholder used during async tab loading so focus stays
// inside content without flashing the top nav bar (and still routes UP -> top nav).
class ZfFocusSink : public brls::View {
public:
    ZfFocusSink() {
        setWidth(1.0f);
        setHeight(1.0f);
        setFocusable(true);
        setHideHighlight(true);
        setBackground(brls::ViewBackground::NONE);
    }

    void draw(NVGcontext* /*vg*/, float /*x*/, float /*y*/, float /*width*/, float /*height*/,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {}

    brls::View* getNextFocus(brls::FocusDirection direction, brls::View* currentView) override {
        if (currentView == this && hasParent()) {
            return getParent()->getNextFocus(direction, this);
        }
        return brls::View::getNextFocus(direction, currentView);
    }
};

// Shared liquid frosted capsule sliding smoothly behind active top navigation tabs.
class ZfLiquidNavRow : public ZfSpatialBox {
public:
    explicit ZfLiquidNavRow(std::vector<ZfPillButton*>* tabsPtr)
        : ZfSpatialBox(brls::Axis::ROW), tabsPtr_(tabsPtr) {
        setAlignItems(brls::AlignItems::CENTER);
    }

    void setTargetTab(int idx) { targetIdx_ = idx; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        if (vg && tabsPtr_ && targetIdx_ >= 0 &&
            static_cast<size_t>(targetIdx_) < tabsPtr_->size()) {
            ZfPillButton* tab = (*tabsPtr_)[static_cast<size_t>(targetIdx_)];
            if (tab && tab->getWidth() >= 2.0f && tab->getHeight() >= 2.0f) {
                auto now = std::chrono::steady_clock::now();
                float dt = 0.016f;
                if (hasLastFrame_) {
                    dt = std::chrono::duration<float>(now - lastFrame_).count();
                }
                lastFrame_ = now;
                hasLastFrame_ = true;

                bool navFocused = (brls::Application::getCurrentFocus() == tab);
                pill_.update(tab->getX(), tab->getY(), tab->getWidth(), tab->getHeight(), navFocused, dt);

                if (pill_.initialized && pill_.w >= 2.0f && pill_.h >= 2.0f) {
                    const float r = pill_.h * 0.5f;
                    const float fillAlpha = 0.14f + 0.08f * pill_.focusBoost;
                    const float borderAlpha = 0.18f + 0.12f * pill_.focusBoost;

                    nvgSave(vg);
                    nvgBeginPath(vg);
                    nvgRoundedRect(vg, pill_.x, pill_.y, pill_.w, pill_.h, r);
                    nvgFillColor(vg, a(nvgRGBAf(1.0f, 1.0f, 1.0f, fillAlpha)));
                    nvgFill(vg);

                    nvgBeginPath(vg);
                    nvgRoundedRect(vg, pill_.x + 0.5f, pill_.y + 0.5f,
                                   pill_.w - 1.0f, pill_.h - 1.0f, std::max(0.0f, r - 0.5f));
                    nvgStrokeColor(vg, a(nvgRGBAf(1.0f, 1.0f, 1.0f, borderAlpha)));
                    nvgStrokeWidth(vg, 1.0f);
                    nvgStroke(vg);
                    nvgRestore(vg);
                }
            }
        }
        ZfSpatialBox::draw(vg, x, y, width, height, style, ctx);
    }

private:
    std::vector<ZfPillButton*>* tabsPtr_ = nullptr;
    int targetIdx_ = 0;
    cursor::LiquidPillState pill_{};
    bool hasLastFrame_ = false;
    std::chrono::steady_clock::time_point lastFrame_{};
};

// Unified OLED Magic Morph focus ring renderer (drawn atop shell root children).
class ZfGlidingCursorRenderer {
public:
    void requestSoftEmerge() { state_.requestSoftEmerge(); }

    void triggerBump(brls::FocusDirection dir) {
        switch (dir) {
            case brls::FocusDirection::LEFT:  state_.triggerBump(-1, 0); break;
            case brls::FocusDirection::RIGHT: state_.triggerBump(1, 0); break;
            case brls::FocusDirection::UP:    state_.triggerBump(0, -1); break;
            case brls::FocusDirection::DOWN:  state_.triggerBump(0, 1); break;
        }
    }

    static bool isDescendantOf(brls::View* view, brls::View* ancestor) {
        for (brls::View* p = view; p != nullptr; p = p->getParent()) {
            if (p == ancestor) return true;
        }
        return false;
    }

    void drawOverlay(NVGcontext* vg, brls::View* ownerRoot) {
        if (!vg || !ownerRoot || brls::Application::getInputType() == brls::InputType::TOUCH) {
            state_.hide();
            return;
        }

        brls::View* focus = brls::Application::getCurrentFocus();
        if (!focus || !isDescendantOf(focus, ownerRoot) ||
            focus->getVisibility() != brls::Visibility::VISIBLE) {
            state_.hide();
            return;
        }

        if (dynamic_cast<ZfFocusSink*>(focus) != nullptr) {
            focus->setHideHighlight(true);
            state_.hide();
            return;
        }

        // Suppress Borealis's hard-cut static highlight border on views managed by this shell
        // (dialogs and other activities remain unaffected).
        focus->setHideHighlightBorder(true);
        focus->setHideHighlightBackground(true);

        const float pad = (dynamic_cast<ZfCinemaCard*>(focus) != nullptr) ? 2.0f : 0.0f;
        const float stroke = 2.4f;
        float corner = focus->getCornerRadius();
        if (corner <= 0.1f) corner = 12.0f;

        cursor::CursorRect target;
        target.x = focus->getX() - pad - stroke * 0.5f;
        target.y = focus->getY() - pad - stroke * 0.5f;
        target.w = focus->getWidth() + pad * 2.0f + stroke;
        target.h = focus->getHeight() + pad * 2.0f + stroke;
        target.r = std::min(corner + pad + stroke * 0.5f, std::min(target.w, target.h) * 0.5f);

        auto now = std::chrono::steady_clock::now();
        float dt = 0.016f;
        if (hasLastFrame_) {
            dt = std::chrono::duration<float>(now - lastFrame_).count();
        }
        lastFrame_ = now;
        hasLastFrame_ = true;

        state_.update(reinterpret_cast<uintptr_t>(focus), target, dt);
        if (!state_.initialized || state_.opacity <= 0.01f) return;

        const cursor::CursorRect rect = state_.renderedRect();
        if (!rect.valid()) return;

        nvgSave(vg);
        nvgResetScissor(vg);

        // 1. Subtle ambient white OLED halo
        NVGpaint halo = nvgBoxGradient(
            vg, rect.x, rect.y, rect.w, rect.h,
            rect.r + 3.0f, 14.0f,
            nvgRGBAf(1.0f, 1.0f, 1.0f, 0.16f * state_.opacity),
            nvgRGBAf(1.0f, 1.0f, 1.0f, 0.0f));
        nvgBeginPath(vg);
        nvgRoundedRect(vg, rect.x - 10.0f, rect.y - 10.0f,
                       rect.w + 20.0f, rect.h + 20.0f, rect.r + 10.0f);
        nvgFillPaint(vg, halo);
        nvgFill(vg);

        // 2. Crisp specular white gliding focus ring
        nvgBeginPath(vg);
        nvgRoundedRect(vg, rect.x, rect.y, rect.w, rect.h, rect.r);
        nvgStrokeColor(vg, nvgRGBAf(1.0f, 1.0f, 1.0f, 0.96f * state_.opacity));
        nvgStrokeWidth(vg, stroke);
        nvgStroke(vg);

        nvgRestore(vg);
    }

private:
    cursor::GlidingCursorState state_{};
    bool hasLastFrame_ = false;
    std::chrono::steady_clock::time_point lastFrame_{};
};

// Pure NanoVG vector Play/Pause badge (zero font glyph dependency — never renders tofu boxes on Switch).
class ZfPlayPauseBadge : public brls::View {
public:
    ZfPlayPauseBadge() {
        setFocusable(false);
        setWidth(40.0f);
        setHeight(40.0f);
        setBackground(brls::ViewBackground::NONE);
    }

    void setPaused(bool paused) { paused_ = paused; }
    bool isPaused() const { return paused_; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        if (width <= 0.0f || height <= 0.0f) return;
        const float cx = x + width * 0.5f;
        const float cy = y + height * 0.5f;
        const float r = std::min(width, height) * 0.5f;

        // Crisp pure white circular disc
        nvgBeginPath(vg);
        nvgCircle(vg, cx, cy, r);
        nvgFillColor(vg, nvgRGB(255, 255, 255));
        nvgFill(vg);

        nvgFillColor(vg, nvgRGB(5, 5, 7));
        if (paused_) {
            // Optically centered Play triangle
            const float triH = r * 0.72f;
            const float triW = r * 0.64f;
            const float leftX = cx - triW * 0.36f;
            nvgBeginPath(vg);
            nvgMoveTo(vg, leftX, cy - triH * 0.5f);
            nvgLineTo(vg, leftX + triW, cy);
            nvgLineTo(vg, leftX, cy + triH * 0.5f);
            nvgClosePath(vg);
            nvgFill(vg);
        } else {
            // Two balanced rounded Pause bars
            const float barW = 3.8f;
            const float barH = 14.0f;
            const float gap = 4.2f;
            nvgBeginPath(vg);
            nvgRoundedRect(vg, cx - gap * 0.5f - barW, cy - barH * 0.5f, barW, barH, 1.4f);
            nvgRoundedRect(vg, cx + gap * 0.5f, cy - barH * 0.5f, barW, barH, 1.4f);
            nvgFill(vg);
        }
    }

private:
    bool paused_ = false;
};

// Pure NanoVG vector Speaker icon (zero emoji font dependency).
class ZfSpeakerIcon : public brls::View {
public:
    ZfSpeakerIcon() {
        setFocusable(false);
        setWidth(18.0f);
        setHeight(18.0f);
        setBackground(brls::ViewBackground::NONE);
    }

    void setMuted(bool muted) { muted_ = muted; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        if (width <= 0.0f || height <= 0.0f) return;
        const float cy = y + height * 0.5f;
        const NVGcolor fg = muted_ ? nvgRGB(150, 150, 158) : nvgRGB(245, 245, 247);

        // Speaker body + flared cone
        nvgBeginPath(vg);
        nvgMoveTo(vg, x + 1.5f, cy - 3.0f);
        nvgLineTo(vg, x + 5.2f, cy - 3.0f);
        nvgLineTo(vg, x + 9.8f, cy - 6.8f);
        nvgLineTo(vg, x + 9.8f, cy + 6.8f);
        nvgLineTo(vg, x + 5.2f, cy + 3.0f);
        nvgLineTo(vg, x + 1.5f, cy + 3.0f);
        nvgClosePath(vg);
        nvgFillColor(vg, fg);
        nvgFill(vg);

        if (muted_) {
            nvgBeginPath(vg);
            nvgMoveTo(vg, x + 12.2f, cy - 3.6f);
            nvgLineTo(vg, x + 17.0f, cy + 3.6f);
            nvgMoveTo(vg, x + 17.0f, cy - 3.6f);
            nvgLineTo(vg, x + 12.2f, cy + 3.6f);
            nvgStrokeColor(vg, nvgRGB(239, 68, 68));
            nvgStrokeWidth(vg, 1.8f);
            nvgLineCap(vg, NVG_ROUND);
            nvgStroke(vg);
        } else {
            nvgStrokeColor(vg, fg);
            nvgStrokeWidth(vg, 1.6f);
            nvgLineCap(vg, NVG_ROUND);
            nvgBeginPath(vg);
            nvgArc(vg, x + 9.8f, cy, 3.6f, -0.78f, 0.78f, NVG_CW);
            nvgStroke(vg);
            nvgBeginPath(vg);
            nvgArc(vg, x + 9.8f, cy, 6.4f, -0.82f, 0.82f, NVG_CW);
            nvgStroke(vg);
        }
    }

private:
    bool muted_ = false;
};

// Fixed-width NanoVG volume progress bar (immune to Yoga percentage flex-basis overflow).
class ZfVolumeBar : public brls::View {
public:
    explicit ZfVolumeBar(float width = 124.0f) {
        setFocusable(false);
        setWidth(width);
        setHeight(12.0f);
        setBackground(brls::ViewBackground::NONE);
    }

    void setState(float ratio, NVGcolor fillColor) {
        ratio_ = std::clamp(ratio, 0.0f, 1.0f);
        fillColor_ = fillColor;
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style /*style*/, brls::FrameContext* /*ctx*/) override {
        if (width <= 2.0f || height <= 0.0f) return;
        const float barH = 4.0f;
        const float barY = y + (height - barH) * 0.5f;
        const float r = barH * 0.5f;

        nvgBeginPath(vg);
        nvgRoundedRect(vg, x, barY, width, barH, r);
        nvgFillColor(vg, nvgRGBA(255, 255, 255, 48));
        nvgFill(vg);

        const float fillW = std::clamp(width * ratio_, 0.0f, width);
        if (fillW > 0.5f) {
            nvgBeginPath(vg);
            nvgRoundedRect(vg, x, barY, std::max(barH, fillW), barH, r);
            nvgFillColor(vg, fillColor_);
            nvgFill(vg);
        }
    }

private:
    float ratio_ = 1.0f;
    NVGcolor fillColor_ = nvgRGB(255, 255, 255);
};

// Sleek frosted keycap badge for controller bumper/trigger hints (e.g. ZL / ZR on Top Nav).
inline brls::Box* makeKeycapBadge(const std::string& text) {
    auto* cap = new brls::Box(brls::Axis::ROW);
    cap->setHeight(24.0f);
    cap->setPadding(0.0f, 8.0f, 0.0f, 8.0f);
    cap->setCornerRadius(6.0f);
    cap->setAlignItems(brls::AlignItems::CENTER);
    cap->setJustifyContent(brls::JustifyContent::CENTER);
    cap->setBackgroundColor(nvgRGBA(255, 255, 255, 24));
    cap->setBorderColor(nvgRGBA(255, 255, 255, 52));
    cap->setBorderThickness(1.0f);
    cap->setFocusable(false);

    auto* lbl = new brls::Label();
    lbl->setText(text);
    lbl->setFontSize(12.0f);
    lbl->setTextColor(nvgRGB(224, 224, 232));
    lbl->setSingleLine(true);
    cap->addView(lbl);
    return cap;
}

// Quiet top-right Switch status cluster (Wireless + Battery + live HH:MM clock).
class ZfTopStatusCluster : public brls::Box {
public:
    ZfTopStatusCluster() : brls::Box(brls::Axis::ROW) {
        setAlignItems(brls::AlignItems::CENTER);
        setFocusable(false);

        auto* platform = brls::Application::getPlatform();
        if (platform && platform->canShowWirelessLevel()) {
            auto* wifi = new brls::WirelessWidget();
            wifi->setMarginRight(14);
            addView(wifi);
        }
        if (platform && platform->canShowBatteryLevel()) {
            auto* bat = new brls::BatteryWidget();
            bat->setMarginRight(14);
            addView(bat);
        }

        clockLbl_ = new brls::Label();
        clockLbl_->setFontSize(17.0f);
        clockLbl_->setTextColor(nvgRGB(235, 235, 240));
        clockLbl_->setSingleLine(true);
        addView(clockLbl_);
        refreshClock(true);
    }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override {
        refreshClock(false);
        brls::Box::draw(vg, x, y, width, height, style, ctx);
    }

private:
    void refreshClock(bool force) {
        auto now = std::chrono::steady_clock::now();
        if (!force && (now - lastCheck_) < std::chrono::seconds(5)) return;
        lastCheck_ = now;

        char buf[16] = "00:00";
#ifdef __SWITCH__
        u64 epoch = 0;
        if (R_SUCCEEDED(timeGetCurrentTime(TimeType_UserSystemClock, &epoch))) {
            TimeCalendarTime cal{};
            TimeCalendarAdditionalInfo info{};
            if (R_SUCCEEDED(timeToCalendarTimeWithMyRule(epoch, &cal, &info))) {
                std::snprintf(buf, sizeof(buf), "%02u:%02u", cal.hour, cal.minute);
            }
        }
#else
        std::time_t t = std::time(nullptr);
        struct tm tmBuf{};
        if (localtime_r(&t, &tmBuf)) {
            std::snprintf(buf, sizeof(buf), "%02d:%02d", tmBuf.tm_hour, tmBuf.tm_min);
        }
#endif
        if (clockLbl_ && lastText_ != buf) {
            lastText_ = buf;
            clockLbl_->setText(lastText_);
        }
    }

    brls::Label* clockLbl_ = nullptr;
    std::string lastText_;
    std::chrono::steady_clock::time_point lastCheck_{};
};

}  // namespace zf
