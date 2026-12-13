package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.MediaCard
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.launch

@Composable
fun WatchlistScreen(repo: ZhenFlowRepository, onOpenMedia: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var entries by remember { mutableStateOf<List<Pair<MediaCard, String>>>(emptyList()) }
    var tab by remember { mutableStateOf("all") }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    fun load() = scope.launch {
        loading = true; error = null
        runCatching { repo.getWatchlist() }.onSuccess { entries = it }.onFailure { error = PlaybackHealth.sanitizeErrorMessage(it, "无法加载我的片单") }
        loading = false
    }
    LaunchedEffect(Unit) { load() }

    val filtered = remember(entries, tab) { if (tab == "all") entries else entries.filter { it.second == tab } }

    Column(Modifier.fillMaxSize().background(ZfColors.Obsidian).padding(horizontal = 28.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("我的片单（全端同步）", style = ZfType.PageTitle)
            TvActionButton("刷新", ::load, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) })
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            listOf("all" to "全部 (${entries.size})", "want_to_watch" to "想看 (${entries.count { it.second == "want_to_watch" }})",
                "watching" to "在看 (${entries.count { it.second == "watching" }})", "watched" to "看过 (${entries.count { it.second == "watched" }})")
                .forEach { (k, l) -> TvFilterPill(l, tab == k, { tab = k }) }
        }
        when {
            loading && entries.isEmpty() -> TvLoadingView("正在同步片单...")
            error != null && entries.isEmpty() -> TvErrorView(error!!, ::load)
            filtered.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("当前分类暂无收藏影片，可在详情页一键加入想看", style = ZfType.Body) }
            else -> LazyVerticalGrid(GridCells.Fixed(5), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp), contentPadding = PaddingValues(vertical = 8.dp), modifier = Modifier.fillMaxSize()) {
                items(filtered, key = { it.first.id }) { (card, _) -> TvPosterCard(repo.apiClient, card, { onOpenMedia(card.id) }, cardWidth = 156.dp) }
            }
        }
    }
}
