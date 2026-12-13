#include "zf_qr_view.hpp"

#include <borealis/core/application.hpp>
#include <borealis/core/font.hpp>
#include <qrcodegen.hpp>

#include <algorithm>

namespace zf {

ZfQrView::ZfQrView() {
    setFocusable(false);
}

void ZfQrView::setQrContent(const std::string& content) {
    if (content_ == content) return;
    content_ = content;
    qrSize_ = 0;
    modules_.clear();
    errorText_.clear();

    if (content_.empty()) return;

    try {
        auto qr = qrcodegen::QrCode::encodeText(content_.c_str(), qrcodegen::QrCode::Ecc::MEDIUM);
        qrSize_ = qr.getSize();
        modules_.resize(static_cast<size_t>(qrSize_) * static_cast<size_t>(qrSize_), 0);
        for (int y = 0; y < qrSize_; ++y) {
            for (int x = 0; x < qrSize_; ++x) {
                modules_[static_cast<size_t>(y) * static_cast<size_t>(qrSize_) + static_cast<size_t>(x)] =
                    qr.getModule(x, y) ? 1 : 0;
            }
        }
    } catch (const std::exception& e) {
        errorText_ = e.what();
    }
}

void ZfQrView::draw(NVGcontext* vg, float x, float y, float width, float height,
                    brls::Style /*style*/, brls::FrameContext* /*ctx*/) {
    float side = std::min(width, height);
    if (side <= 8.0f) return;

    float boxX = x + (width - side) * 0.5f;
    float boxY = y + (height - side) * 0.5f;

    if (qrSize_ <= 0 || modules_.empty()) {
        nvgBeginPath(vg);
        nvgRoundedRect(vg, boxX, boxY, side, side, 12.0f);
        nvgFillColor(vg, nvgRGBA(20, 23, 32, 240));
        nvgFill(vg);
        nvgStrokeColor(vg, nvgRGBA(110, 142, 251, 100));
        nvgStrokeWidth(vg, 1.5f);
        nvgStroke(vg);

        int font = brls::Application::getDefaultFont();
        if (font != brls::FONT_INVALID) {
            nvgFontFaceId(vg, font);
            nvgFontSize(vg, 16.0f);
            nvgTextAlign(vg, NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE);
            nvgFillColor(vg, nvgRGB(156, 163, 175));
            const char* label = errorText_.empty() ? "正在生成二维码..." : errorText_.c_str();
            nvgText(vg, boxX + side * 0.5f, boxY + side * 0.5f, label, nullptr);
        }
        return;
    }

    // White quiet-zone card
    nvgBeginPath(vg);
    nvgRoundedRect(vg, boxX, boxY, side, side, 12.0f);
    nvgFillColor(vg, nvgRGB(255, 255, 255));
    nvgFill(vg);

    constexpr int quietModules = 2;
    int totalModules = qrSize_ + quietModules * 2;
    float cell = side / static_cast<float>(totalModules);
    float originX = boxX + quietModules * cell;
    float originY = boxY + quietModules * cell;

    nvgBeginPath(vg);
    for (int my = 0; my < qrSize_; ++my) {
        for (int mx = 0; mx < qrSize_; ++mx) {
            if (modules_[static_cast<size_t>(my) * static_cast<size_t>(qrSize_) + static_cast<size_t>(mx)]) {
                // Slight 0.2px overlap prevents hairline gaps under fractional DPI scaling.
                nvgRect(vg, originX + mx * cell, originY + my * cell, cell + 0.2f, cell + 0.2f);
            }
        }
    }
    nvgFillColor(vg, nvgRGB(11, 13, 20));
    nvgFill(vg);
}

}  // namespace zf
