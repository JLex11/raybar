// Spotlight: shared MRU open windows catalog and helpers
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

export function normalizeText(str) {
    return String(str ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

export function getOpenWindows() {
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
    return windows.filter(win => win && !win.is_skip_taskbar());
}

export function getWindowInfo(win) {
    const tracker = Shell.WindowTracker.get_default();
    const app = tracker.get_window_app(win);
    const appName = app ? app.get_name() : (win.get_wm_class() || 'Window');
    const title = win.get_title() || appName;
    const monitorIndex = win.get_monitor();
    const workspace = win.get_workspace();
    const workspaceIndex = workspace ? workspace.index() : 0;
    const totalWorkspaces = global.workspace_manager
        ? global.workspace_manager.get_n_workspaces()
        : 1;
    const wmClass = win.get_wm_class() || '';
    const wmInstance = win.get_wm_class_instance?.() || '';

    return {
        win,
        id: String(win.get_id()),
        title,
        app,
        appName,
        monitorIndex,
        isPrimaryMonitor: monitorIndex === Main.layoutManager.primaryIndex,
        workspaceIndex,
        totalWorkspaces,
        minimized: Boolean(win.minimized),
        searchText: normalizeText(`${title} ${appName} ${wmClass} ${wmInstance}`),
    };
}

export function filterWindows(query) {
    const terms = normalizeText(query).trim().split(/\s+/).filter(Boolean);
    const infos = getOpenWindows().map(getWindowInfo);
    if (terms.length === 0)
        return infos;
    return infos.filter(info => terms.every(term => info.searchText.includes(term)));
}

export function findWindowById(id) {
    const target = String(id);
    return getOpenWindows().find(win => String(win.get_id()) === target) ?? null;
}

export function createWindowIcon(info, size) {
    if (info.app)
        return info.app.create_icon_texture(size);
    return new St.Icon({
        icon_name: 'focus-windows-symbolic',
        icon_size: size,
    });
}

export function formatWindowSubtitle(info, {includeMonitor = false} = {}) {
    const parts = [info.appName];
    if (includeMonitor && Main.layoutManager.monitors.length > 1)
        parts.push(`Monitor ${info.monitorIndex + 1}`);
    if (info.totalWorkspaces > 1)
        parts.push(`WS ${info.workspaceIndex + 1}`);
    if (info.minimized)
        parts.push('Minimized');
    return parts.join(' · ');
}
