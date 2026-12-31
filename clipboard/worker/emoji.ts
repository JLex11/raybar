// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import type { EmojiResultItem, WorkerRequestMap } from '../src/lib/misc/workerProtocol.js';
import type { EmojiTuple } from './emojiData.js';
import type { KaomojiTuple } from './kaomojiData.js';

const DEFAULT_RECENT_EMOJIS = [
	'😀',
	'😂',
	'🥹',
	'😍',
	'🥰',
	'😎',
	'🤔',
	'😅',
	'😭',
	'🔥',
	'✨',
	'❤️',
	'👍',
	'👏',
	'🙌',
	'🙏',
	'🎉',
	'🚀',
	'💯',
	'✅',
	'⚡',
	'💡',
	'👀',
	'🤝',
];

const DEFAULT_RECENT_KAOMOJIS = [
	'¯\\_(ツ)_/¯',
	'(╯°□°)╯︵ ┻━┻',
	'┬─┬ノ( º _ ºノ)',
	'(づ｡◕‿‿◕｡)づ',
	'(ಥ﹏ಥ)',
	'(ง •̀_•́)ง',
	'(¬_¬)',
	'(ಠ_ಠ)',
	'(◕‿◕)',
	'(*^▽^*)',
	'(♥‿♥)',
	'(*/ω＼*)',
	'(⊙_⊙)',
	'ʕ•ᴥ•ʔ',
	'(=^･ω･^=)',
	'(⌐■_■)',
];

let emojis: readonly EmojiTuple[] | undefined;
let kaomojis: readonly KaomojiTuple[] | undefined;
let emojiByBaseChar: Map<string, EmojiTuple> | undefined;
let kaomojiByChar: Map<string, KaomojiTuple> | undefined;

// Read packaged data in the worker so the JS engine need not compile thousands of literals.
function readCatalog<T>(name: string): readonly T[] {
	const file = Gio.File.new_for_uri(import.meta.url).get_parent()!.get_child(name);
	const [, bytes] = file.load_contents(null);
	return JSON.parse(new TextDecoder().decode(bytes));
}

function indexByChar<T extends EmojiTuple | KaomojiTuple>(data: readonly T[]): Map<string, T> {
	const index = new Map<string, T>();
	for (const tuple of data) index.set(tuple[0], tuple);
	return index;
}

function normalizeSearchText(s: string): string {
	return s
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.trim();
}

type Usage = { char: string; count: number; last_used: number };

function computeFrecency(entry: { count: number; lastUsed: number } | undefined, nowMs: number): number {
	if (!entry) return 0;
	const ageHours = Math.max(0, (nowMs - entry.lastUsed) / 3600000);
	return entry.count / (1 + ageHours / 48);
}

function toEmojiResult(tuple: EmojiTuple, skinTone: number): EmojiResultItem {
	const baseChar = tuple[0];
	const skins = tuple.length === 6 ? tuple[5] : undefined;
	const hasSkinTones = skins !== undefined && skins.length === 5;
	const char = hasSkinTones && skinTone >= 1 && skinTone <= 5 ? (skins[skinTone - 1] ?? baseChar) : baseChar;
	return {
		char,
		baseChar,
		name: tuple[1],
		esName: tuple[2],
		kind: 'emoji',
		group: tuple[4],
		hasSkinTones,
	};
}

function toKaomojiResult(tuple: KaomojiTuple): EmojiResultItem {
	return {
		char: tuple[0],
		baseChar: tuple[0],
		name: tuple[1],
		esName: tuple[2],
		kind: 'kaomoji',
		hasSkinTones: false,
	};
}

export function queryEmojis(params: WorkerRequestMap['emoji.query']['params'], usage: Usage[]): WorkerRequestMap['emoji.query']['result'] {
	const { mode, category, query, skinTone } = params;
	const normQuery = normalizeSearchText(query);
	const nowMs = Date.now();
	const defaultLimit = normQuery.length > 0 ? 120 : mode === 'emoji' ? 240 : 120;
	const limit = params.limit ?? defaultLimit;

	if (mode === 'emoji') {
		const EMOJI_DATA = emojis ??= readCatalog<EmojiTuple>('emojiData.json');
		if (query) {
			emojiByBaseChar ??= indexByChar(EMOJI_DATA);
			const exact = emojiByBaseChar.get(query.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, ''));
			if (exact) return { items: [toEmojiResult(exact, skinTone)], total: 1 };
		}
		if (normQuery.length > 0) {
			const usageMap = usageMapFor(usage);
			const terms = normQuery.split(/\s+/).filter((t) => t.length > 0);
			const scored: { tuple: EmojiTuple; score: number }[] = [];

			for (const tuple of EMOJI_DATA) {
				const keywords = tuple[3];
				if (!terms.every((t) => keywords.includes(t))) continue;

				const enNorm = normalizeSearchText(tuple[1]);
				const esNorm = normalizeSearchText(tuple[2]);
				let score = 1;
				if (enNorm === normQuery || esNorm === normQuery) score = 100;
				else if (enNorm.startsWith(normQuery) || esNorm.startsWith(normQuery)) score = 60;
				else if (keywords.startsWith(normQuery) || keywords.includes(` ${normQuery}`)) score = 30;
				else score = 10;

				score += Math.min(20, computeFrecency(usageMap.get(tuple[0]), nowMs) * 2);
				scored.push({ tuple, score });
			}

			scored.sort((a, b) => b.score - a.score);
			const items = scored.slice(0, limit).map((s) => toEmojiResult(s.tuple, skinTone));
			return { items, total: scored.length };
		}

		if (category === 'recent') {
			emojiByBaseChar ??= indexByChar(EMOJI_DATA);
			const usedChars = Array.from(usageMapFor(usage).entries())
				.map(([ch, u]) => ({ ch, score: computeFrecency(u, nowMs) }))
				.sort((a, b) => b.score - a.score);

			const results: EmojiResultItem[] = [];
			const seen = new Set<string>();
			for (const { ch } of usedChars) {
				const tuple = emojiByBaseChar.get(ch);
				if (!tuple || seen.has(ch)) continue;
				seen.add(ch);
				results.push(toEmojiResult(tuple, skinTone));
				if (results.length >= limit) break;
			}

			if (results.length === 0) {
				for (const ch of DEFAULT_RECENT_EMOJIS) {
					const tuple = emojiByBaseChar.get(ch);
					if (tuple) results.push(toEmojiResult(tuple, skinTone));
				}
			}

			return { items: results, total: results.length };
		}

		const groupNum = Number(category);
		const matches = EMOJI_DATA.filter((tuple) => tuple[4] === groupNum);
		const items = matches.slice(0, limit).map((t) => toEmojiResult(t, skinTone));
		return { items, total: matches.length };
	}

	// kaomoji mode
	const KAOMOJI_DATA = kaomojis ??= readCatalog<KaomojiTuple>('kaomojiData.json');
	if (normQuery.length > 0) {
		const usageMap = usageMapFor(usage);
		const terms = normQuery.split(/\s+/).filter((t) => t.length > 0);
		const scored: { tuple: KaomojiTuple; score: number }[] = [];

		for (const tuple of KAOMOJI_DATA) {
			const keywords = tuple[3];
			if (!terms.every((t) => keywords.includes(t))) continue;

			const enNorm = normalizeSearchText(tuple[1]);
			const esNorm = normalizeSearchText(tuple[2]);
			let score = 1;
			if (enNorm === normQuery || esNorm === normQuery) score = 100;
			else if (enNorm.startsWith(normQuery) || esNorm.startsWith(normQuery)) score = 60;
			else if (keywords.startsWith(normQuery) || keywords.includes(` ${normQuery}`)) score = 30;
			else score = 10;

			score += Math.min(20, computeFrecency(usageMap.get(tuple[0]), nowMs) * 2);
			scored.push({ tuple, score });
		}

		scored.sort((a, b) => b.score - a.score);
		const items = scored.slice(0, limit).map((s) => toKaomojiResult(s.tuple));
		return { items, total: scored.length };
	}

	if (category === 'recent') {
		kaomojiByChar ??= indexByChar(KAOMOJI_DATA);
		const usedChars = Array.from(usageMapFor(usage).entries())
			.map(([ch, u]) => ({ ch, score: computeFrecency(u, nowMs) }))
			.sort((a, b) => b.score - a.score);

		const results: EmojiResultItem[] = [];
		const seen = new Set<string>();
		for (const { ch } of usedChars) {
			const tuple = kaomojiByChar.get(ch);
			if (!tuple || seen.has(ch)) continue;
			seen.add(ch);
			results.push(toKaomojiResult(tuple));
			if (results.length >= limit) break;
		}

		if (results.length === 0) {
			for (const ch of DEFAULT_RECENT_KAOMOJIS) {
				const tuple = kaomojiByChar.get(ch);
				if (tuple) results.push(toKaomojiResult(tuple));
			}
		}

		return { items: results, total: results.length };
	}

	const matches = KAOMOJI_DATA.filter((tuple) => tuple[4] === category);
	const items = matches.slice(0, limit).map(toKaomojiResult);
	return { items, total: matches.length };
}

function usageMapFor(rows: Usage[]) {
	return new Map(rows.map(row => [row.char, { count: row.count, lastUsed: row.last_used }]));
}
