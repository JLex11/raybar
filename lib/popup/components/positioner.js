// Spotlight: positions the popup and shows it at the right size
// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Sizing and positioning runs once per open, based on the empty-state height of just
// the entry. We do not reposition later as results come in.
export class PopupPositioner {
    constructor(popup) {
        this._popup = popup;
        this._idleId = 0;
    }

    _sizeFor(monitor) {
        const configuredWidth = this._popup._settings
            ? this._popup._settings.get_int('popup-width')
            : 640;

        // Cap the width at 85 percent of the monitor so it never spills over.
        const popupWidth = Math.min(configuredWidth, Math.floor(monitor.width * 0.85));
        this._popup.set_width(popupWidth);
        this._popup.syncPanelWidth(popupWidth);
        this._popup.queue_relayout();
        return popupWidth;
    }

    positionClipboard() {
        const monitor = this.getTargetMonitor();
        this._center(this._sizeFor(monitor), monitor);
    }

    showCentered(onShown, returning = false) {
        const monitor = this.getTargetMonitor();
        const popupWidth = this._sizeFor(monitor);
        // Showing the popup needs a layout pass first or get_preferred_height returns
        // a stale value from before CSS applied. We defer through idle so the layout pass has a chance to run first.
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            this._center(popupWidth, monitor);
            this._animateOpen(onShown, returning);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Resolves the target monitor based on the target-monitor setting
    // (cursor, primary, or focused window monitor).
    getTargetMonitor() {
        const mode = this._popup._settings?.get_string('target-monitor') ?? 'cursor';
        if (mode === 'primary')
            return Main.layoutManager.primaryMonitor;
        if (mode === 'focused') {
            const win = global.display.focus_window;
            if (win) {
                const idx = win.get_monitor();
                if (idx >= 0 && idx < Main.layoutManager.monitors.length)
                    return Main.layoutManager.monitors[idx];
            }
            return Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        }
        const [px, py] = global.get_pointer();
        for (const m of Main.layoutManager.monitors) {
            if (px >= m.x && px < m.x + m.width &&
                py >= m.y && py < m.y + m.height) {
                return m;
            }
        }
        return Main.layoutManager.primaryMonitor;
    }

    fitClipboard() {
        const monitor = Main.layoutManager.findMonitorForActor(this._popup) ?? this.getTargetMonitor();
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const node = this._popup._content.get_theme_node();
        const height = Math.min(460, Math.floor(this._popup.width * 0.7),
            node.adjust_for_height(area.height - 24));
        const [, outerHeight] = node.adjust_preferred_height(height, height);
        this._popup.y = Math.max(area.y + 12,
            Math.min(this._popup.y, area.y + area.height - outerHeight - 12));
        return height;
    }

    _center(popupWidth, monitor) {
        const pct = this._popup._settings
            ? this._popup._settings.get_int('vertical-position')
            : 22;
        const clampedPct = Math.max(10, Math.min(50, pct));
        // Anchor using a steady header offset so toggling HomeView or ActionBar
        // never shifts the search bar vertically on open.
        const anchorY = monitor.y + monitor.height * (clampedPct / 100);
        const topY = Math.floor(anchorY - 28);
        const minTopY = monitor.y + 24;
        this._popup.set_position(
            Math.floor(monitor.x + (monitor.width - popupWidth) / 2),
            Math.max(topY, minTopY),
        );
    }

    _animateOpen(onShown, returning) {
        this._popup.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
        const stSettings = St.Settings.get();
        if (returning || !stSettings.enable_animations) {
            this._popup.opacity = 255;
            this._popup.scale_x = 1.0;
            this._popup.scale_y = 1.0;
            this._popup.show();
            onShown();
            return;
        }
        // Cancel any in-flight close animation before starting a new one.
        this._popup.remove_transition('opacity');
        this._popup.remove_transition('scale-x');
        this._popup.remove_transition('scale-y');
        this._popup.opacity = 0;
        this._popup.scale_x = 0.97;
        this._popup.scale_y = 0.97;
        this._popup.show();
        // Grab focus immediately instead of waiting for the 130ms animation
        // so close-defense handlers never see stale focus on maximized windows.
        onShown();
        this._popup.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._popup._visible) {
                    this._popup.queue_redraw();
                    const focus = global.stage.get_key_focus();
                    if (!focus || !this._popup._quickModes.contains(focus))
                        onShown();
                }
            },
        });
    }

    stop() {
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
    }
}
