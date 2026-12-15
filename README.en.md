# ZhenFlow

[![CI](https://github.com/tiansongyu/zhenflow-open/actions/workflows/ci.yml/badge.svg)](https://github.com/tiansongyu/zhenflow-open/actions/workflows/ci.yml)
[![Rust](https://img.shields.io/badge/Rust-Edition%202024%20%7C%20Axum%200.8-orange.svg)](https://www.rust-lang.org/)
[![Web & PWA](https://img.shields.io/badge/Web%20%7C%20PWA%20%7C%20Car-React%2019%20%2B%20Vite%206-61DAFB.svg)](./apps/web)
[![Android TV](https://img.shields.io/badge/Android%20TV-Compose%20TV%20%7C%20API%2023%2B-3DDC84.svg)](./apps/tv)
[![Nintendo Switch](https://img.shields.io/badge/Switch%20%26%20Desktop-C%2B%2B17%20%7C%20Borealis%20%2B%20libmpv-E60012.svg)](./apps/native)
[![License](https://img.shields.io/badge/license-Apache--2.0%20%2F%20GPL--3.0-yellow.svg)](./LICENSE)

[简体中文](./README.md) | **English**

## Overview

**ZhenFlow** is an open-source, self-hosted **multi-screen cinema UI and media-center framework**. One lightweight Rust backend (`server/`) and canonical REST contract ([`docs/api-contract.md`](./docs/api-contract.md)) drive a unified OLED cinema design system across **Desktop Web**, **Mobile PWA**, **In-Car Theater Mode**, **Android TV**, and **Nintendo Switch / Desktop Native**.

The table below lists all included clients and modules in this repository:

| Platform | Module Path | Stack & Player Engine | Key Layout & Interaction Highlights | Preview |
| :--- | :--- | :--- | :--- | :---: |
| **Desktop Web** | [`apps/web`](./apps/web) | React 19, TypeScript, Tailwind CSS 4, Vite 6, `hls.js` | OLED cinema shelves (hourly & visit-seed randomized), randomized catalog, single-roundtrip `?bundle=true` detail with poster gallery, shared headless `playbackEngine` with collapsed-by-default side rail, account search history, route code-splitting + Brotli/Gzip precompression, Admin Portal (`/admin`) | <img src="./docs/imgs/web-home.png" alt="ZhenFlow Desktop Web Home" width="180"> |
| **Mobile PWA** | [`apps/web`](./apps/web) | Responsive Web + PWA Manifest + Service Worker | Safe-area bottom tab bar, tap-to-toggle touch player controls (filtering synthetic `mousemove`), in-app browser install guide (`/install`) | <img src="./docs/imgs/mobile-pwa.png" alt="ZhenFlow Mobile PWA Home" width="90"> |
| **In-Car Theater** | [`apps/web/src/pages/car`](./apps/web/src/pages/car) | Shared `playbackEngine` + Legacy-WebView CSS + Spatial Focus Engine | Zero forced login wall, sleek single-row top bar, strict zero-MKV / incompatible-codec filter (TrueHD/DTS/AC3/DoVi) with zero black-screen fallback, full-bleed player with collapsed glass drawer, verified zero-occlusion across `1024×600` to `1920×1080` | <img src="./docs/imgs/car-mode.png" alt="ZhenFlow In-Car Theater Mode" width="180"> |
| **Android TV** | [`apps/tv`](./apps/tv) | Kotlin, Jetpack Compose for TV 1.1, Media3 1.9 + Jellyfin FFmpeg | 10-foot D-Pad focus UI, 6-digit QR device login, A-Z Pinyin search keyboard, EAC3/DTS/TrueHD software audio fallback, Android 6.0+ (API 23+) | — *(10-foot Compose TV)* |
| **Nintendo Switch & Desktop** | [`apps/native`](./apps/native) | C++17, Borealis (Yoga), `libmpv`, Deko3D (GPL-3.0) | Magic Morph gliding focus cursor, liquid tab pill with 120 ms debounce, Tegra X1 Deko3D triple-buffer patch, Switch `.nro` & Linux desktop simulator | — *(Borealis / libmpv)* |
| **Reference Backend** | [`server/`](./server) | Rust, Axum 0.8, Argon2id, JWT, Atomic JSON Store | Zero-database quick start, non-test `deny(clippy::unwrap_used)`, `visit_seed` randomized discovery, `?bundle=true` detail bundle, deduplicated watch history, account search history, RFC 8628 TV/Switch QR auth, pluggable `MediaProvider` trait | — *(REST `/api/v1`)* |

> [!IMPORTANT]
> **Legal Scope & Zero Media Content Guarantee**
>
> ZhenFlow is strictly an **open-source UI, client, and self-hosted software framework**. This repository **does not** provide hosted servers, third-party scrapers, VOD aggregators, or copyrighted video streams.
>
> Out of the box, `server/` runs [`DemoMediaProvider`](./server/crates/zhenflow-server/src/provider/demo.rs) seeded solely with openly licensed **Creative Commons (CC-BY)** films (Blender Foundation Open Movies) and locally rendered SVG artwork so every screen works immediately. To connect your own personal library (NAS, Jellyfin, Emby, Plex, or WebDAV/HLS), implement the [`MediaProvider`](./server/crates/zhenflow-server/src/provider/mod.rs) trait.

## Architecture

```mermaid
flowchart LR
    subgraph Clients["Multi-Screen Clients (Unified OLED Design System)"]
        W["Web & Mobile PWA<br/>apps/web (React 19 + HLS.js)"]
        C["In-Car Mode (/car)<br/>apps/web/src/pages/car"]
        T["Android TV<br/>apps/tv (Compose TV + Media3)"]
        S["Nintendo Switch & Desktop<br/>apps/native (Borealis + libmpv)"]
    end

    subgraph Server["Reference Backend Framework (server/)"]
        API["Axum REST API (/api/v1)<br/>Auth · QR Flow · Sync · Admin"]
        STORE["Session & Library Store<br/>Argon2id · zf_device_id · Progress"]
        TRAIT["Pluggable MediaProvider Trait"]
        DEMO["Built-in DemoMediaProvider<br/>CC-BY Open Movies + Local SVG"]
        CUSTOM["Your Provider<br/>NAS · Jellyfin · Emby · WebDAV"]
    end

    W --> API
    C --> API
    T --> API
    S --> API
    API --> STORE
    API --> TRAIT
    TRAIT --> DEMO
    TRAIT -. implement .-> CUSTOM
```

## UI Showcase

All screenshots below are captured directly from a local build of this repository running `zhenflow-server` (`DemoMediaProvider`) + `apps/web`:

| Desktop Detail & Multi-Source Dock | Desktop Multi-Dimensional Catalog |
| :---: | :---: |
| <img src="./docs/imgs/web-detail.png" alt="ZhenFlow Series Detail Page" width="420"> | <img src="./docs/imgs/web-discover.png" alt="ZhenFlow Discover Catalog Page" width="420"> |

## Toolchain Matrix

| Component | Language / Runtime | Core Dependencies | Verified Target |
| :--- | :--- | :--- | :--- |
| `server/` | Rust 1.86+ (Edition 2024) | Axum 0.8, Tokio 1.44, Argon2, JSONWebToken | Linux / macOS / Docker |
| `apps/web/` | Node.js 22+, TypeScript 5.8 | React 19, Vite 6, Tailwind CSS 4, `hls.js` | Modern Desktop, iOS/Android PWA, Car WebView |
| `apps/tv/` | JDK 17, Gradle 8.13, Android SDK 36 | Jetpack Compose TV 1.1, Media3 1.9, Coil 3 | Android TV / Google TV (`minSdk 23`, ARMv7/ARM64/x86_64) |
| `apps/native/` | C++17, CMake 3.15+ | Borealis (submodule), `libmpv`, `cpr`, `mbedtls` | Nintendo Switch (devkitA64 `.nro`) & Linux Desktop |

## Installation & Quick Start

Clone the repository:

```bash
git clone https://github.com/tiansongyu/zhenflow-open.git
cd zhenflow-open
```

### 1. Reference Backend + Web / Mobile PWA / Car Mode (Zero External Database)

Start the Rust reference server (serves `/api/v1/*` with built-in CC-BY demo catalog and atomic JSON persistence under `./data`):

```bash
cargo run -p zhenflow-server
```

In a second terminal, start the Web frontend (automatically proxies `/api` to `http://127.0.0.1:8080`):

```bash
cd apps/web
npm ci
npm run dev
```

Open in your browser:
- **Desktop / Mobile Web**: `http://127.0.0.1:5173/`
- **In-Car Theater Mode**: `http://127.0.0.1:5173/car`
- **PWA Install Guide**: `http://127.0.0.1:5173/install`
- **Admin Portal**: `http://127.0.0.1:5173/admin` (default bootstrap credentials: `admin` / `admin123456`, override via `ZHENFLOW_ADMIN_USER` & `ZHENFLOW_ADMIN_PASS`)

To serve the production Web bundle directly from the Rust binary:

```bash
cd apps/web && npm run build && cd ../..
ZHENFLOW_STATIC_DIR=./apps/web/dist cargo run --release -p zhenflow-server
```

### 2. Android TV Client (`apps/tv`)

Requires JDK 17 and Android SDK (`ANDROID_HOME` or `apps/tv/local.properties`):

```bash
cd apps/tv
./gradlew testDebugUnitTest assembleDebug
# Release APK (armeabi-v7a + arm64-v8a):
./gradlew assembleRelease
```

Install via ADB and point the app to your self-hosted server URL:

```bash
adb connect <tv-ip>:5555
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### 3. Nintendo Switch & Desktop Native Client (`apps/native`, GPL-3.0)

`apps/native` uses Borealis and `libmpv` as Git submodules. Initialize submodules inside `apps/native` and apply the Deko3D triple-buffer / anti-tearing patch before building:

```bash
cd apps/native
git submodule update --init --recursive
git -C library/borealis apply ../../patches/borealis-switch-deko3d-perf.patch

# Linux Desktop simulator (requires system libmpv & GLFW/SDL2):
bash scripts/build_zhenflow_desktop.sh

# Nintendo Switch .nro (inside devkitPro/devkita64 environment):
bash scripts/build_zhenflow_switch.sh
```

Configure your self-hosted backend at build time (`-DZF_DEFAULT_SERVER_URL="https://your-host"`) or runtime (`ZHENFLOW_SERVER_URL=http://192.168.1.10:8080`). For self-hosted signed Switch OTA builds, pass your own RSA public key via `-DZF_OTA_PUBLIC_KEY_PEM="..."`.

## Add a Media Provider

All catalog, search, metadata, subtitle, and playback-resolution endpoints delegate to a single async Rust trait: [`MediaProvider`](./server/crates/zhenflow-server/src/provider/mod.rs).

```text
server/crates/zhenflow-server/src/
├── main.rs                    # Provider wiring & HTTP server bootstrap
├── auth.rs                    # Argon2id auth, zf_device_id dedup, RFC 8628 TV/Switch QR flow
├── state.rs                   # Users, sessions, watchlist, history, progress, audits
├── routes/
│   ├── media.rs               # /home, /catalog, /search, /media/{id}, /playback/resolve
│   ├── user.rs                # /me, /watchlist, /history, /progress
│   └── admin.rs               # /admin/overview (15m online / 24h DAU), users, sessions
└── provider/
    ├── mod.rs                 # MediaProvider trait definition
    ├── demo.rs                # Built-in CC-BY Open Movies provider
    └── my_nas.rs              # <-- Add your own NAS / Jellyfin / Emby / WebDAV adapter here
```

To plug in your own legal media backend:

1. Create `server/crates/zhenflow-server/src/provider/my_provider.rs` implementing `MediaProvider` (`home_shelves`, `list_catalog`, `search`, `suggest`, `get_media_detail`, `get_media_items`, `get_item`, `get_item_sources`, `get_item_subtitles`, `resolve_playback`).
2. Swap `DemoMediaProvider` for your provider in `server/crates/zhenflow-server/src/main.rs`.
3. Every screen — Web, Mobile PWA, Car Mode, Android TV, and Nintendo Switch — immediately consumes your library with zero client changes.

See [`docs/api-contract.md`](./docs/api-contract.md) if you prefer implementing the backend in Go, Node.js, or Python instead of Rust.

## Docker

Build and run the self-contained Rust server + production Web bundle in one container:

```bash
cd docker
docker compose up -d --build
curl -fsS http://127.0.0.1:8080/api/v1/health/ready
```

An optional production reverse-proxy template with `zstd`/`gzip` compression and immutable `/assets/*` caching is provided in [`docker/Caddyfile`](./docker/Caddyfile).

## Development & Verification

Every component ships with fast, self-contained automated tests:

```bash
# 1. Rust reference backend tests & non-test unwrap guard
cargo test --locked --workspace
cargo clippy --locked --workspace --lib --bins -- -D clippy::unwrap_used

# 2. Web / Mobile PWA / Car Mode production build (with .br/.gz precompression) + property & AST tests
cd apps/web
npm run build
node --experimental-strip-types --test tests/*.test.ts

# 3. Android TV JVM unit & invariant tests
cd ../tv
./gradlew testDebugUnitTest

# 4. Native Switch/Desktop C++17 property & structural invariant tests (26 suites)
cd ../native
g++ -std=c++17 -O2 -Izhenflow_client/include zhenflow_client/tests/zf_property_tests.cpp -lpthread -o /tmp/zf_native_tests
/tmp/zf_native_tests
```

## License

This repository uses component-scoped open-source licensing (see [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE)):

- **`server/`, `apps/web/`, `apps/tv/`, `docker/`, `docs/`**: [Apache License 2.0](./LICENSE)
- **`apps/native/`** *(Nintendo Switch & Desktop client derived from Borealis / `wiliwili`)*: [GNU General Public License v3.0](./apps/native/LICENSE)

## Citation

If you reference or build upon ZhenFlow's multi-screen architecture or UI framework:

```bibtex
@software{tiansongyu2026zhenflow,
  author = {Songyu Tian},
  title = {ZhenFlow: Open-Source Multi-Screen Cinema UI and Media-Center Framework},
  url = {https://github.com/tiansongyu/zhenflow-open},
  year = {2026}
}
```

## Acknowledgements

ZhenFlow builds on the work of outstanding open-source projects:

- [xfangfang/wiliwili](https://github.com/xfangfang/wiliwili) and [xfangfang/borealis](https://github.com/xfangfang/borealis) (Nintendo Switch & Desktop native UI architecture)
- [mpv-player/mpv](https://github.com/mpv-player/mpv) and [video-dev/hls.js](https://github.com/video-dev/hls.js)
- [androidx/media (Media3)](https://github.com/androidx/media) and [jellyfin/jellyfin-androidtv](https://github.com/jellyfin/jellyfin-androidtv) FFmpeg audio decoder
- [Blender Foundation Open Movies](https://studio.blender.org/films/) (CC-BY open films referenced by `DemoMediaProvider`)
