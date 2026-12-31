// SPDX-License-Identifier: GPL-3.0-or-later
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Keep the original path out of the process arguments.
const uri = new TextDecoder().decode(GLib.file_get_contents('/dev/stdin')[1]);
const width = Number(ARGV[0]);
const height = Number(ARGV[1]);
if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 512))
	throw new Error('Invalid preview dimensions');

const Unix = GLib.check_version(2, 80, 0) === null ? (await import('gi://GioUnix')).default :
	Gio as unknown as typeof import('gi://GioUnix').default;
const input = Gio.File.new_for_uri(uri).read(null);
try {
	const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_at_scale(input, width, height, true, null);
	const output = new Unix.OutputStream({ fd: 1 });
	pixbuf.save_to_streamv(output, 'png', ['compression'], ['1'], null);
} finally {
	input.close(null);
}
