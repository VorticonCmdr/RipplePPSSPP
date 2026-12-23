// What host.cpp offers the other parts of the browser host. GPL-2.0-or-later.
#pragma once

#include <atomic>
#include <cstdint>
#include <string>

// Stops with a message for the player. From any thread.
void Fail(const std::string &message);

// Shared with the page: buttons as in sceCtrl, the stick from -32767 to 32767, and whether to pause. Then the
// mouse as in pointing.h, with its place in sixteenths of a pixel.
enum InputIndex { BUTTONS, ANALOG_X, ANALOG_Y, PAUSE, MOUSE_X, MOUSE_Y, MOUSE_CHANGES, MOUSE_WHEEL, INPUT_COUNT };
extern std::atomic<int32_t> g_input[INPUT_COUNT];

template <class Event>
Event PageInput(double at) {
	// The page writes the place before the click, so read the click first.
	const int changes = g_input[MOUSE_CHANGES];
	return { at, (uint32_t)g_input[BUTTONS], g_input[ANALOG_X] / 32767.0f, g_input[ANALOG_Y] / 32767.0f,
		{ g_input[MOUSE_X] / 16.0f, g_input[MOUSE_Y] / 16.0f, changes, g_input[MOUSE_WHEEL] } };
}
