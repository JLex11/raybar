// Spotlight: shortcut preferences page
// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';

export function buildShortcutPage(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcut',
        description: 'Set the shortcut to open Spotlight',
    });

    const shortcutRow = new Adw.ActionRow({
        title: 'Toggle shortcut',
        subtitle: 'Click here, then press a key combination',
    });

    const shortcutLabel = new Gtk.Label({
        label: formatShortcut(settings.get_strv('toggle-shortcut')),
        halign: Gtk.Align.END,
        valign: Gtk.Align.CENTER,
    });
    shortcutRow.add_suffix(shortcutLabel);
    shortcutRow.set_activatable(true);

    const eventController = new Gtk.EventControllerKey();
    let capturing = false;

    shortcutRow.connect('activated', () => {
        capturing = true;
        shortcutLabel.label = 'Press a key combination...';
        shortcutRow.grab_focus();
    });

    eventController.connect('key-pressed', (controller, keyval, keycode, state) => {
        if (!capturing)
            return false;

        if (keyval === Gdk.KEY_Control_L || keyval === Gdk.KEY_Control_R ||
            keyval === Gdk.KEY_Shift_L || keyval === Gdk.KEY_Shift_R ||
            keyval === Gdk.KEY_Alt_L || keyval === Gdk.KEY_Alt_R ||
            keyval === Gdk.KEY_Super_L || keyval === Gdk.KEY_Super_R ||
            keyval === Gdk.KEY_Caps_Lock) {
            return true;
        }

        const mask = state & Gtk.accelerator_get_default_mod_mask();
        const binding = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask);
        if (!binding)
            return true;
        settings.set_strv('toggle-shortcut', [binding]);
        shortcutLabel.label = formatShortcut([binding]);
        capturing = false;
        return true;
    });

    eventController.connect('key-released', () => {
        if (capturing) {
            capturing = false;
            shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
        }
    });

    shortcutRow.add_controller(eventController);
    group.add(shortcutRow);

    const resetRow = new Adw.ActionRow({
        title: 'Reset to default',
        subtitle: 'Set shortcut to Ctrl+Space',
    });
    const resetButton = new Gtk.Button({
        label: 'Reset',
        valign: Gtk.Align.CENTER,
    });
    resetButton.connect('clicked', () => {
        settings.set_strv('toggle-shortcut', ['<Control>space']);
        shortcutLabel.label = formatShortcut(settings.get_strv('toggle-shortcut'));
    });
    resetRow.add_suffix(resetButton);
    group.add(resetRow);

    const quickKeysRow = new Adw.SwitchRow({
        title: 'Quick Keys (Alt+1–9)',
        subtitle: 'Show result numbers and launch with Alt+1 through Alt+9',
    });
    settings.bind('quick-keys-enabled', quickKeysRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(quickKeysRow);

    const windowSwitcherRow = new Adw.SwitchRow({
        title: 'Window Switcher (. prefix)',
        subtitle: 'List open windows with "." and expose them in normal searches',
    });
    settings.bind('window-switcher-enabled', windowSwitcherRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(windowSwitcherRow);

    const groupByMonitorRow = new Adw.SwitchRow({
        title: 'Group windows by monitor',
        subtitle: 'Separate windows by monitor when multiple monitors are connected',
    });
    settings.bind('window-switcher-group-by-monitor', groupByMonitorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(groupByMonitorRow);

    const syncGroupByMonitorSensitivity = () => {
        groupByMonitorRow.set_sensitive(windowSwitcherRow.get_active());
    };
    windowSwitcherRow.connect('notify::active', syncGroupByMonitorSensitivity);
    syncGroupByMonitorSensitivity();

    const searchHistoryRow = new Adw.SwitchRow({
        title: 'Search history (↑/↓)',
        subtitle: 'Remember recent searches and recall them with Up/Down when empty',
    });
    settings.bind('search-history-enabled', searchHistoryRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(searchHistoryRow);

    const clearHistoryRow = new Adw.ActionRow({
        title: 'Clear search history',
    });
    const clearHistoryButton = new Gtk.Button({
        label: 'Clear',
        valign: Gtk.Align.CENTER,
    });
    const syncHistorySubtitle = () => {
        const count = settings.get_strv('search-history').length;
        clearHistoryRow.set_subtitle(
            count === 0
                ? 'History is empty'
                : count === 1
                    ? '1 saved query'
                    : `${count} saved queries`,
        );
        clearHistoryButton.set_sensitive(count > 0);
    };
    clearHistoryButton.connect('clicked', () => {
        settings.set_strv('search-history', []);
        syncHistorySubtitle();
    });
    settings.connect('changed::search-history', syncHistorySubtitle);
    clearHistoryRow.add_suffix(clearHistoryButton);
    syncHistorySubtitle();
    group.add(clearHistoryRow);

    const calculatorRow = new Adw.SwitchRow({
        title: 'Inline Calculator (= / auto)',
        subtitle: 'Instant math, conversions, and dev utils (uuid, base64, chmod, colors)',
    });
    settings.bind('calculator-enabled', calculatorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(calculatorRow);

    const editorOptions = [
        {value: 'auto', label: 'Auto-detect (Antigravity / VS Code / Zed)'},
        {value: 'antigravity', label: 'Antigravity'},
        {value: 'code', label: 'VS Code'},
        {value: 'zed', label: 'Zed'},
        {value: 'xdg-open', label: 'System Default'},
    ];
    const editorRow = new Adw.ComboRow({
        title: 'Projects editor (p prefix)',
        subtitle: 'App used when opening repositories from ~/Proyectos',
    });
    const editorList = new Gtk.StringList();
    for (const opt of editorOptions)
        editorList.append(opt.label);
    editorRow.set_model(editorList);
    const currentEditor = settings.get_string('projects-editor');
    const editorIdx = Math.max(0, editorOptions.findIndex(o => o.value === currentEditor));
    editorRow.set_selected(editorIdx);
    editorRow.connect('notify::selected', () => {
        const chosen = editorOptions[editorRow.get_selected()];
        if (chosen)
            settings.set_string('projects-editor', chosen.value);
    });
    group.add(editorRow);

    const aiRow = new Adw.SwitchRow({
        title: 'AI Assistant (? prefix)',
        subtitle: 'Chat inline with local CLIs (agy, opencode, codex)',
    });
    settings.bind('ai-enabled', aiRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(aiRow);

    const aiProviderOptions = [
        {value: 'agy', label: 'Antigravity (agy)'},
        {value: 'opencode', label: 'OpenCode (opencode)'},
        {value: 'codex', label: 'Codex (codex)'},
    ];
    const aiProviderRow = new Adw.ComboRow({
        title: 'Default AI CLI',
        subtitle: 'Override per query with ?agy, ?oc, or ?cx',
    });
    const aiProviderList = new Gtk.StringList();
    for (const opt of aiProviderOptions)
        aiProviderList.append(opt.label);
    aiProviderRow.set_model(aiProviderList);
    const currentAiProvider = settings.get_string('ai-default-provider');
    const aiIdx = Math.max(0, aiProviderOptions.findIndex(o => o.value === currentAiProvider));
    aiProviderRow.set_selected(aiIdx);
    aiProviderRow.connect('notify::selected', () => {
        const chosen = aiProviderOptions[aiProviderRow.get_selected()];
        if (chosen)
            settings.set_string('ai-default-provider', chosen.value);
    });
    const syncAiSensitivity = () => {
        const active = aiRow.get_active();
        aiProviderRow.set_sensitive(active);
        aiFastModeRow.set_sensitive(active);
    };
    const aiFastModeRow = new Adw.SwitchRow({
        title: 'AI Fast Mode (low reasoning)',
        subtitle: 'Use lower reasoning effort for faster inline responses',
    });
    settings.bind('ai-fast-mode', aiFastModeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    aiRow.connect('notify::active', syncAiSensitivity);
    syncAiSensitivity();
    group.add(aiProviderRow);
    group.add(aiFastModeRow);

    return group;
}

function formatShortcut(shortcutArray) {
    if (!shortcutArray || shortcutArray.length === 0)
        return 'Not set (will default to Ctrl+Space)';
    const shortcut = shortcutArray[0];
    return shortcut
        .replace(/<Super>/g, 'Super+')
        .replace(/<Meta>/g, 'Meta+')
        .replace(/<Control>/g, 'Ctrl+')
        .replace(/<Shift>/g, 'Shift+')
        .replace(/<Alt>/g, 'Alt+');
}
