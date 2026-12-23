// The questions and requests PPSSPP has for its frontend. The browser host needs few of them.
// GPL-2.0-or-later, like PPSSPP.

#include "ppsspp_config.h"

#include <algorithm>
#include <functional>
#include <string>
#include <vector>

#include "Common/CommonTypes.h"
#include "Common/System/NativeApp.h"
#include "Common/System/Request.h"
#include "Common/System/System.h"
#include "sound.h"

void NativeFrame(GraphicsContext *graphicsContext) {}
void NativeResized() {}
bool NativeSaveSecret(std::string_view nameOfSecret, std::string_view data) { return false; }
std::string NativeLoadSecret(std::string_view nameOfSecret) { return ""; }

std::string System_GetProperty(SystemProperty prop) {
	return prop == SYSPROP_NAME ? "RipplePPSSPP" : "";
}
std::vector<std::string> System_GetPropertyStringVec(SystemProperty prop) { return {}; }
int64_t System_GetPropertyInt(SystemProperty prop) { return prop == SYSPROP_SYSTEMVERSION ? 31 : -1; }
float System_GetPropertyFloat(SystemProperty prop) {
	return prop == SYSPROP_DISPLAY_REFRESH_RATE ? 60.0f : -1.0f;
}
// Everything optional is absent, including SYSPROP_CAN_JIT.
bool System_GetPropertyBool(SystemProperty prop) { return false; }

void System_Notify(SystemNotification notification) {}
void System_PostUIMessage(UIMessage message, std::string_view param) {}
void System_RunOnMainThread(std::function<void()>) {}
bool System_MakeRequest(SystemRequestType type, int requestId, const std::string &param1, const std::string &param2, int64_t param3, int64_t param4) {
	return false;
}
void System_LaunchUrl(LaunchUrlType urlType, std::string_view url) {}
void System_AskForPermission(SystemPermission permission) {}
PermissionStatus System_GetPermissionStatus(SystemPermission permission) { return PERMISSION_STATUS_GRANTED; }
std::vector<std::string> System_GetCameraDeviceList() { return {}; }

SoundRing g_soundRing;
std::atomic<int32_t> g_soundDropped;
std::vector<int16_t> *g_soundRecording;

void System_AudioGetDebugStats(char *buf, size_t bufSize) {
	if (bufSize) {
		buf[0] = '\0';
	}
}
void System_AudioClear() {}
void System_AudioPushSamples(const s32 *audio, int numSamples, float volume) {
	SoundRing &ring = g_soundRing;
	const uint32_t written = ring.written.load(std::memory_order_relaxed);
	const bool fits = SoundRing::CAPACITY - (written - ring.read.load(std::memory_order_acquire)) >= (uint32_t)numSamples;
	const int64_t factor = (int64_t)(volume * 4096.0f);
	for (int i = 0; i < numSamples * 2; i++) {
		const int16_t sample = (int16_t)std::clamp<int64_t>((audio[i] * factor) >> 12, -32768, 32767);
		if (fits) {
			ring.samples[(written * 2 + i) & (SoundRing::CAPACITY * 2 - 1)] = sample;
		}
		if (g_soundRecording) {
			g_soundRecording->push_back(sample);
		}
	}
	if (fits) {
		ring.written.store(written + numSamples, std::memory_order_release);
	} else {
		g_soundDropped += numSamples;
	}
}
