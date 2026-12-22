// Non-blocking file access, shared by GNOME Shell and the desktop apps.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'create_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

const PRIVATE_DIRECTORY = 0o700;

export const isNotFound = error => Boolean(error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND));

export async function readFile(path, cancellable = null) {
    const [bytes, etag] = await Gio.File.new_for_path(path).load_contents_async(cancellable);
    return {bytes, etag};
}

export async function readText(path, cancellable = null) {
    const {bytes} = await readFile(path, cancellable);
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

export async function readJson(path, cancellable = null) {
    return JSON.parse(await readText(path, cancellable));
}

/** Replaces a private file atomically and returns its new entity tag. */
export async function writeFile(path, data, {etag = null, cancellable = null} = {}) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (GLib.mkdir_with_parents(GLib.path_get_dirname(path), PRIVATE_DIRECTORY) !== 0)
        throw new Error(`Cannot create the folder for ${path}`);
    const [next] = await Gio.File.new_for_path(path).replace_contents_bytes_async(
        new GLib.Bytes(bytes), etag, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
    return next;
}

export const writeJson = (path, value, options) => writeFile(path, JSON.stringify(value), options);

export const fileExists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

/** When a file last changed, in Unix seconds. */
export async function modifiedAt(path, cancellable = null) {
    const info = await Gio.File.new_for_path(path).query_info_async(
        'time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
    return info.get_attribute_uint64('time::modified');
}

/** Creates an empty private file. Fails with EXISTS when another process has. */
export async function createFile(path) {
    const stream = await Gio.File.new_for_path(path).create_async(
        Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, null);
    stream.close(null);
}
