#include "ppsspp_config.h"

#include <algorithm>
#include <deque>
#include <string>

#include "Common/CommonTypes.h"
#include "Core/ELF/ParamSFO.h"
#include "Core/HLE/sceCtrl.h"
#include "Core/MemMap.h"
#include "Core/System.h"
#include "pointing.h"

namespace Pointing {

// Lemmings (Europe), UCES-00109. How these addresses were found is in docs/p9-pointing.md.
namespace Lemmings {
constexpr const char *ID = "UCES00109";
constexpr u32 CURSOR = 0x08b5e0fc;    // Pointer to the cursor's x, y, z and the camera's x, y, z, in the level's units
constexpr u32 PANEL = 0x08c1d4b0;     // Pointer to the panel at the bottom
constexpr u32 SHOWN = 0x3dc;          // In the panel: 1, or 0 while a menu or dialog is open
constexpr u32 SELECTION = 0x3ec;      // In the panel: 0 and 1 are the release rate's - and +, 2 to 9 the skills
constexpr u32 ZOOMED_IN = 0x08a738d4; // Goes from 0 to 1 when a level starts, and is 0 in the menus before it
constexpr float FOCAL = 283.0f;       // Pixels per unit at distance 1
constexpr float PANEL_TOP = 238.0f;
constexpr float EDGE = 20.0f;         // Pixels along the picture's edges where the mouse scrolls
constexpr float SKILL_X = 152.2f, SKILL_WIDTH = 34.8f;  // Middle of the first skill, and from one to the next
constexpr float MINUS_LEFT = 66.0f, PLUS_LEFT = 101.0f, PLUS_RIGHT = 134.0f;
constexpr int FIRST_SKILL = 2, LAST_SKILL = 9;
}  // namespace Lemmings
using namespace Lemmings;

// Seconds. The game has to see the cursor's new place before the button, and each press and release.
constexpr double SETTLE = 0.05, HOLD = 0.07, GAP = 0.05;
// One step in the panel, and the same time again before the next one.
constexpr double STEP = 0.03;
// Select opens a menu, which would take a click from just before or after as its answer.
constexpr double MENU_OPENS = 0.25;

struct Point { float x, y; };

static Mouse g_last;
static bool g_following;            // The cursor stays under the mouse until the player uses the PSP's controls.
static std::deque<Point> g_clicks;  // In the level, still to be made
static int g_goal = -1;             // What to select in the panel
static int g_skill = -1;            // To select again after changing the release rate
static bool g_rateChanged;          // At least once since the click on - or +
static u32 g_pressed;
static bool g_assigning;            // The press belongs to the first of g_clicks.
static double g_until;              // End of the press, or of the pause after it
static double g_blockedUntil;

static void Forget() {
	g_following = false;
	g_clicks.clear();
	g_goal = g_skill = -1;
	g_pressed = 0;
	g_assigning = false;
}

static u32 Pointer(u32 address, u32 size) {
	const u32 target = Memory::ReadUnchecked_U32(address);
	return Memory::IsValidRange(target, size) && !(target & 3) ? target : 0;
}

bool Available() {
	static const bool supported = g_paramSFO.GetValueString("DISC_ID") == ID;
	if (!supported || Memory::ReadUnchecked_Float(ZOOMED_IN) != 1.0f || !Pointer(CURSOR, 24)) {
		return false;
	}
	const u32 panel = Pointer(PANEL, SELECTION + 4);
	return panel && Memory::ReadUnchecked_U32(panel + SHOWN) == 1;
}

static void MoveCursor(Point to) {
	const u32 cursor = Pointer(CURSOR, 24);
	const float distance = Memory::ReadUnchecked_Float(cursor + 20) - Memory::ReadUnchecked_Float(cursor + 8);
	if (!(distance > 1.0f)) {
		return;
	}
	// The game keeps its cursor this far inside the picture.
	const float x = std::clamp(to.x, 10.0f, 470.0f), y = std::clamp(to.y, 10.0f, PANEL_TOP - 1.0f);
	Memory::WriteUnchecked_Float(Memory::ReadUnchecked_Float(cursor + 12) + (x - 240.0f) * distance / FOCAL, cursor);
	Memory::WriteUnchecked_Float(Memory::ReadUnchecked_Float(cursor + 16) - (y - 136.0f) * distance / FOCAL, cursor + 4);
}

// What is at this place in the panel, or -1.
static int PanelItem(float x) {
	if (x >= MINUS_LEFT && x < PLUS_RIGHT) {
		return x < PLUS_LEFT ? 0 : 1;
	}
	const float skill = (x - SKILL_X) / SKILL_WIDTH + 0.5f;
	return skill >= 0.0f && skill < LAST_SKILL - FIRST_SKILL + 1 ? FIRST_SKILL + (int)skill : -1;
}

static u32 Press(u32 button, double now, double duration) {
	g_pressed = button;
	g_until = now + duration;
	return button;
}

// The next button for what is still to be done.
static u32 NextPress(int selection, bool down, double now) {
	if (g_goal >= 0 && g_goal != selection) {
		return Press(g_goal > selection ? CTRL_RTRIGGER : CTRL_LTRIGGER, now, STEP);
	}
	if (g_goal >= 0) {
		if (g_goal < FIRST_SKILL && (down || !g_rateChanged)) {
			g_rateChanged = true;
			return Press(CTRL_CROSS, now, HOLD);
		}
		g_goal = -1;
	}
	if (g_skill >= 0) {
		g_goal = g_skill;
		g_skill = -1;
	} else if (!g_clicks.empty()) {
		g_assigning = true;
		return Press(CTRL_CROSS, now, HOLD);
	}
	return 0;
}

// The game scrolls with the stick. -1 to 1, more the nearer the mouse is to either end.
static float Scroll(float at, float end) {
	return at < EDGE ? at / EDGE - 1.0f : std::max(0.0f, (at - end) / EDGE + 1.0f);
}

static u32 Buttons(const Mouse &mouse, bool manual, double now);

Controls Update(const Mouse &mouse, Controls held, double now) {
	const bool manual = held.x != 0.0f || held.y != 0.0f || (held.buttons & (CTRL_UP | CTRL_DOWN | CTRL_LEFT | CTRL_RIGHT));
	if (held.buttons & CTRL_SELECT) {
		g_blockedUntil = now + MENU_OPENS;
	}
	held.buttons |= Buttons(mouse, manual, now);
	if (g_following && mouse.y < PANEL_TOP) {
		held.x = Scroll(mouse.x, 480.0f);
		held.y = -Scroll(mouse.y, PANEL_TOP);
	}
	return held;
}

static u32 Buttons(const Mouse &mouse, bool manual, double now) {
	const Mouse last = g_last;
	g_last = mouse;
	if (!Available() || now < g_blockedUntil) {
		Forget();
		return 0;
	}
	const bool down = mouse.changes & 1;
	const bool clicked = (mouse.changes + 1) / 2 > (last.changes + 1) / 2;
	const bool inside = mouse.x >= 0.0f, inPanel = mouse.y >= PANEL_TOP;
	const int selection = Memory::ReadUnchecked_U32(Pointer(PANEL, SELECTION + 4) + SELECTION);

	if (inside && (clicked || mouse.x != last.x || mouse.y != last.y)) {
		g_following = true;
	} else if (manual || !inside) {
		g_following = false;
	}
	if (clicked && inside && !inPanel) {
		if (g_clicks.empty() && !g_pressed) {
			g_until = std::max(g_until, now + SETTLE);
		}
		g_clicks.push_back({ mouse.x, mouse.y });
	} else if (clicked && inside) {
		const int item = PanelItem(mouse.x);
		if (item >= 0) {
			if (item < FIRST_SKILL && selection >= FIRST_SKILL && g_skill < 0) {
				g_skill = g_goal >= FIRST_SKILL ? g_goal : selection;
			} else if (item >= FIRST_SKILL) {
				g_skill = -1;
			}
			g_goal = item;
			g_rateChanged = false;
		}
	}
	if (mouse.wheel != last.wheel) {
		g_goal = std::clamp((g_goal >= 0 ? g_goal : selection) + mouse.wheel - last.wheel, FIRST_SKILL, LAST_SKILL);
		g_skill = -1;
	}

	// A click counts where it was made, even if the mouse moves on.
	if (!g_clicks.empty()) {
		MoveCursor(g_clicks.front());
	} else if (g_following && !inPanel) {
		MoveCursor({ mouse.x, mouse.y });
	}

	if (now < g_until) {
		return g_pressed;
	}
	if (g_pressed) {
		if (g_assigning) {
			g_clicks.pop_front();
			g_assigning = false;
		}
		g_until = now + (g_pressed == CTRL_CROSS ? GAP : STEP);
		g_pressed = 0;
		return 0;
	}
	return NextPress(selection, down, now);
}

}  // namespace Pointing
