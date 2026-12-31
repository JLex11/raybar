import Clutter from 'gi://Clutter';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { loadIcon } from '../../common/icons.js';
import { keyChips, label, reveal } from './historyPreview.js';

export interface HistoryAction {
	name: string;
	icon: string;
	run: () => void;
	key?: string;
	separator?: boolean;
	danger?: boolean;
}

@registerClass()
export class HistoryActions extends St.Widget {
	private readonly menu = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL,
		style_class: 'history-menu', x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
		x_expand: true, y_expand: true, reactive: true });
	readonly search = new St.Entry({ hint_text: _('Search actions…'), style_class: 'history-search' });
	private readonly scroll = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER,
		vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, min_height: 0, y_expand: true });
	private readonly list = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL });
	private readonly empty = label(_('No matching actions'), 'history-muted');
	private rows: St.Button[] = [];
	private index = 0;
	private previousFocus: Clutter.Actor | null = null;
	private limit = 0;

	constructor(private ext: ClipboardService, private restore: () => void) {
		super({ layout_manager: new Clutter.BinLayout(), visible: false, x_expand: true, y_expand: true });
		const shade = new St.Button({ style_class: 'history-shade', x_expand: true, y_expand: true });
		shade.connect('clicked', () => this.dismiss());
		this.add_child(shade);
		this.add_child(this.menu);
		this.search.primary_icon = new St.Icon({ icon_name: 'system-search-symbolic', icon_size: 16 });
		this.menu.add_child(this.search);
		this.menu.add_child(this.empty);
		this.menu.add_child(this.scroll);
		this.scroll.set_child(this.list);
		this.search.connect('notify::text', () => this.filter());
		this.search.clutter_text.connect('activate', () => this.rows[this.index]?.emit('clicked', 1));
	}

	open(actions: HistoryAction[], height: number) {
		this.list.destroy_all_children();
		this.previousFocus = global.stage.get_key_focus();
		this.limit = height;
		this.search.text = '';
		for (const action of actions) {
			const box = new St.BoxLayout({ style_class: 'history-inline', x_expand: true });
			box.add_child(new St.Icon({ gicon: loadIcon(this.ext, action.icon), icon_size: 16 }));
			box.add_child(label(action.name, '', true));
			if (action.key) box.add_child(keyChips(action.key));
			const row = new St.Button({ style_class: 'history-action', child: box, accessible_name: action.name });
			if (action.separator) row.add_style_class_name('separated');
			if (action.danger) row.add_style_class_name('destructive');
			row.connect('clicked', () => {
				this.dismiss();
				action.run();
			});
			this.list.add_child(row);
		}
		this.filter();
		this.show();
		this.search.grab_key_focus();
		reveal(this.ext, this.menu, 9);
	}

	private filter() {
		const query = this.search.text.trim().toLocaleLowerCase();
		this.rows = (this.list.get_children() as St.Button[]).filter(row => {
			row.visible = row.accessible_name!.toLocaleLowerCase().includes(query);
			row.remove_style_pseudo_class('selected');
			return row.visible;
		});
		this.index = 0;
		this.empty.visible = !this.rows.length;
		const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		const rows = Math.max(1, Math.min(7, this.rows.length));
		const gap = this.rows.some(row => row.has_style_class_name('separated')) ? 8 : 0;
		this.menu.height = Math.min(this.limit - 70 * scale, (60 + rows * 34 + gap) * scale);
		this.rows[0]?.add_style_pseudo_class('selected');
		this.scroll.vadjustment.value = 0;
	}

	key(key: number) {
		if (key !== Clutter.KEY_Up && key !== Clutter.KEY_Down) return false;
		if (!this.rows.length) return true;
		this.rows[this.index]!.remove_style_pseudo_class('selected');
		this.index = (this.index + this.rows.length + (key === Clutter.KEY_Up ? -1 : 1)) % this.rows.length;
		const row = this.rows[this.index]!;
		row.add_style_pseudo_class('selected');
		const adj = this.scroll.vadjustment;
		adj.value = Math.max(row.y + row.height - adj.page_size, Math.min(row.y, adj.value));
		return true;
	}

	dismiss(restore = true) {
		if (!this.visible) return;
		this.hide();
		this.rows = [];
		this.list.destroy_all_children();
		const focus = this.previousFocus;
		this.previousFocus = null;
		if (!restore) return;
		if (focus?.mapped) focus.grab_key_focus();
		else this.restore();
	}
}
