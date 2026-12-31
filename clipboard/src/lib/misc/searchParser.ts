import type { ItemType, Tag } from '../common/constants.js';
import type { CodeMetadata, Metadata } from '../database/database.js';

export interface ParsedRegex {
	pattern: string;
	flags: string;
}

export interface ParsedSearchQuery {
	terms: string[];
	regexes: ParsedRegex[];
	type: ItemType | null;
	tag: Tag | null;
	excludeTagged: boolean;
	pinned: boolean;
	excludePinned: boolean;
	lang: string | null;
	hasTextCriteria: boolean;
	hasAnyFilter: boolean;
}

export interface SearchSnippet {
	text: string;
	startLine: number;
	matchRanges: [number, number][];
}

const TYPE_MAP: Record<string, ItemType> = {
	text: 'Text',
	code: 'Code',
	image: 'Image',
	img: 'Image',
	file: 'File',
	files: 'Files',
	link: 'Link',
	url: 'Link',
	character: 'Character',
	char: 'Character',
	color: 'Color',
	colour: 'Color',
	group: 'Group',
	batch: 'Group',
};

const TAG_SET = new Set<Tag>(['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate']);

const LANG_ALIASES: Record<string, string> = {
	ts: 'typescript',
	js: 'javascript',
	py: 'python',
	sh: 'bash',
	rs: 'rust',
	rb: 'ruby',
	yml: 'yaml',
	md: 'markdown',
	cs: 'csharp',
};

const VALID_REGEX_FLAGS = new Set(['i', 'm', 's', 'u']);

const MAX_SNIPPET_RANGES = 60;

function sanitizeRegexFlags(rawFlags: string): string | null {
	let flags = '';
	for (const ch of rawFlags) {
		if (!VALID_REGEX_FLAGS.has(ch)) return null;
		if (!flags.includes(ch)) flags += ch;
	}
	return flags.length > 0 ? flags : 'i';
}

function tryParseRegexToken(token: string): ParsedRegex | null {
	if (!token.startsWith('/') || token.length < 3) return null;

	// Find last unescaped slash
	let closingSlash = -1;
	for (let i = token.length - 1; i > 0; i--) {
		if (token[i] !== '/') continue;
		let backslashes = 0;
		for (let j = i - 1; j >= 0 && token[j] === '\\'; j--) {
			backslashes++;
		}
		if (backslashes % 2 === 0) {
			closingSlash = i;
			break;
		}
	}

	if (closingSlash <= 1) return null;

	const pattern = token.slice(1, closingSlash);
	const rawFlags = token.slice(closingSlash + 1);
	const flags = sanitizeRegexFlags(rawFlags);
	if (flags === null) return null;

	try {
		new RegExp(pattern, flags);
		return { pattern, flags };
	} catch {
		return null;
	}
}

function tokenizeQuery(raw: string): string[] {
	const tokens: string[] = [];
	let i = 0;
	const len = raw.length;

	while (i < len) {
		while (i < len && /\s/.test(raw[i]!)) i++;
		if (i >= len) break;

		const ch = raw[i]!;
		if (ch === '"') {
			i++;
			let phrase = '';
			while (i < len) {
				const c = raw[i]!;
				if (c === '\\' && i + 1 < len && raw[i + 1] === '"') {
					phrase += '"';
					i += 2;
				} else if (c === '"') {
					i++;
					break;
				} else {
					phrase += c;
					i++;
				}
			}
			if (phrase.length > 0) tokens.push(`"${phrase}"`);
			continue;
		}

		if (ch === '/') {
			const start = i;
			i++;
			let foundClose = false;
			while (i < len) {
				const c = raw[i]!;
				if (c === '\\' && i + 1 < len) {
					i += 2;
					continue;
				}
				if (c === '/') {
					i++;
					foundClose = true;
					break;
				}
				if (/\s/.test(c)) break;
				i++;
			}

			if (foundClose) {
				while (i < len && !/\s/.test(raw[i]!)) i++;
			}

			tokens.push(raw.slice(start, i));
			continue;
		}

		const start = i;
		while (i < len && !/\s/.test(raw[i]!)) i++;
		tokens.push(raw.slice(start, i));
	}

	return tokens;
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
	const terms: string[] = [];
	const regexes: ParsedRegex[] = [];
	let type: ItemType | null = null;
	let tag: Tag | null = null;
	let excludeTagged = false;
	let pinned = false;
	let excludePinned = false;
	let lang: string | null = null;

	const tokens = tokenizeQuery(raw);
	for (const token of tokens) {
		if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
			const phrase = token.slice(1, -1);
			if (phrase.length > 0) terms.push(phrase);
			continue;
		}

		if (token.startsWith('/')) {
			const parsedRegex = tryParseRegexToken(token);
			if (parsedRegex) {
				regexes.push(parsedRegex);
				continue;
			}
		}

		const colonIndex = token.indexOf(':');
		if (colonIndex > 0) {
			const key = token.slice(0, colonIndex).toLowerCase();
			const value = token.slice(colonIndex + 1).toLowerCase();

			if (value.length > 0) {
				if (key === 'type') {
					const mapped = TYPE_MAP[value];
					if (mapped) {
						type = mapped;
						continue;
					}
				} else if (key === 'tag') {
					if (value === 'none' || value === 'untagged') {
						excludeTagged = true;
						tag = null;
						continue;
					}
					if (TAG_SET.has(value as Tag)) {
						tag = value as Tag;
						excludeTagged = false;
						continue;
					}
				} else if (key === 'pinned') {
					if (value === 'true' || value === 'yes' || value === '1') {
						pinned = true;
						excludePinned = false;
						continue;
					}
					if (value === 'false' || value === 'no' || value === '0') {
						excludePinned = true;
						pinned = false;
						continue;
					}
				} else if (key === 'is') {
					if (value === 'pinned') {
						pinned = true;
						excludePinned = false;
						continue;
					}
					if (value === 'unpinned') {
						excludePinned = true;
						pinned = false;
						continue;
					}
				} else if (key === 'lang') {
					lang = value;
					continue;
				}
			}
		}

		if (token.length > 0) terms.push(token);
	}

	const hasTextCriteria = terms.length > 0 || regexes.length > 0;
	const hasAnyFilter =
		hasTextCriteria || type !== null || tag !== null || excludeTagged || pinned || excludePinned || lang !== null;

	return {
		terms,
		regexes,
		type,
		tag,
		excludeTagged,
		pinned,
		excludePinned,
		lang,
		hasTextCriteria,
		hasAnyFilter,
	};
}

export function matchesLanguage(metadata: Metadata | null, langFilter: string): boolean {
	if (!metadata) return false;
	const codeMeta = metadata as Partial<CodeMetadata>;
	const lang = codeMeta.language;
	if (!lang) return false;

	const rawFilter = langFilter.toLowerCase();
	const canonical = LANG_ALIASES[rawFilter] ?? rawFilter;
	const id = lang.id.toLowerCase();
	const name = lang.name.toLowerCase();

	return id.includes(rawFilter) || name.includes(rawFilter) || id.includes(canonical) || name.includes(canonical);
}

function findFirstMatchIndex(content: string, parsed: ParsedSearchQuery): number {
	const lowerContent = content.toLowerCase();
	let best = -1;

	for (const term of parsed.terms) {
		const idx = lowerContent.indexOf(term.toLowerCase());
		if (idx !== -1 && (best === -1 || idx < best)) {
			best = idx;
		}
	}

	for (const r of parsed.regexes) {
		try {
			const re = new RegExp(r.pattern, r.flags);
			const match = re.exec(content);
			if (match && (best === -1 || match.index < best)) {
				best = match.index;
			}
		} catch {
			// Skip invalid regex
		}
	}

	return best;
}

function collectMatchRanges(text: string, parsed: ParsedSearchQuery): [number, number][] {
	const ranges: [number, number][] = [];
	const lowerText = text.toLowerCase();

	for (const term of parsed.terms) {
		const lowerTerm = term.toLowerCase();
		if (lowerTerm.length === 0) continue;

		let from = 0;
		while (ranges.length < MAX_SNIPPET_RANGES) {
			const idx = lowerText.indexOf(lowerTerm, from);
			if (idx === -1) break;
			ranges.push([idx, idx + lowerTerm.length]);
			from = idx + lowerTerm.length;
		}
	}

	for (const r of parsed.regexes) {
		if (ranges.length >= MAX_SNIPPET_RANGES) break;
		try {
			const flags = r.flags.includes('g') ? r.flags : `${r.flags}g`;
			const re = new RegExp(r.pattern, flags);
			let match: RegExpExecArray | null;
			while (ranges.length < MAX_SNIPPET_RANGES && (match = re.exec(text)) !== null) {
				if (match[0].length === 0) {
					re.lastIndex = match.index + 1;
					continue;
				}
				ranges.push([match.index, match.index + match[0].length]);
			}
		} catch {
			// Skip invalid regex
		}
	}

	if (ranges.length <= 1) return ranges;

	ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);

	const merged: [number, number][] = [ranges[0]!];
	for (let i = 1; i < ranges.length; i++) {
		const prev = merged[merged.length - 1]!;
		const curr = ranges[i]!;
		if (curr[0] <= prev[1]) {
			if (curr[1] > prev[1]) prev[1] = curr[1];
		} else {
			merged.push(curr);
		}
	}

	return merged;
}

export function buildSearchSnippet(
	content: string,
	parsed: ParsedSearchQuery,
	maxLines: number = 18,
	maxChars: number = 2048,
): SearchSnippet | null {
	if (!parsed.hasTextCriteria || content.length === 0) return null;

	const firstMatch = findFirstMatchIndex(content, parsed);
	if (firstMatch === -1) return null;
	if (content.length <= maxChars && firstMatch < maxChars - 120 && !content.includes('\n')) {
		return { text: content, startLine: 1, matchRanges: collectMatchRanges(content, parsed) };
	}

	// Compute 1-based line number and line boundaries for the first match
	let matchLine = 1;
	let lineStart = 0;
	for (let i = 0; i < firstMatch; i++) {
		if (content.charCodeAt(i) === 10) {
			matchLine++;
			lineStart = i + 1;
		}
	}

	let lineEnd = content.indexOf('\n', firstMatch);
	if (lineEnd === -1) lineEnd = content.length;

	// Start up to 2 lines before the match line
	const targetStartLine = Math.max(1, matchLine - 2);
	let windowStart = 0;
	if (targetStartLine > 1) {
		let curLine = 1;
		for (let i = 0; i < lineStart; i++) {
			if (content.charCodeAt(i) === 10) {
				curLine++;
				if (curLine === targetStartLine) {
					windowStart = i + 1;
					break;
				}
			}
		}
	}

	let text: string;
	let startLine: number;

	// Handle very long single lines or matches that fall beyond the char window
	if (firstMatch - windowStart >= maxChars - 120 || lineEnd - lineStart > maxChars) {
		const sliceStart = Math.max(lineStart, firstMatch - 120);
		const sliceEnd = Math.min(content.length, sliceStart + maxChars);
		const prefix = sliceStart > lineStart ? '…' : '';
		text = prefix + content.slice(sliceStart, sliceEnd);
		startLine = matchLine;
	} else {
		const limit = Math.min(content.length, windowStart + maxChars);
		let end = windowStart;
		let lines = 0;
		while (end < limit) {
			if (content.charCodeAt(end) === 10) {
				lines++;
				if (lines >= maxLines) break;
			}
			end++;
		}
		text = content.slice(windowStart, end);
		startLine = targetStartLine;
	}

	const matchRanges = collectMatchRanges(text, parsed);
	return { text, startLine, matchRanges };
}
