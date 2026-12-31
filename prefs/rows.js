// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

export function toggle(group, settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

export function watch(row, settings, keys, sync) {
    const ids = keys.map(key => settings.connect(`changed::${key}`, sync));
    row.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
    sync();
}

export function choice(group, settings, key, title, options) {
    const values = Object.keys(options);
    const row = new Adw.ComboRow({title, model: Gtk.StringList.new(Object.values(options))});
    watch(row, settings, [key], () => {
        row.selected = Math.max(0, values.indexOf(settings.get_string(key)));
    });
    row.connect('notify::selected', () => {
        const value = values[row.selected];
        if (value && value !== settings.get_string(key))
            settings.set_string(key, value);
    });
    group.add(row);
    return row;
}
