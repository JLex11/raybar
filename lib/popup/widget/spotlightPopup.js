// Spotlight: popup widget and lifecycle orchestration
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import {PopupBackdrop} from '../components/backdrop.js';
import {SpotlightCornerClipEffect} from '../components/cornerClipEffect.js';
import {PopupPositioner} from '../components/positioner.js';
import {ActionBar} from '../components/actionBar.js';
import {ActionPanel} from '../components/actionPanel.js';
import {CalculatorCard} from '../components/calculatorCard.js';
import {HomeView} from '../components/homeView.js';
import {UnifiedResultsView} from '../components/unifiedResults.js';
import {WindowSwitcherView} from '../components/windowSwitcher.js';
import {evaluateExpression} from '../../calculator/evaluator.js';
import {FrecencyStore} from '../../core/frecency.js';
import {openProjectInEditor, openProjectInFiles, openProjectInTerminal} from '../../projects/projectCatalog.js';
import {OverviewSearchStealer} from '../../overview/searchStealer.js';
import {ThumbnailEnhancer} from '../../overview/thumbnails.js';
import {WindowSearchProvider} from '../../windows/windowSearchProvider.js';
import {getResultCopyText, installCloseDefense, uninstallCloseDefense} from '../behavior/defense.js';
import {applyAppearance} from '../behavior/theme.js';
import {clearQuickKeyBadges, updateQuickKeyBadges} from '../behavior/quickKeys.js';
import {SearchHistoryManager} from '../behavior/searchHistory.js';
import {scheduleIdle, cancelIdle, trackTextVisibility} from '../behavior/lifecycle.js';
import {connectGlobalSignals, disconnectGlobalSignals} from '../behavior/signals.js';

export const SpotlightPopup = GObject.registerClass(
class SpotlightPopup extends St.Widget {
    _init(settings) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._settings = settings;
        this._backdrop = null;
        this._positioner = new PopupPositioner(this);
        this._ifaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._visible = false;
        this._openIdleId = 0;
        this._closeIdleId = 0;
        this._heightAnimIdleId = 0;
        this._quickKeysIdleId = 0;
        this._quickKeyBadges = new Set();
        this._opening = false;
        this._closing = false;
        this._openGraceUntil = 0;
        this._unredirectDisabled = false;
        this._textChangedEventId = 0;

        this._blurBackground = new St.Widget({
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._blurEffect = new Shell.BlurEffect({
            radius: 36,
            brightness: 0.95,
            mode: Shell.BlurMode.BACKGROUND,
        });
        this._cornerEffect = new SpotlightCornerClipEffect();
        this._blurBackground.add_effect(this._blurEffect);
        this._blurBackground.add_effect(this._cornerEffect);
        this._blurBackground.connectObject('notify::allocation', () => {
            if (!this._blurBackground || !this._cornerEffect || !this._content)
                return;
            if (!this._visible && !this._opening && !this.visible)
                return;
            const [w, h] = this._blurBackground.get_size();
            if (w <= 0 || h <= 0)
                return;
            const themeNode = this._content.get_theme_node();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const radius = themeNode
                ? themeNode.get_border_radius(St.Corner.TOPLEFT)
                : (this._settings?.get_int('corner-radius') ?? 18) * scale;
            this._cornerEffect.update(w, h, Math.max(0, radius));
        }, this);
        this.add_child(this._blurBackground);

        this._content = new St.BoxLayout({
            style_class: 'spotlight-container',
            width: this._settings.get_int('popup-width'),
            clip_to_allocation: true,
        });
        // Newer shells removed St.BoxLayout.vertical and older ones lack its
        // orientation property, but the layout manager has orientation on all.
        this._content.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this.add_child(this._content);

        this._stealer = new OverviewSearchStealer(this);
        this._thumbnailEnhancer = new ThumbnailEnhancer();
        this._searchHistory = new SearchHistoryManager(this._settings);
        this._frecency = new FrecencyStore(this._settings);
        this._previousFocusWindow = null;
        this._windowSearchProvider = new WindowSearchProvider();
        this._windowProviderRegistered = false;

        this._headerBar = new St.BoxLayout({
            style_class: 'spotlight-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._modePill = new St.Label({
            style_class: 'spotlight-mode-pill',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._headerBar.add_child(this._modePill);
        this._content.add_child(this._headerBar);

        this._homeView = new HomeView({
            onSelectQuery: query => this._applyQueryText(query),
        });
        this._unifiedResults = new UnifiedResultsView({
            onActivateItem: item => this._activateUnifiedItem(item),
            onListChanged: () => {
                this._scheduleHeightAnimation();
                this._updateActionBar();
            },
        });
        this._windowSwitcher = new WindowSwitcherView({
            onActivate: win => this._activateWindow(win),
            onRefresh: () => this._refreshWindowSwitcher(),
        });
        this._calculatorCard = new CalculatorCard({
            onActivate: result => this._copyCalcResult(result),
        });
        this._actionBar = new ActionBar({
            onToggleActions: () => this.toggleActionPanel(),
        });
        this._actionPanel = new ActionPanel();

        this._content.add_child(this._homeView);
        this._content.add_child(this._calculatorCard);
        this._content.add_child(this._unifiedResults);
        this._content.add_child(this._windowSwitcher);
        this._content.add_child(this._actionBar);
        this.add_child(this._actionPanel);
        connectGlobalSignals(this, this._settings, this._ifaceSettings);
    }

    _syncWindowSearchProvider() {
        const searchResults = Main.overview.searchController?._searchResults;
        const shouldEnable = this._settings?.get_boolean('window-switcher-enabled') ?? false;
        if (shouldEnable && !this._windowProviderRegistered) {
            if (Main.overview.searchController?.addProvider) {
                Main.overview.searchController.addProvider(this._windowSearchProvider);
                this._windowProviderRegistered = true;
            } else if (searchResults?._registerProvider) {
                searchResults._registerProvider(this._windowSearchProvider);
                this._windowProviderRegistered = true;
            }
        } else if (!shouldEnable && this._windowProviderRegistered) {
            this._unregisterWindowSearchProvider();
        }
    }

    _unregisterWindowSearchProvider() {
        if (!this._windowProviderRegistered)
            return;
        const searchResults = Main.overview.searchController?._searchResults;
        if (Main.overview.searchController?.removeProvider)
            Main.overview.searchController.removeProvider(this._windowSearchProvider);
        else if (searchResults?._unregisterProvider)
            searchResults._unregisterProvider(this._windowSearchProvider);
        this._windowProviderRegistered = false;
    }

    stealOverviewSearch() {
        this._stealer.steal();
        this._thumbnailEnhancer.apply();
        this._syncWindowSearchProvider();
    }

    returnOverviewSearch() {
        this._unregisterWindowSearchProvider();
        this._stealer.restore();
        this._thumbnailEnhancer.revert();
    }

    _inOpenGrace() {
        return this._opening || GLib.get_monotonic_time() < this._openGraceUntil;
    }

    _setUnredirectDisabled(disabled) {
        if (disabled === this._unredirectDisabled)
            return;
        if (global.compositor?.disable_unredirect && global.compositor?.enable_unredirect) {
            if (disabled)
                global.compositor.disable_unredirect();
            else
                global.compositor.enable_unredirect();
            this._unredirectDisabled = disabled;
        }
    }

    open() {
        if (this._visible || this._opening || this._openIdleId !== 0)
            return;
        if (!this._stealer.entry || !this._stealer.search)
            return;
        cancelIdle(this, '_closeIdleId');
        this._opening = true;
        scheduleIdle(this, '_openIdleId', () => this._doOpen());
    }

    _doOpen() {
        this._opening = false;
        this._closing = false;
        this._searchHistory?.resetCursor();
        this._openGraceUntil = GLib.get_monotonic_time() + 500000;
        this._previousFocusWindow = global.display.focus_window;
        const monitor = this._positioner.getTargetMonitor();
        if (Main.overview.visible)
            Main.overview.hide();

        // Prevent Mutter from unredirecting / direct-scanning out a maximized
        // Wayland window on a secondary monitor (no top panel), which hides
        // the popup whenever it stops animating.
        this._setUnredirectDisabled(true);

        const entry = this._stealer.entry;
        const search = this._stealer.search;

        this._origHintText = entry.hint_text ?? '';
        this._origEntryExpand = entry.x_expand;
        entry.hint_text = 'Spotlight Search';
        entry.x_expand = true;
        this._stealer.attachToPopup(this._headerBar, this._content);
        this._headerBar.set_child_above_sibling(this._modePill, null);
        this._content.set_child_below_sibling(this._headerBar, null);
        if (this._homeView) {
            this._homeView.hideAndClear();
            this._content.set_child_above_sibling(this._homeView, this._headerBar);
        }
        if (this._calculatorCard) {
            this._calculatorCard.hideAndClear();
            this._content.set_child_above_sibling(this._calculatorCard, this._homeView);
        }
        if (this._unifiedResults) {
            this._unifiedResults.hideAndClear();
            this._content.set_child_above_sibling(this._unifiedResults, this._calculatorCard);
        }
        if (this._windowSwitcher) {
            this._windowSwitcher.hideAndClear();
            this._content.set_child_above_sibling(this._windowSwitcher, search);
        }
        if (this._actionBar)
            this._content.set_child_above_sibling(this._actionBar, null);
        if (this._actionPanel) {
            this._actionPanel.close();
            this.set_child_above_sibling(this._actionPanel, null);
        }

        applyAppearance(this, this._settings, this._ifaceSettings);

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }
        this._backdrop = new PopupBackdrop(() => this.close(), monitor);
        this._backdrop.show();

        if (this.get_parent())
            Main.layoutManager.removeChrome(this);
        Main.layoutManager.addChrome(this);
        if (this._backdrop?._actor && this.get_parent() === this._backdrop._actor.get_parent())
            this.get_parent().set_child_above_sibling(this, this._backdrop._actor);
        entry.grab_key_focus();

        this._content.height = -1;
        search._text.set_text('');
        search.visible = false;
        this._updateModePill('');
        this._syncHomeView('');
        this._updateActionBar('');
        this._positioner.showCentered(() => entry.grab_key_focus());

        if (!this._textChangedEventId)
            this._textChangedEventId = trackTextVisibility(search, text => this._handleTextChanged(text));

        this._connectSectionSeparators(search);
        installCloseDefense(this, search, entry);
        this._visible = true;
    }

    close() {
        if ((!this._visible && !this._opening) || this._closeIdleId !== 0)
            return;
        cancelIdle(this, '_openIdleId');
        this._opening = false;
        scheduleIdle(this, '_closeIdleId', () => this._doClose());
    }

    _doClose(immediate = false) {
        this._positioner.stop();
        this._openGraceUntil = 0;
        cancelIdle(this, '_heightAnimIdleId');
        cancelIdle(this, '_quickKeysIdleId');
        if (this._content) {
            this._content.remove_transition('height');
            this._content.height = -1;
        }
        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }

        uninstallCloseDefense(this, this._stealer.search);
        this._disconnectSectionSeparators(this._stealer.search);

        if (this._textChangedEventId) {
            this._stealer.search?._text?.disconnect(this._textChangedEventId);
            this._textChangedEventId = 0;
        }

        const entry = this._stealer.entry;
        const finishTeardown = () => {
            this._closing = false;
            this._searchHistory?.resetCursor();
            clearQuickKeyBadges(this);
            this._actionPanel?.close();
            this._homeView?.hideAndClear();
            this._unifiedResults?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            this._windowSwitcher?.hideAndClear();
            this._previousFocusWindow = null;
            this._updateModePill('');
            if (entry) {
                if (this._origHintText !== undefined)
                    entry.hint_text = this._origHintText;
                if (this._origEntryExpand !== undefined)
                    entry.x_expand = this._origEntryExpand;
            }
            this._stealer.returnToOverview();
            if (this.get_parent())
                Main.layoutManager.removeChrome(this);
            if (!this._visible && !this._opening)
                this._setUnredirectDisabled(false);
        };

        this._visible = false;
        if (immediate) {
            this.remove_transition('opacity');
            this.remove_transition('scale-x');
            this.remove_transition('scale-y');
            this.hide();
            this.opacity = 255;
            this.scale_x = 1.0;
            this.scale_y = 1.0;
            finishTeardown();
            return;
        }

        // Wait until the fade completes before returning contents so the box
        // does not collapse to its minimum height for a frame.
        this._closing = true;
        this._animateClose(() => {
            // Leave contents intact if a reopen landed during the close fade.
            if (this._visible || this._opening)
                return;
            finishTeardown();
        });
    }

    _connectSectionSeparators(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        for (const child of resultsContent.get_children())
            child.connectObject('notify::visible', () => this._updateLastSeparator(search), this);
        resultsContent.connectObject('child-added', (container, child) => {
            child.connectObject('notify::visible', () => this._updateLastSeparator(search), this);
            this._updateLastSeparator(search);
        }, this);
        this._updateLastSeparator(search);
    }

    _disconnectSectionSeparators(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        resultsContent.disconnectObject(this);
        for (const child of resultsContent.get_children()) {
            child.disconnectObject(this);
            const sep = child.get_children?.().find(c => c.has_style_class_name?.('search-section-separator'));
            if (sep)
                sep.remove_style_class_name('spotlight-last-separator');
        }
    }

    _updateLastSeparator(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        const children = resultsContent.get_children();
        let lastVisible = null;
        for (const child of children) {
            if (child.visible)
                lastVisible = child;
        }
        for (const child of children) {
            const sep = child.get_children?.().find(c => c.has_style_class_name?.('search-section-separator'));
            if (!sep)
                continue;
            if (child === lastVisible)
                sep.add_style_class_name('spotlight-last-separator');
            else
                sep.remove_style_class_name('spotlight-last-separator');
        }
        this._scheduleQuickKeysRefresh();
    }

    recordSearchHistory() {
        const text = this._stealer?.search?._text?.get_text() ?? '';
        this._searchHistory?.record(text);
    }

    _copyCalcResult(result) {
        if (!result?.copyText)
            return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, result.copyText);
        this.recordSearchHistory();
        this.close();
    }

    _applyQueryText(text) {
        const entry = this._stealer?.entry;
        if (!entry)
            return;
        entry.set_text(text);
        if (entry.clutter_text) {
            entry.clutter_text.set_cursor_position(-1);
            entry.clutter_text.set_selection(-1, -1);
        }
        entry.grab_key_focus();
    }

    _syncHomeView(text) {
        const homeEnabled = this._settings?.get_boolean('home-view-enabled') ?? false;
        if (!homeEnabled || text.length > 0) {
            this._homeView?.hideAndClear();
            return;
        }
        const historyEnabled = this._settings?.get_boolean('search-history-enabled') ?? false;
        const history = historyEnabled ? (this._settings?.get_strv('search-history') ?? []) : [];
        const quickKeysEnabled = this._settings?.get_boolean('quick-keys-enabled') ?? false;
        this._homeView?.update({history, quickKeysEnabled});
    }

    _getCommandsContext() {
        return {
            previousWindow: this._previousFocusWindow,
            settings: this._settings,
        };
    }

    _activateUnifiedItem(item) {
        if (!item)
            return;
        if (item.frecencyKey)
            this._frecency?.record(item.frecencyKey);
        if (this._unifiedResults?.mode === 'search')
            this.recordSearchHistory();
        this.close();

        if (item.kind === 'command') {
            item.run?.();
        } else if (item.kind === 'project') {
            openProjectInEditor(item.path, item.editorPref ?? this._settings?.get_string('projects-editor'));
        } else if (item.kind === 'provider' && item.provider) {
            item.provider.activateResult(item.id, item.terms ?? []);
        }
    }

    openSelectedProjectInTerminal() {
        const item = this._unifiedResults?.selectedItem;
        if (!item || item.kind !== 'project')
            return false;
        this._frecency?.record(item.frecencyKey);
        this.close();
        return openProjectInTerminal(item.path);
    }

    _updateModePill(text) {
        if (!this._modePill)
            return;
        this._modePill.remove_style_class_name('mode-windows');
        this._modePill.remove_style_class_name('mode-calc');
        this._modePill.remove_style_class_name('mode-web');
        this._modePill.remove_style_class_name('mode-commands');
        this._modePill.remove_style_class_name('mode-projects');

        const switcherEnabled = this._settings?.get_boolean('window-switcher-enabled') ?? false;
        if (switcherEnabled && text.startsWith('.')) {
            this._modePill.text = 'Windows';
            this._modePill.add_style_class_name('mode-windows');
            this._modePill.visible = true;
            return;
        }
        if (text.startsWith('>')) {
            this._modePill.text = 'Commands';
            this._modePill.add_style_class_name('mode-commands');
            this._modePill.visible = true;
            return;
        }
        if (/^p\s+/i.test(text)) {
            this._modePill.text = 'Projects';
            this._modePill.add_style_class_name('mode-projects');
            this._modePill.visible = true;
            return;
        }
        if (this._calculatorCard?.isActive) {
            this._modePill.text = 'Calculator';
            this._modePill.add_style_class_name('mode-calc');
            this._modePill.visible = true;
            return;
        }
        const webMatch = text.match(/^(g|yt|gh|ddg|w)\s+/i);
        if (webMatch) {
            const labels = {
                g: 'Google',
                yt: 'YouTube',
                gh: 'GitHub',
                ddg: 'DuckDuckGo',
                w: 'Wikipedia',
            };
            this._modePill.text = labels[webMatch[1].toLowerCase()] ?? 'Web';
            this._modePill.add_style_class_name('mode-web');
            this._modePill.visible = true;
            return;
        }
        this._modePill.visible = false;
    }

    _updateActionBar(rawText) {
        if (!this._actionBar)
            return;
        const text = rawText ?? (this._stealer?.search?._text?.get_text() ?? '');
        if (this._windowSwitcher?.isActive) {
            const count = this._windowSwitcher.windowCount;
            this._actionBar.update({
                iconName: 'focus-windows-symbolic',
                statusText: count === 1 ? '1 window' : `${count} windows`,
                hints: [
                    {label: 'Focus', keys: ['↵']},
                    {label: 'Close', keys: ['Ctrl', 'W']},
                ],
                showActionsButton: count > 0,
            });
            return;
        }
        if (this._unifiedResults?.isActive) {
            const mode = this._unifiedResults.mode;
            const selected = this._unifiedResults.selectedItem;
            if (mode === 'commands') {
                this._actionBar.update({
                    iconName: 'utilities-terminal-symbolic',
                    statusText: `${this._unifiedResults.itemCount} commands`,
                    hints: [{label: 'Run', keys: ['↵']}],
                    showActionsButton: Boolean(selected),
                });
                return;
            }
            if (mode === 'projects') {
                this._actionBar.update({
                    iconName: 'folder-code-symbolic',
                    statusText: `${this._unifiedResults.itemCount} projects`,
                    hints: [
                        {label: 'Editor', keys: ['↵']},
                        {label: 'Terminal', keys: ['Ctrl', '↵']},
                    ],
                    showActionsButton: Boolean(selected),
                });
                return;
            }
            const isFile = selected?.kind === 'provider' && typeof selected.id === 'string' && selected.id.startsWith('file://');
            this._actionBar.update({
                iconName: isFile ? 'folder-symbolic' : 'system-search-symbolic',
                statusText: selected?.category || 'Search',
                hints: isFile
                    ? [{label: 'Open', keys: ['↵']}, {label: 'Folder', keys: ['Ctrl', '↵']}]
                    : [{label: 'Open', keys: ['↵']}, {label: 'Copy', keys: ['Ctrl', 'C']}],
                showActionsButton: true,
            });
            return;
        }
        if (this._calculatorCard?.isActive) {
            this._actionBar.update({
                iconName: 'accessories-calculator-symbolic',
                statusText: 'Calculator',
                hints: this._calculatorCard.result
                    ? [{label: 'Copy result', keys: ['↵']}]
                    : [],
                showActionsButton: Boolean(this._calculatorCard.result),
            });
            return;
        }
        if (text.length === 0) {
            this._actionBar.update({
                iconName: 'system-search-symbolic',
                statusText: 'Spotlight',
                hints: [
                    {label: 'Windows', keys: ['.']},
                    {label: 'Commands', keys: ['>']},
                    {label: 'Projects', keys: ['p']},
                ],
                showActionsButton: true,
            });
            return;
        }
        const focus = global.stage.get_key_focus();
        const entry = this._stealer?.entry;
        const inResult = focus && (!entry || (focus !== entry && !entry.contains(focus))) && this.contains(focus);
        const isFile = inResult && typeof focus.metaInfo?.id === 'string' && focus.metaInfo.id.startsWith('file://');
        if (isFile) {
            this._actionBar.update({
                iconName: 'folder-symbolic',
                statusText: 'File',
                hints: [
                    {label: 'Open', keys: ['↵']},
                    {label: 'Folder', keys: ['Ctrl', '↵']},
                ],
                showActionsButton: true,
            });
            return;
        }
        this._actionBar.update({
            iconName: 'system-search-symbolic',
            statusText: inResult ? 'Result' : 'Search',
            hints: [
                {label: 'Open', keys: ['↵']},
                ...(inResult ? [{label: 'Copy', keys: ['Ctrl', 'C']}] : []),
            ],
            showActionsButton: true,
        });
    }

    _buildContextActions() {
        const actions = [];
        if (this._windowSwitcher?.isActive) {
            const win = this._windowSwitcher.selectedWindow;
            if (!win)
                return actions;
            actions.push({
                id: 'focus-window',
                label: 'Focus Window',
                iconName: 'focus-windows-symbolic',
                shortcut: ['↵'],
                run: () => this._activateWindow(win),
            });
            const title = win.get_title?.() || '';
            if (title) {
                actions.push({
                    id: 'copy-title',
                    label: 'Copy Window Title',
                    iconName: 'edit-copy-symbolic',
                    run: () => {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, title);
                        this.close();
                    },
                });
            }
            actions.push({
                id: 'close-window',
                label: 'Close Window',
                iconName: 'window-close-symbolic',
                shortcut: ['Ctrl', 'W'],
                destructive: true,
                run: () => this._windowSwitcher?.closeSelected(),
            });
            return actions;
        }

        if (this._unifiedResults?.isActive) {
            const item = this._unifiedResults.selectedItem;
            if (item?.kind === 'project') {
                actions.push({
                    id: 'open-editor',
                    label: 'Open in Editor',
                    iconName: 'folder-code-symbolic',
                    shortcut: ['↵'],
                    run: () => this._activateUnifiedItem(item),
                });
                actions.push({
                    id: 'open-terminal',
                    label: 'Open in Terminal',
                    iconName: 'utilities-terminal-symbolic',
                    shortcut: ['Ctrl', '↵'],
                    run: () => this.openSelectedProjectInTerminal(),
                });
                actions.push({
                    id: 'open-files',
                    label: 'Open in Files',
                    iconName: 'folder-open-symbolic',
                    run: () => {
                        this.close();
                        openProjectInFiles(item.path);
                    },
                });
                actions.push({
                    id: 'copy-project-path',
                    label: 'Copy Project Path',
                    iconName: 'edit-copy-symbolic',
                    shortcut: ['Ctrl', 'Shift', 'C'],
                    run: () => {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.path);
                        this.close();
                    },
                });
                return actions;
            }
            if (item?.kind === 'command') {
                actions.push({
                    id: 'run-command',
                    label: 'Run Command',
                    iconName: item.iconName || 'utilities-terminal-symbolic',
                    shortcut: ['↵'],
                    run: () => this._activateUnifiedItem(item),
                });
                return actions;
            }
            if (item?.kind === 'provider') {
                actions.push({
                    id: 'open-unified',
                    label: 'Open',
                    iconName: 'media-playback-start-symbolic',
                    shortcut: ['↵'],
                    run: () => this._activateUnifiedItem(item),
                });
                if (typeof item.id === 'string' && item.id.startsWith('file://')) {
                    const file = Gio.File.new_for_uri(item.id);
                    const parent = file.get_parent();
                    if (parent) {
                        actions.push({
                            id: 'open-folder-unified',
                            label: 'Open Containing Folder',
                            iconName: 'folder-open-symbolic',
                            shortcut: ['Ctrl', '↵'],
                            run: () => {
                                Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
                                this.recordSearchHistory();
                                this.close();
                            },
                        });
                    }
                    const path = file.get_path() || item.id;
                    actions.push({
                        id: 'copy-path-unified',
                        label: 'Copy File Path',
                        iconName: 'edit-copy-symbolic',
                        shortcut: ['Ctrl', 'Shift', 'C'],
                        run: () => {
                            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, path);
                            this.recordSearchHistory();
                            this.close();
                        },
                    });
                }
                const copyText = item.subtitle ? `${item.title} — ${item.subtitle}` : item.title;
                if (copyText) {
                    actions.push({
                        id: 'copy-text-unified',
                        label: 'Copy Text',
                        iconName: 'edit-copy-symbolic',
                        shortcut: ['Ctrl', 'C'],
                        run: () => {
                            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, copyText);
                            this.recordSearchHistory();
                            this.close();
                        },
                    });
                }
                return actions;
            }
        }

        if (this._calculatorCard?.isActive && this._calculatorCard.result) {
            const res = this._calculatorCard.result;
            actions.push({
                id: 'copy-calc',
                label: 'Copy Result',
                iconName: 'edit-copy-symbolic',
                shortcut: ['↵'],
                run: () => this._copyCalcResult(res),
            });
            const fullText = res.expression ? `${res.expression} = ${res.copyText}` : res.copyText;
            actions.push({
                id: 'copy-calc-full',
                label: 'Copy Expression & Result',
                iconName: 'accessories-calculator-symbolic',
                run: () => {
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, fullText);
                    this.recordSearchHistory();
                    this.close();
                },
            });
            return actions;
        }

        const focus = global.stage.get_key_focus();
        const entry = this._stealer?.entry;
        const inResult = focus && (!entry || (focus !== entry && !entry.contains(focus))) && this.contains(focus);
        if (inResult) {
            const id = focus.metaInfo?.id;
            actions.push({
                id: 'open-result',
                label: 'Open',
                iconName: 'media-playback-start-symbolic',
                shortcut: ['↵'],
                run: () => {
                    this.recordSearchHistory();
                    if (typeof focus.activate === 'function')
                        focus.activate();
                    else
                        focus.emit('clicked', 1);
                    this.close();
                },
            });
            if (typeof id === 'string' && id.startsWith('file://')) {
                const file = Gio.File.new_for_uri(id);
                const parent = file.get_parent();
                if (parent) {
                    actions.push({
                        id: 'open-folder',
                        label: 'Open Containing Folder',
                        iconName: 'folder-open-symbolic',
                        shortcut: ['Ctrl', '↵'],
                        run: () => {
                            Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
                            this.recordSearchHistory();
                            this.close();
                        },
                    });
                }
                const path = file.get_path() || id;
                actions.push({
                    id: 'copy-path',
                    label: 'Copy File Path',
                    iconName: 'edit-copy-symbolic',
                    shortcut: ['Ctrl', 'Shift', 'C'],
                    run: () => {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, path);
                        this.recordSearchHistory();
                        this.close();
                    },
                });
            }
            const copyText = getResultCopyText(focus);
            if (copyText) {
                actions.push({
                    id: 'copy-text',
                    label: 'Copy Text',
                    iconName: 'edit-copy-symbolic',
                    shortcut: ['Ctrl', 'C'],
                    run: () => {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, copyText);
                        this.recordSearchHistory();
                        this.close();
                    },
                });
            }
            return actions;
        }

        actions.push({
            id: 'mode-windows',
            label: 'Switch Windows',
            iconName: 'focus-windows-symbolic',
            shortcut: ['.'],
            run: () => this._applyQueryText('.'),
        });
        actions.push({
            id: 'mode-calc',
            label: 'Calculator',
            iconName: 'accessories-calculator-symbolic',
            shortcut: ['='],
            run: () => this._applyQueryText('='),
        });
        if ((this._settings?.get_strv('search-history') ?? []).length > 0) {
            actions.push({
                id: 'clear-history',
                label: 'Clear Search History',
                iconName: 'user-trash-symbolic',
                destructive: true,
                run: () => {
                    this._settings?.set_strv('search-history', []);
                    this._refreshWindowSwitcher();
                },
            });
        }
        return actions;
    }

    toggleActionPanel() {
        if (!this._actionPanel)
            return;
        if (this._actionPanel.isOpen) {
            this._actionPanel.close();
            return;
        }
        const actions = this._buildContextActions();
        this._actionPanel.open(actions);
    }

    _isCustomViewQuery(rawText) {
        const text = (rawText ?? this._stealer?.search?._text?.get_text() ?? '').trimStart();
        if (text.length === 0)
            return true;
        if ((this._settings?.get_boolean('window-switcher-enabled') ?? false) && text.startsWith('.'))
            return true;
        if (text.startsWith('>') || /^p\s+/i.test(text))
            return true;
        if ((this._settings?.get_boolean('calculator-enabled') ?? false) && text.startsWith('='))
            return true;
        if ((this._settings?.get_boolean('unified-results-enabled') ?? false) && text.length > 0)
            return true;
        return false;
    }

    _handleTextChanged(text) {
        if (this._actionPanel?.isOpen)
            this._actionPanel.close();
        if (!this._searchHistory?.isApplying)
            this._searchHistory?.resetCursor();
        const trimmedStart = text.trimStart();
        const switcherEnabled = this._settings?.get_boolean('window-switcher-enabled') ?? false;
        if (switcherEnabled && trimmedStart.startsWith('.')) {
            this._homeView?.hideAndClear();
            this._unifiedResults?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            clearQuickKeyBadges(this);
            if (this._windowSwitcher) {
                this._windowSwitcher.update(trimmedStart.slice(1).trim(), {
                    groupByMonitor: this._settings.get_boolean('window-switcher-group-by-monitor'),
                    quickKeysEnabled: this._settings.get_boolean('quick-keys-enabled'),
                });
            }
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }
        if (this._windowSwitcher?.isActive)
            this._windowSwitcher.hideAndClear();

        if (trimmedStart.startsWith('>')) {
            this._homeView?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            clearQuickKeyBadges(this);
            this._unifiedResults?.showCommands(trimmedStart.slice(1).trim(), {
                commandsContext: this._getCommandsContext(),
                quickKeysEnabled: this._settings?.get_boolean('quick-keys-enabled') ?? true,
            });
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }

        if (/^p\s+/i.test(trimmedStart)) {
            this._homeView?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            clearQuickKeyBadges(this);
            this._unifiedResults?.showProjects(trimmedStart.slice(2).trim(), {
                projectsDir: this._settings?.get_string('projects-dir') ?? '~/Proyectos',
                editorPref: this._settings?.get_string('projects-editor') ?? 'auto',
                quickKeysEnabled: this._settings?.get_boolean('quick-keys-enabled') ?? true,
            });
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }

        const calcEnabled = this._settings?.get_boolean('calculator-enabled') ?? false;
        if (calcEnabled && trimmedStart.startsWith('=')) {
            this._homeView?.hideAndClear();
            this._unifiedResults?.hideAndClear();
            clearQuickKeyBadges(this);
            const expr = trimmedStart.slice(1).trim();
            if (!expr) {
                this._calculatorCard?.showEmptyPrompt('Type a calculation, conversion, or dev util');
            } else {
                const res = evaluateExpression(expr, {explicit: true});
                if (res)
                    this._calculatorCard?.showResult(res, {explicit: true});
                else
                    this._calculatorCard?.showEmptyPrompt('Invalid expression');
            }
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }

        if (calcEnabled && trimmedStart.trim().length > 0) {
            const res = evaluateExpression(trimmedStart, {explicit: false});
            if (res)
                this._calculatorCard?.showResult(res, {explicit: false});
            else
                this._calculatorCard?.hideAndClear();
        } else {
            this._calculatorCard?.hideAndClear();
        }

        const unifiedEnabled = this._settings?.get_boolean('unified-results-enabled') ?? false;
        if (unifiedEnabled && trimmedStart.trim().length > 0) {
            this._homeView?.hideAndClear();
            clearQuickKeyBadges(this);
            this._unifiedResults?.search(trimmedStart, {
                frecency: this._frecency,
                commandsContext: this._getCommandsContext(),
                quickKeysEnabled: this._settings?.get_boolean('quick-keys-enabled') ?? true,
                hideCalculatorProvider: Boolean(this._calculatorCard?.isActive),
            });
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }

        if (this._unifiedResults?.isActive)
            this._unifiedResults.hideAndClear();

        this._syncHomeView(text);
        this._updateModePill(text);
        this._updateActionBar(text);
        this._scheduleHeightAnimation();
        this._scheduleQuickKeysRefresh();
        return text.length > 0;
    }

    _refreshWindowSwitcher() {
        if (!this._visible)
            return;
        const text = this._stealer.search?._text?.get_text() ?? '';
        const showSearch = this._handleTextChanged(text);
        if (this._stealer.search)
            this._stealer.search.visible = showSearch;
    }

    _activateWindow(win) {
        this.close();
        if (win)
            Main.activateWindow(win);
    }

    _scheduleQuickKeysRefresh() {
        if (!this._visible)
            return;
        cancelIdle(this, '_quickKeysIdleId');
        this._quickKeysIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._quickKeysIdleId = 0;
            if (!this._visible)
                return GLib.SOURCE_REMOVE;
            const enabled = this._settings?.get_boolean('quick-keys-enabled') ?? false;
            updateQuickKeyBadges(this, this._stealer.search, enabled);
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleHeightAnimation() {
        if (!this._visible || !this._content)
            return;
        const stSettings = St.Settings.get();
        if (stSettings && !stSettings.enable_animations)
            return;

        cancelIdle(this, '_heightAnimIdleId');
        const currentHeight = this._content.height;
        if (currentHeight <= 0)
            return;

        this._heightAnimIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._heightAnimIdleId = 0;
            if (!this._visible || !this._content)
                return GLib.SOURCE_REMOVE;

            this._content.remove_transition('height');
            const width = this._content.width > 0
                ? this._content.width
                : this._settings.get_int('popup-width');
            this._content.height = -1;
            const [, naturalHeight] = this._content.get_preferred_height(width);
            const maxHeight = this._content.get_theme_node().get_max_height();
            const targetHeight = maxHeight > 0
                ? Math.min(naturalHeight, maxHeight)
                : naturalHeight;

            if (Math.abs(targetHeight - currentHeight) < 2) {
                this._content.height = -1;
                return GLib.SOURCE_REMOVE;
            }

            this._content.height = currentHeight;
            this._content.ease({
                height: targetHeight,
                duration: 110,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this._content)
                        this._content.height = -1;
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClose() {
        cancelIdle(this, '_openIdleId');
        cancelIdle(this, '_closeIdleId');
        this._opening = false;
        if (this._visible || this._closing)
            this._doClose(true);
    }

    _animateClose(onComplete) {
        const stSettings = St.Settings.get();
        if (stSettings && !stSettings.enable_animations) {
            this.hide();
            this.opacity = 255;
            this.scale_x = 1.0;
            this.scale_y = 1.0;
            onComplete();
            return;
        }
        // Cancel any in-flight open animation.
        this.remove_transition('opacity');
        this.remove_transition('scale-x');
        this.remove_transition('scale-y');
        this.ease({
            opacity: 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this.hide();
                // Reset properties so the next open starts from a clean state.
                this.opacity = 255;
                this.scale_x = 1.0;
                this.scale_y = 1.0;
                onComplete();
            },
        });
    }

    destroy() {
        this._syncClose();
        this._unregisterWindowSearchProvider();
        cancelIdle(this, '_quickKeysIdleId');
        clearQuickKeyBadges(this);
        this._actionPanel?.close();
        this._actionPanel = null;
        this._homeView?.hideAndClear();
        this._homeView = null;
        this._unifiedResults?.hideAndClear();
        this._unifiedResults = null;
        this._frecency = null;
        this._previousFocusWindow = null;
        this._actionBar = null;
        this._headerBar = null;
        this._modePill = null;
        this._calculatorCard?.hideAndClear();
        this._calculatorCard = null;
        this._windowSwitcher?.hideAndClear();
        this._windowSwitcher = null;
        this._windowSearchProvider = null;
        this._searchHistory = null;
        this._setUnredirectDisabled(false);
        disconnectGlobalSignals(this);
        if (this._blurBackground) {
            this._blurBackground.disconnectObject(this);
            this._blurBackground = null;
        }
        this._blurEffect = null;
        this._cornerEffect = null;
        this._content = null;
        this._settings = null;
        super.destroy();
    }
});
