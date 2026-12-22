import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {providerIconChoices, providerIconVersion} from '../core/providerMetadata.js';
import {_} from './i18n.js';
import {textButton} from './widgets.js';

function iconTile(name, image) {
    const tile = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, margin_top: 8, margin_bottom: 8});
    tile.append(image);
    tile.append(new Gtk.Label({
        label: name,
        wrap: true,
        justify: Gtk.Justification.CENTER,
        max_width_chars: 13,
        width_chars: 13,
    }));
    return tile;
}

/**
 * Opens a window with every icon of the library and returns it. `drawIcon(id)`
 * makes the image of an icon. `chosen` gets the ID of the clicked icon, or null
 * for the default one.
 */
export function openIconPicker(parent, {selected, drawIcon, chosen}) {
    const icons = providerIconChoices();
    const window = new Adw.Window({
        title: _('Choose provider icon'),
        transient_for: parent,
        modal: true,
        destroy_with_parent: true,
        default_width: 660,
        default_height: 560,
    });
    const choose = id => {
        chosen(id);
        window.close();
    };

    const grid = new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        homogeneous: true,
        min_children_per_line: 2,
        max_children_per_line: 5,
        row_spacing: 6,
        column_spacing: 6,
        valign: Gtk.Align.START,
        margin_start: 12,
        margin_end: 12,
        margin_bottom: 12,
    });
    for (const {id, name} of icons) {
        const button = new Gtk.Button({
            child: iconTile(name, drawIcon(id)),
            tooltip_text: name,
            css_classes: [id === selected ? 'suggested-action' : 'flat'],
        });
        button.connect('clicked', () => choose(id));
        grid.append(new Gtk.FlowBoxChild({child: button, name: id}));
    }

    const empty = new Gtk.Label({label: _('No matching icons'), visible: false, margin_bottom: 16});
    const search = new Gtk.SearchEntry({
        placeholder_text: _('Search providers and products…'),
        margin_start: 16,
        margin_end: 16,
        margin_top: 8,
        margin_bottom: 12,
    });
    search.connect('search-changed', () => {
        const found = new Set(providerIconChoices(search.text).map(({id}) => id));
        grid.set_filter_func(child => found.has(child.name));
        empty.visible = found.size === 0;
    });

    const footer = new Gtk.Box({spacing: 12, margin_start: 16, margin_end: 16, margin_bottom: 16});
    footer.append(new Gtk.Label({
        label: _('%d icons · provider-icons %s').format(icons.length, providerIconVersion),
        xalign: 0,
        hexpand: true,
        css_classes: ['dim-label'],
    }));
    footer.append(textButton(_('Use default icon'), () => choose(null)));

    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    content.append(new Adw.HeaderBar({title_widget: new Gtk.Label({label: _('Choose provider icon')})}));
    content.append(search);
    content.append(new Gtk.ScrolledWindow({child: grid, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER}));
    content.append(empty);
    content.append(footer);
    window.set_content(content);
    window.present();
    search.grab_focus();
    return window;
}
