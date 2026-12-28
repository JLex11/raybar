// Spotlight: AI chat session lifecycle and disk persistence
// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ChatHistoryStore} from './chatStore.js';
import {getProviderById} from './providers.js';
import {resolveProviderBinary, spawnAgyPersistentSession, spawnProviderStream} from './runner.js';

const AGY_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const AGY_PREWARM_IDLE_MS = 3 * 60 * 1000;
const MAX_WARM_AGY = 1;

function formatTailError(msg) {
    return msg.length > 400 ? `…${msg.slice(-400)}` : msg;
}

function getHistoryPath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'spotlight', 'ai-history.json']);
}

function loadHistoryFromDisk() {
    const path = getHistoryPath();
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null))
        return [];
    try {
        const [ok, bytes] = file.load_contents(null);
        if (!ok || !bytes)
            return [];
        const decoder = new TextDecoder('utf-8');
        const parsed = JSON.parse(decoder.decode(bytes));
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        console.warn(`[Spotlight] Failed to load AI history: ${e.message}`);
        return [];
    }
}

function saveHistoryToDisk(chats) {
    const path = getHistoryPath();
    const file = Gio.File.new_for_path(path);
    const parent = file.get_parent();
    try {
        if (parent && !parent.query_exists(null))
            parent.make_directory_with_parents(null);
        const bytes = new TextEncoder().encode(JSON.stringify(chats));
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
                    console.warn(`[Spotlight] Failed to save AI history: ${e.message}`);
                }
            },
        );
    } catch (e) {
        console.warn(`[Spotlight] Failed to save AI history: ${e.message}`);
    }
}

export class AiSessionManager {
    constructor() {
        this._store = new ChatHistoryStore({
            loadFn: loadHistoryFromDisk,
            saveFn: saveHistoryToDisk,
        });
        this._activeStreams = new Map();
        this._persistentAgy = new Map();
        this._prewarmedAgy = null;
    }

    invalidatePrewarm() {
        this._closePrewarmedAgy();
    }

    _closePrewarmedAgy() {
        const slot = this._prewarmedAgy;
        if (!slot)
            return;
        this._clearIdleTimer(slot);
        this._prewarmedAgy = null;
        slot.handle?.cancel();
    }

    _schedulePrewarmIdleClose(slot) {
        this._clearIdleTimer(slot);
        slot.idleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AGY_PREWARM_IDLE_MS, () => {
            slot.idleTimerId = 0;
            if (this._prewarmedAgy === slot)
                this._closePrewarmedAgy();
            return GLib.SOURCE_REMOVE;
        });
    }

    prewarmAgy({model = null, fastMode = true} = {}) {
        const normalizedModel = model ? String(model).trim() : null;
        const fast = Boolean(fastMode);
        if (this._prewarmedAgy &&
            this._prewarmedAgy.model === normalizedModel &&
            this._prewarmedAgy.fastMode === fast) {
            this._schedulePrewarmIdleClose(this._prewarmedAgy);
            return;
        }
        this._closePrewarmedAgy();

        const binaryPath = resolveProviderBinary('agy');
        if (!binaryPath)
            return;

        const slot = {
            handle: null,
            model: normalizedModel,
            fastMode: fast,
            idleTimerId: 0,
            boundChatId: null,
            turnError: null,
            closed: false,
            bufferedSessionId: null,
            pendingAuth: null,
        };

        const handle = spawnAgyPersistentSession({
            binaryPath,
            sessionId: null,
            model: normalizedModel,
            fastMode: fast,
            onEvent: event => {
                if (!slot.boundChatId) {
                    if (event.sessionId)
                        slot.bufferedSessionId = event.sessionId;
                    if (event.authRequired) {
                        slot.pendingAuth = {
                            required: true,
                            url: event.authUrl || slot.pendingAuth?.url || null,
                            submitted: false,
                        };
                    }
                    if (event.authResolved)
                        slot.pendingAuth = null;
                    return;
                }
                this._handleProviderEvent(slot.boundChatId, event, err => {
                    slot.turnError = err;
                });
            },
            onTurnComplete: ({error}) => {
                const cid = slot.boundChatId;
                if (!cid)
                    return;
                if (this._activeStreams.get(cid) === handle)
                    this._activeStreams.delete(cid);
                const finalError = slot.turnError || error || null;
                slot.turnError = null;
                this._store.finishTurn(cid, {error: finalError});
                this._scheduleAgyIdleClose(cid);
            },
            onClose: ({ok, exitError, stderr}) => {
                slot.closed = true;
                this._clearIdleTimer(slot);
                if (this._prewarmedAgy === slot)
                    this._prewarmedAgy = null;
                const cid = slot.boundChatId;
                if (!cid)
                    return;
                if (this._persistentAgy.get(cid) === slot)
                    this._persistentAgy.delete(cid);
                if (this._activeStreams.get(cid) === handle)
                    this._activeStreams.delete(cid);
                const current = this._store.get(cid);
                if (!current || current.status !== 'streaming')
                    return;
                let finalError = slot.turnError;
                if (!finalError && !ok && current.auth?.required) {
                    finalError = 'Sign-in timed out or was cancelled. Retry your prompt or press Ctrl+K → Continue in Terminal.';
                } else if (!finalError && !ok) {
                    const msg = stderr || exitError || 'Antigravity exited with an error.';
                    finalError = formatTailError(msg);
                }
                this._store.finishTurn(cid, {error: finalError});
            },
        });
        slot.handle = handle;
        if (!slot.closed) {
            this._prewarmedAgy = slot;
            this._schedulePrewarmIdleClose(slot);
        }
    }

    get store() {
        return this._store;
    }

    isStreaming(chatId) {
        return this._activeStreams.has(chatId);
    }

    _clearIdleTimer(entry) {
        if (entry?.idleTimerId) {
            GLib.source_remove(entry.idleTimerId);
            entry.idleTimerId = 0;
        }
    }

    _closePersistentAgy(chatId) {
        const entry = this._persistentAgy.get(chatId);
        if (!entry)
            return;
        this._clearIdleTimer(entry);
        this._persistentAgy.delete(chatId);
        entry.handle.cancel();
    }

    _evictIdleAgyIfNeeded() {
        if (this._persistentAgy.size < MAX_WARM_AGY)
            return;
        for (const [id] of this._persistentAgy) {
            if (!this._activeStreams.has(id)) {
                this._closePersistentAgy(id);
                if (this._persistentAgy.size < MAX_WARM_AGY)
                    break;
            }
        }
    }

    _scheduleAgyIdleClose(chatId) {
        const entry = this._persistentAgy.get(chatId);
        if (!entry)
            return;
        this._clearIdleTimer(entry);
        entry.idleTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AGY_IDLE_TIMEOUT_MS, () => {
            entry.idleTimerId = 0;
            if (!this._activeStreams.has(chatId))
                this._closePersistentAgy(chatId);
            return GLib.SOURCE_REMOVE;
        });
    }

    _handleProviderEvent(chatId, event, setTurnError) {
        if (event.authRequired) {
            const prevUrl = this._store.get(chatId)?.auth?.url ?? null;
            this._store.setAuthState(chatId, {
                required: true,
                url: event.authUrl || prevUrl,
                submitted: false,
            });
        }
        if (event.authResolved)
            this._store.setAuthState(chatId, null);
        if (event.sessionId)
            this._store.setSessionId(chatId, event.sessionId);
        if (event.status)
            this._store.setStatusText(chatId, event.status);
        if (event.delta)
            this._store.appendAssistantDelta(chatId, event.delta);
        if (typeof event.fullText === 'string' && event.fullText.length > 0)
            this._store.setAssistantText(chatId, event.fullText.trimEnd());
        if (event.error)
            setTurnError(event.error);
    }

    sendPrompt({chatId = null, providerId, prompt, model = null, fastMode = true}) {
        const cleanPrompt = String(prompt ?? '').trim();
        if (!cleanPrompt)
            return chatId;

        const existing = chatId ? this._store.get(chatId) : null;
        const effectiveProviderId = existing ? existing.providerId : getProviderById(providerId).id;
        const provider = getProviderById(effectiveProviderId);

        const chat = existing
            ? this._store.appendUserTurn(existing.id, cleanPrompt)
            : this._store.createChat(effectiveProviderId, cleanPrompt);

        const binaryPath = resolveProviderBinary(effectiveProviderId);
        if (!binaryPath) {
            this._store.finishTurn(chat.id, {
                error: `${provider.label} CLI (${provider.binary}) not found in PATH.`,
            });
            return chat.id;
        }

        const prevStream = this._activeStreams.get(chat.id);
        if (prevStream) {
            prevStream.cancel();
            this._activeStreams.delete(chat.id);
            this._closePersistentAgy(chat.id);
        }

        const normalizedModel = model ? String(model).trim() : null;
        let turnError = null;
        const setTurnError = err => { turnError = err; };

        if (effectiveProviderId === 'agy') {
            let entry = this._persistentAgy.get(chat.id);
            if (entry && (entry.model !== normalizedModel || entry.fastMode !== Boolean(fastMode))) {
                this._closePersistentAgy(chat.id);
                entry = null;
            }

            if (entry) {
                this._clearIdleTimer(entry);
                this._activeStreams.set(chat.id, entry.handle);
                entry.turnError = null;
                if (!entry.handle.sendTurn(cleanPrompt)) {
                    this._activeStreams.delete(chat.id);
                    this._closePersistentAgy(chat.id);
                    this._store.finishTurn(chat.id, {error: 'Failed to send message to Antigravity.'});
                }
                return chat.id;
            }

            if (!existing &&
                this._prewarmedAgy &&
                this._prewarmedAgy.model === normalizedModel &&
                this._prewarmedAgy.fastMode === Boolean(fastMode)) {
                const slot = this._prewarmedAgy;
                this._prewarmedAgy = null;
                this._clearIdleTimer(slot);
                slot.boundChatId = chat.id;
                slot.turnError = null;
                if (slot.bufferedSessionId)
                    this._store.setSessionId(chat.id, slot.bufferedSessionId);
                if (slot.pendingAuth)
                    this._store.setAuthState(chat.id, slot.pendingAuth);
                this._evictIdleAgyIfNeeded();
                this._persistentAgy.set(chat.id, slot);
                this._activeStreams.set(chat.id, slot.handle);
                if (!slot.handle.sendTurn(cleanPrompt)) {
                    this._activeStreams.delete(chat.id);
                    this._closePersistentAgy(chat.id);
                    this._store.finishTurn(chat.id, {error: 'Failed to send message to Antigravity.'});
                }
                return chat.id;
            }

            this._evictIdleAgyIfNeeded();
            const newEntry = {handle: null, model: normalizedModel, fastMode: Boolean(fastMode), idleTimerId: 0, turnError: null};
            const handle = spawnAgyPersistentSession({
                binaryPath,
                sessionId: chat.sessionId,
                model: normalizedModel,
                fastMode: Boolean(fastMode),
                onEvent: event => this._handleProviderEvent(chat.id, event, err => {
                    newEntry.turnError = err;
                }),
                onTurnComplete: ({error}) => {
                    if (this._activeStreams.get(chat.id) === handle)
                        this._activeStreams.delete(chat.id);
                    const finalError = newEntry.turnError || error || null;
                    newEntry.turnError = null;
                    this._store.finishTurn(chat.id, {error: finalError});
                    this._scheduleAgyIdleClose(chat.id);
                },
                onClose: ({ok, exitError, stderr}) => {
                    this._clearIdleTimer(newEntry);
                    if (this._persistentAgy.get(chat.id) === newEntry)
                        this._persistentAgy.delete(chat.id);
                    if (this._activeStreams.get(chat.id) === handle)
                        this._activeStreams.delete(chat.id);
                    const current = this._store.get(chat.id);
                    if (!current || current.status !== 'streaming')
                        return;
                    let finalError = newEntry.turnError;
                    if (!finalError && !ok && current.auth?.required) {
                        finalError = 'Sign-in timed out or was cancelled. Retry your prompt or press Ctrl+K → Continue in Terminal.';
                    } else if (!finalError && !ok) {
                        const msg = stderr || exitError || `${provider.label} exited with an error.`;
                        finalError = formatTailError(msg);
                    }
                    this._store.finishTurn(chat.id, {error: finalError});
                },
            });
            newEntry.handle = handle;
            if (handle.sendTurn(cleanPrompt)) {
                this._persistentAgy.set(chat.id, newEntry);
                this._activeStreams.set(chat.id, handle);
            } else {
                handle.cancel();
                const current = this._store.get(chat.id);
                if (current && current.status === 'streaming')
                    this._store.finishTurn(chat.id, {error: 'Failed to start Antigravity.'});
            }
            return chat.id;
        }

        let streamHandle = null;
        streamHandle = spawnProviderStream({
            providerId: effectiveProviderId,
            binaryPath,
            prompt: cleanPrompt,
            sessionId: chat.sessionId,
            model: normalizedModel,
            fastMode: Boolean(fastMode),
            onEvent: event => this._handleProviderEvent(chat.id, event, setTurnError),
            onClose: ({ok, exitError, stderr}) => {
                if (this._activeStreams.get(chat.id) === streamHandle)
                    this._activeStreams.delete(chat.id);
                let finalError = turnError;
                const authWasPending = Boolean(this._store.get(chat.id)?.auth?.required);
                if (!finalError && !ok && authWasPending) {
                    finalError = 'Sign-in timed out or was cancelled. Retry your prompt or press Ctrl+K → Continue in Terminal.';
                } else if (!finalError && !ok) {
                    const msg = stderr || exitError || `${provider.label} exited with an error.`;
                    finalError = formatTailError(msg);
                }
                this._store.finishTurn(chat.id, {error: finalError});
            },
        });

        // If spawn failed synchronously, onClose already cleaned up and finished the turn.
        const currentChat = this._store.get(chat.id);
        if (currentChat && currentChat.status === 'streaming')
            this._activeStreams.set(chat.id, streamHandle);

        return chat.id;
    }

    submitAuthCode(chatId, code) {
        const cleanCode = String(code ?? '').trim();
        if (!cleanCode)
            return false;
        const stream = this._activeStreams.get(chatId);
        if (!stream || !stream.writeStdin(cleanCode))
            return false;
        const chat = this._store.get(chatId);
        if (chat?.auth?.required)
            this._store.setAuthState(chatId, {...chat.auth, submitted: true});
        else
            this._store.setStatusText(chatId, 'Verifying sign-in…');
        return true;
    }

    stopChat(chatId) {
        const hadPersistent = this._persistentAgy.has(chatId);
        const stream = this._activeStreams.get(chatId);
        if (!stream && !hadPersistent)
            return false;
        this._activeStreams.delete(chatId);
        if (hadPersistent)
            this._closePersistentAgy(chatId);
        else
            stream.cancel();
        this._store.finishTurn(chatId);
        return true;
    }

    deleteChat(chatId) {
        this.stopChat(chatId);
        return this._store.deleteChat(chatId);
    }

    clearAll() {
        this._closePrewarmedAgy();
        for (const [id] of [...this._persistentAgy])
            this._closePersistentAgy(id);
        for (const stream of this._activeStreams.values())
            stream.cancel();
        this._activeStreams.clear();
        this._store.clearAll();
    }

    destroy() {
        this._closePrewarmedAgy();
        for (const [id] of [...this._persistentAgy])
            this._closePersistentAgy(id);
        for (const stream of this._activeStreams.values())
            stream.cancel();
        this._activeStreams.clear();
        this._store.clearListeners();
    }
}
