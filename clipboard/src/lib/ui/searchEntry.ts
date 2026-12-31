import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import type ClipboardService from '../../service.js';
import { ItemType, ItemTypes, Tag, Tags } from '../common/constants.js';
import { enumParamSpec, registerClass } from '../common/gjs.js';
import { Icon, loadIcon } from '../common/icons.js';
import { ClipboardEntry } from '../database/database.js';
import { ButtonMask } from '../misc/compatibility.js';
import { ParsedSearchQuery, matchesLanguage, parseSearchQuery } from '../misc/searchParser.js';
import { Shortcut } from '../misc/shortcuts.js';
import { TagsItem } from './components/tagsItem.js';

function isAscii(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		if (s.charCodeAt(i) > 127) return false;
	}
	return true;
}

function localeContains(collator: Intl.Collator, text: string, query: string): boolean {
	if (query.length === 0) return true;
	if (text.length < query.length) return false;

	if (text.toLowerCase().includes(query.toLowerCase())) return true;
	if (isAscii(text) && isAscii(query)) return false;

	for (let offset = 0; offset <= text.length - query.length; offset++) {
		const comparison = collator.compare(text.substring(offset, offset + query.length), query);
		if (comparison === 0) return true;
	}
	return false;
}

export const SearchChange = {
	Same: 0,
	Different: 1,
	LessStrict: 2,
	MoreStrict: 3,
} as const;

export type SearchChange = (typeof SearchChange)[keyof typeof SearchChange];

@registerClass({
	Properties: {
		'change': enumParamSpec('change', GObject.ParamFlags.READABLE, SearchChange, 0),
		'query': GObject.ParamSpec.string('query', null, null, GObject.ParamFlags.READABLE, ''),
		'pinned': GObject.ParamSpec.boolean('pinned', null, null, GObject.ParamFlags.READABLE, false),
		'exclude-pinned': GObject.ParamSpec.boolean('exclude-pinned', null, null, GObject.ParamFlags.READABLE, false),
		'tag': GObject.ParamSpec.string('tag', null, null, GObject.ParamFlags.READABLE, ''),
		'exclude-tagged': GObject.ParamSpec.boolean('exclude-tagged', null, null, GObject.ParamFlags.READABLE, false),
		'type': GObject.ParamSpec.string('type', null, null, GObject.ParamFlags.READABLE, ''),
	},
})
export class SearchQuery extends GObject.Object {
	readonly parsed: ParsedSearchQuery;

	constructor(
		readonly change: SearchChange,
		readonly query: string,
		readonly pinned: boolean,
		readonly excludePinned: boolean,
		readonly tag: Tag | null,
		readonly excludeTagged: boolean,
		readonly type: ItemType | null,
		private readonly collator: Intl.Collator,
	) {
		super();
		this.parsed = parseSearchQuery(query);
	}

	public matchesPinned(pinned: boolean): boolean {
		const reqPinned = this.pinned || this.parsed.pinned;
		const reqUnpinned = this.excludePinned || this.parsed.excludePinned;
		if (reqPinned && reqUnpinned) return false;
		return (!reqPinned && !reqUnpinned) || reqPinned === pinned;
	}

	public matchesTag(tag: Tag | null): boolean {
		if (this.tag !== null && this.parsed.tag !== null && this.tag !== this.parsed.tag) return false;
		const reqTag = this.tag ?? this.parsed.tag;
		const reqUntagged = this.excludeTagged || this.parsed.excludeTagged;
		if (reqTag !== null && reqUntagged) return false;
		return (reqTag === null && !reqUntagged) || reqTag === tag;
	}

	public matchesType(type: ItemType): boolean {
		if (this.type !== null && this.parsed.type !== null && this.type !== this.parsed.type) return false;
		let reqType = this.type ?? this.parsed.type;
		if (this.parsed.lang !== null) {
			if (reqType !== null && reqType !== ItemType.Code) return false;
			reqType = ItemType.Code;
		}
		return reqType === null || reqType === type;
	}

	public matchesProperties(pinned: boolean, tag: Tag | null, type: ItemType): boolean {
		return this.matchesPinned(pinned) && this.matchesTag(tag) && this.matchesType(type);
	}

	public matchesQuery(...text: string[]): boolean {
		if (!this.parsed.hasTextCriteria) return true;
		if (text.length === 0) return false;

		for (const term of this.parsed.terms) {
			if (!text.some((s) => localeContains(this.collator, s, term))) {
				return false;
			}
		}

		for (const r of this.parsed.regexes) {
			try {
				const re = new RegExp(r.pattern, r.flags);
				if (!text.some((s) => re.test(s))) {
					return false;
				}
			} catch {
				return false;
			}
		}

		return true;
	}

	public matchesEntry(state: boolean, entry: ClipboardEntry, ...text: string[]): boolean {
		if (this.change === SearchChange.Same) return state;
		if (this.change === SearchChange.LessStrict && state) return true;
		if (this.change === SearchChange.MoreStrict && !state) return false;

		if (!this.matchesProperties(entry.pinned, entry.tag, entry.type)) return false;
		if (this.parsed.lang !== null && !matchesLanguage(entry.metadata, this.parsed.lang)) return false;

		const allTexts = entry.title ? [...text, entry.title] : text;
		return this.matchesQuery(...allTexts);
	}

	public withChange(change: SearchChange): SearchQuery {
		return new SearchQuery(
			change,
			this.query,
			this.pinned,
			this.excludePinned,
			this.tag,
			this.excludeTagged,
			this.type,
			this.collator,
		);
	}

	public equals(other: SearchQuery): boolean {
		return (
			this.query === other.query &&
			this.pinned === other.pinned &&
			this.excludePinned === other.excludePinned &&
			this.tag === other.tag &&
			this.excludeTagged === other.excludeTagged &&
			this.type === other.type
		);
	}
}

@registerClass()
class ItemPopupMenuItem extends PopupMenu.PopupMenuItem {
	private readonly _mnemonic: string | null = null;

	constructor(text: string) {
		super(text.replace(/__(.)/, (_m, s) => `<u>${s}</u>`));

		this.label.clutter_text.use_markup = true;

		// Mnemonic __.
		this._mnemonic = text.match(/__(.)/)?.[1]?.toLocaleLowerCase() ?? null;
	}

	get mnemonic() {
		return this._mnemonic;
	}
}

type ItemPopupMenuSignals = {
	'tag-changed': [Tag | null];
	'selected-changed': [ItemType | null];
	'open-state-changed': [boolean];
};

class ItemPopupMenu extends PopupMenu.PopupMenu<ItemPopupMenuSignals> {
	private readonly _tagsItem: TagsItem;
	private readonly _all: ItemPopupMenuItem;
	private readonly _options: { [type in ItemType]: ItemPopupMenuItem };
	private _selected: ItemType | null = null;

	constructor(sourceActor: St.Widget, arrowAlignment: number, arrowSide: St.Side) {
		super(sourceActor, arrowAlignment, arrowSide);

		this.actor.add_style_class_name('search-popup-menu');

		// Tags
		this._tagsItem = new TagsItem();
		this._tagsItem.connect('tag-changed', () => {
			this.close(BoxPointer.PopupAnimation.FADE);
			this.emit('tag-changed', this._tagsItem.tag);
		});
		this.addMenuItem(this._tagsItem);

		// Types
		this._all = this.addItem(_('__All'), null);
		this._all.setOrnament(PopupMenu.Ornament.CHECK);

		this._options = {
			[ItemType.Text]: this.addItem(_('__Text'), ItemType.Text),
			[ItemType.Code]: this.addItem(_('__Code'), ItemType.Code),
			[ItemType.Image]: this.addItem(_('__Image'), ItemType.Image),
			[ItemType.File]: this.addItem(_('__File'), ItemType.File),
			[ItemType.Files]: this.addItem(_('File__s'), ItemType.Files),
			[ItemType.Link]: this.addItem(_('__Link'), ItemType.Link),
			[ItemType.Character]: this.addItem(_('C__haracter'), ItemType.Character),
			[ItemType.Color]: this.addItem(_('Colo__r'), ItemType.Color),
			[ItemType.Group]: this.addItem(_('__Group'), ItemType.Group),
		};

		this.actor.hide();
		Main.layoutManager.uiGroup.add_child(this.actor);

		this.actor.connect('captured-event', (_actor, event: Clutter.Event) => {
			if (event.type() === Clutter.EventType.KEY_PRESS) {
				const key = event.get_key_symbol();

				const unicode = Clutter.keysym_to_unicode(key);
				if (unicode === 0) return;

				// Select tag with number
				if (key === Clutter.KEY_0 || key === Clutter.KEY_KP_0) {
					this._tagsItem.tag = null;
					this.close(BoxPointer.PopupAnimation.FADE);
					this.emit('tag-changed', null);
					return;
				}

				const isNum = key >= Clutter.KEY_1 && key <= Clutter.KEY_9;
				if (isNum || (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)) {
					const i = isNum ? key - Clutter.KEY_1 : key - Clutter.KEY_KP_1;
					let tag = Tags[i] ?? null;
					tag = this._tagsItem.tag === tag ? null : tag;
					this._tagsItem.tag = tag;
					this.close(BoxPointer.PopupAnimation.FADE);
					this.emit('tag-changed', tag);
					return;
				}

				// Activate the item with the mnemonic
				const char = String.fromCharCode(unicode).toLocaleLowerCase();
				for (const menuItem of [this._all, ...Object.values(this._options)]) {
					if (char === menuItem.mnemonic) {
						menuItem.activate(event);
						return;
					}
				}
			}
		});
	}

	private addItem(text: string, type: ItemType | null): ItemPopupMenuItem {
		const item = new ItemPopupMenuItem(text);
		item.setOrnament(PopupMenu.Ornament.NONE);
		item.connect('activate', () => (this.selected = type));
		this.addMenuItem(item);
		return item;
	}

	get tag() {
		return this._tagsItem.tag;
	}

	set tag(tag: Tag | null) {
		if (this._tagsItem.tag === tag) return;

		this._tagsItem.tag = tag;
		this.emit('tag-changed', tag);
	}

	get selected() {
		return this._selected;
	}

	set selected(type: ItemType | null) {
		if (this._selected === type) return;

		this._all.setOrnament(PopupMenu.Ornament.NONE);
		for (const menuItem of Object.values(this._options)) {
			menuItem.setOrnament(PopupMenu.Ornament.NONE);
		}

		if (type) {
			this._options[type].setOrnament(PopupMenu.Ornament.CHECK);
		} else {
			this._all.setOrnament(PopupMenu.Ornament.CHECK);
		}

		this._selected = type ?? null;
		this.emit('selected-changed', this._selected);
	}
}

@registerClass({
	Properties: {
		pinned: GObject.ParamSpec.boolean('pinned', null, null, GObject.ParamFlags.READWRITE, false),
		tag: GObject.ParamSpec.string('tag', null, null, GObject.ParamFlags.READWRITE, ''),
		type: GObject.ParamSpec.string('type', null, null, GObject.ParamFlags.READWRITE, ''),
	},
	Signals: {
		search: {
			param_types: [SearchQuery.$gtype],
		},
		activate: {},
	},
})
export class SearchEntry extends St.Entry {
	private _collator: Intl.Collator | undefined = new Intl.Collator(undefined, { sensitivity: 'base' });

	private _prevSearch: SearchQuery | null = null;
	private _pinned: boolean = false;
	private _tag: Tag | null = null;
	private _type: ItemType | null = null;
	private _searchSuspended = false;
	private _lastMatchedCount: number = 0;
	private _lastTotalCount: number = 0;

	private readonly _icons: { [type in ItemType | 'search']: Gio.Icon };
	private readonly _itemButton: St.Button;
	private readonly _resultCountLabel: St.Label;
	private readonly _clearButton: St.Button;
	private readonly _pinButton: St.Button;
	private readonly _menu: ItemPopupMenu;
	private _pickerMode: boolean = false;

	constructor(private ext: ClipboardService) {
		super({
			style_class: 'clipboard-search-entry',
			hint_text: _('Type to search'),
			can_focus: true,
			x_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});

		this._icons = {
			search: loadIcon(ext, Icon.Search),
			[ItemType.Text]: loadIcon(ext, Icon.Text),
			[ItemType.Code]: loadIcon(ext, Icon.Code),
			[ItemType.Image]: loadIcon(ext, Icon.Image),
			[ItemType.File]: loadIcon(ext, Icon.File),
			[ItemType.Files]: loadIcon(ext, Icon.Folder),
			[ItemType.Link]: loadIcon(ext, Icon.Link),
			[ItemType.Character]: loadIcon(ext, Icon.Character),
			[ItemType.Color]: loadIcon(ext, Icon.Color),
			[ItemType.Group]: loadIcon(ext, Icon.Group),
		};

		// Item button
		const left = new St.BoxLayout();
		this.primary_icon = left;
		left.connect('key-press-event', (_btn, event: Clutter.Event) => this._leftKeyPressEvent(event));

		this._itemButton = new St.Button({
			style_class: 'search-entry-button item-button',
			button_mask: ButtonMask.PRIMARY | ButtonMask.MIDDLE,
		});
		left.add_child(this._itemButton);

		this._itemButton.connect('clicked', (_btn, button) => {
			if (button === Clutter.BUTTON_PRIMARY) {
				this._menu.toggle();
			} else if (button === Clutter.BUTTON_MIDDLE) {
				this.type = null;
				this.tag = null;
			}
		});

		const itemButtonContent = new St.BoxLayout();
		this._itemButton.add_child(itemButtonContent);

		const searchIcon = new St.Icon({
			style_class: 'search-entry-icon',
			gicon: this._icons.search,
		});
		itemButtonContent.add_child(searchIcon);
		itemButtonContent.add_child(
			new St.Icon({
				style_class: 'arrow-icon',
				icon_name: Icon.Down,
			}),
		);

		// Menu
		this._menu = new ItemPopupMenu(this._itemButton, 0.5, St.Side.TOP);

		const menuManager = new PopupMenu.PopupMenuManager(this);
		menuManager.addMenu(this._menu, 0);

		this._menu.connect('tag-changed', (_menu: unknown, tag: Tag | null) => {
			this.tag = tag;
			return undefined;
		});

		this._menu.connect('selected-changed', (_menu: unknown, type: ItemType | null) => {
			this.type = type;
			if (type) {
				searchIcon.gicon = this._icons[type];
			} else {
				searchIcon.gicon = this._icons.search;
			}
			return undefined;
		});

		// Right
		const right = new St.BoxLayout({
			style_class: 'search-entry-right',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this.secondary_icon = right;
		right.connect('key-press-event', (_btn, event: Clutter.Event) => this._rightKeyPressEvent(event));

		// Result count label
		this._resultCountLabel = new St.Label({
			style_class: 'search-result-count',
			y_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});
		right.add_child(this._resultCountLabel);

		// Clear filters button
		this._clearButton = new St.Button({
			style_class: 'search-entry-button clear-button',
			can_focus: true,
			visible: false,
			y_align: Clutter.ActorAlign.CENTER,
			child: new St.Icon({
				style_class: 'search-entry-icon',
				icon_name: 'edit-clear-symbolic',
			}),
		});
		this._clearButton.connect('clicked', () => {
			this.clearFilters();
			this.clutter_text.grab_key_focus();
		});
		right.add_child(this._clearButton);

		// Pin button
		this._pinButton = new St.Button({
			style_class: 'search-entry-button pin-button',
			toggle_mode: true,
			child: new St.Bin({
				style_class: 'pin-button-content',
				child: new St.Icon({
					style_class: 'search-entry-icon',
					gicon: loadIcon(ext, Icon.Pin),
				}),
			}),
		});
		right.add_child(this._pinButton);

		// Bind properties
		this._pinButton.bind_property('checked', this, 'pinned', GObject.BindingFlags.BIDIRECTIONAL);

		this.ext.settings.connectObject(
			'changed::exclude-pinned',
			this.search.bind(this),
			'changed::exclude-tagged',
			this.search.bind(this),
			this,
		);

		// Connect signals
		this.connect('notify::text', this.search.bind(this));
		this.clutter_text.activatable = true;
		this.clutter_text.connect('activate', () => this.emit('activate'));
		this.clutter_text.connect('key-press-event', (_text, event: Clutter.Event) => this._keyPressEvent(event));
	}

	get pinned() {
		return this._pinned;
	}

	set pinned(pinned: boolean) {
		this._pinned = pinned;
		this.search();
		this.notify('pinned');
	}

	get tag() {
		return this._tag;
	}

	set tag(tag: Tag | null) {
		this._tag = tag;
		this._menu.tag = tag;
		this.search();

		this._itemButton.style_class = 'search-entry-button item-button' + (tag ? ` ${tag}` : '');

		this.notify('tag');
	}

	get type() {
		return this._type;
	}

	set type(type: ItemType | null) {
		this._type = type;
		this._menu.selected = type;
		this.search();
		this.notify('type');
	}

	get searchQuery(): SearchQuery {
		const excludePinned = this.ext.settings.get_boolean('exclude-pinned');
		const excludeTagged = this.ext.settings.get_boolean('exclude-tagged');
		const query = this.text;

		let change: SearchChange;
		if (!this._prevSearch) {
			change = SearchChange.Different;
		} else {
			// Query
			let queryChange: SearchChange;
			if (query === this._prevSearch.query) queryChange = SearchChange.Same;
			else if (query.includes(this._prevSearch.query)) queryChange = SearchChange.MoreStrict;
			else if (this._prevSearch.query.includes(query)) queryChange = SearchChange.LessStrict;
			else queryChange = SearchChange.Different;

			change = queryChange;

			// Pinned
			const prevUnpinned = this._prevSearch.matchesPinned(false);
			const prevPinned = this._prevSearch.matchesPinned(true);
			const unpinned = (!this.pinned && !excludePinned) || !this.pinned;
			const pinned = (!this.pinned && !excludePinned) || this.pinned;

			let pinnedChange: SearchChange;
			if (prevUnpinned === unpinned && prevPinned === pinned) pinnedChange = SearchChange.Same;
			else if (prevUnpinned !== unpinned && prevPinned !== pinned) pinnedChange = SearchChange.Different;
			else if ((prevUnpinned && !unpinned) || (prevPinned && !pinned)) pinnedChange = SearchChange.MoreStrict;
			else pinnedChange = SearchChange.LessStrict;

			if (pinnedChange !== SearchChange.Same)
				change =
					change === SearchChange.Same || change === pinnedChange ? pinnedChange : SearchChange.Different;

			// Tagged
			let taggedChange: SearchChange;
			if (this._prevSearch.excludeTagged !== excludeTagged) taggedChange = SearchChange.Different;
			else if (this.tag !== null) {
				if (this._prevSearch.tag === null && !excludeTagged) taggedChange = SearchChange.MoreStrict;
				else if (this._prevSearch.tag === this.tag) taggedChange = SearchChange.Same;
				else taggedChange = SearchChange.Different;
			} else {
				if (this._prevSearch.tag === null) taggedChange = SearchChange.Same;
				else if (excludeTagged) taggedChange = SearchChange.Different;
				else taggedChange = SearchChange.LessStrict;
			}

			if (taggedChange !== SearchChange.Same)
				change =
					change === SearchChange.Same || change === taggedChange ? taggedChange : SearchChange.Different;

			// Type
			let typeChange: SearchChange;
			if (this._prevSearch.type === this.type) typeChange = SearchChange.Same;
			else if (this.type === null) typeChange = SearchChange.LessStrict;
			else if (this._prevSearch.type === null) typeChange = SearchChange.MoreStrict;
			else typeChange = SearchChange.Different;

			if (typeChange !== SearchChange.Same)
				change = change === SearchChange.Same || change === typeChange ? typeChange : SearchChange.Different;
		}

		return new SearchQuery(
			change,
			query,
			this.pinned,
			excludePinned,
			this.tag,
			excludeTagged,
			this.type,
			this._collator!,
		);
	}

	public setPickerMode(active: boolean, hintText?: string): void {
		this._pickerMode = active;
		this._itemButton.visible = !active;
		this._pinButton.visible = !active;
		this.hint_text = active ? (hintText ?? _('Search emojis…')) : _('Type to search');
		this.updateResultCountUi();
	}

	private hasActiveFilter(): boolean {
		if (this._pickerMode) return this.text.length > 0;
		return this.text.length > 0 || this._pinned || this._tag !== null || this._type !== null;
	}

	private updateResultCountUi(): void {
		const active = this.hasActiveFilter();
		this._clearButton.visible = active;

		if (this._lastTotalCount <= 0) {
			this._resultCountLabel.text = '';
			this._resultCountLabel.visible = false;
			return;
		}

		if (active || this._lastMatchedCount !== this._lastTotalCount) {
			this._resultCountLabel.text = `${this._lastMatchedCount} / ${this._lastTotalCount}`;
		} else {
			this._resultCountLabel.text = `${this._lastTotalCount}`;
		}
		this._resultCountLabel.visible = this._pickerMode || !this.has_style_class_name('spotlight-composer');
	}

	public setResultCount(matched: number, total: number): void {
		this._lastMatchedCount = matched;
		this._lastTotalCount = total;
		this.updateResultCountUi();
	}

	public clearFilters(): void {
		this._searchSuspended = true;
		this.text = '';
		this.pinned = false;
		this.tag = null;
		this.type = null;
		this._searchSuspended = false;

		this.updateResultCountUi();
		this.search();
	}

	public toggleOperatorToken(token: string): void {
		if (token === '/regex/') {
			const existingMatch = /\/[^/\s]*\/[imsu]*/.exec(this.text);
			this.clutter_text.grab_key_focus();
			if (existingMatch) {
				const start = existingMatch.index + 1;
				const end = this.text.indexOf('/', start);
				if (end >= start) {
					this.clutter_text.set_selection(start, end);
				}
				return;
			}

			const needsSpace = this.text.length > 0 && !/\s$/.test(this.text);
			const prefix = needsSpace ? `${this.text} ` : this.text;
			this.text = `${prefix}//`;
			const cursorPos = prefix.length + 1;
			this.clutter_text.set_cursor_position(cursorPos);
			return;
		}

		const colonIdx = token.indexOf(':');
		const keyPrefix = colonIdx > 0 ? token.slice(0, colonIdx + 1).toLowerCase() : '';
		const targetLower = token.toLowerCase();
		const parts = this.text.trim().length > 0 ? this.text.trim().split(/\s+/) : [];
		const exactIdx = parts.findIndex((p) => p.toLowerCase() === targetLower);

		if (exactIdx !== -1) {
			parts.splice(exactIdx, 1);
		} else if (keyPrefix.length > 0) {
			const prefixIdx = parts.findIndex((p) => p.toLowerCase().startsWith(keyPrefix));
			if (prefixIdx !== -1) {
				parts[prefixIdx] = token;
			} else {
				parts.push(token);
			}
		} else {
			parts.push(token);
		}

		this.text = parts.join(' ');
		this.clutter_text.grab_key_focus();
		this.clutter_text.set_cursor_position(this.text.length);
	}

	private search() {
		if (this._searchSuspended) return;

		this.updateResultCountUi();

		const query = this.searchQuery;
		const previous = this._prevSearch;
		if (previous && query.equals(previous)) return;

		this._prevSearch = query;
		this.emit('search', query);
	}

	public selectTag(index: number) {
		const tag = Tags[index] ?? null;
		this.tag = this.tag === tag ? null : tag;
	}

	public nextTag() {
		this.tag = this.tag ? (Tags[Tags.indexOf(this.tag) + 1] ?? null) : Tags[0];
	}

	public prevTag() {
		this.tag = this.tag ? (Tags[Tags.indexOf(this.tag) - 1] ?? null) : Tags[Tags.length - 1]!;
	}

	public nextType() {
		this.type = this.type ? (ItemTypes[ItemTypes.indexOf(this.type) + 1] ?? null) : ItemTypes[0];
	}

	public prevType() {
		this.type = this.type
			? (ItemTypes[ItemTypes.indexOf(this.type) - 1] ?? null)
			: ItemTypes[ItemTypes.length - 1]!;
	}

	private _keyPressEvent(event: Clutter.Event) {
		const key = event.get_key_symbol();

		// Navigate focus to type button: left + left & cursor at start
		const cursor = this.clutter_text.get_cursor_position();
		const start = cursor === 0 || (this.text.length === 0 && cursor === -1);
		if ((key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left) && start) {
			this.primary_icon!.first_child!.grab_key_focus();
			return Clutter.EVENT_STOP;
		}

		// Navigate focus to right controls: right + right & cursor at end
		const end = cursor === this.text.length || cursor === -1;
		if ((key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) && end) {
			const target = this._clearButton.visible ? this._clearButton : this.secondary_icon!.last_child!;
			target.grab_key_focus();
			return Clutter.EVENT_STOP;
		}

		// Toggle pinned search
		if (
			this.ext.shortcutsManager?.getShortcutForKeyBinding(key, event.get_state()) === Shortcut.TogglePinnedSearch
		) {
			this.pinned = !this.pinned;
			return Clutter.EVENT_STOP;
		}

		// Clear tag/type: backspace
		if (this.text.length === 0 && key === Clutter.KEY_BackSpace) {
			this.tag = null;
			this.type = null;
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	private _leftKeyPressEvent(event: Clutter.Event) {
		const key = event.get_key_symbol();
		if (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) {
			this.clutter_text.grab_key_focus();
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	private _rightKeyPressEvent(event: Clutter.Event) {
		const key = event.get_key_symbol();
		const focused = global.stage.get_key_focus();
		if (key === Clutter.KEY_Left || key === Clutter.KEY_KP_Left) {
			if (focused === this.secondary_icon!.last_child && this._clearButton.visible) {
				this._clearButton.grab_key_focus();
			} else {
				this.clutter_text.grab_key_focus();
			}
			return Clutter.EVENT_STOP;
		}

		if (key === Clutter.KEY_Right || key === Clutter.KEY_KP_Right) {
			if (focused === this._clearButton) {
				this.secondary_icon!.last_child!.grab_key_focus();
				return Clutter.EVENT_STOP;
			}
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override vfunc_style_changed(): void {
		super.vfunc_style_changed();

		const themeNode = this.get_theme_node();
		this.natural_width = themeNode.get_max_width();
	}

	override vfunc_scroll_event(event: Clutter.Event): boolean {
		const direction = event.get_scroll_direction();
		const swap = this.ext.settings.get_boolean('swap-scroll-shortcut');
		if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT) {
			if (event.has_control_modifier() !== swap) {
				this.prevTag();
			} else {
				this.prevType();
			}
		} else if (direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT) {
			if (event.has_control_modifier() !== swap) {
				this.nextTag();
			} else {
				this.nextType();
			}
		}

		return Clutter.EVENT_PROPAGATE;
	}

	override destroy() {
		this.ext.settings.disconnectObject(this);
		this._menu.destroy();
		this._collator = undefined;

		super.destroy();
	}
}
