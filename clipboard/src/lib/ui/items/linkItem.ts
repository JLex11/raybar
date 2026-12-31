import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { LinkItemSettings } from '../../common/settings.js';
import { ClipboardEntry } from '../../database/database.js';
import { ClipboardItem } from './clipboardItem.js';

export function linkPreviewAllowed(settings: LinkItemSettings, url: string): boolean {
	if (!settings.get_boolean('show-link-preview')) return false;
	const patterns = settings.get_strv('link-preview-exclusion-patterns');
	try {
		return patterns.length === 0 || !new RegExp(patterns.join('|')).test(url.trim());
	} catch {
		return false;
	}
}

@registerClass()
export class LinkItem extends ClipboardItem {
	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		super(ext, entry, Icon.Link, _('Link'));
	}
}
