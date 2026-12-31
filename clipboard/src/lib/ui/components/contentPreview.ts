import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { ActiveState, PREVIEW_MAX_WIDTH, getImagePreviewPath } from '../../common/constants.js';
import { enumParamSpec, flagsParamSpec, registerClass } from '../../common/gjs.js';
import { Icon, loadIcon } from '../../common/icons.js';
import { BackgroundSize, FilePreviewType } from '../../common/settings.js';
import { CodeLabel, CodeLabelConstructorProps } from './codeLabel.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'read_async');
Gio._promisify(Gio.File.prototype, 'replace_async');
Gio._promisify(Gio.OutputStream.prototype, 'close_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');

export const FileType = {
	Unknown: 'Unknown',
	Directory: 'Directory',
	Text: 'Text',
	Image: 'Image',
	Audio: 'Audio',
	Video: 'Video',
} as const;

export type FileType = (typeof FileType)[keyof typeof FileType];

@registerClass()
export class ContentPreview extends St.BoxLayout {
	constructor() {
		super({
			style_class: 'content-preview',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			y_expand: true,
		});
	}
}

/**
 * Images up to this size are passed to St as a background-image directly. Anything larger gets a cached
 * downscaled copy, since St crashes gnome-shell when the texture cache fails to load an image (e.g. one that
 * exceeds GL_MAX_TEXTURE_SIZE, usually 16384px), and since the rounded image box is redrawn with cairo at the
 * source resolution on every style change (~30ms for a 2516px wide screenshot vs ~2ms downscaled).
 */
const PREVIEW_MAX_HEIGHT = 360;
const IMAGE_CACHE_MAX_ENTRIES = 512;
const SCROLL_FLUSH_BATCH_SIZE = 4;

export interface ImageMetadataInfo {
	exists: boolean;
	width: number;
	height: number;
	size: number;
	format: string | null;
}

const imageInfoCache = new Map<string, ImageMetadataInfo>();
const previewUriCache = new Map<string, string>();
const inFlightPreviews = new Map<string, { promise: Promise<void>; cancellable: Gio.Cancellable; users: number }>();

let scrollActive = false;
const pendingScrollCallbacks: { fn: () => void; cancellable: Gio.Cancellable }[] = [];
let flushIdleId = 0;

function flushPendingScrollCallbacks(): void {
	if (flushIdleId !== 0 || pendingScrollCallbacks.length === 0) return;

	flushIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
		if (scrollActive) {
			flushIdleId = 0;
			return GLib.SOURCE_REMOVE;
		}

		let executed = 0;
		while (pendingScrollCallbacks.length > 0 && executed < SCROLL_FLUSH_BATCH_SIZE) {
			const item = pendingScrollCallbacks.shift()!;
			if (item.cancellable.is_cancelled()) continue;
			item.fn();
			executed++;
		}

		if (pendingScrollCallbacks.length === 0) {
			flushIdleId = 0;
			return GLib.SOURCE_REMOVE;
		}

		return GLib.SOURCE_CONTINUE;
	});
}

/**
 * Coordinates deferred image styling/decoding while the clipboard list is actively scrolling.
 */
export function setScrollActive(active: boolean): void {
	if (scrollActive === active) return;
	scrollActive = active;

	if (active) {
		if (flushIdleId !== 0) {
			GLib.source_remove(flushIdleId);
			flushIdleId = 0;
		}
		return;
	}

	flushPendingScrollCallbacks();
}

/**
 * Runs a callback immediately when scroll is idle, or defers it in small batches until scroll settles.
 */
export function runWhenScrollSettled(fn: () => void, cancellable: Gio.Cancellable): void {
	if (cancellable.is_cancelled()) return;

	if (!scrollActive) {
		fn();
		return;
	}

	pendingScrollCallbacks.push({ fn, cancellable });
}

function setBoundedCache<V>(map: Map<string, V>, key: string, value: V): void {
	if (map.has(key)) {
		map.delete(key);
	} else if (map.size >= IMAGE_CACHE_MAX_ENTRIES) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

/**
 * Gets image dimensions, file size, and format, preferring the clipboard worker header parser off the main thread.
 */
export async function getImageInfoAsync(
	ext: ClipboardService,
	image: Gio.File,
	cancellable?: Gio.Cancellable,
): Promise<ImageMetadataInfo> {
	const uri = image.get_uri();
	const cached = imageInfoCache.get(uri);
	if (cached) return cached;

	const path = image.get_path();
	if (path !== null && ext.workerClient?.isAvailable) {
		try {
			const info = await ext.workerClient.getImageInfo(path);
			if (!info.exists) return info;
			if (info.width > 0 && info.height > 0) {
				setBoundedCache(imageInfoCache, uri, info);
				return info;
			}
		} catch {
			// Fall back to asynchronous local metadata loading.
		}
	}

	let size = 0;
	try {
		const stat = await image.query_info_async(Gio.FILE_ATTRIBUTE_STANDARD_SIZE, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable ?? null);
		size = stat.get_size();
	} catch {
		return { exists: false, width: 0, height: 0, size: 0, format: null };
	}

	try {
		if (path === null) throw new Error('Image has no local path');
		const [format, width, height] = await new Promise<[GdkPixbuf.PixbufFormat | null, number, number]>((resolve, reject) => {
			GdkPixbuf.Pixbuf.get_file_info_async(path, cancellable ?? null, (_source, result) => {
				try { resolve(GdkPixbuf.Pixbuf.get_file_info_finish(result)); } catch (error) { reject(error); }
			});
		});
		if (!format) throw new Error('Unknown image format');
		const info: ImageMetadataInfo = { exists: true, width, height, size, format: null };
		setBoundedCache(imageInfoCache, uri, info);
		return info;
	} catch {
		return { exists: true, width: 0, height: 0, size, format: null };
	}
}

/**
 * Gets the file to use as a preview background-image
 * @param ext The extension
 * @param image The original image
 * @param width The width of the original image
 * @param height The height of the original image
 * @returns The original image if it is small enough, otherwise the cached downscaled copy, and whether it exists
 */
function getPreviewFile(ext: Extension, image: Gio.File, width: number, height: number): [Gio.File, boolean] {
	if (width <= PREVIEW_MAX_WIDTH && height <= PREVIEW_MAX_HEIGHT) return [image, true];

	const preview = getImagePreviewPath(ext, image);
	return [preview, preview.query_exists(null)];
}

/**
 * Gets the file to use for displaying an image up to the given max dimensions.
 */
export function getPreviewFileForDisplay(
	ext: Extension,
	image: Gio.File,
	width: number,
	height: number,
	maxWidth: number = PREVIEW_MAX_WIDTH,
	maxHeight: number = PREVIEW_MAX_HEIGHT,
): [Gio.File, boolean] {
	if (width <= maxWidth && height <= maxHeight) return [image, true];

	const preview = getImagePreviewPath(ext, image);
	return [preview, preview.query_exists(null)];
}

/**
 * Ensures a downscaled preview file exists, deduplicating concurrent requests for the same preview URI.
 */
export async function ensurePreviewFile(image: Gio.File, preview: Gio.File, cancellable: Gio.Cancellable): Promise<void> {
	if (cancellable.is_cancelled()) return;
	const key = preview.get_uri();
	let operation = inFlightPreviews.get(key);
	if (operation?.cancellable.is_cancelled()) {
		try { await operation.promise; } catch { /* The previous operation was cancelled. */ }
		return ensurePreviewFile(image, preview, cancellable);
	}
	if (!operation) {
		const shared = new Gio.Cancellable();
		const entry = { promise: Promise.resolve(), cancellable: shared, users: 0 };
		entry.promise = createPreviewFile(image, preview, shared).finally(() => {
			if (inFlightPreviews.get(key) === entry) inFlightPreviews.delete(key);
		});
		operation = entry;
		inFlightPreviews.set(key, entry);
	}
	operation.users++;
	const current = operation;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		if (--current.users === 0) {
			current.cancellable.cancel();
		}
	};
	let signal = 0;
	const cancelled = new Promise<void>((resolve) => {
		signal = cancellable.connect(() => { release(); resolve(); });
	});
	try {
		await Promise.race([current.promise, cancelled]);
	} finally {
		if (signal) cancellable.disconnect(signal);
		release();
	}
}

/**
 * Resolves a cached/downscaled preview URI for card display, returning null if missing or cancelled.
 */
export async function resolvePreviewUriAsync(
	ext: ClipboardService,
	image: Gio.File,
	cancellable: Gio.Cancellable,
): Promise<string | null> {
	const uri = image.get_uri();
	const cachedPreviewUri = previewUriCache.get(uri);
	if (cachedPreviewUri) return cachedPreviewUri;

	const info = await getImageInfoAsync(ext, image, cancellable);
	if (cancellable.is_cancelled()) return null;

	if (!info.exists || info.width <= 0 || info.height <= 0) {
		return null;
	}

	const [previewFile, exists] = getPreviewFile(ext, image, info.width, info.height);
	const previewUri = previewFile.get_uri();

	if (!exists) {
		await ensurePreviewFile(image, previewFile, cancellable);
		if (cancellable.is_cancelled()) return null;
	}

	setBoundedCache(previewUriCache, uri, previewUri);
	return previewUri;
}

/**
 * Creates a downscaled copy of an image. Decoding and encoding run in worker threads, since a large
 * screenshot would block the shell for several hundred milliseconds.
 * @param image The original image
 * @param preview The file to save the downscaled copy to
 * @param cancellable The cancellable
 */
async function createPreviewFile(image: Gio.File, preview: Gio.File, cancellable: Gio.Cancellable): Promise<void> {
	const previewDir = preview.get_parent()!;
	if (!previewDir.query_exists(null)) previewDir.make_directory_with_parents(null);

	// Scale to the maximum width, keeping the aspect ratio unless the image is extremely tall
	const input = await image.read_async(GLib.PRIORITY_DEFAULT, cancellable);
	const pixbuf = await new Promise<GdkPixbuf.Pixbuf>((resolve, reject: (reason: Error) => void) => {
		GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
			input,
			PREVIEW_MAX_WIDTH,
			PREVIEW_MAX_HEIGHT,
			true,
			cancellable,
			(_source, result) => {
				try {
					resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
				} catch (error) {
					reject(error as Error);
				}
			},
		);
	}).finally(() => input.close(null));

	// replace() writes to a temporary file that is renamed on close, so a partial preview is never used
	const output = await preview.replace_async(
		null,
		false,
		Gio.FileCreateFlags.REPLACE_DESTINATION,
		GLib.PRIORITY_DEFAULT,
		cancellable,
	);
	await new Promise<void>((resolve, reject: (reason: Error) => void) => {
		pixbuf.save_to_streamv_async(output, 'png', ['compression'], ['1'], cancellable, (_source, result) => {
			try {
				GdkPixbuf.Pixbuf.save_to_stream_finish(result);
				resolve();
			} catch (error) {
				reject(error as Error);
			}
		});
	});
	await output.close_async(GLib.PRIORITY_DEFAULT, null);
}

@registerClass({
	Properties: {
		'background-size': enumParamSpec(
			'background-size',
			GObject.ParamFlags.READWRITE,
			BackgroundSize,
			BackgroundSize.Cover,
		),
		'active': flagsParamSpec('active', GObject.ParamFlags.WRITABLE, ActiveState, ActiveState.None),
	},
})
export class ImagePreview extends ContentPreview {
	private _backgroundSize: BackgroundSize = BackgroundSize.Cover;
	private _ratio: number | null = null;
	private _hoverOverlay: St.Widget | null = null;
	private _imageContainer: St.Widget | null = null;
	private readonly _cancellable: Gio.Cancellable = new Gio.Cancellable();

	constructor(ext: ClipboardService, image: Gio.File) {
		super();

		this.add_style_class_name('image-preview');
		this.connect('destroy', () => this._cancellable.cancel());

		const uri = image.get_uri();
		const cachedInfo = imageInfoCache.get(uri);
		const cachedPreviewUri = previewUriCache.get(uri);

		const container = new St.Widget({
			layout_manager: new Clutter.BinLayout(),
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
		});
		this._imageContainer = container;
		this.add_child(container);

		const imageBox = new St.Widget({
			style_class: 'image-box',
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
		});
		container.add_child(imageBox);

		this._hoverOverlay = new St.Widget({
			style_class: 'image-hover-overlay',
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
			opacity: 0,
		});
		container.add_child(this._hoverOverlay);

		if (cachedInfo && cachedInfo.width > 0 && cachedInfo.height > 0 && cachedPreviewUri) {
			this._ratio = cachedInfo.height / cachedInfo.width;
			runWhenScrollSettled(() => {
				imageBox.style = `background-image: url("${cachedPreviewUri}");`;
			}, this._cancellable);
			return;
		}

		// Rapid keyboard navigation can replace the selection before it is ever painted.
		runWhenScrollSettled(() => {
			this.loadImage(ext, image, imageBox).catch((error: unknown) => {
				if (!this._cancellable.is_cancelled()) ext.logger.error(error);
			});
		}, this._cancellable);
	}

	private showMissingImage(ext: ClipboardService): void {
		this._ratio = null;
		this._hoverOverlay = null;
		if (this._imageContainer) {
			this.remove_child(this._imageContainer);
			this._imageContainer.destroy();
			this._imageContainer = null;
		}

		this.add_style_class_name('missing-image');
		this.add_child(
			new St.Icon({
				gicon: loadIcon(ext, Icon.MissingImage),
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				x_expand: true,
				y_expand: true,
				min_height: 0,
			}),
		);
		this.queue_relayout();
	}

	private async loadImage(ext: ClipboardService, image: Gio.File, imageBox: St.Widget): Promise<void> {
		const info = await getImageInfoAsync(ext, image, this._cancellable);
		if (this._cancellable.is_cancelled()) return;

		if (!info.exists || info.width <= 0 || info.height <= 0) {
			this.showMissingImage(ext);
			return;
		}

		this._ratio = info.height / info.width;
		this.queue_relayout();

		const [previewFile, exists] = getPreviewFile(ext, image, info.width, info.height);
		const previewUri = previewFile.get_uri();

		if (!exists) {
			await ensurePreviewFile(image, previewFile, this._cancellable);
			if (this._cancellable.is_cancelled()) return;
		}

		setBoundedCache(previewUriCache, image.get_uri(), previewUri);
		runWhenScrollSettled(() => {
			imageBox.style = `background-image: url("${previewUri}");`;
		}, this._cancellable);
	}

	get backgroundSize() {
		return this._backgroundSize;
	}

	set backgroundSize(backgroundSize: BackgroundSize) {
		this._backgroundSize = backgroundSize;
		this.notify('background-size');

		if (backgroundSize === BackgroundSize.Cover) {
			this.remove_style_class_name('contain');
		} else {
			this.add_style_class_name('contain');
		}
	}

	set active(active: ActiveState) {
		if (!this._hoverOverlay) return;

		if ((active & ActiveState.Active) > 0) {
			this._hoverOverlay.opacity = 70;
		} else if ((active & ActiveState.FocusHover) === (ActiveState.FocusHover as number)) {
			this._hoverOverlay.opacity = 42;
		} else if (active & ActiveState.Focus || active & ActiveState.Hover) {
			this._hoverOverlay.opacity = 24;
		} else {
			this._hoverOverlay.opacity = 0;
		}
	}

	override vfunc_get_preferred_height(for_width: number): [number, number] {
		if (this._ratio === null) return super.vfunc_get_preferred_height(for_width);

		const [min] = super.vfunc_get_preferred_height(for_width);
		return [min, Math.round(for_width * Math.clamp(this._ratio, 0.3, 1))];
	}
}

@registerClass()
export class ThumbnailPreview extends ImagePreview {}

@registerClass({
	Properties: {
		'syntax-highlighting': GObject.ParamSpec.boolean(
			'syntax-highlighting',
			null,
			null,
			GObject.ParamFlags.READWRITE,
			true,
		),
		'show-line-numbers': GObject.ParamSpec.boolean(
			'show-line-numbers',
			null,
			null,
			GObject.ParamFlags.READWRITE,
			true,
		),
		'tab-width': GObject.ParamSpec.int('tab-width', null, null, GObject.ParamFlags.READWRITE, 1, 8, 4),
	},
})
export class TextPreview extends ContentPreview {
	declare syntaxHighlighting: boolean;
	declare showLineNumbers: boolean;
	declare tabWidth: number;

	constructor(ext: ClipboardService, text: string, language?: string) {
		super();

		this.add_style_class_name('text-preview');

		const props: Partial<CodeLabelConstructorProps> = { code: text };
		if (language) props.language = { id: language, name: language };
		const label = new CodeLabel(ext, props);
		this.add_child(label);

		this.bind_property('syntax-highlighting', label, 'syntax-highlighting', GObject.BindingFlags.DEFAULT);
		this.bind_property('show-line-numbers', label, 'show-line-numbers', GObject.BindingFlags.DEFAULT);
		this.bind_property('tab-width', label, 'tab-width', GObject.BindingFlags.DEFAULT);
	}
}

/**
 * Creates a text preview by reading the first 4096 bytes
 * @returns The text preview
 */
async function createTextPreview(
	ext: ClipboardService,
	file: Gio.File,
	cancellable: Gio.Cancellable | null,
): Promise<TextPreview> {
	const extension = file.get_uri().match(/\.(\w+)$/)?.[1];

	let stream: Gio.FileInputStream = null!;
	try {
		stream = await file.read_async(GLib.PRIORITY_DEFAULT, cancellable);
		const bytes = await stream.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, cancellable);
		const text = new TextDecoder().decode(bytes.toArray());
		return new TextPreview(ext, text, extension);
	} finally {
		stream.close(null);
	}
}

/**
 * Gets the thumbnail for a file
 * @param file The file to get the thumbnail for
 * @returns The thumbnail or null if no thumbnail was found
 */
async function tryGetThumbnail(file: Gio.File): Promise<Gio.File | null> {
	try {
		// GIO resolves the configured thumbnail cache and validates it against the
		// original file. Do not accidentally display a stale or failed thumbnail.
		const info = await file.query_info_async(
			'thumbnail::path,thumbnail::is-valid',
			Gio.FileQueryInfoFlags.NONE,
			GLib.PRIORITY_DEFAULT,
			null,
		);
		const path = info.get_attribute_byte_string('thumbnail::path');
		if (path && info.get_attribute_boolean('thumbnail::is-valid')) {
			return Gio.File.new_for_path(path);
		}
	} catch {
		return null;
	}

	return null;
}

/**
 * Gets the content type of a file
 * @param file The file to guess the content type of
 * @returns The content type or null if no content type was found
 */
async function getContentType(file: Gio.File): Promise<string | null> {
	const info = await file.query_info_async(
		'standard::content-type',
		Gio.FileQueryInfoFlags.NONE,
		GLib.PRIORITY_DEFAULT,
		null,
	);
	const contentType = info.get_content_type();
	if (contentType !== null) {
		return contentType;
	}

	let data: GLib.Bytes;
	try {
		const stream = await file.read_async(GLib.PRIORITY_DEFAULT, null);
		data = await stream.read_bytes_async(64, GLib.PRIORITY_DEFAULT, null);
	} catch {
		return null;
	}

	return Gio.content_type_guess(file.get_path(), data.toArray())[0];
}

/**
 * Gets the file type for a file
 * @param file The file to find the file type for
 * @returns The file type and a Gio.File if a thumbnail was found for the file
 */
export async function getFileType(file: Gio.File): Promise<[FileType, Gio.File | null]> {
	if (!file.query_exists(null)) return [FileType.Unknown, null];

	const fileType = file.query_file_type(Gio.FileQueryInfoFlags.NONE, null);
	if (fileType === Gio.FileType.DIRECTORY) return [FileType.Directory, null];

	if (fileType !== Gio.FileType.REGULAR) return [FileType.Unknown, null];

	// First check if the file has thumbnail
	const thumbnail = await tryGetThumbnail(file);

	// Then check if the file has any of the allowed types
	const contentType = await getContentType(file);
	if (!contentType) return [FileType.Unknown, thumbnail];

	// Check image before text since svg is also classified as text/plain
	if (Gio.content_type_is_a(contentType, 'image/*')) return [FileType.Image, thumbnail];
	if (Gio.content_type_is_a(contentType, 'audio/*')) return [FileType.Audio, thumbnail];
	if (Gio.content_type_is_a(contentType, 'video/*')) return [FileType.Video, thumbnail];
	if (Gio.content_type_is_a(contentType, 'text/plain')) return [FileType.Text, thumbnail];

	return [FileType.Unknown, thumbnail];
}

/**
 * Try to create a file preview for a file type
 * @param ext The extension
 * @param file The file to create a preview for
 * @param fileType The type of the file
 * @param thumbnail The thumbnail of the file if it exists
 * @param cancellable The cancellable
 * @returns the created file preview or null if either the file preview could not be created or if it is not allowed
 */
export async function tryCreateFilePreview(
	ext: ClipboardService,
	file: Gio.File,
	fileType: FileType,
	thumbnail: Gio.File | null,
	cancellable: Gio.Cancellable | null = null,
): Promise<ContentPreview | null> {
	if (cancellable?.is_cancelled()) return null;
	const allowedTypes = ext.settings.get_child('file-item').get_flags('file-preview-types');

	try {
		if (!file.query_exists(null)) return null;

		switch (fileType) {
			case FileType.Text:
				return allowedTypes & FilePreviewType.Text ? await createTextPreview(ext, file, cancellable) : null;
			case FileType.Image:
				return allowedTypes & FilePreviewType.Image ? new ImagePreview(ext, file) : null;
		}

		return thumbnail && allowedTypes & FilePreviewType.Thumbnail ? new ThumbnailPreview(ext, thumbnail) : null;
	} catch (error) {
		if (!cancellable?.is_cancelled()) ext.logger.error(error);
		return null;
	}
}
