import type { LinkMetadata, Metadata } from '../src/lib/database/database.js';
import type { SearchSnippet, WorkerRequestMap } from '../src/lib/misc/workerProtocol.js';
import { buildSearchSnippet, matchesLanguage, parseSearchQuery } from '../src/lib/misc/searchParser.js';

export interface SearchRow {
	id: number;
	type: string;
	content: string;
	title: string | null;
	metadata: string | null;
}

function getSearchableTexts(
	type: string,
	content: string,
	title: string,
	metadata: Metadata | null,
): string[] {
	if (type === 'Image') return title ? [title] : [];

	const texts: string[] = [content];
	if (title) texts.push(title);

	if (type === 'Link' && metadata) {
		const linkMeta = metadata as Partial<LinkMetadata>;
		if (linkMeta.title) texts.push(linkMeta.title);
		if (linkMeta.description) texts.push(linkMeta.description);
	}

	return texts;
}

export function searchEntries(
	params: WorkerRequestMap['db.search']['params'],
	select: (sql: string, bindings: string[], includeContent: boolean) => SearchRow[],
): WorkerRequestMap['db.search']['result'] {
	const parsed = parseSearchQuery(params.query);
	const empty: WorkerRequestMap['db.search']['result'] = { ids: [], snippets: {} };

	const pinned = params.pinned || parsed.pinned;
	const excludePinned = params.excludePinned || parsed.excludePinned;
	if (pinned && excludePinned) return empty;

	if (params.tag !== null && parsed.tag !== null && params.tag !== parsed.tag) return empty;
	const tag = params.tag ?? parsed.tag;
	const excludeTagged = params.excludeTagged || parsed.excludeTagged;
	if (tag !== null && excludeTagged) return empty;

	if (params.type !== null && parsed.type !== null && params.type !== parsed.type) return empty;
	let type = params.type ?? parsed.type;
	if (parsed.lang !== null) {
		if (type !== null && type !== 'Code') return empty;
		type = 'Code';
	}

	const clauses: string[] = [];
	const bindings: string[] = [];

	if (pinned) {
		clauses.push('c.pinned = 1');
	} else if (excludePinned) {
		clauses.push('c.pinned = 0');
	}

	if (tag !== null) {
		clauses.push('c.tag = ?');
		bindings.push(tag);
	} else if (excludeTagged) {
		clauses.push('c.tag IS NULL');
	}

	if (type !== null) {
		clauses.push('c.type = ?');
		bindings.push(type);
	}

	for (const term of parsed.terms) {
		if (term.length >= 3) {
			const phrase = `"${term.replaceAll('"', '""')}"`;
			const contentTitleExpr = `{content title} : ${phrase}`;
			clauses.push(`(
				(c.type = 'Link' AND c.id IN (SELECT rowid FROM clipboard_fts WHERE clipboard_fts MATCH ?))
				OR (c.type = 'Image' AND c.id IN (SELECT rowid FROM clipboard_fts WHERE title MATCH ?))
				OR (c.type NOT IN ('Link', 'Image') AND c.id IN (SELECT rowid FROM clipboard_fts WHERE clipboard_fts MATCH ?))
			)`);
			bindings.push(phrase, phrase, contentTitleExpr);
		} else if (term.length > 0) {
			clauses.push(`(
				instr(lower(COALESCE(c.title, '')), lower(?)) > 0
				OR (c.type != 'Image' AND instr(lower(c.content), lower(?)) > 0)
				OR (c.type = 'Link' AND instr(lower(COALESCE(c.metadata, '')), lower(?)) > 0)
			)`);
			bindings.push(term, term, term);
		}
	}

	const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
	const needsRowData = parsed.lang !== null || parsed.regexes.length > 0 || parsed.hasTextCriteria;

	if (!needsRowData) {
		const rows = select(`SELECT c.id FROM clipboard c ${whereSql} ORDER BY c.datetime DESC`, bindings, false);
		return { ids: rows.map((r) => r.id), snippets: {} };
	}

	const compiledRegexes = parsed.regexes.map((r) => new RegExp(r.pattern, r.flags));
	const rows = select(
		`SELECT c.id, c.type, c.content, c.title, c.metadata
		 FROM clipboard c ${whereSql} ORDER BY c.datetime DESC`,
		bindings,
		true,
	);

	const ids: number[] = [];
	const snippets: Record<number, SearchSnippet> = {};

	for (const row of rows) {
		let metadata: Metadata | null = null;
		if (row.metadata) {
			try {
				const parsedMeta = JSON.parse(row.metadata) as object | null;
				if (parsedMeta) metadata = parsedMeta as Metadata;
			} catch {
				// Ignore malformed metadata JSON
			}
		}

		if (parsed.lang !== null && !matchesLanguage(metadata, parsed.lang)) {
			continue;
		}

		if (compiledRegexes.length > 0) {
			const texts = getSearchableTexts(row.type, row.content, row.title ?? '', metadata);
			const allMatch = compiledRegexes.every((re) => texts.some((t) => re.test(t)));
			if (!allMatch) continue;
		}

		ids.push(row.id);

		if (parsed.hasTextCriteria && (row.type === 'Text' || row.type === 'Code')) {
			const snippet = buildSearchSnippet(row.content, parsed);
			if (snippet) snippets[row.id] = snippet;
		}
	}

	return { ids, snippets };
}
