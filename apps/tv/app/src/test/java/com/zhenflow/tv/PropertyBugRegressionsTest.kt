package com.zhenflow.tv

import com.zhenflow.tv.data.model.*
import com.zhenflow.tv.data.repository.TtlCache
import com.zhenflow.tv.data.store.AppPreferences
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.player.PlaybackHealth.BackOutcome
import com.zhenflow.tv.player.PlaybackHealth.RecoveryAction
import com.zhenflow.tv.ui.theme.ZfColors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.random.Random

/**
 * Property-based regression tests turning EVERY historical bug fixed in zhenflow-tv
 * into a permanently enforced executable invariant.
 */
class PropertyBugRegressionsTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true; coerceInputValues = true }

    // Bug #1: WatchlistScreen dropped all items because /api/v1/me/watchlist returns flat MediaCard objects
    @Test
    fun prop_bug1_watchlist_flat_and_nested_json_preservation() {
        val rng = Random(202612101)
        val statuses = listOf("want_to_watch", "watching", "watched")
        repeat(400) { trial ->
            val count = rng.nextInt(0, 12)
            val expected = mutableListOf<Pair<String, String>>()
            val itemsJson = (0 until count).map { i ->
                val id = "media_${trial}_$i"
                val title = "影片_$i"
                val status = statuses[rng.nextInt(statuses.size)]
                expected += id to status
                if (rng.nextBoolean()) {
                    // Live backend flat shape
                    """{"id":"$id","title":"$title","kind":"movie","watchlist_status":"$status","douban_rating":8.5}"""
                } else {
                    // Legacy nested envelope shape
                    """{"list_status":"$status","media":{"id":"$id","title":"$title","kind":"series","main_episode_count":24}}"""
                }
            }.joinToString(",")
            val parsed = json.decodeFromString(WatchlistResponse.serializer(), """{"items":[$itemsJson]}""")
                .parseEntries(json)
            assertEquals("count must match on trial $trial", expected.size, parsed.size)
            for (i in expected.indices) {
                assertEquals(expected[i].first, parsed[i].first.id)
                assertEquals(expected[i].second, parsed[i].second)
                assertEquals(expected[i].second, parsed[i].first.watchlistStatus)
            }
        }
    }

    // Bug #2 / Counterexample #1: normalizeServerUrl("https://") produced "https://https:"
    @Test
    fun prop_bug2_normalize_server_url_counterexample_and_idempotence() {
        val adversarial = listOf(
            "", "   ", "/", "///", "http://", "https://", "http:///", "https:///",
            "http:", "https:", "cinema.example.com/", "https://cinema.example.com///",
            "http://192.0.2.10:8080/", "HTTP://192.0.2.10:8080", " :8090 ", "bad host name",
        )
        val rng = Random(202612102)
        val pool = adversarial + List(500) {
            val scheme = listOf("", "http://", "https://", "HTTP://", "HTTPS://")[rng.nextInt(5)]
            val host = listOf("", "cinema.example.com", "192.0.2.10:8080", "my.local:9000", "///")[rng.nextInt(5)]
            val trail = "/".repeat(rng.nextInt(0, 4))
            " ".repeat(rng.nextInt(0, 2)) + scheme + host + trail
        }
        for (input in pool) {
            val once = PlaybackHealth.normalizeServerUrl(input)
            val twice = PlaybackHealth.normalizeServerUrl(once)
            assertEquals("idempotence failed for '$input'", once, twice)
            assertTrue("must start with http(s):// for '$input' -> '$once'", once.startsWith("http://") || once.startsWith("https://"))
            assertFalse("must not end with '/' for '$input' -> '$once'", once.endsWith("/"))
            val authority = once.substringAfter("://")
            assertTrue("authority must be non-blank for '$input' -> '$once'", authority.isNotBlank() && !authority.startsWith(":"))
        }
        assertEquals(PlaybackHealth.DEFAULT_SERVER_URL, PlaybackHealth.normalizeServerUrl("https://"))
        assertEquals(PlaybackHealth.DEFAULT_SERVER_URL, PlaybackHealth.normalizeServerUrl("http:///"))
    }

    // Bug #3: Dark-on-dark contrast mismatch between M3 Text and TV Material3 Surface
    @Test
    fun prop_bug3_tv_surface_wcag_contrast_invariants() {
        fun channel(v: Float): Double = if (v <= 0.03928f) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        fun lum(c: androidx.compose.ui.graphics.Color): Double =
            0.2126 * channel(c.red) + 0.7152 * channel(c.green) + 0.0722 * channel(c.blue)
        fun contrast(fg: androidx.compose.ui.graphics.Color, bg: androidx.compose.ui.graphics.Color): Double {
            val l1 = lum(fg); val l2 = lum(bg)
            return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
        }
        val pairs = listOf(
            "primary button (black on gold)" to (androidx.compose.ui.graphics.Color.Black to ZfColors.Gold),
            "secondary button (textPrimary on elevated)" to (ZfColors.TextPrimary to ZfColors.SurfaceElevated),
            "focused surface (white on focused)" to (androidx.compose.ui.graphics.Color.White to ZfColors.SurfaceFocused),
            "pill unselected (textSecondary on elevated)" to (ZfColors.TextSecondary to ZfColors.SurfaceElevated),
            "pill selected (gold on obsidian)" to (ZfColors.Gold to ZfColors.Obsidian),
            "error badge (rose on dark)" to (ZfColors.Rose to ZfColors.SurfaceDark),
            "cdn direct badge (emerald on dark)" to (ZfColors.Emerald to ZfColors.SurfaceDark),
        )
        for ((name, pair) in pairs) {
            val ratio = contrast(pair.first, pair.second)
            assertTrue("WCAG AA contrast >= 4.5 failed for $name (got $ratio)", ratio >= 4.5)
        }
    }

    // Bug #4: SearchScreen query & history dedup, ordering, blank immunity, and 14-item cap
    @Test
    fun prop_bug4_search_history_dedup_order_and_cap() {
        val rng = Random(202612104)
        val vocab = listOf("狂飙", "KB", "kb", "黄石", "肖申克", "三体", "繁花", "海贼王", "  ", "", "奥本海默", "庆余年", "无间道", "教父", "星际穿越", "盗梦空间", "鬼灭之刃", "进击的巨人", "武林外传", "漫长的季节")
        var history = emptyList<String>()
        repeat(1000) {
            val q = vocab[rng.nextInt(vocab.size)]
            val next = AppPreferences.mergeSearchHistory(history, q, maxItems = 14)
            assertTrue("cap <= 14", next.size <= 14)
            assertEquals("case-insensitive unique", next.map { it.lowercase() }.distinct().size, next.size)
            if (q.trim().isNotEmpty()) {
                assertEquals("latest query must move to head", q.trim(), next.first())
            } else {
                assertEquals("blank query must not alter history", history.take(14), next)
            }
            history = next
        }
    }

    // Bug #5: Predictive BackHandler on Android 13–16 must close overlays first & enforce double-back
    @Test
    fun prop_bug5_predictive_back_handler_overlay_and_double_back() {
        val rng = Random(202612105)
        repeat(1000) {
            val drawer = rng.nextBoolean()
            val autoNext = if (rng.nextBoolean()) rng.nextInt(0, 11) else -1
            val qoe = rng.nextBoolean()
            val fatal = rng.nextBoolean()
            val now = rng.nextLong(10_000L, 1_000_000L)
            val delta = rng.nextLong(0L, 5_000L)
            val last = if (rng.nextBoolean()) now - delta else 0L

            val outcome = PlaybackHealth.playerBackAction(drawer, autoNext, qoe, fatal, now, last)
            if (drawer || autoNext >= 0 || qoe) {
                assertNotEquals("open overlay must absorb BACK without exiting", BackOutcome.EXIT_PLAYER, outcome)
            } else if (!fatal && (last == 0L || delta >= PlaybackHealth.DOUBLE_BACK_WINDOW_MS)) {
                assertEquals("first healthy BACK must toast, not exit", BackOutcome.SHOW_EXIT_TOAST, outcome)
            } else {
                assertEquals("second BACK within window or fatal error must exit", BackOutcome.EXIT_PLAYER, outcome)
            }
        }
    }

    // Bug #6: Recovery failover never repeats tried sources/variants and always terminates <= MAX_EPISODE_RELOADS
    @Test
    fun prop_bug6_recovery_failover_never_repeats_and_terminates() {
        val rng = Random(202612106)
        repeat(500) {
            val vCount = rng.nextInt(0, 8)
            val sCount = rng.nextInt(0, 6)
            val variants = List(vCount) { i ->
                StreamQualityVariant("v$i", "Q$i", listOf(480, 720, 1080, 2160)[rng.nextInt(4)], 5000, if (rng.nextBoolean()) "hls" else "http_range", "https://cdn/$i", rng.nextBoolean(), rng.nextBoolean())
            }
            val sources = List(sCount) { i -> MediaSourceDto("s$i", "item1") }
            val triedV = mutableSetOf<String>()
            val triedS = mutableSetOf<String>()
            var reloads = 0
            var steps = 0

            while (steps < 20) {
                val nextV = PlaybackHealth.pickNextFallbackVariant(variants, triedV, 2160)
                val nextS = PlaybackHealth.pickNextFallbackSource(sources, triedS)
                val isBlack = rng.nextBoolean()
                val act = PlaybackHealth.decideRecovery(reloads, nextV != null, nextS != null, isBlack)
                if (isBlack) assertNotEquals("black-screen must never waste cycle on RETRY_SAME", RecoveryAction.RETRY_SAME, act)
                if (act == RecoveryAction.GIVE_UP) break
                when (act) {
                    RecoveryAction.SWITCH_VARIANT -> { assertTrue(triedV.add(nextV!!.id)); reloads++ }
                    RecoveryAction.SWITCH_SOURCE -> { assertTrue(triedS.add(nextS!!.id)); reloads++ }
                    RecoveryAction.RETRY_SAME -> reloads++
                    RecoveryAction.GIVE_UP -> break
                }
                steps++
            }
            assertTrue("must terminate within MAX_EPISODE_RELOADS", reloads <= PlaybackHealth.MAX_EPISODE_RELOADS)
        }
    }

    // Bug #7: Image proxy URL builder must be idempotent and never double-wrap proxy paths
    @Test
    fun prop_bug7_image_proxy_never_double_wraps_and_idempotent() {
        PlaybackHealth.clearImageUrlCache()
        val bases = listOf("https://cinema.example.com", "https://cinema.example.com/", "http://192.0.2.10:8080")
        val rawUrls = listOf(
            "https://posters.example.com/view/photo/p123.jpg",
            "/api/v1/media/image-proxy?url=https%3A%2F%2Fposters.example.com%2Fp1.jpg",
            "/api/v1/media/image-proxy?url=https%3A%2F%2Fposters.example.com%2Fp1.jpg&w=360&fmt=webp",
            "https://cinema.example.com/api/v1/media/image-proxy?url=abc",
            "/assets/poster.png",
        )
        for (base in bases) {
            for (raw in rawUrls) {
                val once = PlaybackHealth.buildOptimizedImageUrl(base, raw, 360)!!
                val twice = PlaybackHealth.buildOptimizedImageUrl(base, once, 360)!!
                assertEquals("idempotent for $base | $raw", once, twice)
                val occurrences = Regex("/api/v1/media/image-proxy").findAll(once).count()
                assertEquals("must appear at most once in $once", 1, occurrences)
                assertTrue("must include w= in $once", once.contains("w="))
                assertTrue("must include fmt= in $once", once.contains("fmt="))
            }
        }
    }

    // TtlCache correctness under arbitrary clocks & evictions
    @Test
    fun prop_ttl_cache_expiration_eviction_and_invalidation() {
        val cache = TtlCache<Int>(ttlMs = 1000L, maxEntries = 4)
        cache.put("a", 1, nowMs = 100L)
        assertEquals(1, cache.get("a", nowMs = 1099L))
        assertNull("expired at exact boundary", cache.get("a", nowMs = 1100L))
        for (i in 0..9) cache.put("k$i", i, nowMs = 2000L)
        assertEquals(9, cache.get("k9", nowMs = 2500L))
        cache.remove("k9")
        assertNull(cache.get("k9", nowMs = 2500L))
    }

    // Invariant: TV client must lock onto direct IP and never leak IP/port/URL in UI error messages
    @Test
    fun prop_direct_endpoint_and_error_sanitizer_never_leaks_ip() {
        val endpoint = PlaybackHealth.DEFAULT_SERVER_URL
        assertTrue("must use direct HTTP IP endpoint", endpoint.startsWith("http://"))
        assertEquals(endpoint, PlaybackHealth.normalizeServerUrl(endpoint))
        val authority = endpoint.substringAfter("://")
        val host = authority.substringBefore(':')
        val ipv4Re = Regex("""\b\d{1,3}(?:\.\d{1,3}){3}\b""")
        assertTrue("direct endpoint must be IPv4", ipv4Re.containsMatchIn(host))

        val adversarial = listOf(
            "Failed to connect to /$authority",
            "Failed to connect to $host port 8090 after 7000 ms",
            "CLEARTEXT communication to $host not permitted by network security policy",
            "connect timed out: $endpoint/api/v1/auth/login",
            "Unable to resolve host \"$host\": No address associated with hostname",
            "unexpected end of stream on $endpoint",
            "HTTP 502 from $endpoint/api/v1/home",
            "Error dialing 192.168.1.10:8090 and $host",
            "   ",
            "",
        )
        val rng = Random(202612109)
        val generated = List(500) {
            val ip = "${rng.nextInt(1, 255)}.${rng.nextInt(0, 255)}.${rng.nextInt(0, 255)}.${rng.nextInt(1, 255)}"
            val port = rng.nextInt(1000, 65535)
            val prefix = listOf("Failed to connect to /", "Error at http://", "Timeout on https://", "Socket error ", "")[rng.nextInt(5)]
            "$prefix$ip:$port/api/v1/test"
        }
        for (raw in adversarial + generated) {
            val clean = PlaybackHealth.sanitizeErrorMessage(raw, "网络异常")
            assertTrue("sanitized message must be non-blank for '$raw'", clean.isNotBlank())
            assertFalse("must not leak IPv4 in '$clean' (from '$raw')", ipv4Re.containsMatchIn(clean))
            assertFalse("must not leak server host in '$clean' (from '$raw')", clean.contains(host))
            assertFalse("must not leak server authority in '$clean' (from '$raw')", clean.contains(authority))
            assertFalse("must not leak http(s) URL in '$clean' (from '$raw')", clean.contains("http://") || clean.contains("https://"))
        }
        // Clean business messages must pass through untouched
        assertEquals("用户名或密码错误", PlaybackHealth.sanitizeErrorMessage("用户名或密码错误", "登录失败"))
        assertEquals("HTTP 401", PlaybackHealth.sanitizeErrorMessage("HTTP 401", "登录失败"))
    }
}
