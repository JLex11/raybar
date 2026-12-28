// Spotlight: inline AI assistant view (new chat + history + Markdown conversation)
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {inlineMarkdownToPango, parseMarkdownBlocks} from '../../ai/markdown.js';
import {getProviderById} from '../../ai/providers.js';
import {detectProviders} from '../../ai/runner.js';

const RENDER_THROTTLE_MS = 35;
const PULSE_INTERVAL_MS = 350;

function configureWrappedLabel(label) {
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
}

function setMarkupSafe(label, pangoMarkup, fallbackText) {
    try {
        label.clutter_text.set_markup(pangoMarkup);
    } catch {
        label.text = fallbackText;
    }
}

function getVerticalAdjustment(scrollView) {
    if (!scrollView)
        return null;
    if (scrollView.vadjustment)
        return scrollView.vadjustment;
    if (scrollView.vscroll?.adjustment)
        return scrollView.vscroll.adjustment;
    return null;
}

function makeVerticalBox(styleClass) {
    const box = new St.BoxLayout({
        style_class: styleClass,
        x_expand: true,
    });
    box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
    return box;
}

function formatTableRow(cells, widths) {
    return cells.map((cell, idx) => {
        const w = widths[idx] ?? cell.length;
        return cell.padEnd(w, ' ');
    }).join('  ');
}

export const AiView = GObject.registerClass(
class AiView extends St.BoxLayout {
    _init({
        sessionManager,
        onRequestHeightSync,
        onActionBarUpdate,
        onCopyText,
        onSelectChat,
        onNewChat,
        onProviderChange,
        onOpenInTerminal,
        onOpenUrl,
        onSubmitAuthCode,
        modelCatalog,
        getSelectedModel,
        onModelChange,
        extensionPath = null,
    }) {
        super._init({
            style_class: 'spotlight-ai-view',
            x_expand: true,
            visible: false,
        });
        this.layout_manager.orientation = Clutter.Orientation.VERTICAL;

        this._sessionManager = sessionManager;
        this._onRequestHeightSync = onRequestHeightSync;
        this._onActionBarUpdate = onActionBarUpdate;
        this._onCopyText = onCopyText;
        this._onSelectChat = onSelectChat;
        this._onNewChat = onNewChat;
        this._onProviderChange = onProviderChange;
        this._onOpenInTerminal = onOpenInTerminal;
        this._onOpenUrl = onOpenUrl;
        this._onSubmitAuthCode = onSubmitAuthCode;
        this._modelCatalog = modelCatalog;
        this._getSelectedModel = getSelectedModel;
        this._onModelChange = onModelChange;
        this._extensionPath = extensionPath;
        this._iconCache = new Map();

        this._active = false;
        this._activeChatId = null;
        this._providerId = 'agy';
        this._quickKeysEnabled = true;
        this._historyItems = [];
        this._selectedIndex = -1;
        this._providerCache = null;
        this._unsubscribe = null;
        this._renderTimeoutId = 0;
        this._deferredActionId = 0;
        this._scrollIdleId = 0;
        this._pulseTimeoutId = 0;
        this._pulseFrame = 0;
        this._thinkingStartMs = 0;
        this._liveStatusLabel = null;
        this._liveFooterLabel = null;
        this._liveFooterBase = '';
        this._liveStatusBase = '';
        this._authEntry = null;
        this._authChatId = null;
        this._modelPickerOpen = false;
        this._modelsLoading = false;
        this._renderedChatId = null;
        this._renderedMsgCount = 0;
        this._renderedStatus = null;
        this._renderedAuthRequired = false;
        this._activeAssistantBox = null;
        this._activeAssistantHasText = false;
        this._scrollView = null;
    }

    get isActive() {
        return this._active;
    }

    get activeChatId() {
        return this._activeChatId;
    }

    get providerId() {
        return this._providerId;
    }

    get selectedIndex() {
        return this._selectedIndex;
    }

    get isInHistoryMode() {
        return this._active && this._activeChatId === null;
    }

    getLastAssistantText() {
        if (!this._activeChatId)
            return '';
        const chat = this._sessionManager?.store.get(this._activeChatId);
        if (!chat)
            return '';
        for (let i = chat.messages.length - 1; i >= 0; i--) {
            if (chat.messages[i].role === 'assistant' && chat.messages[i].text)
                return chat.messages[i].text;
        }
        return '';
    }

    getActiveChat() {
        if (!this._activeChatId)
            return null;
        return this._sessionManager?.store.get(this._activeChatId) ?? null;
    }

    getProviderGIcon(providerId) {
        const provider = getProviderById(providerId);
        if (!provider.iconFile || !this._extensionPath)
            return null;
        if (this._iconCache.has(provider.id))
            return this._iconCache.get(provider.id);
        const iconPath = GLib.build_filenamev([this._extensionPath, 'icons', provider.iconFile]);
        const file = Gio.File.new_for_path(iconPath);
        const gicon = file.query_exists(null) ? new Gio.FileIcon({file}) : null;
        this._iconCache.set(provider.id, gicon);
        return gicon;
    }

    _createProviderIcon(provider, iconSize, styleClass = 'spotlight-ai-provider-icon') {
        const gicon = this.getProviderGIcon(provider.id);
        if (gicon) {
            return new St.Icon({
                style_class: styleClass,
                gicon,
                icon_size: iconSize,
                y_align: Clutter.ActorAlign.CENTER,
            });
        }
        return new St.Icon({
            style_class: styleClass,
            icon_name: provider.iconName,
            icon_size: iconSize,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    getPendingAuthInput() {
        if (!this._authEntry || !this._authChatId)
            return null;
        const code = this._authEntry.get_text().trim();
        if (!code)
            return null;
        return {chatId: this._authChatId, code};
    }

    _ensureSubscribed() {
        if (this._unsubscribe || !this._sessionManager)
            return;
        this._unsubscribe = this._sessionManager.store.subscribe(chatId => {
            if (!this._active)
                return;
            if (this._activeChatId !== null && chatId !== null && chatId !== this._activeChatId)
                return;
            this._scheduleRender();
        });
    }

    _cancelRenderTimer() {
        if (this._renderTimeoutId) {
            GLib.source_remove(this._renderTimeoutId);
            this._renderTimeoutId = 0;
        }
    }

    _cancelScrollIdle() {
        if (this._scrollIdleId) {
            GLib.source_remove(this._scrollIdleId);
            this._scrollIdleId = 0;
        }
    }

    _cancelPulseTimer() {
        if (this._pulseTimeoutId) {
            GLib.source_remove(this._pulseTimeoutId);
            this._pulseTimeoutId = 0;
        }
    }

    _startPulseTimer(hasText) {
        this._cancelPulseTimer();
        this._pulseTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PULSE_INTERVAL_MS, () => {
            if (!this._active) {
                this._pulseTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pulseFrame = (this._pulseFrame + 1) % 3;
            const dots = '.'.repeat(this._pulseFrame + 1);
            if (this._liveStatusLabel)
                this._liveStatusLabel.text = `${this._liveStatusBase}${dots}`;
            if (this._liveFooterLabel) {
                if (!this._activeAssistantHasText && this._thinkingStartMs > 0) {
                    const secs = Math.floor((Date.now() - this._thinkingStartMs) / 1000);
                    const suffix = secs > 0 ? ` (${secs}s)` : '';
                    this._liveFooterLabel.text = `${this._liveFooterBase}${dots}${suffix}`;
                } else {
                    this._liveFooterLabel.text = `${this._liveFooterBase}${dots}`;
                }
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _cancelDeferredAction() {
        if (this._deferredActionId) {
            GLib.source_remove(this._deferredActionId);
            this._deferredActionId = 0;
        }
    }

    // Defer re-renders out of St.Button clicked emissions so GNOME Shell never
    // destroys the active actor while its signal frame is still on the stack.
    _deferAction(fn) {
        this._cancelDeferredAction();
        this._deferredActionId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._deferredActionId = 0;
            if (!this._active)
                return GLib.SOURCE_REMOVE;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleRender() {
        if (this._renderTimeoutId)
            return;
        const activeChat = this._activeChatId !== null ? this._sessionManager?.store.get(this._activeChatId) : null;
        const lastMsg = activeChat?.messages?.[activeChat.messages.length - 1];
        const len = lastMsg?.text?.length ?? 0;
        const delayMs = len > 6000 ? 90 : (len > 2000 ? 60 : RENDER_THROTTLE_MS);
        this._renderTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._renderTimeoutId = 0;
            if (!this._active)
                return GLib.SOURCE_REMOVE;

            // Update only the last assistant container during streaming so the
            // ScrollView, header, and earlier messages never flicker or rebuild.
            if (this._activeChatId !== null && this._activeChatId === this._renderedChatId) {
                const chat = this._sessionManager?.store.get(this._activeChatId);
                if (chat &&
                    chat.messages.length === this._renderedMsgCount &&
                    chat.status === 'streaming' &&
                    this._renderedStatus === 'streaming' &&
                    Boolean(chat.auth?.required) === this._renderedAuthRequired &&
                    !chat.auth?.required &&
                    this._activeAssistantBox) {
                    this._updateActiveAssistantBox(chat);
                    return GLib.SOURCE_REMOVE;
                }
            }

            this._render(true);
            this._onActionBarUpdate?.();
            this._onRequestHeightSync?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updateActiveAssistantBox(chat) {
        const scroll = this._scrollView;
        let wasNearBottom = true;
        let prevScrollVal = 0;
        if (scroll) {
            const adj = getVerticalAdjustment(scroll);
            if (adj) {
                prevScrollVal = adj.value;
                wasNearBottom = (adj.upper - adj.page_size - adj.value) <= 40;
            }
        }

        const msg = chat.messages[chat.messages.length - 1];
        const hasText = Boolean(msg && msg.role === 'assistant' && msg.text);
        this._activeAssistantHasText = hasText;
        if (hasText)
            this._thinkingStartMs = 0;
        this._liveFooterLabel = null;
        this._activeAssistantBox.destroy_all_children();
        this._populateAssistantBox(this._activeAssistantBox, chat, msg, true, true, false);

        if (this._liveStatusLabel) {
            const baseStatus = (chat.statusText || 'Generating').replace(/[.…]+$/, '');
            this._liveStatusBase = baseStatus;
            this._liveStatusLabel.text = `${baseStatus}${'.'.repeat(this._pulseFrame + 1)}`;
        }

        this._scheduleScrollAdjust(scroll, true, wasNearBottom, prevScrollVal);
        this._onActionBarUpdate?.();
    }

    _scheduleScrollAdjust(scroll, preserveScroll, wasNearBottom, prevScrollVal) {
        this._cancelScrollIdle();
        this._scrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._scrollIdleId = 0;
            if (!this._active || this._scrollView !== scroll)
                return GLib.SOURCE_REMOVE;
            const adj = getVerticalAdjustment(scroll);
            if (!adj)
                return GLib.SOURCE_REMOVE;
            if (!preserveScroll || wasNearBottom)
                adj.set_value(Math.max(0, adj.upper - adj.page_size));
            else
                adj.set_value(Math.min(prevScrollVal, Math.max(0, adj.upper - adj.page_size)));
            return GLib.SOURCE_REMOVE;
        });
    }

    toggleModelPicker() {
        if (!this._active)
            return;
        this._modelPickerOpen = !this._modelPickerOpen;
        const providerId = this.getActiveChat()?.providerId ?? this._providerId;
        if (this._modelPickerOpen)
            this._ensureModelsLoaded(providerId, false);
        this._render(true);
        this._onRequestHeightSync?.();
    }

    _ensureModelsLoaded(providerId, force) {
        if (!this._modelCatalog)
            return;
        if (!force && this._modelCatalog.getCachedModels(providerId)) {
            this._modelsLoading = false;
            return;
        }
        this._modelsLoading = true;
        this._modelCatalog.fetchModels(providerId, {force}).then(() => {
            this._modelsLoading = false;
            if (this._active && this._modelPickerOpen) {
                this._render(true);
                this._onRequestHeightSync?.();
            }
        });
    }

    _createModelButton(providerId) {
        const modelId = this._getSelectedModel?.(providerId) ?? '';
        const rawLabel = modelId
            ? (this._modelCatalog?.getModelLabel(providerId, modelId) || modelId)
            : 'Default';
        const shortLabel = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;

        const btn = new St.Button({
            style_class: `spotlight-ai-model-btn${this._modelPickerOpen ? ' active' : ''}`,
            reactive: true,
            can_focus: false,
        });
        const box = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(new St.Icon({
            icon_name: 'applications-science-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        box.add_child(new St.Label({
            text: shortLabel,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        btn.set_child(box);
        btn.connect('clicked', () => this._deferAction(() => this.toggleModelPicker()));
        return btn;
    }

    _createModelPicker(providerId) {
        const provider = getProviderById(providerId);
        const panel = makeVerticalBox('spotlight-ai-model-picker');
        const header = new St.BoxLayout({
            style_class: 'spotlight-ai-model-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(new St.Label({
            style_class: 'spotlight-ai-model-title',
            text: `Models · ${provider.label}`,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const refreshBtn = new St.Button({
            style_class: 'spotlight-ai-mini-btn',
            reactive: true,
            can_focus: false,
        });
        const refreshBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        refreshBox.add_child(new St.Icon({
            icon_name: 'view-refresh-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        refreshBox.add_child(new St.Label({
            text: this._modelsLoading ? 'Loading…' : 'Refresh',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        refreshBtn.set_child(refreshBox);
        refreshBtn.connect('clicked', () => {
            this._deferAction(() => {
                this._ensureModelsLoaded(providerId, true);
                this._render(true);
            });
        });
        header.add_child(refreshBtn);
        panel.add_child(header);

        const cached = this._modelCatalog?.getCachedModels(providerId) ?? null;
        if (this._modelsLoading && !cached) {
            panel.add_child(new St.Label({
                style_class: 'spotlight-ai-placeholder',
                text: `Loading ${provider.label} models…`,
            }));
            return panel;
        }

        const currentModel = this._getSelectedModel?.(providerId) ?? '';
        const scroll = new St.ScrollView({
            style_class: 'spotlight-ai-model-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        const list = makeVerticalBox('spotlight-ai-model-list');
        const options = [
            {id: '', label: 'Default (CLI setting)'},
            ...(cached ?? []),
        ];
        for (const opt of options) {
            const isSelected = opt.id === currentModel;
            const row = new St.Button({
                style_class: `spotlight-ai-model-row${isSelected ? ' selected' : ''}`,
                reactive: true,
                can_focus: false,
                x_expand: true,
            });
            const rowBox = new St.BoxLayout({
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const nameLabel = new St.Label({
                text: opt.label,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowBox.add_child(nameLabel);
            if (isSelected) {
                rowBox.add_child(new St.Icon({
                    icon_name: 'object-select-symbolic',
                    icon_size: 13,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            row.set_child(rowBox);
            row.connect('clicked', () => {
                this._deferAction(() => {
                    this._onModelChange?.(providerId, opt.id);
                    this._modelPickerOpen = false;
                    this._render(true);
                    this._onActionBarUpdate?.();
                    this._onRequestHeightSync?.();
                });
            });
            list.add_child(row);
        }
        scroll.set_child(list);
        panel.add_child(scroll);
        return panel;
    }

    _getProviders() {
        if (!this._providerCache)
            this._providerCache = detectProviders();
        return this._providerCache;
    }

    updateQuery({providerId, quickKeysEnabled = true}) {
        const wasActive = this._active;
        const prevProvider = this._providerId;
        this._active = true;
        this._providerId = getProviderById(providerId).id;
        this._quickKeysEnabled = quickKeysEnabled;
        this.visible = true;
        this._ensureSubscribed();

        if (wasActive && this._activeChatId !== null)
            return;
        if (!wasActive || prevProvider !== this._providerId)
            this._render(false);
    }

    openChat(chatId) {
        if (!chatId)
            return;
        const chat = this._sessionManager?.store.get(chatId);
        if (!chat)
            return;
        this._active = true;
        this._activeChatId = chatId;
        this._providerId = chat.providerId;
        this._selectedIndex = -1;
        this.visible = true;
        this._ensureSubscribed();
        this._render(true);
        this._onSelectChat?.(chat);
        this._onActionBarUpdate?.();
        this._onRequestHeightSync?.();
    }

    startNewChat() {
        this._activeChatId = null;
        this._selectedIndex = -1;
        if (this._active) {
            this._render(false);
            this._onNewChat?.();
            this._onActionBarUpdate?.();
            this._onRequestHeightSync?.();
        }
    }

    _selectIndex(index) {
        if (this._selectedIndex >= 0 && this._selectedIndex < this._historyItems.length)
            this._historyItems[this._selectedIndex].row.remove_style_class_name('selected');

        if (this._historyItems.length === 0 || index < 0) {
            this._selectedIndex = -1;
            return;
        }

        const clamped = ((index % this._historyItems.length) + this._historyItems.length) % this._historyItems.length;
        this._selectedIndex = clamped;
        this._historyItems[this._selectedIndex].row.add_style_class_name('selected');
    }

    moveSelection(delta) {
        if (!this.isInHistoryMode || this._historyItems.length === 0)
            return false;
        if (this._selectedIndex === -1 && delta > 0) {
            this._selectIndex(0);
            return true;
        }
        if (this._selectedIndex === 0 && delta < 0) {
            this._selectIndex(-1);
            return true;
        }
        this._selectIndex(this._selectedIndex + delta);
        return true;
    }

    activateSelected() {
        if (!this.isInHistoryMode || this._selectedIndex < 0 || this._selectedIndex >= this._historyItems.length)
            return false;
        this.openChat(this._historyItems[this._selectedIndex].chatId);
        return true;
    }

    activateIndex(index) {
        if (!this.isInHistoryMode || index < 0 || index >= this._historyItems.length)
            return false;
        this.openChat(this._historyItems[index].chatId);
        return true;
    }

    scrollBy(delta) {
        const adj = getVerticalAdjustment(this._scrollView);
        if (!adj)
            return false;
        const maxVal = Math.max(0, adj.upper - adj.page_size);
        const next = Math.max(0, Math.min(maxVal, adj.value + delta));
        adj.set_value(next);
        return true;
    }

    _render(preserveScroll) {
        let wasNearBottom = true;
        let prevScrollVal = 0;
        if (preserveScroll && this._scrollView) {
            const adj = getVerticalAdjustment(this._scrollView);
            if (adj) {
                prevScrollVal = adj.value;
                wasNearBottom = (adj.upper - adj.page_size - adj.value) <= 40;
            }
        }

        this._cancelRenderTimer();
        this._cancelScrollIdle();
        this._cancelPulseTimer();
        this._liveStatusLabel = null;
        this._liveFooterLabel = null;
        this._authEntry = null;
        this._authChatId = null;
        this._renderedChatId = null;
        this._renderedMsgCount = 0;
        this._renderedStatus = null;
        this._renderedAuthRequired = false;
        this._activeAssistantBox = null;
        this._activeAssistantHasText = false;
        this.destroy_all_children();
        this._historyItems = [];
        this._scrollView = null;

        if (this._activeChatId !== null) {
            const chat = this._sessionManager?.store.get(this._activeChatId);
            if (chat) {
                this._renderConversation(chat, {preserveScroll, wasNearBottom, prevScrollVal});
                return;
            }
            this._activeChatId = null;
        }

        this._renderNewChatAndHistory();
    }

    _renderNewChatAndHistory() {
        const providers = this._getProviders();
        const providerBar = new St.BoxLayout({
            style_class: 'spotlight-ai-provider-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        for (const provider of providers) {
            const isSelected = provider.id === this._providerId;
            const chip = new St.Button({
                style_class: `spotlight-ai-provider-chip${isSelected ? ' active' : ''}${provider.binaryPath ? '' : ' unavailable'}`,
                reactive: true,
                can_focus: false,
            });
            const chipBox = new St.BoxLayout({
                y_align: Clutter.ActorAlign.CENTER,
            });
            chipBox.add_child(this._createProviderIcon(provider, 13, 'spotlight-ai-provider-icon'));
            chipBox.add_child(new St.Label({
                text: provider.label,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            if (!provider.binaryPath) {
                chipBox.add_child(new St.Label({
                    style_class: 'spotlight-ai-missing',
                    text: '(missing)',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            chip.set_child(chipBox);
            chip.connect('clicked', () => {
                this._deferAction(() => {
                    this._providerId = provider.id;
                    this._onProviderChange?.(provider.id);
                    this._render(false);
                    this._onActionBarUpdate?.();
                });
            });
            providerBar.add_child(chip);
        }

        const spacer = new St.Widget({x_expand: true});
        providerBar.add_child(spacer);
        providerBar.add_child(this._createModelButton(this._providerId));
        this.add_child(providerBar);

        if (this._modelPickerOpen)
            this.add_child(this._createModelPicker(this._providerId));

        const chats = this._sessionManager?.store.list() ?? [];
        const pendingAuthChat = chats.find(c => c.auth?.required);
        if (pendingAuthChat)
            this.add_child(this._createAuthCard(pendingAuthChat));

        if (chats.length === 0) {
            const emptyBox = makeVerticalBox('spotlight-ai-empty');
            emptyBox.add_child(new St.Label({
                style_class: 'spotlight-ai-empty-title',
                text: 'Start a new conversation',
            }));
            const emptySub = new St.Label({
                style_class: 'spotlight-ai-empty-subtitle',
                text: 'Type a question after ? and press Enter. Your chats stay here so you can resume them later.',
                x_expand: true,
            });
            configureWrappedLabel(emptySub);
            emptyBox.add_child(emptySub);
            this.add_child(emptyBox);
            return;
        }

        this.add_child(new St.Label({
            style_class: 'spotlight-ai-section',
            text: 'Recent Chats',
        }));

        const scroll = new St.ScrollView({
            style_class: 'spotlight-ai-scroll spotlight-ai-history-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        const listBox = makeVerticalBox('spotlight-ai-history-list');

        for (let idx = 0; idx < chats.length; idx++) {
            const chat = chats[idx];
            const provider = getProviderById(chat.providerId);
            const row = new St.Button({
                style_class: `spotlight-ai-history-row${idx === this._selectedIndex ? ' selected' : ''}`,
                reactive: true,
                can_focus: false,
                x_expand: true,
            });
            const hbox = new St.BoxLayout({
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            hbox.add_child(this._createProviderIcon(provider, 16, 'spotlight-ai-history-icon'));

            const titleLabel = new St.Label({
                style_class: 'spotlight-ai-history-title',
                text: chat.title,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            hbox.add_child(titleLabel);

            const isStreaming = chat.status === 'streaming';
            const turnCount = chat.messages.filter(m => m.role === 'user').length;
            const metaText = chat.auth?.required
                ? 'Sign-in needed'
                : (isStreaming
                    ? 'Generating…'
                    : (chat.status === 'error'
                        ? 'Error'
                        : (turnCount === 1 ? '1 turn' : `${turnCount} turns`)));
            hbox.add_child(new St.Label({
                style_class: `spotlight-ai-history-meta${isStreaming || chat.auth?.required ? ' streaming' : ''}`,
                text: `${provider.alias} · ${metaText}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            if (this._quickKeysEnabled && idx < 9) {
                hbox.add_child(new St.Label({
                    style_class: 'spotlight-quick-key',
                    text: String(idx + 1),
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            row.set_child(hbox);
            row.connect('clicked', () => this._deferAction(() => this.openChat(chat.id)));
            row.connect('enter-event', () => {
                this._selectIndex(idx);
                return Clutter.EVENT_PROPAGATE;
            });
            listBox.add_child(row);
            this._historyItems.push({chatId: chat.id, row});
        }

        scroll.set_child(listBox);
        this.add_child(scroll);
        this._scrollView = scroll;
    }

    _renderConversation(chat, {preserveScroll, wasNearBottom, prevScrollVal}) {
        const provider = getProviderById(chat.providerId);
        const isStreaming = chat.status === 'streaming';
        const isWaitingAuth = Boolean(chat.auth?.required);
        const lastMsg = chat.messages[chat.messages.length - 1];
        const hasStreamingText = Boolean(lastMsg && lastMsg.role === 'assistant' && lastMsg.text);

        if (isStreaming && !isWaitingAuth && !hasStreamingText) {
            if (!this._thinkingStartMs)
                this._thinkingStartMs = Date.now();
        } else {
            this._thinkingStartMs = 0;
        }

        const header = new St.BoxLayout({
            style_class: 'spotlight-ai-chat-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._createProviderIcon(provider, 14, 'spotlight-ai-provider-icon'));
        header.add_child(new St.Label({
            style_class: 'spotlight-ai-chat-provider',
            text: provider.label,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        if (isStreaming && !isWaitingAuth) {
            const baseStatus = (chat.statusText || 'Generating').replace(/[.…]+$/, '');
            this._liveStatusBase = baseStatus;
            const livePill = new St.BoxLayout({
                style_class: 'spotlight-ai-live-pill',
                y_align: Clutter.ActorAlign.CENTER,
            });
            livePill.add_child(new St.Widget({
                style_class: 'spotlight-ai-live-dot',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const liveLabel = new St.Label({
                text: `${baseStatus}${'.'.repeat(this._pulseFrame + 1)}`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            livePill.add_child(liveLabel);
            header.add_child(livePill);
            this._liveStatusLabel = liveLabel;
            header.add_child(new St.Widget({x_expand: true}));
        } else {
            const statusLabel = new St.Label({
                style_class: `spotlight-ai-chat-status${isWaitingAuth ? ' streaming' : ''}`,
                text: isWaitingAuth
                    ? (chat.auth.submitted ? 'Verifying sign-in…' : 'Waiting for sign-in…')
                    : (chat.status === 'error' ? 'Error' : 'Ready · type to follow up'),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            header.add_child(statusLabel);
        }

        if (isStreaming) {
            const stopBtn = new St.Button({
                style_class: 'spotlight-ai-mini-btn danger',
                reactive: true,
                can_focus: false,
            });
            const stopBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            stopBox.add_child(new St.Icon({
                icon_name: 'media-playback-stop-symbolic',
                icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            stopBox.add_child(new St.Label({text: 'Stop', y_align: Clutter.ActorAlign.CENTER}));
            stopBtn.set_child(stopBox);
            stopBtn.connect('clicked', () => this._sessionManager?.stopChat(chat.id));
            header.add_child(stopBtn);
        }

        const newBtn = new St.Button({
            style_class: 'spotlight-ai-mini-btn',
            reactive: true,
            can_focus: false,
        });
        const newBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        newBox.add_child(new St.Icon({
            icon_name: 'go-previous-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        newBox.add_child(new St.Label({text: 'Chats', y_align: Clutter.ActorAlign.CENTER}));
        newBtn.set_child(newBox);
        newBtn.connect('clicked', () => this._deferAction(() => this.startNewChat()));
        header.add_child(this._createModelButton(chat.providerId));
        header.add_child(newBtn);

        this.add_child(header);
        if (this._modelPickerOpen)
            this.add_child(this._createModelPicker(chat.providerId));

        const scroll = new St.ScrollView({
            style_class: 'spotlight-ai-scroll spotlight-ai-chat-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        const messagesBox = makeVerticalBox('spotlight-ai-messages');

        for (let i = 0; i < chat.messages.length; i++) {
            const msg = chat.messages[i];
            if (msg.role === 'user') {
                const userRow = new St.BoxLayout({
                    style_class: 'spotlight-ai-msg-user-row',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.END,
                });
                const userBox = new St.BoxLayout({
                    style_class: 'spotlight-ai-msg-user',
                    x_expand: false,
                    x_align: Clutter.ActorAlign.END,
                });
                userBox.layout_manager.orientation = Clutter.Orientation.VERTICAL;
                const label = new St.Label({
                    style_class: 'spotlight-ai-user-text',
                    text: msg.text,
                    x_expand: false,
                });
                configureWrappedLabel(label);
                userBox.add_child(label);
                userRow.add_child(userBox);
                messagesBox.add_child(userRow);
                continue;
            }

            const assistantBox = makeVerticalBox(
                `spotlight-ai-msg-assistant${msg.error ? ' error' : ''}`,
            );
            const isLast = i === chat.messages.length - 1;
            this._populateAssistantBox(assistantBox, chat, msg, isLast, isStreaming, isWaitingAuth);
            if (isLast) {
                this._activeAssistantBox = assistantBox;
                this._activeAssistantHasText = Boolean(msg && msg.role === 'assistant' && msg.text);
            }
            messagesBox.add_child(assistantBox);
        }

        this._renderedChatId = chat.id;
        this._renderedMsgCount = chat.messages.length;
        this._renderedStatus = chat.status;
        this._renderedAuthRequired = isWaitingAuth;

        if (chat.auth?.required)
            messagesBox.add_child(this._createAuthCard(chat));

        scroll.set_child(messagesBox);
        this.add_child(scroll);
        this._scrollView = scroll;

        if (isStreaming && !isWaitingAuth)
            this._startPulseTimer(hasStreamingText);

        this._scheduleScrollAdjust(scroll, preserveScroll, wasNearBottom, prevScrollVal);
    }

    _populateAssistantBox(assistantBox, chat, msg, isLast, isStreaming, isWaitingAuth) {
        if (!msg || !msg.text) {
            if (isLast && isStreaming && !isWaitingAuth) {
                const baseFooter = (chat.statusText || 'Thinking').replace(/[.…]+$/, '');
                this._liveFooterBase = baseFooter;
                const secs = this._thinkingStartMs > 0
                    ? Math.floor((Date.now() - this._thinkingStartMs) / 1000)
                    : 0;
                const suffix = secs > 0 ? ` (${secs}s)` : '';
                const thinkBox = new St.BoxLayout({
                    style_class: 'spotlight-ai-thinking-box',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                thinkBox.add_child(new St.Widget({
                    style_class: 'spotlight-ai-live-dot',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                const thinkLabel = new St.Label({
                    style_class: 'spotlight-ai-placeholder',
                    text: `${baseFooter}${'.'.repeat(this._pulseFrame + 1)}${suffix}`,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                thinkBox.add_child(thinkLabel);
                assistantBox.add_child(thinkBox);
                this._liveFooterLabel = thinkLabel;
            } else if (!isWaitingAuth || !isLast) {
                assistantBox.add_child(new St.Label({
                    style_class: 'spotlight-ai-placeholder',
                    text: '(No response)',
                }));
            }
            return;
        }

        const blocks = parseMarkdownBlocks(msg.text);
        for (const block of blocks)
            assistantBox.add_child(this._renderBlock(block));
        if (isLast && isStreaming && !isWaitingAuth) {
            this._liveFooterBase = 'Streaming response';
            const footerBox = new St.BoxLayout({
                style_class: 'spotlight-ai-streaming-footer',
                y_align: Clutter.ActorAlign.CENTER,
            });
            footerBox.add_child(new St.Widget({
                style_class: 'spotlight-ai-live-dot',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const footerLabel = new St.Label({
                text: `Streaming response${'.'.repeat(this._pulseFrame + 1)}`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            footerBox.add_child(footerLabel);
            assistantBox.add_child(footerBox);
            this._liveFooterLabel = footerLabel;
        }
        if (msg.error && /Authentication required/i.test(msg.text)) {
            const signInBtn = new St.Button({
                style_class: 'spotlight-ai-mini-btn',
                reactive: true,
                can_focus: false,
                x_align: Clutter.ActorAlign.START,
            });
            const signInBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            signInBox.add_child(new St.Icon({
                icon_name: 'utilities-terminal-symbolic',
                icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            signInBox.add_child(new St.Label({
                text: 'Sign In in Terminal',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            signInBtn.set_child(signInBox);
            signInBtn.connect('clicked', () => this._onOpenInTerminal?.(chat));
            assistantBox.add_child(signInBtn);
        }
    }

    _createAuthCard(chat) {
        const provider = getProviderById(chat.providerId);
        const authCard = makeVerticalBox('spotlight-ai-auth-card');
        authCard.add_child(new St.Label({
            style_class: 'spotlight-ai-auth-title',
            text: `Sign in required to use ${provider.label}`,
            x_expand: true,
        }));
        const authSubtitle = new St.Label({
            style_class: 'spotlight-ai-auth-subtitle',
            text: chat.auth.submitted
                ? 'Verifying authorization code…'
                : 'Complete sign-in in your browser, copy the authorization code, and paste it below.',
            x_expand: true,
        });
        configureWrappedLabel(authSubtitle);
        authCard.add_child(authSubtitle);

        const inputRow = new St.BoxLayout({
            style_class: 'spotlight-ai-auth-input-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const authEntry = new St.Entry({
            style_class: 'spotlight-ai-auth-entry',
            hint_text: 'Paste authorization code…',
            can_focus: true,
            x_expand: true,
        });
        authEntry.clutter_text.connect('activate', () => {
            const code = authEntry.get_text().trim();
            if (code)
                this._deferAction(() => this._onSubmitAuthCode?.(chat.id, code));
        });
        this._authEntry = authEntry;
        this._authChatId = chat.id;
        inputRow.add_child(authEntry);

        const submitBtn = new St.Button({
            style_class: 'spotlight-ai-mini-btn primary',
            reactive: true,
            can_focus: false,
        });
        submitBtn.set_child(new St.Label({text: 'Submit', y_align: Clutter.ActorAlign.CENTER}));
        submitBtn.connect('clicked', () => {
            const code = authEntry.get_text().trim();
            if (code)
                this._deferAction(() => this._onSubmitAuthCode?.(chat.id, code));
        });
        inputRow.add_child(submitBtn);

        const pasteBtn = new St.Button({
            style_class: 'spotlight-ai-mini-btn',
            reactive: true,
            can_focus: false,
        });
        const pasteBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        pasteBox.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        pasteBox.add_child(new St.Label({text: 'Paste & Sign In', y_align: Clutter.ActorAlign.CENTER}));
        pasteBtn.set_child(pasteBox);
        pasteBtn.connect('clicked', () => {
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                const code = (text ?? '').trim();
                if (code)
                    this._deferAction(() => this._onSubmitAuthCode?.(chat.id, code));
            });
        });
        inputRow.add_child(pasteBtn);
        authCard.add_child(inputRow);

        const authActions = new St.BoxLayout({
            style_class: 'spotlight-ai-auth-actions',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (chat.auth.url) {
            const openUrlBtn = new St.Button({
                style_class: 'spotlight-ai-mini-btn',
                reactive: true,
                can_focus: false,
            });
            const openUrlBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            openUrlBox.add_child(new St.Icon({
                icon_name: 'web-browser-symbolic',
                icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            openUrlBox.add_child(new St.Label({
                text: 'Open Login URL',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            openUrlBtn.set_child(openUrlBox);
            openUrlBtn.connect('clicked', () => this._onOpenUrl?.(chat.auth.url));
            authActions.add_child(openUrlBtn);

            const copyUrlBtn = new St.Button({
                style_class: 'spotlight-ai-mini-btn',
                reactive: true,
                can_focus: false,
            });
            const copyUrlBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            copyUrlBox.add_child(new St.Icon({
                icon_name: 'edit-copy-symbolic',
                icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            copyUrlBox.add_child(new St.Label({
                text: 'Copy URL',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            copyUrlBtn.set_child(copyUrlBox);
            copyUrlBtn.connect('clicked', () => this._onCopyText?.(chat.auth.url));
            authActions.add_child(copyUrlBtn);
        }

        const termBtn = new St.Button({
            style_class: 'spotlight-ai-mini-btn',
            reactive: true,
            can_focus: false,
        });
        const termBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        termBox.add_child(new St.Icon({
            icon_name: 'utilities-terminal-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        termBox.add_child(new St.Label({
            text: 'Sign In in Terminal',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        termBtn.set_child(termBox);
        termBtn.connect('clicked', () => this._onOpenInTerminal?.(chat));
        authActions.add_child(termBtn);

        authCard.add_child(authActions);
        return authCard;
    }

    _renderBlock(block) {
        if (block.type === 'heading') {
            const cls = block.level <= 1
                ? 'spotlight-ai-h1'
                : (block.level === 2 ? 'spotlight-ai-h2' : 'spotlight-ai-h3');
            const label = new St.Label({style_class: cls, x_expand: true});
            configureWrappedLabel(label);
            setMarkupSafe(label, inlineMarkdownToPango(block.text), block.text);
            return label;
        }

        if (block.type === 'code') {
            const container = makeVerticalBox('spotlight-ai-code-block');
            const header = new St.BoxLayout({
                style_class: 'spotlight-ai-code-header',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            header.add_child(new St.Label({
                style_class: 'spotlight-ai-code-lang',
                text: block.lang || 'code',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const copyBtn = new St.Button({
                style_class: 'spotlight-ai-code-copy',
                reactive: true,
                can_focus: false,
            });
            const copyBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            copyBox.add_child(new St.Icon({
                icon_name: 'edit-copy-symbolic',
                icon_size: 12,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            copyBox.add_child(new St.Label({text: 'Copy', y_align: Clutter.ActorAlign.CENTER}));
            copyBtn.set_child(copyBox);
            copyBtn.connect('clicked', () => this._onCopyText?.(block.code));
            header.add_child(copyBtn);
            container.add_child(header);

            const codeLabel = new St.Label({
                style_class: 'spotlight-ai-code-text',
                text: block.code,
                x_expand: true,
            });
            configureWrappedLabel(codeLabel);
            container.add_child(codeLabel);
            return container;
        }

        if (block.type === 'list') {
            const listBox = makeVerticalBox('spotlight-ai-list');
            for (const item of block.items) {
                const row = new St.BoxLayout({
                    style_class: 'spotlight-ai-list-row',
                    x_expand: true,
                });
                row.add_child(new St.Label({
                    style_class: 'spotlight-ai-list-marker',
                    text: item.marker,
                    y_align: Clutter.ActorAlign.START,
                }));
                const textLabel = new St.Label({
                    style_class: 'spotlight-ai-list-text',
                    x_expand: true,
                });
                configureWrappedLabel(textLabel);
                setMarkupSafe(textLabel, inlineMarkdownToPango(item.text), item.text);
                row.add_child(textLabel);
                listBox.add_child(row);
            }
            return listBox;
        }

        if (block.type === 'quote') {
            const quoteBox = makeVerticalBox('spotlight-ai-quote');
            const label = new St.Label({style_class: 'spotlight-ai-quote-text', x_expand: true});
            configureWrappedLabel(label);
            setMarkupSafe(label, inlineMarkdownToPango(block.text), block.text);
            quoteBox.add_child(label);
            return quoteBox;
        }

        if (block.type === 'table') {
            const tableBox = makeVerticalBox('spotlight-ai-table');
            const colCount = Math.max(
                block.headers.length,
                ...block.rows.map(r => r.length),
            );
            const widths = new Array(colCount).fill(0);
            for (let c = 0; c < colCount; c++)
                widths[c] = (block.headers[c] ?? '').length;
            for (const row of block.rows) {
                for (let c = 0; c < colCount; c++)
                    widths[c] = Math.max(widths[c], (row[c] ?? '').length);
            }
            const lines = [
                formatTableRow(block.headers, widths),
                widths.map(w => '─'.repeat(Math.max(1, w))).join('  '),
                ...block.rows.map(r => formatTableRow(r, widths)),
            ];
            const label = new St.Label({
                style_class: 'spotlight-ai-table-text',
                text: lines.join('\n'),
                x_expand: true,
            });
            tableBox.add_child(label);
            return tableBox;
        }

        if (block.type === 'hr') {
            return new St.Widget({
                style_class: 'spotlight-ai-hr',
                x_expand: true,
            });
        }

        const label = new St.Label({style_class: 'spotlight-ai-p', x_expand: true});
        configureWrappedLabel(label);
        setMarkupSafe(label, inlineMarkdownToPango(block.text), block.text);
        return label;
    }

    hideAndClear() {
        this._cancelRenderTimer();
        this._cancelDeferredAction();
        this._cancelScrollIdle();
        this._cancelPulseTimer();
        this._liveStatusLabel = null;
        this._liveFooterLabel = null;
        this._authEntry = null;
        this._authChatId = null;
        this._thinkingStartMs = 0;
        this._modelPickerOpen = false;
        this._modelsLoading = false;
        this._renderedChatId = null;
        this._renderedMsgCount = 0;
        this._renderedStatus = null;
        this._renderedAuthRequired = false;
        this._activeAssistantBox = null;
        this._activeAssistantHasText = false;
        if (this._unsubscribe) {
            this._unsubscribe();
            this._unsubscribe = null;
        }
        this.destroy_all_children();
        this._historyItems = [];
        this._selectedIndex = -1;
        this._activeChatId = null;
        this._scrollView = null;
        this._providerCache = null;
        this._active = false;
        this.visible = false;
    }

    destroy() {
        this.hideAndClear();
        this._iconCache.clear();
        super.destroy();
    }
});
