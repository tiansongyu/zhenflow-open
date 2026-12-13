package com.zhenflow.tv.ui.screens

import android.graphics.Color as AndroidColor
import android.net.Uri
import android.util.Log
import android.view.KeyEvent as AndroidKeyEvent
import androidx.activity.compose.BackHandler
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.*
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.*
import androidx.tv.material3.*
import com.zhenflow.tv.data.model.*
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.player.PlaybackHealth.BackOutcome
import com.zhenflow.tv.player.PlaybackHealth.RecoveryAction
import com.zhenflow.tv.ui.components.*
import com.zhenflow.tv.ui.theme.*
import kotlinx.coroutines.*

private enum class DrawerTab(val label: String) { EPISODES("选集"), SOURCES("片源 / 纠错"), QUALITY("画质"), TRACKS("音轨与字幕"), SETTINGS("播放设置") }

@OptIn(UnstableApi::class)
@Composable
fun PlayerScreen(
    repo: ZhenFlowRepository,
    mediaId: String,
    initialItemId: String,
    initialSourceId: String?,
    mediaTitle: String,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val defaultSpeed by repo.prefs.defaultPlaybackSpeedFlow.collectAsState(initial = 1.0f)
    val autoSkipIntro by repo.prefs.autoSkipIntroFlow.collectAsState(initial = false)
    val subtitleScale by repo.prefs.subtitleScaleFlow.collectAsState(initial = 1.15f)
    val hwCaps = remember { repo.apiClient.detectHardwareCaps() }

    var currentItemId by remember(initialItemId) { mutableStateOf(initialItemId) }
    var activeSourceId by remember(initialSourceId) { mutableStateOf(initialSourceId) }
    var episodes by remember { mutableStateOf<List<PlayableItemDto>>(emptyList()) }
    var currentEpisode by remember { mutableStateOf<PlayableItemDto?>(null) }
    var nextEpisode by remember { mutableStateOf<PlayableItemDto?>(null) }
    var sources by remember { mutableStateOf<List<MediaSourceDto>>(emptyList()) }
    var plan by remember { mutableStateOf<PlaybackPlan?>(null) }
    var activeVariant by remember { mutableStateOf<StreamQualityVariant?>(null) }
    var extSubs by remember { mutableStateOf<List<SubtitleTrackDto>>(emptyList()) }

    var loadingStage by remember { mutableStateOf<String?>("正在签发直连流媒体地址...") }
    var fatalError by remember { mutableStateOf<String?>(null) }
    var requiresQuarkBind by remember { mutableStateOf(false) }
    var isPlaying by remember { mutableStateOf(false) }
    var isBuffering by remember { mutableStateOf(true) }
    var positionMs by remember { mutableLongStateOf(0L) }
    var durationMs by remember { mutableLongStateOf(0L) }
    var bufferedMs by remember { mutableLongStateOf(0L) }
    var playbackSpeed by remember(defaultSpeed) { mutableFloatStateOf(defaultSpeed) }
    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var showHud by remember { mutableStateOf(true) }
    var showQoeBar by remember { mutableStateOf(false) }
    var showDrawer by remember { mutableStateOf(false) }
    var drawerTab by remember { mutableStateOf(DrawerTab.EPISODES) }
    var hudTick by remember { mutableIntStateOf(0) }
    var toastMsg by remember { mutableStateOf<String?>(null) }
    var lastBackMs by remember { mutableLongStateOf(0L) }
    var seekOverlay by remember { mutableStateOf<String?>(null) }

    var renderedFirstFrame by remember { mutableStateOf(false) }
    var reloadCount by remember { mutableIntStateOf(0) }
    val triedVariants = remember { mutableStateListOf<String>() }
    val triedSources = remember { mutableStateListOf<String>() }
    var progressRev by remember { mutableIntStateOf(1) }
    var nextPrewarmed by remember { mutableStateOf(false) }
    var autoNextSec by remember { mutableIntStateOf(-1) }
    var introSkippedId by remember { mutableStateOf<String?>(null) }

    var audioTracks by remember { mutableStateOf<List<Pair<Int, String>>>(emptyList()) }
    var subTracks by remember { mutableStateOf<List<Pair<Int, String>>>(emptyList()) }
    var selectedAudio by remember { mutableIntStateOf(0) }
    var selectedSub by remember { mutableIntStateOf(0) }
    var videoInfo by remember { mutableStateOf("") }

    val rootFocus = remember { FocusRequester() }
    val drawerFocus = remember { FocusRequester() }

    val exoPlayer = remember(context) {
        val ds = OkHttpDataSource.Factory(repo.apiClient.mediaOkHttpClient).setUserAgent("Mozilla/5.0 (Linux; Android TV) ZhenFlowTV/1.0")
        val rf = DefaultRenderersFactory(context).setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON).setEnableDecoderFallback(true)
        val lc = DefaultLoadControl.Builder().setBufferDurationsMs(15_000, 60_000, 1_800, 3_500).build()
        ExoPlayer.Builder(context, rf).setMediaSourceFactory(DefaultMediaSourceFactory(ds)).setLoadControl(lc).build().apply { playWhenReady = true }
    }

    fun commitProgress(force: Boolean = false) {
        val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
        val dur = exoPlayer.duration.takeIf { it > 0L } ?: durationMs
        if ((!force && !PlaybackHealth.shouldCommitWatchHistory(pos, dur)) || dur <= 0L || pos <= 0L) return
        val rev = progressRev++
        scope.launch { runCatching { repo.reportProgress(currentItemId, pos, dur, plan?.sourceId ?: activeSourceId, rev) } }
    }

    fun loadIntoPlayer(p: PlaybackPlan, v: StreamQualityVariant?, subs: List<SubtitleTrackDto>, resumeAtMs: Long) {
        val finalUrl = repo.apiClient.resolveUrl(v?.url ?: p.url)
        if (finalUrl.isNullOrBlank()) { fatalError = p.notice ?: "未能获取播放地址"; loadingStage = null; return }
        renderedFirstFrame = false; isBuffering = true; fatalError = null; activeVariant = v
        if (v != null && v.id !in triedVariants) triedVariants.add(v.id)

        val ds = OkHttpDataSource.Factory(repo.apiClient.mediaOkHttpClient).apply {
            if (v?.directCdn != true && p.headers.isNotEmpty()) setDefaultRequestProperties(p.headers)
        }
        val isHls = (v?.protocol ?: p.protocol).equals("hls", true) || finalUrl.contains(".m3u8", true) || finalUrl.contains("clean-m3u8", true)
        val subCfgs = subs.mapIndexedNotNull { idx, s ->
            val u = repo.apiClient.resolveUrl(s.url) ?: return@mapIndexedNotNull null
            val mime = when (s.format.lowercase()) { "srt" -> MimeTypes.APPLICATION_SUBRIP; "ass", "ssa" -> MimeTypes.TEXT_SSA; else -> MimeTypes.TEXT_VTT }
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(u)).setMimeType(mime).setLanguage(s.language.ifBlank { "zh" })
                .setLabel(s.label.ifBlank { "外挂字幕 ${idx + 1}" }).setSelectionFlags(if (idx == 0) C.SELECTION_FLAG_DEFAULT else 0).build()
        }
        val item = MediaItem.Builder().setUri(finalUrl).apply {
            if (isHls) setMimeType(MimeTypes.APPLICATION_M3U8)
            if (subCfgs.isNotEmpty()) setSubtitleConfigurations(subCfgs)
        }.build()
        exoPlayer.setMediaSource(DefaultMediaSourceFactory(ds).createMediaSource(item))
        exoPlayer.playbackParameters = PlaybackParameters(playbackSpeed)
        if (resumeAtMs > 5_000L) exoPlayer.seekTo(resumeAtMs)
        exoPlayer.prepare(); exoPlayer.playWhenReady = true; loadingStage = null
    }

    fun resolveAndPlay(itemId: String, sourceId: String?, keepPos: Long? = null, reset: Boolean = true): Job = scope.launch {
        if (reset) { reloadCount = 0; triedVariants.clear(); triedSources.clear(); nextPrewarmed = false; autoNextSec = -1 }
        loadingStage = "正在签发直连流媒体地址..."; fatalError = null; requiresQuarkBind = false; exoPlayer.stop()
        val srcsDef = async { runCatching { repo.getItemSources(itemId) }.getOrNull() }
        if (sourceId != null && sourceId !in triedSources) triedSources.add(sourceId)
        val planRes = runCatching { repo.resolvePlayback(itemId, sourceId) }
        srcsDef.await()?.let { sources = it.allOrdered() }
        val resolved = planRes.getOrNull()
        if (resolved == null) {
            val next = PlaybackHealth.pickNextFallbackSource(sources, triedSources.toSet())
            if (next != null && reloadCount < PlaybackHealth.MAX_EPISODE_RELOADS) {
                reloadCount++; toastMsg = "主线路解析失败，自动切换备选片源"
                resolveAndPlay(itemId, next.id, keepPos, false)
            } else { fatalError = PlaybackHealth.sanitizeErrorMessage(planRes.exceptionOrNull(), "解析播放失败"); loadingStage = null }
            return@launch
        }
        plan = resolved; activeSourceId = resolved.sourceId
        if (resolved.sourceId !in triedSources) triedSources.add(resolved.sourceId)
        Log.i("ZhenFlowPlayer", "Resolved: tier=${resolved.sourceTier} mode=${resolved.deliveryMode} proto=${resolved.protocol}")

        if (resolved.requiresQuarkBind || resolved.deliveryMode == "bind_quark_required") {
            val std = sources.firstOrNull { it.sourceTier != "quark_premium" && it.id !in triedSources }
            if (std != null) { toastMsg = "未绑定夸克通道，自动切至高速直连线路"; resolveAndPlay(itemId, std.id, keepPos, false); return@launch }
            requiresQuarkBind = true; fatalError = resolved.notice ?: "请先在「设置」扫码绑定夸克通道"; loadingStage = null; return@launch
        }
        val mergedSubs = (resolved.subtitles + repo.getItemSubtitles(itemId)).distinctBy { it.url }
        extSubs = mergedSubs
        val best = PlaybackHealth.pickBestVariantForTv(resolved.qualityVariants, hwCaps.maxHeight, "dvhe" in hwCaps.videoCodecs)
        loadIntoPlayer(resolved, best, mergedSubs, keepPos ?: resolved.resumePositionMs)
    }

    fun triggerRecovery(reason: String, blackScreen: Boolean) {
        val p = plan
        val nextV = PlaybackHealth.pickNextFallbackVariant(p?.qualityVariants.orEmpty(), triedVariants.toSet(), hwCaps.maxHeight)
        val nextS = PlaybackHealth.pickNextFallbackSource(sources, triedSources.toSet())
        val pos = exoPlayer.currentPosition.coerceAtLeast(positionMs)
        when (PlaybackHealth.decideRecovery(reloadCount, nextV != null, nextS != null, blackScreen)) {
            RecoveryAction.RETRY_SAME -> { reloadCount++; toastMsg = "$reason，软刷新重连..."; p?.let { loadIntoPlayer(it, activeVariant, extSubs, pos) } }
            RecoveryAction.SWITCH_VARIANT -> { reloadCount++; toastMsg = "$reason，切换兼容画质：${nextV!!.label}"; loadIntoPlayer(p!!, nextV, extSubs, pos) }
            RecoveryAction.SWITCH_SOURCE -> { reloadCount++; toastMsg = "$reason，切换备选片源"; resolveAndPlay(currentItemId, nextS!!.id, pos, false) }
            RecoveryAction.GIVE_UP -> { fatalError = "$reason。请按 ↓ 切换其他片源或画质。"; loadingStage = null }
        }
    }

    fun handleBack() {
        val now = System.currentTimeMillis()
        when (PlaybackHealth.playerBackAction(showDrawer, autoNextSec, showQoeBar, fatalError != null, now, lastBackMs)) {
            BackOutcome.CLOSE_DRAWER -> showDrawer = false
            BackOutcome.CANCEL_AUTO_NEXT -> autoNextSec = -1
            BackOutcome.CLOSE_QOE -> showQoeBar = false
            BackOutcome.SHOW_EXIT_TOAST -> { lastBackMs = now; toastMsg = "再按一次返回键退出播放" }
            BackOutcome.EXIT_PLAYER -> { commitProgress(); onBack() }
        }
    }

    BackHandler { handleBack() }

    LaunchedEffect(mediaId, currentItemId) {
        runCatching { repo.getMediaItems(mediaId, locateItemId = currentItemId, pageSize = 50) }.onSuccess { r ->
            val list = r.seasons.firstOrNull()?.items.orEmpty()
            episodes = list; currentEpisode = r.pagination?.locatedItem ?: list.firstOrNull { it.id == currentItemId }
            val idx = list.indexOfFirst { it.id == currentItemId }
            nextEpisode = r.pagination?.nextItem ?: list.getOrNull(idx + 1)
        }
    }
    LaunchedEffect(currentItemId) { resolveAndPlay(currentItemId, activeSourceId, reset = true) }

    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) { isPlaying = playing; if (!playing) commitProgress() }
            override fun onPlaybackStateChanged(st: Int) {
                isBuffering = st == Player.STATE_BUFFERING
                if (st == Player.STATE_READY) {
                    durationMs = exoPlayer.duration.coerceAtLeast(0L)
                    if (autoSkipIntro && currentEpisode?.kind == "episode" && introSkippedId != currentItemId && exoPlayer.currentPosition < 15_000L && durationMs > 300_000L) {
                        introSkippedId = currentItemId; exoPlayer.seekTo(90_000L); toastMsg = "已自动跳过片头 (+90s)"
                    }
                } else if (st == Player.STATE_ENDED) {
                    commitProgress(true); if (nextEpisode != null) autoNextSec = PlaybackHealth.AUTO_NEXT_COUNTDOWN_SEC
                }
            }
            override fun onRenderedFirstFrame() { renderedFirstFrame = true; isBuffering = false; Log.i("ZhenFlowPlayer", "First frame rendered!") }
            override fun onTracksChanged(tracks: Tracks) {
                val a = mutableListOf<Pair<Int, String>>(); val s = mutableListOf<Pair<Int, String>>()
                for (g in tracks.groups) for (i in 0 until g.length) {
                    val f = g.getTrackFormat(i)
                    when (g.type) {
                        C.TRACK_TYPE_VIDEO -> if (g.isTrackSelected(i)) videoInfo = "${f.width}×${f.height} · ${f.sampleMimeType?.substringAfter("/")?.uppercase() ?: "VIDEO"}"
                        C.TRACK_TYPE_AUDIO -> { if (g.isTrackSelected(i)) selectedAudio = a.size; a.add(a.size to "${f.label ?: f.language?.uppercase() ?: "音轨 ${a.size + 1}"} (${f.sampleMimeType?.substringAfter("/")?.uppercase() ?: "AUD"})") }
                        C.TRACK_TYPE_TEXT -> { if (g.isTrackSelected(i)) selectedSub = s.size; s.add(s.size to (f.label ?: f.language?.uppercase() ?: "字幕 ${s.size + 1}")) }
                    }
                }
                audioTracks = a; subTracks = s
            }
            override fun onPlayerError(e: PlaybackException) = triggerRecovery("播放异常 (${e.errorCodeName})", false)
        }
        exoPlayer.addListener(listener)
        onDispose { commitProgress(); exoPlayer.removeListener(listener); exoPlayer.release() }
    }

    LaunchedEffect(exoPlayer, currentItemId) {
        var lastPos = -1L; var stallMs = 0L; var audioOnlyMs = 0L; var hb = 0; var stableSec = 0L
        while (true) {
            delay(1000)
            val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
            val dur = exoPlayer.duration.takeIf { it > 0L } ?: 0L
            positionMs = pos; if (dur > 0L) durationMs = dur; bufferedMs = exoPlayer.bufferedPosition.coerceAtLeast(0L)
            if (isPlaying && fatalError == null && loadingStage == null) {
                if (++hb >= 12) { hb = 0; commitProgress() }
                if (!nextPrewarmed && ++stableSec >= PlaybackHealth.NEXT_EP_PREWARM_SEC && nextEpisode != null) {
                    nextPrewarmed = true
                    scope.launch { runCatching { val ns = repo.getItemSources(nextEpisode!!.id); repo.resolvePlayback(nextEpisode!!.id, ns.preferredSourceId) } }
                }
                if (!renderedFirstFrame && pos > 1000L) {
                    audioOnlyMs += 1000L; if (audioOnlyMs >= PlaybackHealth.BLACK_SCREEN_THRESHOLD_MS) { audioOnlyMs = 0L; triggerRecovery("检测到有声黑屏", true) }
                } else audioOnlyMs = 0L
                if (pos == lastPos && (isBuffering || bufferedMs <= pos + 1500L)) {
                    stallMs += 1000L; if (stallMs >= PlaybackHealth.STALL_TIMEOUT_MS) { stallMs = 0L; triggerRecovery("连续缓冲超时", false) }
                } else stallMs = 0L
                lastPos = pos
            } else stallMs = 0L
        }
    }

    LaunchedEffect(showHud, hudTick, isPlaying, showDrawer) { if (showHud && isPlaying && !showDrawer) { delay(5000); showHud = false } }
    LaunchedEffect(toastMsg) { if (toastMsg != null) { delay(2600); toastMsg = null } }
    LaunchedEffect(seekOverlay) { if (seekOverlay != null) { delay(1300); seekOverlay = null } }
    LaunchedEffect(autoNextSec) {
        if (autoNextSec > 0) { delay(1000); autoNextSec-- }
        else if (autoNextSec == 0) { autoNextSec = -1; nextEpisode?.let { activeSourceId = null; currentItemId = it.id } }
    }
    LaunchedEffect(showDrawer) { runCatching { if (showDrawer) drawerFocus.requestFocus() else rootFocus.requestFocus() } }

    fun selectTrack(type: Int, targetIdx: Int) {
        val b = exoPlayer.trackSelectionParameters.buildUpon().setTrackTypeDisabled(type, targetIdx < 0)
        if (targetIdx >= 0) {
            var flat = 0
            for (g in exoPlayer.currentTracks.groups) if (g.type == type) for (i in 0 until g.length) {
                if (flat++ == targetIdx) b.setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, i))
            }
        }
        exoPlayer.trackSelectionParameters = b.build()
    }

    val titleBanner = currentEpisode?.takeIf { it.kind == "episode" }?.let { "$mediaTitle · S%02d·E%02d".format(it.seasonNumber, it.episodeNumber) } ?: mediaTitle

    Box(
        Modifier.fillMaxSize().background(Color.Black).focusRequester(rootFocus).focusable().onPreviewKeyEvent { ev ->
            if (ev.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
            val k = ev.nativeKeyEvent.keyCode
            if (k == AndroidKeyEvent.KEYCODE_BACK || k == AndroidKeyEvent.KEYCODE_ESCAPE) { handleBack(); return@onPreviewKeyEvent true }
            if (showDrawer) return@onPreviewKeyEvent false
            when (k) {
                AndroidKeyEvent.KEYCODE_DPAD_CENTER, AndroidKeyEvent.KEYCODE_ENTER, AndroidKeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, AndroidKeyEvent.KEYCODE_SPACE -> {
                    if (fatalError != null) return@onPreviewKeyEvent false
                    if (autoNextSec >= 0 && nextEpisode != null) { autoNextSec = -1; activeSourceId = null; currentItemId = nextEpisode!!.id }
                    else { if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play(); showHud = true; hudTick++ }
                    true
                }
                AndroidKeyEvent.KEYCODE_DPAD_LEFT, AndroidKeyEvent.KEYCODE_MEDIA_REWIND -> {
                    val t = (exoPlayer.currentPosition - 10_000L).coerceAtLeast(0L); exoPlayer.seekTo(t); positionMs = t
                    seekOverlay = "⏪ -10s (${PlaybackHealth.formatDurationMs(t)})"; showHud = true; hudTick++; true
                }
                AndroidKeyEvent.KEYCODE_DPAD_RIGHT, AndroidKeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                    val t = (exoPlayer.currentPosition + 10_000L).coerceAtMost(exoPlayer.duration.takeIf { it > 0 } ?: Long.MAX_VALUE); exoPlayer.seekTo(t); positionMs = t
                    seekOverlay = "⏩ +10s (${PlaybackHealth.formatDurationMs(t)})"; showHud = true; hudTick++; true
                }
                AndroidKeyEvent.KEYCODE_DPAD_DOWN, AndroidKeyEvent.KEYCODE_MENU -> { showDrawer = true; showHud = true; true }
                AndroidKeyEvent.KEYCODE_DPAD_UP -> { showQoeBar = !showQoeBar; showHud = true; hudTick++; true }
                else -> false
            }
        }
    ) {
        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    player = exoPlayer; useController = false; keepScreenOn = true; setResizeMode(resizeMode)
                    subtitleView?.apply {
                        setStyle(CaptionStyleCompat(AndroidColor.WHITE, AndroidColor.argb(140, 0, 0, 0), AndroidColor.TRANSPARENT, CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW, AndroidColor.BLACK, null))
                        setFractionalTextSize(0.052f * subtitleScale)
                    }
                }
            },
            update = { it.resizeMode = resizeMode; it.subtitleView?.setFractionalTextSize(0.052f * subtitleScale) },
            modifier = Modifier.fillMaxSize(),
        )

        if ((loadingStage != null || isBuffering) && fatalError == null) {
            Row(Modifier.align(Alignment.Center).clip(RoundedCornerShape(16.dp)).background(Color.Black.copy(0.72f)).padding(horizontal = 26.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                CircularProgressIndicator(color = ZfColors.Gold, strokeWidth = 3.dp, modifier = Modifier.size(26.dp))
                Text(loadingStage ?: "正在高速缓冲...", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        seekOverlay?.let {
            Box(Modifier.align(Alignment.Center).clip(RoundedCornerShape(14.dp)).background(Color.Black.copy(0.8f)).padding(horizontal = 24.dp, vertical = 12.dp)) {
                Text(it, color = ZfColors.Gold, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
            }
        }
        toastMsg?.let {
            Box(Modifier.align(Alignment.TopCenter).padding(top = 24.dp).clip(RoundedCornerShape(20.dp)).background(Color.Black.copy(0.84f)).padding(horizontal = 20.dp, vertical = 9.dp)) {
                Text(it, color = ZfColors.Gold, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        if (showHud || showQoeBar || fatalError != null) {
            Column(Modifier.align(Alignment.TopStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Black.copy(0.82f), Color.Transparent))).padding(horizontal = 36.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(titleBanner, color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            when {
                                activeVariant?.directCdn == true -> TvBadge("⚡ QuarkTV 零中转 CDN 直连", ZfColors.EmeraldSoft, ZfColors.Emerald)
                                plan?.sourceTier == "quark_premium" -> TvBadge("⚡ 夸克直连", ZfColors.EmeraldSoft, ZfColors.Emerald)
                                plan != null -> TvBadge("高速直连线路", ZfColors.IndigoSoft, ZfColors.Indigo)
                            }
                            activeVariant?.label?.let { TvBadge(it, ZfColors.GoldSoft, ZfColors.Gold) }
                            if (playbackSpeed != 1.0f) TvBadge("${playbackSpeed}x", ZfColors.SurfaceElevated, Color.White)
                        }
                    }
                    Text("↑ 码率信息 · ←/→ 快进退 · ↓ 选集/换源/字幕 · 确认 暂停", color = Color.White.copy(0.65f), fontSize = 12.sp)
                }
                if (showQoeBar) {
                    Row(Modifier.clip(RoundedCornerShape(10.dp)).background(Color.Black.copy(0.72f)).padding(horizontal = 14.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text("画面: ${videoInfo.ifEmpty { "探测中" }}", color = ZfColors.Emerald, fontSize = 12.sp)
                        Text("缓冲余量: ${(bufferedMs - positionMs).coerceAtLeast(0L) / 1000L}s", color = ZfColors.Gold, fontSize = 12.sp)
                        Text("引擎: Media3 + FFmpeg Audio", color = ZfColors.Indigo, fontSize = 12.sp)
                        Text("片源: ${plan?.rawSourceName?.take(28) ?: "-"}", color = ZfColors.TextSecondary, fontSize = 12.sp)
                    }
                }
            }
        }

        if (showHud && !showDrawer && fatalError == null) {
            Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(0.88f)))).padding(horizontal = 36.dp, vertical = 22.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                LinearProgressIndicator(progress = { if (durationMs > 0L) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f }, modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)), color = ZfColors.Gold, trackColor = Color.White.copy(0.22f))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("${PlaybackHealth.formatDurationMs(positionMs)} / ${PlaybackHealth.formatDurationMs(durationMs)}", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (nextEpisode != null) TvBadge(if (nextPrewarmed) "⚡ 下一集已预热" else "有下一集", ZfColors.EmeraldSoft, ZfColors.Emerald)
                        Text(if (isPlaying) "按 确认 暂停 · 按 ↓ 打开菜单" else "已暂停 · 按 确认 继续播放", color = ZfColors.TextSecondary, fontSize = 13.sp)
                    }
                }
            }
        }

        if (autoNextSec >= 0 && nextEpisode != null) {
            Column(Modifier.align(Alignment.BottomEnd).padding(36.dp).clip(RoundedCornerShape(16.dp)).background(ZfColors.SurfaceDark.copy(0.95f)).padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("${autoNextSec} 秒后自动播放下一集", color = ZfColors.Gold, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Text("第 ${nextEpisode!!.episodeNumber} 集 ${nextEpisode!!.title.orEmpty()}", style = ZfType.Body)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvActionButton("立即播放", { autoNextSec = -1; activeSourceId = null; currentItemId = nextEpisode!!.id }, primary = true)
                    TvActionButton("取消", { autoNextSec = -1 })
                }
            }
        }

        if (fatalError != null) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(0.84f)), contentAlignment = Alignment.Center) {
                Column(Modifier.widthIn(max = 620.dp).clip(RoundedCornerShape(20.dp)).background(ZfColors.SurfaceDark).padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Icon(Icons.Rounded.ErrorOutline, null, tint = ZfColors.Rose, modifier = Modifier.size(42.dp))
                    Text("播放遇到障碍", style = ZfType.PageTitle)
                    Text(fatalError!!, style = ZfType.Body)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TvActionButton("重试", { resolveAndPlay(currentItemId, activeSourceId, reset = true) }, primary = true)
                        TvActionButton("切换片源", { fatalError = null; drawerTab = DrawerTab.SOURCES; showDrawer = true })
                        if (requiresQuarkBind) TvActionButton("去绑定夸克", onOpenSettings)
                        TvActionButton("返回", onBack)
                    }
                }
            }
        }

        if (showDrawer) {
            Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().clip(RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)).background(ZfColors.SurfaceDark.copy(0.96f)).padding(horizontal = 32.dp, vertical = 18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        DrawerTab.entries.forEachIndexed { idx, t ->
                            TvFilterPill(t.label, drawerTab == t, { drawerTab = t }, if (idx == 0) Modifier.focusRequester(drawerFocus) else Modifier)
                        }
                    }
                    TvActionButton("关闭菜单", { showDrawer = false })
                }
                when (drawerTab) {
                    DrawerTab.EPISODES -> if (episodes.isEmpty()) Text("当前为单集电影，无更多选集", style = ZfType.Body) else LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(episodes, key = { it.id }) { ep ->
                            TvFilterPill(if (ep.id == currentItemId) "▶ 第 ${ep.episodeNumber} 集" else "第 ${ep.episodeNumber} 集", ep.id == currentItemId, {
                                commitProgress(); showDrawer = false; activeSourceId = null; currentItemId = ep.id
                            })
                        }
                    }
                    DrawerTab.SOURCES -> LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(sources, key = { it.id }) { src ->
                            val isCur = src.id == (plan?.sourceId ?: activeSourceId)
                            Column(Modifier.width(236.dp).clip(RoundedCornerShape(12.dp)).background(ZfColors.SurfaceElevated).padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                ZfSurface({ val keep = exoPlayer.currentPosition.coerceAtLeast(0L); showDrawer = false; resolveAndPlay(currentItemId, src.id, keep, true) }, Modifier.fillMaxWidth(), bg = if (isCur) ZfColors.GoldSoft else ZfColors.SurfaceDark, focusedBg = ZfColors.Gold, focusedFg = Color.Black, focusedBorderColor = Color.White) {
                                    Column(Modifier.padding(10.dp)) {
                                        Text("${if (src.sourceTier == "quark_premium") "⚡ 夸克 · " else "直连 · "}${src.qualityLabel ?: "标清"}", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        Text(src.cleanName.ifBlank { src.rawSourceName }, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                                TvActionButton("错源屏蔽", {
                                    scope.launch {
                                        runCatching { repo.reportSource(src.id, currentItemId) }.onSuccess {
                                            sources = sources.filterNot { it.id == src.id }; toastMsg = "已屏蔽该错源"
                                            if (isCur && sources.isNotEmpty()) { showDrawer = false; resolveAndPlay(currentItemId, sources.first().id, reset = true) }
                                        }
                                    }
                                }, Modifier.fillMaxWidth(), destructive = true)
                            }
                        }
                    }
                    DrawerTab.QUALITY -> {
                        val vs = plan?.qualityVariants.orEmpty()
                        if (vs.isEmpty()) Text("当前线路为单一自适应清晰度", style = ZfType.Body) else LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            items(vs, key = { it.id }) { v ->
                                TvFilterPill(if (v.directCdn) "${v.label} · CDN直连" else v.label, activeVariant?.id == v.id, {
                                    val keep = exoPlayer.currentPosition.coerceAtLeast(0L); showDrawer = false; plan?.let { loadIntoPlayer(it, v, extSubs, keep) }
                                })
                            }
                        }
                    }
                    DrawerTab.TRACKS -> Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("音轨：", style = ZfType.Body)
                            if (audioTracks.isEmpty()) Text("默认音轨", style = ZfType.Caption) else LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(audioTracks, key = { it.first }) { (i, l) -> TvFilterPill(l, selectedAudio == i, { selectedAudio = i; selectTrack(C.TRACK_TYPE_AUDIO, i); toastMsg = "已切换音轨" }) }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("字幕：", style = ZfType.Body)
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                item(key = "off") { TvFilterPill("关闭字幕", selectedSub == -1, { selectedSub = -1; selectTrack(C.TRACK_TYPE_TEXT, -1) }) }
                                items(subTracks, key = { it.first }) { (i, l) -> TvFilterPill(l, selectedSub == i, { selectedSub = i; selectTrack(C.TRACK_TYPE_TEXT, i); toastMsg = "已切换字幕" }) }
                            }
                        }
                    }
                    DrawerTab.SETTINGS -> Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("倍速：", style = ZfType.Body)
                            listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f).forEach { s -> TvFilterPill("${s}x", playbackSpeed == s, { playbackSpeed = s; exoPlayer.playbackParameters = PlaybackParameters(s); toastMsg = "倍速 ${s}x" }) }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            TvActionButton("跳片头 +90s", { exoPlayer.seekTo(exoPlayer.currentPosition + 90_000L); showDrawer = false; toastMsg = "已快进 90 秒" })
                            TvActionButton(when (resizeMode) { AspectRatioFrameLayout.RESIZE_MODE_FIT -> "比例：原比例"; AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "比例：全屏裁剪"; else -> "比例：铺满" }, {
                                resizeMode = when (resizeMode) { AspectRatioFrameLayout.RESIZE_MODE_FIT -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM; AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_FILL; else -> AspectRatioFrameLayout.RESIZE_MODE_FIT }
                            })
                            nextEpisode?.let { TvActionButton("下一集 (第${it.episodeNumber}集)", { commitProgress(); showDrawer = false; activeSourceId = null; currentItemId = it.id }, primary = true) }
                            TvActionButton("重新加载", { val keep = exoPlayer.currentPosition.coerceAtLeast(0L); showDrawer = false; resolveAndPlay(currentItemId, activeSourceId, keep, true) })
                        }
                    }
                }
            }
        }
    }
}
