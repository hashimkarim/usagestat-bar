// This computer's hub connection and the entries it last showed.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {createFolder, readFile, readJson, writeJson} from '../core/files.js';
import {hubAddresses, isHex} from './address.js';

const directory = () => `${GLib.get_user_config_dir()}/usagestat-bar`;
const path = name => `${directory()}/${name}`;

// The private file `hubs` holds this computer's ID and its paired hubs. The bar
// shows the first; the list leaves room for more.
async function savedHubs() {
    try {
        const {bytes, etag} = await readFile(path('hubs'));
        const saved = JSON.parse(new TextDecoder().decode(bytes));
        return {
            etag,
            id: isHex(saved.id, 32) ? saved.id : '',
            hubs: Array.isArray(saved.hubs) ? saved.hubs : [],
        };
    } catch {
        return {etag: null, id: '', hubs: []};
    }
}

function firstHub({hubs: [hub]}) {
    return typeof hub?.token === 'string' ? {...hub, addresses: hubAddresses(hub.addresses)} : null;
}

async function saveHubs(hubs) {
    const {id} = await savedHubs();
    await writeJson(path('hubs'), {id, hubs});
}

export const loadHub = async () => firstHub(await savedHubs());
export const saveHub = hub => saveHubs([hub]);
export const forgetHub = () => saveHubs([]);

/** Records what a hub said about itself, unless it was replaced or forgotten meanwhile. */
export async function rememberHub(hub, change) {
    const {etag, ...saved} = await savedHubs();
    const current = firstHub(saved);
    if (current?.token !== hub.token)
        return;
    const next = {...current, ...change};
    if (JSON.stringify(next) === JSON.stringify(current))
        return;
    try {
        await writeJson(path('hubs'), {...saved, hubs: [next]}, {etag});
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
            throw error;
    }
}

/** Permanent: pairing again must find the same computer. */
export async function ownId(createId) {
    const {id, hubs} = await savedHubs();
    if (id)
        return id;
    const created = createId();
    await writeJson(path('hubs'), {id: created, hubs});
    return created;
}

export async function hubEntries() {
    try {
        const saved = await readJson(path('hub-entries'));
        return saved.hub === (await loadHub())?.id ? saved.entries : [];
    } catch {
        return [];
    }
}

function entryToCache({key, providerId, displayName, snapshot}, knownWindows) {
    const windows = snapshot.metrics
        .filter(metric => metric.type === 'progress')
        .map(({id, label}) => ({id, label}));
    // A limit that just reset is left out of the reading but still exists.
    const waiting = snapshot.resetWindows.length
        ? knownWindows.filter(old => !windows.some(window => window.id === old.id))
        : [];
    return {key, providerId, displayName, windows: [...windows, ...waiting]};
}

export async function cacheHubEntries(document) {
    const previous = await hubEntries();
    const known = new Map(previous.map(entry => [entry.key, entry.windows]));
    const entries = document.providers.map(provider => entryToCache(provider, known.get(provider.key) || []));
    if (JSON.stringify(previous) !== JSON.stringify(entries))
        await writeJson(path('hub-entries'), {hub: document.hub.id, entries});
}

/**
 * Calls back when one of the named files changes. Read them after `ready`; an
 * earlier change can go unnoticed. `stop` ends watching.
 */
export function watchHubFiles(names, callback) {
    const cancellable = new Gio.Cancellable();
    let monitor = null, id = 0;
    const start = async () => {
        // A folder that does not exist yet cannot be watched.
        await createFolder(directory(), cancellable);
        cancellable.set_error_if_cancelled();
        monitor = Gio.File.new_for_path(directory()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        id = monitor.connect('changed', (_monitor, file) => {
            if (names.includes(file.get_basename()))
                callback();
        });
    };
    const ready = start().catch(error => {
        if (!cancellable.is_cancelled())
            console.error(`UsageStat Bar: failed to watch ${directory()}: ${error.message}`);
    });
    const stop = () => {
        cancellable.cancel();
        monitor?.disconnect(id);
        monitor?.cancel();
    };
    return {ready, stop};
}

export function hubProvider({key, providerId, displayName}) {
    return {id: providerId, instanceId: key, name: displayName, displayName, enabled: true};
}

/** One saved list holds both modes' keys. Replace only the keys this view knows. */
export function mergeKeys(saved, known, next) {
    const visible = new Set(known);
    return [...next, ...saved.filter(key => !visible.has(key) && !next.includes(key))];
}
