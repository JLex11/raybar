// Spotlight: shortcut preferences page
// SPDX-License-Identifier: GPL-3.0-or-later

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import {watch} from './rows.js';

export function buildShortcutPage(settings) {
    const group = new Adw.PreferencesGroup({
        title: _('Keyboard Shortcut'),
        description: _('Set the shortcut to open Spotlight'),
    });

    const shortcutRow = new Adw.ActionRow({
        title: _('Toggle shortcut'),
        subtitle: _('Click here, then press a key combination'),
    });

    const shortcutLabel = new Gtk.Label({
        halign: Gtk.Align.END,
        valign: Gtk.Align.CENTER,
    });
    shortcutRow.add_suffix(shortcutLabel);
    shortcutRow.set_activatable(true);

    const eventController = new Gtk.EventControllerKey();
    let capturing = false;
    watch(shortcutRow, settings, ['toggle-shortcut'], () => {
        capturing = false;
        shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
    });

    shortcutRow.connect('activated', () => {
        capturing = true;
        shortcutLabel.label = _('Press a key combination…');
        shortcutRow.grab_focus();
    });

    eventController.connect('key-pressed', (_controller, keyval, keycode, state) => {
        if (!capturing)
            return false;

        const mask = state & Gtk.accelerator_get_default_mod_mask() & ~Gdk.ModifierType.LOCK_MASK;
        if (keyval === Gdk.KEY_Escape && mask === 0) {
            capturing = false;
            shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
            return true;
        }

        if (keyval === Gdk.KEY_Control_L || keyval === Gdk.KEY_Control_R ||
            keyval === Gdk.KEY_Shift_L || keyval === Gdk.KEY_Shift_R ||
            keyval === Gdk.KEY_Alt_L || keyval === Gdk.KEY_Alt_R ||
            keyval === Gdk.KEY_Super_L || keyval === Gdk.KEY_Super_R ||
            keyval === Gdk.KEY_Caps_Lock) {
            return true;
        }

        const character = Gdk.keyval_to_unicode(keyval);
        if (!Gtk.accelerator_valid(keyval, mask) ||
            ((mask === 0 || mask === Gdk.ModifierType.SHIFT_MASK) &&
             (character !== 0 || [Gdk.KEY_Home, Gdk.KEY_Left, Gdk.KEY_Up, Gdk.KEY_Right,
                 Gdk.KEY_Down, Gdk.KEY_Page_Up, Gdk.KEY_Page_Down, Gdk.KEY_End,
                 Gdk.KEY_Tab, Gdk.KEY_Return].includes(keyval))))
            return true;
        const binding = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask);
        if (!binding)
            return true;
        settings.set_strv('toggle-shortcut', [binding]);
        shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
        capturing = false;
        return true;
    });

    shortcutRow.connect('notify::has-focus', () => {
        if (capturing && !shortcutRow.has_focus) {
            capturing = false;
            shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
        }
    });

    shortcutRow.add_controller(eventController);
    group.add(shortcutRow);

    const resetRow = new Adw.ActionRow({
        title: _('Reset to default'),
        subtitle: _('Set shortcut to Ctrl+Space'),
    });
    const resetButton = new Gtk.Button({
        label: _('Reset'),
        valign: Gtk.Align.CENTER,
    });
    resetButton.connect('clicked', () => {
        settings.reset('toggle-shortcut');
        shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
    });
    resetRow.add_suffix(resetButton);
    group.add(resetRow);

    const quickKeysRow = new Adw.SwitchRow({
        title: _('Quick Keys (Alt+1–9)'),
        subtitle: _('Show result numbers and launch with Alt+1 through Alt+9'),
    });
    settings.bind('quick-keys-enabled', quickKeysRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(quickKeysRow);

    return group;
}

function formatShortcut(shortcutArray) {
    if (!shortcutArray || shortcutArray.length === 0)
        return _('Not set (will default to Ctrl+Space)');
    const shortcut = shortcutArray[0];
    return shortcut
        .replace(/<Super>/g, 'Super+')
        .replace(/<Meta>/g, 'Meta+')
        .replace(/<Control>/g, 'Ctrl+')
        .replace(/<Shift>/g, 'Shift+')
        .replace(/<Alt>/g, 'Alt+');
}
