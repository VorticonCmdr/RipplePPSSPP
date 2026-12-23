# RipplePPSSPP

A browser PSP player for desktop Chrome, built on
[PPSSPP](https://github.com/hrydgard/ppsspp). It is unofficial and not affiliated
with the PPSSPP project. See the [work plan](PLAN.md).

**Status: P7.** *Lemmings* plays in Chrome at full speed with sound and movies, and saves are kept.
In its levels you can use the [mouse](docs/p9-pointing.md).
**[Open the player](https://www.decompile.tools/RipplePPSSPP/)** and pick your own game file.
It stays on your computer. See the results of [P7](docs/p7-results.md), [P6](docs/p6-results.md), [P5](docs/p5-results.md), [P4](docs/p4-results.md),
[P3](docs/p3-results.md), [P2](docs/p2-results.md),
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
npm run check:units         # test sound playback, disc reads, ZIP files and file checks
npm run check:controls      # keyboard, gamepad, touch, full screen, pausing
npm run check:saves         # save states, saves, export and import
npm run check:play -- --press @presses.txt game.iso   # measure a scripted game
npm run check:lab           # test recording, replaying and the benchmark's statistics
```

`lab/` compares builds of the browser core. Copy `build/web` before a change to keep the old one.

```sh
npm run replay              # does every scene repeat itself exactly?
npm run replay -- --a old   # does the new build behave like the old one?
npm run bench -- --a old    # is it faster or slower?
npm run dumps               # single frames against native OpenGL
```

Scenes are listed in `lab/scenes.json`, and your own games in the ignored `private/scenes.json`:
`[{"name": "level", "file": "game.iso", "replay": "level.replay.json", "bench": [30, 45]}]`.
To record a replay, open the player with `?record` in the address, play, and click **Save replay**.

`python3 build.py site` collects a website in `build/site` that any file server can host,
and `npm run check:site` tests it. The published player is the `gh-pages` branch.
Commit first, then build the site, because its license page links to the commit.

`vendor/ppsspp` stays untouched. Changes live in `patches/`, one per commit in
the scratch repository `build/src`. Commit there, then run `python3 build.py export`.

## Games and license

No games, firmware or keys are included. Keep private files in the ignored
`private/` folder. PPSSPP and this project are licensed under the GPL, version 2
or later. See [LICENSE.TXT](LICENSE.TXT), which also covers PPSSPP's bundled parts.
