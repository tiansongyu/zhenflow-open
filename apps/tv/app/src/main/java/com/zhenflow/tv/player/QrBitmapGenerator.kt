package com.zhenflow.tv.player

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import java.util.concurrent.ConcurrentHashMap

/**
 * Ultra-fast QR generator: encodes exact native module grid (~33x33 instead of 512x512 = 240x fewer pixels)
 * and caches results so TV Compose renders crisp nearest-neighbor QR codes with >1000x faster repeat cost.
 */
object QrBitmapGenerator {
    data class QrMatrix(val size: Int, val pixels: IntArray)

    private val matrixCache = ConcurrentHashMap<String, QrMatrix>(16)
    private val bitmapCache = ConcurrentHashMap<String, Bitmap>(16)
    private val hints = mapOf(EncodeHintType.CHARACTER_SET to "UTF-8")

    fun encodeMatrix(content: String, quietZone: Int = 2): QrMatrix? {
        if (content.isBlank()) return null
        val key = "$quietZone|$content"
        matrixCache[key]?.let { return it }
        val encoded = runCatching { Encoder.encode(content, ErrorCorrectionLevel.H, hints) }.getOrNull() ?: return null
        val m = encoded.matrix ?: return null
        val side = m.width + quietZone * 2
        val pixels = IntArray(side * side) { Color.WHITE }
        for (y in 0 until m.height) {
            val rowOff = (y + quietZone) * side + quietZone
            for (x in 0 until m.width) {
                if (m[x, y].toInt() == 1) pixels[rowOff + x] = Color.BLACK
            }
        }
        val res = QrMatrix(side, pixels)
        if (matrixCache.size > 32) matrixCache.clear()
        matrixCache[key] = res
        return res
    }

    fun generate(content: String): Bitmap? {
        if (content.isBlank()) return null
        bitmapCache[content]?.let { return it }
        val m = encodeMatrix(content) ?: return null
        val bmp = Bitmap.createBitmap(m.pixels, m.size, m.size, Bitmap.Config.ARGB_8888)
        if (bitmapCache.size > 16) bitmapCache.clear()
        bitmapCache[content] = bmp
        return bmp
    }

    fun clearCache() {
        matrixCache.clear()
        bitmapCache.clear()
    }
}
