package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Star
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.HomeResponse
import com.zhenflow.tv.data.model.MediaCard
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun HomeScreen(
    repo: ZhenFlowRepository,
    onOpenMedia: (String) -> Unit,
    onPlayItem: (mediaId: String, itemId: String, title: String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var home by remember { mutableStateOf<HomeResponse?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var focusedMedia by remember { mutableStateOf<MediaCard?>(null) }
    var pendingFocus by remember { mutableStateOf<MediaCard?>(null) }

    LaunchedEffect(pendingFocus) { pendingFocus?.let { delay(200); focusedMedia = it } }

    fun load(force: Boolean = false) {
        scope.launch {
            loading = true; error = null
            runCatching { repo.getHome(forceRefresh = force) }
                .onSuccess { resp -> home = resp; if (focusedMedia == null) focusedMedia = resp.hero ?: resp.sections.firstOrNull()?.items?.firstOrNull() }
                .onFailure { error = PlaybackHealth.sanitizeErrorMessage(it, "无法加载首页片库") }
            loading = false
        }
    }
    LaunchedEffect(Unit) { load() }

    if (loading && home == null) { TvLoadingView("正在加载 ZhenFlow 影院片库..."); return }
    if (error != null && home == null) { TvErrorView(error!!, { load(true) }); return }
    val data = home ?: return
    val hero = focusedMedia ?: data.hero ?: data.sections.firstOrNull()?.items?.firstOrNull()

    LazyColumn(Modifier.fillMaxSize().background(ZfColors.Obsidian), contentPadding = PaddingValues(bottom = 36.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        if (hero != null) {
            item(key = "hero") {
                Box(Modifier.fillMaxWidth().height(312.dp).padding(horizontal = 24.dp, vertical = 8.dp).clip(RoundedCornerShape(18.dp))) {
                    ResilientMediaImage(repo.apiClient, hero.backdropUrl ?: hero.posterUrl, hero.posterUrl, hero.title, 1280, ContentScale.Crop, Modifier.fillMaxSize())
                    Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to ZfColors.Obsidian.copy(0.94f), 0.5f to ZfColors.Obsidian.copy(0.7f), 1f to Color.Transparent)))
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Color.Transparent, 0.72f to ZfColors.Obsidian.copy(0.35f), 1f to ZfColors.Obsidian.copy(0.92f))))
                    Column(Modifier.align(Alignment.BottomStart).fillMaxWidth(0.66f).padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            hero.bestRating?.takeIf { it > 0 }?.let { r ->
                                Row(Modifier.clip(RoundedCornerShape(6.dp)).background(ZfColors.GoldSoft).padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.Star, null, tint = ZfColors.Gold, modifier = Modifier.size(13.dp))
                                    Spacer(Modifier.width(3.dp))
                                    Text("%.1f".format(r), color = ZfColors.Gold, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            hero.releaseYear?.let { TvBadge("$it", Color.White.copy(0.14f), Color.White) }
                            if (hero.quarkSourceCount > 0) TvBadge("夸克原画", ZfColors.EmeraldSoft, ZfColors.Emerald)
                            hero.genres.take(3).forEach { TvBadge(it, ZfColors.IndigoSoft, ZfColors.Indigo) }
                        }
                        Text(hero.title, style = ZfType.HeroTitle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (!hero.overview.isNullOrBlank()) Text(hero.overview, style = ZfType.Body.copy(color = ZfColors.TextPrimary.copy(0.85f)), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            TvActionButton("立即观看 / 选集", { onOpenMedia(hero.id) }, primary = true, icon = { Icon(Icons.Rounded.PlayArrow, null, modifier = Modifier.size(20.dp)) })
                            TvActionButton("影片详情", { onOpenMedia(hero.id) }, icon = { Icon(Icons.Rounded.Info, null, modifier = Modifier.size(18.dp)) })
                            TvActionButton("刷新首页", { load(true) }, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) })
                        }
                    }
                }
            }
        }

        if (data.continueWatching.isNotEmpty()) {
            item(key = "continue") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("继续观看", style = ZfType.SectionTitle, modifier = Modifier.padding(horizontal = 28.dp))
                    LazyRow(contentPadding = PaddingValues(horizontal = 28.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        items(data.continueWatching, key = { it.itemId }) { item ->
                            TvContinueCard(repo.apiClient, item, { onPlayItem(item.mediaId, item.itemId, item.title) })
                        }
                    }
                }
            }
        }

        if (data.watchlist.isNotEmpty()) {
            item(key = "wl") { MediaShelfRow("我的想看与追剧", "全端同步片单", data.watchlist, repo, onOpenMedia) { pendingFocus = it } }
        }
        items(data.sections.filter { it.items.isNotEmpty() }, key = { it.key }) { sec ->
            MediaShelfRow(sec.title, sec.subtitle, sec.items, repo, onOpenMedia) { pendingFocus = it }
        }
    }
}

@Composable
private fun MediaShelfRow(title: String, subtitle: String?, items: List<MediaCard>, repo: ZhenFlowRepository, onOpen: (String) -> Unit, onFocus: (MediaCard) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(Modifier.padding(horizontal = 28.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(title, style = ZfType.SectionTitle)
            if (!subtitle.isNullOrBlank()) Text(subtitle, style = ZfType.Caption)
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 28.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            items(items, key = { it.id }) { card -> TvPosterCard(repo.apiClient, card, { onOpen(card.id) }, { onFocus(card) }) }
        }
    }
}
