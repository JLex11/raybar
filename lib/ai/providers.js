// Spotlight: AI CLI provider definitions, command builders, and NDJSON parsers
// SPDX-License-Identifier: GPL-3.0-or-later

export const PROVIDERS = [
    {
        id: 'agy',
        label: 'Antigravity',
        alias: 'agy',
        binary: 'agy',
        iconName: 'starred-symbolic',
        iconFile: 'ai-agy-symbolic.svg',
    },
    {
        id: 'opencode',
        label: 'OpenCode',
        alias: 'oc',
        binary: 'opencode',
        iconName: 'utilities-terminal-symbolic',
        iconFile: 'ai-opencode-symbolic.svg',
    },
    {
        id: 'codex',
        label: 'Codex',
        alias: 'cx',
        binary: 'codex',
        iconName: 'code-context-symbolic',
        iconFile: 'ai-codex-symbolic.svg',
    },
];

const ALIAS_TO_PROVIDER = {
    agy: 'agy',
    oc: 'opencode',
    opencode: 'opencode',
    cx: 'codex',
    codex: 'codex',
};

export function getProviderById(id) {
    for (const provider of PROVIDERS) {
        if (provider.id === id)
            return provider;
    }
    return PROVIDERS[0];
}

export function parseAiQuery(rawText, defaultProvider = 'agy') {
    const trimmed = String(rawText ?? '').trimStart();
    if (!trimmed.startsWith('?'))
        return {isAi: false};

    const rest = trimmed.slice(1);
    const aliasMatch = rest.match(/^(agy|oc|opencode|cx|codex)(?:\s+([\s\S]*))?$/i);
    if (aliasMatch) {
        const providerId = ALIAS_TO_PROVIDER[aliasMatch[1].toLowerCase()];
        return {
            isAi: true,
            providerId,
            explicitProvider: true,
            prompt: (aliasMatch[2] ?? '').trim(),
        };
    }

    const fallback = getProviderById(defaultProvider);
    return {
        isAi: true,
        providerId: fallback.id,
        explicitProvider: false,
        prompt: rest.trim(),
    };
}

export function matchAiPrefixTrigger(rawText, defaultProvider = 'agy') {
    const trimmed = String(rawText ?? '').trimStart();
    if (!trimmed.startsWith('?'))
        return null;

    const rest = trimmed.slice(1);
    const aliasMatch = rest.match(/^(agy|oc|opencode|cx|codex)\s+([\s\S]*)$/i);
    if (aliasMatch) {
        return {
            providerId: ALIAS_TO_PROVIDER[aliasMatch[1].toLowerCase()],
            remainder: aliasMatch[2] ?? '',
        };
    }

    const defaultMatch = rest.match(/^\s+([\s\S]*)$/);
    if (defaultMatch) {
        return {
            providerId: getProviderById(defaultProvider).id,
            remainder: defaultMatch[1] ?? '',
        };
    }

    return null;
}

export function buildProviderCommand(providerId, {
    binaryPath,
    prompt,
    sessionId = null,
    model = null,
    fastMode = true,
}) {
    const provider = getProviderById(providerId);
    const bin = binaryPath || provider.binary;

    if (provider.id === 'agy') {
        const args = [bin, '-p', prompt, '--output-format', 'stream-json'];
        if (fastMode)
            args.push('--effort', 'low', '--disable-slash-commands');
        if (model)
            args.push('--model', model);
        if (sessionId)
            args.push('--conversation', sessionId);
        return args;
    }

    if (provider.id === 'opencode') {
        const args = [bin, 'run', '--format', 'json', '--archived'];
        if (model)
            args.push('--model', model);
        if (sessionId)
            args.push('--session', sessionId);
        args.push('--', prompt);
        return args;
    }

    const codexExtra = [];
    if (fastMode)
        codexExtra.push('-c', 'model_reasoning_effort="low"');
    if (model)
        codexExtra.push('-m', model);

    if (sessionId)
        return [bin, 'exec', 'resume', sessionId, '--json', '--skip-git-repo-check', ...codexExtra, '--', prompt];

    return [bin, 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', ...codexExtra, '--', prompt];
}

export function buildAgyPersistentCommand({
    binaryPath,
    sessionId = null,
    model = null,
    fastMode = true,
}) {
    const provider = getProviderById('agy');
    const bin = binaryPath || provider.binary;
    const args = [bin, '-p=', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (fastMode)
        args.push('--effort', 'low', '--disable-slash-commands');
    if (model)
        args.push('--model', model);
    if (sessionId)
        args.push('--conversation', sessionId);
    return args;
}

export function formatAgyStreamInput(prompt) {
    return JSON.stringify({
        event: 'user',
        message: {content: String(prompt ?? '')},
    });
}

export function parseModelListOutput(providerId, rawText) {
    const text = String(rawText ?? '');
    if (!text.trim())
        return [];

    const provider = getProviderById(providerId);

    if (provider.id === 'agy') {
        const models = [];
        for (const line of text.split(/\r?\n/)) {
            const tabIdx = line.indexOf('\t');
            if (tabIdx <= 0)
                continue;
            const id = line.slice(0, tabIdx).trim();
            const label = line.slice(tabIdx + 1).trim();
            if (id)
                models.push({id, label: label || id});
        }
        return models;
    }

    if (provider.id === 'opencode') {
        const models = [];
        for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (/^[\w.-]+\/[\w.:-]+$/.test(line))
                models.push({id: line, label: line});
        }
        return models;
    }

    let obj;
    try {
        obj = JSON.parse(text);
    } catch {
        return [];
    }
    if (!obj || !Array.isArray(obj.models))
        return [];
    const models = [];
    for (const entry of obj.models) {
        if (entry && typeof entry.slug === 'string' && entry.slug) {
            models.push({
                id: entry.slug,
                label: typeof entry.display_name === 'string' && entry.display_name
                    ? entry.display_name
                    : entry.slug,
            });
        }
    }
    return models;
}

export function buildTerminalResumeArgs(providerId, {binaryPath, sessionId = null}) {
    const provider = getProviderById(providerId);
    const bin = binaryPath || provider.binary;

    if (provider.id === 'agy')
        return sessionId ? [bin, '--conversation', sessionId] : [bin];

    if (provider.id === 'opencode')
        return sessionId ? [bin, '--session', sessionId] : [bin];

    return sessionId ? [bin, 'resume', sessionId] : [bin];
}

export function parseProviderLine(providerId, rawLine) {
    const trimmed = String(rawLine ?? '').trim();
    if (!trimmed || !trimmed.startsWith('{'))
        return null;

    let obj;
    try {
        obj = JSON.parse(trimmed);
    } catch {
        return null;
    }

    if (!obj || typeof obj !== 'object')
        return null;

    const provider = getProviderById(providerId);

    if (provider.id === 'agy') {
        if (obj.event === 'init') {
            return obj.conversation_id ? {sessionId: obj.conversation_id} : null;
        }
        if (obj.event === 'step_update') {
            const su = obj.step_update ?? {};
            const sessionId = su.conversation_id || obj.conversation_id || undefined;
            if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
                return {
                    ...(sessionId ? {sessionId} : {}),
                    delta: su.text_delta,
                };
            }
            if (su.step_type && su.step_type !== 'user_input' && su.step_type !== 'agent_response') {
                return {
                    ...(sessionId ? {sessionId} : {}),
                    status: 'Thinking…',
                };
            }
            return sessionId ? {sessionId} : null;
        }
        if (obj.event === 'result') {
            const res = obj.result ?? {};
            const sessionId = res.conversation_id || obj.conversation_id || undefined;
            const isErr = res.status && res.status !== 'SUCCESS';
            return {
                ...(sessionId ? {sessionId} : {}),
                ...(typeof res.response === 'string' ? {fullText: res.response} : {}),
                done: true,
                ...(isErr ? {error: res.error || res.status} : {}),
            };
        }
        if (obj.event === 'error') {
            return {error: obj.error?.message || obj.message || 'Antigravity error'};
        }
        return null;
    }

    if (provider.id === 'opencode') {
        const sessionId = obj.sessionID || obj.part?.sessionID || undefined;
        if (obj.type === 'text' && typeof obj.part?.text === 'string') {
            return {
                ...(sessionId ? {sessionId} : {}),
                delta: obj.part.text,
            };
        }
        if (obj.type === 'tool_use') {
            const toolName = obj.part?.tool;
            return {
                ...(sessionId ? {sessionId} : {}),
                status: toolName ? `Using ${toolName}…` : 'Working…',
            };
        }
        if (obj.type === 'error') {
            return {
                ...(sessionId ? {sessionId} : {}),
                error: obj.error?.message || obj.message || 'OpenCode error',
            };
        }
        if (obj.type === 'step_start' || obj.type === 'step_finish')
            return sessionId ? {sessionId} : null;
        return null;
    }

    // codex
    if (obj.type === 'thread.started')
        return obj.thread_id ? {sessionId: obj.thread_id} : null;

    if ((obj.type === 'item.updated' || obj.type === 'item.completed') &&
        obj.item?.type === 'agent_message' &&
        typeof obj.item.text === 'string') {
        return {fullText: obj.item.text};
    }

    if (obj.type === 'item.started' && obj.item?.type && obj.item.type !== 'agent_message')
        return {status: 'Working…'};

    if (obj.type === 'error' || obj.type === 'turn.failed')
        return {error: obj.message || obj.error?.message || 'Codex error'};

    if (obj.type === 'turn.completed')
        return {done: true};

    return null;
}

const AUTH_PROMPT_RE = /Authentication required|Please visit the URL to log in|paste the authorization code|not logged in|please log in|codex login/i;
const URL_RE = /https?:\/\/\S+/;

export function detectAuthPrompt(line) {
    const trimmed = String(line ?? '').trim();
    if (!trimmed || !AUTH_PROMPT_RE.test(trimmed))
        return null;
    return 'Authentication required. Press Ctrl+K → Continue in Terminal to sign in.';
}

export function extractAuthUrl(line) {
    const match = String(line ?? '').match(URL_RE);
    if (!match)
        return null;
    return match[0].replace(/[).,;]+$/, '');
}
