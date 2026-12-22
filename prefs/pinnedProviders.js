import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {providerDisplayName, providerKey} from '../core/config.js';
import {mergeKeys} from '../hub/store.js';
import {_} from './i18n.js';
import {boxedList, dragHandle, iconButton, makeDraggable, moveItem} from './widgets.js';

const KEY = 'panel-pinned-providers';

function savedKeys(settings) {
    try {
        const saved = JSON.parse(settings.get_string(KEY));
        return Array.isArray(saved) ? saved : [];
    } catch {
        return [];
    }
}

/** Chooses which providers stay in the panel, and in which order. */
export class PinnedProviders {
    constructor(settings) {
        this._settings = settings;
        this._providers = [];
        this._list = boxedList();
        this.row = new Adw.ExpanderRow({
            title: _('Pinned providers'),
            subtitle: _('Fixed providers shown before the scrolling provider slots.'),
        });
        this.row.add_row(new Adw.PreferencesRow({child: this._list}));
    }

    /** The providers that can be pinned. */
    show(providers) {
        this._providers = providers;
        this.update();
    }

    update() {
        this._list.remove_all();
        for (const row of this._rows())
            this._list.append(row);
    }

    save(keys) {
        // Pins of the other source stay saved; the bar ignores unknown keys.
        const merged = mergeKeys(savedKeys(this._settings), this._keys, this._usable(keys));
        this._settings.set_string(KEY, JSON.stringify(merged));
        this.update();
    }

    get _keys() {
        return this._providers.map(providerKey);
    }

    // One panel slot always stays free for the active provider.
    get _slots() {
        return Math.max(0, Math.min(this._settings.get_int('panel-bar-count'), this._providers.length) - 1);
    }

    get _pinned() {
        return this._usable(savedKeys(this._settings));
    }

    _usable(keys) {
        return [...new Set(keys)].filter(key => this._keys.includes(key)).slice(0, this._slots);
    }

    _rows() {
        if (!this._providers.length)
            return [this._message(_('No enabled providers'), _('Enable providers before pinning them.'))];
        const pinned = this._pinned;
        const providers = new Map(this._providers.map(provider => [providerKey(provider), provider]));
        const pinnedRows = pinned.length
            ? pinned.map(key => this._pinnedRow(providers.get(key)))
            : [this._message(_('No pinned providers'), this._slots
                ? _('Pin providers below. The popup opens on the first pinned provider.')
                : _('Show at least two providers before pinning.'))];
        const others = this._providers.filter(provider => !pinned.includes(providerKey(provider)));
        return [...pinnedRows, ...others.map(provider => this._otherRow(provider))];
    }

    _message(title, subtitle) {
        return new Adw.ActionRow({title, subtitle, sensitive: false});
    }

    _pinnedRow(provider) {
        const key = providerKey(provider);
        const row = new Adw.ActionRow({
            title: providerDisplayName(provider),
            subtitle: _('Drag to reorder pinned providers.'),
        });
        row.add_prefix(dragHandle());
        row.add_suffix(iconButton('window-close-symbolic', _('Unpin provider'),
            () => this.save(this._pinned.filter(pinned => pinned !== key))));
        const listRow = new Gtk.ListBoxRow({child: row});
        makeDraggable(listRow, key, (source, target) => {
            const moved = moveItem(this._pinned, source, target);
            if (moved)
                this.save(moved);
        });
        return listRow;
    }

    _otherRow(provider) {
        const row = new Adw.SwitchRow({
            title: providerDisplayName(provider),
            subtitle: this._slots
                ? _('Pin this provider into the panel.')
                : _('Show at least two providers before pinning.'),
            sensitive: this._pinned.length < this._slots,
        });
        row.connect('notify::active', () => this.save([...this._pinned, providerKey(provider)]));
        return row;
    }
}
