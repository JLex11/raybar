import GLib from 'gi://GLib';

export const requiresGda = true;

export function workerCommand(path: string): string[] | null {
	const script = GLib.build_filenamev([path, 'worker', 'worker.js']);
	return GLib.file_test(script, GLib.FileTest.IS_REGULAR) ? ['gjs', '-m', script] : null;
}
