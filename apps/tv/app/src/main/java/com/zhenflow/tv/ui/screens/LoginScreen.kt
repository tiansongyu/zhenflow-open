package com.zhenflow.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import com.zhenflow.tv.data.model.TvQrStartResponse
import com.zhenflow.tv.data.repository.ZhenFlowRepository
import com.zhenflow.tv.player.PlaybackHealth
import com.zhenflow.tv.ui.components.QrCodeCard
import com.zhenflow.tv.ui.components.TvActionButton
import com.zhenflow.tv.ui.components.TvFilterPill
import com.zhenflow.tv.ui.theme.ZfColors
import com.zhenflow.tv.ui.theme.ZfType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun LoginScreen(repo: ZhenFlowRepository, onAuthenticated: () -> Unit) {
    val scope = rememberCoroutineScope()
    var isRegister by remember { mutableStateOf(false) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var submitting by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    var qrSession by remember { mutableStateOf<TvQrStartResponse?>(null) }
    var qrStatus by remember { mutableStateOf("正在生成电视扫码登录二维码...") }
    var qrNonce by remember { mutableIntStateOf(0) }

    LaunchedEffect(qrNonce) {
        qrSession = null; qrStatus = "正在连接服务生成二维码..."
        runCatching { repo.startTvQrLogin() }.onSuccess { started ->
            qrSession = started; qrStatus = "手机扫码后点击「确认授权」即可免密登录"
            var elapsed = 0L
            while (elapsed < started.expiresInSec) {
                delay(2500); elapsed += 2
                when (runCatching { repo.pollTvQrLogin(started.sessionId) }.getOrNull()?.status) {
                    "approved" -> { qrStatus = "授权成功，正在进入影院..."; onAuthenticated(); return@LaunchedEffect }
                    "expired" -> { qrStatus = "二维码已过期，请点击下方刷新"; return@LaunchedEffect }
                }
            }
            qrStatus = "二维码已过期，请点击下方刷新"
        }.onFailure { qrStatus = "二维码暂不可用（请用右侧账号密码登录）：${PlaybackHealth.sanitizeErrorMessage(it, "网络异常")}" }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = ZfColors.Gold, unfocusedBorderColor = ZfColors.BorderSubtle,
        focusedTextColor = Color.White, unfocusedTextColor = ZfColors.TextPrimary, cursorColor = ZfColors.Gold,
    )

    Column(
        Modifier.fillMaxSize().background(Brush.radialGradient(listOf(Color(0xFF151C2E), ZfColors.Obsidian))).padding(horizontal = 44.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(ZfColors.Gold), contentAlignment = Alignment.Center) {
                Icon(Icons.Rounded.Tv, null, tint = Color.Black, modifier = Modifier.size(24.dp))
            }
            Column {
                Text("ZhenFlow TV · 私人大屏影院", style = ZfType.PageTitle)
                Text("全端账号自动同步（网页 / 手机 / 电视观影进度、收藏与偏好共用）", style = ZfType.Caption.copy(color = ZfColors.TextSecondary))
            }
        }

        Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            Column(
                Modifier.weight(0.92f).fillMaxHeight().clip(RoundedCornerShape(20.dp)).background(ZfColors.SurfaceDark).padding(18.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Rounded.QrCode2, null, tint = ZfColors.Gold, modifier = Modifier.size(20.dp))
                    Text("推荐 · 手机扫码免密登录", style = ZfType.SectionTitle)
                }
                Spacer(Modifier.height(10.dp))
                QrCodeCard(qrSession?.verifyUrl ?: "", "用手机相机 / 微信扫码", qrStatus, qrSession?.shortCode, 152.dp)
                Spacer(Modifier.height(10.dp))
                TvActionButton("刷新二维码", { qrNonce++ }, icon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(16.dp)) })
            }

            Column(
                Modifier.weight(1.15f).fillMaxHeight().clip(RoundedCornerShape(20.dp)).background(ZfColors.SurfaceDark).padding(18.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvFilterPill("账号密码登录", !isRegister, { isRegister = false; errorMsg = null })
                    TvFilterPill("注册新账号", isRegister, { isRegister = true; errorMsg = null })
                }
                OutlinedTextField(username, { username = it }, label = { Text("用户名（字母/数字/下划线）", color = ZfColors.TextSecondary) }, singleLine = true, colors = fieldColors, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("密码", color = ZfColors.TextSecondary) }, singleLine = true, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), colors = fieldColors, modifier = Modifier.fillMaxWidth())
                if (isRegister) OutlinedTextField(displayName, { displayName = it }, label = { Text("昵称（可选）", color = ZfColors.TextSecondary) }, singleLine = true, colors = fieldColors, modifier = Modifier.fillMaxWidth())
                if (!errorMsg.isNullOrBlank()) Text(errorMsg!!, color = ZfColors.Rose, fontSize = 13.sp, fontWeight = FontWeight.Medium)

                TvActionButton(
                    text = if (submitting) "正在连接..." else if (isRegister) "注册并进入" else "立即登录",
                    primary = true, enabled = !submitting && username.isNotBlank() && password.length >= 6,
                    icon = { Icon(Icons.AutoMirrored.Rounded.Login, null, modifier = Modifier.size(18.dp)) },
                    onClick = {
                        scope.launch {
                            submitting = true; errorMsg = null
                            runCatching {
                                if (isRegister) repo.register(username, password, displayName) else repo.login(username, password)
                            }.onSuccess { onAuthenticated() }.onFailure { errorMsg = PlaybackHealth.sanitizeErrorMessage(it, "登录失败，请稍后重试") }
                            submitting = false
                        }
                    },
                )
            }
        }
    }
}
