// Spotlight: preferences window
// SPDX-License-Identifier: GPL-3.0-or-later
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {buildShortcutPage} from './prefs/shortcutPage.js';
import {buildAppearancePage} from './prefs/appearancePage.js';
import {buildAboutPage} from './prefs/aboutPage.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

// Each category gets its own page tab in the sidebar covering keyboard
// shortcuts, appearance theme and the about section.
export default class SpotlightPreferences extends ExtensionPreferences {
    async fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const keyboardPage = new Adw.PreferencesPage({
            title: 'Keyboard',
            icon_name: 'input-keyboard-symbolic',
        });
        keyboardPage.add(buildShortcutPage(settings));
        const group = new Adw.PreferencesGroup({title: 'Clipboard and emojis'});
        const enabled = new Adw.SwitchRow({
            title: 'Enable clipboard history and emoji picker',
            subtitle: 'Copied content can be saved to disk. Disable any previous clipboard manager first.',
        });
        settings.bind('clipboard-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(enabled);
        const integrated = new Adw.SwitchRow({
            title: 'Open clipboard and emoji shortcuts in Spotlight',
            subtitle: 'Turn off to use the separate panel with its own position and orientation.',
        });
        settings.bind('clipboard-in-launcher', integrated, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(integrated);
        const migration = new Adw.ActionRow({
            title: 'Import a previous clipboard profile',
            subtitle: 'Import before first use. Saved history, images, settings and custom commands are copied into Spotlight. Save memory-only items before disabling the previous manager.',
        });
        const button = new Gtk.Button({label: 'Import', valign: Gtk.Align.CENTER});
        migration.add_suffix(button);
        settings.bind('clipboard-enabled', migration, 'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
        button.sensitive = false;
        button.connect('clicked', async () => {
            if (!GLib.file_test('/usr/bin/python3', GLib.FileTest.IS_EXECUTABLE)) {
                migration.subtitle = 'Import requires Python 3 and PyGObject.';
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
                if (imported)
                    await clipboardPreferences.reloadActions(window);
            } catch (error) {
                console.error(error);
                migration.subtitle = imported
                    ? 'Imported. Reopen preferences before editing actions.'
                    : 'Could not run the import. Check that Python 3 and PyGObject are installed.';
            } finally {
                if (window.get_visible()) {
                    button.sensitive = !imported;
                    enabled.sensitive = true;
                }
            }
        });
        group.add(migration);
        keyboardPage.add(group);
        window.add(keyboardPage);

        const appearancePage = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });
        appearancePage.add(buildAppearancePage(settings));
        window.add(appearancePage);

        let clipboardPreferences;
        try {
            const {default: ClipboardPreferences} = await import('./clipboard/prefs.js');
            clipboardPreferences = new ClipboardPreferences(this.metadata);
            await clipboardPreferences.fillPreferencesWindow(window);
            button.sensitive = true;
        } catch (error) {
            console.error('Could not load clipboard preferences', error);
            enabled.subtitle = 'Clipboard preferences unavailable. Check the installation and GNOME version.';
            enabled.sensitive = enabled.active;
        }

        const aboutPage = new Adw.PreferencesPage({
            title: 'About',
            icon_name: 'help-about-symbolic',
        });
        aboutPage.add(buildAboutPage());
        window.add(aboutPage);

        window.set_search_enabled(true);
    }
}
