// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {choice, toggle, watch} from './rows.js';

export function addGeneral(page, settings) {
    const launcher = new Adw.PreferencesGroup({title: _('Launcher')});
    page.add(launcher);
    choice(launcher, settings, 'target-monitor', _('Open on'), {
        cursor: _('Monitor with pointer'), primary: _('Primary monitor'), focused: _('Monitor with focused window'),
    });
    const home = new Adw.ComboRow({
        title: _('When the search is empty'),
        model: Gtk.StringList.new([_('Automatic'), _('Compact search'), _('Home with recent searches')]),
    });
    const layout = () => {
        const value = settings.get_user_value('home-view-enabled');
        return value ? Number(value.get_boolean()) + 1 : 0;
    };
    watch(home, settings, ['home-view-enabled', 'clipboard-enabled'], () => {
        home.selected = layout();
        home.subtitle = home.selected === 0
            ? _('Uses compact search when clipboard history is enabled') : '';
    });
    home.connect('notify::selected', () => {
        if (layout() === home.selected)
            return;
        if (home.selected === 0)
            settings.reset('home-view-enabled');
        else
            settings.set_boolean('home-view-enabled', home.selected === 2);
    });
    launcher.add(home);
    const enabled = toggle(launcher, settings, 'clipboard-enabled', _('Clipboard history and emojis'),
        _('Copied content may be stored on disk. Disable other clipboard managers first.'));

    const search = new Adw.PreferencesGroup({title: _('Search')});
    page.add(search);
    toggle(search, settings, 'unified-results-enabled', _('Unified results'), _('Rank results by frequency and recency'));
    toggle(search, settings, 'search-history-enabled', _('Remember searches'), _('Recall recent queries with ↑ and ↓'));
    const clear = new Adw.ActionRow({title: _('Clear search history')});
    const button = new Gtk.Button({label: _('Clear'), valign: Gtk.Align.CENTER});
    watch(clear, settings, ['search-history'], () => {
        const count = settings.get_strv('search-history').length;
        clear.subtitle = count ? String(count) : _('History is empty');
        button.sensitive = count > 0;
    });
    button.connect('clicked', () => settings.set_strv('search-history', []));
    clear.add_suffix(button);
    search.add(clear);

    const tools = new Adw.PreferencesGroup({title: _('Tools')});
    page.add(tools);
    toggle(tools, settings, 'calculator-enabled', _('Calculator'), _('Type = for calculations and conversions'));
    toggle(tools, settings, 'window-switcher-enabled', _('Window switcher'), _('Type . to list open windows'));
    const monitors = toggle(tools, settings, 'window-switcher-group-by-monitor', _('Group windows by monitor'));
    settings.bind('window-switcher-enabled', monitors, 'visible', Gio.SettingsBindFlags.GET);

    const projects = new Adw.PreferencesGroup({title: _('Projects'), description: _('Type p followed by a space to search repositories')});
    page.add(projects);
    const folder = new Adw.EntryRow({title: _('Projects folder'), show_apply_button: true});
    watch(folder, settings, ['projects-dir'], () => folder.text = settings.get_string('projects-dir'));
    folder.connect('apply', () => {
        const path = folder.text.trim();
        if (path)
            settings.set_string('projects-dir', path);
        else
            settings.reset('projects-dir');
        folder.text = settings.get_string('projects-dir');
    });
    projects.add(folder);
    choice(projects, settings, 'projects-editor', _('Editor'), {
        auto: _('Automatic'), antigravity: 'Antigravity', code: 'VS Code', zed: 'Zed', 'xdg-open': _('System default'),
    });

    const ai = new Adw.PreferencesGroup({title: _('AI assistant')});
    page.add(ai);
    toggle(ai, settings, 'ai-enabled', _('Enable assistant'), _('Type ? to ask a question'));
    const provider = choice(ai, settings, 'ai-default-provider', _('Default provider'), {
        agy: 'Antigravity', opencode: 'OpenCode', codex: 'Codex',
    });
    const fast = toggle(ai, settings, 'ai-fast-mode', _('Fast mode'), _('Use less reasoning for faster responses'));
    for (const row of [provider, fast])
        settings.bind('ai-enabled', row, 'visible', Gio.SettingsBindFlags.GET);
    return enabled;
}
