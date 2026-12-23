# P1 results: PPSSPP in Chrome

**PPSSPP draws with WebGL 2 from a worker, at full speed, and a frozen page does not slow it
down.** The decision point in the plan is settled: rendering stays in a worker.

Measured on 2026-12-23 in Chrome 159.0.8154.113 (headless, real GPU through ANGLE Metal) on an
Apple M1 Max with the optimized build. Other work kept the machine busy (load 22 to 30), so treat
the timings as rough. Picture results do not depend on load.

## Pictures

[checks/pictures.mjs](../checks/pictures.mjs) captures the PSP display at the same emulated moment
in Chrome and in native PPSSPP with OpenGL.

| Program | Result |
| --- | --- |
| 13 PSP demos | Pixel-identical |
| `shadowprojection`, `splinesurface` | At most 1/255 apart per color channel |
| *Lemmings* language menu, 12 s after boot | Pixel-identical |

Capturing Chrome 0.1 s late makes all four demos tried fail with 15% to 53% different pixels, so
the check does notice errors.

`zbufferfog` is not in the list. Native OpenGL and Chrome both show one flat color where the
software renderer shows an object. That difference is PPSSPP's own and has not been looked into.

## Speed and independence

[checks/browser.mjs](../checks/browser.mjs) measures 4 s, then blocks the page for 500 ms three times.

| Program | Emulated speed | Page frame gap, p95 | Progress during a page stall |
| --- | ---: | ---: | ---: |
| Cube demo, IR interpreter | 100% | 18.1 ms | 100% to 101% |
| Cube demo, plain interpreter | 100% | 18.1 ms | 93% to 100% |
| *Lemmings* menu | 100% | 18.4 ms | 97% to 100% |
| *Lemmings* menu, no speed limit | 493% | 17.7 ms | 101% to 103% |

A menu is light work. It says nothing yet about levels or demanding games.

## How it works

- `web/core.js` is a worker that loads the emulator, reads the disc and starts threads.
- The render thread owns the canvas. Chrome displays a frame only when that worker returns to its
  event loop, so [the host](../host/host.cpp) runs one frame per message instead of PPSSPP's endless loop.
- Chrome has no `requestAnimationFrame` in workers started by workers. PPSSPP's own clock sets the
  pace, so frames are not aligned with the display's refresh.
- The file is mounted with Emscripten's WORKERFS, which reads slices on demand. *Lemmings* boots
  without the ISO being copied into memory.

## Source changes

Four more [patches](../patches): a hook to build an outside host, accepting WebGL 2 without buffer
mapping, no blits within one framebuffer, and never using index 65535. The 503 PSP tests give the
same results as in P0, with both interpreters.

## Known limits

- No sound, no saves, and only one file can be opened. Demos that load neighboring files quit.
- Playing with keyboard input has not been tested in a game. The page's key handling was tested alone.
- A visible Chrome window has not been tested, only headless Chrome.
- Games that read the stencil buffer back get nothing. The audit found a small fix, planned for P2.
- Shader compilation can stall the render thread. Reducing that is P6 work.
- Download with gzip: 4.0 MB program and 7.3 MB assets, mostly PSP fonts. Memory is still fixed at 1 GB.
