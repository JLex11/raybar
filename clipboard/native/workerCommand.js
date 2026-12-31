// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';

export const requiresGda = false;

export function workerCommand(path) {
	const native = GLib.build_filenamev([path, 'worker', 'spotlight-worker']);
	return GLib.file_test(native, GLib.FileTest.IS_EXECUTABLE) ? [native] : null;
}
