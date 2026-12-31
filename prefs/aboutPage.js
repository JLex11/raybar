// Spotlight: about preferences page
// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';

import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export function buildAboutPage(metadata) {
    const group = new Adw.PreferencesGroup({title: _('About')});
    const version = metadata['version-name'] ?? String(metadata.version);
    const row = new Adw.ActionRow({title: metadata.name ?? 'Raybar', subtitle: version});
    const copy = new Gtk.Button({icon_name: 'edit-copy-symbolic', tooltip_text: _('Copy version'), valign: Gtk.Align.CENTER});
    copy.connect('clicked', () => copy.get_clipboard().set(version));
    row.add_suffix(copy);
    group.add(row);
    const license = new Adw.ActionRow({title: _('License'), subtitle: 'GPL-3.0-or-later'});
    license.add_suffix(new Gtk.LinkButton({uri: metadata.url, label: _('Repository')}));
    group.add(license);
    return group;
}
