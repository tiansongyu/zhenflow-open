package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.*
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun MediaDetailScreen(
    repo: ZhenFlowRepository,
    mediaId: String,
    onBack: () -> Unit,
    onPlay: (mediaId: String, itemId: String, sourceId: String?, title: String) -> Unit,
    onSearchPerson: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var detail by remember { mutableStateOf<MediaDetail?>(null) }
    var itemsResp by remember { mutableStateOf<MediaItemsResponse?>(null) }
    var selectedSeason by remember { mutableIntStateOf(1) }
    var currentPage by remember { mutableIntStateOf(1) }
    var sortOrder by remember { mutableStateOf("asc") }
    var activeItemId by remember { mutableStateOf<String?>(null) }
    var sourcesResp by remember { mutableStateOf<ItemSourcesResponse?>(null) }
    var loading by remember { mutableStateOf(true) }
    var loadingSources by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var toastMsg by remember { mutableStateOf<String?>(null) }
    val playFocus = remember { FocusRequester() }

    fun loadSources(itemId: String, refresh: Boolean = false) = scope.launch {
        loadingSources = true
        runCatching { repo.getItemSources(itemId, refresh) }.onSuccess { sourcesResp = it }
        loadingSources = false
    }

    fun loadEpisodes(season: Int, page: Int, order: String) = scope.launch {
        runCatching { repo.getMediaItems(mediaId, season, page, 50, order) }.onSuccess { resp ->
            itemsResp = resp
            if (activeItemId == null) {
                val id = detail?.continueState?.itemId ?: detail?.defaultItemId ?: resp.seasons.firstOrNull()?.items?.firstOrNull()?.id
                if (id != null) { activeItemId = id; loadSources(id) }
            }
        }
    }

    fun loadAll() = scope.launch {
        loading = true; error = null
        runCatching { repo.getMediaDetail(mediaId) }.onSuccess { d ->
            detail = d
            val initSeason = d.continueState?.seasonNumber ?: 1
            selectedSeason = initSeason
            val targetItem = d.continueState?.itemId ?: d.defaultItemId
            activeItemId = targetItem
            val epResp = runCatching { repo.getMediaItems(mediaId, initSeason, 1, 50, sortOrder, targetItem) }.getOrNull()
            itemsResp = epResp
            epResp?.pagination?.let { selectedSeason = it.seasonNumber; currentPage = it.page }
            val resolvedItem = targetItem ?: epResp?.seasons?.firstOrNull()?.items?.firstOrNull()?.id
            if (resolvedItem != null) { activeItemId = resolvedItem; loadSources(resolvedItem) }
        }.onFailure { error = PlaybackHealth.sanitizeErrorMessage(it, "无法加载影片详情") }
        loading = false
    }

    LaunchedEffect(mediaId) { loadAll() }
    LaunchedEffect(detail?.id) { if (detail != null) { delay(120); runCatching { playFocus.requestFocus() } } }
    LaunchedEffect(toastMsg) { if (toastMsg != null) { delay(2400); toastMsg = null } }

    if (loading && detail == null) { TvLoadingView("正在加载影片详情与片源..."); return }
    if (error != null && detail == null) { TvErrorView(error!!, ::loadAll); return }

    val d = detail ?: return
    val cont = d.continueState
    val playItemId = cont?.itemId ?: activeItemId ?: d.defaultItemId
    val playLabel = when {
        cont != null && d.kind == "series" -> "继续播放 S%02d·E%02d".format(cont.seasonNumber, cont.episodeNumber)
        cont != null -> "继续播放 (${PlaybackHealth.formatDurationMs(cont.positionMs)})"
        else -> "立即播放"
    }
    val episodes = (itemsResp?.seasons?.firstOrNull { it.seasonNumber == selectedSeason } ?: itemsResp?.seasons?.firstOrNull())?.items.orEmpty()

    Box(Modifier.fillMaxSize().background(ZfColors.Obsidian)) {
        ResilientMediaImage(repo.apiClient, d.backdropUrl ?: d.posterUrl, d.posterUrl, d.title, 1280, ContentScale.Crop, Modifier.fillMaxWidth().height(420.dp))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to ZfColors.Obsidian.copy(0.55f), 0.45f to ZfColors.Obsidian.copy(0.9f), 0.7f to ZfColors.Obsidian)))

        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 36.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            item(key = "header") {
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        TvActionButton("返回", onBack, icon = { Icon(Icons.AutoMirrored.Rounded.ArrowBack, null, modifier = Modifier.size(18.dp)) })
                        toastMsg?.let { TvBadge(it, ZfColors.GoldSoft, ZfColors.Gold) }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                        Box(Modifier.width(168.dp).aspectRatio(2f / 3f).clip(RoundedCornerShape(14.dp))) {
                            ResilientMediaImage(repo.apiClient, d.posterUrl, d.backdropUrl, d.title, 360, modifier = Modifier.fillMaxSize())
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(d.title, style = ZfType.HeroTitle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (!d.originalTitle.isNullOrBlank() && d.originalTitle != d.title) Text(d.originalTitle, style = ZfType.Caption.copy(fontSize = 13.sp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                d.doubanRating?.takeIf { it > 0 }?.let { TvBadge("豆瓣 %.1f".format(it), ZfColors.GoldSoft, ZfColors.Gold) }
                                d.imdbRating?.takeIf { it > 0 }?.let { TvBadge("IMDb %.1f".format(it), ZfColors.IndigoSoft, ZfColors.Indigo) }
                                d.releaseYear?.let { TvBadge("$it", ZfColors.SurfaceElevated, ZfColors.TextPrimary) }
                                d.runtimeMinutes?.let { TvBadge("${it}分钟", ZfColors.SurfaceElevated, ZfColors.TextSecondary) }
                                if (d.kind == "series" && d.mainEpisodeCount > 0) TvBadge("共${d.mainEpisodeCount}集", ZfColors.EmeraldSoft, ZfColors.Emerald)
                                d.genres.take(4).forEach { TvBadge(it, ZfColors.SurfaceElevated, ZfColors.TextSecondary) }
                            }
                            if (!d.overview.isNullOrBlank()) Text(d.overview, style = ZfType.Body.copy(color = ZfColors.TextPrimary.copy(0.88f)), maxLines = 4, overflow = TextOverflow.Ellipsis)
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                TvActionButton(
                                    playLabel, { playItemId?.let { onPlay(mediaId, it, sourcesResp?.preferredSourceId, d.title) } },
                                    Modifier.focusRequester(playFocus), primary = true, enabled = playItemId != null,
                                    icon = { Icon(Icons.Rounded.PlayArrow, null, modifier = Modifier.size(20.dp)) },
                                )
                                val wlLabel = when (d.watchlistStatus) { "want_to_watch" -> "✓ 想看"; "watching" -> "✓ 在看"; "watched" -> "✓ 看过"; else -> "加入想看" }
                                TvActionButton(wlLabel, {
                                    scope.launch {
                                        val next = when (d.watchlistStatus) { null -> "want_to_watch"; "want_to_watch" -> "watching"; "watching" -> "watched"; else -> null }
                                        runCatching { if (next == null) repo.removeWatchlist(d.id) else repo.upsertWatchlist(d.id, next) }
                                            .onSuccess { detail = d.copy(watchlistStatus = next); toastMsg = if (next == null) "已移除片单" else "已同步片单" }
                                    }
                                }, icon = { Icon(if (d.watchlistStatus != null) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder, null, modifier = Modifier.size(18.dp)) })
                                TvActionButton(if (loadingSources) "正在探测片源..." else "刷新/补全片源", { activeItemId?.let { loadSources(it, true) } }, enabled = !loadingSources && activeItemId != null, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) })
                            }
                        }
                    }
                }
            }

            // Source Dock (Quark + Standard + Report Wrong Source)
            item(key = "sources") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("可用片源", style = ZfType.SectionTitle)
                        TvBadge("夸克原画 ${sourcesResp?.quarkSources?.size ?: 0}", ZfColors.EmeraldSoft, ZfColors.Emerald)
                        TvBadge("高速直连 ${sourcesResp?.standardSources?.size ?: 0}", ZfColors.IndigoSoft, ZfColors.Indigo)
                    }
                    val allSources = sourcesResp?.allOrdered().orEmpty()
                    when {
                        loadingSources && allSources.isEmpty() -> Text("正在并行搜索与校验夸克分享及高速直连线路...", style = ZfType.Body)
                        allSources.isEmpty() -> Text("暂未发现片源，请点击「刷新/补全片源」", style = ZfType.Body)
                        else -> LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            items(allSources, key = { it.id }) { src ->
                                val isQ = src.sourceTier == "quark_premium"
                                Column(Modifier.width(256.dp).clip(RoundedCornerShape(14.dp)).background(ZfColors.SurfaceDark).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    ZfSurface({ (activeItemId ?: playItemId)?.let { onPlay(mediaId, it, src.id, d.title) } }, Modifier.fillMaxWidth()) {
                                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                TvBadge(if (isQ) "⚡ 夸克" else "直连", if (isQ) ZfColors.EmeraldSoft else ZfColors.IndigoSoft, if (isQ) ZfColors.Emerald else ZfColors.Indigo)
                                                src.qualityLabel?.let { TvBadge(it, ZfColors.GoldSoft, ZfColors.Gold) }
                                                if (src.adStripped) TvBadge("去广告", ZfColors.EmeraldSoft, ZfColors.Emerald)
                                                PlaybackHealth.formatFileSize(src.fileSizeBytes).takeIf(String::isNotEmpty)?.let { TvBadge(it, Color.White.copy(0.08f), ZfColors.TextSecondary) }
                                            }
                                            Text(src.cleanName.ifBlank { src.rawSourceName }, style = ZfType.CardTitle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                        }
                                    }
                                    TvActionButton("错源屏蔽", {
                                        scope.launch { runCatching { repo.reportSource(src.id, activeItemId) }.onSuccess { toastMsg = "已屏蔽该错源"; activeItemId?.let { loadSources(it) } } }
                                    }, Modifier.fillMaxWidth(), destructive = true, icon = { Icon(Icons.Rounded.Flag, null, modifier = Modifier.size(15.dp)) })
                                }
                            }
                        }
                    }
                }
            }

            // Multi-season & 50-ep paginated Episode Grid (click-only, zero focus-triggered searches)
            if (d.kind == "series" && itemsResp?.seasons?.isNotEmpty() == true) {
                item(key = "episodes") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(itemsResp?.seasons.orEmpty(), key = { it.seasonNumber }) { sg ->
                                    TvFilterPill(sg.title.ifBlank { "第 ${sg.seasonNumber} 季 (${sg.episodeCount})" }, sg.seasonNumber == selectedSeason, {
                                        selectedSeason = sg.seasonNumber; currentPage = 1; loadEpisodes(sg.seasonNumber, 1, sortOrder)
                                    })
                                }
                            }
                            TvFilterPill(if (sortOrder == "asc") "正序 ↑" else "倒序 ↓", false, {
                                sortOrder = if (sortOrder == "asc") "desc" else "asc"; loadEpisodes(selectedSeason, 1, sortOrder)
                            })
                        }
                        itemsResp?.pagination?.takeIf { it.totalPages > 1 }?.let { pag ->
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items((1..pag.totalPages).toList(), key = { it }) { p ->
                                    TvFilterPill("${(p - 1) * pag.pageSize + 1}-${(p * pag.pageSize).coerceAtMost(pag.totalItems)} 集", p == currentPage, {
                                        currentPage = p; loadEpisodes(selectedSeason, p, sortOrder)
                                    })
                                }
                            }
                        }
                        episodes.chunked(8).forEach { rowItems ->
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                rowItems.forEach { ep ->
                                    val isCur = ep.id == activeItemId || ep.id == cont?.itemId
                                    ZfSurface(
                                        onClick = { activeItemId = ep.id; onPlay(mediaId, ep.id, null, d.title) },
                                        modifier = Modifier.weight(1f).height(52.dp),
                                        bg = if (isCur) ZfColors.GoldSoft else ZfColors.SurfaceElevated,
                                        fg = if (isCur) ZfColors.Gold else ZfColors.TextPrimary,
                                        focusedBg = ZfColors.Gold, focusedFg = Color.Black,
                                        borderColor = if (isCur) ZfColors.Gold else ZfColors.BorderSubtle, focusedBorderColor = Color.White,
                                    ) {
                                        Column(Modifier.fillMaxSize().padding(horizontal = 6.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                                            Text("第 ${ep.episodeNumber} 集", fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1)
                                            if (ep.completed) Text("已看完", fontSize = 10.sp, color = ZfColors.Emerald)
                                            else if (ep.positionMs > 8000L) Text(PlaybackHealth.formatDurationMs(ep.positionMs), fontSize = 10.sp, color = ZfColors.Gold)
                                        }
                                    }
                                }
                                repeat(8 - rowItems.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                    }
                }
            }

            if (d.credits.isNotEmpty()) {
                item(key = "cast") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("演职员表（点击检索其全部作品）", style = ZfType.SectionTitle)
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            items(d.credits.take(16), key = { "${it.personId}_${it.name}_${it.role}" }) { c ->
                                ZfSurface({ onSearchPerson(c.name) }, Modifier.width(156.dp), radius = 12.dp) {
                                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(when (c.role) { "director" -> "导演"; "writer" -> "编剧"; else -> "主演" }, fontSize = 11.sp, color = ZfColors.Gold, fontWeight = FontWeight.Bold)
                                        Text(c.name, style = ZfType.CardTitle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        if (!c.characterName.isNullOrBlank()) Text("饰 ${c.characterName}", style = ZfType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
