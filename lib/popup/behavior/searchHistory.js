// Spotlight: persistent search history (Up/Down recall)
// SPDX-License-Identifier: GPL-3.0-or-later

const MAX_HISTORY = 20;

export class SearchHistoryManager {
    constructor(settings) {
        this._settings = settings;
        this._cursor = -1;
        this._draft = '';
        this._applying = false;
    }

    get isBrowsing() {
        return this._cursor >= 0;
    }

    get isApplying() {
        return this._applying;
    }

    resetCursor() {
        this._cursor = -1;
        this._draft = '';
    }

    record(rawText) {
        if (!this._settings?.get_boolean('search-history-enabled'))
            return;
        const text = String(rawText ?? '').trim();
        if (text.length < 2 || text.startsWith('.'))
            return;

        const lower = text.toLowerCase();
        const current = this._settings.get_strv('search-history');
        const next = [text, ...current.filter(item => item.toLowerCase() !== lower)]
            .slice(0, MAX_HISTORY);
        this._settings.set_strv('search-history', next);
    }

    stepUp(entry) {
        if (!entry || !this._settings?.get_boolean('search-history-enabled'))
            return false;
        const history = this._settings.get_strv('search-history');
        if (history.length === 0)
            return false;

        if (this._cursor === -1) {
            this._draft = entry.get_text?.() ?? '';
            this._cursor = 0;
        } else {
            this._cursor = Math.min(this._cursor + 1, history.length - 1);
        }

        this._applyText(entry, history[this._cursor]);
        return true;
    }

    stepDown(entry) {
        if (!entry || this._cursor < 0)
            return false;
        const history = this._settings.get_strv('search-history');

        if (this._cursor > 0 && history.length > 0) {
            this._cursor--;
            this._applyText(entry, history[Math.min(this._cursor, history.length - 1)]);
        } else {
            const draft = this._draft;
            this._cursor = -1;
            this._draft = '';
            this._applyText(entry, draft);
        }
        return true;
    }

    _applyText(entry, text) {
        this._applying = true;
        try {
            entry.set_text(text);
            if (entry.clutter_text) {
                entry.clutter_text.set_cursor_position(-1);
                entry.clutter_text.set_selection(-1, -1);
            }
        } finally {
            this._applying = false;
        }
    }
}
