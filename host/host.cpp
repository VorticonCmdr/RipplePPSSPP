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
#include "Core/HLE/sceCtrl.h"
#include "Core/HLE/sceUtility.h"
#include "Core/HW/Display.h"
#include "Core/Instance.h"
#include "Core/System.h"
#include "GPU/GPUCommon.h"
#include "GPU/GPUState.h"
#include "GPU/Common/GPUDebugInterface.h"
#include "headless/Compare.h"

namespace {

// Shared with the page, which reads them by position in web/player.js.
enum Stat { FRAMES, EMULATED_MS, VBLANKS, EMU_LOOPS, RENDER_US, STATE, STAT_COUNT = 16 };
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
	int captureMs;  // Emulated time at which to send one frame to the page for checks, or 0.
} g_options;

// Both reach the page through the module worker, from any thread.
void Fail(const std::string &message) {
	g_stats[STATE] = FAILED;
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: 'error', message: UTF8ToString($0) }); _free($0); }, strdup(message.c_str()));
}

void Announce(const char *type) {
	MAIN_THREAD_ASYNC_EM_ASM({ Module.onRipple({ type: UTF8ToString($0) }); }, type);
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
	p.enableSound = false;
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

// Sends the PSP's display to the page, 480x272 RGBA. Counts emulated time and picks the frame exactly
// as --screenshot-at does in headless/Headless.cpp, so that both capture the same moment.
void CaptureWhenDue() {
	static double elapsed = 0.0;
	static double last = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	const double now = CoreTiming::GetGlobalTimeUs() / 1000000.0;
	if (now > last && now - last < 1.0) {
		elapsed += now - last;
	}
	last = now;
	if (!g_options.captureMs || elapsed < g_options.captureMs / 1000.0) {
		return;
	}
	g_options.captureMs = 0;
	GPUDebugBuffer buffer;
	if (!gpu->GetCurrentFramebuffer(buffer, GPU_DBG_FRAMEBUF_DISPLAY, 1)) {
		Fail("The picture could not be read back");
		return;
	}
	// 512 pixels per row, of which the PSP shows 480.
	std::vector<u32> *pixels = new std::vector<u32>(TranslateDebugBufferToCompare(&buffer, 512, 272));
	MAIN_THREAD_ASYNC_EM_ASM({
		Module.onRipple({ type: 'capture', stride: 512, bgra: HEAPU8.slice($0, $0 + $1) });
		_ripple_release($2);
	}, pixels->data(), (int)(pixels->size() * 4), pixels);
}

// What NativeFrame and EmuScreen do for one displayed frame, without the UI.
void RunFrame(Draw::DrawContext *draw) {
	using namespace Draw;
	const DisplayLayoutConfig &layout = g_Config.GetDisplayLayoutConfig(DeviceOrientation::Landscape);

	g_frameTiming.ComputePresentMode(draw, PSP_CoreParameter().fastForward);
	draw->BeginFrame(DebugFlags::NONE);
	gpu->BeginHostFrame(layout);
	CaptureWhenDue();
	PSP_RunLoopWhileState();
	if (coreState == CORE_NEXTFRAME) {
		coreState = CORE_RUNNING_CPU;
	}
	gpu->PrepareCopyDisplayToOutput(layout);
	gpu->EndHostFrame();
	draw->BindFramebufferAsRenderTarget(draw->GetPrimarySwapchain(),
		{ RPAction::CLEAR, RPAction::CLEAR, RPAction::CLEAR, 0xFF000000 }, "BackBuffer");
	gpu->CopyDisplayToOutput(layout);
	draw->EndFrame();
	draw->Present(g_frameTiming.PresentMode());
	g_frameTiming.PostSubmit();

	g_stats[EMU_LOOPS]++;
	g_stats[EMULATED_MS] = (int32_t)(CoreTiming::GetGlobalTimeUs() / 1000);
	g_stats[VBLANKS] = __DisplayGetNumVblanks();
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
		g_stats[STATE] = RUNNING;
		Announce("started");
		coreState = CORE_RUNNING_CPU;
		Draw::DrawContext *draw = g_context->GetDrawContext();
		while (coreState == CORE_RUNNING_CPU) {
			if (g_input[PAUSE]) {
				sleep_ms(10, "pause");
				continue;
			}
			ReadInput();
			RunFrame(draw);
		}
		if (coreState == CORE_RUNTIME_ERROR || coreState == CORE_STEPPING_CPU) {
			Fail("The PSP program crashed");
		} else {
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

EMSCRIPTEN_KEEPALIVE void ripple_release(std::vector<u32> *pixels) { delete pixels; }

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
	g_Config.bEnableSound = false;  // P2
	g_Config.iGPUBackend = (int)GPUBackend::OPENGL;
	g_Config.bSoftwareRendering = false;
	g_Config.iInternalResolution = 1;
	g_Config.sReportHost.clear();
	g_Config.bAutoSaveSymbolMap = false;
	g_Config.bAutoUpgradeFirmware = false;
	g_Config.bEnableWlan = false;
	g_Config.iLanguage = PSP_SYSTEMPARAM_LANGUAGE_ENGLISH;
	g_Config.sMACAddress = "02:00:00:00:00:01";  // Locally administered, belongs to nobody.
	g_Config.bMemStickInserted = true;
	g_Config.memStickDirectory = Path("/memstick");
	g_Config.nandRootDirectory = Path("/memstick/PSP/NAND");
	g_Config.internalDataDirectory.clear();
	File::CreateFullPath(g_Config.nandRootDirectory);
	CreateSysDirectories();
}

// cpu: 0 = IR interpreter, 1 = plain interpreter. Returns 0 or an errno value.
EMSCRIPTEN_KEEPALIVE int ripple_start(const char *file, int width, int height, int cpu, int unthrottled, int captureMs) {
	g_options = { file, cpu ? CPUCore::INTERPRETER : CPUCore::IR_INTERPRETER, unthrottled != 0, width, height, captureMs };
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
