// Spotlight: appearance preferences page
// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

// Theme options. Default follows the system style, dark and light force a specific appearance.
const THEMES = [
    { value: 'default', label: 'Default', subtitle: 'Follow GNOME system style' },
    { value: 'dark', label: 'Dark', subtitle: 'Always use dark appearance' },
    { value: 'light', label: 'Light', subtitle: 'Always use light appearance' },
];

export function buildAppearancePage(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Appearance',
        description: 'Choose the visual style and layout',
    });

    const themeRow = new Adw.ComboRow({
        title: 'Theme',
        subtitle: 'Dark, light, or follow system',
    });

    const list = new Gtk.StringList();
    for (const t of THEMES)
        list.append(t.label);
    themeRow.set_model(list);

    const current = settings.get_string('theme-preference');
    themeRow.set_selected(themeValueToIndex(current));

    themeRow.connect('notify::selected', () => {
        settings.set_string(
            'theme-preference',
            themeIndexToValue(themeRow.get_selected()),
        );
    });

    group.add(themeRow);

    const liquidGlassRow = new Adw.SwitchRow({
        title: 'Liquid Glass (Blur my Shell)',
        subtitle: "Use Blur my Shell's popup glass pipeline instead of native blur",
    });
    settings.bind('liquid-glass-enabled', liquidGlassRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(liquidGlassRow);

    const blurRow = new Adw.SwitchRow({
        title: 'Background blur',
        subtitle: 'Apply native GNOME blur behind the popup',
    });
    settings.bind('blur-enabled', blurRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(blurRow);

    const blurRadiusRow = Adw.SpinRow.new_with_range(0, 80, 2);
    blurRadiusRow.set_title('Blur radius');
    blurRadiusRow.set_subtitle('Intensity of the background blur (0-80 px)');
    settings.bind('blur-radius', blurRadiusRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(blurRadiusRow);

    const opacityRow = Adw.SpinRow.new_with_range(20, 100, 5);
    opacityRow.set_title('Background opacity (%)');
    opacityRow.set_subtitle('Window translucency percentage');
    settings.bind('background-opacity', opacityRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(opacityRow);

    const syncNativeBlurSensitivity = () => {
        const enabled = !liquidGlassRow.get_active();
        blurRow.set_sensitive(enabled);
        blurRadiusRow.set_sensitive(enabled);
        opacityRow.set_sensitive(enabled);
    };
    liquidGlassRow.connect('notify::active', syncNativeBlurSensitivity);
    syncNativeBlurSensitivity();

    const widthRow = Adw.SpinRow.new_with_range(480, 900, 20);
    widthRow.set_title('Popup width (px)');
    widthRow.set_subtitle('Width of the Spotlight window');
    settings.bind('popup-width', widthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(widthRow);

    const compactProvidersRow = new Adw.SwitchRow({
        title: 'Compact category column',
        subtitle: 'Show only category icons on the left to maximize result width',
    });
    settings.bind('compact-providers', compactProvidersRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(compactProvidersRow);

    return group;
}

function themeValueToIndex(value) {
    for (let i = 0; i < THEMES.length; i++) {
        if (THEMES[i].value === value)
            return i;
    }
    return 0;
}

function themeIndexToValue(idx) {
    if (idx >= 0 && idx < THEMES.length)
        return THEMES[idx].value;
    return 'default';
}
