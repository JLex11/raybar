// Spotlight: overview search borrowing and restoration
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';

// Encapsulates borrowing the overview search widgets only while the popup is
// open, keeping them attached to the overview when closed so GNOME Shell 51's
// overview layout never allocates detached actors.
export class OverviewSearchStealer {
    constructor(popup) {
        this._popup = popup;
        this._entry = null;
        this._entryParent = null;
        this._search = null;
        this._searchParent = null;
        this._searchResults = null;
        this._originalActivateDefault = null;
        this._originalActivate = null;
        this._overviewKeyCaptureId = 0;
    }

    get entry() {
        return this._entry;
    }

    get search() {
        return this._search;
    }

    get searchResults() {
        return this._searchResults;
    }

    steal() {
        if (this._entry)
            return;

        // Override the overview toggle so pressing Super while Spotlight is open closes it.
        if (!Main.overview._originalToggle) {
            Main.overview._originalToggle = Main.overview.toggle;
            Main.overview.toggle = () => {
                if (this._popup._visible || this._popup._opening) {
                    if (!this._popup.get_parent() || !this._popup.visible) {
                        this._popup._syncClose();
                        Main.overview._originalToggle();
                    } else {
                        this._popup.close();
                    }
                } else {
                    Main.overview._originalToggle();
                }
            };
        }

        // Record references without detaching them from the overview yet.
        this._entry = Main.overview.searchEntry;
        this._entryParent = this._entry.get_parent();

        this._search = Main.overview.searchController;
        this._searchResults = this._search._searchResults;
        this._searchParent = this._search.get_parent();

        // Close the popup before activation runs when Spotlight is open.
        this._originalActivateDefault = this._searchResults.activateDefault;
        this._searchResults.activateDefault = () => {
            if (this._popup._visible) {
                this._popup.recordSearchHistory?.();
                this._popup.close();
            }
            this._originalActivateDefault.call(this._searchResults);
        };

        // Covers Tab-selected specific providers like web search.
        if (this._searchResults.activate) {
            this._originalActivate = this._searchResults.activate;
            this._searchResults.activate = (...args) => {
                if (this._popup._visible) {
                    this._popup.recordSearchHistory?.();
                    this._popup.close();
                }
                this._originalActivate.call(this._searchResults, ...args);
            };
        }

        // Prevent the controller from cancelling itself only while Spotlight is open.
        if (!this._search._originalSearchCancelled) {
            this._search._originalSearchCancelled = this._search._searchCancelled;
            this._search._searchCancelled = (...args) => {
                if (this._popup._visible)
                    return;
                this._search._originalSearchCancelled.apply(this._search, args);
            };
        }

        // Guard reset() so vfunc_unmap() never wipes the entry text or drops key focus
        // while Spotlight hides GNOME's SearchController behind a custom view.
        if (!this._search._originalReset && typeof this._search.reset === 'function') {
            this._search._originalReset = this._search.reset;
            this._search.reset = (...args) => {
                if (this._popup._visible || this._popup._opening)
                    return;
                this._search._originalReset.apply(this._search, args);
            };
        }

        // Keep GNOME's SearchController inactive while a Spotlight custom view owns the query.
        if (!this._search._originalSetSearchActive && typeof this._search._setSearchActive === 'function') {
            this._search._originalSetSearchActive = this._search._setSearchActive;
            this._search._setSearchActive = active => {
                if ((this._popup._visible || this._popup._opening) && this._popup._isCustomViewQuery?.())
                    return this._search._originalSetSearchActive.call(this._search, false);
                return this._search._originalSetSearchActive.call(this._search, active);
            };
        }
    }

    attachToPopup(entryContainer, resultsContainer = entryContainer) {
        if (!this._entry || !this._search || !entryContainer || !resultsContainer)
            return;

        // Forward printable keys only while Spotlight is open so we never cross
        // C->JS on every desktop event while closed.
        if (this._overviewKeyCaptureId === 0) {
            this._overviewKeyCaptureId = global.stage.connect(
                'captured-event',
                (actor, event) => {
                    if (!this._popup._visible)
                        return Clutter.EVENT_PROPAGATE;
                    if (event.type() !== Clutter.EventType.KEY_PRESS)
                        return Clutter.EVENT_PROPAGATE;
                    if (!Main.overview.visible)
                        return Clutter.EVENT_PROPAGATE;
                    const unicode = Clutter.keysym_to_unicode(event.get_key_symbol());
                    if (unicode >= 0x20 && this._entry) {
                        this._entry.event(event);
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                },
            );
        }

        this._entry.add_style_class_name('spotlight-entry-stolen');
        // Setting transparent inline styles keeps the Overview background from
        // flashing for a frame before St restyles the entry under its new parent.
        this._entry.set_style(
            'background-color: transparent;' +
            'background-gradient-start: transparent;' +
            'background-gradient-end: transparent;' +
            'border: none; box-shadow: none;');
        if (this._entry.get_parent() !== entryContainer) {
            if (this._entry.get_parent())
                this._entry.get_parent().remove_child(this._entry);
            entryContainer.add_child(this._entry);
        }
        this._entry.visible = true;

        if (this._search.get_parent() !== resultsContainer) {
            if (this._search.get_parent())
                this._search.get_parent().remove_child(this._search);
            resultsContainer.add_child(this._search);
        }
    }

    returnToOverview() {
        if (this._overviewKeyCaptureId !== 0) {
            global.stage.disconnect(this._overviewKeyCaptureId);
            this._overviewKeyCaptureId = 0;
        }

        if (this._entry) {
            this._entry.remove_style_class_name('spotlight-entry-stolen');
            this._entry.set_style(null);
            if (this._entryParent && this._entry.get_parent() !== this._entryParent) {
                if (this._entry.get_parent())
                    this._entry.get_parent().remove_child(this._entry);
                this._entryParent.add_child(this._entry);
            }
            this._entry.visible = true;
        }

        if (this._search) {
            if (this._search._text && this._search._text.set_text)
                this._search._text.set_text('');
            this._search.hide();
            if (this._searchParent && this._search.get_parent() !== this._searchParent) {
                if (this._search.get_parent())
                    this._search.get_parent().remove_child(this._search);
                this._searchParent.add_child(this._search);
            }
        }
    }

    restore() {
        this.returnToOverview();

        if (this._search) {
            if (this._search._originalSearchCancelled) {
                this._search._searchCancelled = this._search._originalSearchCancelled;
                this._search._originalSearchCancelled = null;
            }
            if (this._search._originalReset) {
                this._search.reset = this._search._originalReset;
                this._search._originalReset = null;
            }
            if (this._search._originalSetSearchActive) {
                this._search._setSearchActive = this._search._originalSetSearchActive;
                this._search._originalSetSearchActive = null;
            }
            if (this._originalActivateDefault) {
                this._searchResults.activateDefault = this._originalActivateDefault;
                this._originalActivateDefault = null;
            }
            if (this._originalActivate) {
                this._searchResults.activate = this._originalActivate;
                this._originalActivate = null;
            }
            this._search = null;
            this._searchParent = null;
            this._searchResults = null;
        }

        this._entry = null;
        this._entryParent = null;

        if (Main.overview._originalToggle) {
            Main.overview.toggle = Main.overview._originalToggle;
            Main.overview._originalToggle = null;
        }

        if (this._overviewKeyCaptureId !== 0) {
            global.stage.disconnect(this._overviewKeyCaptureId);
            this._overviewKeyCaptureId = 0;
        }
    }
}
