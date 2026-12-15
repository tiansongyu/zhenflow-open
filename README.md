# ZhenFlow（帧流）

[![CI](https://github.com/tiansongyu/zhenflow-open/actions/workflows/ci.yml/badge.svg)](https://github.com/tiansongyu/zhenflow-open/actions/workflows/ci.yml)
[![Rust](https://img.shields.io/badge/Rust-Edition%202024%20%7C%20Axum%200.8-orange.svg)](https://www.rust-lang.org/)
[![Web & PWA](https://img.shields.io/badge/Web%20%7C%20PWA%20%7C%20%E8%BD%A6%E6%9C%BA-React%2019%20%2B%20Vite%206-61DAFB.svg)](./apps/web)
[![Android TV](https://img.shields.io/badge/Android%20TV-Compose%20TV%20%7C%20API%2023%2B-3DDC84.svg)](./apps/tv)
[![Nintendo Switch](https://img.shields.io/badge/Switch%20%26%20Desktop-C%2B%2B17%20%7C%20Borealis%20%2B%20libmpv-E60012.svg)](./apps/native)
[![License](https://img.shields.io/badge/license-Apache--2.0%20%2F%20GPL--3.0-yellow.svg)](./LICENSE)

**简体中文** | [English](./README.en.md)

## 项目概览

**ZhenFlow（帧流）** 是一套开源、可自托管的**多端影院级 UI 排版与媒体中心框架**。通过一个轻量级 Rust 参考后端（`server/`）与统一的 REST 接口契约（[`docs/api-contract.md`](./docs/api-contract.md)），为 **桌面 Web**、**移动 PWA**、**车机影院模式**、**Android TV** 以及 **Nintendo Switch / 桌面原生端** 提供一致的 OLED 暗色影院设计语言与跨端同步体验。

下表列出了本仓库包含的全部客户端与核心模块：

| 平台 | 模块路径 | 技术栈与播放引擎 | 核心排版与交互特性 | 界面预览 |
| :--- | :--- | :--- | :--- | :---: |
| **桌面 Web 端** | [`apps/web`](./apps/web) | React 19、TypeScript、Tailwind CSS 4、Vite 6、`hls.js` | OLED 暗色影院书架（按小时随机轮换）、多维随机片库、`?bundle=true` 极速详情页与海报画廊、默认收起侧边栏的共享播控引擎（`playbackEngine`）、账号搜索历史、路由懒加载 + Brotli/Gzip 预压缩、管理后台（`/admin`） | <img src="./docs/imgs/web-home.png" alt="ZhenFlow 桌面 Web 首页" width="180"> |
| **移动 PWA 端** | [`apps/web`](./apps/web) | 响应式 Web + PWA Manifest + Service Worker | 安全区底部导航栏、屏蔽合成 `mousemove` 的触屏常驻播放器控件、内置浏览器跳出与桌面安装引导（`/install`） | <img src="./docs/imgs/mobile-pwa.png" alt="ZhenFlow 移动 PWA 首页" width="90"> |
| **车机影院模式** | [`apps/web/src/pages/car`](./apps/web/src/pages/car) | 共享 `playbackEngine` + 旧版 WebView 兼容 CSS + 空间焦点引擎 | 零登录墙免登录即看、单排高对比顶栏、严格过滤不兼容车机的 MKV/TrueHD/DTS/AC3/DoVi 片源（零黑屏回退）、默认全屏沉浸播放与右侧滑出抽屉、覆盖 `1024×600` 至 `1920×1080` 多分辨率零遮挡 | <img src="./docs/imgs/car-mode.png" alt="ZhenFlow 车机影院模式" width="180"> |
| **Android TV 端** | [`apps/tv`](./apps/tv) | Kotlin、Jetpack Compose for TV 1.1、Media3 1.9 + Jellyfin FFmpeg | 10-foot 遥控器焦点引擎、6 位码电视扫码登录、A-Z 拼音首字母搜索键盘、EAC3/DTS/TrueHD 音频软解兜底，最低支持 Android 6.0（API 23+） | — *(10-foot Compose TV)* |
| **Nintendo Switch & 桌面原生端** | [`apps/native`](./apps/native) | C++17、Borealis（Yoga）、`libmpv`、Deko3D（GPL-3.0） | Magic Morph 流体聚焦光环、液态顶栏胶囊与 120 ms 防抖切换、Tegra X1 Deko3D 三缓冲防撕裂补丁、Switch `.nro` 与 Linux 桌面模拟器 | — *(Borealis / libmpv)* |
| **参考后端框架** | [`server/`](./server) | Rust、Axum 0.8、Argon2id、JWT、原子 JSON 存储 | 零外置数据库开箱即用、非测试代码 `deny(clippy::unwrap_used)`、`visit_seed` 随机推荐、`?bundle=true` 聚合详情、去重观影历史、账号搜索历史、RFC 8628 电视/Switch 扫码登录、可插拔 `MediaProvider` 接口 | — *(REST `/api/v1`)* |

> [!IMPORTANT]
> **合规声明与零片源承诺**
>
> ZhenFlow 仅作为**开源多端 UI 排版、客户端与自托管软件框架**发布。本仓库**不提供**任何在线服务器资源、第三方爬虫、影视聚合采集站或受版权保护的视频流链接。
>
> 为便于本地快速体验全部排版与播放闭环，`server/` 默认内置 [`DemoMediaProvider`](./server/crates/zhenflow-server/src/provider/demo.rs)，仅使用合法开源协议的 **Creative Commons（CC-BY）开源电影**（Blender Foundation Open Movies）与本地实时生成的 SVG 电影海报。如需接入个人合法片库（本地 NAS、Jellyfin、Emby、Plex 或 WebDAV / HLS），请实现 [`MediaProvider`](./server/crates/zhenflow-server/src/provider/mod.rs) 接口。

## 系统架构

```mermaid
flowchart LR
    subgraph Clients["多端客户端（统一 OLED 影院设计系统）"]
        W["Web 与移动 PWA<br/>apps/web (React 19 + HLS.js)"]
        C["车机影院模式 (/car)<br/>apps/web/src/pages/car"]
        T["Android TV<br/>apps/tv (Compose TV + Media3)"]
        S["Nintendo Switch & 桌面端<br/>apps/native (Borealis + libmpv)"]
    end

    subgraph Server["Rust 参考后端框架 (server/)"]
        API["Axum REST API (/api/v1)<br/>认证 · 扫码授权 · 进度同步 · 管理后台"]
        STORE["会话与个人空间存储<br/>Argon2id · zf_device_id · 播放进度"]
        TRAIT["可插拔 MediaProvider Trait"]
        DEMO["内置 DemoMediaProvider<br/>CC-BY 开源电影 + 本地 SVG 海报"]
        CUSTOM["自定义媒体源适配器<br/>NAS · Jellyfin · Emby · WebDAV"]
    end

    W --> API
    C --> API
    T --> API
    S --> API
    API --> STORE
    API --> TRAIT
    TRAIT --> DEMO
    TRAIT -. 实现接口 .-> CUSTOM
```

## 界面实机展示

以下截图均直接截取自本仓库本地编译运行的 `zhenflow-server`（`DemoMediaProvider`）+ `apps/web`：

| 桌面端详情页与多线路切换坞 | 桌面端多维分类片库 |
| :---: | :---: |
| <img src="./docs/imgs/web-detail.png" alt="ZhenFlow 剧集详情页" width="420"> | <img src="./docs/imgs/web-discover.png" alt="ZhenFlow 片库筛选页" width="420"> |

## 工具链与平台矩阵

| 模块 | 语言 / 运行时 | 核心依赖 | 已验证目标平台 |
| :--- | :--- | :--- | :--- |
| `server/` | Rust 1.86+（Edition 2024） | Axum 0.8、Tokio 1.44、Argon2、JSONWebToken | Linux / macOS / Docker |
| `apps/web/` | Node.js 22+、TypeScript 5.8 | React 19、Vite 6、Tailwind CSS 4、`hls.js` | 现代桌面浏览器、iOS/Android PWA、车机 WebView |
| `apps/tv/` | JDK 17、Gradle 8.13、Android SDK 36 | Jetpack Compose TV 1.1、Media3 1.9、Coil 3 | Android TV / Google TV（`minSdk 23`，ARMv7/ARM64/x86_64） |
| `apps/native/` | C++17、CMake 3.15+ | Borealis（Git 子模块）、`libmpv`、`cpr`、`mbedtls` | Nintendo Switch（devkitA64 `.nro`）与 Linux 桌面端 |

## 安装与快速启动

克隆仓库：

```bash
git clone https://github.com/tiansongyu/zhenflow-open.git
cd zhenflow-open
```

### 1. 启动参考后端 + Web / 移动 PWA / 车机端（无需配置数据库）

启动 Rust 参考服务端（自动提供 `/api/v1/*` 接口、内置 CC-BY 开源影片演示库，并在 `./data` 下持久化 JSON 状态）：

```bash
cargo run -p zhenflow-server
```

新开一个终端启动 Web 前端（开发服务器自动将 `/api` 代理至 `http://127.0.0.1:8080`）：

```bash
cd apps/web
npm ci
npm run dev
```

浏览器访问以下入口：
- **桌面端 / 手机端 Web**：`http://127.0.0.1:5173/`
- **车机影院模式**：`http://127.0.0.1:5173/car`
- **PWA 桌面安装引导页**：`http://127.0.0.1:5173/install`
- **管理后台**：`http://127.0.0.1:5173/admin`（默认初始化账号：`admin` / `admin123456`，可通过环境变量 `ZHENFLOW_ADMIN_USER` 与 `ZHENFLOW_ADMIN_PASS` 覆盖）

如需用 Rust 单二进制直接托管生产构建后的 Web 静态资源：

```bash
cd apps/web && npm run build && cd ../..
ZHENFLOW_STATIC_DIR=./apps/web/dist cargo run --release -p zhenflow-server
```

### 2. 编译 Android TV 客户端（`apps/tv`）

需准备 JDK 17 与 Android SDK（配置 `ANDROID_HOME` 或 `apps/tv/local.properties`）：

```bash
cd apps/tv
./gradlew testDebugUnitTest assembleDebug
# 构建通用发布版 APK（armeabi-v7a + arm64-v8a）：
./gradlew assembleRelease
```

通过 ADB 安装到电视或机顶盒，并在设置中配置你的自托管服务端地址：

```bash
adb connect <电视IP>:5555
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### 3. 编译 Nintendo Switch 与桌面原生客户端（`apps/native`，GPL-3.0）

`apps/native` 通过 Git 子模块引入 Borealis 等原生库。构建前请先初始化子模块并应用 Deko3D 三缓冲防撕裂补丁：

```bash
cd apps/native
git submodule update --init --recursive
git -C library/borealis apply ../../patches/borealis-switch-deko3d-perf.patch

# Linux 桌面模拟器（需安装系统 libmpv 与 GLFW/SDL2）：
bash scripts/build_zhenflow_desktop.sh

# Nintendo Switch .nro（需在 devkitPro/devkita64 环境下执行）：
bash scripts/build_zhenflow_switch.sh
```

可通过编译宏 `-DZF_DEFAULT_SERVER_URL="https://your-host"` 或运行期环境变量 `ZHENFLOW_SERVER_URL=http://192.168.1.10:8080` 指定自托管服务端地址。如需自建签名 Switch OTA，可通过 `-DZF_OTA_PUBLIC_KEY_PEM="..."` 注入你自己的 RSA 公钥。

## 接入自定义媒体源（Add a Media Provider）

所有片库、搜索、详情、字幕与播放地址解析路由都统一委托给一个异步 Rust trait：[`MediaProvider`](./server/crates/zhenflow-server/src/provider/mod.rs)。

```text
server/crates/zhenflow-server/src/
├── main.rs                    # 媒体源装配与 HTTP 服务入口
├── auth.rs                    # Argon2id 认证、zf_device_id 单设备去重、RFC 8628 扫码登录
├── state.rs                   # 用户、设备会话、片单、历史、进度与审计日志存储
├── routes/
│   ├── media.rs               # /home、/catalog、/search、/media/{id}、/playback/resolve
│   ├── user.rs                # /me、/watchlist、/history、/progress
│   └── admin.rs               # /admin/overview（15m 实时在线 / 24h DAU）、用户与会话管理
└── provider/
    ├── mod.rs                 # MediaProvider trait 接口定义
    ├── demo.rs                # 内置 CC-BY 开源电影演示实现
    └── my_nas.rs              # <-- 在此新增你的 NAS / Jellyfin / Emby / WebDAV 适配器
```

接入步骤：

1. 在 `server/crates/zhenflow-server/src/provider/my_provider.rs` 中实现 `MediaProvider` 的核心方法（`home_shelves`、`list_catalog`、`search`、`suggest`、`get_media_detail`、`get_media_items`、`get_item`、`get_item_sources`、`get_item_subtitles`、`resolve_playback`）。
2. 在 `server/crates/zhenflow-server/src/main.rs` 中将 `DemoMediaProvider` 替换为你的适配器实例。
3. 无需修改任何前端代码，Web、移动 PWA、车机模式、Android TV 与 Switch 客户端即可立即浏览并播放你的自有媒体库。

如果你希望用 Go、Node.js 或 Python 实现后端，直接按 [`docs/api-contract.md`](./docs/api-contract.md) 实现对应 `/api/v1/*` 接口即可。

## Docker 部署

单容器构建并运行 Rust 后端与生产版 Web 前端：

```bash
cd docker
docker compose up -d --build
curl -fsS http://127.0.0.1:8080/api/v1/health/ready
```

仓库同时提供支持 `zstd`/`gzip` 压缩与 `/assets/*` 不可变长缓存的生产反代模板：[`docker/Caddyfile`](./docker/Caddyfile)。

## 开发与自动化验证

每个模块均自带快速、独立的自动化测试：

```bash
# 1. Rust 参考后端集成测试与生产零 unwrap 门禁
cargo test --locked --workspace
cargo clippy --locked --workspace --lib --bins -- -D clippy::unwrap_used

# 2. Web / 移动 PWA / 车机属性测试、React Rules of Hooks AST 检查、零禁用词与生产构建（含 .br/.gz 预压缩）
cd apps/web
npm run build
node --experimental-strip-types --test tests/*.test.ts

# 3. Android TV JVM 单元测试与不变量验证
cd ../tv
./gradlew testDebugUnitTest

# 4. Nintendo Switch / 桌面端 C++17 属性与结构不变量测试（26 套）
cd ../native
g++ -std=c++17 -O2 -Izhenflow_client/include zhenflow_client/tests/zf_property_tests.cpp -lpthread -o /tmp/zf_native_tests
/tmp/zf_native_tests
```

## 开源协议

本仓库按组件划分开源协议（详见 [`LICENSE`](./LICENSE) 与 [`NOTICE`](./NOTICE)）：

- **`server/`、`apps/web/`、`apps/tv/`、`docker/`、`docs/`**：[Apache License 2.0](./LICENSE)
- **`apps/native/`** *（基于 Borealis / `wiliwili` 衍生的 Nintendo Switch & 桌面原生客户端）*：[GNU General Public License v3.0](./apps/native/LICENSE)

## 引用

如果你在项目或研究中使用了 ZhenFlow 的多端架构或界面框架，欢迎引用：

```bibtex
@software{tiansongyu2026zhenflow,
  author = {Songyu Tian},
  title = {ZhenFlow: Open-Source Multi-Screen Cinema UI and Media-Center Framework},
  url = {https://github.com/tiansongyu/zhenflow-open},
  year = {2026}
}
```

## 致谢

ZhenFlow 的实现离不开以下优秀开源项目：

- [xfangfang/wiliwili](https://github.com/xfangfang/wiliwili) 与 [xfangfang/borealis](https://github.com/xfangfang/borealis)（Nintendo Switch 与桌面原生界面框架）
- [mpv-player/mpv](https://github.com/mpv-player/mpv) 与 [video-dev/hls.js](https://github.com/video-dev/hls.js)
- [androidx/media (Media3)](https://github.com/androidx/media) 与 [jellyfin/jellyfin-androidtv](https://github.com/jellyfin/jellyfin-androidtv) FFmpeg 音频软解组件
- [Blender Foundation Open Movies](https://studio.blender.org/films/)（`DemoMediaProvider` 所引用的 CC-BY 开源演示影片）
