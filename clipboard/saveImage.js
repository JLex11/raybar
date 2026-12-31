import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();
const source = Gio.File.new_for_uri(ARGV[0]);
const chooser = new Gtk.FileChooserNative({action: Gtk.FileChooserAction.SAVE, modal: true});
chooser.set_current_name(source.get_basename());
const loop = new GLib.MainLoop(null, false);
chooser.connect('response', (_dialog, response) => {
    const target = chooser.get_file();
    chooser.destroy();
    if (response === Gtk.ResponseType.ACCEPT && target && !target.equal(source)) {
        try {
            source.copy(target, Gio.FileCopyFlags.OVERWRITE, null, null);
        } catch (error) {
            const message = new Gtk.MessageDialog({text: error.message, buttons: Gtk.ButtonsType.CLOSE});
            message.connect('response', () => loop.quit());
            message.present();
            return;
        }
    }
    loop.quit();
});
chooser.show();
loop.run();
