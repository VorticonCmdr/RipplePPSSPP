# P4 results: repeatable runs and a benchmark

**Two identical runs now give identical hashes, and the benchmark notices a deliberate slowdown.**

Measured on 2026-12-23 in headless Chrome on an Apple M1 Max that was also busy with other programs.

## Replays

[lab/replay.mjs](../lab/replay.mjs) runs a scene twice, without a speed limit, and compares hashes of the
emulated time, the CPU registers, all of RAM, video memory and the sound so far, once per emulated second.

| Scene | Result |
| --- | --- |
| 7 PSP demos, 6 s each | All hashes equal |
| *Lemmings*, a complete level, 100 s | All 100 hashes equal |
| 10 s played with the keyboard at normal speed, then replayed without a limit | All 10 hashes equal |
| The same session without its input | Hashes differ, as they must |

- **Recording:** open the player with `?record` in the address, play, and click **Save replay**. The PSP's
  date is fixed and its Memory Stick starts empty, because games depend on both. Your saves are not touched.
- **Exact without a speed limit:** PPSSPP used to emulate several frames at once in Chrome, so pictures and
  hashes came late. It now always emulates one frame at a time. The 100 s level takes about 20 s to check.
- **The interpreter is no reference for hashes.** It matches the IR interpreter on the two demos tried, but
  *Lemmings* differs from second 4 on, including the emulated time. I have not looked for the cause. P5 should
  compare its JIT with the IR interpreter, which it translates from.

## Graphics dumps

[lab/dumps.mjs](../lab/dumps.mjs) records single frames as PPSSPP graphics dumps in the native build, and
compares how native OpenGL and Chrome draw them. All 15 pass, five of them from *Lemmings*: a few pixels in
some differ, never more than 0.01% of a picture. A dump plays once. Repeating one is not a fair comparison,
because the *Lemmings* level blends each frame over the last.

## Benchmark

[lab/bench.mjs](../lab/bench.mjs) compares two builds in alternating pairs of runs. It reports a change only
if the median differs by at least 2% and a 95% interval agrees on the direction.

| Scene | Real ms per emulated second | Equal builds | 0.3 ms wasted per frame |
| --- | ---: | --- | --- |
| polyphonic | 62 | 0.0% (−0.9 to +0.6) | **+25.3%** (+20.9 to +26.6) |
| celshading | 27 | −0.2% (−1.5 to +1.9) | −2.3% (−6.1 to 0.0), not noticed |
| vertex | 384 | +0.6% (−0.8 to +2.3) | **+6.8%** (+3.6 to +10.0) |
| *Lemmings* level | 161 | −0.2% (−5.2 to +2.1) | **+8.1%** (+3.6 to +15.7) |

- **Celshading is limited by drawing.** Emulation waits for it, so a little extra emulation work costs
  nothing. With 1 ms per frame the benchmark reports +155%. Expect P5 to show nothing in such scenes.
- ***Lemmings* runs about six times faster than needed** in this level, so it is a weak test for P5.
  P5 needs a demanding game.
- Small changes need more pairs (`--pairs 12`). A scene takes 25 to 100 seconds.

## Unchanged

The 16 demo comparisons with native, controls, saves, website and unit checks pass. *Lemmings* at
normal speed: 100.1%, no sound gaps. The 503 PSP test programs were not run again, because P4 changed only the
browser host and the page, which those tests don't use.

## Limits

- Replays hold only for the same build settings and CPU engine. They cannot include save states.
- Only headless Chrome on one computer was measured.
