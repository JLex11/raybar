// SPDX-License-Identifier: GPL-3.0-or-later
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';

// Keep the original path out of the process arguments.
const path = new TextDecoder().decode(GLib.file_get_contents('/dev/stdin')[1]);
const size = Number(ARGV[0]);
if (!GLib.path_is_absolute(path) || !Number.isInteger(size) || size < 1 || size > 256)
	throw new Error('Invalid thumbnail parameters');

const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, size, size, true);
const [ok, bytes] = pixbuf.save_to_bufferv('png', ['compression'], ['1']);
if (!ok) throw new Error('Could not encode thumbnail');
print(GLib.base64_encode(bytes));
