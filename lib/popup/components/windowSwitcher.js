// Spotlight: dedicated `.` prefix MRU Window Switcher view
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {
    createWindowIcon,
    filterWindows,
    formatWindowSubtitle,
} from '../../windows/windowCatalog.js';

export const WindowSwitcherView = GObject.registerClass(
class WindowSwitcherView extends St.ScrollView {
    _init({onActivate, onRefresh}) {
        super._init({
            style_class: 'spotlight-window-switcher',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            visible: false,
        });

        this._onActivate = onActivate;
        this._onRefresh = onRefresh;
        this._active = false;
        this._items = [];
        this._selectedIndex = -1;
        this._closeRefreshTimeoutId = 0;

        this._listBox = new St.BoxLayout({
            style_class: 'spotlight-window-list',
            x_expand: true,
        });
        this._listBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this.set_child(this._listBox);
    }

    get isActive() {
        return this._active;
    }

    get selectedWindow() {
        if (!this._active || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return null;
        return this._items[this._selectedIndex].win;
    }

    get windowCount() {
        return this._items.length;
    }

    _cancelCloseRefresh() {
        if (this._closeRefreshTimeoutId) {
            GLib.source_remove(this._closeRefreshTimeoutId);
            this._closeRefreshTimeoutId = 0;
        }
    }

    _clearList() {
        this._listBox.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
    }

    _selectIndex(index, scroll = false) {
        if (this._items.length === 0) {
            this._selectedIndex = -1;
            return;
        }
        const clamped = ((index % this._items.length) + this._items.length) % this._items.length;
        if (this._selectedIndex >= 0 && this._selectedIndex < this._items.length)
            this._items[this._selectedIndex].row.remove_style_class_name('selected');

        this._selectedIndex = clamped;
        const current = this._items[this._selectedIndex];
        current.row.add_style_class_name('selected');
        if (scroll)
            this._ensureRowVisible(current.row);
    }

    _ensureRowVisible(actor) {
        const adjustment = this.vadjustment;
        if (!adjustment)
            return;
        const box = actor.get_allocation_box();
        const pageSize = adjustment.page_size;
        const value = adjustment.value;
        if (box.y1 < value)
            adjustment.value = Math.max(0, box.y1 - 4);
        else if (box.y2 > value + pageSize)
            adjustment.value = Math.max(0, box.y2 - pageSize + 4);
    }

    _buildRow(info, flatIndex, grouped, quickKeysEnabled) {
        const row = new St.Button({
            style_class: 'spotlight-window-row',
            reactive: true,
            can_focus: false,
            x_expand: true,
        });

        const hbox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBin = new St.Bin({
            style_class: 'spotlight-window-icon',
            y_align: Clutter.ActorAlign.CENTER,
            child: createWindowIcon(info, 24),
        });
        hbox.add_child(iconBin);

        const textBox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        textBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;

        const titleLabel = new St.Label({
            style_class: 'spotlight-window-title',
            text: info.title,
            x_expand: true,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(titleLabel);

        const subtitleLabel = new St.Label({
            style_class: 'spotlight-window-subtitle',
            text: formatWindowSubtitle(info, {includeMonitor: !grouped}),
            x_expand: true,
        });
        subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(subtitleLabel);

        hbox.add_child(textBox);

        if (quickKeysEnabled && flatIndex < 9) {
            const badge = new St.Label({
                style_class: 'spotlight-quick-key',
                text: String(flatIndex + 1),
                y_align: Clutter.ActorAlign.CENTER,
            });
            hbox.add_child(badge);
        }

        row.set_child(hbox);
        row.connect('clicked', () => {
            if (this._onActivate)
                this._onActivate(info.win);
        });
        row.connect('enter-event', () => {
            this._selectIndex(flatIndex, false);
            return Clutter.EVENT_PROPAGATE;
        });

        return row;
    }

    update(query, {groupByMonitor = true, quickKeysEnabled = true} = {}) {
        this._cancelCloseRefresh();
        this._clearList();
        this._active = true;
        this.visible = true;

        const windows = filterWindows(query);
        if (windows.length === 0) {
            const emptyLabel = new St.Label({
                style_class: 'spotlight-window-empty',
                text: query ? 'No matching windows' : 'No open windows',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._listBox.add_child(emptyLabel);
            return;
        }

        const multiMonitor = Main.layoutManager.monitors.length > 1;
        const grouped = groupByMonitor && multiMonitor;
        let flatIndex = 0;

        if (grouped) {
            // Map preserves MRU insertion order of monitors and windows inside each group.
            const groups = new Map();
            for (const info of windows) {
                if (!groups.has(info.monitorIndex))
                    groups.set(info.monitorIndex, []);
                groups.get(info.monitorIndex).push(info);
            }

            let isFirstGroup = true;
            for (const [monitorIndex, groupWindows] of groups.entries()) {
                const isPrimary = monitorIndex === Main.layoutManager.primaryIndex;
                const headerText = isPrimary
                    ? `Monitor ${monitorIndex + 1} · Primary`
                    : `Monitor ${monitorIndex + 1}`;
                const header = new St.Label({
                    style_class: isFirstGroup
                        ? 'spotlight-monitor-header first'
                        : 'spotlight-monitor-header',
                    text: headerText,
                });
                this._listBox.add_child(header);
                isFirstGroup = false;

                for (const info of groupWindows) {
                    const row = this._buildRow(info, flatIndex, true, quickKeysEnabled);
                    this._listBox.add_child(row);
                    this._items.push({win: info.win, row});
                    flatIndex++;
                }
            }
        } else {
            for (const info of windows) {
                const row = this._buildRow(info, flatIndex, false, quickKeysEnabled);
                this._listBox.add_child(row);
                this._items.push({win: info.win, row});
                flatIndex++;
            }
        }

        // Option A: highlight the most recent window (index 0).
        this._selectIndex(0, false);
        if (this.vadjustment)
            this.vadjustment.value = 0;
    }

    moveSelection(delta) {
        if (!this._active || this._items.length === 0)
            return;
        this._selectIndex(this._selectedIndex + delta, true);
    }

    activateSelected() {
        if (!this._active || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return false;
        if (this._onActivate)
            this._onActivate(this._items[this._selectedIndex].win);
        return true;
    }

    activateIndex(index) {
        if (!this._active || index < 0 || index >= this._items.length)
            return false;
        if (this._onActivate)
            this._onActivate(this._items[index].win);
        return true;
    }

    closeSelected() {
        if (!this._active || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return false;
        const win = this._items[this._selectedIndex].win;
        win.delete(global.get_current_time());
        this._cancelCloseRefresh();
        this._closeRefreshTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 140, () => {
            this._closeRefreshTimeoutId = 0;
            if (this._active && this._onRefresh)
                this._onRefresh();
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    hideAndClear() {
        this._cancelCloseRefresh();
        this._clearList();
        this._active = false;
        this.visible = false;
    }

    destroy() {
        this._cancelCloseRefresh();
        this._items = [];
        super.destroy();
    }
});
