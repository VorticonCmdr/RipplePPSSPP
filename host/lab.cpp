#include "ppsspp_config.h"

#include <emscripten.h>

#include <algorithm>
#include <cstdlib>
#include <vector>

#include "ext/xxhash.h"

#include "Common/StringUtils.h"
#include "Core/Core.h"
#include "Core/CoreTiming.h"
#include "Core/HLE/sceCtrl.h"
#include "Core/HLE/sceRtc.h"
#include "Core/MIPS/IR/IRInst.h"
#include "Core/MIPS/IR/IRWasmJit.h"
#include "Core/MIPS/MIPS.h"
#include "Core/MemMap.h"
#include "GPU/Common/GPUDebugInterface.h"
#include "GPU/GPUCommon.h"
#include "GPU/GPUState.h"
#include "headless/Compare.h"
#include "host.h"
#include "lab.h"
#include "pointing.h"
#include "sound.h"

namespace Lab {

struct Event {
	double at;
	u32 buttons;
	float x;
	float y;
	Pointing::Mouse mouse;
	bool operator!=(const Event &other) const {
		return buttons != other.buttons || x != other.x || y != other.y || !(mouse == other.mouse);
	}
};

// Times still to come, in rising order.
struct Schedule {
	std::vector<double> times;
	size_t next = 0;
	// True once for each time that has come.
	bool Due(double elapsed) { return next < times.size() && elapsed >= times[next] && ++next; }
	bool Finished() const { return next == times.size(); }
	double Last() const { return times[next - 1]; }
};

static int g_clock;
static bool g_record;
static bool g_scripted;
static std::vector<Event> g_events;
static Schedule g_captures, g_hashes, g_marks, g_memory;
static double g_slowdownMs;

static std::vector<std::string> Split(const std::string &text, char separator) {
	std::vector<std::string> parts;
	SplitString(text, separator, parts);
	return parts;
}

static std::vector<double> Times(const std::string &text) {
	std::vector<double> times;
	for (const std::string &item : Split(text, ',')) {
		times.push_back(atof(item.c_str()));
	}
	return times;
}

void Set(const std::string &name, const std::string &value) {
	if (name == "clock") {
		g_clock = atoi(value.c_str());
	} else if (name == "record") {
		g_record = true;
	} else if (name == "events") {
		g_scripted = true;
		for (const std::string &item : Split(value, ',')) {
			const std::vector<std::string> parts = Split(item, ':');
			if (parts.size() == 4 || parts.size() == 8) {
				Event event{ atof(parts[0].c_str()), (u32)strtoul(parts[1].c_str(), nullptr, 0),
					(float)atof(parts[2].c_str()), (float)atof(parts[3].c_str()) };
				if (parts.size() == 8) {
					event.mouse = { (float)atof(parts[4].c_str()), (float)atof(parts[5].c_str()), atoi(parts[6].c_str()), atoi(parts[7].c_str()) };
				}
				g_events.push_back(event);
			}
		}
	} else if (name == "captures") {
		g_captures.times = Times(value);
	} else if (name == "hashes") {
		g_hashes.times = Times(value);
	} else if (name == "marks") {
		g_marks.times = Times(value);
	} else if (name == "memory") {
		g_memory.times = Times(value);
	} else if (name == "slowdown") {
		g_slowdownMs = atof(value.c_str()) / 1000.0;
	}
	if (name == "captures" || name == "hashes") {
		g_soundRecording = new std::vector<int16_t>();
	}
}

void Booted() {
	if (g_clock) {
		RtcSetBaseTime(g_clock);
	}
}

// Counts emulated time as headless/Headless.cpp does, so that captures and presses given to both
// happen at the same moment.
static double Elapsed() {
	static double elapsed = 0.0;
	static double last = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	const double now = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	if (now > last && now - last < 1.0) {
		elapsed += now - last;
	}
	last = now;
	return elapsed;
}

static void Input(double elapsed) {
	static size_t next = 0;
	static Event event{};
	if (g_scripted) {
		while (next < g_events.size() && elapsed >= g_events[next].at) {
			event = g_events[next++];
		}
	} else {
		const Event now = PageInput<Event>(elapsed);
		if (g_record && now != event) {
			MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'input', event: [$0, $1, $2, $3, $4, $5, $6, $7] }); },
				now.at, now.buttons, now.x, now.y, now.mouse.x, now.mouse.y, now.mouse.changes, now.mouse.wheel);
		}
		event = now;
	}
	const Pointing::Controls controls = Pointing::Update(event.mouse, { event.buttons, event.x, event.y }, elapsed);
	__CtrlUpdateButtons(controls.buttons, ~controls.buttons);
	__CtrlSetAnalogXY(CTRL_STICK_LEFT, controls.x, controls.y);
}

// PPSSPP's stencil buffer of the current render target, one byte per pixel, one step after the last
// picture, which is where --stencil-save in headless/Headless.cpp stops.
static void SendStencil() {
	GPUDebugBuffer stencil;
	const bool ok = gpu->GetCurrentStencilbuffer(stencil) && stencil.GetFormat() == GPU_DBG_FORMAT_8BIT;
	MAIN_THREAD_EM_ASM({
		Module.onRipple({ type: 'stencil', width: $1, height: $2, flipped: $3, bytes: $0 ? HEAPU8.slice($0, $0 + $1 * $2) : null });
	}, ok ? stencil.GetData() : nullptr, stencil.GetStride(), stencil.GetHeight(), stencil.GetFlipped());
}

// The PSP's display, 480x272 pixels, and at the end the sound.
static void SendCapture() {
	GPUDebugBuffer buffer;
	if (!gpu->GetCurrentFramebuffer(buffer, GPU_DBG_FRAMEBUF_DISPLAY, 1)) {
		Fail("The picture could not be read back");
		return;
	}
	// 512 pixels per row, of which the PSP shows 480.
	const std::vector<u32> pixels = TranslateDebugBufferToCompare(&buffer, 512, 272);
	const std::vector<int16_t> *sound = g_captures.Finished() ? g_soundRecording : nullptr;
	MAIN_THREAD_EM_ASM({
		Module.onRipple({
			type: 'capture', at: $2, stride: 512, bgra: HEAPU8.slice($0, $0 + $1), sound: $3 ? HEAP16.slice($3 >> 1, ($3 >> 1) + $4) : null,
		});
	}, pixels.data(), (int)(pixels.size() * 4), g_captures.Last(), sound ? sound->data() : nullptr, sound ? (int)sound->size() : 0);
}

bool PlaysOnce(const std::string &file) {
	if (g_captures.times.empty() || !endsWith(file, ".ppdmp")) {
		return false;
	}
	Core_RegisterDebugOutputListeners(nullptr, [](const DebugScreenshotDesc &) {
		g_captures.next = g_captures.times.size();
		SendCapture();
		SendStencil();
	});
	return true;
}

static void SendHashes() {
	const MIPSState &cpu = *currentMIPS;
	XXH3_state_t *state = XXH3_createState();
	XXH3_64bits_reset(state);
	// Leave out what only the CPU engines use: temporaries, and the prefix cache in vfpuCtrl.
	XXH3_64bits_update(state, cpu.r, sizeof(cpu.r));
	XXH3_64bits_update(state, cpu.f, sizeof(cpu.f));
	XXH3_64bits_update(state, cpu.v, sizeof(cpu.v));
	const u32 rest[] = { cpu.pc, cpu.lo, cpu.hi, cpu.fcr31, cpu.fpcond };
	XXH3_64bits_update(state, rest, sizeof(rest));
	const std::string text = StringFromFormat("%f %lld %016llx %016llx %016llx %016llx", g_hashes.Last(),
		(long long)CoreTiming::GetTicks(currentMIPS), XXH3_64bits_digest(state),
		XXH3_64bits(Memory::GetPointerUnchecked(PSP_GetKernelMemoryBase()), Memory::g_MemorySize),
		XXH3_64bits(Memory::GetPointerUnchecked(PSP_GetVidMemBase()), Memory::VRAM_SIZE),
		XXH3_64bits(g_soundRecording->data(), g_soundRecording->size() * sizeof(int16_t)));
	XXH3_freeState(state);
	MAIN_THREAD_EM_ASM({ Module.onRipple({ type: 'hash', text: UTF8ToString($0) }); }, text.c_str());
}

// The PSP's user memory, from 0x08800000.
static void SendMemory() {
	const u32 start = PSP_GetUserMemoryBase();
	MAIN_THREAD_EM_ASM({ Module.onRipple({ type: 'memory', at: $2, bytes: HEAPU8.slice($0, $0 + $1) }); },
		Memory::GetPointerUnchecked(start), (int)(PSP_GetUserMemoryEnd() - start), g_memory.Last());
}

// What the JIT left to the interpreter, most often first.
static void SendJitReport() {
	const MIPSComp::WasmJitStats &stats = MIPSComp::g_wasmJitStats;
	std::vector<std::pair<u32, int>> ops;
	for (int op = 0; op < 256; op++) {
		if (stats.interpreted[op]) {
			ops.push_back({ stats.interpreted[op], op });
		}
	}
	std::sort(ops.rbegin(), ops.rend());
	std::string text = StringFromFormat("%d blocks and %d regions of %d blocks in %d modules, %d KB, %d and %d rejected, %.1f ms, longest %.1f ms\n",
		stats.blocks, stats.regions, stats.regionBlocks, stats.modules, stats.bytes / 1024, stats.rejected, stats.rejectedRegions, stats.ms,
		stats.longestMs);
	for (const auto &[count, op] : ops) {
		text += StringFromFormat("%10u  %s\n", count, GetIRMeta((IROp)op)->name);
	}
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'jit', text: UTF8ToString($0) }); _free($0); }, strdup(text.c_str()));
}

bool BeforeFrame() {
	const double elapsed = Elapsed();
	Input(elapsed);
	static bool stencilNext = false;
	if (stencilNext) {
		stencilNext = false;
		SendStencil();
	}
	if (g_captures.Due(elapsed)) {
		stencilNext = g_captures.Finished();
		SendCapture();
	}
	if (g_hashes.Due(elapsed)) {
		SendHashes();
	}
	if (g_memory.Due(elapsed)) {
		SendMemory();
	}
	if (g_soundRecording && g_captures.Finished() && g_hashes.Finished()) {
		delete g_soundRecording;
		g_soundRecording = nullptr;
	}
	if (g_marks.Due(elapsed)) {
		if (g_marks.Finished()) {
			SendJitReport();
		}
		MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'mark', at: $0, ms: $1 }); }, g_marks.Last(), emscripten_get_now());
	}
	if (g_slowdownMs > 0.0) {
		const double end = emscripten_get_now() + g_slowdownMs;
		while (emscripten_get_now() < end) {}
	}
	return g_scripted || g_record;
}

}  // namespace Lab
