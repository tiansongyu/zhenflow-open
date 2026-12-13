package com.zhenflow.tv

import com.zhenflow.tv.data.model.MediaSourceDto
import com.zhenflow.tv.data.model.StreamQualityVariant
import com.zhenflow.tv.player.PlaybackHealth
import org.junit.Assert.*
import org.junit.Test

class PlaybackHealthTest {

    @Test
    fun watchHistoryThresholdRejectsZeroAndShortOpens() {
        assertFalse(PlaybackHealth.shouldCommitWatchHistory(0L, 2_700_000L))
        assertFalse(PlaybackHealth.shouldCommitWatchHistory(7_999L, 2_700_000L))
        assertTrue(PlaybackHealth.shouldCommitWatchHistory(8_000L, 2_700_000L))
        // Short clip (< 80s): requires >= 3s and >= 10%
        assertFalse(PlaybackHealth.shouldCommitWatchHistory(2_000L, 40_000L))
        assertTrue(PlaybackHealth.shouldCommitWatchHistory(5_000L, 40_000L))
    }

    @Test
    fun rankVariantsPrefersQuarkTvDirectCdnAndAvoidsUnsupportedDolbyVision() {
        val variants = listOf(
            StreamQualityVariant("proxy_4k", "4K 代理", 2160, 12000, "hls", "https://proxy/4k.m3u8", false, directCdn = false),
            StreamQualityVariant("tv_dv", "4K Dolby Vision 原画", 2160, 20000, "http_range", "https://cdn/dv.mkv", true, directCdn = true),
            StreamQualityVariant("tv_4k_hls", "4K 超清", 2160, 14000, "hls", "https://cdn/4k.m3u8", false, directCdn = true),
            StreamQualityVariant("tv_1080", "1080P 高清", 1080, 6000, "hls", "https://cdn/1080.m3u8", false, directCdn = true),
        )

        val rankedNoDv = PlaybackHealth.rankVariantsForTv(variants, maxHeight = 2160, supportsDolbyVision = false)
        assertEquals("tv_4k_hls", rankedNoDv.first().id)

        val ranked1080Only = PlaybackHealth.rankVariantsForTv(variants, maxHeight = 1080, supportsDolbyVision = false)
        assertEquals("tv_1080", ranked1080Only.first().id)
    }

    @Test
    fun recoveryStateMachineRespectsReloadBudgetAndBlackScreenFastPath() {
        assertEquals(
            PlaybackHealth.RecoveryAction.SWITCH_VARIANT,
            PlaybackHealth.decideRecovery(reloadCount = 0, hasNextVariant = true, hasNextSource = true, isBlackScreen = true),
        )
        assertEquals(
            PlaybackHealth.RecoveryAction.RETRY_SAME,
            PlaybackHealth.decideRecovery(reloadCount = 0, hasNextVariant = true, hasNextSource = true, isBlackScreen = false),
        )
        assertEquals(
            PlaybackHealth.RecoveryAction.SWITCH_SOURCE,
            PlaybackHealth.decideRecovery(reloadCount = 1, hasNextVariant = false, hasNextSource = true, isBlackScreen = false),
        )
        assertEquals(
            PlaybackHealth.RecoveryAction.GIVE_UP,
            PlaybackHealth.decideRecovery(reloadCount = PlaybackHealth.MAX_EPISODE_RELOADS, hasNextVariant = true, hasNextSource = true, isBlackScreen = false),
        )
    }

    @Test
    fun fallbackSourceSkipsTriedIds() {
        val s1 = MediaSourceDto(id = "s1", playableItemId = "i1")
        val s2 = MediaSourceDto(id = "s2", playableItemId = "i1")
        assertEquals("s2", PlaybackHealth.pickNextFallbackSource(listOf(s1, s2), setOf("s1"))?.id)
        assertNull(PlaybackHealth.pickNextFallbackSource(listOf(s1, s2), setOf("s1", "s2")))
    }

    @Test
    fun formattersProduceReadableStrings() {
        assertEquals("05:09", PlaybackHealth.formatDurationMs(309_000L))
        assertEquals("1:02:03", PlaybackHealth.formatDurationMs(3_723_000L))
        assertEquals("1.50 GB", PlaybackHealth.formatFileSize((1.5 * 1024 * 1024 * 1024).toLong()))
        assertEquals("256 MB", PlaybackHealth.formatFileSize(256L * 1024 * 1024))
    }
}
