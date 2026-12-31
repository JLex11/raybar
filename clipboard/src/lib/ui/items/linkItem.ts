import Gio from 'gi://Gio';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { LinkItemSettings } from '../../common/settings.js';
import { ClipboardEntry } from '../../database/database.js';
import { tryGetMetadata } from '../../misc/link.js';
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
	private readonly linkSettings: LinkItemSettings;
	private _metadataRequest: Gio.Cancellable | null = null;

	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		super(ext, entry, Icon.Link, _('Link'));
		this.add_style_class_name('link-item');
		this.linkSettings = ext.settings.get_child('link-item');
		this.linkSettings.connectObject(
			'changed::show-link-preview', () => this.loadMetadata(),
			'changed::link-preview-exclusion-patterns', () => this.loadMetadata(),
			this,
		);
		entry.connectObject('notify::content', () => this.loadMetadata(), this);
		this.loadMetadata();
	}

	private loadMetadata(): void {
		this._metadataRequest?.cancel();
		this._metadataRequest = null;
		const url = this.entry.content.trim();
		if (this.entry.metadata || !linkPreviewAllowed(this.linkSettings, url)) return;

		const request = new Gio.Cancellable();
		this._metadataRequest = request;
		tryGetMetadata(this.ext, url, request).then(metadata => {
			if (!request.is_cancelled() && this.entry.content.trim() === url && !this.entry.metadata)
				this.entry.metadata = metadata;
		}).catch(() => {});
	}

	override destroy() {
		this._metadataRequest?.cancel();
		this.linkSettings.disconnectObject(this);
		this.entry.disconnectObject(this);
		super.destroy();
	}
}
