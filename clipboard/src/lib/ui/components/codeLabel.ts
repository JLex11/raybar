import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import type ClipboardService from '../../../service.js';
import { registerClass } from '../../common/gjs.js';
import { CustomColorScheme } from '../../common/settings.js';
import { Language } from '../../database/database.js';
import type { SearchSnippet } from '../../misc/searchParser.js';
import { normalizeIndentation, renderSnippetMarkup, snippetsEqual, trim, truncatePreview } from './label.js';

const Colors = { dark_7: '#000000', light_1: '#FFFFFF' };

export interface CodeLabelConstructorProps {
	code: string;
	language: Language | null;
	syntaxHighlighting: boolean;
	showLineNumbers: boolean;
	tabWidth: number;
}

@registerClass({
	Properties: {
		'code': GObject.ParamSpec.string('code', null, null, GObject.ParamFlags.READWRITE, ''),
		'language': GObject.ParamSpec.jsobject('language', null, null, GObject.ParamFlags.READWRITE),
		'syntax-highlighting': GObject.ParamSpec.boolean(
			'syntax-highlighting',
			null,
			null,
			GObject.ParamFlags.READWRITE,
			true,
		),
		'show-line-numbers': GObject.ParamSpec.boolean(
			'show-line-numbers',
			null,
			null,
			GObject.ParamFlags.READWRITE,
			true,
		),
		'tab-width': GObject.ParamSpec.int('tab-width', null, null, GObject.ParamFlags.READWRITE, 1, 8, 4),
	},
})
export class CodeLabel extends St.Label {

	private _code: string = '';
	private _language: Language | null = null;
	private _tabWidth = 4;
	private _syntaxHighlighting = true;
	private _showLineNumbers = true;

	private _highlighted: string = '';
	private _searchSnippet: SearchSnippet | null = null;
	private _highlightSeq: number = 0;
	private _destroyed: boolean = false;

	public constructor(
		private ext: ClipboardService,
		props: Partial<St.Label.ConstructorProps & CodeLabelConstructorProps>,
		private expanded = false,
	) {
		const { code = '', language = null, syntaxHighlighting = true, showLineNumbers = true,
			tabWidth = 4, ...actor } = props;
		super({ ...actor, min_height: 0, clip_to_allocation: true });
		this.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		this.clutter_text.ellipsize = Pango.EllipsizeMode.END;

		this._code = code;
		this._language = language;
		this._syntaxHighlighting = syntaxHighlighting;
		this._showLineNumbers = showLineNumbers;
		this._tabWidth = tabWidth;
		const theme = ext.themeManager;
		const signal = theme?.connect('notify::color-scheme', this.updateText.bind(this));
		this.connect('destroy', () => {
			this._destroyed = true;
			if (signal) theme?.disconnect(signal);
		});

		this.updateText();
	}

	get code() {
		return this._code;
	}

	set code(code: string) {
		if (this._code === code) return;
		this._code = code;
		this.updateText();
		this.notify('code');
	}

	get language() {
		return this._language;
	}

	set language(language: Language | null) {
		if (this._language === language) return;
		this._language = language;
		this.updateText();
		this.notify('language');
	}

	get syntaxHighlighting() {
		return this._syntaxHighlighting;
	}

	set syntaxHighlighting(syntaxHighlighting: boolean) {
		if (this._syntaxHighlighting === syntaxHighlighting) return;
		this._syntaxHighlighting = syntaxHighlighting;
		this.updateText();
		this.notify('syntax-highlighting');
	}

	get showLineNumbers() {
		return this._showLineNumbers;
	}

	set showLineNumbers(showLineNumbers: boolean) {
		if (this._showLineNumbers === showLineNumbers) return;
		this._showLineNumbers = showLineNumbers;
		this.updateLabel();
		this.notify('show-line-numbers');
	}

	get tabWidth() {
		return this._tabWidth;
	}

	set tabWidth(tabWidth: number) {
		if (this._tabWidth === tabWidth) return;
		this._tabWidth = tabWidth;
		this.updateText();
		this.notify('tab-width');
	}

	get searchSnippet(): SearchSnippet | null {
		return this._searchSnippet;
	}

	set searchSnippet(snippet: SearchSnippet | null) {
		if (snippetsEqual(this._searchSnippet, snippet)) return;
		this._searchSnippet = snippet;
		this.updateText();
	}

	private updateText() {
		if (this._code == null) return;

		const seq = ++this._highlightSeq;

		if (this._searchSnippet) {
			const light = this.ext.themeManager?.colorScheme === CustomColorScheme.Light;
			this._highlighted = renderSnippetMarkup(this._searchSnippet, light, false);
			this.updateLabel();
			return;
		}

		// Trim indentation before highlighting to prevent empty lines
		const text = normalizeIndentation(trim(this.expanded ? this._code : truncatePreview(this._code)), this.tabWidth);
		if (this.syntaxHighlighting && this.ext.workerClient?.isAvailable) {
			this._highlighted = GLib.markup_escape_text(text, -1);
			this.updateLabel();

			const light = this.ext.themeManager?.colorScheme === CustomColorScheme.Light;
			const languageId = this.language?.id ?? null;
			this.ext.workerClient
				.highlight(text, languageId, light)
				.then(({ markup, language }) => {
					if (this._destroyed || seq !== this._highlightSeq) return;

					this._highlighted = markup;
					this.updateLabel();

					// Store detected language
					if (!languageId && language) {
						this._language = language;
						this.notify('language');
					}
				})
				.catch(() => {
					// Keep plain escaped preview on error
				});
			return;
		}

		this._highlighted = GLib.markup_escape_text(text, -1);
		this.updateLabel();
	}

	private updateLabel() {
		let text = this._highlighted;
		const lines = this._highlighted.split('\n');
		this.clutter_text.line_wrap = this.expanded || lines.length === 1;

		if (this.showLineNumbers && lines.length > 1) {
			// Add line numbers
			const color =
				this.ext.themeManager?.colorScheme === CustomColorScheme.Light ? Colors.dark_7 : Colors.light_1;
			const span = `<span color="${color}" alpha="50%">`;
			const startLine = (this._searchSnippet?.startLine ?? 0) + 1;
			const maxWidth = Math.max(2, String(startLine + lines.length - 1).length);
			text = lines
				.map((l, i) => `${span}${(startLine + i).toString().padEnd(maxWidth, ' ')}</span> ${l}`)
				.join('\n');
		}

		// Add blank line to fix the first span not being styled
		this.clutter_text.set_markup('\n' + text);
	}

	override vfunc_allocate(box: Clutter.ActorBox): void {
		this.set_allocation(box);

		const themeNode = this.get_theme_node();
		const contentBox = themeNode.get_content_box(box);
		const scale = this.get_resource_scale();

		// Shift one line up to account for extra blank line
		const layout = this.clutter_text.get_layout();
		const line = layout.get_line_readonly(0);
		const offset = line ? line.get_height() / Pango.SCALE / scale : 0;
		contentBox.y1 -= offset;

		// Fit label to content box without partial clipping
		let y = contentBox.y1;
		for (const l of layout.get_lines_readonly()) {
			const [, extents] = l.get_extents();
			const height = (extents?.height ?? 0) / Pango.SCALE / scale;
			if (y + height <= contentBox.y2) {
				y += height;
			} else {
				contentBox.y2 = Math.ceil(y);
				break;
			}
		}

		this.clutter_text.allocate(contentBox);
	}
}
