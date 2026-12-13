package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.BuildConfig
import com.zhenflow.tv.data.model.QuarkQrStartResponse
import com.zhenflow.tv.data.model.UserPreferencesPatch
import com.zhenflow.tv.data.model.UserSessionDto
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.QrCodeCard
import com.zhenflow.tv.ui.components.TvActionButton
import com.zhenflow.tv.ui.components.TvBadge
import com.zhenflow.tv.ui.components.TvFilterPill
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(repo: ZhenFlowRepository, onLoggedOut: () -> Unit) {
    val scope = rememberCoroutineScope()
    val session by repo.session.collectAsState()
    val defaultSpeed by repo.prefs.defaultPlaybackSpeedFlow.collectAsState(initial = 1.0f)
    val autoSkipIntro by repo.prefs.autoSkipIntroFlow.collectAsState(initial = false)
    val subtitleScale by repo.prefs.subtitleScaleFlow.collectAsState(initial = 1.15f)
    val hwCaps = remember { repo.apiClient.detectHardwareCaps() }

    var sessions by remember { mutableStateOf<List<UserSessionDto>>(emptyList()) }
    var notice by remember { mutableStateOf<String?>(null) }
    var activeQrProvider by remember { mutableStateOf<String?>(null) }
    var quarkQr by remember { mutableStateOf<QuarkQrStartResponse?>(null) }
    var quarkQrStatus by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        runCatching { repo.fetchCloudAccounts() }
        runCatching { repo.getSessions() }.onSuccess { sessions = it }
    }

    LaunchedEffect(activeQrProvider) {
        val p = activeQrProvider ?: return@LaunchedEffect
        quarkQr = null; quarkQrStatus = "正在向夸克请求授权二维码..."
        runCatching { repo.startQuarkQr(p) }.onSuccess { started ->
            quarkQr = started; quarkQrStatus = "请用手机「夸克 App」扫码确认绑定（绑定后永久全端同步）"
            repeat(90) {
                delay(2000)
                when (runCatching { repo.pollQuarkQr(started.sessionId) }.getOrNull()?.status) {
                    "scanned" -> quarkQrStatus = "已扫码，请在手机夸克上点击确认..."
                    "confirmed" -> { notice = if (p == "quark_tv") "⚡ QuarkTV 直连已激活" else "Web 自动转存已激活"; activeQrProvider = null; return@LaunchedEffect }
                    "expired" -> { quarkQrStatus = "二维码已过期，请重新点击绑定"; return@LaunchedEffect }
                }
            }
        }.onFailure { quarkQrStatus = "生成二维码失败：${PlaybackHealth.sanitizeErrorMessage(it, "网络异常")}" }
    }

    LazyColumn(Modifier.fillMaxSize().background(ZfColors.Obsidian).padding(horizontal = 28.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp), contentPadding = PaddingValues(bottom = 36.dp)) {
        item(key = "head") {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column {
                    Text("设置与夸克直连通道", style = ZfType.PageTitle)
                    Text("当前设备：${repo.apiClient.deviceDisplayName()} · ZhenFlow TV v${BuildConfig.VERSION_NAME}", style = ZfType.Caption)
                }
                notice?.let { TvBadge(it, ZfColors.EmeraldSoft, ZfColors.Emerald) }
            }
        }

        item(key = "acc") {
            val u = session.user
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark).padding(18.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("当前账号：${u?.displayName ?: "未登录"} (@${u?.username ?: "-"})", style = ZfType.SectionTitle)
                    Text("所有设备账号自动同步：观影记录、收藏、夸克直连凭据云端共享", style = ZfType.Caption)
                }
                TvActionButton("退出登录", { scope.launch { repo.logout(); onLoggedOut() } }, destructive = true, icon = { Icon(Icons.AutoMirrored.Rounded.Logout, null, modifier = Modifier.size(18.dp)) })
            }
        }

        item(key = "quark") {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark).padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text("⚡ 夸克双通道管理（零中转 CDN 直连）", style = ZfType.SectionTitle)
                        Text("网页或手机绑过一次即自动同步到电视；也可在下方直接用夸克 App 扫码绑定", style = ZfType.Caption)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        TvActionButton("刷新保活", { scope.launch { runCatching { repo.refreshCloudAccounts() }.onSuccess { notice = "通道状态已刷新" } } }, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(16.dp)) })
                        TvActionButton("清理网盘缓存", { scope.launch { runCatching { repo.purgeQuarkSandbox() }.onSuccess { r -> notice = "已清理 ${r.purgedCount} 项 (${PlaybackHealth.formatFileSize(r.freedBytes)})" } } }, icon = { Icon(Icons.Rounded.CleaningServices, null, modifier = Modifier.size(16.dp)) })
                    }
                }
                val tvAcc = session.cloudAccounts.firstOrNull { it.providerType == "quark_tv" }
                val webAcc = session.cloudAccounts.firstOrNull { it.providerType == "quark_web" }
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    QuarkChannelBox("⚡ QuarkTV 直连通道（主力播放）", "直接从夸克官方 CDN 满速拉取 4K/1080P，0 服务器中转", if (tvAcc?.authStatus == "active") "已激活 · ${tvAcc.accountHint}" else "未绑定", tvAcc?.authStatus == "active", tvAcc?.isVip == true, { activeQrProvider = "quark_tv" }, tvAcc?.let { { scope.launch { repo.unbindCloudAccount("quark_tv"); notice = "已解绑 QuarkTV" } } }, Modifier.weight(1f))
                    QuarkChannelBox("Web 自动转存通道（公开分享秒存）", "自动将公开分享转存至您的 /ZhenFlow_Cache 沙盒目录", if (webAcc?.authStatus == "active") "已激活 · ${webAcc.accountHint} (${webAcc.cachedTransferCount} 缓存)" else "未绑定", webAcc?.authStatus == "active", webAcc?.isVip == true, { activeQrProvider = "quark_web" }, webAcc?.let { { scope.launch { repo.unbindCloudAccount("quark_web"); notice = "已解绑 Web 通道" } } }, Modifier.weight(1f))
                }
                if (activeQrProvider != null) {
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(ZfColors.SurfaceElevated).padding(16.dp), horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.CenterVertically) {
                        QrCodeCard(quarkQr?.qrUrl ?: "", if (activeQrProvider == "quark_tv") "扫码绑定 QuarkTV 直连" else "扫码绑定 Web 转存", quarkQrStatus, sizeDp = 156.dp)
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("1. 打开手机「夸克 App」扫一扫", style = ZfType.Body)
                            Text("2. 扫描左侧二维码并点击确认授权", style = ZfType.Body)
                            Text("3. 绑定成功后永久跟随您的账号全端同步", style = ZfType.Body)
                            TvActionButton("关闭二维码", { activeQrProvider = null })
                        }
                    }
                }
            }
        }

        item(key = "prefs") {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("播放偏好", style = ZfType.SectionTitle)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("默认倍速：", style = ZfType.Body)
                    listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f).forEach { s -> TvFilterPill("${s}x", defaultSpeed == s, { scope.launch { repo.prefs.setDefaultPlaybackSpeed(s) } }) }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("字幕字号：", style = ZfType.Body)
                    listOf(0.95f to "标准", 1.15f to "大号(推荐)", 1.4f to "超大").forEach { (sc, l) -> TvFilterPill(l, subtitleScale == sc, { scope.launch { repo.prefs.setSubtitleScale(sc) } }) }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TvFilterPill(if (autoSkipIntro) "✓ 自动跳过片头 (+90s)" else "自动跳过片头 (+90s)", autoSkipIntro, {
                        val n = !autoSkipIntro; scope.launch { repo.prefs.setAutoSkipIntro(n); runCatching { repo.updatePreferences(UserPreferencesPatch(autoSkipIntro = n)) } }
                    })
                    val pq = session.preferences?.preferQuarkFirst ?: true
                    TvFilterPill(if (pq) "✓ 优先夸克原画" else "优先夸克原画", pq, {
                        val n = !pq; scope.launch { repo.prefs.setPreferQuarkFirst(n); runCatching { repo.updatePreferences(UserPreferencesPatch(preferQuarkFirst = n)) } }
                    })
                }
                Text("本机硬解探测：最高 ${hwCaps.maxHeight}p · 视频 ${hwCaps.videoCodecs.joinToString("/")} · 音频 Media3 + Jellyfin FFmpeg", style = ZfType.Caption.copy(color = ZfColors.Emerald))
            }
        }

        if (sessions.isNotEmpty()) {
            item(key = "sessions") {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark).padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("已登录设备会话 (${sessions.size})", style = ZfType.SectionTitle)
                    sessions.take(6).forEach { s ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(ZfColors.SurfaceElevated).padding(horizontal = 14.dp, vertical = 10.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column { Text("${s.deviceName} (${s.deviceType})", style = ZfType.CardTitle); Text("IP: ${s.ipAddress ?: "未知"}", style = ZfType.Caption) }
                            if (s.isCurrent) TvBadge("当前设备", ZfColors.EmeraldSoft, ZfColors.Emerald)
                            else TvActionButton("下线", { scope.launch { runCatching { repo.revokeSession(s.id) }.onSuccess { sessions = sessions.filterNot { it.id == s.id } } } }, destructive = true)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun QuarkChannelBox(title: String, desc: String, status: String, active: Boolean, isVip: Boolean, onBind: () -> Unit, onUnbind: (() -> Unit)?, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(14.dp)).background(ZfColors.SurfaceElevated).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = ZfType.CardTitle.copy(fontSize = 15.sp), modifier = Modifier.weight(1f))
            if (isVip) TvBadge("VIP", ZfColors.GoldSoft, ZfColors.Gold)
        }
        Text(desc, style = ZfType.Caption)
        Text(status, color = if (active) ZfColors.Emerald else ZfColors.Gold, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TvActionButton(if (active) "重新扫码" else "立即扫码绑定", onBind, primary = !active, icon = { Icon(Icons.Rounded.QrCodeScanner, null, modifier = Modifier.size(16.dp)) })
            onUnbind?.let { TvActionButton("解绑", it, destructive = true) }
        }
    }
}
