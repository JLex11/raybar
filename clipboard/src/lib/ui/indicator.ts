import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { gettext as _, ngettext } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as animationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as CheckBox from 'resource:///org/gnome/shell/ui/checkBox.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import type ClipboardService from '../../service.js';
import { Color } from '../common/color.js';
import { ItemType } from '../common/constants.js';
import { registerClass } from '../common/gjs.js';
import { Icon, loadIcon } from '../common/icons.js';
import { ClipboardHistory, IndicatorDisplay } from '../common/settings.js';
import { ClipboardEntry, GroupMetadata } from '../database/database.js';
import { VERSION } from '../misc/compatibility.js';

@registerClass({
	Signals: {
		'clear-history': {
			param_types: [GObject.TYPE_INT],
		},
	},
})
export class ConfirmClearHistoryDialog extends ModalDialog.ModalDialog {
	constructor() {
		super();

		const content = new Dialog.MessageDialogContent({
			title: _('Clear Clipboard History?'),
			description: _('Are you sure you want to clear your clipboard history?'),
		});
		this.contentLayout.add_child(content);

		const checkbox = new CheckBox.CheckBox(_('Clear Pinned/Tagged Items'));
		content.add_child(checkbox);

		this.addButton({
			label: _('Cancel'),
			action: this.close.bind(this),
			default: true,
			key: Clutter.KEY_Escape,
		});

		this.addButton({
			label: _('Clear'),
			action: () => {
				this.emit(
					'clear-history',
					checkbox.checked ? ClipboardHistory.Clear : ClipboardHistory.KeepPinnedAndTagged,
				);
				this.close();
			},
		});
	}
}

@registerClass({
	Properties: {
		incognito: GObject.ParamSpec.boolean('incognito', null, null, GObject.ParamFlags.READWRITE, false),
	},
	Signals: {
		'open-dialog': {},
		'toggle-batch-copy': {},
		'clear-history': {
			param_types: [GObject.TYPE_INT],
		},
	},
})
export class ClipboardIndicator extends PanelMenu.Button {
	private _incognito: boolean = false;
	private _batchRecording: boolean = false;
	private _batchCount: number = 0;

	declare menu: PopupMenu.PopupMenu;
	private readonly _box: St.BoxLayout;
	private readonly _icon: St.Icon;
	private readonly _batchLabel: St.Label;
	private readonly _incognitoSwitch: PopupMenu.PopupSwitchMenuItem;
	private readonly _batchSwitch: PopupMenu.PopupSwitchMenuItem;
	private _previewWidget?: St.Widget;
	private _showContent = false;
	private _pendingPreview: (() => void) | null = null;

	constructor(private ext: ClipboardService) {
		super(0.5, ext.metadata.name, false);
		this.configurePanelMenuClickGesture();

		this._box = new St.BoxLayout({
			style_class: 'spotlight-indicator-box',
			orientation: Clutter.Orientation.HORIZONTAL,
		});
		this.add_child(this._box);

		this._icon = new St.Icon({
			gicon: loadIcon(ext, Icon.Clipboard),
			style_class: 'system-status-icon',
		});
		this._box.add_child(this._icon);

		this._batchLabel = new St.Label({
			style_class: 'spotlight-batch-indicator',
			y_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});
		this._box.add_child(this._batchLabel);

		this._incognitoSwitch = new PopupMenu.PopupSwitchMenuItem(_('Incognito Mode'), false);
		this.menu.addMenuItem(this._incognitoSwitch);

		this._batchSwitch = new PopupMenu.PopupSwitchMenuItem(_('Batch Copy Mode'), false);
		this._batchSwitch.connect('toggled', (_item, state: boolean) => {
			if (state !== this._batchRecording) {
				this.emit('toggle-batch-copy');
			}
		});
		this.menu.addMenuItem(this._batchSwitch);

		this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
		this.menu.addAction(_('Clear History'), () => this.confirmClearHistory());
		this.menu.addAction(_('Settings'), () => ext.openPreferences());

		// Add to panel
		Main.panel.addToStatusArea(ext.uuid, this, 1, 'right');

		// Bind properties
		this.ext.settings.connectObject(
			'changed::indicator-display',
			this.updateSettings.bind(this),
			'changed::incognito',
			this.updateSettings.bind(this),
			this,
		);

		this.bind_property('incognito', this._incognitoSwitch, 'state', GObject.BindingFlags.BIDIRECTIONAL);

		this.updateSettings();
	}

	private configurePanelMenuClickGesture() {
		if (VERSION < 50) return;

		this._clickGesture.set_required_button(Clutter.BUTTON_SECONDARY);
	}

	get incognito() {
		return this._incognito;
	}

	set incognito(value: boolean) {
		if (this._incognito === value) return;
		this._incognitoSwitch.state = value;
		this._incognito = value;
		this._icon.gicon = loadIcon(this.ext, value ? Icon.ClipboardDisabled : Icon.Clipboard);
		this.ext.settings.set_boolean('incognito', value);
		this.notify('incognito');
	}

	private set previewWidget(widget: St.Widget) {
		this._previewWidget?.destroy();
		this._previewWidget = widget;
		this._box.add_child(widget);
		this.updateSettings();
	}

	private updateSettings() {
		const indicatorDisplay = this.ext.settings.get_enum('indicator-display');
		const showContentIndicator =
			indicatorDisplay === IndicatorDisplay.ClipboardContentOnly ||
			indicatorDisplay === IndicatorDisplay.IconAndClipboardContent;
		this._showContent = showContentIndicator;
		if (showContentIndicator && this._pendingPreview) {
			const render = this._pendingPreview;
			this._pendingPreview = null;
			render();
		}
		const showIconIndicator =
			indicatorDisplay === IndicatorDisplay.IconOnly ||
			indicatorDisplay === IndicatorDisplay.IconAndClipboardContent ||
			(showContentIndicator && !this._previewWidget);

		this.visible = indicatorDisplay !== IndicatorDisplay.Hidden;
		this._icon.visible = showIconIndicator;
		if (this._previewWidget) this._previewWidget.visible = showContentIndicator;
		this.incognito = this.ext.settings.get_boolean('incognito');
	}

	toggleIncognito() {
		this.incognito = !this.incognito;
	}

	setBatchRecording(recording: boolean, count: number) {
		const increased = recording && count > this._batchCount;
		this._batchRecording = recording;
		this._batchCount = count;
		this._batchSwitch.setToggleState(recording);
		this._batchLabel.visible = recording;
		this._batchLabel.text = `● ${count}`;
		if (increased || (recording && count === 0)) {
			this.animate();
		}
	}

	animate() {
		if (this._icon.visible && this.ext.settings.get_boolean('wiggle-indicator')) {
			animationUtils.wiggle(this._icon, { offset: 2, duration: 65, wiggleCount: 3 });
		}
	}

	showEntry(entry: ClipboardEntry) {
		if (!this._showContent) {
			this._pendingPreview = () => this.showEntry(entry);
			return;
		}
		switch (entry.type) {
			case ItemType.Text:
			case ItemType.Code:
			case ItemType.Link:
			case ItemType.Character:
				this.showText(entry.content.split('\n')[0] ?? '');
				break;
			case ItemType.Image:
				this.showImageFile(Gio.File.new_for_uri(entry.content));
				break;
			case ItemType.File: {
				const file = Gio.File.new_for_uri(entry.content).get_basename();
				this.showText(file ?? '', true);
				break;
			}
			case ItemType.Files: {
				const n = entry.content.split('\n').length;
				this.showText(ngettext('%d File', '%d Files', n).format(n));
				break;
			}
			case ItemType.Color: {
				const color = Color.parse(entry.content)?.hex();
				if (!color) return;

				const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 32, 32);
				pixbuf.fill(parseInt(color.toString().padEnd(9, 'f').replace('#', '0x')));
				const [, buffer] = pixbuf.save_to_bufferv('png', null, null);
				this.showImageBytes(buffer);
				break;
			}
			case ItemType.Group: {
				const count = (entry.metadata as Partial<GroupMetadata> | null)?.items?.length ?? 0;
				this.showText(ngettext('%d Item (Group)', '%d Items (Group)', count).format(count));
				break;
			}
		}
	}

	showText(text: string, start: boolean = false) {
		if (!this._showContent) {
			this._pendingPreview = () => this.showText(text, start);
			return;
		}
		const label = new St.Label({
			style_class: 'indicator-label',
			y_align: Clutter.ActorAlign.CENTER,
			text,
		});
		label.clutter_text.ellipsize = start ? Pango.EllipsizeMode.START : Pango.EllipsizeMode.END;
		this.previewWidget = label;
	}

	showImageFile(file: Gio.File) {
		if (!file.query_exists(null)) return;
		this.previewWidget = new St.Icon({
			style_class: 'system-status-icon',
			gicon: Gio.FileIcon.new(file),
			y_align: Clutter.ActorAlign.CENTER,
		});
	}

	showImageBytes(bytes: Uint8Array) {
		if (!this._showContent) {
			this._pendingPreview = () => this.showImageBytes(bytes);
			return;
		}
		this.previewWidget = new St.Icon({
			style_class: 'system-status-icon',
			gicon: Gio.BytesIcon.new(bytes),
			y_align: Clutter.ActorAlign.CENTER,
		});
	}

	private confirmClearHistory() {
		const dialog = new ConfirmClearHistoryDialog();
		dialog.connect('clear-history', (_dialog, history) => this.emit('clear-history', history));
		dialog.open();
	}

	override vfunc_button_press_event(event: Clutter.Event): boolean {
		if (event.get_button() === Clutter.BUTTON_PRIMARY) {
			this.emit('open-dialog');
			return Clutter.EVENT_STOP;
		}

		if (event.get_button() === Clutter.BUTTON_MIDDLE) {
			this.ext.openPreferences();
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override vfunc_touch_event(event: Clutter.Event): boolean {
		if (event.type() === Clutter.EventType.TOUCH_BEGIN) {
			this.emit('open-dialog');
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override destroy() {
		this.ext.settings.disconnectObject(this);

		super.destroy();
	}
}
