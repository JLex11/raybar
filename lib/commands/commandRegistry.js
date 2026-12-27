// Spotlight: system & window management command registry
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import {normalizeText} from '../windows/windowCatalog.js';

function tileWindow(win, region) {
    if (!win)
        return;
    const monitorIndex = win.get_monitor();
    const area = win.get_work_area_for_monitor(monitorIndex);
    if (!area)
        return;

    if (win.get_maximized?.() !== 0)
        win.unmaximize(Meta.MaximizeFlags.BOTH);

    let x = area.x;
    let y = area.y;
    let w = area.width;
    let h = area.height;

    if (region === 'left') {
        w = Math.floor(area.width / 2);
    } else if (region === 'right') {
        w = Math.floor(area.width / 2);
        x = area.x + area.width - w;
    } else if (region === 'top') {
        h = Math.floor(area.height / 2);
    } else if (region === 'bottom') {
        h = Math.floor(area.height / 2);
        y = area.y + area.height - h;
    } else if (region === 'center') {
        w = Math.floor(area.width * 0.72);
        h = Math.floor(area.height * 0.78);
        x = area.x + Math.floor((area.width - w) / 2);
        y = area.y + Math.floor((area.height - h) / 2);
    }

    win.move_resize_frame(true, x, y, w, h);
    Main.activateWindow(win);
}

function toggleBooleanSchema(schemaId, key) {
    const s = new Gio.Settings({schema_id: schemaId});
    s.set_boolean(key, !s.get_boolean(key));
}

function toggleColorScheme() {
    const s = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const current = s.get_string('color-scheme');
    s.set_string('color-scheme', current === 'prefer-dark' ? 'prefer-light' : 'prefer-dark');
}

function spawnSafe(argv) {
    try {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    } catch (e) {
        console.error(`[Spotlight] Failed to spawn ${argv.join(' ')}: ${e.message}`);
    }
}

export function getCommands(context = {}) {
    const win = context.previousWindow ?? null;
    const cmds = [
        {
            id: 'cmd:toggle-theme',
            title: 'Toggle Dark / Light Mode',
            subtitle: 'Switch GNOME system color scheme',
            category: 'Command',
            iconName: 'weather-clear-night-symbolic',
            keywords: 'theme dark light appearance mode',
            run: () => toggleColorScheme(),
        },
        {
            id: 'cmd:toggle-dnd',
            title: 'Toggle Do Not Disturb',
            subtitle: 'Show or silence notification banners',
            category: 'Command',
            iconName: 'notifications-disabled-symbolic',
            keywords: 'dnd notifications silence banners focus',
            run: () => toggleBooleanSchema('org.gnome.desktop.notifications', 'show-banners'),
        },
        {
            id: 'cmd:toggle-night-light',
            title: 'Toggle Night Light',
            subtitle: 'Enable or disable warm screen filter',
            category: 'Command',
            iconName: 'night-light-symbolic',
            keywords: 'night light warm screen blue filter',
            run: () => toggleBooleanSchema('org.gnome.settings-daemon.plugins.color', 'night-light-enabled'),
        },
        {
            id: 'cmd:screenshot',
            title: 'Take Screenshot',
            subtitle: 'Open GNOME interactive screenshot UI',
            category: 'Command',
            iconName: 'camera-photo-symbolic',
            keywords: 'screenshot capture screen record',
            run: () => Main.screenshotUI?.open(),
        },
        {
            id: 'cmd:empty-trash',
            title: 'Empty Trash',
            subtitle: 'Permanently delete items in Trash',
            category: 'Command',
            iconName: 'user-trash-symbolic',
            keywords: 'empty trash clean delete bin',
            run: () => spawnSafe(['gio', 'trash', '--empty']),
        },
        {
            id: 'cmd:lock',
            title: 'Lock Screen',
            subtitle: 'Lock the current GNOME session',
            category: 'Command',
            iconName: 'system-lock-screen-symbolic',
            keywords: 'lock screen shield security',
            run: () => Main.screenShield?.lock(true),
        },
        {
            id: 'cmd:suspend',
            title: 'Suspend',
            subtitle: 'Put the computer to sleep',
            category: 'Command',
            iconName: 'system-suspend-symbolic',
            keywords: 'suspend sleep power',
            run: () => SystemActions.getDefault().activateSuspend(),
        },
        {
            id: 'cmd:prefs',
            title: 'Open Spotlight Preferences',
            subtitle: 'Configure appearance, shortcuts, and modes',
            category: 'Command',
            iconName: 'preferences-system-symbolic',
            keywords: 'spotlight preferences settings config',
            run: () => spawnSafe(['gnome-extensions', 'prefs', 'spotlight@nin']),
        },
    ];

    if (win) {
        cmds.push(
            {
                id: 'cmd:win-left',
                title: 'Tile Window: Left Half',
                subtitle: 'Snap active window to the left half',
                category: 'Command',
                iconName: 'view-dual-symbolic',
                keywords: 'tile snap left half window resize',
                run: () => tileWindow(win, 'left'),
            },
            {
                id: 'cmd:win-right',
                title: 'Tile Window: Right Half',
                subtitle: 'Snap active window to the right half',
                category: 'Command',
                iconName: 'view-dual-symbolic',
                keywords: 'tile snap right half window resize',
                run: () => tileWindow(win, 'right'),
            },
            {
                id: 'cmd:win-top',
                title: 'Tile Window: Top Half',
                subtitle: 'Snap active window to the top half',
                category: 'Command',
                iconName: 'pan-up-symbolic',
                keywords: 'tile snap top half window resize',
                run: () => tileWindow(win, 'top'),
            },
            {
                id: 'cmd:win-bottom',
                title: 'Tile Window: Bottom Half',
                subtitle: 'Snap active window to the bottom half',
                category: 'Command',
                iconName: 'pan-down-symbolic',
                keywords: 'tile snap bottom half window resize',
                run: () => tileWindow(win, 'bottom'),
            },
            {
                id: 'cmd:win-center',
                title: 'Center Window',
                subtitle: 'Center and size active window cleanly',
                category: 'Command',
                iconName: 'view-restore-symbolic',
                keywords: 'center window resize middle',
                run: () => tileWindow(win, 'center'),
            },
            {
                id: 'cmd:win-maximize',
                title: 'Maximize Window',
                subtitle: 'Expand active window to fill monitor',
                category: 'Command',
                iconName: 'view-fullscreen-symbolic',
                keywords: 'maximize full expand window',
                run: () => {
                    win.maximize(Meta.MaximizeFlags.BOTH);
                    Main.activateWindow(win);
                },
            },
            {
                id: 'cmd:win-unmaximize',
                title: 'Unmaximize Window',
                subtitle: 'Restore active window size',
                category: 'Command',
                iconName: 'view-restore-symbolic',
                keywords: 'unmaximize restore shrink window',
                run: () => {
                    win.unmaximize(Meta.MaximizeFlags.BOTH);
                    Main.activateWindow(win);
                },
            },
            {
                id: 'cmd:win-minimize',
                title: 'Minimize Window',
                subtitle: 'Hide the active window',
                category: 'Command',
                iconName: 'window-minimize-symbolic',
                keywords: 'minimize hide window',
                run: () => win.minimize(),
            },
            {
                id: 'cmd:win-close',
                title: 'Close Active Window',
                subtitle: 'Close the window you came from',
                category: 'Command',
                iconName: 'window-close-symbolic',
                keywords: 'close quit kill window',
                run: () => win.delete(global.get_current_time()),
            },
        );

        if (Main.layoutManager.monitors.length > 1) {
            cmds.push({
                id: 'cmd:win-next-monitor',
                title: 'Move Window to Next Monitor',
                subtitle: 'Send active window to another display',
                category: 'Command',
                iconName: 'video-display-symbolic',
                keywords: 'move monitor display screen next window',
                run: () => {
                    const count = Main.layoutManager.monitors.length;
                    const next = (win.get_monitor() + 1) % count;
                    win.move_to_monitor(next);
                    Main.activateWindow(win);
                },
            });
        }
    }

    return cmds;
}

export function filterCommands(query, context = {}) {
    const terms = normalizeText(query).trim().split(/\s+/).filter(Boolean);
    const commands = getCommands(context);
    if (terms.length === 0)
        return commands;
    return commands.filter(cmd => {
        const haystack = normalizeText(`${cmd.title} ${cmd.subtitle} ${cmd.keywords}`);
        return terms.every(t => haystack.includes(t));
    });
}
