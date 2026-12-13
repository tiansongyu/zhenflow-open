package com.zhenflow.tv.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.ui.components.TvLoadingView
import com.zhenflow.tv.ui.components.ZfSurface
import com.zhenflow.tv.ui.theme.ZfColors

enum class NavTab(val label: String, val icon: ImageVector) {
    HOME("首页", Icons.Rounded.Home),
    DISCOVER("发现", Icons.Rounded.Explore),
    SEARCH("搜索", Icons.Rounded.Search),
    WATCHLIST("想看", Icons.Rounded.Bookmark),
    HISTORY("历史", Icons.Rounded.History),
    SETTINGS("设置", Icons.Rounded.Settings),
}

private sealed interface OverlayRoute {
    data class Detail(val mediaId: String) : OverlayRoute
    data class Player(val mediaId: String, val itemId: String, val sourceId: String?, val title: String) : OverlayRoute
}

@Composable
fun MainAppRoot(repo: ZhenFlowRepository, onVoiceSearchRequest: ((String) -> Unit) -> Unit) {
    val session by repo.session.collectAsState()
    var activeTab by remember { mutableStateOf(NavTab.HOME) }
    var searchSeed by remember { mutableStateOf("") }
    var stack by remember { mutableStateOf<List<OverlayRoute>>(emptyList()) }
    var railFocused by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { repo.bootstrapSession() }
    if (!session.initialized) { TvLoadingView("正在启动 ZhenFlow TV..."); return }
    if (!session.isAuthenticated) {
        LoginScreen(repo) { stack = emptyList(); activeTab = NavTab.HOME }
        return
    }

    when (val top = stack.lastOrNull()) {
        is OverlayRoute.Player -> {
            PlayerScreen(
                repo, top.mediaId, top.itemId, top.sourceId, top.title,
                onBack = { stack = stack.dropLast(1) },
                onOpenSettings = { stack = emptyList(); activeTab = NavTab.SETTINGS },
            )
            return
        }
        is OverlayRoute.Detail -> {
            BackHandler { stack = stack.dropLast(1) }
            MediaDetailScreen(
                repo, top.mediaId,
                onBack = { stack = stack.dropLast(1) },
                onPlay = { m, i, s, t -> stack = stack + OverlayRoute.Player(m, i, s, t) },
                onSearchPerson = { name -> searchSeed = name; stack = emptyList(); activeTab = NavTab.SEARCH },
            )
            return
        }
        null -> Unit
    }

    BackHandler(enabled = activeTab != NavTab.HOME) { activeTab = NavTab.HOME }

    Row(Modifier.fillMaxSize().background(ZfColors.Obsidian)) {
        Column(
            modifier = Modifier.width(if (railFocused) 186.dp else 78.dp).fillMaxHeight().background(ZfColors.SurfaceDark)
                .padding(vertical = 22.dp, horizontal = 12.dp).onFocusChanged { railFocused = it.hasFocus },
            verticalArrangement = Arrangement.SpaceBetween, horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(Modifier.size(38.dp).clip(RoundedCornerShape(10.dp)).background(ZfColors.Gold), contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.PlayArrow, null, tint = Color.Black, modifier = Modifier.size(24.dp))
                }
                if (railFocused) {
                    Column {
                        Text("ZhenFlow", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp)
                        Text(
                            if (session.hasActiveQuarkTv) "⚡ TV直连" else if (session.hasActiveQuarkWeb) "夸克已连" else "TV版",
                            color = if (session.hasAnyActiveQuark) ZfColors.Emerald else ZfColors.Gold, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                NavTab.entries.forEach { tab ->
                    val sel = activeTab == tab
                    ZfSurface(
                        onClick = { if (tab != NavTab.SEARCH) searchSeed = ""; activeTab = tab },
                        modifier = Modifier.fillMaxWidth(), radius = 12.dp, focusedScale = 1.04f,
                        bg = if (sel) ZfColors.GoldSoft else Color.Transparent,
                        fg = if (sel) ZfColors.Gold else ZfColors.TextSecondary,
                        focusedBg = ZfColors.Gold, focusedFg = Color.Black,
                        borderColor = Color.Transparent, focusedBorderColor = Color.White,
                    ) {
                        Row(Modifier.padding(horizontal = 13.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Icon(tab.icon, tab.label, modifier = Modifier.size(22.dp))
                            if (railFocused) Text(tab.label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        }
                    }
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(Modifier.size(34.dp).clip(CircleShape).background(ZfColors.Indigo), contentAlignment = Alignment.Center) {
                    Text((session.user?.displayName?.firstOrNull() ?: 'Z').uppercase(), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                }
                if (railFocused) Text(session.user?.displayName ?: "", color = ZfColors.TextSecondary, fontSize = 12.sp, maxLines = 1)
            }
        }

        Box(Modifier.weight(1f).fillMaxHeight()) {
            val openMedia: (String) -> Unit = { id -> stack = stack + OverlayRoute.Detail(id) }
            val playItem: (String, String, String) -> Unit = { m, i, t -> stack = stack + OverlayRoute.Player(m, i, null, t) }
            when (activeTab) {
                NavTab.HOME -> HomeScreen(repo, openMedia, playItem)
                NavTab.DISCOVER -> DiscoverScreen(repo, openMedia)
                NavTab.SEARCH -> SearchScreen(repo, searchSeed, openMedia, onVoiceSearchRequest)
                NavTab.WATCHLIST -> WatchlistScreen(repo, openMedia)
                NavTab.HISTORY -> HistoryScreen(repo, openMedia, playItem)
                NavTab.SETTINGS -> SettingsScreen(repo) { stack = emptyList(); activeTab = NavTab.HOME }
            }
        }
    }
}
