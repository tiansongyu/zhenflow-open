package com.zhenflow.tv.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.tv.material3.*
import coil3.compose.SubcomposeAsyncImage
import com.zhenflow.tv.data.model.*
import com.zhenflow.tv.data.network.ApiClient
import com.zhenflow.tv.player.*
import com.zhenflow.tv.ui.theme.*

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun ZfSurface(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    radius: Dp = 10.dp,
    bg: Color = ZfColors.SurfaceElevated,
    fg: Color = ZfColors.TextPrimary,
    focusedBg: Color = ZfColors.SurfaceFocused,
    focusedFg: Color = Color.White,
    borderColor: Color = ZfColors.BorderSubtle,
    focusedBorderColor: Color = ZfColors.Gold,
    focusedScale: Float = 1.05f,
    content: @Composable BoxScope.() -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier,
        shape = ClickableSurfaceDefaults.shape(RoundedCornerShape(radius)),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = bg, contentColor = fg,
            focusedContainerColor = focusedBg, focusedContentColor = focusedFg,
        ),
        border = ClickableSurfaceDefaults.border(
            border = Border(BorderStroke(1.dp, borderColor)),
            focusedBorder = Border(BorderStroke(2.5.dp, focusedBorderColor)),
        ),
        scale = ClickableSurfaceDefaults.scale(focusedScale = focusedScale),
        content = content,
    )
}

@Composable
fun ResilientMediaImage(
    apiClient: ApiClient,
    primaryUrl: String?,
    fallbackUrl: String? = null,
    title: String,
    widthPx: Int = 360,
    contentScale: ContentScale = ContentScale.Crop,
    modifier: Modifier = Modifier,
) {
    val candidates = remember(primaryUrl, fallbackUrl, widthPx, apiClient.currentBaseUrl) {
        buildList {
            apiClient.buildOptimizedImageUrl(primaryUrl, widthPx)?.let(::add)
            apiClient.resolveUrl(primaryUrl)?.let { if (it !in this) add(it) }
            apiClient.buildOptimizedImageUrl(fallbackUrl, widthPx)?.let { if (it !in this) add(it) }
            apiClient.resolveUrl(fallbackUrl)?.let { if (it !in this) add(it) }
        }
    }
    var idx by remember(candidates) { mutableIntStateOf(0) }
    val currentUrl = candidates.getOrNull(idx)
    if (currentUrl == null) {
        TypographyPosterFallback(title, modifier)
    } else {
        SubcomposeAsyncImage(
            model = currentUrl, contentDescription = title, contentScale = contentScale, modifier = modifier,
            loading = { Box(Modifier.fillMaxSize().background(ZfColors.SurfaceElevated)) },
            error = {
                LaunchedEffect(currentUrl) { idx = if (idx + 1 < candidates.size) idx + 1 else candidates.size }
                TypographyPosterFallback(title, Modifier.fillMaxSize())
            },
        )
    }
}

@Composable
fun TypographyPosterFallback(title: String, modifier: Modifier = Modifier) {
    val palette = remember(title) {
        val p = listOf(
            listOf(Color(0xFF1E293B), Color(0xFF0F172A)), listOf(Color(0xFF2E1A47), Color(0xFF111827)),
            listOf(Color(0xFF1B3A4B), Color(0xFF0B132B)), listOf(Color(0xFF3B1F2B), Color(0xFF12121A)),
        )
        p[(title.hashCode() and 0x7fffffff) % p.size]
    }
    Box(modifier.background(Brush.linearGradient(palette)).padding(10.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Rounded.BrokenImage, null, tint = ZfColors.Gold.copy(alpha = 0.45f), modifier = Modifier.size(20.dp))
            Spacer(Modifier.height(6.dp))
            Text(title, style = ZfType.CardTitle.copy(fontSize = 13.sp), textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun TvActionButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    destructive: Boolean = false,
    enabled: Boolean = true,
    icon: (@Composable () -> Unit)? = null,
) {
    ZfSurface(
        onClick = { if (enabled) onClick() }, modifier = modifier, radius = 10.dp, focusedScale = 1.04f,
        bg = when { !enabled -> ZfColors.SurfaceElevated.copy(alpha = 0.5f); primary -> ZfColors.Gold; destructive -> ZfColors.RoseSoft; else -> ZfColors.SurfaceElevated },
        fg = when { !enabled -> ZfColors.TextMuted; primary -> Color.Black; destructive -> ZfColors.Rose; else -> ZfColors.TextPrimary },
        focusedBg = when { primary -> Color(0xFFFFBC47); destructive -> ZfColors.Rose; else -> ZfColors.SurfaceFocused },
        focusedFg = if (primary) Color.Black else Color.White,
        borderColor = if (primary) Color.Transparent else ZfColors.BorderSubtle,
        focusedBorderColor = if (destructive) Color.White else ZfColors.Gold,
    ) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            icon?.invoke()
            Text(text, fontWeight = if (primary) FontWeight.Bold else FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun TvFilterPill(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    ZfSurface(
        onClick = onClick, modifier = modifier, radius = 20.dp, focusedScale = 1.05f,
        bg = if (selected) ZfColors.GoldSoft else ZfColors.SurfaceElevated,
        fg = if (selected) ZfColors.Gold else ZfColors.TextSecondary,
        focusedBg = if (selected) ZfColors.Gold else ZfColors.SurfaceFocused,
        focusedFg = if (selected) Color.Black else Color.White,
        borderColor = if (selected) ZfColors.Gold.copy(alpha = 0.55f) else ZfColors.BorderSubtle,
    ) {
        Text(label, fontSize = 13.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp), maxLines = 1)
    }
}

@Composable
fun TvPosterCard(
    apiClient: ApiClient,
    media: MediaCard,
    onClick: () -> Unit,
    onFocused: (() -> Unit)? = null,
    cardWidth: Dp = 148.dp,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    Column(modifier.width(cardWidth)) {
        ZfSurface(
            onClick = onClick, radius = 12.dp, focusedScale = 1.06f,
            modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f).onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocused?.invoke() },
        ) {
            Box(Modifier.fillMaxSize()) {
                ResilientMediaImage(apiClient, media.posterUrl, media.backdropUrl, media.title, 320, modifier = Modifier.fillMaxSize())
                media.bestRating?.takeIf { it > 0.0 }?.let { r ->
                    Row(Modifier.align(Alignment.TopEnd).padding(6.dp).clip(RoundedCornerShape(6.dp)).background(Color.Black.copy(alpha = 0.78f)).padding(horizontal = 6.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Star, null, tint = ZfColors.Gold, modifier = Modifier.size(11.dp))
                        Spacer(Modifier.width(2.dp))
                        Text("%.1f".format(r), color = ZfColors.Gold, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                }
                if (media.quarkSourceCount > 0) {
                    Text("4K/夸克", color = ZfColors.Emerald, fontSize = 10.sp, fontWeight = FontWeight.Bold,
                        modifier = Modifier.align(Alignment.TopStart).padding(6.dp).clip(RoundedCornerShape(5.dp)).background(Color.Black.copy(alpha = 0.78f)).padding(horizontal = 5.dp, vertical = 2.dp))
                }
            }
        }
        Spacer(Modifier.height(7.dp))
        Text(media.title, style = ZfType.CardTitle.copy(color = if (focused) ZfColors.Gold else ZfColors.TextPrimary), maxLines = 1, overflow = TextOverflow.Ellipsis)
        val sub = listOfNotNull(media.releaseYear?.toString(), if (media.kind == "series" && media.mainEpisodeCount > 0) "共${media.mainEpisodeCount}集" else media.genres.firstOrNull()).joinToString(" · ")
        if (sub.isNotEmpty()) Text(sub, style = ZfType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun TvContinueCard(apiClient: ApiClient, item: ContinueWatchingItem, onClick: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    Column(modifier.width(246.dp)) {
        ZfSurface(
            onClick = onClick, radius = 12.dp, focusedScale = 1.05f,
            modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f).onFocusChanged { focused = it.isFocused },
        ) {
            Box(Modifier.fillMaxSize()) {
                ResilientMediaImage(apiClient, item.stillUrl ?: item.backdropUrl ?: item.posterUrl, item.posterUrl, item.title, 480, modifier = Modifier.fillMaxSize())
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.8f)))))
                Box(Modifier.align(Alignment.Center).size(40.dp).clip(RoundedCornerShape(20.dp)).background(if (focused) ZfColors.Gold else Color.Black.copy(alpha = 0.65f)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.PlayArrow, null, tint = if (focused) Color.Black else Color.White, modifier = Modifier.size(24.dp))
                }
                Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
                    val label = if (item.kind == "series") "S%02d·E%02d · %s".format(item.seasonNumber, item.episodeNumber, PlaybackHealth.formatDurationMs(item.positionMs))
                    else "续播至 ${PlaybackHealth.formatDurationMs(item.positionMs)}"
                    Text(label, color = ZfColors.Gold, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(4.dp))
                    LinearProgressIndicator(progress = { (item.progressPercent / 100.0).toFloat().coerceIn(0.02f, 1f) }, modifier = Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)), color = ZfColors.Gold, trackColor = Color.White.copy(alpha = 0.25f))
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(item.title, style = ZfType.CardTitle.copy(color = if (focused) ZfColors.Gold else ZfColors.TextPrimary), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun QrCodeCard(content: String, title: String, subtitle: String, shortCode: String? = null, sizeDp: Dp = 160.dp, modifier: Modifier = Modifier) {
    val bitmap = remember(content) { QrBitmapGenerator.generate(content) }
    Column(modifier.clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceElevated).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, style = ZfType.SectionTitle.copy(fontSize = 16.sp))
        Spacer(Modifier.height(4.dp))
        Text(subtitle, style = ZfType.Caption.copy(color = ZfColors.TextSecondary), textAlign = TextAlign.Center)
        Spacer(Modifier.height(12.dp))
        Box(Modifier.size(sizeDp).clip(RoundedCornerShape(12.dp)).background(Color.White).padding(8.dp), contentAlignment = Alignment.Center) {
            if (bitmap != null) {
                Image(bitmap = bitmap.asImageBitmap(), contentDescription = title, filterQuality = FilterQuality.None, modifier = Modifier.fillMaxSize())
            } else {
                CircularProgressIndicator(color = ZfColors.Gold, modifier = Modifier.size(28.dp))
            }
        }
        if (!shortCode.isNullOrBlank()) {
            Spacer(Modifier.height(10.dp))
            Text("授权码  $shortCode", color = ZfColors.Gold, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = 3.sp)
        }
    }
}

@Composable
fun TvLoadingView(message: String = "正在加载精彩内容...", modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = ZfColors.Gold, strokeWidth = 3.dp)
            Spacer(Modifier.height(12.dp))
            Text(message, style = ZfType.Body)
        }
    }
}

@Composable
fun TvErrorView(message: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
            Text("加载遇到问题", style = ZfType.SectionTitle.copy(color = ZfColors.Rose))
            Spacer(Modifier.height(8.dp))
            Text(message, style = ZfType.Body, textAlign = TextAlign.Center)
            Spacer(Modifier.height(16.dp))
            TvActionButton("重试", onRetry, primary = true, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) })
        }
    }
}

@Composable
fun TvBadge(text: String, bg: Color, fg: Color, modifier: Modifier = Modifier) {
    Text(text, color = fg, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = modifier.clip(RoundedCornerShape(6.dp)).background(bg).padding(horizontal = 8.dp, vertical = 3.dp), maxLines = 1)
}
