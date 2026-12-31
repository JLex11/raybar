import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import { ConsoleLike, Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { DbusService } from './lib/common/dbus.js';
import { ClipboardHistory, ClipboardSettings, migrateSettings } from './lib/common/settings.js';
import { SoundManager, tryCreateSoundManager } from './lib/common/sound.js';
import { ClipboardEntry } from './lib/database/database.js';
import { ClipboardEntryTracker } from './lib/database/entryTracker.js';
import { WorkerClient } from './lib/misc/workerClient.js';
import { ClipboardManager } from './lib/misc/clipboard.js';
import { MediaProbe } from './lib/misc/mediaProbe.js';
import { NotificationManager } from './lib/misc/notifications.js';
import { ShortcutManager } from './lib/misc/shortcuts.js';
import { ThemeManager } from './lib/misc/theme.js';
import { ClipboardDialog } from './lib/ui/clipboardDialog.js';
import { ClipboardIndicator } from './lib/ui/indicator.js';

export default class ClipboardService extends Extension {
	public settings!: ClipboardSettings;
	public logger!: ConsoleLike;

	public mediaProbe!: MediaProbe;
	public workerClient!: WorkerClient;

	public themeManager: ThemeManager | undefined;

	public clipboardDialog: ClipboardDialog | undefined;
	private indicator: ClipboardIndicator | undefined;

	private dbus: DbusService | undefined;

	public notificationManager: NotificationManager | undefined;
	private soundManager: SoundManager | undefined;

	public shortcutsManager: ShortcutManager | undefined;

	private entryTracker: ClipboardEntryTracker | undefined;
	private historyTimeoutId: number = -1;
	private updateHistory: boolean = false;

	public clipboardManager: ClipboardManager | undefined;
	public ready!: Promise<void>;
	public closed = Promise.resolve();

	override enable() {
		this.settings = this.getSettings();
		migrateSettings(this.settings);

		this.logger = this.getLogger?.() ?? console;
		const error = this.logger.error.bind(this.logger);

		// Workers
		this.mediaProbe = new MediaProbe(this);
		this.workerClient = new WorkerClient(this);

		// Theme
		this.themeManager = new ThemeManager(this);

		// UI
		this.clipboardDialog = new ClipboardDialog(this);
		this.clipboardDialog.connectObject(
			'notify::opened',
			async () => {
				this.workerClient.setPanelOpen(!!this.clipboardDialog?.opened);
				// Update the history when the dialog is closed and an update was scheduled while the dialog was open
				if (!this.clipboardDialog?.opened && this.updateHistory) {
					await this.entryTracker?.deleteOldest();
				}
			},
			'paste',
			async (_: unknown, entry: ClipboardEntry) => {
				await this.clipboardManager?.pasteEntry(entry);
				this.indicator?.showEntry(entry);
			},
			'paste-batch',
			async (_: unknown, entries: ClipboardEntry[]) => {
				await this.clipboardManager?.pasteEntries(entries);
			},
			'group-batch',
			async (_: unknown, entries: ClipboardEntry[]) => {
				await this.clipboardManager?.createGroupFromEntries(entries);
			},
			'modal-released',
			() => this.clipboardManager?.onModalReleased(),
			'clear-history',
			(_: unknown, history: ClipboardHistory) => this.entryTracker?.clear(history),
			this,
		);

		this.indicator = new ClipboardIndicator(this);
		this.indicator.connectObject(
			'open-dialog',
			() => this.clipboardDialog?.open(),
			'toggle-batch-copy',
			() => this.clipboardManager?.toggleBatchRecording(),
			'clear-history',
			(_: unknown, history: ClipboardHistory) => this.entryTracker?.clear(history),
			this,
		);

		// DBus
		this.dbus = new DbusService(super.getSettings().get_string('previous-clipboard-interface'));
		this.dbus.connectObject(
			'toggle',
			() => this.clipboardDialog?.toggle(),
			'show',
			() => this.clipboardDialog?.open(),
			'hide',
			() => this.clipboardDialog?.close(),
			'clear-history',
			(_: unknown, history: ClipboardHistory | -1) => this.entryTracker?.clear(history === -1 ? null : history),
			this,
		);

		// Feedback
		this.notificationManager = new NotificationManager(this);
		const settings = this.settings;
		tryCreateSoundManager(this)
			.then((soundManager) => {
				// The extension may have been disabled in the meantime
				if (settings === this.settings) this.soundManager = soundManager ?? undefined;
				else soundManager?.destroy();
			})
			.catch(error);

		// Shortcuts
		this.shortcutsManager = new ShortcutManager(this, this.clipboardDialog);
		this.shortcutsManager.connectObject(
			'open-clipboard-dialog',
			() => this.clipboardDialog?.dialogShortcut(),
			'open-emoji-picker',
			() => this.clipboardDialog?.openInMode('emoji'),
			'toggle-incognito-mode',
			() => this.indicator?.toggleIncognito(),
			'toggle-batch-copy',
			() => this.clipboardManager?.toggleBatchRecording(),
			'cycle-next',
			async () => {
				const entry = this.clipboardDialog?.cycleEntry(1);
				if (!entry) return;
				await this.clipboardManager?.copyEntry(entry, false);
				this.indicator?.showEntry(entry);
				this.notificationManager?.notification(entry);
			},
			'cycle-previous',
			async () => {
				const entry = this.clipboardDialog?.cycleEntry(-1);
				if (!entry) return;
				await this.clipboardManager?.copyEntry(entry, false);
				this.indicator?.showEntry(entry);
				this.notificationManager?.notification(entry);
			},
			this,
		);

		// Database
		this.entryTracker = new ClipboardEntryTracker(this);
		this.ready = this.initEntryTracker();
		this.ready.catch(error);
		this.initHistoryTimeout().catch(error);

		this.settings.connectObject(
			'changed::database-location',
			this.initEntryTracker.bind(this),
			'changed::database-backend',
			this.initEntryTracker.bind(this),
			'changed::history-time',
			this.initHistoryTimeout.bind(this),
			this,
		);

		// Clipboard Manager
		this.clipboardManager = new ClipboardManager(this, this.entryTracker);
		this.clipboardManager.connectObject(
			'clipboard',
			(_: unknown, entry: ClipboardEntry) => {
				this.clipboardDialog?.addEntry(entry);
				this.indicator?.showEntry(entry);
				this.indicator?.animate();
				this.notificationManager?.notification(entry);
				this.soundManager?.playSound();
			},
			'text',
			(_: unknown, text: string) => {
				this.indicator?.showText(text);
				this.indicator?.animate();
				this.notificationManager?.textNotification(text);
				this.soundManager?.playSound();
			},
			'image',
			(_: unknown, image: Uint8Array, width: number, height: number) => {
				this.indicator?.showImageBytes(image);
				this.indicator?.animate();
				this.notificationManager?.imageNotification(image, width, height);
				this.soundManager?.playSound();
			},
			'batch-recording-changed',
			(_: unknown, recording: boolean, count: number) => {
				this.indicator?.setBatchRecording(recording, count);
			},
			this,
		);
	}

	private async initEntryTracker() {
		const entryTracker = this.entryTracker;
		if (!entryTracker || !entryTracker.shouldInit) return;

		this.clipboardDialog?.clearEntries();
		const entries = await entryTracker.init();
		// The extension may have been disabled in the meantime
		if (entryTracker !== this.entryTracker) return;

		this.clipboardDialog?.addEntries(entries);
	}

	private async initHistoryTimeout() {
		if (this.historyTimeoutId >= 0) GLib.source_remove(this.historyTimeoutId);

		const historyTime = this.settings?.get_int('history-time');
		if (historyTime === undefined || historyTime === 0) return;

		const entryTracker = this.entryTracker;
		await entryTracker?.deleteOldest();
		// The extension may have been disabled in the meantime
		if (entryTracker !== this.entryTracker) return;

		this.historyTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
			// Do not update the history if the dialog is open
			this.updateHistory = this.clipboardDialog?.opened ?? false;
			if (this.updateHistory) return GLib.SOURCE_CONTINUE;

			if (this.entryTracker?.checkOldest()) {
				this.entryTracker?.deleteOldest().catch(this.logger.error.bind(this.logger));
			}

			return GLib.SOURCE_CONTINUE;
		});
	}

	override disable() {
		// UI
		this.clipboardDialog?.disconnectObject(this);
		this.clipboardDialog?.destroy();
		this.indicator?.disconnectObject(this);
		this.indicator?.destroy();
		this.clipboardDialog = undefined;
		this.indicator = undefined;

		// Theme
		this.themeManager?.destroy();
		this.themeManager = undefined;

		// DBus
		this.dbus?.disconnectObject(this);
		this.dbus?.destroy();
		this.dbus = undefined;

		// Feedback
		this.notificationManager?.destroy();
		this.notificationManager = undefined;
		this.soundManager?.destroy();
		this.soundManager = undefined;

		// Shortcuts
		this.shortcutsManager?.disconnectObject(this);
		this.shortcutsManager?.destroy();
		this.shortcutsManager = undefined;

		// Database
		const error = this.logger?.error.bind(this.logger) ?? console.error;
		const worker = this.workerClient;
		this.workerClient = undefined!;
		const tracker = this.entryTracker;
		this.entryTracker = undefined;
		if (tracker) {
			this.closed = tracker
				.destroy()
				.catch(error)
				.finally(() => worker?.destroy());
		} else {
			worker?.destroy();
		}

		if (this.historyTimeoutId >= 0) GLib.source_remove(this.historyTimeoutId);
		this.historyTimeoutId = -1;

		// Clipboard Manager
		this.clipboardManager?.disconnectObject(this);
		this.clipboardManager?.destroy();
		this.clipboardManager = undefined;

		// Workers
		this.mediaProbe?.destroy();
		this.mediaProbe = undefined!;

		// Globals
		this.settings?.disconnectObject(this);
		this.settings = undefined!;
	}

	override getSettings(schema = 'org.gnome.shell.extensions.spotlight.clipboard'): Gio.Settings & ClipboardSettings {
		return super.getSettings(schema) as Gio.Settings & ClipboardSettings;
	}
}
