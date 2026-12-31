// Spotlight: a compact launcher for GNOME Shell
// SPDX-License-Identifier: GPL-3.0-or-later
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {SpotlightPopup} from './lib/popup/widget/spotlightPopup.js';
import {KeybindingManager} from './lib/core/keybinding.js';

// Entry point. Keeping enable and disable adjacent makes the cleanup symmetry obvious at a glance.
export default class SpotlightExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._popup = new SpotlightPopup(this._settings, this.path);
        // Steal the overview search widgets permanently. The overview search stays gone
        // for as long as Spotlight is loaded, which is the whole point of the extension.
        this._popup.stealOverviewSearch();
        this._settings.connectObject('changed::clipboard-enabled', () => this._syncClipboard(), this);
        this._syncClipboard();
        this._keybindingManager = new KeybindingManager();
        this._keybindingManager.enable();
        const shortcuts = this._settings.get_strv('toggle-shortcut');
        const accelerator = shortcuts.length > 0 ? shortcuts[0] : '<Control>space';
        if (shortcuts.length === 0)
            this._settings.set_strv('toggle-shortcut', [accelerator]);
        this._grabShortcut(accelerator);
        this._settings.connectObject('changed::toggle-shortcut', () => {
            this._keybindingManager.unlisten();
            const arr = this._settings.get_strv('toggle-shortcut');
            if (arr.length > 0)
                this._grabShortcut(arr[0]);
        }, this);
    }
    disable() {
        this._stopClipboard();
        this._settings.disconnectObject(this);
        this._keybindingManager.disable();
        this._keybindingManager = null;
        // Close synchronously before returning search widgets so disable() never
        // dereferences cleared stealer state (e.g. Lock action with popup open).
        this._popup._syncClose();
        this._popup.returnOverviewSearch();
        this._popup.destroy();
        this._popup = null;
        this._settings = null;
    }

    _grabShortcut(accelerator) {
        this._keybindingManager.listenFor(accelerator, () => {
            if (this._clipboard?.clipboardDialog?.opened)
                this._clipboard.clipboardDialog.close();
            else if (this._popup._visible || this._popup._opening)
                this._popup.close();
            else
                this._popup.open();
        });
    }

    _stopClipboard() {
        this._clipboardLoad = null;
        this._popup.setClipboardDialog(null);
        if (this._clipboard) {
            this._clipboard.disable();
            this._clipboardClosed = this._clipboard.closed;
        }
        this._clipboard = null;
    }

    async _syncClipboard() {
        if (!this._settings.get_boolean('clipboard-enabled')) {
            this._stopClipboard();
            return;
        }
        if (this._clipboardLoad)
            return;
        const load = import('./clipboard/service.js');
        this._clipboardLoad = load;
        try {
            const [{default: ClipboardService}] = await Promise.all([load, this._clipboardClosed]);
            if (this._clipboardLoad !== load)
                return;
            this._clipboard = new ClipboardService(this.metadata);
            this._clipboard.enable();
            this._popup.setClipboardDialog(this._clipboard.clipboardDialog);
        } catch (error) {
            if (this._clipboardLoad === load)
                this._stopClipboard();
            console.error('Failed to start clipboard integration', error);
        }
    }
}
