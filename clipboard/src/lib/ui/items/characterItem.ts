import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { ClipboardEntry } from '../../database/database.js';
import { ClipboardItem } from './clipboardItem.js';

@registerClass()
export class CharacterItem extends ClipboardItem {
	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		super(ext, entry, Icon.Character, _('Char'));
		this.add_style_class_name('character-item');
	}
}
