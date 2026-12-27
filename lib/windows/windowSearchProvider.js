// Spotlight: in-process SearchProvider for open windows (Overview + Spotlight)
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import {
    createWindowIcon,
    filterWindows,
    findWindowById,
    formatWindowSubtitle,
    getOpenWindows,
    getWindowInfo,
} from './windowCatalog.js';

export class WindowSearchProvider {
    constructor() {
        this.id = 'spotlight-open-windows';
        this.canLaunchSearch = false;
        // GNOME Shell passes provider.appInfo to ParentalControlsManager.shouldShowApp(),
        // which requires a real GObject (Gio.AppInfo / GioUnix.DesktopAppInfo).
        const keyFile = new GLib.KeyFile();
        keyFile.set_string('Desktop Entry', 'Type', 'Application');
        keyFile.set_string('Desktop Entry', 'Name', 'Windows');
        keyFile.set_string('Desktop Entry', 'Exec', 'true');
        keyFile.set_string('Desktop Entry', 'Icon', 'focus-windows-symbolic');
        this.appInfo = GioUnix.DesktopAppInfo.new_from_keyfile(keyFile);
    }

    async getInitialResultSet(terms, _cancellable) {
        const query = terms.join(' ').trim();
        // Dedicated `.` prefix switcher handles dot queries directly without noise.
        if (!query || query.startsWith('.'))
            return [];
        return filterWindows(query).map(info => info.id);
    }

    async getSubsearchResultSet(_previousResults, terms, cancellable) {
        return this.getInitialResultSet(terms, cancellable);
    }

    async getResultMetas(ids, _cancellable) {
        const byId = new Map(getOpenWindows().map(win => [String(win.get_id()), win]));
        const metas = [];
        for (const id of ids) {
            const win = byId.get(String(id));
            if (!win)
                continue;
            const info = getWindowInfo(win);
            metas.push({
                id: info.id,
                name: info.title,
                description: formatWindowSubtitle(info, {includeMonitor: true}),
                createIcon: size => createWindowIcon(info, size),
            });
        }
        return metas;
    }

    filterResults(results, maxResults) {
        return results.slice(0, maxResults);
    }

    activateResult(id, _terms) {
        const win = findWindowById(id);
        if (win)
            Main.activateWindow(win);
    }
}
