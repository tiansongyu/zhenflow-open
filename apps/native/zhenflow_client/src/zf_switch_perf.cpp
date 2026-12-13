#include "zf_switch_perf.hpp"

#include <borealis.hpp>
#include <cstdio>

#ifdef __SWITCH__
#include <switch.h>
#endif

namespace zf {

namespace {

bool g_initialized = false;
bool g_supported = false;
bool g_boostEnabled = true;
bool g_boostApplied = false;
bool g_inFocus = true;
uint32_t g_stockCpuHz = 0;
uint32_t g_stockGpuHz = 0;
uint32_t g_stockEmcHz = 0;

#ifdef __SWITCH__
bool g_useLegacyPcv = false;

bool isDockedNow() {
    return appletGetOperationMode() == AppletOperationMode_Console;
}

bool isChargingNow() {
    PsmChargerType type = PsmChargerType_Unconnected;
    if (R_SUCCEEDED(psmGetChargerType(&type))) {
        return type == PsmChargerType_EnoughPower || type == PsmChargerType_LowPower;
    }
    return false;
}

uint32_t readModuleClockHz(PcvModule legacyMod, PcvModuleId modernMod) {
    u32 hz = 0;
    if (g_useLegacyPcv) {
        if (R_SUCCEEDED(pcvGetClockRate(legacyMod, &hz))) {
            return static_cast<uint32_t>(hz);
        }
        return 0;
    }
    ClkrstSession session{};
    if (R_SUCCEEDED(clkrstOpenSession(&session, modernMod, 3))) {
        const Result rc = clkrstGetClockRate(&session, &hz);
        clkrstCloseSession(&session);
        if (R_SUCCEEDED(rc)) {
            return static_cast<uint32_t>(hz);
        }
    }
    return 0;
}

bool writeModuleClockHz(PcvModule legacyMod, PcvModuleId modernMod, uint32_t hz) {
    if (hz == 0) return false;
    if (g_useLegacyPcv) {
        return R_SUCCEEDED(pcvSetClockRate(legacyMod, static_cast<u32>(hz)));
    }
    ClkrstSession session{};
    if (R_FAILED(clkrstOpenSession(&session, modernMod, 3))) {
        return false;
    }
    const Result rc = clkrstSetClockRate(&session, static_cast<u32>(hz));
    clkrstCloseSession(&session);
    return R_SUCCEEDED(rc);
}

void applyClocks(const SwitchClockTarget& target, const char* tag) {
    if (!g_supported) return;
    // Always keep Horizon OS out of ApmCpuBoostMode_FastLoad, because FastLoad
    // forces the Tegra X1 GPU down to 76.8 MHz and starves Deko3D rendering.
    appletSetCpuBoostMode(ApmCpuBoostMode_Normal);

    const bool cpuOk = writeModuleClockHz(PcvModule_CpuBus, PcvModuleId_CpuBus, target.cpuHz);
    const bool gpuOk = writeModuleClockHz(PcvModule_GPU, PcvModuleId_GPU, target.gpuHz);
    const bool emcOk = writeModuleClockHz(PcvModule_EMC, PcvModuleId_EMC, target.emcHz);

    const uint32_t curCpu = readModuleClockHz(PcvModule_CpuBus, PcvModuleId_CpuBus);
    const uint32_t curGpu = readModuleClockHz(PcvModule_GPU, PcvModuleId_GPU);
    const uint32_t curEmc = readModuleClockHz(PcvModule_EMC, PcvModuleId_EMC);
    brls::Logger::info(
        "ZhenFlow: SwitchPerf [{}] ok=({},{},{}) target=({}/{}/{} MHz) actual=({}/{}/{} MHz)",
        tag, cpuOk ? 1 : 0, gpuOk ? 1 : 0, emcOk ? 1 : 0,
        hzToMHz(target.cpuHz), hzToMHz(target.gpuHz), hzToMHz(target.emcHz),
        hzToMHz(curCpu), hzToMHz(curGpu), hzToMHz(curEmc));
}
#endif

}  // namespace

void SwitchPerf::initAndEnableDefault() {
    if (g_initialized) return;
    g_initialized = true;
    g_boostEnabled = true;
    g_inFocus = true;

#ifdef __SWITCH__
    g_useLegacyPcv = hosversionBefore(8, 0, 0);
    // Clear any inherited FastLoad mode immediately so GPU is never locked to 76.8 MHz.
    appletSetCpuBoostMode(ApmCpuBoostMode_Normal);

    g_stockCpuHz = readModuleClockHz(PcvModule_CpuBus, PcvModuleId_CpuBus);
    g_stockGpuHz = readModuleClockHz(PcvModule_GPU, PcvModuleId_GPU);
    g_stockEmcHz = readModuleClockHz(PcvModule_EMC, PcvModuleId_EMC);
    g_supported = (g_stockCpuHz > 0 || g_stockGpuHz > 0 || g_stockEmcHz > 0);

    brls::Logger::info("ZhenFlow: SwitchPerf init supported={} legacyPcv={} stock=({}/{}/{} MHz)",
                       g_supported, g_useLegacyPcv,
                       hzToMHz(g_stockCpuHz), hzToMHz(g_stockGpuHz), hzToMHz(g_stockEmcHz));

    brls::Application::getWindowFocusChangedEvent()->subscribe([](bool focused) {
        g_inFocus = focused;
        if (!g_supported) return;
        if (focused) {
            if (g_boostEnabled) {
                refresh();
            }
        } else {
            restoreStockClocks();
        }
    });

    brls::Application::getWindowSizeChangedEvent()->subscribe([]() {
        if (g_supported && g_boostEnabled && g_inFocus) {
            refresh();
        }
    });

    brls::Application::getExitEvent()->subscribe([]() {
        restoreStockClocks();
    });

    if (g_supported && g_boostEnabled) {
        refresh();
    }
#endif
}

void SwitchPerf::setBoostEnabled(bool enabled) {
    g_boostEnabled = enabled;
#ifdef __SWITCH__
    if (!g_supported) return;
    if (enabled && g_inFocus) {
        refresh();
    } else {
        restoreStockClocks();
    }
#endif
}

bool SwitchPerf::isBoostEnabled() {
    return g_boostEnabled;
}

bool SwitchPerf::isSupported() {
    return g_supported;
}

void SwitchPerf::refresh() {
#ifdef __SWITCH__
    if (!g_supported || !g_boostEnabled || !g_inFocus) return;
    const bool docked = isDockedNow();
    const bool charging = isChargingNow();
    const auto target = computeSwitchBoostTarget(docked, charging);
    applyClocks(target, docked ? "boost-docked" : (charging ? "boost-charging" : "boost-handheld"));
    g_boostApplied = true;
#endif
}

void SwitchPerf::restoreStockClocks() {
#ifdef __SWITCH__
    if (!g_supported || !g_boostApplied) return;
    g_boostApplied = false;
    const auto stock = computeSwitchStockFallback(isDockedNow(), g_stockCpuHz, g_stockGpuHz, g_stockEmcHz);
    applyClocks(stock, "stock");
#endif
}

SwitchClockSnapshot SwitchPerf::snapshot() {
    SwitchClockSnapshot snap{};
    snap.boostEnabled = g_boostEnabled;
    snap.supported = g_supported;
#ifdef __SWITCH__
    if (g_supported) {
        snap.cpuMHz = hzToMHz(readModuleClockHz(PcvModule_CpuBus, PcvModuleId_CpuBus));
        snap.gpuMHz = hzToMHz(readModuleClockHz(PcvModule_GPU, PcvModuleId_GPU));
        snap.emcMHz = hzToMHz(readModuleClockHz(PcvModule_EMC, PcvModuleId_EMC));
    }
#endif
    return snap;
}

std::string SwitchPerf::formatStatusText() {
    const auto snap = snapshot();
    if (!snap.supported) {
        return snap.boostEnabled ? "性能模式已请求" : "标准模式";
    }
    char buf[96];
    std::snprintf(buf, sizeof(buf), "%s · CPU %u / GPU %u / RAM %u MHz",
                  snap.boostEnabled ? "性能提升" : "标准省电",
                  snap.cpuMHz, snap.gpuMHz, snap.emcMHz);
    return std::string(buf);
}

}  // namespace zf
