// The configuration of the usagestat CLI, read without blocking the desktop.
import Gio from 'gi://Gio';
import {configPath, defaultConfig, formatConfigToml, parseConfig} from '../core/config.js';
import {isNotFound, readText, writeFile} from '../core/files.js';

const readConfig = async path => parseConfig(await readText(path));

// The development CLI starts from the stable one's configuration.
async function initialConfig(path) {
    try {
        return path === configPath() ? defaultConfig() : await readConfig(configPath());
    } catch {
        return defaultConfig();
    }
}

/** Reads the configuration, creating the default one on first use. */
export async function loadConfig(binary) {
    const path = configPath(binary);
    try {
        return await readConfig(path);
    } catch (error) {
        if (!isNotFound(error)) {
            console.error(`UsageStat Bar: failed to read ${path}: ${error.message}`);
            return defaultConfig();
        }
    }
    const config = await initialConfig(path);
    await writeFile(path, formatConfigToml(config));
    return config;
}

/** Calls back when the configuration of either CLI changes. Returns a function that stops watching. */
export function watchConfig(callback) {
    const monitors = [configPath(), configPath('usagestat-dev')].map(path =>
        Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null));
    for (const monitor of monitors) {
        monitor.connect('changed', (_monitor, _file, _other, event) => {
            if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT || event === Gio.FileMonitorEvent.RENAMED)
                callback();
        });
    }
    return () => monitors.forEach(monitor => monitor.cancel());
}
