// Spotlight: appearance preferences page
// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {choice, toggle, watch} from './rows.js';

export function addAppearance(page, settings) {
    const style = new Adw.PreferencesGroup({title: _('Style')});
    page.add(style);
    choice(style, settings, 'theme-preference', _('Theme'), {
        default: _('Follow system'), dark: _('Dark'), light: _('Light'),
    });
    choice(style, settings, 'accent-style', _('Selection'), {
        raycast: _('Neutral'), macos: _('Blue'),
    });

    const layout = new Adw.PreferencesGroup({title: _('Window')});
    page.add(layout);
    function spin(group, key, title, min, max, step) {
        const row = Adw.SpinRow.new_with_range(min, max, step);
        row.title = title;
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }
    spin(layout, 'popup-width', _('Width (px)'), 480, 900, 20);
    spin(layout, 'vertical-position', _('Distance from the top (%)'), 10, 50, 2);
    spin(layout, 'corner-radius', _('Panel corner radius (px)'), 0, 40, 2);

    const background = new Adw.PreferencesGroup({title: _('Background')});
    page.add(background);
    const effect = new Adw.ComboRow({
        title: _('Effect'),
        model: Gtk.StringList.new([_('No blur'), _('Native blur'), 'Liquid Glass']),
    });
    background.add(effect);
    const radius = spin(background, 'blur-radius', _('Blur radius (px)'), 0, 80, 2);
    const opacity = spin(background, 'background-opacity', _('Opacity (%)'), 20, 100, 5);
    const current = () => settings.get_boolean('liquid-glass-enabled')
        ? 2 : Number(settings.get_boolean('blur-enabled'));
    watch(effect, settings, ['liquid-glass-enabled', 'blur-enabled'], () => {
        effect.selected = current();
        radius.visible = effect.selected === 1;
        opacity.visible = effect.selected !== 2;
        effect.subtitle = effect.selected === 2 ? _('Requires an external popup blur provider') : '';
    });
    effect.connect('notify::selected', () => {
        const selected = effect.selected;
        if (current() === selected)
            return;
        if (selected !== 2)
            settings.set_boolean('blur-enabled', selected === 1);
        settings.set_boolean('liquid-glass-enabled', selected === 2);
    });

    const results = new Adw.PreferencesGroup({title: _('Results')});
    page.add(results);
    const compact = toggle(results, settings, 'compact-providers', _('Compact category column'));
    settings.bind('unified-results-enabled', compact, 'visible',
        Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
    toggle(results, settings, 'show-action-bar', _('Show the action bar'));
}
