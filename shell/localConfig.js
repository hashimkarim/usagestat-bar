// The configuration of the usagestat CLI, read without blocking the desktop.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {configPath, defaultConfig, formatConfigToml, localConfigPaths, parseConfig, startingFrom} from '../core/config.js';
import {fileExists, isNotFound, readText, writeFile} from '../core/files.js';

const {CHANGES_DONE_HINT, CREATED, MOVED_IN, RENAMED} = Gio.FileMonitorEvent;

const readConfig = async (path, cancellable) => parseConfig(await readText(path, cancellable));

// The development CLI starts from the stable one's configuration.
async function initialConfig(path, cancellable) {
    try {
        return path === configPath() ? defaultConfig() : startingFrom(await readConfig(configPath(), cancellable));
    } catch {
        return defaultConfig();
    }
}

export async function hasLocalConfig(cancellable) {
    const found = await Promise.all(localConfigPaths().map(path => fileExists(path, cancellable)));
    return found.includes(true);
}

/** Reads the configuration, creating the default one on first use. Fails only when cancelled. */
export async function loadConfig(binary, cancellable) {
    const path = configPath(binary);
    try {
        return await readConfig(path, cancellable);
    } catch (error) {
        cancellable.set_error_if_cancelled();
        if (!isNotFound(error)) {
            console.error(`UsageStat Bar: failed to read ${path}: ${error.message}`);
            return defaultConfig();
        }
    }
    const config = await initialConfig(path, cancellable);
    try {
        await writeFile(path, formatConfigToml(config), {cancellable});
    } catch (error) {
        cancellable.set_error_if_cancelled();
        console.error(`UsageStat Bar: failed to create ${path}: ${error.message}`);
    }
    return config;
}

function watch(monitor, callback) {
    const id = monitor.connect('changed', (_monitor, file, other, event) =>
        callback(event === RENAMED ? other : file, event));
    return () => {
        monitor.disconnect(id);
        monitor.cancel();
    };
}

function watchFile(path, callback) {
    const monitor = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
    return watch(monitor, (_file, event) => {
        if ([CHANGES_DONE_HINT, MOVED_IN, RENAMED].includes(event))
            callback();
    });
}

/** Calls back when the configuration of either CLI changes. Returns a function that stops watching. */
export function watchConfig(callback) {
    const watches = new Map(localConfigPaths().map(path => [path, watchFile(path, callback)]));
    // A file cannot be watched before its folder exists, so watch for the folder too.
    const parent = Gio.File.new_for_path(GLib.get_user_config_dir());
    const stopParent = watch(parent.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null), (folder, event) => {
        const path = `${folder.get_path()}/config.toml`;
        if (!watches.has(path) || ![CREATED, MOVED_IN, RENAMED].includes(event))
            return;
        watches.get(path)();
        watches.set(path, watchFile(path, callback));
        callback();
    });
    return () => [...watches.values(), stopParent].forEach(stop => stop());
}
