// Spotlight: popup widget and lifecycle orchestration
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import {PopupBackdrop} from '../components/backdrop.js';
import {SpotlightRoundedBlurEffect} from '../components/roundedBlurEffect.js';
import {PopupPositioner} from '../components/positioner.js';
import {ActionBar} from '../components/actionBar.js';
import {ActionPanel} from '../components/actionPanel.js';
import {AiView} from '../components/aiView.js';
import {CalculatorCard} from '../components/calculatorCard.js';
import {HomeView} from '../components/homeView.js';
import {UnifiedResultsView} from '../components/unifiedResults.js';
import {WindowSwitcherView} from '../components/windowSwitcher.js';
import {PROVIDERS, getProviderById, matchAiPrefixTrigger, parseAiQuery} from '../../ai/providers.js';
import {AiModelCatalog} from '../../ai/modelCatalog.js';
import {openChatInTerminal} from '../../ai/runner.js';
import {AiSessionManager} from '../../ai/sessionManager.js';
import {evaluateExpression} from '../../calculator/evaluator.js';
import {FrecencyStore} from '../../core/frecency.js';
import {homeViewEnabled} from '../../core/homeView.js';
import {openProjectInEditor, openProjectInFiles, openProjectInTerminal} from '../../projects/projectCatalog.js';
import {OverviewSearchStealer} from '../../overview/searchStealer.js';
import {ThumbnailEnhancer} from '../../overview/thumbnails.js';
import {WindowSearchProvider} from '../../windows/windowSearchProvider.js';
import {getResultCopyText, installCloseDefense, uninstallCloseDefense} from '../behavior/defense.js';
import {applyAppearance, applySurface} from '../behavior/theme.js';
import {clearQuickKeyBadges, updateQuickKeyBadges} from '../behavior/quickKeys.js';
import {SearchHistoryManager} from '../behavior/searchHistory.js';
import {scheduleIdle, cancelIdle, trackTextVisibility} from '../behavior/lifecycle.js';
import {connectGlobalSignals, disconnectGlobalSignals} from '../behavior/signals.js';

export const SpotlightPopup = GObject.registerClass(
class SpotlightPopup extends St.Widget {
    _init(settings, extensionPath = null) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._settings = settings;
        this._extensionPath = extensionPath;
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
        this._pickerIdleId = 0;
        this._quickKeyBadges = new Set();
        this._opening = false;
        this._closing = false;
        this._openGraceUntil = 0;
        this._unredirectDisabled = false;
        this._textChangedEventId = 0;
        this._appearanceDirty = true;
        this._prefs = {
            windowSwitcherEnabled: this._settings.get_boolean('window-switcher-enabled'),
            windowSwitcherGroupByMonitor: this._settings.get_boolean('window-switcher-group-by-monitor'),
            calculatorEnabled: this._settings.get_boolean('calculator-enabled'),
            homeViewEnabled: homeViewEnabled(this._settings),
            unifiedResultsEnabled: this._settings.get_boolean('unified-results-enabled'),
            quickKeysEnabled: this._settings.get_boolean('quick-keys-enabled'),
            searchHistoryEnabled: this._settings.get_boolean('search-history-enabled'),
            projectsDir: this._settings.get_string('projects-dir'),
            projectsEditor: this._settings.get_string('projects-editor'),
            aiEnabled: this._settings.get_boolean('ai-enabled'),
            aiDefaultProvider: this._settings.get_string('ai-default-provider'),
            aiFastMode: this._settings.get_boolean('ai-fast-mode'),
            aiModels: (() => {
                try {
                    const parsed = JSON.parse(this._settings.get_string('ai-models'));
                    return parsed && typeof parsed === 'object' ? parsed : {};
                } catch {
                    return {};
                }
            })(),
            popupWidth: this._settings.get_int('popup-width'),
        };

        this._blurBackground = new St.Widget({
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._blurEffect = new SpotlightRoundedBlurEffect({
            radius: 36,
            cornerRadius: 18,
            brightness: 0.95,
        });
        this._blurBackground.add_effect(this._blurEffect);
        this.add_child(this._blurBackground);

        this._content = new St.BoxLayout({
            style_class: 'spotlight-container',
            x_expand: true,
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
        this._aiManager = new AiSessionManager();
        this._aiModelCatalog = new AiModelCatalog();
        this._lastAiSubmitTime = 0;
        this._applyingAiQuery = false;
        this._aiPrewarmTimeoutId = 0;
        this._aiComposerActive = false;
        this._origPrimaryIconName = null;
        this._origPrimaryGIcon = null;
        this._hasSavedPrimaryIcon = false;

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
        this._clipboardDialog = null;
        this._quickModes = new St.BoxLayout({
            style_class: 'spotlight-quick-modes',
            visible: false,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const [mode, label, icon] of [
            ['emoji', 'Emojis and kaomojis', 'smile'],
            ['projects', 'Projects', 'folder-closed'],
            ['clipboard', 'Clipboard history', 'clipboard-list'],
        ]) {
            const button = new St.Button({
                style_class: 'spotlight-mode-button',
                accessible_name: label,
                can_focus: true,
                track_hover: true,
                child: new St.Bin({
                    style_class: 'spotlight-mode-highlight',
                    x_expand: true,
                    y_expand: true,
                    child: new St.Icon({
                        gicon: Gio.icon_new_for_string(`${extensionPath}/icons/lucide/${icon}-symbolic.svg`),
                        icon_size: 21,
                    }),
                }),
            });
            button.connectObject(
                'notify::hover', () => this._syncModeHint(),
                'key-focus-in', () => this._syncModeHint(),
                'key-focus-out', () => this._syncModeHint(),
                this);
            button.connectObject('clicked', () => {
                if (mode === 'projects')
                    this._applyQueryText('p ');
                else
                    this._clipboardDialog.openInMode(mode);
            }, this);
            this._quickModes.add_child(button);
        }
        this._headerBar.add_child(this._quickModes);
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
        this._aiView = new AiView({
            sessionManager: this._aiManager,
            onRequestHeightSync: () => this._scheduleHeightAnimation(),
            onActionBarUpdate: () => this._updateActionBar(),
            onCopyText: text => {
                if (text)
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            },
            onSelectChat: chat => {
                this._aiComposerActive = true;
                this._setEntryProviderIcon(chat.providerId);
                this._setAiComposer('', chat.auth?.required ? 'Paste authorization code…' : 'Ask a follow-up…');
                this._updateModePill('');
            },
            onNewChat: () => {
                const providerId = this._aiView?.providerId ?? (this._prefs?.aiDefaultProvider ?? 'agy');
                const provider = getProviderById(providerId);
                this._aiComposerActive = true;
                this._setEntryProviderIcon(providerId);
                this._setAiComposer('', `Ask ${provider.label}…`);
                this._updateModePill('');
            },
            onProviderChange: providerId => {
                this._settings?.set_string('ai-default-provider', providerId);
                if (this._prefs)
                    this._prefs.aiDefaultProvider = providerId;
                this._setEntryProviderIcon(providerId);
                if (this._aiComposerActive && this._stealer?.entry)
                    this._stealer.entry.hint_text = `Ask ${getProviderById(providerId).label}…`;
                this._updateModePill(`?${getProviderById(providerId).alias} `);
            },
            onOpenInTerminal: chat => {
                this.close();
                openChatInTerminal(chat.providerId, chat.sessionId);
            },
            onOpenUrl: url => {
                if (url)
                    Gio.AppInfo.launch_default_for_uri(url, null);
            },
            onSubmitAuthCode: (chatId, code) => this._submitAiAuthCode(chatId, code),
            modelCatalog: this._aiModelCatalog,
            getSelectedModel: providerId => this._getAiModel(providerId),
            onModelChange: (providerId, modelId) => this._setAiModel(providerId, modelId),
            extensionPath: this._extensionPath,
        });
        this._actionBar = new ActionBar({
            onToggleActions: () => this.toggleActionPanel(),
        });
        this._actionPanel = new ActionPanel();

        this._content.add_child(this._homeView);
        this._content.add_child(this._calculatorCard);
        this._content.add_child(this._unifiedResults);
        this._content.add_child(this._windowSwitcher);
        this._content.add_child(this._aiView);
        this._content.add_child(this._actionBar);
        this.add_child(this._actionPanel);
        connectGlobalSignals(this, this._settings, this._ifaceSettings);
    }

    _syncWindowSearchProvider() {
        const searchResults = Main.overview.searchController?._searchResults;
        const shouldEnable = this._prefs?.windowSwitcherEnabled ?? false;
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

    setClipboardDialog(dialog) {
        cancelIdle(this, '_pickerIdleId');
        if (this._clipboardDialog) {
            this._clipboardDialog.beforeOpen = undefined;
            this._clipboardDialog.useLauncher = undefined;
        }
        this._clipboardDialog = dialog;
        this._prefs.homeViewEnabled = homeViewEnabled(this._settings);
        const text = this._stealer.entry?.get_text() ?? '';
        this._syncQuickModes(text);
        if (this._visible)
            this._syncHomeView(text);
        if (dialog) {
            this._syncPanelAppearance();
            dialog.useLauncher = () => (this._visible && !this._closing) ||
                this._settings.get_boolean('clipboard-in-launcher');
            dialog.beforeOpen = duration => {
                const fromLauncher = this._visible && !this._closing;
                const integrated = dialog.useLauncher();
                const startHeight = fromLauncher ? this._content.height : 0;
                const startWidth = fromLauncher ? this._content.width : 0;
                this._syncClose(fromLauncher);
                if (!integrated)
                    return null;
                this._syncQuickModes('', true);
                this._headerBar.hide();
                if (!fromLauncher) {
                    if (!this.get_parent())
                        Main.layoutManager.addChrome(this);
                    applyAppearance(this, this._settings, this._ifaceSettings);
                    this._positioner.positionClipboard();
                    this.show();
                }
                this._actionBar.hide();
                const height = this._positioner.fitClipboard();
                const [, outerHeight] = this._content.get_theme_node().adjust_preferred_height(height, height);
                this._revealPanel(startWidth || this.width, startHeight || 60, outerHeight, duration);
                return {
                    container: this._content,
                    width: this.width,
                    height,
                    collapse: ms => {
                        const current = this._panelReveal ? this._revealHeight : this.height;
                        const width = this._panelReveal ? this._revealWidth : this.width;
                        this._cancelPanelReveal();
                        this._revealPanel(width, current, startHeight || 60, ms, startWidth || this.width);
                    },
                    onClose: goBack => {
                        this._cancelPanelReveal();
                        this._headerBar.show();
                        this._actionBar.visible = this._settings.get_boolean('show-action-bar');
                        if (fromLauncher && goBack)
                            this._doOpen(true);
                        else
                            this.hide();
                    },
                };
            };
        }
    }

    _syncPanelAppearance() {
        const glass = this._settings.get_boolean('liquid-glass-enabled');
        this._clipboardDialog?.setPanelAppearance(this._settings.get_int('corner-radius'), glass);
        this._syncButtonGlass(glass);
    }

    _syncButtonGlass(glass) {
        for (const button of this._quickModes.get_children()) {
            if (glass && this._compact)
                button.add_style_class_name('bms-popup-blur-target');
            else
                button.remove_style_class_name('bms-popup-blur-target');
        }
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

    _doOpen(returning = false) {
        this._opening = false;
        this._closing = false;
        this._searchHistory?.resetCursor();
        this._openGraceUntil = GLib.get_monotonic_time() + 500000;
        this._previousFocusWindow = global.display.focus_window;
        const monitor = this._positioner.getTargetMonitor();
        if (Main.overview.visible)
            Main.overview.hide();

        if (!this._backdrop)
            this._backdrop = new PopupBackdrop(() => this.close());
        this._backdrop.showForMonitor(monitor);
        if (!this.get_parent())
            Main.layoutManager.addChrome(this);
        if (this._backdrop._actor && this.get_parent() === this._backdrop._actor.get_parent())
            this.get_parent().set_child_above_sibling(this, this._backdrop._actor);

        // Prevent Mutter from unredirecting / direct-scanning out a maximized
        // Wayland window on a secondary monitor (no top panel), which hides
        // the popup whenever it stops animating.
        this._setUnredirectDisabled(true);

        const entry = this._stealer.entry;
        const search = this._stealer.search;

        this._origHintText = entry.hint_text ?? '';
        this._origEntryExpand = entry.x_expand;
        const primaryIcon = entry.primary_icon;
        if (!this._hasSavedPrimaryIcon && primaryIcon) {
            this._origPrimaryIconName = primaryIcon.icon_name ?? null;
            this._origPrimaryGIcon = primaryIcon.gicon ?? null;
            this._hasSavedPrimaryIcon = true;
        }
        this._restoreEntryIcon();
        this._aiComposerActive = false;
        entry.hint_text = 'Spotlight Search';
        entry.x_expand = true;
        this._stealer.attachToPopup(this._headerBar, this._content);
        this._headerBar.set_child_above_sibling(this._modePill, null);
        if (this._quickModes.get_parent() === this._headerBar)
            this._headerBar.set_child_above_sibling(this._quickModes, null);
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
        if (this._aiView) {
            this._aiView.hideAndClear();
            this._content.set_child_above_sibling(this._aiView, this._windowSwitcher);
        }
        if (this._actionBar)
            this._content.set_child_above_sibling(this._actionBar, null);
        if (this._actionPanel) {
            this._actionPanel.close();
            this.set_child_above_sibling(this._actionPanel, null);
        }

        if (this._appearanceDirty) {
            applyAppearance(this, this._settings, this._ifaceSettings);
            this._appearanceDirty = false;
        }

        entry.grab_key_focus();

        this._content.height = -1;
        search._text.set_text('');
        search.visible = false;
        this._updateModePill('');
        this._syncHomeView('');
        this._updateActionBar('');
        this._positioner.showCentered(() => entry.grab_key_focus(), returning);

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

    _doClose(immediate = false, keepPanel = false) {
        this._cancelPanelReveal();
        this._positioner.stop();
        this._openGraceUntil = 0;
        this._cancelAiPrewarmTimer();
        cancelIdle(this, '_heightAnimIdleId');
        cancelIdle(this, '_quickKeysIdleId');
        cancelIdle(this, '_pickerIdleId');
        if (this._content) {
            this._content.remove_transition('height');
            this._content.height = -1;
        }
        this._backdrop?.hide();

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
            this._aiView?.hideAndClear();
            this._aiComposerActive = false;
            this._restoreEntryIcon();
            this._previousFocusWindow = null;
            this._updateModePill('');
            if (entry) {
                if (this._origHintText !== undefined)
                    entry.hint_text = this._origHintText;
                if (this._origEntryExpand !== undefined)
                    entry.x_expand = this._origEntryExpand;
            }
            this._stealer.returnToOverview();
            if (!this._visible && !this._opening)
                this._setUnredirectDisabled(false);
        };

        this._visible = false;
        if (immediate) {
            this.remove_transition('opacity');
            this.remove_transition('scale-x');
            this.remove_transition('scale-y');
            if (!keepPanel)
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

    _syncHomeView(text, reveal = false) {
        const homeEnabled = reveal || this._prefs.homeViewEnabled;
        if (!homeEnabled || text.length > 0) {
            this._homeView?.hideAndClear();
            return;
        }
        const historyEnabled = this._prefs?.searchHistoryEnabled ?? false;
        const history = historyEnabled ? (this._settings?.get_strv('search-history') ?? []) : [];
        const quickKeysEnabled = this._prefs?.quickKeysEnabled ?? false;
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
            openProjectInEditor(item.path, item.editorPref ?? this._prefs?.projectsEditor);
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

    _syncModeHint() {
        const entry = this._stealer.entry;
        if (!this._visible || !this._compact || !entry || entry.get_text())
            return;
        const buttons = this._quickModes.get_children();
        const active = buttons.find(button => button.hover) ?? buttons.find(button => button.has_key_focus());
        entry.hint_text = active?.accessible_name ?? 'Spotlight Search';
        if (active === buttons[0]) {
            scheduleIdle(this, '_pickerIdleId', () => {
                if (this._visible && this._compact)
                    this._clipboardDialog?.prepareEmojiPicker();
            });
        } else {
            cancelIdle(this, '_pickerIdleId');
        }
    }

    _cancelPanelReveal() {
        if (!this._panelReveal)
            return;
        this._panelReveal.disconnectObject(this);
        this._panelReveal.stop();
        this._panelReveal = null;
        this.remove_clip();
    }

    _revealPanel(startWidth, startHeight, height, duration, returnWidth = 0) {
        if (!duration || !St.Settings.get().enable_animations || startWidth <= 0 || startHeight <= 0)
            return;
        // A clip keeps the blur framebuffers at their final size throughout the reveal.
        const width = returnWidth || this.width;
        const timeline = Clutter.Timeline.new_for_actor(this, duration);
        this._panelReveal = timeline;
        timeline.set_progress_mode(returnWidth ? Clutter.AnimationMode.EASE_IN_OUT_QUAD : Clutter.AnimationMode.EASE_OUT_CUBIC);
        const reveal = () => {
            const progress = timeline.get_progress();
            this._revealHeight = startHeight + (height - startHeight) * progress;
            // Finish widening early so the search controls are readable during the descent.
            let horizontal = progress;
            if (returnWidth)
                horizontal *= progress;
            else if (height !== startHeight)
                horizontal = Math.min(1, progress * 1.5);
            this._revealWidth = startWidth + (width - startWidth) * horizontal;
            this.set_clip(0, 0, this._revealWidth, this._revealHeight);
        };
        timeline.connectObject('new-frame', reveal, this);
        // Keep the final collapsed frame clipped until the modal releases its grab.
        if (!returnWidth)
            timeline.connectObject('completed', () => this._cancelPanelReveal(), this);
        reveal();
        timeline.start();
    }

    _syncQuickModes(text, expanded = false) {
        const visible = Boolean(this._clipboardDialog) && !text && !this._aiComposerActive && !expanded;
        const compact = visible && !this._prefs.homeViewEnabled;
        this._quickModes.visible = visible;
        if (this._compact === compact)
            return;
        const wasCompact = this._compact;
        const startWidth = this._visible && wasCompact ? this._content.width : 0;
        this._cancelPanelReveal();
        this._compact = compact;
        if (!this._appearanceDirty && this.get_stage())
            applySurface(this, this._settings);
        this._syncButtonGlass(this._settings.get_boolean('liquid-glass-enabled'));
        const parent = compact ? this : this._headerBar;
        this._quickModes.x_expand = compact;
        if (this._quickModes.get_parent() !== parent) {
            this._quickModes.get_parent().remove_child(this._quickModes);
            parent.add_child(this._quickModes);
        }
        this.syncPanelWidth();
        this._actionBar.visible = !compact && this._settings.get_boolean('show-action-bar');
        if (this._visible && wasCompact && text)
            this._revealPanel(startWidth, global.stage.height, global.stage.height, 85);
        if (compact)
            this._syncModeHint();
    }

    syncPanelWidth(width) {
        if (!this.get_stage())
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const diameter = (this._compact ? 58 : 36) * scale;
        for (const button of this._quickModes.get_children())
            button.set_size(diameter, diameter);
        const gap = this._compact ? (diameter + 6 * scale) * this._quickModes.get_n_children() : 0;
        for (const actor of [this._content, this._blurBackground]) {
            actor.x_align = Clutter.ActorAlign.START;
            actor.width = Math.max(1, (width ?? this.width) - gap);
        }
    }

    _updateModePill(text) {
        if (!this._modePill)
            return;
        this._syncQuickModes(text);
        this._modePill.remove_style_class_name('mode-windows');
        this._modePill.remove_style_class_name('mode-calc');
        this._modePill.remove_style_class_name('mode-web');
        this._modePill.remove_style_class_name('mode-commands');
        this._modePill.remove_style_class_name('mode-projects');
        this._modePill.remove_style_class_name('mode-ai');

        const aiEnabled = this._prefs?.aiEnabled ?? false;
        const inAiActive = Boolean(this._aiView?.isActive && this._aiView.activeChatId !== null);
        if (aiEnabled && (text.startsWith('?') || this._aiComposerActive || inAiActive)) {
            const parsed = parseAiQuery(text, this._prefs?.aiDefaultProvider ?? 'agy');
            const provider = getProviderById(
                this._aiView?.getActiveChat()?.providerId ??
                (this._aiComposerActive && !parsed.explicitProvider ? this._aiView?.providerId : parsed.providerId),
            );
            this._modePill.text = `AI · ${provider.alias}`;
            this._modePill.add_style_class_name('mode-ai');
            this._modePill.visible = true;
            return;
        }

        const switcherEnabled = this._prefs?.windowSwitcherEnabled ?? false;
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
        if (this._aiView?.isActive) {
            const chat = this._aiView.getActiveChat();
            if (chat) {
                const provider = getProviderById(chat.providerId);
                const gicon = this._aiView.getProviderGIcon(provider.id);
                if (chat.auth?.required) {
                    this._actionBar.update({
                        iconName: provider.iconName,
                        gicon,
                        statusText: chat.auth.submitted ? 'Verifying sign-in…' : 'Waiting for sign-in…',
                        hints: [
                            {label: 'Submit code', keys: ['↵']},
                            {label: 'Chats', keys: ['Ctrl', 'L']},
                        ],
                        showActionsButton: true,
                    });
                    return;
                }
                const isStreaming = chat.status === 'streaming';
                this._actionBar.update({
                    iconName: provider.iconName,
                    gicon,
                    statusText: isStreaming ? (chat.statusText || 'Generating…') : provider.label,
                    hints: [
                        {label: 'Follow up', keys: ['↵']},
                        {label: 'Chats', keys: ['Ctrl', 'L']},
                        ...(this._aiView.getLastAssistantText()
                            ? [{label: 'Copy', keys: ['Ctrl', 'Shift', 'C']}]
                            : []),
                    ],
                    showActionsButton: true,
                });
                return;
            }
            const provider = getProviderById(this._aiView.providerId);
            this._actionBar.update({
                iconName: provider.iconName,
                gicon: this._aiView.getProviderGIcon(provider.id),
                statusText: `AI · ${provider.label}`,
                hints: [
                    {label: 'Ask', keys: ['↵']},
                    {label: 'History', keys: ['↑', '↓']},
                ],
                showActionsButton: true,
            });
            return;
        }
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
        if (this._aiView?.isActive) {
            const chat = this._aiView.getActiveChat();
            if (chat) {
                const lastText = this._aiView.getLastAssistantText();
                if (lastText) {
                    actions.push({
                        id: 'ai-copy-response',
                        label: 'Copy Last Response',
                        iconName: 'edit-copy-symbolic',
                        shortcut: ['Ctrl', 'Shift', 'C'],
                        run: () => {
                            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, lastText);
                            this.close();
                        },
                    });
                }
                if (chat.status === 'streaming') {
                    actions.push({
                        id: 'ai-stop',
                        label: 'Stop Generation',
                        iconName: 'media-playback-stop-symbolic',
                        destructive: true,
                        run: () => this._aiManager?.stopChat(chat.id),
                    });
                }
                actions.push({
                    id: 'ai-new-chat',
                    label: 'New AI Chat',
                    iconName: 'list-add-symbolic',
                    shortcut: ['Ctrl', 'L'],
                    run: () => this._aiView?.startNewChat(),
                });
                actions.push({
                    id: 'ai-model-picker',
                    label: 'Select Model…',
                    iconName: 'applications-science-symbolic',
                    run: () => this._aiView?.toggleModelPicker(),
                });
                actions.push({
                    id: 'ai-open-terminal',
                    label: 'Continue in Terminal',
                    iconName: 'utilities-terminal-symbolic',
                    run: () => {
                        this.close();
                        openChatInTerminal(chat.providerId, chat.sessionId);
                    },
                });
                actions.push({
                    id: 'ai-delete-chat',
                    label: 'Delete This Chat',
                    iconName: 'user-trash-symbolic',
                    destructive: true,
                    run: () => {
                        this._aiManager?.deleteChat(chat.id);
                        this._aiView?.startNewChat();
                    },
                });
                return actions;
            }
            for (const provider of PROVIDERS) {
                actions.push({
                    id: `ai-provider-${provider.id}`,
                    label: `Use ${provider.label} (${provider.alias})`,
                    iconName: provider.iconName,
                    run: () => {
                        this._settings?.set_string('ai-default-provider', provider.id);
                        if (this._prefs)
                            this._prefs.aiDefaultProvider = provider.id;
                        this._applyQueryText(`?${provider.alias} `);
                    },
                });
            }
            actions.push({
                id: 'ai-model-picker-home',
                label: 'Select Model…',
                iconName: 'applications-science-symbolic',
                run: () => this._aiView?.toggleModelPicker(),
            });
            if ((this._aiManager?.store.list().length ?? 0) > 0) {
                actions.push({
                    id: 'ai-clear-history',
                    label: 'Clear AI Chat History',
                    iconName: 'user-trash-symbolic',
                    destructive: true,
                    run: () => {
                        this._aiManager?.clearAll();
                        this._aiView?.startNewChat();
                    },
                });
            }
            return actions;
        }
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
        if (this._aiComposerActive || (this._aiView?.isActive && this._aiView.activeChatId !== null))
            return true;
        const text = (rawText ?? this._stealer?.search?._text?.get_text() ?? '').trimStart();
        if (text.length === 0)
            return true;
        if ((this._prefs?.aiEnabled ?? false) && text.startsWith('?'))
            return true;
        if ((this._prefs?.windowSwitcherEnabled ?? false) && text.startsWith('.'))
            return true;
        if (text.startsWith('>') || /^p\s+/i.test(text))
            return true;
        if ((this._prefs?.calculatorEnabled ?? false) && text.startsWith('='))
            return true;
        if ((this._prefs?.unifiedResultsEnabled ?? false) && text.length > 0)
            return true;
        return false;
    }

    _getAiModel(providerId) {
        const models = this._prefs?.aiModels;
        if (!models || typeof models !== 'object')
            return '';
        return typeof models[providerId] === 'string' ? models[providerId] : '';
    }

    _setAiModel(providerId, modelId) {
        const next = {...(this._prefs?.aiModels ?? {})};
        if (modelId)
            next[providerId] = modelId;
        else
            delete next[providerId];
        if (this._prefs)
            this._prefs.aiModels = next;
        this._settings?.set_string('ai-models', JSON.stringify(next));
        if (providerId === 'agy')
            this._aiManager?.invalidatePrewarm();
    }

    _cancelAiPrewarmTimer() {
        if (this._aiPrewarmTimeoutId) {
            GLib.source_remove(this._aiPrewarmTimeoutId);
            this._aiPrewarmTimeoutId = 0;
        }
    }

    _scheduleAiPrewarm(providerId) {
        this._cancelAiPrewarmTimer();
        if (providerId !== 'agy' || this._aiView?.activeChatId !== null)
            return;
        this._aiPrewarmTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._aiPrewarmTimeoutId = 0;
            if (!this._visible || !this._aiView?.isActive || this._aiView.activeChatId !== null)
                return GLib.SOURCE_REMOVE;
            this._aiManager?.prewarmAgy({
                model: this._getAiModel('agy') || null,
                fastMode: this._prefs?.aiFastMode ?? true,
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _setEntryProviderIcon(providerId) {
        const icon = this._stealer?.entry?.primary_icon;
        if (!icon)
            return;
        const provider = getProviderById(providerId);
        const gicon = this._aiView?.getProviderGIcon(provider.id);
        if (gicon) {
            icon.gicon = gicon;
        } else {
            icon.gicon = null;
            icon.icon_name = provider.iconName;
        }
        icon.add_style_class_name('spotlight-ai-entry-icon');
    }

    _restoreEntryIcon() {
        const icon = this._stealer?.entry?.primary_icon;
        if (!icon)
            return;
        icon.remove_style_class_name('spotlight-ai-entry-icon');
        if (this._origPrimaryGIcon) {
            icon.gicon = this._origPrimaryGIcon;
        } else {
            icon.gicon = null;
            if (this._origPrimaryIconName)
                icon.icon_name = this._origPrimaryIconName;
        }
    }

    _exitAiMode() {
        this._aiComposerActive = false;
        this._cancelAiPrewarmTimer();
        this._aiView?.hideAndClear();
        this._restoreEntryIcon();
        if (this._stealer?.entry)
            this._stealer.entry.hint_text = 'Spotlight Search';
        this._syncHomeView('');
        this._updateModePill('');
        this._updateActionBar('');
        this._scheduleHeightAnimation();
    }

    _setAiComposer(text, hintText) {
        const entry = this._stealer?.entry;
        this._applyingAiQuery = true;
        try {
            if (entry && hintText !== undefined)
                entry.hint_text = hintText;
            this._applyQueryText(text);
        } finally {
            this._applyingAiQuery = false;
        }
    }

    _submitAiAuthCode(chatId, code) {
        if (!chatId || !code || !this._aiManager)
            return false;
        const ok = this._aiManager.submitAuthCode(chatId, code);
        this._aiView?.openChat(chatId);
        this._setAiComposer('', 'Verifying sign-in…');
        this._updateActionBar('');
        this._scheduleHeightAnimation();
        return ok;
    }

    _submitAiPrompt() {
        if (!this._aiView?.isActive || !this._aiManager)
            return false;
        const inlineAuth = this._aiView.getPendingAuthInput?.();
        if (inlineAuth?.code)
            return this._submitAiAuthCode(inlineAuth.chatId, inlineAuth.code);
        const entry = this._stealer?.entry;
        const raw = entry?.get_text?.() ?? '';
        const activeChat = this._aiView.getActiveChat();

        if (activeChat) {
            const prompt = raw.trim();
            if (!prompt)
                return false;
            const now = GLib.get_monotonic_time();
            if (now - this._lastAiSubmitTime < 300000)
                return true;
            this._lastAiSubmitTime = now;
            this._cancelAiPrewarmTimer();
            if (activeChat.auth?.required)
                return this._submitAiAuthCode(activeChat.id, prompt);
            const chatId = this._aiManager.sendPrompt({
                chatId: activeChat.id,
                providerId: activeChat.providerId,
                prompt,
                model: this._getAiModel(activeChat.providerId) || null,
                fastMode: this._prefs?.aiFastMode ?? true,
            });
            if (chatId) {
                this._setAiComposer('', 'Ask a follow-up…');
                this._aiView.openChat(chatId);
                this._updateModePill('');
                this._updateActionBar('');
                this._scheduleHeightAnimation();
            }
            return true;
        }

        if (this._aiComposerActive) {
            const prompt = raw.trim();
            if (!prompt) {
                if (this._aiView.isInHistoryMode)
                    return this._aiView.activateSelected();
                return false;
            }
            const now = GLib.get_monotonic_time();
            if (now - this._lastAiSubmitTime < 300000)
                return true;
            this._lastAiSubmitTime = now;
            this._cancelAiPrewarmTimer();
            const providerId = this._aiView.providerId;
            const chatId = this._aiManager.sendPrompt({
                chatId: null,
                providerId,
                prompt,
                model: this._getAiModel(providerId) || null,
                fastMode: this._prefs?.aiFastMode ?? true,
            });
            if (chatId) {
                this._setAiComposer('', 'Ask a follow-up…');
                this._aiView.openChat(chatId);
                this._updateModePill('');
                this._updateActionBar('');
                this._scheduleHeightAnimation();
            }
            return true;
        }

        const parsed = parseAiQuery(raw, this._prefs?.aiDefaultProvider ?? 'agy');
        if (!parsed.isAi)
            return false;

        if (!parsed.prompt) {
            if (this._aiView.isInHistoryMode)
                return this._aiView.activateSelected();
            return false;
        }

        const now = GLib.get_monotonic_time();
        if (now - this._lastAiSubmitTime < 300000)
            return true;
        this._lastAiSubmitTime = now;
        this._cancelAiPrewarmTimer();

        const chatId = this._aiManager.sendPrompt({
            chatId: null,
            providerId: parsed.providerId,
            prompt: parsed.prompt,
            model: this._getAiModel(parsed.providerId) || null,
            fastMode: this._prefs?.aiFastMode ?? true,
        });
        if (chatId) {
            this._setAiComposer('', 'Ask a follow-up…');
            this._aiView.openChat(chatId);
            this._updateModePill('');
            this._updateActionBar('');
            this._scheduleHeightAnimation();
        }
        return true;
    }

    _handleTextChanged(text) {
        if (this._applyingAiQuery)
            return false;
        if (this._actionPanel?.isOpen)
            this._actionPanel.close();
        if (!this._searchHistory?.isApplying)
            this._searchHistory?.resetCursor();
        // Stay inside an active AI conversation without requiring the `?` prefix.
        if (this._aiView?.isActive && this._aiView.activeChatId !== null) {
            this._setEntryProviderIcon(this._aiView.getActiveChat()?.providerId ?? this._aiView.providerId);
            this._updateModePill(text);
            this._updateActionBar(text);
            return false;
        }
        const trimmedStart = text.trimStart();
        const aiEnabled = this._prefs?.aiEnabled ?? false;
        if (aiEnabled && this._aiComposerActive) {
            const switchTrigger = matchAiPrefixTrigger(trimmedStart, this._aiView?.providerId ?? (this._prefs?.aiDefaultProvider ?? 'agy'));
            if (switchTrigger && trimmedStart.startsWith('?')) {
                const provider = getProviderById(switchTrigger.providerId);
                this._aiView?.updateQuery({
                    providerId: provider.id,
                    quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
                });
                this._setEntryProviderIcon(provider.id);
                this._setAiComposer(switchTrigger.remainder, `Ask ${provider.label}…`);
                if (switchTrigger.remainder.trim().length >= 2)
                    this._scheduleAiPrewarm(provider.id);
                else
                    this._cancelAiPrewarmTimer();
                this._updateModePill('');
                this._updateActionBar('');
                this._scheduleHeightAnimation();
                return false;
            }
            const currentProvider = this._aiView?.providerId ?? (this._prefs?.aiDefaultProvider ?? 'agy');
            this._aiView?.updateQuery({
                providerId: currentProvider,
                quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
            });
            this._setEntryProviderIcon(currentProvider);
            if (text.trim().length >= 2)
                this._scheduleAiPrewarm(currentProvider);
            else
                this._cancelAiPrewarmTimer();
            this._updateModePill(text);
            this._updateActionBar(text);
            return false;
        }
        if (aiEnabled && trimmedStart.startsWith('?')) {
            this._homeView?.hideAndClear();
            this._unifiedResults?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            this._windowSwitcher?.hideAndClear();
            clearQuickKeyBadges(this);
            const trigger = matchAiPrefixTrigger(trimmedStart, this._prefs?.aiDefaultProvider ?? 'agy');
            if (trigger) {
                const provider = getProviderById(trigger.providerId);
                this._aiComposerActive = true;
                this._aiView?.updateQuery({
                    providerId: provider.id,
                    quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
                });
                this._setEntryProviderIcon(provider.id);
                this._setAiComposer(trigger.remainder, `Ask ${provider.label}…`);
                if (trigger.remainder.trim().length >= 2)
                    this._scheduleAiPrewarm(provider.id);
                else
                    this._cancelAiPrewarmTimer();
                this._updateModePill('');
                this._updateActionBar('');
                this._scheduleHeightAnimation();
                return false;
            }
            const parsed = parseAiQuery(trimmedStart, this._prefs?.aiDefaultProvider ?? 'agy');
            const activeChat = this._aiView?.getActiveChat();
            const effectiveProvider = activeChat && !parsed.explicitProvider
                ? activeChat.providerId
                : parsed.providerId;
            this._aiView?.updateQuery({
                providerId: effectiveProvider,
                quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
            });
            this._setEntryProviderIcon(effectiveProvider);
            if (!activeChat && parsed.prompt.length >= 2)
                this._scheduleAiPrewarm(effectiveProvider);
            else
                this._cancelAiPrewarmTimer();
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }
        this._cancelAiPrewarmTimer();
        if (this._aiView?.isActive) {
            this._aiView.hideAndClear();
            this._restoreEntryIcon();
            if (this._stealer?.entry)
                this._stealer.entry.hint_text = 'Spotlight Search';
        }

        const switcherEnabled = this._prefs?.windowSwitcherEnabled ?? false;
        if (switcherEnabled && trimmedStart.startsWith('.')) {
            this._homeView?.hideAndClear();
            this._unifiedResults?.hideAndClear();
            this._calculatorCard?.hideAndClear();
            clearQuickKeyBadges(this);
            if (this._windowSwitcher) {
                this._windowSwitcher.update(trimmedStart.slice(1).trim(), {
                    groupByMonitor: this._prefs?.windowSwitcherGroupByMonitor ?? true,
                    quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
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
                quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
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
                projectsDir: this._prefs?.projectsDir ?? '~/Proyectos',
                editorPref: this._prefs?.projectsEditor ?? 'auto',
                quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
            });
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
            this._scheduleHeightAnimation();
            return false;
        }

        const calcEnabled = this._prefs?.calculatorEnabled ?? false;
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

        const unifiedEnabled = this._prefs?.unifiedResultsEnabled ?? false;
        if (unifiedEnabled && trimmedStart.trim().length > 0) {
            if (this._homeView?.isActive && St.Settings.get()?.enable_animations) {
                const h = this._content?.get_height() ?? 0;
                if (h > 0)
                    this._content.height = h;
            }
            this._homeView?.hideAndClear();
            clearQuickKeyBadges(this);
            this._unifiedResults?.search(trimmedStart, {
                frecency: this._frecency,
                commandsContext: this._getCommandsContext(),
                quickKeysEnabled: this._prefs?.quickKeysEnabled ?? true,
                hideCalculatorProvider: Boolean(this._calculatorCard?.isActive),
            });
            this._updateModePill(trimmedStart);
            this._updateActionBar(trimmedStart);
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
            const enabled = this._prefs?.quickKeysEnabled ?? false;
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
        const currentHeight = this._content.get_height();
        if (currentHeight <= 0)
            return;

        this._content.remove_transition('height');
        this._content.height = currentHeight;

        this._heightAnimIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._heightAnimIdleId = 0;
            if (!this._visible || !this._content)
                return GLib.SOURCE_REMOVE;

            this._content.remove_transition('height');
            const width = this._content.width > 0
                ? this._content.width
                : (this._prefs?.popupWidth ?? 640);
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
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._content)
                        this._content.height = -1;
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClose(keepPanel = false) {
        this._cancelPanelReveal();
        cancelIdle(this, '_openIdleId');
        cancelIdle(this, '_closeIdleId');
        this._opening = false;
        if (this._visible || this._closing)
            this._doClose(true, keepPanel);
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
        if (this.get_parent())
            Main.layoutManager.removeChrome(this);
        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }
        this._unregisterWindowSearchProvider();
        cancelIdle(this, '_quickKeysIdleId');
        cancelIdle(this, '_pickerIdleId');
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
        this._cancelAiPrewarmTimer();
        this._aiView?.hideAndClear();
        this._aiView = null;
        this._aiManager?.destroy();
        this._aiManager = null;
        this._aiModelCatalog?.destroy();
        this._aiModelCatalog = null;
        this._windowSearchProvider = null;
        this._searchHistory = null;
        this._setUnredirectDisabled(false);
        disconnectGlobalSignals(this);
        if (this._blurBackground) {
            this._blurBackground.disconnectObject(this);
            this._blurBackground.remove_effect(this._blurEffect);
            this._blurBackground = null;
        }
        this._blurEffect?.clearResources();
        this._blurEffect = null;
        this._content = null;
        this._settings = null;
        super.destroy();
    }
});
