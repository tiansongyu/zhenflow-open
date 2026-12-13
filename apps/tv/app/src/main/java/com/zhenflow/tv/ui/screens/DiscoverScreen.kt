package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.MediaCard
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.launch

@Composable
fun DiscoverScreen(repo: ZhenFlowRepository, onOpenMedia: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val categories = listOf("all" to "全部", "movie" to "电影", "series" to "剧集", "anime" to "动漫", "variety" to "综艺", "documentary" to "纪录片")
    val regions = listOf("all" to "全部地区", "CN" to "大陆", "HK" to "香港", "TW" to "台湾", "JP" to "日本", "KR" to "韩国", "US" to "欧美")
    val genres = listOf("all" to "全部类型", "剧情" to "剧情", "喜剧" to "喜剧", "动作" to "动作", "科幻" to "科幻", "悬疑" to "悬疑", "犯罪" to "犯罪", "爱情" to "爱情", "奇幻" to "奇幻", "动画" to "动画", "惊悚" to "惊悚")
    val years = listOf("all" to "全部年代", "2026" to "2026", "2025" to "2025", "2024" to "2024", "2023" to "2023", "2020s" to "2020s", "2010s" to "2010s", "classic" to "经典")
    val sorts = listOf("popular" to "热门优先", "rating" to "豆瓣高分", "newest" to "最新上映")

    var cat by remember { mutableStateOf("all") }
    var reg by remember { mutableStateOf("all") }
    var gen by remember { mutableStateOf("all") }
    var yr by remember { mutableStateOf("all") }
    var sort by remember { mutableStateOf("popular") }
    var playableOnly by remember { mutableStateOf(false) }

    var itemsList by remember { mutableStateOf<List<MediaCard>>(emptyList()) }
    var total by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun fetch(reset: Boolean) {
        scope.launch {
            if (reset) { loading = true; error = null } else loadingMore = true
            runCatching {
                repo.getCatalog(cat, reg, gen, yr, if (playableOnly) true else null, sort, 30, if (reset) 0 else itemsList.size)
            }.onSuccess { r ->
                total = r.total
                itemsList = if (reset) r.items else (itemsList + r.items).distinctBy { it.id }
            }.onFailure { if (reset) error = PlaybackHealth.sanitizeErrorMessage(it, "片库加载失败") }
            loading = false; loadingMore = false
        }
    }

    LaunchedEffect(cat, reg, gen, yr, sort, playableOnly) { fetch(true) }

    Column(Modifier.fillMaxSize().background(ZfColors.Obsidian).padding(top = 18.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 28.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("发现片库", style = ZfType.PageTitle)
                Text("共 $total 部影片", style = ZfType.Caption)
            }
            TvFilterPill(if (playableOnly) "✓ 仅看可直接播放" else "仅看可直接播放", playableOnly, { playableOnly = !playableOnly })
        }
        Spacer(Modifier.height(10.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterRibbon(categories, cat) { cat = it }
            FilterRibbon(regions, reg) { reg = it }
            FilterRibbon(genres, gen) { gen = it }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f).clipToBounds()) { FilterRibbon(years, yr) { yr = it } }
                Spacer(Modifier.width(12.dp))
                Row(Modifier.padding(end = 28.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    sorts.forEach { (k, l) -> TvFilterPill(l, sort == k, { sort = k }) }
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        when {
            loading && itemsList.isEmpty() -> TvLoadingView("正在筛选片库...")
            error != null && itemsList.isEmpty() -> TvErrorView(error!!, { fetch(true) })
            itemsList.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("当前筛选条件下暂无影片", style = ZfType.Body) }
            else -> LazyVerticalGrid(
                columns = GridCells.Fixed(5), contentPadding = PaddingValues(horizontal = 28.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp), modifier = Modifier.fillMaxSize(),
            ) {
                items(itemsList, key = { it.id }) { TvPosterCard(repo.apiClient, it, { onOpenMedia(it.id) }, cardWidth = 156.dp) }
                if (itemsList.size < total) {
                    item(span = { GridItemSpan(5) }) {
                        Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                            TvActionButton(if (loadingMore) "正在加载更多..." else "加载更多 (${itemsList.size} / $total)", { fetch(false) }, enabled = !loadingMore)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FilterRibbon(options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit) {
    LazyRow(contentPadding = PaddingValues(horizontal = 28.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(options, key = { it.first }) { (k, l) -> TvFilterPill(l, selected == k, { onSelect(k) }) }
    }
}
