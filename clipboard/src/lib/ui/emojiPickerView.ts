import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../service.js';
import { registerClass } from '../common/gjs.js';
import { outlineIcon } from '../common/icons.js';
import type { EmojiResultItem, PickerMode } from '../misc/workerProtocol.js';
import { ButtonMask } from '../misc/compatibility.js';

const INITIAL_EMOJI_ROWS = 8;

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
	private readonly _topBar: St.BoxLayout;
	private _categoriesBar: St.BoxLayout;
	private _otherCategories: St.BoxLayout | null = null;
	private readonly _skinToneButton: St.Button;
	private readonly _scrollView: St.ScrollView;
	private readonly _gridBox: St.BoxLayout;

	private readonly _emojiCategories: readonly CategoryDef[];
	private readonly _kaomojiCategories: readonly CategoryDef[];
	private readonly _skinToneNames: readonly string[];

	private _mode: PickerMode = 'emoji';
	private _category: string = 'recent';
	private _query: string = '';
	private _skinTone: number = 0;

	private _items: EmojiResultItem[] = [];
	private _cellButtons: St.Button[] = [];
	private _tabCell = 0;
	private _gridColumns = 0;
	private _querySeq: number = 0;
	private _categoryTotal: number | null = null;
	private _pendingQuery?: Promise<void>;
	private _copiedTimers: number[] = [];
	private _trimTimeoutId = 0;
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
				this.onStatus?.(this._skinToneNames[this._skinTone] ?? '');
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
			y_align: Clutter.ActorAlign.START,
		});
		this._scrollView.child = this._gridBox;
		this._scrollView.vadjustment.connect('notify::value', () => this.fillViewport());
		this.connect('notify::mapped', () => {
			this.cancelTrim();
			if (this.mapped || this._destroyed || !this._gridBox.layout_manager.homogeneous ||
				this._cellButtons.length <= INITIAL_EMOJI_ROWS * this._gridColumns) return;

			// Keep the grid intact during quick switches and the copy confirmation.
			this._trimTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 1200, () => {
				this._trimTimeoutId = 0;
				this.trimHiddenRows();
				return GLib.SOURCE_REMOVE;
			});
		});
		this.connect('destroy', () => {
			this._destroyed = true;
			this._querySeq++;
			this.cancelTrim();
			this.clearCopiedTimers();
			this.ext.settings.disconnectObject(this);
		});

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
		this.onStatus?.(this._skinToneNames[clamped] ?? '');
		this.ext.settings.set_int('emoji-skin-tone', clamped);
		if (this._mode === 'emoji') {
			this.refresh();
		}
	}

	private getColumns(): number {
		return this._mode === 'emoji' ? 10 : 4;
	}

	get categoryName(): string {
		const categories = this._mode === 'emoji' ? this._emojiCategories : this._kaomojiCategories;
		return categories.find(cat => cat.id === this._category)?.tooltip ?? '';
	}

	public setMode(mode: PickerMode, query: string, browse = false): void {
		this._query = query;
		if (this._mode === mode && !browse) {
			// Recents and searches depend on usage. Only fixed categories can resume unchanged.
			if (!query && this._categoryTotal !== null && this.ext.workerClient?.isAvailable) {
				this.restoreCategoryGrid();
				this._scrollView.vadjustment.value = 0;
				this.describeCell(0);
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

	public focusFirst(): boolean {
		const first = this._cellButtons[0];
		if (!first) return false;
		first.can_focus = true;
		if (first.has_key_focus()) this.scrollToCell(first);
		else first.grab_key_focus();
		return true;
	}

	public cycleCategory(direction: 1 | -1): void {
		const categories = this._mode === 'emoji' ? this._emojiCategories : this._kaomojiCategories;
		const index = categories.findIndex(category => category.id === this._category);
		this.selectCategory(categories[(index + direction + categories.length) % categories.length]!);
	}

	private selectCategory(category: CategoryDef) {
		this._category = category.id;
		this.syncCategoryButtons();
		this.onCategory?.(category.tooltip);
		this.refresh();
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
				can_focus: cat.id === this._category,
				toggle_mode: true,
				checked: cat.id === this._category,
			});
			btn.connect('clicked', () => this.selectCategory(cat));
			const describe = () => { this.onStatus?.(cat.tooltip); };
			btn.connect('notify::hover', () => {
				if (btn.hover) describe();
			});
			btn.connect('key-focus-in', describe);
			btn.connect('key-press-event', (_button, event: Clutter.Event) => {
				const key = event.get_key_symbol();
				const index = categories.indexOf(cat);
				let next = -1;
				if (key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left) next = (index + categories.length - 1) % categories.length;
				else if (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) next = (index + 1) % categories.length;
				else if (key === Clutter.KEY_Home) next = 0;
				else if (key === Clutter.KEY_End) next = categories.length - 1;
				if (next < 0 || event.has_control_modifier() || event.has_shift_modifier()) return Clutter.EVENT_PROPAGATE;
				btn.can_focus = false;
				const target = bar.get_child_at_index(next) as St.Button;
				target.can_focus = true;
				target.grab_key_focus();
				return Clutter.EVENT_STOP;
			});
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
			btn.can_focus = btn.checked;
		}
	}

	public refresh(): void {
		const seq = ++this._querySeq;
		this._categoryTotal = null;

		if (!this.ext.workerClient?.isAvailable) {
			this._items = [];
			this.renderMessage(_('Emoji picker requires the clipboard worker.'));
			this.emit('results-changed', 0, 0);
			return;
		}

		const limit = this._query.trim().length > 0 ? 120 : this._mode === 'emoji' ? 240 : 120;
		this._pendingQuery = this.ext.workerClient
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

	private cancelTrim(): void {
		if (!this._trimTimeoutId) return;
		GLib.source_remove(this._trimTimeoutId);
		this._trimTimeoutId = 0;
	}

	private trimHiddenRows(): void {
		if (this.mapped || !this._gridColumns || !this._gridBox.layout_manager.homogeneous) return;
		const retained = INITIAL_EMOJI_ROWS * this._gridColumns;
		for (let row = INITIAL_EMOJI_ROWS; row * this._gridColumns < this._cellButtons.length; row++)
			this._gridBox.get_child_at_index(row)!.destroy_all_children();
		this._cellButtons.length = Math.min(this._cellButtons.length, retained);
		this.resetTabCell();
	}

	public releaseGrid(): void {
		// Keep category selection and the toolbar ready for the next open.
		this._querySeq++;
		delete this._pendingQuery;
		if (this._categoryTotal === null) this._items = [];
		this.cancelTrim();
		this.clearGrid();
	}

	public restoreCategoryGrid(): void {
		if (this._categoryTotal !== null && !this._gridColumns) this.renderGrid();
	}

	private clearGrid(): void {
		this.clearCopiedTimers();
		this._gridColumns = 0;
		this._cellButtons = [];
		this._tabCell = 0;
		this._gridBox.destroy_all_children();
	}

	private resetTabCell(): void {
		if (this._cellButtons[this._tabCell]) return;
		this._tabCell = 0;
		if (this._cellButtons[0]) this._cellButtons[0].can_focus = true;
	}

	private renderMessage(message: string): void {
		this.clearGrid();
		this.onStatus?.('');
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
		this.onStatus?.(`${item.char}  ${name}`);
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
		const lazy = isEmoji;
		const reuse = previousColumns === cols && this._gridBox.layout_manager.homogeneous === lazy;
		this._gridBox.layout_manager.homogeneous = lazy;
		this.clearCopiedTimers();
		/* Keep complete rows and their input handlers when a query changes. */
		const previous = this._cellButtons.length;
		const initial = lazy ? Math.min(this._items.length, INITIAL_EMOJI_ROWS * cols) : this._items.length;
		const common = reuse ? Math.min(previous, initial) : 0;
		const kept = previous === this._items.length ? common : common - common % cols;
		this._gridColumns = cols;
		const rowCount = Math.ceil(this._items.length / cols);
		if (!reuse) this._gridBox.destroy_all_children();
		while (this._gridBox.get_n_children() > rowCount)
			this._gridBox.get_last_child()!.destroy();
		const populatedRows = reuse ? Math.min(rowCount, Math.ceil(previous / cols)) : 0;
		for (let row = Math.ceil(kept / cols); row < populatedRows; row++) {
			const actor = this._gridBox.get_child_at_index(row)!;
			if (actor.get_n_children()) actor.destroy_all_children();
		}
		this._cellButtons.length = kept;
		this.resetTabCell();
		for (let i = 0; i < kept; i++) {
			const btn = this._cellButtons[i]!;
			const glyph = this._items[i]!.char;
			if (btn.label !== glyph) btn.label = glyph;
			btn.remove_style_class_name('copied');
		}
		this.describeCell(0);

		for (let rowIndex = this._gridBox.get_n_children(); rowIndex < rowCount; rowIndex++) {
			const row = new St.BoxLayout({
				style_class: isEmoji ? 'emoji-grid-row' : 'emoji-grid-row kaomoji-row',
				x_expand: true,
				layout_manager: new Clutter.BoxLayout({ homogeneous: true }),
			});

			this._gridBox.add_child(row);
		}
		for (let i = kept; i < initial; i += cols) this.fillRow(i / cols);

		this._gridBox.remove_all_transitions();
		this._gridBox.opacity = 255;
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
				can_focus: idx === 0,
				x_expand: true,
				button_mask: ButtonMask.PRIMARY | ButtonMask.SECONDARY,
			});

			btn.connect('notify::hover', () => {
				if (btn.hover) this.describeCell(idx);
			});
			btn.connect('key-focus-in', () => {
				const previous = this._cellButtons[this._tabCell];
				if (previous && previous !== btn) previous.can_focus = false;
				this._tabCell = idx;
				btn.can_focus = true;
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
			this.onStatus?.(`${item.char}  ${_('Copied')}`);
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
			next.can_focus = true;
			if (next.has_key_focus()) this.scrollToCell(next);
			else next.grab_key_focus();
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
}
