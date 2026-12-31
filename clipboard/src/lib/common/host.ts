import type { ConsoleLike, Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { HLJSApi } from 'highlight.js';
import type { BunWorkerClient } from '../misc/bunWorker.js';
import type { ClipboardSettings } from './settings.js';

export interface ClipboardHost extends Extension {
	readonly logger: ConsoleLike;
	readonly settings: ClipboardSettings;
	readonly bunWorker: BunWorkerClient;
	readonly hljs: HLJSApi | null | undefined;
	readonly notificationManager: {
		warning(title: string, body: string, ...actions: [string, () => void][]): void;
	} | undefined;
	fallbackToLocalHljs(): void;
}
