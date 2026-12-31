import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { gettext as _, ngettext } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import type ClipboardService from '../../service.js';
import { ItemType, Tag, Tags } from '../common/constants.js';
import { registerClass } from '../common/gjs.js';
import { Icon, loadIcon, outlineIcon } from '../common/icons.js';
import { OpenClipboardDialogBehavior, Settings } from '../common/settings.js';
import { ClipboardEntry } from '../database/database.js';
import type { PickerMode } from '../misc/workerProtocol.js';
import { VERSION } from '../misc/compatibility.js';
import { Shortcut } from '../misc/shortcuts.js';
import { ClipboardScrollView } from './clipboardScrollView.js';
import { ClipboardItemMenu } from './components/clipboardItemMenu.js';
import { HistoryActions, HistoryAction } from './components/historyActions.js';
import { button, colors, label, renderPreview, reveal } from './components/historyPreview.js';
import { EmojiPickerView } from './emojiPickerView.js';
import { ConfirmClearHistoryDialog } from './indicator.js';
import { ClipboardItem } from './items/clipboardItem.js';
import { CodeItem } from './items/codeItem.js';
import { LinkItem } from './items/linkItem.js';
import { CollapsibleHeaderLayout } from './layout.js';
import { SearchEntry, SearchQuery } from './searchEntry.js';

const PRIMARY_CYCLE_MODIFIERS =
	Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.CONTROL_MASK;

@registerClass()
class IncognitoButton extends St.Button {
	private readonly _incognitoIcon: Gio.Icon;
	private readonly _incognitoDisabledIcon: Gio.Icon;
	private readonly _icon: St.Icon;

	constructor(
		private ext: ClipboardService,
		props: Partial<St.Button.ConstructorProps>,
	) {
		super({ ...props, toggle_mode: true, can_focus: true });

		this._incognitoIcon = loadIcon(ext, Icon.Incognito);
		this._incognitoDisabledIcon = loadIcon(ext, Icon.IncognitoDisabled);

		this._icon = new St.Icon({ gicon: this._incognitoDisabledIcon });
		this.child = this._icon;

		this.ext.settings.connectObject('changed::incognito', this.update.bind(this), this);
		this.connect('notify::checked', () => {
			this.ext.settings.set_boolean('incognito', this.checked);
			this.update();
		});
		this.update();
	}

	override destroy() {
		this.ext.settings.disconnectObject(this);
		super.destroy();
	}

	private update() {
		const incognito = this.ext.settings.get_boolean('incognito');
		this.checked = incognito;
		this._icon.gicon = incognito ? this._incognitoIcon : this._incognitoDisabledIcon;
	}
}

const OPERATOR_CHIPS: readonly { token: string; isActive: (query: SearchQuery) => boolean }[] = [
	{ token: 'type:code', isActive: (q) => q.parsed.type === ItemType.Code },
	{ token: 'type:image', isActive: (q) => q.parsed.type === ItemType.Image },
	{ token: 'type:link', isActive: (q) => q.parsed.type === ItemType.Link },
	{ token: 'lang:ts', isActive: (q) => q.parsed.lang === 'ts' || q.parsed.lang === 'typescript' },
	{ token: 'tag:red', isActive: (q) => q.parsed.tag === Tag.Red },
	{ token: 'pinned:true', isActive: (q) => q.parsed.pinned },
	{ token: '/regex/', isActive: (q) => q.parsed.regexes.length > 0 },
];

export type DialogMode = 'clipboard' | 'emoji' | 'kaomoji';

interface LauncherHost {
	width: number;
	height: number;
	collapse(duration: number): void;
	onClose(goBack: boolean): void;
}

const DIALOG_MODES: readonly DialogMode[] = ['clipboard', 'emoji', 'kaomoji'];

@registerClass({
	Signals: {
		'open-settings': {},
		'clear-history': {},
		'mode-changed': { param_types: [GObject.TYPE_STRING] },
	},
})
class ClipboardDialogHeader extends St.Widget {
	private readonly _headerLayout: CollapsibleHeaderLayout;
	private readonly _contentBox: St.BoxLayout;
	private readonly _chipsContainer: St.Widget;
	private readonly _chipsLayout: CollapsibleHeaderLayout;
	private readonly _chipsBar: St.BoxLayout;
	private readonly _chipButtons: { button: St.Button; isActive: (query: SearchQuery) => boolean }[] = [];
	private readonly _settingsButton: St.Button;
	private readonly _incognitoButton: St.Button;
	private readonly _modeSwitcher: St.BoxLayout;
	private readonly _clipboardModeButton: St.Button;
	private readonly _emojiModeButton: St.Button;
	private readonly _kaomojiModeButton: St.Button;
	private readonly _clearButton: St.Button;
	private readonly _composer = new St.BoxLayout({ style_class: 'spotlight-header' });
	private readonly _section = new St.Label({ style_class: 'spotlight-unified-section first', visible: false });
	private readonly _pickerIcon = new St.Icon({ icon_size: 18 });
	readonly filters = new St.Button({ style_class: 'spotlight-filter', can_focus: true, toggle_mode: true });
	readonly toolbar = new St.BoxLayout({ style_class: 'spotlight-action-bar picker-toolbar', visible: false });
	readonly status = new St.Label({ style_class: 'spotlight-action-status', x_expand: true, y_align: Clutter.ActorAlign.CENTER });
	readonly pickerHints = new St.BoxLayout({ style_class: 'spotlight-action-hint' });

	public readonly searchEntry: SearchEntry;

	private _chipsVisible: boolean = false;
	private _mode: DialogMode = 'clipboard';

	constructor(private ext: ClipboardService) {
		super({
			style_class: 'dialog-header',
			clip_to_allocation: true,
			x_expand: true,
		});

		this._headerLayout = new CollapsibleHeaderLayout();
		this._headerLayout.enableCollapse = false;
		this.layout_manager = this._headerLayout;

		this._contentBox = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		this.add_child(this._contentBox);

		// Start
		this._settingsButton = new St.Button({
			style_class: 'dialog-header-icon-button',
			child: new St.Icon({ gicon: loadIcon(ext, Icon.Settings) }),
			can_focus: true,
		});
		this._settingsButton.connect('clicked', () => this.emit('open-settings'));

		this._incognitoButton = new IncognitoButton(ext, { style_class: 'dialog-header-icon-button' });

		// Compact icon mode switcher (Clipboard | Emoji | Kaomoji)
		this._modeSwitcher = new St.BoxLayout({
			style_class: 'dialog-mode-switcher',
			y_align: Clutter.ActorAlign.CENTER,
		});

		this._clipboardModeButton = new St.Button({
			style_class: 'dialog-mode-button',
			toggle_mode: true,
			checked: true,
			can_focus: true,
			accessible_name: _('Clipboard'),
			child: new St.Icon({ gicon: loadIcon(ext, Icon.Clipboard) }),
		});
		this._clipboardModeButton.connect('clicked', () => this.emit('mode-changed', 'clipboard'));
		this._modeSwitcher.add_child(this._clipboardModeButton);

		this._emojiModeButton = new St.Button({
			style_class: 'dialog-mode-button',
			toggle_mode: true,
			checked: false,
			can_focus: true,
			accessible_name: _('Emojis'),
			child: new St.Icon({ gicon: outlineIcon(ext, 'smile') }),
		});
		this._emojiModeButton.connect('clicked', () => this.emit('mode-changed', 'emoji'));
		this._modeSwitcher.add_child(this._emojiModeButton);

		this._kaomojiModeButton = new St.Button({
			style_class: 'dialog-mode-button',
			toggle_mode: true,
			checked: false,
			can_focus: true,
			accessible_name: _('Kaomojis'),
			child: new St.Icon({ gicon: outlineIcon(ext, 'scan-face') }),
		});
		this._kaomojiModeButton.connect('clicked', () => this.emit('mode-changed', 'kaomoji'));
		this._modeSwitcher.add_child(this._kaomojiModeButton);

		// Center
		this.searchEntry = new SearchEntry(ext);
		this.searchEntry.connect('search', (_src, query: SearchQuery) => {
			this.updateChipStates(query);
		});

		// End
		this._clearButton = new St.Button({
			style_class: 'dialog-header-icon-button',
			accessible_name: _('Clear history'),
			child: new St.Icon({ gicon: loadIcon(ext, Icon.Delete) }),
			can_focus: true,
		});
		this._clearButton.connect('clicked', () => this.emit('clear-history'));
		this._contentBox.add_child(this._composer);
		this._composer.add_child(this._pickerIcon);
		this._composer.add_child(this.searchEntry);
		this._composer.add_child(this.filters);
		this._contentBox.add_child(this._section);
		this.filters.connect('notify::checked', () => this.updateChips());
		this.toolbar.add_child(this.status);
		const hints = this.pickerHints;
		hints.add_child(new St.Label({ text: _('Copy'), style_class: 'spotlight-action-hint-label', y_align: Clutter.ActorAlign.CENTER }));
		for (const text of ['Shift', '↵'])
			hints.add_child(new St.Label({ text, style_class: 'spotlight-kbd', y_align: Clutter.ActorAlign.CENTER }));
		this.toolbar.add_child(hints);
		this._settingsButton.accessible_name = _('Settings');
		this._incognitoButton.accessible_name = _('Incognito');

		// Operator chips bar
		this._chipsLayout = new CollapsibleHeaderLayout();
		this._chipsLayout.enableCollapse = true;
		this._chipsLayout.expansion = 0;

		this._chipsContainer = new St.Widget({
			layout_manager: this._chipsLayout,
			clip_to_allocation: true,
			x_expand: true,
			visible: false,
		});
		this._contentBox.add_child(this._chipsContainer);

		this._chipsBar = new St.BoxLayout({
			style_class: 'search-chips-bar',
			x_align: Clutter.ActorAlign.CENTER,
			x_expand: false,
			opacity: 0,
		});
		this._chipsContainer.add_child(this._chipsBar);

		for (const chip of OPERATOR_CHIPS) {
			const button = new St.Button({
				style_class: 'search-chip',
				label: chip.token,
				can_focus: true,
			});
			button.connect('clicked', () => {
				this.searchEntry.toggleOperatorToken(chip.token);
			});
			this._chipsBar.add_child(button);
			this._chipButtons.push({ button, isActive: chip.isActive });
		}

		this.toolbar.insert_child_at_index(this._modeSwitcher, 0);
		this.toolbar.add_child(this._settingsButton);
		this.toolbar.add_child(this._incognitoButton);
		this.toolbar.add_child(this._clearButton);
		this.setMode('clipboard');
		this.updateChipStates(this.searchEntry.searchQuery);
	}

	setSection(label: string) {
		const text = this.searchEntry.text ? _('Results') : label;
		if (this._section.text !== text) this._section.text = text;
	}

	public setMode(mode: DialogMode): void {
		this._mode = mode;
		this.filters.checked = false;
		this._section.visible = mode !== 'clipboard';
		this.filters.visible = mode === 'clipboard';
		if (this.filters.visible) this.filters.label = _(this.searchEntry.type || 'All') + '  ▾';
		else this._pickerIcon.gicon = outlineIcon(this.ext, mode === 'emoji' ? 'smile' : 'scan-face');
		this._pickerIcon.visible = mode !== 'clipboard';
		if (mode !== 'clipboard') this.status.text = mode === 'emoji' ? _('Emojis') : _('Kaomojis');
		this._clipboardModeButton.checked = mode === 'clipboard';
		this._emojiModeButton.checked = mode === 'emoji';
		this._kaomojiModeButton.checked = mode === 'kaomoji';
		this._clearButton.visible = mode === 'clipboard' && this._settingsButton.visible;

		if (mode === 'clipboard') {
			this.searchEntry.setPickerMode(false, _('Search clipboard history…'));
			this.updateChips();
		} else {
			const hint = mode === 'emoji' ? _('Search emojis (EN/ES)…') : _('Search kaomojis (EN/ES)…');
			this.searchEntry.setPickerMode(true, hint);
			this.updateChips();
		}
	}

	private updateChipStates(query: SearchQuery): void {
		for (const { button, isActive } of this._chipButtons) {
			const active = isActive(query);
			if (button.has_style_class_name('active') === active) continue;
			if (active) {
				button.add_style_class_name('active');
			} else {
				button.remove_style_class_name('active');
			}
		}
	}

	private updateChips(): void {
		const target = this._mode === 'clipboard' && this.filters.checked;
		// Closing the dialog can interrupt a collapse before its completion handler runs.
		const animate = this.mapped;
		if (target === this._chipsVisible && (animate || this._chipsContainer.visible === target)) return;
		this._chipsVisible = target;

		if (target) {
			this._chipsContainer.visible = true;
			if (animate) {
				this._chipsContainer.ease_property('@layout.expansion', 1, {
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					duration: 150,
				});
				this._chipsBar.ease({
					opacity: 255,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					duration: 150,
				});
			} else {
				this._chipsContainer.remove_all_transitions();
				this._chipsBar.remove_all_transitions();
				this._chipsLayout.expansion = 1;
				this._chipsBar.opacity = 255;
			}
			return;
		}

		if (animate && this._chipsContainer.visible) {
			this._chipsContainer.ease_property('@layout.expansion', 0, {
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				duration: 150,
				onComplete: () => {
					if (!this._chipsVisible) {
						this._chipsContainer.visible = false;
					}
				},
			});
			this._chipsBar.ease({
				opacity: 0,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				duration: 150,
			});
		} else {
			this._chipsContainer.remove_all_transitions();
			this._chipsBar.remove_all_transitions();
			this._chipsLayout.expansion = 0;
			this._chipsBar.opacity = 0;
			this._chipsContainer.visible = false;
		}
	}
}

@registerClass({
	Properties: {
		opened: GObject.ParamSpec.boolean('opened', null, null, GObject.ParamFlags.READABLE, false),
	},
	Signals: {
		'paste': { param_types: [GObject.TYPE_JSOBJECT] },
		'paste-batch': { param_types: [GObject.TYPE_JSOBJECT] },
		'group-batch': { param_types: [GObject.TYPE_JSOBJECT] },
		'modal-released': {},
		'clear-history': { param_types: [GObject.TYPE_INT] },
	},
})
export class ClipboardDialog extends Clutter.Actor {
	public beforeOpen?: (duration: number) => LauncherHost;
	private _launcher: LauncherHost | null = null;
	private _grab: Clutter.Grab | null = null;
	private _open: boolean = false;
	private _closing: boolean = false;
	private _quickCycling: boolean = false;
	private _cycleModifiers: number = 0;
	private _selectedEntries: ClipboardEntry[] = [];

	private readonly _dialog: St.BoxLayout;
	private readonly _header: ClipboardDialogHeader;
	private readonly _bodyContainer: St.BoxLayout;
	private readonly _scrollView: ClipboardScrollView;
	private readonly _list = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL,
		x_expand: true, y_expand: true, min_width: 0, clip_to_allocation: true });
	private readonly _heading = new St.BoxLayout({ style_class: 'history-heading' });
	private readonly _sectionName = label(_('Recent'), '', true);
	private readonly _count = label('');
	private readonly _card = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL,
		style_class: 'history-card', visible: false, clip_to_allocation: true });
	private readonly _historyBar = new St.BoxLayout({ style_class: 'spotlight-action-bar history-bar', visible: false });
	private readonly _status = label(_('Clipboard'), 'history-muted', true);
	private readonly _actions: HistoryActions;
	private _pendingPinKey = 0;
	private readonly _expandButton = button(_('Expand'), '', () => this.togglePreview(), 'Ctrl P');
	private readonly _pasteButton = button(_('Paste'), '', () => this._current?.activatePrimary(false, false), '↵');
	private _current: ClipboardItem | null = null;
	private _visual: St.Bin | null = null;
	private _updateText: ReturnType<typeof renderPreview>['updateText'] = null;
	private _previewLater = 0;
	private _expanded = false;
	private _returnToSearch = true;
	private _emojiPickerView: EmojiPickerView | null = null;
	private _pickerPrepareIdleId = 0;
	private _releaseGridId = 0;
	private _historyCount = { matched: 0, total: 0 };
	private _mode: DialogMode = 'clipboard';
	private readonly _batchBarContainer: St.Widget;
	private readonly _batchBarLayout: CollapsibleHeaderLayout;
	private readonly _batchBar: St.BoxLayout;
	private readonly _batchCountLabel: St.Label;
	private readonly _batchGroupButton: St.Button;
	private readonly _clipboardItemMenu: ClipboardItemMenu;

	constructor(private ext: ClipboardService) {
		super({
			layout_manager: new Clutter.BinLayout(),
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
			visible: false,
			reactive: true,
		});

		// Dialog
		this._dialog = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'modal-dialog clipboard-dialog horizontal spotlight-embedded bms-popup-blur-skip',
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
		});
		this.add_child(this._dialog);

		global.focus_manager.add_group(this._dialog);

		// Header
		this._header = new ClipboardDialogHeader(ext);
		this._dialog.add_child(this._header);

		this._header.connect('open-settings', this.openSettings.bind(this));
		this._header.connect('clear-history', this.confirmClearHistory.bind(this));
		this._header.connect('mode-changed', (_src, mode: string) => this.setMode(mode as DialogMode));
		const { searchEntry } = this._header;
		// The Overview can finish hiding after the launcher handed focus to the picker.
		Main.overview.connectObject('hidden', () => {
			if (this._launcher && this.opened && !this._closing && !global.stage.get_key_focus()) {
				searchEntry.grab_key_focus();
			}
		}, this);
		searchEntry.connect('search', (_src, query: SearchQuery) => {
			this._header.setSection(this._mode === 'clipboard' ? _('Recent') : this._emojiPickerView?.categoryName ?? '');
			if (this._mode === 'clipboard') {
				const section = searchEntry.text ? _('Results') : _('Recent');
				if (this._sectionName.text !== section) this._sectionName.text = section;
				const filter = _(searchEntry.type || 'All') + '  ▾';
				if (this._header.filters.label !== filter) this._header.filters.label = filter;
				this._scrollView.search(query);
			} else if (this.opened) {
				this._emojiPickerView?.setQuery(searchEntry.text);
			}
		});
		searchEntry.connect('activate', () => {
			const view = this._mode === 'clipboard' ? this._scrollView : this._emojiPickerView;
			view?.activateFirst().catch((error) => this.ext.logger.error(error));
		});
		searchEntry.connect('captured-event', (_entry, event: Clutter.Event) => this.navigateFromSearch(event));

		// Enter activates the first match while the entry retains keyboard focus.
		const updateHighlight = () => {
			if (searchEntry.clutter_text.has_key_focus())
				this._scrollView.add_style_pseudo_class('searching');
			else this._scrollView.remove_style_pseudo_class('searching');
		};
		searchEntry.clutter_text.connect('key-focus-in', () => {
			updateHighlight();
			if (this._launcher && this._mode === 'clipboard' && !this._expanded)
				this.selectPreview(this._scrollView.firstResult);
		});
		searchEntry.clutter_text.connect('key-focus-out', updateHighlight);

		// Clipped body container so mode height transitions stay smooth
		this._bodyContainer = new St.BoxLayout({
			orientation: Clutter.Orientation.HORIZONTAL,
			clip_to_allocation: true,
			x_expand: true,
			y_expand: true,
		});
		this._dialog.add_child(this._bodyContainer);

		// Scrollbox
		this._scrollView = new ClipboardScrollView(ext);
		this._scrollView.setItemFactory(this.createItem.bind(this));
		this._scrollView.setSelectionIndexProvider((id) => {
			const idx = this._selectedEntries.findIndex((e) => e.id === id);
			return idx === -1 ? 0 : idx + 1;
		});
		this._scrollView.connect('results-changed', (_src, matched: number, total: number) => {
			this._count.text = String(matched);
			this._historyCount = { matched, total };
			if (this._mode === 'clipboard') {
				this._header.searchEntry.setResultCount(matched, total);
			}
		});
		this._heading.add_child(this._sectionName);
		this._heading.add_child(this._count);
		this._list.add_child(this._heading);
		this._list.add_child(this._scrollView);
		this._bodyContainer.add_child(this._list);
		this._card.set_pivot_point(1, 0.5);
		this._bodyContainer.add_child(this._card);
		this._scrollView.onResults = first => {
			if (!this._launcher || this._mode !== 'clipboard') return;
			if (this._current?.visible && (this._current.has_key_focus() || this._expanded || this._actions.visible)) return;
			this.selectPreview(first);
		};

		// Batch selection bar
		this._batchBarLayout = new CollapsibleHeaderLayout();
		this._batchBarLayout.expansion = 0;
		this._batchBarLayout.enableCollapse = true;

		this._batchBarContainer = new St.Widget({
			layout_manager: this._batchBarLayout,
			clip_to_allocation: true,
			x_expand: true,
			visible: false,
		});

		this._batchBar = new St.BoxLayout({
			style_class: 'clipboard-batch-bar',
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			opacity: 0,
		});
		this._batchBarContainer.add_child(this._batchBar);
		this._batchCountLabel = new St.Label({
			style_class: 'clipboard-batch-bar-label',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._batchBar.add_child(this._batchCountLabel);

		const pasteBatchBtn = new St.Button({
			style_class: 'dialog-header-button clipboard-batch-bar-button suggested',
			label: _('Paste'),
			can_focus: true,
		});
		pasteBatchBtn.connect('clicked', () => {
			if (this._selectedEntries.length === 0) return;
			const batch = [...this._selectedEntries];
			this.clearSelection(false);
			this.emit('paste-batch', batch);
			this.close();
		});
		this._batchBar.add_child(pasteBatchBtn);

		this._batchGroupButton = new St.Button({
			style_class: 'dialog-header-button clipboard-batch-bar-button',
			label: _('Group'),
			can_focus: true,
		});
		this._batchGroupButton.connect('clicked', () => {
			if (this._selectedEntries.length < 2) return;
			const batch = [...this._selectedEntries];
			this.clearSelection();
			this.emit('group-batch', batch);
		});
		this._batchBar.add_child(this._batchGroupButton);

		const clearBatchBtn = new St.Button({
			style_class: 'dialog-header-button clipboard-batch-bar-button',
			label: _('Clear'),
			can_focus: true,
		});
		clearBatchBtn.connect('clicked', () => this.clearSelection());
		this._batchBar.add_child(clearBatchBtn);

		this._dialog.add_child(this._batchBarContainer);

		this._dialog.add_child(this._header.toolbar);
		this._dialog.add_child(this._historyBar);
		this._historyBar.add_child(button(_('Modes'), outlineIcon(ext, 'clipboard-list'), () => this.showActions(true)));
		this._historyBar.add_child(this._status);
		this._historyBar.add_child(this._pasteButton);
		this._historyBar.add_child(this._expandButton);
		this._historyBar.add_child(button(_('Actions'), '', () => this.showActions(), 'Ctrl K'));
		this._actions = new HistoryActions(ext, () => this.restoreFocus());
		this.add_child(this._actions);
		this.connect('captured-event', (_actor, event: Clutter.Event) => this.historyKey(event));

		// Clipboard item menu
		this._clipboardItemMenu = new ClipboardItemMenu(ext);
		this._clipboardItemMenu.setOnPreviewDone(() => this.close());
		this._clipboardItemMenu.setEntriesProvider(() => this._scrollView.getMatchedEntries());
		const clipboardItemMenuManager = new PopupMenu.PopupMenuManager(this);
		clipboardItemMenuManager.addMenu(this._clipboardItemMenu, 0);

		this._clipboardItemMenu.connectObject(
			'activate',
			() => this.close(),
			'copy',
			(_src: unknown, s: string) => ext.clipboardManager?.copyText(s),
			'paste',
			(_src: unknown, s: string) => ext.clipboardManager?.pasteText(s),
			this,
		);

		// Update initial search for when exclude-pinned or exclude-tagged is enabled
		this._scrollView.search(this._header.searchEntry.searchQuery);
	}

	override destroy() {
		this.cancelPickerPreparation();
		this.cancelGridRelease();
		this._dialog.remove_all_transitions();
		this._scrollView.onResults = null;
		this.selectPreview(null);
		this.hide();
		this._clipboardItemMenu.destroy();
		if (this._grab) {
			Main.popModal(this._grab);
			this._grab = null;
			global.compositor.enable_unredirect();
		}
		global.focus_manager.remove_group(this._dialog);
		this._launcher?.onClose(false);
		this._launcher = null;
		Main.overview.disconnectObject(this);

		super.destroy();
	}

	get opened(): boolean {
		return this._open;
	}

	private set opened(value: boolean) {
		this._open = value;
		this.notify('opened');
	}

	public toggle() {
		if (!this.opened) this.open();
		else this.close();
	}

	public open(requestedMode?: DialogMode) {
		if (this.opened || this._closing) return;
		if (requestedMode) this.setMode(requestedMode);
		else if (this._mode !== 'clipboard') this._emojiPickerView?.setMode(this._mode, this._header.searchEntry.text);
		const duration = this.ext.settings.get_int(Settings.DialogAnimationDuration);
		const launcher = this.beforeOpen?.(duration);
		if (!launcher) return;
		this._launcher = launcher;
		this._dialog.height = launcher.height;
		this.syncHistory();

		// Capture whether the focused application is a terminal
		this.ext.clipboardManager?.savePasteTarget();

		const grab = Main.pushModal(this, { actionMode: Shell.ActionMode.SYSTEM_MODAL }) as Clutter.Grab;
		// GNOME 50 (Mutter 18) removed get_seat_state()/GrabState in favor of is_revoked()
		const grabFailed =
			VERSION >= 50
				? (grab as Clutter.Grab & { is_revoked(): boolean }).is_revoked()
				: (grab as Clutter.Grab & { get_seat_state(): number }).get_seat_state() !== 3; // Clutter.GrabState.ALL
		if (grabFailed) {
			Main.popModal(grab);
			this.leaveLauncher(true);
			return;
		}

		this._grab = grab;
		this.cancelGridRelease();
		Main.layoutManager.emit('system-modal-opened');

		this._dialog.opacity = 112;
		this.show();

		this._dialog.translation_y = -6;
		this.opened = true;
		global.compositor.disable_unredirect();

		this._dialog.ease({
			opacity: 255,
			translationY: 0,
			duration: Math.max(1, duration),
			mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
			onComplete: () => {
				if (!this.opened || this._mode !== 'clipboard') return;
				// History already has its first rows. Warm the worker for searches after the reveal.
				this.ext.workerClient.start();
				this._pickerPrepareIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
					this._pickerPrepareIdleId = 0;
					if (!this.opened || this._mode !== 'clipboard') return GLib.SOURCE_REMOVE;
					if (this._emojiPickerView) {
						this._emojiPickerView.restoreCategoryGrid();
					} else {
						// Resolve both toolbars' icon sizes before the first switch.
						this._header.toolbar.get_preferred_height(this._bodyContainer.width);
						this.prepareEmojiPicker().get_preferred_height(this._bodyContainer.width);
					}
					return GLib.SOURCE_REMOVE;
				});
			},
		});
	}

	private cancelPickerPreparation(): void {
		if (!this._pickerPrepareIdleId) return;
		GLib.source_remove(this._pickerPrepareIdleId);
		this._pickerPrepareIdleId = 0;
	}

	private cancelGridRelease(): void {
		if (!this._releaseGridId) return;
		GLib.source_remove(this._releaseGridId);
		this._releaseGridId = 0;
	}

	private leaveLauncher(goBack: boolean) {
		const launcher = this._launcher;
		if (!launcher) return;
		this.selectPreview(null);
		this._launcher = null;
		launcher.onClose(goBack);
	}

	public close(goBack = false) {
		if (!this.opened) return;

		this.cancelPickerPreparation();
		this.clearSelection(false);
		this._quickCycling = false;
		this._cycleModifiers = 0;
		this._pendingPinKey = 0;
		this._closing = true;
		this.opened = false;
		this._clipboardItemMenu.close();
		this._actions.dismiss(false);

		const duration = this.ext.settings.get_int(Settings.DialogAnimationDuration);
		if (goBack) this._launcher?.collapse(duration);
		this._dialog.ease({
			opacity: 0,
			translationY: -6,
			duration: Math.max(1, duration),
			mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
			onComplete: () => {
				Main.popModal(this._grab);
				this._grab = null;
				this._closing = false;
				this.hide();
				global.compositor.enable_unredirect();
				this.leaveLauncher(goBack);
				if (!this.ext.settings.get_boolean('remember-search')) this._header.searchEntry.clearFilters();
				this._releaseGridId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
					this._releaseGridId = 0;
					this._emojiPickerView?.releaseGrid();
					this._scrollView.releaseIdleImages();
					return GLib.SOURCE_REMOVE;
				});
				this.emit('modal-released');
			},
		});
	}

	public addEntries(entries: ClipboardEntry[]): void {
		this._scrollView.addEntries(entries);
	}

	public addEntry(entry: ClipboardEntry): void {
		this._scrollView.addEntry(entry);
	}

	private toggleSelectEntry(entry: ClipboardEntry): void {
		const idx = this._selectedEntries.findIndex((e) => e.id === entry.id);
		if (idx !== -1) {
			this._selectedEntries.splice(idx, 1);
			entry.disconnectObject(this);
		} else {
			this._selectedEntries.push(entry);
			entry.connectObject(
				'delete',
				() => {
					const i = this._selectedEntries.findIndex((e) => e.id === entry.id);
					if (i !== -1) {
						this._selectedEntries.splice(i, 1);
						this.updateBatchBar();
						this._scrollView.syncSelectionBadges();
					}
				},
				this,
			);
		}
		this.updateBatchBar();
		this._scrollView.syncSelectionBadges();
	}

	private clearSelection(animate: boolean = true): void {
		if (this._selectedEntries.length === 0) return;
		for (const entry of this._selectedEntries) {
			entry.disconnectObject(this);
		}
		this._selectedEntries = [];
		this.updateBatchBar(animate);
		this._scrollView.syncSelectionBadges();
	}

	private updateBatchBar(animate: boolean = true): void {
		const count = this._selectedEntries.length;
		if (count > 0) {
			this._batchCountLabel.text = ngettext('%d selected', '%d selected', count).format(count);
			this._batchGroupButton.visible = count >= 2;
			this._batchBarContainer.visible = true;

			if (animate) {
				this._batchBarContainer.ease_property('@layout.expansion', 1, {
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					duration: 180,
				});
				this._batchBar.ease({
					opacity: 255,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					duration: 180,
				});
			} else {
				this._batchBarContainer.remove_all_transitions();
				this._batchBar.remove_all_transitions();
				this._batchBarLayout.expansion = 1;
				this._batchBar.opacity = 255;
			}
			return;
		}

		if (animate && this._batchBarContainer.visible) {
			this._batchBarContainer.ease_property('@layout.expansion', 0, {
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				duration: 150,
				onComplete: () => {
					if (this._selectedEntries.length === 0) {
						this._batchBarContainer.visible = false;
					}
				},
			});
			this._batchBar.ease({
				opacity: 0,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				duration: 150,
			});
		} else {
			this._batchBarContainer.remove_all_transitions();
			this._batchBar.remove_all_transitions();
			this._batchBarLayout.expansion = 0;
			this._batchBar.opacity = 0;
			this._batchBarContainer.visible = false;
		}
	}

	private createRow(entry: ClipboardEntry): ClipboardItem | null {
		switch (entry.type) {
			case ItemType.Code:
				return new CodeItem(this.ext, entry);
			case ItemType.Link:
				return new LinkItem(this.ext, entry);
			case ItemType.Text:
				return new ClipboardItem(this.ext, entry, Icon.Text, _('Text'));
			case ItemType.Image:
				return new ClipboardItem(this.ext, entry, Icon.Image, _('Image'));
			case ItemType.File:
				return new ClipboardItem(this.ext, entry, Icon.File, _('File'));
			case ItemType.Files:
				return new ClipboardItem(this.ext, entry, Icon.Folder, _('Files'));
			case ItemType.Character:
				return new ClipboardItem(this.ext, entry, Icon.Character, _('Char'));
			case ItemType.Color:
				return new ClipboardItem(this.ext, entry, Icon.Color, _('Color'));
			case ItemType.Group:
				return new ClipboardItem(this.ext, entry, Icon.Group, _('Group'));
			default:
				return null;
		}
	}

	private createItem(entry: ClipboardEntry): ClipboardItem | null {
		const item = this.createRow(entry);
		if (!item) return null;

		// Connect edit and preview
		item.connect('key-focus-in', () => {
			if (this._launcher && this._mode === 'clipboard') this.selectPreview(item, true);
		});
		item.connect('destroy', () => {
			if (item === this._current) this.selectPreview(null);
		});
		item.connectObject(
			'edit',
			() => this._clipboardItemMenu.edit(entry),
			'preview',
			() => {
				this.selectPreview(item);
				this.togglePreview();
			},
			this,
		);

		// Connect item menu
		item.connectObject(
			'open-menu',
			() => {
				this.selectPreview(item);
				this.showActions();
			},
			this,
		);

		// Connect activation
		item.connectObject(
			'toggle-select',
			() => this.toggleSelectEntry(entry),
			'activate',
			() => {
				if (this._selectedEntries.length > 0) {
					const batch = [...this._selectedEntries];
					this.clearSelection();
					this.emit('paste-batch', batch);
					this.close();
					return;
				}
				this.emit('paste', entry);
				this.close();
			},
			'activate-ctrl',
			() => {
				if (this._clipboardItemMenu.activateDefaultAction(entry)) this.close();
			},
			'activate-action',
			(_src: unknown, id: string) => {
				if (this._clipboardItemMenu.activateAction(entry, id)) this.close();
			},
			this,
		);

		return item;
	}

	private syncHistory() {
		const history = !!this._launcher && this._mode === 'clipboard';
		if (!history) {
			this._actions.dismiss(false);
			if (!this._launcher || this._expanded) this.selectPreview(null);
		}
		this._header.toolbar.visible = !!this._launcher && !history;
		this._historyBar.visible = history;
		this._card.visible = history && !!this._current;
		if (!history) {
			this._list.hide();
			return;
		}
		this.layoutPreview();
		if (!this._current?.visible) {
			this.selectPreview(this._scrollView.firstResult);
			if (!this._current) this.drawPreview();
		}
	}

	private layoutPreview() {
		this._list.visible = this._mode === 'clipboard' && !this._expanded;
		this._header.visible = !this._expanded;
		this._expandButton.visible = !this._expanded && !!this._current;
		const style = this._expanded ? 'history-expanded' : 'history-card';
		if (this._card.style_class !== style) this._card.style_class = style;
		this._card.x_expand = this._expanded;
		this._card.width = this._launcher && !this._expanded ? Math.round(this._launcher.width * 0.51) : -1;
	}

	private selectPreview(item: ClipboardItem | null, fromFocus = false) {
		if (this._current === item) return;
		this._actions.dismiss(false);
		if (this._current) {
			this._current.entry.disconnectObject(this._card);
			this._current.remove_style_pseudo_class('previewing');
		}
		this._current = item;
		if (item) {
			item.add_style_pseudo_class('previewing');
			const refresh = () => this.drawPreview();
			item.entry.connectObject('notify::content', refresh, 'notify::metadata', refresh,
				'notify::title', refresh, 'notify::datetime', refresh, 'notify::type', refresh, this._card);
		} else if (this._expanded) {
			this._expanded = false;
			this.layoutPreview();
		}
		// Key repeats can move focus several times before the next frame.
		// Keep actions bound to the current row, but only build the last card.
		if (fromFocus && this._visual && !this._expanded) {
			if (!this._previewLater) {
				this._previewLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
					this._previewLater = 0;
					const entry = this._current?.entry;
					if (this._updateText && entry?.type === ItemType.Text && !entry.title && entry.datetime)
						this._updateText(entry);
					else this.drawPreview();
					return GLib.SOURCE_REMOVE;
				});
			}
		} else this.drawPreview();
	}

	private drawPreview() {
		if (this._previewLater) {
			global.compositor.get_laters().remove(this._previewLater);
			this._previewLater = 0;
		}
		this._visual = null;
		this._updateText = null;
		this._card.destroy_all_children();
		this._card.visible = !!this._launcher && this._mode === 'clipboard' && !!this._current;
		this._pasteButton.visible = !!this._current;
		this._expandButton.visible = !!this._current && !this._expanded;
		this._status.text = _('Clipboard');
		if (this._current) {
			const preview = renderPreview(this.ext, this._card, this._current, this._expanded,
				() => this.togglePreview(), this._status, () => this.drawPreview());
			this._visual = preview.visual;
			this._updateText = preview.updateText;
		}
	}

	private restoreFocus() {
		if (this._expanded) this._card.grab_key_focus();
		else if (this._returnToSearch || !this._current) this._header.searchEntry.grab_key_focus();
		else this._current.grab_key_focus();
	}

	private togglePreview() {
		if (!this._current || !this._launcher) return;
		if (!this._expanded) this._returnToSearch = !this._current.has_key_focus();
		this._expanded = !this._expanded;
		this.layoutPreview();
		this.drawPreview();
		this.restoreFocus();
	}

	private historyKey(event: Clutter.Event) {
		if (!this._launcher) return Clutter.EVENT_PROPAGATE;
		const type = event.type();
		if (type !== Clutter.EventType.KEY_PRESS && type !== Clutter.EventType.KEY_RELEASE)
			return Clutter.EVENT_PROPAGATE;
		const key = event.get_key_symbol();
		if (type === Clutter.EventType.KEY_RELEASE) {
			const pending = this._pendingPinKey;
			if (!pending || (event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD)) return Clutter.EVENT_PROPAGATE;
			this._pendingPinKey = 0;
			if (key !== pending || this._mode !== 'clipboard' || this._actions.visible || this._quickCycling)
				return Clutter.EVENT_PROPAGATE;
			this._header.searchEntry.pinned = !this._header.searchEntry.pinned;
			return Clutter.EVENT_STOP;
		}
		// Alt by itself filters pinned items. A second key reserves it for the chord.
		if (!this._actions.visible && this._mode === 'clipboard' && !this._quickCycling &&
			(key === Clutter.KEY_Alt_L || key === Clutter.KEY_Alt_R || key === Clutter.KEY_ISO_Level3_Shift) &&
			this.ext.shortcutsManager?.getShortcutForKeyBinding(key, event.get_state()) === Shortcut.TogglePinnedSearch) {
			// The input method can replay Alt from the picker after Alt+1 has opened history.
			if (!(event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD)) this._pendingPinKey = key;
			return Clutter.EVENT_STOP;
		}
		this._pendingPinKey = 0;
		const actions = event.has_control_modifier() && key === Clutter.KEY_k;
		if (this._actions.visible) {
			if (key === Clutter.KEY_Escape || actions) this._actions.dismiss();
			else if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab || key === Clutter.KEY_KP_Tab)
				this._actions.key(event.has_shift_modifier() || key === Clutter.KEY_ISO_Left_Tab ? Clutter.KEY_Up : Clutter.KEY_Down);
			else if (!event.has_control_modifier() && this._actions.key(key)) return Clutter.EVENT_STOP;
			else return Clutter.EVENT_PROPAGATE;
			return Clutter.EVENT_STOP;
		}
		const hasAlt = (event.get_state() & Clutter.ModifierType.MOD1_MASK) !== 0;
		const plainModifier = !event.has_control_modifier() && !(event.get_state() & Clutter.ModifierType.SUPER_MASK);
		if (plainModifier && !hasAlt && event.has_shift_modifier()) {
			const left = key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left;
			const right = key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right;
			const entry = this._header.searchEntry;
			if ((left || right) && !(entry.clutter_text.has_key_focus() && entry.text.length)) {
				this.cycleMode(right ? 1 : -1);
				return Clutter.EVENT_STOP;
			}
		}
		if (plainModifier && hasAlt && !event.has_shift_modifier()) {
			const mode = key === Clutter.KEY_1 || key === Clutter.KEY_KP_1 ? 'clipboard' :
				key === Clutter.KEY_2 || key === Clutter.KEY_KP_2 ? 'emoji' :
				key === Clutter.KEY_3 || key === Clutter.KEY_KP_3 ? 'kaomoji' : null;
			if (mode) {
				this.setMode(mode);
				if (!this._header.searchEntry.clutter_text.has_key_focus()) this._header.searchEntry.grab_key_focus();
				return Clutter.EVENT_STOP;
			}
		}
		if (this._mode !== 'clipboard' && event.has_control_modifier() &&
			(key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab || key === Clutter.KEY_KP_Tab)) {
			this._emojiPickerView?.cycleCategory(event.has_shift_modifier() || key === Clutter.KEY_ISO_Left_Tab ? -1 : 1);
			return Clutter.EVENT_STOP;
		}
		if (this._mode !== 'clipboard') return Clutter.EVENT_PROPAGATE;
		if (actions) this.showActions();
		else if (event.has_control_modifier() && key === Clutter.KEY_p) {
			if (this._header.searchEntry.clutter_text.has_key_focus())
				this._scrollView.activateFirst(true).catch(error => this.ext.logger.error(error));
			else this.togglePreview();
		} else if (this._expanded && key === Clutter.KEY_Escape) this.togglePreview();
		else if (this._expanded && this._card.has_key_focus() && (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter))
			this._current?.activatePrimary(false, false);
		else if (this._expanded && (key === Clutter.KEY_Up || key === Clutter.KEY_Down)) {
			const scroll = this._visual?.child;
			if (scroll instanceof St.ScrollView) scroll.vadjustment.value += key === Clutter.KEY_Up ? -36 : 36;
		} else if (this._expanded && this._card.has_key_focus() && !event.has_control_modifier() &&
			!(event.get_state() & Clutter.ModifierType.MOD1_MASK) && this.shouldTriggerSearch(key)) {
			return Clutter.EVENT_STOP;
		} else return Clutter.EVENT_PROPAGATE;
		return Clutter.EVENT_STOP;
	}

	private showActions(modes = false) {
		if (!this._launcher) return;
		const item = this._current;
		if (!this._expanded) this._returnToSearch = !item?.has_key_focus();
		const actions: HistoryAction[] = [];
		if (item && !modes) {
			const entry = item.entry;
			const menu = this._clipboardItemMenu;
			const clipboard = this.ext.clipboardManager;
			actions.push(
				{ name: _('Paste'), icon: 'edit-paste-symbolic', key: '↵', run: () => item.activatePrimary(false, false) },
				{ name: _('Copy'), icon: 'edit-copy-symbolic', run: () => {
					clipboard?.copyEntry(entry).catch(error => this.ext.logger.error(error));
					this.close();
				} },
				{ name: this._expanded ? _('Back') : _('Expand'), icon: this._expanded ? 'view-restore-symbolic' : 'view-fullscreen-symbolic',
					key: 'Ctrl P', run: () => this.togglePreview() });
			if (entry.type === ItemType.Color) {
				for (const [format, value] of Object.entries(colors(entry.content) ?? {})) {
					actions.push({ name: _('Copy as') + ' ' + format, icon: Icon.Color, run: () => {
						clipboard?.copyText(value);
						this.close();
					} });
				}
			}
			actions.push({ name: entry.pinned ? _('Unpin') : _('Pin'), icon: Icon.Pin, separator: true,
				run: () => { entry.pinned = !entry.pinned; } },
			{ name: _('Add tag…'), icon: Icon.Tag, run: () => {
				this._actions.open(Tags.map(tag => ({ name: _(tag), icon: entry.tag === tag ? Icon.Check : Icon.Tag,
					run: () => { entry.tag = entry.tag === tag ? null : tag; } })), this._launcher!.height);
			} });
			if (entry.type === ItemType.Text || entry.type === ItemType.Code)
				actions.push({ name: _('Edit'), icon: Icon.Edit, run: () => menu.edit(entry) });
			if (entry.type === ItemType.Image && Gio.File.new_for_uri(entry.content).is_native())
				actions.push({ name: _('Save image as…'), icon: 'document-save-as-symbolic', run: () => {
					Gio.Subprocess.new(['gjs', '-m', this.ext.path + '/clipboard/saveImage.js', entry.content],
						Gio.SubprocessFlags.NONE);
					this.close();
				} });
			if (entry.type === ItemType.Text || entry.type === ItemType.Code || entry.type === ItemType.Image)
				actions.push({ name: _('Full preview…'), icon: Icon.Show, run: () => menu.preview(entry) });
			actions.push({ name: _('More actions…'), icon: Icon.ViewMore, run: () => {
				const [x, y] = this._historyBar.get_transformed_position();
				Main.layoutManager.setDummyCursorGeometry(x + this._historyBar.width * 0.7, y, 1, 1);
				menu.entry = entry;
				menu.open(BoxPointer.PopupAnimation.SLIDE);
			} });
			if (item.canDelete) actions.push({ name: _('Remove from history'), icon: Icon.Delete,
				separator: true, danger: true, run: () => item.delete() });
		}
		if (modes || !item) actions.push(
			{ name: _('Emojis'), icon: 'face-smile-symbolic', separator: true, run: () => this.setMode('emoji') },
			{ name: _('Kaomojis'), icon: Icon.Character, run: () => this.setMode('kaomoji') },
			{ name: _('Incognito'), icon: this.ext.settings.get_boolean('incognito') ? Icon.Check : Icon.Incognito,
				run: () => this.ext.settings.set_boolean('incognito', !this.ext.settings.get_boolean('incognito')) },
			{ name: _('Settings'), icon: Icon.Settings, run: () => this.openSettings() },
			{ name: _('Clear history'), icon: Icon.Delete, danger: true, run: () => this.confirmClearHistory() });
		this._actions.open(actions, this._launcher.height);
	}

	public prepareEmojiPicker(): EmojiPickerView {
		if (this._emojiPickerView) return this._emojiPickerView;

		const picker = new EmojiPickerView(this.ext);
		picker.visible = false;
		picker.connect(
			'item-picked',
			(_src: unknown, char: string, baseChar: string, kind: string, keepOpen: boolean) => {
				this.ext.workerClient?.recordEmojiUsage(baseChar, kind as PickerMode).catch(() => {});
				if (keepOpen) {
					this.ext.clipboardManager?.copyText(char);
				} else {
					this.ext.clipboardManager?.pasteText(char);
					this.close();
				}
			},
		);
		picker.connect('focus-search', () => {
			this._header.searchEntry.grab_key_focus();
		});
		picker.connect('results-changed', (_src, matched: number, total: number) => {
			if (this._mode !== 'clipboard') {
				this._header.searchEntry.setResultCount(matched, total);
				this._header.pickerHints.visible = matched > 0;
			}
		});

		this._bodyContainer.add_child(picker);
		picker.onCategory = label => {
			if (!this._launcher || this._mode === 'clipboard') return;
			this._header.setSection(label);
			this._header.searchEntry.grab_key_focus();
		};
		picker.onStatus = label => {
			if (this._launcher && this._mode !== 'clipboard') this._header.status.text = label;
		};

		this._emojiPickerView = picker;
		return picker;
	}

	private cycleMode(delta: 1 | -1): void {
		const idx = DIALOG_MODES.indexOf(this._mode);
		const nextIdx = (idx + delta + DIALOG_MODES.length) % DIALOG_MODES.length;
		this.setMode(DIALOG_MODES[nextIdx]!);
	}

	private animateModeTransition(previous: DialogMode, next: DialogMode): void {
		const body = this._bodyContainer;
		body.remove_transition('translation-x');
		body.remove_transition('opacity');
		const duration = this.ext.settings.get_int(Settings.DialogAnimationDuration);
		if (!this.opened || !duration || !St.Settings.get().enable_animations) {
			body.translation_x = 0;
			body.opacity = 255;
			return;
		}

		// Leave the header and glass stationary while the selected page moves into place.
		const direction = DIALOG_MODES.indexOf(next) > DIALOG_MODES.indexOf(previous) ? 1 : -1;
		const rtl = body.get_text_direction() === Clutter.TextDirection.RTL;
		body.translation_x = (rtl ? -direction : direction) * Math.min(14, body.width * 0.025);
		body.opacity = 112;
		body.ease({
			translationX: 0,
			opacity: 255,
			duration,
			mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
		});
	}

	public setMode(mode: DialogMode): void {
		const prevMode = this._mode;
		const previous = this._current;
		this._mode = mode;
		if (prevMode !== mode) this.animateModeTransition(prevMode, mode);

		this._header.setMode(mode);

		if (mode === 'clipboard') {
			this._header.searchEntry.setResultCount(this._historyCount.matched, this._historyCount.total);
			this._emojiPickerView?.hidePicker();
			if (prevMode !== 'clipboard') {
				this._header.searchEntry.text = '';
				this._scrollView.search(this._header.searchEntry.searchQuery);
			}
			this.syncHistory();
			if (prevMode !== 'clipboard' && this._launcher) {
				this._sectionName.text = _('Recent');
				this.selectPreview(this._scrollView.firstResult);
				if (previous && previous === this._current) reveal(this.ext, this._card);
			}
			return;
		}

		if (prevMode === 'clipboard') this.syncHistory();
		this.clearSelection(false);
		const picker = this.prepareEmojiPicker();
		picker.visible = true;
		if (prevMode !== mode) this._header.pickerHints.visible = false;
		const query = prevMode === mode ? this._header.searchEntry.text : '';
		picker.setMode(mode, query, !this.opened);
		if (prevMode !== mode) {
			this._header.searchEntry.text = '';
		}
		this._header.setSection(picker.categoryName);
		if (this.opened && !this._header.searchEntry.clutter_text.has_key_focus()) {
			this._header.searchEntry.grab_key_focus();
		}
	}

	public openInMode(mode: DialogMode): void {
		if (!this.opened) {
			this.open(mode);
			return;
		}
		if (this._mode === mode) {
			this.close();
			return;
		}

		this.setMode(mode);
		if (mode === 'clipboard') {
			this._header.searchEntry.grab_key_focus();
		}
	}

	public dialogShortcut() {
		const behavior = this.ext.settings.get_enum('open-clipboard-dialog-behavior');
		if (behavior === OpenClipboardDialogBehavior.Toggle) {
			if (!this.opened) this.setMode('clipboard');
			this.toggle();
		} else if (behavior === OpenClipboardDialogBehavior.OpenOrSelectNext) {
			if (!this.opened) {
				this.setMode('clipboard');
				this.open();
			} else {
				this._scrollView.selectNextItem();
			}
		} else if (behavior === OpenClipboardDialogBehavior.QuickCycle) {
			if (!this.opened) {
				const [, , mods] = global.get_pointer();
				this.setMode('clipboard');
				this.open();
				const held = mods & PRIMARY_CYCLE_MODIFIERS;
				if (this.opened && held !== 0) {
					this._quickCycling = true;
					this._cycleModifiers = held;
				}
			} else {
				this._scrollView.selectNextItem();
			}
		}
	}

	public cycleEntry(direction: 1 | -1): ClipboardEntry | null {
		return this._scrollView.cycleEntry(direction);
	}

	public clearEntries() {
		this._scrollView.clearItems();
	}

	private openSettings() {
		this.ext.openPreferences();
		this.close();
	}

	private confirmClearHistory() {
		const dialog = new ConfirmClearHistoryDialog();
		dialog.connect('clear-history', (_dialog, history) => this.emit('clear-history', history));
		dialog.open();
	}

	private navigateFromSearch(event: Clutter.Event): boolean {
		if (event.type() !== Clutter.EventType.KEY_PRESS) return Clutter.EVENT_PROPAGATE;

		const key = event.get_key_symbol();
		if (this._mode !== 'clipboard' && (key === Clutter.KEY_Down || key === Clutter.KEY_KP_Down)) {
			if (this._emojiPickerView?.focusFirst()) {
				return Clutter.EVENT_STOP;
			}
			return Clutter.EVENT_PROPAGATE;
		}

		if (this._launcher && this._mode === 'clipboard' && (key === Clutter.KEY_Down || key === Clutter.KEY_KP_Down))
			return this._scrollView.selectItem(this._historyCount.matched > 1 ? 1 : 0);
		return Clutter.EVENT_PROPAGATE;
	}

	private shouldTriggerSearch(keysym: number) {
		if (keysym === Clutter.KEY_Multi_key) return true;
		if (keysym === Clutter.KEY_BackSpace) return true;

		const unicode = Clutter.keysym_to_unicode(keysym);
		if (unicode === 0) return false;

		return String.fromCharCode(unicode).trim().length > 0;
	}

	override vfunc_key_press_event(event: Clutter.Event): boolean {
		const key = event.get_key_symbol();
		if (this._actions.visible) return Clutter.EVENT_PROPAGATE;

		// Clear selection or close on escape
		if (key === Clutter.KEY_Escape) {
			if (this._selectedEntries.length > 0) {
				this.clearSelection();
				return Clutter.EVENT_STOP;
			}
			this.close(true);
			return Clutter.EVENT_STOP;
		}

		// Select item: ctrl + 0..9
		const isNum = key >= Clutter.KEY_0 && key <= Clutter.KEY_9;
		if (this._mode === 'clipboard' && event.has_control_modifier() && !event.has_shift_modifier() && (isNum || (key >= Clutter.KEY_KP_0 && key <= Clutter.KEY_KP_9))) {
			const i = isNum ? key - Clutter.KEY_1 : key - Clutter.KEY_KP_1;
			this._scrollView.selectItem((i + 10) % 10);

			return Clutter.EVENT_STOP;
		}

		// Search on ctrl+f
		if (event.has_control_modifier() && key === Clutter.KEY_f) {
			this._quickCycling = false;
			this._cycleModifiers = 0;
			this._header.searchEntry.grab_key_focus();
			return Clutter.EVENT_STOP;
		}

		// Trigger search
		if (!event.has_control_modifier() && this.shouldTriggerSearch(key)) {
			this._quickCycling = false;
			this._cycleModifiers = 0;
			this._header.searchEntry.clutter_text.grab_key_focus();
			if (VERSION >= 51) {
				for (const action of this._header.searchEntry.clutter_text.get_actions()) {
					if (action instanceof Clutter.KeyController && action.vfunc_handle_event(event)) break;
				}
				return Clutter.EVENT_STOP;
			}

			return this._header.searchEntry.clutter_text.event(event, false);
		}

		if (this._mode === 'clipboard') {
			// Toggle pinned search
			if (
				this.ext.shortcutsManager?.getShortcutForKeyBinding(key, event.get_state()) === Shortcut.TogglePinnedSearch
			) {
				this._header.searchEntry.pinned = !this._header.searchEntry.pinned;
				return Clutter.EVENT_STOP;
			}

			// Select tag: ctrl + shift + 0..9
			const code = event.get_key_code();
			if (event.has_control_modifier() && event.has_shift_modifier() && code >= 10 && code <= 19) {
				this._header.searchEntry.selectTag(code - 10);
				return Clutter.EVENT_STOP;
			}

			// Next tag: ctrl + `
			if (event.has_control_modifier() && key === Clutter.KEY_grave) {
				this._header.searchEntry.nextTag();
				return Clutter.EVENT_STOP;
			}

			// Previous tag: ctrl + shift + `
			if (event.has_control_modifier() && key === Clutter.KEY_asciitilde) {
				this._header.searchEntry.prevTag();
				return Clutter.EVENT_STOP;
			}

			// Next type: ctrl + tab
			if (event.has_control_modifier() && key === Clutter.KEY_Tab) {
				this._header.searchEntry.nextType();
				return Clutter.EVENT_STOP;
			}

			// Previous type: ctrl + shift + tab
			if (event.has_control_modifier() && key === Clutter.KEY_ISO_Left_Tab) {
				this._header.searchEntry.prevType();
				return Clutter.EVENT_STOP;
			}
		}

		// Navigate
		// St.FocusManager.navigate_from_event was removed from St in GNOME 51
		if (VERSION < 51 && global.focus_manager.navigate_from_event) {
			if (global.focus_manager.navigate_from_event(event)) return Clutter.EVENT_STOP;
		} else {
			let direction: St.DirectionType | undefined;
			switch (key) {
				case Clutter.KEY_Up:
				case Clutter.KEY_KP_Up:
					direction = St.DirectionType.UP;
					break;
				case Clutter.KEY_Down:
				case Clutter.KEY_KP_Down:
					direction = St.DirectionType.DOWN;
					break;
				case Clutter.KEY_Left:
				case Clutter.KEY_KP_Left:
					direction = St.DirectionType.LEFT;
					break;
				case Clutter.KEY_Right:
				case Clutter.KEY_KP_Right:
					direction = St.DirectionType.RIGHT;
					break;
				case Clutter.KEY_Tab:
				case Clutter.KEY_KP_Tab:
					direction = event.has_shift_modifier()
						? St.DirectionType.TAB_BACKWARD
						: St.DirectionType.TAB_FORWARD;
					break;
				case Clutter.KEY_ISO_Left_Tab:
					direction = St.DirectionType.TAB_BACKWARD;
					break;
			}

			if (
				direction !== undefined &&
				this._dialog.navigate_focus(global.stage.get_key_focus(), direction, false)
			) {
				return Clutter.EVENT_STOP;
			}
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override vfunc_key_release_event(event: Clutter.Event): boolean {
		if (!this._quickCycling) return Clutter.EVENT_PROPAGATE;

		const key = event.get_key_symbol();
		let releasedMask = 0;
		if (
			key === Clutter.KEY_Super_L ||
			key === Clutter.KEY_Super_R ||
			key === Clutter.KEY_Meta_L ||
			key === Clutter.KEY_Meta_R
		) {
			releasedMask = Clutter.ModifierType.SUPER_MASK;
		} else if (key === Clutter.KEY_Alt_L || key === Clutter.KEY_Alt_R) {
			releasedMask = Clutter.ModifierType.MOD1_MASK;
		} else if (key === Clutter.KEY_Control_L || key === Clutter.KEY_Control_R) {
			releasedMask = Clutter.ModifierType.CONTROL_MASK;
		}

		if (releasedMask !== 0 && (event.get_state() & ~releasedMask & this._cycleModifiers) === 0) {
			this._quickCycling = false;
			this._cycleModifiers = 0;

			const focused = global.stage.get_key_focus();
			if (focused instanceof ClipboardItem) {
				this.emit('paste', focused.entry);
			}
			this.close();
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override vfunc_button_press_event(event: Clutter.Event): boolean {
		const [x, y] = event.get_coords();
		if (this._dialog.get_transformed_extents().contains_point(new Graphene.Point({ x, y }))) {
			return Clutter.EVENT_PROPAGATE;
		}

		this.close();
		return Clutter.EVENT_STOP;
	}

	override vfunc_touch_event(event: Clutter.Event): boolean {
		if (event.type() !== Clutter.EventType.TOUCH_BEGIN) return Clutter.EVENT_PROPAGATE;

		const [x, y] = event.get_coords();
		if (this._dialog.get_transformed_extents().contains_point(new Graphene.Point({ x, y }))) {
			return Clutter.EVENT_PROPAGATE;
		}

		this.close();
		return Clutter.EVENT_STOP;
	}

	override vfunc_map(): void {
		super.vfunc_map();
		this._header.searchEntry.grab_key_focus();
	}
}
