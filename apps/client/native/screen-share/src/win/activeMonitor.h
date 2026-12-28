#pragma once

/*
 * Which monitor a display output (\\.\DISPLAYn) shows. Shared, in C, by the Main process addon (screen-audio),
 * the capture and thumbnail helpers and the OBS capture module, so every reader agrees on one identity.
 *
 * An output can list more than one monitor device: a monitor that is connected but disabled in the Windows
 * display settings is listed too, possibly first and under every output. Reading index 0 then gave every active
 * screen the disabled monitor's interface, so all of them looked ambiguous and none could be shared. The output's
 * monitor is the first active one; a driver that flags none keeps the first listed, as before.
 */

#include <windows.h>

typedef BOOL(WINAPI *monky_enum_display_devices_fn)(LPCWSTR, DWORD, PDISPLAY_DEVICEW, DWORD);

static inline BOOL monky_active_monitor_device(monky_enum_display_devices_fn enumerate, LPCWSTR output,
					       PDISPLAY_DEVICEW device)
{
	DISPLAY_DEVICEW first, candidate;
	BOOL found = FALSE;
	DWORD index;
	ZeroMemory(&first, sizeof(first));
	for (index = 0; index < 64; ++index) {
		ZeroMemory(&candidate, sizeof(candidate));
		candidate.cb = sizeof(candidate);
		if (!enumerate(output, index, &candidate, EDD_GET_DEVICE_INTERFACE_NAME))
			break;
		if (candidate.StateFlags & DISPLAY_DEVICE_ACTIVE) {
			*device = candidate;
			return TRUE;
		}
		if (!found) {
			first = candidate;
			found = TRUE;
		}
	}
	if (found)
		*device = first;
	return found;
}
