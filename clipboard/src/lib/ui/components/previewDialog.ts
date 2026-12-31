import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import type ClipboardService from '../../../service.js';
import { Color } from '../../common/color.js';
import { ItemType } from '../../common/constants.js';
import { registerClass } from '../../common/gjs.js';
import { CustomColorScheme } from '../../common/settings.js';
import { ClipboardEntry, CodeMetadata, GroupMetadata, GroupSubItem } from '../../database/database.js';
import type { OcrEntryStatus } from '../../misc/bunWorkerProtocol.js';
import { ensurePreviewFile, getImageInfoAsync, getPreviewFileForDisplay } from './contentPreview.js';
import { EditDialog } from './editDialog.js';

const INITIAL_PREVIEW_LIMIT = 65536;
const HIGHLIGHT_LIMIT = 32768;
const MAX_PREVIEW_MATCHES = 500;
const IMAGE_DISPLAY_MAX_DIM = 4096;
const IMAGE_FIT_WIDTH = 680;
const IMAGE_FIT_HEIGHT = 400;
const ZOOM_LEVELS = [0.5, 0.75, 1, 1.5, 2, 3] as const;

export function canPreview(entry: ClipboardEntry): boolean {
	return (
		entry.type === ItemType.Text ||
		entry.type === ItemType.Code ||
		entry.type === ItemType.Image ||
		entry.type === ItemType.Link ||
		entry.type === ItemType.File ||
		entry.type === ItemType.Files ||
		entry.type === ItemType.Character ||
		entry.type === ItemType.Group
	);
}

export function countLines(text: string): number {
	if (text.length === 0) return 0;
	let lines = 1;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) lines++;
	}
	return lines;
}

function formatBytes(bytes: number): string {
	if (bytes <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB'];
	const exp = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
	const value = bytes / Math.pow(1000, exp);
	const formatted = value.toLocaleString('en', { maximumSignificantDigits: 3 });
	return `${formatted} ${units[exp]!}`;
}

function findMatches(text: string, query: string): [number, number][] {
	if (query.length === 0) return [];
	const lowerText = text.toLowerCase();
	const lowerQuery = query.toLowerCase();
	const matches: [number, number][] = [];

	let from = 0;
	while (matches.length < MAX_PREVIEW_MATCHES) {
		const idx = lowerText.indexOf(lowerQuery, from);
		if (idx === -1) break;
		matches.push([idx, idx + lowerQuery.length]);
		from = idx + lowerQuery.length;
	}

	return matches;
}

function renderHighlightedMatches(
	text: string,
	matches: [number, number][],
	activeIndex: number,
	light: boolean,
): string {
	const bg = light ? '#F6D32D' : '#E5A50A';
	const activeBg = '#FF7800';
	const fg = '#000000';

	let out = '';
	let cursor = 0;
	for (let i = 0; i < matches.length; i++) {
		const [start, end] = matches[i]!;
		if (start > cursor) {
			out += GLib.markup_escape_text(text.slice(cursor, start), -1);
		}
		const color = i === activeIndex ? activeBg : bg;
		out += `<span bgcolor="${color}" fgcolor="${fg}" weight="bold">${GLib.markup_escape_text(text.slice(start, end), -1)}</span>`;
		cursor = end;
	}

	if (cursor < text.length) {
		out += GLib.markup_escape_text(text.slice(cursor), -1);
	}

	return out;
}

function getEntryTitle(entry: ClipboardEntry): string {
	const metadata = entry.type === ItemType.Code ? (entry.metadata as Partial<CodeMetadata> | null) : null;
	const langName = metadata?.language?.name ?? null;
	const titleBase = entry.title || entry.type;
	return langName ? `${titleBase} (${langName})` : titleBase;
}

@registerClass()
export class PreviewDialog extends ModalDialog.ModalDialog {
	private readonly _titleLabel: St.Label;
	private readonly _navBox: St.BoxLayout;
	private readonly _prevButton: St.Button;
	private readonly _navLabel: St.Label;
	private readonly _nextButton: St.Button;
	private readonly _metaLabel: St.Label;
	private readonly _searchBox: St.BoxLayout;
	private readonly _searchEntry: St.Entry;
	private readonly _matchLabel: St.Label;
	private readonly _imageToolbar: St.BoxLayout;
	private readonly _zoomLabelButton: St.Button;
	private readonly _toggleImageTextButton: St.Button;
	private readonly _copyImageTextButton: St.Button;
	private readonly _scrollView: St.ScrollView;
	private readonly _bodyBox: St.BoxLayout;
	private readonly _expandButton: St.Button;
	private readonly _editButton: St.Button;

	private readonly _entries: ClipboardEntry[];
	private _currentIndex: number;
	private _entry: ClipboardEntry;

	private _label: St.Label | null = null;
	private _imageCanvas: St.Widget | null = null;
	private _imageTextBox: St.BoxLayout | null = null;
	private _imageTextLabel: St.Label | null = null;
	private _imageOcrText: string = '';
	private _imageOcrAvailable: boolean = false;
	private _imageOcrStatus: OcrEntryStatus = 'none';
	private _imageTextVisible: boolean = false;
	private _imageWidth: number = 0;
	private _imageHeight: number = 0;
	private _imageZoom: number | null = null; // null = Fit

	private _fullText: string = '';
	private _expanded: boolean = false;
	private _matches: [number, number][] = [];
	private _activeMatch: number = -1;
	private _totalLines: number = 0;
	private _highlightSeq: number = 0;
	private _loadSeq: number = 0;
	private _cancellable: Gio.Cancellable = new Gio.Cancellable();
	private _copyFeedbackTimers: number[] = [];
	private _destroyed: boolean = false;

	constructor(
		private readonly ext: ClipboardService,
		entry: ClipboardEntry,
		private readonly onDone?: () => void,
		entries?: ClipboardEntry[],
	) {
		super({
			styleClass: 'clipboard-item-preview-dialog',
			destroyOnClose: true,
			shellReactive: true,
		});

		const filtered = (entries ?? [entry]).filter(canPreview);
		this._entries = filtered.length > 0 ? filtered : [entry];
		const idx = this._entries.findIndex((e) => e.id === entry.id);
		if (idx !== -1) {
			this._currentIndex = idx;
		} else {
			this._entries.unshift(entry);
			this._currentIndex = 0;
		}
		this._entry = this._entries[this._currentIndex]!;

		// Header row with title + optional prev/next navigation
		const headerRow = new St.BoxLayout({
			style_class: 'clipboard-item-preview-header',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this.contentLayout.add_child(headerRow);

		this._titleLabel = new St.Label({
			style_class: 'clipboard-item-preview-title',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		headerRow.add_child(this._titleLabel);

		this._navBox = new St.BoxLayout({
			style_class: 'clipboard-item-preview-nav',
			y_align: Clutter.ActorAlign.CENTER,
			visible: this._entries.length > 1,
		});
		headerRow.add_child(this._navBox);

		this._prevButton = new St.Button({
			style_class: 'clipboard-item-preview-nav-button',
			label: '‹',
			can_focus: true,
		});
		this._prevButton.connect('clicked', () => this.navigate(-1));
		this._navBox.add_child(this._prevButton);

		this._navLabel = new St.Label({
			style_class: 'clipboard-item-preview-nav-count',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._navBox.add_child(this._navLabel);

		this._nextButton = new St.Button({
			style_class: 'clipboard-item-preview-nav-button',
			label: '›',
			can_focus: true,
		});
		this._nextButton.connect('clicked', () => this.navigate(1));
		this._navBox.add_child(this._nextButton);

		// Meta line
		this._metaLabel = new St.Label({
			style_class: 'clipboard-item-preview-meta',
			x_align: Clutter.ActorAlign.START,
		});
		this.contentLayout.add_child(this._metaLabel);

		// Internal search bar (text/code/group)
		this._searchBox = new St.BoxLayout({
			style_class: 'clipboard-item-preview-search',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this.contentLayout.add_child(this._searchBox);

		this._searchEntry = new St.Entry({
			hint_text: _('Search in preview…'),
			can_focus: true,
			x_expand: true,
		});
		this._searchBox.add_child(this._searchEntry);

		this._matchLabel = new St.Label({
			style_class: 'clipboard-item-preview-match-count',
			text: '',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._searchBox.add_child(this._matchLabel);

		// Image zoom toolbar
		this._imageToolbar = new St.BoxLayout({
			style_class: 'clipboard-item-preview-image-toolbar',
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});
		this.contentLayout.add_child(this._imageToolbar);

		const zoomOutBtn = new St.Button({
			style_class: 'clipboard-item-preview-zoom-button',
			label: '−',
			can_focus: true,
		});
		zoomOutBtn.connect('clicked', () => this.stepZoom(-1));
		this._imageToolbar.add_child(zoomOutBtn);

		this._zoomLabelButton = new St.Button({
			style_class: 'clipboard-item-preview-zoom-button zoom-level',
			label: _('Fit'),
			can_focus: true,
		});
		this._zoomLabelButton.connect('clicked', () => this.setZoom(null));
		this._imageToolbar.add_child(this._zoomLabelButton);

		const zoomInBtn = new St.Button({
			style_class: 'clipboard-item-preview-zoom-button',
			label: '+',
			can_focus: true,
		});
		zoomInBtn.connect('clicked', () => this.stepZoom(1));
		this._imageToolbar.add_child(zoomInBtn);

		this._toggleImageTextButton = new St.Button({
			style_class: 'clipboard-item-preview-zoom-button text-action',
			label: _('Show Text'),
			can_focus: true,
			visible: false,
		});
		this._toggleImageTextButton.connect('clicked', () => this.toggleImageText());
		this._imageToolbar.add_child(this._toggleImageTextButton);

		this._copyImageTextButton = new St.Button({
			style_class: 'clipboard-item-preview-zoom-button text-action',
			label: _('Copy Text'),
			can_focus: true,
			visible: false,
		});
		this._copyImageTextButton.connect('clicked', () => {
			void this.copyImageText();
		});
		this._imageToolbar.add_child(this._copyImageTextButton);

		// Scrollable preview body
		this._scrollView = new St.ScrollView({
			style_class: 'clipboard-item-preview-scrollview',
			hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.AUTOMATIC,
			x_expand: true,
			y_expand: true,
			overlay_scrollbars: true,
		});
		this._scrollView.connect('scroll-event', (_actor, event: Clutter.Event) => {
			if (this._entry.type !== ItemType.Image || !event.has_control_modifier()) {
				return Clutter.EVENT_PROPAGATE;
			}
			const dir = event.get_scroll_direction();
			if (dir === Clutter.ScrollDirection.UP) {
				this.stepZoom(1);
				return Clutter.EVENT_STOP;
			}
			if (dir === Clutter.ScrollDirection.DOWN) {
				this.stepZoom(-1);
				return Clutter.EVENT_STOP;
			}
			return Clutter.EVENT_PROPAGATE;
		});
		this.contentLayout.add_child(this._scrollView);

		this._bodyBox = new St.BoxLayout({
			style_class: 'clipboard-item-preview-body',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			y_expand: true,
		});
		this._scrollView.child = this._bodyBox;

		// Optional expand button for large content
		this._expandButton = new St.Button({
			style_class: 'modal-dialog-button clipboard-item-preview-expand',
			can_focus: true,
			x_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});
		this._expandButton.connect('clicked', () => {
			this._expanded = true;
			this._expandButton.visible = false;
			this.renderTextContent();
		});
		this.contentLayout.add_child(this._expandButton);

		// Search signals
		this._searchEntry.clutter_text.connect('text-changed', () => {
			this._activeMatch = 0;
			if (this._entry.type === ItemType.Group) {
				this.renderGroupContent();
			} else if (this._entry.type !== ItemType.Image) {
				this.renderTextContent();
			}
		});
		this._searchEntry.clutter_text.connect('key-press-event', (_actor, event: Clutter.Event) => {
			const key = event.get_key_symbol();
			if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
				if (this._entry.type !== ItemType.Group && this._entry.type !== ItemType.Image) {
					if (this._matches.length > 0) {
						const step = event.has_shift_modifier() ? -1 : 1;
						this._activeMatch = (this._activeMatch + step + this._matches.length) % this._matches.length;
						this.renderTextContent();
					}
					return Clutter.EVENT_STOP;
				}
			}
			return Clutter.EVENT_PROPAGATE;
		});

		// Buttons
		const closeButton = this.addButton({
			label: _('Close'),
			action: () => this.close(),
			default: true,
			key: Clutter.KEY_Escape,
		});

		this._editButton = this.addButton({
			label: _('Edit'),
			action: () => {
				const current = this._entry;
				this.close();
				const editDialog = new EditDialog(this.ext, current);
				editDialog.open();
			},
		});

		this.addButton({
			label: _('Copy'),
			action: () => {
				this.ext.clipboardManager?.copyEntry(this._entry).catch(() => {});
				this.close();
				this.onDone?.();
			},
		});

		this.addButton({
			label: _('Paste'),
			action: () => {
				this.ext.clipboardManager?.pasteEntry(this._entry).catch(() => {});
				this.close();
				this.onDone?.();
			},
		});

		this.loadCurrentEntry();
		if (this._entry.type === ItemType.Image) {
			this.setInitialKeyFocus(closeButton);
		} else {
			this.setInitialKeyFocus(this._searchEntry);
		}
	}

	override open(): boolean {
		const opened = super.open();
		if (!opened) return false;

		this.dialogLayout.remove_all_transitions();
		this.dialogLayout.set_pivot_point(0.5, 0.5);
		this.dialogLayout.scale_x = 0.96;
		this.dialogLayout.scale_y = 0.96;
		this.dialogLayout.translation_y = 8;
		this.dialogLayout.ease({
			scaleX: 1,
			scaleY: 1,
			translationY: 0,
			duration: 150,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});
		return true;
	}

	private clearCopyFeedbackTimers(): void {
		for (const id of this._copyFeedbackTimers) {
			GLib.source_remove(id);
		}
		this._copyFeedbackTimers = [];
	}

	private navigate(delta: number): void {
		if (this._entries.length <= 1) return;
		this._currentIndex = (this._currentIndex + delta + this._entries.length) % this._entries.length;
		this._entry = this._entries[this._currentIndex]!;
		this._expanded = false;
		this._matches = [];
		this._activeMatch = -1;
		this._imageZoom = null;
		this._imageWidth = 0;
		this._imageHeight = 0;
		this._imageOcrText = '';
		this._imageOcrAvailable = false;
		this._imageOcrStatus = 'none';
		this._imageTextVisible = false;
		this._searchEntry.text = '';
		this._matchLabel.text = '';
		this._scrollView.vadjustment.value = 0;
		this._scrollView.hadjustment.value = 0;

		this.loadCurrentEntry();
	}

	private updateNavigationUi(): void {
		const multiple = this._entries.length > 1;
		this._navBox.visible = multiple;
		if (multiple) {
			this._navLabel.text = `${this._currentIndex + 1} / ${this._entries.length}`;
		}
	}

	private resetBody(): void {
		this._cancellable.cancel();
		this._cancellable = new Gio.Cancellable();
		this._highlightSeq++;
		this.clearCopyFeedbackTimers();
		this._bodyBox.destroy_all_children();
		this._label = null;
		this._imageCanvas = null;
		this._imageTextBox = null;
		this._imageTextLabel = null;
		this._imageOcrText = '';
		this._imageOcrAvailable = false;
		this._imageOcrStatus = 'none';
		this._imageTextVisible = false;
		this._toggleImageTextButton.visible = false;
		this._toggleImageTextButton.label = _('Show Text');
		this._copyImageTextButton.visible = false;
		this._copyImageTextButton.label = _('Copy Text');
		this._copyImageTextButton.reactive = true;
	}

	private loadCurrentEntry(): void {
		const seq = ++this._loadSeq;
		this.resetBody();
		this.updateNavigationUi();

		const entry = this._entry;
		this._titleLabel.text = getEntryTitle(entry);
		this._editButton.visible = entry.type === ItemType.Text || entry.type === ItemType.Code;

		if (entry.type === ItemType.Image) {
			this._searchBox.visible = false;
			this._expandButton.visible = false;
			this._imageToolbar.visible = true;
			this._zoomLabelButton.label = _('Fit');
			this._metaLabel.text = _('Loading image…');
			this.loadImageContent(entry, seq).catch((err: unknown) => {
				if (!this._destroyed && seq === this._loadSeq) {
					this.ext.logger.error(err);
					this._metaLabel.text = _('Failed to load image');
				}
			});
			return;
		}

		this._imageToolbar.visible = false;
		this._searchBox.visible = true;
		this._scrollView.hscrollbar_policy = St.PolicyType.NEVER;
		this._scrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;

		if (entry.type === ItemType.Group) {
			this._expandButton.visible = false;
			const items = (entry.metadata as Partial<GroupMetadata> | null)?.items ?? [];
			this._metaLabel.text = `${items.length} items`;
			this.renderGroupContent();
			return;
		}

		// Text / Code / Link / File / Files / Character
		this._fullText = entry.content;
		const totalChars = this._fullText.length;
		const totalLines = countLines(this._fullText);
		this._metaLabel.text = `${totalLines} lines · ${totalChars} chars`;

		this._label = new St.Label({
			style_class: 'clipboard-item-preview-text',
			x_expand: true,
			y_expand: true,
			reactive: true,
		});
		this._label.clutter_text.line_wrap = true;
		this._label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		this._label.clutter_text.selectable = true;
		if (entry.type === ItemType.Code) {
			this._label.add_style_class_name('monospace');
		}
		this._bodyBox.add_child(this._label);

		if (totalChars > INITIAL_PREVIEW_LIMIT && !this._expanded) {
			const kb = Math.ceil(totalChars / 1024);
			this._expandButton.label = `Show full content (${kb} KB)`;
			this._expandButton.visible = true;
		} else {
			this._expandButton.visible = false;
		}

		this.renderTextContent();
	}

	private async loadImageContent(entry: ClipboardEntry, seq: number): Promise<void> {
		const cancellable = this._cancellable;
		const file = Gio.File.new_for_uri(entry.content);
		const info = await getImageInfoAsync(this.ext, file, cancellable);
		if (this._destroyed || seq !== this._loadSeq || cancellable.is_cancelled()) return;

		if (!info.exists || info.width <= 0 || info.height <= 0) {
			this._metaLabel.text = _('Missing image');
			this._imageToolbar.visible = false;
			this._bodyBox.add_child(
				new St.Label({
					style_class: 'clipboard-item-preview-empty',
					text: _('Image file is no longer available.'),
					x_align: Clutter.ActorAlign.CENTER,
					y_align: Clutter.ActorAlign.CENTER,
					x_expand: true,
					y_expand: true,
				}),
			);
			return;
		}

		this._imageWidth = info.width;
		this._imageHeight = info.height;
		const parts = [`${info.width} × ${info.height}`, formatBytes(info.size)];
		if (info.format) parts.push(info.format);
		this._metaLabel.text = parts.join(' · ');

		const [displayFile, exists] = getPreviewFileForDisplay(
			this.ext,
			file,
			info.width,
			info.height,
			IMAGE_DISPLAY_MAX_DIM,
			IMAGE_DISPLAY_MAX_DIM,
		);
		if (!exists) {
			await ensurePreviewFile(file, displayFile, cancellable);
			if (this._destroyed || seq !== this._loadSeq || cancellable.is_cancelled()) return;
		}

		const canvas = new St.Widget({
			style_class: 'clipboard-item-preview-image-canvas',
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
		});
		const safeUri = displayFile.get_uri().replace(/"/g, '\\"');
		canvas.style = `background-image: url("${safeUri}"); background-size: contain; background-repeat: no-repeat; background-position: center;`;
		this._imageCanvas = canvas;
		this._bodyBox.add_child(canvas);
		this.applyImageZoom();

		if (this.ext.bunWorker?.isAvailable) {
			this.ext.bunWorker
				.getOcrText(entry.id, false)
				.then((res) => {
					if (this._destroyed || seq !== this._loadSeq || cancellable.is_cancelled()) return;
					this._imageOcrAvailable = res.available;
					this._imageOcrStatus = res.status;
					this._imageOcrText = res.text;
					this.updateImageTextControls();
				})
				.catch(() => {});
		}
	}

	private updateImageTextControls(): void {
		const hasText = this._imageOcrText.length > 0;
		this._toggleImageTextButton.visible = hasText;
		this._toggleImageTextButton.label = this._imageTextVisible ? _('Hide Text') : _('Show Text');
		this._copyImageTextButton.visible = hasText || (this._imageOcrAvailable && this._imageOcrStatus !== 'empty');
	}

	private ensureImageTextBox(): void {
		if (this._imageTextBox) {
			if (this._imageTextLabel) this._imageTextLabel.text = this._imageOcrText;
			return;
		}

		const box = new St.BoxLayout({
			style_class: 'clipboard-item-preview-image-text',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		const label = new St.Label({
			style_class: 'clipboard-item-preview-text',
			text: this._imageOcrText,
			x_expand: true,
			reactive: true,
		});
		label.clutter_text.line_wrap = true;
		label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		label.clutter_text.selectable = true;
		box.add_child(label);
		this._bodyBox.add_child(box);
		this._imageTextBox = box;
		this._imageTextLabel = label;
	}

	private toggleImageText(): void {
		if (this._imageOcrText.length === 0) return;
		this._imageTextVisible = !this._imageTextVisible;
		this.ensureImageTextBox();
		if (this._imageTextBox) {
			this._imageTextBox.visible = this._imageTextVisible;
		}
		this.updateImageTextControls();
		this.applyImageZoom();
	}

	private flashCopyImageTextLabel(label: string): void {
		this._copyImageTextButton.label = label;
		const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1400, () => {
			this._copyFeedbackTimers = this._copyFeedbackTimers.filter((t) => t !== timerId);
			if (!this._destroyed) {
				this._copyImageTextButton.label = _('Copy Text');
				this._copyImageTextButton.reactive = true;
			}
			return GLib.SOURCE_REMOVE;
		});
		this._copyFeedbackTimers.push(timerId);
	}

	private async copyImageText(): Promise<void> {
		if (this._imageOcrText.length > 0) {
			this.ext.clipboardManager?.copyText(this._imageOcrText);
			this.flashCopyImageTextLabel(_('Copied'));
			return;
		}

		if (!this.ext.bunWorker?.isAvailable) return;
		const seq = this._loadSeq;
		const entryId = this._entry.id;
		this._copyImageTextButton.reactive = false;
		this._copyImageTextButton.label = _('Extracting text…');

		try {
			const res = await this.ext.bunWorker.getOcrText(entryId, true);
			if (this._destroyed || seq !== this._loadSeq) return;
			this._imageOcrAvailable = res.available;
			this._imageOcrStatus = res.status;
			this._imageOcrText = res.text;
			this.updateImageTextControls();

			if (res.text.length > 0) {
				this.ext.clipboardManager?.copyText(res.text);
				this.flashCopyImageTextLabel(_('Copied'));
			} else {
				this.flashCopyImageTextLabel(_('No text found'));
			}
		} catch {
			if (this._destroyed || seq !== this._loadSeq) return;
			this.flashCopyImageTextLabel(_('No text found'));
		}
	}

	private setZoom(zoom: number | null): void {
		this._imageZoom = zoom;
		this.applyImageZoom();
	}

	private stepZoom(direction: 1 | -1): void {
		if (this._entry.type !== ItemType.Image) return;
		const current = this._imageZoom;
		if (current === null) {
			this.setZoom(direction > 0 ? 1 : 0.75);
			return;
		}

		let idx = ZOOM_LEVELS.findIndex((z) => z >= current);
		if (idx === -1) idx = ZOOM_LEVELS.length - 1;
		const nextIdx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, idx + direction));
		this.setZoom(ZOOM_LEVELS[nextIdx]!);
	}

	private applyImageZoom(): void {
		if (!this._imageCanvas || this._imageWidth <= 0 || this._imageHeight <= 0) return;

		if (this._imageZoom === null) {
			this._scrollView.hscrollbar_policy = St.PolicyType.NEVER;
			this._scrollView.vscrollbar_policy = this._imageTextVisible ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER;
			const scale = Math.min(1, IMAGE_FIT_WIDTH / this._imageWidth, IMAGE_FIT_HEIGHT / this._imageHeight);
			this._imageCanvas.width = Math.max(1, Math.round(this._imageWidth * scale));
			this._imageCanvas.height = Math.max(1, Math.round(this._imageHeight * scale));
			this._zoomLabelButton.label = _('Fit');
			return;
		}

		this._scrollView.hscrollbar_policy = St.PolicyType.AUTOMATIC;
		this._scrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;
		this._imageCanvas.width = Math.max(1, Math.round(this._imageWidth * this._imageZoom));
		this._imageCanvas.height = Math.max(1, Math.round(this._imageHeight * this._imageZoom));
		this._zoomLabelButton.label = `${Math.round(this._imageZoom * 100)}%`;
	}

	private copyGroupSubItem(subItem: GroupSubItem, button: St.Button): void {
		if (subItem.type === ItemType.Image) {
			const tempEntry = new ClipboardEntry(
				-1,
				subItem.type,
				subItem.content,
				false,
				null,
				this._entry.datetime,
				subItem.metadata ?? null,
				subItem.title ?? '',
			);
			this.ext.clipboardManager?.copyEntry(tempEntry).catch(() => {});
		} else {
			this.ext.clipboardManager?.copyText(subItem.content);
		}

		button.label = _('Copied');
		const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
			this._copyFeedbackTimers = this._copyFeedbackTimers.filter((t) => t !== timerId);
			if (!this._destroyed) {
				button.label = _('Copy');
			}
			return GLib.SOURCE_REMOVE;
		});
		this._copyFeedbackTimers.push(timerId);
	}

	private renderGroupContent(): void {
		this._bodyBox.destroy_all_children();
		this.clearCopyFeedbackTimers();

		const items = (this._entry.metadata as Partial<GroupMetadata> | null)?.items ?? [];
		const query = this._searchEntry.text.trim();
		const lowerQuery = query.toLowerCase();
		const light = this.ext.themeManager?.colorScheme === CustomColorScheme.Light;

		const filtered = items
			.map((item, index) => ({ item, index }))
			.filter(({ item }) => {
				if (lowerQuery.length === 0) return true;
				return (
					item.content.toLowerCase().includes(lowerQuery) ||
					(item.title ?? '').toLowerCase().includes(lowerQuery) ||
					item.type.toLowerCase().includes(lowerQuery)
				);
			});

		this._matchLabel.text = query.length > 0 ? `${filtered.length} / ${items.length}` : '';

		if (filtered.length === 0) {
			this._bodyBox.add_child(
				new St.Label({
					style_class: 'clipboard-item-preview-empty',
					text: _('No matching items in group.'),
					x_align: Clutter.ActorAlign.CENTER,
					y_align: Clutter.ActorAlign.CENTER,
					x_expand: true,
					y_expand: true,
				}),
			);
			return;
		}

		const listBox = new St.BoxLayout({
			style_class: 'clipboard-item-preview-group-list',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		this._bodyBox.add_child(listBox);

		for (const { item, index } of filtered) {
			const card = new St.BoxLayout({
				style_class: 'clipboard-item-preview-group-card',
				orientation: Clutter.Orientation.VERTICAL,
				x_expand: true,
			});

			const cardHeader = new St.BoxLayout({
				style_class: 'clipboard-item-preview-group-card-header',
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			});

			const indexLabel = new St.Label({
				style_class: 'clipboard-item-preview-group-index',
				text: `[${index + 1}/${items.length}]`,
				y_align: Clutter.ActorAlign.CENTER,
			});
			cardHeader.add_child(indexLabel);

			const badge = new St.Label({
				style_class: 'clipboard-item-preview-group-title',
				text: item.title || item.type,
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			});
			badge.clutter_text.ellipsize = Pango.EllipsizeMode.END;
			cardHeader.add_child(badge);

			const copyBtn = new St.Button({
				style_class: 'clipboard-item-preview-group-copy',
				label: _('Copy'),
				can_focus: true,
			});
			copyBtn.connect('clicked', () => this.copyGroupSubItem(item, copyBtn));
			cardHeader.add_child(copyBtn);
			card.add_child(cardHeader);

			if (item.type === ItemType.Image) {
				const safeUri = item.content.replace(/"/g, '\\"');
				const thumb = new St.Widget({
					style_class: 'clipboard-item-preview-group-thumb',
					style: `background-image: url("${safeUri}"); background-size: contain; background-repeat: no-repeat; background-position: left center;`,
					x_expand: true,
				});
				card.add_child(thumb);
			} else if (item.type === ItemType.Color) {
				const color = Color.parse(item.content)?.hex()?.toString() ?? item.content.trim();
				const colorRow = new St.BoxLayout({
					style_class: 'clipboard-item-preview-group-color-row',
					y_align: Clutter.ActorAlign.CENTER,
				});
				colorRow.add_child(
					new St.Widget({
						style_class: 'clipboard-item-preview-group-swatch',
						style: `background-color: ${color};`,
					}),
				);
				colorRow.add_child(
					new St.Label({
						style_class: 'clipboard-item-preview-group-text monospace',
						text: color,
						y_align: Clutter.ActorAlign.CENTER,
					}),
				);
				card.add_child(colorRow);
			} else {
				const previewText = item.content.length > 600 ? `${item.content.slice(0, 600)}…` : item.content;
				const textLabel = new St.Label({
					style_class: 'clipboard-item-preview-group-text',
					x_expand: true,
					reactive: true,
				});
				textLabel.clutter_text.line_wrap = true;
				textLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
				textLabel.clutter_text.selectable = true;
				if (item.type === ItemType.Code) {
					textLabel.add_style_class_name('monospace');
				}

				if (query.length > 0) {
					const matches = findMatches(previewText, query);
					if (matches.length > 0) {
						textLabel.clutter_text.set_markup(renderHighlightedMatches(previewText, matches, -1, light));
					} else {
						textLabel.text = previewText;
					}
				} else {
					textLabel.text = previewText;
				}
				card.add_child(textLabel);
			}

			listBox.add_child(card);
		}
	}

	private getDisplayedText(): string {
		if (this._expanded || this._fullText.length <= INITIAL_PREVIEW_LIMIT) {
			return this._fullText;
		}
		return this._fullText.slice(0, INITIAL_PREVIEW_LIMIT);
	}

	private renderTextContent(): void {
		if (!this._label) return;

		const seq = ++this._highlightSeq;
		const text = this.getDisplayedText();
		this._totalLines = Math.max(1, countLines(text));

		const query = this._searchEntry.text;
		const light = this.ext.themeManager?.colorScheme === CustomColorScheme.Light;

		if (query.length > 0) {
			this._matches = findMatches(text, query);
			if (this._matches.length === 0) {
				this._activeMatch = -1;
				this._matchLabel.text = '0 / 0';
				this._label.clutter_text.use_markup = false;
				this._label.text = text;
				return;
			}

			if (this._activeMatch < 0 || this._activeMatch >= this._matches.length) {
				this._activeMatch = 0;
			}
			const suffix = this._matches.length >= MAX_PREVIEW_MATCHES ? '+' : '';
			this._matchLabel.text = `${this._activeMatch + 1} / ${this._matches.length}${suffix}`;
			this._label.clutter_text.set_markup(
				renderHighlightedMatches(text, this._matches, this._activeMatch, light),
			);
			this.scrollToMatch(text, this._matches[this._activeMatch]![0]);
			return;
		}

		this._matches = [];
		this._activeMatch = -1;
		this._matchLabel.text = '';

		this._label.clutter_text.use_markup = false;
		this._label.text = text;

		if (this._entry.type === ItemType.Code && text.length <= HIGHLIGHT_LIMIT && this.ext.bunWorker?.isAvailable) {
			const meta = this._entry.metadata as Partial<CodeMetadata> | null;
			const languageId = meta?.language?.id ?? null;
			this.ext.bunWorker
				.highlight(text, languageId, light)
				.then(({ markup }) => {
					if (this._destroyed || seq !== this._highlightSeq || !this._label) return;
					this._label.clutter_text.set_markup(markup);
				})
				.catch(() => {
					// Keep plain text on error
				});
		}
	}

	private scrollToMatch(text: string, matchOffset: number): void {
		let matchLine = 0;
		for (let i = 0; i < matchOffset; i++) {
			if (text.charCodeAt(i) === 10) matchLine++;
		}

		const adjustment = this._scrollView.vadjustment;
		const maxScroll = Math.max(0, adjustment.get_upper() - adjustment.page_size);
		if (maxScroll <= 0) return;

		const ratio = matchLine / this._totalLines;
		adjustment.value = Math.max(
			0,
			Math.min(maxScroll, ratio * adjustment.get_upper() - adjustment.page_size * 0.3),
		);
	}

	override vfunc_button_press_event(event: Clutter.Event): boolean {
		const [x, y] = event.get_coords();
		if (this.dialogLayout.get_transformed_extents().contains_point(new Graphene.Point({ x, y }))) {
			return Clutter.EVENT_PROPAGATE;
		}

		this.close();
		return Clutter.EVENT_STOP;
	}

	override vfunc_key_press_event(event: Clutter.Event): boolean {
		const key = event.get_key_symbol();
		const hasCtrl = event.has_control_modifier();
		const hasAlt = (event.get_state() & Clutter.ModifierType.MOD1_MASK) !== 0;
		const searchFocused = this._searchBox.visible && this._searchEntry.clutter_text.has_key_focus();

		if (key === Clutter.KEY_Escape) {
			if (this._searchBox.visible && this._searchEntry.text.length > 0) {
				this._searchEntry.text = '';
				return Clutter.EVENT_STOP;
			}
			this.close();
			return Clutter.EVENT_STOP;
		}

		if (hasCtrl) {
			if (key === Clutter.KEY_f || key === Clutter.KEY_F) {
				if (this._searchBox.visible) {
					this._searchEntry.grab_key_focus();
					return Clutter.EVENT_STOP;
				}
			}
			if (key === Clutter.KEY_p || key === Clutter.KEY_P) {
				this.close();
				return Clutter.EVENT_STOP;
			}
		}

		// Navigate entries with Alt+arrows or plain Left/Right when search isn't focused
		if (hasAlt && (key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left || key === Clutter.KEY_Up)) {
			this.navigate(-1);
			return Clutter.EVENT_STOP;
		}
		if (hasAlt && (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right || key === Clutter.KEY_Down)) {
			this.navigate(1);
			return Clutter.EVENT_STOP;
		}
		if (!searchFocused && !hasCtrl && !hasAlt) {
			if (key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left) {
				this.navigate(-1);
				return Clutter.EVENT_STOP;
			}
			if (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) {
				this.navigate(1);
				return Clutter.EVENT_STOP;
			}
		}

		// Image zoom shortcuts
		if (this._entry.type === ItemType.Image && !searchFocused) {
			if (key === Clutter.KEY_plus || key === Clutter.KEY_equal || key === Clutter.KEY_KP_Add) {
				this.stepZoom(1);
				return Clutter.EVENT_STOP;
			}
			if (key === Clutter.KEY_minus || key === Clutter.KEY_KP_Subtract) {
				this.stepZoom(-1);
				return Clutter.EVENT_STOP;
			}
			if (key === Clutter.KEY_0 || key === Clutter.KEY_KP_0) {
				this.setZoom(null);
				return Clutter.EVENT_STOP;
			}
		}

		return super.vfunc_key_press_event(event);
	}

	override destroy(): void {
		this._destroyed = true;
		this._highlightSeq++;
		this._loadSeq++;
		this._cancellable.cancel();
		this.clearCopyFeedbackTimers();
		super.destroy();
	}
}
