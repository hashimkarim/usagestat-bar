import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import {_} from './i18n.js';

/** A preferences page that lets go of everything it started when its window closes. */
export const Page = GObject.registerClass(
class UsageStatPage extends Adw.PreferencesPage {
    constructor(params) {
        super(params);
        /** Cancelled when the page closes. Commands started by the page use it. */
        this.cancellable = new Gio.Cancellable();
        this._closers = [];
    }

    get closed() {
        return this.cancellable.is_cancelled();
    }

    /** Runs `callback` when the page closes. */
    onClose(callback) {
        this._closers.push(callback);
    }

    /** Connects to an object that outlives the page, such as the settings. */
    listen(object, signal, callback) {
        const id = object.connect(signal, callback);
        this.onClose(() => object.disconnect(id));
    }

    close() {
        this.cancellable.cancel();
        for (const callback of this._closers.splice(0))
            callback();
    }

    /**
     * Asks a question. `responses` maps an ID to a label; the last one is
     * suggested and the first one also stands for closing the dialog.
     */
    ask(heading, body, responses, answered = () => {}) {
        if (this.closed)
            return;
        // Its replacement, Adw.AlertDialog, needs libadwaita 1.5; the desktop apps support 1.4.
        const dialog = new Adw.MessageDialog({transient_for: this.get_root(), modal: true, heading, body});
        const ids = Object.keys(responses);
        for (const id of ids)
            dialog.add_response(id, responses[id]);
        dialog.set_close_response(ids[0]);
        dialog.set_default_response(ids.at(-1));
        if (ids.length > 1)
            dialog.set_response_appearance(ids.at(-1), Adw.ResponseAppearance.SUGGESTED);
        dialog.connect('response', (_dialog, response) => answered(response));
        dialog.present();
    }

    showError(heading, error) {
        this.ask(heading, error.message ?? error, {ok: _('OK')});
    }

    openUri(uri) {
        try {
            Gio.app_info_launch_default_for_uri(uri, null);
        } catch (error) {
            this.showError(_('Could not open browser'), error);
        }
    }
});
