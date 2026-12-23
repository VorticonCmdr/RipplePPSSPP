# PSP emulator for the web: work plan

Project name: **RipplePPSSPP**. Written 2026-12-23 against PPSSPP
[`facf1f4`](https://github.com/hrydgard/ppsspp/commit/facf1f401c5fe1cf56c66463352c80ec1f2f7419).

## Goal

A browser player in the spirit of [RippleSNES](https://github.com/VorticonCmdr/RippleSNES):
open your own ISO, play with keyboard, gamepad or touch, and keep the game and
saves on your device. One build runs every supported game. Measure each
change against a reference before shipping it.

The first target game is the European PSP *Lemmings* (UCES-00109). The ISO
is already in the neighbouring `../lemmings/game/` project, which also
documents the game's formats and code. It stays local and is never committed.

## The short version

1. **Port PPSSPP. Do not write a PSP emulator from scratch.** The SNES core in
   RippleSNES is about 8,400 lines. PPSSPP's `Core/HLE` alone, which
   reimplements Sony's operating system, is about 100,000.
2. **Replace PPSSPP's UI with our own thin C++ host and web page**, the way
   `core/player.c` wraps LakeSnes.
3. **Run everything in workers from the start.** Existing ports that emulate on
   the page's main thread lose a lot of time to busy waiting.
4. **Start with PPSSPP's IR interpreter, then add a JIT that generates Wasm.**
   Someone has shown this works. It is the biggest expected speedup.

## What already exists

PPSSPP already runs in browsers. If the goal were only to play PSP games in a tab,
[ppsspp-web](https://root-hunter.github.io/ppsspp-web/) does that today.
This project is worth doing for a faster, smaller, worker-based player with
RippleSNES-style measurements. I read these ports but did not build or run them.
The results below are their authors' claims.

| Project | Approach | What we learn |
| --- | --- | --- |
| [root-hunter/ppsspp-web](https://github.com/root-hunter/ppsspp-web) | SDL app with PPSSPP's UI, plus an Angular shell | The most complete port. Emulation and rendering share the main thread. In its [God of War profile](https://github.com/root-hunter/ppsspp-web/blob/wasm/docs/god-of-war-performance.md), waiting for the clock took 25% of main-thread time in a menu and 79% in a movie. Copying a 1.75 GB ISO into memory took 18–27 s. LTO is off after an unexplained freeze on game launch. |
| [xandps/ppsspp-wasm](https://github.com/xandps/ppsspp-wasm) | EmulatorJS core plus an IR→Wasm JIT | `IRWasmJit.cpp` is about 1,200 lines. Its author reports a God of War fight going from 110% to about 155% of real speed on a Ryzen 5 4600G, with 156 million blocks checked against the interpreter. |
| [EmulatorJS/ppsspp](https://github.com/EmulatorJS/ppsspp) | libretro core under RetroArch | Shows how small the source changes can be: 18 commits. Its documentation lists Safari as unsupported. |
| [lucas222111/ppsspp-wasm](https://github.com/lucas222111/ppsspp-wasm) | One 76 KB patch on recent upstream | A useful checklist of WebGL 2 fixes. The repository also hosts Sony firmware, so take nothing but the patch. |

## Architecture

```text
Page                   UI, file picker, keyboard/gamepad/touch
  │  shared memory (input) · messages (load, pause, save)
  ├─ Emulation worker   PPSSPP Core: CPU, kernel HLE, GE command processing
  │     │ GL command queue (already exists in PPSSPP)
  ├─ Render worker      owns the OffscreenCanvas and WebGL 2 context
  ├─ Helper workers     disc reads, save-state compression
  └─ AudioWorklet       reads a shared PCM ring
```

| Area | Decision | Reason |
| --- | --- | --- |
| Source | Pinned upstream submodule plus a small, ordered `patches/` series | Same method as RippleSNES. Upstream moves quickly, so every patch must stay easy to rebase. |
| Toolchain | Emscripten, pinned exactly. Try 7.0.5 first and fall back to 6.0.12, which root-hunter uses | RippleSNES needed only the WASI SDK. PPSSPP needs threads, WebGL and a filesystem. |
| Host | New `host/` adapter, starting from what `headless/` does | Avoids SDL, RetroArch and 42,000 lines of PPSSPP UI. |
| Threads | Emulation and rendering in separate workers | PPSSPP already splits them this way for OpenGL (`Core/EmuThread.cpp`). Workers can sleep properly. The main thread cannot. |
| Graphics | PPSSPP's GLES3 backend on WebGL 2. Software renderer for tests | WebGPU would need a new backend. Out of scope. |
| CPU | IR interpreter first, IR→Wasm JIT later | The interpreter stays as the reference and fallback. |
| Discs | A `FileLoader` that reads slices of the picked file on demand | No full copy in memory. `FileReaderSync` and OPFS sync handles work only in workers, which we have. |
| Audio | Adapt RippleSNES's `web/audio.js` and `web/ring.js` | Already tested against page stalls. |
| Video codecs | Build without FFmpeg first, then add it | ATRAC3/3+ audio is built into PPSSPP. FFmpeg is needed for H.264 movies and some audio. |

### Traps found in the source

- **PPSSPP treats Emscripten as 32-bit x86.** That turns on emulated SSE paths.
  xandps traced invisible fighters in *Def Jam* to them. Define Wasm as its own
  32-bit architecture and add Wasm SIMD deliberately.
- **PSP memory can overrun its buffer.** With `USE_NO_MMAP`, the code allocates
  160 MB but masks addresses to 256 MB. A 64 MB PSP model ends at 192 MB, so it
  would write into the heap. Fix this before running any game.
- **Upstream now reserves another 256 MB** for its table of compiled blocks.
  Native systems only commit the used parts. Wasm has no such reservation,
  so both areas need a compact layout before phones are realistic.
- **The xandps JIT will not apply cleanly.** It finds blocks through opcodes written
  into PSP memory. Upstream has since moved them to that separate table.
- **The native JIT interface does not fit Wasm.** `IRNativeBackend` assumes one
  block of machine code with patchable jumps. Subclass `IRJit` instead,
  as `IRInterpreterJit` does.

## Milestones

Each step ends with evidence. Size is relative effort, not a schedule.

| Step | Work | Done when | Size |
| --- | --- | --- | --- |
| **P0 · Core in Node** | Create the repo, pin PPSSPP and Emscripten. Build native `PPSSPPHeadless` as the reference. Build the same target to Wasm with `HEADLESS_CROSS` and the software renderer. Fix the architecture and memory traps. | A chosen set of CPU, kernel and GPU [pspautotests](https://github.com/hrydgard/pspautotests) gives the same results in Node as in the native build. Every difference is listed. | M |
| **P1 · Browser spike** | Host adapter, emulation worker, render worker, WebGL 2. Run a homebrew cube demo. | It renders in current desktop Chrome, and the page stays responsive when emulation is busy. **Decision point:** if worker rendering falls short, render on the page and keep emulation in its worker. | L |
| **P2 · Lemmings boots** | On-demand ISO reads, input, audio ring, frame pacing. | A level is playable from start to finish with sound. The ISO is never copied whole. Record speed, peak memory and startup time as the baseline. | L |
| **P3 · Player** | Port the RippleSNES page: open or drop a file, touch pad with analog stick, gamepad, pause, fullscreen. Memory Stick saves in OPFS, save states, export and import. Publish. | Saves survive a reload and a closed tab. A bad file gives a clear error. The public build passes smoke tests. | M |
| **P4 · Lab** | Deterministic input replays, state hashes, GE frame-dump comparisons and a paired browser benchmark. Use homebrew publicly and commercial games through a private manifest. | Two identical runs produce identical hashes. The benchmark detects a deliberately added slowdown. | M |
| **P5 · Wasm JIT** | Compile hot IR blocks into Wasm in batches. Start from xandps's design and rebase it on the new block table. Add block linking, then the missing operations by measured frequency. Keep a verify mode that runs both engines. | No unexplained differences on the P4 suite and PPSSPP's `CPUEquivalence` fuzzer. A clear paired speedup on CPU-heavy scenes, without worse stutter from compiling. | XL |
| **P6 · Graphics** | Profile first. Likely candidates are SIMD vertex decoding, redundant uniform updates, readbacks and shader compile stutter. | Each shipped change wins in paired tests and passes the frame-dump comparisons. | L |
| **P7 · Movies** | Decode-only FFmpeg as a separately built option. | The *Lemmings* movies play in sync. Report the added download size. | M |
| **P8 · Phones** | Compact memory layout, smaller download, thermal and background-tab behavior. | Tested in Chrome on real Android devices, with a published list of what works. Optional while desktop Chrome is the only target. | L |
| **P9 · Extras** | Direct pointing for *Lemmings* by tap or mouse, as in RippleSNES. Rewind, then a wider compatibility list. | Decided after P5. | – |

P5 comes after P4 on purpose. JIT bugs are subtle, and RippleSNES showed
how useful recorded games are for catching them. P7 can move earlier if missing
movies block a game.

## Proposed layout

```text
vendor/ppsspp/   pinned submodule      web/      page, workers, audio
patches/         ordered patches       checks/   correctness tests
host/            C++ web host          lab/      replays and benchmarks
build.py         pinned, repeatable    docs/     one results page per step
```

## Risks

| Risk | Response |
| --- | --- |
| Threads need cross-origin isolation, and GitHub Pages cannot set the headers | Use the service-worker workaround the other ports use, or a host with custom headers. Unlike RippleSNES, there is no fallback without threads. |
| All projects on `www.decompile.tools` share browser storage | Keep files in a project-specific folder. Limit the service worker to this project's path. |
| Chrome-only features creep in | Fine for now. Note each one, so other browsers stay possible later. |
| WebGL 2 lacks features PPSSPP can use, such as framebuffer fetch and image copies | Force PPSSPP's existing fallbacks and check them with frame dumps. |
| Demanding games stay too slow | Publish measured results per game. Do not promise general full speed. |
| Upstream changes break patches | Update the pin on purpose, one bump at a time, with the P4 suite as the gate. |

## Licensing

PPSSPP is GPL-2.0-or-later, so the **combined player must be GPL too**, unlike
MIT-licensed RippleSNES. Our own RippleSNES code can be reused in it. Publish the
matching source with each build and credit any code taken from other ports. Never ship
games, Sony firmware or keys.

## Out of scope for now

Ad hoc multiplayer, WebGPU, PS1 games, the PSP system menu, accounts, cloud sync
and texture packs.

## Decisions

Confirmed on 2026-12-23.

| Question | Decision |
| --- | --- |
| License | GPL-2.0-or-later, as PPSSPP requires |
| Browser | Desktop Chrome only. Firefox and Safari are not targets. |
| Name | RipplePPSSPP |
| First game | *Lemmings* (UCES-00109), assumed from the plan's default |

## Status

- **P0 is done.** See the [results](docs/p0-results.md). The compact memory layout moves to P8.
- **P1 is done.** See the [results](docs/p1-results.md). Rendering stays in a worker.
- **P2 is done.** See the [results](docs/p2-results.md), which hold the speed, memory and startup
  baseline. Displays that are not 60 Hz are still untested.
- **P3 is done.** See the [results](docs/p3-results.md). The player is online at
  https://www.decompile.tools/RipplePPSSPP/.
- **P4 is done.** See the [results](docs/p4-results.md).
- **P5 is done.** See the [results](docs/p5-results.md). The God of War demo
  runs at full speed, but its game code takes three times as long as with
  PPSSPP's native JIT. Compiling [whole loops](docs/p9-loops.md) helped programs with hot loops a lot, and games a little.
- **P6 is done.** See the [results](docs/p6-results.md).
- **P7 is done.** See the [results](docs/p7-results.md). FFmpeg is always included, because it is small.
- **P9 has begun:** the mouse works in *Lemmings*. See [how](docs/p9-pointing.md). Rewind works in every game, and a
  drawn controller shows the keys: see [rewind and more](docs/p9-rewind.md). A compatibility list is open.
- **Sound gaps while loading are gone** in God of War. See [how](docs/p9-sound-gaps.md).
- **Download and memory were halved.** See the [results](docs/size-and-memory.md).
- **The picture is drawn at 2×** by default, with 1× to 4× to choose from. See the [results](docs/resolution.md).
- **P8 (phones) is optional.**
