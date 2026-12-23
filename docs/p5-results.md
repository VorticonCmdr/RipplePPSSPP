# P5 results: a JIT for WebAssembly

**The player now compiles a game's hot code to WebAssembly while it runs. CPU-heavy programs run 6 to 13 times
faster and the *Lemmings* level twice as fast, with the same hashes as the IR interpreter.**

Measured on 2026-12-23 in headless Chrome on an Apple M1 Max that was also busy with other programs.

## Speed

[lab/bench.mjs](../lab/bench.mjs), the P4 build on the IR interpreter against this build on the JIT:

| Scene | P4, ms per emulated second | P5 | Change |
| --- | ---: | ---: | ---: |
| counter | 852.7 | 64.2 | −92.5% |
| mytest | 872.7 | 74.1 | −91.5% |
| 3dstudio | 384.2 | 60.4 | −84.3% |
| polyphonic | 60.5 | 11.2 | −81.5% |
| *Lemmings* level | 161.3 | 80.5 | −50.2% |
| vertex | 381.7 | 354.3 | −7.2% |
| celshading | 26.1 | 26.0 | no clear difference |

`mytest`, `counter` and `3dstudio` are new scenes, chosen because the CPU limits them. `vertex` and `celshading`
are limited by graphics work. No demanding commercial game has been measured.

**Stutter:** 50 s of the *Lemmings* level at normal speed, in the same build:

| | IR interpreter | JIT |
| --- | ---: | ---: |
| Average speed | 99.9% | 100.0% |
| Slowest second | 90% | 88% |
| Longest frame | 149 ms | 139 ms |
| Longest frame in the median second | 4 ms | 2 ms |
| Sound gaps | 0 | 0 |

The longest frames are loading screens and mostly waiting, see [P6](p6-results.md).

An unthrottled run up to second 45 of the level compiled 6690 blocks into 223 modules (2 MB) in 67 ms, at most
1.6 ms at once.

## Correctness

| Check | Result |
| --- | --- |
| Hashes against the P4 build's IR interpreter | Equal: 10 demos (6 s) and the *Lemmings* level (100 s) |
| 503 PSP test programs, every block compiled | 487 pass, the same outcome for each as the IR interpreter |
| PPSSPP's `CPUEquivalence` fuzzer, 2 × 20,000 cases | 6 and 7 differ from the plain interpreter, as many as with the IR interpreter |
| Pictures, sound, graphics dumps, saves, controls | All pass |

- **The fuzzer's differences** are `div.s` by zero, where PPSSPP's IR doesn't set the divide-by-zero flags, and
  single cases of `vc2i` and `vsgn`. The counts are equal per instruction. I did not compare case by case.
- **The fuzzer does notice bugs:** with a deliberately wrong `xor`, 29 of 3000 cases failed.

## How it works

`IRWasmJit` (patch 10) extends PPSSPP's IR interpreter and runs exactly the same IR, so emulated time stays the same.

- A block that has run 40 times is queued. Up to 64 are compiled together, on the emulation thread.
- Compiled blocks jump straight to each other, after checking that the target is still valid.
- Registers live in WebAssembly locals within a block.
- System calls and PPSSPP's replaced functions still go through the interpreter one at a time. So would the
  instructions without a translation, but the *Lemmings* level uses none of those any more.
- **Dot products** (patch 11) were the last frequent one there. They now use SIMD, with exactly the same results.
- **`break`** (patch 12): compilers put one behind every division, which first kept whole loops out of the JIT.

WebAssembly has no rounding modes, so the known differences from P0 remain.

## Tools

- `?cpu=ir` in the address switches the JIT off.
- `node lab/replay.mjs` compares the IR interpreter with the JIT. This is the plan's verify mode: it compares
  once per emulated second, not after each block.
- `lab/names.sh`, then `node lab/profile.mjs --build build/web-names scene` shows where the time goes and what
  the JIT left to the interpreter.

## What limits speed now

In the *Lemmings* level, the JIT's code takes about a third of the emulation thread. Decoding vertices takes more
than a third. In `vertex`, transforming vertices on the CPU takes 70%. Both are P6.
