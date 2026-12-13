#pragma once

#include <algorithm>
#include <cstddef>
#include <string>
#include <vector>

namespace zf {
namespace shortcuts {

// Wraps an index within [0, count - 1] by delta (e.g. -1 or +1).
// Returns 0 when count <= 0.
inline int cycleIndex(int current, int delta, int count) {
    if (count <= 0) return 0;
    int normalized = ((current % count) + count) % count;
    return (((normalized + delta) % count) + count) % count;
}

// Computes the next clamped page index in [0, totalPages - 1].
// If hasMore is true and totalPages == 0 (unknown total), allows advancing monotonically.
inline int stepPage(int currentPage, int delta, int totalPages, bool hasMore = false) {
    if (currentPage < 0) currentPage = 0;
    if (delta < 0) {
        return std::max(0, currentPage + delta);
    }
    if (delta == 0) return currentPage;
    if (totalPages > 0) {
        return std::min(totalPages - 1, currentPage + delta);
    }
    return hasMore ? (currentPage + delta) : currentPage;
}

// Steps across season indices where seasons are [0 .. seasonCount-1] and optional specials is -1.
// Order: 0, 1, ..., seasonCount-1, (optional -1).
inline int cycleSeasonIndex(int currentSeasonIdx, int delta, int seasonCount, bool hasSpecials) {
    std::vector<int> order;
    order.reserve(static_cast<size_t>(std::max(0, seasonCount)) + (hasSpecials ? 1u : 0u));
    for (int i = 0; i < seasonCount; ++i) order.push_back(i);
    if (hasSpecials) order.push_back(-1);
    if (order.empty()) return currentSeasonIdx;

    int pos = 0;
    for (size_t i = 0; i < order.size(); ++i) {
        if (order[i] == currentSeasonIdx) {
            pos = static_cast<int>(i);
            break;
        }
    }
    return order[static_cast<size_t>(cycleIndex(pos, delta, static_cast<int>(order.size())))];
}

// Jumps row/item index by step inside [0, count - 1], clamping cleanly at ends.
inline int jumpListIndex(int currentIdx, int delta, int count) {
    if (count <= 0) return 0;
    if (currentIdx < 0) currentIdx = 0;
    if (currentIdx >= count) currentIdx = count - 1;
    return std::clamp(currentIdx + delta, 0, count - 1);
}

// Erases the last UTF-8 codepoint from a string (for L1 backspace in Search).
inline bool popUtf8Char(std::string& s) {
    if (s.empty()) return false;
    size_t pos = s.size() - 1;
    while (pos > 0 && (static_cast<unsigned char>(s[pos]) & 0xC0u) == 0x80u) {
        --pos;
    }
    s.erase(pos);
    return true;
}

}  // namespace shortcuts
}  // namespace zf
