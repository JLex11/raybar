// Spotlight: preferences window
// SPDX-License-Identifier: GPL-3.0-or-later
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {buildShortcutPage} from './prefs/shortcutPage.js';
import {addGeneral} from './prefs/generalPage.js';
import {addAppearance} from './prefs/appearancePage.js';
import {buildAboutPage} from './prefs/aboutPage.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export default class SpotlightPreferences extends ExtensionPreferences {
    async fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = (name, title, icon) => new Adw.PreferencesPage({name, title, icon_name: icon});
        const general = page('general', _('General'), 'preferences-system-symbolic');
        const appearance = page('appearance', _('Appearance'), 'applications-graphics-symbolic');
        const shortcuts = page('shortcuts', _('Shortcuts'), 'input-keyboard-symbolic');
        const advanced = page('advanced', _('Advanced'), 'preferences-other-symbolic');
        const enabled = addGeneral(general, settings);
        addAppearance(appearance, settings);
        shortcuts.add(buildShortcutPage(settings));
        window.add(general);
        window.add(appearance);
        const group = new Adw.PreferencesGroup({title: _('Clipboard integration')});
        advanced.add(group);
        const integrated = new Adw.SwitchRow({
            title: _('Open clipboard and emoji shortcuts in Spotlight'),
            subtitle: _('Turn off to use the separate panel with its own position and orientation.'),
        });
        settings.bind('clipboard-in-launcher', integrated, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(integrated);
        const migration = new Adw.ActionRow({
            title: _('Import a previous clipboard profile'),
            subtitle: _('Import before first use. Saved history, images, settings and custom commands are copied into Spotlight. Save memory-only items before disabling the previous manager.'),
        });
        const button = new Gtk.Button({label: _('Import'), valign: Gtk.Align.CENTER});
        migration.add_suffix(button);
        settings.bind('clipboard-enabled', migration, 'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
        button.sensitive = false;
        button.connect('clicked', async () => {
            if (!GLib.file_test('/usr/bin/python3', GLib.FileTest.IS_EXECUTABLE)) {
                migration.subtitle = _('Import requires Python 3 and PyGObject.');
                return;
            }
            button.sensitive = false;
            enabled.sensitive = false;
            let imported = false;
            try {
                const proc = Gio.Subprocess.new(
                    ['/usr/bin/python3', `${this.path}/clipboard/import-clipboard.py`],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
                const [output, error] = await proc.communicate_utf8_async(null, null);
                if (!window.get_visible())
                    return;
                imported = proc.get_successful();
                migration.subtitle = GLib.markup_escape_text((output || error).trim(), -1);
                if (imported) {
                    await clipboardPreferences.reloadActions(window);
                    window.remove(advanced);
                    window.add(advanced);
                    window.set_visible_page(advanced);
                }
            } catch (error) {
                console.error(error);
                migration.subtitle = imported
                    ? _('Imported. Reopen preferences before editing actions.')
                    : _('Could not run the import. Check that Python 3 and PyGObject are installed.');
            } finally {
                if (window.get_visible()) {
                    button.sensitive = !imported;
                    enabled.sensitive = true;
                }
            }
        });
        group.add(migration);

        let clipboardPreferences;
        try {
            const {default: ClipboardPreferences} = await import('./clipboard/prefs.js');
            clipboardPreferences = new ClipboardPreferences(this.metadata);
            await clipboardPreferences.populate(window, settings, appearance, shortcuts, advanced);
            button.sensitive = true;
        } catch (error) {
            console.error('Could not load clipboard preferences', error);
            enabled.subtitle = _('Clipboard preferences unavailable. Check the installation and GNOME version.');
            enabled.sensitive = enabled.active;
            if (!shortcuts.get_parent())
                window.add(shortcuts);
        }
        advanced.add(buildAboutPage(this.metadata));
        window.add(advanced);
        window.set_search_enabled(true);
    }
}
