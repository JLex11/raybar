// SPDX-License-Identifier: GPL-3.0-or-later
const WEB_SEARCHES = {
    g: ['Google', 'https://www.google.com/search?q='],
    yt: ['YouTube', 'https://www.youtube.com/results?search_query='],
    gh: ['GitHub', 'https://github.com/search?q='],
    ddg: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
    w: ['Wikipedia', 'https://en.wikipedia.org/wiki/Special:Search?search='],
};

export function webSearch(text) {
    const match = text.trimStart().match(/^([a-z]+)\s+(.*)$/i);
    if (!match)
        return null;
    const key = match[1].toLowerCase();
    if (!Object.hasOwn(WEB_SEARCHES, key))
        return null;
    const [label, base] = WEB_SEARCHES[key];
    const query = match[2].trim();
    return {label, uri: query ? base + encodeURIComponent(query) : null};
}

export function queryMode(text, prefs) {
    const input = text.trimStart();
    if (!input)
        return 'home';
    if (prefs.aiEnabled && input.startsWith('?'))
        return 'ai';
    if (prefs.windowSwitcherEnabled && input.startsWith('.'))
        return 'windows';
    if (input.startsWith('>'))
        return 'commands';
    if (/^p\s+/i.test(input))
        return 'projects';
    if (prefs.calculatorEnabled && input.startsWith('='))
        return 'calc';
    return prefs.unifiedResultsEnabled ? 'unified' : 'overview';
}
