// Spotlight: lazy-loaded and disk-cached model catalog per AI CLI provider
// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {parseModelListOutput} from './providers.js';
import {applySessionEnv, resolveProviderBinary} from './runner.js';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function getCachePath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'spotlight', 'ai-models-cache.json']);
}

function loadCacheFromDisk() {
    const file = Gio.File.new_for_path(getCachePath());
    if (!file.query_exists(null))
        return {};
    try {
        const [ok, bytes] = file.load_contents(null);
        if (!ok || !bytes)
            return {};
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
        console.warn(`[Spotlight] Failed to load AI models cache: ${e.message}`);
        return {};
    }
}

function saveCacheToDisk(cacheObj) {
    const file = Gio.File.new_for_path(getCachePath());
    const parent = file.get_parent();
    try {
        if (parent && !parent.query_exists(null))
            parent.make_directory_with_parents(null);
        const bytes = new TextEncoder().encode(JSON.stringify(cacheObj));
        file.replace_contents_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            null,
            (obj, res) => {
                try {
                    obj.replace_contents_finish(res);
                } catch (e) {
                    console.warn(`[Spotlight] Failed to save AI models cache: ${e.message}`);
                }
            },
        );
    } catch (e) {
        console.warn(`[Spotlight] Failed to save AI models cache: ${e.message}`);
    }
}

function readCodexModelsFileAsync(cancellable) {
    const path = GLib.build_filenamev([GLib.get_home_dir(), '.codex', 'models_cache.json']);
    const file = Gio.File.new_for_path(path);
    return new Promise(resolve => {
        file.load_contents_async(cancellable, (obj, res) => {
            try {
                const [ok, bytes] = obj.load_contents_finish(res);
                if (!ok || !bytes) {
                    resolve([]);
                    return;
                }
                resolve(parseModelListOutput('codex', new TextDecoder('utf-8').decode(bytes)));
            } catch {
                resolve([]);
            }
        });
    });
}

function runModelsCommandAsync(providerId, binaryPath, cancellable) {
    return new Promise(resolve => {
        let proc = null;
        try {
            const launcher = Gio.SubprocessLauncher.new(
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            );
            applySessionEnv(launcher);
            launcher.setenv('BROWSER', '/bin/false', true);
            proc = launcher.spawnv([binaryPath, 'models']);
        } catch (e) {
            console.warn(`[Spotlight] Failed to run ${providerId} models: ${e.message}`);
            resolve([]);
            return;
        }
        proc.communicate_utf8_async(null, cancellable, (obj, res) => {
            try {
                const [, stdout] = obj.communicate_utf8_finish(res);
                resolve(parseModelListOutput(providerId, stdout ?? ''));
            } catch {
                resolve([]);
            }
        });
    });
}

export class AiModelCatalog {
    constructor() {
        this._cache = null;
        this._inflight = new Map();
        this._cancellables = new Map();
    }

    _ensureDiskLoaded() {
        if (this._cache === null)
            this._cache = loadCacheFromDisk();
    }

    getCachedModels(providerId) {
        this._ensureDiskLoaded();
        const entry = this._cache[providerId];
        if (!entry || !Array.isArray(entry.models))
            return null;
        if (typeof entry.fetchedAt !== 'number' || Date.now() - entry.fetchedAt >= CACHE_TTL_MS)
            return null;
        return entry.models;
    }

    getModelLabel(providerId, modelId) {
        if (!modelId)
            return '';
        this._ensureDiskLoaded();
        const entry = this._cache[providerId];
        if (entry && Array.isArray(entry.models)) {
            for (const m of entry.models) {
                if (m.id === modelId)
                    return m.label;
            }
        }
        return modelId;
    }

    async fetchModels(providerId, {force = false} = {}) {
        this._ensureDiskLoaded();
        if (!force) {
            const cached = this.getCachedModels(providerId);
            if (cached)
                return cached;
        }

        if (this._inflight.has(providerId))
            return this._inflight.get(providerId);

        const cancellable = new Gio.Cancellable();
        this._cancellables.set(providerId, cancellable);

        const promise = (async () => {
            let models = [];
            if (providerId === 'codex') {
                models = await readCodexModelsFileAsync(cancellable);
            } else {
                const binaryPath = resolveProviderBinary(providerId);
                if (binaryPath)
                    models = await runModelsCommandAsync(providerId, binaryPath, cancellable);
            }

            if (cancellable.is_cancelled())
                return [];

            if (models.length > 0) {
                this._cache[providerId] = {fetchedAt: Date.now(), models};
                saveCacheToDisk(this._cache);
            }
            return models;
        })().finally(() => {
            this._inflight.delete(providerId);
            if (this._cancellables.get(providerId) === cancellable)
                this._cancellables.delete(providerId);
        });

        this._inflight.set(providerId, promise);
        return promise;
    }

    destroy() {
        for (const cancellable of this._cancellables.values())
            cancellable.cancel();
        this._cancellables.clear();
        this._inflight.clear();
    }
}
