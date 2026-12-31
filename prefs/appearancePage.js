// Spotlight: appearance preferences page
// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {homeViewEnabled} from '../lib/core/homeView.js';

// Theme options. Default follows the system style, dark and light force a specific appearance.
const THEMES = [
    { value: 'default', label: 'Default', subtitle: 'Follow GNOME system style' },
    { value: 'dark', label: 'Dark', subtitle: 'Always use dark appearance' },
    { value: 'light', label: 'Light', subtitle: 'Always use light appearance' },
];

const MONITOR_MODES = [
    { value: 'cursor', label: 'Monitor with cursor' },
    { value: 'primary', label: 'Primary monitor' },
    { value: 'focused', label: 'Focused window monitor' },
];

const ACCENT_STYLES = [
    { value: 'raycast', label: 'Raycast Neutral' },
    { value: 'macos', label: 'macOS Blue' },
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

    const accentRow = new Adw.ComboRow({
        title: 'Selection accent',
        subtitle: 'Neutral translucent highlight (Raycast) or vibrant blue (macOS)',
    });
    const accentList = new Gtk.StringList();
    for (const a of ACCENT_STYLES)
        accentList.append(a.label);
    accentRow.set_model(accentList);
    accentRow.set_selected(optionValueToIndex(ACCENT_STYLES, settings.get_string('accent-style')));
    accentRow.connect('notify::selected', () => {
        settings.set_string('accent-style', optionIndexToValue(ACCENT_STYLES, accentRow.get_selected(), 'raycast'));
    });
    group.add(accentRow);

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

    const cornerRadiusRow = Adw.SpinRow.new_with_range(0, 40, 2);
    cornerRadiusRow.set_title('Corner radius (px)');
    cornerRadiusRow.set_subtitle('Border radius shared with Blur my Shell Liquid Glass and native blur');
    settings.bind('corner-radius', cornerRadiusRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(cornerRadiusRow);

    const monitorRow = new Adw.ComboRow({
        title: 'Target monitor',
        subtitle: 'Which monitor Spotlight opens on',
    });
    const monitorList = new Gtk.StringList();
    for (const m of MONITOR_MODES)
        monitorList.append(m.label);
    monitorRow.set_model(monitorList);
    monitorRow.set_selected(optionValueToIndex(MONITOR_MODES, settings.get_string('target-monitor')));
    monitorRow.connect('notify::selected', () => {
        settings.set_string('target-monitor', optionIndexToValue(MONITOR_MODES, monitorRow.get_selected(), 'cursor'));
    });
    group.add(monitorRow);

    const verticalPosRow = Adw.SpinRow.new_with_range(10, 50, 2);
    verticalPosRow.set_title('Vertical position (%)');
    verticalPosRow.set_subtitle('Distance from the top of the monitor (default 22%)');
    settings.bind('vertical-position', verticalPosRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(verticalPosRow);

    const compactProvidersRow = new Adw.SwitchRow({
        title: 'Compact category column',
        subtitle: 'Show only category icons on the left to maximize result width',
    });
    settings.bind('compact-providers', compactProvidersRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(compactProvidersRow);

    const actionBarRow = new Adw.SwitchRow({
        title: 'Action bar footer',
        subtitle: 'Show contextual status and keycap hints at the bottom',
    });
    settings.bind('show-action-bar', actionBarRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(actionBarRow);

    const homeViewRow = new Adw.SwitchRow({
        title: 'Home view when empty',
        subtitle: 'Show quick modes and recent searches before typing',
    });
    const syncHome = () => homeViewRow.active = homeViewEnabled(settings);
    syncHome();
    const homeChanged = settings.connect('changed::home-view-enabled', syncHome);
    const clipboardChanged = settings.connect('changed::clipboard-enabled', syncHome);
    homeViewRow.connect('notify::active', () => {
        if (homeViewRow.active !== homeViewEnabled(settings))
            settings.set_boolean('home-view-enabled', homeViewRow.active);
    });
    homeViewRow.connect('destroy', () => {
        settings.disconnect(homeChanged);
        settings.disconnect(clipboardChanged);
    });
    group.add(homeViewRow);

    const unifiedResultsRow = new Adw.SwitchRow({
        title: 'Unified Raycast results list',
        subtitle: 'Render all providers in one list ranked by usage (frecency)',
    });
    settings.bind('unified-results-enabled', unifiedResultsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(unifiedResultsRow);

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

function optionValueToIndex(options, value) {
    for (let i = 0; i < options.length; i++) {
        if (options[i].value === value)
            return i;
    }
    return 0;
}

function optionIndexToValue(options, idx, fallback) {
    if (idx >= 0 && idx < options.length)
        return options[idx].value;
    return fallback;
}
