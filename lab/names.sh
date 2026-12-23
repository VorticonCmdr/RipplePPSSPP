#!/bin/sh
# Builds build/web-names: the browser core with function names, for lab/profile.mjs. Leaves build/web as it is.
set -e
cd "$(dirname "$0")/.."
export PATH="$PWD/.tools/ninja/bin:$PWD/.tools/emsdk/upstream/emscripten:$PATH" EM_CONFIG="$PWD/.tools/emsdk/.emscripten"
rm -rf build/web-names build/web-kept
cp -Rp build/web build/web-kept
flags() { cmake "-DRIPPLE_LINK_FLAGS=$1" build/wasm >/dev/null 2>&1; }
restore() { flags ""; rm -rf build/web; mv build/web-kept build/web; }
trap restore EXIT
flags --profiling-funcs
ninja -C build/wasm rippleppsspp | tail -1
cp -R build/web build/web-names
