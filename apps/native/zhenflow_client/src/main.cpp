#include "zf_api.hpp"
#include "zf_app.hpp"
#include "zf_preferences.hpp"
#ifdef __SWITCH__
#include "zf_switch_perf.hpp"
#include "zf_update.hpp"
#endif

#include <borealis.hpp>
#include <borealis/core/assets.hpp>
#include <borealis/core/font.hpp>
#include <curl/curl.h>
#include <cstring>
#include <unistd.h>

#ifdef IOS
#include <SDL2/SDL_main.h>
#endif

namespace {

void configureBundledFontsBeforeWindow() {
    // Always prefer the bundled Source Han Sans CN font (resources/font/switch_font.ttf
    // -> romfs:/font/switch_font.ttf on Switch) so Simplified Chinese renders cleanly
    // on EVERY Switch region AND on Eden/Ryujinx emulators without proprietary NAND fonts!
    brls::FontLoader::USER_FONT_PATH = BRLS_ASSET("font/switch_font.ttf");
    brls::FontLoader::USER_EMOJI_PATH = BRLS_ASSET("font/emoji.ttf");
}

void ensureChineseFallbackFontsAfterWindow() {
    NVGcontext* vg = brls::Application::getNVGContext();
    if (!vg) return;

#ifdef __SWITCH__
    // SwitchFontLoader already loaded USER_FONT_PATH (romfs:/font/switch_font.ttf) into
    // FONT_CHINESE_SIMPLIFIED and attached NintendoExt, MaterialIcons, and emoji as fallbacks.
    // Never add cyclic fallback edges (primary -> regular -> primary).
    int primary = brls::Application::getFont(brls::FONT_CHINESE_SIMPLIFIED);
    brls::Logger::info("Switch primary CJK font id={}", primary);
#elif !defined(_WIN32) && !defined(__APPLE__)
    int regularFont = brls::Application::getFont(brls::FONT_REGULAR);
    if (regularFont == brls::FONT_INVALID) return;

    static const char* kCjkPaths[] = {
        "resources/font/switch_font.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    };

    for (const char* path : kCjkPaths) {
        if (access(path, F_OK) == 0) {
            if (brls::Application::loadFontFromFile(brls::FONT_CHINESE_SIMPLIFIED, path)) {
                int cjkFont = brls::Application::getFont(brls::FONT_CHINESE_SIMPLIFIED);
                if (cjkFont != brls::FONT_INVALID) {
                    nvgAddFallbackFontId(vg, regularFont, cjkFont);
                    brls::Logger::info("Loaded Desktop CJK fallback font: {}", path);
                }
                break;
            }
        }
    }
#endif
}

}  // namespace

int main(int argc, char* argv[]) {
    for (int i = 1; i < argc; i++) {
        if (std::strcmp(argv[i], "-d") == 0) {
            brls::Logger::setLogLevel(brls::LogLevel::LOG_DEBUG);
        } else if (std::strcmp(argv[i], "-v") == 0) {
            brls::Application::enableDebuggingView(true);
        } else if (std::strcmp(argv[i], "-o") == 0) {
            const char* path = (i + 1 < argc) ? argv[++i] : "zhenflow.log";
            if (FILE* f = std::fopen(path, "w+")) {
                std::setvbuf(f, nullptr, _IONBF, 0);
                brls::Logger::setLogOutput(f);
            }
        }
    }
#ifdef __SWITCH__
    if (access("sdmc:/config/zhenflow/enable_log", F_OK) == 0) {
        if (FILE* f = std::fopen("sdmc:/config/zhenflow/zhenflow.log", "w+")) {
            std::setvbuf(f, nullptr, _IONBF, 0);
            brls::Logger::setLogOutput(f);
            brls::Logger::setLogLevel(brls::LogLevel::LOG_DEBUG);
        }
    }
#endif

    // Initialize libcurl/mbedTLS global state ONCE on the main thread before any worker
    // threads (Borealis async, OTA pthread, ImageFetchPool, cpr) are created.
    curl_global_init(CURL_GLOBAL_DEFAULT);

    configureBundledFontsBeforeWindow();

    if (!brls::Application::init()) {
        brls::Logger::error("Unable to init ZhenFlow application");
        return EXIT_FAILURE;
    }

    brls::Application::getPlatform()->exitToHomeMode(true);
    brls::Application::createWindow("ZhenFlow");
    brls::Application::getPlatform()->setThemeVariant(brls::ThemeVariant::DARK);

    zf::applyZhenFlowTheme();
    ensureChineseFallbackFontsAfterWindow();

    brls::Application::getPlatform()->disableScreenDimming(false);

    // Abort all in-flight HTTP/image/OTA worker threads IMMEDIATELY when Application::exit() begins,
    // BEFORE Threading::stop() and Application::clear() tear down views & mpv/Deko3D.
    brls::Application::getExitEvent()->subscribe([]() {
        zf::ZhenFlowApi::instance().beginShutdown();
#ifdef __SWITCH__
        zf::shutdownUpdater();
#endif
        zf::shutdownImageFetchPool();
    });

#ifdef __SWITCH__
    zf::SwitchPerf::initAndEnableDefault();
    if (!zf::prefs::PreferencesStore::instance().get().perfBoostEnabled) {
        zf::SwitchPerf::setBoostEnabled(false);
    }
    zf::initUpdater(argc, argv);
    bool otaRestarted = false;
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--ota-started") == 0) {
            otaRestarted = true;
            break;
        }
    }
    auto startFlow = [otaRestarted]() {
        if (otaRestarted) {
            zf::syncAfterOtaRestart();
            zf::launchStartupActivity();
        } else {
            // Silent background version check: enter the cinema immediately (<1s),
            // and only surface the OLED update prompt if a newer release is found.
            zf::launchStartupActivity();
            zf::setOtaListener([](const zf::OtaSnapshot& snap) {
                if (snap.state == zf::OtaState::UpdateAvailable) {
                    zf::setOtaListener(nullptr);
                    if (!zf::ZhenFlowApi::instance().playbackActive()) {
                        brls::Application::pushActivity(
                            new zf::ZfStartupOtaActivity(nullptr, true),
                            brls::TransitionAnimation::FADE);
                    }
                } else if (snap.state == zf::OtaState::UpToDate || snap.state == zf::OtaState::Error) {
                    zf::setOtaListener(nullptr);
                }
            });
            zf::startSilentOtaCheck();
        }
    };
#else
    auto startFlow = []() {
        zf::launchStartupActivity();
    };
#endif

    if (brls::Application::getPlatform()->isApplicationMode()) {
        startFlow();
    } else {
        brls::Application::pushActivity(new zf::ZfAppletWarningActivity(startFlow));
    }

    while (brls::Application::mainLoop()) {
    }

    // All Borealis threads, activities, mpv/Deko3D, and image/OTA workers have now joined.
    // Release keep-alive CURL sockets and global libcurl state cleanly BEFORE userAppExit() -> socketExit().
    zf::ZhenFlowApi::instance().beginShutdown();
    zf::shutdownImageFetchPool();
#ifdef __SWITCH__
    zf::shutdownUpdater();
    zf::SwitchPerf::restoreStockClocks();
#endif
    zf::ZhenFlowApi::instance().closeIdleConnections();
    zf::ZhenFlowApi::instance().clearImageCache();
    zf::ZhenFlowApi::instance().clearResponseCache();
    curl_global_cleanup();
    return EXIT_SUCCESS;
}

#ifdef __WINRT__
#include <borealis/core/main.hpp>
#endif
