import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import Preferences from '../../../prefs.js';
import { registerClass } from '../../common/gjs.js';
import { ClipboardSettings, bind_enum } from '../../common/settings.js';
import { makeResettable } from '../utils.js';
import { ShortcutRow } from './shortcutRow.js';

@registerClass()
export class DialogShortcuts extends Adw.PreferencesGroup {
	constructor(prefs: Preferences) {
		super({
			title: _('Dialog'),
		});

		const openDialog = new ShortcutRow(_('Open Clipboard Dialog'), '', true);
		this.add(openDialog);

		const openEmoji = new ShortcutRow(_('Open Emoji Picker'), '', true);
		openEmoji.subtitle = _('Open the dialog directly in emoji picker mode');
		this.add(openEmoji);

		const toggleIncognito = new ShortcutRow(_('Toggle Incognito Mode'), '', true);
		this.add(toggleIncognito);

		const toggleBatchCopy = new ShortcutRow(_('Toggle Batch Copy Mode'), '', true);
		toggleBatchCopy.subtitle = _('Record copied items into a single grouped card');
		this.add(toggleBatchCopy);

		const batchPasteDelay = new Adw.SpinRow({
			title: _('Batch Paste Delay'),
			subtitle: _('Delay in milliseconds between sequential pastes'),
			adjustment: new Gtk.Adjustment({ lower: 20, upper: 1000, step_increment: 10, page_increment: 50 }),
		});
		this.add(batchPasteDelay);

		const openDialogBehaviour = new Adw.ComboRow({
			title: _('Open Clipboard Dialog Behavior'),
			model: Gtk.StringList.new([
				_('Toggle Dialog'),
				_('Open / Select Next Item'),
				_('Quick Cycle (Paste on Release)'),
			]),
		});
		this.add(openDialogBehaviour);

		const cycleNext = new ShortcutRow(_('Cycle Next Item'), '', true);
		cycleNext.subtitle = _('Cycle to the next clipboard item without opening the dialog');
		this.add(cycleNext);

		const cyclePrevious = new ShortcutRow(_('Cycle Previous Item'), '', true);
		cyclePrevious.subtitle = _('Cycle to the previous clipboard item without opening the dialog');
		this.add(cyclePrevious);

		// Bind properties
		const settings: ClipboardSettings = prefs.getSettings();
		settings.bind('open-clipboard-dialog-shortcut', openDialog, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);
		settings.bind('open-emoji-picker-shortcut', openEmoji, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);
		settings.bind('toggle-incognito-mode-shortcut', toggleIncognito, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);
		settings.bind('toggle-batch-copy-shortcut', toggleBatchCopy, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);
		settings.bind('batch-paste-delay', batchPasteDelay, 'value', Gio.SettingsBindFlags.DEFAULT);
		bind_enum(settings, 'open-clipboard-dialog-behavior', openDialogBehaviour, 'selected');
		settings.bind('cycle-next-shortcut', cycleNext, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);
		settings.bind('cycle-previous-shortcut', cyclePrevious, 'shortcuts', Gio.SettingsBindFlags.DEFAULT);

		makeResettable(openDialog, settings, 'open-clipboard-dialog-shortcut');
		makeResettable(openEmoji, settings, 'open-emoji-picker-shortcut');
		makeResettable(toggleIncognito, settings, 'toggle-incognito-mode-shortcut');
		makeResettable(toggleBatchCopy, settings, 'toggle-batch-copy-shortcut');
		makeResettable(batchPasteDelay, settings, 'batch-paste-delay');
		makeResettable(openDialogBehaviour, settings, 'open-clipboard-dialog-behavior');
		makeResettable(cycleNext, settings, 'cycle-next-shortcut');
		makeResettable(cyclePrevious, settings, 'cycle-previous-shortcut');
	}
}
