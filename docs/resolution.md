# Picture resolution

**The player draws at 2× the PSP's resolution by default, and a menu offers 1× to 4×. In *Lemmings*, edges and
textures are clearly sharper, at no cost we could measure on an M1 Max.**

| Setting | Pixels |
|---|---:|
| 1× | 480×272, as on a PSP |
| 2× | 960×544 (default) |
| 3× | 1440×816 |
| 4× | 1920×1088 |

The setting works while a game runs, and the browser remembers it. While the game is paused, it takes effect
once the game continues, because PPSSPP then draws into new, empty framebuffers.

## Cost

Without a speed limit, real milliseconds per emulated second (median of 6 pairs, `lab/bench.mjs --scale-b`):

| Scene | 1× | 2× | 1× | 4× |
|---|---:|---:|---:|---:|
| *Lemmings* level | 54.5 | 54.4 | 54.3 | 55.6 |
| `vertex` | 245.0 | 245.5 | 244.2 | 248.0 |
| `celshading` | 25.8 | 25.8 | 25.3 | 27.7 (+9.6%) |

Only the last difference is clear. At normal speed, Chrome's processes use about the same processor time and memory at every
setting. *Lemmings* ran 90 s with movies and a level at 99.9% (2×) and 100.0% (4×), both without sound gaps.
Load on the GPU itself was not measured: the reading macOS offers stayed at 0%. A slower GPU may well notice 4×.

## How

- `ripple_scale` sets the wish. The emu thread applies it before a frame: PPSSPP's render resolution and output size.
  The render thread then resizes the canvas. One frame can still have the old size.
- **Exact runs stay at 1×:** replays, recordings and everything in `lab/`, because a game can read back what it has
  drawn. `lab/bench.mjs` has `--scale-a` and `--scale-b`, and `checks/play.mjs` has `--scale`.

## Checks

`checks/resolution.mjs` covers starting, switching, pausing, saving, reloading and recording. At 1×, CPU, memory and sound
are equal to the previous build in all replays, and pictures match native PPSSPP as before. The 503 PSP test programs were not
rerun, because PPSSPP's own code did not change.

If a game shows wrong effects or seams, try 1× first. Only *Lemmings* and demos have been tested.
