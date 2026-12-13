#!/bin/bash
set -eu

cd "$(dirname "$0")/.."
git config --global --add safe.directory "$(pwd)"
git config --global --add safe.directory "$(pwd)/library/borealis"

BOREALIS_PATCH="$(pwd)/patches/borealis-switch-deko3d-perf.patch"
if [[ -f "$BOREALIS_PATCH" && -d library/borealis ]]; then
    if git -C library/borealis apply --check "$BOREALIS_PATCH" >/dev/null 2>&1; then
        git -C library/borealis apply "$BOREALIS_PATCH"
    elif ! git -C library/borealis apply --reverse --check "$BOREALIS_PATCH" >/dev/null 2>&1; then
        echo "Warning: borealis patch could not be cleanly verified; continuing with current tree." >&2
    fi
fi

BUILD_DIR=cmake-build-switch
BASE_URL=https://github.com/xfangfang/wiliwili/releases/download/v0.1.0
PKG_CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/zhenflow-switch

install_package() {
    local package=$1 checksum=$2
    mkdir -p "$PKG_CACHE"
    local path="$PKG_CACHE/$package"
    if ! echo "$checksum  $path" | sha256sum --check --status; then
        local download
        download=$(mktemp "$PKG_CACHE/download.XXXXXXXX")
        if ! curl -fL --retry 2 "$BASE_URL/$package" -o "$download" ||
           ! echo "$checksum  $download" | sha256sum --check --status; then
            rm -f "$download"
            return 1
        fi
        mv "$download" "$path"
    fi
    dkp-pacman -U --noconfirm "$path"
}

# Match wiliwili Switch Deko3D release: libuam + switch-ffmpeg (nvtegra NVDEC) + switch-libmpv_deko3d.
if ! dkp-pacman -Q libuam >/dev/null 2>&1; then
    install_package libuam-f8c9eef01ffe06334d530393d636d69e2b52744b-1-any.pkg.tar.zst 1f1b68db3364b3fd8c44a6f1504f03136fe163a2e1319ae8b947e2a7b74f1204
fi
if [[ "$(dkp-pacman -Q switch-ffmpeg 2>/dev/null || true)" != "switch-ffmpeg 7.1-1" ]]; then
    install_package switch-ffmpeg-7.1-1-any.pkg.tar.zst 993e8ce950cf43040f1c213daf66c6dd4cd7e89d731ea6239856a76b40d65fa6
fi
if ! dkp-pacman -Q switch-libmpv_deko3d >/dev/null 2>&1; then
    install_package switch-libmpv_deko3d-0.36.0-2-any.pkg.tar.zst bcdf176062d0826dd568bbd4d84571e9cb48ba00865dcd9f9b10b55d9847f2be
fi

# Re-read static dependencies when switching libmpv/ffmpeg variants.
cmake -U __pkg_config_checked_MPV -B "$BUILD_DIR" \
    -DCMAKE_BUILD_TYPE=Release \
    -DZHENFLOW_CLIENT=ON \
    -DBUILTIN_NSP=OFF \
    -DPLATFORM_SWITCH=ON \
    -DUSE_DEKO3D=ON \
    -DDISABLE_OPENCC=ON \
    -DBRLS_UNITY_BUILD=OFF
cmake --build "$BUILD_DIR" --target ZhenFlow.nro -j"$(nproc)"
