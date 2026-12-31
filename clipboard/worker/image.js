// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';

const IMAGE_HEADER_MAX_BYTES = 65536;

function parseImageHeader(buf) {
	const len = buf.length;
	const view = new DataView(buf.buffer, buf.byteOffset, len);
	// PNG: 8-byte signature + IHDR chunk
	if (
		len >= 24 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a &&
		buf[12] === 0x49 &&
		buf[13] === 0x48 &&
		buf[14] === 0x44 &&
		buf[15] === 0x52
	) {
		const width = view.getUint32(16);
		const height = view.getUint32(20);
		if (width > 0 && height > 0) return { width, height, format: 'PNG' };
	}

	// GIF: GIF87a / GIF89a
	if (
		len >= 10 &&
		buf[0] === 0x47 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x38 &&
		(buf[4] === 0x37 || buf[4] === 0x39) &&
		buf[5] === 0x61
	) {
		const width = view.getUint16(6, true);
		const height = view.getUint16(8, true);
		if (width > 0 && height > 0) return { width, height, format: 'GIF' };
	}

	// WebP: RIFF....WEBP
	if (
		len >= 30 &&
		buf[0] === 0x52 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x46 &&
		buf[8] === 0x57 &&
		buf[9] === 0x45 &&
		buf[10] === 0x42 &&
		buf[11] === 0x50
	) {
		const chunkType = String.fromCharCode(...buf.subarray(12, 16));
		if (chunkType === 'VP8X' && len >= 30) {
			const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
			const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		} else if (chunkType === 'VP8L' && len >= 25 && buf[20] === 0x2f) {
			const b0 = buf[21];
			const b1 = buf[22];
			const b2 = buf[23];
			const b3 = buf[24];
			const width = 1 + (((b1 & 0x3f) << 8) | b0);
			const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		} else if (chunkType === 'VP8 ' && len >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
			const width = view.getUint16(26, true) & 0x3fff;
			const height = view.getUint16(28, true) & 0x3fff;
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		}
	}

	// JPEG: FF D8 followed by SOF marker (C0..CF excluding C4, C8, CC)
	if (len >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
		let offset = 2;
		while (offset + 3 < len) {
			if (buf[offset] !== 0xff) break;
			while (offset < len && buf[offset] === 0xff) offset++;
			if (offset >= len) break;

			const marker = buf[offset];
			offset++;
			if (marker === 0xd9 || marker === 0xda) break;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (offset + 2 > len) break;

			const segLen = view.getUint16(offset);
			if (segLen < 2) break;

			const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
			if (isSof && offset + 7 <= len) {
				const height = view.getUint16(offset + 3);
				const width = view.getUint16(offset + 5);
				if (width > 0 && height > 0) return { width, height, format: 'JPEG' };
				break;
			}

			offset += segLen;
		}
	}

	return { width: 0, height: 0, format: null };
}

export function getImageInfo(path) {
	const file = Gio.File.new_for_path(path);
	const missing = { exists: false, width: 0, height: 0, size: 0, format: null };
	let info;
	try {
		info = file.query_info('standard::size,standard::type', Gio.FileQueryInfoFlags.NONE, null);
	} catch {
		return missing;
	}
	if (info.get_file_type() !== Gio.FileType.REGULAR) return missing;
	const size = info.get_size();
	let stream;
	try {
		stream = file.read(null);
		const bytes = stream.read_bytes(Math.min(IMAGE_HEADER_MAX_BYTES, size), null);
		return { exists: true, size, ...parseImageHeader(bytes.toArray()) };
	} catch {
		return { ...missing, exists: true, size };
	} finally {
		stream?.close(null);
	}
}
