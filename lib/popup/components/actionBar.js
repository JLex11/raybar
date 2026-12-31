// Spotlight: Raycast-style contextual bottom Action Bar
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

function createKbdChips(keys) {
    const box = new St.BoxLayout({
        style_class: 'spotlight-kbd-group',
        y_align: Clutter.ActorAlign.CENTER,
    });
    for (const k of keys) {
        box.add_child(new St.Label({
            style_class: 'spotlight-kbd',
            text: k,
            y_align: Clutter.ActorAlign.CENTER,
        }));
    }
    return box;
}

export const ActionBar = GObject.registerClass(
class ActionBar extends St.BoxLayout {
    _init({onToggleActions}) {
        super._init({
            style_class: 'spotlight-action-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._onToggleActions = onToggleActions;
        this._lastStateKey = '';

        this._leftBox = new St.BoxLayout({
            style_class: 'spotlight-action-left',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusIcon = new St.Icon({
            style_class: 'spotlight-action-status-icon',
            icon_name: 'system-search-symbolic',
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusLabel = new St.Label({
            style_class: 'spotlight-action-status',
            text: 'Spotlight',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._leftBox.add_child(this._statusIcon);
        this._leftBox.add_child(this._statusLabel);
        this.add_child(this._leftBox);

        this._hintsBox = new St.BoxLayout({
            style_class: 'spotlight-action-hints',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._hintsBox);

        this._actionsBtn = new St.Button({
            style_class: 'spotlight-action-btn',
            reactive: true,
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const btnBox = new St.BoxLayout({
            style_class: 'spotlight-action-btn-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        btnBox.add_child(new St.Label({
            style_class: 'spotlight-action-btn-label',
            text: _('Actions'),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        btnBox.add_child(createKbdChips(['Ctrl', 'K']));
        this._actionsBtn.set_child(btnBox);
        this._actionsBtn.connect('clicked', () => {
            if (this._onToggleActions)
                this._onToggleActions();
        });
        this.add_child(this._actionsBtn);
    }

    update({iconName = 'system-search-symbolic', gicon = null, statusText = 'Spotlight', hints = [], showActionsButton = true}) {
        const hintKey = hints.map(h => `${h.label ?? ''}:${h.keys ? h.keys.join(',') : ''}`).join('|');
        const iconKey = gicon ? gicon.to_string() : iconName;
        const stateKey = `${iconKey}\0${statusText}\0${showActionsButton ? 1 : 0}\0${hintKey}`;
        if (stateKey === this._lastStateKey)
            return;
        this._lastStateKey = stateKey;

        if (gicon) {
            this._statusIcon.gicon = gicon;
        } else {
            this._statusIcon.gicon = null;
            this._statusIcon.icon_name = iconName;
        }
        this._statusLabel.text = statusText;
        this._hintsBox.destroy_all_children();

        for (let i = 0; i < hints.length; i++) {
            const hint = hints[i];
            const item = new St.BoxLayout({
                style_class: 'spotlight-action-hint',
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (hint.label) {
                item.add_child(new St.Label({
                    style_class: 'spotlight-action-hint-label',
                    text: _(hint.label),
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            if (hint.keys?.length)
                item.add_child(createKbdChips(hint.keys));
            this._hintsBox.add_child(item);
        }

        this._actionsBtn.visible = showActionsButton;
    }
});
