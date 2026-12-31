// Run with gnome-shell-test-tool in a private D-Bus and Wayland session.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Soup from 'gi://Soup?version=3.0';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {sleep} from 'resource:///org/gnome/shell/ui/scripting.js';

async function waitFor(predicate, message) {
    for (let i = 0; i < 100; i++) {
        if (await predicate())
            return;
        await sleep(50);
    }
    throw new Error(message);
}

export async function run() {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' || !GLib.getenv('SHELL_PERF_OUTPUT'))
        throw new Error('Use an isolated shell test with --perf-output');
    const getExtension = () => Main.extensionManager.lookup('spotlight@nin')?.stateObj;
    await waitFor(() => getExtension()?._popup, 'Launcher unavailable');
    const extension = getExtension();
    if (!extension._popup._prefs.homeViewEnabled)
        throw new Error('Standalone launcher lost the home view');
    const original = extension._keybindingManager.accelerator;
    const conflict = '<Control><Shift><Alt>F11';
    const reserved = global.display.grab_accelerator(conflict, 0);
    if (reserved === Meta.KeyBindingAction.NONE)
        throw new Error('Could not reserve test accelerator');
    try {
        extension._settings.set_strv('toggle-shortcut', [conflict]);
        if (extension._keybindingManager.accelerator !== original ||
            extension._settings.get_strv('toggle-shortcut')[0] !== original)
            throw new Error('Rejected shortcut displaced the active binding');
    } finally {
        global.display.ungrab_accelerator(reserved);
    }
    extension._settings.set_strv('toggle-shortcut', [conflict]);
    if (extension._keybindingManager.accelerator !== conflict)
        throw new Error('Available shortcut was not registered');
    extension._settings.reset('toggle-shortcut');
    const actions = Gio.File.new_for_path(GLib.get_user_config_dir())
        .get_child('spotlight@nin').get_child('actions.json');
    if (!actions.get_parent().query_exists(null))
        actions.get_parent().make_directory_with_parents(null);
    const config = actions.create(Gio.FileCreateFlags.PRIVATE, null);
    config.write_all(new TextEncoder().encode(JSON.stringify({actions: [{
        name: 'Uppercase', kind: 'command', id: 'test-uppercase', command: 'tr a-z A-Z', output: 'copy',
    }]})), null);
    config.close(null);
    extension._settings.set_boolean('clipboard-enabled', true);
    await waitFor(() => extension._clipboard?.clipboardDialog, 'Clipboard unavailable');
    const {clipboardDialog: dialog, workerClient, settings} = extension._clipboard;
    extension._settings.set_boolean('clipboard-enabled', true);
    await sleep(50);
    if (extension._clipboard?.clipboardDialog !== dialog)
        throw new Error('An unchanged setting started a second clipboard manager');
    const popup = extension._popup;
    const panels = ['_unifiedResults', '_calculatorCard', '_windowSwitcher', '_aiView'];
    if (panels.some(key => popup[key]))
        throw new Error('A secondary panel was created before opening the launcher');
    if (popup._prefs.homeViewEnabled)
        throw new Error('Expected compact launcher');
    extension._settings.set_boolean('home-view-enabled', true);
    await waitFor(() => popup._prefs.homeViewEnabled, 'Explicit home layout ignored');
    extension._settings.reset('home-view-enabled');
    await waitFor(() => !popup._prefs.homeViewEnabled, 'Default compact layout not restored');
    const entries = async () => (await workerClient.request('db.entries', {})).entries;
    await extension._clipboard.ready;
    if (settings.get_string('database-backend') !== 'sqlite')
        throw new Error('SQLite unavailable');
    const copy = text => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    copy('Spotlight sample');
    await waitFor(async () => (await entries()).some(e => e.content === 'Spotlight sample'), 'Copy not recorded');
    settings.set_boolean('incognito', true);
    copy('Private sample');
    await sleep(200);
    settings.set_boolean('incognito', false);
    copy('Second sample');
    await waitFor(async () => (await entries()).some(e => e.content === 'Second sample'), 'Capture did not resume');
    if ((await entries()).some(e => e.content === 'Private sample'))
        throw new Error('Private copy leaked');
    if (Main.layoutManager.monitors.length > 1) {
        const monitor = Main.layoutManager.monitors.find(m => m.index !== Main.layoutManager.primaryMonitor.index);
        const pointer = global.stage.get_context().get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        await waitFor(() => {
            const [x, y] = global.get_pointer();
            if (x >= monitor.x && x < monitor.x + monitor.width && y >= monitor.y && y < monitor.y + monitor.height)
                return true;
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + 60, monitor.y + 80);
            return false;
        }, 'Could not move the pointer to the secondary monitor');
        if (popup._positioner.getTargetMonitor().index !== monitor.index)
            throw new Error('Launcher ignored the monitor under the pointer');
        extension._settings.set_int('vertical-position', 50);
        extension._settings.set_int('popup-width', 900);
        popup.open();
        await waitFor(() => popup._quickModes.mapped && popup._visible, 'Secondary launcher unavailable');
        popup._quickModes.get_last_child().emit('clicked', 1);
        await waitFor(() => dialog.opened && dialog._scrollView.mapped, 'Secondary history unavailable');
        await sleep(300);
        console.log('Monitor test', monitor.x, monitor.y, monitor.width, monitor.height,
            popup.x, popup.y, popup.width, popup.height);
        if (popup.x < monitor.x || popup.y < monitor.y ||
            popup.x + popup.width > monitor.x + monitor.width || popup.y + popup.height > monitor.y + monitor.height)
            throw new Error('Embedded history overflows the secondary monitor');
        dialog.close();
        await waitFor(() => !popup.mapped, 'Secondary launcher remained visible');
        extension._settings.reset('vertical-position');
        extension._settings.reset('popup-width');
        extension._settings.set_string('target-monitor', 'primary');
    }
    popup.open();
    await waitFor(() => popup._visible && popup._quickModes.mapped, 'Quick modes not visible');
    await waitFor(() => popup._content.width > 0 && popup._content.width < popup._quickModes.x,
        'Launcher overlaps the quick modes');
    const emojiButton = popup._quickModes.get_first_child();
    const entry = popup._stealer.entry;
    const originalHint = entry.hint_text;
    if (panels.some(key => popup[key]))
        throw new Error('Opening the empty launcher constructed secondary panels');
    emojiButton.set_hover(true);
    if (entry.hint_text !== emojiButton.accessible_name + '  ·  Alt + 2')
        throw new Error('Missing pointer hint');
    emojiButton.set_hover(false);
    emojiButton.grab_key_focus();
    if (entry.hint_text !== emojiButton.accessible_name + '  ·  Alt + 2')
        throw new Error('Missing keyboard hint');
    entry.grab_key_focus();
    if (entry.hint_text !== originalHint)
        throw new Error('Stale hint after returning to search');
    const glassTarget = 'bms-popup-blur-target';
    await waitFor(() => popup._blurBackground.mapped && popup._blurEffect._captureTarget,
        'Native blur did not capture the launcher');
    extension._settings.set_boolean('liquid-glass-enabled', true);
    if (popup._blurEffect._captureTarget || popup._blurEffect._levels.length)
        throw new Error('Switching blur providers retained the native framebuffers');
    if (!popup._content.has_style_class_name(glassTarget) || popup._blurBackground.visible ||
        !popup._quickModes.get_children().every(button => button.has_style_class_name(glassTarget)))
        throw new Error('Glass mode needs separate surfaces for search and each shortcut');
    popup._applyQueryText('test');
    await waitFor(() => popup._unifiedResults?.mapped, 'First search did not create results');
    if (panels.slice(1).some(key => popup[key]))
        throw new Error('Plain search created unrelated panels');
    await waitFor(() => !popup._quickModes.visible, 'Buttons remained visible');
    if (St.Settings.get().enable_animations !== popup.has_clip)
        throw new Error('Search transition ignored animation settings');
    await waitFor(() => !popup.has_clip && popup._content.width === popup.width, 'Search stayed clipped');
    popup._applyQueryText('');
    await waitFor(() => popup._quickModes.visible, 'Buttons did not return');
    const animationSettings = St.Settings.get();
    animationSettings.inhibit_animations();
    try {
        popup._applyQueryText('= 2+3');
        if (popup.has_clip)
            throw new Error('Animation ran while inhibited');
        popup._applyQueryText('');
    } finally {
        animationSettings.uninhibit_animations();
    }
    const calculator = popup._calculatorCard;
    for (const [query, key] of [['2+3', '_calculatorCard'], ['.', '_windowSwitcher'], ['?', '_aiView']]) {
        popup._applyQueryText(query);
        await waitFor(() => popup[key]?.mapped, 'Missing panel for ' + query);
    }
    if (!calculator || calculator !== popup._calculatorCard)
        throw new Error('Implicit calculation did not reuse the explicit calculator');
    const created = panels.map(key => popup[key]);
    popup.close();
    await waitFor(() => !popup.mapped, 'Launcher did not close from the AI panel');
    popup.open();
    await waitFor(() => popup._visible && popup._quickModes.mapped, 'Quick modes did not reopen');
    if (panels.some((key, i) => popup[key] !== created[i]))
        throw new Error('Reopening discarded an initialized panel');
    settings.set_int('dialog-animation-duration', 250);
    emojiButton.emit('clicked', 1);
    if (St.Settings.get().enable_animations !== popup.has_clip)
        throw new Error('Picker transition ignored animation settings');
    await waitFor(() => dialog.opened && dialog._emojiPickerView?._items.length, 'Emoji grid empty');
    if (popup._visible || dialog.get_parent() !== popup._content || !popup.mapped)
        throw new Error('Picker did not replace search inside the launcher');
    if (dialog._dialog.has_style_class_name(glassTarget) ||
        !dialog._dialog.has_style_class_name('bms-popup-blur-skip'))
        throw new Error('Embedded picker requested a second blur');
    await waitFor(() => popup._content.width === popup.width && popup.height > 150,
        'Picker did not expand the panel');
    await waitFor(() => !popup.has_clip, 'Picker stayed clipped');
    await waitFor(() => !Main.overview.visible, 'Overview stayed open over the picker');
    if (!dialog._header.searchEntry.clutter_text.has_key_focus())
        throw new Error('Picker lost keyboard focus while the Overview was closing');
    if (dialog._emojiPickerView._querySeq !== 1)
        throw new Error('Opening the picker requested its first page more than once');
    const header = dialog._header;
    const pickerView = dialog._emojiPickerView;
    if (!header.toolbar.mapped || header.toolbar.y <= dialog._bodyContainer.y ||
        header.searchEntry.width < dialog._dialog.width * 0.55 || !pickerView._topBar.mapped || header.filters.visible)
        throw new Error('Picker did not use the launcher composer and bottom toolbar');
    const firstCell = pickerView._cellButtons[0];
    const categories = pickerView._categoriesBar;
    const scroll = pickerView._scrollView.vadjustment;
    const fullHeight = scroll.upper;
    const lastEmoji = pickerView._items.length - 1;
    if (pickerView._cellButtons[lastEmoji] || fullHeight <= scroll.page_size)
        throw new Error('Offscreen rows should reserve space without building every glyph');
    scroll.value = fullHeight - scroll.page_size;
    await waitFor(() => pickerView._cellButtons[lastEmoji]?.mapped, 'Last emoji row was not populated');
    await sleep(60);
    if (pickerView._cellButtons[lastEmoji].label !== pickerView._items[lastEmoji].char ||
        Math.abs(scroll.upper - fullHeight) > 1)
        throw new Error('Scrolling changed grid extent or loaded the wrong emoji');
    dialog.openInMode('clipboard');
    await waitFor(() => !pickerView._cellButtons[lastEmoji], 'Hidden picker kept offscreen emoji');
    dialog.openInMode('emoji');
    await waitFor(() => firstCell.mapped && scroll.value === 0, 'Picker lost its first page');
    scroll.value = scroll.upper - scroll.page_size;
    await waitFor(() => pickerView._cellButtons[lastEmoji]?.mapped, 'Trimmed row did not repopulate');
    if (Math.abs(scroll.upper - fullHeight) > 1)
        throw new Error('Repopulating a trimmed row changed the scroll range');
    pickerView._categoriesBar.get_child_at_index(2).emit('clicked', 1);
    await pickerView._pendingQuery;
    if (!firstCell || pickerView._cellButtons[0] !== firstCell || firstCell.label !== pickerView._items[0].char)
        throw new Error('Changing emoji category failed to reuse and refresh cells');
    const chord = (...keys) => extension._clipboard.clipboardManager.keyboard.chord(keys);
    await sleep(60);
    firstCell.grab_key_focus();
    chord(Clutter.KEY_End);
    await waitFor(() => pickerView._cellButtons[pickerView._items.length - 1]?.has_key_focus() &&
        scroll.value > 0, 'End failed to focus an offscreen emoji');
    chord(Clutter.KEY_Home);
    await waitFor(() => firstCell.has_key_focus() && scroll.value < 5, 'Home failed to return to the first row');
    pickerView._categoriesBar.get_first_child().emit('clicked', 1);
    if (!pickerView._topBar.mapped || pickerView._category !== 'recent')
        throw new Error('Emoji categories must stay visible after selection');
    dialog._header.searchEntry.text = 'perro';
    dialog._header.searchEntry.emit('activate');
    dialog._header.searchEntry.text = 'gato';
    await waitFor(() => dialog._emojiPickerView._items[0]?.esName?.includes('gato'), 'Updated query missing');
    if (!dialog.opened)
        throw new Error('Enter from an older query activated after the query changed');
    const body = dialog._bodyContainer;
    const beforeModeChange = pickerView._querySeq;
    dialog.openInMode('kaomoji');
    if (pickerView._querySeq !== beforeModeChange + 1)
        throw new Error('Clearing the old search sent a duplicate picker request');
    const offset = body.translation_x;
    if (St.Settings.get().enable_animations && (!offset || !body.opacity))
        throw new Error('Mode change should slide without a blank frame');
    dialog.openInMode('clipboard');
    if (offset && offset * body.translation_x >= 0)
        throw new Error('Reverse navigation did not change slide direction');
    dialog.openInMode('emoji');
    await waitFor(() => body.translation_x === 0 && body.opacity === 255, 'Interrupted slide did not settle');
    if (pickerView._categoriesBar !== categories || !categories.mapped)
        throw new Error('Rapid mode changes lost the original category controls');
    dialog.close(true);
    if (St.Settings.get().enable_animations && !popup.has_clip)
        throw new Error('Return skipped panel collapse');
    await waitFor(() => popup._visible && popup._quickModes.mapped, 'Launcher did not return after collapse');
    if (popup.has_clip || popup.opacity !== 255 || popup.get_transition('opacity'))
        throw new Error('Returning to search restarted the launcher animation');
    chord(Clutter.KEY_Alt_L, Clutter.KEY_2);
    await waitFor(() => dialog.opened && dialog._mode === 'emoji' && !popup.has_clip, 'Picker failed to reopen');
    settings.set_int('dialog-animation-duration', 0);
    dialog.openInMode('kaomoji');
    if (body.translation_x || body.opacity !== 255)
        throw new Error('Zero duration did not disable mode transitions');
    await waitFor(() => dialog._emojiPickerView._items[0]?.kind === 'kaomoji', 'Kaomoji grid empty');
    if (!pickerView._topBar.mapped || header.filters.visible || pickerView._skinToneButton.visible)
        throw new Error('Kaomoji categories should stay visible without the filter or skin tone controls');
    dialog.openInMode('clipboard');
    await waitFor(() => dialog._scrollView.mapped, 'History hidden');
    await waitFor(() => dialog._header.searchEntry._lastTotalCount === 2, 'Stale picker count');
    const rows = dialog._scrollView._scrollContainer;
    const firstRow = [...rows._items.values()].find(item => item.visible);
    await waitFor(() => firstRow?.height > 0 && firstRow.height < 90 && firstRow.width < popup.width * 0.55 &&
        firstRow.width > popup.width * 0.3 && dialog._card.mapped && dialog._card.width > popup.width * 0.45,
        'History did not render compact rows and a side preview');
    if (rows.orientation !== Clutter.Orientation.VERTICAL || header._chipsContainer.visible)
        throw new Error('History should open as a list with filters collapsed');
    const visual = dialog._visual;
    dialog.openInMode('emoji');
    pickerView._categoriesBar.get_child_at_index(1).emit('clicked', 1);
    await pickerView._pendingQuery;
    const categoryGrid = pickerView._cellButtons[0];
    dialog.openInMode('clipboard');
    const historySeq = rows._searchSeq;
    const categorySeq = pickerView._querySeq;
    dialog.openInMode('emoji');
    if (pickerView._querySeq !== categorySeq || pickerView._cellButtons[0] !== categoryGrid ||
        header.searchEntry._lastTotalCount !== pickerView._items.length)
        throw new Error('Returning to a fixed category rebuilt the grid or lost the count');
    dialog.openInMode('clipboard');
    if (!visual || dialog._visual !== visual || rows._searchSeq !== historySeq || !visual.mapped)
        throw new Error('Returning to unchanged history rebuilt the preview or repeated the search');
    pickerView.releaseGrid();
    const releasedSeq = pickerView._querySeq;
    dialog.openInMode('emoji');
    if (!pickerView._cellButtons.length || pickerView._querySeq !== releasedSeq)
        throw new Error('Restoring a fixed category required another worker request');
    dialog.openInMode('clipboard');
    const tone = settings.get_int('emoji-skin-tone');
    settings.set_int('emoji-skin-tone', (tone + 1) % 6);
    const beforeTone = pickerView._querySeq;
    dialog.openInMode('emoji');
    await pickerView._pendingQuery;
    if (pickerView._querySeq !== beforeTone + 1)
        throw new Error('A hidden skin tone change did not invalidate the category');
    settings.set_int('emoji-skin-tone', tone);
    pickerView._categoriesBar.get_first_child().emit('clicked', 1);
    await pickerView._pendingQuery;
    dialog.openInMode('clipboard');
    const beforeRecents = pickerView._querySeq;
    dialog.openInMode('emoji');
    await pickerView._pendingQuery;
    if (pickerView._querySeq !== beforeRecents + 1)
        throw new Error('Recent emoji usage was not refreshed');
    const initialType = header.searchEntry.type;
    header.searchEntry.grab_key_focus();
    chord(Clutter.KEY_Shift_L, Clutter.KEY_Left);
    await waitFor(() => dialog._mode === 'clipboard', 'Shift+Left missed history');
    chord(Clutter.KEY_Shift_L, Clutter.KEY_Right);
    await waitFor(() => dialog._mode === 'emoji', 'Shift+Right missed emojis');
    await pickerView._pendingQuery;
    pickerView.focusFirst();
    chord(Clutter.KEY_Right);
    await waitFor(() => pickerView._cellButtons[1]?.has_key_focus(), 'Right did not focus the next emoji');
    chord(Clutter.KEY_Tab);
    await waitFor(() => !pickerView._gridBox.contains(global.stage.get_key_focus()),
        'Tab stepped through individual emoji');
    pickerView.focusFirst();
    chord(Clutter.KEY_Control_L, Clutter.KEY_Tab);
    await waitFor(() => pickerView._category !== 'recent', 'Ctrl+Tab missed the next category');
    chord(Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_Tab);
    await waitFor(() => pickerView._category === 'recent', 'Ctrl+Shift+Tab missed the previous category');
    if (header.searchEntry.type !== initialType)
        throw new Error('Picker navigation changed history filters');
    header.searchEntry.grab_key_focus();
    const pinnedBefore = header.searchEntry.pinned;
    chord(Clutter.KEY_Alt_L, Clutter.KEY_3);
    await waitFor(() => dialog._mode === 'kaomoji', 'Alt+3 typed into the picker');
    chord(Clutter.KEY_Alt_L, Clutter.KEY_1);
    await waitFor(() => dialog._mode === 'clipboard' && dialog._scrollView.mapped, 'Alt+1 missed history');
    for (let i = 0; i < 4; i++) {
        chord(Clutter.KEY_Alt_L, Clutter.KEY_2);
        await waitFor(() => dialog._mode === 'emoji' && !header.searchEntry.text, 'Alt+2 typed into history');
        if (header.searchEntry.pinned !== pinnedBefore)
            throw new Error('Alt+2 changed the pinned filter');
        chord(Clutter.KEY_Alt_L, Clutter.KEY_1);
        await waitFor(() => dialog._mode === 'clipboard' && dialog._scrollView.mapped, 'History did not return');
        if (header.searchEntry.pinned !== pinnedBefore)
            throw new Error('Alt+1 changed the pinned filter');
    }
    chord(Clutter.KEY_Alt_L);
    await waitFor(() => header.searchEntry.pinned !== pinnedBefore, 'Bare Alt did not filter pinned rows');
    chord(Clutter.KEY_Alt_L);
    await waitFor(() => header.searchEntry.pinned === pinnedBefore && rows.firstResult && dialog._card.mapped,
        'Bare Alt did not restore history');
    header.searchEntry.grab_key_focus();
    chord(Clutter.KEY_Down);
    await waitFor(() => dialog._current?.has_key_focus() && dialog._current !== rows.firstResult,
        'Down did not select the next preview');
    const selected = dialog._current;
    chord(Clutter.KEY_Control_L, Clutter.KEY_p);
    await waitFor(() => dialog._expanded && !dialog._list.mapped && dialog._card.width > popup.width * 0.8,
        'Ctrl P did not expand the preview');
    chord(Clutter.KEY_Control_L, Clutter.KEY_k);
    await waitFor(() => dialog._actions.search.clutter_text.has_key_focus(), 'Ctrl K did not focus actions');
    chord(Clutter.KEY_Tab);
    await waitFor(() => dialog._actions.index === 1 && dialog._actions.search.clutter_text.has_key_focus(),
        'Tab escaped the actions menu');
    chord(Clutter.KEY_Shift_L, Clutter.KEY_Tab);
    await waitFor(() => dialog._actions.index === 0, 'Shift+Tab did not move back inside actions');
    dialog._actions.search.text = dialog._actions.rows[1].accessible_name;
    await waitFor(() => dialog._actions.rows.length === 1, 'Action filtering failed');
    chord(Clutter.KEY_Escape);
    await waitFor(() => !dialog._actions.visible && dialog._expanded, 'Escape skipped expanded preview');
    chord(Clutter.KEY_Escape);
    await waitFor(() => !dialog._expanded && selected.has_key_focus(), 'Selection lost on return');
    if (!popup._content.has_style_class_name(glassTarget) || dialog._dialog.has_style_class_name(glassTarget))
        throw new Error('Preview changed blur ownership');
    const image = Gio.File.new_for_path(GLib.getenv('SHELL_BACKGROUND_IMAGE')).get_uri();
    const {ensurePreviewFile, getImageInfoAsync} = await import(
        extension.dir.get_uri() + '/clipboard/lib/ui/components/contentPreview.js');
    const originalImage = Gio.File.new_for_uri(image);
    const {ThumbnailCache} = await import(
        extension.dir.get_uri() + '/clipboard/lib/ui/items/thumbnailCache.js');
    const cache = new ThumbnailCache(5);
    const pair = new GLib.Bytes(new Uint8Array([1, 2]));
    cache.put('a', pair);
    cache.put('b', pair);
    if (!cache.get('a')?.get_bytes().equal(pair))
        throw new Error('Thumbnail bytes changed');
    cache.put('c', pair);
    if (cache.get('b') || !cache.get('a') || !cache.get('c'))
        throw new Error('Thumbnail eviction ignored recency or byte limit');
    cache.put('a', new GLib.Bytes(new Uint8Array(6)));
    if (cache.get('a') || !cache.get('c'))
        throw new Error('Oversized thumbnail evicted unrelated entries');
    cache.put('d', pair);
    cache.retain(new Set(['c']));
    if (cache.get('d') || !cache.get('c'))
        throw new Error('Idle cleanup lost the warm page or retained stale thumbnails');
    cache.clear();
    if (cache.get('c'))
        throw new Error('Thumbnail cache retained entries after clear');
    const thumbnail = actions.get_parent().get_child('shared-preview.png');
    const cancelled = new Gio.Cancellable();
    const firstPreview = ensurePreviewFile(originalImage, thumbnail, cancelled);
    const secondPreview = ensurePreviewFile(originalImage, thumbnail, new Gio.Cancellable());
    cancelled.cancel();
    await Promise.all([firstPreview, secondPreview]);
    const dimensions = await getImageInfoAsync({}, thumbnail);
    if (!dimensions.width || !dimensions.height)
        throw new Error('Cancelling a preview interrupted another reader or local image metadata failed');
    const previewFile = actions.get_parent().get_child('preview.txt');
    previewFile.replace_contents(new TextEncoder().encode('first\nsecond\n'), null, false,
        Gio.FileCreateFlags.PRIVATE, null);
    const server = new Soup.Server();
    const requests = [];
    server.add_handler(null, (_server, message, path) => {
        requests.push(path);
        message.set_status(200, null);
        if (path === '/image')
            message.set_response('image/svg+xml', Soup.MemoryUse.COPY, GLib.file_get_contents(GLib.getenv('SHELL_BACKGROUND_IMAGE'))[1]);
        else
            message.set_response('text/html', Soup.MemoryUse.COPY,
                new TextEncoder().encode('<title>Local preview</title><meta property="og:image" content="/image">'));
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    const localUrl = server.get_uris()[0].to_string();
    const fixtures = [
        ['Text', 'Keep the selection when switching views.\n\nCheck contrast on light and dark backgrounds.', null, 'Design notes'],
        ['Code', 'const filter = (items, q) => {\n  const term = q.toLowerCase()\n  return items.filter(item =>\n    item.title.toLowerCase()\n      .includes(term)\n  )\n}', {language: {id: 'typescript', name: 'TypeScript'}}, 'Filter results'],
        ['Color', '#8671F2'],
        ['Character', '🚀'],
        ['Link', 'https://developer.gnome.org', {title: 'GNOME Developer', description: 'Guides and resources for GNOME developers.'}],
        ['Image', image, null, 'Landscape.png'],
        ['File', image],
        ['File', previewFile.get_uri()],
        ['Files', image + '\n' + image],
        ['Group', '', {items: [{type: 'Color', content: '#8671F2'}, {type: 'Text', content: 'Design notes'}]}, 'Project resources'],
        ['Link', localUrl],
    ];
    const now = GLib.DateTime.new_now_local();
    const examples = fixtures.map(([type, content, metadata, title], i) =>
        new selected.entry.constructor(2000 + i, type, content, false, null, now.add_seconds(20 - i), metadata, title));
    settings.set_int('dialog-animation-duration', 140);
    const older = Array.from({length: 30}, (_, i) =>
        new selected.entry.constructor(3000 + i, 'Text', 'Older ' + i, false, null, now.add_seconds(-60 - i), null, ''));
    rows.addEntries([...older, ...examples]);
    if (dialog._historyCount.total !== older.length + examples.length + 2 || rows._entries[0] !== examples[0])
        throw new Error('Batch loading lost the history count or date order');
    const originalDate = older[0].datetime;
    older[0].datetime = now.add_seconds(40);
    if (rows._entries[0] !== older[0])
        throw new Error('Changing the timestamp did not reorder the history');
    older[0].datetime = originalDate;
    if (rows._entries[0] !== examples[0])
        throw new Error('Restoring the timestamp did not restore history order');
    const deleted = new selected.entry.constructor(4000, 'Text', 'Delete signal', false, null, now, null, '');
    rows.addEntry(deleted);
    deleted.emit('delete');
    if (rows._entries.includes(deleted))
        throw new Error('Delete signal did not remove the history entry');
    const row = rows._items.get(examples[5].id);
    if (row._header._controls)
        throw new Error('Hidden row controls were built before hover');
    row.setSelectionIndex(2);
    if (!row._selectionBadge?.visible || row._selectionBadge.text !== '2')
        throw new Error('Missing batch selection badge');
    row.setSelectionIndex(0);
    if (row._selectionBadge.visible)
        throw new Error('Batch badge remained after deselection');
    row.set_hover(true);
    const controls = row._header._controls;
    if (!controls?.menu.visible || !controls.remove.visible || !controls.pin.visible)
        throw new Error('Missing controls on first hover');
    controls.pin.checked = true;
    row.set_hover(false);
    if (!row.entry.pinned || !controls.pin.visible || controls.menu.visible)
        throw new Error('Pinned row lost state on hover exit');
    row.entry.pinned = false;
    if (controls.pin.visible || controls.pin.checked)
        throw new Error('Unpinned row retained its pin');
    rows.loadMore(50);
    const adjustment = dialog._scrollView.vadjustment;
    const focusOlder = i => rows._items.get(older[i].id).grab_key_focus();
    focusOlder(0);
    await waitFor(() => dialog._updateText && !dialog._previewLater, 'Missing compact text preview');
    const textVisual = dialog._visual;
    focusOlder(1);
    focusOlder(2);
    if (dialog._current?.entry !== older[2])
        throw new Error('Rapid navigation left actions on the wrong entry');
    await waitFor(() => !dialog._previewLater, 'Pending preview did not finish');
    const paragraph = dialog._visual.child.child.get_first_child();
    if (dialog._visual !== textVisual || paragraph.text !== older[2].content)
        throw new Error('Plain text navigation rebuilt the card or displayed stale text');
    // The focused preview is deliberately exempt from virtualization.
    rows.selectItem(0);
    await waitFor(() => adjustment.upper > adjustment.page_size * 4 &&
        !adjustment.get_transition('value') && dialog._current?.entry === examples[0], 'Missing scroll range');
    const top = rows._items.get(examples[3].id);
    const bottom = rows._items.get(older.at(-1).id);
    const upper = adjustment.upper;
    adjustment.value = upper - adjustment.page_size;
    await waitFor(() => !top.child && bottom.child, 'Distant rows retained their content');
    await sleep(100);
    if (Math.abs(adjustment.upper - upper) > 1)
        throw new Error('Releasing rows changed scroll geometry');
    top.setSelectionIndex(3);
    adjustment.value = 0;
    await waitFor(() => top.child && !bottom.child, 'Scrolling back left the first page blank');
    if (top._selectionBadge?.text !== '3')
        throw new Error('Restoring a row lost its batch badge');
    top.setSelectionIndex(0);
    const imageRow = rows._items.get(examples.find(example => example.type === 'Image').id);
    await waitFor(() => imageRow._header?._headerIcon.gicon instanceof Gio.BytesIcon,
        'Image thumbnail did not return after scrolling');
    const previousWidth = popup.width;
    popup.set_width(previousWidth - 40);
    popup.syncPanelWidth(previousWidth - 40);
    await sleep(100);
    if (!top.child || Math.abs(adjustment.upper - upper) > 1)
        throw new Error('Resizing a history page changed the single-line row heights');
    popup.set_width(previousWidth);
    popup.syncPanelWidth(previousWidth);
    for (const example of older)
        rows.removeEntry(example);
    for (const [index, example] of examples.entries()) {
        const {type} = example;
        rows.selectItem(index);
        if (dialog._current?.entry !== example)
            throw new Error('Preview did not follow selection for ' + type);
        if (type === 'Color') {
            dialog.showActions();
            const formats = dialog._actions.rows.filter(row => /HEX|RGB|HSL/.test(row.accessible_name));
            if (formats.length !== 3)
                throw new Error('Color actions are incomplete');
            dialog._actions.dismiss();
        }
        await sleep(80);
        if (!dialog._visual?.child?.mapped || dialog._card.height > dialog.height)
            throw new Error('Missing or overflowing preview for ' + type);
        if (example.content === localUrl) {
            const findButton = actor => actor instanceof St.Button ? actor :
                actor.get_children().map(findButton).find(Boolean);
            if (requests.length) throw new Error('Link preview made an automatic request');
            findButton(dialog._visual).emit('clicked', 1);
            await waitFor(() => example.metadata?.title === 'Local preview' && findButton(dialog._visual),
                'Link details did not load on request');
            if (requests.join() !== '/') throw new Error('Image loaded without permission');
            findButton(dialog._visual).emit('clicked', 1);
            await waitFor(() => requests.join() === '/,/image' && !findButton(dialog._visual),
                'Remote image did not load on request');
        }
        if (example.content === previewFile.get_uri()) {
            const fileSettings = settings.get_child('file-item');
            const initial = fileSettings.get_boolean('show-line-numbers');
            await waitFor(() => dialog._visual.child?.showLineNumbers === initial, 'Missing text file preview');
            fileSettings.set_boolean('show-line-numbers', !initial);
            await waitFor(() => dialog._visual.child?.showLineNumbers === !initial, 'Stale text preview settings');
            fileSettings.set_boolean('show-line-numbers', initial);
        }
        dialog.togglePreview();
        await sleep(60);
        if (!dialog._expanded || !dialog._visual?.child?.mapped)
            throw new Error('Missing expanded preview for ' + type);
        dialog.togglePreview();
    }
    server.disconnect();
    selected.grab_key_focus();
    for (const example of examples)
        rows.removeEntry(example);
    settings.set_int('dialog-animation-duration', 0);
    header.searchEntry.grab_key_focus();
    header.searchEntry.text = 'no-such-history-item';
    await waitFor(() => !dialog._current && !dialog._visual, 'Old preview survived an empty search');
    if (dialog._pasteButton.visible || dialog._expandButton.visible || dialog._card.visible)
        throw new Error('Empty results still offer item actions or an empty card');
    if (imageRow._thumbnail)
        throw new Error('Hidden row retained its decoded icon');
    header.searchEntry.text = 'Second sample';
    await waitFor(() => dialog._current?.entry.content === 'Second sample', 'Missing preview after search');
    chord(Clutter.KEY_Control_L, Clutter.KEY_p);
    await waitFor(() => dialog._expanded, 'Search shortcut did not expand');
    chord(Clutter.KEY_Escape);
    await waitFor(() => header.searchEntry.clutter_text.has_key_focus() && header.searchEntry.text === 'Second sample',
        'Returning from preview lost the query');
    header.searchEntry.text = '';
    header.filters.grab_key_focus();
    extension._clipboard.clipboardManager.keyboard.chord([Clutter.KEY_Return]);
    await waitFor(() => header._chipsContainer.visible, 'History filters could not be opened');
    dialog.close(true);
    await waitFor(() => popup._visible && popup._quickModes.mapped, 'Failed to return to launcher');
    popup._quickModes.get_last_child().emit('clicked', 1);
    await waitFor(() => dialog.opened && dialog._scrollView.mapped, 'History shortcut failed');
    if (popup.has_clip)
        throw new Error('Zero duration should disable the panel reveal');
    settings.reset('dialog-animation-duration');
    dialog.close();
    await waitFor(() => !dialog._grab && !popup.mapped, 'Clipboard retained the keyboard');
    dialog.dialogShortcut();
    await waitFor(() => dialog.opened && dialog._historyBar.mapped && popup.mapped, 'Direct history skipped Spotlight');
    dialog.close(true);
    await waitFor(() => !dialog._grab && !popup.mapped, 'Direct history returned to an unopened launcher');
    extension._settings.set_boolean('clipboard-in-launcher', false);
    extension._settings.set_int('corner-radius', 22);
    dialog.openInMode('emoji');
    await waitFor(() => header.toolbar.mapped && popup.mapped, 'Direct picker skipped Spotlight');
    if (dialog.get_parent() !== popup._content || dialog._dialog.has_style_class_name(glassTarget) ||
        !popup._content.has_style_class_name(glassTarget) || !popup._content.get_style()?.includes('22px'))
        throw new Error('Legacy preferences changed the host or blur of the direct picker');
    if (dialog._header._chipsContainer.visible)
        throw new Error('Clipboard filters remained visible in the picker');
    settings.set_boolean('remember-search', false);
    header.searchEntry.text = 'gato';
    await pickerView._pendingQuery;
    dialog.close();
    await waitFor(() => !dialog._grab, 'Direct picker retained the keyboard');
    if (!dialog._releaseGridId)
        throw new Error('Closing the picker did not schedule grid cleanup');
    const category = pickerView._category;
    pickerView.releaseGrid();
    if (pickerView._cellButtons.length || pickerView._gridBox.get_n_children() || pickerView._items.length)
        throw new Error('Idle picker retained its grid');
    dialog.open();
    await pickerView._pendingQuery;
    if (dialog._releaseGridId || pickerView._category !== category || !pickerView._cellButtons.length)
        throw new Error('Reopening the picker failed to restore its category');
    if (pickerView._query || header.searchEntry.text || !pickerView._items.length)
        throw new Error('Direct reopen retained the previous picker search');
    dialog.close();
    await waitFor(() => !dialog._grab, 'Reopened picker retained the keyboard');
    settings.reset('remember-search');
    extension._settings.reset('corner-radius');
    extension._settings.reset('clipboard-in-launcher');
    extension._settings.reset('liquid-glass-enabled');
    popup.open();
    await waitFor(() => popup._blurBackground.mapped && popup._blurEffect._captureTarget &&
        popup._blurEffect._levels.length && !popup._content.has_style_class_name(glassTarget),
        'Native blur did not recover after releasing its buffers');
    popup.close();
    await waitFor(() => !popup.mapped, 'Launcher remained open after checking native blur');
    const manager = extension._clipboard.clipboardManager;
    const sample = [...extension._clipboard.entryTracker._entries.values()].find(e => e.content === 'Second sample');
    if (!dialog._clipboardItemMenu.activateAction(sample, 'test-uppercase'))
        throw new Error('Custom command unavailable');
    const readClipboard = () => new Promise(resolve => St.Clipboard.get_default().get_text(
        St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
    await waitFor(async () => await readClipboard() === 'SECOND SAMPLE', 'Custom command output missing');

    const source = {
        get_mimetypes: () => ['text/plain'],
        async read_async() {
            await sleep(30);
            return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(new TextEncoder().encode('Delayed private copy')));
        },
    };
    settings.set_boolean('incognito', true);
    const pending = manager.ownerChanged(null, Meta.SelectionType.SELECTION_CLIPBOARD, source);
    settings.set_boolean('incognito', false);
    await pending;
    if ((await entries()).some(e => e.content === 'Delayed private copy'))
        throw new Error('Incognito copy leaked after delayed read');
    for (const text of ['Mañana A', 'Mañana B', '😀', '😁']) {
        copy(text);
        await waitFor(async () => (await entries()).some(e => e.content === text),
            'Distinct non-ASCII copies were merged');
    }
    await manager.toggleBatchRecording();
    for (const [index, value] of ['First part', 'Second part'].entries()) {
        copy(value);
        await waitFor(() => manager.batchCount === index + 1, 'Batch capture failed');
    }
    await manager.toggleBatchRecording();
    const group = (await entries()).find(e => e.type === 'Group');
    if (group?.metadata.items.map(item => item.content).join('|') !== 'First part|Second part')
        throw new Error('Batch content changed');

    const target = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    target.setenv('WAYLAND_DISPLAY', 'gnome-shell-test-display', true);
    target.setenv('GTK_A11Y', 'none', true);
    const receiver = target.spawnv(['gjs', '-m', GLib.getenv('SPOTLIGHT_TEST_RECEIVER')]);
    try {
        const title = () => global.display.focus_window?.title;
        await waitFor(() => title() === 'Paste target', 'No focused Wayland target');
        const app = global.display.focus_window.wm_class;
        if (!app)
            throw new Error('GTK target has no window class');
        settings.set_strv('wmclass-exclusions', [app]);
        const excluded = manager.ownerChanged(null, Meta.SelectionType.SELECTION_CLIPBOARD, {
            ...source,
            async read_async() {
                await sleep(30);
                return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(new TextEncoder().encode('Excluded copy')));
            },
        });
        settings.set_strv('wmclass-exclusions', []);
        await excluded;
        if ((await entries()).some(e => e.content === 'Excluded copy'))
            throw new Error('Excluded application leaked after delayed read');
        settings.set_boolean('paste-on-copy', true);
        popup.open();
        await waitFor(() => popup._visible && popup._quickModes.mapped, 'Launcher hidden');
        popup._quickModes.get_first_child().emit('clicked', 1);
        const picker = dialog._emojiPickerView;
        await waitFor(() => picker._items[0]?.kind === 'emoji', 'Emoji results missing');
        const expected = (await workerClient.queryEmojis({
            mode: 'emoji', category: 'recent', query: 'perro', skinTone: 0, limit: 1,
        })).items[0].char;
        dialog._header.searchEntry.text = 'perro';
        dialog._header.searchEntry.emit('activate');
        await waitFor(() => title() === expected, 'Emoji did not reach the focused GTK entry');
        popup.open();
        await waitFor(() => popup._visible && popup._quickModes.mapped, 'Launcher did not reopen');
        manager.keyboard.chord([Clutter.KEY_Shift_L, Clutter.KEY_Tab]);
        await waitFor(() => global.stage.get_key_focus() === popup._quickModes.get_last_child(),
            'Shift+Tab did not select history');
        manager.keyboard.chord([Clutter.KEY_Return]);
        await waitFor(() => dialog.opened && dialog._scrollView.mapped, 'Keyboard activation failed');
        dialog._header.searchEntry.text = 'Second sample';
        dialog._header.searchEntry.emit('activate');
        await waitFor(() => title() === expected + sample.content, 'History pasted a stale match');
    } finally {
        receiver.force_exit();
    }
    if (GLib.find_program_in_path('kgx')) {
        // Read plain input in a private terminal without executing the pasted string.
        const terminal = target.spawnv(['kgx', '--', '/usr/bin/python3', '-c', String.raw`
import os, signal, time, tty
signal.alarm(12)
tty.setraw(0)
print("\033]0;Terminal ready\007", flush=True)
expected = b"Second sample"
data = b""
while len(data) < len(expected):
    data += os.read(0, len(expected) - len(data))
if data == expected:
    print("\033]0;Terminal pasted\007", flush=True)
time.sleep(1)
`]);
        try {
            const title = () => global.display.focus_window?.title ?? '';
            await waitFor(() => title().includes('Terminal ready'), 'No focused terminal');
            popup.open();
            await waitFor(() => popup._visible && popup._quickModes.mapped, 'Launcher hidden over terminal');
            popup._quickModes.get_last_child().emit('clicked', 1);
            await waitFor(() => dialog.opened && dialog._scrollView.mapped, 'Terminal history unavailable');
            if (!manager.savedTerminal)
                throw new Error('Terminal was not detected');
            dialog.emit('paste', sample);
            dialog.close();
            await waitFor(() => title().includes('Terminal pasted'), 'Terminal paste failed');
            console.log('Terminal paste passed');
        } finally {
            terminal.force_exit();
        }
    }
    dialog.open();
    extension._settings.set_boolean('clipboard-enabled', false);
    await waitFor(() => !extension._clipboard, 'Service remained active');
    if (!popup._prefs.homeViewEnabled)
        throw new Error('Standalone home view was not restored');
    extension._settings.set_boolean('clipboard-enabled', true);
    await waitFor(() => extension._clipboard?.clipboardDialog, 'Service did not restart');
    await extension._clipboard.ready;
    await waitFor(async () => (await extension._clipboard.workerClient.request('db.entries', {})).entries.length >= 2,
        'History did not survive restart');
    const service = extension._clipboard;
    service.settings.set_string('database-backend', 'json');
    await service.entryTracker._initializing;
    const last = await service.entryTracker.insert('Text', 'Pending JSON write');
    if (!last)
        throw new Error('Failed to write JSON entry');
    extension._settings.set_boolean('clipboard-enabled', false);
    extension._settings.set_boolean('clipboard-enabled', true);
    await waitFor(() => extension._clipboard?.clipboardDialog, 'Rapid restart failed');
    await extension._clipboard.ready;
    if (![...extension._clipboard.entryTracker._entries.values()].some(e => e.content === last.content))
        throw new Error('Rapid restart lost the latest JSON entry');
    const fresh = extension._clipboard.clipboardDialog;
    for (let i = 0; i < 32; i++) {
        const row = await extension._clipboard.entryTracker.insert('Text', `Background copy ${i}`);
        fresh.addEntry(row);
    }
    const hiddenRows = fresh._scrollView._scrollContainer;
    if (hiddenRows._items.size > 16 || hiddenRows.firstResult?.entry.content !== 'Background copy 31')
        throw new Error('Hidden history retained extra rows or lost the newest copy');
    fresh.openInMode('clipboard');
    await waitFor(() => fresh._emojiPickerView, 'Picker was not prepared after opening history');
    if (fresh._emojiPickerView.visible || fresh._emojiPickerView._querySeq ||
        !fresh._header.searchEntry.clutter_text.has_key_focus())
        throw new Error('Preparing the picker started a query or displaced history');
    if (!hiddenRows.selectItem(25))
        throw new Error('Could not reach history beyond the initial rows');
    fresh.close();
    await waitFor(() => !popup.mapped, 'History remained visible');
    // Exercise normal Shell shutdown with history still populated.
    if (!fresh._scrollView.firstResult || fresh.visible || fresh.get_parent() !== popup._content || !fresh.get_stage())
        throw new Error('Closed history lost its stage owner');
    console.log('Spotlight shell checks passed');
}
