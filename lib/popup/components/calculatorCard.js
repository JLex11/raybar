// Spotlight: inline calculator result card widget
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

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

        const hbox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const icon = new St.Icon({
            style_class: 'spotlight-calc-icon',
            icon_name: 'accessories-calculator-symbolic',
            icon_size: 24,
            y_align: Clutter.ActorAlign.CENTER,
        });
        hbox.add_child(icon);

        const leftBox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        leftBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;

        this._exprLabel = new St.Label({
            style_class: 'spotlight-calc-expr',
            x_expand: true,
        });
        this._exprLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        leftBox.add_child(this._exprLabel);

        this._hintLabel = new St.Label({
            style_class: 'spotlight-calc-hint',
            text: 'Enter to copy',
            x_expand: true,
        });
        leftBox.add_child(this._hintLabel);

        hbox.add_child(leftBox);

        this._resultLabel = new St.Label({
            style_class: 'spotlight-calc-result',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._resultLabel.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        hbox.add_child(this._resultLabel);

        this.set_child(hbox);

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
        this._hintLabel.text = result.kind === 'conversion'
            ? 'Conversion · Enter to copy'
            : 'Calculator · Enter to copy';
        this._resultLabel.text = result.formatted;
        this._resultLabel.visible = true;
        this.visible = true;
    }

    showEmptyPrompt(message) {
        this._result = null;
        this._explicit = true;
        this._active = true;
        this.add_style_class_name('spotlight-calc-empty');
        this._exprLabel.text = message;
        this._hintLabel.text = 'e.g. =5+5, =200+19%, =15% of 240, =32px to rem';
        this._resultLabel.text = '';
        this._resultLabel.visible = false;
        this.visible = true;
    }

    hideAndClear() {
        this._result = null;
        this._explicit = false;
        this._active = false;
        this.visible = false;
    }
});
