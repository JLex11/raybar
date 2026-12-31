import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { Color } from '../../common/color.js';
import { ItemType } from '../../common/constants.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { ClipboardEntry, GroupMetadata, GroupSubItem } from '../../database/database.js';
import { resolvePreviewUriAsync, runWhenScrollSettled } from '../components/contentPreview.js';
import { ClipboardItem } from './clipboardItem.js';

function formatSubItemText(item: GroupSubItem): string {
	if (item.title) return item.title;

	switch (item.type) {
		case ItemType.File:
		case ItemType.Files:
			return item.content
				.split('\n')
				.map((uri) => Gio.File.new_for_uri(uri).get_basename() ?? uri)
				.join(', ');
		case ItemType.Image:
			return Gio.File.new_for_uri(item.content).get_basename() ?? _('Image');
		default:
			return item.content.replace(/\s+/g, ' ').trim().slice(0, 120);
	}
}

@registerClass()
export class GroupItem extends ClipboardItem {
	private readonly _grid: St.Widget;
	private readonly _gridLayout: Clutter.GridLayout;
	private _cancellable: Gio.Cancellable = new Gio.Cancellable();

	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		super(ext, entry, Icon.Group, _('Group'));

		this.add_style_class_name('group-item');

		this._gridLayout = new Clutter.GridLayout({
			row_homogeneous: true,
			column_homogeneous: true,
			row_spacing: 4,
			column_spacing: 4,
		});

		this._grid = new St.Widget({
			style_class: 'group-item-grid',
			layout_manager: this._gridLayout,
			x_expand: true,
			y_expand: true,
			clip_to_allocation: true,
		});
		this._content.add_child(this._grid);

		entry.connectObject('notify::metadata', () => this.rebuildGrid(), this);
		this.rebuildGrid();
	}

	private createCell(item: GroupSubItem): St.Bin {
		const cell = new St.Bin({
			style_class: 'group-item-cell',
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			clip_to_allocation: true,
		});

		if (item.type === ItemType.Image) {
			const cancellable = this._cancellable;
			const file = Gio.File.new_for_uri(item.content);
			resolvePreviewUriAsync(this.ext, file, cancellable)
				.then((previewUri) => {
					if (!previewUri || cancellable.is_cancelled()) return;
					runWhenScrollSettled(() => {
						const safeUri = previewUri.replace(/"/g, '\\"');
						cell.style = `background-image: url("${safeUri}"); background-size: cover; background-position: center;`;
					}, cancellable);
				})
				.catch(() => {});
			return cell;
		}

		if (item.type === ItemType.Color) {
			const color = Color.parse(item.content)?.hex()?.toString() ?? item.content.trim();
			cell.style = `background-color: ${color};`;
			const label = new St.Label({
				style_class: 'group-item-cell-text',
				text: color,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			});
			cell.set_child(label);
			return cell;
		}

		const label = new St.Label({
			style_class: 'group-item-cell-text',
			text: formatSubItemText(item),
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.START,
			y_align: Clutter.ActorAlign.START,
		});
		label.clutter_text.line_wrap = true;
		label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		if (item.type === ItemType.Code) {
			label.add_style_class_name('monospace');
		}
		cell.set_child(label);
		return cell;
	}

	private rebuildGrid(): void {
		this._cancellable.cancel();
		this._cancellable = new Gio.Cancellable();
		this._grid.destroy_all_children();

		const meta = this.entry.metadata as Partial<GroupMetadata> | null;
		const items = meta?.items ?? [];
		const hasMore = items.length > 4;
		const visibleItems = hasMore ? items.slice(0, 3) : items.slice(0, 4);

		for (let i = 0; i < visibleItems.length; i++) {
			const cell = this.createCell(visibleItems[i]!);
			this._gridLayout.attach(cell, i % 2, Math.floor(i / 2), 1, 1);
		}

		if (hasMore) {
			const moreCell = new St.Bin({
				style_class: 'group-item-cell group-item-more',
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
				child: new St.Label({
					text: `+${items.length - 3}`,
					x_align: Clutter.ActorAlign.CENTER,
					y_align: Clutter.ActorAlign.CENTER,
				}),
			});
			this._gridLayout.attach(moreCell, 1, 1, 1, 1);
		}
	}

	override destroy() {
		this._cancellable.cancel();
		this.entry.disconnectObject(this);
		super.destroy();
	}
}
