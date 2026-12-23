# Sound gaps while loading

God of War had one or two short sound gaps in most runs, about 1 s and 15 s after the start, and sometimes one at 24 s. The
player keeps 38 ms of sound queued, and single frames took longer than that. Two changes remove the gaps.

## What was slow

- **At 15 s: shaders.** The game shows a new scene and needs many new shaders in one frame. The drawing thread asked Chrome for
  the result of each one right after submitting it, and waited 44 ms in total. The emulation thread waited 49 ms for the
  drawing thread.
- **At 1 s: the start.** No single cause: new code to compile, the first pictures and the first textures all come at once.

## What changed

- **Shaders** ([patch 19](../patches/0019-Submit-WebGL-shaders-before-asking-for-results.patch)): all new shaders and programs of
  a frame are submitted before the first question, so Chrome can compile them in parallel. Single shaders are only asked about
  if a program fails. In a profile, the drawing thread's longest stretch at 15 s fell from 51 to 24 ms.
- **Late sound** ([web/audio.js](../web/audio.js)): when less than about 7 ms is queued, the player repeats 5 to 20 ms of what was just
  heard. It picks the length that fits the wave best and fades over. After 68 ms without new sound it stops, as before. The normal
  delay stays at 38 ms. A repetition adds its own length, which then drains by playing at most 0.45% faster.
- Skipping ahead after too much sound has gathered now fades too, instead of jumping.

`checks/play.mjs` reports how much was repeated. `checks/pictures.mjs` has a new option `--build` to test another build.

## Results

| Check | Result |
|---|---|
| God of War, 64 s in real time, 4 runs | 0 gaps, 17 to 30 ms repeated per run |
| *Lemmings*, 60 s in real time | 0 gaps, nothing repeated |
| `checks/sound.mjs`: emulator late by 30, 50 and 80 ms | no gap and no click in a pure tone |
| The same, 300 ms | one gap, as intended |
| CPU, memory and sound against the previous version | equal in 10 demos, 3 *Lemmings* runs and 2 God of War runs |
| God of War against native PPSSPP, 7 pictures | at most 0.14% of pixels differ slightly |
| 503 PSP test programs | same outcomes, 498 pass |
| Picture, save, control, mouse, rewind, resolution, font, lab and website checks | pass |

## Known limits

- Nobody has listened to a repetition in a game yet.
- The path for a shader that fails to compile was changed but not tried, since no tested program has one.
- `lab/dumps.mjs` fails for two frames recorded in God of War, at 24 s and 44 s: up to 1.7% of pixels differ clearly, and the
  stencil buffer differs. Older builds, from before this change, do the same. The running game matches native at these
  moments, so it concerns replaying a single frame. The cause is not known.
