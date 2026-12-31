// Spotlight: popup close defense layers and productivity shortcuts
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {activateQuickKey} from './quickKeys.js';

const WEB_PREFIXES = {
    g: q => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    yt: q => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    gh: q => `https://github.com/search?q=${encodeURIComponent(q)}`,
    ddg: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    w: q => `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
};

export function getResultCopyText(focus) {
    const meta = focus.metaInfo;
    if (meta) {
        if (meta.name && meta.description)
            return `${meta.name} — ${meta.description}`;
        if (meta.name)
            return meta.name;
        if (meta.description)
            return meta.description;
    }
    if (focus.get_label_actor) {
        const label = focus.get_label_actor();
        if (label && label.get_text)
            return label.get_text();
    }
    return null;
}

// Installs the multi-layer close defense and keyboard shortcuts on a popup.
export function installCloseDefense(popup, search, entry) {
    // Layer 1: mouse clicks on any result. Uses idle so activation runs first.
    search.connectObject(
        'button-press-event', () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (popup._visible) {
                    popup.recordSearchHistory?.();
                    popup.close();
                }
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        },
        popup,
    );

    // Layer 2: Esc, Enter, Space, web search prefixes, Quick Keys, and productivity shortcuts.
    global.stage.connectObject(
        'captured-event', (actor, event) => {
            const eventType = event.type();
            if (eventType !== Clutter.EventType.KEY_PRESS &&
                eventType !== Clutter.EventType.KEY_RELEASE)
                return Clutter.EVENT_PROPAGATE;

            const key = event.get_key_symbol();
            const state = event.get_state();
            const hasCtrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
            const hasAlt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
            const hasShift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

            const focus = global.stage.get_key_focus();
            const inEntry = focus && (focus === entry || entry.contains(focus));

            // Result buttons activate on key release; closing on press cancels activation.
            if (eventType === Clutter.EventType.KEY_RELEASE) {
                if (focus && popup._quickModes.contains(focus))
                    return Clutter.EVENT_PROPAGATE;
                if (key === Clutter.KEY_Return ||
                    key === Clutter.KEY_KP_Enter ||
                    key === Clutter.KEY_space) {
                    if (focus &&
                        !inEntry &&
                        popup.contains(focus) &&
                        (!focus.has_style_class_name ||
                         !focus.has_style_class_name('popup-menu'))) {
                        popup.recordSearchHistory?.();
                        popup.close();
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            }

            // Action Panel (Ctrl+K) takes keyboard priority while open.
            if (popup._actionPanel?.isOpen) {
                if (key === Clutter.KEY_Escape ||
                    (hasCtrl && (key === Clutter.KEY_k || key === Clutter.KEY_K))) {
                    popup._actionPanel.close();
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Down ||
                    (key === Clutter.KEY_Tab && !hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                                 key === Clutter.KEY_j || key === Clutter.KEY_J))) {
                    popup._actionPanel.moveSelection(1);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Up ||
                    key === Clutter.KEY_ISO_Left_Tab ||
                    (key === Clutter.KEY_Tab && hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P))) {
                    popup._actionPanel.moveSelection(-1);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                    popup._actionPanel.activateSelected();
                    return Clutter.EVENT_STOP;
                }
                if (Clutter.keysym_to_unicode(key) >= 0x20)
                    popup._actionPanel.close();
            }

            if (key === Clutter.KEY_Escape) {
                popup.close();
                return Clutter.EVENT_STOP;
            }

            if (popup._compact && !hasAlt && !hasCtrl &&
                (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab)) {
                const targets = [entry, ...popup._quickModes.get_children()];
                const index = inEntry ? 0 : targets.indexOf(focus);
                const step = hasShift || key === Clutter.KEY_ISO_Left_Tab ? -1 : 1;
                targets[(index + step + targets.length) % targets.length].grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if (focus && popup._quickModes.contains(focus) &&
                (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space))
                return Clutter.EVENT_PROPAGATE;

            // Ctrl+K toggles the contextual Raycast-style Action Panel.
            if (hasCtrl && (key === Clutter.KEY_k || key === Clutter.KEY_K)) {
                popup.toggleActionPanel?.();
                return Clutter.EVENT_STOP;
            }

            // Inline AI assistant (`?` prefix) keyboard handling.
            if (popup._aiView?.isActive) {
                if (key === Clutter.KEY_BackSpace &&
                    inEntry &&
                    popup._aiComposerActive &&
                    popup._aiView.isInHistoryMode &&
                    !hasCtrl && !hasAlt &&
                    (entry.get_text?.() ?? '') === '') {
                    popup._exitAiMode?.();
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                    popup._submitAiPrompt?.();
                    return Clutter.EVENT_STOP;
                }
                if (hasCtrl && (key === Clutter.KEY_l || key === Clutter.KEY_L)) {
                    popup._aiView.startNewChat();
                    return Clutter.EVENT_STOP;
                }
                if (hasCtrl && hasShift && (key === Clutter.KEY_c || key === Clutter.KEY_C)) {
                    const lastText = popup._aiView.getLastAssistantText();
                    if (lastText) {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, lastText);
                        popup.close();
                        return Clutter.EVENT_STOP;
                    }
                }
                if (key === Clutter.KEY_Down ||
                    (key === Clutter.KEY_Tab && !hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                                 key === Clutter.KEY_j || key === Clutter.KEY_J))) {
                    if (popup._aiView.isInHistoryMode)
                        popup._aiView.moveSelection(1);
                    else
                        popup._aiView.scrollBy(60);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Up ||
                    key === Clutter.KEY_ISO_Left_Tab ||
                    (key === Clutter.KEY_Tab && hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P))) {
                    if (popup._aiView.isInHistoryMode)
                        popup._aiView.moveSelection(-1);
                    else
                        popup._aiView.scrollBy(-60);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Page_Down && !popup._aiView.isInHistoryMode) {
                    popup._aiView.scrollBy(240);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Page_Up && !popup._aiView.isInHistoryMode) {
                    popup._aiView.scrollBy(-240);
                    return Clutter.EVENT_STOP;
                }
                if (hasAlt && !hasCtrl && popup._aiView.isInHistoryMode &&
                    (popup._prefs?.quickKeysEnabled ?? popup._settings?.get_boolean('quick-keys-enabled'))) {
                    let quickIndex = -1;
                    if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9)
                        quickIndex = key - Clutter.KEY_1;
                    else if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)
                        quickIndex = key - Clutter.KEY_KP_1;
                    if (quickIndex >= 0 && popup._aiView.activateIndex(quickIndex))
                        return Clutter.EVENT_STOP;
                }
            }

            // Dedicated `.` prefix Window Switcher keyboard handling.
            if (popup._windowSwitcher?.isActive) {
                if (key === Clutter.KEY_Down ||
                    (key === Clutter.KEY_Tab && !hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                                 key === Clutter.KEY_j || key === Clutter.KEY_J))) {
                    popup._windowSwitcher.moveSelection(1);
                    popup._updateActionBar?.();
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Up ||
                    key === Clutter.KEY_ISO_Left_Tab ||
                    (key === Clutter.KEY_Tab && hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P))) {
                    popup._windowSwitcher.moveSelection(-1);
                    popup._updateActionBar?.();
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                    popup._windowSwitcher.activateSelected();
                    return Clutter.EVENT_STOP;
                }
                if (hasCtrl && (key === Clutter.KEY_w || key === Clutter.KEY_W)) {
                    popup._windowSwitcher.closeSelected();
                    return Clutter.EVENT_STOP;
                }
                if (hasAlt && !hasCtrl &&
                    (popup._prefs?.quickKeysEnabled ?? popup._settings?.get_boolean('quick-keys-enabled'))) {
                    let quickIndex = -1;
                    if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9)
                        quickIndex = key - Clutter.KEY_1;
                    else if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)
                        quickIndex = key - Clutter.KEY_KP_1;
                    if (quickIndex >= 0 && popup._windowSwitcher.activateIndex(quickIndex))
                        return Clutter.EVENT_STOP;
                }
            }

            // Unified Raycast results list (Search, Commands `>`, Projects `p `).
            if (popup._unifiedResults?.isActive) {
                if (key === Clutter.KEY_Down ||
                    (key === Clutter.KEY_Tab && !hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                                 key === Clutter.KEY_j || key === Clutter.KEY_J))) {
                    popup._unifiedResults.moveSelection(1);
                    popup._updateActionBar?.();
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Up ||
                    key === Clutter.KEY_ISO_Left_Tab ||
                    (key === Clutter.KEY_Tab && hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P))) {
                    popup._unifiedResults.moveSelection(-1);
                    popup._updateActionBar?.();
                    return Clutter.EVENT_STOP;
                }
                if ((hasCtrl || hasAlt) && (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter)) {
                    const item = popup._unifiedResults.selectedItem;
                    if (item?.kind === 'project') {
                        popup.openSelectedProjectInTerminal?.();
                        return Clutter.EVENT_STOP;
                    }
                    if (item?.kind === 'provider' && typeof item.id === 'string' && item.id.startsWith('file://')) {
                        const parent = Gio.File.new_for_uri(item.id).get_parent();
                        if (parent) {
                            Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
                            popup.recordSearchHistory?.();
                            popup.close();
                            return Clutter.EVENT_STOP;
                        }
                    }
                }
                if (hasCtrl && hasShift && (key === Clutter.KEY_c || key === Clutter.KEY_C)) {
                    const item = popup._unifiedResults.selectedItem;
                    if (item?.kind === 'project' && item.path) {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.path);
                        popup.close();
                        return Clutter.EVENT_STOP;
                    }
                    if (item?.kind === 'provider' && typeof item.id === 'string' && item.id.startsWith('file://')) {
                        const path = Gio.File.new_for_uri(item.id).get_path() || item.id;
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, path);
                        popup.recordSearchHistory?.();
                        popup.close();
                        return Clutter.EVENT_STOP;
                    }
                }
                if (hasAlt && !hasCtrl &&
                    (popup._prefs?.quickKeysEnabled ?? popup._settings?.get_boolean('quick-keys-enabled'))) {
                    let quickIndex = -1;
                    if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9)
                        quickIndex = key - Clutter.KEY_1;
                    else if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)
                        quickIndex = key - Clutter.KEY_KP_1;
                    if (quickIndex >= 0 && popup._unifiedResults.activateIndex(quickIndex))
                        return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                    const raw = entry.get_text ? entry.get_text().trim() : '';
                    const isWeb = popup._unifiedResults.mode === 'search' &&
                        /^(g|yt|gh|ddg|w)\s+.+$/i.test(raw);
                    if (isWeb) {
                        const match = raw.match(/^(g|yt|gh|ddg|w)\s+(.+)$/i);
                        const builder = WEB_PREFIXES[match[1].toLowerCase()];
                        if (builder) {
                            Gio.AppInfo.launch_default_for_uri(builder(match[2].trim()), null);
                            popup.recordSearchHistory?.();
                            popup.close();
                            return Clutter.EVENT_STOP;
                        }
                    }
                    if (popup._calculatorCard?.isActive &&
                        popup._calculatorCard.result &&
                        popup._unifiedResults.mode === 'search' &&
                        popup._unifiedResults.selectedIndex <= 0) {
                        popup._copyCalcResult(popup._calculatorCard.result);
                        return Clutter.EVENT_STOP;
                    }
                    if (popup._unifiedResults.activateSelected())
                        return Clutter.EVENT_STOP;
                }
            }

            // Empty-state Home View navigation (Up from unselected falls through to history).
            if (popup._compact && key === Clutter.KEY_Down && inEntry) {
                popup._syncQuickModes('', true);
                popup._syncHomeView('', true);
            }
            if (popup._homeView?.isActive) {
                if (key === Clutter.KEY_Down ||
                    (key === Clutter.KEY_Tab && !hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                                 key === Clutter.KEY_j || key === Clutter.KEY_J))) {
                    popup._homeView.moveSelection(1);
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_Up ||
                    key === Clutter.KEY_ISO_Left_Tab ||
                    (key === Clutter.KEY_Tab && hasShift) ||
                    (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P))) {
                    if (popup._homeView.selectedIndex >= 0) {
                        popup._homeView.moveSelection(-1);
                        return Clutter.EVENT_STOP;
                    }
                }
                if ((key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) &&
                    popup._homeView.selectedIndex >= 0) {
                    popup._homeView.activateSelected();
                    return Clutter.EVENT_STOP;
                }
                if (hasAlt && !hasCtrl &&
                    (popup._prefs?.quickKeysEnabled ?? popup._settings?.get_boolean('quick-keys-enabled'))) {
                    let quickIndex = -1;
                    if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9)
                        quickIndex = key - Clutter.KEY_1;
                    else if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)
                        quickIndex = key - Clutter.KEY_KP_1;
                    if (quickIndex >= 0 && popup._homeView.activateIndex(quickIndex))
                        return Clutter.EVENT_STOP;
                }
            }

            // Search history recall with Up/Down when input is empty or already browsing.
            if (!popup._windowSwitcher?.isActive && inEntry && !hasCtrl && !hasAlt) {
                if (key === Clutter.KEY_Up) {
                    const current = entry.get_text?.() ?? '';
                    if ((current === '' || popup._searchHistory?.isBrowsing) &&
                        popup._searchHistory?.stepUp(entry))
                        return Clutter.EVENT_STOP;
                } else if (key === Clutter.KEY_Down && popup._searchHistory?.isBrowsing) {
                    if (popup._searchHistory.stepDown(entry))
                        return Clutter.EVENT_STOP;
                }
            }

            // Quick Keys: Alt+1..9 launches the corresponding visible result.
            if (hasAlt && !hasCtrl &&
                (popup._prefs?.quickKeysEnabled ?? popup._settings?.get_boolean('quick-keys-enabled'))) {
                let quickIndex = -1;
                if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9)
                    quickIndex = key - Clutter.KEY_1;
                else if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9)
                    quickIndex = key - Clutter.KEY_KP_1;
                if (quickIndex >= 0 && activateQuickKey(popup, search, quickIndex))
                    return Clutter.EVENT_STOP;
            }

            // Ctrl+N / Ctrl+J (next) and Ctrl+P / Ctrl+K (previous) result navigation.
            if (hasCtrl && (key === Clutter.KEY_n || key === Clutter.KEY_N ||
                key === Clutter.KEY_j || key === Clutter.KEY_J)) {
                popup.navigate_focus(focus, St.DirectionType.TAB_FORWARD, false);
                return Clutter.EVENT_STOP;
            }
            if (hasCtrl && (key === Clutter.KEY_p || key === Clutter.KEY_P)) {
                popup.navigate_focus(focus, St.DirectionType.TAB_BACKWARD, false);
                return Clutter.EVENT_STOP;
            }

            // Inline calculator result always wins Enter; explicit '=' mode also
            // swallows Enter when empty or invalid so hidden search results never fire.
            if (!popup._windowSwitcher?.isActive &&
                popup._calculatorCard?.isActive &&
                inEntry && !hasCtrl && !hasAlt &&
                (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter)) {
                if (popup._calculatorCard.result) {
                    popup._copyCalcResult(popup._calculatorCard.result);
                    return Clutter.EVENT_STOP;
                }
                if (popup._calculatorCard.isExplicit)
                    return Clutter.EVENT_STOP;
            }

            // Web search prefix shortcuts when pressing Enter in the search entry.
            if ((key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) &&
                inEntry && !hasCtrl && !hasAlt) {
                const raw = entry.get_text ? entry.get_text().trim() : '';
                const match = raw.match(/^(g|yt|gh|ddg|w)\s+(.+)$/i);
                if (match) {
                    const builder = WEB_PREFIXES[match[1].toLowerCase()];
                    if (builder) {
                        Gio.AppInfo.launch_default_for_uri(builder(match[2].trim()), null);
                        popup.recordSearchHistory?.();
                        popup.close();
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            // Ctrl+Enter or Alt+Enter on a focused file result opens its parent folder.
            if ((hasCtrl || hasAlt) &&
                (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) &&
                focus && !inEntry && popup.contains(focus)) {
                const id = focus.metaInfo?.id;
                if (typeof id === 'string' && id.startsWith('file://')) {
                    const parent = Gio.File.new_for_uri(id).get_parent();
                    if (parent) {
                        Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
                        popup.recordSearchHistory?.();
                        popup.close();
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            // Ctrl+Shift+C on a focused file result copies its absolute path.
            if (hasCtrl && hasShift && (key === Clutter.KEY_c || key === Clutter.KEY_C) &&
                focus && !inEntry && popup.contains(focus)) {
                const id = focus.metaInfo?.id;
                if (typeof id === 'string' && id.startsWith('file://')) {
                    const path = Gio.File.new_for_uri(id).get_path() || id;
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, path);
                    popup.recordSearchHistory?.();
                    popup.close();
                    return Clutter.EVENT_STOP;
                }
            }

            // Ctrl+C on a focused result copies its text/value to clipboard.
            if (hasCtrl && (key === Clutter.KEY_c || key === Clutter.KEY_C) &&
                focus && !inEntry && popup.contains(focus)) {
                const text = getResultCopyText(focus);
                if (text) {
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
                    popup.recordSearchHistory?.();
                    popup.close();
                    return Clutter.EVENT_STOP;
                }
            }

            return Clutter.EVENT_PROPAGATE;
        },
        popup,
    );

    // Close on key-focus loss unless focus moved to a popup-menu.
    global.stage.connectObject(
        'notify::key-focus', () => {
            if (!popup._visible)
                return;
            const focus = global.stage.get_key_focus();

            if (!focus) {
                entry.grab_key_focus();
                return;
            }

            if (entry && (entry === focus || entry.contains(focus))) {
                popup._updateActionBar?.();
                return;
            }

            if (popup.contains(focus)) {
                popup._updateActionBar?.();
                return;
            }

            if (focus.has_style_class_name &&
                focus.has_style_class_name('popup-menu'))
                return;

            if (popup._inOpenGrace && popup._inOpenGrace()) {
                entry.grab_key_focus();
                return;
            }

            popup.close();
        },
        popup,
    );

    // Layer 3: external app focus at the window manager level.
    popup._focusWindowId = global.display.connect(
        'notify::focus-window', () => {
            if (!popup._visible)
                return;
            if (global.display.focus_window === null)
                return;
            // Some apps (e.g. Chrome) grab focus back right after opening; reclaim it during grace.
            if (popup._inOpenGrace && popup._inOpenGrace()) {
                global.display.unset_input_focus(global.get_current_time());
                entry.grab_key_focus();
                return;
            }
            popup.close();
        },
    );
}

// Disconnects all defense handlers.
export function uninstallCloseDefense(popup, search) {
    global.stage.disconnectObject(popup);
    if (popup._focusWindowId) {
        global.display.disconnect(popup._focusWindowId);
        popup._focusWindowId = 0;
    }
    if (search)
        search.disconnectObject(popup);
}
