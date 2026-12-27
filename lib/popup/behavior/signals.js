// Spotlight: global signal connections
// SPDX-License-Identifier: GPL-3.0-or-later
import Shell from 'gi://Shell';
import {applyAppearance} from './theme.js';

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
            if (popup._visible &&
                settings.get_string('theme-preference') === 'default')
                applyAppearance(popup, settings, ifaceSettings);
        },
        popup,
    );
    for (const key of APPEARANCE_KEYS) {
        settings.connectObject(
            `changed::${key}`, () => {
                if (popup._visible)
                    applyAppearance(popup, settings, ifaceSettings);
            },
            popup,
        );
    }
    settings.connectObject(
        'changed::quick-keys-enabled', () => {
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
            popup._syncWindowSearchProvider();
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::window-switcher-group-by-monitor', () => {
            if (popup._visible && popup._windowSwitcher?.isActive)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::calculator-enabled', () => {
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    settings.connectObject(
        'changed::home-view-enabled', () => {
            if (popup._visible)
                popup._refreshWindowSwitcher();
        },
        popup,
    );
    for (const key of ['unified-results-enabled', 'projects-dir', 'projects-editor']) {
        settings.connectObject(
            `changed::${key}`, () => {
                if (popup._visible)
                    popup._refreshWindowSwitcher();
            },
            popup,
        );
    }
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
