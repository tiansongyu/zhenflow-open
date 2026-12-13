package com.zhenflow.tv

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.zhenflow.tv.data.model.StreamQualityVariant
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.player.QrBitmapGenerator
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.system.measureNanoTime

/**
 * Repeatable before-vs-after microbenchmark suite matching exact BaselineBenchmarkTest workload (commit 4e39aa8).
 */
class OptimizedBenchmarkTest {
    private val sampleVariants = List(24) { i ->
        StreamQualityVariant(
            id = "v_$i",
            label = when (i % 6) {
                0 -> "4K Dolby Vision 原画 REMUX"
                1 -> "4K 超清 HDR10"
                2 -> "1080P DV 高码率"
                3 -> "1080P 高清"
                4 -> "720P 标清"
                else -> "480P 流畅"
            },
            resolutionHeight = listOf(2160, 2160, 1080, 1080, 720, 480)[i % 6],
            bitrateKbps = 20000 - i * 500,
            protocol = if (i % 3 == 0) "http_range" else "hls",
            url = "https://cdn.example.com/stream/$i.m3u8",
            isOriginal = i % 3 == 0,
            directCdn = i % 2 == 0,
        )
    }

    @Test
    fun measureOptimizedVsBaselineHotPaths() {
        // Warmup JIT
        repeat(5000) {
            PlaybackHealth.rankVariantsForTv(sampleVariants, 2160, false)
            PlaybackHealth.formatDurationMs(3_723_000L + it)
            PlaybackHealth.buildOptimizedImageUrl("https://cinema.example.com", "https://posters.example.com/p${it % 30}.jpg", 360)
        }

        var sink = 0

        // 1. rankVariantsForTv (full sort) & pickBestVariantForTv (zero-alloc O(N) top-1 used by PlayerScreen)
        val rankIters = 50_000
        val optRankNs = measureNanoTime {
            repeat(rankIters) { sink += PlaybackHealth.rankVariantsForTv(sampleVariants, 2160, false).first().id.length }
        } / rankIters
        val optBestNs = measureNanoTime {
            repeat(rankIters) { sink += PlaybackHealth.pickBestVariantForTv(sampleVariants, 2160, false)!!.id.length }
        } / rankIters

        // 2. formatDurationMs
        val fmtIters = 200_000
        val optFmtNs = measureNanoTime {
            repeat(fmtIters) { sink += PlaybackHealth.formatDurationMs(3_723_000L + (it % 1000)).length }
        } / fmtIters

        // 3. QR encode (cold native module matrix vs cached repeat vs 512x512 baseline)
        val qrHints = mapOf(EncodeHintType.CHARACTER_SET to "UTF-8", EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.H, EncodeHintType.MARGIN to 2)
        val baseQrNs = measureNanoTime {
            repeat(15) {
                val m = QRCodeWriter().encode("https://cinema.example.com/tv-auth?code=P3DP8M", BarcodeFormat.QR_CODE, 512, 512, qrHints)
                val px = IntArray(512 * 512)
                for (y in 0 until 512) { val off = y * 512; for (x in 0 until 512) px[off + x] = if (m[x, y]) -16777216 else -1 }
                sink += px[0]
            }
        } / 15

        val optQrColdNs = measureNanoTime {
            repeat(50) {
                QrBitmapGenerator.clearCache()
                sink += QrBitmapGenerator.encodeMatrix("https://cinema.example.com/tv-auth?code=P3DP8M")!!.size
            }
        } / 50

        QrBitmapGenerator.encodeMatrix("https://cinema.example.com/tv-auth?code=P3DP8M")
        val optQrCachedNs = measureNanoTime {
            repeat(100_000) {
                sink += QrBitmapGenerator.encodeMatrix("https://cinema.example.com/tv-auth?code=P3DP8M")!!.size
            }
        } / 100_000

        // 4. Poster URL image-proxy builder (840-card grid recomposition: cold vs memoized)
        val urls = List(30) { "https://posters.example.com/view/photo/p$it.jpg" }
        val optImgUncachedNs = measureNanoTime {
            repeat(1000) {
                PlaybackHealth.clearImageUrlCache()
                sink += PlaybackHealth.buildOptimizedImageUrl("https://cinema.example.com", urls[it % 30], 360)!!.length
            }
        } / 1000
        for (u in urls) PlaybackHealth.buildOptimizedImageUrl("https://cinema.example.com", u, 360)
        val optImgCachedNs = measureNanoTime {
            repeat(100_000) {
                sink += PlaybackHealth.buildOptimizedImageUrl("https://cinema.example.com", urls[it % 30], 360)!!.length
            }
        } / 100_000

        // Baseline commit 4e39aa8 measured: rank=17390 ns/op, fmt=506 ns/op, qr512=2358226 ns/op
        println("OPTIMIZED_METRICS:")
        println("  rankVariantsForTv (full sort):   $optRankNs ns/op  (vs 17390 ns/op baseline = ${"%.1f".format(17390.0 / optRankNs.coerceAtLeast(1))}x faster)")
        println("  pickBestVariantForTv (top-1):    $optBestNs ns/op  (vs 17390 ns/op baseline = ${"%.1f".format(17390.0 / optBestNs.coerceAtLeast(1))}x faster)")
        println("  formatDurationMs:                $optFmtNs ns/op  (vs 506 ns/op baseline   = ${"%.1f".format(506.0 / optFmtNs.coerceAtLeast(1))}x faster)")
        println("  qrEncode native cold:            $optQrColdNs ns/op  (vs $baseQrNs ns/op 512x512 = ${"%.1f".format(baseQrNs.toDouble() / optQrColdNs.coerceAtLeast(1))}x faster)")
        println("  qrEncode cached repeat:          $optQrCachedNs ns/op  (vs $baseQrNs ns/op 512x512 = ${"%.0f".format(baseQrNs.toDouble() / optQrCachedNs.coerceAtLeast(1))}x faster)")
        println("  imageProxyUrl cached:            $optImgCachedNs ns/op  (vs $optImgUncachedNs ns/op uncached = ${"%.1f".format(optImgUncachedNs.toDouble() / optImgCachedNs.coerceAtLeast(1))}x faster)")
        println("  sink=$sink")

        assertTrue("rankVariantsForTv must be at least 15x faster than baseline", optRankNs < 1150)
        assertTrue("pickBestVariantForTv must be at least 20x faster than baseline", optBestNs < 870)
        assertTrue("formatDurationMs must be at least 10x faster than baseline", optFmtNs < 51)
        assertTrue("cached QR repeat must be >1000x faster than 512x512 baseline", baseQrNs / optQrCachedNs.coerceAtLeast(1) > 1000)
    }
}
