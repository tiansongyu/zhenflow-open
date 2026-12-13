#pragma once

#include <algorithm>
#include <string>

namespace zf {

constexpr int kMinPlayerVolume = 0;
constexpr int kDefaultPlayerVolume = 100;
constexpr int kMaxPlayerVolume = 150;
constexpr int kVolumeStep = 5;

struct PlayerVolumeState {
    int volume = kDefaultPlayerVolume;
    bool muted = false;
};

inline int clampPlayerVolume(int volume) {
    return std::clamp(volume, kMinPlayerVolume, kMaxPlayerVolume);
}

inline int effectivePlayerVolume(const PlayerVolumeState& state) {
    return state.muted ? 0 : clampPlayerVolume(state.volume);
}

inline PlayerVolumeState setPlayerVolume(PlayerVolumeState cur, int volume) {
    cur.volume = clampPlayerVolume(volume);
    if (cur.volume > 0) {
        cur.muted = false;
    }
    return cur;
}

inline PlayerVolumeState stepPlayerVolume(PlayerVolumeState cur, int delta) {
    if (delta == 0) {
        cur.volume = clampPlayerVolume(cur.volume);
        return cur;
    }
    if (cur.muted) {
        cur.muted = false;
        if (cur.volume <= 0 && delta > 0) {
            cur.volume = clampPlayerVolume(delta);
            return cur;
        }
    }
    cur.volume = clampPlayerVolume(cur.volume + delta);
    return cur;
}

inline PlayerVolumeState togglePlayerMute(PlayerVolumeState cur) {
    cur.volume = clampPlayerVolume(cur.volume);
    if (cur.muted) {
        cur.muted = false;
        if (cur.volume <= 0) {
            cur.volume = kDefaultPlayerVolume;
        }
    } else if (cur.volume <= 0) {
        cur.muted = false;
        cur.volume = kDefaultPlayerVolume;
    } else {
        cur.muted = true;
    }
    return cur;
}

inline std::string formatPlayerVolumeText(const PlayerVolumeState& state) {
    const int eff = effectivePlayerVolume(state);
    if (state.muted || eff <= 0) {
        return "静音";
    }
    return std::to_string(eff) + "%";
}

}  // namespace zf
