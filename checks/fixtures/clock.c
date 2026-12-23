// Fixes the date for native PPSSPP, which sets the PSP's clock from gettimeofday when it starts. Preloaded
// by checks/pictures.mjs on macOS, so that the reference build stays unmodified PPSSPP. GPL-2.0-or-later.
#include <crt_externs.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <sys/time.h>

static int fixed_gettimeofday(struct timeval *time, void *zone) {
	const int result = gettimeofday(time, zone);
	const char *seconds = getenv("RIPPLE_CLOCK");
	Dl_info caller;
	// Only for PPSSPP itself. System libraries need the real time.
	if (seconds && dladdr(__builtin_return_address(0), &caller) && caller.dli_fbase == (void *)_NSGetMachExecuteHeader()) {
		time->tv_sec = atol(seconds);
		time->tv_usec = 0;
	}
	return result;
}

__attribute__((used, section("__DATA,__interpose"))) static const struct {
	const void *replacement;
	const void *original;
} interpose = { (const void *)fixed_gettimeofday, (const void *)gettimeofday };
