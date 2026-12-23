# Faster JIT: whole loops

Until now each block of a game's code became a WebAssembly function of its own. Blocks are short, about 18
instructions, and at every jump the registers went to memory and back. Now a loop that has run 100,000 times is
compiled as one function (patch 18). It holds the blocks the loop reaches, including short functions it calls, and
keeps the registers in WebAssembly locals.

## Result

Real time per emulated second in Chrome, M1 Max, without a speed limit, `lab/bench.mjs` with 6 pairs:

| Scene | Before | Now | Change |
| --- | ---: | ---: | ---: |
| `counter` | 65.9 ms | 29.4 ms | -55% |
| `mytest` | 75.8 ms | 50.2 ms | -34% |
| `3dstudio` | 59.7 ms | 44.0 ms | -26% |
| `polyphonic` | 11.3 ms | 9.3 ms | -19% |
| *Lemmings* level | 55.3 ms | 52.9 ms | -4% |
| God of War demo, fight | 355.7 ms | 346.1 ms | -3% |

`vertex` and `celshading`, which graphics work limits, didn't change with an earlier version of this step and were not
measured again.

**The games gain little.** Before this step I expected more, because PPSSPP's native JIT is three times as fast in
God of War. But that game has no dominant loop: 1,000 different blocks do 87% of its work, and the hottest ten 30%.

## Correctness

| Check | Result |
| --- | --- |
| CPU, memory and sound against the JIT before | Equal every second: 7 demos, *Lemmings* 136 s and 124 s, God of War 62 s |
| 503 PSP test programs, each block and loop compiled at once | 498 pass, the same outcome for each as before |
| `CPUEquivalence` fuzzer, 2,000 cases | No differences |
| Real time in God of War, first 27 s, 6 runs | The same 1 or 2 short sound gaps while loading as before |

## What didn't work

- **Regions everywhere:** also starting them at functions and return points made up to 100 MB of code, because
  blocks were in many regions. The processor's code cache couldn't hold it, and God of War got 50% slower.
- **Counting in every block** cost 5 to 8%. Even with counters only at loops, functions and return points, God of War got
  extra sound gaps when a level loads.
- **Sampling** where the emulator interrupts the game finds too little: that happens only about 730 times a second.

## How it works

- Loop starts are the targets of jumps back, noted when PPSSPP first translates a block. Only they count.
- `FindRegion` collects up to 64 blocks, `Region::Order` finds the loops among them, and `BlockCompiler::Tree` nests
  WebAssembly's `loop` and `block` accordingly. A jump that can't be nested leaves the function.
- Each block in a region first checks the cycle counter and that its code is still valid, as jumps did before. So events
  happen at the same instruction, and replays stay exact.
- V8 optimizes a function only after it has run for a while, and offers no way to ask for it. So a new region
  runs some thousand times in an empty mode first (`Warm`), which takes microseconds.
- Compiling regions takes at most about a tenth of the time.
- `PPSSPP_WASMJIT_REGION_THRESHOLD=-1` switches regions off in the headless build, 0 compiles each one at once.
