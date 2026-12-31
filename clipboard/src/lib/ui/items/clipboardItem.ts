import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import type ClipboardService from '../../../service.js';
import { Color } from '../../common/color.js';
import { ItemType } from '../../common/constants.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { MiddleClickAction } from '../../common/settings.js';
import { ClipboardEntry } from '../../database/database.js';
import { ButtonMask } from '../../misc/compatibility.js';
import type { SearchSnippet } from '../../misc/searchParser.js';
import { Shortcut } from '../../misc/shortcuts.js';
import { ClipboardItemHeader } from './clipboardItemHeader.js';

@registerClass({
	Properties: {
		entry: GObject.ParamSpec.object('entry', null, null, GObject.ParamFlags.READABLE, ClipboardEntry),
	},
	Signals: {
		'activate': {},
		'activate-ctrl': {},
		'activate-action': { param_types: [GObject.TYPE_STRING] },
		'toggle-select': {},
		'edit': {},
		'preview': {},
		'open-menu': {},
	},
})
export class ClipboardItem extends St.Button {
	private _rowSnippet: SearchSnippet | null = null;
	private _protectPinned: boolean = true;
	private _protectTagged: boolean = true;
	private _middleClickAction: MiddleClickAction = MiddleClickAction.None;

	private _selectionIndex = 0;
	private _selectionBadge: St.Label | null = null;
	private _header: ClipboardItemHeader | null = null;
	private _thumbnail: Gio.Icon | null = null;

	constructor(
		protected ext: ClipboardService,
		readonly entry: ClipboardEntry,
		private readonly rowIcon: Icon,
		private readonly rowTitle: string,
	) {
		super({
			style_class: `clipboard-item ${entry.type.toLowerCase()}-item`,
			button_mask: ButtonMask.PRIMARY | ButtonMask.SECONDARY,
			x_expand: true,
			y_expand: false,
			track_hover: true,
			can_focus: true,
		});

		this.ext.settings.connectObject(
			'changed::protect-pinned', this.updateProtection.bind(this),
			'changed::protect-tagged', this.updateProtection.bind(this),
			'changed::middle-click-action', this.updateMiddleClickAction.bind(this),
			'changed::header-controls-visibility', this.updateHeader.bind(this),
			this);
		entry.connectObject('notify::content', () => {
			if (this._thumbnail) {
				const file = Gio.File.new_for_uri(entry.content);
				this._thumbnail = file.is_native() ? new Gio.FileIcon({ file }) : null;
			}
			this.updateSummary();
		}, this);
		this.connect('notify::hover', () => this._header?.setHovered(this.hover));
		this.connect('key-focus-in', () => this.restoreContent());
		this.updateMiddleClickAction();
		this.restoreContent();
	}

	// Keep the focusable button in the list so navigation and preview references stay valid.
	public releaseContent(height: number) {
		const focus = global.stage.get_key_focus();
		if (!this._header || this._header.isEditing || this.hover || (focus && this.contains(focus)) ||
			this.has_style_pseudo_class('previewing')) return;
		this.height = height;
		this._thumbnail = null;
		this._header = null;
		this._selectionBadge = null;
		this.child?.destroy();
	}

	public restoreContent() {
		if (this._header) return;
		const entry = this.entry;
		this.height = -1;
		const wrapper = new St.Widget({
			x_expand: true,
			y_expand: true,
			layout_manager: new Clutter.BinLayout(),
		});
		this.set_child(wrapper);

		const box = new St.Widget({
			style_class: 'clipboard-item-box',
			x_expand: true,
			y_expand: true,
			layout_manager: new Clutter.BoxLayout({ orientation: Clutter.Orientation.VERTICAL }),
		});
		wrapper.add_child(box);

		this._header = new ClipboardItemHeader(this.ext, this.rowIcon, this.rowTitle);
		box.add_child(this._header);

		// Bind properties
		entry.bind_property(
			'pinned',
			this._header,
			'pinned',
			GObject.BindingFlags.BIDIRECTIONAL | GObject.BindingFlags.SYNC_CREATE,
		);
		entry.bind_property('datetime', this._header, 'datetime', GObject.BindingFlags.SYNC_CREATE);
		entry.bind_property('tag', this._header, 'tag', GObject.BindingFlags.SYNC_CREATE);
		entry.bind_property(
			'title',
			this._header,
			'custom-title',
			GObject.BindingFlags.BIDIRECTIONAL | GObject.BindingFlags.SYNC_CREATE,
		);

		this.ext.shortcutsManager?.bind_property(
			'shift',
			this._header,
			'force-delete',
			GObject.BindingFlags.SYNC_CREATE,
		);

		this.updateSummary();
		this.updateProtection();
		this.updateHeader();
		this.setSelectionIndex(this._selectionIndex);
		this._header.setHovered(this.hover);

		// Connect signals
		this._header.connect('delete', () => this.forceDelete());
		this._header.connect('open-menu', () => this.emit('open-menu'));
		this._header.connect('editing-finished', () => this.grab_key_focus());
	}

	public setSelectionIndex(index: number): void {
		if (index === this._selectionIndex && this._header &&
			(index > 0 ? this._selectionBadge !== null : !this.has_style_class_name('batch-selected'))) return;
		this._selectionIndex = index;
		if (!this._header) return;
		if (index > 0) {
			if (!this._selectionBadge) {
				this._selectionBadge = new St.Label({
					style_class: 'clipboard-item-selection-badge',
					x_align: Clutter.ActorAlign.END,
					y_align: Clutter.ActorAlign.START,
					x_expand: true,
					y_expand: true,
				});
				this.child!.add_child(this._selectionBadge);
			}
			this._selectionBadge.text = String(index);
			this._selectionBadge.visible = true;
			this.add_style_class_name('batch-selected');
		} else if (this.has_style_class_name('batch-selected')) {
			if (this._selectionBadge) this._selectionBadge.visible = false;
			this.remove_style_class_name('batch-selected');
		}
	}

	setResultSnippet(snippet: SearchSnippet | null) {
		if (this._rowSnippet === snippet) return;
		this._rowSnippet = snippet;
		this.updateSummary();
	}

	public setThumbnail(icon: Gio.Icon | null) {
		if (!this._header || this._thumbnail === icon || (icon && this._thumbnail?.equal(icon))) return;
		this._thumbnail = icon;
		this.updateSummary();
	}

	private updateSummary() {
		if (!this._header) return;
		let text = this._rowSnippet?.text ?? this.entry.content;
		if (this.entry.type === ItemType.Image) {
			text = this._rowSnippet?.text ?? '';
		} else if (this.entry.type === ItemType.File || this.entry.type === ItemType.Files) {
			text = text.split('\n', 4).map(uri => Gio.File.new_for_uri(uri).get_basename() ?? uri).join(', ');
		}
		const color = this.entry.type === ItemType.Color ? Color.parse(this.entry.content.trim())?.hex().toString() : undefined;
		this._header.setSummary(text.slice(0, 256).replace(/\s+/g, ' ').trim(), this._thumbnail ?? undefined, color);
	}

	private updateProtection() {
		this._protectPinned = this.ext.settings.get_boolean('protect-pinned');
		this._protectTagged = this.ext.settings.get_boolean('protect-tagged');
		if (!this._header) return;
		this._header.protectPinned = this._protectPinned;
		this._header.protectTagged = this._protectTagged;
	}

	private updateMiddleClickAction() {
		this._middleClickAction = this.ext.settings.get_enum('middle-click-action');
		if (this._middleClickAction === MiddleClickAction.None) {
			this.button_mask &= ~ButtonMask.MIDDLE;
		} else {
			this.button_mask |= ButtonMask.MIDDLE;
		}
	}

	private updateHeader() {
		if (!this._header) return;
		this._header.headerVisible = true;
		this._header.showTitle = true;
		this._header.controlsVisibility = this.ext.settings.get_enum('header-controls-visibility');
	}

	get canDelete() {
		return !(this._protectPinned && this.entry.pinned) && !(this._protectTagged && this.entry.tag);
	}

	public delete() {
		if (this.canDelete) {
			this.entry.emit('delete');
		}
	}

	private forceDelete() {
		this.entry.emit('delete');
	}

	public activatePrimary(control: boolean, shift: boolean): void {
		if (this._header?.isEditing) return;
		if (control) this.emit('activate-ctrl');
		else if (shift) this.emit('toggle-select');
		else this.emit('activate');
	}

	override vfunc_clicked(clicked_button: number): void {
		// Don't activate while editing the title
		if (this._header?.isEditing) return;

		if (clicked_button === 1) {
			const event = Clutter.get_current_event();
			if (!this.has_style_pseudo_class('previewing') &&
				!event.has_control_modifier() && !event.has_shift_modifier()) {
				this.grab_key_focus();
				return;
			}
			this.activatePrimary(event.has_control_modifier(), event.has_shift_modifier());
		} else if (clicked_button === 2) {
			if (this._middleClickAction === MiddleClickAction.Pin) {
				this.entry.pinned = !this.entry.pinned;
			} else if (this._middleClickAction === MiddleClickAction.Delete) {
				const event = Clutter.get_current_event();
				if (event.has_shift_modifier()) {
					this.forceDelete();
				} else {
					this.delete();
				}
			}
		} else if (clicked_button === 3) {
			this.emit('open-menu');
			this.fake_release();
		}
	}

	override vfunc_key_press_event(event: Clutter.Event): boolean {
		const key = event.get_key_symbol();
		const action = this.ext.shortcutsManager?.getShortcutForKeyBinding(key, event.get_state());

		const shiftState = event.get_state() & ~Clutter.ModifierType.SHIFT_MASK;
		const shiftAction = this.ext.shortcutsManager?.getShortcutForKeyBinding(key, shiftState);

		// Pin
		if (action === Shortcut.Pin) {
			this.entry.pinned = !this.entry.pinned;
			return Clutter.EVENT_STOP;
		}

		// Delete
		if (action === Shortcut.Delete) {
			this.delete();
			return Clutter.EVENT_STOP;
		}

		// Force Delete
		if (shiftAction === Shortcut.Delete) {
			this.forceDelete();
			return Clutter.EVENT_STOP;
		}

		// Edit
		if (action === Shortcut.Edit) {
			this.emit('edit');
			return Clutter.EVENT_STOP;
		}

		// Quick preview (Ctrl+P)
		if (event.has_control_modifier() && (key === Clutter.KEY_p || key === Clutter.KEY_P)) {
			this.emit('preview');
			return Clutter.EVENT_STOP;
		}

		// Toggle multi-select (Shift+Enter / Shift+Space)
		if (
			event.has_shift_modifier() &&
			!event.has_control_modifier() &&
			(key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space)
		) {
			this.emit('toggle-select');
			return Clutter.EVENT_STOP;
		}

		// Edit Title
		if (action === Shortcut.EditTitle) {
			this._header?.startEditing();
			return Clutter.EVENT_STOP;
		}

		// Menu
		if (action === Shortcut.Menu) {
			this.emit('open-menu');
			return Clutter.EVENT_STOP;
		}

		// Action
		const actionId = this.ext.shortcutsManager?.getActionForKeyBinding(key, event.get_state());
		if (actionId) this.emit('activate-action', actionId);

		return super.vfunc_key_press_event(event);
	}

	override destroy() {
		this.ext.settings.disconnectObject(this);

		super.destroy();
	}
}
