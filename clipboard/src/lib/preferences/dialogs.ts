import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

export const AlertDialogBase = (Adw.AlertDialog ?? Adw.MessageDialog) as typeof Adw.AlertDialog;
export const DialogBase = (Adw.Dialog ?? Adw.Window) as typeof Adw.Dialog;

export function setDialogChild(dialog: Adw.Dialog, child: Gtk.Widget): void {
	if (Adw.Dialog && dialog instanceof Adw.Dialog)
		dialog.set_child(child);
	else
		(dialog as unknown as Adw.Window).set_content(child);
}

export function presentDialog(dialog: Adw.Dialog, parent: Gtk.Widget): void {
	if (Adw.Dialog && dialog instanceof Adw.Dialog) {
		dialog.present(parent);
		return;
	}
	const window = dialog as unknown as Gtk.Window;
	const root = parent.get_root();
	if (root instanceof Gtk.Window) window.set_transient_for(root);
	window.set_modal(true);
	window.set_hide_on_close(true);
	window.present();
}

export function chooseDialog(dialog: Adw.AlertDialog, parent: Gtk.Widget): Promise<string> {
	return new Promise((resolve) => {
		const id = dialog.connect('response', (_dialog, response) => {
			dialog.disconnect(id);
			resolve(response);
		});
		presentDialog(dialog, parent);
	});
}
