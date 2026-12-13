# ZhenFlow TV (Android TV / 小米盒子 / 创维酷开通用版)

**ZhenFlow TV** 是 ZhenFlow 私人影院的原生 Android TV 客户端，面向 **创维 75A4D Pro（酷开系统 9）**、**小米盒子 4S / 4S Pro / 4S Max / 5（MIUI for TV / 澎湃 OS）** 以及所有 **Android TV / Google TV** 电视与机顶盒设计，最低兼容 **Android 6.0 (API 23)**，内置 `armeabi-v7a` + `arm64-v8a` 双架构原生解码库。

## 核心技术栈（开源最佳实践选型）

| 层级 | 开源框架 / 组件 | 选型原因 |
| :--- | :--- | :--- |
| **TV UI 框架** | **Jetpack Compose for TV (`androidx.tv:tv-material:1.1.0`)** + Material 3 | Google 官方现代电视 UI 标准（取代已废弃的 Leanback），原生 10-foot D-Pad 焦点引擎、焦点缩放与高对比度金边高亮，最低支持 Android 5.0+ |
| **视频播放引擎** | **AndroidX Media3 (`1.9.0`)** + `OkHttpDataSource` | 原生 `MediaCodec` 4K/HDR10/H.265/AV1 硬解；支持自定义请求头（**支持自托管媒体直连，零服务端中转**）；完整 HLS/MP4/MKV 与外挂/内嵌字幕支持 |
| **音频全格式解码** | **Jellyfin Media3 FFmpeg Decoder (`org.jellyfin.media3:media3-ffmpeg-decoder:1.9.0+1`)** | 解决电视盒子常见 4K 原盘 **EAC3 / AC3 / DTS / TrueHD / FLAC 有画无声**问题，无硬件直通时自动软解输出 |
| **图片加载与内存优化** | **Coil 3 (`3.3.0`)** + ZhenFlow WebP 代理 | 自动请求 `?w=360&fmt=webp` 缩略图与三级裂图回退（WebP → 原图 → 渐变字体海报），限制内存缓存 ≤ 18%，保证 2GB/3GB 盒子不 OOM |
| **网络与会话** | **Retrofit 2 + OkHttp 4 + Kotlinx Serialization + DataStore** | 单飞线程安全 401 Token 自动刷新；支持 HTTPS 域名 (`https://cinema.example.com`) 与国内直连 IP (`http://192.168.1.10:8080`) 一键切换 |
| **电视二维码** | **ZXing Core (`3.5.3`)** | 生成高容错（H 级）高清二维码，同时支持 **电视免密扫码登录** 与 **夸克双通道扫码绑定** |

## 功能全覆盖（对标网页端全部能力）

- **账号与多端同步**：支持 **手机扫码免密登录（6 位授权码）**、账号密码登录与注册；观影历史、收藏片单、播放进度、已绑定的夸克通道全端自动同步。
- **首页影院巨幕**：焦点联动动态 Hero 剧照横幅 + 继续观看进度货架 + 我的想看 + 全部动态榜单书架。
- **片库发现筛选**：分类（电影/剧集/动漫/综艺/纪录片）× 地区 × 类型 × 年代 × 排序 × 仅看可播，5 列无限分页海报墙。
- **遥控器零痛苦搜索**：左侧 **A-Z / 0-9 拼音首字母键盘**（直连后端 `media_aliases.pinyin_abbr`，按 `KB` 秒出《狂飙》）+ **语音搜索** + 最近搜索历史 + 热门标签 + **可点击演职员卡片**。
- **沉浸式详情与选集**：多季切换 + 50 集分页跳转 + 正/倒序切换（仅点击播放，杜绝焦点滑过误搜）；片源舱展示夸克原画与去广告直连线路并支持 **一键错源屏蔽**。
- **专业级电视播放器**：
  - **遥控器全快捷键**：`确认` 暂停/呼出 HUD、`←/→` ±10s 快进退、`↓/菜单` 打开 5 标签控制抽屉（选集 / 片源与错源屏蔽 / 画质 / 音轨与字幕 / 倍速与跳片头+90s）、`↑` 开关 QoE 码率解码信息条、`返回` 双按防误退。
  - **自愈看门狗**：3.5s 有声黑屏检测 + 15s 缓冲停滞自愈 + 自动降级画质/切备选线路 + 8 秒有效观影门槛防历史污染 + 播放 10 秒后台预热下一集与片尾自动连播倒计时。
- **设置与夸克管理**：查看/扫码绑定 **⚡ QuarkTV 直连通道** 与 **Web 自动转存通道**、一键刷新保活、清理网盘 `/ZhenFlow_Cache` 缓存、管理已登录设备会话、查看本机硬件解码能力探测。

## 编译与安装指南

### 编译 APK
```bash
# 单元测试 + Debug APK（含 x86_64 模拟器架构）
./gradlew testDebugUnitTest assembleDebug

# 发布版 TV 通用 APK（armeabi-v7a + arm64-v8a，兼容创维 75A4D Pro 与全系小米盒子）
./gradlew assembleRelease
```

### 安装到创维 75A4D Pro / 小米盒子
- **网络 ADB 推送（最省心）**：在电视/盒子开启网络 ADB 调试，电脑或手机（甲壳虫 ADB 助手）执行：
  ```bash
  adb connect <电视IP>:5555
  adb install -r app/build/outputs/apk/release/app-release.apk
  ```
- **U 盘安装**：
  - **创维 75A4D Pro（酷开系统）**：在「设置 → 本机信息 → 更多信息」按遥控器 `上上下下左右左右` 打开调试权限（应用调试密码常见为 `69573028`），插入 U 盘安装 APK。
  - **小米盒子（澎湃 OS）**：在「设置 → 账号与安全」允许未知来源应用，断开网络后插入 U 盘通过「高清播放器」安装 APK。
