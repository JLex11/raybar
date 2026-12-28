// Spotlight: Raycast-style empty-state Home View (Quick Modes + Recent Searches)
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const QUICK_MODES = [
    {
        iconName: 'focus-windows-symbolic',
        title: 'Switch Windows',
        subtitle: 'Jump to open windows across monitors',
        prefix: '.',
        query: '.',
    },
    {
        iconName: 'utilities-terminal-symbolic',
        title: 'Commands',
        subtitle: 'System actions and window tiling',
        prefix: '>',
        query: '>',
    },
    {
        iconName: 'folder-code-symbolic',
        title: 'Projects',
        subtitle: 'Open repositories in ~/Proyectos',
        prefix: 'p',
        query: 'p ',
    },
    {
        iconName: 'accessories-calculator-symbolic',
        title: 'Calculator & Dev Utils',
        subtitle: 'Math, units, uuid, base64, colors',
        prefix: '=',
        query: '=',
    },
    {
        iconName: 'web-browser-symbolic',
        title: 'Google Search',
        subtitle: 'Search the web directly',
        prefix: 'g',
        query: 'g ',
    },
    {
        iconName: 'chat-message-new-symbolic',
        title: 'Ask AI',
        subtitle: 'Chat inline with agy, opencode, or codex',
        prefix: '?',
        query: '? ',
    },
];

export const HomeView = GObject.registerClass(
class HomeView extends St.BoxLayout {
    _init({onSelectQuery}) {
        super._init({
            style_class: 'spotlight-home-view',
            x_expand: true,
            visible: false,
        });
        this.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this._onSelectQuery = onSelectQuery;
        this._active = false;
        this._items = [];
        this._selectedIndex = -1;
    }

    get isActive() {
        return this._active;
    }

    get selectedIndex() {
        return this._selectedIndex;
    }

    _selectIndex(index) {
        if (this._selectedIndex >= 0 && this._selectedIndex < this._items.length)
            this._items[this._selectedIndex].row.remove_style_class_name('selected');

        if (this._items.length === 0 || index < 0) {
            this._selectedIndex = -1;
            return;
        }

        const clamped = ((index % this._items.length) + this._items.length) % this._items.length;
        this._selectedIndex = clamped;
        this._items[this._selectedIndex].row.add_style_class_name('selected');
    }

    _createRow({iconName, title, subtitle, prefix, query, flatIndex, quickKeysEnabled}) {
        const row = new St.Button({
            style_class: 'spotlight-home-row',
            reactive: true,
            can_focus: false,
            x_expand: true,
        });
        const hbox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        hbox.add_child(new St.Icon({
            style_class: 'spotlight-home-icon',
            icon_name: iconName,
            icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const textBox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleLabel = new St.Label({
            style_class: 'spotlight-home-title',
            text: title,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(titleLabel);
        if (subtitle) {
            const subLabel = new St.Label({
                style_class: 'spotlight-home-subtitle',
                text: subtitle,
                y_align: Clutter.ActorAlign.CENTER,
            });
            subLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textBox.add_child(subLabel);
        }
        hbox.add_child(textBox);

        if (prefix) {
            hbox.add_child(new St.Label({
                style_class: 'spotlight-kbd spotlight-home-prefix',
                text: prefix,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        if (quickKeysEnabled && flatIndex < 9) {
            hbox.add_child(new St.Label({
                style_class: 'spotlight-quick-key',
                text: String(flatIndex + 1),
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        row.set_child(hbox);
        row.connect('clicked', () => {
            if (this._onSelectQuery)
                this._onSelectQuery(query);
        });
        row.connect('enter-event', () => {
            this._selectIndex(flatIndex);
            return Clutter.EVENT_PROPAGATE;
        });

        return row;
    }

    update({history = [], quickKeysEnabled = true} = {}) {
        this.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
        this._active = true;
        this.visible = true;

        let flatIndex = 0;

        this.add_child(new St.Label({
            style_class: 'spotlight-home-section first',
            text: 'Quick Modes',
        }));

        for (const mode of QUICK_MODES) {
            const row = this._createRow({
                iconName: mode.iconName,
                title: mode.title,
                subtitle: mode.subtitle,
                prefix: mode.prefix,
                query: mode.query,
                flatIndex,
                quickKeysEnabled,
            });
            this.add_child(row);
            this._items.push({query: mode.query, row});
            flatIndex++;
        }

        const recent = history.slice(0, 4);
        if (recent.length > 0) {
            this.add_child(new St.Label({
                style_class: 'spotlight-home-section',
                text: 'Recent Searches',
            }));
            for (const q of recent) {
                const row = this._createRow({
                    iconName: 'document-open-recent-symbolic',
                    title: q,
                    subtitle: null,
                    prefix: null,
                    query: q,
                    flatIndex,
                    quickKeysEnabled,
                });
                this.add_child(row);
                this._items.push({query: q, row});
                flatIndex++;
            }
        }
    }

    moveSelection(delta) {
        if (!this._active || this._items.length === 0)
            return;
        if (this._selectedIndex === -1 && delta > 0) {
            this._selectIndex(0);
            return;
        }
        if (this._selectedIndex === 0 && delta < 0) {
            this._selectIndex(-1);
            return;
        }
        this._selectIndex(this._selectedIndex + delta);
    }

    activateSelected() {
        if (!this._active || this._selectedIndex < 0 || this._selectedIndex >= this._items.length)
            return false;
        this._onSelectQuery?.(this._items[this._selectedIndex].query);
        return true;
    }

    activateIndex(index) {
        if (!this._active || index < 0 || index >= this._items.length)
            return false;
        this._onSelectQuery?.(this._items[index].query);
        return true;
    }

    hideAndClear() {
        this.destroy_all_children();
        this._items = [];
        this._selectedIndex = -1;
        this._active = false;
        this.visible = false;
    }
});
