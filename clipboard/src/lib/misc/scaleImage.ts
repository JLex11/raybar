import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_async');

// A full screenshot can leave a large allocation in Shell or stall the search worker.
// Return only the scaled PNG and let the decoder exit with its scratch buffers.
export async function scaleImage(uri: string, width: number, height: number, token: Gio.Cancellable): Promise<GLib.Bytes> {
	const script = Gio.File.new_for_uri(import.meta.url).get_parent()!.resolve_relative_path('../../scripts/scaleImage.js');
	const process = Gio.Subprocess.new(['gjs', '-m', script.get_path()!, String(width), String(height)],
		Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
	const signal = token.connect(() => process.force_exit());
	try {
		const [png] = await process.communicate_async(new TextEncoder().encode(uri), token);
		if (!process.get_successful() || !png?.get_size()) throw new Error('Image decoding failed');
		return png;
	} finally {
		if (signal) token.disconnect(signal);
	}
}
