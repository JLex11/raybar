import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import Preferences from '../../../prefs.js';
import { registerClass } from '../../common/gjs.js';
import { Settings, bind_enum } from '../../common/settings.js';
import { makeResettable } from '../utils.js';

@registerClass()
export class ClipboardAppearance extends Adw.PreferencesGroup {
	constructor(prefs: Preferences) {
		super({ title: _('Clipboard') });
		const settings = prefs.getSettings();

		const animation = new Adw.SpinRow({
			title: _('Animation Duration'),
			subtitle: _('Duration of opening and closing animations in milliseconds (0 to disable)'),
			adjustment: new Gtk.Adjustment({ lower: 0, upper: 300, step_increment: 25, page_increment: 25, value: 150 }),
		});
		settings.bind(Settings.DialogAnimationDuration, animation, 'value', Gio.SettingsBindFlags.DEFAULT);
		makeResettable(animation, settings, Settings.DialogAnimationDuration);
		this.add(animation);

		const scrollbar = new Adw.SwitchRow({
			title: _('Show Scrollbar'),
			subtitle: _('Show a scrollbar when items overflow'),
		});
		settings.bind('show-scrollbar', scrollbar, 'active', Gio.SettingsBindFlags.DEFAULT);
		this.add(scrollbar);

		const tabWidth = new Adw.SpinRow({
			title: _('Tab Width'),
			subtitle: _('Change the width of a tab character in the clipboard items'),
			adjustment: new Gtk.Adjustment({ lower: 1, upper: 8, step_increment: 1, value: 4 }),
		});
		settings.bind('tab-width', tabWidth, 'value', Gio.SettingsBindFlags.DEFAULT);
		makeResettable(tabWidth, settings, 'tab-width');
		this.add(tabWidth);

		const controls = new Adw.ComboRow({
			title: _('Header Controls Visibility'),
			subtitle: _('The visibility of the header controls'),
			model: Gtk.StringList.new([_('Visible'), _('Visible on Hover'), _('Hidden')]),
		});
		bind_enum(settings, 'header-controls-visibility', controls, 'selected');
		makeResettable(controls, settings, 'header-controls-visibility');
		this.add(controls);
	}
}
