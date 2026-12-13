#pragma once

#include <borealis/core/view.hpp>
#include <string>
#include <vector>

namespace zf {

class ZfQrView : public brls::View {
public:
    ZfQrView();

    void setQrContent(const std::string& content);
    const std::string& getQrContent() const { return content_; }

    void draw(NVGcontext* vg, float x, float y, float width, float height,
              brls::Style style, brls::FrameContext* ctx) override;

private:
    std::string content_;
    int qrSize_ = 0;
    std::vector<uint8_t> modules_;
    std::string errorText_;
};

}  // namespace zf
