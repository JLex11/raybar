import type { ItemType, Tag } from '../common/constants.js';
import type { Language, Metadata } from '../database/database.js';
import type { SearchSnippet } from './searchParser.js';

export type { SearchSnippet };

export type PickerMode = 'emoji' | 'kaomoji';

export interface EmojiResultItem {
	group?: number;
	char: string;
	baseChar: string;
	name: string;
	esName: string;
	kind: PickerMode;
	hasSkinTones: boolean;
}

export type OcrEntryStatus = 'none' | 'pending' | 'done' | 'empty' | 'failed';

export interface OcrTextResult {
	available: boolean;
	status: OcrEntryStatus;
	text: string;
	lang: string;
}

export interface OcrStatusResult {
	available: boolean;
	enabled: boolean;
	languages: string;
	pending: number;
	done: number;
	empty: number;
	failed: number;
}

export type UpdateableProperty = 'type' | 'content' | 'pinned' | 'tag' | 'datetime' | 'metadata' | 'title';

export interface WorkerEntryDto {
	id: number;
	type: ItemType;
	content: string;
	pinned: boolean;
	tag: Tag | null;
	datetime: string;
	metadata: Metadata | null;
	title: string;
}

export interface WorkerRequestMap {
	'ping': {
		params: Record<string, never>;
		result: { ok: true };
	};
	'db.init': {
		params: { path: string | null };
		result: { entries: WorkerEntryDto[] };
	};
	'db.entries': {
		params: Record<string, never>;
		result: { entries: WorkerEntryDto[] };
	};
	'db.selectConflict': {
		params: { type: ItemType; content: string };
		result: { id: number | null };
	};
	'db.insert': {
		params: { type: ItemType; content: string; metadata: Metadata | null; datetime: string };
		result: { entry: WorkerEntryDto | null };
	};
	'db.updateProperty': {
		params: { id: number; property: UpdateableProperty; value: string | boolean | Metadata | null };
		result: { conflictId: number };
	};
	'db.delete': {
		params: { id: number };
		result: { deleted: boolean };
	};
	'db.deleteOldest': {
		params: { offset: number; olderThanMinutes: number };
		result: { deleted: number[] };
	};
	'db.clear': {
		params: { keepPinnedAndTagged: boolean };
		result: { deleted: number[] };
	};
	'db.close': {
		params: Record<string, never>;
		result: { ok: true };
	};
	'db.search': {
		params: {
			query: string;
			pinned: boolean;
			excludePinned: boolean;
			tag: Tag | null;
			excludeTagged: boolean;
			type: ItemType | null;
		};
		result: { ids: number[]; snippets: Record<number, SearchSnippet> };
	};
	'hljs.detect': {
		params: { code: string };
		result: { language: Language | null };
	};
	'hljs.highlight': {
		params: { code: string; language: string | null; light: boolean };
		result: { markup: string; language: Language | null };
	};
	'hljs.listLanguages': {
		params: Record<string, never>;
		result: { languages: Language[] };
	};
	'img.info': {
		params: { path: string };
		result: { exists: boolean; width: number; height: number; size: number; format: string | null };
	};
	'emoji.query': {
		params: { mode: PickerMode; category: string; query: string; skinTone: number; limit?: number };
		result: { items: EmojiResultItem[]; total: number };
	};
	'emoji.recordUsage': {
		params: { char: string; kind: PickerMode };
		result: { ok: true };
	};
	'ocr.configure': {
		params: { enabled: boolean; languages: string; backfill?: boolean };
		result: { available: boolean; enabled: boolean; languages: string };
	};
	'ocr.getText': {
		params: { id: number; runNow?: boolean };
		result: OcrTextResult;
	};
	'ocr.status': {
		params: Record<string, never>;
		result: OcrStatusResult;
	};
}

export type WorkerOp = keyof WorkerRequestMap;

export interface WorkerRequest<K extends WorkerOp = WorkerOp> {
	id: number;
	op: K;
	params: WorkerRequestMap[K]['params'];
}

export interface WorkerReadyEvent {
	id: 0;
	event: 'ready';
	languages: Language[];
}

export interface WorkerSuccessResponse {
	id: number;
	ok: true;
	result: unknown;
}

export interface WorkerErrorResponse {
	id: number;
	ok: false;
	error: string;
}

export type WorkerResponse = WorkerReadyEvent | WorkerSuccessResponse | WorkerErrorResponse;
