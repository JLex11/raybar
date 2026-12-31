// Spotlight: keybinding manager
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

// Grab keys through Mutter directly instead of GSettings. addKeybinding can fail
// silently when the schema is not ready at enable time, this approach avoids that.
export class KeybindingManager {
    enable(callback) {
        this._binding = null;
        global.display.connectObject('accelerator-activated', (_, action) => {
            if (action === this._binding?.action)
                callback();
        }, this);
    }

    disable() {
        this.unlisten();
        global.display.disconnectObject(this);
    }

    get accelerator() {
        return this._binding?.accelerator;
    }

    listenFor(accelerator) {
        if (accelerator === this.accelerator)
            return true;

        // A conflict must leave the working shortcut registered.
        const action = global.display.grab_accelerator(accelerator, 0);
        if (action === Meta.KeyBindingAction.NONE)
            return false;

        this.unlisten();
        const name = Meta.external_binding_name_for_action(action);
        Main.wm.allowKeybinding(name, Shell.ActionMode.ALL);
        this._binding = {name, accelerator, action};
        return true;
    }

    unlisten() {
        if (!this._binding)
            return;
        Main.wm.allowKeybinding(this._binding.name, Shell.ActionMode.NONE);
        global.display.ungrab_accelerator(this._binding.action);
        this._binding = null;
    }
}
