// Rows and controls that several preferences pages use.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {_} from './i18n.js';

Gio._promisify(Gtk.FileDialog.prototype, 'open', 'open_finish');
Gio._promisify(Gtk.FileDialog.prototype, 'select_folder', 'select_folder_finish');

const FALLBACK_COLOR = '#8ab4f8';
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const BOUND = Gio.SettingsBindFlags.DEFAULT;

/** A drop-down of [value, label] pairs. Calls back with the chosen value. */
export function choiceRow(title, options, selected, chosen, params = {}) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(options.map(([, label]) => label)),
        selected: Math.max(0, options.findIndex(([value]) => value === selected)),
        ...params,
    });
    row.connect('notify::selected', () => chosen(options[row.selected][0]));
    return row;
}

/** A drop-down that shows and saves one string setting. */
export function settingChoiceRow(settings, key, title, options, params = {}) {
    return choiceRow(title, options, settings.get_string(key), value => settings.set_string(key, value), params);
}

export function settingSpinRow(settings, key, title, [lower, upper], params = {}) {
    const adjustment = new Gtk.Adjustment({lower, upper, step_increment: 1, value: settings.get_int(key)});
    settings.bind(key, adjustment, 'value', BOUND);
    return new Adw.SpinRow({title, adjustment, ...params});
}

export function settingSwitchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', BOUND);
    return row;
}

/** A row with a text field, as {row, entry}. */
export function entryRow(title, text, placeholder, {secret = false} = {}) {
    const params = {text: text ?? '', placeholder_text: placeholder, hexpand: true, valign: Gtk.Align.CENTER};
    const entry = secret
        ? new Gtk.PasswordEntry({...params, show_peek_icon: true})
        : new Gtk.Entry({...params, width_chars: 34});
    const row = new Adw.ActionRow({title, activatable_widget: entry});
    row.add_suffix(entry);
    return {row, entry};
}

/** A row with a large text field, as {row, buffer, buttons}. */
export function textAreaRow(title, text) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        margin_top: 12,
        margin_bottom: 12,
        margin_start: 12,
        margin_end: 12,
    });
    box.append(new Gtk.Label({label: title, xalign: 0, css_classes: ['heading']}));
    const buffer = new Gtk.TextBuffer({text: text ?? ''});
    const view = new Gtk.TextView({
        buffer,
        monospace: true,
        wrap_mode: Gtk.WrapMode.WORD_CHAR,
        top_margin: 8,
        bottom_margin: 8,
        left_margin: 8,
        right_margin: 8,
        vexpand: true,
        hexpand: true,
    });
    box.append(new Gtk.ScrolledWindow({child: view, min_content_height: 120, max_content_height: 220, hexpand: true}));
    const buttons = new Gtk.Box({halign: Gtk.Align.END, spacing: 8});
    box.append(buttons);
    return {row: new Adw.PreferencesRow({child: box}), buffer, buttons};
}

export function textButton(label, clicked, cssClasses = []) {
    const button = new Gtk.Button({label, valign: Gtk.Align.CENTER, css_classes: cssClasses});
    button.connect('clicked', clicked);
    return button;
}

export function iconButton(iconName, tooltip, clicked, cssClasses = []) {
    const button = new Gtk.Button({
        icon_name: iconName,
        tooltip_text: tooltip,
        valign: Gtk.Align.CENTER,
        css_classes: cssClasses,
    });
    button.connect('clicked', clicked);
    return button;
}

/** A row with a title, a subtitle and one button that a click on the row also presses. */
export function buttonRow(title, subtitle, button) {
    const row = new Adw.ActionRow({title, subtitle, activatable_widget: button});
    row.add_suffix(button);
    return row;
}

export function dragHandle() {
    return new Gtk.Image({icon_name: 'list-drag-handle-symbolic', tooltip_text: _('Drag to reorder')});
}

export function boxedList() {
    return new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
}

/** Lets rows of one list be dragged onto each other. `dropped(source, target)` gets their IDs. */
export function makeDraggable(widget, id, dropped) {
    const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
    drag.connect('prepare', () => {
        const value = new GObject.Value();
        value.init(GObject.TYPE_STRING);
        value.set_string(id);
        return Gdk.ContentProvider.new_for_value(value);
    });
    widget.add_controller(drag);

    const drop = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
    drop.connect('drop', (_target, source) => {
        dropped(source, id);
        return true;
    });
    widget.add_controller(drop);
}

/** Moves one item to the place of another. Returns null when that changes nothing. */
export function moveItem(items, source, target) {
    const from = items.indexOf(source);
    const to = items.indexOf(target);
    if (from < 0 || to < 0 || from === to)
        return null;
    const moved = items.toSpliced(from, 1);
    moved.splice(to, 0, source);
    return moved;
}

function parseColor(hex) {
    const rgba = new Gdk.RGBA();
    if (!rgba.parse(hex))
        rgba.parse(FALLBACK_COLOR);
    return rgba;
}

function formatColor({red, green, blue}) {
    const channel = value => Math.round(value * 255).toString(16).padStart(2, '0');
    return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

/** A color button and a text field that follow each other. `changed` gets every new color. */
export function colorControls(color, changed) {
    const entry = new Gtk.Entry({
        text: color,
        placeholder_text: FALLBACK_COLOR,
        width_chars: 9,
        max_width_chars: 9,
        valign: Gtk.Align.CENTER,
    });
    const button = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({with_alpha: false}),
        rgba: parseColor(color),
        valign: Gtk.Align.CENTER,
    });
    let current = color;
    const apply = value => {
        const next = value.trim().toLowerCase();
        if (!HEX_COLOR.test(next) || next === current)
            return;
        current = next;
        entry.set_text(next);
        button.set_rgba(parseColor(next));
        changed(next);
    };
    entry.connect('changed', () => apply(entry.get_text()));
    button.connect('notify::rgba', () => apply(formatColor(button.get_rgba())));
    return {entry, button};
}
