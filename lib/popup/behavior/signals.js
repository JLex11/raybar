// Spotlight: global signal connections
// SPDX-License-Identifier: GPL-3.0-or-later
import Shell from 'gi://Shell';
import {applyAppearance} from './theme.js';
import {homeViewEnabled} from '../../core/homeView.js';
import {invalidateProjectsCache} from '../../projects/projectCatalog.js';

const APPEARANCE_KEYS = [
    'theme-preference',
    'blur-enabled',
    'blur-radius',
    'background-opacity',
    'compact-providers',
    'liquid-glass-enabled',
    'corner-radius',
    'accent-style',
    'show-action-bar',
];

// Connects global signals that live for the entire popup lifetime, across
// open and close cycles. Uses plain connect with explicit IDs so defense
// uninstall cannot accidentally wipe these.
export function connectGlobalSignals(popup, settings, ifaceSettings) {
    popup._windowCreatedId = global.display.connect(
        'window-created', () => { if (popup._visible) popup.close(); },
    );
    popup._appStateChangedId = Shell.AppSystem.get_default().connect(
        'app-state-changed', () => { if (popup._visible) popup.close(); },
    );
    ifaceSettings.connectObject(
        'changed::color-scheme', () => {
            popup._appearanceDirty = true;
            if (popup._visible &&
                settings.get_string('theme-preference') === 'default') {
                applyAppearance(popup, settings, ifaceSettings);
                popup._appearanceDirty = false;
            }
        },
        popup,
    );
    for (const key of APPEARANCE_KEYS) {
        settings.connectObject(
            `changed::${key}`, () => {
                popup._appearanceDirty = true;
                if (key === 'liquid-glass-enabled' || key === 'corner-radius')
                    popup._syncPanelAppearance();
                if (popup._visible || popup._clipboardDialog?.opened) {
                    applyAppearance(popup, settings, ifaceSettings);
                    popup._appearanceDirty = false;
                }
            },
            popup,
        );
    }
    settings.connectObject(
        'changed::quick-keys-enabled', () => {
            if (popup._prefs)
                popup._prefs.quickKeysEnabled = settings.get_boolean('quick-keys-enabled');
            if (!popup._visible)
                return;
            if (popup._windowSwitcher?.isActive)
                popup._refreshWindowSwitcher();
            else
                popup._scheduleQuickKeysRefresh();
        },
        popup,
    );
    settings.connectObject(
        'changed::window-switcher-enabled', () => {
            if (popup._prefs)
                popup._prefs.windowSwitcherEnabled = settings.get_boolean('window-switcher-enabled');
            popup._syncWindowSearchProvider();
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::window-switcher-group-by-monitor', () => {
            if (popup._prefs)
                popup._prefs.windowSwitcherGroupByMonitor = settings.get_boolean('window-switcher-group-by-monitor');
            if (popup._visible && popup._windowSwitcher?.isActive)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::calculator-enabled', () => {
            if (popup._prefs)
                popup._prefs.calculatorEnabled = settings.get_boolean('calculator-enabled');
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::home-view-enabled', () => {
            if (popup._prefs)
                popup._prefs.homeViewEnabled = homeViewEnabled(settings);
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::unified-results-enabled', () => {
            if (popup._prefs)
                popup._prefs.unifiedResultsEnabled = settings.get_boolean('unified-results-enabled');
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::projects-dir', () => {
            if (popup._prefs)
                popup._prefs.projectsDir = settings.get_string('projects-dir');
            invalidateProjectsCache();
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::projects-editor', () => {
            if (popup._prefs)
                popup._prefs.projectsEditor = settings.get_string('projects-editor');
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::ai-enabled', () => {
            if (popup._prefs)
                popup._prefs.aiEnabled = settings.get_boolean('ai-enabled');
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::ai-default-provider', () => {
            if (popup._prefs)
                popup._prefs.aiDefaultProvider = settings.get_string('ai-default-provider');
            if (popup._visible && popup._aiView?.isActive)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::ai-fast-mode', () => {
            if (popup._prefs)
                popup._prefs.aiFastMode = settings.get_boolean('ai-fast-mode');
        },
        popup,
    );
    settings.connectObject(
        'changed::ai-models', () => {
            if (!popup._prefs)
                return;
            try {
                const parsed = JSON.parse(settings.get_string('ai-models'));
                popup._prefs.aiModels = parsed && typeof parsed === 'object' ? parsed : {};
            } catch {
                popup._prefs.aiModels = {};
            }
        },
        popup,
    );
    settings.connectObject(
        'changed::search-history-enabled', () => {
            if (popup._prefs)
                popup._prefs.searchHistoryEnabled = settings.get_boolean('search-history-enabled');
        },
        popup,
    );
    settings.connectObject(
        'changed::popup-width', () => {
            if (popup._prefs)
                popup._prefs.popupWidth = settings.get_int('popup-width');
        },
        popup,
    );
}

// Disconnects the global signals. Plain-connect IDs are cleaned explicitly,
// ifaceSettings and settings use connectObject and are cleaned via disconnectObject.
export function disconnectGlobalSignals(popup) {
    if (popup._windowCreatedId) {
        global.display.disconnect(popup._windowCreatedId);
        popup._windowCreatedId = 0;
    }
    if (popup._appStateChangedId) {
        Shell.AppSystem.get_default().disconnect(popup._appStateChangedId);
        popup._appStateChangedId = 0;
    }
    popup._ifaceSettings.disconnectObject(popup);
    if (popup._settings)
        popup._settings.disconnectObject(popup);
}
