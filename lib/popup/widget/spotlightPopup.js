// Spotlight: popup widget and lifecycle orchestration
// SPDX-License-Identifier: GPL-3.0-or-later
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import {PopupBackdrop} from '../components/backdrop.js';
import {SpotlightCornerClipEffect} from '../components/cornerClipEffect.js';
import {PopupPositioner} from '../components/positioner.js';
import {CalculatorCard} from '../components/calculatorCard.js';
import {WindowSwitcherView} from '../components/windowSwitcher.js';
import {evaluateExpression} from '../../calculator/evaluator.js';
import {OverviewSearchStealer} from '../../overview/searchStealer.js';
import {ThumbnailEnhancer} from '../../overview/thumbnails.js';
import {WindowSearchProvider} from '../../windows/windowSearchProvider.js';
import {installCloseDefense, uninstallCloseDefense} from '../behavior/defense.js';
import {applyAppearance} from '../behavior/theme.js';
import {clearQuickKeyBadges, updateQuickKeyBadges} from '../behavior/quickKeys.js';
import {SearchHistoryManager} from '../behavior/searchHistory.js';
import {scheduleIdle, cancelIdle, trackTextVisibility} from '../behavior/lifecycle.js';
import {connectGlobalSignals, disconnectGlobalSignals} from '../behavior/signals.js';

export const SpotlightPopup = GObject.registerClass(
class SpotlightPopup extends St.Widget {
    _init(settings) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._settings = settings;
        this._backdrop = null;
        this._positioner = new PopupPositioner(this);
        this._ifaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._visible = false;
        this._openIdleId = 0;
        this._closeIdleId = 0;
        this._heightAnimIdleId = 0;
        this._quickKeysIdleId = 0;
        this._quickKeyBadges = new Set();
        this._opening = false;
        this._closing = false;
        this._openGraceUntil = 0;
        this._unredirectDisabled = false;
        this._textChangedEventId = 0;

        this._blurBackground = new St.Widget({
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._blurEffect = new Shell.BlurEffect({
            radius: 36,
            brightness: 0.95,
            mode: Shell.BlurMode.BACKGROUND,
        });
        this._cornerEffect = new SpotlightCornerClipEffect();
        this._blurBackground.add_effect(this._blurEffect);
        this._blurBackground.add_effect(this._cornerEffect);
        this._blurBackground.connectObject('notify::allocation', () => {
            if (!this._blurBackground || !this._cornerEffect || !this._content)
                return;
            if (!this._visible && !this._opening && !this.visible)
                return;
            const [w, h] = this._blurBackground.get_size();
            if (w <= 0 || h <= 0)
                return;
            const themeNode = this._content.get_theme_node();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const radius = themeNode
                ? themeNode.get_border_radius(St.Corner.TOPLEFT)
                : (this._settings?.get_int('corner-radius') ?? 18) * scale;
            this._cornerEffect.update(w, h, Math.max(0, radius));
        }, this);
        this.add_child(this._blurBackground);

        this._content = new St.BoxLayout({
            style_class: 'spotlight-container',
            width: this._settings.get_int('popup-width'),
            clip_to_allocation: true,
        });
        // Newer shells removed St.BoxLayout.vertical and older ones lack its
        // orientation property, but the layout manager has orientation on all.
        this._content.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this.add_child(this._content);

        this._stealer = new OverviewSearchStealer(this);
        this._thumbnailEnhancer = new ThumbnailEnhancer();
        this._searchHistory = new SearchHistoryManager(this._settings);
        this._windowSearchProvider = new WindowSearchProvider();
        this._windowProviderRegistered = false;
        this._windowSwitcher = new WindowSwitcherView({
            onActivate: win => this._activateWindow(win),
            onRefresh: () => this._refreshWindowSwitcher(),
        });
        this._calculatorCard = new CalculatorCard({
            onActivate: result => this._copyCalcResult(result),
        });
        this._content.add_child(this._calculatorCard);
        this._content.add_child(this._windowSwitcher);
        this._inlineCalcLabel = new St.Label({
            style_class: 'spotlight-inline-calc',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            reactive: false,
            visible: false,
        });
        this.add_child(this._inlineCalcLabel);
        connectGlobalSignals(this, this._settings, this._ifaceSettings);
    }

    _syncWindowSearchProvider() {
        const searchResults = Main.overview.searchController?._searchResults;
        const shouldEnable = this._settings?.get_boolean('window-switcher-enabled') ?? false;
        if (shouldEnable && !this._windowProviderRegistered) {
            if (Main.overview.searchController?.addProvider) {
                Main.overview.searchController.addProvider(this._windowSearchProvider);
                this._windowProviderRegistered = true;
            } else if (searchResults?._registerProvider) {
                searchResults._registerProvider(this._windowSearchProvider);
                this._windowProviderRegistered = true;
            }
        } else if (!shouldEnable && this._windowProviderRegistered) {
            this._unregisterWindowSearchProvider();
        }
    }

    _unregisterWindowSearchProvider() {
        if (!this._windowProviderRegistered)
            return;
        const searchResults = Main.overview.searchController?._searchResults;
        if (Main.overview.searchController?.removeProvider)
            Main.overview.searchController.removeProvider(this._windowSearchProvider);
        else if (searchResults?._unregisterProvider)
            searchResults._unregisterProvider(this._windowSearchProvider);
        this._windowProviderRegistered = false;
    }

    stealOverviewSearch() {
        this._stealer.steal();
        this._thumbnailEnhancer.apply();
        this._syncWindowSearchProvider();
    }

    returnOverviewSearch() {
        this._unregisterWindowSearchProvider();
        this._stealer.restore();
        this._thumbnailEnhancer.revert();
    }

    _inOpenGrace() {
        return this._opening || GLib.get_monotonic_time() < this._openGraceUntil;
    }

    _setUnredirectDisabled(disabled) {
        if (disabled === this._unredirectDisabled)
            return;
        if (global.compositor?.disable_unredirect && global.compositor?.enable_unredirect) {
            if (disabled)
                global.compositor.disable_unredirect();
            else
                global.compositor.enable_unredirect();
            this._unredirectDisabled = disabled;
        }
    }

    open() {
        if (this._visible || this._opening || this._openIdleId !== 0)
            return;
        if (!this._stealer.entry || !this._stealer.search)
            return;
        cancelIdle(this, '_closeIdleId');
        this._opening = true;
        scheduleIdle(this, '_openIdleId', () => this._doOpen());
    }

    _doOpen() {
        this._opening = false;
        this._closing = false;
        this._searchHistory?.resetCursor();
        this._openGraceUntil = GLib.get_monotonic_time() + 500000;
        const monitor = this._positioner.getTargetMonitor();
        if (Main.overview.visible)
            Main.overview.hide();

        // Prevent Mutter from unredirecting / direct-scanning out a maximized
        // Wayland window on a secondary monitor (no top panel), which hides
        // the popup whenever it stops animating.
        this._setUnredirectDisabled(true);

        const entry = this._stealer.entry;
        const search = this._stealer.search;

        this._origHintText = entry.hint_text ?? '';
        entry.hint_text = 'Spotlight Search';
        this._stealer.attachToPopup(this._content);
        if (this._calculatorCard) {
            this._calculatorCard.hideAndClear();
            this._content.set_child_above_sibling(this._calculatorCard, entry);
        }
        this._updateInlineCalc(null);
        if (this._windowSwitcher) {
            this._windowSwitcher.hideAndClear();
            this._content.set_child_above_sibling(this._windowSwitcher, null);
        }

        applyAppearance(this, this._settings, this._ifaceSettings);

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }
        this._backdrop = new PopupBackdrop(() => this.close(), monitor);
        this._backdrop.show();

        if (this.get_parent())
            Main.layoutManager.removeChrome(this);
        Main.layoutManager.addChrome(this);
        if (this._backdrop?._actor && this.get_parent() === this._backdrop._actor.get_parent())
            this.get_parent().set_child_above_sibling(this, this._backdrop._actor);

        this._content.height = -1;
        this._positioner.showCentered(() => entry.grab_key_focus());

        search._text.set_text('');
        search.visible = false;

        if (!this._textChangedEventId)
            this._textChangedEventId = trackTextVisibility(search, text => this._handleTextChanged(text));

        this._connectSectionSeparators(search);
        installCloseDefense(this, search, entry);
        this._visible = true;
    }

    close() {
        if ((!this._visible && !this._opening) || this._closeIdleId !== 0)
            return;
        cancelIdle(this, '_openIdleId');
        this._opening = false;
        scheduleIdle(this, '_closeIdleId', () => this._doClose());
    }

    _doClose(immediate = false) {
        this._positioner.stop();
        this._openGraceUntil = 0;
        cancelIdle(this, '_heightAnimIdleId');
        cancelIdle(this, '_quickKeysIdleId');
        if (this._content) {
            this._content.remove_transition('height');
            this._content.height = -1;
        }
        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }

        uninstallCloseDefense(this, this._stealer.search);
        this._disconnectSectionSeparators(this._stealer.search);

        if (this._textChangedEventId) {
            this._stealer.search?._text?.disconnect(this._textChangedEventId);
            this._textChangedEventId = 0;
        }

        const entry = this._stealer.entry;
        const finishTeardown = () => {
            this._closing = false;
            this._searchHistory?.resetCursor();
            clearQuickKeyBadges(this);
            this._calculatorCard?.hideAndClear();
            this._updateInlineCalc(null);
            this._windowSwitcher?.hideAndClear();
            if (entry && this._origHintText !== undefined)
                entry.hint_text = this._origHintText;
            this._stealer.returnToOverview();
            if (this.get_parent())
                Main.layoutManager.removeChrome(this);
            if (!this._visible && !this._opening)
                this._setUnredirectDisabled(false);
        };

        this._visible = false;
        if (immediate) {
            this.remove_transition('opacity');
            this.remove_transition('scale-x');
            this.remove_transition('scale-y');
            this.hide();
            this.opacity = 255;
            this.scale_x = 1.0;
            this.scale_y = 1.0;
            finishTeardown();
            return;
        }

        // Wait until the fade completes before returning contents so the box
        // does not collapse to its minimum height for a frame.
        this._closing = true;
        this._animateClose(() => {
            // Leave contents intact if a reopen landed during the close fade.
            if (this._visible || this._opening)
                return;
            finishTeardown();
        });
    }

    _connectSectionSeparators(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        for (const child of resultsContent.get_children())
            child.connectObject('notify::visible', () => this._updateLastSeparator(search), this);
        resultsContent.connectObject('child-added', (container, child) => {
            child.connectObject('notify::visible', () => this._updateLastSeparator(search), this);
            this._updateLastSeparator(search);
        }, this);
        this._updateLastSeparator(search);
    }

    _disconnectSectionSeparators(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        resultsContent.disconnectObject(this);
        for (const child of resultsContent.get_children()) {
            child.disconnectObject(this);
            const sep = child.get_children?.().find(c => c.has_style_class_name?.('search-section-separator'));
            if (sep)
                sep.remove_style_class_name('spotlight-last-separator');
        }
    }

    _updateLastSeparator(search) {
        const resultsContent = search?._searchResults?._content;
        if (!resultsContent)
            return;
        const children = resultsContent.get_children();
        let lastVisible = null;
        for (const child of children) {
            if (child.visible)
                lastVisible = child;
        }
        for (const child of children) {
            const sep = child.get_children?.().find(c => c.has_style_class_name?.('search-section-separator'));
            if (!sep)
                continue;
            if (child === lastVisible)
                sep.add_style_class_name('spotlight-last-separator');
            else
                sep.remove_style_class_name('spotlight-last-separator');
        }
        this._scheduleQuickKeysRefresh();
    }

    recordSearchHistory() {
        const text = this._stealer?.search?._text?.get_text() ?? '';
        this._searchHistory?.record(text);
    }

    _updateInlineCalc(result) {
        if (!this._inlineCalcLabel)
            return;
        if (result?.formatted) {
            this._inlineCalcLabel.text = `= ${result.formatted}`;
            this._inlineCalcLabel.visible = true;
        } else {
            this._inlineCalcLabel.text = '';
            this._inlineCalcLabel.visible = false;
        }
    }

    _copyCalcResult(result) {
        if (!result?.copyText)
            return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, result.copyText);
        this.recordSearchHistory();
        this.close();
    }

    _handleTextChanged(text) {
        if (!this._searchHistory?.isApplying)
            this._searchHistory?.resetCursor();
        const switcherEnabled = this._settings?.get_boolean('window-switcher-enabled') ?? false;
        if (switcherEnabled && text.startsWith('.')) {
            this._calculatorCard?.hideAndClear();
            this._updateInlineCalc(null);
            clearQuickKeyBadges(this);
            if (this._windowSwitcher) {
                this._windowSwitcher.update(text.slice(1).trim(), {
                    groupByMonitor: this._settings.get_boolean('window-switcher-group-by-monitor'),
                    quickKeysEnabled: this._settings.get_boolean('quick-keys-enabled'),
                });
            }
            this._scheduleHeightAnimation();
            return false;
        }
        if (this._windowSwitcher?.isActive)
            this._windowSwitcher.hideAndClear();

        const calcEnabled = this._settings?.get_boolean('calculator-enabled') ?? false;
        if (calcEnabled && text.startsWith('=')) {
            clearQuickKeyBadges(this);
            const expr = text.slice(1).trim();
            if (!expr) {
                this._calculatorCard?.showEmptyPrompt('Type a calculation or conversion');
                this._updateInlineCalc(null);
            } else {
                const res = evaluateExpression(expr, {explicit: true});
                if (res) {
                    this._calculatorCard?.showResult(res, {explicit: true});
                    this._updateInlineCalc(res);
                } else {
                    this._calculatorCard?.showEmptyPrompt('Invalid expression');
                    this._updateInlineCalc(null);
                }
            }
            this._scheduleHeightAnimation();
            return false;
        }

        if (calcEnabled && text.trim().length > 0) {
            const res = evaluateExpression(text, {explicit: false});
            if (res) {
                this._calculatorCard?.showResult(res, {explicit: false});
                this._updateInlineCalc(res);
            } else {
                this._calculatorCard?.hideAndClear();
                this._updateInlineCalc(null);
            }
        } else {
            this._calculatorCard?.hideAndClear();
            this._updateInlineCalc(null);
        }

        this._scheduleHeightAnimation();
        this._scheduleQuickKeysRefresh();
        return text.length > 0;
    }

    _refreshWindowSwitcher() {
        if (!this._visible)
            return;
        const text = this._stealer.search?._text?.get_text() ?? '';
        const showSearch = this._handleTextChanged(text);
        if (this._stealer.search)
            this._stealer.search.visible = showSearch;
    }

    _activateWindow(win) {
        this.close();
        if (win)
            Main.activateWindow(win);
    }

    _scheduleQuickKeysRefresh() {
        if (!this._visible)
            return;
        cancelIdle(this, '_quickKeysIdleId');
        this._quickKeysIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._quickKeysIdleId = 0;
            if (!this._visible)
                return GLib.SOURCE_REMOVE;
            const enabled = this._settings?.get_boolean('quick-keys-enabled') ?? false;
            updateQuickKeyBadges(this, this._stealer.search, enabled);
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleHeightAnimation() {
        if (!this._visible || !this._content)
            return;
        const stSettings = St.Settings.get();
        if (stSettings && !stSettings.enable_animations)
            return;

        cancelIdle(this, '_heightAnimIdleId');
        const currentHeight = this._content.height;
        if (currentHeight <= 0)
            return;

        this._heightAnimIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._heightAnimIdleId = 0;
            if (!this._visible || !this._content)
                return GLib.SOURCE_REMOVE;

            this._content.remove_transition('height');
            const width = this._content.width > 0
                ? this._content.width
                : this._settings.get_int('popup-width');
            this._content.height = -1;
            const [, naturalHeight] = this._content.get_preferred_height(width);
            const maxHeight = this._content.get_theme_node().get_max_height();
            const targetHeight = maxHeight > 0
                ? Math.min(naturalHeight, maxHeight)
                : naturalHeight;

            if (Math.abs(targetHeight - currentHeight) < 2) {
                this._content.height = -1;
                return GLib.SOURCE_REMOVE;
            }

            this._content.height = currentHeight;
            this._content.ease({
                height: targetHeight,
                duration: 110,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this._content)
                        this._content.height = -1;
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClose() {
        cancelIdle(this, '_openIdleId');
        cancelIdle(this, '_closeIdleId');
        this._opening = false;
        if (this._visible || this._closing)
            this._doClose(true);
    }

    _animateClose(onComplete) {
        const stSettings = St.Settings.get();
        if (stSettings && !stSettings.enable_animations) {
            this.hide();
            this.opacity = 255;
            this.scale_x = 1.0;
            this.scale_y = 1.0;
            onComplete();
            return;
        }
        // Cancel any in-flight open animation.
        this.remove_transition('opacity');
        this.remove_transition('scale-x');
        this.remove_transition('scale-y');
        this.ease({
            opacity: 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this.hide();
                // Reset properties so the next open starts from a clean state.
                this.opacity = 255;
                this.scale_x = 1.0;
                this.scale_y = 1.0;
                onComplete();
            },
        });
    }

    destroy() {
        this._syncClose();
        this._unregisterWindowSearchProvider();
        cancelIdle(this, '_quickKeysIdleId');
        clearQuickKeyBadges(this);
        this._calculatorCard?.hideAndClear();
        this._calculatorCard = null;
        this._inlineCalcLabel = null;
        this._windowSwitcher?.hideAndClear();
        this._windowSwitcher = null;
        this._windowSearchProvider = null;
        this._searchHistory = null;
        this._setUnredirectDisabled(false);
        disconnectGlobalSignals(this);
        if (this._blurBackground) {
            this._blurBackground.disconnectObject(this);
            this._blurBackground = null;
        }
        this._blurEffect = null;
        this._cornerEffect = null;
        this._content = null;
        this._settings = null;
        super.destroy();
    }
});
