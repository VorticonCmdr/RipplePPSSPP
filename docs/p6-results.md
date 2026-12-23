# P6 results: faster graphics

**The *Lemmings* level takes 25% less time than after P5, and the `vertex` demo 31% less. Pictures and hashes
stay the same.**

Measured on 2026-12-23 in headless Chrome on an Apple M1 Max that was also busy with other programs.

## Speed

[lab/bench.mjs](../lab/bench.mjs), the P5 build against this one, in ms per emulated second:

| Scene | P5 | P6 | Change |
| --- | ---: | ---: | ---: |
| *Lemmings* level | 84.1 | 63.2 | −25.3% |
| vertex | 362.9 | 251.0 | −30.7% |
| polyphonic, celshading, mytest, counter, 3dstudio | | | no clear difference |

Before P5, the *Lemmings* level took 161.3 ms. No demanding commercial game has been measured.

## What changed

- **SIMD everywhere PPSSPP has it** (patch 13). P0 left PPSSPP's SSE2 code off. Emscripten translates it to
  WebAssembly SIMD. This also turns on PPSSPP's test that skips draws outside the picture.
- **Vertices one attribute at a time** (patch 14). Other platforms generate a decoder for each vertex format. Here,
  each vertex went through a chain of calls. Now one loop per attribute covers all vertices. In the *Lemmings* level
  this part fell from about 38 to 4 ms per emulated second.
- **Float to integer conversion** (patch 15). Emscripten does two SSE instructions lane by lane. They are SIMD now,
  with the same results as on x86, also for NaN and overflow.

## Correctness

| Check | Result |
| --- | --- |
| Hashes against P5 | Equal: 10 demos (6 s) and the *Lemmings* level (100 s) |
| 503 PSP test programs | 487 pass, the same outcome for each |
| Pictures of 16 demos, 15 graphics dumps, 10 moments of the *Lemmings* level | All pass against native PPSSPP |
| `TestVertexBatches`, new: 12,288 vertex types, 4790 of them in batches | Byte for byte like the original steps |
| PPSSPP's own tests of its SIMD code | All 16 tried pass |
| Saves, controls, sound | All pass |

Hashes cover the CPU, memory and sound. Pictures are compared separately, because they are drawn by the GPU.

## Looked at and left alone

- **Shader compile stutter:** none found. The long "frames" of about 140 ms in earlier results are loading screens,
  where the game shows no new picture for 8 refreshes. The statistic counted that waiting. Without it, the longest
  frame in 50 s of *Lemmings* is 23 ms, with 0 sound gaps.
- **Texture hashing** already used SIMD, at about 28 GB/s.
- **Uniform updates and readbacks** take too little time in these scenes to matter.
- **Buffer uploads** dominate the drawing thread in `vertex`, which turns points into large rectangles. That thread
  runs beside the emulation, and no other scene here does this.

About 40% of the emulation thread's time in *Lemmings* is now the game's own code.
