import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import type ClipboardService from '../../service.js';
import { enumParamSpec, registerClass } from '../common/gjs.js';
import { ClipboardEntry } from '../database/database.js';
import { get_first_visible_child, get_last_visible_child } from '../misc/actor.js';
import { ClipboardScrollContainer } from './clipboardScrollContainer.js';
import { setScrollActive } from './components/contentPreview.js';
import { ClipboardItem } from './items/clipboardItem.js';
import { SearchQuery } from './searchEntry.js';

const SCROLL_SETTLE_MS = 85;

@registerClass({
	Properties: {
		orientation: enumParamSpec(
			'orientation',
			GObject.ParamFlags.READWRITE,
			Clutter.Orientation,
			Clutter.Orientation.HORIZONTAL,
		),
	},
	Signals: {
		'results-changed': { param_types: [GObject.TYPE_INT, GObject.TYPE_INT] },
	},
})
export class ClipboardScrollView extends St.ScrollView {
	private _orientation: Clutter.Orientation = Clutter.Orientation.HORIZONTAL;
	private _itemWidth: number = 0;
	private _itemHeight: number = 0;
	private _scrollSettleId: number = 0;
	private _isScrolling: boolean = false;

	private readonly _fadeEffect: St.ScrollViewFade;
	private readonly _scrollContainer: ClipboardScrollContainer;

	constructor(private ext: ClipboardService) {
		const fadeEffect = new St.ScrollViewFade({
			fade_margins: new Clutter.Margin({
				top: 12,
				bottom: 12,
				left: 12,
				right: 12,
			}),
		});

		super({
			style_class: 'clipboard-scroll-view',
			hscrollbar_policy: St.PolicyType.AUTOMATIC,
			vscrollbar_policy: St.PolicyType.NEVER,
			overlay_scrollbars: true,
			min_height: 0,
			effect: fadeEffect,
		});

		this._fadeEffect = fadeEffect;

		this._scrollContainer = new ClipboardScrollContainer(ext);
		this._scrollContainer.connect('results-changed', (_src, matched: number, total: number) =>
			this.emit('results-changed', matched, total),
		);
		this.set_child(this._scrollContainer);

		this.connect('notify::width', this.scrollbarWorkaround.bind(this));
		this._scrollContainer.connect('notify::width', this.scrollbarWorkaround.bind(this));
		this.hadjustment.connect('notify::value', () => this.onScrollChanged());
		this.vadjustment.connect('notify::value', () => this.onScrollChanged());

		// Connect properties
		this.ext.settings.connectObject(
			'changed::show-scrollbar',
			this.updateScrollbar.bind(this),
			'changed::item-width',
			this.updateSize.bind(this),
			'changed::item-height',
			this.updateSize.bind(this),
			this,
		);

		this.updateSize();
		this.updateScrollbar();

		this.bind_property('orientation', this._scrollContainer, 'orientation', GObject.BindingFlags.SYNC_CREATE);
	}

	get orientation(): Clutter.Orientation {
		return this._orientation;
	}

	set orientation(value: Clutter.Orientation) {
		if (this._orientation === value) return;

		this._orientation = value;
		this.notify('orientation');
		this.updateScrollbar();
	}

	get firstResult() {
		return this._scrollContainer.firstResult;
	}

	set onResults(callback: ((item: ClipboardItem | null) => void) | null) {
		if (callback) this._scrollContainer.onResults = callback;
		else delete this._scrollContainer.onResults;
	}

	setResultList(enabled: boolean) {
		this.y_expand = enabled;
		this._scrollContainer.setResultList(enabled);
	}

	public setItemFactory(factory: (entry: ClipboardEntry) => ClipboardItem | null) {
		this._scrollContainer.setItemFactory(factory);
	}

	public setSelectionIndexProvider(provider: (entryId: number) => number) {
		this._scrollContainer.setSelectionIndexProvider(provider);
	}

	public syncSelectionBadges() {
		this._scrollContainer.syncSelectionBadges();
	}

	public addEntries(entries: ClipboardEntry[]): void {
		this._scrollContainer.addEntries(entries);
	}

	public addEntry(entry: ClipboardEntry) {
		this._scrollContainer.addEntry(entry);
	}

	private onScrollChanged(): void {
		this.maybeLoadMore();

		if (!this.mapped) return;

		if (!this._isScrolling) {
			this._isScrolling = true;
			this._fadeEffect.enabled = false;
			this.add_style_class_name('scrolling');
			setScrollActive(true);
		}

		if (this._scrollSettleId !== 0) {
			GLib.source_remove(this._scrollSettleId);
		}

		this._scrollSettleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCROLL_SETTLE_MS, () => {
			this._scrollSettleId = 0;
			this._isScrolling = false;
			this._fadeEffect.enabled = true;
			this.remove_style_class_name('scrolling');
			setScrollActive(false);
			this.maybeLoadMore();
			return GLib.SOURCE_REMOVE;
		});
	}

	private resetScrollState(): void {
		if (this._scrollSettleId !== 0) {
			GLib.source_remove(this._scrollSettleId);
			this._scrollSettleId = 0;
		}

		if (this._isScrolling) {
			this._isScrolling = false;
			this._fadeEffect.enabled = true;
			this.remove_style_class_name('scrolling');
			setScrollActive(false);
		}
	}

	private maybeLoadMore() {
		const adj = this._orientation === Clutter.Orientation.HORIZONTAL ? this.hadjustment : this.vadjustment;
		if (adj.upper > 0 && adj.value + adj.page_size >= adj.upper - Math.max(adj.page_size * 1.5, 600)) {
			this._scrollContainer.loadMoreIncremental();
		}
	}

	public clearItems() {
		this._scrollContainer.clearItems();
	}

	public selectItem(index: number): boolean {
		return this._scrollContainer.selectItem(index);
	}

	public cycleEntry(direction: 1 | -1): ClipboardEntry | null {
		return this._scrollContainer.cycleEntry(direction);
	}

	public selectNextItem() {
		this._scrollContainer.selectNextItem();
	}

	public search(query: SearchQuery) {
		this._scrollContainer.search(query);
	}

	public activateFirst(preview = false) {
		return this._scrollContainer.activateFirst(preview);
	}

	public getMatchedEntries(): ClipboardEntry[] {
		return this._scrollContainer.getMatchedEntries();
	}

	private updateSize() {
		this._itemWidth = this.ext.settings.get_int('item-width');
		this._itemHeight = this.ext.settings.get_int('item-height');
	}

	private updateScrollbar() {
		const show = this.ext.settings.get_boolean('show-scrollbar');

		if (!show) {
			this.vscrollbarPolicy = St.PolicyType.NEVER;
			this.hscrollbarPolicy = St.PolicyType.NEVER;
		} else if (this._orientation === Clutter.Orientation.HORIZONTAL) {
			this.vscrollbarPolicy = St.PolicyType.NEVER;
			this.hscrollbarPolicy = St.PolicyType.AUTOMATIC;
		} else {
			this.vscrollbarPolicy = St.PolicyType.AUTOMATIC;
			this.hscrollbarPolicy = St.PolicyType.NEVER;
		}
	}

	private scrollbarWorkaround(): void {
		// Workaround for horizontal scrollbar not auto hiding
		const show = this.ext.settings.get_boolean('show-scrollbar');
		if (show && this.orientation === Clutter.Orientation.HORIZONTAL) {
			if (this.allocation.get_width() > this._scrollContainer.allocation.get_width()) {
				this.hscrollbarPolicy = St.PolicyType.EXTERNAL;
			} else {
				this.hscrollbarPolicy = St.PolicyType.AUTOMATIC;
			}
		}
	}

	override vfunc_key_press_event(event: Clutter.Event): boolean {
		const key = event.get_key_symbol();

		// Home
		if (key === Clutter.KEY_Home) {
			const child = get_first_visible_child(this._scrollContainer);
			if (child) {
				this._scrollContainer.focusChild(child);
			}
			return Clutter.EVENT_STOP;
		}

		// End
		if (key === Clutter.KEY_End) {
			this._scrollContainer.loadMore(50);
			const child = get_last_visible_child(this._scrollContainer);
			if (child) {
				this._scrollContainer.focusChild(child);
			}
			return Clutter.EVENT_STOP;
		}

		return super.vfunc_key_press_event(event);
	}

	override vfunc_scroll_event(event: Clutter.Event): boolean {
		let delta = 0;
		let animate = false;

		const scrollSource = event.get_scroll_source();
		const direction = event.get_scroll_direction();
		if (scrollSource === Clutter.ScrollSource.WHEEL || scrollSource === Clutter.ScrollSource.UNKNOWN) {
			if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT) {
				delta = -1;
			} else if (direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT) {
				delta = 1;
			}
			animate = true;
		} else if (direction === Clutter.ScrollDirection.SMOOTH) {
			delta = event.get_scroll_delta()[this.orientation]!;
		}

		if (delta === 0) return Clutter.EVENT_STOP;

		const spacing = (this._scrollContainer.get_layout_manager() as Clutter.BoxLayout).spacing;

		let adjustment: St.Adjustment;
		let step: number;
		if (this._orientation === Clutter.Orientation.HORIZONTAL) {
			adjustment = this.hadjustment;
			step = this._itemWidth + spacing;
		} else {
			adjustment = this.vadjustment;
			const rowHeight = get_first_visible_child(this._scrollContainer)?.height;
			step = (rowHeight || this._itemHeight) + spacing;
		}

		// Extend previous animation or current value
		const transition = adjustment.get_transition('value');
		let start = (transition?.interval.final as number | undefined) ?? adjustment.value;
		if ((start < adjustment.value && delta > 0) || (start > adjustment.value && delta < 0)) {
			start = adjustment.value;
		}

		const value = Math.clamp(start + delta * step, adjustment.lower, adjustment.upper);

		if (value === adjustment.value) return Clutter.EVENT_STOP;

		if (animate) {
			adjustment.ease(value, {
				duration: 150,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			adjustment.value = value;
		}

		return Clutter.EVENT_STOP;
	}

	override vfunc_unmap(): void {
		this.resetScrollState();
		super.vfunc_unmap();
	}

	override destroy() {
		this.resetScrollState();
		this.ext.settings.disconnectObject(this);

		super.destroy();
	}
}
