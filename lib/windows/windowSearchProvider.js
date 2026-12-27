// Spotlight: in-process SearchProvider for open windows (Overview + Spotlight)
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Gio from 'gi://Gio';
import {
    createWindowIcon,
    filterWindows,
    findWindowById,
    formatWindowSubtitle,
    getWindowInfo,
} from './windowCatalog.js';

export class WindowSearchProvider {
    constructor() {
        this.id = 'spotlight-open-windows';
        this.canLaunchSearch = false;
        this.appInfo = {
            get_name: () => 'Windows',
            get_id: () => 'spotlight-open-windows',
            get_icon: () => new Gio.ThemedIcon({name: 'focus-windows-symbolic'}),
            should_show: () => true,
        };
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
        const metas = [];
        for (const id of ids) {
            const win = findWindowById(id);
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
