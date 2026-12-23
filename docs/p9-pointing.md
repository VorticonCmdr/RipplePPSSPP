# P9: the mouse in *Lemmings*

**In the levels of *Lemmings* (Europe, UCES-00109), the cursor is where the mouse is.**

| Mouse | Effect |
| --- | --- |
| Move | Moves the cursor |
| Click in the level | Gives the lemming there the selected skill |
| Click on a skill, or turn the wheel | Selects it |
| Click or hold − or + | Changes the release rate, then selects the last skill again |
| Go to an edge of the picture | Scrolls, faster nearer the edge |

The D-pad and the stick take over when used, until the mouse moves again. In menus the mouse does nothing. In full
screen during a level, the player's bar stays hidden, because it would cover the skills. F leaves full screen.

## How it works

[web/pointing.js](../web/pointing.js) shares the mouse's place, clicks and wheel steps with
[host/pointing.cpp](../host/pointing.cpp). Before each frame, that writes the cursor's place into the game's memory
and presses the PSP's buttons for the rest. PPSSPP itself is unchanged.

Found by moving the cursor and comparing snapshots of the PSP's memory (`memory` in `host/lab.h`):

| Address | Meaning |
| --- | --- |
| `[08b5e0fc]` | Cursor x, y, z, then camera x, y, z, as floats in the level's units |
| `08a738d4` | 0 to 1 while the camera moves in at the start of a level |
| `[08c1d4b0] + 3dc` | 1 while the panel shows, 0 while a menu or dialog is open |
| `[08c1d4b0] + 3ec` | Selection: 0 and 1 are − and +, 2 to 9 the skills. Writing it has no effect |

A point is at `240 + (x − cameraX) · 283 / distance` across and `136 − (y − cameraY) · 283 / distance` down, with
the distance from the camera's z to the cursor's. Measured in three levels and at both zooms, within a pixel.

## Checks

- [checks/pointing.mjs](../checks/pointing.mjs) uses a mouse in the real page. It needs the game.
- `checks/controls.mjs` checks the page's part without a game.
- The mouse is part of recorded input. A private replay solves the first level with the mouse alone and saves all
  five lemmings, with equal hashes for the JIT and the IR interpreter over 124 s.
- Without a mouse, hashes equal those of P7: four demos and *Lemmings* over 136 s.

A click within 50 ms before Select was taken by the opening menu as "Restart". Select now drops unfinished clicks.

## Limits

- Only this release of the game. Others keep the normal controls.
- Tried in three levels, not with a mouse in someone's hand. Levels made with the editor were not tried.
- Zooming (Triangle) and pausing (Start, Select) have no mouse button.
