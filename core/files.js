// Non-blocking file access, shared by GNOME Shell and the desktop apps.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'create_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'make_directory_async');
Gio._promisify(Gio.File.prototype, 'set_attributes_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');
Gio._promisify(Gio.OutputStream.prototype, 'close_async');

const PRIVATE_FOLDER = 0o700;
const LISTING_BATCH = 256;

const failedWith = (error, code) => Boolean(error.matches?.(Gio.IOErrorEnum, code));

export const isNotFound = error => failedWith(error, Gio.IOErrorEnum.NOT_FOUND);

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

/** Creates a private folder and the ones above it, unless they exist. */
export async function createFolder(path, cancellable = null) {
    const folder = Gio.File.new_for_path(path);
    try {
        await folder.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable);
    } catch (error) {
        if (failedWith(error, Gio.IOErrorEnum.EXISTS))
            return;
        if (!isNotFound(error))
            throw error;
        await createFolder(GLib.path_get_dirname(path), cancellable);
        await createFolder(path, cancellable);
        return;
    }
    const access = new Gio.FileInfo();
    access.set_attribute_uint32('unix::mode', PRIVATE_FOLDER);
    await folder.set_attributes_async(access, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
}

/** Replaces a private file atomically and returns its new entity tag. */
export async function writeFile(path, data, {etag = null, cancellable = null} = {}) {
    const bytes = new GLib.Bytes(typeof data === 'string' ? new TextEncoder().encode(data) : data);
    await createFolder(GLib.path_get_dirname(path), cancellable);
    const [next] = await Gio.File.new_for_path(path).replace_contents_bytes_async(
        bytes, etag, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
    return next;
}

export const writeJson = (path, value, options) => writeFile(path, JSON.stringify(value), options);

const fileInfo = (path, attributes, cancellable) => Gio.File.new_for_path(path).query_info_async(
    attributes, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);

export async function fileExists(path, cancellable = null) {
    try {
        await fileInfo(path, 'standard::type', cancellable);
        return true;
    } catch {
        return false;
    }
}

export async function isExecutable(path, cancellable = null) {
    try {
        const info = await fileInfo(path, 'standard::type,access::can-execute', cancellable);
        return info.get_file_type() === Gio.FileType.REGULAR && info.get_attribute_boolean('access::can-execute');
    } catch {
        return false;
    }
}

/** When a file last changed, in Unix seconds. */
export async function modifiedAt(path, cancellable = null) {
    const info = await fileInfo(path, 'time::modified', cancellable);
    return info.get_attribute_uint64('time::modified');
}

/** The names of everything in a folder. */
export async function folderNames(path, cancellable = null) {
    const children = await Gio.File.new_for_path(path).enumerate_children_async(
        'standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
    const names = new Set();
    try {
        while (true) {
            const batch = await children.next_files_async(LISTING_BATCH, GLib.PRIORITY_DEFAULT, cancellable);
            if (!batch.length)
                return names;
            for (const info of batch)
                names.add(info.get_name());
        }
    } finally {
        await children.close_async(GLib.PRIORITY_DEFAULT, null);
    }
}

/** Creates an empty private file. Fails with EXISTS when another process has. */
export async function createFile(path, cancellable = null) {
    const stream = await Gio.File.new_for_path(path).create_async(
        Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, cancellable);
    await stream.close_async(GLib.PRIORITY_DEFAULT, null);
}
