# P7 results: movies

**The movies *Lemmings* shows at its start now play in sync, with sound. FFmpeg adds 0.6 MB to the compressed download.**

Measured on 2026-12-23 in headless Chrome on an Apple M1 Max that was also busy with other programs.

## What changed

- **FFmpeg is on** (`USE_FFMPEG=ON` in `build.py`), for the web build and both native reference builds. PPSSPP carries
  a small copy of FFmpeg 3.0.2 with only the parts it uses. It compiled for WebAssembly without a new patch.
- **No separate option.** The plan had one. It isn't worth a second build for 0.6 MB.
- **Local server:** a browser that gave up on a download at the wrong moment could crash `web/serve.js`. This showed up
  as one failed run of the saves check. 400 aborted downloads crash the old version and not the new one.

Existing build folders keep the old setting. Run `cmake -DUSE_FFMPEG=ON build/wasm` once, and the same for
`build/native` and `build/native-gl`, or delete the folders.

## Download size

| gzip -9, MB | P6 | P7 |
| --- | ---: | ---: |
| `rippleppsspp.wasm` | 3.97 | 4.56 |
| `rippleppsspp.data` | 7.28 | 7.28 |
| `rippleppsspp.js` | 0.05 | 0.05 |

## Movies

*Lemmings* now shows about 35 seconds of movies before its menu: legal notice, Sony, Team17 and the intro.

| Check | Result |
| --- | --- |
| 26 pictures from the first 49 s, against native PPSSPP | Pixel-identical |
| Sound at the same emulated moments | At most 1/32768 apart |
| First 37 s in real time | 100.1% average, slowest second 98%, longest frame 14 ms, 0 sound gaps |
| Work | 37 ms per emulated second |
| Saving and loading a state during the intro | Movie and sound go on from there |

"In sync" means that picture and sound match native PPSSPP at the same emulated moments. Nobody has watched and
listened yet.

## Correctness

| Check | Result |
| --- | --- |
| 503 PSP test programs, native | All pass (P6: 492) |
| 503 PSP test programs, WebAssembly with the JIT | 498 pass (P6: 487) |
| *Lemmings* level at 12 moments over 136 s, with movies first | 10 identical, 2 menu pictures with a few different pixels |
| The level in real time, 90 s | 100.0% average, longest frame 22 ms, 0 sound gaps. One second at 88%, at 62 s, between the level menu and the level |
| Two runs of the same build | Equal hashes: all scenes, including the level and the movies |
| A save state made by the P6 build | Loads |
| Speed of six demos against P6 | No clear difference |
| 16 demo pictures, 15 graphics dumps, saves, controls, lab, units | All pass |

The 5 remaining failures are the known WebAssembly differences: three need floating-point rounding modes, two need
mirrored video memory.

## Limits

- *Lemmings* has 22 movie files. Only those at its start were played, not the credits or the ones after each difficulty.
- Input recorded before P7 no longer fits *Lemmings*: its menu comes 35.6 s later. The private level script was moved by
  that amount.
