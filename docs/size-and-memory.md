# Smaller download, less memory

**The first download shrinks from 11.9 to 5.7 MB, and *Lemmings* takes about 460 MB in Chrome instead of 990.**
Speed and results stay the same.

| | Before (`17f3b52`) | Now |
|---|---:|---:|
| First download, gzip -9 | 11.9 MB | 5.7 MB |
| Page process, nothing open | 330 MB | 275 MB |
| Page process, cube demo after 9 s | 935 MB | 425 MB |
| Page process, *Lemmings* after 9 s | 990 MB | 460 MB |

## Download

- **Fonts:** `jpn0.pgf` and `kr0.pgf` (4.7 MB compressed) are separate files now. `web/core.js` fetches them when
  PPSSPP first asks for them. It reads all fonts at once, when a game first opens the PSP's font library, so a game
  that uses any PSP font waits for both. The page says so meanwhile. *Lemmings* never asked for them
  in 136 s, from power-on through a level.
- **Without a connection** the game continues without these fonts, and the page explains it.
- **Languages:** only PPSSPP's English texts are included. The host always uses English.

## Memory

PPSSPP reserves the PSP's address space and a table of compiled blocks, 256 MB each. With Emscripten, `mmap` and
`calloc` fill new memory with zeros by hand, and from then on Chrome has to keep all of it. Patch 16 takes both
from `sbrk`, whose memory is new and therefore already zero. The WebAssembly memory is still 1 GB in size, but
the parts nobody touches cost nothing. So the compact layout planned for phones is less urgent.

Creating fewer threads in advance was tried too. It saved nothing once a program ran.

## Checks

- 503 PSP test programs: the same outcome and output for each as in P7 (498 pass).
- Replays: CPU, memory and sound equal to the previous build in 10 demos and three *Lemmings* scenes, 136 s for the level.
- `checks/fonts.mjs`: a program using fonts behaves as before, and also runs offline.
- Pictures, saves, controls, pointing, lab, units, browser and site checks pass.
- *Lemmings* in real time, 90 s on a busy machine: 100.0% speed, 0 sound gaps, 497 MB at most.
- Benchmark: no clear difference in `lemmings-level`, `vertex` and `polyphonic`.

## Is there more?

Real milliseconds per emulated second without graphics, measured before this change on an M1 Max:

| | Our JIT | PPSSPP's native JIT |
|---|---:|---:|
| `mytest` | 70 | 49 |
| `counter` | 63 | 38 |
| `3dstudio` | 57 | 22 |
| *Lemmings* level | 25 | 8 |

Compiling whole loops and keeping registers between blocks could close part of this gap. LLVM is not needed for it: Chrome already
optimizes the generated WebAssembly. It is only worth doing for a game that needs it, and none has been measured.
