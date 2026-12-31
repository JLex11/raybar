import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();
const loop = new GLib.MainLoop(null, false);
const entry = new Gtk.Entry();
const window = new Gtk.Window({title: 'Paste target', child: entry});
entry.connect('changed', () => window.title = entry.get_text());
window.present();
entry.grab_focus();
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
