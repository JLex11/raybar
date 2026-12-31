import Adw from 'gi://Adw';
import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { loadConfig } from './lib/common/actions.js';
import { Icon } from './lib/common/icons.js';
import { ClipboardSettings, migrateSettings } from './lib/common/settings.js';
import { ActionsPage } from './lib/preferences/actions/actionsPage.js';
import { DialogCustomization } from './lib/preferences/customization/dialogCustomization.js';
import { HeaderCustomization } from './lib/preferences/customization/headerCustomization.js';
import { ItemCustomization } from './lib/preferences/customization/itemCustomization.js';
import { ItemsCustomization } from './lib/preferences/customization/itemsCustomization.js';
import { Profiles } from './lib/preferences/customization/profiles.js';
import { ThemeCustomization } from './lib/preferences/customization/themeCustomization.js';
import { DependenciesWarningButton } from './lib/preferences/dependencies/dependencies.js';
import { DependenciesSettings } from './lib/preferences/dependencies/dependenciesSettings.js';
import { AppExclusionSettings } from './lib/preferences/general/appExclusionSettings.js';
import { BehaviorSettings } from './lib/preferences/general/behaviorSettings.js';
import { FeedbackSettings } from './lib/preferences/general/feedbackSettings.js';
import { HistorySettings } from './lib/preferences/general/historySettings.js';
import { LocationsGroup } from './lib/preferences/general/locationsGroup.js';
import { DialogShortcuts } from './lib/preferences/shortcuts/dialogShortcuts.js';
import { ItemActivationShortcuts, ItemShortcuts } from './lib/preferences/shortcuts/itemShortcuts.js';
import { NavigationShortcuts } from './lib/preferences/shortcuts/navigationShortcuts.js';
import { PopupMenuShortcuts } from './lib/preferences/shortcuts/popupMenuShortcuts.js';
import {
	SearchNavigationShortcuts,
	SearchScrollShortcuts,
	SearchShortcuts,
} from './lib/preferences/shortcuts/searchShortcuts.js';

function findHeaderBar(window: Adw.PreferencesWindow): Adw.HeaderBar | null {
	// Depth first search for the header bar
	const stack: Gtk.Widget[] = [window];
	while (stack.length > 0) {
		const widget = stack.pop()!;
		if (widget instanceof Adw.HeaderBar) {
			return widget;
		} else {
			const sibling = widget.get_next_sibling();
			if (sibling) stack.push(sibling);

			const child = widget.get_first_child();
			if (child) stack.push(child);
		}
	}

	return null;
}

function subpage(window: Adw.PreferencesWindow, group: Adw.PreferencesGroup, title: string, sections: Adw.PreferencesGroup[]) {
	const content = new Adw.PreferencesPage();
	for (const section of sections) content.add(section);
	const view = new Adw.ToolbarView({ content });
	view.add_top_bar(new Adw.HeaderBar());
	const page = new Adw.NavigationPage({ title, child: view });
	const row = new Adw.ActionRow({ title, activatable: true });
	row.add_suffix(new Gtk.Image({ icon_name: Icon.Next }));
	row.connect('activated', () => window.push_subpage(page));
	group.add(row);
	return row;
}

function recognition(window: Adw.PreferencesWindow, settings: Gio.Settings) {
	const group = new Adw.PreferencesGroup({ title: _('Image text recognition') });
	const enabled = new Adw.SwitchRow({ title: _('Index text in copied images') });
	const languages = new Adw.EntryRow({ title: _('Languages (eng+spa)'), show_apply_button: true });
	settings.bind('ocr-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
	settings.bind('ocr-enabled', languages, 'sensitive', Gio.SettingsBindFlags.GET);
	settings.bind('ocr-languages', languages, 'text', Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.NO_SENSITIVITY);
	languages.connect('apply', () => {
		const value = languages.text.trim();
		if (!value) settings.reset('ocr-languages');
		else if (/^[a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+)*$/.test(value)) settings.set_string('ocr-languages', value);
		else window.add_toast(new Adw.Toast({ title: _('Separate language codes with +') }));
		languages.text = settings.get_string('ocr-languages');
	});
	group.add(enabled);
	group.add(languages);
	return group;
}

export default class Preferences extends ExtensionPreferences {
	private actionsPage?: ActionsPage;

	async reloadActions(window: Adw.PreferencesWindow) {
		const config = await loadConfig(this);
		if (this.actionsPage) window.remove(this.actionsPage);
		this.actionsPage = new ActionsPage(this, window, config);
		window.add(this.actionsPage);
	}

	async populate(
		window: Adw.PreferencesWindow,
		root: Gio.Settings,
		appearance: Adw.PreferencesPage,
		shortcuts: Adw.PreferencesPage,
		advanced: Adw.PreferencesPage,
	) {
		window.default_height = 700;
		const settings = this.getSettings();
		migrateSettings(settings);

		const dependenciesButton = new DependenciesWarningButton(this, window);
		findHeaderBar(window)?.pack_end(dependenciesButton);

		const clipboard = new Adw.PreferencesPage({
			name: 'clipboard',
			title: _('Clipboard'),
			icon_name: Icon.Clipboard,
		});
		window.add(clipboard);
		const history = new HistorySettings(this, window);
		clipboard.add(history);
		clipboard.add(new BehaviorSettings(this));
		clipboard.add(new AppExclusionSettings(this, window));
		clipboard.add(recognition(window, settings.get_child('image-item')));
		const cards = new Adw.PreferencesGroup({ title: _('Cards') });
		const separateOnly = (row: Gtk.Widget) => root.bind('clipboard-in-launcher', row, 'visible',
			Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
		const items = new ItemsCustomization(this, window, cards, separateOnly);
		dependenciesButton.bind_property('hljs', items, 'hljs', GObject.BindingFlags.SYNC_CREATE);
		clipboard.add(items);
		const feedback = new FeedbackSettings(this, window);
		dependenciesButton.bind_property('gsound', feedback, 'gsound', GObject.BindingFlags.SYNC_CREATE);
		clipboard.add(feedback);

		const shared = new Adw.PreferencesGroup({ title: _('Clipboard') });
		appearance.add(shared);
		subpage(window, shared, _('Clipboard colors'), [new ThemeCustomization(this)]);
		const separate = subpage(window, shared, _('Separate panel'), [
			new Profiles(this),
			new DialogCustomization(this, shared),
			new ItemCustomization(this, shared),
			new HeaderCustomization(this, shared),
			cards,
		]);
		separateOnly(separate);

		window.add(shortcuts);
		shortcuts.add(new DialogShortcuts(this));
		shortcuts.add(new ItemShortcuts(this));
		shortcuts.add(new SearchShortcuts(this));
		shortcuts.add(new SearchScrollShortcuts(this));
		const guide = new Adw.PreferencesGroup();
		shortcuts.add(guide);
		subpage(window, guide, _('Keyboard guide'), [
			new NavigationShortcuts(),
			new ItemActivationShortcuts(this),
			new PopupMenuShortcuts(),
			new SearchNavigationShortcuts(),
		]);

		advanced.add(history.storage);
		advanced.add(new LocationsGroup(this, window));
		const dependencies = new DependenciesSettings(this, window);
		dependenciesButton.bind_property('hljs', dependencies, 'hljs', GObject.BindingFlags.SYNC_CREATE);
		dependenciesButton.connect('hljs-installed', () => dependencies.openHighlightJsPage());
		advanced.add(dependencies);
		await this.reloadActions(window);

		// Register icons
		const display = Gdk.Display.get_default()!;
		const iconTheme = Gtk.IconTheme.get_for_display(display);
		iconTheme.add_search_path(`${this.dir.get_path()}/icons`);

		// Register resources
		const resource = Gio.resource_load(`${this.path}/clipboard/resources.gresource`);
		Gio.resources_register(resource);

		// Register css
		const provider = new Gtk.CssProvider();
		provider.load_from_resource('/org/gnome/Shell/Extensions/spotlight/style.css');
		Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

		// Unregister resources
		window.connect('destroy', () => {
			Gio.resources_unregister(resource);
			Gtk.StyleContext.remove_provider_for_display(display, provider);
		});

		return Promise.resolve();
	}

	override getSettings(schema = 'org.gnome.shell.extensions.spotlight.clipboard'): Gio.Settings & ClipboardSettings {
		return super.getSettings(schema) as Gio.Settings & ClipboardSettings;
	}
}
