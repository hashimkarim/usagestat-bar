import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {_} from './i18n.js';
import {boxedList, dragHandle, makeDraggable, moveItem} from './widgets.js';

const KEY = 'panel-components';

/** Chooses what the panel shows for a provider, and in which order. */
export class PanelComponents {
    constructor(settings) {
        this._settings = settings;
        this._titles = new Map([
            ['bar', _('Usage bar')],
            ['percent', _('Usage %')],
            ['logo', _('Logo')],
            ['text', _('Text')],
        ]);
        this._shown = boxedList();
        this._hidden = boxedList();
        this.groups = [
            new Adw.PreferencesGroup({
                title: _('Top Bar Components'),
                description: _('Enable components and drag enabled items to set their order.'),
            }),
            new Adw.PreferencesGroup({title: _('Disabled Components')}),
        ];
        [this._shown, this._hidden].forEach((list, index) =>
            this.groups[index].add(new Adw.PreferencesRow({child: list})));
        this._update();
    }

    get _order() {
        const saved = this._settings.get_string(KEY).split(',').map(id => id.trim());
        return [...new Set(saved)].filter(id => this._titles.has(id));
    }

    _save(order) {
        this._settings.set_string(KEY, order.join(',') || 'bar');
        this._update();
    }

    _update() {
        this._shown.remove_all();
        this._hidden.remove_all();
        const order = this._order;
        for (const id of order)
            this._shown.append(this._row(id, true));
        for (const id of this._titles.keys()) {
            if (!order.includes(id))
                this._hidden.append(this._row(id, false));
        }
    }

    _row(id, isShown) {
        const row = new Adw.ActionRow({
            title: this._titles.get(id),
            subtitle: isShown ? _('Shown in the top bar') : _('Hidden'),
        });
        const toggle = new Gtk.Switch({active: isShown, valign: Gtk.Align.CENTER});
        toggle.connect('notify::active', () => {
            const others = this._order.filter(other => other !== id);
            this._save(toggle.active ? [...others, id] : others);
        });
        row.add_suffix(toggle);
        const listRow = new Gtk.ListBoxRow({child: row});
        if (isShown) {
            row.add_prefix(dragHandle());
            makeDraggable(listRow, id, (source, target) => {
                const moved = moveItem(this._order, source, target);
                if (moved)
                    this._save(moved);
            });
        }
        return listRow;
    }
}
