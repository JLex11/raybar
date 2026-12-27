// Spotlight: pure-JS frecency store persisted in GSettings
// SPDX-License-Identifier: GPL-3.0-or-later

const MAX_ENTRIES = 100;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function decayFactor(ageMs) {
    if (ageMs < 4 * HOUR_MS)
        return 1.0;
    if (ageMs < DAY_MS)
        return 0.7;
    if (ageMs < 7 * DAY_MS)
        return 0.5;
    if (ageMs < 30 * DAY_MS)
        return 0.25;
    return 0.1;
}

export class FrecencyStore {
    constructor(settings) {
        this._settings = settings;
        this._data = this._load();
    }

    _load() {
        try {
            const raw = this._settings?.get_string('frecency-scores') ?? '{}';
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }

    _save() {
        try {
            this._settings?.set_string('frecency-scores', JSON.stringify(this._data));
        } catch {
            // Ignore persistence failures so launching items never breaks.
        }
    }

    getScore(key, now = Date.now()) {
        if (!key)
            return 0;
        const entry = this._data[key];
        if (!entry || typeof entry.count !== 'number' || typeof entry.lastUsed !== 'number')
            return 0;
        return entry.count * decayFactor(Math.max(0, now - entry.lastUsed));
    }

    record(key, now = Date.now()) {
        if (!key)
            return;
        const prev = this._data[key];
        const count = prev && typeof prev.count === 'number' ? prev.count + 1 : 1;
        this._data[key] = {count, lastUsed: now};

        const keys = Object.keys(this._data);
        if (keys.length > MAX_ENTRIES) {
            keys.sort((a, b) => this.getScore(b, now) - this.getScore(a, now));
            const pruned = {};
            for (const k of keys.slice(0, MAX_ENTRIES))
                pruned[k] = this._data[k];
            this._data = pruned;
        }
        this._save();
    }
}
