// Spotlight: Raycast-style split hero inline calculator card
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

export const CalculatorCard = GObject.registerClass(
class CalculatorCard extends St.Button {
    _init({onActivate}) {
        super._init({
            style_class: 'spotlight-calc-card',
            reactive: true,
            can_focus: false,
            x_expand: true,
            visible: false,
        });

        this._onActivate = onActivate;
        this._result = null;
        this._explicit = false;
        this._active = false;

        this._row = new St.BoxLayout({
            style_class: 'spotlight-calc-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Left column: expression + kind pill
        this._leftBox = new St.BoxLayout({
            style_class: 'spotlight-calc-col',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._leftBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;

        this._exprLabel = new St.Label({
            style_class: 'spotlight-calc-expr',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._exprLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._leftBox.add_child(this._exprLabel);

        this._metaLabel = new St.Label({
            style_class: 'spotlight-calc-meta',
            text: _('Expression'),
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._leftBox.add_child(this._metaLabel);

        this._row.add_child(this._leftBox);

        // Center divider arrow
        this._arrowLabel = new St.Label({
            style_class: 'spotlight-calc-arrow',
            text: '→',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._row.add_child(this._arrowLabel);

        // Right column: hero result + copy hint pill
        this._rightBox = new St.BoxLayout({
            style_class: 'spotlight-calc-col',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._rightBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;

        this._resultLabel = new St.Label({
            style_class: 'spotlight-calc-result',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._resultLabel.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        this._rightBox.add_child(this._resultLabel);

        this._actionLabel = new St.Label({
            style_class: 'spotlight-calc-action',
            text: _('↵ Enter to copy'),
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._rightBox.add_child(this._actionLabel);

        this._row.add_child(this._rightBox);

        this.set_child(this._row);

        this.connect('clicked', () => {
            if (this._result && this._onActivate)
                this._onActivate(this._result);
        });
    }

    get isActive() {
        return this._active;
    }

    get isExplicit() {
        return this._explicit;
    }

    get result() {
        return this._result;
    }

    showResult(result, {explicit = false} = {}) {
        this._result = result;
        this._explicit = explicit;
        this._active = true;
        this.remove_style_class_name('spotlight-calc-empty');
        this._exprLabel.text = result.expression;
        this._metaLabel.text = result.kind === 'conversion'
            ? _('Conversion')
            : _('Expression');
        this._resultLabel.text = result.formatted;
        this._arrowLabel.visible = true;
        this._rightBox.visible = true;
        this.visible = true;
    }

    showEmptyPrompt(message) {
        this._result = null;
        this._explicit = true;
        this._active = true;
        this.add_style_class_name('spotlight-calc-empty');
        this._exprLabel.text = _(message);
        this._metaLabel.text = 'e.g. =5+5 · =200+19% · =15% of 240 · =32px to rem';
        this._arrowLabel.visible = false;
        this._rightBox.visible = false;
        this.visible = true;
    }

    hideAndClear() {
        this._result = null;
        this._explicit = false;
        this._active = false;
        this.visible = false;
    }
});
