# P0 results: the PPSSPP core in Node

**The Wasm core matches the native build on 498 of 503 PSP test programs.** It also
boots *Lemmings* from the original ISO to its language menu. After 20 emulated
seconds the final frame is pixel-identical to native.

Measured on 2026-12-23 on an Apple Silicon Mac (10 cores) with PPSSPP `facf1f4`,
Emscripten 7.0.5 and Node 24.19.0. Both builds are Release builds without FFmpeg and
use the software renderer.

## PSP test programs

The [checker](../checks/autotests.py) runs PPSSPP's own list of tests that should
pass, without the networking ones.

| Build | Pass | Fail |
| --- | ---: | ---: |
| Native | 492 | 11 |
| Wasm | 487 | 16 |

The IR interpreter and the plain interpreter give the same results, on a clean
build from the pinned source and patches.

**Eleven tests fail in both builds** with the same output. They cover MP3, other audio
codecs and movie playback, which need FFmpeg (P7).

**Five fail only in Wasm:**

| Tests | Cause | Next step |
| --- | --- | --- |
| `cpu/fpu/fpu`, `rounding`, `roundmode` | Wasm always rounds to nearest and has no flush-to-zero mode. PPSSPP relies on the host CPU for both. | Emulate the other modes in software when a game selects them. Do this with the JIT in P5, or sooner if a game needs it. |
| `gpu/transfer/mirrors`, `video/mpeg/cscmirror` | The PSP shows video memory at several addresses. Native builds map the same memory more than once, which Wasm cannot do. | Find out whether real games depend on it before paying for a check on every access. |

## Lemmings timing

20 emulated seconds from power-on, including process startup, one run at a time.

| Build | Wall time | Speed |
| --- | ---: | ---: |
| Native, IR interpreter | 15.4 s, 18.2 s | 130%, 110% |
| Wasm, IR interpreter | 32.4 s, 28.4 s | 62%, 70% |
| Native, JIT | 11.3 s | 176% |

This is a rough first look, not a benchmark. The runs vary by about 15%, and the
software renderer does work that WebGL will take over. No level has been played yet.

## Source changes

Four [patches](../patches) make Wasm its own 32-bit architecture without emulated SSE,
back the full 256 MB masked address range, fix UTC conversion and find the assets
under Node. The `.wasm` file is 12.1 MB, or 4.1 MB with gzip.

## Known limits

- Memory is fixed at 1 GB. PSP memory and the block table each take 256 MB in full.
  The compact layout is still to do.
- PPSSPP's `CPUEquivalence` fuzzer has not been run in Wasm.
- Nothing has run in a browser yet. That is P1.
