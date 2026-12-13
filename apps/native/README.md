# ZhenFlow Native (Nintendo Switch & Desktop)

Native GPL-3.0 client for **ZhenFlow (帧流)** built with Borealis + `libmpv` + `cpr` + `QR-Code-generator`.

## Features
- Mandatory authentication via RFC 8628 Switch QR Device Flow or username/password
- Full worldwide catalog explorer (`/api/v1/catalog`) + Pinyin & worldwide search (`/api/v1/search`)
- Personal watchlist, watch history, millisecond progress sync & 92% cross-episode auto-advance
- Real Quark Drive BYOA QR binding, own-drive `/ZhenFlow_Cache` transfer playback, and parallel clean multi-source dock
- Full `libmpv` cinema player controls: speed (`0.5x–3.0x`), multi-resolution / cross-source switch, embedded + Quark + OpenSubtitles v3 online subtitles, subtitle sync delay & font scale, aspect ratio, and multi-audio tracks
- Bundled Source Han Sans CN (`switch_font.ttf`) in romfs so Simplified Chinese renders cleanly on every Switch region and emulator

## Build
```bash
# Nintendo Switch (.nro, inside devkitPro/devkita64)
bash scripts/build_zhenflow_switch.sh

# Linux Desktop (Borealis simulator)
bash scripts/build_zhenflow_desktop.sh
```

## Switch OTA

Install the first OTA-capable NRO at `/switch/ZhenFlow/ZhenFlow.nro` on the SD card. Keep launching this entry. It checks the release manifest at startup and hands off to a newer signed NRO under `/switch/ZhenFlow-updates/`. If the loader has no next-load support, open the downloaded NRO from that directory.

For a release, increment the version components in CMakeLists.txt, run the Switch build, then publish from the host with SSH access to the your self-hosted ZhenFlow server:

```sh
python3 scripts/your-ota-publisher.py cmake-build-switch/ZhenFlow.nro
```

The publisher reads the version from the NACP, uploads the NRO first, and switches the signed manifest last. Keep the release host's private key outside the static directory. Installed clients pin its public key.
