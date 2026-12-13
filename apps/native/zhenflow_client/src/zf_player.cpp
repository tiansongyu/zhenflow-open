#include "zf_player.hpp"
#include "zf_cinema_ui.hpp"
#include "zf_range_stream.hpp"
#include "zf_playback_buffer.hpp"
#include "zf_spatial_nav.hpp"
#ifdef __SWITCH__
#include "zf_switch_perf.hpp"
#include <malloc.h>
#include <switch.h>
#include <unistd.h>
extern "C" char* fake_heap_end;
#endif
#include "zf_api.hpp"

#include <borealis/core/application.hpp>
#include <borealis/core/assets.hpp>
#include <borealis/core/font.hpp>
#include <borealis/core/logger.hpp>
#include <borealis/core/thread.hpp>
#include <borealis/views/button.hpp>
#include <borealis/views/rectangle.hpp>

#ifdef __SDL2__
#include <SDL2/SDL.h>
#elif defined(__GLFW__)
#define GLFW_INCLUDE_NONE
#include <GLFW/glfw3.h>
#endif

#ifdef BOREALIS_USE_DEKO3D
#include <borealis/platforms/switch/switch_video.hpp>
#include <mpv/render_dk3d.h>
#endif

#include <algorithm>
#include <array>
#include <cctype>
#include <clocale>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <vector>

namespace zf {

namespace {

constexpr std::array<double, 8> kSpeedOptions = {0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0};
constexpr std::array<int, 4> kVolumePresets = {25, 50, 75, 150};
int gSessionVolume = kDefaultPlayerVolume;

PlaybackBuffer playbackBuffer() {
#ifdef __SWITCH__
    const auto end = reinterpret_cast<uintptr_t>(fake_heap_end);
    const auto current = reinterpret_cast<uintptr_t>(sbrk(0));
    uint64_t freeBytes = current < end ? end - current : 0;
    const auto recycled = mallinfo().fordblks;
    if (recycled > 0) freeBytes += recycled;
    const auto freeMiB = freeBytes / (1024 * 1024);
    const bool app = brls::Application::getPlatform()->isApplicationMode();
    auto budget = switchPlaybackBuffer(freeMiB, app);
    brls::Logger::info("ZhenFlow: playback heap free={} MiB, app={}, forward={} MiB, backward={} MiB",
                       freeMiB, app, budget.forwardMiB, budget.backwardMiB);
    return budget;
#else
    return {128, 16};
#endif
}

std::string toLowerAscii(std::string s) {
    for (char& c : s) {
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    }
    return s;
}

std::string formatTimeSec(double sec) {
    if (sec < 0.0) sec = 0.0;
    int total = static_cast<int>(sec);
    int h = total / 3600;
    int m = (total % 3600) / 60;
    int s = total % 60;
    char buf[32];
    if (h > 0) {
        std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d", h, m, s);
    } else {
        std::snprintf(buf, sizeof(buf), "%02d:%02d", m, s);
    }
    return std::string(buf);
}

std::string truncateUtf8(const std::string& s, size_t maxChars) {
    size_t count = 0;
    size_t i = 0;
    while (i < s.size()) {
        if (count >= maxChars) {
            return s.substr(0, i) + "...";
        }
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t step = 1;
        if ((c & 0xE0) == 0xC0) step = 2;
        else if ((c & 0xF0) == 0xE0) step = 3;
        else if ((c & 0xF8) == 0xF0) step = 4;
        if (i + step > s.size()) break;
        i += step;
        count++;
    }
    return s;
}

std::string formatSpeedText(double speed) {
    char buf[24];
    if (std::fabs(speed - std::round(speed)) < 0.01) {
        std::snprintf(buf, sizeof(buf), "%.1fx", speed);
    } else {
        std::snprintf(buf, sizeof(buf), "%.2gx", speed);
    }
    return std::string(buf);
}

uint64_t fnv1a64(const std::string& s) {
    uint64_t h = 14695981039346656037ULL;
    for (unsigned char c : s) {
        h ^= c;
        h *= 1099511628211ULL;
    }
    return h;
}

std::string subtitleCacheDir() {
#ifdef __SWITCH__
    return "sdmc:/config/zhenflow/sub_cache";
#else
    return "/tmp/zhenflow_sub_cache";
#endif
}

std::string writeSubtitleCacheFile(const std::string& keyUrl, const std::string& content) {
    std::error_code ec;
    const std::string dir = subtitleCacheDir();
    std::filesystem::create_directories(dir, ec);
    char nameBuf[48];
    std::snprintf(nameBuf, sizeof(nameBuf), "sub_%016llx.vtt",
                  static_cast<unsigned long long>(fnv1a64(keyUrl)));
    std::string path = dir + "/" + nameBuf;
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    if (!out.is_open()) return "";
    out.write(content.data(), static_cast<std::streamsize>(content.size()));
    out.flush();
    return out.good() ? path : "";
}

#ifdef __SWITCH__
std::string ensureSwitchMpvFontDir() {
    const std::string dir = "sdmc:/config/zhenflow/mpv";
    const std::string dst = dir + "/subfont.ttf";
    const std::string src = BRLS_ASSET("font/switch_font.ttf");
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    auto srcSize = std::filesystem::file_size(src, ec);
    if (ec || srcSize == 0) return "";
    std::error_code dstEc;
    auto dstSize = std::filesystem::file_size(dst, dstEc);
    if (dstEc || dstSize != srcSize) {
        std::ifstream in(src, std::ios::binary);
        std::ofstream out(dst, std::ios::binary | std::ios::trunc);
        if (in.is_open() && out.is_open()) {
            out << in.rdbuf();
            out.flush();
            brls::Logger::info("ZhenFlow: installed Switch subtitle font ({} bytes)", srcSize);
        }
    }
    return dir;
}
#endif

#if defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)

void* getGlProcAddress(void* /*ctx*/, const char* name) {
#ifdef __SDL2__
    SDL_GL_GetCurrentContext();
    return reinterpret_cast<void*>(SDL_GL_GetProcAddress(name));
#elif defined(__GLFW__)
    glfwGetCurrentContext();
    return reinterpret_cast<void*>(glfwGetProcAddress(name));
#else
    (void)name;
    return nullptr;
#endif
}

#if defined(USE_GLES2)
#define ZF_SHADER_VER "#version 100\n"
#define ZF_SHADER_PREC "precision mediump float;\n"
#elif defined(USE_GLES3)
#define ZF_SHADER_VER "#version 300 es\n"
#define ZF_SHADER_PREC "precision mediump float;\n"
#else
#define ZF_SHADER_VER "#version 150 core\n"
#define ZF_SHADER_PREC ""
#endif

const char* kVertexShader = ZF_SHADER_VER
#ifdef USE_GLES2
    "attribute vec3 aPos;\n"
    "attribute vec2 aTexCoord;\n"
    "varying vec2 TexCoord;\n"
#else
    "in vec3 aPos;\n"
    "in vec2 aTexCoord;\n"
    "out vec2 TexCoord;\n"
#endif
    "void main() {\n"
    "   gl_Position = vec4(aPos, 1.0);\n"
    "   TexCoord = aTexCoord;\n"
    "}\n";

const char* kFragmentShader = ZF_SHADER_VER ZF_SHADER_PREC
#ifdef USE_GLES2
    "varying vec2 TexCoord;\n"
#else
    "in vec2 TexCoord;\n"
    "out vec4 FragColor;\n"
#endif
    "uniform sampler2D ourTexture;\n"
    "uniform float Alpha;\n"
    "void main() {\n"
#ifdef USE_GLES2
    "   gl_FragColor = texture2D(ourTexture, TexCoord);\n"
    "   gl_FragColor.a = Alpha;\n"
#else
    "   FragColor = texture(ourTexture, TexCoord);\n"
    "   FragColor.a = Alpha;\n"
#endif
    "}\n";

GLuint compileGlShader(GLenum type, const char* src) {
    GLuint s = glCreateShader(type);
    if (!s) return 0;
    glShaderSource(s, 1, &src, nullptr);
    glCompileShader(s);
    GLint ok = 0;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        glDeleteShader(s);
        return 0;
    }
    return s;
}

GLuint linkGlProgram(GLuint vs, GLuint fs) {
    if (!vs || !fs) return 0;
    GLuint prog = glCreateProgram();
    if (!prog) return 0;
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        glDeleteProgram(prog);
        return 0;
    }
    return prog;
}

#endif  // BOREALIS_USE_OPENGL

}  // namespace

ZfVideoView::ZfVideoView() {
    setFocusable(false);
    volumeState_.volume = clampPlayerVolume(gSessionVolume);
    volumeState_.muted = false;
}

ZfVideoView::~ZfVideoView() {
    shutdownPlayer();
}

void ZfVideoView::onMpvUpdate(void* ctx) {
    auto* self = static_cast<ZfVideoView*>(ctx);
    self->framePending_.store(true);
#ifdef BOREALIS_USE_DEKO3D
    auto alive = self->alive_;
    brls::sync([self, alive]() {
        if (!alive || !alive->load() || !self->mpvCtx_) return;
        if (self->framePending_.exchange(false)) {
            mpv_render_context_update(self->mpvCtx_);
        }
    });
#endif
}

void ZfVideoView::onMpvWakeup(void* ctx) {
    static_cast<ZfVideoView*>(ctx)->eventsPending_.store(true);
}

bool ZfVideoView::initPlayer() {
    if (initialized_) return true;
    if (alive_) alive_->store(true);

    std::setlocale(LC_NUMERIC, "C");
    mpv_ = mpv_create();
    if (!mpv_) {
        statusText_ = "无法创建 libmpv 实例";
        return false;
    }

    mpv_set_option_string(mpv_, "ytdl", "no");
    mpv_set_option_string(mpv_, "idle", "yes");
    mpv_set_option_string(mpv_, "keep-open", "yes");
    mpv_set_option_string(mpv_, "keep-open-pause", "no");
    mpv_set_option_string(mpv_, "hr-seek", "yes");
    mpv_set_option_string(mpv_, "audio-channels", "stereo");
    mpv_set_option_string(mpv_, "volume-max", std::to_string(kMaxPlayerVolume).c_str());
    mpv_set_option_string(mpv_, "volume", std::to_string(volumeState_.volume).c_str());
    mpv_set_option_string(mpv_, "mute", volumeState_.muted ? "yes" : "no");
    mpv_set_option_string(mpv_, "osd-level", "0");
    mpv_set_option_string(mpv_, "vo", "libmpv");
    const auto budget = playbackBuffer();
    mpv_set_option_string(mpv_, "cache", "yes");
    mpv_set_option_string(mpv_, "demuxer-max-bytes", (std::to_string(budget.forwardMiB) + "MiB").c_str());
    mpv_set_option_string(mpv_, "demuxer-max-back-bytes", (std::to_string(budget.backwardMiB) + "MiB").c_str());
    mpv_set_option_string(mpv_, "cache-pause-initial", "no");
    mpv_set_option_string(mpv_, "cache-pause-wait", "3");
    mpv_set_option_string(mpv_, "network-timeout", "20");
    mpv_set_option_string(mpv_, "demuxer-lavf-analyzeduration", "1.0");
    mpv_set_option_string(mpv_, "demuxer-lavf-probescore", "24");
    mpv_set_option_string(mpv_, "tls-verify", "no");
#ifdef __SWITCH__
    // Allow adaptive / non-forced HLS bitrate selection instead of locking to max bitrate
    mpv_set_option_string(mpv_, "hls-bitrate", "no");
    mpv_set_option_string(mpv_, "stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=3");
#else
    mpv_set_option_string(mpv_, "hls-bitrate", "max");
#endif
    mpv_set_option_string(mpv_, "video-timing-offset", "0");
    mpv_set_option_string(mpv_, "video-sync", "audio");
    mpv_set_option_string(mpv_, "framedrop", "vo");

    // Ensure libmpv/libass renders Chinese subtitles cleanly on Switch & Desktop
    mpv_set_option_string(mpv_, "sub-codepage", "utf8:gb18030");
#ifdef __SWITCH__
    std::string mpvConfDir = ensureSwitchMpvFontDir();
    if (!mpvConfDir.empty()) {
        mpv_set_option_string(mpv_, "config", "yes");
        mpv_set_option_string(mpv_, "config-dir", mpvConfDir.c_str());
    }
    mpv_set_option_string(mpv_, "sub-font-provider", "none");
    mpv_set_option_string(mpv_, "sub-fonts-dir", BRLS_ASSET("font"));
    mpv_set_option_string(mpv_, "osd-fonts-dir", BRLS_ASSET("font"));
    // Reduce libass CPU overhead on Switch (strip heavy ASS animations/blurs & complex HarfBuzz shaping)
    mpv_set_option_string(mpv_, "sub-ass-override", "strip");
    mpv_set_option_string(mpv_, "sub-ass-shaper", "simple");
    mpv_set_option_string(mpv_, "sub-ass-hinting", "none");
    mpv_set_option_string(mpv_, "sub-ass-vsfilter-blur-compat", "no");
    mpv_set_option_string(mpv_, "blend-subtitles", "no");
#else
    mpv_set_option_string(mpv_, "sub-fonts-dir", BRLS_ASSET("font"));
#endif
    mpv_set_option_string(mpv_, "sub-font", "Source Han Sans CN");
    mpv_set_option_string(mpv_, "sub-border-size", "2.5");
    mpv_set_option_string(mpv_, "sub-shadow-offset", "1.5");
    mpv_set_option_string(mpv_, "sub-margin-y", "36");
    mpv_set_option_string(mpv_, "slang", "zh,zho,chi,chs,zh-CN,en");
    mpv_set_option_string(mpv_, "sid", "no");

#ifdef __SWITCH__
#ifdef BOREALIS_USE_DEKO3D
    // Match wiliwili Switch default: Tegra X1 NVDEC zero-copy hwdec with automatic CPU fallback
    mpv_set_option_string(mpv_, "hwdec", hwdecEnabled_ ? "auto" : "no");
    mpv_set_option_string(mpv_, "fbo-format", "rgba8");
#else
    mpv_set_option_string(mpv_, "hwdec", hwdecEnabled_ ? "auto-copy" : "no");
    mpv_set_option_string(mpv_, "opengl-glfinish", "yes");
#endif
    mpv_set_option_string(mpv_, "vd-lavc-dr", "no");
    mpv_set_option_string(mpv_, "vd-lavc-threads", "4");
    mpv_set_option_string(mpv_, "scale", "bilinear");
    mpv_set_option_string(mpv_, "dscale", "bilinear");
    mpv_set_option_string(mpv_, "cscale", "bilinear");
    mpv_set_option_string(mpv_, "dither", "no");
    mpv_set_option_string(mpv_, "deband", "no");
    mpv_set_option_string(mpv_, "correct-downscaling", "no");
    mpv_set_option_string(mpv_, "linear-downscaling", "no");
    mpv_set_option_string(mpv_, "sigmoid-upscaling", "no");
    mpv_set_option_string(mpv_, "hdr-compute-peak", "no");
    mpv_set_option_string(mpv_, "allow-delayed-peak-detect", "yes");
#else
    mpv_set_option_string(mpv_, "hwdec", hwdecEnabled_ ? "auto-safe" : "no");
#endif

    if (mpv_initialize(mpv_) < 0) {
        statusText_ = "libmpv 初始化失败";
        mpv_terminate_destroy(mpv_);
        mpv_ = nullptr;
        return false;
    }

    mpv_observe_property(mpv_, 1, "pause", MPV_FORMAT_FLAG);
    mpv_observe_property(mpv_, 2, "playback-time", MPV_FORMAT_DOUBLE);
    mpv_observe_property(mpv_, 3, "duration", MPV_FORMAT_DOUBLE);
    mpv_observe_property(mpv_, 4, "eof-reached", MPV_FORMAT_FLAG);
    mpv_stream_cb_add_ro(mpv_, "zfrange", &rangeRequest_, QuarkRangeStream::open);
    mpv_observe_property(mpv_, 5, "paused-for-cache", MPV_FORMAT_FLAG);
    mpv_observe_property(mpv_, 6, "width", MPV_FORMAT_INT64);
    mpv_observe_property(mpv_, 7, "height", MPV_FORMAT_INT64);
    mpv_observe_property(mpv_, 8, "hwdec-current", MPV_FORMAT_STRING);
    mpv_observe_property(mpv_, 9, "frame-drop-count", MPV_FORMAT_INT64);
    mpv_observe_property(mpv_, 10, "decoder-frame-drop-count", MPV_FORMAT_INT64);
    mpv_observe_property(mpv_, 11, "track-list", MPV_FORMAT_NODE);
    mpv_request_log_messages(mpv_, "warn");

    mpv_set_wakeup_callback(mpv_, &ZfVideoView::onMpvWakeup, this);

    initRenderContext();
    initialized_ = true;
    brls::Logger::info("ZfVideoView: initPlayer ok renderReady={}", renderReady_);
    statusText_ = renderReady_ ? "准备播放..." : "纯音频/状态渲染回退模式";
    return true;
}

#ifdef __SWITCH__
namespace {
constexpr int surfaceWidth = 960;
constexpr int surfaceHeight = 540;
constexpr size_t surfaceStride = surfaceWidth * 4;
}

bool ZfVideoView::initSoftwareOutput() {
    void* data = memalign(64, surfaceStride * surfaceHeight);
    if (!data) return false;
    mpv_render_param init[] = {
        {MPV_RENDER_PARAM_API_TYPE, const_cast<char*>(MPV_RENDER_API_TYPE_SW)},
        {MPV_RENDER_PARAM_INVALID, nullptr}
    };
    if (mpv_render_context_create(&mpvCtx_, mpv_, init) < 0) {
        std::free(data);
        return false;
    }
    softwarePixels_ = static_cast<uint8_t*>(data);
    mpv_render_context_set_update_callback(mpvCtx_, &ZfVideoView::onMpvUpdate, this);
    renderReady_ = true;
    return true;
}

void ZfVideoView::drawSoftwareFrame(NVGcontext* vg, float x, float y, float width, float height) {
    if (framePending_.exchange(false) && (mpv_render_context_update(mpvCtx_) & MPV_RENDER_UPDATE_FRAME)) {
        int size[] = {surfaceWidth, surfaceHeight};
        size_t stride = surfaceStride;
        mpv_render_param params[] = {
            {MPV_RENDER_PARAM_SW_SIZE, size}, {MPV_RENDER_PARAM_SW_FORMAT, const_cast<char*>("rgb0")},
            {MPV_RENDER_PARAM_SW_STRIDE, &stride}, {MPV_RENDER_PARAM_SW_POINTER, softwarePixels_},
            {MPV_RENDER_PARAM_INVALID, nullptr}
        };
        if (mpv_render_context_render(mpvCtx_, params) >= 0) {
            // RGB0 leaves alpha undefined, while NanoVG composites straight RGBA.
            for (size_t i = 3; i < surfaceStride * surfaceHeight; i += 4) softwarePixels_[i] = 255;
            if (!softwareTexture_)
                softwareTexture_ = nvgCreateImageRGBA(vg, surfaceWidth, surfaceHeight, 0, softwarePixels_);
            else
                nvgUpdateImage(vg, softwareTexture_, softwarePixels_);
            mpv_render_context_report_swap(mpvCtx_);
        }
    }
    if (!softwareTexture_) return;
    nvgBeginPath(vg);
    nvgRect(vg, x, y, width, height);
    nvgFillPaint(vg, nvgImagePattern(vg, x, y, width, height, 0, softwareTexture_, 1));
    nvgFill(vg);
}
#endif

void ZfVideoView::initRenderContext() {
#ifdef BOREALIS_USE_DEKO3D
    auto* switchVideo = static_cast<brls::SwitchVideoContext*>(
        brls::Application::getPlatform()->getVideoContext());
    if (switchVideo) {
        int advancedControl = 1;
        mpv_deko3d_init_params dkInit{switchVideo->getDeko3dDevice()};
        mpv_render_param params[] = {
            {MPV_RENDER_PARAM_API_TYPE, const_cast<char*>(MPV_RENDER_API_TYPE_DEKO3D)},
            {MPV_RENDER_PARAM_DEKO3D_INIT_PARAMS, &dkInit},
            {MPV_RENDER_PARAM_ADVANCED_CONTROL, &advancedControl},
            {MPV_RENDER_PARAM_INVALID, nullptr},
        };
        if (mpv_render_context_create(&mpvCtx_, mpv_, params) >= 0) {
            mpv_render_context_set_update_callback(mpvCtx_, &ZfVideoView::onMpvUpdate, this);
            dkFbo_.tex = nullptr;
            dkFbo_.ready_fence = &readyFence_;
            dkFbo_.done_fence = &doneFence_;
            dkFbo_.w = static_cast<int>(brls::Application::windowWidth);
            dkFbo_.h = static_cast<int>(brls::Application::windowHeight);
            dkFbo_.format = DkImageFormat_RGBA8_Unorm;
            dkRenderParams_[0] = {MPV_RENDER_PARAM_DEKO3D_FBO, &dkFbo_};
            dkRenderParams_[1] = {MPV_RENDER_PARAM_INVALID, nullptr};
            renderReady_ = true;
            brls::Logger::info("ZhenFlow: initialized Deko3D zero-copy render context ({}x{})",
                               dkFbo_.w, dkFbo_.h);
            return;
        }
        brls::Logger::warning("ZhenFlow: Deko3D mpv_render_context_create failed, falling back to SW");
    }
    if (initSoftwareOutput()) return;
    renderReady_ = false;
#elif defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &defaultFbo_);

    mpv_opengl_init_params glInitParams{&getGlProcAddress, nullptr};
    mpv_render_param params[] = {
        {MPV_RENDER_PARAM_API_TYPE, const_cast<char*>(MPV_RENDER_API_TYPE_OPENGL)},
        {MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &glInitParams},
        {MPV_RENDER_PARAM_INVALID, nullptr},
    };
    if (mpv_render_context_create(&mpvCtx_, mpv_, params) < 0) {
        brls::Logger::warning("ZhenFlow: mpv_render_context_create failed, falling back");
        mpvCtx_ = nullptr;
#ifdef __SWITCH__
        if (initSoftwareOutput()) return;
#endif
        renderReady_ = false;
        return;
    }

    mpv_render_context_set_update_callback(mpvCtx_, &ZfVideoView::onMpvUpdate, this);

    glGenTextures(1, &mediaTex_);
    glBindTexture(GL_TEXTURE_2D, mediaTex_);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1280, 720, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

    glGenFramebuffers(1, &mediaFbo_);
    glBindFramebuffer(GL_FRAMEBUFFER, mediaFbo_);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, mediaTex_, 0);
    bool fboOk = (glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE);
    glBindTexture(GL_TEXTURE_2D, 0);
    glBindFramebuffer(GL_FRAMEBUFFER, static_cast<GLuint>(defaultFbo_));

    if (!fboOk) {
        brls::Logger::warning("ZhenFlow: GL FBO incomplete; activating status fallback view");
        destroyFbo();
        mpv_render_context_free(mpvCtx_);
        mpvCtx_ = nullptr;
        renderReady_ = false;
        return;
    }

    GLuint vs = compileGlShader(GL_VERTEX_SHADER, kVertexShader);
    GLuint fs = compileGlShader(GL_FRAGMENT_SHADER, kFragmentShader);
    shaderProg_ = linkGlProgram(vs, fs);
    if (vs) glDeleteShader(vs);
    if (fs) glDeleteShader(fs);

    if (!shaderProg_) {
        destroyFbo();
        mpv_render_context_free(mpvCtx_);
        mpvCtx_ = nullptr;
        renderReady_ = false;
        return;
    }

    static const float kQuadVertices[] = {
         1.0f,  1.0f, 0.0f, 1.0f, 1.0f,
         1.0f, -1.0f, 0.0f, 1.0f, 0.0f,
        -1.0f, -1.0f, 0.0f, 0.0f, 0.0f,
        -1.0f,  1.0f, 0.0f, 0.0f, 1.0f,
    };
    static const unsigned int kQuadIndices[] = {0, 1, 3, 1, 2, 3};

    glGenBuffers(1, &vbo_);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_);
    glBufferData(GL_ARRAY_BUFFER, sizeof(kQuadVertices), kQuadVertices, GL_STATIC_DRAW);

    glGenBuffers(1, &ebo_);
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo_);
    glBufferData(GL_ELEMENT_ARRAY_BUFFER, sizeof(kQuadIndices), kQuadIndices, GL_STATIC_DRAW);

#if !defined(USE_GLES2) && !defined(USE_GLES3)
    glGenVertexArrays(1, &vao_);
    glBindVertexArray(vao_);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_);
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo_);
    GLint posLoc = glGetAttribLocation(shaderProg_, "aPos");
    GLint uvLoc = glGetAttribLocation(shaderProg_, "aTexCoord");
    glVertexAttribPointer(static_cast<GLuint>(posLoc), 3, GL_FLOAT, GL_FALSE, 5 * sizeof(float), nullptr);
    glEnableVertexAttribArray(static_cast<GLuint>(posLoc));
    glVertexAttribPointer(static_cast<GLuint>(uvLoc), 2, GL_FLOAT, GL_FALSE, 5 * sizeof(float),
                          reinterpret_cast<void*>(3 * sizeof(float)));
    glEnableVertexAttribArray(static_cast<GLuint>(uvLoc));
    glBindVertexArray(0);
#endif
    glBindBuffer(GL_ARRAY_BUFFER, 0);

    fboWidth_ = 1280;
    fboHeight_ = 720;
    mpvFbo_ = {static_cast<int>(mediaFbo_), fboWidth_, fboHeight_, 0};
    flipY_ = 1;
    blockForTargetTime_ = 0;
    renderParams_[0] = {MPV_RENDER_PARAM_OPENGL_FBO, &mpvFbo_};
    renderParams_[1] = {MPV_RENDER_PARAM_FLIP_Y, &flipY_};
    renderParams_[2] = {MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &blockForTargetTime_};
    renderParams_[3] = {MPV_RENDER_PARAM_INVALID, nullptr};
    renderReady_ = true;
#else
    renderReady_ = false;
#endif
}

void ZfVideoView::ensureFbo(float width, float height) {
#if defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
    if (!renderReady_ || !mediaTex_) return;
    int drawW = static_cast<int>(width * brls::Application::windowScale);
    int drawH = static_cast<int>(height * brls::Application::windowScale);
    if (drawW <= 0 || drawH <= 0) return;
    if (drawW == fboWidth_ && drawH == fboHeight_) return;

    fboWidth_ = drawW;
    fboHeight_ = drawH;
    glBindTexture(GL_TEXTURE_2D, mediaTex_);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, fboWidth_, fboHeight_, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
    glBindTexture(GL_TEXTURE_2D, 0);
    mpvFbo_.w = fboWidth_;
    mpvFbo_.h = fboHeight_;
#else
    (void)width;
    (void)height;
#endif
}

void ZfVideoView::destroyFbo() {
#if defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
    if (vao_) { glDeleteVertexArrays(1, &vao_); vao_ = 0; }
    if (vbo_) { glDeleteBuffers(1, &vbo_); vbo_ = 0; }
    if (ebo_) { glDeleteBuffers(1, &ebo_); ebo_ = 0; }
    if (shaderProg_) { glDeleteProgram(shaderProg_); shaderProg_ = 0; }
    if (mediaFbo_) { glDeleteFramebuffers(1, &mediaFbo_); mediaFbo_ = 0; }
    if (mediaTex_) { glDeleteTextures(1, &mediaTex_); mediaTex_ = 0; }
#endif
}

void ZfVideoView::setScreenKeepAwake(bool keepAwake, bool forceReassert) {
    if (!forceReassert && screenKeepAwake_ == keepAwake) return;
    screenKeepAwake_ = keepAwake;
    if (auto* platform = brls::Application::getPlatform()) {
        platform->disableScreenDimming(keepAwake, "Playing video", "ZhenFlow");
#ifdef __SWITCH__
        if (platform->isApplicationMode()) {
            appletSetAutoSleepDisabled(keepAwake);
        }
#endif
    }
    if (!forceReassert) {
        brls::Logger::info("ZhenFlow: screen keep-awake {}", keepAwake ? "ON" : "OFF");
    }
}

void ZfVideoView::refreshScreenKeepAwake() {
    if (screenKeepAwake_) {
        setScreenKeepAwake(true, true);
    }
}

void ZfVideoView::updatePlaybackPowerState() {
    const bool activePlayback = initialized_ && !paused_ && !eofReached_ && (fileLoaded_ || loadingActive_);
#ifdef __SWITCH__
    if (activePlayback) {
        SwitchPerf::refresh();
    }
#endif
    setScreenKeepAwake(activePlayback);
}

bool ZfVideoView::tryAdaptiveDowngrade(const char* reason) {
#ifdef __SWITCH__
    if (!mpv_ || stoppingForSwitch_ || currentPlan_.source_tier != "quark_premium") return false;
    const auto now = std::chrono::steady_clock::now();
    if (lastDowngradeAt_.time_since_epoch().count() != 0 &&
        std::chrono::duration_cast<std::chrono::seconds>(now - lastDowngradeAt_).count() < 15) {
        return false;
    }

    int currentHeight = videoHeight_;
    for (const auto& v : currentPlan_.quality_variants) {
        if (v.url == activeUrl_ && v.resolution_height > 0) {
            currentHeight = v.resolution_height;
            break;
        }
    }
    if (currentHeight <= 480) return false;

    const StreamQualityVariant* best = nullptr;
    std::pair<int, int> bestScore{-1, -1};
    for (const auto& v : currentPlan_.quality_variants) {
        if (v.url.empty() || v.is_original) continue;
        if (v.resolution_height <= 0 || v.resolution_height >= currentHeight || v.resolution_height > 1080) continue;
        if (std::find(attemptedUrls_.begin(), attemptedUrls_.end(), v.url) != attemptedUrls_.end()) continue;
        const int isHls = (v.protocol == "hls") ? 1 : 0;
        const std::pair<int, int> score{isHls, v.resolution_height};
        if (!best || score > bestScore) {
            best = &v;
            bestScore = score;
        }
    }
    if (!best) return false;

    lastDowngradeAt_ = now;
    rebufferCount_ = 0;
    bufferingNow_ = false;
    brls::Logger::warning("ZhenFlow: adaptive downgrade ({}) {} -> {} ({})",
                          reason ? reason : "rebuffer", playingQuality_, best->label, best->protocol);
    brls::Application::notify("网络波动，已自动降档至 " + best->label);
    switchStreamUrl(best->url, currentPlan_.headers, std::max(pendingResumeSec_, positionSec_));
    return true;
#else
    (void)reason;
    return false;
#endif
}

bool ZfVideoView::enforceSwitchResolutionGuard() {
#ifdef __SWITCH__
    if (!mpv_ || !fileLoaded_ || stoppingForSwitch_) return false;
    if (videoHeight_ <= 1100 && videoWidth_ <= 2000) return false;

    const StreamQualityVariant* safe = nullptr;
    std::pair<int, int> safeScore{-1, -1};
    for (const auto& v : currentPlan_.quality_variants) {
        if (v.url.empty() || v.is_original) continue;
        if (v.resolution_height <= 0 || v.resolution_height > 1080) continue;
        if (std::find(attemptedUrls_.begin(), attemptedUrls_.end(), v.url) != attemptedUrls_.end()) continue;
        const int isHls = (v.protocol == "hls") ? 1 : 0;
        const std::pair<int, int> score{isHls, v.resolution_height};
        if (!safe || score > safeScore) {
            safe = &v;
            safeScore = score;
        }
    }
    if (safe) {
        brls::Logger::warning("ZhenFlow: Switch 4K guard intercepted {}x{}, switching to {} ({})",
                              videoWidth_, videoHeight_, safe->label, safe->protocol);
        brls::Application::notify("检测到 4K 视频，已自动切换至 " + safe->label);
        switchStreamUrl(safe->url, currentPlan_.headers, std::max(pendingResumeSec_, positionSec_));
        return true;
    }

    // If an unguarded 4K original direct stream leaked through on Switch, block it rather than freezing in SW decode.
    bool activeIsOriginal = false;
    for (const auto& v : currentPlan_.quality_variants) {
        if (v.url == activeUrl_ && v.is_original) {
            activeIsOriginal = true;
            break;
        }
    }
    if (currentPlan_.source_tier == "quark_premium" && activeIsOriginal) {
        brls::Logger::warning("ZhenFlow: Switch 4K guard blocked {}x{} original stream", videoWidth_, videoHeight_);
        const char* stopCmd[] = {"stop", nullptr};
        mpv_command_async(mpv_, 0, stopCmd);
        loadingActive_ = false;
        fileLoaded_ = false;
        updatePlaybackPowerState();
        statusText_ = "已拦截 4K 原画直出以防 Switch 软解卡顿，请切换其他片源";
        brls::Application::notify("已拦截 4K 原画直出，请切换其他片源");
        return true;
    }
    return false;
#else
    return false;
#endif
}

void ZfVideoView::shutdownPlayer() {
    if (alive_) alive_->store(false);
    loadingActive_ = false;
    fileLoaded_ = false;
    streamActive_ = false;
    stoppingForSwitch_ = false;
    pendingSwitchLoad_.reset();
    setScreenKeepAwake(false);

    if (!initialized_ && !mpv_ && !mpvCtx_
#ifdef __SWITCH__
        && !softwarePixels_ && !softwareTexture_
#endif
    ) {
        return;
    }

    // 1. Detach async callbacks FIRST so mpv threads never call back during teardown.
    if (mpv_) {
        mpv_set_wakeup_callback(mpv_, nullptr, nullptr);
    }
    if (mpvCtx_) {
        mpv_render_context_set_update_callback(mpvCtx_, nullptr, nullptr);
    }

    // 2. Abort any active QuarkRangeStream HTTP transfer in parallel so demuxer unblocks immediately.
    std::atomic_store(&rangeRequest_, std::shared_ptr<const RangeRequest>{});
    QuarkRangeStream::abortActiveStreams();

    // 3. Synchronize Deko3D GPU queue BEFORE freeing mpv_render_context so no in-flight GPU
    //    command list reads NVDEC/Deko3D textures about to be destroyed.
#ifdef BOREALIS_USE_DEKO3D
    brls::SwitchVideoContext* switchVideo = nullptr;
    if (auto* plat = brls::Application::getPlatform()) {
        switchVideo = static_cast<brls::SwitchVideoContext*>(plat->getVideoContext());
    }
    if (mpvCtx_ && switchVideo) {
        switchVideo->getQueue().waitIdle();
    }
#endif

    // 4. CRITICAL libmpv contract (especially with MPV_RENDER_PARAM_ADVANCED_CONTROL=1):
    //    ALWAYS call mpv_render_context_free() BEFORE mpv_terminate_destroy(), and NEVER call
    //    synchronous mpv_command_string("quit") beforehand (that deadlocks vo_libmpv!).
    if (mpvCtx_) {
        mpv_render_context_free(mpvCtx_);
        mpvCtx_ = nullptr;
    }

#ifdef __SWITCH__
    if (softwareTexture_) {
        if (auto* vg = brls::Application::getNVGContext()) {
            nvgDeleteImage(vg, softwareTexture_);
        }
        softwareTexture_ = 0;
    }
    std::free(softwarePixels_);
    softwarePixels_ = nullptr;
#endif
    destroyFbo();

    // 5. Terminate and destroy mpv core (internally signals mp_cancel + quits + joins mpv threads).
    if (mpv_) {
        mpv_terminate_destroy(mpv_);
        mpv_ = nullptr;
    }

    // 6. Final Deko3D queue drain after NVDEC/mpv teardown before SwitchVideoContext destroys dk::Device.
#ifdef BOREALIS_USE_DEKO3D
    if (switchVideo) {
        switchVideo->getQueue().waitIdle();
    }
#endif

    initialized_ = false;
    renderReady_ = false;
}

void ZfVideoView::resetStreamHeaders() {
    if (!mpv_) return;
    // CRITICAL: NEVER call synchronous mpv_set_option_string / mpv_set_property after mpv_initialize()!
    // With MPV_RENDER_PARAM_ADVANCED_CONTROL=1 (Switch Deko3D), synchronous libmpv calls from the render
    // thread deadlock against vo_libmpv when a video is actively playing.
    // mpv_set_property_async deep-copies both STRING and NODE_ARRAY before returning and executes in FIFO order.
    char* defaultUa = const_cast<char*>("ZhenFlow-Native/" ZF_APP_VERSION);
    mpv_set_property_async(mpv_, 0, "user-agent", MPV_FORMAT_STRING, &defaultUa);
    mpv_node emptyArr{};
    mpv_node_list list{};
    list.num = 0;
    list.values = nullptr;
    emptyArr.format = MPV_FORMAT_NODE_ARRAY;
    emptyArr.u.list = &list;
    mpv_set_property_async(mpv_, 0, "http-header-fields", MPV_FORMAT_NODE, &emptyArr);
}

void ZfVideoView::applyStreamHeaders(const std::map<std::string, std::string>& headers) {
    if (!mpv_) return;
    resetStreamHeaders();

    std::vector<std::string> headerLines;
    for (const auto& kv : headers) {
        std::string lowerKey = toLowerAscii(kv.first);
        if (lowerKey == "user-agent") {
            char* ua = const_cast<char*>(kv.second.c_str());
            mpv_set_property_async(mpv_, 0, "user-agent", MPV_FORMAT_STRING, &ua);
        } else {
            headerLines.push_back(kv.first + ": " + kv.second);
        }
    }

    if (!headerLines.empty()) {
        std::vector<mpv_node> nodes(headerLines.size());
        for (size_t i = 0; i < headerLines.size(); ++i) {
            nodes[i].format = MPV_FORMAT_STRING;
            nodes[i].u.string = const_cast<char*>(headerLines[i].c_str());
        }
        mpv_node_list list{};
        list.num = static_cast<int>(nodes.size());
        list.values = nodes.data();
        mpv_node arrNode{};
        arrNode.format = MPV_FORMAT_NODE_ARRAY;
        arrNode.u.list = &list;
        mpv_set_property_async(mpv_, 0, "http-header-fields", MPV_FORMAT_NODE, &arrNode);
    }
}

void ZfVideoView::stopForSwitch(const std::string& statusMsg) {
    pendingSwitchLoad_.reset();
    desiredExternalSub_.reset();
    cachedSubTracks_.clear();
    cachedAudioTracks_.clear();
    externalSubSids_.clear();
    externalSubSources_.clear();
    pendingSubAdds_.clear();
    std::atomic_store(&rangeRequest_, std::shared_ptr<const RangeRequest>{});
    QuarkRangeStream::abortActiveStreams();

    fileLoaded_ = false;
    loadingActive_ = true;
    eofReached_ = false;
    autoStartPending_ = false;
    bufferingNow_ = false;
    rebufferCount_ = 0;
    videoWidth_ = 0;
    videoHeight_ = 0;
    positionSec_ = 0.0;
    durationSec_ = 0.0;
    pendingResumeSec_ = 0.0;
    statusText_ = statusMsg.empty() ? "正在切换片源..." : statusMsg;

    if (mpv_ && streamActive_ && !stoppingForSwitch_) {
        stoppingForSwitch_ = true;
        const char* stopCmd[] = {"stop", nullptr};
        mpv_command_async(mpv_, 0, stopCmd);
    }
    updatePlaybackPowerState();
}

void ZfVideoView::markSwitchFailed(const std::string& statusMsg) {
    pendingSwitchLoad_.reset();
    loadingActive_ = false;
    fileLoaded_ = false;
    autoStartPending_ = false;
    bufferingNow_ = false;
    statusText_ = statusMsg.empty() ? "切换失败，请重试" : statusMsg;
    updatePlaybackPowerState();
}

void ZfVideoView::playPlan(const PlaybackPlan& plan, const std::string& mediaTitle, double overrideResumeSec) {
    attemptedUrls_.clear();
    playingQuality_ = plan.selected_quality;
    currentPlan_ = plan;
    mediaTitle_ = mediaTitle;
    if (!initPlayer()) return;

    if (plan.url.empty()) {
        markSwitchFailed(plan.notice.empty() ? "未获取到可播放直链" : plan.notice);
        return;
    }

    double resumeSec = overrideResumeSec >= 0.0
                           ? overrideResumeSec
                           : (plan.resume_position_ms > 2000
                                  ? static_cast<double>(plan.resume_position_ms) / 1000.0
                                  : 0.0);
    switchStreamUrl(plan.url, plan.headers, resumeSec);
}

void ZfVideoView::dispatchLoadStreamNow(const std::string& rawUrl,
                                        const std::map<std::string, std::string>& headers,
                                        double resumeSec) {
    if (!mpv_ || rawUrl.empty()) return;
    std::string resolved = ZhenFlowApi::instance().resolveUrl(rawUrl);

    // Ensure any previous Deko3D/NVDEC frame submission has completely drained before allocating new decoder surfaces.
#ifdef BOREALIS_USE_DEKO3D
    if (mpvCtx_) {
        if (auto* plat = brls::Application::getPlatform()) {
            if (auto* switchVideo = static_cast<brls::SwitchVideoContext*>(plat->getVideoContext())) {
                switchVideo->getQueue().waitIdle();
            }
        }
    }
#endif

    activeUrl_ = rawUrl;
    fileLoaded_ = false;
    loadingActive_ = true;
    streamActive_ = true;
    stoppingForSwitch_ = false;
    cachedSubTracks_.clear();
    cachedAudioTracks_.clear();
    externalSubSids_.clear();
    externalSubSources_.clear();
    pendingSubAdds_.clear();
    std::atomic_store(&rangeRequest_, std::shared_ptr<const RangeRequest>{});
    applyStreamHeaders(headers);
    if (std::find(attemptedUrls_.begin(), attemptedUrls_.end(), rawUrl) == attemptedUrls_.end())
        attemptedUrls_.push_back(rawUrl);
    for (const auto& v : currentPlan_.quality_variants)
        if (v.url == rawUrl) playingQuality_ = v.label;

    pendingResumeSec_ = resumeSec > 1.5 ? resumeSec : 0.0;
    positionSec_ = pendingResumeSec_;
    durationSec_ = 0.0;
    eofReached_ = false;
    paused_ = false;
    autoStartPending_ = true;
    bufferingNow_ = false;
    rebufferCount_ = 0;
    videoWidth_ = 0;
    videoHeight_ = 0;
    statusText_ = "正在缓冲流媒体...";
    updatePlaybackPowerState();

    brls::Logger::info("ZhenFlow: opening stream, quality={}", playingQuality_);
    const char* cmd[] = {"loadfile", resolved.c_str(), "replace", nullptr};
    int rc = mpv_command_async(mpv_, 0, cmd);
    if (rc < 0) {
        brls::Logger::error("ZfVideoView: loadfile failed rc={} ({})", rc, mpv_error_string(rc));
        streamActive_ = false;
        loadingActive_ = false;
        statusText_ = std::string("播放命令失败: ") + mpv_error_string(rc);
        return;
    }

    // Queue pause=0 AFTER loadfile so libmpv leaves the previous EOF state before unpausing
    // (avoiding the classic keep-open=yes race that freezes episode 2 on its very first frame).
    int unpauseFlag = 0;
    mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
}

void ZfVideoView::switchStreamUrl(const std::string& rawUrl,
                                  const std::map<std::string, std::string>& headers,
                                  double resumeSec) {
    if (!mpv_ || rawUrl.empty()) return;

    // Two-phase clean stream handoff: if an old episode/stream is still active or tearing down,
    // stop and drain it completely (freeing NVDEC surfaces, demuxer packets, ao_hos & sockets)
    // before dispatching loadfile for the new episode.
    if (stoppingForSwitch_ || streamActive_) {
        if (!stoppingForSwitch_) {
            std::atomic_store(&rangeRequest_, std::shared_ptr<const RangeRequest>{});
            QuarkRangeStream::abortActiveStreams();
            stoppingForSwitch_ = true;
            fileLoaded_ = false;
            loadingActive_ = true;
            eofReached_ = false;
            bufferingNow_ = false;
            const char* stopCmd[] = {"stop", nullptr};
            mpv_command_async(mpv_, 0, stopCmd);
        }
        pendingSwitchLoad_ = PendingStreamLoad{rawUrl, headers, resumeSec, std::chrono::steady_clock::now()};
        statusText_ = "正在释放旧片源并切换...";
        updatePlaybackPowerState();
        return;
    }

    dispatchLoadStreamNow(rawUrl, headers, resumeSec);
}

void ZfVideoView::togglePause() {
    if (!mpv_) return;
    if (isPlaybackCompleted()) {
        // Replaying from EOF (e.g. last episode or movie): seek back to start and unpause.
        eofReached_ = false;
        positionSec_ = 0.0;
        const char* seekCmd[] = {"seek", "0", "absolute", nullptr};
        mpv_command_async(mpv_, 0, seekCmd);
        setPaused(false);
        statusText_ = "播放中";
        return;
    }
    setPaused(!paused_);
}

void ZfVideoView::setPaused(bool paused) {
    if (!mpv_) return;
    if (paused) {
        autoStartPending_ = false;
    }
    int flag = paused ? 1 : 0;
    mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &flag);
    paused_ = paused;
    updatePlaybackPowerState();
}

void ZfVideoView::seekRelative(double seconds) {
    if (!mpv_) return;
    std::string secStr = std::to_string(seconds);
    const char* cmd[] = {"seek", secStr.c_str(), "relative", nullptr};
    mpv_command_async(mpv_, 0, cmd);
}

void ZfVideoView::setSpeed(double speed) {
    speed_ = std::clamp(speed, 0.25, 4.0);
    if (!mpv_) return;
    double v = speed_;
    mpv_set_property_async(mpv_, 0, "speed", MPV_FORMAT_DOUBLE, &v);
}

void ZfVideoView::applyVolumeToMpv() {
    if (!mpv_) return;
    double vol = static_cast<double>(clampPlayerVolume(volumeState_.volume));
    mpv_set_property_async(mpv_, 0, "volume", MPV_FORMAT_DOUBLE, &vol);
    int muteFlag = volumeState_.muted ? 1 : 0;
    mpv_set_property_async(mpv_, 0, "mute", MPV_FORMAT_FLAG, &muteFlag);
}

void ZfVideoView::setVolume(int volume) {
    volumeState_ = setPlayerVolume(volumeState_, volume);
    gSessionVolume = volumeState_.volume;
    applyVolumeToMpv();
}

void ZfVideoView::setMuted(bool muted) {
    volumeState_.muted = muted;
    applyVolumeToMpv();
}

void ZfVideoView::toggleMute() {
    volumeState_ = togglePlayerMute(volumeState_);
    gSessionVolume = volumeState_.volume;
    applyVolumeToMpv();
}

int ZfVideoView::stepVolume(int delta) {
    volumeState_ = stepPlayerVolume(volumeState_, delta);
    gSessionVolume = volumeState_.volume;
    applyVolumeToMpv();
    return effectivePlayerVolume(volumeState_);
}

void ZfVideoView::setSubtitleDelay(double sec) {
    subDelaySec_ = std::clamp(sec, -60.0, 60.0);
    if (!mpv_) return;
    double v = subDelaySec_;
    mpv_set_property_async(mpv_, 0, "sub-delay", MPV_FORMAT_DOUBLE, &v);
}

void ZfVideoView::setSubtitleScale(double scale) {
    subScale_ = std::clamp(scale, 0.5, 2.5);
    if (!mpv_) return;
    double v = subScale_;
    mpv_set_property_async(mpv_, 0, "sub-scale", MPV_FORMAT_DOUBLE, &v);
}

void ZfVideoView::setAspectMode(const std::string& mode) {
    aspectMode_ = mode;
    if (!mpv_) return;
    if (mode == "fill") {
        char* aspect = const_cast<char*>("-1");
        mpv_set_property_async(mpv_, 0, "video-aspect-override", MPV_FORMAT_STRING, &aspect);
        double ps = 1.0;
        mpv_set_property_async(mpv_, 0, "panscan", MPV_FORMAT_DOUBLE, &ps);
    } else if (mode == "16:9" || mode == "4:3" || mode == "21:9") {
        double ps = 0.0;
        mpv_set_property_async(mpv_, 0, "panscan", MPV_FORMAT_DOUBLE, &ps);
        char* aspect = const_cast<char*>(mode.c_str());
        mpv_set_property_async(mpv_, 0, "video-aspect-override", MPV_FORMAT_STRING, &aspect);
    } else {
        double ps = 0.0;
        mpv_set_property_async(mpv_, 0, "panscan", MPV_FORMAT_DOUBLE, &ps);
        char* aspect = const_cast<char*>("-1");
        mpv_set_property_async(mpv_, 0, "video-aspect-override", MPV_FORMAT_STRING, &aspect);
    }
}

void ZfVideoView::setHwdecEnabled(bool enabled) {
    hwdecEnabled_ = enabled;
    if (!mpv_) return;
#ifdef __SWITCH__
#ifdef BOREALIS_USE_DEKO3D
    char* mode = const_cast<char*>(enabled ? "auto" : "no");
#else
    char* mode = const_cast<char*>(enabled ? "auto-copy" : "no");
#endif
#else
    char* mode = const_cast<char*>(enabled ? "auto-safe" : "no");
#endif
    mpv_set_property_async(mpv_, 0, "hwdec", MPV_FORMAT_STRING, &mode);
    brls::Logger::info("ZhenFlow: set hwdec={}", mode);
}

void ZfVideoView::setSubtitleLoadCallback(
    std::function<void(bool ok, const std::string& key, const std::string& label, const std::string& error)> cb) {
    onSubtitleLoadResult_ = std::move(cb);
}

void ZfVideoView::clearExternalSubtitlePreference() {
    desiredExternalSub_.reset();
}

void ZfVideoView::attachDesiredExternalSubtitle() {
    if (!mpv_ || !fileLoaded_ || !desiredExternalSub_.has_value()) return;
    const auto sub = *desiredExternalSub_;
    if (sub.source.empty()) return;

    auto it = externalSubSids_.find(sub.key);
    if (it != externalSubSids_.end() && it->second > 0) {
        bool stillPresent = std::any_of(cachedSubTracks_.begin(), cachedSubTracks_.end(),
            [&](const MpvTrackInfo& t) { return t.id == it->second; });
        if (stillPresent) {
            selectSubtitleTrack(it->second);
            if (onSubtitleLoadResult_) onSubtitleLoadResult_(true, sub.key, sub.label, "");
            return;
        }
        externalSubSids_.erase(it);
    }

    // Check if the same local/remote subtitle file was already added earlier
    for (const auto& t : cachedSubTracks_) {
        if (t.external && !t.externalFilename.empty() && t.externalFilename == sub.source) {
            externalSubSids_[sub.key] = t.id;
            externalSubSources_[sub.key] = sub.source;
            selectSubtitleTrack(t.id);
            if (onSubtitleLoadResult_) onSubtitleLoadResult_(true, sub.key, sub.label, "");
            return;
        }
    }

    uint64_t replyId = ++nextSubReplyId_;
    externalSubSources_[sub.key] = sub.source;
    pendingSubAdds_[replyId] = PendingSubAdd{sub.key, sub.source, sub.label};
    const char* cmd[] = {"sub-add", sub.source.c_str(), "select", sub.label.c_str(), nullptr};
    int rc = mpv_command_async(mpv_, replyId, cmd);
    if (rc < 0) {
        pendingSubAdds_.erase(replyId);
        if (onSubtitleLoadResult_) onSubtitleLoadResult_(false, sub.key, sub.label, mpv_error_string(rc));
    }
}

void ZfVideoView::setExternalSubtitle(const std::string& key, const std::string& sourcePathOrUrl, const std::string& label) {
    if (sourcePathOrUrl.empty()) return;
    desiredExternalSub_ = ActiveExternalSub{key.empty() ? sourcePathOrUrl : key, sourcePathOrUrl, label};
    if (mpv_ && fileLoaded_) {
        attachDesiredExternalSubtitle();
    }
}

void ZfVideoView::addAndSelectExternalSubtitle(const std::string& resolvedUrl, const std::string& label) {
    if (resolvedUrl.empty()) return;
    setExternalSubtitle(resolvedUrl, resolvedUrl, label);
}

void ZfVideoView::selectSubtitleTrack(int64_t sid) {
    if (!mpv_) return;
    if (sid <= 0) {
        char* noStr = const_cast<char*>("no");
        mpv_set_property_async(mpv_, 0, "sid", MPV_FORMAT_STRING, &noStr);
    } else {
        mpv_set_property_async(mpv_, 0, "sid", MPV_FORMAT_INT64, &sid);
    }
}

void ZfVideoView::selectAudioTrack(int64_t aid) {
    if (!mpv_ || aid <= 0) return;
    mpv_set_property_async(mpv_, 0, "aid", MPV_FORMAT_INT64, &aid);
}

void ZfVideoView::updateCachedTrackList(const mpv_node& node) {
    std::vector<MpvTrackInfo> subs;
    std::vector<MpvTrackInfo> audios;
    if (node.format == MPV_FORMAT_NODE_ARRAY && node.u.list) {
        for (int i = 0; i < node.u.list->num; ++i) {
            const mpv_node& item = node.u.list->values[i];
            if (item.format != MPV_FORMAT_NODE_MAP || !item.u.list) continue;
            MpvTrackInfo info;
            for (int k = 0; k < item.u.list->num; ++k) {
                const char* key = item.u.list->keys[k];
                const mpv_node& val = item.u.list->values[k];
                if (!key) continue;
                if (std::strcmp(key, "id") == 0 && val.format == MPV_FORMAT_INT64) {
                    info.id = val.u.int64;
                } else if (std::strcmp(key, "type") == 0 && val.format == MPV_FORMAT_STRING && val.u.string) {
                    info.type = val.u.string;
                } else if (std::strcmp(key, "title") == 0 && val.format == MPV_FORMAT_STRING && val.u.string) {
                    info.title = val.u.string;
                } else if (std::strcmp(key, "lang") == 0 && val.format == MPV_FORMAT_STRING && val.u.string) {
                    info.lang = val.u.string;
                } else if (std::strcmp(key, "external-filename") == 0 && val.format == MPV_FORMAT_STRING && val.u.string) {
                    info.externalFilename = val.u.string;
                } else if (std::strcmp(key, "selected") == 0 && val.format == MPV_FORMAT_FLAG) {
                    info.selected = (val.u.flag != 0);
                } else if (std::strcmp(key, "external") == 0 && val.format == MPV_FORMAT_FLAG) {
                    info.external = (val.u.flag != 0);
                }
            }
            if (info.id <= 0) continue;
            if (info.type == "sub") {
                subs.push_back(std::move(info));
            } else if (info.type == "audio") {
                audios.push_back(std::move(info));
            }
        }
    }
    cachedSubTracks_ = std::move(subs);
    cachedAudioTracks_ = std::move(audios);

    // Refresh key -> sid cache from observed track-list without any sync mpv_get_property
    for (const auto& kv : externalSubSources_) {
        for (const auto& t : cachedSubTracks_) {
            if (t.external && !t.externalFilename.empty() && t.externalFilename == kv.second) {
                externalSubSids_[kv.first] = t.id;
                break;
            }
        }
    }
}

std::vector<MpvTrackInfo> ZfVideoView::queryTracks(const std::string& trackType) const {
    if (trackType == "sub") return cachedSubTracks_;
    if (trackType == "audio") return cachedAudioTracks_;
    return {};
}

void ZfVideoView::pollMpvEvents() {
    if (!mpv_) return;
    while (true) {
        mpv_event* ev = mpv_wait_event(mpv_, 0);
        if (!ev || ev->event_id == MPV_EVENT_NONE) break;
        switch (ev->event_id) {
            case MPV_EVENT_LOG_MESSAGE: {
                auto* msg = static_cast<mpv_event_log_message*>(ev->data);
                if (msg && msg->text) {
                    std::string line = msg->text;
                    while (!line.empty() && (line.back() == '\n' || line.back() == '\r')) line.pop_back();
                    if (!line.empty()) {
                        brls::Logger::warning("mpv[{}]: {}", msg->prefix ? msg->prefix : "?", line);
                    }
                }
                break;
            }
            case MPV_EVENT_START_FILE:
                brls::Logger::info("ZfVideoView: MPV_EVENT_START_FILE");
                streamActive_ = true;
                if (stoppingForSwitch_) {
                    break;
                }
                fileLoaded_ = false;
                loadingActive_ = true;
                eofReached_ = false;
                bufferingNow_ = false;
                cachedSubTracks_.clear();
                cachedAudioTracks_.clear();
                externalSubSids_.clear();
                externalSubSources_.clear();
                pendingSubAdds_.clear();
                if (autoStartPending_) {
                    int unpauseFlag = 0;
                    mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
                    paused_ = false;
                }
                updatePlaybackPowerState();
                statusText_ = "正在解析音视频流...";
                break;
            case MPV_EVENT_FILE_LOADED: {
                if (stoppingForSwitch_) {
                    break;
                }
                fileLoaded_ = true;
                loadingActive_ = false;
                eofReached_ = false;
                bufferingNow_ = false;
                externalSubSids_.clear();
                externalSubSources_.clear();
                pendingSubAdds_.clear();
                if (autoStartPending_) {
                    int unpauseFlag = 0;
                    mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
                    paused_ = false;
                }
                updatePlaybackPowerState();
                brls::Logger::info("ZfVideoView: MPV_EVENT_FILE_LOADED");
                statusText_ = "播放中";
                // Restore user's speed, volume & subtitle settings across quality/source switches
                setSpeed(speed_);
                applyVolumeToMpv();
                if (std::fabs(subDelaySec_) > 0.01) setSubtitleDelay(subDelaySec_);
                if (std::fabs(subScale_ - 1.0) > 0.01) setSubtitleScale(subScale_);
                if (aspectMode_ != "auto") setAspectMode(aspectMode_);

                if (pendingResumeSec_ > 1.0) {
                    std::string secStr = std::to_string(pendingResumeSec_);
                    const char* cmd[] = {"seek", secStr.c_str(), "absolute", nullptr};
                    mpv_command_async(mpv_, 0, cmd);
                    pendingResumeSec_ = 0;
                }
                if (desiredExternalSub_.has_value()) {
                    attachDesiredExternalSubtitle();
                }
                break;
            }
            case MPV_EVENT_PLAYBACK_RESTART: {
                if (autoStartPending_) {
                    autoStartPending_ = false;
                    if (paused_) {
                        int unpauseFlag = 0;
                        mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
                        paused_ = false;
                    }
                    if (!eofReached_) {
                        statusText_ = "播放中";
                    }
                    updatePlaybackPowerState();
                }
                break;
            }
            case MPV_EVENT_COMMAND_REPLY: {
                auto it = pendingSubAdds_.find(ev->reply_userdata);
                if (it != pendingSubAdds_.end()) {
                    PendingSubAdd req = std::move(it->second);
                    pendingSubAdds_.erase(it);
                    const bool isStillDesired =
                        desiredExternalSub_.has_value() && desiredExternalSub_->key == req.key;
                    if (ev->error >= 0) {
                        int64_t sid = 0;
                        for (const auto& t : cachedSubTracks_) {
                            if (t.external && !t.externalFilename.empty() && t.externalFilename == req.source) {
                                sid = t.id;
                                break;
                            }
                        }
                        if (sid <= 0) {
                            for (const auto& t : cachedSubTracks_) {
                                if (t.external && t.selected) sid = t.id;
                            }
                        }
                        if (sid <= 0) {
                            for (auto rit = cachedSubTracks_.rbegin(); rit != cachedSubTracks_.rend(); ++rit) {
                                if (rit->external) { sid = rit->id; break; }
                            }
                        }
                        if (sid > 0) externalSubSids_[req.key] = sid;
                        if (isStillDesired && onSubtitleLoadResult_) {
                            onSubtitleLoadResult_(true, req.key, req.label, "");
                        }
                    } else {
                        if (isStillDesired) {
                            desiredExternalSub_.reset();
                        }
                        brls::Logger::warning("ZfVideoView: sub-add failed for '{}': {}",
                                              req.label, mpv_error_string(ev->error));
                        if (isStillDesired && onSubtitleLoadResult_) {
                            onSubtitleLoadResult_(false, req.key, req.label, mpv_error_string(ev->error));
                        }
                    }
                }
                break;
            }
            case MPV_EVENT_END_FILE: {
                auto* endInfo = static_cast<mpv_event_end_file*>(ev->data);
                streamActive_ = false;
                if (stoppingForSwitch_) {
                    brls::Logger::info("ZfVideoView: old stream drained (reason={}), proceeding with switch",
                                       endInfo ? static_cast<int>(endInfo->reason) : -1);
                    stoppingForSwitch_ = false;
                    fileLoaded_ = false;
                    eofReached_ = false;
                    bufferingNow_ = false;
                    if (pendingSwitchLoad_.has_value()) {
                        PendingStreamLoad next = std::move(*pendingSwitchLoad_);
                        pendingSwitchLoad_.reset();
                        dispatchLoadStreamNow(next.rawUrl, next.headers, next.resumeSec);
                    }
                    break;
                }
                if (endInfo && (endInfo->reason == MPV_END_FILE_REASON_ERROR ||
                    (endInfo->reason == MPV_END_FILE_REASON_EOF && !fileLoaded_))) {
                    brls::Logger::error("ZfVideoView: MPV_EVENT_END_FILE error={} ({})",
                                        endInfo->error, mpv_error_string(endInfo->error));
                    const StreamQualityVariant* next = nullptr;
                    if (currentPlan_.source_tier == "quark_premium") {
                        // Retry the same MP4 with bounded ranges before reducing quality.
                        if (!activeUrl_.empty() && !std::atomic_load(&rangeRequest_)) {
                            const auto& last = activeUrl_;
                            auto it = std::find_if(currentPlan_.quality_variants.begin(), currentPlan_.quality_variants.end(),
                                [&](const auto& v) { return v.url == last && v.protocol == "http_range"; });
                            if (it != currentPlan_.quality_variants.end() && last.rfind("https://", 0) == 0) {
                                auto uri = "zfrange://video/" + std::to_string(++rangeSequence_);
                                auto request = std::make_shared<const RangeRequest>(RangeRequest{uri, last, currentPlan_.headers});
                                std::atomic_store(&rangeRequest_, request);
                                pendingResumeSec_ = std::max(pendingResumeSec_, positionSec_);
                                fileLoaded_ = false;
                                streamActive_ = true;
                                autoStartPending_ = true;
                                statusText_ = "正在分段读取同一清晰度的片源…";
                                const char* load[] = {"loadfile", uri.c_str(), "replace", nullptr};
                                if (mpv_command_async(mpv_, 0, load) >= 0) {
                                    int unpauseFlag = 0;
                                    mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
                                    break;
                                }
                                streamActive_ = false;
                            }
                        }
                        std::pair<int, int> nextScore{-1, -1};
                        bool hasHigher = false;
                        for (const auto& v : currentPlan_.quality_variants) {
                            if (v.resolution_height > 1080) hasHigher = true;
                        }
                        for (const auto& v : currentPlan_.quality_variants) {
                            if (v.url.empty() || std::find(attemptedUrls_.begin(), attemptedUrls_.end(),
                                    v.url) != attemptedUrls_.end()) continue;
#ifdef __SWITCH__
                            if (v.resolution_height > 1080) continue;
                            if (PlaybackPlan::isLikelyUnsafeOriginalForCap(v, currentPlan_.raw_source_name, 1080, hasHigher)) {
                                continue;
                            }
                            const int isHls = (v.protocol == "hls") ? 1 : 0;
                            const int tier = (!v.is_original && isHls) ? 3 : (!v.is_original ? 2 : 1);
                            const std::pair<int, int> sc{tier, v.resolution_height};
                            if (!next || sc > nextScore) {
                                next = &v;
                                nextScore = sc;
                            }
#else
                            if (!next || (v.resolution_height > next->resolution_height))
                                next = &v;
#endif
                        }
                    }
                    if (next) {
                        brls::Application::notify("当前夸克线路无法播放，正在尝试 " + next->label);
                        switchStreamUrl(next->url, currentPlan_.headers, std::max(pendingResumeSec_, positionSec_));
                    } else {
                        loadingActive_ = false;
                        fileLoaded_ = false;
                        updatePlaybackPowerState();
                        statusText_ = std::string("播放失败：") + mpv_error_string(endInfo->error) + "，请切换片源";
                    }
                } else if (endInfo && endInfo->reason == MPV_END_FILE_REASON_EOF) {
                    brls::Logger::info("ZfVideoView: MPV_EVENT_END_FILE EOF");
                    eofReached_ = true;
                    loadingActive_ = false;
                    bufferingNow_ = false;
                    updatePlaybackPowerState();
                    statusText_ = "播放结束";
                }
                break;
            }
            case MPV_EVENT_PROPERTY_CHANGE: {
                auto* prop = static_cast<mpv_event_property*>(ev->data);
                if (!prop) break;
                if (ev->reply_userdata == 8 && prop->format == MPV_FORMAT_NONE) {
                    hwdecCurrent_.clear();
                    break;
                }
                if (ev->reply_userdata == 11 && prop->format == MPV_FORMAT_NONE) {
                    cachedSubTracks_.clear();
                    cachedAudioTracks_.clear();
                    break;
                }
                if (!prop->data) break;
                if (ev->reply_userdata == 1 && prop->format == MPV_FORMAT_FLAG) {
                    const bool newPaused = (*static_cast<int*>(prop->data)) != 0;
                    if (newPaused && autoStartPending_) {
                        // Ignore stale pause=1 emitted from previous file's EOF keep-open while new episode loads.
                        int unpauseFlag = 0;
                        mpv_set_property_async(mpv_, 0, "pause", MPV_FORMAT_FLAG, &unpauseFlag);
                        paused_ = false;
                        if (!eofReached_) statusText_ = "播放中";
                    } else {
                        paused_ = newPaused;
                        if (paused_) {
                            statusText_ = "已暂停";
                        } else if (!eofReached_) {
                            statusText_ = "播放中";
                        }
                    }
                    updatePlaybackPowerState();
                } else if (ev->reply_userdata == 2 && prop->format == MPV_FORMAT_DOUBLE) {
                    positionSec_ = *static_cast<double*>(prop->data);
                } else if (ev->reply_userdata == 3 && prop->format == MPV_FORMAT_DOUBLE) {
                    durationSec_ = *static_cast<double*>(prop->data);
                } else if (ev->reply_userdata == 4 && prop->format == MPV_FORMAT_FLAG) {
                    const bool eofFlag = (*static_cast<int*>(prop->data)) != 0;
                    eofReached_ = eofFlag && fileLoaded_ && !loadingActive_;
                    if (eofReached_) {
                        bufferingNow_ = false;
                        statusText_ = "播放结束";
                    }
                    updatePlaybackPowerState();
                } else if (ev->reply_userdata == 5 && prop->format == MPV_FORMAT_FLAG) {
                    bool buffering = (*static_cast<int*>(prop->data)) != 0;
                    if (buffering) {
                        statusText_ = "正在缓冲...";
                        if (fileLoaded_ && !paused_ && !bufferingNow_) {
                            const auto now = std::chrono::steady_clock::now();
                            bufferingNow_ = true;
                            bufferingSince_ = now;
                            if (rebufferWindowStart_.time_since_epoch().count() == 0 ||
                                std::chrono::duration_cast<std::chrono::seconds>(now - rebufferWindowStart_).count() > 45) {
                                rebufferWindowStart_ = now;
                                rebufferCount_ = 1;
                            } else {
                                ++rebufferCount_;
                            }
                            if (rebufferCount_ >= 2) {
                                tryAdaptiveDowngrade("repeated rebuffer");
                            }
                        }
                    } else {
                        bufferingNow_ = false;
                        if (!paused_) statusText_ = "播放中";
                    }
                } else if (ev->reply_userdata == 6 && prop->format == MPV_FORMAT_INT64) {
                    videoWidth_ = static_cast<int>(*static_cast<int64_t*>(prop->data));
                    enforceSwitchResolutionGuard();
                } else if (ev->reply_userdata == 7 && prop->format == MPV_FORMAT_INT64) {
                    videoHeight_ = static_cast<int>(*static_cast<int64_t*>(prop->data));
                    enforceSwitchResolutionGuard();
                } else if (ev->reply_userdata == 8 && prop->format == MPV_FORMAT_STRING) {
                    const char* val = *static_cast<const char**>(prop->data);
                    hwdecCurrent_ = val ? val : "";
                    brls::Logger::info("ZhenFlow: hwdec-current={}", hwdecCurrent_.empty() ? "sw" : hwdecCurrent_);
                } else if (ev->reply_userdata == 9 && prop->format == MPV_FORMAT_INT64) {
                    frameDropCount_ = *static_cast<int64_t*>(prop->data);
                } else if (ev->reply_userdata == 10 && prop->format == MPV_FORMAT_INT64) {
                    decoderFrameDropCount_ = *static_cast<int64_t*>(prop->data);
                } else if (ev->reply_userdata == 11 && prop->format == MPV_FORMAT_NODE) {
                    updateCachedTrackList(*static_cast<const mpv_node*>(prop->data));
                }
                break;
            }
            default:
                break;
        }
    }
}

void ZfVideoView::drawFallbackOverlay(NVGcontext* vg, float x, float y, float width, float height) {
    nvgBeginPath(vg);
    nvgRect(vg, x, y, width, height);
    nvgFillColor(vg, nvgRGB(8, 9, 12));
    nvgFill(vg);

    float cardW = std::min(700.0f, width - 80.0f);
    float cardH = 230.0f;
    float cx = x + (width - cardW) * 0.5f;
    float cy = y + (height - cardH) * 0.5f - 20.0f;

    nvgBeginPath(vg);
    nvgRoundedRect(vg, cx, cy, cardW, cardH, 16.0f);
    nvgFillColor(vg, nvgRGB(20, 23, 32));
    nvgFill(vg);
    nvgStrokeColor(vg, nvgRGBA(110, 142, 251, 140));
    nvgStrokeWidth(vg, 1.5f);
    nvgStroke(vg);

    int font = brls::Application::getDefaultFont();
    if (font != brls::FONT_INVALID) {
        nvgFontFaceId(vg, font);
        nvgTextAlign(vg, NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE);
        nvgFillColor(vg, nvgRGB(243, 244, 246));
        nvgFontSize(vg, 24.0f);
        nvgText(vg, cx + cardW * 0.5f, cy + 56.0f, mediaTitle_.c_str(), nullptr);

        nvgFillColor(vg, nvgRGB(52, 211, 153));
        nvgFontSize(vg, 18.0f);
        nvgText(vg, cx + cardW * 0.5f, cy + 104.0f, statusText_.c_str(), nullptr);

        std::string timeStr = formatTimeSec(positionSec_) + " / " + formatTimeSec(durationSec_) +
                              "  •  " + formatSpeedText(speed_);
        nvgFillColor(vg, nvgRGB(156, 163, 175));
        nvgFontSize(vg, 16.0f);
        nvgText(vg, cx + cardW * 0.5f, cy + 148.0f, timeStr.c_str(), nullptr);

        nvgFontSize(vg, 14.0f);
        std::string infoStr = currentPlan_.source_tier + "  •  " + currentPlan_.protocol +
                              "  •  " + currentPlan_.selected_quality;
        nvgText(vg, cx + cardW * 0.5f, cy + 186.0f, infoStr.c_str(), nullptr);
    }
}

void ZfVideoView::draw(NVGcontext* vg, float x, float y, float width, float height,
                       brls::Style /*style*/, brls::FrameContext* /*ctx*/) {
    if (eventsPending_.exchange(false)) pollMpvEvents();
    if (stoppingForSwitch_ && pendingSwitchLoad_.has_value()) {
        const auto waitedMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                                  std::chrono::steady_clock::now() - pendingSwitchLoad_->queuedAt)
                                  .count();
        if (waitedMs >= 2500) {
            brls::Logger::warning("ZfVideoView: stopForSwitch timed out after {}ms, forcing new stream load", waitedMs);
            stoppingForSwitch_ = false;
            streamActive_ = false;
            PendingStreamLoad next = std::move(*pendingSwitchLoad_);
            pendingSwitchLoad_.reset();
            dispatchLoadStreamNow(next.rawUrl, next.headers, next.resumeSec);
        }
    }
    if (bufferingNow_ && fileLoaded_ && !paused_) {
        const auto now = std::chrono::steady_clock::now();
        if (std::chrono::duration_cast<std::chrono::seconds>(now - bufferingSince_).count() >= 8) {
            tryAdaptiveDowngrade("prolonged rebuffer > 8s");
        }
    }
#ifdef __SWITCH__
    if (softwarePixels_) {
        drawSoftwareFrame(vg, x, y, width, height);
        return;
    }
#endif
#ifdef BOREALIS_USE_DEKO3D
    if (renderReady_ && mpvCtx_) {
        if (framePending_.exchange(false)) {
            mpv_render_context_update(mpvCtx_);
        }
        // Match wiliwili: only render directly to the Deko3D framebuffer when fully opaque
        // to avoid ghost frames during activity fade transitions.
        if (getAlpha() >= 1.0f) {
            auto* switchVideo = static_cast<brls::SwitchVideoContext*>(
                brls::Application::getPlatform()->getVideoContext());
            if (switchVideo) {
                dkFbo_.w = static_cast<int>(brls::Application::windowWidth);
                dkFbo_.h = static_cast<int>(brls::Application::windowHeight);
                dkFbo_.tex = switchVideo->getFramebuffer();
                if (dkFbo_.tex && dkFbo_.w > 0 && dkFbo_.h > 0) {
                    switchVideo->queueSignalFence(&readyFence_, true);
                    switchVideo->queueFlush();
                    mpv_render_context_render(mpvCtx_, dkRenderParams_);
                    switchVideo->syncAfterExternalRender(&doneFence_);
                    mpv_render_context_report_swap(mpvCtx_);
                }
            }
        }
        return;
    }
#elif defined(BOREALIS_USE_OPENGL) && !defined(MPV_SW_RENDER)
    if (renderReady_ && mpvCtx_ && mediaFbo_ && shaderProg_) {
        ensureFbo(width, height);
        if (framePending_.exchange(false) &&
            (mpv_render_context_update(mpvCtx_) & MPV_RENDER_UPDATE_FRAME)) {
            mpv_render_context_render(mpvCtx_, renderParams_);
            glBindFramebuffer(GL_FRAMEBUFFER, static_cast<GLuint>(defaultFbo_));
            glViewport(0, 0, static_cast<GLsizei>(brls::Application::windowWidth),
                       static_cast<GLsizei>(brls::Application::windowHeight));
            mpv_render_context_report_swap(mpvCtx_);
        }

        glUseProgram(shaderProg_);
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, mediaTex_);
#if !defined(USE_GLES2) && !defined(USE_GLES3)
        glBindVertexArray(vao_);
#else
        glBindBuffer(GL_ARRAY_BUFFER, vbo_);
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo_);
        GLint posLoc = glGetAttribLocation(shaderProg_, "aPos");
        GLint uvLoc = glGetAttribLocation(shaderProg_, "aTexCoord");
        glVertexAttribPointer(static_cast<GLuint>(posLoc), 3, GL_FLOAT, GL_FALSE, 5 * sizeof(float), nullptr);
        glEnableVertexAttribArray(static_cast<GLuint>(posLoc));
        glVertexAttribPointer(static_cast<GLuint>(uvLoc), 2, GL_FLOAT, GL_FALSE, 5 * sizeof(float),
                              reinterpret_cast<void*>(3 * sizeof(float)));
        glEnableVertexAttribArray(static_cast<GLuint>(uvLoc));
#endif
        glDisable(GL_BLEND);
        GLint alphaLoc = glGetUniformLocation(shaderProg_, "Alpha");
        glUniform1f(alphaLoc, 1.0f);
        glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_INT, nullptr);
#if !defined(USE_GLES2) && !defined(USE_GLES3)
        glBindVertexArray(0);
#endif
        glBindTexture(GL_TEXTURE_2D, 0);
        glUseProgram(0);
        return;
    }
#endif
    drawFallbackOverlay(vg, x, y, width, height);
}

// ============================================================================
// ZfPlayerActivity
// ============================================================================

ZfPlayerActivity::ZfPlayerActivity(const PlaybackPlan& plan,
                                   const std::string& mediaTitle,
                                   const std::string& episodeSubtitle,
                                   std::vector<MediaSourceDto> alternateSources,
                                   std::shared_ptr<void> playbackPriority,
                                   MediaItemsResponse seriesItems,
                                   std::string contentCategory)
    : playbackPriority_(std::move(playbackPriority)), plan_(plan),
      mediaTitle_(mediaTitle),
      episodeSubtitle_(episodeSubtitle),
      contentCategory_(std::move(contentCategory)),
      seriesItems_(std::move(seriesItems)),
      alternateSources_(std::move(alternateSources)),
      externalSubtitles_(plan.subtitles),
      activeQualityLabel_(plan.selected_quality.empty() ? "自动" : plan.selected_quality) {
    syncDrawerEpisodeSelectionToCurrent();
}

ZfPlayerActivity::~ZfPlayerActivity() {
    uiTimer_.stop();
    if (hasWindowFocusSub_) {
        brls::Application::getWindowFocusChangedEvent()->unsubscribe(windowFocusSub_);
        hasWindowFocusSub_ = false;
    }
    if (videoView_) {
        videoView_->shutdownPlayer();
    } else if (auto* platform = brls::Application::getPlatform()) {
        platform->disableScreenDimming(false);
    }
}

namespace {

// Focus-safe root for ZfPlayerActivity: never leaks focus into closed X drawer,
// and traps D-pad navigation inside the drawer when open.
class ZfPlayerShellRoot : public brls::Box {
public:
    ZfPlayerShellRoot(std::function<bool()> isMenuOpen,
                      std::function<brls::View*()> getMenuFocus)
        : brls::Box(brls::Axis::COLUMN),
          isMenuOpen_(std::move(isMenuOpen)),
          getMenuFocus_(std::move(getMenuFocus)) {}

    brls::View* getDefaultFocus() override {
        if (isMenuOpen_ && isMenuOpen_()) {
            return getMenuFocus_ ? getMenuFocus_() : nullptr;
        }
        return this;
    }

    brls::View* getNextFocus(brls::FocusDirection /*direction*/, brls::View* /*currentView*/) override {
        return nullptr;
    }

private:
    std::function<bool()> isMenuOpen_;
    std::function<brls::View*()> getMenuFocus_;
};

}  // namespace

brls::View* ZfPlayerActivity::createContentView() {
    auto* root = new ZfPlayerShellRoot(
        [this]() { return menuOpen_; },
        [this]() -> brls::View* {
            return menuContent_ ? menuContent_->getDefaultFocus() : nullptr;
        });
    root->setWidth(brls::View::AUTO);
    root->setHeight(brls::View::AUTO);
    root->setBackground(brls::ViewBackground::NONE);

    videoView_ = new ZfVideoView();
    videoView_->setPositionType(brls::PositionType::ABSOLUTE);
    videoView_->setPositionTop(0);
    videoView_->setPositionLeft(0);
    videoView_->setPositionRight(0);
    videoView_->setPositionBottom(0);
    root->addView(videoView_);

    // Full-screen transparent Cinema OSD container (top + bottom atmospheric vignettes, zero heavy boxes)
    osdContainer_ = new brls::Box(brls::Axis::COLUMN);
    osdContainer_->setPositionType(brls::PositionType::ABSOLUTE);
    osdContainer_->setPositionTop(0);
    osdContainer_->setPositionLeft(0);
    osdContainer_->setPositionRight(0);
    osdContainer_->setPositionBottom(0);
    osdContainer_->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    osdContainer_->setBackground(brls::ViewBackground::NONE);

    // Top atmospheric vignette + title / status
    auto* topArea = new brls::Box(brls::Axis::ROW);
    topArea->setHeight(132);
    topArea->setPadding(30, 52, 0, 52);
    topArea->setAlignItems(brls::AlignItems::FLEX_START);
    topArea->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

    auto* topScrim = new ZfGradientScrim(ZfGradientScrim::Mode::PlayerTopVignette);
    topScrim->setPositionType(brls::PositionType::ABSOLUTE);
    topScrim->setPositionTop(0);
    topScrim->setPositionLeft(0);
    topScrim->setPositionRight(0);
    topScrim->setPositionBottom(0);
    topArea->addView(topScrim);

    auto* titleCol = new brls::Box(brls::Axis::COLUMN);
    titleCol->setGrow(1.0f);
    titleCol->setShrink(1.0f);

    std::string fullTitle = mediaTitle_;
    if (!episodeSubtitle_.empty()) {
        fullTitle += "  ·  " + episodeSubtitle_;
    }
    titleLabel_ = new brls::Label();
    titleLabel_->setText(fullTitle);
    titleLabel_->setFontSize(26);
    titleLabel_->setTextColor(nvgRGB(255, 255, 255));
    titleLabel_->setSingleLine(true);
    titleLabel_->setMarginBottom(4);
    titleCol->addView(titleLabel_);

    metaLabel_ = new brls::Label();
    metaLabel_->setFontSize(14);
    metaLabel_->setTextColor(nvgRGB(184, 184, 192));
    metaLabel_->setSingleLine(true);
    titleCol->addView(metaLabel_);
    updateMetaLabel();
    topArea->addView(titleCol);

    auto* topRight = new brls::Box(brls::Axis::COLUMN);
    topRight->setAlignItems(brls::AlignItems::FLEX_END);
    topRight->addView(new ZfTopStatusCluster());

    stateLabel_ = new brls::Label();
    stateLabel_->setText("正在加载");
    stateLabel_->setFontSize(13);
    stateLabel_->setTextColor(nvgRGB(184, 184, 192));
    stateLabel_->setMarginTop(6);
    topRight->addView(stateLabel_);
    topArea->addView(topRight);

    osdContainer_->addView(topArea);

    // Bottom atmospheric vignette + Apple TV+ 4px cinema scrubber + timestamps + quiet transport/hints
    auto* bottomArea = new brls::Box(brls::Axis::COLUMN);
    bottomArea->setHeight(150);
    bottomArea->setPadding(36, 52, 24, 52);
    bottomArea->setJustifyContent(brls::JustifyContent::FLEX_END);

    auto* bottomScrim = new ZfGradientScrim(ZfGradientScrim::Mode::PlayerBottomVignette);
    bottomScrim->setPositionType(brls::PositionType::ABSOLUTE);
    bottomScrim->setPositionTop(0);
    bottomScrim->setPositionLeft(0);
    bottomScrim->setPositionRight(0);
    bottomScrim->setPositionBottom(0);
    bottomArea->addView(bottomScrim);

    scrubber_ = new ZfCinemaScrubber();
    scrubber_->setMarginBottom(6);
    bottomArea->addView(scrubber_);

    auto* timeRow = new brls::Box(brls::Axis::ROW);
    timeRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    timeRow->setAlignItems(brls::AlignItems::CENTER);
    timeRow->setMarginBottom(10);

    timeLabel_ = new brls::Label();
    timeLabel_->setText("00:00");
    timeLabel_->setFontSize(14);
    timeLabel_->setTextColor(nvgRGB(235, 235, 240));
    timeRow->addView(timeLabel_);

    remainLabel_ = new brls::Label();
    remainLabel_->setText("−00:00");
    remainLabel_->setFontSize(14);
    remainLabel_->setTextColor(nvgRGB(174, 174, 182));
    timeRow->addView(remainLabel_);
    bottomArea->addView(timeRow);

    auto* transportRow = new brls::Box(brls::Axis::ROW);
    transportRow->setAlignItems(brls::AlignItems::CENTER);
    transportRow->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);

    auto* leftSpacer = new brls::Box(brls::Axis::ROW);
    leftSpacer->setWidth(0.0f);
    leftSpacer->setGrow(1.0f);
    leftSpacer->setShrink(1.0f);
    transportRow->addView(leftSpacer);

    playBadge_ = new ZfPlayPauseBadge();
    playBadge_->setPaused(false);
    transportRow->addView(playBadge_);

    auto* rightHintWrap = new brls::Box(brls::Axis::ROW);
    rightHintWrap->setWidth(0.0f);
    rightHintWrap->setGrow(1.0f);
    rightHintWrap->setShrink(1.0f);
    rightHintWrap->setJustifyContent(brls::JustifyContent::FLEX_END);
    rightHintWrap->setAlignItems(brls::AlignItems::CENTER);

    auto* hintLabel = new brls::Label();
    hintLabel->setText("▲▼ 音量  ·  ◀▶ 加速快进  ·  L/R 倍速  ·  ZL/ZR ±60s  ·  − 静音  ·  + 跳片头  ·  X 更多");
    hintLabel->setFontSize(12.5f);
    hintLabel->setTextColor(nvgRGB(174, 174, 182));
    hintLabel->setSingleLine(true);
    rightHintWrap->addView(hintLabel);
    transportRow->addView(rightHintWrap);

    bottomArea->addView(transportRow);
    osdContainer_->addView(bottomArea);
    root->addView(osdContainer_);

    // Compact top-center frosted capsule Seek Preview HUD (shows accelerated step & target timestamp)
    seekHudBox_ = new brls::Box(brls::Axis::ROW);
    seekHudBox_->setPositionType(brls::PositionType::ABSOLUTE);
    seekHudBox_->setPositionTop(78);
    seekHudBox_->setPositionLeft(0);
    seekHudBox_->setPositionRight(0);
    seekHudBox_->setHeight(40);
    seekHudBox_->setJustifyContent(brls::JustifyContent::CENTER);
    seekHudBox_->setAlignItems(brls::AlignItems::CENTER);
    seekHudBox_->setVisibility(brls::Visibility::GONE);

    auto* seekPill = new brls::Box(brls::Axis::ROW);
    seekPill->setHeight(38);
    seekPill->setPadding(0, 20, 0, 20);
    seekPill->setCornerRadius(19);
    seekPill->setAlignItems(brls::AlignItems::CENTER);
    seekPill->setBackgroundColor(nvgRGBA(18, 18, 24, 224));
    seekPill->setBorderColor(nvgRGBA(255, 255, 255, 52));
    seekPill->setBorderThickness(1.0f);

    seekHudLabel_ = new brls::Label();
    seekHudLabel_->setText("");
    seekHudLabel_->setFontSize(14.5f);
    seekHudLabel_->setTextColor(nvgRGB(255, 255, 255));
    seekHudLabel_->setSingleLine(true);
    seekPill->addView(seekHudLabel_);
    seekHudBox_->addView(seekPill);
    root->addView(seekHudBox_);

    // Pre-EOF 20s Next Episode Floating Pill (bottom-right, A = play next immediately, B = dismiss)
    nextEpBannerBox_ = new brls::Box(brls::Axis::ROW);
    nextEpBannerBox_->setPositionType(brls::PositionType::ABSOLUTE);
    nextEpBannerBox_->setPositionRight(44);
    nextEpBannerBox_->setPositionBottom(124);
    nextEpBannerBox_->setHeight(48);
    nextEpBannerBox_->setPadding(0, 22, 0, 22);
    nextEpBannerBox_->setCornerRadius(24);
    nextEpBannerBox_->setAlignItems(brls::AlignItems::CENTER);
    nextEpBannerBox_->setBackgroundColor(nvgRGBA(18, 18, 24, 236));
    nextEpBannerBox_->setBorderColor(nvgRGB(255, 255, 255));
    nextEpBannerBox_->setBorderThickness(1.6f);
    nextEpBannerBox_->setVisibility(brls::Visibility::GONE);

    nextEpBannerLabel_ = new brls::Label();
    nextEpBannerLabel_->setText("下一集 · 按 A 立即播放");
    nextEpBannerLabel_->setFontSize(15);
    nextEpBannerLabel_->setTextColor(nvgRGB(255, 255, 255));
    nextEpBannerLabel_->setSingleLine(true);
    nextEpBannerBox_->addView(nextEpBannerLabel_);
    root->addView(nextEpBannerBox_);

    // Subtle Skip Intro Floating Pill (bottom-right during intro window, + = skip intro)
    skipIntroBannerBox_ = new brls::Box(brls::Axis::ROW);
    skipIntroBannerBox_->setPositionType(brls::PositionType::ABSOLUTE);
    skipIntroBannerBox_->setPositionRight(44);
    skipIntroBannerBox_->setPositionBottom(124);
    skipIntroBannerBox_->setHeight(42);
    skipIntroBannerBox_->setPadding(0, 18, 0, 18);
    skipIntroBannerBox_->setCornerRadius(21);
    skipIntroBannerBox_->setAlignItems(brls::AlignItems::CENTER);
    skipIntroBannerBox_->setBackgroundColor(nvgRGBA(18, 18, 24, 212));
    skipIntroBannerBox_->setBorderColor(nvgRGBA(255, 255, 255, 64));
    skipIntroBannerBox_->setBorderThickness(1.0f);
    skipIntroBannerBox_->setVisibility(brls::Visibility::GONE);

    skipIntroBannerLabel_ = new brls::Label();
    skipIntroBannerLabel_->setText("跳过片头 · 按 + 键");
    skipIntroBannerLabel_->setFontSize(14);
    skipIntroBannerLabel_->setTextColor(nvgRGB(240, 240, 245));
    skipIntroBannerLabel_->setSingleLine(true);
    skipIntroBannerBox_->addView(skipIntroBannerLabel_);
    root->addView(skipIntroBannerBox_);

    // Compact top-center frosted capsule Volume HUD (auto-hides ~2s after ▲/▼ or − mute toggle)
    // Pure fixed-width NanoVG icon + bar + right-aligned label guarantees zero Yoga overflow.
    volumeHudBox_ = new brls::Box(brls::Axis::ROW);
    volumeHudBox_->setPositionType(brls::PositionType::ABSOLUTE);
    volumeHudBox_->setPositionTop(26);
    volumeHudBox_->setPositionLeft(0);
    volumeHudBox_->setPositionRight(0);
    volumeHudBox_->setHeight(44);
    volumeHudBox_->setJustifyContent(brls::JustifyContent::CENTER);
    volumeHudBox_->setAlignItems(brls::AlignItems::CENTER);
    volumeHudBox_->setVisibility(brls::Visibility::GONE);

    auto* volPill = new brls::Box(brls::Axis::ROW);
    volPill->setWidth(264);
    volPill->setHeight(42);
    volPill->setPadding(0, 18, 0, 18);
    volPill->setCornerRadius(21);
    volPill->setClipsToBounds(true);
    volPill->setAlignItems(brls::AlignItems::CENTER);
    volPill->setJustifyContent(brls::JustifyContent::SPACE_BETWEEN);
    volPill->setBackgroundColor(nvgRGBA(18, 18, 24, 218));
    volPill->setBorderColor(nvgRGBA(255, 255, 255, 46));
    volPill->setBorderThickness(1.0f);

    volumeSpeakerIcon_ = new ZfSpeakerIcon();
    volumeSpeakerIcon_->setMarginRight(10);
    volPill->addView(volumeSpeakerIcon_);

    volumeBar_ = new ZfVolumeBar(124.0f);
    volumeBar_->setMarginRight(10);
    volPill->addView(volumeBar_);

    volumeHudLabel_ = new brls::Label();
    volumeHudLabel_->setText("100%");
    volumeHudLabel_->setWidth(52);
    volumeHudLabel_->setFontSize(14);
    volumeHudLabel_->setTextColor(nvgRGB(245, 245, 247));
    volumeHudLabel_->setSingleLine(true);
    volumeHudLabel_->setHorizontalAlign(brls::HorizontalAlign::RIGHT);
    volPill->addView(volumeHudLabel_);

    volumeHudBox_->addView(volPill);
    root->addView(volumeHudBox_);

    // Right-side Cinema Settings Drawer (pure obsidian, hairline separator, hidden until user presses X)
    menuBackdrop_ = new brls::Box(brls::Axis::ROW);
    menuBackdrop_->setPositionType(brls::PositionType::ABSOLUTE);
    menuBackdrop_->setPositionTop(0);
    menuBackdrop_->setPositionLeft(0);
    menuBackdrop_->setPositionRight(0);
    menuBackdrop_->setPositionBottom(0);
    menuBackdrop_->setJustifyContent(brls::JustifyContent::FLEX_END);
    menuBackdrop_->setBackgroundColor(nvgRGBA(4, 4, 7, 178));
    menuBackdrop_->setVisibility(brls::Visibility::GONE);

    auto* drawerPanel = new brls::Box(brls::Axis::COLUMN);
    drawerPanel->setWidth(460);
    drawerPanel->setHeightPercentage(100.0f);
    drawerPanel->setPadding(26, 24, 24, 24);
    drawerPanel->setBackgroundColor(nvgRGBA(14, 14, 19, 252));
    drawerPanel->setLineLeft(1.0f);
    drawerPanel->setLineColor(nvgRGBA(255, 255, 255, 28));

    auto* drawerTitle = new brls::Label();
    drawerTitle->setText("播放器控制（选集 · 音量 · 倍速 · 画质 · 音轨 · 字幕 · 画面）");
    drawerTitle->setFontSize(16.5f);
    drawerTitle->setTextColor(nvgRGB(243, 244, 246));
    drawerTitle->setMarginBottom(14);
    drawerPanel->addView(drawerTitle);

    drawerScroll_ = new ZfScrollingFrame();
    drawerScroll_->setGrow(1.0f);

    menuContent_ = new ZfSpatialBox(brls::Axis::COLUMN);
    menuContent_->setPaddingBottom(20);
    drawerScroll_->setContentView(menuContent_);
    drawerPanel->addView(drawerScroll_);

    auto* drawerHint = new brls::Label();
    drawerHint->setText("方向键选择  •  A 确认切换  •  X / B 关闭菜单");
    drawerHint->setFontSize(13);
    drawerHint->setTextColor(nvgRGB(156, 163, 175));
    drawerHint->setMarginTop(10);
    drawerPanel->addView(drawerHint);

    menuBackdrop_->addView(drawerPanel);
    root->addView(menuBackdrop_);

    root->setFocusable(true);
    root->setHideHighlight(true);
    return root;
}

void ZfPlayerActivity::onContentAvailable() {
    auto* root = getContentView();
    if (videoView_) {
        videoView_->setSubtitleLoadCallback(
            [this, life = lifetime()](bool ok, const std::string& key, const std::string& label, const std::string& err) {
                if (life.expired()) return;
                // Ignore stale callbacks from an earlier subtitle request if user already picked another
                if (subtitleUserDisabled_ || (!activeExternalSubUrl_.empty() && key != activeExternalSubUrl_)) {
                    return;
                }
                if (ok) {
                    activeExternalSubUrl_ = key;
                    activeEmbeddedSubId_ = 0;
                    int matched = -1;
                    for (size_t i = 0; i < externalSubtitles_.size(); ++i) {
                        if (externalSubtitles_[i].url == key) {
                            matched = static_cast<int>(i);
                            break;
                        }
                    }
                    activeExternalSubIdx_ = matched;
                    loadingExternalSubIdx_ = -1;
                    if (menuOpen_) {
                        if (matched >= 0 && menuButtons_.count("sub:ext:" + std::to_string(matched)) > 0) {
                            updateControlMenuStatesInPlace();
                        } else {
                            scheduleRebuildControlMenu(matched >= 0 ? ("sub:ext:" + std::to_string(matched)) : "");
                        }
                    }
                } else {
                    loadingExternalSubIdx_ = -1;
                    if (activeExternalSubUrl_ == key) {
                        activeExternalSubUrl_.clear();
                        activeExternalSubIdx_ = -1;
                    }
                    brls::Application::notify("字幕加载失败 (" + label + "): " + err);
                    if (menuOpen_) {
                        if (!menuButtons_.empty()) {
                            updateControlMenuStatesInPlace();
                        } else {
                            scheduleRebuildControlMenu("sub:search");
                        }
                    }
                }
            });
        videoView_->playPlan(plan_, mediaTitle_);
        // Default subtitles OFF: fetch online subtitle list quietly for X-menu manual selection only.
        fetchOnlineSubtitles(false);
    }

    if (!hasWindowFocusSub_) {
        windowFocusSub_ = brls::Application::getWindowFocusChangedEvent()->subscribe(
            [this, life = lifetime()](bool inFocus) {
                if (life.expired() || !videoView_) return;
                if (inFocus) {
                    // Re-assert Horizon OS MediaPlaybackState after returning from HOME / dock switch
                    videoView_->refreshScreenKeepAwake();
                } else {
                    // Pause immediately when Switch enters HOME menu so NVDEC/audio/network
                    // go idle and HOME -> X close exits cleanly without contention.
                    if (!videoView_->isPaused()) {
                        videoView_->setPaused(true);
                    }
                }
            });
        hasWindowFocusSub_ = true;
    }



    if (ZhenFlowApi::instance().getStartupRouteOverride().auto_open_menu) {
        brls::View* menuGuard = menuContent_;
        if (menuGuard) {
            brls::delay(3500, [this, life = lifetime()]() {
                if (!life.expired() && !menuOpen_) {
                    toggleControlMenu();
                }
            });
        }
    }

    root->registerAction("暂停/播放", brls::BUTTON_A, [this](brls::View*) {
        if (menuOpen_) return false;
        if (nextEpBannerVisible_) {
            nextEpBannerVisible_ = false;
            nextEpBannerDismissed_ = true;
            if (nextEpBannerBox_) nextEpBannerBox_->setVisibility(brls::Visibility::GONE);
            autoAdvanceToNextEpisode();
            return true;
        }
        if (videoView_) {
            videoView_->togglePause();
            syncProgressNow(false);
        }
        showOsdTemporarily();
        return true;
    });

    root->registerAction("快进", brls::BUTTON_RIGHT, [this](brls::View*) {
        if (menuOpen_) return false;
        triggerProgressiveSeek(+1);
        return true;
    }, false, true);

    root->registerAction("快退", brls::BUTTON_LEFT, [this](brls::View*) {
        if (menuOpen_) return false;
        triggerProgressiveSeek(-1);
        return true;
    }, false, true);

    root->registerAction("音量 +5%", brls::BUTTON_NAV_UP, [this](brls::View*) {
        if (menuOpen_) return false;
        adjustVolume(kVolumeStep);
        return true;
    }, false, true, brls::SOUND_NONE);

    root->registerAction("音量 -5%", brls::BUTTON_NAV_DOWN, [this](brls::View*) {
        if (menuOpen_) return false;
        adjustVolume(-kVolumeStep);
        return true;
    }, false, true, brls::SOUND_NONE);

    // Consume raw D-Pad Up/Down when menu is closed so Borealis neither double-fires nor plays error sound
    root->registerAction("", brls::BUTTON_UP, [this](brls::View*) {
        if (menuOpen_) return false;
        return true;
    }, true, true, brls::SOUND_NONE);

    root->registerAction("", brls::BUTTON_DOWN, [this](brls::View*) {
        if (menuOpen_) return false;
        return true;
    }, true, true, brls::SOUND_NONE);

    root->registerAction("静音/恢复", brls::BUTTON_BACK, [this](brls::View*) {
        if (menuOpen_) return false;
        toggleMuteAction();
        return true;
    }, false, false, brls::SOUND_NONE);

    root->registerAction("快退 60s", brls::BUTTON_LT, [this](brls::View*) {
        if (menuOpen_) return false;
        if (videoView_) videoView_->seekRelative(-60.0);
        showSeekHud(-60.0);
        showOsdTemporarily();
        return true;
    }, false, true);

    root->registerAction("快进 60s", brls::BUTTON_RT, [this](brls::View*) {
        if (menuOpen_) return false;
        if (videoView_) videoView_->seekRelative(60.0);
        showSeekHud(+60.0);
        showOsdTemporarily();
        return true;
    }, false, true);

    root->registerAction("跳过片头", brls::BUTTON_START, [this](brls::View*) {
        if (menuOpen_) return false;
        skipIntroAction();
        return true;
    }, false, false, brls::SOUND_CLICK);

    root->registerAction("减速", brls::BUTTON_LB, [this](brls::View*) {
        if (menuOpen_) return false;
        stepSpeed(-1);
        return true;
    });

    root->registerAction("加速", brls::BUTTON_RB, [this](brls::View*) {
        if (menuOpen_) return false;
        stepSpeed(1);
        return true;
    });

    root->registerAction("倍速/画质/字幕", brls::BUTTON_X, [this](brls::View*) {
        toggleControlMenu();
        return true;
    });

    root->registerAction("控制栏", brls::BUTTON_Y, [this](brls::View*) {
        if (menuOpen_) {
            closeControlMenu();
            return true;
        }
        osdVisible_ = !osdVisible_;
        if (osdContainer_) {
            osdContainer_->setVisibility(osdVisible_ ? brls::Visibility::VISIBLE : brls::Visibility::GONE);
        }
        if (osdVisible_) osdAutoHideTicks_ = 12;
        return true;
    });

    root->registerAction("返回", brls::BUTTON_B, [this](brls::View*) {
        if (menuOpen_) {
            closeControlMenu();
            return true;
        }
        if (nextEpBannerVisible_) {
            nextEpBannerVisible_ = false;
            nextEpBannerDismissed_ = true;
            if (nextEpBannerBox_) nextEpBannerBox_->setVisibility(brls::Visibility::GONE);
            return true;
        }
        syncProgressNow(true);
        brls::Application::popActivity();
        return true;
    }, false, false, brls::SOUND_BACK);

    uiTimer_.setPeriod(500);
    uiTimer_.setCallback([this]() {
        if (osdVisible_) {
            refreshOsd();
        }
        updateSmartOverlays();
        ticksSinceProgressSync_++;
        if (ticksSinceProgressSync_ >= 20) {
            ticksSinceProgressSync_ = 0;
            syncProgressNow(false);
        }
        // Keep-alive heartbeat every 30s while actively playing so Switch never dims or auto-sleeps
        ticksSinceWakeKeepAlive_++;
        if (ticksSinceWakeKeepAlive_ >= 60) {
            ticksSinceWakeKeepAlive_ = 0;
            if (videoView_ && !videoView_->isPaused() && !videoView_->isEofReached()) {
                videoView_->refreshScreenKeepAwake();
            }
        }
        if (videoView_) {
            if (!videoView_->isPlaybackCompleted() && eofHandledItemId_ == plan_.item_id) {
                eofHandledItemId_.clear();
            } else if (videoView_->isPlaybackCompleted() && !autoAdvancing_ &&
                       eofHandledItemId_ != plan_.item_id) {
                handlePlaybackEof();
            }
        }
        if (volumeHudHideTicks_ > 0) {
            volumeHudHideTicks_--;
            if (volumeHudHideTicks_ == 0 && volumeHudBox_) {
                volumeHudBox_->setVisibility(brls::Visibility::GONE);
            }
        }
        if (seekHudHideTicks_ > 0) {
            seekHudHideTicks_--;
            if (seekHudHideTicks_ == 0 && seekHudBox_) {
                seekHudBox_->setVisibility(brls::Visibility::GONE);
            }
        }
        if (osdVisible_ && !menuOpen_ && videoView_ && !videoView_->isPaused() &&
            videoView_->isRenderReady() && videoView_->getDurationSeconds() > 0.0) {
            if (osdAutoHideTicks_ > 0) {
                osdAutoHideTicks_--;
                if (osdAutoHideTicks_ == 0 && osdContainer_) {
                    osdVisible_ = false;
                    osdContainer_->setVisibility(brls::Visibility::GONE);
                }
            }
        }
    });
    uiTimer_.start();
}

void ZfPlayerActivity::willDisappear(bool resetState) {
    brls::Activity::willDisappear(resetState);
    uiTimer_.stop();
    if (hasWindowFocusSub_) {
        brls::Application::getWindowFocusChangedEvent()->unsubscribe(windowFocusSub_);
        hasWindowFocusSub_ = false;
    }
    if (videoView_) {
        videoView_->setScreenKeepAwake(false);
    }
    if (ZhenFlowApi::instance().isShuttingDown()) {
        // App is exiting: tear down libmpv + Deko3D render context immediately while
        // SwitchVideoContext is alive, and skip spawning new async network calls.
        if (videoView_) {
            videoView_->shutdownPlayer();
        }
        return;
    }
    syncProgressNow(true);
}

void ZfPlayerActivity::updateMetaLabel() {
    if (!metaLabel_) return;
    if (videoView_ && !videoView_->playingQuality().empty()) activeQualityLabel_ = videoView_->playingQuality();
    std::string meta = activeQualityLabel_.empty() ? "1080P" : activeQualityLabel_;
    meta += (plan_.source_tier == "quark_premium") ? " · 极速直连" : " · 稳定线路";
    if (videoView_) {
        if (std::fabs(videoView_->getSpeed() - 1.0) > 0.01) {
            meta += " · " + formatSpeedText(videoView_->getSpeed());
        }
        const auto vol = videoView_->getVolumeState();
        if (vol.muted || vol.volume != kDefaultPlayerVolume) {
            meta += " · 音量 " + formatPlayerVolumeText(vol);
        }
    }
    metaLabel_->setText(meta);
}

void ZfPlayerActivity::showSeekHud(double deltaSec) {
    if (!seekHudBox_ || !seekHudLabel_ || !videoView_) return;
    const double dur = videoView_->getDurationSeconds();
    const double cur = videoView_->getPositionSeconds();
    double target = cur + deltaSec;
    if (target < 0.0) target = 0.0;
    if (dur > 0.0 && target > dur) target = dur;

    char buf[96];
    const int secInt = static_cast<int>(std::llround(std::fabs(deltaSec)));
    if (dur > 0.0) {
        std::snprintf(buf, sizeof(buf), "%s %ds  ·  %s / %s",
                      deltaSec >= 0.0 ? "快进 +" : "快退 −",
                      secInt,
                      formatTimeSec(target).c_str(),
                      formatTimeSec(dur).c_str());
    } else {
        std::snprintf(buf, sizeof(buf), "%s %ds",
                      deltaSec >= 0.0 ? "快进 +" : "快退 −",
                      secInt);
    }
    seekHudLabel_->setText(buf);
    seekHudBox_->setVisibility(brls::Visibility::VISIBLE);
    seekHudHideTicks_ = 3;  // ~1.5s
}

void ZfPlayerActivity::triggerProgressiveSeek(int dir) {
    if (!videoView_) return;
    const int64_t nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                              std::chrono::steady_clock::now().time_since_epoch())
                              .count();
    const double delta = seekState_.stepSeconds(dir, nowMs);
    videoView_->seekRelative(delta);
    showSeekHud(delta);
    showOsdTemporarily();
}

void ZfPlayerActivity::skipIntroAction() {
    if (!videoView_) return;
    const int skipSec = prefs::PreferencesStore::instance().get().skipIntroSeconds;
    const double delta = prefs::computeSkipIntroDelta(
        videoView_->getPositionSeconds(), videoView_->getDurationSeconds(), skipSec);
    if (delta < 1.0) {
        brls::Application::notify("已接近片尾，无法继续跳过");
        return;
    }
    videoView_->seekRelative(delta);
    showSeekHud(delta);
    showOsdTemporarily();
    brls::Application::notify("已跳过片头 +" + std::to_string(static_cast<int>(std::llround(delta))) + " 秒");
}

void ZfPlayerActivity::updateSmartOverlays() {
    if (!videoView_ || menuOpen_) {
        if (nextEpBannerBox_) nextEpBannerBox_->setVisibility(brls::Visibility::GONE);
        if (skipIntroBannerBox_) skipIntroBannerBox_->setVisibility(brls::Visibility::GONE);
        nextEpBannerVisible_ = false;
        return;
    }
    const double pos = videoView_->getPositionSeconds();
    const double dur = videoView_->getDurationSeconds();
    const PlayableItemDto* nextEp = findAdjacentEpisode(+1);
    const bool hasNext = (nextEp != nullptr) || (!nextItemId_.empty() && nextItemId_ != plan_.item_id);

    const bool showNext = prefs::shouldShowNextEpisodePill(
        pos, dur, hasNext, nextEpBannerDismissed_, autoAdvancing_);
    nextEpBannerVisible_ = showNext;
    if (nextEpBannerBox_) {
        if (showNext) {
            if (nextEpBannerLabel_) {
                std::string label = "下一集";
                if (nextEp) {
                    label += "：第 " + std::to_string(nextEp->episode_number) + " 集";
                }
                int remSec = std::max(1, static_cast<int>(std::ceil(dur - pos)));
                nextEpBannerLabel_->setText(label + " (" + std::to_string(remSec) + "s)  ·  按 A 立即播放");
            }
            nextEpBannerBox_->setVisibility(brls::Visibility::VISIBLE);
        } else {
            nextEpBannerBox_->setVisibility(brls::Visibility::GONE);
        }
    }

    const int skipSec = prefs::PreferencesStore::instance().get().skipIntroSeconds;
    const bool isSeriesLike = !episodeSubtitle_.empty() || !seriesItems_.seasons.empty() || !seriesItems_.specials.empty();
    const bool showSkip = !showNext && prefs::shouldShowSkipIntroPrompt(pos, dur, skipSec, isSeriesLike);
    if (skipIntroBannerBox_) {
        if (showSkip) {
            if (skipIntroBannerLabel_) {
                skipIntroBannerLabel_->setText("跳过片头 +" + std::to_string(skipSec) + "s  ·  按 + 键");
            }
            skipIntroBannerBox_->setVisibility(brls::Visibility::VISIBLE);
        } else {
            skipIntroBannerBox_->setVisibility(brls::Visibility::GONE);
        }
    }
}

void ZfPlayerActivity::showOsdTemporarily() {
    osdVisible_ = true;
    osdAutoHideTicks_ = 10;
    if (osdContainer_) {
        osdContainer_->setVisibility(brls::Visibility::VISIBLE);
    }
    refreshOsd();
}

void ZfPlayerActivity::refreshOsd() {
    if (!videoView_) return;
    double pos = videoView_->getPositionSeconds();
    double dur = videoView_->getDurationSeconds();
    if (timeLabel_) {
        timeLabel_->setText(formatTimeSec(pos));
    }
    if (remainLabel_) {
        double rem = std::max(0.0, dur - pos);
        remainLabel_->setText(dur > 0.0 ? ("−" + formatTimeSec(rem)) : "−00:00");
    }
    if (playBadge_) {
        playBadge_->setPaused(videoView_->isPaused() || videoView_->isPlaybackCompleted());
    }
    if (stateLabel_) {
        std::string st = videoView_->getStatusText();
        stateLabel_->setText((st == "正在播放" || st == "播放中") ? "" : st);
    }
    updateMetaLabel();
    if (scrubber_) {
        scrubber_->setProgress(dur > 0.0 ? static_cast<float>(std::clamp(pos / dur, 0.0, 1.0)) : 0.0f);
    }
}

void ZfPlayerActivity::fetchOnlineSubtitles(bool userInitiated) {
    if (plan_.item_id.empty() || !menuContent_ || searchingSubtitles_) return;
    searchingSubtitles_ = true;
    if (menuOpen_) {
        updateControlMenuStatesInPlace();
    }
    std::string itemId = plan_.item_id;
    brls::async([this, life = lifetime(), itemId, userInitiated]() {
        auto res = ZhenFlowApi::instance().getItemSubtitles(itemId, userInitiated);
        brls::sync([this, life, itemId, userInitiated, res]() {
            if (life.expired() || autoAdvancing_ || itemId != plan_.item_id) return;
            searchingSubtitles_ = false;
            if (!res.ok) {
                if (userInitiated) {
                    brls::Application::notify("在线字幕查询失败: " + res.error);
                }
                if (menuOpen_) updateControlMenuStatesInPlace();
                return;
            }
            if (res.data.subtitles.empty()) {
                if (userInitiated) {
                    brls::Application::notify("暂未找到该影片的在线字幕");
                }
                if (menuOpen_) updateControlMenuStatesInPlace();
                return;
            }

            size_t added = 0;
            for (const auto& sub : res.data.subtitles) {
                bool dup = false;
                for (const auto& existing : externalSubtitles_) {
                    if (existing.url == sub.url) {
                        dup = true;
                        break;
                    }
                }
                if (!dup) {
                    externalSubtitles_.push_back(sub);
                    ++added;
                }
            }
            if (userInitiated) {
                brls::Application::notify("已找到 " + std::to_string(externalSubtitles_.size()) + " 条在线字幕（可在菜单中手动开启）");
            } else if (prefs::PreferencesStore::instance().get().defaultSubtitlesOn &&
                       activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0 && activeEmbeddedSubId_ == 0 &&
                       !externalSubtitles_.empty()) {
                // Only auto-select when user explicitly enabled "默认开启字幕" in Profile Preferences.
                size_t preferredIdx = 0;
                for (size_t i = 0; i < externalSubtitles_.size(); ++i) {
                    const auto& l = externalSubtitles_[i].language;
                    if (l.find("zh") != std::string::npos || l.find("chi") != std::string::npos ||
                        externalSubtitles_[i].label.find("中") != std::string::npos) {
                        preferredIdx = i;
                        break;
                    }
                }
                selectExternalSubtitle(preferredIdx, false);
            }
            // Keep subtitles OFF by default; only refresh the drawer list if it is currently open.
            if (menuOpen_) {
                if (added > 0) {
                    scheduleRebuildControlMenu("sub:ext:0");
                } else {
                    updateControlMenuStatesInPlace();
                }
            }
        });
    });
}

void ZfPlayerActivity::selectExternalSubtitle(size_t idx, bool showToast) {
    if (!videoView_ || idx >= externalSubtitles_.size()) return;
    subtitleUserDisabled_ = false;
    activeEmbeddedSubId_ = 0;
    const auto chosen = externalSubtitles_[idx];
    if (chosen.url.empty()) return;

    auto cacheIt = cachedSubFiles_.find(chosen.url);
    if (cacheIt != cachedSubFiles_.end() && !cacheIt->second.empty()) {
        std::error_code ec;
        if (std::filesystem::exists(cacheIt->second, ec)) {
            loadingExternalSubIdx_ = static_cast<int>(idx);
            activeExternalSubUrl_ = chosen.url;
            videoView_->setExternalSubtitle(chosen.url, cacheIt->second, chosen.label);
            if (showToast) {
                brls::Application::notify("已切换字幕: " + chosen.label);
            }
            if (menuOpen_) updateControlMenuStatesInPlace();
            return;
        }
        cachedSubFiles_.erase(cacheIt);
    }

    loadingExternalSubIdx_ = static_cast<int>(idx);
    activeExternalSubUrl_ = chosen.url;
    if (menuOpen_) {
        updateControlMenuStatesInPlace();
    }

    std::string itemId = plan_.item_id;
    brls::async([this, life = lifetime(), itemId, idx, chosen, showToast]() {
        auto res = ZhenFlowApi::instance().fetchSubtitleText(chosen.url);
        std::string localPath;
        if (res.ok) {
            localPath = writeSubtitleCacheFile(chosen.url, res.data);
        }
        brls::sync([this, life, itemId, idx, chosen, showToast, res, localPath]() {
            if (life.expired() || autoAdvancing_ || itemId != plan_.item_id) return;
            if (subtitleUserDisabled_ || activeExternalSubUrl_ != chosen.url) return;

            if (!res.ok) {
                loadingExternalSubIdx_ = -1;
                activeExternalSubUrl_.clear();
                brls::Application::notify("字幕下载失败: " + res.error);
                if (menuOpen_) updateControlMenuStatesInPlace();
                return;
            }
            std::string sourceForMpv = !localPath.empty()
                                           ? localPath
                                           : ZhenFlowApi::instance().resolveUrl(chosen.url);
            if (!localPath.empty()) {
                cachedSubFiles_[chosen.url] = localPath;
            }
            if (videoView_) {
                videoView_->setExternalSubtitle(chosen.url, sourceForMpv, chosen.label);
                if (showToast) {
                    brls::Application::notify("已切换字幕: " + chosen.label);
                }
            }
        });
    });
}

void ZfPlayerActivity::fetchAlternateSourcesIfNeeded() {
    if (!alternateSources_.empty() || plan_.item_id.empty() || !menuContent_) return;
    searchingSources_ = true;
    std::string itemId = plan_.item_id;
    brls::async([this, life = lifetime(), itemId]() {
        auto res = ZhenFlowApi::instance().getItemSources(itemId, false, false);
        brls::sync([this, life, itemId, res]() {
            if (life.expired() || autoAdvancing_ || itemId != plan_.item_id) return;
            searchingSources_ = false;
            if (!res.ok) return;
            alternateSources_.clear();
            for (const auto& s : res.data.quark_sources) alternateSources_.push_back(s);
            for (const auto& s : res.data.standard_sources) alternateSources_.push_back(s);
            if (menuOpen_) {
                scheduleRebuildControlMenu(alternateSources_.size() > 1 ? "src:0" : "src:search");
            }
        });
    });
}

void ZfPlayerActivity::stepSpeed(int delta) {
    if (!videoView_) return;
    double cur = videoView_->getSpeed();
    size_t bestIdx = 2;
    double bestDiff = 99.0;
    for (size_t i = 0; i < kSpeedOptions.size(); ++i) {
        double d = std::fabs(kSpeedOptions[i] - cur);
        if (d < bestDiff) {
            bestDiff = d;
            bestIdx = i;
        }
    }
    int nextIdx = std::clamp(static_cast<int>(bestIdx) + delta, 0, static_cast<int>(kSpeedOptions.size()) - 1);
    double nextSpeed = kSpeedOptions[static_cast<size_t>(nextIdx)];
    videoView_->setSpeed(nextSpeed);
    brls::Application::notify("播放倍速: " + formatSpeedText(nextSpeed));
    showOsdTemporarily();
}

void ZfPlayerActivity::showVolumeHud() {
    if (!videoView_ || !volumeHudBox_) return;
    const auto st = videoView_->getVolumeState();
    const int eff = effectivePlayerVolume(st);
    if (volumeHudLabel_) {
        if (st.muted || eff <= 0) {
            volumeHudLabel_->setText("静音");
        } else if (eff > kDefaultPlayerVolume) {
            volumeHudLabel_->setText(std::to_string(eff) + "%");
        } else {
            volumeHudLabel_->setText(std::to_string(eff) + "%");
        }
    }
    if (volumeSpeakerIcon_) {
        volumeSpeakerIcon_->setMuted(st.muted || eff <= 0);
    }
    if (volumeBar_) {
        float ratio = static_cast<float>(std::clamp(eff, 0, kDefaultPlayerVolume)) /
                      static_cast<float>(kDefaultPlayerVolume);
        NVGcolor fill = nvgRGB(255, 255, 255);
        if (st.muted || eff <= 0) {
            fill = nvgRGB(142, 142, 147);
        } else if (eff > kDefaultPlayerVolume) {
            fill = nvgRGB(251, 191, 36);
        }
        volumeBar_->setState(ratio, fill);
    }
    volumeHudBox_->setVisibility(brls::Visibility::VISIBLE);
    volumeHudHideTicks_ = 4;  // 4 * 500ms = 2.0s auto-hide
}

void ZfPlayerActivity::adjustVolume(int delta) {
    if (!videoView_) return;
    videoView_->stepVolume(delta);
    updateMetaLabel();
    showVolumeHud();
    if (menuOpen_) updateControlMenuStatesInPlace();
}

void ZfPlayerActivity::setVolumeLevel(int volume) {
    if (!videoView_) return;
    videoView_->setVolume(volume);
    updateMetaLabel();
    showVolumeHud();
    if (menuOpen_) updateControlMenuStatesInPlace();
}

void ZfPlayerActivity::toggleMuteAction() {
    if (!videoView_) return;
    videoView_->toggleMute();
    updateMetaLabel();
    showVolumeHud();
    if (menuOpen_) updateControlMenuStatesInPlace();
}

void ZfPlayerActivity::toggleControlMenu() {
    if (menuOpen_) {
        closeControlMenu();
    } else {
        menuOpen_ = true;
        if (menuBackdrop_) menuBackdrop_->setVisibility(brls::Visibility::VISIBLE);
        rebuildControlMenu();
    }
}

void ZfPlayerActivity::closeControlMenu() {
    menuOpen_ = false;
    menuRebuildScheduled_ = false;
    pendingFocusKey_.clear();
    if (menuBackdrop_) menuBackdrop_->setVisibility(brls::Visibility::GONE);
    brls::Application::giveFocus(getContentView());
    showOsdTemporarily();
}

void ZfPlayerActivity::scheduleRebuildControlMenu(const std::string& focusKey) {
    if (!menuOpen_) return;
    if (!focusKey.empty()) pendingFocusKey_ = focusKey;
    if (menuRebuildScheduled_) return;
    menuRebuildScheduled_ = true;
    brls::sync([this, life = lifetime()]() {
        if (life.expired()) return;
        menuRebuildScheduled_ = false;
        if (!menuOpen_) return;
        std::string key = std::move(pendingFocusKey_);
        pendingFocusKey_.clear();
        rebuildControlMenu(key);
    });
}

void ZfPlayerActivity::switchVariant(size_t variantIdx) {
    if (!videoView_ || variantIdx >= plan_.quality_variants.size()) return;
    const auto& v = plan_.quality_variants[variantIdx];
    double keepPos = videoView_->getPositionSeconds();
    activeQualityLabel_ = v.label.empty() ? "切换画质" : v.label;
    videoView_->switchStreamUrl(v.url, plan_.headers, keepPos);
    brls::Application::notify("切换清晰度: " + activeQualityLabel_);
    closeControlMenu();
}

void ZfPlayerActivity::switchSource(const std::string& sourceId) {
    if (!videoView_ || sourceId.empty() || sourceId == plan_.source_id || autoAdvancing_) return;
    double keepPos = videoView_->getPositionSeconds();
    std::string itemId = plan_.item_id;
    autoAdvancing_ = true;
    const uint64_t gen = ++switchGeneration_;
    brls::Application::notify("正在无损切换片源...");
    closeControlMenu();
    videoView_->stopForSwitch("正在无损切换片源...");

    brls::async([this, life = lifetime(), gen, itemId, sourceId, keepPos]() {
        auto res = ZhenFlowApi::instance().resolvePlayback(itemId, sourceId);
        brls::sync([this, life, gen, res, keepPos]() {
            if (life.expired() || gen != switchGeneration_) return;
            autoAdvancing_ = false;
            if (!res.ok || res.data.url.empty()) {
                if (videoView_) videoView_->markSwitchFailed("切换片源失败，请按 X 选择其他片源");
                brls::Application::notify("切换片源失败: " + (res.ok ? res.data.notice : res.error));
                showOsdTemporarily();
                return;
            }
            plan_ = res.data;
            activeQualityLabel_ = plan_.selected_quality.empty() ? "自动" : plan_.selected_quality;
            if (videoView_) {
                videoView_->playPlan(plan_, mediaTitle_, keepPos);
            }
            updateMetaLabel();
            brls::Application::notify("已切换片源: " + activeQualityLabel_);
        });
    });
}

void ZfPlayerActivity::updateTitleLabel() {
    if (!titleLabel_) return;
    std::string fullTitle = mediaTitle_;
    if (!episodeSubtitle_.empty()) {
        fullTitle += "  •  " + episodeSubtitle_;
    }
    titleLabel_->setText(fullTitle);
}

void ZfPlayerActivity::syncDrawerEpisodeSelectionToCurrent() {
    if (plan_.item_id.empty()) return;
    for (size_t s = 0; s < seriesItems_.seasons.size(); ++s) {
        const auto& eps = seriesItems_.seasons[s].items;
        for (size_t i = 0; i < eps.size(); ++i) {
            if (eps[i].id == plan_.item_id) {
                drawerSeasonIdx_ = static_cast<int>(s);
                drawerRangePage_ = static_cast<int>(i / 24);
                return;
            }
        }
    }
    for (size_t i = 0; i < seriesItems_.specials.size(); ++i) {
        if (seriesItems_.specials[i].id == plan_.item_id) {
            drawerSeasonIdx_ = -1;
            drawerRangePage_ = static_cast<int>(i / 24);
            return;
        }
    }
}

const PlayableItemDto* ZfPlayerActivity::findAdjacentEpisode(int delta) const {
    return findAdjacentPlayableItem(seriesItems_, plan_.item_id, delta);
}

void ZfPlayerActivity::handlePlaybackEof() {
    if (!videoView_) return;
    const auto decision = decideEofAutoPlay(videoView_->isPlaybackCompleted(),
                                            autoAdvancing_,
                                            plan_.item_id,
                                            eofHandledItemId_,
                                            seriesItems_,
                                            nextItemId_);
    if (decision.action == EofAutoPlayDecision::Action::None) return;

    eofHandledItemId_ = plan_.item_id;
    syncProgressNow(true);
    nextEpBannerVisible_ = false;
    nextEpBannerDismissed_ = true;
    if (nextEpBannerBox_) nextEpBannerBox_->setVisibility(brls::Visibility::GONE);

    const bool autoPlayEnabled = prefs::PreferencesStore::instance().get().autoPlayNext;
    if (!autoPlayEnabled &&
        (decision.action == EofAutoPlayDecision::Action::AdvanceToEpisode ||
         decision.action == EofAutoPlayDecision::Action::AdvanceToItemId)) {
        osdVisible_ = true;
        osdAutoHideTicks_ = 0;
        if (osdContainer_) osdContainer_->setVisibility(brls::Visibility::VISIBLE);
        refreshOsd();
        brls::Application::notify("本集已播完（可在偏好设置开启自动播放）");
        return;
    }

    switch (decision.action) {
        case EofAutoPlayDecision::Action::AdvanceToEpisode:
            if (decision.nextEpisode) {
                switchToEpisode(*decision.nextEpisode, true);
            }
            break;
        case EofAutoPlayDecision::Action::AdvanceToItemId:
            autoAdvanceToNextEpisode();
            break;
        case EofAutoPlayDecision::Action::ShowEnded: {
            osdVisible_ = true;
            osdAutoHideTicks_ = 0;
            if (osdContainer_) {
                osdContainer_->setVisibility(brls::Visibility::VISIBLE);
            }
            refreshOsd();
            bool hasSeriesContext = !episodeSubtitle_.empty() ||
                                    !seriesItems_.seasons.empty() ||
                                    !seriesItems_.specials.empty();
            brls::Application::notify(hasSeriesContext
                                          ? "已是最后一集，播放结束（按 A 重播 / B 返回）"
                                          : "播放结束（按 A 重播 / B 返回）");
            break;
        }
        case EofAutoPlayDecision::Action::None:
            break;
    }
}

void ZfPlayerActivity::switchToEpisode(const PlayableItemDto& ep, bool autoAdvance) {
    const bool sameActiveEpisode = (ep.id == plan_.item_id) && videoView_ && videoView_->isActiveOrLoading();
    if (ep.id.empty() || sameActiveEpisode || autoAdvancing_) return;
    if (!autoAdvance) {
        syncProgressNow(false);
    }
    autoAdvancing_ = true;
    const uint64_t gen = ++switchGeneration_;
    closeControlMenu();
    nextEpBannerVisible_ = false;
    nextEpBannerDismissed_ = true;
    if (nextEpBannerBox_) nextEpBannerBox_->setVisibility(brls::Visibility::GONE);

    std::string targetId = ep.id;
    std::string epTitle = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
    std::string nextSub = (ep.season_number == 0)
                              ? ("特别篇 " + epTitle)
                              : ("S" + std::to_string(ep.season_number) + "E" + std::to_string(ep.episode_number) + " " + epTitle);
    const std::string statusMsg = autoAdvance
                                      ? ("本集已播完，正在自动播放 " + nextSub + " ...")
                                      : ("正在切换至 " + nextSub + " ...");
    if (videoView_) {
        videoView_->stopForSwitch(statusMsg);
    }
    brls::Application::notify(statusMsg);

    brls::async([this, life = lifetime(), gen, targetId, nextSub, autoAdvance]() {
        auto res = ZhenFlowApi::instance().resolvePlayback(targetId, "");
        brls::sync([this, life, gen, res, nextSub, autoAdvance]() {
            if (life.expired() || gen != switchGeneration_) return;
            autoAdvancing_ = false;
            if (!res.ok || res.data.url.empty()) {
                if (videoView_) videoView_->markSwitchFailed("选集解析失败，请按 X 重试或选择其他集数");
                brls::Application::notify("选集解析失败: " + (res.ok ? res.data.notice : res.error));
                osdVisible_ = true;
                osdAutoHideTicks_ = 0;
                if (osdContainer_) osdContainer_->setVisibility(brls::Visibility::VISIBLE);
                refreshOsd();
                return;
            }
            plan_ = res.data;
            episodeSubtitle_ = nextSub;
            nextItemId_.clear();
            eofHandledItemId_.clear();
            nextEpBannerDismissed_ = false;
            nextEpBannerVisible_ = false;
            seekState_.reset();
            alternateSources_.clear();
            externalSubtitles_ = plan_.subtitles;
            cachedSubFiles_.clear();
            activeExternalSubIdx_ = -1;
            loadingExternalSubIdx_ = -1;
            activeEmbeddedSubId_ = 0;
            activeAudioTrackId_ = 0;
            activeExternalSubUrl_.clear();
            subtitleUserDisabled_ = true;
            activeQualityLabel_ = plan_.selected_quality.empty() ? "自动" : plan_.selected_quality;
            syncDrawerEpisodeSelectionToCurrent();
            updateTitleLabel();
            updateMetaLabel();
            if (videoView_) {
                videoView_->clearExternalSubtitlePreference();
                videoView_->selectSubtitleTrack(0);
                videoView_->playPlan(plan_, mediaTitle_, 0.0);
            }
            searchingSources_ = searchingSubtitles_ = false;
            fetchOnlineSubtitles(false);
            showOsdTemporarily();
        });
    });
}

void ZfPlayerActivity::autoAdvanceToNextEpisode() {
    if (autoAdvancing_) return;
    if (const auto* adj = findAdjacentEpisode(+1)) {
        if (!adj->id.empty() && adj->id != plan_.item_id) {
            switchToEpisode(*adj, true);
            return;
        }
    }
    if (nextItemId_.empty() || nextItemId_ == plan_.item_id) {
        return;
    }
    autoAdvancing_ = true;
    const uint64_t gen = ++switchGeneration_;
    std::string targetNext = nextItemId_;
    nextItemId_.clear();
    if (videoView_) {
        videoView_->stopForSwitch("本集已播完，正在自动播放下一集...");
    }
    brls::Application::notify("本集已播完，正在自动播放下一集...");

    brls::async([this, life = lifetime(), gen, targetNext]() {
        auto res = ZhenFlowApi::instance().resolvePlayback(targetNext, "");
        brls::sync([this, life, gen, res]() {
            if (life.expired() || gen != switchGeneration_) return;
            autoAdvancing_ = false;
            if (!res.ok || res.data.url.empty()) {
                if (videoView_) videoView_->markSwitchFailed("下一集解析失败，请按 X 选择其他集数");
                brls::Application::notify("下一集解析失败: " + (res.ok ? res.data.notice : res.error));
                osdVisible_ = true;
                osdAutoHideTicks_ = 0;
                if (osdContainer_) osdContainer_->setVisibility(brls::Visibility::VISIBLE);
                refreshOsd();
                return;
            }
            plan_ = res.data;
            eofHandledItemId_.clear();
            nextEpBannerDismissed_ = false;
            nextEpBannerVisible_ = false;
            seekState_.reset();
            // Sync subtitle badge if present in seriesItems_
            for (const auto& s : seriesItems_.seasons) {
                for (const auto& ep : s.items) {
                    if (ep.id == plan_.item_id) {
                        std::string epT = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
                        episodeSubtitle_ = "S" + std::to_string(ep.season_number) + "E" + std::to_string(ep.episode_number) + " " + epT;
                    }
                }
            }
            for (const auto& ep : seriesItems_.specials) {
                if (ep.id == plan_.item_id) {
                    std::string epT = ep.title.empty() ? ("第 " + std::to_string(ep.episode_number) + " 集") : ep.title;
                    episodeSubtitle_ = "特别篇 " + epT;
                }
            }
            alternateSources_.clear();
            externalSubtitles_ = plan_.subtitles;
            cachedSubFiles_.clear();
            activeExternalSubIdx_ = -1;
            loadingExternalSubIdx_ = -1;
            activeEmbeddedSubId_ = 0;
            activeAudioTrackId_ = 0;
            activeExternalSubUrl_.clear();
            subtitleUserDisabled_ = true;
            activeQualityLabel_ = plan_.selected_quality.empty() ? "自动" : plan_.selected_quality;
            syncDrawerEpisodeSelectionToCurrent();
            updateTitleLabel();
            updateMetaLabel();
            if (videoView_) {
                videoView_->clearExternalSubtitlePreference();
                videoView_->selectSubtitleTrack(0);
                videoView_->playPlan(plan_, mediaTitle_, 0.0);
            }
            searchingSources_ = searchingSubtitles_ = false;
            fetchOnlineSubtitles(false);
            showOsdTemporarily();
        });
    });
}

void ZfPlayerActivity::updateControlMenuStatesInPlace() {
    if (!menuOpen_ || !videoView_ || menuButtons_.empty()) return;

    auto setBtnState = [this](const std::string& key, bool active, const std::string& overrideText = "") {
        auto bit = menuButtons_.find(key);
        if (bit == menuButtons_.end() || !bit->second) return;
        bit->second->setActive(active);
        std::string label = overrideText;
        if (label.empty()) {
            auto lit = menuButtonBaseLabels_.find(key);
            if (lit != menuButtonBaseLabels_.end()) label = lit->second;
        }
        bit->second->setText(active ? ("✓ " + label) : label);
    };

    auto setSectionText = [this](const std::string& key, const std::string& text) {
        auto it = menuSectionLabels_.find(key);
        if (it != menuSectionLabels_.end() && it->second) {
            it->second->setText(text);
        }
    };

    // 0b. Volume
    {
        const auto vst = videoView_->getVolumeState();
        const int eff = effectivePlayerVolume(vst);
        setSectionText("vol", "音量控制（当前 " + formatPlayerVolumeText(vst) + "，▲/▼ 可直调）");
        setBtnState("vol:mute", vst.muted || eff <= 0, (vst.muted || eff <= 0) ? "取消静音" : "静音");
        setBtnState("vol:reset", !vst.muted && vst.volume == kDefaultPlayerVolume);
        for (size_t i = 0; i < kVolumePresets.size(); ++i) {
            bool active = !vst.muted && vst.volume == kVolumePresets[i];
            setBtnState("vol:preset:" + std::to_string(i), active);
        }
    }

    // 1. Speed
    setSectionText("speed", "播放倍速（当前 " + formatSpeedText(videoView_->getSpeed()) + "）");
    for (size_t i = 0; i < kSpeedOptions.size(); ++i) {
        bool active = std::fabs(videoView_->getSpeed() - kSpeedOptions[i]) < 0.02;
        setBtnState("speed:" + std::to_string(i), active);
    }

    // 4. Subtitles
    bool anyEmbeddedSelected = (activeEmbeddedSubId_ > 0 && activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0);
    bool subIsOff = (activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0 && !anyEmbeddedSelected);
    setBtnState("sub:off", subIsOff);
    setBtnState("sub:search", false,
                searchingSubtitles_ ? "正在查找字幕…"
                                    : (externalSubtitles_.empty() ? "查找在线字幕" : "重新查找在线字幕"));

    for (int64_t tid : drawerEmbeddedSubIds_) {
        bool active = anyEmbeddedSelected && (tid == activeEmbeddedSubId_);
        setBtnState("sub:emb:" + std::to_string(tid), active);
    }

    size_t maxSubs = std::min<size_t>(externalSubtitles_.size(), 10);
    for (size_t i = 0; i < maxSubs; ++i) {
        const auto& s = externalSubtitles_[i];
        bool loading = (static_cast<int>(i) == loadingExternalSubIdx_);
        bool active = (!loading && static_cast<int>(i) == activeExternalSubIdx_);
        std::string lbl = loading ? ("加载中… " + truncateUtf8(s.label, 22)) : truncateUtf8(s.label, 28);
        setBtnState("sub:ext:" + std::to_string(i), active, lbl);
    }

    // 5. Subtitle Delay & Scale
    char delayBuf[48];
    std::snprintf(delayBuf, sizeof(delayBuf), "字幕同步偏移（当前 %+.1fs）", videoView_->getSubtitleDelay());
    setSectionText("sub:delay", delayBuf);

    constexpr double kScaleVals[4] = {0.8, 1.0, 1.25, 1.5};
    for (size_t i = 0; i < 4; ++i) {
        bool active = std::fabs(videoView_->getSubtitleScale() - kScaleVals[i]) < 0.05;
        setBtnState("sub:scale:" + std::to_string(i), active);
    }

    // 6. Hardware Decoding
    {
        const auto& hwCur = videoView_->getHwdecCurrent();
        std::string hwStatus = (!hwCur.empty() && hwCur != "no") ? ("硬解 " + hwCur) : "软解";
        setSectionText("hwdec", "视频解码（当前 " + hwStatus + "）");
        setBtnState("hwdec:on", videoView_->isHwdecEnabled());
        setBtnState("hwdec:off", !videoView_->isHwdecEnabled());
    }
#ifdef __SWITCH__
    {
        setSectionText("perf", "整机性能模式（" + SwitchPerf::formatStatusText() + "）");
        setBtnState("perf:on", SwitchPerf::isBoostEnabled());
        setBtnState("perf:off", !SwitchPerf::isBoostEnabled());
    }
#endif

    // 7. Aspect Ratio
    static const char* kAspectVals[4] = {"auto", "fill", "16:9", "21:9"};
    for (size_t i = 0; i < 4; ++i) {
        setBtnState("aspect:" + std::to_string(i), videoView_->getAspectMode() == kAspectVals[i]);
    }

    // 8. Audio Tracks
    for (int64_t aid : drawerAudioTrackIds_) {
        setBtnState("audio:" + std::to_string(aid), aid == activeAudioTrackId_);
    }
}

void ZfPlayerActivity::rebuildControlMenu(const std::string& focusKey) {
    if (!menuContent_ || !videoView_) return;
    const float prevScrollY = drawerScroll_ ? drawerScroll_->getContentOffsetY() : 0.0f;
    // Move focus off child buttons BEFORE destroying them so Borealis never holds a dangling currentFocus!
    brls::Application::giveFocus(getContentView());
    menuButtons_.clear();
    menuButtonBaseLabels_.clear();
    menuSectionLabels_.clear();
    drawerEmbeddedSubIds_.clear();
    drawerAudioTrackIds_.clear();
    menuContent_->clearViews();

    brls::View* firstFocusable = nullptr;
    brls::View* targetFocusable = nullptr;
    auto addSectionTitle = [this](const std::string& text, const std::string& secKey = "") {
        auto* lbl = new brls::Label();
        lbl->setText(text);
        lbl->setFontSize(15);
        lbl->setTextColor(nvgRGB(110, 142, 251));
        lbl->setMarginTop(12);
        lbl->setMarginBottom(8);
        menuContent_->addView(lbl);
        if (!secKey.empty()) menuSectionLabels_[secKey] = lbl;
    };

    auto makeOptionBtn = [&](const std::string& key, const std::string& label, bool active, std::function<void()> onClick) {
        auto* btn = new ZfPillButton(active ? ("✓ " + label) : label, ZfPillButton::Style::FilterChip, 38.0f);
        btn->setActive(active);
        btn->setMarginRight(8);
        btn->setMarginBottom(8);
        btn->registerClickAction([onClick](brls::View*) {
            if (onClick) onClick();
            return true;
        });
        if (!key.empty()) {
            menuButtons_[key] = btn;
            menuButtonBaseLabels_[key] = label;
        }
        if (!firstFocusable) firstFocusable = btn;
        if (!focusKey.empty() && key == focusKey) targetFocusable = btn;
        return btn;
    };

    // Quick Skip Intro action right at the top of the drawer
    {
        const int skipSec = prefs::PreferencesStore::instance().get().skipIntroSeconds;
        auto* quickRow = new ZfSpatialBox(brls::Axis::ROW);
        auto* skipBtn = makeOptionBtn("quick:skip_intro",
                                      "跳过片头 (+" + std::to_string(skipSec) + "s)",
                                      false,
                                      [this]() {
                                          closeControlMenu();
                                          skipIntroAction();
                                      });
        skipBtn->setGrow(1.0f);
        quickRow->addView(skipBtn);
        menuContent_->addView(quickRow);
    }

    // 0. Quick Episode Matrix (when playing a multi-episode TV series / variety show)
    size_t totalSeriesEps = seriesItems_.specials.size();
    for (const auto& sg : seriesItems_.seasons) totalSeriesEps += sg.items.size();
    if (totalSeriesEps > 1) {
        const PlayableItemDto* prevEp = findAdjacentEpisode(-1);
        const PlayableItemDto* nextEp = findAdjacentEpisode(+1);
        addSectionTitle("选集矩阵（共 " + std::to_string(totalSeriesEps) + " 集）");

        // Quick Prev / Next / Sort Row
        auto* navRow = new brls::Box(brls::Axis::ROW);
        if (prevEp) {
            PlayableItemDto copy = *prevEp;
            auto* b = makeOptionBtn("ep:prev", "◀ 上一集", false, [this, copy]() { switchToEpisode(copy); });
            b->setGrow(1.0f);
            navRow->addView(b);
        }
        if (nextEp) {
            PlayableItemDto copy = *nextEp;
            auto* b = makeOptionBtn("ep:next", "下一集 ▶", false, [this, copy]() { switchToEpisode(copy); });
            b->setGrow(1.0f);
            navRow->addView(b);
        }
        auto* sortB = makeOptionBtn("ep:sort", drawerSortDesc_ ? "倒序 ↓" : "正序 ↑", false, [this]() {
            drawerSortDesc_ = !drawerSortDesc_;
            drawerRangePage_ = 0;
            scheduleRebuildControlMenu("ep:sort");
        });
        sortB->setGrow(1.0f);
        navRow->addView(sortB);
        menuContent_->addView(navRow);

        // Season switcher inside drawer (when > 1 season or specials exist)
        if (seriesItems_.seasons.size() > 1 || !seriesItems_.specials.empty()) {
            auto* sRow = new brls::Box(brls::Axis::ROW);
            for (size_t s = 0; s < seriesItems_.seasons.size(); ++s) {
                int sIdx = static_cast<int>(s);
                bool on = (drawerSeasonIdx_ == sIdx);
                std::string lbl = "第" + std::to_string(seriesItems_.seasons[s].season_number) + "季";
                std::string key = "ep:season:" + std::to_string(s);
                auto* sb = makeOptionBtn(key, lbl, on, [this, sIdx, key]() {
                    drawerSeasonIdx_ = sIdx;
                    drawerRangePage_ = 0;
                    scheduleRebuildControlMenu(key);
                });
                sb->setGrow(1.0f);
                sRow->addView(sb);
            }
            if (!seriesItems_.specials.empty()) {
                auto* spb = makeOptionBtn("ep:season:sp", "特别篇", drawerSeasonIdx_ == -1, [this]() {
                    drawerSeasonIdx_ = -1;
                    drawerRangePage_ = 0;
                    scheduleRebuildControlMenu("ep:season:sp");
                });
                spb->setGrow(1.0f);
                sRow->addView(spb);
            }
            menuContent_->addView(sRow);
        }

        const std::vector<PlayableItemDto>* curEps = nullptr;
        if (drawerSeasonIdx_ == -1) {
            curEps = &seriesItems_.specials;
        } else if (drawerSeasonIdx_ >= 0 && static_cast<size_t>(drawerSeasonIdx_) < seriesItems_.seasons.size()) {
            curEps = &seriesItems_.seasons[static_cast<size_t>(drawerSeasonIdx_)].items;
        } else if (!seriesItems_.seasons.empty()) {
            curEps = &seriesItems_.seasons[0].items;
        }

        if (curEps && !curEps->empty()) {
            std::vector<const PlayableItemDto*> ordered;
            ordered.reserve(curEps->size());
            for (const auto& e : *curEps) ordered.push_back(&e);
            std::sort(ordered.begin(), ordered.end(), [this](const PlayableItemDto* a, const PlayableItemDto* b) {
                if (a->episode_number != b->episode_number) {
                    return drawerSortDesc_ ? (a->episode_number > b->episode_number)
                                           : (a->episode_number < b->episode_number);
                }
                return a->id < b->id;
            });

            constexpr size_t kDrawerChunk = 24;  // 6 rows x 4 cols
            const size_t total = ordered.size();
            const size_t pages = (total + kDrawerChunk - 1) / kDrawerChunk;
            if (drawerRangePage_ < 0 || static_cast<size_t>(drawerRangePage_) >= pages) {
                drawerRangePage_ = 0;
            }

            if (pages > 1) {
                for (size_t rowP = 0; rowP < pages; rowP += 4) {
                    auto* rRow = new brls::Box(brls::Axis::ROW);
                    for (size_t c = 0; c < 4 && (rowP + c) < pages; ++c) {
                        size_t p = rowP + c;
                        size_t st = p * kDrawerChunk;
                        size_t en = std::min(total, st + kDrawerChunk);
                        std::string lbl = std::to_string(ordered[st]->episode_number) + "-" +
                                          std::to_string(ordered[en - 1]->episode_number);
                        std::string key = "ep:page:" + std::to_string(p);
                        auto* pb = makeOptionBtn(key, lbl, static_cast<int>(p) == drawerRangePage_, [this, p, key]() {
                            drawerRangePage_ = static_cast<int>(p);
                            scheduleRebuildControlMenu(key);
                        });
                        pb->setGrow(1.0f);
                        rRow->addView(pb);
                    }
                    menuContent_->addView(rRow);
                }
            }

            size_t st = static_cast<size_t>(drawerRangePage_) * kDrawerChunk;
            size_t en = std::min(total, st + kDrawerChunk);
            constexpr size_t kCols = 4;
            for (size_t idx = st; idx < en; idx += kCols) {
                auto* row = new brls::Box(brls::Axis::ROW);
                row->setWidthPercentage(100.0f);
                for (size_t c = 0; c < kCols; ++c) {
                    size_t ci = idx + c;
                    if (ci >= en) {
                        auto* spacer = new brls::Box(brls::Axis::ROW);
                        spacer->setWidth(0.0f);
                        spacer->setGrow(1.0f);
                        spacer->setShrink(1.0f);
                        spacer->setPadding(0, 6, 0, 6);
                        spacer->setHeight(40);
                        if (c + 1 < kCols) spacer->setMarginRight(8);
                        row->addView(spacer);
                        continue;
                    }
                    const PlayableItemDto& ep = *ordered[ci];
                    bool active = (ep.id == plan_.item_id);
                    bool dateTitle = ep.title.size() >= 8 &&
                                     ((ep.title[0] == '2' && ep.title[1] == '0') ||
                                      (ep.title[0] == '1' && ep.title[1] == '9')) &&
                                     ep.title[2] >= '0' && ep.title[2] <= '9';
                    std::string lbl;
                    if (dateTitle) {
                        lbl = truncateUtf8(ep.title, 8);
                    } else if (ep.season_number == 0) {
                        lbl = "SP" + std::to_string(ep.episode_number);
                    } else {
                        lbl = "第" + std::to_string(ep.episode_number) + "集";
                    }
                    PlayableItemDto epCopy = ep;
                    auto* b = makeOptionBtn("ep:id:" + ep.id, lbl, active, [this, epCopy]() {
                        switchToEpisode(epCopy);
                    });
                    b->setWidth(0.0f);
                    b->setGrow(1.0f);
                    b->setShrink(1.0f);
                    b->setPadding(0, 6, 0, 6);
                    if (c + 1 == kCols) b->setMarginRight(0);
                    row->addView(b);
                }
                menuContent_->addView(row);
            }
        }
    }

    // 0b. Volume controls (Default 100%, 0%~150%, ▲/▼ shortcut + − mute)
    {
        const auto vst = videoView_->getVolumeState();
        const int eff = effectivePlayerVolume(vst);
        addSectionTitle("音量控制（当前 " + formatPlayerVolumeText(vst) + "，▲/▼ 可直调）", "vol");
        auto* volRow1 = new brls::Box(brls::Axis::ROW);
        auto* muteBtn = makeOptionBtn("vol:mute", (vst.muted || eff <= 0) ? "取消静音" : "静音",
                                      vst.muted || eff <= 0, [this]() { toggleMuteAction(); });
        muteBtn->setGrow(1.0f);
        auto* downBtn = makeOptionBtn("vol:down", "-10%", false, [this]() { adjustVolume(-10); });
        downBtn->setGrow(1.0f);
        auto* upBtn = makeOptionBtn("vol:up", "+10%", false, [this]() { adjustVolume(+10); });
        upBtn->setGrow(1.0f);
        auto* resetBtn = makeOptionBtn("vol:reset", "100%", !vst.muted && vst.volume == kDefaultPlayerVolume,
                                       [this]() { setVolumeLevel(kDefaultPlayerVolume); });
        resetBtn->setGrow(1.0f);
        volRow1->addView(muteBtn);
        volRow1->addView(downBtn);
        volRow1->addView(upBtn);
        volRow1->addView(resetBtn);
        menuContent_->addView(volRow1);

        auto* volRow2 = new brls::Box(brls::Axis::ROW);
        for (size_t i = 0; i < kVolumePresets.size(); ++i) {
            int pct = kVolumePresets[i];
            std::string lbl = (pct > kDefaultPlayerVolume)
                                  ? (std::to_string(pct) + "% 增益")
                                  : (std::to_string(pct) + "%");
            bool active = !vst.muted && vst.volume == pct;
            auto* pb = makeOptionBtn("vol:preset:" + std::to_string(i), lbl, active,
                                     [this, pct]() { setVolumeLevel(pct); });
            pb->setGrow(1.0f);
            volRow2->addView(pb);
        }
        menuContent_->addView(volRow2);
    }

    // 1. Speed controls (2 rows of 4)
    addSectionTitle("播放倍速（当前 " + formatSpeedText(videoView_->getSpeed()) + "）", "speed");
    for (size_t rowIdx = 0; rowIdx < 2; ++rowIdx) {
        auto* row = new brls::Box(brls::Axis::ROW);
        for (size_t col = 0; col < 4; ++col) {
            size_t idx = rowIdx * 4 + col;
            double sp = kSpeedOptions[idx];
            bool active = std::fabs(videoView_->getSpeed() - sp) < 0.02;
            std::string key = "speed:" + std::to_string(idx);
            auto* b = makeOptionBtn(key, formatSpeedText(sp), active, [this, sp]() {
                videoView_->setSpeed(sp);
                updateMetaLabel();
                updateControlMenuStatesInPlace();
            });
            b->setGrow(1.0f);
            row->addView(b);
        }
        menuContent_->addView(row);
    }

    // 2. Resolution / Quality Variants (Quark multi-res)
    if (!plan_.quality_variants.empty()) {
        bool hasHigher = false;
        for (const auto& v : plan_.quality_variants) {
            if (v.resolution_height > 1080) hasHigher = true;
        }
        std::vector<size_t> visibleVariants;
        for (size_t i = 0; i < plan_.quality_variants.size(); ++i) {
            const auto& v = plan_.quality_variants[i];
#ifdef __SWITCH__
            if (v.resolution_height > 1080) continue;
            if (PlaybackPlan::isLikelyUnsafeOriginalForCap(v, plan_.raw_source_name, 1080, hasHigher)) continue;
#endif
            visibleVariants.push_back(i);
        }
        if (!visibleVariants.empty()) {
            addSectionTitle("分辨率 / 清晰度（" + std::to_string(visibleVariants.size()) + " 档）");
            for (size_t i : visibleVariants) {
                const auto& v = plan_.quality_variants[i];
                std::string lbl = v.label;
                if (v.protocol == "hls" && !v.is_original) lbl += " [HLS]";
                if (v.is_original) lbl += " [原画]";
                bool active = (v.label == activeQualityLabel_);
                auto* b = makeOptionBtn("var:" + std::to_string(i), lbl, active, [this, i]() { switchVariant(i); });
                menuContent_->addView(b);
            }
        }
    }

    if (alternateSources_.empty()) {
        menuContent_->addView(makeOptionBtn("src:search", searchingSources_ ? "正在查找片源…" : "查找其他片源", false,
            [this]() { if (!searchingSources_) fetchAlternateSourcesIfNeeded(); }));
    }
    // 3. Cross-Source Switching
    if (alternateSources_.size() > 1) {
        addSectionTitle("切换片源（保持当前进度）");
        size_t maxShow = std::min<size_t>(alternateSources_.size(), 6);
        for (size_t i = 0; i < maxShow; ++i) {
            const auto& s = alternateSources_[i];
            std::string lbl = (s.source_tier == "quark_premium" ? "★ 夸克 " : "● ") +
                              (s.quality_label.empty() ? s.provider_slug : s.quality_label) +
                              " · " + s.clean_name;
            lbl = truncateUtf8(lbl, 26);
            bool active = (s.id == plan_.source_id);
            std::string sid = s.id;
            auto* b = makeOptionBtn("src:" + std::to_string(i), lbl, active, [this, sid]() { switchSource(sid); });
            menuContent_->addView(b);
        }
    }

    // 4. Subtitles (Off + Embedded + Online/Quark External)
    auto embeddedSubs = videoView_->queryTracks("sub");
    if (activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0 && !subtitleUserDisabled_) {
        activeEmbeddedSubId_ = 0;
        for (const auto& t : embeddedSubs) {
            if (!t.external && t.selected) {
                activeEmbeddedSubId_ = t.id;
                break;
            }
        }
    }
    bool anyEmbeddedSelected = (activeEmbeddedSubId_ > 0 && activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0);
    bool subIsOff = (activeExternalSubIdx_ < 0 && loadingExternalSubIdx_ < 0 && !anyEmbeddedSelected);

    addSectionTitle("字幕选择（" + std::to_string(externalSubtitles_.size()) + " 条在线/网盘字幕）", "sub:header");
    menuContent_->addView(makeOptionBtn("sub:off", "关闭字幕（默认）", subIsOff, [this]() {
        subtitleUserDisabled_ = true;
        activeExternalSubIdx_ = -1;
        loadingExternalSubIdx_ = -1;
        activeEmbeddedSubId_ = 0;
        activeExternalSubUrl_.clear();
        videoView_->clearExternalSubtitlePreference();
        videoView_->selectSubtitleTrack(0);
        brls::Application::notify("已关闭字幕");
        updateControlMenuStatesInPlace();
    }));

    menuContent_->addView(makeOptionBtn("sub:search",
        searchingSubtitles_ ? "正在查找字幕…" : (externalSubtitles_.empty() ? "查找在线字幕" : "重新查找在线字幕"),
        false,
        [this]() { if (!searchingSubtitles_) fetchOnlineSubtitles(true); }));

    for (const auto& t : embeddedSubs) {
        if (t.external) continue;
        drawerEmbeddedSubIds_.push_back(t.id);
        std::string lbl = "内嵌字幕 #" + std::to_string(t.id);
        if (!t.lang.empty()) lbl += " (" + t.lang + ")";
        if (!t.title.empty()) lbl += " · " + t.title;
        int64_t tid = t.id;
        std::string key = "sub:emb:" + std::to_string(tid);
        bool embActive = anyEmbeddedSelected && (tid == activeEmbeddedSubId_);
        menuContent_->addView(makeOptionBtn(key, lbl, embActive, [this, tid]() {
            subtitleUserDisabled_ = false;
            activeExternalSubIdx_ = -1;
            loadingExternalSubIdx_ = -1;
            activeEmbeddedSubId_ = tid;
            activeExternalSubUrl_.clear();
            videoView_->clearExternalSubtitlePreference();
            videoView_->selectSubtitleTrack(tid);
            brls::Application::notify("已切换内嵌字幕");
            updateControlMenuStatesInPlace();
        }));
    }

    size_t maxSubs = std::min<size_t>(externalSubtitles_.size(), 10);
    for (size_t i = 0; i < maxSubs; ++i) {
        const auto& s = externalSubtitles_[i];
        bool loading = (static_cast<int>(i) == loadingExternalSubIdx_);
        bool active = (!loading && static_cast<int>(i) == activeExternalSubIdx_);
        std::string lbl = loading ? ("加载中… " + truncateUtf8(s.label, 22)) : truncateUtf8(s.label, 28);
        std::string key = "sub:ext:" + std::to_string(i);
        menuContent_->addView(makeOptionBtn(key, lbl, active, [this, i]() {
            selectExternalSubtitle(i, true);
        }));
    }

    // 5. Subtitle Sync Delay & Scale
    char delayBuf[48];
    std::snprintf(delayBuf, sizeof(delayBuf), "字幕同步偏移（当前 %+.1fs）", videoView_->getSubtitleDelay());
    addSectionTitle(delayBuf, "sub:delay");
    auto* delayRow = new brls::Box(brls::Axis::ROW);
    const std::pair<const char*, double> delaySteps[5] = {
        {"-2.0s", -2.0}, {"-0.5s", -0.5}, {"重置", 0.0}, {"+0.5s", 0.5}, {"+2.0s", 2.0}};
    for (size_t i = 0; i < 5; ++i) {
        const auto& ds = delaySteps[i];
        std::string key = "sub:delay:" + std::to_string(i);
        auto* b = makeOptionBtn(key, ds.first, false, [this, step = ds.second]() {
            double next = (step == 0.0) ? 0.0 : (videoView_->getSubtitleDelay() + step);
            videoView_->setSubtitleDelay(next);
            char msg[48];
            std::snprintf(msg, sizeof(msg), "字幕偏移: %+.1fs", videoView_->getSubtitleDelay());
            brls::Application::notify(msg);
            updateControlMenuStatesInPlace();
        });
        b->setGrow(1.0f);
        delayRow->addView(b);
    }
    menuContent_->addView(delayRow);

    addSectionTitle("字幕大小");
    auto* scaleRow = new brls::Box(brls::Axis::ROW);
    const std::pair<const char*, double> scales[4] = {{"小", 0.8}, {"标准", 1.0}, {"大", 1.25}, {"特大", 1.5}};
    for (size_t i = 0; i < 4; ++i) {
        const auto& sc = scales[i];
        bool active = std::fabs(videoView_->getSubtitleScale() - sc.second) < 0.05;
        std::string key = "sub:scale:" + std::to_string(i);
        auto* b = makeOptionBtn(key, sc.first, active, [this, val = sc.second, label = std::string(sc.first)]() {
            videoView_->setSubtitleScale(val);
            brls::Application::notify("字幕大小: " + label);
            updateControlMenuStatesInPlace();
        });
        b->setGrow(1.0f);
        scaleRow->addView(b);
    }
    menuContent_->addView(scaleRow);

    // 6. Hardware Decoding (Default ON like wiliwili Switch)
    {
        const auto& hwCur = videoView_->getHwdecCurrent();
        std::string hwStatus = (!hwCur.empty() && hwCur != "no") ? ("硬解 " + hwCur) : "软解";
        addSectionTitle("视频解码（当前 " + hwStatus + "）", "hwdec");
        auto* hwRow = new brls::Box(brls::Axis::ROW);
        auto* hwOn = makeOptionBtn("hwdec:on", "硬件解码（默认）", videoView_->isHwdecEnabled(), [this]() {
            videoView_->setHwdecEnabled(true);
            brls::Application::notify("已开启硬件解码（不支持的编码自动回退软解）");
            updateMetaLabel();
            updateControlMenuStatesInPlace();
        });
        hwOn->setGrow(1.0f);
        auto* hwOff = makeOptionBtn("hwdec:off", "软件解码", !videoView_->isHwdecEnabled(), [this]() {
            videoView_->setHwdecEnabled(false);
            brls::Application::notify("已切换为软件解码");
            updateMetaLabel();
            updateControlMenuStatesInPlace();
        });
        hwOff->setGrow(1.0f);
        hwRow->addView(hwOn);
        hwRow->addView(hwOff);
        menuContent_->addView(hwRow);
    }

#ifdef __SWITCH__
    // 6b. Switch Whole-Device Performance Mode (CPU + GPU + EMC, default ON)
    {
        addSectionTitle("整机性能模式（" + SwitchPerf::formatStatusText() + "）", "perf");
        auto* perfRow = new brls::Box(brls::Axis::ROW);
        auto* perfOn = makeOptionBtn("perf:on", "性能提升（默认）", SwitchPerf::isBoostEnabled(), [this]() {
            SwitchPerf::setBoostEnabled(true);
            prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) { p.perfBoostEnabled = true; });
            brls::Application::notify("已开启整机性能提升（" + SwitchPerf::formatStatusText() + "）");
            updateControlMenuStatesInPlace();
        });
        perfOn->setGrow(1.0f);
        auto* perfOff = makeOptionBtn("perf:off", "标准省电", !SwitchPerf::isBoostEnabled(), [this]() {
            SwitchPerf::setBoostEnabled(false);
            prefs::PreferencesStore::instance().update([](prefs::ClientPreferences& p) { p.perfBoostEnabled = false; });
            brls::Application::notify("已恢复默认频率（" + SwitchPerf::formatStatusText() + "）");
            updateControlMenuStatesInPlace();
        });
        perfOff->setGrow(1.0f);
        perfRow->addView(perfOn);
        perfRow->addView(perfOff);
        menuContent_->addView(perfRow);
    }
#endif

    // 7. Aspect Ratio
    addSectionTitle("画面比例");
    auto* aspRow = new brls::Box(brls::Axis::ROW);
    const std::pair<const char*, const char*> aspects[4] = {
        {"默认", "auto"}, {"铺满", "fill"}, {"16:9", "16:9"}, {"21:9", "21:9"}};
    for (size_t i = 0; i < 4; ++i) {
        const auto& asp = aspects[i];
        bool active = (videoView_->getAspectMode() == asp.second);
        std::string key = "aspect:" + std::to_string(i);
        auto* b = makeOptionBtn(key, asp.first, active, [this, mode = std::string(asp.second)]() {
            videoView_->setAspectMode(mode);
            updateControlMenuStatesInPlace();
        });
        b->setGrow(1.0f);
        aspRow->addView(b);
    }
    menuContent_->addView(aspRow);

    // 8. Audio Tracks
    auto audioTracks = videoView_->queryTracks("audio");
    if (audioTracks.size() > 1) {
        addSectionTitle("音轨切换");
        for (const auto& a : audioTracks) {
            if (a.selected) activeAudioTrackId_ = a.id;
        }
        for (const auto& a : audioTracks) {
            drawerAudioTrackIds_.push_back(a.id);
            std::string lbl = "音轨 #" + std::to_string(a.id);
            if (!a.lang.empty()) lbl += " (" + a.lang + ")";
            if (!a.title.empty()) lbl += " · " + a.title;
            int64_t aid = a.id;
            std::string key = "audio:" + std::to_string(aid);
            menuContent_->addView(makeOptionBtn(key, lbl, aid == activeAudioTrackId_, [this, aid]() {
                activeAudioTrackId_ = aid;
                videoView_->selectAudioTrack(aid);
                updateControlMenuStatesInPlace();
            }));
        }
    }

    brls::View* focusTarget = targetFocusable ? targetFocusable : firstFocusable;
    if (focusTarget) {
        if (drawerScroll_) drawerScroll_->setSuppressAnimatedScroll(true);
        brls::Application::giveFocus(focusTarget);
        if (drawerScroll_) {
            drawerScroll_->setSuppressAnimatedScroll(false);
            if (focusKey.empty()) {
                drawerScroll_->setContentOffsetY(0.0f, false);
            } else {
                const float bottomLimit = std::max(0.0f, menuContent_->getHeight() - drawerScroll_->getHeight());
                drawerScroll_->setContentOffsetY(std::clamp(prevScrollY, 0.0f, bottomLimit), false);
                drawerScroll_->scrollToView(focusTarget, false);
            }
        }
    }
}

void ZfPlayerActivity::syncProgressNow(bool forceSync) {
    if (ZhenFlowApi::instance().isShuttingDown()) return;
    if (!videoView_ || plan_.item_id.empty()) return;
    if (!forceSync && autoAdvancing_) return;
    if (forceSync && syncedOnExit_) return;
    if (forceSync) syncedOnExit_ = true;

    int64_t posMs = static_cast<int64_t>(std::max(0.0, videoView_->getPositionSeconds()) * 1000.0);
    int64_t durMs = static_cast<int64_t>(std::max(0.0, videoView_->getDurationSeconds()) * 1000.0);
    if (durMs <= 0 && posMs <= 0) return;

    std::string itemId = plan_.item_id;
    std::string sourceId = plan_.source_id;
    int64_t rev = revision_++;

    brls::async([this, life = lifetime(), itemId, posMs, durMs, sourceId, rev]() {
        auto res = ZhenFlowApi::instance().reportProgress(itemId, posMs, durMs, sourceId, rev);
        brls::sync([this, life, itemId, res]() {
            if (life.expired() || !res.ok) return;
            if (itemId == plan_.item_id && !res.data.next_item_id.empty() &&
                res.data.next_item_id != plan_.item_id) {
                nextItemId_ = res.data.next_item_id;
            }
        });
    });
}

}  // namespace zf
