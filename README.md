# RipplePPSSPP

A browser PSP player for desktop Chrome, built on
[PPSSPP](https://github.com/hrydgard/ppsspp). It is unofficial and not affiliated
with the PPSSPP project. See the [work plan](PLAN.md).

**Status: P0.** The PPSSPP core runs as WebAssembly under Node. There is no
browser player yet. See the [P0 results](docs/p0-results.md).

## Build and test

You need macOS or Linux, Python 3.10+, CMake, Git and a native C++ compiler. So far
only macOS on Apple Silicon has been tested. The Emscripten SDK and Ninja go into
the ignored `.tools/` folder.

```sh
python3 build.py setup      # pinned submodules and toolchain
python3 build.py native     # unpatched reference
python3 build.py wasm       # patched core
python3 checks/autotests.py # compare both on PSP test programs
```

`vendor/ppsspp` stays untouched. Changes live in `patches/`, one per commit in
the scratch repository `build/src`. Commit there, then run `python3 build.py export`.

## Games and license

No games, firmware or keys are included. Keep private files in the ignored
`private/` folder. PPSSPP and this project are licensed under the GPL, version 2
or later. See [LICENSE.TXT](LICENSE.TXT), which also covers PPSSPP's bundled parts.
