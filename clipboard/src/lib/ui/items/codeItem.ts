import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { detectCode } from '../../common/codeDetection.js';
import { registerClass } from '../../common/gjs.js';
import { Icon } from '../../common/icons.js';
import { CodeItemSettings } from '../../common/settings.js';
import { ClipboardEntry, Language } from '../../database/database.js';
import { ClipboardItem } from './clipboardItem.js';

@registerClass()
export class CodeItem extends ClipboardItem {
	private readonly codeSettings: CodeItemSettings;
	private _detection: Promise<void> | null = null;
	private _sequence = 0;

	constructor(ext: ClipboardService, entry: ClipboardEntry) {
		const metadata = entry.metadata && 'language' in entry.metadata ? entry.metadata.language : null;
		super(ext, entry, Icon.Code, metadata?.name ? `${_('Code')} · ${metadata.name}` : _('Code'));
		this.codeSettings = ext.settings.get_child('code-item');
		this.codeSettings.connectObject('changed::syntax-highlighting', () => this.detectLanguage(), this);
		entry.connectObject('notify::content', () => this.detectLanguage(), this);
		this.detectLanguage();
	}

	get languageDetection(): Promise<void> | null {
		return this._detection;
	}

	private detectLanguage() {
		const sequence = ++this._sequence;
		this._detection = null;
		const metadata = this.entry.metadata && 'language' in this.entry.metadata ? this.entry.metadata.language : null;
		if (metadata || !this.codeSettings.get_boolean('syntax-highlighting')) return;
		const content = this.entry.content;
		const store = (language: Language | null) => {
			if (sequence !== this._sequence) return;
			this._detection = null;
			const current = this.entry.metadata && 'language' in this.entry.metadata ? this.entry.metadata.language : null;
			if (language && !current && this.entry.content === content)
				this.entry.metadata = { ...this.entry.metadata, language };
		};
		if (this.ext.bunWorker?.isAvailable) {
			this._detection = this.ext.bunWorker.detectLanguage(content.slice(0, 10000))
				.then(store).catch(() => store(null));
		} else {
			store(detectCode(content, this.ext.hljs));
		}
	}

	override destroy() {
		this._sequence++;
		this.codeSettings.disconnectObject(this);
		this.entry.disconnectObject(this);
		super.destroy();
	}
}
