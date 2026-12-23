// Blocking access to this computer's usagestat setup, for the preferences window
// and the desktop apps. GNOME Shell must not import this module; it would freeze
// the desktop while a file or a login shell is slow.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {LOGIN_SHELL_LOOKUP, usagestatPaths} from './cli.js';
import {configPath, defaultConfig, formatConfigToml, localConfigPaths, parseConfig, startingFrom, usageSource} from './config.js';
import {isNotFound} from './files.js';

/** Where the settings say usage comes from, see `usageSource`. */
export const selectedSource = settings => usageSource(settings,
    localConfigPaths().some(path => GLib.file_test(path, GLib.FileTest.EXISTS)));

export function findAiUsage(override = '') {
    const installed = usagestatPaths(override).find(path =>
        GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE) && !GLib.file_test(path, GLib.FileTest.IS_DIR)) ?? null;
    if (installed || override)
        return installed;
    try {
        const process = Gio.Subprocess.new(LOGIN_SHELL_LOOKUP,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const [, stdout] = process.communicate_utf8(null, null);
        return stdout.trim() || null;
    } catch {
        return null;
    }
}

function readConfig(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return parseConfig(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
}

function writeConfig(config, path) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    Gio.File.new_for_path(path).replace_contents(
        new TextEncoder().encode(formatConfigToml(config)), null, false,
        Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE, null);
}

// The development CLI starts from the stable one's configuration.
function initialConfig(path) {
    try {
        return path === configPath() ? defaultConfig() : startingFrom(readConfig(configPath()));
    } catch {
        return defaultConfig();
    }
}

/** Writes the first configuration of a CLI. Fails when that is not possible. */
export function createConfig(binary = '') {
    const path = configPath(binary);
    const config = initialConfig(path);
    writeConfig(config, path);
    return config;
}

export function loadConfig(binary = '') {
    const path = configPath(binary);
    try {
        return readConfig(path);
    } catch (error) {
        if (!isNotFound(error)) {
            console.error(`UsageStat Bar: failed to read ${path}: ${error.message}`);
            return defaultConfig();
        }
    }
    try {
        return createConfig(binary);
    } catch (error) {
        console.error(`UsageStat Bar: failed to create ${path}: ${error.message}`);
        return initialConfig(path);
    }
}

/** The configuration as it is saved now, or null when there is none. Fails when it cannot be read in full. */
export function savedConfig(binary = '') {
    let config;
    try {
        config = readConfig(configPath(binary));
    } catch (error) {
        if (isNotFound(error))
            return null;
        throw error;
    }
    if (config.error)
        throw new Error(config.error);
    return config;
}

export function saveConfig(config, binary = '') {
    writeConfig(config, configPath(binary));
}

// Read the installed bundle instead of treating the desktop's preset IDs as
// the complete CLI catalog. This also picks up new plugins after CLI upgrades.
export function bundledProviderIds(binary) {
    const ids = new Set();
    if (!binary) return ids;
    let executable = GLib.canonicalize_filename(binary, null);
    const seen = new Set();
    while (!seen.has(executable)) {
        seen.add(executable);
        try {
            executable = GLib.canonicalize_filename(GLib.file_read_link(executable), GLib.path_get_dirname(executable));
        } catch { break; }
    }
    const bin = GLib.path_get_dirname(executable);
    const profile = GLib.path_get_basename(executable).includes('usagestat-dev') ? 'usagestat-dev' : 'usagestat';
    const directories = [GLib.build_filenamev([bin, 'plugins'])];
    if (GLib.path_get_basename(bin) === 'bin') {
        const prefix = GLib.path_get_dirname(bin);
        directories.push(...['share', 'lib'].map(dir => GLib.build_filenamev([prefix, dir, profile, 'plugins'])),
            GLib.build_filenamev([prefix, 'plugins']));
    }
    if (GLib.path_get_basename(bin) === 'MacOS')
        directories.push(GLib.build_filenamev([GLib.path_get_dirname(bin), 'Resources', 'plugins']));
    for (const path of directories) {
        let children;
        try {
            const directory = Gio.File.new_for_path(path);
            children = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            for (let child; (child = children.next_file(null));) {
                try {
                    const file = directory.get_child(child.get_name()).get_child('plugin.json');
                    const manifest = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
                    if (typeof manifest.id === 'string') ids.add(manifest.id);
                } catch { /* Non-plugin entries and unreadable manifests are not catalog entries. */ }
            }
        } catch { /* This installation layout is absent or unreadable. */ }
        finally { children?.close(null); }
    }
    return ids;
}
