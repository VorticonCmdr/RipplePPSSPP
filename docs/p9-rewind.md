# Rewind, drawn controller, and God of War

## Rewind

**Hold R to go back in time, up to five minutes. Letting go plays on from there.** A tap goes back about a second. Holding goes
back about seven seconds per second.

| | God of War demo | *Lemmings* |
|---|---:|---:|
| Taking a snapshot, once a second, blocks the game for | 1.5 ms | 1.8 ms |
| One step back, without drawing | 10 ms | 8 ms |
| Memory for a second of history | 0.1 to 0.4 MB | 0.1 to 0.4 MB |
| Chrome's page process with rewind, at most | 664 MB | 610 MB |
| The same without rewind (P9 build before) | 531 MB | 498 MB |

These are maxima of 12 s in a fight and in a level. The first snapshots after the start take up to 17 ms, because Chrome hasn't
optimized the code yet.

- **Patch 17:** PPSSPP's own rewind keeps up to five whole states of 40 MB and ran out of memory here. Now only the
  newest state is whole. For each older one there are the 4 KB blocks that differ from the state after it, compressed.
  The limits are 300 states and 64 MB, whichever comes first, so a busy game gets less than five minutes.
- **Picture:** after a jump, the game needs a few frames until its picture is complete. `Rewind` in `host/host.cpp`
  hides them, so the last picture stays until then.
- **Not covered:** replays, recordings and exact runs in `lab/` keep no snapshots. Saves the game wrote to the Memory
  Stick stay as they are when you go back. Snapshots are gone when the page closes.
- **Proof:** a temporary checksum showed all 66 steps back in the two games to be exact, byte for byte. Memory did not grow over
  six rounds of rewinding. `checks/rewind.mjs` covers the rest.

## Drawn controller

A PSP-shaped controller below the picture replaces the list of keys. It names the key on each button and lights up for
keyboard, gamepad and mouse. Clicking it works too, including the stick, R and F. Letters follow the computer's
keyboard layout. On touch screens the larger on-screen controls take its place.

## God of War: Chains of Olympus, European demo (UCED00970)

The first demanding commercial game measured. It runs from start to the first fight.

| Check | Result |
|---|---|
| CPU, memory and sound, JIT against IR interpreter | equal for 62 s |
| 8 pictures against native PPSSPP | 3 identical, at most 0.14% of pixels differ slightly in the others |
| Sound against native PPSSPP | at most 1/32768 apart |
| Real time, 64 s, 2x, with rewind | 100.0% speed, 2 short sound gaps while loading, [fixed since](p9-sound-gaps.md) |
| Without a speed limit, in the fight | about 360 ms per emulated second at 2x |

In a profile of the fight, 56% of the emulation thread is JIT code, and drawing commands take only about 50 ms per emulated second.
So faster drawing (WebGPU, for example) would not help this game, but a better JIT would. The [next step](p9-loops.md) brought
only 3% here, because the game has no dominant loop. Without graphics, before that step:

| ms per emulated second | |
|---|---:|
| Our JIT | 190 |
| PPSSPP's native JIT | 63 |
| PPSSPP's native IR interpreter | 300 |
