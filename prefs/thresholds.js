import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {_} from './i18n.js';
import {boxedList, buttonRow, colorControls, entryRow, textButton} from './widgets.js';

const KEY = 'usage-thresholds';
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const NEW_COLOR = '#8ab4f8';
const DEFAULTS = [
    {id: 'warning', label: 'Warning', percent: 75, color: '#f6d32d', notify: false},
    {id: 'danger', label: 'Danger', percent: 90, color: '#ff5f57', notify: false},
    {id: 'limit', label: 'Limit reached', percent: 100, color: '#ff2d55', notify: false},
];

const usedText = percent => _('%s%% used').format(Math.round(percent));

function normalize({id, label, percent, color, notify}, index) {
    return {
        id: String(id || `threshold-${index}`),
        label: String(label || _('Threshold')),
        percent: Math.max(0, Math.min(100, Number(percent))),
        color: HEX_COLOR.test(color) ? color.toLowerCase() : NEW_COLOR,
        notify: Boolean(notify),
    };
}

/** The levels of usage that get their own color and can notify. */
export class Thresholds {
    constructor(settings) {
        this._settings = settings;
        this._list = boxedList();
        this.group = new Adw.PreferencesGroup({
            title: _('Thresholds'),
            description: _('Expand a threshold to set percentage, color, and notifications.'),
        });
        this.group.add(new Adw.PreferencesRow({child: this._list}));
        this.group.add(buttonRow(_('Add threshold'), _('Create another usage state.'),
            textButton(_('Add'), () => this._add())));
        this._update();
    }

    get _thresholds() {
        let saved;
        try {
            saved = JSON.parse(this._settings.get_string(KEY));
        } catch {
            return DEFAULTS;
        }
        const thresholds = (Array.isArray(saved) ? saved : [])
            .filter(threshold => Number.isFinite(Number(threshold?.percent)))
            .map(normalize);
        return thresholds.length ? thresholds : DEFAULTS;
    }

    _save(thresholds) {
        const sorted = thresholds.toSorted((a, b) => a.percent - b.percent);
        this._settings.set_string(KEY, JSON.stringify(sorted));
    }

    _change(id, change) {
        this._save(this._thresholds.map(threshold => threshold.id === id ? {...threshold, ...change} : threshold));
    }

    _add() {
        const id = `threshold-${Date.now()}`;
        this._save([...this._thresholds, {id, label: _('Threshold'), percent: 95, color: NEW_COLOR, notify: false}]);
        this._update();
    }

    _delete(id) {
        this._save(this._thresholds.filter(threshold => threshold.id !== id));
        this._update();
    }

    _update() {
        this._list.remove_all();
        for (const threshold of this._thresholds)
            this._list.append(new Gtk.ListBoxRow({child: this._row(threshold)}));
    }

    _row({id, label, percent, color, notify}) {
        const row = new Adw.ExpanderRow({title: label, subtitle: usedText(percent)});

        const name = entryRow(_('Name'), label, _('Threshold name'));
        name.entry.connect('changed', () => {
            row.title = name.entry.text.trim() || _('Threshold');
            this._change(id, {label: row.title});
        });

        const percentRow = new Adw.SpinRow({
            title: _('Percent used'),
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 1, value: percent}),
        });
        percentRow.connect('notify::value', () => {
            row.subtitle = usedText(percentRow.value);
            this._change(id, {percent: Math.round(percentRow.value)});
        });

        const colorRow = new Adw.ActionRow({title: _('Color'), subtitle: color});
        const {entry, button} = colorControls(color, chosen => {
            colorRow.subtitle = chosen;
            this._change(id, {color: chosen});
        });
        colorRow.add_suffix(entry);
        colorRow.activatable_widget = entry;
        row.add_suffix(button);

        const notifyRow = new Adw.SwitchRow({
            title: _('Notify when crossed'),
            subtitle: _('Only notifies when usage moves upward into this threshold.'),
            active: notify,
        });
        notifyRow.connect('notify::active', () => this._change(id, {notify: notifyRow.active}));

        const deleteRow = buttonRow(_('Delete threshold'), '',
            textButton(_('Delete'), () => this._delete(id), ['destructive-action']));
        for (const child of [name.row, percentRow, colorRow, notifyRow, deleteRow])
            row.add_row(child);
        return row;
    }
}
