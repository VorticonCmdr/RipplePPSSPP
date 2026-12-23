# RipplePPSSPP

A browser PSP player for desktop Chrome, built on
[PPSSPP](https://github.com/hrydgard/ppsspp). It is unofficial and not affiliated
with the PPSSPP project. See the [work plan](PLAN.md).

**Status: P2.** A *Lemmings* level plays in Chrome from start to finish at full speed with
sound. There are no saves yet. See the results of [P2](docs/p2-results.md),
[P1](docs/p1-results.md) and [P0](docs/p0-results.md).

## Build and test

You need macOS or Linux, Python 3.10+, CMake, Git and a native C++ compiler. So far
only macOS on Apple Silicon has been tested. The Emscripten SDK and Ninja go into
the ignored `.tools/` folder.

```sh
python3 build.py setup      # pinned submodules and toolchain
python3 build.py native     # unpatched reference
python3 build.py wasm       # patched core
python3 checks/autotests.py # compare both on PSP test programs

python3 build.py web        # browser core
npm install
npm run serve               # open the printed address in Chrome
npm run check:browser -- vendor/ppsspp/pspautotests/demos/cube.pbp --animated

python3 build.py nativegl   # OpenGL reference, macOS only
npm run check:pictures      # compare Chrome's pictures and sound with it
npm run check:units         # test sound playback and disc reads
npm run check:play -- --press @presses.txt game.iso   # measure a scripted game
```

`vendor/ppsspp` stays untouched. Changes live in `patches/`, one per commit in
the scratch repository `build/src`. Commit there, then run `python3 build.py export`.

## Games and license

No games, firmware or keys are included. Keep private files in the ignored
`private/` folder. PPSSPP and this project are licensed under the GPL, version 2
or later. See [LICENSE.TXT](LICENSE.TXT), which also covers PPSSPP's bundled parts.
