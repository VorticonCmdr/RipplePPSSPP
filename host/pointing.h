// Lets the mouse play games that are made for a cursor. GPL-2.0-or-later.
#pragma once

#include <cstdint>

namespace Pointing {

// The mouse as the page last saw it.
struct Mouse {
	float x = -1.0f;  // On the PSP's 480x272 screen, or -1 when it is elsewhere
	float y = -1.0f;
	int changes = 0;  // Of the left button since the start, so an odd number means it is down
	int wheel = 0;    // Steps since the start, down is positive
	bool operator==(const Mouse &) const = default;
};

// Whether the mouse has an effect now: a supported game shows a running level.
bool Available();

// What the player holds on the PSP: buttons as in sceCtrl, and the stick from -1 to 1, up positive.
struct Controls {
	uint32_t buttons;
	float x;
	float y;
};

// Emu thread, before each frame, with the emulated time in seconds. Moves the game's cursor and adds what
// the mouse does to the player's controls.
Controls Update(const Mouse &mouse, Controls held, double now);

}  // namespace Pointing
