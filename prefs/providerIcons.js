import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {providerBaseId} from '../core/config.js';
import {customIconFile} from '../core/customIconFiles.js';
import {providerIconPath, resolveProviderIcon, selectedProviderIcon} from '../core/providerMetadata.js';

const BUNDLED_ICONS = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('assets/provider-icons').get_path();

const libraryStyle = style => style === 'color' ? 'color' : 'monochrome';

function iconFile(name) {
    return Gio.File.new_for_path(GLib.path_is_absolute(name) ? name : providerIconPath(name, BUNDLED_ICONS));
}

/** GTK does not fill in `currentColor`, so this keeps a copy of the icon in the text color. */
function themedFile(file, color) {
    const [, bytes] = file.load_contents(null);
    const svg = new TextDecoder().decode(bytes);
    if (!svg.includes('currentColor'))
        return file;
    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, `${file.get_path()}:${color}:${svg}`, -1);
    const name = file.get_basename().replace(/\.svg$/i, '');
    const directory = `${GLib.get_user_cache_dir()}/usagestat-bar/provider-icons`;
    const themed = Gio.File.new_for_path(`${directory}/${name}-${hash.slice(0, 16)}.svg`);
    if (themed.query_exists(null))
        return themed;
    try {
        GLib.mkdir_with_parents(directory, 0o755);
        themed.replace_contents(new TextEncoder().encode(svg.replaceAll('currentColor', color)),
            null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        return themed;
    } catch {
        // A full disk costs the color, not the icon.
        return file;
    }
}

/** Finds the icon of a provider the way the bar does. */
export class ProviderIcons {
    /** `manifestOf(provider)` returns what the provider's plugin says about itself, or null. */
    constructor(settings, choices, manifestOf = () => null) {
        this._settings = settings;
        this._choices = choices;
        this._manifestOf = manifestOf;
    }

    get textColor() {
        return Adw.StyleManager.get_default().dark ? '#ffffff' : '#000000';
    }

    styleOf(provider) {
        return this._choices.get(provider, 'iconStyle') || this._settings.get_string('provider-icon-style');
    }

    /** The library icon someone chose for a provider, if any. */
    chosen(provider) {
        return resolveProviderIcon(this._choices.get(provider, 'iconSource'));
    }

    customFile(path) {
        return customIconFile(path, this.textColor);
    }

    /** The name of a library file, the path of another image, or null. */
    find(provider) {
        const custom = provider.iconPath && this.customFile(provider.iconPath);
        if (custom)
            return custom.get_path();
        const manifest = this._manifestOf(provider);
        const style = this.styleOf(provider);
        const icon = selectedProviderIcon(providerBaseId(provider),
            this._choices.get(provider, 'iconSource'), libraryStyle(style), manifest);
        if (icon && iconFile(icon.file).query_exists(null))
            return icon.file;
        return this._pluginIcon(manifest?.icon, style);
    }

    image(provider) {
        const name = this.find(provider);
        const params = {pixel_size: 24, valign: Gtk.Align.CENTER};
        return name
            ? new Gtk.Image({gicon: this._gicon(name), ...params})
            : new Gtk.Image({icon_name: 'applications-science-symbolic', ...params});
    }

    libraryImage(id, style) {
        const {file} = resolveProviderIcon(id, {style: libraryStyle(style)});
        return new Gtk.Image({gicon: this._gicon(file), pixel_size: 32});
    }

    _gicon(name) {
        const file = iconFile(name);
        return Gio.FileIcon.new(name.endsWith('-color.svg') ? file : themedFile(file, this.textColor));
    }

    _pluginIcon(icon, style) {
        const path = style === 'color'
            ? icon?.colorPath || icon?.variants?.color?.path || icon?.path
            : icon?.monochromePath || icon?.variants?.monochrome?.path || icon?.path;
        return path && GLib.path_is_absolute(path) && GLib.file_test(path, GLib.FileTest.EXISTS) ? path : null;
    }
}
