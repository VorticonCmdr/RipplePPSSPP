// Exact, repeatable runs for checks and benchmarks. A player never uses any of this. GPL-2.0-or-later.
#pragma once

#include <string>

namespace Lab {

// Before the program starts. Lists are separated by commas, and times are emulated seconds since boot:
//   clock     the PSP's date at power-on in Unix time
//   events    SECONDS:BUTTONS:X:Y, the input from then on, instead of the page's. X and Y are the stick, -1 to 1.
//             The mouse can follow, as in pointing.h: :X:Y:CHANGES:WHEEL
//   record    1 sends the page's input back as such events
//   captures  when to send a picture, the last one with the stencil buffer and all sound so far
//   hashes    when to send hashes of the CPU, the memory and the sound so far
//   marks     when to send the real time, the last one with what the JIT did so far
//   memory    when to send the PSP's user memory, to look for a game's variables
//   slowdown  microseconds to waste in every frame, to prove that a benchmark notices
void Set(const std::string &name, const std::string &value);

// Emu thread, after booting and before the first instruction.
void Booted();

// Emu thread, before each frame. Returns true if the frame must be a short step, as in PPSSPP's headless
// program, so that input lands at the same moments there and here.
bool BeforeFrame();

// A graphics dump to be captured plays once and is captured at its end, as in PPSSPP's headless program.
// Otherwise PPSSPP repeats it, and a frame that blends over the last one would keep changing.
bool PlaysOnce(const std::string &file);

}  // namespace Lab
