#!/bin/bash
set -e

BUILD_DIR=cmake-build-desktop

cd "$(dirname "$0")/.."
git config --global --add safe.directory "$(pwd)"

cmake -B ${BUILD_DIR} \
    -DCMAKE_BUILD_TYPE=Release \
    -DZHENFLOW_CLIENT=ON \
    -DPLATFORM_DESKTOP=ON \
    -DDISABLE_OPENCC=ON \
    -DUSE_SYSTEM_CURL=ON \
    -DGLFW_BUILD_WAYLAND=OFF

cmake --build ${BUILD_DIR} --target ZhenFlow -j"$(nproc)"
