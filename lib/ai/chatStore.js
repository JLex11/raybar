// Spotlight: in-memory + persisted AI chat history store
// SPDX-License-Identifier: GPL-3.0-or-later

export const MAX_CHATS = 20;
export const MAX_MESSAGES_PER_CHAT = 40;
export const MAX_MESSAGE_CHARS = 32000;

function trimMessageText(text) {
    const str = String(text ?? '');
    return str.length > MAX_MESSAGE_CHARS ? str.slice(0, MAX_MESSAGE_CHARS) : str;
}

function trimChatMessages(messages) {
    if (messages.length > MAX_MESSAGES_PER_CHAT)
        return messages.slice(messages.length - MAX_MESSAGES_PER_CHAT);
    return messages;
}

function sanitizeChat(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string')
        return null;

    const messages = Array.isArray(raw.messages)
        ? trimChatMessages(raw.messages
            .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
            .map(m => ({
                role: m.role,
                text: trimMessageText(m.text),
                ...(m.error ? {error: true} : {}),
            })))
        : [];

    const status = raw.status === 'streaming'
        ? 'done'
        : (raw.status === 'error' || raw.status === 'idle' || raw.status === 'done' ? raw.status : 'done');

    return {
        id: raw.id,
        providerId: typeof raw.providerId === 'string' ? raw.providerId : 'agy',
        sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
        title: typeof raw.title === 'string' ? raw.title : 'Chat',
        messages,
        status,
        statusText: '',
        auth: null,
        updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
}

function makeChatId(now) {
    return `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export class ChatHistoryStore {
    constructor({loadFn = null, saveFn = null} = {}) {
        this._loadFn = loadFn;
        this._saveFn = saveFn;
        this._chats = [];
        this._listeners = new Set();
        this.load();
    }

    load() {
        if (!this._loadFn) {
            this._chats = [];
            return;
        }
        const raw = this._loadFn();
        if (!Array.isArray(raw)) {
            this._chats = [];
            return;
        }
        const cleaned = [];
        for (const entry of raw) {
            const chat = sanitizeChat(entry);
            if (chat)
                cleaned.push(chat);
        }
        cleaned.sort((a, b) => b.updatedAt - a.updatedAt);
        this._chats = cleaned.slice(0, MAX_CHATS);
    }

    _save() {
        if (!this._saveFn)
            return;
        this._saveFn(this._chats);
    }

    _notify(chatId = null) {
        for (const listener of this._listeners)
            listener(chatId);
    }

    subscribe(listener) {
        this._listeners.add(listener);
        return () => {
            this._listeners.delete(listener);
        };
    }

    clearListeners() {
        this._listeners.clear();
    }

    list() {
        return [...this._chats].sort((a, b) => b.updatedAt - a.updatedAt);
    }

    get(id) {
        for (const chat of this._chats) {
            if (chat.id === id)
                return chat;
        }
        return null;
    }

    createChat(providerId, prompt, now = Date.now()) {
        const cleanPrompt = String(prompt ?? '').trim();
        const chat = {
            id: makeChatId(now),
            providerId,
            sessionId: null,
            title: cleanPrompt.slice(0, 80) || 'New Chat',
            messages: [
                {role: 'user', text: cleanPrompt},
                {role: 'assistant', text: ''},
            ],
            status: 'streaming',
            statusText: '',
            auth: null,
            updatedAt: now,
        };
        this._chats.unshift(chat);
        if (this._chats.length > MAX_CHATS)
            this._chats.length = MAX_CHATS;
        this._save();
        this._notify(chat.id);
        return chat;
    }

    appendUserTurn(chatId, prompt, now = Date.now()) {
        const chat = this.get(chatId);
        if (!chat)
            return null;
        chat.messages.push(
            {role: 'user', text: trimMessageText(String(prompt ?? '').trim())},
            {role: 'assistant', text: ''},
        );
        chat.messages = trimChatMessages(chat.messages);
        chat.status = 'streaming';
        chat.statusText = '';
        chat.auth = null;
        chat.updatedAt = now;
        this._chats.sort((a, b) => b.updatedAt - a.updatedAt);
        this._save();
        this._notify(chat.id);
        return chat;
    }

    appendAssistantDelta(chatId, delta) {
        const chat = this.get(chatId);
        if (!chat || !delta)
            return;
        const last = chat.messages[chat.messages.length - 1];
        if (!last || last.role !== 'assistant') {
            chat.messages.push({role: 'assistant', text: delta});
        } else {
            last.text += delta;
        }
        chat.statusText = '';
        chat.auth = null;
        this._notify(chat.id);
    }

    setAssistantText(chatId, text) {
        const chat = this.get(chatId);
        if (!chat || typeof text !== 'string')
            return;
        const last = chat.messages[chat.messages.length - 1];
        if (!last || last.role !== 'assistant') {
            chat.messages.push({role: 'assistant', text});
        } else {
            last.text = text;
        }
        chat.statusText = '';
        chat.auth = null;
        this._notify(chat.id);
    }

    setAuthState(chatId, auth) {
        const chat = this.get(chatId);
        if (!chat)
            return;
        chat.auth = auth || null;
        chat.statusText = auth?.required
            ? (auth.submitted ? 'Verifying sign-in…' : 'Waiting for sign-in…')
            : '';
        this._notify(chat.id);
    }

    setSessionId(chatId, sessionId) {
        const chat = this.get(chatId);
        if (!chat || !sessionId)
            return;
        chat.sessionId = sessionId;
    }

    setStatusText(chatId, statusText) {
        const chat = this.get(chatId);
        if (!chat)
            return;
        chat.statusText = String(statusText ?? '');
        this._notify(chat.id);
    }

    finishTurn(chatId, {error = null} = {}) {
        const chat = this.get(chatId);
        if (!chat)
            return;
        chat.status = error ? 'error' : 'done';
        chat.statusText = '';
        chat.auth = null;
        chat.updatedAt = Date.now();
        if (error) {
            const last = chat.messages[chat.messages.length - 1];
            if (!last || last.role !== 'assistant') {
                chat.messages.push({role: 'assistant', text: trimMessageText(error), error: true});
            } else if (!last.text) {
                last.text = trimMessageText(error);
                last.error = true;
            }
        } else {
            const last = chat.messages[chat.messages.length - 1];
            if (last && last.text.length > MAX_MESSAGE_CHARS)
                last.text = trimMessageText(last.text);
        }
        chat.messages = trimChatMessages(chat.messages);
        this._chats.sort((a, b) => b.updatedAt - a.updatedAt);
        this._save();
        this._notify(chat.id);
    }

    deleteChat(chatId) {
        const idx = this._chats.findIndex(c => c.id === chatId);
        if (idx === -1)
            return false;
        this._chats.splice(idx, 1);
        this._save();
        this._notify(null);
        return true;
    }

    clearAll() {
        this._chats = [];
        this._save();
        this._notify(null);
    }
}
