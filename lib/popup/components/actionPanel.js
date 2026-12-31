// Spotlight: floating Raycast-style Ctrl+K Action Panel
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

export const ActionPanel = GObject.registerClass(
class ActionPanel extends St.BoxLayout {
    _init() {
        super._init({
            style_class: 'spotlight-action-panel',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
            reactive: true,
            visible: false,
        });
        this.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this._isOpen = false;
        this._items = [];
        this._selectedIndex = -1;
    }

    get isOpen() {
        return this._isOpen;
    }

    _selectIndex(index) {
        if (this._items.length === 0) {
            this._selectedIndex = -1;
            return;
        }
        const clamped = ((index % this._items.length) + this._items.length) % this._items.length;
        if (this._selectedIndex >= 0 && this._selectedIndex < this._items.length)
            this._items[this._selectedIndex].row.remove_style_class_name('selected');
        this._selectedIndex = clamped;
        this._items[this._selectedIndex].row.add_style_class_name('selected');
    }

    open(actions) {
        this.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;

        if (!actions || actions.length === 0) {
            this._isOpen = false;
            this.visible = false;
            return;
        }

        const header = new St.Label({
            style_class: 'spotlight-action-panel-header',
            text: _('Actions'),
        });
        this.add_child(header);

        for (let i = 0; i < actions.length; i++) {
            const action = actions[i];
            const row = new St.Button({
                style_class: action.destructive
                    ? 'spotlight-action-row destructive'
                    : 'spotlight-action-row',
                reactive: true,
                can_focus: false,
                x_expand: true,
            });
            const hbox = new St.BoxLayout({
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (action.iconName) {
                hbox.add_child(new St.Icon({
                    style_class: 'spotlight-action-row-icon',
                    icon_name: action.iconName,
                    icon_size: 15,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            hbox.add_child(new St.Label({
                style_class: 'spotlight-action-row-label',
                text: _(action.label),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            if (action.shortcut?.length) {
                const kbdGroup = new St.BoxLayout({
                    style_class: 'spotlight-kbd-group',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                for (const keyLabel of action.shortcut) {
                    kbdGroup.add_child(new St.Label({
                        style_class: 'spotlight-kbd',
                        text: keyLabel,
                        y_align: Clutter.ActorAlign.CENTER,
                    }));
                }
                hbox.add_child(kbdGroup);
            }
            row.set_child(hbox);
            row.connect('clicked', () => {
                this.close();
                action.run?.();
            });
            row.connect('enter-event', () => {
                this._selectIndex(i);
                return Clutter.EVENT_PROPAGATE;
            });
            this.add_child(row);
            this._items.push({action, row});
        }

        this._isOpen = true;
        this.visible = true;
        this._selectIndex(0);
    }

    moveSelection(delta) {
        if (!this._isOpen || this._items.length === 0)
            return;
        this._selectIndex(this._selectedIndex + delta);
    }

    activateSelected() {
        if (!this._isOpen || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return false;
        const {action} = this._items[this._selectedIndex];
        this.close();
        action.run?.();
        return true;
    }

    close() {
        this.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
        this._isOpen = false;
        this.visible = false;
    }
});
