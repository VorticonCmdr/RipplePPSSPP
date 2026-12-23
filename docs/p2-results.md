# P2 results: a Lemmings level with sound

***Lemmings* plays from power-on through a complete level to the "Success!" screen in Chrome, at full
speed and with sound.** Pictures and sound match native PPSSPP the whole way.

Measured on 2026-12-23 in Chrome 159.0.8154.113 (headless, real GPU through ANGLE Metal) on an Apple M1
Max with the optimized build and the IR interpreter. Other programs kept the machine busy (load 12 to 16
in the final runs), so treat the timings as rough.

## The level

A script of timed button presses picks English, Start, Special and Play, then solves "Climb to
victory" and saves all five lemmings in 102 emulated seconds. The same script runs in Chrome and in
native PPSSPP with OpenGL ([checks/pictures.mjs](../checks/pictures.mjs)).

| Compared | Result |
| --- | --- |
| Pictures at 10 moments, menu to result screen | 8 pixel-identical. In 2 menu pictures under 0.01% of pixels differ, by at most 21/255 |
| 100 s of sound | At most 1/32768 apart. The first difference is at 4.6 s, when the music starts |
| Stencil buffer at 100 s | Identical, 48% of it in use |
| 16 PSP demos, picture, sound and stencil | 14 pixel-identical, 2 at most 1/255 apart, sound and stencil identical |

The game draws random numbers from the PSP's clock, so the check switches both PSPs on at the same
date. A run at another date is a slightly different game.

## Baseline

[checks/play.mjs](../checks/play.mjs) plays the level at normal speed for 100 s. This is the baseline for P5 and P6.

| | |
| --- | ---: |
| Average speed | 99.9% |
| Longest frame in a typical second | 6 ms of the 16.7 ms available |
| Longest frame | 146 ms, while loading |
| Seconds below 97% | 3 of 100, all while loading |
| Gaps in the sound | 0 |
| Opening the file to first picture | 0.56 s |
| Peak memory of Chrome's page process | 988 MB |
| Read from the 430 MB ISO | 22 MB |

The start time is for a local server. The first visit over the internet also downloads 11.3 MB with
gzip. Most of the memory is the fixed 1 GB block that P8 is meant to shrink.

## How it works

- **Sound:** the emulator writes 44.1 kHz samples into a ring in shared memory. An
  [AudioWorklet](../web/audio.js) reads it on Chrome's audio thread, keeps about 38 ms queued and bends
  the speed by up to 0.45% to follow the emulator's clock.
- **Disc:** Chrome took 2 to 10 ms for each read of a picked file, however short, and *Lemmings* made
  up to about 170 reads a second while loading, most of them 2 KB or less.
  [web/disc.js](../web/disc.js) now reads 1 MB pieces, fetches the next one ahead and keeps at most 32.
  Startup had 1 to 28 sound gaps before this and none after. The machine was also less busy in the later
  runs, so not all of that is certain to come from the change.
- **Stencil:** a ninth [patch](../patches) enables WebGL's stencil texturing for games that read it back.
- **Display rate:** PPSSPP's own clock sets the pace, not the display. A 120 Hz display should
  therefore not change the speed, but no display other than 60 Hz has been tested.

The 503 PSP tests give the same results as in P0 and P1.

## Known limits

- Only headless Chrome has been tested, and nobody has listened to the sound yet. The checks compare the
  samples the emulator produces, and test the playback step separately with a pure tone.
- Real key presses were tested in the menus, along with pause and mute. The level itself was played by the script.
- No saves yet: progress is lost when the page closes (P3).
- Only one file can be opened, and only *Lemmings* has been tried among commercial games.
- In [checks/pictures.mjs](../checks/pictures.mjs), Chrome must run at normal speed. Without the
  speed limit it emulates several frames between two chances to take a picture.
