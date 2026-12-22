// Global keyboard shortcuts. Only GNOME Shell can register them.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import {_} from './i18n.js';
import {buttonRow, textButton} from './widgets.js';

const {CONTROL_MASK, ALT_MASK, SUPER_MASK} = Gdk.ModifierType;

const isFunctionKey = keyval => keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;

/** Calls back with the pressed shortcut, or with null to remove it. */
function askForShortcut(window, title, chosen) {
    // The same kind of dialog as Page.ask(), so all of them look and behave alike.
    const dialog = new Adw.MessageDialog({
        transient_for: window,
        modal: true,
        heading: title,
        body: _('Press a modifier and a key, or a function key. Escape cancels; Backspace removes the shortcut.'),
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('clear', _('Remove shortcut'));
    dialog.set_close_response('cancel');
    dialog.connect('response', (_dialog, response) => {
        if (response === 'clear')
            chosen(null);
    });

    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (_controller, keyval, _keycode, state) => {
        const modifiers = state & Gtk.accelerator_get_default_mod_mask();
        const isGlobal = modifiers & (CONTROL_MASK | ALT_MASK | SUPER_MASK) || isFunctionKey(keyval);
        if (keyval === Gdk.KEY_BackSpace)
            chosen(null);
        else if (keyval !== Gdk.KEY_Escape && isGlobal && Gtk.accelerator_valid(keyval, modifiers))
            chosen(Gtk.accelerator_name(Gdk.keyval_to_lower(keyval), modifiers));
        else if (keyval !== Gdk.KEY_Escape)
            return Gdk.EVENT_STOP;
        dialog.close();
        return Gdk.EVENT_STOP;
    });
    dialog.add_controller(keys);
    dialog.present();
}

function shortcutRow(page, settings, key, title) {
    const button = textButton('', () => askForShortcut(page.get_root(), title,
        shortcut => settings.set_strv(key, shortcut ? [shortcut] : [])));
    const update = () => {
        const [shortcut = ''] = settings.get_strv(key);
        const [isValid, keyval, modifiers] = Gtk.accelerator_parse(shortcut);
        button.label = isValid ? Gtk.accelerator_get_label(keyval, modifiers) : _('Disabled');
    };
    page.listen(settings, `changed::${key}`, update);
    update();
    return buttonRow(title, '', button);
}

export function shortcutsGroup(page, settings) {
    const group = new Adw.PreferencesGroup({
        title: _('Global shortcuts'),
        description: _('Choose shortcuts that work while another app is focused. Shortcuts are disabled until assigned.'),
    });
    for (const [action, title] of [
        ['toggle', _('Show / hide usage')],
        ['previous', _('Previous provider')],
        ['next', _('Next provider')],
        ['refresh', _('Refresh usage')],
        ['preferences', _('Open preferences')],
    ])
        group.add(shortcutRow(page, settings, `usagestat-shortcut-${action}`, title));
    return group;
}
