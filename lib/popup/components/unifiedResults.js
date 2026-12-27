// Spotlight: unified Raycast-style results list (Search + Commands + Projects)
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {filterCommands} from '../../commands/commandRegistry.js';
import {listProjects} from '../../projects/projectCatalog.js';
import {normalizeText} from '../../windows/windowCatalog.js';

const MAX_TOTAL_RESULTS = 18;
const SEARCH_DEBOUNCE_MS = 45;

const SECTION_CONFIG = {
    Application: {title: 'Applications', order: 1, limit: 5},
    Window: {title: 'Windows', order: 2, limit: 4},
    Command: {title: 'Commands', order: 3, limit: 3},
    Setting: {title: 'Settings', order: 4, limit: 3},
    File: {title: 'Files', order: 5, limit: 3},
};

function getSectionConfig(category) {
    return SECTION_CONFIG[category] ?? {title: category || 'Other', order: 50, limit: 3};
}

function getProviderCategory(provider) {
    if (!provider)
        return 'Result';
    const id = String(provider.id ?? '').toLowerCase();
    const appId = String(provider.appInfo?.get_id?.() ?? '').toLowerCase();
    const name = String(provider.appInfo?.get_name?.() ?? '');

    if (id === 'applications' || (!provider.isRemoteProvider && !provider.appInfo))
        return 'Application';
    if (id === 'spotlight-open-windows')
        return 'Window';
    if (appId.includes('nautilus') || name.toLowerCase().includes('files'))
        return 'File';
    if (appId.includes('controlcenter') || appId.includes('settings') || name.toLowerCase().includes('settings'))
        return 'Setting';
    if (appId.includes('calculator'))
        return 'Calculator';
    return name || 'Result';
}

function getProviderPriority(category) {
    switch (category) {
    case 'Application':
        return 42;
    case 'Window':
        return 36;
    case 'Command':
        return 30;
    case 'Setting':
        return 22;
    case 'File':
        return 14;
    default:
        return 10;
    }
}

function isCalculatorProvider(provider) {
    const id = String(provider?.id ?? '').toLowerCase();
    const appId = String(provider?.appInfo?.get_id?.() ?? '').toLowerCase();
    return id.includes('calculator') || appId.includes('calculator');
}

function createRowIcon(item, size) {
    if (typeof item.createIcon === 'function') {
        try {
            const actor = item.createIcon(size);
            if (actor)
                return actor;
        } catch {
            // Fall through to fallback symbolic icon.
        }
    }
    return new St.Icon({
        icon_name: item.iconName || 'system-search-symbolic',
        icon_size: size,
    });
}

export const UnifiedResultsView = GObject.registerClass(
class UnifiedResultsView extends St.ScrollView {
    _init({onActivateItem, onListChanged}) {
        super._init({
            style_class: 'spotlight-unified-results',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            visible: false,
        });

        this._onActivateItem = onActivateItem;
        this._onListChanged = onListChanged;
        this._active = false;
        this._mode = 'search';
        this._items = [];
        this._selectedIndex = -1;
        this._searchTimeoutId = 0;
        this._cancellable = null;
        this._searchToken = 0;

        this._listBox = new St.BoxLayout({
            style_class: 'spotlight-unified-list',
            x_expand: true,
        });
        this._listBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this.set_child(this._listBox);
    }

    get isActive() {
        return this._active;
    }

    get mode() {
        return this._mode;
    }

    get selectedIndex() {
        return this._selectedIndex;
    }

    get itemCount() {
        return this._items.length;
    }

    get selectedItem() {
        if (!this._active || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return null;
        return this._items[this._selectedIndex].item;
    }

    _cancelPendingSearch() {
        this._searchToken++;
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = 0;
        }
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
    }

    _clearList() {
        this._listBox.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
    }

    _selectIndex(index, scroll = false) {
        if (this._items.length === 0) {
            this._selectedIndex = -1;
            return;
        }
        const clamped = ((index % this._items.length) + this._items.length) % this._items.length;
        if (this._selectedIndex >= 0 && this._selectedIndex < this._items.length)
            this._items[this._selectedIndex].row.remove_style_class_name('selected');

        this._selectedIndex = clamped;
        const current = this._items[this._selectedIndex];
        current.row.add_style_class_name('selected');
        if (scroll)
            this._ensureRowVisible(current.row);
    }

    _ensureRowVisible(actor) {
        const adjustment = this.vadjustment;
        if (!adjustment)
            return;
        const box = actor.get_allocation_box();
        const pageSize = adjustment.page_size;
        const value = adjustment.value;
        if (box.y1 < value)
            adjustment.value = Math.max(0, box.y1 - 4);
        else if (box.y2 > value + pageSize)
            adjustment.value = Math.max(0, box.y2 - pageSize + 4);
    }

    _buildRow(item, flatIndex, showTag, quickKeysEnabled) {
        const row = new St.Button({
            style_class: 'spotlight-unified-row',
            reactive: true,
            can_focus: false,
            x_expand: true,
        });
        const hbox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBin = new St.Bin({
            style_class: 'spotlight-unified-icon',
            y_align: Clutter.ActorAlign.CENTER,
            child: createRowIcon(item, 20),
        });
        hbox.add_child(iconBin);

        const textBox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleLabel = new St.Label({
            style_class: 'spotlight-unified-title',
            text: item.title || '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(titleLabel);

        if (item.subtitle) {
            const subLabel = new St.Label({
                style_class: 'spotlight-unified-subtitle',
                text: item.subtitle,
                y_align: Clutter.ActorAlign.CENTER,
            });
            subLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textBox.add_child(subLabel);
        }
        hbox.add_child(textBox);

        if (showTag && item.category) {
            hbox.add_child(new St.Label({
                style_class: 'spotlight-unified-tag',
                text: item.category,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        if (quickKeysEnabled && flatIndex < 9) {
            hbox.add_child(new St.Label({
                style_class: 'spotlight-quick-key',
                text: String(flatIndex + 1),
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        row.set_child(hbox);
        row.connect('clicked', () => this._onActivateItem?.(item));
        row.connect('enter-event', () => {
            this._selectIndex(flatIndex, false);
            return Clutter.EVENT_PROPAGATE;
        });

        return row;
    }

    _renderItems(items, emptyText, quickKeysEnabled) {
        this._clearList();
        this._active = true;
        this.visible = true;

        if (!items || items.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'spotlight-window-empty',
                text: emptyText,
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._onListChanged?.();
            return;
        }

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const row = this._buildRow(item, i, true, quickKeysEnabled);
            this._listBox.add_child(row);
            this._items.push({item, row});
        }

        this._selectIndex(0, false);
        if (this.vadjustment)
            this.vadjustment.value = 0;
        this._onListChanged?.();
    }

    _renderGroupedSections(sections, emptyText, quickKeysEnabled) {
        this._clearList();
        this._active = true;
        this.visible = true;

        if (!sections || sections.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'spotlight-window-empty',
                text: emptyText,
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._onListChanged?.();
            return;
        }

        let flatIndex = 0;
        for (let s = 0; s < sections.length; s++) {
            const section = sections[s];
            this._listBox.add_child(new St.Label({
                style_class: s === 0
                    ? 'spotlight-unified-section first'
                    : 'spotlight-unified-section',
                text: section.title,
            }));
            for (const item of section.items) {
                const row = this._buildRow(item, flatIndex, false, quickKeysEnabled);
                this._listBox.add_child(row);
                this._items.push({item, row});
                flatIndex++;
            }
        }

        this._selectIndex(0, false);
        if (this.vadjustment)
            this.vadjustment.value = 0;
        this._onListChanged?.();
    }

    showCommands(query, {commandsContext = {}, quickKeysEnabled = true} = {}) {
        this._cancelPendingSearch();
        this._mode = 'commands';
        const commands = filterCommands(query, commandsContext).map(cmd => ({
            kind: 'command',
            id: cmd.id,
            frecencyKey: cmd.id,
            title: cmd.title,
            subtitle: cmd.subtitle,
            category: 'Command',
            iconName: cmd.iconName,
            run: cmd.run,
        }));
        this._renderItems(
            commands,
            query ? 'No matching commands' : 'No commands available',
            quickKeysEnabled,
        );
    }

    showProjects(query, {projectsDir = '~/Proyectos', editorPref = 'auto', quickKeysEnabled = true} = {}) {
        this._cancelPendingSearch();
        this._mode = 'projects';
        const projects = listProjects(projectsDir, query).map(proj => ({
            kind: 'project',
            id: proj.id,
            frecencyKey: proj.id,
            title: proj.name,
            subtitle: proj.isGit ? 'git repository' : proj.path,
            category: 'Project',
            iconName: 'folder-code-symbolic',
            path: proj.path,
            editorPref,
        }));
        this._renderItems(
            projects,
            query ? 'No matching projects' : 'No projects found',
            quickKeysEnabled,
        );
    }

    search(query, {frecency = null, commandsContext = {}, quickKeysEnabled = true, hideCalculatorProvider = false} = {}) {
        this._cancelPendingSearch();
        this._mode = 'search';
        this._active = true;
        this.visible = true;

        const trimmed = String(query ?? '').trim();
        if (!trimmed) {
            this.hideAndClear();
            return;
        }

        const token = this._searchToken;
        const normQuery = normalizeText(trimmed);

        // Render matching commands immediately while async GNOME providers resolve.
        const commandItems = filterCommands(trimmed, commandsContext).slice(0, 3).map(cmd => ({
            kind: 'command',
            id: cmd.id,
            frecencyKey: cmd.id,
            title: cmd.title,
            subtitle: cmd.subtitle,
            category: 'Command',
            iconName: cmd.iconName,
            run: cmd.run,
            score: this._scoreItem(cmd.title, 'Command', cmd.id, normQuery, frecency),
        }));

        const initialSections = commandItems.length > 0
            ? [{title: 'Commands', items: commandItems}]
            : [];
        this._renderGroupedSections(initialSections, 'Searching…', quickKeysEnabled);

        this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
            this._searchTimeoutId = 0;
            if (token !== this._searchToken || !this._active)
                return GLib.SOURCE_REMOVE;
            this._runProviderSearch(trimmed, normQuery, commandItems, {
                token,
                frecency,
                quickKeysEnabled,
                hideCalculatorProvider,
            }).catch(() => {});
            return GLib.SOURCE_REMOVE;
        });
    }

    _scoreItem(title, category, frecencyKey, normQuery, frecency) {
        const normTitle = normalizeText(title);
        let score = getProviderPriority(category);
        if (frecency)
            score += frecency.getScore(frecencyKey) * 100;
        if (normTitle === normQuery)
            score += 60;
        else if (normTitle.startsWith(normQuery))
            score += 35;
        else if (normTitle.includes(normQuery))
            score += 12;
        return score;
    }

    async _runProviderSearch(trimmed, normQuery, commandItems, {token, frecency, quickKeysEnabled, hideCalculatorProvider}) {
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        const terms = trimmed.split(/\s+/).filter(Boolean);
        const providers = Main.overview.searchController?._searchResults?._providers ?? [];
        const activeProviders = providers.filter(p => !(hideCalculatorProvider && isCalculatorProvider(p)));

        const collected = [...commandItems];

        await Promise.allSettled(activeProviders.map(async provider => {
            try {
                const category = getProviderCategory(provider);
                const sectionLimit = getSectionConfig(category).limit;
                const rawIds = await provider.getInitialResultSet(terms, cancellable);
                if (token !== this._searchToken || cancellable.is_cancelled())
                    return;
                const filtered = typeof provider.filterResults === 'function'
                    ? provider.filterResults(rawIds ?? [], sectionLimit)
                    : (rawIds ?? []).slice(0, sectionLimit);
                if (!filtered || filtered.length === 0)
                    return;
                const metas = await provider.getResultMetas(filtered, cancellable);
                if (token !== this._searchToken || cancellable.is_cancelled())
                    return;
                for (const meta of metas ?? []) {
                    if (!meta || !meta.id)
                        continue;
                    const frecencyKey = `${provider.id}:${meta.id}`;
                    collected.push({
                        kind: 'provider',
                        id: meta.id,
                        provider,
                        terms,
                        frecencyKey,
                        title: meta.name || String(meta.id),
                        subtitle: meta.description || '',
                        category,
                        createIcon: meta.createIcon,
                        score: this._scoreItem(meta.name, category, frecencyKey, normQuery, frecency),
                    });
                }
            } catch {
                // Ignore individual provider errors so other results still render.
            }
        }));

        if (token !== this._searchToken || cancellable.is_cancelled() || !this._active)
            return;

        this._cancellable = null;

        const grouped = new Map();
        for (const item of collected) {
            const cat = item.category || 'Other';
            if (!grouped.has(cat))
                grouped.set(cat, []);
            grouped.get(cat).push(item);
        }

        const orderedCats = [...grouped.keys()].sort((a, b) => {
            const cfgA = getSectionConfig(a);
            const cfgB = getSectionConfig(b);
            if (cfgA.order !== cfgB.order)
                return cfgA.order - cfgB.order;
            return cfgA.title.localeCompare(cfgB.title);
        });

        const sections = [];
        let total = 0;
        for (const cat of orderedCats) {
            if (total >= MAX_TOTAL_RESULTS)
                break;
            const cfg = getSectionConfig(cat);
            const sorted = grouped.get(cat).sort((a, b) => b.score - a.score);
            const remaining = MAX_TOTAL_RESULTS - total;
            const items = sorted.slice(0, Math.min(cfg.limit, remaining));
            if (items.length === 0)
                continue;
            sections.push({title: cfg.title, items});
            total += items.length;
        }

        this._renderGroupedSections(sections, 'No results found', quickKeysEnabled);
    }

    moveSelection(delta) {
        if (!this._active || this._items.length === 0)
            return;
        this._selectIndex(this._selectedIndex + delta, true);
    }

    activateSelected() {
        const item = this.selectedItem;
        if (!item)
            return false;
        this._onActivateItem?.(item);
        return true;
    }

    activateIndex(index) {
        if (!this._active || index < 0 || index >= this._items.length)
            return false;
        this._onActivateItem?.(this._items[index].item);
        return true;
    }

    hideAndClear() {
        this._cancelPendingSearch();
        this._clearList();
        this._active = false;
        this.visible = false;
    }

    destroy() {
        this._cancelPendingSearch();
        this._items = [];
        super.destroy();
    }
});
