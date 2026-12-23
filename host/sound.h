// The sound ring between the emulator and the AudioWorklet in web/audio.js. GPL-2.0-or-later.
#pragma once

#include <atomic>
#include <cstdint>
#include <vector>

// One producer (the emu thread) and one consumer (the worklet). The cursors count stereo frames and
// wrap at 2^32. web/audio.js reads this layout by position.
struct SoundRing {
	static constexpr uint32_t CAPACITY = 8192;  // 186 ms. A power of two.
	std::atomic<uint32_t> written;
	std::atomic<uint32_t> read;
	int16_t samples[CAPACITY * 2];
};
extern SoundRing g_soundRing;

// Frames that did not fit because nobody was listening, or emulation runs faster than real time.
extern std::atomic<int32_t> g_soundDropped;
// Checks keep every sample here. Only the emu thread touches it.
extern std::vector<int16_t> *g_soundRecording;
