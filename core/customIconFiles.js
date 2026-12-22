// Blocking access to custom icons, for the preferences window and the desktop
// apps. GNOME Shell must not import this module.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {customIconCachePath, customIconSvgFromBytes} from './customIcons.js';

export function customIconSvg(path, neutral) {
    if (!path || !GLib.path_is_absolute(path) || !GLib.file_test(path, GLib.FileTest.IS_REGULAR))
        return '';
    try {
        const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
        return customIconSvgFromBytes(bytes, neutral);
    } catch {
        return '';
    }
}

export function customIconFile(path, neutral) {
    const svg = customIconSvg(path, neutral);
    if (!svg)
        return null;
    try {
        const file = Gio.File.new_for_path(customIconCachePath(svg));
        GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755);
        if (!file.query_exists(null))
            file.replace_contents(new TextEncoder().encode(svg), null, false, Gio.FileCreateFlags.PRIVATE, null);
        return file;
    } catch {
        return null;
    }
}
