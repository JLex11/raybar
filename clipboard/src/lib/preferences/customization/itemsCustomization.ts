import Adw from 'gi://Adw';
import GObject from 'gi://GObject';

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import Preferences from '../../../prefs.js';
import { registerClass } from '../../common/gjs.js';
import { CharacterItemCustomization } from './items/characterItemCustomization.js';
import { CodeItemCustomization } from './items/codeItemCustomization.js';
import { FileItemCustomization } from './items/fileItemCustomization.js';
import { ImageItemCustomization } from './items/imageItemCustomization.js';
import { LinkItemCustomization } from './items/linkItemCustomization.js';
import { TextItemCustomization } from './items/textItemCustomization.js';

@registerClass({
	Properties: {
		hljs: GObject.ParamSpec.boolean('hljs', null, null, GObject.ParamFlags.READWRITE, false),
	},
})
export class ItemsCustomization extends Adw.PreferencesGroup {
	constructor(
		prefs: Preferences,
		window: Adw.PreferencesWindow,
		cards: Adw.PreferencesGroup,
		separateOnly: (row: Adw.PreferencesRow) => void,
	) {
		super({
			title: _('Previews'),
		});

		cards.add(new TextItemCustomization(prefs));
		const code = new CodeItemCustomization(prefs, separateOnly);
		this.add(code);
		cards.add(new ImageItemCustomization(prefs));
		const file = new FileItemCustomization(prefs, window, separateOnly);
		this.add(file);
		this.add(new LinkItemCustomization(prefs, window, separateOnly));
		this.add(new CharacterItemCustomization(prefs, separateOnly));

		this.bind_property('hljs', code, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
		this.bind_property('hljs', file, 'hljs', GObject.BindingFlags.SYNC_CREATE);
	}
}
