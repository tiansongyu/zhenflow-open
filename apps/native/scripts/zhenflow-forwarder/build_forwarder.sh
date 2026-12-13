#!/usr/bin/env bash
set -euo pipefail

# Build ZhenFlow Switch NSP Forwarder (nx-hbloader) exefs + control assets,
# and pack ZhenFlow-Forwarder.nsp when PROD_KEYS is supplied.
#
# Usage:
#   # 1) Compile exefs + control only (no prod.keys required):
#   ./scripts/zhenflow-forwarder/build_forwarder.sh
#
#   # 2) Compile and pack installable NSP using your Switch's dumped prod.keys:
#   PROD_KEYS=/path/to/prod.keys ./scripts/zhenflow-forwarder/build_forwarder.sh

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="${OUT_DIR:-$REPO_ROOT/build-forwarder}"
TITLE_ID="010ff000ffff0020"
TITLE_NAME="ZhenFlow"
AUTHOR="ZhenFlow"
VERSION="${APP_VERSION:-0.1.8}"

mkdir -p "$OUT_DIR/exefs" "$OUT_DIR/control" "$OUT_DIR/logo"

# Compile inside devkitA64 Docker if devkitPro isn't installed directly on host
if [[ -z "${DEVKITPRO:-}" ]]; then
    docker run --rm --network none \
        -v "$REPO_ROOT:/data:ro" \
        -v "$OUT_DIR:/out" \
        -w /data/scripts/zhenflow-forwarder \
        devkitpro/devkita64:20251117 bash -c "
            set -euo pipefail
            CC=/opt/devkitpro/devkitA64/bin/aarch64-none-elf-gcc
            CFLAGS='-march=armv8-a -mtune=cortex-a57 -mtp=soft -fPIE -g -Wall -O2 -ffunction-sections -D__SWITCH__ -DVERSION=\"2.4.3\" -I/opt/devkitpro/libnx/include'
            LDFLAGS='-L/opt/devkitpro/libnx/lib -specs=/opt/devkitpro/libnx/switch.specs -march=armv8-a -mtune=cortex-a57 -mtp=soft -fPIE -g'
            \$CC \$CFLAGS -c source/main.c -o /out/main.o
            \$CC \$CFLAGS -c source/trampoline.s -o /out/trampoline.o
            \$CC \$LDFLAGS /out/main.o /out/trampoline.o -lnx -o /out/nsp_forwarder.elf
            /opt/devkitpro/tools/bin/elf2nso /out/nsp_forwarder.elf /out/exefs/main
            /opt/devkitpro/tools/bin/npdmtool zhenflow.json /out/exefs/main.npdm
            /opt/devkitpro/tools/bin/nacptool --create '$TITLE_NAME' '$AUTHOR' '$VERSION' /out/control/control.nacp
        "
else
    CC="$DEVKITPRO/devkitA64/bin/aarch64-none-elf-gcc"
    CFLAGS="-march=armv8-a -mtune=cortex-a57 -mtp=soft -fPIE -g -Wall -O2 -ffunction-sections -D__SWITCH__ -DVERSION=\"2.4.3\" -I$DEVKITPRO/libnx/include"
    LDFLAGS="-L$DEVKITPRO/libnx/lib -specs=$DEVKITPRO/libnx/switch.specs -march=armv8-a -mtune=cortex-a57 -mtp=soft -fPIE -g"
    $CC $CFLAGS -c "$SCRIPT_DIR/source/main.c" -o "$OUT_DIR/main.o"
    $CC $CFLAGS -c "$SCRIPT_DIR/source/trampoline.s" -o "$OUT_DIR/trampoline.o"
    $CC $LDFLAGS "$OUT_DIR/main.o" "$OUT_DIR/trampoline.o" -lnx -o "$OUT_DIR/nsp_forwarder.elf"
    "$DEVKITPRO/tools/bin/elf2nso" "$OUT_DIR/nsp_forwarder.elf" "$OUT_DIR/exefs/main"
    "$DEVKITPRO/tools/bin/npdmtool" "$SCRIPT_DIR/zhenflow.json" "$OUT_DIR/exefs/main.npdm"
    "$DEVKITPRO/tools/bin/nacptool" --create "$TITLE_NAME" "$AUTHOR" "$VERSION" "$OUT_DIR/control/control.nacp"
fi

cp "$REPO_ROOT/resources/icon/icon.jpg" "$OUT_DIR/control/icon_AmericanEnglish.dat"
cp "$REPO_ROOT/resources/icon/icon.jpg" "$OUT_DIR/control/icon_SimplifiedChinese.dat"
cp "$SCRIPT_DIR/logo/NintendoLogo.png" "$OUT_DIR/logo/NintendoLogo.png"
cp "$SCRIPT_DIR/logo/StartupMovie.gif" "$OUT_DIR/logo/StartupMovie.gif"
echo "Forwarder exefs/control staged at $OUT_DIR"

if [[ -n "${PROD_KEYS:-}" ]]; then
    if [[ ! -f "$PROD_KEYS" ]]; then
        echo "ERROR: PROD_KEYS file not found: $PROD_KEYS" >&2
        exit 1
    fi
    if command -v hacbrewpack >/dev/null 2>&1; then
        (
            cd "$OUT_DIR"
            hacbrewpack -k "$PROD_KEYS" \
                --titleid "$TITLE_ID" \
                --titlename "$TITLE_NAME" \
                --titlepublisher "$AUTHOR" \
                --noromfs --nostartupuser
            cp -f "hacbrewpack_nsp/${TITLE_ID}.nsp" "$OUT_DIR/ZhenFlow-Forwarder.nsp"
        )
    else
        PKG_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/zhenflow-switch"
        mkdir -p "$PKG_CACHE"
        HBP_PKG="$PKG_CACHE/hacBrewPack-3.05-1-any.pkg.tar.zst"
        if [[ ! -f "$HBP_PKG" ]]; then
            curl -fL --retry 2 "https://github.com/xfangfang/wiliwili/releases/download/v0.1.0/hacBrewPack-3.05-1-any.pkg.tar.zst" -o "$HBP_PKG"
        fi
        docker run --rm --network none \
            -v "$OUT_DIR:/out" \
            -v "$(realpath "$PROD_KEYS"):/keys/prod.keys:ro" \
            -v "$HBP_PKG:/pkgs/hacBrewPack.pkg.tar.zst:ro" \
            -w /out \
            devkitpro/devkita64:20251117 bash -c "
                set -euo pipefail
                dkp-pacman -U --noconfirm /pkgs/hacBrewPack.pkg.tar.zst >/dev/null
                hacbrewpack -k /keys/prod.keys \
                    --titleid '$TITLE_ID' \
                    --titlename '$TITLE_NAME' \
                    --titlepublisher '$AUTHOR' \
                    --noromfs --nostartupuser
                cp -f 'hacbrewpack_nsp/${TITLE_ID}.nsp' /out/ZhenFlow-Forwarder.nsp
            "
    fi
    echo "Built NSP forwarder: $OUT_DIR/ZhenFlow-Forwarder.nsp"
else
    echo "NOTE: PROD_KEYS not set; skipped final hacbrewpack NSP encryption step."
    echo "Run: PROD_KEYS=/path/to/your/prod.keys $0"
fi
