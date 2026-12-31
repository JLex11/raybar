import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import { registerClass } from '../common/gjs.js';

@registerClass({
	Properties: {
		'expansion': GObject.ParamSpec.double('expansion', null, null, GObject.ParamFlags.READWRITE, 0, 1, 1),
		'enable-collapse': GObject.ParamSpec.boolean('enable-collapse', null, null, GObject.ParamFlags.READWRITE, true),
	},
})
export class CollapsibleHeaderLayout extends Clutter.BinLayout {
	private _expansion: number = 1;
	private _enableCollapse: boolean = true;

	get expansion() {
		return this._expansion;
	}

	set expansion(value: number) {
		if (this._expansion === value) return;
		this._expansion = value;
		this.notify('expansion');

		this.layout_changed();
	}

	get enableCollapse() {
		return this._enableCollapse;
	}

	set enableCollapse(value: boolean) {
		if (this._enableCollapse === value) return;
		this._enableCollapse = value;
		this.notify('enable-collapse');
		this.layout_changed();
	}

	override vfunc_get_preferred_height(container: Clutter.Actor, for_width: number): [number, number] {
		let [min, nat] = [0, 0];

		const child = container.first_child;
		if (child) {
			[min, nat] = child.get_preferred_height(for_width);

			if (this._enableCollapse) {
				min *= this._expansion;
				nat *= this._expansion;
			}
		}

		return [Math.floor(min), Math.floor(nat)];
	}

	override vfunc_allocate(container: Clutter.Actor, allocation: Clutter.ActorBox): void {
		const child = container.first_child;
		if (child) {
			const [_cmin, cnat] = child.get_preferred_height(allocation.get_width());

			const delta = Math.min(allocation.get_height() - cnat, 0);
			const y = allocation.y1 + delta;
			const box = Clutter.ActorBox.new(allocation.x1, y, allocation.x2, y + cnat);
			child.allocate(box);
		}
	}
}
