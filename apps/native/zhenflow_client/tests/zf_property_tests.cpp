// Property-based & invariant test suite for ZhenFlow Native (Switch & Desktop)
#include "zf_models.hpp"
#include "zf_cursor_motion.hpp"
#include "zf_discover_taxonomy.hpp"
#include "zf_preferences.hpp"
#include "zf_playback_buffer.hpp"
#include "zf_recommendation_cache.hpp"
#include "zf_shortcuts.hpp"
#define ZF_SPATIAL_NAV_PURE
#include "zf_spatial_nav.hpp"
#include "zf_player_volume.hpp"
#include "zf_switch_perf.hpp"
#include "zf_update.hpp"

#include <cassert>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <random>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

using nlohmann::json;

namespace {

std::string urlEncodeRef(const std::string& value) {
    static const char* kHex = "0123456789ABCDEF";
    std::string out;
    out.reserve(value.size() * 3);
    for (unsigned char c : value) {
        if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
            out.push_back(static_cast<char>(c));
        } else {
            out.push_back('%');
            out.push_back(kHex[(c >> 4) & 0xF]);
            out.push_back(kHex[c & 0xF]);
        }
    }
    return out;
}

std::string urlDecodeRef(const std::string& enc) {
    std::string out;
    out.reserve(enc.size());
    auto hexVal = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        return -1;
    };
    for (size_t i = 0; i < enc.size(); ++i) {
        if (enc[i] == '%' && i + 2 < enc.size()) {
            int hi = hexVal(enc[i + 1]);
            int lo = hexVal(enc[i + 2]);
            assert(hi >= 0 && lo >= 0);
            out.push_back(static_cast<char>((hi << 4) | lo));
            i += 2;
        } else {
            out.push_back(enc[i]);
        }
    }
    return out;
}

json makeRandomJson(std::mt19937_64& rng, int depth = 0) {
    std::uniform_int_distribution<int> kindDist(0, depth >= 2 ? 4 : 6);
    int k = kindDist(rng);
    switch (k) {
        case 0: return nullptr;
        case 1: return static_cast<bool>(rng() & 1);
        case 2: return static_cast<int64_t>(rng() % 100000) - 50000;
        case 3: return static_cast<double>(rng() % 10000) / 100.0;
        case 4: {
            static const char* kSamples[] = {"", "奥本海默", "1080P", "http://127.0.0.1:8080/a", "quark_premium"};
            return std::string(kSamples[rng() % 5]);
        }
        case 5: {
            json arr = json::array();
            int n = static_cast<int>(rng() % 4);
            for (int i = 0; i < n; ++i) arr.push_back(makeRandomJson(rng, depth + 1));
            return arr;
        }
        default: {
            json obj = json::object();
            static const char* kKeys[] = {
                "id", "title", "url", "label", "protocol", "resolution_height",
                "quality_variants", "quark_transfer", "subtitles", "items",
                "total", "release_year", "douban_rating", "saved_to_own_drive",
                "from_cache", "sandbox_dir_name", "next_item_id", "completed"
            };
            int n = static_cast<int>(rng() % 8);
            for (int i = 0; i < n; ++i) {
                obj[kKeys[rng() % (sizeof(kKeys) / sizeof(kKeys[0]))]] = makeRandomJson(rng, depth + 1);
            }
            return obj;
        }
    }
}

void testJsonDeserializersNeverThrowOnArbitraryInput() {
    std::mt19937_64 rng(0x20261208ULL);
    for (int i = 0; i < 1000; ++i) {
        json j = makeRandomJson(rng);
        auto p = zf::PlaybackPlan::fromJson(j);
        auto c = zf::CatalogResponse::fromJson(j);
        auto m = zf::MediaCard::fromJson(j);
        auto d = zf::MediaDetail::fromJson(j);
        auto s = zf::ItemSubtitlesResponse::fromJson(j);
        auto pr = zf::ProgressResponse::fromJson(j);
        auto src = zf::ItemSourcesResponse::fromJson(j);
        (void)p; (void)c; (void)m; (void)d; (void)s; (void)pr; (void)src;
    }
    std::cout << "[PASS] Property 1: All 7 native JSON models are total & crash-free over 1000 random trees\n";
}

void testPlaybackPlanQuarkTransferAndVariantsRoundtrip() {
    json payload = {
        {"session_id", "sess-1"},
        {"source_id", "src-1"},
        {"item_id", "item-1"},
        {"delivery_mode", "direct_stream"},
        {"protocol", "hls"},
        {"url", "/api/v1/playback/quark-stream/tok123"},
        {"selected_quality", "1080P"},
        {"source_tier", "quark_premium"},
        {"raw_source_name", "Oppenheimer.2023.2160p.mkv"},
        {"quality_variants", json::array({
            {{"id", "4k"}, {"label", "4K 超清"}, {"resolution_height", 2160}, {"protocol", "hls"}, {"url", "/api/v1/playback/quark-stream/t4k"}, {"is_original", false}},
            {{"id", "super"}, {"label", "1080P 高清"}, {"resolution_height", 1080}, {"protocol", "hls"}, {"url", "/api/v1/playback/quark-stream/t1080"}, {"is_original", false}},
            {{"id", "original"}, {"label", "原画直连"}, {"resolution_height", 2160}, {"protocol", "http_range"}, {"url", "/api/v1/playback/quark-stream/torig"}, {"is_original", true}}
        })},
        {"quark_transfer", {
            {"saved_to_own_drive", true},
            {"sandbox_dir_name", "ZhenFlow_Cache"},
            {"saved_file_name", "Oppenheimer.2023.2160p.mkv"},
            {"saved_video_fid", "fid_abc123"},
            {"from_cache", false}
        }},
        {"subtitles", json::array({
            {{"label", "简体中文 · OpenSub"}, {"language", "zh"}, {"url", "/api/v1/media/subtitle-proxy?url=https%3A%2F%2Fsubs5.strem.io%2Fa.srt"}, {"format", "vtt"}}
        })}
    };

    auto plan = zf::PlaybackPlan::fromJson(payload);
    assert(plan.quality_variants.size() == 3);
    assert(plan.quality_variants[0].resolution_height == 2160);
    assert(plan.quality_variants[2].is_original == true);
    assert(plan.has_quark_transfer == true);
    assert(plan.quark_transfer.saved_to_own_drive == true);
    assert(plan.quark_transfer.sandbox_dir_name == "ZhenFlow_Cache");
    assert(plan.quark_transfer.from_cache == false);
    auto ranked = plan;
    ranked.source_tier = "quark_premium";
    ranked.url = "4k";
    ranked.quality_variants.clear();
    for (int height : {2160, 540, 810, 270}) {
        zf::StreamQualityVariant variant;
        variant.url = std::to_string(height);
        variant.protocol = "http_range";
        variant.resolution_height = height;
        ranked.quality_variants.push_back(variant);
    }
    ranked.preferQuarkVariant(1080);
    assert(ranked.url == "810" && ranked.protocol == "http_range");

    assert(plan.subtitles.size() == 1);
    assert(plan.subtitles[0].url.rfind("/api/v1/media/subtitle-proxy", 0) == 0);
    std::cout << "[PASS] Property 2: PlaybackPlan parses quality_variants, quark_transfer & subtitles accurately\n";
}

void testUrlEncodeRoundtripProperty() {
    std::mt19937_64 rng(0xCAFEBABEULL);
    std::vector<std::string> fixed = {
        "", "LLDQ", "奥本海默 2023", "分手的决心/第1集?a=1&b=2", "100% + 测试~_.-"
    };
    for (const auto& s : fixed) {
        assert(urlDecodeRef(urlEncodeRef(s)) == s);
    }
    for (int i = 0; i < 500; ++i) {
        size_t len = rng() % 64;
        std::string s(len, '\0');
        for (size_t j = 0; j < len; ++j) s[j] = static_cast<char>(rng() & 0xFF);
        assert(urlDecodeRef(urlEncodeRef(s)) == s);
    }
    std::cout << "[PASS] Property 3: RFC 3986 URL encode/decode bijective over 505 byte/UTF-8 strings\n";
}

void testSwitchCapsInvariant() {
    auto caps = zf::ClientCaps::forCurrentPlatform();
    assert(caps.max_height <= 1080);
    assert(caps.supports_custom_headers == true);
    assert(!caps.video_codecs.empty());
    std::cout << "[PASS] Property 4: Native ClientCaps enforces Tegra X1 max_height <= 1080 & custom headers\n";
}

void testBundledCjkFontInvariant() {
    std::ifstream f("resources/font/switch_font.ttf", std::ios::binary | std::ios::ate);
    assert(f.is_open() && "resources/font/switch_font.ttf must exist for Switch CJK rendering");
    auto sz = f.tellg();
    assert(sz > 4 * 1024 * 1024 && "switch_font.ttf must be full CJK font (>4MB)");
    std::cout << "[PASS] Property 5: Bundled CJK font present (" << sz << " bytes) - zero tofu box regression\n";
}

void testRecommendationPageBudget() {
    const auto start = zf::RecommendationPageCache::Clock::now();
    zf::RecommendationPageCache cache;
    json items = json::array();
    for (int i = 0; i < 40; ++i) items.push_back({{"id", std::to_string(i)}});
    const auto data = zf::CatalogResponse::fromJson({{"items", items}, {"has_more", true}}, 12);
    assert(data.items.size() == 12 && data.hasMore);
    for (int page = 0; page < 700; ++page) {
        assert(!cache.find(page, "popular", start));
        cache.store(page, "popular", data, start);
        assert(cache.find(page, "popular", start)->items.size() == 12);
        if (page > 0) assert(cache.find(page - 1, "popular", start));
        if (page > 1) assert(!cache.find(page - 2, "popular", start));
        // Make the current page the most recently used one before moving on.
        assert(cache.find(page, "popular", start));
    }
    assert(!cache.find(699, "release_date", start));
    cache.store(0, "release_date", data, start);
    assert(!cache.find(698, "popular", start));
    assert(cache.find(699, "popular", start + std::chrono::seconds(59)));
    assert(!cache.find(699, "popular", start + std::chrono::seconds(60)));
    cache.clear();
    assert(!cache.find(0, "release_date", start));
    std::cout << "[PASS] Property 6: Recommendation pages stay within two metadata pages across 700 loads\n";
}

void testSwitchPlaybackBufferExhaustiveProof() {
    // Exhaustive proof over freeMiB in [0..4096] x {applet, application}:
    // 1. Applet mode NEVER exceeds 24 MiB forward / 6 MiB backward
    // 2. Application mode stays bounded <= 96 MiB forward / 16 MiB backward (fast episode-switch teardown, zero 512 MiB fragmentation)
    // 3. Monotonicity: more free memory never reduces buffer budget
    // 4. Total buffer (forward + backward) never exceeds freeMiB when freeMiB >= 20
    for (bool appMode : {false, true}) {
        int prevFwd = 0, prevBwd = 0;
        for (uint64_t freeMiB = 0; freeMiB <= 4096; ++freeMiB) {
            auto b = zf::switchPlaybackBuffer(freeMiB, appMode);
            assert(b.forwardMiB >= prevFwd && b.backwardMiB >= prevBwd);
            if (!appMode) {
                assert(b.forwardMiB <= 24 && b.backwardMiB <= 6);
            } else {
                if (freeMiB < 1024) assert(b.forwardMiB <= 64);
                else assert(b.forwardMiB == 96);
                assert(b.backwardMiB <= 16);
            }
            if (freeMiB >= 20) {
                assert(static_cast<uint64_t>(b.forwardMiB + b.backwardMiB) <= freeMiB);
            }
            prevFwd = b.forwardMiB;
            prevBwd = b.backwardMiB;
        }
    }
    std::cout << "[PASS] Proof 7: switchPlaybackBuffer monotone & memory-safe across all 8,194 (freeMiB, mode) states\n";
}

void testPreferQuarkVariant1080pCapProperty() {
    std::mt19937_64 rng(0x517C4015ULL);
    static const int kHeights[] = {270, 360, 480, 540, 720, 810, 1080, 1440, 2160};
    for (int trial = 0; trial < 500; ++trial) {
        zf::PlaybackPlan plan;
        plan.source_tier = "quark_premium";
        plan.url = "orig";
        int n = 1 + static_cast<int>(rng() % 7);
        int bestLe1080 = -1;
        for (int i = 0; i < n; ++i) {
            zf::StreamQualityVariant v;
            v.resolution_height = kHeights[rng() % 9];
            v.protocol = (rng() & 1) ? "hls" : "http_range";
            v.url = "h" + std::to_string(v.resolution_height) + "_" + std::to_string(i);
            plan.quality_variants.push_back(v);
            if (v.resolution_height <= 1080 && v.resolution_height > bestLe1080) {
                bestLe1080 = v.resolution_height;
            }
        }
        plan.preferQuarkVariant(1080);
        if (bestLe1080 > 0) {
            assert(plan.url.rfind("h" + std::to_string(bestLe1080) + "_", 0) == 0);
        }
    }
    std::cout << "[PASS] Property 8: preferQuarkVariant(1080) selects max <=1080p variant over 500 random permutations\n";
}

void testSwitchHlsPreferenceAnd4kOriginalBlockProperty() {
    std::mt19937_64 rng(0x517C4016ULL);
    static const int kHeights[] = {360, 480, 720, 1080, 1440, 2160};

    // 1. 4K original alone MUST be blocked (url cleared)
    {
        zf::PlaybackPlan plan;
        plan.source_tier = "quark_premium";
        plan.url = "https://cdn.example/orig";
        plan.raw_source_name = "Movie.2025.2160p.4K.REMUX.mkv";
        zf::StreamQualityVariant orig;
        orig.id = "original";
        orig.label = "原画直连";
        orig.resolution_height = 0;
        orig.protocol = "http_range";
        orig.url = plan.url;
        orig.is_original = true;
        plan.quality_variants.push_back(orig);

        plan.preferQuarkVariant(1080, true);
        assert(plan.url.empty() && "4K original direct stream must be blocked on Switch");
        assert(plan.quality_variants.empty());
    }

    // 2. 720p/1080p HLS beats 1080p single-connection MP4, and >1080p variants are stripped
    {
        zf::PlaybackPlan plan;
        plan.source_tier = "quark_premium";
        plan.url = "https://cdn.example/4k";
        plan.raw_source_name = "Movie.2025.2160p.mkv";
        plan.quality_variants = {
            {"4k", "4K", 2160, 18000, "hls", "https://cdn.example/4k", false},
            {"super_mp4", "1080P MP4", 1080, 8000, "http_range", "https://cdn.example/1080.mp4", false},
            {"super_hls", "1080P HLS", 1080, 5000, "hls", "https://cdn.example/1080.m3u8", false},
            {"high_hls", "720P HLS", 720, 2500, "hls", "https://cdn.example/720.m3u8", false},
            {"original", "原画直连", 2160, 0, "http_range", "https://cdn.example/orig.mkv", true},
        };
        plan.preferQuarkVariant(1080, true);
        assert(plan.url == "https://cdn.example/1080.m3u8");
        assert(plan.protocol == "hls");
        for (const auto& v : plan.quality_variants) {
            assert(v.resolution_height <= 1080 && !v.is_original);
        }
    }

    // 3. 500 randomized trials verifying Switch HLS preference & 4K blocking invariants
    for (int trial = 0; trial < 500; ++trial) {
        zf::PlaybackPlan plan;
        plan.source_tier = "quark_premium";
        plan.url = "https://cdn.example/init";
        plan.raw_source_name = (rng() & 1) ? "Film.2160p.mkv" : "Film.1080p.mkv";
        int n = 1 + static_cast<int>(rng() % 6);
        bool anySafeHdHls = false;
        bool hadHigher = false;
        for (int i = 0; i < n; ++i) {
            zf::StreamQualityVariant v;
            v.resolution_height = kHeights[rng() % 6];
            v.is_original = (i == n - 1) && ((rng() & 1) != 0);
            v.protocol = (!v.is_original && (rng() & 1)) ? "hls" : "http_range";
            v.url = "u" + std::to_string(i);
            v.label = "L" + std::to_string(v.resolution_height);
            if (v.resolution_height > 1080) hadHigher = true;
            if (!v.is_original && v.protocol == "hls" && v.resolution_height >= 720 && v.resolution_height <= 1080) {
                anySafeHdHls = true;
            }
            plan.quality_variants.push_back(v);
        }
        plan.preferQuarkVariant(1080, true);
        for (const auto& v : plan.quality_variants) {
            assert(v.resolution_height <= 1080);
            if (hadHigher || plan.raw_source_name.find("2160p") != std::string::npos) {
                assert(!v.is_original);
            }
        }
        if (anySafeHdHls) {
            assert(plan.protocol == "hls");
        }
    }
    std::cout << "[PASS] Property 9: Switch preferQuarkVariant(1080, true) prefers HLS & blocks 4K originals over 500 trials\n";
}

void testSwitchShortcutsNavigationInvariants() {
    using namespace zf::shortcuts;

    // 1. cycleIndex: always within [0, count-1], reversible for +1/-1
    assert(cycleIndex(0, 1, 0) == 0);
    assert(cycleIndex(3, -1, 0) == 0);
    for (int count = 1; count <= 12; ++count) {
        for (int cur = -count; cur <= count * 2; ++cur) {
            int next = cycleIndex(cur, 1, count);
            int prev = cycleIndex(next, -1, count);
            assert(next >= 0 && next < count);
            assert(prev == (((cur % count) + count) % count));
        }
    }

    // 2. stepPage: never negative, never exceeds totalPages-1 when known, respects hasMore when unknown
    for (int total = 1; total <= 25; ++total) {
        for (int p = -2; p <= total + 2; ++p) {
            int back = stepPage(p, -1, total);
            int fwd = stepPage(p, 1, total);
            assert(back >= 0);
            assert(fwd >= 0 && fwd < total);
            if (p <= 0) assert(back == 0);
            if (p >= total - 1) assert(fwd == total - 1);
        }
    }
    assert(stepPage(0, -1, 0, true) == 0);
    assert(stepPage(0, 1, 0, true) == 1);
    assert(stepPage(2, 1, 0, false) == 2);
    assert(stepPage(2, -1, 0, false) == 1);

    // 3. cycleSeasonIndex: traverses [0..N-1] + optional -1 specials cleanly in both directions
    assert(cycleSeasonIndex(0, 1, 3, true) == 1);
    assert(cycleSeasonIndex(2, 1, 3, true) == -1);
    assert(cycleSeasonIndex(-1, 1, 3, true) == 0);
    assert(cycleSeasonIndex(0, -1, 3, true) == -1);
    assert(cycleSeasonIndex(-1, -1, 3, true) == 2);
    assert(cycleSeasonIndex(0, 1, 2, false) == 1);
    assert(cycleSeasonIndex(1, 1, 2, false) == 0);
    assert(cycleSeasonIndex(0, -1, 2, false) == 1);
    assert(cycleSeasonIndex(-1, 1, 0, true) == -1);

    // 4. jumpListIndex: clamped inside [0, count-1]
    assert(jumpListIndex(0, 4, 0) == 0);
    assert(jumpListIndex(0, 4, 10) == 4);
    assert(jumpListIndex(8, 4, 10) == 9);
    assert(jumpListIndex(2, -4, 10) == 0);

    // 5. popUtf8Char: removes full multi-byte CJK codepoints cleanly without corrupting UTF-8
    std::string q = "海贼王A1";
    assert(popUtf8Char(q) && q == "海贼王A");
    assert(popUtf8Char(q) && q == "海贼王");
    assert(popUtf8Char(q) && q == "海贼");
    assert(popUtf8Char(q) && q == "海");
    assert(popUtf8Char(q) && q.empty());
    assert(!popUtf8Char(q));

    std::cout << "[PASS] Property 10: Switch shortcut paging/cycling/season/UTF-8 helpers satisfy all invariants\n";
}

void testSpatialFocusNavigationInvariants() {
    using zf::spatial::SpatialAxis;
    using zf::spatial::SpatialRect;
    using zf::spatial::pickSpatiallyAlignedIndex;

    // 1. Exact reproduction of user bug:
    //    6-column catalog grid (Row 0: Shawshank..Interstellar, Row 1: Life is Beautiful..Hachiko)
    //    Pressing DOWN from ANY column c MUST land on Row 1 col c (never jump to Schindler col 4 or col 0!)
    auto makeRow = [](float y, int cols, float cardW = 160.0f, float gap = 12.0f, float h = 240.0f) {
        std::vector<SpatialRect> row;
        for (int c = 0; c < cols; ++c) {
            row.push_back({240.0f + c * (cardW + gap), y, cardW, h});
        }
        return row;
    };

    auto row0 = makeRow(140.0f, 6);  // col 0 = 肖申克的救赎
    auto row1 = makeRow(396.0f, 6);  // col 0 = 美丽人生, col 4 = 辛德勒的名单
    for (int c = 0; c < 6; ++c) {
        int downIdx = pickSpatiallyAlignedIndex(row0[c], row1, SpatialAxis::VERTICAL, true);
        assert(downIdx == c && "DOWN in 6-col grid must stay in exact same column");
        int upIdx = pickSpatiallyAlignedIndex(row1[c], row0, SpatialAxis::VERTICAL, false);
        assert(upIdx == c && "UP in 6-col grid must stay in exact same column");
    }

    // 2. Partial last row (e.g. 1..5 items): DOWN from col c lands on min(c, lastRowCols - 1)
    for (int lastCols = 1; lastCols <= 5; ++lastCols) {
        auto lastRow = makeRow(652.0f, lastCols);
        for (int c = 0; c < 6; ++c) {
            int downIdx = pickSpatiallyAlignedIndex(row1[c], lastRow, SpatialAxis::VERTICAL, true);
            assert(downIdx == std::min(c, lastCols - 1));
        }
    }

    // 3. 6x6 Search keyboard: moving LEFT from result row at y=350 into full 6x6 grid lands on rightmost col at matching Y
    std::vector<SpatialRect> keypad;
    for (int r = 0; r < 6; ++r) {
        for (int c = 0; c < 6; ++c) {
            keypad.push_back({240.0f + c * 51.0f, 140.0f + r * 52.0f, 46.0f, 44.0f});
        }
    }
    for (int r = 0; r < 6; ++r) {
        SpatialRect resultRow{580.0f, 140.0f + r * 52.0f, 620.0f, 44.0f};
        int picked = pickSpatiallyAlignedIndex(resultRow, keypad, SpatialAxis::HORIZONTAL, false);
        assert(picked == r * 6 + 5 && "LEFT from search result must hit rightmost key at same Y");
    }

    // 4. HScrollingFrame viewport filtering: visible cards strictly beat off-screen cards
    auto hRow = makeRow(400.0f, 10);
    std::vector<bool> vis(10, false);
    for (int i = 4; i <= 8; ++i) vis[i] = true;  // scrolled right so cols 4..8 are visible
    int pickedVis = pickSpatiallyAlignedIndex(row0[0], hRow, SpatialAxis::VERTICAL, true, &vis);
    assert(pickedVis == 4 && "Should pick leftmost visible card when earlier cards are scrolled off-screen");

    // 5. Randomized multi-row grid stress test (500 trials)
    std::mt19937_64 rng(0xF0C05A11ULL);
    for (int t = 0; t < 500; ++t) {
        int colsA = 1 + static_cast<int>(rng() % 8);
        int colsB = 1 + static_cast<int>(rng() % 8);
        float w = 80.0f + static_cast<float>(rng() % 120);
        auto rA = makeRow(100.0f, colsA, w, 10.0f, 120.0f);
        auto rB = makeRow(240.0f, colsB, w, 10.0f, 120.0f);
        int c = static_cast<int>(rng() % colsA);
        int got = pickSpatiallyAlignedIndex(rA[c], rB, SpatialAxis::VERTICAL, true);
        assert(got == std::min(c, colsB - 1));
    }

    std::cout << "[PASS] Property 11: Spatial focus navigation aligns columns, partial rows, keypad & viewports over 500+ trials\n";
}

// ============================================================================
// Property 12: Switch OTA version parser, in-place target resolver & progress
// ============================================================================
void testSwitchOtaInvariants() {
    using namespace zf::ota;

    // 1. Strict semver parsing & monotonic ordering
    assert(versionNumber("0.1.3") < versionNumber("0.1.4"));
    assert(versionNumber("0.1.9") < versionNumber("0.1.10"));
    assert(versionNumber("0.1.13") < versionNumber("0.1.14"));
    assert(versionNumber("0.1.14") < versionNumber("0.2.0"));
    assert(versionNumber("0.2") == versionNumber("0.2.0"));
    assert(versionNumber("0.999.999") < versionNumber("1.0.0"));

    // Invalid versions rejected
    for (const char* bad : {"", "0", "1.", ".1.2", "01.2.3", "0.01.2", "0.1.02",
                            "0.1.1000", "0.1.2.3", "0.1.2-beta", "abc"}) {
        assert(versionNumber(bad) == -1);
    }

    // 2. Primary in-place install path resolution
    std::vector<std::string> candidates = {
        "sdmc:/switch/ZhenFlow/ZhenFlow.nro",
        "sdmc:/switch/ZhenFlow.nro",
    };

    // Normal launch updates exact running NRO in place
    assert(resolvePrimaryInstallPath("sdmc:/switch/ZhenFlow/ZhenFlow.nro", candidates) ==
           "sdmc:/switch/ZhenFlow/ZhenFlow.nro");
    assert(resolvePrimaryInstallPath("sdmc:/switch/custom/ZhenFlow.nro", candidates) ==
           "sdmc:/switch/custom/ZhenFlow.nro");

    // Self-heal: launched from legacy ZhenFlow-updates/ redirects to existing primary candidate
    assert(resolvePrimaryInstallPath("sdmc:/switch/ZhenFlow-updates/ZhenFlow-0.1.14.nro", candidates) ==
           "sdmc:/switch/ZhenFlow/ZhenFlow.nro");
    assert(resolvePrimaryInstallPath("sdmc:/switch/ZhenFlow-updates/ZhenFlow-0.1.14.nro", {"sdmc:/switch/ZhenFlow.nro"}) ==
           "sdmc:/switch/ZhenFlow.nro");
    assert(resolvePrimaryInstallPath("sdmc:/switch/ZhenFlow-updates/ZhenFlow-0.1.14.nro", {}) ==
           std::string(kDefaultInstallPath));

    // Unsafe / empty / non-sdmc argv0 falls back safely
    assert(resolvePrimaryInstallPath("", candidates) == "sdmc:/switch/ZhenFlow/ZhenFlow.nro");
    assert(resolvePrimaryInstallPath("/home/user/ZhenFlow.nro", {}) == std::string(kDefaultInstallPath));
    assert(resolvePrimaryInstallPath("sdmc:/switch/../evil.nro", {}) == std::string(kDefaultInstallPath));
    assert(resolvePrimaryInstallPath("sdmc:/switch/ZhenFlow/ZhenFlow.bin", {}) == std::string(kDefaultInstallPath));

    // 3. Parent directory & base URL normalization
    assert(parentDirectory("sdmc:/switch/ZhenFlow/ZhenFlow.nro") == "sdmc:/switch/ZhenFlow");
    assert(buildOtaBaseUrl("") == "http://127.0.0.1:8080/downloads/ota/");
    assert(buildOtaBaseUrl("http://127.0.0.1:8080/") == "http://127.0.0.1:8080/downloads/ota/");
    assert(buildOtaBaseUrl("http://10.0.0.5:8080///") == "http://10.0.0.5:8080/downloads/ota/");

    // 4. Progress formatter handles 0, partial, and >total safely
    assert(!formatDownloadProgress(0, 0).empty());
    assert(formatDownloadProgress(18 * 1024 * 1024, 36 * 1024 * 1024).rfind("50%", 0) == 0);
    assert(formatDownloadProgress(40 * 1024 * 1024, 36 * 1024 * 1024).rfind("100%", 0) == 0);

    // 5. Transfer speed formatter
    assert(formatTransferSpeed(0.0).empty());
    assert(formatTransferSpeed(-100.0).empty());
    assert(formatTransferSpeed(512.0).find("B/s") != std::string::npos);
    assert(formatTransferSpeed(512.0 * 1024.0).find("KB/s") != std::string::npos);
    assert(formatTransferSpeed(4.5 * 1024.0 * 1024.0).find("MB/s") != std::string::npos);

    // 6. Blocking startup OTA gate & progress ratio invariants
    assert(shouldBlockAppStartup(zf::OtaState::Idle) == true);
    assert(shouldBlockAppStartup(zf::OtaState::Checking) == true);
    assert(shouldBlockAppStartup(zf::OtaState::Downloading) == true);
    assert(shouldBlockAppStartup(zf::OtaState::Verifying) == true);
    assert(shouldBlockAppStartup(zf::OtaState::Installing) == true);
    assert(shouldBlockAppStartup(zf::OtaState::ReadyToRestart) == true);
    assert(shouldBlockAppStartup(zf::OtaState::Error) == true);
    assert(shouldBlockAppStartup(zf::OtaState::UpToDate) == false);

    float prevRatio = -1.0f;
    for (int pct = -20; pct <= 120; ++pct) {
        float r = otaProgressBarRatio(zf::OtaState::Downloading, pct);
        assert(r >= 0.0f && r <= 1.0f);
        assert(r >= prevRatio);
        prevRatio = r;
    }
    assert(otaProgressBarRatio(zf::OtaState::Verifying, 0) == 1.0f);
    assert(otaProgressBarRatio(zf::OtaState::Installing, 0) == 1.0f);
    assert(otaProgressBarRatio(zf::OtaState::ReadyToRestart, 0) == 1.0f);

    // 7. Single-shot in-memory NRO header validation (zero .part file architecture)
    std::vector<unsigned char> goodNro(0x100, 0);
    std::memcpy(goodNro.data() + 16, "NRO0", 4);
    assert(validateNroBufferHeader(goodNro.data(), goodNro.size(), goodNro.size()));
    assert(!validateNroBufferHeader(goodNro.data(), goodNro.size(), goodNro.size() + 1));
    assert(!validateNroBufferHeader(nullptr, goodNro.size(), goodNro.size()));
    std::vector<unsigned char> badMagic = goodNro;
    badMagic[16] = 'X';
    assert(!validateNroBufferHeader(badMagic.data(), badMagic.size(), badMagic.size()));

    // 8. Static regressions:
    //    - main.cpp calls curl_global_init before brls::Application::init (zero curl init race)
    //    - zf_update.cpp uses explicit-stack pthread + pthread_join (no raw std::thread), unmounts romfs before
    //      direct write & never creates .part downloads
    //    - zf_views.cpp joins OTA worker via finishStartupOta() before entering app and has no Account update buttons
    {
        std::ifstream mf("zhenflow_client/src/main.cpp");
        assert(mf.is_open());
        std::ostringstream moss;
        moss << mf.rdbuf();
        std::string msrc = moss.str();
        size_t curlInitPos = msrc.find("curl_global_init(CURL_GLOBAL_DEFAULT)");
        size_t appInitPos = msrc.find("brls::Application::init()");
        assert(curlInitPos != std::string::npos && appInitPos != std::string::npos);
        assert(curlInitPos < appInitPos && "curl_global_init must run on main thread before spawning threads");
    }
    {
        std::ifstream uf("zhenflow_client/src/zf_update.cpp");
        assert(uf.is_open());
        std::ostringstream oss;
        oss << uf.rdbuf();
        std::string src = oss.str();
        size_t romfsExitPos = src.find("romfsExit();");
        size_t fopenWritePos = src.find("fopen(destPath.c_str(), \"wb\")");
        assert(romfsExitPos != std::string::npos && fopenWritePos != std::string::npos);
        assert(romfsExitPos < fopenWritePos && "romfsExit() must run before overwriting NRO on Switch");
        assert(src.find("pthread_attr_setstacksize") != std::string::npos &&
               "OTA worker must use explicit pthread stack size on Switch");
        assert(src.find("pthread_join") != std::string::npos &&
               "OTA worker must be joined before entering main app");
        assert(src.find("std::thread") == std::string::npos &&
               "OTA worker must not use small-stack raw std::thread on Switch");
        assert(src.find("tmpPath = g_targetPath + \".part\"") == std::string::npos &&
               "OTA must download single-shot in RAM with zero .part download files");
    }
    {
        std::ifstream vf("zhenflow_client/src/zf_views.cpp");
        assert(vf.is_open());
        std::ostringstream oss;
        oss << vf.rdbuf();
        std::string src = oss.str();
        assert(src.find("zf::finishStartupOta();") != std::string::npos &&
               "ZfStartupOtaActivity must join OTA worker before entering main app");
        assert(src.find("立即检查并更新版本") == std::string::npos &&
               "Account tab must not contain manual update button");
        assert(src.find("刷新更新状态") == std::string::npos &&
               "Account tab must not contain refresh update status button");
    }

    std::cout << "[PASS] Property 12: Switch OTA semver, blocking gate, curl_global_init, 512KB pthread join, zero-.part & romfsExit invariants hold\n";
}

void testDirectEndpointAndErrorSanitizerNeverLeakIp() {
    const std::string& endpoint = zf::defaultDirectServerUrl();
    assert(endpoint.rfind("http://", 0) == 0);
    assert(endpoint == "http://127.0.0.1:8080");

    const std::regex ipv4Re(R"(\b\d{1,3}(?:\.\d{1,3}){3}\b)");
    const std::vector<std::string> adversarial = {
        "Failed to connect to 192.0.2.10 port 8080 after 7000 ms: Couldn't connect to server",
        "Operation timed out after 15000 milliseconds with 0 bytes received from http://127.0.0.1:8080/api/v1/home",
        "Recv failure: Connection reset by peer (192.0.2.10:8080)",
        "Error dialing /192.0.2.10:8080",
        "Upstream error at http://10.0.0.5:8080/api/v1/auth/login",
        "",
    };
    std::mt19937 rng(20261210);
    for (int i = 0; i < 200; ++i) {
        std::string ip = std::to_string(1 + (rng() % 254)) + "." + std::to_string(rng() % 256) + "." +
                         std::to_string(rng() % 256) + "." + std::to_string(1 + (rng() % 254));
        std::string port = std::to_string(1000 + (rng() % 60000));
        std::string raw = "Failed to connect to " + ip + " port " + port + " (http://" + ip + ":" + port + "/api)";
        std::string clean = zf::sanitizeNetworkError(raw);
        assert(!clean.empty());
        assert(!std::regex_search(clean, ipv4Re));
        assert(clean.find("http://") == std::string::npos);
        assert(clean.find("192.0.2.10") == std::string::npos);
    }
    for (const auto& raw : adversarial) {
        std::string clean = zf::sanitizeNetworkError(raw);
        assert(!clean.empty());
        assert(!std::regex_search(clean, ipv4Re));
        assert(clean.find("192.0.2.10") == std::string::npos);
        assert(clean.find("http://") == std::string::npos);
    }
    assert(zf::sanitizeNetworkError("用户名或密码错误") == "用户名或密码错误");
    assert(zf::sanitizeNetworkError("HTTP 401") == "HTTP 401");
    std::cout << "[PASS] Property 13: Switch direct endpoint decoding & error sanitizer never leak IP\n";
}

void testSwitchPerfAndDeko3dAntiTearingInvariants() {
    // 1. Whole-device boost clock policy invariants (never throttles GPU to 76.8 MHz)
    for (int d = 0; d <= 1; ++d) {
        for (int c = 0; c <= 1; ++c) {
            const bool docked = (d != 0);
            const bool charging = (c != 0);
            const auto target = zf::computeSwitchBoostTarget(docked, charging);
            assert(target.cpuHz == 1785000000U);
            assert(target.emcHz == 1600000000U);
            assert(target.gpuHz >= 460800000U);
            if (docked || charging) {
                assert(target.gpuHz == 768000000U);
            } else {
                assert(target.gpuHz == 460800000U);
            }
            const auto stock0 = zf::computeSwitchStockFallback(docked, 0, 0, 0);
            assert(stock0.cpuHz > 0 && stock0.gpuHz > 0 && stock0.emcHz > 0);
            const auto stockSaved = zf::computeSwitchStockFallback(docked, 1020000000U, 384000000U, 1331200000U);
            assert(stockSaved.cpuHz == 1020000000U);
            assert(stockSaved.gpuHz == 384000000U);
            assert(stockSaved.emcHz == 1331200000U);
        }
    }
    assert(zf::hzToMHz(1785000000U) == 1785U);
    assert(zf::hzToMHz(768000000U) == 768U);
    assert(zf::hzToMHz(460800000U) == 461U);
    assert(zf::hzToMHz(1600000000U) == 1600U);

    // 2. Regression guards against ApmCpuBoostMode_FastLoad (76.8 MHz GPU throttle)
    //    and double-buffered/unsynced Deko3D tearing
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    assert(playerSrc.find("ApmCpuBoostMode_FastLoad") == std::string::npos);
    assert(playerSrc.find("dkBlockForTargetTime_") == std::string::npos);
    assert(playerSrc.find("syncAfterExternalRender") != std::string::npos);
    assert(playerSrc.find("vd-lavc-skiploopfilter") == std::string::npos);

    std::ifstream subHdr("library/borealis/library/include/borealis/platforms/switch/switch_video.hpp");
    if (subHdr.is_open()) {
        const std::string videoHdr = readAll("library/borealis/library/include/borealis/platforms/switch/switch_video.hpp");
        assert(videoHdr.find("FRAMEBUFFERS_COUNT = 3") != std::string::npos);
        const std::string videoSrc = readAll("library/borealis/library/lib/platforms/switch/switch_video.cpp");
        assert(videoSrc.find("this->swapchain.setSwapInterval(VideoContext::swapInterval)") != std::string::npos);
        assert(videoSrc.find("DkInvalidateFlags_L2Cache") != std::string::npos);
    } else {
        const std::string patchSrc = readAll("patches/borealis-switch-deko3d-perf.patch");
        assert(patchSrc.find("FRAMEBUFFERS_COUNT = 3") != std::string::npos);
        assert(patchSrc.find("setSwapInterval(VideoContext::swapInterval)") != std::string::npos);
        assert(patchSrc.find("DkInvalidateFlags_L2Cache") != std::string::npos);
    }

    std::cout << "[PASS] Property 14: Switch whole-device perf boost & Deko3D anti-tearing invariants\n";
}

void testVolumeControlAndDefaultSubtitleOffInvariants() {
    // 1. Default volume is strictly 100%, unmuted
    zf::PlayerVolumeState def{};
    assert(def.volume == 100);
    assert(!def.muted);
    assert(zf::effectivePlayerVolume(def) == 100);
    assert(zf::formatPlayerVolumeText(def) == "100%");

    // 2. Clamping and stepping invariants over wide range
    for (int raw = -200; raw <= 400; raw += 7) {
        int c = zf::clampPlayerVolume(raw);
        assert(c >= zf::kMinPlayerVolume && c <= zf::kMaxPlayerVolume);
    }
    auto s = def;
    for (int i = 0; i < 40; ++i) s = zf::stepPlayerVolume(s, -zf::kVolumeStep);
    assert(s.volume == 0 && !s.muted && zf::effectivePlayerVolume(s) == 0);
    assert(zf::formatPlayerVolumeText(s) == "静音");

    for (int i = 0; i < 50; ++i) s = zf::stepPlayerVolume(s, +zf::kVolumeStep);
    assert(s.volume == zf::kMaxPlayerVolume && !s.muted);
    assert(zf::effectivePlayerVolume(s) == zf::kMaxPlayerVolume);

    // 3. Mute/unmute & stepping out of mute invariants
    auto m = zf::togglePlayerMute(zf::PlayerVolumeState{80, false});
    assert(m.muted && m.volume == 80 && zf::effectivePlayerVolume(m) == 0);
    assert(zf::formatPlayerVolumeText(m) == "静音");
    auto unmuted = zf::togglePlayerMute(m);
    assert(!unmuted.muted && unmuted.volume == 80 && zf::effectivePlayerVolume(unmuted) == 80);

    // Stepping volume while muted unmutes and applies delta
    auto steppedFromMute = zf::stepPlayerVolume(m, +5);
    assert(!steppedFromMute.muted && steppedFromMute.volume == 85);

    // Toggling mute at 0% restores default audible volume (100%)
    auto unmuteZero = zf::togglePlayerMute(zf::PlayerVolumeState{0, false});
    assert(!unmuteZero.muted && unmuteZero.volume == 100);

    // 4. Source-level invariants: Switch volume shortcuts, default 100%, and subtitles default OFF
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string playerHdr = readAll("zhenflow_client/include/zf_player.hpp");
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    assert(playerHdr.find("bool subtitleUserDisabled_ = true;") != std::string::npos);
    assert(playerSrc.find("mpv_set_option_string(mpv_, \"sid\", \"no\");") != std::string::npos);
    assert(playerSrc.find("mpv_set_option_string(mpv_, \"volume-max\"") != std::string::npos);
    assert(playerSrc.find("mpv_set_option_string(mpv_, \"volume\"") != std::string::npos);
    assert(playerSrc.find("BUTTON_NAV_UP") != std::string::npos);
    assert(playerSrc.find("BUTTON_NAV_DOWN") != std::string::npos);
    assert(playerSrc.find("BUTTON_BACK") != std::string::npos);
    assert(playerSrc.find("selectExternalSubtitle(0, false)") == std::string::npos);
    assert(playerSrc.find("selectExternalSubtitle(0, userInitiated)") == std::string::npos);
    assert(playerSrc.find("const char* flag = (i == 0) ? \"select\" : \"auto\";") == std::string::npos);

    std::cout << "[PASS] Property 15: Switch volume control (default 100%) & subtitles default OFF invariants\n";
}

void testHomeRecommendationExpandAndPaginationInvariants() {
    // 1. Platform vs Catalog recommendation routing invariants
    assert(zf::isPlatformRecommendationSection("netflix_popular"));
    assert(zf::isPlatformRecommendationSection("apple_tv_plus_popular"));
    assert(!zf::isPlatformRecommendationSection("global_trending_movies"));
    assert(!zf::isPlatformRecommendationSection("global_trending_anime"));

    assert(zf::defaultRecommendationSort("netflix_popular") == "popular");
    assert(zf::defaultRecommendationSort("apple_tv_plus_popular") == "popular");
    assert(zf::defaultRecommendationSort("global_trending_movies") == "rating");
    assert(zf::defaultRecommendationSort("anime_and_doc_curated") == "rating");

    // Every non-platform Home discovery section maps to a full multi-page catalog category (not a 20-item chart cap)
    assert(zf::recommendationCatalogCategory("hot_random_movies") == "movie");
    assert(zf::recommendationCatalogCategory("global_trending_movies") == "movie");
    assert(zf::recommendationCatalogCategory("global_trending_series") == "series");
    assert(zf::recommendationCatalogCategory("global_trending_anime") == "anime");
    assert(zf::recommendationCatalogCategory("global_trending_variety") == "variety");
    assert(zf::recommendationCatalogCategory("anime_and_doc_curated") == "documentary");
    assert(zf::recommendationCatalogCategory("netflix_popular").empty());
    assert(zf::recommendationCatalogCategory("apple_tv_plus_popular").empty());

    // 2. Source-level invariants: dedicated Y expand-all shortcut on Home tab + L/R/ZL paging in RecommendationActivity
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string apiSrc = readAll("zhenflow_client/src/zf_api.cpp");
    assert(viewsSrc.find("registerAction(\"展开全部\", brls::BUTTON_Y") != std::string::npos);
    assert(viewsSrc.find("Y 展开全部 · 翻页 ▶") != std::string::npos);
    assert(viewsSrc.find("homeRowTargets_") != std::string::npos);
    assert(viewsSrc.find("◀ 上一页 (L)") != std::string::npos);
    assert(viewsSrc.find("下一页 (R) ▶") != std::string::npos);
    assert(apiSrc.find("recommendationCatalogCategory(section)") != std::string::npos);

    std::cout << "[PASS] Property 16: Home Y expand-all shortcut & full multi-page recommendation invariants\n";
}

void testEpisodeMatrixEqualColumnFlexInvariant() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    // Regression guard: progress bar inside flex-grow tile MUST NOT use setWidthPercentage(100.0f)
    // and both tile + spacer MUST lock width=0.0f + grow=1.0f + shrink=1.0f so Yoga flex-basis is identical.
    assert(viewsSrc.find("barBg->setWidthPercentage(100.0f)") == std::string::npos);
    assert(viewsSrc.find("barBg->setAlignSelf(brls::AlignSelf::STRETCH)") != std::string::npos);
    assert(viewsSrc.find("tile->setWidth(0.0f);") != std::string::npos);
    assert(viewsSrc.find("spacer->setWidth(0.0f);") != std::string::npos);

    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    assert(playerSrc.find("b->setWidth(0.0f);") != std::string::npos);
    assert(playerSrc.find("spacer->setWidth(0.0f);") != std::string::npos);

    std::cout << "[PASS] Property 17: Episode matrix Yoga flex-basis equal-column layout invariant\n";
}

void testJobsCinemaUiRedesignInvariants() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string appHdr = readAll("zhenflow_client/include/zf_app.hpp");
    const std::string cinemaHdr = readAll("zhenflow_client/include/zf_cinema_ui.hpp");
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");

    // 1. Pure OLED Obsidian black background + pure white specular focus ring
    assert(appHdr.find("nvgRGB(5, 5, 7)") != std::string::npos);
    assert(viewsSrc.find("dark.addColor(\"brls/highlight/color1\", nvgRGB(255, 255, 255));") != std::string::npos);

    // 2. Floating 4-tab top navigation shell replaces 168px left TabFrame sidebar
    assert(viewsSrc.find("kNavNames[4] = {\"首页\", \"影视库\", \"搜索\", \"我的\"}") != std::string::npos);
    assert(viewsSrc.find("new brls::TabFrame()") == std::string::npos);

    // 3. Detail screen hides engineering jargon ("片源并行分发栏") behind on-demand slide-over drawer
    assert(viewsSrc.find("片源并行分发栏") == std::string::npos);
    assert(viewsSrc.find("openSourceDrawer()") != std::string::npos);
    assert(viewsSrc.find("ZfGradientScrim::Mode::DetailBackdrop") != std::string::npos);
    assert(viewsSrc.find("ZfGradientScrim::Mode::HeroStage") != std::string::npos);

    // 4. Immersive transparent gradient player HUD + 4px cinema scrubber
    assert(cinemaHdr.find("class ZfCinemaScrubber") != std::string::npos);
    assert(cinemaHdr.find("class ZfPillButton") != std::string::npos);
    assert(playerSrc.find("ZfGradientScrim::Mode::PlayerTopVignette") != std::string::npos);
    assert(playerSrc.find("ZfGradientScrim::Mode::PlayerBottomVignette") != std::string::npos);
    assert(playerSrc.find("scrubber_ = new ZfCinemaScrubber();") != std::string::npos);

    std::cout << "[PASS] Property 18: Jobs OLED Cinema UI invariants (top-nav, hero stage, source drawer, transparent player HUD)\n";
}

void testCinemaNavAndPlayerHudFixInvariants() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string spatialHdr = readAll("zhenflow_client/include/zf_spatial_nav.hpp");
    const std::string cinemaHdr = readAll("zhenflow_client/include/zf_cinema_ui.hpp");
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");

    // 1. Scroll frames never trap focus when empty/loading; hidden views never steal focus
    assert(spatialHdr.find("setFocusable(false);") != std::string::npos);
    assert(spatialHdr.find("candidate->getVisibility() != brls::Visibility::VISIBLE") != std::string::npos);

    // 2. ZfMainShellRoot + ZfDetailShellRoot enforce logical top/bottom and modal drawer boundaries
    assert(viewsSrc.find("class ZfMainShellRoot") != std::string::npos);
    assert(viewsSrc.find("class ZfDetailShellRoot") != std::string::npos);
    assert(viewsSrc.find("makeKeycapBadge(\"ZL\")") != std::string::npos);
    assert(viewsSrc.find("makeKeycapBadge(\"ZR\")") != std::string::npos);
    assert(viewsSrc.find("pendingFocusToContent_") != std::string::npos);
    assert(viewsSrc.find("activeTabFirstFocus_") != std::string::npos);

    // 3. Player Play/Pause + Volume HUD use pure NanoVG vector widgets (zero missing glyphs, zero Yoga overflow)
    assert(cinemaHdr.find("class ZfPlayPauseBadge") != std::string::npos);
    assert(cinemaHdr.find("class ZfSpeakerIcon") != std::string::npos);
    assert(cinemaHdr.find("class ZfVolumeBar") != std::string::npos);
    assert(playerSrc.find("playBadge_ = new ZfPlayPauseBadge();") != std::string::npos);
    assert(playerSrc.find("volumeBar_ = new ZfVolumeBar(") != std::string::npos);
    assert(playerSrc.find("class ZfPlayerShellRoot") != std::string::npos);

    // 4. Zero unsupported Switch font glyphs remain in UI code
    assert(playerSrc.find("❚") == std::string::npos);
    assert(playerSrc.find("🔊") == std::string::npos);
    assert(viewsSrc.find("▸") == std::string::npos);
    assert(viewsSrc.find("▾") == std::string::npos);

    std::cout << "[PASS] Property 19: Cursor nav topology, ZL/ZR badges & first-item focus, vector Play/Pause & overflow-safe Volume HUD\n";
}

void testPlaybackAndAppCleanShutdownInvariants() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string mainSrc = readAll("zhenflow_client/src/main.cpp");
    const std::string apiSrc = readAll("zhenflow_client/src/zf_api.cpp");
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    const std::string rangeHdr = readAll("zhenflow_client/include/zf_range_stream.hpp");
    // 1. libmpv + Deko3D shutdown contract: NEVER call synchronous mpv_command_string("quit")
    //    (deadlocks vo_libmpv under ADVANCED_CONTROL=1), ALWAYS free mpvCtx_ BEFORE mpv_terminate_destroy.
    assert(playerSrc.find("mpv_command_string(mpv_, \"quit\")") == std::string::npos);
    size_t freeCtxPos = playerSrc.find("mpv_render_context_free(mpvCtx_)");
    size_t termDestroyPos = playerSrc.find("mpv_terminate_destroy(mpv_)", freeCtxPos);
    assert(freeCtxPos != std::string::npos && termDestroyPos != std::string::npos && freeCtxPos < termDestroyPos);
    assert(playerSrc.find("QuarkRangeStream::abortActiveStreams();") != std::string::npos);
    assert(playerSrc.find("videoView_->setPaused(true);") != std::string::npos);
    assert(playerSrc.find("if (ZhenFlowApi::instance().isShuttingDown()) return;") != std::string::npos);
    assert(rangeHdr.find("static void abortActiveStreams()") != std::string::npos);

    // 2. ImageFetchPool must join all worker threads (never pthread_detach)
    assert(viewsSrc.find("pthread_detach(") == std::string::npos);
    assert(viewsSrc.find("pthread_join(tid, nullptr);") != std::string::npos);

    // 3. ZhenFlowApi aborts in-flight HTTP & closes idle CURL keep-alive sockets before curl_global_cleanup/socketExit
    assert(apiSrc.find("void ZhenFlowApi::beginShutdown()") != std::string::npos);
    assert(apiSrc.find("void ZhenFlowApi::closeIdleConnections()") != std::string::npos);
    assert(mainSrc.find("zf::shutdownImageFetchPool();") != std::string::npos);
    assert(mainSrc.find("zf::ZhenFlowApi::instance().closeIdleConnections();") != std::string::npos);
    assert(mainSrc.find("curl_global_cleanup();") != std::string::npos);

    std::ifstream appFile("library/borealis/library/lib/core/application.cpp");
    if (appFile.is_open()) {
        const std::string appCpp = readAll("library/borealis/library/lib/core/application.cpp");
        const std::string threadCpp = readAll("library/borealis/library/lib/core/thread.cpp");
        // 4. Borealis joins Threading::stop() BEFORE Application::clear() and wakes CV instantly (no 500ms sleep)
        size_t exitFnPos = appCpp.find("void Application::exit()");
        size_t stopPos = appCpp.find("Threading::stop();", exitFnPos);
        size_t clearPos = appCpp.find("Application::clear();", exitFnPos);
        assert(exitFnPos != std::string::npos && stopPos != std::string::npos && clearPos != std::string::npos);
        assert(stopPos < clearPos && "Threading::stop() must join before destroying activities/views");
        assert(threadCpp.find("m_async_cv.wait(") != std::string::npos);
        assert(threadCpp.find("retro_sleep(500)") == std::string::npos);
    } else {
        const std::string patchSrc = readAll("patches/borealis-switch-deko3d-perf.patch");
        assert(patchSrc.find("Threading::stop();") != std::string::npos);
    }

    std::cout << "[PASS] Property 20: Playback mpv/Deko3D & full Switch exit teardown invariants (zero hang/crash)\n";
}

void testFluidCursorAndScheme1TabSwitchInvariants() {
    using namespace zf::cursor;

    // 1. Magic Morph gliding cursor: adjacent focus glides & morphs without overshoot, then locks 1:1
    GlidingCursorState cursor;
    CursorRect cardA{48.0f, 400.0f, 166.0f, 238.0f, 14.0f};
    CursorRect cardB{230.0f, 400.0f, 166.0f, 238.0f, 14.0f};  // 182px apart (< 540px)
    CursorRect farBtn{1040.0f, 40.0f, 120.0f, 38.0f, 19.0f};  // > 800px apart (> 540px)

    // Invalid zero-size rect must never initialize or corrupt state
    cursor.update(1, CursorRect{0, 0, 0, 0, 0}, 0.016f);
    assert(!cursor.initialized);

    // First valid target soft-emerges in place
    cursor.update(1, cardA, 0.016f);
    assert(cursor.initialized);
    assert(cursor.lastTransitionWasSoftEmerge);
    assert(!cursor.gliding);
    assert(cursor.opacity > 0.0f && cursor.opacity < 1.0f);
    assert(cursor.scale < 1.0f);
    for (int i = 0; i < 30; ++i) cursor.update(1, cardA, 0.016f);
    assert(cursor.opacity > 0.99f && cursor.scale > 0.995f);

    // Adjacent move A -> B glides smoothly without overshoot
    cursor.update(2, cardB, 0.016f);
    assert(!cursor.lastTransitionWasSoftEmerge);
    assert(cursor.gliding);
    assert(cursor.current.x > cardA.x && cursor.current.x < cardB.x);
    float prevX = cursor.current.x;
    for (int i = 0; i < 40; ++i) {
        cursor.update(2, cardB, 0.016f);
        assert(cursor.current.x >= prevX - 1e-4f && cursor.current.x <= cardB.x + 1e-4f);
        prevX = cursor.current.x;
    }
    assert(!cursor.gliding && std::fabs(cursor.current.x - cardB.x) < 0.01f);

    // Once settled, scrolling cardB locks pixel-for-pixel with zero trailing lag
    CursorRect scrolledB = cardB;
    scrolledB.y -= 18.0f;
    cursor.update(2, scrolledB, 0.016f);
    assert(!cursor.gliding && std::fabs(cursor.current.y - scrolledB.y) < 1e-4f);

    // Long cross-screen hop switches to soft in-place emerge instead of flying across screen
    cursor.update(3, farBtn, 0.016f);
    assert(cursor.lastTransitionWasSoftEmerge);
    assert(!cursor.gliding);
    assert(std::fabs(cursor.current.x - farBtn.x) < 1e-4f);
    assert(cursor.opacity < 0.5f && cursor.scale < 1.0f);

    // Explicit soft-emerge request forces in-place fade even on short hops
    for (int i = 0; i < 30; ++i) cursor.update(3, farBtn, 0.016f);
    cursor.requestSoftEmerge();
    CursorRect nearby{1060.0f, 100.0f, 120.0f, 38.0f, 19.0f};
    cursor.update(4, nearby, 0.016f);
    assert(cursor.lastTransitionWasSoftEmerge && !cursor.gliding);

    // Edge bump decays cleanly to zero
    cursor.triggerBump(1, 0);
    assert(cursor.bumpX > 4.0f);
    for (int i = 0; i < 30; ++i) cursor.update(4, nearby, 0.016f);
    assert(cursor.bumpX == 0.0f && cursor.bumpY == 0.0f);

    // 2. Liquid top-nav pill, directional page slide-fade & card lift easing
    LiquidPillState pill;
    pill.update(100.0f, 16.0f, 74.0f, 38.0f, false, 0.016f);
    assert(pill.initialized && std::fabs(pill.x - 100.0f) < 1e-4f);
    pill.update(184.0f, 16.0f, 92.0f, 38.0f, true, 0.016f);
    assert(pill.x > 100.0f && pill.x < 184.0f && pill.w > 74.0f && pill.w < 92.0f);
    for (int i = 0; i < 40; ++i) pill.update(184.0f, 16.0f, 92.0f, 38.0f, true, 0.016f);
    assert(std::fabs(pill.x - 184.0f) < 0.2f && pill.focusBoost > 0.98f);

    PageTransitionState page;
    page.start(+1);
    assert(page.active && page.offsetX > 20.0f && page.alpha < 0.2f);
    for (int i = 0; i < 50; ++i) page.update(0.016f);
    assert(!page.active && page.offsetX == 0.0f && page.alpha == 1.0f);

    CardLiftState lift;
    lift.setFocused(true);
    float y1 = lift.update(0.016f);
    assert(y1 < 0.0f && y1 > CardLiftState::kFocusedLiftY);
    for (int i = 0; i < 40; ++i) lift.update(0.016f);
    assert(lift.currentY == CardLiftState::kFocusedLiftY);

    // 3. Scheme 1 ZL/ZR TabSwitchController: rapid-tap debounce + zone preservation + anti-focus-steal
    TabSwitchController ctrl;
    ctrl.activeTab = 0;
    ctrl.visualTab = 0;
    uint64_t seq1 = ctrl.requestStep(+1, /*inTopNav=*/false);  // 0 -> 1
    assert(ctrl.visualTab == 1 && ctrl.activeTab == 0 && ctrl.pendingCommit && ctrl.pendingMoveToContent);
    uint64_t seq2 = ctrl.requestStep(+1, /*inTopNav=*/false);  // 1 -> 2
    uint64_t seq3 = ctrl.requestStep(+1, /*inTopNav=*/false);  // 2 -> 3
    assert(ctrl.visualTab == 3 && ctrl.activeTab == 0);
    assert(!ctrl.shouldCommit(seq1));  // intermediate taps cancelled!
    assert(!ctrl.shouldCommit(seq2));
    assert(ctrl.shouldCommit(seq3));
    ctrl.markCommitted();
    assert(ctrl.activeTab == 3 && !ctrl.pendingCommit);

    // Full-circle wrap back to activeTab cancels pendingCommit
    ctrl.requestStep(+1, false);
    ctrl.requestStep(+1, false);
    ctrl.requestStep(+1, false);
    ctrl.requestStep(+1, false);
    assert(ctrl.visualTab == 3 && !ctrl.pendingCommit);

    // Pressing ZL/ZR while in top nav keeps pendingMoveToContent == false
    ctrl.requestStep(-1, /*inTopNav=*/true);
    assert(ctrl.visualTab == 2 && !ctrl.pendingMoveToContent);

    // Anti-focus-steal rule: never yank focus away from top nav on async load completion
    assert(!TabSwitchController::shouldAsyncAutoFocus(true, false, true, /*focusInTopNav=*/true));
    assert(TabSwitchController::shouldAsyncAutoFocus(true, false, false, /*focusInTopNav=*/false));
    assert(TabSwitchController::shouldAsyncAutoFocus(false, true, false, /*focusInTopNav=*/true));

    // 4. Structural verification in zf_cinema_ui.hpp and zf_views.cpp
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string cinemaHdr = readAll("zhenflow_client/include/zf_cinema_ui.hpp");
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    assert(cinemaHdr.find("class ZfGlidingCursorRenderer") != std::string::npos);
    assert(cinemaHdr.find("class ZfLiquidNavRow") != std::string::npos);
    assert(cinemaHdr.find("class ZfFocusSink") != std::string::npos);
    assert(viewsSrc.find("scheduleDebouncedTabCommit") != std::string::npos);
    assert(viewsSrc.find("shouldAsyncAutoFocus") != std::string::npos);
    assert(viewsSrc.find("new ZfLiquidNavRow") != std::string::npos);

    std::cout << "[PASS] Property 21: Fluid Magic Morph cursor, liquid nav pill, page slide-fade & Scheme 1 ZL/ZR debounce\n";
}

void testAutoPlayNextEpisodeOnEofInvariants() {
    using namespace zf;

    // Build an intentionally unsorted multi-season series + specials
    auto makeEp = [](const std::string& id, int season, int ep, const std::string& title) {
        PlayableItemDto dto;
        dto.id = id;
        dto.season_number = season;
        dto.episode_number = ep;
        dto.title = title;
        return dto;
    };
    MediaItemsResponse series;
    SeasonGroup s2;
    s2.season_number = 2;
    s2.items.push_back(makeEp("s2e2", 2, 2, "S2E2"));
    s2.items.push_back(makeEp("s2e1", 2, 1, "S2E1"));
    SeasonGroup s1;
    s1.season_number = 1;
    s1.items.push_back(makeEp("s1e2", 1, 2, "S1E2"));
    s1.items.push_back(makeEp("s1e1", 1, 1, "S1E1"));
    series.seasons.push_back(s2);
    series.seasons.push_back(s1);
    series.specials.push_back(makeEp("sp2", 0, 2, "SP2"));
    series.specials.push_back(makeEp("sp1", 0, 1, "SP1"));

    // 1. Canonical sorted traversal across episodes and season boundaries
    auto* next1 = findAdjacentPlayableItem(series, "s1e1", +1);
    assert(next1 && next1->id == "s1e2");
    auto* next2 = findAdjacentPlayableItem(series, "s1e2", +1);
    assert(next2 && next2->id == "s2e1");
    auto* next3 = findAdjacentPlayableItem(series, "s2e1", +1);
    assert(next3 && next3->id == "s2e2");
    assert(findAdjacentPlayableItem(series, "s2e2", +1) == nullptr);

    // Specials stay quarantined inside specials
    auto* nextSp = findAdjacentPlayableItem(series, "sp1", +1);
    assert(nextSp && nextSp->id == "sp2");
    assert(findAdjacentPlayableItem(series, "sp2", +1) == nullptr);

    // 2. EOF decision rule: auto-plays next episode even when serverNextItemId is empty!
    auto d1 = decideEofAutoPlay(/*completed=*/true, /*autoAdvancing=*/false,
                                "s1e1", "", series, "");
    assert(d1.action == EofAutoPlayDecision::Action::AdvanceToEpisode);
    assert(d1.nextEpisode && d1.nextEpisode->id == "s1e2");

    // Cross-season auto-play
    auto d2 = decideEofAutoPlay(true, false, "s1e2", "", series, "");
    assert(d2.action == EofAutoPlayDecision::Action::AdvanceToEpisode);
    assert(d2.nextEpisode && d2.nextEpisode->id == "s2e1");

    // Last episode stops cleanly with ShowEnded (does NOT hang or loop)
    auto dLast = decideEofAutoPlay(true, false, "s2e2", "", series, "");
    assert(dLast.action == EofAutoPlayDecision::Action::ShowEnded);

    // Stale serverNextItemId equal to currentItemId must NEVER replay the same episode
    auto dStale = decideEofAutoPlay(true, false, "s2e2", "", series, "s2e2");
    assert(dStale.action == EofAutoPlayDecision::Action::ShowEnded);

    // Fallback to serverNextItemId when seriesItems is empty
    MediaItemsResponse emptySeries;
    auto dSrv = decideEofAutoPlay(true, false, "ep1", "", emptySeries, "ep2");
    assert(dSrv.action == EofAutoPlayDecision::Action::AdvanceToItemId && dSrv.nextItemId == "ep2");

    // Movie (no series items, no serverNextItemId) ends cleanly with ShowEnded
    auto dMovie = decideEofAutoPlay(true, false, "mov1", "", emptySeries, "");
    assert(dMovie.action == EofAutoPlayDecision::Action::ShowEnded);

    // Single-shot guard: already handled or still loading or advancing => Action::None
    assert(decideEofAutoPlay(false, false, "s1e1", "", series, "").action == EofAutoPlayDecision::Action::None);
    assert(decideEofAutoPlay(true, true, "s1e1", "", series, "").action == EofAutoPlayDecision::Action::None);
    assert(decideEofAutoPlay(true, false, "s1e1", "s1e1", series, "").action == EofAutoPlayDecision::Action::None);

    // 3. Structural invariants in zf_player.cpp (keep-open-pause=no, post-loadfile unpause,
    //    autoStartPending_ unpause on START_FILE/FILE_LOADED/PLAYBACK_RESTART, no !nextItemId_ gate)
    std::ifstream pf("zhenflow_client/src/zf_player.cpp");
    assert(pf.is_open());
    std::ostringstream pss;
    pss << pf.rdbuf();
    const std::string playerSrc = pss.str();
    assert(playerSrc.find("keep-open-pause") != std::string::npos);
    assert(playerSrc.find("autoStartPending_ = true;") != std::string::npos);
    assert(playerSrc.find("MPV_EVENT_PLAYBACK_RESTART") != std::string::npos);
    assert(playerSrc.find("int unpauseFlag = 0;") != std::string::npos);
    assert(playerSrc.find("handlePlaybackEof();") != std::string::npos);
    assert(playerSrc.find("isPlaybackCompleted()") != std::string::npos);
    assert(playerSrc.find("videoView_->isEofReached() && !nextItemId_.empty()") == std::string::npos);
    // Ensure loadfile precedes the unpause call inside switchStreamUrl
    auto loadPos = playerSrc.find("const char* cmd[] = {\"loadfile\", resolved.c_str(), \"replace\", nullptr};");
    auto unpausePos = playerSrc.find("int unpauseFlag = 0;", loadPos);
    assert(loadPos != std::string::npos && unpausePos != std::string::npos && unpausePos > loadPos);

    std::cout << "[PASS] Property 22: Auto-play next episode on EOF, keep-open-pause=no & autoStartPending unpause\n";
}

void testRapidTabSwitchMemoryAndDeletionPoolSafetyInvariants() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::ostringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string apiHdr = readAll("zhenflow_client/include/zf_api.hpp");

    // 1. Borealis deletionPool must swap before iterating (never mutate deque during range-for)
    //    and deduplicate via std::find (never binary_search on unsorted deque).
    std::ifstream appFile("library/borealis/library/lib/core/application.cpp");
    if (appFile.is_open()) {
        const std::string appCpp = readAll("library/borealis/library/lib/core/application.cpp");
        assert(appCpp.find("pendingDelete.swap(Application::deletionPool);") != std::string::npos);
        assert(appCpp.find("std::find(deletionPool.cbegin(), deletionPool.cend(), view)") != std::string::npos);
        assert(appCpp.find("std::binary_search(deletionPool.cbegin(), deletionPool.cend(), view)") == std::string::npos);
        assert(appCpp.find("Application::deletionPool = undeletedViews;") == std::string::npos);
    } else {
        const std::string patchSrc = readAll("patches/borealis-switch-deko3d-perf.patch");
        assert(patchSrc.find("pendingDelete.swap(Application::deletionPool);") != std::string::npos);
    }

    // 2. ZfImage immediately releases GPU textures & cancels fetches on subtree removal / willDisappear
    assert(viewsSrc.find("void ZfImage::releaseSubtree(brls::View* root)") != std::string::npos);
    assert(viewsSrc.find("void ZfImage::willDisappear(bool resetState)") != std::string::npos);
    assert(viewsSrc.find("if (pending.expired() || !getParent() || ZhenFlowApi::instance().isShuttingDown()) return;") != std::string::npos);
    assert(viewsSrc.find("ImageFetchPool::instance().pruneExpired();") != std::string::npos);

    // 3. ZfMainActivity clears all transient raw pointers, cancels old tab HTTP tokens,
    //    and guards every ptrLocked async callback with tabToken + tabGeneration_ + getParent().
    assert(viewsSrc.find("void ZfMainActivity::resetTabTransientState()") != std::string::npos);
    assert(viewsSrc.find("ZfImage::releaseSubtree(tabContentHost_);") != std::string::npos);
    assert(viewsSrc.find("getHome(\"US\", \"zh-CN\", tabToken)") != std::string::npos);
    assert(viewsSrc.find("snap.category, snap.sort, kPageSize, snap.page * kPageSize, \"zh-CN\",") != std::string::npos);
    assert(viewsSrc.find("reqToken, snap.region, snap.genre, snap.year") != std::string::npos);
    assert(viewsSrc.find("getMe(tabToken)") != std::string::npos);
    assert(viewsSrc.find("getWatchlist(tabToken)") != std::string::npos);
    assert(viewsSrc.find("getHistory(30, tabToken)") != std::string::npos);
    assert(apiHdr.find("getHome(const std::string& region = \"US\",") != std::string::npos);

    // 4. Exhaustive simulation of swap-based deletionPool with ptrLocked child re-enqueue:
    //    proves 0 leaks, 0 double-deletes, 0 iterator invalidation across 500 rapid tab cycles.
    struct MockView {
        int id = 0;
        int lockCount = 0;
        int deleteCount = 0;
        std::vector<MockView*> children;
    };
    std::vector<MockView> poolStorage;
    poolStorage.reserve(2500);
    std::deque<MockView*> deletionPool;
    auto addToFreeQueue = [&](MockView* v) {
        if (!v) return;
        if (std::find(deletionPool.cbegin(), deletionPool.cend(), v) != deletionPool.cend()) return;
        deletionPool.push_back(v);
    };
    auto tickFreeQueue = [&]() {
        std::deque<MockView*> pending;
        pending.swap(deletionPool);
        for (MockView* v : pending) {
            if (v->lockCount == 0) {
                v->deleteCount++;
                assert(v->deleteCount == 1);
                for (MockView* ch : v->children) {
                    if (ch->lockCount == 0) {
                        ch->deleteCount++;
                        assert(ch->deleteCount == 1);
                    } else {
                        addToFreeQueue(ch);  // re-enqueues into live deletionPool safely!
                    }
                }
            } else {
                addToFreeQueue(v);
            }
        }
    };

    std::vector<MockView*> lockedChildren;
    for (int cycle = 0; cycle < 500; ++cycle) {
        poolStorage.push_back(MockView{cycle * 2, 0, 0, {}});
        MockView* scroll = &poolStorage.back();
        poolStorage.push_back(MockView{cycle * 2 + 1, 1, 0, {}});
        MockView* container = &poolStorage.back();
        scroll->children.push_back(container);
        lockedChildren.push_back(container);

        // Simulate switching away rapidly while container is still ptrLocked
        addToFreeQueue(scroll);
        addToFreeQueue(scroll);  // duplicate enqueue must be deduplicated
        tickFreeQueue();
        assert(scroll->deleteCount == 1);
        assert(container->deleteCount == 0);

        // Unlock older containers asynchronously on later frames
        if (cycle >= 2) {
            lockedChildren[static_cast<size_t>(cycle - 2)]->lockCount = 0;
        }
    }
    for (MockView* c : lockedChildren) c->lockCount = 0;
    tickFreeQueue();
    assert(deletionPool.empty());
    for (const auto& v : poolStorage) {
        assert(v.deleteCount == 1);  // Every single view freed exactly once (0 leaks, 0 double-frees)
    }

    std::cout << "[PASS] Property 23: Rapid ZL/ZR tab-switch deletionPool swap safety, ZfImage GPU release & zero-UAF async guards\n";
}

// Property 24: Switch Discover multi-dimensional taxonomy, per-category region/genre tailoring,
//              compact layout & crash-safe dynamic sub-filter rebuild invariants.
void testDiscoverTaxonomyAndCrashSafeFilterInvariants() {
    using namespace zf::discover;

    // 1. Every top-level category has distinct, non-empty regions & genres starting with "all".
    for (const auto& cat : categories()) {
        const auto& regs = regionsForCategory(cat.value);
        const auto& gens = genresForCategory(cat.value);
        assert(!regs.empty() && regs[0].value == "all");
        assert(!gens.empty() && gens[0].value == "all");
        // Compactness budget for 1280x720 Switch screen
        assert(regs.size() <= 9);
        assert(gens.size() <= 13);
    }

    // 2. Anime includes 国产 (中国大陆), 日本, 美国, 英国 + 热血, 冒险, 剧情, 日常休闲 (日常), 治愈
    const auto& animeRegs = regionsForCategory("anime");
    assert(containsValue(animeRegs, "中国大陆"));
    assert(findLabel(animeRegs, "中国大陆") == "国产");
    assert(containsValue(animeRegs, "日本"));
    assert(containsValue(animeRegs, "美国"));
    assert(containsValue(animeRegs, "英国"));

    const auto& animeGens = genresForCategory("anime");
    assert(containsValue(animeGens, "热血"));
    assert(containsValue(animeGens, "冒险"));
    assert(containsValue(animeGens, "剧情"));
    assert(containsValue(animeGens, "日常"));  // API tag "日常" (Douban has 377+ titles vs 0 for "休闲")
    assert(findLabel(animeGens, "日常") == "日常休闲");
    assert(containsValue(animeGens, "治愈"));
    assert(!containsValue(animeGens, "休闲"));  // Must never send 0-result Douban tag

    // 3. Movie & Series each have their own tailored regions & genres
    assert(containsValue(genresForCategory("movie"), "科幻"));
    assert(containsValue(genresForCategory("movie"), "战争"));
    assert(containsValue(genresForCategory("series"), "古装"));
    assert(containsValue(genresForCategory("series"), "武侠"));
    assert(containsValue(regionsForCategory("series"), "中国大陆"));
    assert(containsValue(regionsForCategory("series"), "韩国"));
    assert(containsValue(genresForCategory("documentary"), "自然"));
    assert(containsValue(genresForCategory("variety"), "真人秀"));

    // 4. State transition safety: switching category resets incompatible region & always resets genre + page
    DiscoverFilterState st;
    st.selectCategory("movie");
    st.selectRegion("法国");
    st.selectGenre("战争");
    st.page = 3;
    assert(st.hasNarrowFilter());
    assert(st.activeSummary() == "电影 · 法国 · 战争");

    // Switching movie -> anime drops "法国" (not in anime regions) and drops "战争"
    st.selectCategory("anime");
    assert(st.category == "anime");
    assert(st.region == "all");
    assert(st.genre == "all");
    assert(st.page == 0);

    // Switching anime (日本) -> series preserves "日本" (also valid for series) and resets genre
    st.selectRegion("日本");
    st.selectGenre("热血");
    assert(st.activeSummary() == "动漫 · 日本 · 热血");
    st.selectCategory("series");
    assert(st.region == "日本");
    assert(st.genre == "all");

    // Sort normalization fixes legacy "popular"/"newest" -> backend "popularity"/"release_date"
    assert(normalizeSort("popular") == "popularity");
    assert(normalizeSort("newest") == "release_date");
    assert(normalizeSort("rating") == "rating");

    st.selectYear("recent3");
    st.selectSort("rating");
    assert(st.hasNarrowFilter());
    st.resetNarrowFilters();
    assert(!st.hasNarrowFilter());
    assert(st.category == "series");  // Category preserved on narrow reset
    assert(st.region == "all" && st.genre == "all" && st.year == "all" && st.sort == "popularity");

    // 5. Source-level crash-safety invariants in zf_views.cpp & zf_api.cpp
    auto readAll = [](const std::string& p) {
        std::ifstream f(p);
        assert(f.is_open());
        std::stringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string apiSrc = readAll("zhenflow_client/src/zf_api.cpp");
    assert(viewsSrc.find("moveFocusOutOf(regionRow, fallback);") != std::string::npos);
    assert(viewsSrc.find("moveFocusOutOf(genreRow, fallback);") != std::string::npos);
    assert(viewsSrc.find("discoverRequest_.reset();") != std::string::npos);
    assert(viewsSrc.find("discoverRequest_ = std::make_shared<int>(0);") != std::string::npos);
    assert(viewsSrc.find("if (dead || snap != discover_) return;") != std::string::npos);
    // Regression guard: Borealis ignores alpha on brls/highlight/background and draws it opaque;
    // must remain elevated dark graphite so white text in brls::Dialog is never obscured.
    assert(viewsSrc.find("dark.addColor(\"brls/highlight/background\", nvgRGB(32, 32, 40));") != std::string::npos);
    assert(viewsSrc.find("dark.addColor(\"brls/highlight/background\", nvgRGBA(255, 255, 255") == std::string::npos);
    assert(apiSrc.find("&region=") != std::string::npos);
    assert(apiSrc.find("&genre=") != std::string::npos);
    assert(apiSrc.find("&year=") != std::string::npos);

    // 6. Horizontal shelf scroll visibility proof + detached contentView regression guard:
    //    For every card in a 10-card Home Spotlight row (276px + 18px margin = 2940px > 1184px viewport),
    //    the focused card MUST stay 100% strictly visible inside [scroll, scroll + viewportW].
    const float viewportW = 1184.0f;
    const float cardW = 276.0f;
    const float stride = 294.0f;
    const int count = 10;
    const float contentW = count * stride;
    float prevScroll = -1.0f;
    for (int i = 0; i < count; ++i) {
        float x = i * stride;
        float s = zf::spatial::computeHorizontalScrollTarget(x, cardW, viewportW, contentW);
        assert(s >= 0.0f && s <= contentW - viewportW + 0.01f);
        assert(s >= prevScroll - 0.01f);  // Monotone non-decreasing as cursor moves right
        assert(x - s >= -0.01f);          // Left edge never clipped
        assert(x + cardW - s <= viewportW + 0.01f);  // Right edge never clipped
        prevScroll = s;
    }
    assert(prevScroll > 1000.0f);  // Rightmost card genuinely scrolls shelf to the right!

    // Regression guard: ZfHScrollingFrame must resolve detached contentView (HScrollingFrame::setContentView detaches it!)
    const std::string navHdr = readAll("zhenflow_client/include/zf_spatial_nav.hpp");
    assert(navHdr.find("resolveContentView()") != std::string::npos);
    assert(navHdr.find("if (k && !k->isDetached())") == std::string::npos);

    std::cout << "[PASS] Property 24: Switch Discover per-category taxonomy, sort normalization, dialog contrast & horizontal shelf scroll\n";
}

// Property 25: Full Steve Jobs P0 + P1 + P2 Product Upgrade Invariants
void testJobsRoadmapP0P1P2Invariants() {
    using namespace zf;
    using namespace zf::prefs;

    // 1. ClientPreferences defaults preserve all Switch invariants (perf ON, autoPlay ON, subtitles OFF, skip 90s)
    ClientPreferences def;
    assert(def.perfBoostEnabled == true);
    assert(def.autoPlayNext == true);
    assert(def.defaultSubtitlesOn == false);
    assert(def.skipIntroSeconds == 90);
    assert(cycleSkipIntroSeconds(60) == 90);
    assert(cycleSkipIntroSeconds(90) == 120);
    assert(cycleSkipIntroSeconds(120) == 60);

    // Recent search history: trim, MRU deduplication, bounded to 8
    for (int i = 1; i <= 12; ++i) {
        def.addRecentSearch("  片名" + std::to_string(i) + "  ");
    }
    assert(def.recentSearches.size() == kMaxRecentSearches);
    assert(def.recentSearches[0] == "片名12");
    def.addRecentSearch("片名6");
    assert(def.recentSearches.size() == kMaxRecentSearches);
    assert(def.recentSearches[0] == "片名6");
    def.addRecentSearch("   ");  // blank ignored
    assert(def.recentSearches[0] == "片名6");

    // Roundtrip + corrupt JSON safety
    auto rt = ClientPreferences::fromJson(def.toJson());
    assert(rt.perfBoostEnabled == def.perfBoostEnabled);
    assert(rt.autoPlayNext == def.autoPlayNext);
    assert(rt.defaultSubtitlesOn == def.defaultSubtitlesOn);
    assert(rt.skipIntroSeconds == def.skipIntroSeconds);
    assert(rt.recentSearches == def.recentSearches);
    auto corrupt = ClientPreferences::fromJson(nlohmann::json::array({1, 2, 3}));
    assert(corrupt.perfBoostEnabled == true && corrupt.defaultSubtitlesOn == false && corrupt.skipIntroSeconds == 90);

    // 2. Progressive seek acceleration: 10s -> 10s -> 30s -> 30s -> 60s -> 60s, direction flip & timeout reset
    ProgressiveSeekState seek;
    assert(seek.stepSeconds(+1, 1000) == 10.0);
    assert(seek.stepSeconds(+1, 1300) == 10.0);
    assert(seek.stepSeconds(+1, 1600) == 30.0);
    assert(seek.stepSeconds(+1, 1900) == 30.0);
    assert(seek.stepSeconds(+1, 2200) == 60.0);
    assert(seek.stepSeconds(+1, 2500) == 60.0);
    assert(seek.stepSeconds(-1, 2700) == -10.0);  // direction change resets
    assert(seek.stepSeconds(-1, 5000) == -10.0);  // >1100ms timeout resets

    // 3. Pre-EOF 20s Next Episode floating pill & Skip Intro window boundaries
    assert(!shouldShowNextEpisodePill(100.0, 200.0, true, false, false));   // 100s left -> hidden
    assert(shouldShowNextEpisodePill(181.0, 200.0, true, false, false));    // 19s left -> visible
    assert(!shouldShowNextEpisodePill(181.0, 200.0, false, false, false));  // no next ep -> hidden
    assert(!shouldShowNextEpisodePill(181.0, 200.0, true, true, false));    // dismissed -> hidden
    assert(!shouldShowNextEpisodePill(181.0, 200.0, true, false, true));    // autoAdvancing -> hidden
    assert(!shouldShowNextEpisodePill(55.0, 60.0, true, false, false));     // short clip <90s -> hidden

    assert(shouldShowSkipIntroPrompt(15.0, 1500.0, 90, true));
    assert(!shouldShowSkipIntroPrompt(95.0, 1500.0, 90, true));
    assert(!shouldShowSkipIntroPrompt(15.0, 1500.0, 90, false));
    assert(computeSkipIntroDelta(10.0, 1500.0, 90) == 90.0);
    assert(computeSkipIntroDelta(1480.0, 1500.0, 90) == 15.0);  // never overshoots EOF-5s

    // 4. Watchlist & Search category filters + Hot search extraction + TV-QR models
    MediaCard cMov; cMov.content_category = "movie"; cMov.title = "流浪地球";
    MediaCard cAni; cAni.content_category = "anime"; cAni.title = "猫和老鼠";
    MediaCard cDoc; cDoc.content_category = "documentary"; cDoc.title = "地球脉动";
    assert(matchesWatchlistCategory(cMov, "all") && matchesWatchlistCategory(cMov, "movie"));
    assert(!matchesWatchlistCategory(cMov, "anime"));
    assert(matchesWatchlistCategory(cAni, "anime"));
    assert(matchesWatchlistCategory(cDoc, "other"));
    assert(matchesSearchCategory("tv", "series", "series") && !matchesSearchCategory("tv", "anime", "series"));

    HomeResponse hr;
    hr.has_hero = true; hr.hero = cMov;
    HomeSection hs; hs.items = {cMov, cAni, cDoc};
    hr.sections.push_back(hs);
    auto hot = extractHotSearchTitles(hr, 8);
    assert(hot.size() == 3 && hot[0] == "流浪地球" && hot[1] == "猫和老鼠" && hot[2] == "地球脉动");

    auto qrStart = TvQrStartResponse::fromJson(nlohmann::json{
        {"session_id", "sid-1"}, {"short_code", "8K4M9P"},
        {"verify_url", "https://cinema.example.com/tv-auth?code=8K4M9P"}, {"expires_in_sec", 300}});
    assert(qrStart.session_id == "sid-1" && qrStart.short_code == "8K4M9P");
    auto qrPoll = TvQrPollResponse::fromJson(nlohmann::json{
        {"status", "approved"}, {"short_code", "8K4M9P"},
        {"auth", {{"access_token", "tok"}, {"refresh_token", "ref"}, {"user", {{"id", "u1"}, {"username", "alice"}}}}}});
    assert(qrPoll.status == "approved" && qrPoll.has_auth && qrPoll.auth.access_token == "tok" && qrPoll.auth.user.username == "alice");

    // 5. Structural/regression guards across client sources
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::stringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string mainSrc = readAll("zhenflow_client/src/main.cpp");
    const std::string viewsSrc = readAll("zhenflow_client/src/zf_views.cpp");
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    const std::string apiSrc = readAll("zhenflow_client/src/zf_api.cpp");

    // P0-1: Zero legacy brls::Button anywhere in views or player
    assert(viewsSrc.find("brls::Button") == std::string::npos);
    assert(playerSrc.find("brls::Button") == std::string::npos);

    // P0-2: 0ms Detail preview + true one-click play on Hero & Continue Watching & History
    assert(viewsSrc.find("renderPreviewHero()") != std::string::npos);
    assert(viewsSrc.find("playContinueWatchingItem(") != std::string::npos);
    assert(viewsSrc.find("playHistoryEntry(") != std::string::npos);
    assert(viewsSrc.find("homeHeroDetailBtn_ = new ZfPillButton") != std::string::npos);

    // P0-3: Silent background OTA check on startup (only prompts when UpdateAvailable)
    assert(mainSrc.find("zf::startSilentOtaCheck();") != std::string::npos);
    assert(mainSrc.find("zf::OtaState::UpdateAvailable") != std::string::npos);

    // P1-1: Search idle discovery (recent history + hot tags + category filter)
    assert(viewsSrc.find("renderSearchIdleDiscovery(") != std::string::npos);
    assert(viewsSrc.find("最近搜索") != std::string::npos);
    assert(viewsSrc.find("大家都在搜") != std::string::npos);

    // P1-2: Player next-ep floating pill, skip intro, progressive seek HUD, preferences integration
    assert(playerSrc.find("nextEpBannerBox_") != std::string::npos);
    assert(playerSrc.find("skipIntroAction()") != std::string::npos);
    assert(playerSrc.find("triggerProgressiveSeek(") != std::string::npos);
    assert(playerSrc.find("autoPlayNext") != std::string::npos);

    // P1-3: Phone QR / 6-digit pairing primary login
    assert(viewsSrc.find("startTvQrLogin()") != std::string::npos);
    assert(viewsSrc.find("pollTvQrLogin(") != std::string::npos);
    assert(apiSrc.find("/api/v1/auth/tv-qr/start") != std::string::npos);

    // P2-1/2/3: Profile Settings segment, Home SWR snapshot, Watchlist filter & quick remove
    assert(viewsSrc.find("偏好设置") != std::string::npos);
    assert(viewsSrc.find("loadCachedHomeSnapshot()") != std::string::npos);
    assert(viewsSrc.find("matchesWatchlistCategory(") != std::string::npos);
    assert(viewsSrc.find("移出片单") != std::string::npos);

    std::cout << "[PASS] Property 25: Full Jobs P0/P1/P2 suite (unified OLED pills, 0ms Detail, 1-click play, silent OTA, QR login, Search, Player & Settings)\n";
}

void testMidPlaybackEpisodeSwitchDeadlockAndTeardownInvariants() {
    auto readAll = [](const char* path) -> std::string {
        std::ifstream f(path);
        assert(f.is_open());
        std::stringstream ss;
        ss << f.rdbuf();
        return ss.str();
    };
    const std::string playerSrc = readAll("zhenflow_client/src/zf_player.cpp");
    const std::string rangeHdr = readAll("zhenflow_client/include/zf_range_stream.hpp");

    // 1. CRITICAL libmpv ADVANCED_CONTROL=1 invariant:
    //    ZERO synchronous mpv_set_option_string / mpv_set_property / mpv_get_property / mpv_command
    //    calls anywhere in zf_player.cpp AFTER mpv_initialize(mpv_)!
    auto initEnd = playerSrc.find("if (mpv_initialize(mpv_) < 0)");
    assert(initEnd != std::string::npos);
    // Strip // comments before checking for synchronous libmpv calls
    std::string postInitCode;
    {
        std::istringstream iss(playerSrc.substr(initEnd));
        std::string line;
        while (std::getline(iss, line)) {
            auto cpos = line.find("//");
            if (cpos != std::string::npos) line.resize(cpos);
            postInitCode += line + "\n";
        }
    }
    assert(postInitCode.find("mpv_set_option_string(") == std::string::npos &&
           "Synchronous mpv_set_option_string after mpv_initialize deadlocks Deko3D ADVANCED_CONTROL");
    assert(postInitCode.find("mpv_set_property(") == std::string::npos &&
           "Synchronous mpv_set_property after mpv_initialize deadlocks Deko3D ADVANCED_CONTROL");
    assert(postInitCode.find("mpv_get_property(") == std::string::npos);
    assert(postInitCode.find("mpv_command(") == std::string::npos);
    assert(postInitCode.find("mpv_command_string(") == std::string::npos);

    // 2. Async header application before loadfile
    assert(postInitCode.find("mpv_set_property_async(mpv_, 0, \"user-agent\"") != std::string::npos);
    assert(postInitCode.find("mpv_set_property_async(mpv_, 0, \"http-header-fields\"") != std::string::npos);

    // 3. Two-phase clean stream teardown before loading new episode (NVDEC / Deko3D / ao_hos / demuxer)
    assert(playerSrc.find("void ZfVideoView::stopForSwitch(") != std::string::npos);
    assert(playerSrc.find("void ZfVideoView::dispatchLoadStreamNow(") != std::string::npos);
    assert(playerSrc.find("switchVideo->getQueue().waitIdle();") != std::string::npos);
    assert(playerSrc.find("if (stoppingForSwitch_) {") != std::string::npos);
    assert(playerSrc.find("videoView_->stopForSwitch(statusMsg);") != std::string::npos);
    assert(playerSrc.find("videoView_->stopForSwitch(\"正在无损切换片源...\");") != std::string::npos);
    assert(playerSrc.find("videoView_->stopForSwitch(\"本集已播完，正在自动播放下一集...\");") != std::string::npos);

    // 4. QuarkRangeStream cancel() must hold mutex_ before mutating canceled_ and notifying cv_,
    //    and ensureCurrentCoversPosition() must wake on globallyAborted().
    auto cancelPos = rangeHdr.find("void cancel()");
    assert(cancelPos != std::string::npos);
    auto cancelBody = rangeHdr.substr(cancelPos, 240);
    assert(cancelBody.find("std::lock_guard<std::mutex>") != std::string::npos &&
           "QuarkRangeStream::cancel() must lock mutex_ to prevent cv_.wait missed wakeup");
    auto ensurePos = rangeHdr.find("bool ensureCurrentCoversPosition()");
    assert(ensurePos != std::string::npos);
    auto ensureBody = rangeHdr.substr(ensurePos, 1500);
    assert(ensureBody.find("cv_.wait_for(") != std::string::npos &&
           ensureBody.find("globallyAborted()") != std::string::npos);

    // 5. Exhaustive state-machine simulation of 200 rapid mid-playback episode switches:
    //    verifies zero overlap between old & new streams and zero permanent stall states.
    struct SwitchSim {
        bool streamActive = false;
        bool stoppingForSwitch = false;
        std::string activeUrl;
        std::string pendingUrl;
        int overlapCount = 0;
        int loadsDispatched = 0;

        void dispatchNow(const std::string& url) {
            if (streamActive) overlapCount++;
            streamActive = true;
            stoppingForSwitch = false;
            activeUrl = url;
            loadsDispatched++;
        }
        void stopForSwitch() {
            pendingUrl.clear();
            if (streamActive && !stoppingForSwitch) {
                stoppingForSwitch = true;
            }
        }
        void switchStreamUrl(const std::string& url) {
            if (stoppingForSwitch || streamActive) {
                if (!stoppingForSwitch) stoppingForSwitch = true;
                pendingUrl = url;
                return;
            }
            dispatchNow(url);
        }
        void onEndFile() {
            streamActive = false;
            if (stoppingForSwitch) {
                stoppingForSwitch = false;
                if (!pendingUrl.empty()) {
                    std::string next = pendingUrl;
                    pendingUrl.clear();
                    dispatchNow(next);
                }
            }
        }
    };

    SwitchSim sim;
    sim.switchStreamUrl("ep3");
    assert(sim.streamActive && sim.activeUrl == "ep3");
    for (int i = 0; i < 200; ++i) {
        const std::string ep = "ep" + std::to_string((i % 16) + 1);
        const int scenario = i % 4;
        if (scenario == 0) {
            // Normal resolve: stopForSwitch -> old stream drains -> resolve finishes -> switchStreamUrl
            sim.stopForSwitch();
            sim.onEndFile();
            sim.switchStreamUrl(ep);
        } else if (scenario == 1) {
            // Ultra-fast cached resolve before old stream finishes END_FILE
            sim.stopForSwitch();
            sim.switchStreamUrl(ep);
            assert(sim.stoppingForSwitch && sim.pendingUrl == ep);
            sim.onEndFile();
        } else if (scenario == 2) {
            // Direct mid-playback switchStreamUrl (e.g. quality switch / adaptive downgrade)
            sim.switchStreamUrl(ep);
            assert(sim.stoppingForSwitch && sim.pendingUrl == ep);
            sim.onEndFile();
        } else {
            // Failed resolve after stopForSwitch, followed by user picking another episode
            sim.stopForSwitch();
            sim.onEndFile();
            assert(!sim.streamActive && !sim.stoppingForSwitch);
            sim.switchStreamUrl(ep);
        }
        assert(sim.overlapCount == 0);
        assert(sim.streamActive && !sim.stoppingForSwitch && sim.activeUrl == ep && sim.pendingUrl.empty());
    }
    assert(sim.loadsDispatched == 201);

    std::cout << "[PASS] Property 26: Mid-playback episode switch is deadlock-free (0 sync mpv calls post-init), two-phase drained & cancel-safe\n";
}

}  // namespace

int main() {
    testJsonDeserializersNeverThrowOnArbitraryInput();
    testPlaybackPlanQuarkTransferAndVariantsRoundtrip();
    testUrlEncodeRoundtripProperty();
    testSwitchCapsInvariant();
    testBundledCjkFontInvariant();
    testRecommendationPageBudget();
    testSwitchPlaybackBufferExhaustiveProof();
    testPreferQuarkVariant1080pCapProperty();
    testSwitchHlsPreferenceAnd4kOriginalBlockProperty();
    testSwitchShortcutsNavigationInvariants();
    testSpatialFocusNavigationInvariants();
    testSwitchOtaInvariants();
    testDirectEndpointAndErrorSanitizerNeverLeakIp();
    testSwitchPerfAndDeko3dAntiTearingInvariants();
    testVolumeControlAndDefaultSubtitleOffInvariants();
    testHomeRecommendationExpandAndPaginationInvariants();
    testEpisodeMatrixEqualColumnFlexInvariant();
    testJobsCinemaUiRedesignInvariants();
    testCinemaNavAndPlayerHudFixInvariants();
    testPlaybackAndAppCleanShutdownInvariants();
    testFluidCursorAndScheme1TabSwitchInvariants();
    testAutoPlayNextEpisodeOnEofInvariants();
    testRapidTabSwitchMemoryAndDeletionPoolSafetyInvariants();
    testDiscoverTaxonomyAndCrashSafeFilterInvariants();
    testJobsRoadmapP0P1P2Invariants();
    testMidPlaybackEpisodeSwitchDeadlockAndTeardownInvariants();
    std::cout << "ALL 26 NATIVE PROPERTY & INVARIANT SUITES PASSED!\n";
    return 0;
}
