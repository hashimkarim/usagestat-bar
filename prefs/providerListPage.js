import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {providerKey} from '../core/config.js';
import {watchProviderIcons} from '../core/providerIconUpdates.js';
import {_} from './i18n.js';
import {openIconPicker} from './iconPicker.js';
import {Page} from './page.js';
import {ProviderChoices} from './providerChoices.js';
import {ProviderIcons} from './providerIcons.js';
import {choiceRow, iconButton, textButton} from './widgets.js';

const IMAGE_SUFFIXES = ['svg', 'png', 'jpg', 'jpeg', 'webp'];

/**
 * What the lists of local and hub providers share. A subclass draws its rows in
 * `render(expandedKey)` and tells which one is open with `expandedKey`.
 */
export const ProviderListPage = GObject.registerClass(
class UsageStatProviderListPage extends Page {
    constructor(settings, manifestOf) {
        super({title: _('Providers'), icon_name: 'view-grid-symbolic'});
        this._settings = settings;
        this.choices = new ProviderChoices(settings);
        this.icons = new ProviderIcons(settings, this.choices, manifestOf);
        this.iconPicker = null;
        this._openAppearances = new Set();
        this.onClose(() => this.iconPicker?.close());
    }

    /** Draws the list now and whenever the icons change. For subclasses, once they are complete. */
    start(expandedKey = null) {
        const redraw = () => this.render(this.expandedKey);
        this.render(expandedKey);
        this.listen(this._settings, 'changed::provider-icon-style', redraw);
        this.listen(Adw.StyleManager.get_default(), 'notify::dark', redraw);
        this.onClose(watchProviderIcons((_status, changed) => {
            if (!changed)
                return;
            this.iconPicker?.close();
            redraw();
        }));
    }

    /** The provider someone asked to configure, once. */
    takeTarget() {
        const target = this._settings.get_string('preferences-provider') || null;
        if (target)
            this._settings.set_string('preferences-provider', '');
        return target;
    }

    /** Draws the tab of a provider again and keeps it open. */
    redrawProvider(provider) {
        this.render(provider.tabParent || providerKey(provider));
    }

    /** `saveIconPath` is only there when the provider can have an image of its own. */
    appearanceRow(provider, saveIconPath = null) {
        const key = providerKey(provider);
        const row = new Adw.ExpanderRow({title: _('Appearance'), expanded: this._openAppearances.has(key)});
        row.connect('notify::expanded', () => {
            if (row.expanded)
                this._openAppearances.add(key);
            else
                this._openAppearances.delete(key);
        });
        const chooseIcon = id => {
            saveIconPath?.('');
            this.choices.set(provider, 'iconSource', id);
            this.redrawProvider(provider);
        };
        row.add_row(this._styleRow(provider));
        row.add_row(this._libraryRow(provider, chooseIcon));
        if (saveIconPath)
            row.add_row(this._customIconRow(provider, saveIconPath));
        return row;
    }

    _styleRow(provider) {
        return choiceRow(_('Style override'), [
            ['auto', _('Default')],
            ['color', _('Color')],
            ['monochromatic', _('Monochromatic')],
        ], this.choices.get(provider, 'iconStyle'), style => {
            this.choices.set(provider, 'iconStyle', style === 'auto' ? null : style);
            this.redrawProvider(provider);
        }, {subtitle: _('Default follows the global Appearance setting.')});
    }

    _libraryRow(provider, chooseIcon) {
        const selected = this.icons.chosen(provider);
        const choose = textButton(_('Choose…'), () => {
            this.iconPicker?.close();
            const style = this.icons.styleOf(provider);
            this.iconPicker = openIconPicker(this.get_root(), {
                selected: provider.iconPath ? null : selected?.id,
                drawIcon: id => this.icons.libraryImage(id, style),
                chosen: chooseIcon,
            });
            this.iconPicker.connect('close-request', () => {
                this.iconPicker = null;
                return false;
            });
        });
        const reset = iconButton('edit-undo-symbolic', _('Use default icon'), () => chooseIcon(null));
        reset.sensitive = Boolean(selected || provider.iconPath);
        const row = new Adw.ActionRow({
            title: _('Icon library'),
            subtitle: selected?.name || _('Default provider icon'),
            activatable_widget: choose,
        });
        row.add_suffix(choose);
        row.add_suffix(reset);
        return row;
    }

    _customIconRow(provider, saveIconPath) {
        const entry = new Gtk.Entry({
            text: provider.iconPath || '',
            placeholder_text: _('Path to an image'),
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
        const row = new Adw.ActionRow({title: _('Custom icon'), activatable_widget: entry});
        const check = () => {
            const isUsable = !provider.iconPath || this.icons.customFile(provider.iconPath);
            row.subtitle = isUsable
                ? _('Overrides the library icon. SVG, PNG, JPEG or WebP.')
                : _('Image unavailable. Using the library or default icon.');
            entry.css_classes = isUsable ? [] : ['error'];
        };
        const replace = path => {
            entry.text = path;
            this.redrawProvider(provider);
        };
        entry.connect('changed', () => {
            saveIconPath(entry.text.trim());
            check();
        });
        entry.connect('activate', () => this.redrawProvider(provider));
        check();

        row.add_suffix(entry);
        row.add_suffix(textButton(_('Browse'), () => this._browseImages(replace)));
        row.add_suffix(iconButton('edit-clear-symbolic', _('Clear custom icon'), () => replace('')));
        return row;
    }

    async _browseImages(chosen) {
        const filter = new Gtk.FileFilter({name: _('Images (SVG, PNG, JPEG, WebP)')});
        for (const suffix of IMAGE_SUFFIXES)
            filter.add_suffix(suffix);
        const dialog = new Gtk.FileDialog({
            title: _('Choose custom icon'),
            accept_label: _('Choose'),
            default_filter: filter,
        });
        let file;
        try {
            file = await dialog.open(this.get_root(), this.cancellable);
        } catch {
            // Nothing was chosen.
            return;
        }
        const path = file.get_path();
        // A file on another computer may have none.
        if (path)
            chosen(path);
    }
});
