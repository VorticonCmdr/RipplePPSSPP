# P3 results: a player with saves

**Saves survive a reload and a closed tab, for save states and for a game's own saves.** The player
also has gamepad and touch controls, full screen, clear errors for wrong files, and a website build
that works on a plain file server. It is online at https://www.decompile.tools/RipplePPSSPP/.

Measured on 2026-12-23 in headless Chrome 159.0.8154.113 on an Apple M1 Max.

## Saves

| Tested in Chrome | Result |
| --- | --- |
| *Lemmings*: finish a level, create a profile, close the tab, reopen | The game shows "Loaded Profile: Name1111" |
| Save state: save, play on, load | The game goes back to the saved moment and runs on |
| Save state after closing the tab | Loads |
| A PSP test program's own save | Same files after closing the tab |
| Same saves in a second tab | Refused with an explanation, so two tabs cannot overwrite each other |
| Full disk (simulated) | Reported. The player never says "Saved" before the state is stored |
| Export, then import in a fresh browser | Identical files, and the save state loads |
| Damaged ZIP | Refused, nothing is changed |

- The emulator works on files in memory. [web/memstick.js](../web/memstick.js) copies every change into
  Chrome's private storage for the site (OPFS), 0.2 s after the last write. Closing the tab while it
  writes brings up Chrome's warning.
- There are five save states per game, with pictures. Replacing one takes a second click.
- Exports use the folders of a real Memory Stick. Imports also accept a backup that starts at `SAVEDATA`
  or with the folder of a single save.

## Controls and files

[checks/controls.mjs](../checks/controls.mjs) covers every key, gamepad button and touch control, stick dead
zone, unplugging, several fingers at once, full screen, and pausing. The game pauses while its tab is
hidden or the Saves dialog is open.

[web/check.js](../web/check.js) looks at a file before the emulator gets it. Archives, PlayStation discs
and other wrong files get an explanation, and the next file can be opened right away. A disc image
that is cut short starts with a warning. Before, it only showed a black picture.

## Website

`python3 build.py site` writes 24.6 MB in 20 files, 11.4 MB with gzip. [checks/site.mjs](../checks/site.mjs)
serves them from a subfolder without special headers, as GitHub Pages would:

- The first visit reloads once, because a service worker has to add the headers that threads need.
- A demo plays, a save state is stored, and both work on the second visit without downloading the core again.
- Nothing is requested from other sites, and pages outside the folder are left alone.
- Files of two releases cannot mix, because their folders are named after their contents.

The published site passed the same steps in Chrome, and *Lemmings* reached its menu at full speed with
sound. No request went to another host, and nothing was uploaded.

**The first visit depends on the connection.** Opening a program took 32 s and 76 s in two tries on the
line used here, and 0.5 s on later visits. The emulator now loads as soon as the page opens, with a
progress bar.

## Speed since P2

The first 60 s of the level run at 99.9% with no sound gaps. All 16 demos still match native PPSSPP in
picture, sound and stencil.

## Known limits

- No real gamepad, touchscreen or visible Chrome window was used. Gamepads and hidden tabs were simulated.
- With a service worker, Chrome does not reuse its compiled copy of the emulator. That made no clear
  difference to the start time of a small demo. A host that can send the headers itself avoids it.
- Loading a state that PPSSPP cannot read ends the game with an error, and the page must be reloaded.
- Import only works before a game is opened.
- One run of the level dropped 0.3 s of sound samples because the queue was full. There was no gap, it did
  not happen in three shorter runs, and the cause is unknown.
