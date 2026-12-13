package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Backspace
import androidx.compose.material.icons.rounded.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.MediaCard
import com.zhenflow.tv.data.model.PersonCard
import com.zhenflow.tv.data.model.SuggestItem
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun SearchScreen(
    repo: ZhenFlowRepository,
    initialQuery: String = "",
    onOpenMedia: (String) -> Unit,
    onVoiceSearchRequest: ((String) -> Unit) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val session by repo.session.collectAsState()
    val userId = session.user?.id ?: "guest"
    val history by repo.prefs.searchHistoryFlow(userId).collectAsState(initial = emptyList())

    var query by remember(initialQuery) { mutableStateOf(initialQuery) }
    var cat by remember { mutableStateOf("all") }
    var suggestions by remember { mutableStateOf<List<SuggestItem>>(emptyList()) }
    var results by remember { mutableStateOf<List<MediaCard>>(emptyList()) }
    var people by remember { mutableStateOf<List<PersonCard>>(emptyList()) }
    var total by remember { mutableIntStateOf(0) }
    var searching by remember { mutableStateOf(false) }

    val hotTags = listOf("狂飙", "肖申克的救赎", "黄石", "海贼王", "进击的巨人", "奥本海默", "三体", "繁花", "庆余年", "武林外传")
    val categories = listOf("all" to "全部", "movie" to "电影", "series" to "剧集", "anime" to "动漫", "variety" to "综艺", "documentary" to "纪录片")

    LaunchedEffect(query, cat) {
        val clean = query.trim()
        if (clean.isEmpty()) { suggestions = emptyList(); results = emptyList(); people = emptyList(); total = 0; return@LaunchedEffect }
        delay(240)
        searching = true
        runCatching { repo.searchSuggest(clean) }.onSuccess { suggestions = it }
        runCatching { repo.search(clean, cat) }.onSuccess { r ->
            results = r.items; people = r.people; total = r.total
            if (r.items.isNotEmpty() || clean.length >= 2) repo.prefs.addSearchHistory(userId, clean)
        }
        searching = false
    }

    Row(Modifier.fillMaxSize().background(ZfColors.Obsidian).padding(horizontal = 24.dp, vertical = 18.dp), horizontalArrangement = Arrangement.spacedBy(22.dp)) {
        // Left: Non-IME TV Query Display + A-Z/0-9 Pinyin Keyboard + Voice Search
        Column(Modifier.width(300.dp).fillMaxHeight().clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("搜索影片 / 演员", style = ZfType.SectionTitle)
            Text("支持拼音首字母（如 KB 搜《狂飙》）与语音", style = ZfType.Caption)
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(ZfColors.SurfaceElevated).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.Search, null, tint = ZfColors.Gold, modifier = Modifier.size(18.dp))
                Text(if (query.isEmpty()) "点下方字母或热搜（如 KB）" else "$query|", color = if (query.isEmpty()) ZfColors.TextMuted else Color.White, fontSize = 15.sp, fontWeight = if (query.isEmpty()) FontWeight.Normal else FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TvActionButton("退格", { if (query.isNotEmpty()) query = query.dropLast(1) }, Modifier.weight(1f), icon = { Icon(Icons.AutoMirrored.Rounded.Backspace, null, modifier = Modifier.size(16.dp)) })
                TvActionButton("清空", { query = "" }, Modifier.weight(1f), icon = { Icon(Icons.Rounded.Clear, null, modifier = Modifier.size(16.dp)) })
            }
            TvActionButton("语音搜索", { onVoiceSearchRequest { query = it } }, Modifier.fillMaxWidth(), primary = true, icon = { Icon(Icons.Rounded.Mic, null, modifier = Modifier.size(18.dp)) })

            val keys = remember { ('A'..'Z').map(Char::toString) + ('0'..'9').map(Char::toString) }
            LazyVerticalGrid(GridCells.Fixed(6), horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp), modifier = Modifier.weight(1f)) {
                items(keys, key = { it }) { ch ->
                    ZfSurface({ query += ch.lowercase() }, Modifier.height(38.dp), radius = 7.dp, focusedBg = ZfColors.Gold, focusedFg = Color.Black, focusedBorderColor = Color.White, focusedScale = 1.08f) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text(ch, fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                    }
                }
            }
        }

        // Right: History & Hot Tags OR Live Suggestions, People, & Results
        Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (query.isBlank()) {
                if (history.isNotEmpty()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("最近搜索", style = ZfType.SectionTitle)
                        TvActionButton("清空历史", { scope.launch { repo.prefs.clearSearchHistory(userId) } }, icon = { Icon(Icons.Rounded.DeleteOutline, null, modifier = Modifier.size(16.dp)) })
                    }
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(history, key = { it }) { TvFilterPill(it, false, { query = it }) }
                    }
                }
                Text("大家都在搜（遥控器一键直达）", style = ZfType.SectionTitle)
                LazyVerticalGrid(GridCells.Fixed(4), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.height(170.dp)) {
                    items(hotTags, key = { it }) { tag -> TvFilterPill("🔥 $tag", false, { query = tag }) }
                }
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f).clipToBounds()) {
                        items(categories, key = { it.first }) { (k, l) -> TvFilterPill(l, cat == k, { cat = k }) }
                    }
                    Spacer(Modifier.width(10.dp))
                    Text(if (searching) "搜索中..." else "找到 $total 条", style = ZfType.Caption.copy(color = ZfColors.Gold))
                }
                if (suggestions.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(suggestions.take(8), key = { it.id }) { s ->
                            TvFilterPill("${s.title}${s.releaseYear?.let { " ($it)" } ?: ""}", false, { onOpenMedia(s.id) })
                        }
                    }
                }
                if (people.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(people.take(8), key = { it.id }) { p ->
                            ZfSurface({ query = p.name }, radius = 10.dp) {
                                Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Icon(Icons.Rounded.Person, null, tint = ZfColors.Indigo, modifier = Modifier.size(18.dp))
                                    Column {
                                        Text(p.name, style = ZfType.CardTitle, maxLines = 1)
                                        if (p.knownFor.isNotEmpty()) Text(p.knownFor.take(2).joinToString(" / "), style = ZfType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                }
                when {
                    searching && results.isEmpty() -> TvLoadingView("正在全库检索「$query」...")
                    results.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("未找到与「$query」匹配的影片", style = ZfType.Body) }
                    else -> LazyVerticalGrid(GridCells.Fixed(4), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(18.dp), contentPadding = PaddingValues(bottom = 24.dp), modifier = Modifier.weight(1f)) {
                        items(results, key = { it.id }) { TvPosterCard(repo.apiClient, it, { onOpenMedia(it.id) }, cardWidth = 136.dp) }
                    }
                }
            }
        }
    }
}
