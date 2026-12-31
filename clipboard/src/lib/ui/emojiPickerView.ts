import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../service.js';
import { registerClass } from '../common/gjs.js';
import { outlineIcon } from '../common/icons.js';
import type { EmojiResultItem, PickerMode } from '../misc/bunWorkerProtocol.js';
import { ButtonMask } from '../misc/compatibility.js';

interface CategoryDef {
	id: string;
	icon: string;
	tooltip: string;
}

export function getEmojiCategories(): readonly CategoryDef[] {
	return [
		{ id: 'recent', icon: 'clock-3', tooltip: _('Recent') },
		{ id: '0', icon: 'smile', tooltip: _('Smileys & Emotion') },
		{ id: '1', icon: 'hand', tooltip: _('People & Body') },
		{ id: '3', icon: 'paw-print', tooltip: _('Animals & Nature') },
		{ id: '4', icon: 'pizza', tooltip: _('Food & Drink') },
		{ id: '5', icon: 'plane', tooltip: _('Travel & Places') },
		{ id: '6', icon: 'volleyball', tooltip: _('Activities') },
		{ id: '7', icon: 'lightbulb', tooltip: _('Objects') },
		{ id: '8', icon: 'heart', tooltip: _('Symbols') },
		{ id: '9', icon: 'flag', tooltip: _('Flags') },
	];
}

function getKaomojiCategories(): readonly CategoryDef[] {
	return [
		{ id: 'recent', icon: 'clock-3', tooltip: _('Recent kaomojis') },
		{ id: 'happy', icon: 'laugh', tooltip: _('Happy') },
		{ id: 'love', icon: 'heart', tooltip: _('Love') },
		{ id: 'sad', icon: 'frown', tooltip: _('Sad') },
		{ id: 'angry', icon: 'angry', tooltip: _('Angry') },
		{ id: 'surprise', icon: 'circle-alert', tooltip: _('Surprise') },
		{ id: 'shrug', icon: 'meh', tooltip: _('Shrug & Actions') },
		{ id: 'animals', icon: 'paw-print', tooltip: _('Animals') },
	];
}

const SKIN_TONE_LABELS = ['🟡', '🏻', '🏼', '🏽', '🏾', '🏿'] as const;

function getSkinToneNames(): readonly string[] {
	return [
		_('Default tone'),
		_('Light tone'),
		_('Medium-light tone'),
		_('Medium tone'),
		_('Medium-dark tone'),
		_('Dark tone'),
	];
}

@registerClass({
	Signals: {
		'item-picked': {
			param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING, GObject.TYPE_STRING, GObject.TYPE_BOOLEAN],
		},
		'focus-search': {},
		'results-changed': { param_types: [GObject.TYPE_INT, GObject.TYPE_INT] },
	},
})
export class EmojiPickerView extends St.BoxLayout {
	onCategory?: (name: string) => void;
	onStatus?: (name: string) => void;
	private readonly _statusBar: St.BoxLayout;
	private readonly _topBar: St.BoxLayout;
	private _categoriesBar: St.BoxLayout;
	private _otherCategories: St.BoxLayout | null = null;
	private readonly _skinToneButton: St.Button;
	private readonly _scrollView: St.ScrollView;
	private readonly _gridBox: St.BoxLayout;
	private readonly _statusLabel: St.Label;
	private readonly _hintLabel: St.Label;

	private readonly _emojiCategories: readonly CategoryDef[];
	private readonly _kaomojiCategories: readonly CategoryDef[];
	private readonly _skinToneNames: readonly string[];

	private _mode: PickerMode = 'emoji';
	private _category: string = 'recent';
	private _query: string = '';
	private _orientation: Clutter.Orientation = Clutter.Orientation.HORIZONTAL;
	private _skinTone: number = 0;

	private _items: EmojiResultItem[] = [];
	private _cellButtons: St.Button[] = [];
	private _gridColumns = 0;
	private _querySeq: number = 0;
	private _categoryTotal: number | null = null;
	private _pendingQuery?: Promise<void>;
	private _copiedTimers: number[] = [];
	private _destroyed: boolean = false;

	constructor(private readonly ext: ClipboardService) {
		super({
			style_class: 'emoji-picker horizontal',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			y_expand: true,
		});

		this._skinTone = this.ext.settings.get_int('emoji-skin-tone');
		this._emojiCategories = getEmojiCategories();
		this._kaomojiCategories = getKaomojiCategories();
		this._skinToneNames = getSkinToneNames();

		// Top bar: categories + skin tone pill
		this._topBar = new St.BoxLayout({
			style_class: 'emoji-picker-topbar',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this.add_child(this._topBar);

		this._skinToneButton = new St.Button({
			style_class: 'emoji-skin-tone-button',
			label: SKIN_TONE_LABELS[this._skinTone] ?? SKIN_TONE_LABELS[0],
			can_focus: true,
			button_mask: ButtonMask.PRIMARY | ButtonMask.SECONDARY,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._skinToneButton.connect('clicked', (_btn, button: number) => {
			if (button === Clutter.BUTTON_SECONDARY) {
				this.setSkinTone(0);
			} else {
				this.setSkinTone((this._skinTone + 1) % SKIN_TONE_LABELS.length);
			}
		});
		this._skinToneButton.connect('notify::hover', () => {
			if (this._skinToneButton.hover) {
				this._statusLabel.text = this._skinToneNames[this._skinTone] ?? '';
			}
		});
		this._topBar.add_child(this._skinToneButton);

		// Scrollable grid
		this._scrollView = new St.ScrollView({
			style_class: 'emoji-grid-scroll',
			hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.AUTOMATIC,
			overlay_scrollbars: true,
			x_expand: true,
			y_expand: true,
			min_height: 0,
		});
		this.add_child(this._scrollView);

		this._gridBox = new St.BoxLayout({
			style_class: 'emoji-grid-content',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		this._scrollView.child = this._gridBox;
		this._scrollView.vadjustment.connect('notify::value', () => this.fillViewport());

		// Footer status line
		const statusBar = new St.BoxLayout({
			style_class: 'emoji-picker-status',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			clip_to_allocation: true,
		});
		this.add_child(statusBar);
		this._statusBar = statusBar;

		this._statusLabel = new St.Label({
			style_class: 'emoji-picker-status-name',
			text: ' ',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._statusLabel.clutter_text.single_line_mode = true;
		this._statusLabel.clutter_text.line_wrap = false;
		this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		statusBar.add_child(this._statusLabel);
		this._statusLabel.connect('notify::text', label => this.onStatus?.(label.text));

		this._hintLabel = new St.Label({
			style_class: 'emoji-picker-status-hint',
			text: _('Click: Paste · Shift/Right: Copy'),
			y_align: Clutter.ActorAlign.CENTER,
		});
		statusBar.add_child(this._hintLabel);

		this.ext.settings.connectObject(
			'changed::emoji-skin-tone',
			() => {
				const tone = this.ext.settings.get_int('emoji-skin-tone');
				if (tone !== this._skinTone) {
					this._skinTone = tone;
					this._categoryTotal = null;
					this._skinToneButton.label = SKIN_TONE_LABELS[tone] ?? SKIN_TONE_LABELS[0];
					if (this._mode === 'emoji' && this.mapped) {
						this.refresh();
					}
				}
			},
			this,
		);

		this._categoriesBar = this.createCategories();
	}

	private setSkinTone(tone: number): void {
		const clamped = Math.max(0, Math.min(5, tone));
		this._skinTone = clamped;
		this._skinToneButton.label = SKIN_TONE_LABELS[clamped] ?? SKIN_TONE_LABELS[0];
		this._statusLabel.text = this._skinToneNames[clamped] ?? '';
		this.ext.settings.set_int('emoji-skin-tone', clamped);
		if (this._mode === 'emoji') {
			this.refresh();
		}
	}

	private getColumns(): number {
		if (this._mode === 'emoji') {
			return this._orientation === Clutter.Orientation.HORIZONTAL ? 10 : 6;
		}
		return this._orientation === Clutter.Orientation.HORIZONTAL ? 4 : 2;
	}

	setEmbedded(embedded: boolean) {
		if (this._statusBar.visible === embedded) this._categoryTotal = null;
		this._statusBar.visible = !embedded;
	}

	get categoryName(): string {
		const categories = this._mode === 'emoji' ? this._emojiCategories : this._kaomojiCategories;
		return categories.find(cat => cat.id === this._category)?.tooltip ?? '';
	}

	public setMode(mode: PickerMode, query: string, browse = false): void {
		this._query = query;
		if (this._mode === mode && !browse) {
			// Recents and searches depend on usage. Only fixed categories can resume unchanged.
			if (!query && this._categoryTotal !== null && this.ext.clipboardDialog?.embedded && this.ext.bunWorker?.isAvailable) {
				this._scrollView.vadjustment.value = 0;
				const previous = this._statusLabel.text;
				this.describeCell(0);
				if (previous === this._statusLabel.text) this.onStatus?.(previous);
				this.emit('results-changed', this._items.length, this._categoryTotal);
				return;
			}
			this.refresh();
			return;
		}
		const changed = this._mode !== mode;
		this._mode = mode;
		this._category = browse && mode === 'emoji' ? '0' : 'recent';
		if (changed) {
			this._categoriesBar.hide();
			const previous = this._categoriesBar;
			this._categoriesBar = this._otherCategories ?? this.createCategories();
			this._otherCategories = previous;
			this._categoriesBar.show();
			this._skinToneButton.visible = mode === 'emoji';
		}
		this.syncCategoryButtons();
		this.refresh();
	}

	public setQuery(query: string): void {
		if (this._query === query) return;
		this._query = query;
		this.refresh();
	}

	public hidePicker(): void {
		this.visible = false;
		this._querySeq++;
	}

	public setOrientation(orientation: Clutter.Orientation): void {
		if (this._orientation === orientation) return;
		this._orientation = orientation;
		this._categoryTotal = null;
		if (orientation === Clutter.Orientation.VERTICAL) {
			this.add_style_class_name('vertical');
			this.remove_style_class_name('horizontal');
		} else {
			this.add_style_class_name('horizontal');
			this.remove_style_class_name('vertical');
		}
		if (this.mapped) this.renderGrid();
	}

	public focusFirst(): boolean {
		const first = this._cellButtons[0];
		if (!first) return false;
		first.grab_key_focus();
		this.scrollToCell(first);
		return true;
	}

	public async activateFirst(): Promise<void> {
		const copy = Clutter.get_current_event()?.has_shift_modifier() ?? false;
		const seq = this._querySeq;
		await this._pendingQuery;
		if (this._destroyed || seq !== this._querySeq || !this.mapped || !this.ext.clipboardDialog?.opened) return;
		const first = this._items[0];
		if (!first) return;
		this.emit('item-picked', first.char, first.baseChar, first.kind, copy);
	}

	private createCategories(): St.BoxLayout {
		const bar = new St.BoxLayout({
			style_class: 'emoji-categories-bar',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._topBar.insert_child_at_index(bar, 0);
		const categories = this._mode === 'emoji' ? this._emojiCategories : this._kaomojiCategories;

		for (const cat of categories) {
			const btn = new St.Button({
				style_class: 'emoji-category-button',
				accessible_name: cat.tooltip,
				child: new St.Icon({ gicon: outlineIcon(this.ext, cat.icon), icon_size: 18 }),
				x_expand: true,
				can_focus: true,
				toggle_mode: true,
				checked: cat.id === this._category,
			});
			btn.connect('clicked', () => {
				this._category = cat.id;
				this.syncCategoryButtons();
				this.onCategory?.(cat.tooltip);
				this.refresh();
			});
			const describe = () => { this._statusLabel.text = cat.tooltip; };
			btn.connect('notify::hover', () => {
				if (btn.hover) describe();
			});
			btn.connect('key-focus-in', describe);
			bar.add_child(btn);
		}
		return bar;
	}

	private syncCategoryButtons(): void {
		const categories = this._mode === 'emoji' ? this._emojiCategories : this._kaomojiCategories;
		const children = this._categoriesBar.get_children();
		for (let i = 0; i < children.length && i < categories.length; i++) {
			const btn = children[i] as St.Button;
			btn.checked = categories[i]!.id === this._category;
		}
	}

	public refresh(): void {
		const seq = ++this._querySeq;
		this._categoryTotal = null;

		if (!this.ext.bunWorker?.isAvailable) {
			this._items = [];
			this.renderMessage(_('Emoji picker requires the Bun worker.'));
			this.emit('results-changed', 0, 0);
			return;
		}

		const limit = this._query.trim().length > 0 ? 120 : this._mode === 'emoji' ? 240 : 120;
		this._pendingQuery = this.ext.bunWorker
			.queryEmojis({
				mode: this._mode,
				category: this._category,
				query: this._query,
				skinTone: this._skinTone,
				limit,
			})
			.then(({ items, total }) => {
				if (this._destroyed || seq !== this._querySeq) return;
				this._items = items;
				this.renderGrid();
				if (!this._query && this._category !== 'recent' && items.length) this._categoryTotal = total;
				this.emit('results-changed', items.length, total);
			})
			.catch((err: unknown) => {
				if (this._destroyed || seq !== this._querySeq) return;
				this.ext.logger.error(err);
				this._items = [];
				this.renderMessage(_('Failed to load emojis.'));
				this.emit('results-changed', 0, 0);
			});
	}

	private clearCopiedTimers(): void {
		for (const id of this._copiedTimers) {
			GLib.source_remove(id);
		}
		this._copiedTimers = [];
	}

	private renderMessage(message: string): void {
		this.clearCopiedTimers();
		this._gridColumns = 0;
		this._cellButtons = [];
		this._gridBox.destroy_all_children();
		this._statusLabel.text = '';
		this._gridBox.add_child(
			new St.Label({
				style_class: 'emoji-picker-empty',
				text: message,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				x_expand: true,
				y_expand: true,
			}),
		);
	}

	private describeCell(index: number) {
		const item = this._items[index];
		if (!item) return;
		const name = item.esName && item.esName !== item.name ? `${item.name} · ${item.esName}` : item.name;
		this._statusLabel.text = `${item.char}  ${name}`;
	}

	private renderGrid(): void {
		const previousColumns = this._gridColumns;
		this._gridColumns = 0;
		this._scrollView.vadjustment.value = 0;

		if (this._items.length === 0) {
			this.renderMessage(this._query.trim().length > 0 ? _('No matches found.') : _('No recent items yet.'));
			return;
		}

		const cols = this.getColumns();
		const isEmoji = this._mode === 'emoji';
		const lazy = isEmoji && !!this.ext.clipboardDialog?.embedded;
		const reuse = previousColumns === cols && this._gridBox.layout_manager.homogeneous === lazy;
		this._gridBox.layout_manager.homogeneous = lazy;
		this.clearCopiedTimers();
		/* Keep complete rows and their input handlers when a query changes. */
		const previous = this._cellButtons.length;
		const initial = lazy ? Math.min(this._items.length, 8 * cols) : this._items.length;
		const common = reuse ? Math.min(previous, initial) : 0;
		const kept = previous === this._items.length ? common : common - common % cols;
		this._gridColumns = cols;
		while (this._gridBox.get_n_children() > Math.ceil(kept / cols))
			this._gridBox.get_last_child()!.destroy();
		this._cellButtons.length = kept;
		for (let i = 0; i < kept; i++) {
			const btn = this._cellButtons[i]!;
			const glyph = this._items[i]!.char;
			if (btn.label !== glyph) btn.label = glyph;
			btn.remove_style_class_name('copied');
		}
		this.describeCell(0);

		for (let i = kept; i < this._items.length; i += cols) {
			const row = new St.BoxLayout({
				style_class: isEmoji ? 'emoji-grid-row' : 'emoji-grid-row kaomoji-row',
				x_expand: true,
				layout_manager: new Clutter.BoxLayout({ homogeneous: true }),
			});

			this._gridBox.add_child(row);
			if (i < initial) this.fillRow(i / cols);
		}

		this._gridBox.remove_all_transitions();
		if (this.ext.clipboardDialog?.embedded) {
			this._gridBox.opacity = 255;
			return;
		}
		this._gridBox.opacity = 140;
		this._gridBox.ease({
			opacity: 255,
			duration: 130,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});
	}

	// Empty homogeneous rows reserve the full scroll range before their glyphs are needed.
	private fillViewport(): void {
		if (!this._gridColumns || !this._gridBox.layout_manager.homogeneous || !this.mapped) return;
		const { value, upper, page_size } = this._scrollView.vadjustment;
		const rows = this._gridBox.get_n_children();
		if (!upper || !rows || !page_size) return;
		const pitch = upper / rows;
		const end = Math.min(rows, Math.ceil((value + page_size) / pitch) + 1);
		for (let r = Math.max(0, Math.floor(value / pitch) - 1); r < end; r++) this.fillRow(r);
	}

	private fillRow(index: number): void {
		const cols = this._gridColumns;
		const i = index * cols;
		if (this._cellButtons[i]) return;
		const row = this._gridBox.get_child_at_index(index)!;
		const isEmoji = this._items[i]!.kind === 'emoji';
		for (let c = 0; c < cols; c++) {
			const idx = i + c;
			const item = this._items[idx];
			if (!item) {
				row.add_child(new St.Widget({ x_expand: true }));
				continue;
			}

			const btn = new St.Button({
				style_class: isEmoji ? 'emoji-cell' : 'kaomoji-cell',
				label: item.char,
				can_focus: true,
				x_expand: true,
				button_mask: ButtonMask.PRIMARY | ButtonMask.SECONDARY,
			});

			btn.connect('notify::hover', () => {
				if (btn.hover) this.describeCell(idx);
			});
			btn.connect('key-focus-in', () => {
				this.describeCell(idx);
				this.scrollToCell(btn);
			});

			btn.connect('clicked', (_src, button: number) => {
				const [, , mods] = global.get_pointer();
				const shiftHeld = (mods & Clutter.ModifierType.SHIFT_MASK) !== 0;
				const keepOpen = button === Clutter.BUTTON_SECONDARY || shiftHeld;
				this.triggerPick(this._items[idx]!, btn, keepOpen);
			});

			btn.connect('key-press-event', (_src, event: Clutter.Event) => {
				return this.handleCellKeyPress(idx, cols, this._items[idx]!, btn, event);
			});

			row.add_child(btn);
			this._cellButtons[idx] = btn;
		}
	}

	private triggerPick(item: EmojiResultItem, btn: St.Button, keepOpen: boolean): void {
		this.emit('item-picked', item.char, item.baseChar, item.kind, keepOpen);
		if (keepOpen) {
			btn.add_style_class_name('copied');
			this._statusLabel.text = `${item.char}  ${_('Copied')}`;
			const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
				this._copiedTimers = this._copiedTimers.filter((t) => t !== timerId);
				if (!this._destroyed) {
					btn.remove_style_class_name('copied');
				}
				return GLib.SOURCE_REMOVE;
			});
			this._copiedTimers.push(timerId);
		}
	}

	private handleCellKeyPress(
		index: number,
		cols: number,
		item: EmojiResultItem,
		btn: St.Button,
		event: Clutter.Event,
	): boolean {
		const key = event.get_key_symbol();
		const count = this._items.length;

		if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space) {
			const keepOpen = event.has_shift_modifier();
			this.triggerPick(item, btn, keepOpen);
			return Clutter.EVENT_STOP;
		}

		if (event.has_shift_modifier()) {
			return Clutter.EVENT_PROPAGATE;
		}

		let target = -1;
		if (key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left) {
			if (index > 0) target = index - 1;
		} else if (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) {
			if (index + 1 < count) target = index + 1;
		} else if (key === Clutter.KEY_Up || key === Clutter.KEY_KP_Up) {
			if (index < cols) {
				this.emit('focus-search');
				return Clutter.EVENT_STOP;
			}
			target = index - cols;
		} else if (key === Clutter.KEY_Down || key === Clutter.KEY_KP_Down) {
			if (index + cols < count) target = index + cols;
			else if (Math.floor(index / cols) < Math.floor((count - 1) / cols)) target = count - 1;
		} else if (key === Clutter.KEY_Home) {
			target = 0;
		} else if (key === Clutter.KEY_End) {
			target = count - 1;
		}

		if (target >= 0 && target < count) {
			this.fillRow(Math.floor(target / cols));
			const next = this._cellButtons[target]!;
			next.grab_key_focus();
			this.scrollToCell(next);
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	private scrollToCell(cell: St.Button): void {
		const row = cell.get_parent();
		if (!row) return;
		const box = row.get_allocation_box();
		const adj = this._scrollView.vadjustment;
		const top = box.y1;
		const bottom = box.y2;
		if (top < adj.value) {
			adj.value = top;
		} else if (bottom > adj.value + adj.page_size) {
			adj.value = Math.max(0, bottom - adj.page_size);
		}
	}

	override destroy(): void {
		this._destroyed = true;
		this._querySeq++;
		this.clearCopiedTimers();
		this.ext.settings.disconnectObject(this);
		super.destroy();
	}
}
