// RipplePPSSPP's browser host: the part of a PPSSPP frontend that a web page cannot provide itself.
// Copyright (c) 2026 RipplePPSSPP contributors. GPL-2.0-or-later, like PPSSPP.
//
// Threads, all of them Web Workers:
//   module worker  loads this program (web/core.js), serves files and starts threads. Never blocks.
//   render thread  owns the canvas and the WebGL 2 context, and executes PPSSPP's GL queue.
//   emu thread     runs the PSP. It may block and sleep freely.

#include "ppsspp_config.h"

#include <atomic>
#include <cstdio>
#include <cstdlib>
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
#include "Common/StringUtils.h"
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
#include "Core/HLE/sceCtrl.h"
#include "Core/HLE/sceRtc.h"
#include "Core/HLE/sceUtility.h"
#include "Core/HW/Display.h"
#include "Core/ELF/ParamSFO.h"
#include "Core/Instance.h"
#include "Core/SaveState.h"
#include "Core/Screenshot.h"
#include "Core/System.h"
#include "GPU/GPUCommon.h"
#include "GPU/GPUState.h"
#include "GPU/Common/GPUDebugInterface.h"
#include "headless/Compare.h"
#include "sound.h"

namespace {

// Shared with the page, which reads them by position in web/player.js.
enum Stat { FRAMES, EMULATED_MS, VBLANKS, EMU_LOOPS, RENDER_US, STATE, SOUND_DROPPED, SOUND_UNDERRUNS, SOUND_PEAK, SLOWEST_US, DISC_KB, STAT_COUNT = 16 };
enum Input { BUTTONS, ANALOG_X, ANALOG_Y, PAUSE, INPUT_COUNT };
enum State { BOOTING, RUNNING, STOPPED, FAILED };

std::atomic<int32_t> g_stats[STAT_COUNT];
std::atomic<int32_t> g_input[INPUT_COUNT];
static_assert(sizeof(std::atomic<int32_t>) == 4);

struct Options {
	std::string file;
	CPUCore cpu;
	bool unthrottled;
	int width;
	int height;
	// For checks. Times are emulated seconds since boot.
	std::vector<double> captures;  // When to send the page a picture, the last one with all sound so far.
	struct Press {
		double start;
		double duration;
		u32 buttons;
	};
	std::vector<Press> presses;  // Replaces the page's input, if not empty.
	int clock;  // The PSP's date at power-on in Unix time, or 0 for the real one.
} g_options;

// Both reach the page through the module worker, from any thread.
void Fail(const std::string &message) {
	g_stats[STATE] = FAILED;
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'error', message: UTF8ToString($0) }); _free($0); }, strdup(message.c_str()));
}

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
	SaveState::Process(running);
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
		renderManager_->Resize(g_options.width, g_options.height);
		// The browser shows the canvas when the render thread returns to its event loop.
		renderManager_->SetSwapFunction([] { g_stats[FRAMES]++; });
		return true;
	}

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
	p.headLess = false;
	p.loadGameConfigs = false;
	p.updateRecent = false;
	p.fastForward = g_options.unthrottled;
	p.renderScaleFactor = 1;
	p.renderWidth = 480;
	p.renderHeight = 272;
	p.pixelWidth = g_options.width;
	p.pixelHeight = g_options.height;
	return p;
}

void ReadInput() {
	const u32 held = g_input[BUTTONS];
	__CtrlUpdateButtons(held, ~held);
	__CtrlSetAnalogXY(CTRL_STICK_LEFT, g_input[ANALOG_X] / 32767.0f, g_input[ANALOG_Y] / 32767.0f);
}

// Counts emulated time as headless/Headless.cpp does, so that captures and presses given to both
// happen at the same moment.
double Elapsed() {
	static double elapsed = 0.0;
	static double last = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	const double now = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	if (now > last && now - last < 1.0) {
		elapsed += now - last;
	}
	last = now;
	return elapsed;
}

// PPSSPP's stencil buffer of the current render target, one byte per pixel, one step after the last
// picture, which is where --stencil-save in headless/Headless.cpp stops.
void SendStencil() {
	GPUDebugBuffer stencil;
	const bool ok = gpu->GetCurrentStencilbuffer(stencil) && stencil.GetFormat() == GPU_DBG_FORMAT_8BIT;
	MAIN_THREAD_EM_ASM({
		Module.onRipple({ type: 'stencil', width: $1, height: $2, flipped: $3, bytes: $0 ? HEAPU8.slice($0, $0 + $1 * $2) : null });
	}, ok ? stencil.GetData() : nullptr, stencil.GetStride(), stencil.GetHeight(), stencil.GetFlipped());
}

// Sends the PSP's display to the page, 480x272 pixels, and at the end the sound.
void CaptureWhenDue(double elapsed) {
	static size_t next = 0;
	static bool stencilNext = false;
	if (stencilNext) {
		stencilNext = false;
		SendStencil();
	}
	if (next >= g_options.captures.size() || elapsed < g_options.captures[next]) {
		return;
	}
	const bool last = ++next == g_options.captures.size();
	stencilNext = last;
	GPUDebugBuffer buffer;
	if (!gpu->GetCurrentFramebuffer(buffer, GPU_DBG_FRAMEBUF_DISPLAY, 1)) {
		Fail("The picture could not be read back");
		return;
	}
	// 512 pixels per row, of which the PSP shows 480.
	const std::vector<u32> pixels = TranslateDebugBufferToCompare(&buffer, 512, 272);
	std::vector<int16_t> *sound = last ? g_soundRecording : nullptr;
	MAIN_THREAD_EM_ASM({
		Module.onRipple({
			type: 'capture', at: $2, stride: 512, bgra: HEAPU8.slice($0, $0 + $1), sound: $3 ? HEAP16.slice($3 >> 1, ($3 >> 1) + $4) : null,
		});
	}, pixels.data(), (int)(pixels.size() * 4), g_options.captures[next - 1], sound ? sound->data() : nullptr, sound ? (int)sound->size() : 0);
	if (last) {
		delete g_soundRecording;
		g_soundRecording = nullptr;
	}
}

// Overlapping presses don't release each other's buttons.
void PressScripted(double elapsed) {
	u32 held = 0;
	for (const Options::Press &press : g_options.presses) {
		if (elapsed >= press.start && elapsed < press.start + press.duration) {
			held |= press.buttons;
		}
	}
	__CtrlUpdateButtons(held, ~held);
}

// What NativeFrame and EmuScreen do for one displayed frame, without the UI. A paused frame only shows
// the last picture again.
void RunFrame(Draw::DrawContext *draw, bool paused = false) {
	using namespace Draw;
	const DisplayLayoutConfig &layout = g_Config.GetDisplayLayoutConfig(DeviceOrientation::Landscape);
	const double start = emscripten_get_now();

	g_frameTiming.ComputePresentMode(draw, PSP_CoreParameter().fastForward);
	draw->BeginFrame(DebugFlags::NONE);
	gpu->BeginHostFrame(layout);
	const double elapsed = Elapsed();
	if (paused) {
		// Emulated time stands still.
	} else if (g_options.presses.empty()) {
		ReadInput();
		CaptureWhenDue(elapsed);
		PSP_RunLoopWhileState();
	} else {
		PressScripted(elapsed);
		CaptureWhenDue(elapsed);
		// Finer steps, so short presses land. The same as in headless.
		PSP_RunLoopFor((int)usToCycles(1000000 / 60));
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
	// The longest frame since the page last set this to zero. The usual waiting comes after this point.
	const int32_t spent = (int32_t)((emscripten_get_now() - start) * 1000.0);
	if (spent > g_stats[SLOWEST_US]) {
		g_stats[SLOWEST_US] = spent;
	}
	g_frameTiming.PostSubmit();

	g_stats[EMU_LOOPS]++;
	g_stats[EMULATED_MS] = (int32_t)(CoreTiming::GetGlobalTimeUs() / 1000);
	g_stats[VBLANKS] = __DisplayGetNumVblanks();
	g_stats[SOUND_DROPPED] = g_soundDropped.load();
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
		if (g_options.clock) {
			RtcSetBaseTime(g_options.clock);
		}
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

extern "C" {

EMSCRIPTEN_KEEPALIVE int ripple_render() {
	const double start = emscripten_get_now();
	bool more;
	do {
		more = g_context->ThreadFrame();
		// Unthrottled, there are more frames than anyone can see. Show some of them.
	} while (more && g_options.unthrottled && emscripten_get_now() - start < 12.0);
	g_stats[RENDER_US] += (int32_t)((emscripten_get_now() - start) * 1000.0);
	return more;
}

EMSCRIPTEN_KEEPALIVE std::atomic<int32_t> *ripple_stats() { return g_stats; }
EMSCRIPTEN_KEEPALIVE std::atomic<int32_t> *ripple_input() { return g_input; }

EMSCRIPTEN_KEEPALIVE void ripple_state(int load, int slot) { g_stateRequest = (load ? 2 : 1) | slot << 2; }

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
	g_Config.iInternalResolution = 1;
	g_Config.sReportHost.clear();
	g_Config.bAutoSaveSymbolMap = false;
	g_Config.bAutoUpgradeFirmware = false;
	g_Config.bEnableWlan = false;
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

// For checks, before ripple_start. captures: "SECONDS,...". presses: "SECONDS:BUTTONS:DURATION,...",
// as for headless --press, with a sceCtrl mask and 0.15 s if no duration is given.
EMSCRIPTEN_KEEPALIVE void ripple_script(const char *captures, const char *presses, int clock) {
	g_options.clock = clock;
	std::vector<std::string> items;
	SplitString(captures, ',', items);
	for (const std::string &item : items) {
		if (!item.empty()) {
			g_options.captures.push_back(atof(item.c_str()));
		}
	}
	items.clear();
	SplitString(presses, ',', items);
	for (const std::string &item : items) {
		std::vector<std::string> parts;
		SplitString(item, ':', parts);
		if (parts.size() >= 2) {
			g_options.presses.push_back({ atof(parts[0].c_str()), parts.size() > 2 ? atof(parts[2].c_str()) : 0.15,
				(u32)strtoul(parts[1].c_str(), nullptr, 0) });
		}
	}
	if (!g_options.captures.empty()) {
		g_soundRecording = new std::vector<int16_t>();
	}
}

// cpu: 0 = IR interpreter, 1 = plain interpreter. Returns 0 or an errno value.
EMSCRIPTEN_KEEPALIVE int ripple_start(const char *file, int width, int height, int cpu, int unthrottled) {
	g_options.file = file;
	g_options.cpu = cpu ? CPUCore::INTERPRETER : CPUCore::IR_INTERPRETER;
	g_options.unthrottled = unthrottled != 0;
	g_options.width = width;
	g_options.height = height;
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
