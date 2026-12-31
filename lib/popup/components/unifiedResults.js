// Spotlight: unified Raycast-style results list (Search + Commands + Projects)
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {filterCommands} from '../../commands/commandRegistry.js';
import {filterCachedProjects, listProjectsAsync} from '../../projects/projectCatalog.js';
import {normalizeText} from '../../windows/windowCatalog.js';

const MAX_TOTAL_RESULTS = 18;
const SEARCH_DEBOUNCE_MS = 45;
const SEARCHING_HINT_DELAY_MS = 160;
const FLIP_DURATION_MS = 180;
const ENTER_DURATION_MS = 160;
const ENTER_OFFSET_Y = 6;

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
        this._searchingHintTimeoutId = 0;
        this._cancellable = null;
        this._searchToken = 0;
        this._lastSearchQuery = '';
        this._providerResultCache = new Map();
        this._lastRemoteItems = [];
        this._lastRenderKey = '';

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

    _clearSearchingHint() {
        if (this._searchingHintTimeoutId) {
            GLib.source_remove(this._searchingHintTimeoutId);
            this._searchingHintTimeoutId = 0;
        }
    }

    _cancelPendingSearch() {
        this._searchToken++;
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = 0;
        }
        this._clearSearchingHint();
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
    }

    _clearList() {
        this._listBox.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
        this._lastRenderKey = '';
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
            child: createRowIcon(item, 24),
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
                text: _(item.category),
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

    _snapshotPositions() {
        const positions = new Map();
        const stSettings = St.Settings.get();
        if ((stSettings && !stSettings.enable_animations) || !this._active || !this.visible)
            return positions;
        for (const child of this._listBox.get_children()) {
            const key = child._flipKey;
            if (!key)
                continue;
            const box = child.get_allocation_box();
            positions.set(key, box.y1 + child.translation_y);
        }
        return positions;
    }

    _applyFlipAnimation(actor, key, prevPositions) {
        if (!prevPositions || prevPositions.size === 0)
            return;
        const stSettings = St.Settings.get();
        if (stSettings && !stSettings.enable_animations)
            return;

        const handlerId = actor.connect('notify::allocation', () => {
            actor.disconnect(handlerId);
            if (prevPositions.has(key)) {
                const deltaY = prevPositions.get(key) - actor.get_allocation_box().y1;
                if (Math.abs(deltaY) >= 1 && Math.abs(deltaY) < 480) {
                    actor.translation_y = deltaY;
                    actor.ease({
                        translation_y: 0,
                        duration: FLIP_DURATION_MS,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }
            } else {
                actor.opacity = 0;
                actor.translation_y = ENTER_OFFSET_Y;
                actor.ease({
                    opacity: 255,
                    translation_y: 0,
                    duration: ENTER_DURATION_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        });
    }

    _renderItems(items, emptyText, quickKeysEnabled) {
        const prevPositions = this._snapshotPositions();
        this._clearList();
        this._active = true;
        this.visible = true;

        if (!items || items.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'spotlight-window-empty',
                text: _(emptyText),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._onListChanged?.();
            return;
        }

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const row = this._buildRow(item, i, true, quickKeysEnabled);
            const key = item.frecencyKey ?? item.id;
            row._flipKey = key;
            this._listBox.add_child(row);
            this._applyFlipAnimation(row, key, prevPositions);
            this._items.push({item, row});
        }

        this._selectIndex(0, false);
        if (this.vadjustment)
            this.vadjustment.value = 0;
        this._onListChanged?.();
    }

    _renderGroupedSections(sections, emptyText, quickKeysEnabled) {
        const renderKey = (!sections || sections.length === 0)
            ? `empty:${emptyText}`
            : `${quickKeysEnabled ? 1 : 0}|${sections.map(s => `${s.title}:${s.items.map(i => i.frecencyKey ?? i.id).join(',')}`).join(';')}`;
        if (renderKey === this._lastRenderKey && this._active && this.visible)
            return;

        const prevPositions = this._snapshotPositions();
        this._clearList();
        this._lastRenderKey = renderKey;
        this._active = true;
        this.visible = true;

        if (!sections || sections.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'spotlight-window-empty',
                text: _(emptyText),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._onListChanged?.();
            return;
        }

        let flatIndex = 0;
        for (let s = 0; s < sections.length; s++) {
            const section = sections[s];
            const header = new St.Label({
                style_class: s === 0
                    ? 'spotlight-unified-section first'
                    : 'spotlight-unified-section',
                text: _(section.title),
            });
            const headerKey = `sec:${section.title}`;
            header._flipKey = headerKey;
            this._listBox.add_child(header);
            this._applyFlipAnimation(header, headerKey, prevPositions);
            for (const item of section.items) {
                const row = this._buildRow(item, flatIndex, false, quickKeysEnabled);
                const key = item.frecencyKey ?? item.id;
                row._flipKey = key;
                this._listBox.add_child(row);
                this._applyFlipAnimation(row, key, prevPositions);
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
        this._lastSearchQuery = '';
        this._providerResultCache.clear();
        this._lastRemoteItems = [];
        this._lastRenderKey = '';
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
        this._lastSearchQuery = '';
        this._providerResultCache.clear();
        this._lastRemoteItems = [];
        this._lastRenderKey = '';
        this._mode = 'projects';
        this._active = true;
        this.visible = true;

        const mapProjects = projects => projects.map(proj => ({
            kind: 'project',
            id: proj.id,
            frecencyKey: proj.id,
            title: proj.name,
            subtitle: proj.isGit ? _('git repository') : proj.path,
            category: 'Project',
            iconName: 'folder-code-symbolic',
            path: proj.path,
            editorPref,
        }));

        const cached = filterCachedProjects(projectsDir, query);
        if (cached !== null) {
            this._renderItems(
                mapProjects(cached),
                query ? 'No matching projects' : 'No projects found',
                quickKeysEnabled,
            );
            return;
        }

        const token = this._searchToken;
        if (this._items.length === 0) {
            this._searchingHintTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                SEARCHING_HINT_DELAY_MS,
                () => {
                    this._searchingHintTimeoutId = 0;
                    if (token === this._searchToken && this._active && this._items.length === 0)
                        this._renderItems([], 'Loading projects…', quickKeysEnabled);
                    return GLib.SOURCE_REMOVE;
                },
            );
        }

        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        listProjectsAsync(projectsDir, query, cancellable).then(projects => {
            if (token !== this._searchToken || cancellable.is_cancelled() || !this._active)
                return;
            this._clearSearchingHint();
            this._cancellable = null;
            this._renderItems(
                mapProjects(projects),
                query ? 'No matching projects' : 'No projects found',
                quickKeysEnabled,
            );
        }).catch(() => {});
    }

    search(query, {frecency = null, commandsContext = {}, quickKeysEnabled = true, hideCalculatorProvider = false} = {}) {
        const wasSearchMode = this._mode === 'search' && this._active;
        this._cancelPendingSearch();
        if (!wasSearchMode) {
            this._lastSearchQuery = '';
            this._providerResultCache.clear();
            this._lastRemoteItems = [];
            this._lastRenderKey = '';
        }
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
        const now = Date.now();

        const commandItems = filterCommands(trimmed, commandsContext).slice(0, 3).map(cmd => ({
            kind: 'command',
            id: cmd.id,
            frecencyKey: cmd.id,
            title: cmd.title,
            subtitle: cmd.subtitle,
            category: 'Command',
            iconName: cmd.iconName,
            run: cmd.run,
            score: this._scoreItem(cmd.title, 'Command', cmd.id, normQuery, frecency, now),
        }));

        this._runProviderSearch(trimmed, normQuery, commandItems, {
            token,
            frecency,
            quickKeysEnabled,
            hideCalculatorProvider,
            now,
            wasSearchMode,
        }).catch(() => {});
    }

    _scoreItem(title, category, frecencyKey, normQuery, frecency, now) {
        const normTitle = normalizeText(title);
        let score = getProviderPriority(category);
        if (frecency)
            score += frecency.getScore(frecencyKey, now) * 100;
        if (normTitle === normQuery)
            score += 60;
        else if (normTitle.startsWith(normQuery))
            score += 35;
        else if (normTitle.includes(normQuery))
            score += 12;
        return score;
    }

    _buildAndRenderSections(collected, emptyText, quickKeysEnabled) {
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

        this._renderGroupedSections(sections, emptyText, quickKeysEnabled);
    }

    async _runProviderSearch(trimmed, normQuery, commandItems, {token, frecency, quickKeysEnabled, hideCalculatorProvider, now, wasSearchMode}) {
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        const terms = trimmed.split(/\s+/).filter(Boolean);
        const normTerms = terms.map(t => normalizeText(t));
        const providers = Main.overview.searchController?._searchResults?._providers ?? [];
        const activeProviders = providers.filter(p => !(hideCalculatorProvider && isCalculatorProvider(p)));
        const localProviders = activeProviders.filter(p => !p.isRemoteProvider);
        const remoteProviders = activeProviders.filter(p => p.isRemoteProvider);

        const canSubsearch = this._lastSearchQuery.length > 0 &&
            normQuery.startsWith(this._lastSearchQuery);
        const prevCache = this._providerResultCache;
        const prevRemoteItems = wasSearchMode ? this._lastRemoteItems : [];
        const nextCache = new Map();

        const queryProvider = async (provider, isRemote) => {
            try {
                const category = getProviderCategory(provider);
                const sectionLimit = getSectionConfig(category).limit;
                const useSubsearch = canSubsearch &&
                    prevCache.has(provider) &&
                    typeof provider.getSubsearchResultSet === 'function';
                const rawIds = useSubsearch
                    ? await provider.getSubsearchResultSet(prevCache.get(provider), terms, cancellable)
                    : await provider.getInitialResultSet(terms, cancellable);
                if (token !== this._searchToken || cancellable.is_cancelled())
                    return [];
                const ids = rawIds ?? [];
                nextCache.set(provider, ids);
                const filtered = typeof provider.filterResults === 'function'
                    ? provider.filterResults(ids, sectionLimit)
                    : ids.slice(0, sectionLimit);
                if (!filtered || filtered.length === 0)
                    return [];
                const metas = await provider.getResultMetas(filtered, cancellable);
                if (token !== this._searchToken || cancellable.is_cancelled())
                    return [];
                const items = [];
                for (const meta of metas ?? []) {
                    if (!meta || !meta.id)
                        continue;
                    const title = meta.name || String(meta.id);
                    const subtitle = meta.description || '';
                    const frecencyKey = `${provider.id}:${meta.id}`;
                    const item = {
                        kind: 'provider',
                        id: meta.id,
                        provider,
                        terms,
                        frecencyKey,
                        title,
                        subtitle,
                        category,
                        createIcon: meta.createIcon,
                        score: this._scoreItem(meta.name, category, frecencyKey, normQuery, frecency, now),
                    };
                    if (isRemote)
                        item._normText = normalizeText(`${title} ${subtitle}`);
                    items.push(item);
                }
                return items;
            } catch {
                // Ignore individual provider errors so other results still render.
                return [];
            }
        };

        // Run local providers immediately (0ms debounce).
        const localPromise = Promise.all(localProviders.map(p => queryProvider(p, false)));

        // Debounce remote D-Bus providers to avoid spamming them on every keystroke.
        if (remoteProviders.length > 0) {
            this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
                this._searchTimeoutId = 0;
                if (token !== this._searchToken || cancellable.is_cancelled() || !this._active)
                    return GLib.SOURCE_REMOVE;
                Promise.all([
                    localPromise,
                    Promise.all(remoteProviders.map(p => queryProvider(p, true))),
                ]).then(([localBatches, remoteBatches]) => {
                    if (token !== this._searchToken || cancellable.is_cancelled() || !this._active)
                        return;
                    this._clearSearchingHint();

                    const localItems = [];
                    for (const batch of localBatches)
                        localItems.push(...batch);
                    const remoteItems = [];
                    for (const batch of remoteBatches)
                        remoteItems.push(...batch);

                    this._cancellable = null;
                    this._lastRemoteItems = remoteItems;
                    this._lastSearchQuery = normQuery;
                    this._providerResultCache = nextCache;

                    const collected = [...commandItems, ...localItems, ...remoteItems];
                    this._buildAndRenderSections(collected, 'No results found', quickKeysEnabled);
                }).catch(() => {});
                return GLib.SOURCE_REMOVE;
            });
        }

        const localBatches = await localPromise;
        if (token !== this._searchToken || cancellable.is_cancelled() || !this._active)
            return;

        const localItems = [];
        for (const batch of localBatches)
            localItems.push(...batch);

        // Carry over matching remote items client-side so remote sections do not
        // vanish and bounce back while D-Bus providers catch up.
        const carriedRemote = [];
        if (remoteProviders.length > 0 && prevRemoteItems.length > 0) {
            for (const item of prevRemoteItems) {
                if (normTerms.every(t => item._normText.includes(t))) {
                    carriedRemote.push({
                        ...item,
                        terms,
                        score: this._scoreItem(item.title, item.category, item.frecencyKey, normQuery, frecency, now),
                    });
                }
            }
        }

        const combined = [...commandItems, ...localItems, ...carriedRemote];
        if (remoteProviders.length === 0) {
            this._clearSearchingHint();
            this._cancellable = null;
            this._lastRemoteItems = [];
            this._lastSearchQuery = normQuery;
            this._providerResultCache = nextCache;
            this._buildAndRenderSections(combined, 'No results found', quickKeysEnabled);
            return;
        }

        if (combined.length > 0) {
            this._clearSearchingHint();
            this._buildAndRenderSections(combined, 'No results found', quickKeysEnabled);
        } else if (this._items.length === 0 && !this._searchingHintTimeoutId) {
            this._searchingHintTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                SEARCHING_HINT_DELAY_MS,
                () => {
                    this._searchingHintTimeoutId = 0;
                    if (token === this._searchToken && this._active && this._items.length === 0)
                        this._renderGroupedSections([], 'Searching…', quickKeysEnabled);
                    return GLib.SOURCE_REMOVE;
                },
            );
        }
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
        this._lastSearchQuery = '';
        this._providerResultCache.clear();
        this._lastRemoteItems = [];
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
