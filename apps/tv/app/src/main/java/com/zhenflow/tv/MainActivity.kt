package com.zhenflow.tv

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.speech.RecognizerIntent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import com.zhenflow.tv.ui.screens.MainAppRoot
import com.zhenflow.tv.ui.theme.ZhenFlowTvTheme

class MainActivity : ComponentActivity() {
    private var voiceCallback: ((String) -> Unit)? = null
    private val voiceLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == Activity.RESULT_OK) {
            res.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim()?.takeIf(String::isNotEmpty)?.let { voiceCallback?.invoke(it) }
        }
        voiceCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val app = application as ZhenFlowTvApp
        setContent { ZhenFlowTvTheme { MainAppRoot(app.repository) { cb -> launchVoiceSearch(cb) } } }
    }

    private fun launchVoiceSearch(onResult: (String) -> Unit) {
        voiceCallback = onResult
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
            putExtra(RecognizerIntent.EXTRA_PROMPT, "请说出影片或演员名称")
        }
        runCatching { voiceLauncher.launch(intent) }.onFailure { Toast.makeText(this, "当前设备未安装语音识别，请使用字母键盘", Toast.LENGTH_SHORT).show() }
    }
}
