#pragma once
#include <cstdint>

namespace zf {
struct PlaybackBuffer {
    int forwardMiB;
    int backwardMiB;
};

// Allow ample headroom for NVDEC GPU surfaces, libmpv, audio, Deko3D and UI.
// Keeping compressed demuxer cache bounded (<=96 MiB in app mode, <=24 MiB in applet mode)
// gives ~1.5-3 minutes of 1080p read-ahead while preventing Switch heap fragmentation & OOM
// stalls during rapid episode switches on 2-3 GB Quark MP4/MKV files.
constexpr PlaybackBuffer switchPlaybackBuffer(uint64_t freeMiB, bool applicationMode) {
    if (!applicationMode) {
        return freeMiB >= 160 ? PlaybackBuffer{24, 6} : PlaybackBuffer{16, 4};
    }
    if (freeMiB >= 1024) return {96, 16};
    if (freeMiB >= 512) return {64, 12};
    if (freeMiB >= 288) return {48, 8};
    if (freeMiB >= 160) return {24, 6};
    return {16, 4};
}
} // namespace zf
