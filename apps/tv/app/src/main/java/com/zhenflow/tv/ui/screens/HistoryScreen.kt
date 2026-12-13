package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.WatchHistoryEntry
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.launch

@Composable
fun HistoryScreen(
    repo: ZhenFlowRepository,
    onOpenMedia: (String) -> Unit,
    onPlayItem: (mediaId: String, itemId: String, title: String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var history by remember { mutableStateOf<List<WatchHistoryEntry>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    fun load() = scope.launch {
        loading = true; error = null
        runCatching { repo.getHistory(60) }.onSuccess { history = it }.onFailure { error = PlaybackHealth.sanitizeErrorMessage(it, "无法加载观影历史") }
        loading = false
    }
    LaunchedEffect(Unit) { load() }

    Column(Modifier.fillMaxSize().background(ZfColors.Obsidian).padding(horizontal = 28.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("观影历史（全端实时同步）", style = ZfType.PageTitle)
            TvActionButton("刷新", ::load, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) })
        }
        when {
            loading && history.isEmpty() -> TvLoadingView("正在同步观影记录...")
            error != null && history.isEmpty() -> TvErrorView(error!!, ::load)
            history.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("暂无观影记录，快去首页挑一部好片吧", style = ZfType.Body) }
            else -> LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp), contentPadding = PaddingValues(bottom = 32.dp), modifier = Modifier.fillMaxSize()) {
                items(history, key = { it.id }) { e ->
                    val ratio = if ((e.durationMs ?: 0L) > 0L) (e.positionMs.toFloat() / e.durationMs!!.toFloat()).coerceIn(0f, 1f) else 0f
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(ZfColors.SurfaceDark).padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        ZfSurface({ onPlayItem(e.mediaId, e.itemId, e.mediaTitle) }, Modifier.weight(1f)) {
                            Row(Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                                Box(Modifier.width(62.dp).aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp))) {
                                    ResilientMediaImage(repo.apiClient, e.posterUrl, title = e.mediaTitle, widthPx = 180, modifier = Modifier.fillMaxSize())
                                }
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Text(e.mediaTitle, style = ZfType.SectionTitle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        TvBadge(when (e.deviceType) { "android_tv" -> "电视"; "web" -> "网页"; "desktop_native" -> "桌面"; else -> "同步设备" }, ZfColors.IndigoSoft, ZfColors.Indigo)
                                    }
                                    val ep = if (e.kind == "series") "S%02d·E%02d · 已看到 %s".format(e.seasonNumber, e.episodeNumber, PlaybackHealth.formatDurationMs(e.positionMs))
                                    else "已看到 ${PlaybackHealth.formatDurationMs(e.positionMs)}"
                                    Text(ep, style = ZfType.Body)
                                    if (ratio > 0f) LinearProgressIndicator(progress = { ratio }, modifier = Modifier.fillMaxWidth(0.75f).height(4.dp).clip(RoundedCornerShape(2.dp)), color = ZfColors.Gold, trackColor = Color.White.copy(0.16f))
                                }
                                Icon(Icons.Rounded.PlayArrow, null, tint = ZfColors.Gold, modifier = Modifier.size(26.dp))
                            }
                        }
                        TvActionButton("详情", { onOpenMedia(e.mediaId) }, icon = { Icon(Icons.Rounded.Info, null, modifier = Modifier.size(16.dp)) })
                        TvActionButton("删除", { scope.launch { runCatching { repo.deleteHistory(e.id) }.onSuccess { history = history.filterNot { it.id == e.id } } } }, destructive = true, icon = { Icon(Icons.Rounded.DeleteOutline, null, modifier = Modifier.size(16.dp)) })
                    }
                }
            }
        }
    }
}
