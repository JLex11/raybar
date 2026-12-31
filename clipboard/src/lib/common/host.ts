import type { ConsoleLike, Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { WorkerClient } from '../misc/workerClient.js';
import type { ClipboardSettings } from './settings.js';

export interface ClipboardHost extends Extension {
	readonly logger: ConsoleLike;
	readonly settings: ClipboardSettings;
	readonly workerClient: WorkerClient;
	readonly notificationManager: {
		warning(title: string, body: string, ...actions: [string, () => void][]): void;
	} | undefined;
}
