import Gio from 'gi://Gio';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { ClipboardEntry } from '../../database/database.js';
import { ClipboardItem } from './clipboardItem.js';

export function commonDirectory(files: Gio.File[]): Gio.File {
	return files
		.map((f) => f.get_parent())
		.filter((f) => f !== null)
		.reduce((common, file) => {
			if (common.equal(file)) {
				return common;
			}

			while (!file.has_prefix(common)) {
				common = common.get_parent()!;
			}

			return common;
		});
}

@registerClass()
export class FilesItem extends ClipboardItem {
	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		super(ext, entry, Icon.Folder, _('Files'));
		this.add_style_class_name('files-item');
	}
}
