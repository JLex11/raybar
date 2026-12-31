import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import type ClipboardService from '../../service.js';
import { ItemType } from '../common/constants.js';
import { registerClass } from '../common/gjs.js';
import { ClipboardEntry, LinkMetadata } from '../database/database.js';
import {
	get_first_visible_child,
	get_last_visible_child,
	get_n_visible_children,
	get_next_visible_sibling,
	get_previous_visible_sibling,
} from '../misc/actor.js';
import { SearchSnippet, buildSearchSnippet } from '../misc/searchParser.js';
import { loadRowThumbnail, retainImageMetadata } from './components/contentPreview.js';
import { ClipboardItem } from './items/clipboardItem.js';
import { State, StatusItem } from './items/statusItem.js';
import { ThumbnailCache } from './items/thumbnailCache.js';
import { SearchQuery } from './searchEntry.js';

// Two viewports cover the launcher and all ten numeric shortcuts before scrolling.
const INITIAL_RENDER_LIMIT = 16;
const RENDER_BATCH_SIZE = 8;
const INCREMENTAL_STEP_SIZE = 4;
const MAX_CACHED_ACTORS = 60;
const THUMBNAIL_SETTLE_MS = 140;

@registerClass({
	Signals: {
		'results-changed': { param_types: [GObject.TYPE_INT, GObject.TYPE_INT] },
	},
})
export class ClipboardScrollContainer extends St.BoxLayout {
	private readonly ext: ClipboardService;
	private readonly _statusItem: StatusItem;
	private _itemFactory: ((entry: ClipboardEntry) => ClipboardItem | null) | null = null;
	private _selectionIndexProvider: ((entryId: number) => number) | null = null;
	private _entries: ClipboardEntry[] = [];
	private _items: Map<number, ClipboardItem> = new Map();
	private _syncingItems: boolean = false;
	private _syncItemsAgain: boolean = false;
	private _matchedIds: Set<number> | null = null;
	private _searchSnippets: Map<number, SearchSnippet> = new Map();
	private _renderLimit: number = INITIAL_RENDER_LIMIT;
	private _targetRenderLimit: number = INITIAL_RENDER_LIMIT;
	private _incrementalIdleId: number = 0;
	private _viewportIdleId = 0;
	private _thumbnailId = 0;
	private _hasImageRows = false;
	private readonly _thumbnails = new ThumbnailCache();
	private _thumbnailLoad: Gio.Cancellable | null = null;
	private _searchSeq: number = 0;
	private _pendingSearch: Promise<void> | null = null;
	private _hasMore: boolean = false;
	private _matchedCount: number = -1;
	private _totalCount: number = -1;
	private _lastFocus: Clutter.Actor | null = null;
	private _lastQuery: SearchQuery | null = null;
	private _cycleEntryId: number | null = null;
	onResults?: (item: ClipboardItem | null) => void;

	get firstResult() {
		const first = get_first_visible_child(this);
		return first instanceof ClipboardItem ? first : null;
	}

	constructor(ext: ClipboardService) {
		super({
			style_class: 'clipboard-item-list',
			orientation: Clutter.Orientation.VERTICAL,
			x_align: Clutter.ActorAlign.FILL,
			x_expand: true,
		});

		this.ext = ext;
		this._statusItem = new StatusItem(ext);
		this.updateVisible();
	}

	public setItemFactory(factory: (entry: ClipboardEntry) => ClipboardItem | null): void {
		this._itemFactory = factory;
	}

	public setSelectionIndexProvider(provider: (entryId: number) => number): void {
		this._selectionIndexProvider = provider;
	}

	public syncSelectionBadges(): void {
		for (const [id, item] of this._items) {
			item.setSelectionIndex(this._selectionIndexProvider?.(id) ?? 0);
		}
	}

	private updateVisible() {
		const n = get_n_visible_children(this);
		if (n === 0) {
			if (this._statusItem.get_parent() === null) {
				this.add_child(this._statusItem);
			}
			this.x_align = Clutter.ActorAlign.CENTER;
			this.x_expand = true;

			if (this._entries.length === 0) {
				this._statusItem.state = State.Empty;
			} else {
				this._statusItem.state = State.NoResults;
			}
		} else if (n >= 2 && this._statusItem.get_parent() !== null) {
			this.remove_child(this._statusItem);
			this.x_align = Clutter.ActorAlign.FILL;
			this.x_expand = true;
		}

		this.updatePseudoclasses();
	}

	// Only change pseudo-classes that differ, since every change restyles and relayouts the item
	private updatePseudoclasses(): void {
		const first = get_first_visible_child(this);
		const last = get_last_visible_child(this);
		for (const child of this.get_children()) {
			if (!(child instanceof St.Widget)) continue;
			if (child.has_style_pseudo_class('first-child') !== (child === first)) {
				if (child === first) child.add_style_pseudo_class('first-child');
				else child.remove_style_pseudo_class('first-child');
			}
			if (child.has_style_pseudo_class('last-child') !== (child === last)) {
				if (child === last) child.add_style_pseudo_class('last-child');
				else child.remove_style_pseudo_class('last-child');
			}
		}
	}

	public focusChild(child: Clutter.Actor, animate: boolean = true): void {
		if (child.get_parent() !== this) return;

		this._lastFocus = child;
		child.grab_key_focus();
		this.scrollToChild(child, animate);
	}

	public scrollToFocus(animate: boolean = true): void {
		for (const child of this.get_children()) {
			if (child.has_key_focus()) {
				this._lastFocus = child;
				this.scrollToChild(child, animate);
				return;
			}
		}
	}

	public scrollToChild(child: Clutter.Actor, animate: boolean = true): void {
		if (child.get_parent() !== this) return;

		const adjustment = this.vadjustment;
		// Reading the allocation of a newly inserted row can force layout before paint.
		let value = adjustment.lower;
		if (child !== this.firstResult) {
			const box = child.get_allocation_box();
			value = box.y1 + box.get_height() * 0.5 - adjustment.page_size * 0.5;
		}

		if (animate) {
			adjustment.ease(value, { duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
		} else {
			adjustment.value = value;
		}
	}

	public addEntries(entries: ClipboardEntry[]): void {
		// New copies can arrive while the initial database read is pending.
		const known = new Set(this._entries);
		const added = entries.filter(entry => !known.has(entry));
		for (const entry of added) this.watchEntry(entry);
		// Individual insertion places the last entry first when timestamps tie.
		this._entries = added.reverse().concat(this._entries);
		this._entries.sort((a, b) => b.datetime.compare(a.datetime));
		this._cycleEntryId = null;
		this.refreshEntries();
	}

	public addEntry(entry: ClipboardEntry): void {
		if (this._entries.includes(entry)) return;

		this._cycleEntryId = null;
		this.insertEntrySorted(entry);
		this.watchEntry(entry);
		this.refreshEntries();
	}

	private watchEntry(entry: ClipboardEntry): void {
		entry.connectObject(
			'notify',
			this._onEntryNotify,
			'delete',
			this._onEntryDelete,
			this,
		);
	}

	private readonly _onEntryNotify = (entry: ClipboardEntry, property: GObject.ParamSpec): void => {
		if (property.name === 'datetime') {
			this.moveEntrySorted(entry);
			const item = this._items.get(entry.id);
			if (item) this.insertItemActorSorted(item);
			this.syncRenderedItems();
		} else {
			switch (property.name) {
				case 'content':
				case 'pinned':
				case 'tag':
				case 'type':
				case 'metadata':
				case 'title':
					this.refreshEntries();
			}
		}
	};

	private readonly _onEntryDelete = (entry: ClipboardEntry): void => this.removeEntry(entry);

	private insertEntrySorted(entry: ClipboardEntry): void {
		let i = 0;
		while (i < this._entries.length && this._entries[i]!.datetime.compare(entry.datetime) > 0) {
			i++;
		}
		this._entries.splice(i, 0, entry);
	}

	private moveEntrySorted(entry: ClipboardEntry): void {
		const idx = this._entries.indexOf(entry);
		if (idx !== -1) this._entries.splice(idx, 1);
		this.insertEntrySorted(entry);
	}

	private insertItemActorSorted(item: ClipboardItem): void {
		if (item.get_parent() === this) this.remove_child(item);

		const last = this.get_last_child();
		if (last instanceof ClipboardItem && last.entry.datetime.compare(item.entry.datetime) > 0) {
			this.add_child(item);
			return;
		}

		let i = 0;
		for (const c of this.get_children()) {
			if (c instanceof ClipboardItem && c.entry.datetime.compare(item.entry.datetime) <= 0) {
				this.insert_child_at_index(item, i);
				return;
			}
			i++;
		}

		this.add_child(item);
	}

	private entryMatchesLocal(entry: ClipboardEntry, query: SearchQuery): boolean {
		if (query.query.length === 0) {
			return query.matchesProperties(entry.pinned, entry.tag, entry.type);
		}

		if (entry.type === ItemType.Image) {
			return query.matchesEntry(entry);
		}

		if (entry.type === ItemType.Link && entry.metadata) {
			const meta = entry.metadata as Partial<LinkMetadata>;
			const texts = [entry.content];
			if (meta.title) texts.push(meta.title);
			if (meta.description) texts.push(meta.description);
			return query.matchesEntry(entry, ...texts);
		}

		return query.matchesEntry(entry, entry.content);
	}

	private getSnippetForEntry(entry: ClipboardEntry): SearchSnippet | null {
		if (!this._lastQuery?.parsed.hasTextCriteria) return null;
		if (entry.type !== ItemType.Text && entry.type !== ItemType.Code) return null;

		if (this._matchedIds !== null) {
			return this._searchSnippets.get(entry.id) ?? null;
		}

		if (this._searchSnippets.has(entry.id)) {
			return this._searchSnippets.get(entry.id) ?? null;
		}

		const snippet = buildSearchSnippet(entry.content, this._lastQuery.parsed);
		if (snippet) {
			this._searchSnippets.set(entry.id, snippet);
		}
		return snippet;
	}

	private entryMatches(entry: ClipboardEntry): boolean {
		if (this._matchedIds !== null) {
			return this._matchedIds.has(entry.id);
		}

		if (this._lastQuery !== null) {
			return this.entryMatchesLocal(entry, this._lastQuery);
		}

		return true;
	}

	public getMatchedEntries(): ClipboardEntry[] {
		return this._entries.filter((entry) => this.entryMatches(entry));
	}

	private pruneHiddenActors(maxActors: number): void {
		if (this._items.size <= maxActors) return;

		for (const [id, item] of this._items) {
			if (this._items.size <= maxActors) break;
			if (!item.visible && !item.has_key_focus() && item !== this._lastFocus) {
				if (item.get_parent() === this) {
					this.remove_child(item);
				}
				this._items.delete(id);
				item.destroy();
			}
		}
	}

	private syncRenderedItems(): void {
		if (this._syncingItems) {
			this._syncItemsAgain = true;
			return;
		}

		// Synchronous language detection can update metadata inside the row factory.
		this._syncingItems = true;
		try {
			do {
				this._syncItemsAgain = false;
				this.syncRenderedItemsPass();
			} while (this._syncItemsAgain);
		} finally {
			this._syncingItems = false;
		}
	}

	private syncRenderedItemsPass(): void {
		this._hasImageRows = false;
		let shown = 0;
		let matchedCount = 0;
		let hasMore = false;

		for (const entry of this._entries) {
			const matches = this.entryMatches(entry);
			let item = this._items.get(entry.id);

			if (matches) {
				matchedCount++;
			}

			if (matches && shown < this._renderLimit) {
				if (!item) {
					const created = this._itemFactory?.(entry) ?? null;
					if (!created) continue;

					item = created;

					this._items.set(entry.id, item);
					this.insertItemActorSorted(item);
				}

				if (!item.visible) item.visible = true;
				if (entry.type === ItemType.Image) this._hasImageRows = true;
				if (this._renderLimit <= INITIAL_RENDER_LIMIT) item.restoreContent();
				item.setResultSnippet(this.getSnippetForEntry(entry));
				item.setSelectionIndex(this._selectionIndexProvider?.(entry.id) ?? 0);
				shown++;
			} else {
				if (matches) hasMore = true;
				if (item && item.visible) {
					item.setThumbnail(null);
					item.visible = false;
				}
			}
		}

		this._hasMore = hasMore;
		this.pruneHiddenActors(this.mapped ? MAX_CACHED_ACTORS : INITIAL_RENDER_LIMIT);
		this.updateVisible();
		this.queueViewportUpdate();

		const totalCount = this._entries.length;
		this.onResults?.(this.firstResult);
		if (matchedCount !== this._matchedCount || totalCount !== this._totalCount) {
			this._matchedCount = matchedCount;
			this._totalCount = totalCount;
			this.emit('results-changed', matchedCount, totalCount);
		}
	}

	public queueViewportUpdate(): void {
		if (!this.mapped) return;
		this._thumbnailLoad?.cancel();
		this._thumbnailLoad = null;
		// St can decode a full screenshot for a small icon. Skip rows crossed during a fast scroll.
		if (this._hasImageRows) {
			if (this._thumbnailId) GLib.source_remove(this._thumbnailId);
			this._thumbnailId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, THUMBNAIL_SETTLE_MS, () => {
				this._thumbnailId = 0;
				void this.showVisibleThumbnails();
				return GLib.SOURCE_REMOVE;
			});
		}
		if (this._viewportIdleId || this._renderLimit <= INITIAL_RENDER_LIMIT) return;
		this._viewportIdleId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
			this._viewportIdleId = 0;
			this.updateViewport();
			return GLib.SOURCE_REMOVE;
		});
	}

	private get thumbnailSize(): number {
		return Math.min(256, 32 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
	}

	public releaseIdleImages(): void {
		if (this.mapped) return;
		this.pruneHiddenActors(0);
		// Keep the first page warm for the next opening, even with a remembered filter.
		const uris = new Set<string>();
		for (const row of this._items.values()) {
			if (row.visible && row.entry.type === ItemType.Image) uris.add(row.entry.content);
		}
		const size = this.thumbnailSize;
		this._thumbnails.retain(new Set(Array.from(uris, uri => size + ':' + uri)));
		retainImageMetadata(uris);
	}

	private async showVisibleThumbnails(): Promise<void> {
		const token = new Gio.Cancellable();
		this._thumbnailLoad = token;
		const size = this.thumbnailSize;
		const { value, page_size: page } = this.vadjustment;
		for (const row of this._items.values()) {
			if (row.entry.type !== ItemType.Image || !row.visible || !row.has_allocation()) continue;
			const { y1, y2 } = row.get_allocation_box();
			if (y2 <= value || y1 >= value + page) {
				row.setThumbnail(null);
				continue;
			}
			const uri = row.entry.content;
			const file = Gio.File.new_for_uri(uri);
			if (!file.is_native()) continue;
			const key = size + ':' + uri;
			let icon = this._thumbnails.get(key);
			if (!icon) {
				const bytes = await loadRowThumbnail(this.ext, file, size, token).catch(() => null);
				if (token.is_cancelled()) return;
				if (row.entry.content !== uri) continue;
				if (bytes) {
					this._thumbnails.put(key, bytes);
					icon = Gio.BytesIcon.new(bytes);
				}
			}
			row.setThumbnail(icon ?? new Gio.FileIcon({ file }));
		}
	}

	private updateViewport(): void {
		const { value, page_size: page } = this.vadjustment;
		if (page <= 0 || this._renderLimit <= INITIAL_RENDER_LIMIT) return;
		// Read the last allocation before changing children. Extra rows cover the next scroll frame.
		const restore: ClipboardItem[] = [];
		const release: [ClipboardItem, number][] = [];
		for (const row of this._items.values()) {
			if (!row.visible || !row.has_allocation()) continue;
			const { y1, y2 } = row.get_allocation_box();
			if (y2 < value - 2 * page || y1 > value + 3 * page) {
				if (row.child && y2 > y1) release.push([row, y2 - y1]);
			} else if (!row.child && y2 >= value - page && y1 <= value + 2 * page) {
				restore.push(row);
			}
		}
		for (const row of restore) row.restoreContent();
		for (const [row, height] of release) row.releaseContent(height);
	}

	private cancelViewportUpdate(): void {
		this._thumbnailLoad?.cancel();
		this._thumbnailLoad = null;
		if (this._thumbnailId) GLib.source_remove(this._thumbnailId);
		this._thumbnailId = 0;
		if (!this._viewportIdleId) return;
		GLib.source_remove(this._viewportIdleId);
		this._viewportIdleId = 0;
	}

	private cancelIncrementalLoad(): void {
		if (this._incrementalIdleId !== 0) {
			GLib.source_remove(this._incrementalIdleId);
			this._incrementalIdleId = 0;
		}
	}

	public loadMoreIncremental(count: number = RENDER_BATCH_SIZE): boolean {
		if (!this._hasMore) return false;

		this._targetRenderLimit = Math.max(this._targetRenderLimit, this._renderLimit) + count;
		if (this._incrementalIdleId !== 0) return true;

		this._incrementalIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
			if (!this._hasMore || this._renderLimit >= this._targetRenderLimit) {
				this._incrementalIdleId = 0;
				return GLib.SOURCE_REMOVE;
			}

			this._renderLimit = Math.min(this._targetRenderLimit, this._renderLimit + INCREMENTAL_STEP_SIZE);
			this.syncRenderedItems();

			if (!this._hasMore || this._renderLimit >= this._targetRenderLimit) {
				this._incrementalIdleId = 0;
				return GLib.SOURCE_REMOVE;
			}

			return GLib.SOURCE_CONTINUE;
		});

		return true;
	}

	public loadMore(count: number = RENDER_BATCH_SIZE): boolean {
		this.cancelIncrementalLoad();
		if (!this._hasMore) return false;

		this._renderLimit += count;
		this._targetRenderLimit = this._renderLimit;
		this.syncRenderedItems();
		return true;
	}

	public clearItems(): void {
		this._thumbnails.clear();
		this.cancelIncrementalLoad();
		this.cancelViewportUpdate();
		this._hasImageRows = false;
		let focus = false;
		for (const entry of this._entries) {
			entry.disconnectObject(this);
		}
		this._entries = [];
		this._matchedIds = null;
		this._searchSnippets.clear();
		this._cycleEntryId = null;
		this._renderLimit = INITIAL_RENDER_LIMIT;
		this._targetRenderLimit = INITIAL_RENDER_LIMIT;
		this._searchSeq++;
		this._hasMore = false;

		for (const child of this.get_children()) {
			if (child instanceof ClipboardItem) {
				focus ||= child.has_key_focus();
				this.remove_child(child);
				child.destroy();
			}
		}
		this._items.clear();
		this.onResults?.(null);

		this.updateVisible();

		if (focus) {
			// Navigate to the search entry
			global.focus_manager.get_group(this).navigate_focus(this, St.DirectionType.UP, true);
		}
	}

	private removeEntry(entry: ClipboardEntry): void {
		if (entry.type === ItemType.Image) this._thumbnails.clear();
		entry.disconnectObject(this);
		const idx = this._entries.indexOf(entry);
		if (idx !== -1) this._entries.splice(idx, 1);

		const item = this._items.get(entry.id);
		if (item) {
			this._items.delete(entry.id);
			this.removeItem(item);
			item.destroy();
		}

		this.syncRenderedItems();
	}

	public removeItem(child: ClipboardItem): void {
		if (child.get_parent() !== this) return;

		const hasKeyFocus = child.has_key_focus();
		let newFocus = null;
		if (hasKeyFocus) {
			newFocus = get_next_visible_sibling(child) ?? get_previous_visible_sibling(child);
		}

		this.remove_child(child);
		this.updateVisible();

		if (hasKeyFocus) {
			if (newFocus && newFocus !== this._statusItem) {
				this.focusChild(newFocus);
			} else {
				this._lastFocus = null;

				// Navigate to the search entry
				global.focus_manager.get_group(this).navigate_focus(this, St.DirectionType.UP, true);
			}
		}
	}

	public selectItem(index: number): boolean {
		if (index >= this._renderLimit && this._hasMore) {
			this.loadMore(index + 1 - this._renderLimit);
		}

		let i = 0;
		for (const child of this.get_children()) {
			if (child instanceof ClipboardItem && child.visible) {
				if (i === index) {
					this.focusChild(child);
					return true;
				}

				i++;
			}
		}

		return false;
	}

	public selectNextItem() {
		let focusChild: ClipboardItem | null = null;

		for (const child of this.get_children()) {
			if (focusChild === null && child instanceof ClipboardItem && child.visible) {
				focusChild = child;
			}

			if (child.has_key_focus()) {
				let next = get_next_visible_sibling(child);
				if (!next && this._hasMore) {
					this.loadMore();
					next = get_next_visible_sibling(child);
				}

				const target = next && next !== this._statusItem ? next : focusChild;
				if (target) this.focusChild(target);
				return;
			}
		}

		if (focusChild !== null) {
			this.focusChild(focusChild);
		}
	}

	public cycleEntry(direction: 1 | -1): ClipboardEntry | null {
		if (this._entries.length === 0) return null;

		const idx = this._cycleEntryId !== null ? this._entries.findIndex((e) => e.id === this._cycleEntryId) : -1;
		let nextIdx: number;
		if (idx === -1) {
			nextIdx = direction === 1 ? (this._entries.length > 1 ? 1 : 0) : this._entries.length - 1;
		} else {
			nextIdx = (idx + direction + this._entries.length) % this._entries.length;
		}

		const next = this._entries[nextIdx]!;
		this._cycleEntryId = next.id;
		return next;
	}

	public search(query: SearchQuery): void {
		// Entry signals keep an unfiltered list current while another mode is visible.
		if (!query.query && this._lastQuery?.equals(query)) return;
		this.cancelIncrementalLoad();
		this._lastQuery = query;
		this._renderLimit = INITIAL_RENDER_LIMIT;
		this._targetRenderLimit = INITIAL_RENDER_LIMIT;
		const seq = ++this._searchSeq;
		this._pendingSearch = null;

		if (query.query.length > 0 && this.ext.workerClient?.canSearchDatabase) {
			this._pendingSearch = this.ext.workerClient
				.searchEntries({
					query: query.query,
					pinned: query.pinned,
					excludePinned: query.excludePinned,
					tag: query.tag,
					excludeTagged: query.excludeTagged,
					type: query.type,
				})
				.then(({ ids, snippets }) => {
					if (seq !== this._searchSeq) return;
					this._matchedIds = new Set(ids);
					this._searchSnippets.clear();
					for (const [idStr, snippet] of Object.entries(snippets)) {
						this._searchSnippets.set(Number(idStr), snippet);
					}
					this.applySearchResult();
				})
				.catch(() => {
					if (seq !== this._searchSeq) return;
					this._matchedIds = null;
					this._searchSnippets.clear();
					this.applySearchResult();
				});
			return;
		}

		this._matchedIds = null;
		this._searchSnippets.clear();
		this.applySearchResult();
	}

	private applySearchResult(): void {
		let focusChild: ClipboardItem | null = null;
		let hadFocus = false;
		for (const child of this.get_children()) {
			if (child instanceof ClipboardItem && child.has_key_focus()) {
				hadFocus = true;
				focusChild = child;
				break;
			}
		}

		this.syncRenderedItems();

		const firstVisible = get_first_visible_child(this);
		if (focusChild && focusChild.visible) {
			this.focusChild(focusChild, false);
		} else if (this._lastFocus && this._lastFocus.visible) {
			this.scrollToChild(this._lastFocus, false);
		} else if (hadFocus && firstVisible instanceof ClipboardItem) {
			this.focusChild(firstVisible, false);
		}
	}

	private refreshEntries(): void {
		if (this._lastQuery?.query && this.ext.workerClient?.canSearchDatabase) {
			this.search(this._lastQuery);
			return;
		}

		this.syncRenderedItems();
	}

	public async activateFirst(preview = false): Promise<void> {
		// The key event is only available until control returns to the main loop.
		const event = Clutter.get_current_event();
		const control = event?.has_control_modifier() ?? false;
		const shift = event?.has_shift_modifier() ?? false;
		const seq = this._searchSeq;
		await this._pendingSearch;
		if (seq !== this._searchSeq || !this.mapped || !this.ext.clipboardDialog?.opened) return;
		const first = get_first_visible_child(this);
		if (!(first instanceof ClipboardItem)) return;
		if (preview) first.emit('preview');
		else first.activatePrimary(control, shift);
	}

	override vfunc_navigate_focus(from: Clutter.Actor | null, direction: St.DirectionType): boolean {
		// Navigation from the search entry
		if (from?.get_parent() !== this) {
			// If tab navigation is used, then focus on first or last child
			if (direction === St.DirectionType.TAB_FORWARD || direction === St.DirectionType.TAB_BACKWARD) {
				this._lastFocus = null;
				const child =
					direction === St.DirectionType.TAB_BACKWARD
						? get_last_visible_child(this)
						: get_first_visible_child(this);
				if (child !== this._statusItem) {
					this._lastFocus = child;
				}
			}

			// If the last focus is null or not visible, then focus the first visible child
			if (this._lastFocus === null || !this._lastFocus.visible || this._lastFocus.get_parent() !== this) {
				this._lastFocus = null;
				const child = get_first_visible_child(this);
				if (child !== this._statusItem) {
					this._lastFocus = child;
				}
			}

			// Navigate to the search entry
			if (!this._lastFocus) return Clutter.EVENT_PROPAGATE;

			this._lastFocus.grab_key_focus();
			this.scrollToChild(this._lastFocus);
			return Clutter.EVENT_STOP;
		}

		const first = get_first_visible_child(this);
		let last = get_last_visible_child(this);
		const movingForward =
			direction === St.DirectionType.TAB_FORWARD ||
			direction === St.DirectionType.RIGHT ||
			direction === St.DirectionType.DOWN;
		if (movingForward && from === last && this._hasMore) {
			this.loadMore();
			last = get_last_visible_child(this);
		}

		// If on the first child then focus the search entry
		if (from === first && direction === St.DirectionType.UP) {
			this._lastFocus = from;

			// Navigate to the search entry
			return Clutter.EVENT_PROPAGATE;
		}

		// If on the last child then focus on footer
		if (from === last && direction === St.DirectionType.DOWN) {
			this._lastFocus = from;
			return Clutter.EVENT_STOP;
		}

		// Ignore left and right navigation
		if (direction === St.DirectionType.LEFT || direction === St.DirectionType.RIGHT) {
			return Clutter.EVENT_STOP;
		}

		// If on first child and shift tab navigation then focus the search entry
		if (from === first && direction === St.DirectionType.TAB_BACKWARD) {
			this._lastFocus = from;

			// Navigate to the search entry
			return Clutter.EVENT_PROPAGATE;
		}

		// If on last child and tab navigation then focus the footer
		if (from === last && direction === St.DirectionType.TAB_FORWARD) {
			this._lastFocus = from;

			// Navigate to footer
			return Clutter.EVENT_PROPAGATE;
		}

		// Otherwise map navigation to tab navigation due to weird behavior for a larger number of items
		const tabDirection = movingForward ? St.DirectionType.TAB_FORWARD : St.DirectionType.TAB_BACKWARD;
		const res = super.vfunc_navigate_focus(from, tabDirection);
		this.scrollToFocus();
		return res;
	}

	override vfunc_map(): void {
		this._lastFocus = null;
		this.hadjustment.value = 0;
		this.vadjustment.value = 0;

		super.vfunc_map();
		this.queueViewportUpdate();
	}

	override vfunc_unmap(): void {
		super.vfunc_unmap();
		this.cancelViewportUpdate();
		for (const row of this._items.values()) row.setThumbnail(null);
		this.cancelIncrementalLoad();
		this._lastFocus = null;

		if (this._renderLimit > INITIAL_RENDER_LIMIT || this._items.size > INITIAL_RENDER_LIMIT) {
			this._renderLimit = INITIAL_RENDER_LIMIT;
			this._targetRenderLimit = INITIAL_RENDER_LIMIT;
			this.syncRenderedItems();
		}
	}

	override destroy(): void {
		this._thumbnails.clear();
		retainImageMetadata(new Set());
		this._searchSeq++;
		this.cancelViewportUpdate();
		this.cancelIncrementalLoad();
		for (const entry of this._entries) {
			entry.disconnectObject(this);
		}
		this._entries = [];
		this._items.clear();

		super.destroy();
	}
}
