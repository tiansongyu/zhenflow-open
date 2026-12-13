#pragma once

#include <cstdint>
#include <string>

namespace zf {

struct SwitchClockTarget {
    uint32_t cpuHz = 0;
    uint32_t gpuHz = 0;
    uint32_t emcHz = 0;
};

struct SwitchClockSnapshot {
    uint32_t cpuMHz = 0;
    uint32_t gpuMHz = 0;
    uint32_t emcMHz = 0;
    bool boostEnabled = false;
    bool supported = false;
};

// Pure clock-policy helper (unit-tested on host without Switch hardware).
// Never uses ApmCpuBoostMode_FastLoad (which throttles GPU down to 76.8 MHz!).
// Instead uses official Nintendo Tegra X1 validated whole-device clocks:
// - CPU: 1785 MHz (official Switch Boost clock across all models)
// - GPU: 768 MHz when docked or charging (official docked clock);
//        460.8 MHz on handheld battery (safe handheld max, 6x faster than FastLoad's 76.8 MHz)
// - EMC: 1600 MHz (official docked RAM clock for NVDEC + Deko3D bandwidth)
inline SwitchClockTarget computeSwitchBoostTarget(bool docked, bool charging) {
    constexpr uint32_t kCpuBoostHz    = 1785000000U;
    constexpr uint32_t kGpuDockedHz   =  768000000U;
    constexpr uint32_t kGpuHandheldHz =  460800000U;
    constexpr uint32_t kEmcBoostHz    = 1600000000U;
    return {
        kCpuBoostHz,
        (docked || charging) ? kGpuDockedHz : kGpuHandheldHz,
        kEmcBoostHz,
    };
}

inline SwitchClockTarget computeSwitchStockFallback(bool docked,
                                                    uint32_t savedCpuHz,
                                                    uint32_t savedGpuHz,
                                                    uint32_t savedEmcHz) {
    constexpr uint32_t kStockCpuHz         = 1020000000U;
    constexpr uint32_t kStockGpuDockedHz   =  768000000U;
    constexpr uint32_t kStockGpuHandheldHz =  307200000U;
    constexpr uint32_t kStockEmcDockedHz   = 1600000000U;
    constexpr uint32_t kStockEmcHandheldHz = 1331200000U;
    return {
        savedCpuHz > 0 ? savedCpuHz : kStockCpuHz,
        savedGpuHz > 0 ? savedGpuHz : (docked ? kStockGpuDockedHz : kStockGpuHandheldHz),
        savedEmcHz > 0 ? savedEmcHz : (docked ? kStockEmcDockedHz : kStockEmcHandheldHz),
    };
}

inline uint32_t hzToMHz(uint32_t hz) {
    return (hz + 500000U) / 1000000U;
}

class SwitchPerf {
public:
    // Called once at app startup (after createWindow). Captures stock clocks,
    // ensures ApmCpuBoostMode_Normal (no 76.8 MHz GPU throttling), enables whole-device
    // performance boost by default, and hooks focus/exit events for safe restoration.
    static void initAndEnableDefault();

    // Enable or disable whole-device performance boost mode.
    static void setBoostEnabled(bool enabled);
    static bool isBoostEnabled();
    static bool isSupported();

    // Re-apply active clock profile (e.g., after dock/undock, charger change, or focus regain).
    static void refresh();

    // Restore stock clocks immediately (e.g., on focus loss or application exit).
    static void restoreStockClocks();

    // Read current hardware clock frequencies (MHz) for UI diagnostics.
    static SwitchClockSnapshot snapshot();
    static std::string formatStatusText();
};

}  // namespace zf
