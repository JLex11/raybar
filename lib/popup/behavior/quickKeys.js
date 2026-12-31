// Spotlight: Quick Keys badges and keyboard launching (Alt+1..9)
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import St from 'gi://St';

function isResultActor(actor) {
    if (!actor || !actor.visible)
        return false;
    return actor.has_style_class_name?.('list-search-result') ||
        actor.has_style_class_name?.('overview-tile');
}

// Traverses visible provider sections in visual order and collects up to `max`
// visible result actors.
export function collectVisibleResults(search, max = 9) {
    const resultsContent = search?._searchResults?._content;
    if (!resultsContent)
        return [];

    const collected = [];
    const visit = node => {
        if (!node || !node.visible || collected.length >= max)
            return;
        if (isResultActor(node)) {
            collected.push(node);
            return;
        }
        const children = node.get_children?.();
        if (!children)
            return;
        for (const child of children) {
            visit(child);
            if (collected.length >= max)
                return;
        }
    };

    visit(resultsContent);
    return collected;
}

// Destroys every tracked Quick Key badge so no orphan actors leak back into the Overview.
export function clearQuickKeyBadges(popup) {
    if (!popup._quickKeyBadges)
        return;
    for (const badge of popup._quickKeyBadges) {
        if (badge && badge.get_parent())
            badge.get_parent().remove_child(badge);
        badge?.destroy?.();
    }
    popup._quickKeyBadges.clear();
}

// Rebuilds subtle 1..9 badges on the currently visible search results.
export function updateQuickKeyBadges(popup, search, enabled) {
    clearQuickKeyBadges(popup);
    if (!enabled || !search)
        return;

    if (!popup._quickKeyBadges)
        popup._quickKeyBadges = new Set();

    const results = collectVisibleResults(search, 9);
    for (let i = 0; i < results.length; i++) {
        const item = results[i];
        const target = item.child;
        if (!target || typeof target.add_child !== 'function')
            continue;

        const badge = new St.Label({
            style_class: 'spotlight-quick-key',
            text: String(i + 1),
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        target.add_child(badge);
        popup._quickKeyBadges.add(badge);
        // Search providers may dispose of their rows before the next refresh.
        badge.connectObject('destroy', () => popup._quickKeyBadges.delete(badge), popup);
    }
}

// Activates the Nth visible result (0-based) and closes the popup if found.
export function activateQuickKey(popup, search, index) {
    const results = collectVisibleResults(search, 9);
    if (index < 0 || index >= results.length)
        return false;

    const item = results[index];
    if (typeof item.activate === 'function')
        item.activate();
    else
        item.emit('clicked', 1);
    popup.recordSearchHistory?.();
    popup.close();
    return true;
}
