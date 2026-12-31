import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { registerClass } from '../../common/gjs.js';
import type { SearchSnippet } from '../../misc/searchParser.js';

interface ConstructorProps {
	tabWidth: number;
}

/**
 * Truncate text for card previews before trimming, normalization, or syntax highlighting.
 * Skips leading blank lines while preserving indentation on the first non-blank line.
 */
export function truncatePreview(text: string, maxChars: number = 4096, maxLines: number = 40): string {
	let start = 0;
	let lineStart = 0;
	while (start < text.length) {
		const ch = text.charCodeAt(start);
		if (ch === 32 || ch === 9) {
			start++;
		} else if (ch === 10) {
			start++;
			lineStart = start;
		} else {
			break;
		}
	}
	start = lineStart;

	const limit = Math.min(text.length, start + maxChars);
	let end = start;
	let lines = 0;
	while (end < limit) {
		if (text.charCodeAt(end) === 10) {
			lines++;
			if (lines >= maxLines) break;
		}
		end++;
	}

	return text.slice(start, end);
}

/**
 * Remove leading/trailing blank lines (empty lines or lines containing just spaces/tabs)
 * @param text The text to trim
 */
export function trim(text: string): string {
	return text.replace(/^([ \t]*\n)*/, '').replace(/(\n[ \t]*)*$/, '');
}

/**
 * Normalize indentation by replacing tabs with spaces and removing any leading indentation
 * @param text The text to normalize
 * @param tabWidth The number of spaces in a tab
 */
export function normalizeIndentation(text: string, tabWidth: number): string {
	// Replace tabs with spaces
	text = text.replaceAll('\t', ' '.repeat(tabWidth));

	// Remove leading indentation
	let length = Number.MAX_SAFE_INTEGER;
	for (const match of text.matchAll(/^ *(?! |$)/gm)) {
		length = Math.min(length, match[0].length);
	}

	if (length === Number.MAX_SAFE_INTEGER) return text;

	return text.replace(new RegExp('^' + ' '.repeat(length), 'gm'), '');
}

export function snippetsEqual(a: SearchSnippet | null, b: SearchSnippet | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.startLine !== b.startLine || a.text !== b.text || a.matchRanges.length !== b.matchRanges.length) {
		return false;
	}
	for (let i = 0; i < a.matchRanges.length; i++) {
		if (a.matchRanges[i]![0] !== b.matchRanges[i]![0] || a.matchRanges[i]![1] !== b.matchRanges[i]![1]) {
			return false;
		}
	}
	return true;
}

export function renderSnippetMarkup(snippet: SearchSnippet, light: boolean, showLineHint: boolean): string {
	const bg = light ? '#F6D32D' : '#E5A50A';
	const fg = '#000000';
	const { text, matchRanges, startLine } = snippet;

	let out = '';
	let cursor = 0;
	for (const [start, end] of matchRanges) {
		const s = Math.max(cursor, start);
		const e = Math.min(text.length, end);
		if (s > cursor) {
			out += GLib.markup_escape_text(text.slice(cursor, s), -1);
		}
		if (e > s) {
			out += `<span bgcolor="${bg}" fgcolor="${fg}" weight="bold">${GLib.markup_escape_text(text.slice(s, e), -1)}</span>`;
		}
		cursor = Math.max(cursor, e);
	}
	if (cursor < text.length) {
		out += GLib.markup_escape_text(text.slice(cursor), -1);
	}

	if (showLineHint && startLine > 1) {
		return `<span alpha="55%">… L${startLine}</span>\n${out}`;
	}

	return out;
}

@registerClass({
	Properties: {
		'label': GObject.ParamSpec.string('label', null, null, GObject.ParamFlags.READWRITE, ''),
		'tab-width': GObject.ParamSpec.int('tab-width', null, null, GObject.ParamFlags.READWRITE, 1, 8, 4),
	},
})
export class Label extends St.Label {
	private _tabWidth: number = 4;
	private _label: string = '';
	private _searchSnippet: SearchSnippet | null = null;

	constructor(props: Partial<St.Label.ConstructorProps> & Partial<ConstructorProps>) {
		super(props);

		const params = {
			...{ tabWidth: 4 },
			...props,
		} as ConstructorProps;

		this._tabWidth = params.tabWidth;
		this.updateLabel();
	}

	get label() {
		return this._label;
	}

	set label(text: string) {
		if (this._label === text) return;

		this._label = text;
		this.updateLabel();
		this.notify('label');
	}

	get tabWidth() {
		return this._tabWidth;
	}

	set tabWidth(tabWidth: number) {
		if (this._tabWidth === tabWidth) return;
		this._tabWidth = tabWidth;
		this.updateLabel();
		this.notify('tab-width');
	}

	get searchSnippet(): SearchSnippet | null {
		return this._searchSnippet;
	}

	set searchSnippet(snippet: SearchSnippet | null) {
		if (snippetsEqual(this._searchSnippet, snippet)) return;
		this._searchSnippet = snippet;
		this.updateLabel();
	}

	private updateLabel() {
		if (this._searchSnippet) {
			this.clutter_text.set_markup(renderSnippetMarkup(this._searchSnippet, false, true));
			return;
		}

		this.clutter_text.use_markup = false;
		this.text = normalizeIndentation(trim(truncatePreview(this.label)), this.tabWidth);
	}
}
