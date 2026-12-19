import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {normalizeBackendSnapshot, normalizeCostSummary} from './cli.js';

const SETUP = 'Enter the hub address and read token in preferences';

export function hubAddress(value) {
    try {
        const uri = GLib.Uri.parse(value.trim(), GLib.UriFlags.NONE);
        if (!uri.get_host() || uri.get_userinfo() !== null || uri.get_query() !== null || uri.get_fragment() !== null
            || !(uri.get_scheme() === 'https' || uri.get_scheme() === 'http' && ['127.0.0.1', '::1'].includes(uri.get_host()))) throw new Error();
        return uri.to_string().replace(/\/+$/, '');
    } catch { throw new Error('Enter an HTTPS hub address (HTTP is allowed only on loopback).'); }
}
const root = () => `${GLib.get_user_config_dir()}/usagestat-bar`;
const file = name => Gio.File.new_for_path(`${root()}/${name}`);
const read = name => JSON.parse(new TextDecoder().decode(file(name).load_contents(null)[1]));
function write(name, value) {
    GLib.mkdir_with_parents(root(), 0o700);
    file(name).replace_contents(new TextEncoder().encode(JSON.stringify(value)), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}
export function saveHubToken(address, token) { write('hub-token', {address: hubAddress(address), token}); }
export function loadHubToken(address) {
    try { const saved = read('hub-token'); return saved.address === hubAddress(address) && typeof saved.token === 'string' ? saved.token : ''; }
    catch { return ''; }
}
export function hubEntries(address) {
    try { const saved = read('hub-entries'); return saved.address === hubAddress(address) ? saved.entries : []; }
    catch { return []; }
}
export function cacheHubEntries(address, document) {
    const known = new Map(hubEntries(address).map(entry => [entry.key, entry.windows]));
    const next = {address: hubAddress(address), entries: document.providers.map(p => {
        const windows = p.snapshot.metrics.filter(m => m.type === 'progress').map(m => ({id: m.id, label: m.label}));
        // A limit that just reset is left out of the reading but still exists.
        const waiting = p.snapshot.resetWindows.length ? known.get(p.key) || [] : [];
        return {key: p.key, providerId: p.providerId, displayName: p.displayName,
            windows: [...windows, ...waiting.filter(old => !windows.some(w => w.id === old.id))]};
    })};
    try { if (JSON.stringify(read('hub-entries')) === JSON.stringify(next)) return; } catch { /* First write. */ }
    write('hub-entries', next);
}
export function watchHubEntries(callback) {
    GLib.mkdir_with_parents(root(), 0o700);
    const monitor = Gio.File.new_for_path(root()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
    monitor.connect('changed', (_monitor, changedFile) => { if (changedFile.get_basename() === 'hub-entries') callback(); });
    return () => monitor.cancel();
}
export function validateHub(document) {
    if (!document || typeof document !== 'object') throw new Error('Malformed hub document');
    if (document.schema !== 'usagestat.hub.v1') {
        const version = Number(/^usagestat\.hub\.v(\d+)$/.exec(document.schema)?.[1]);
        if (!version) throw new Error('No usagestat hub at this address (HTTP 200)');
        throw new Error(version > 1 ? 'This hub is newer than UsageStat Bar. Update UsageStat Bar.'
            : 'This hub is too old. Update usagestat on the hub.');
    }
    const text = v => typeof v === 'string' && v.length > 0;
    const date = v => text(v) && Number.isFinite(Date.parse(v));
    const keys = new Set();
    if (!date(document.generatedAt) || !text(document.hub?.name) || !text(document.hub?.version)
        || !Array.isArray(document.machines) || !Array.isArray(document.providers)
        || !document.costs || typeof document.costs !== 'object' || Array.isArray(document.costs)) throw new Error('Malformed hub document');
    for (const p of document.providers) {
        const s = p?.snapshot;
        if (!text(p.key) || keys.has(p.key) || !text(p.providerId) || !text(p.displayName)
            || !Array.isArray(p.machines) || typeof p.stale !== 'boolean'
            || s?.providerId !== p.providerId || (s.state != null && !text(s.state)) || !date(s.fetchedAt)
            || !Array.isArray(s.metrics) || !Array.isArray(s.resetWindows)) throw new Error('Malformed hub provider');
        keys.add(p.key);
        const ids = new Set();
        for (const m of s.metrics) {
            if (!m || typeof m.type !== 'string') throw new Error('Malformed hub metric');
            if (m.type === 'progress') {
                if (!text(m.id) || ids.has(m.id) || !Number.isFinite(m.used) || !Number.isFinite(m.limit)) throw new Error('Malformed hub window');
                ids.add(m.id);
            }
        }
    }
    return document;
}
export async function fetchHub(address, token, cancellable = new Gio.Cancellable(), timeout = 15) {
    address = hubAddress(address);
    if (!token || /[\r\n]/.test(token)) throw new Error(SETUP);
    const session = new Soup.Session({timeout});
    const message = Soup.Message.new('GET', `${address}/v1/hub/snapshot`);
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    message.get_request_headers().append('Authorization', `Bearer ${token}`);
    let stream;
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeout, () => { timer = 0; cancellable.cancel(); return GLib.SOURCE_REMOVE; });
    try {
        stream = await new Promise((resolve, reject) => session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable,
            (source, result) => { try { resolve(source.send_finish(result)); } catch { reject(new Error('Hub unreachable')); } }));
        const status = message.get_status();
        if ([502, 503, 504].includes(status)) throw new Error('Hub unreachable');
        if (status === 401) throw new Error('Hub rejected the token');
        if (status === 403) throw new Error('Hub rejected the token: a read token is required');
        const chunks = []; let size = 0;
        while (true) {
            const bytes = await new Promise((resolve, reject) => stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable,
                (source, result) => { try { resolve(source.read_bytes_finish(result).get_data()); } catch { reject(new Error('Hub unreachable')); } }));
            if (!bytes.length) break;
            size += bytes.length;
            if (size > 8 * 1024 * 1024) throw new Error('Hub document exceeds 8 MiB');
            chunks.push(bytes);
        }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        let document;
        try { document = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
        catch { throw new Error(`No usagestat hub at this address (HTTP ${status})`); }
        if (status === 404 && document?.error === 'hub_disabled') throw new Error('This server has no hub set up');
        if (status !== 200) throw new Error(`No usagestat hub at this address (HTTP ${status})`);
        return validateHub(document);
    } finally { if (timer) GLib.source_remove(timer); stream?.close(null); session.abort(); }
}
const STALE_MS = 20 * 60 * 1000;
export function hubReadings(document, now = Date.now()) {
    const machineNames = new Map(document.machines.map(machine => [machine.id, machine.name]));
    return document.providers.map(entry => {
        const stale = entry.stale || now - Date.parse(entry.snapshot.fetchedAt) > STALE_MS;
        const snapshot = {
            ...normalizeBackendSnapshot(entry.snapshot, entry.providerId, {hub: true, now}),
            ...hubState(entry.snapshot.state),
            hub: true, stale, machines: entry.machines.map(id => machineNames.get(id) || id),
            dashboardUrl: httpsUrl(entry.usageDashboardUrl), statusPageUrl: httpsUrl(entry.statusPageUrl),
        };
        // The state already says what went wrong; keep only the provider's own words.
        if (snapshot.source === 'error') snapshot.source = null;
        snapshot.usage.badges = snapshot.usage.badges.map(badge => badge.text?.startsWith(`${entry.snapshot.state}: `)
            ? {...badge, text: badge.text.slice(entry.snapshot.state.length + 2)} : badge);
        snapshot.usage.costSummary = normalizeCostSummary(document.costs[entry.providerId], {hub: true, now});
        return {...entry, stale, snapshot};
    });
}
export const httpsUrl = url => /^https:\/\//i.test(url || '') ? url : '';
// What a popup says about one reading besides its numbers.
export function hubNotes(snapshot) {
    return [snapshot.note,
        snapshot.stale ? `Old reading, from ${ageText(snapshot.fetchedAt)}` : '',
        snapshot.resetWindows.length ? `${snapshot.resetWindows.join(', ')} reset; waiting for a new reading` : '',
        snapshot.machines.length ? `From ${snapshot.machines.join(', ')}` : ''].filter(Boolean);
}

// States that describe the account rather than a failure to read it.
const STATE_NOTES = {'no-data': 'This account has no usage yet', unsupported: 'This provider does not report usage'};
const STATE_ERRORS = {
    'missing-auth': 'Sign in on the hub or reporting machine',
    'credential-denied': 'The hub or reporting machine was denied access to the saved login',
    'credential-unavailable': 'The saved login is unavailable on the hub or reporting machine',
    'credential-account-mismatch': 'The saved login belongs to another account',
    'credential-malformed': 'The saved login on the hub or reporting machine is damaged',
    'timed-out': 'The provider did not answer in time',
    failed: 'The hub could not read this provider',
};
export function hubState(state) {
    // A missing or unknown state counts as ready.
    return {error: STATE_ERRORS[state] || '', note: STATE_NOTES[state] || ''};
}

export function ageText(value, now = Date.now()) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

// Owns endpoint identity, cancellation, retained raw readings and cross-process
// credentials. `changed(received)` is called with the entries of a new document,
// or null when only the connection, the clock or the credentials changed.
export class HubSource {
    constructor(settings, changed) {
        this.settings = settings;
        this.changed = changed;
        this.generation = 0;
        this.document = null;
        this.warning = '';
        this.receivedAt = null;
        GLib.mkdir_with_parents(root(), 0o700);
        this.monitor = Gio.File.new_for_path(root()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this.monitor.connect('changed', (_monitor, changedFile) => {
            if (changedFile.get_basename() !== 'hub-token' || !this.selected) return;
            // Cancel at once; one replacement emits several events.
            this.cancel();
            if (this.debounce) GLib.source_remove(this.debounce);
            this.debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                this.debounce = 0;
                this.refresh();
                return GLib.SOURCE_REMOVE;
            });
        });
        // Windows expire and readings go stale without any new response.
        this.clock = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            if (this.selected && this.document && this.signature() !== this.shown) this.notify();
            return GLib.SOURCE_CONTINUE;
        });
    }
    get selected() { return this.settings.get_string('usage-source') === 'hub'; }
    get loading() { return Boolean(this.pending); }
    signature() {
        return JSON.stringify([this.connectionText(), hubReadings(this.document).map(p => [p.key, hubNotes(p.snapshot)])]);
    }
    notify(received = null) {
        this.shown = this.document ? this.signature() : '';
        this.changed(received);
    }
    cancel() { this.generation++; this.cancellable?.cancel(); this.pending = null; }
    reset() { this.cancel(); this.document = null; this.receivedAt = null; this.warning = ''; }
    refresh() {
        if (!this.selected) return Promise.resolve();
        this.pending ||= this.load(this.generation, this.cancellable = new Gio.Cancellable());
        return this.pending;
    }
    async load(generation, cancellable) {
        const address = this.settings.get_string('hub-url');
        const token = loadHubToken(address);
        let received = null;
        let warning = '';
        try {
            if (!token) throw new Error(SETUP);
            const document = await fetchHub(address, token, cancellable);
            if (generation !== this.generation) return;
            this.document = document;
            this.receivedAt = new Date().toISOString();
            cacheHubEntries(address, document);
            received = this.entries();
        } catch (error) { warning = error.message; }
        if (generation !== this.generation) return;
        this.warning = warning;
        this.pending = null;
        this.notify(received);
    }
    entries() {
        const hidden = this.settings.get_strv('hub-hidden-entries');
        return this.document ? hubReadings(this.document).filter(p => !hidden.includes(p.key)) : [];
    }
    // The connection line above retained readings; empty while the hub answers.
    connectionText() {
        if (!this.warning) return '';
        return this.receivedAt ? `${this.warning}. Last connected ${ageText(this.receivedAt)}` : this.warning;
    }
    emptyText() {
        if (this.warning) return this.warning;
        if (!this.document) return 'Waiting for the hub…';
        return this.document.providers.length ? 'All hub entries are hidden' : 'The hub has no providers enabled';
    }
    dispose() {
        this.cancel();
        this.monitor.cancel();
        GLib.source_remove(this.clock);
        if (this.debounce) GLib.source_remove(this.debounce);
    }
}

export function selectedSource(settings) {
    if (settings.get_string('usage-source') === 'hub') return 'hub';
    if (settings.get_boolean('source-selected') || Gio.File.new_for_path(`${GLib.get_user_config_dir()}/usagestat/config.toml`).query_exists(null)
        || Gio.File.new_for_path(`${GLib.get_user_config_dir()}/usagestat-dev/config.toml`).query_exists(null)) return 'local';
    return 'setup';
}
export function hubProvider(entry) {
    return {id: entry.providerId, instanceId: entry.key, name: entry.displayName, displayName: entry.displayName, enabled: true};
}
// One saved list holds both modes' keys. Replace only the keys this view knows.
export function mergeKeys(saved, known, next) {
    const visible = new Set(known);
    return [...next, ...saved.filter(key => !visible.has(key) && !next.includes(key))];
}
