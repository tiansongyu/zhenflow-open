package com.zhenflow.tv.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.MaterialTheme as TvMaterialTheme
import androidx.tv.material3.darkColorScheme as tvDarkColorScheme
import androidx.compose.material3.MaterialTheme as M3MaterialTheme

object ZfColors {
    val Obsidian = Color(0xFF07090F)
    val SurfaceDark = Color(0xFF10141F)
    val SurfaceElevated = Color(0xFF171D2B)
    val SurfaceFocused = Color(0xFF21293C)
    val BorderSubtle = Color(0x26FFFFFF)
    val Gold = Color(0xFFF5A524)
    val GoldSoft = Color(0x33F5A524)
    val Indigo = Color(0xFF6E8EFB)
    val IndigoSoft = Color(0x2E6E8EFB)
    val Emerald = Color(0xFF34D399)
    val EmeraldSoft = Color(0x2934D399)
    val Rose = Color(0xFFFB7185)
    val RoseSoft = Color(0x29FB7185)
    val TextPrimary = Color(0xFFF4F6FA)
    val TextSecondary = Color(0xFFA7B2C6)
    val TextMuted = Color(0xFF6B768C)
}

object ZfType {
    val HeroTitle = TextStyle(fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, color = ZfColors.TextPrimary, lineHeight = 40.sp)
    val PageTitle = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.Bold, color = ZfColors.TextPrimary, lineHeight = 32.sp)
    val SectionTitle = TextStyle(fontSize = 19.sp, fontWeight = FontWeight.Bold, color = ZfColors.TextPrimary)
    val CardTitle = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = ZfColors.TextPrimary)
    val Body = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Normal, color = ZfColors.TextSecondary, lineHeight = 20.sp)
    val Caption = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium, color = ZfColors.TextMuted)
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun ZhenFlowTvTheme(content: @Composable () -> Unit) {
    M3MaterialTheme(
        colorScheme = darkColorScheme(
            primary = ZfColors.Gold, onPrimary = Color.Black, secondary = ZfColors.Indigo,
            background = ZfColors.Obsidian, surface = ZfColors.SurfaceDark, onSurface = ZfColors.TextPrimary, error = ZfColors.Rose,
        ),
    ) {
        TvMaterialTheme(
            colorScheme = tvDarkColorScheme(
                primary = ZfColors.Gold, onPrimary = Color.Black, secondary = ZfColors.Indigo,
                background = ZfColors.Obsidian, surface = ZfColors.SurfaceDark, onSurface = ZfColors.TextPrimary, error = ZfColors.Rose,
            ),
            content = content,
        )
    }
}
