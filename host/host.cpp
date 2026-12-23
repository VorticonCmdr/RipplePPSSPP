// RipplePPSSPP's browser host: the part of a PPSSPP frontend that a web page cannot provide itself.
// Copyright (c) 2026 RipplePPSSPP contributors. GPL-2.0-or-later, like PPSSPP.
//
// Threads, all of them Web Workers:
//   module worker  loads this program (web/core.js), serves files and starts threads. Never blocks.
//   render thread  owns the canvas and the WebGL 2 context, and executes PPSSPP's GL queue.
//   emu thread     runs the PSP. It may block and sleep freely.

#include "ppsspp_config.h"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <string>
#include <thread>
#include <vector>

#include <emscripten.h>
#include <emscripten/html5.h>
#include <emscripten/html5_webgl.h>
#include <emscripten/threading.h>
#include <pthread.h>

#include "Common/CPUDetect.h"
#include "Common/File/VFS/DirectoryReader.h"
#include "Common/File/VFS/VFS.h"
#include "Common/File/FileUtil.h"
#include "Common/GPU/OpenGL/GLFeatures.h"
#include "Common/GPU/OpenGL/OpenGLGraphicsContext.h"
#include "Common/Log/LogManager.h"
#include "Common/Net/Resolve.h"
#include "Common/System/Display.h"
#include "Common/System/NativeApp.h"
#include "Common/System/Request.h"
#include "Common/System/System.h"
#include "Common/Thread/ThreadManager.h"
#include "Common/Thread/ThreadUtil.h"
#include "Common/TimeUtil.h"
#include "Core/Config.h"
#include "Core/ConfigValues.h"
#include "Core/Core.h"
#include "Core/CoreParameter.h"
#include "Core/CoreTiming.h"
#include "Core/FrameTiming.h"
#include "Core/HLE/sceUtility.h"
#include "Core/HW/Display.h"
#include "Core/ELF/ParamSFO.h"
#include "Core/Instance.h"
#include "Core/MIPS/IR/IRWasmJit.h"
#include "Core/SaveState.h"
#include "Core/Screenshot.h"
#include "Core/System.h"
#include "GPU/GPUCommon.h"
#include "GPU/GPUState.h"
#include "host.h"
#include "lab.h"
#include "pointing.h"
#include "sound.h"

std::atomic<int32_t> g_input[INPUT_COUNT] = { 0, 0, 0, 0, -16, -16 };

namespace {

// Shared with the page, which reads them by position in web/player.js.
enum Stat { FRAMES, EMULATED_MS, VBLANKS, EMU_LOOPS, RENDER_US, STATE, SOUND_DROPPED, SOUND_UNDERRUNS, SOUND_PEAK, SLOWEST_US, DISC_KB, JIT_BLOCKS, JIT_MS, JIT_LONGEST_US, POINTING, SCALE, REWINDING, SNAPSHOT_US, REWIND_US, SOUND_REPEATED_MS, STAT_COUNT = 24 };
enum State { BOOTING, RUNNING, STOPPED, FAILED };

std::atomic<int32_t> g_stats[STAT_COUNT];
static_assert(sizeof(std::atomic<int32_t>) == 4);

struct Options {
	std::string file;
	CPUCore cpu;
	bool unthrottled;
	bool rewind;
} g_options;

// The PSP's 480x272 pixels, times 1 to 4 in each direction, both for drawing 3D and for the canvas. The page
// asks for it, then the emu thread changes PPSSPP's side and the render thread the canvas.
constexpr int MAX_SCALE = 4;
std::atomic<int32_t> g_wantedScale{ 1 };
std::atomic<int32_t> g_canvasScale{ 1 };

// The browser gets to show a frame only if it isn't before this one, counted as in EMU_LOOPS.
std::atomic<int32_t> g_showFrom;

// Reaches the page through the module worker, from any thread.
void Announce(const char *type) {
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: UTF8ToString($0) }); }, type);
}

// One save state request from the page at a time: 0 = none, 1 = save, 2 = load, and the slot times 4.
std::atomic<int32_t> g_stateRequest;

// Returns true if there was one.
bool ProcessSaveStates(bool running) {
	const int request = g_stateRequest.exchange(0);
	if (request) {
		const std::string prefix = SaveState::GetGamePrefix(g_paramSFO);
		const bool load = (request & 3) == 2;
		const int slot = request >> 2;
		auto done = [load, slot](SaveState::Status status, std::string_view message, std::string_view) {
			const std::string text(message);
			MAIN_THREAD_ASYNC_EM_ASM({
				Module.onRipple({ type: 'state', load: !!$0, slot: $1, ok: !!$2, message: UTF8ToString($3) });
				_free($3);
			}, load, slot, status != SaveState::Status::FAILURE, strdup(text.c_str()));
		};
		if (load) {
			SaveState::LoadSlot(prefix, slot, done);
		} else {
			SaveState::SaveSlot(prefix, slot, done);
		}
	}
	const double start = emscripten_get_now();
	SaveState::Process(running);
	const int32_t spent = (int32_t)((emscripten_get_now() - start) * 1000.0);
	if (running && !request && spent > g_stats[SNAPSHOT_US]) {
		g_stats[SNAPSHOT_US] = spent;
	}
	if (coreState == CORE_REENTER_DISPATCH) {
		// Loading a state clears the CPU's code caches, which asks for this. Core_RunLoopUntil does the same.
		coreState = CORE_RUNNING_CPU;
	}
	if (SaveState::PollRestartNeeded()) {
		Fail("The save state could not be loaded, and the game cannot continue. Your saves are unchanged.");
		coreState = CORE_POWERDOWN;
	}
	return request != 0;
}

class WebGraphicsContext : public OpenGLGraphicsContext {
public:
	bool InitSurface(WindowSystem winsys, void *data1, void *data2, std::string *error) override {
		EmscriptenWebGLContextAttributes attributes;
		emscripten_webgl_init_context_attributes(&attributes);
		attributes.majorVersion = 2;
		attributes.alpha = false;
		attributes.antialias = false;
		attributes.depth = true;
		attributes.stencil = true;
		attributes.powerPreference = EM_WEBGL_POWER_PREFERENCE_HIGH_PERFORMANCE;
		context_ = emscripten_webgl_create_context("#canvas", &attributes);
		if (context_ <= 0 || emscripten_webgl_make_context_current(context_) != EMSCRIPTEN_RESULT_SUCCESS) {
			*error = "Chrome could not create a WebGL 2 context";
			return false;
		}
		if (!OpenGLGraphicsContext::InitSurface(winsys, data1, data2, error)) {
			return false;
		}
		if (!gl_extensions.GLES3) {
			*error = "PPSSPP did not accept the WebGL 2 context as OpenGL ES 3";
			return false;
		}
		renderManager_->Resize(480 * g_canvasScale, 272 * g_canvasScale);
		// The browser shows the canvas when the render thread returns to its event loop.
		renderManager_->SetSwapFunction([] { g_stats[FRAMES]++; });
		return true;
	}

	// Render thread, between two frames.
	void ResizeCanvas(int scale) {
		emscripten_set_canvas_element_size("#canvas", 480 * scale, 272 * scale);
		renderManager_->Resize(480 * scale, 272 * scale);
	}

protected:
	// Drawing in a worker never waits for the display. Knowing that, PPSSPP emulates one frame at a time
	// even without a speed limit, and an exact moment stays exact.
	bool CanChangeSwapInterval() const override { return true; }

private:
	EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context_ = 0;
};

WebGraphicsContext *g_context;

CoreParameter Parameters() {
	CoreParameter p{};
	p.cpuCore = g_options.cpu;
	p.gpuCore = GPUCORE_GLES;
	p.graphicsContext = g_context;
	p.enableSound = true;
	p.fileToStart = Path(g_options.file);
	p.headLess = Lab::PlaysOnce(g_options.file);
	p.loadGameConfigs = false;
	p.updateRecent = false;
	p.fastForward = g_options.unthrottled;
	p.renderScaleFactor = g_stats[SCALE];
	p.renderWidth = p.pixelWidth = 480 * g_stats[SCALE];
	p.renderHeight = p.pixelHeight = 272 * g_stats[SCALE];
	return p;
}

// PPSSPP draws into new framebuffers after this, so the game has to be running to fill them.
void ApplyScale(const DisplayLayoutConfig &layout) {
	const int scale = g_wantedScale;
	if (scale == g_stats[SCALE]) {
		return;
	}
	g_stats[SCALE] = scale;
	g_Config.iInternalResolution = scale;
	PSP_CoreParameter().pixelWidth = 480 * scale;
	PSP_CoreParameter().pixelHeight = 272 * scale;
	g_display.Recalculate(480 * scale, 272 * scale, 1.0f, 1.0f, 1.0f);
	gpu->NotifyDisplayResized();
	gpu->NotifyRenderResized(layout);
	g_canvasScale = scale;
}

// What NativeFrame and EmuScreen do for one displayed frame, without the UI. A paused frame only shows
// the last picture again.
void RunFrame(Draw::DrawContext *draw, bool paused = false) {
	using namespace Draw;
	const DisplayLayoutConfig &layout = g_Config.GetDisplayLayoutConfig(DeviceOrientation::Landscape);
	const double start = emscripten_get_now();
	const u64 startUs = CoreTiming::GetGlobalTimeUs();
	if (!paused) {
		ApplyScale(layout);
	}

	g_frameTiming.ComputePresentMode(draw, PSP_CoreParameter().fastForward);
	draw->BeginFrame(DebugFlags::NONE);
	gpu->BeginHostFrame(layout);
	if (!paused) {
		if (Lab::BeforeFrame()) {
			PSP_RunLoopFor((int)usToCycles(1000000 / 60));
		} else {
			PSP_RunLoopWhileState();
		}
	}
	if (coreState == CORE_NEXTFRAME) {
		coreState = CORE_RUNNING_CPU;
	}
	ScreenshotNotifyPostGameRender(draw);  // Save state pictures
	gpu->PrepareCopyDisplayToOutput(layout);
	gpu->EndHostFrame();
	draw->BindFramebufferAsRenderTarget(draw->GetPrimarySwapchain(),
		{ RPAction::CLEAR, RPAction::CLEAR, RPAction::CLEAR, 0xFF000000 }, "BackBuffer");
	gpu->CopyDisplayToOutput(layout);
	draw->EndFrame();
	draw->Present(g_frameTiming.PresentMode());
	// The longest frame since the page last set this to zero. The usual waiting comes after this point. But while
	// the game shows nothing new, several refreshes pass above, with their waiting.
	const double waited = std::max(0.0, (double)(CoreTiming::GetGlobalTimeUs() - startUs) - 1000000.0 / 59.94);
	const int32_t spent = (int32_t)((emscripten_get_now() - start) * 1000.0 - waited);
	if (spent > g_stats[SLOWEST_US]) {
		g_stats[SLOWEST_US] = spent;
	}
	g_frameTiming.PostSubmit();

	g_stats[EMU_LOOPS]++;
	g_stats[POINTING] = Pointing::Available();
	g_stats[EMULATED_MS] = (int32_t)(CoreTiming::GetGlobalTimeUs() / 1000);
	g_stats[VBLANKS] = __DisplayGetNumVblanks();
	g_stats[SOUND_DROPPED] = g_soundDropped.load();
	g_stats[JIT_BLOCKS] = MIPSComp::g_wasmJitStats.blocks;
	g_stats[JIT_MS] = (int32_t)MIPSComp::g_wasmJitStats.ms;
	g_stats[JIT_LONGEST_US] = (int32_t)(MIPSComp::g_wasmJitStats.longestMs * 1000.0);
}

// While the player holds the rewind key, go back one snapshot after the other. PPSSPP takes one every
// second. Loading one leaves nothing on the screen, so the game runs on from there until it shows its second new
// picture, which it has drawn completely after the jump. Until then the last one stays on the screen.
std::atomic<bool> g_rewindHeld;
std::atomic<bool> g_rewindAsked;  // Even a tap shorter than a frame goes back once.
constexpr int MAX_REWIND_FRAMES = 12;
constexpr double REWIND_STEP_MS = 160.0;
constexpr u64 MIN_REWIND_US = 500000;  // A first step shorter than this would hardly be noticed.

void RunHiddenFrames(Draw::DrawContext *draw) {
	const int flips = gpuStats.totals.numFlips;
	for (int i = 0; i < MAX_REWIND_FRAMES && gpuStats.totals.numFlips < flips + 2 && coreState == CORE_RUNNING_CPU; i++) {
		RunFrame(draw);
	}
	g_showFrom = g_stats[EMU_LOOPS] + 1;
	if (coreState == CORE_RUNNING_CPU) {
		RunFrame(draw);
	}
}

void Rewind(Draw::DrawContext *draw) {
	const u64 from = CoreTiming::GetGlobalTimeUs();
	u64 last = from;
	bool end = false;
	auto announce = [&] {
		MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'rewind', seconds: $0, end: !!$1 }); },
			from > last ? (double)(from - last) / 1000000.0 : 0.0, end);
	};
	g_stats[REWINDING] = 1;
	g_rewindAsked = false;
	bool more = true;
	while (more && !g_input[PAUSE] && coreState == CORE_RUNNING_CPU) {
		const double start = emscripten_get_now();
		if (!end && SaveState::CanRewind()) {
			g_showFrom = INT32_MAX;
			bool loaded = false;
			SaveState::Rewind([&loaded](SaveState::Status status, std::string_view, std::string_view) {
				loaded = status != SaveState::Status::FAILURE;
			});
			while (SaveState::IsBusy() && coreState != CORE_POWERDOWN) {
				ProcessSaveStates(false);
				sleep_ms(1, "rewind");
			}
			const u64 now = CoreTiming::GetGlobalTimeUs();
			// The oldest one again.
			end = !loaded || (last != from && now >= last);
			last = std::min(last, now);
			const int32_t spent = (int32_t)((emscripten_get_now() - start) * 1000.0);
			if (spent > g_stats[REWIND_US]) {
				g_stats[REWIND_US] = spent;
			}
			if (!end && from - now < MIN_REWIND_US) {
				continue;
			}
			RunHiddenFrames(draw);
		} else {
			end = true;
		}
		announce();
		do {
			sleep_ms(5, "rewind");
		} while (g_rewindHeld && emscripten_get_now() - start < REWIND_STEP_MS);
		more = g_rewindHeld;
	}
	g_showFrom = 0;
	g_stats[REWINDING] = 0;
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'rewind', seconds: null }); });
}

void EmuThread() {
	SetCurrentThreadName("EmuThread");
	Core_SetGraphicsContext(g_context);

	std::string error;
	bool booted = PSP_InitStart(Parameters());
	while (booted && PSP_InitUpdate(&error) == BootState::Booting) {
		sleep_ms(1, "boot");
	}
	if (!booted || !PSP_IsInited()) {
		Fail("Could not start the program: " + (error.empty() ? std::string("unknown reason") : error));
	} else {
		Lab::Booted();
		g_stats[STATE] = RUNNING;
		// What identifies the game's save states, and its name.
		MAIN_THREAD_ASYNC_EM_ASM({
			Module.onRipple({ type: 'started', prefix: UTF8ToString($0), title: UTF8ToString($1) });
			_free($0);
			_free($1);
		}, strdup(SaveState::GetGamePrefix(g_paramSFO).c_str()), strdup(g_paramSFO.GetValueString("TITLE").c_str()));
		coreState = CORE_RUNNING_CPU;
		Draw::DrawContext *draw = g_context->GetDrawContext();
		while (coreState == CORE_RUNNING_CPU) {
			if (g_input[PAUSE]) {
				if (ProcessSaveStates(false)) {
					RunFrame(draw, true);  // Takes the save state's picture.
				}
				sleep_ms(10, "pause");
				continue;
			}
			if ((g_rewindHeld || g_rewindAsked) && g_options.rewind) {
				Rewind(draw);
				continue;
			}
			ProcessSaveStates(true);
			if (coreState == CORE_RUNNING_CPU) {
				RunFrame(draw);
			}
		}
		if (coreState == CORE_RUNTIME_ERROR || coreState == CORE_STEPPING_CPU) {
			Fail("The PSP program crashed");
		} else if (g_stats[STATE] != FAILED) {
			g_stats[STATE] = STOPPED;
			Announce("exit");
		}
	}
	g_context->NotifyEmuThreadExit();
}

}  // namespace

// Runs ripple_render() once per event loop turn, so the browser can display each frame. Workers started
// by a worker have no requestAnimationFrame in Chrome, and timers are clamped to 4 ms.
EM_JS_DEPS(ripple_host, "$callUserCallback");
EM_JS(void, StartRenderLoop, (), {
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = () => callUserCallback(() => {
		if (_ripple_render()) port2.postMessage(0);
	});
	port2.postMessage(0);
});

void Fail(const std::string &message) {
	g_stats[STATE] = FAILED;
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'error', message: UTF8ToString($0) }); _free($0); }, strdup(message.c_str()));
}

extern "C" {

EMSCRIPTEN_KEEPALIVE int ripple_render() {
	static int canvasScale = g_canvasScale;
	static int rendered = 0;
	const double start = emscripten_get_now();
	bool more;
	do {
		if (canvasScale != g_canvasScale) {
			canvasScale = g_canvasScale;
			g_context->ResizeCanvas(canvasScale);
		}
		more = g_context->ThreadFrame();
		rendered++;
		// Unthrottled, there are more frames than anyone can see. Show some of them.
	} while (more && (rendered < g_showFrom || (g_options.unthrottled && emscripten_get_now() - start < 12.0)));
	g_stats[RENDER_US] += (int32_t)((emscripten_get_now() - start) * 1000.0);
	return more;
}

EMSCRIPTEN_KEEPALIVE std::atomic<int32_t> *ripple_stats() { return g_stats; }
EMSCRIPTEN_KEEPALIVE std::atomic<int32_t> *ripple_input() { return g_input; }

EMSCRIPTEN_KEEPALIVE void ripple_state(int load, int slot) { g_stateRequest = (load ? 2 : 1) | slot << 2; }

// 1 to 4. Takes effect with the next frame.
EMSCRIPTEN_KEEPALIVE void ripple_scale(int scale) { g_wantedScale = std::clamp(scale, 1, MAX_SCALE); }

// Before ripple_start: keep snapshots to go back to. Then: whether the rewind key is held.
EMSCRIPTEN_KEEPALIVE void ripple_allow_rewind() { g_options.rewind = true; }
EMSCRIPTEN_KEEPALIVE void ripple_rewind(int held) {
	g_rewindHeld = held != 0;
	if (held) {
		g_rewindAsked = true;
	}
}

EMSCRIPTEN_KEEPALIVE SoundRing *ripple_sound() { return &g_soundRing; }

static void *RenderThread(void *) {
	SetCurrentThreadName("RenderThread");
	g_context = new WebGraphicsContext();
	std::string error;
	if (!g_context->InitSurface(WINDOWSYSTEM_UNINITIALIZED, nullptr, nullptr, &error)) {
		Fail(error);
		return nullptr;
	}
	g_context->ThreadStart();
	std::thread(EmuThread).detach();
	// Keep this worker alive after returning to its event loop.
	emscripten_runtime_keepalive_push();
	StartRenderLoop();
	return nullptr;
}

static void Configure() {
	g_Config.Init();
	g_Config.RestoreDefaults(RestoreSettingsBits::SETTINGS | RestoreSettingsBits::CONTROLS | RestoreSettingsBits::RECENT, false);
	g_Config.bFirstRun = false;
	g_Config.bEnableSound = true;
	g_Config.iGPUBackend = (int)GPUBackend::OPENGL;
	g_Config.bSoftwareRendering = false;
	g_Config.iInternalResolution = g_stats[SCALE];
	g_Config.sReportHost.clear();
	g_Config.bAutoSaveSymbolMap = false;
	g_Config.bAutoUpgradeFirmware = false;
	g_Config.bEnableWlan = false;
	g_Config.iRewindSnapshotInterval = g_options.rewind ? 1 : 0;  // Seconds
	g_Config.bEnableStateUndo = false;  // Would write every state twice. The page asks before replacing one.
	g_Config.iLanguage = PSP_SYSTEMPARAM_LANGUAGE_ENGLISH;
	g_Config.sMACAddress = "02:00:00:00:00:01";  // Locally administered, belongs to nobody.
	g_Config.bMemStickInserted = true;
	g_Config.memStickDirectory = Path("/memstick");
	g_Config.nandRootDirectory = Path("/memstick/PSP/NAND");
	g_Config.internalDataDirectory.clear();
	File::CreateFullPath(g_Config.nandRootDirectory);
	CreateSysDirectories();
}

// Before ripple_start. See lab.h.
EMSCRIPTEN_KEEPALIVE void ripple_lab(const char *name, const char *value) { Lab::Set(name, value); }

// The canvas has 480x272 pixels, times 1 to 4 in each direction.
// cpu: 0 = IR interpreter, 1 = plain interpreter, 2 = JIT. Returns 0 or an errno value.
EMSCRIPTEN_KEEPALIVE int ripple_start(const char *file, int width, int height, int cpu, int unthrottled) {
	g_options.file = file;
	g_options.cpu = cpu == 2 ? CPUCore::JIT : cpu == 1 ? CPUCore::INTERPRETER : CPUCore::IR_INTERPRETER;
	g_options.unthrottled = unthrottled != 0;
	ripple_scale(width / 480);
	g_stats[SCALE] = g_canvasScale = g_wantedScale.load();
	TimeInit();
	PPSSPP_ID = 1;
	g_logManager.Init(&g_Config.bEnableLogging, true);
	g_logManager.EnableOutput(LogOutput::Printf);
	g_logManager.SetAllLogLevels(LogLevel::LWARNING);
	g_VFS.Register("", new DirectoryReader(Path("/assets")));
	Configure();
	g_Config.bEnableLogging = true;
	g_threadManager.Init(2, 1);
	UpdateUIState(UISTATE_INGAME);
	g_display.Recalculate(width, height, 1.0f, 1.0f, 1.0f);

	pthread_attr_t attributes;
	pthread_attr_init(&attributes);
	pthread_attr_setdetachstate(&attributes, PTHREAD_CREATE_DETACHED);
	emscripten_pthread_attr_settransferredcanvases(&attributes, "canvas");
	pthread_t thread;
	const int result = pthread_create(&thread, &attributes, RenderThread, nullptr);
	pthread_attr_destroy(&attributes);
	return result;
}

}  // extern "C"
