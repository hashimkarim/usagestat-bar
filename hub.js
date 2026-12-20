import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {normalizeBackendSnapshot, normalizeCostSummary} from './cli.js';

const SETUP = 'Pair this computer with a hub in preferences';
const PREFIX = 'usagestat-pair:';
const CONNECT_SECONDS = 3;

export function hubAddress(value) {
    try {
        const uri = GLib.Uri.parse(value.trim(), GLib.UriFlags.NONE);
        if (!uri.get_host() || uri.get_userinfo() !== null || uri.get_query() !== null || uri.get_fragment() !== null
            || !(uri.get_scheme() === 'https' || uri.get_scheme() === 'http' && ['127.0.0.1', '::1'].includes(uri.get_host()))) throw new Error();
        return uri.to_string().replace(/\/+$/, '');
    } catch { throw new Error('A hub address must use HTTPS (HTTP is allowed only on loopback).'); }
}
const isHex = (value, length) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);
// Unusable addresses are dropped: a newer hub may list a kind this version does not know.
function hubAddresses(list) {
    return (Array.isArray(list) ? list : []).flatMap(item => {
        try {
            const url = hubAddress(item.url);
            return item.trust === 'ca' || item.trust === 'pin' && url.startsWith('https://') ? [{url, trust: item.trust}] : [];
        } catch { return []; }
    });
}
const root = () => `${GLib.get_user_config_dir()}/usagestat-bar`;
const file = name => Gio.File.new_for_path(`${root()}/${name}`);
const read = name => JSON.parse(new TextDecoder().decode(file(name).load_contents(null)[1]));
function write(name, value) {
    GLib.mkdir_with_parents(root(), 0o700);
    file(name).replace_contents(new TextEncoder().encode(JSON.stringify(value)), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

// The private file `hubs` holds this computer's ID and its paired hubs. The bar
// shows the first; the list leaves room for more.
function savedHubs() {
    try {
        const saved = read('hubs');
        return {id: isHex(saved.id, 32) ? saved.id : '', hubs: Array.isArray(saved.hubs) ? saved.hubs : []};
    } catch { return {id: '', hubs: []}; }
}
export function loadHub() {
    const hub = savedHubs().hubs[0];
    return hub && typeof hub.token === 'string' ? {...hub, addresses: hubAddresses(hub.addresses)} : null;
}
export function saveHub(hub) { write('hubs', {...savedHubs(), hubs: [hub]}); }
export function forgetHub() { write('hubs', {...savedHubs(), hubs: []}); }
function rememberHub(hub, change) {
    const current = loadHub();
    // It may have been replaced or forgotten while a request was running.
    if (current?.token !== hub.token) return;
    const next = {...current, ...change};
    if (JSON.stringify(next) !== JSON.stringify(current)) saveHub(next);
}
function randomHex(bytes) {
    const stream = Gio.File.new_for_path('/dev/urandom').read(null);
    try { return [...stream.read_bytes(bytes, null).get_data()].map(byte => byte.toString(16).padStart(2, '0')).join(''); }
    finally { stream.close(null); }
}
// Permanent: pairing again must find the same computer.
function ownId() {
    const saved = savedHubs();
    if (!saved.id) { saved.id = randomHex(16); write('hubs', saved); }
    return saved.id;
}

export function parsePairingCode(text) {
    const compact = text.replace(/\s+/g, '');
    if (!compact.startsWith(PREFIX)) throw new Error('This is not a pairing code. Run “usagestat hub pair” on the hub to get one.');
    let code;
    try {
        const base64 = compact.slice(PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
        code = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(GLib.base64_decode(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))));
    } catch { throw new Error('This pairing code is incomplete. Copy the whole line.'); }
    if (code?.v !== 1) throw new Error(code?.v > 1 ? 'This hub is newer than UsageStat Bar. Update UsageStat Bar.' : 'This pairing code is incomplete. Copy the whole line.');
    const addresses = hubAddresses(code.addresses);
    if (!isHex(code.secret, 32) || !isHex(code.pin, 64) || !addresses.length) throw new Error('This pairing code is incomplete. Copy the whole line.');
    return {secret: code.secret, pin: code.pin, addresses};
}
const hostName = () => GLib.get_host_name().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64) || 'bar';
const PAIR_ERRORS = {
    invalid_code: 'The hub does not know this pairing code. Make a new one on the hub.',
    code_used: 'This pairing code was already used. Make a new one on the hub.',
    same_machine: 'This computer has the same ID as the hub. Pair another computer.',
    code_expired: 'This pairing code has expired. Make a new one on the hub.',
    access_denied: 'This pairing code does not allow viewing. Make a new one on the hub.',
    too_many_attempts: 'Too many attempts. Wait a minute, then try again.',
    invalid_pairing: 'The hub did not understand the request. Update usagestat and UsageStat Bar.',
    hub_disabled: 'The hub does not know this pairing code. Make a new one on the hub.',
};

// Exchanges a code for a connection. Saves nothing but this computer's ID.
// Trying again with the same attempt is safe if an answer was lost.
export function pairingAttempt(text) { return {...parsePairingCode(text), token: randomHex(32)}; }
export async function pairHub(attempt, cancellable = new Gio.Cancellable(), timeout = 15) {
    const {secret, token, pin, addresses} = attempt;
    const {status, document, address} = await askHub({pin, addresses}, {method: 'POST', path: 'pair', body: {
        schema: 'usagestat.hub-pair.v1', secret, token, access: ['read'],
        peer: {id: ownId(), name: hostName(), kind: 'bar'},
    }}, cancellable, timeout).catch(error => {
        if (!error.unreachable) throw error;
        const hosts = addresses.map(({url}) => url.replace(/^https?:\/\//, '')).join(' or ');
        throw new Error(`Cannot reach the hub at ${hosts}. Both computers must share a network or VPN, and a firewall on the hub must allow the port. A code older than 10 minutes no longer works.`);
    });
    if (PAIR_ERRORS[document?.error]) throw new Error(PAIR_ERRORS[document.error]);
    if (status !== 200 || !document) throw new Error(`No usagestat hub at this address (HTTP ${status})`);
    if (document.schema !== 'usagestat.hub-paired.v1') throw new Error('The hub uses another version of pairing. Update usagestat and UsageStat Bar.');
    if (!isHex(document.hub?.id, 32) || !document.hub.name || !Array.isArray(document.access)) throw new Error('Malformed answer from the hub');
    if (!document.access.includes('read')) throw new Error(PAIR_ERRORS.access_denied);
    const known = hubAddresses(document.hub.addresses);
    return {id: document.hub.id, name: document.hub.name, token, pin, addresses: known.length ? known : addresses, last: address};
}
export function hubEntries() {
    try { const saved = read('hub-entries'); return saved.hub === loadHub()?.id ? saved.entries : []; }
    catch { return []; }
}
export function cacheHubEntries(document) {
    const known = new Map(hubEntries().map(entry => [entry.key, entry.windows]));
    const next = {hub: document.hub.id, entries: document.providers.map(p => {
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
    if (!date(document.generatedAt) || !isHex(document.hub?.id, 32) || !text(document.hub.name) || !text(document.hub.version)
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
const pinOf = certificate => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, new GLib.Bytes(certificate.certificate));

const unreachable = () => Object.assign(new Error('Hub unreachable'), {unreachable: true});
const finish = (start, end) => new Promise((resolve, reject) => start((source, result) => {
    try { resolve(end(source, result)); } catch { reject(unreachable()); }
}));
const MAX_BYTES = 8 * 1024 * 1024;

// Reads to the end, or until `done` says the bytes so far are enough.
async function readBytes(stream, cancellable, done = () => false) {
    let chunks = [], size = 0;
    while (true) {
        const bytes = await finish(callback => stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.read_bytes_finish(result).get_data());
        size += bytes.length;
        if (size > MAX_BYTES) throw new Error('Hub document exceeds 8 MiB');
        if (bytes.length) chunks.push(bytes);
        if (!bytes.length || done(chunks, size)) break;
    }
    const all = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
    return all;
}

// The hub's own listener. GLib reports certificates through signals, sometimes on
// a thread where GJS blocks every callback, so a check there can be skipped. This
// opens the connection itself and sends nothing before it has compared the pin.
async function sendPinned(url, pin, {method, path, token, body}, cancellable, connected) {
    const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
    const host = uri.get_host(), port = uri.get_port() > 0 ? uri.get_port() : 443;
    const client = new Gio.SocketClient({tls: true, enable_proxy: false, tls_validation_flags: Gio.TlsCertificateFlags.NO_FLAGS});
    const connection = await finish(callback => client.connect_async(Gio.NetworkAddress.new(host, port), cancellable, callback),
        (source, result) => source.connect_finish(result));
    try {
        connected();
        const secure = connection instanceof Gio.TcpWrapperConnection ? connection.get_base_io_stream() : connection;
        const certificate = secure instanceof Gio.TlsConnection ? secure.get_peer_certificate() : null;
        if (!certificate || pinOf(certificate) !== pin) throw unreachable();
        const content = body ? new TextEncoder().encode(JSON.stringify(body)) : new Uint8Array();
        const head = new TextEncoder().encode([`${method} ${uri.get_path()}/v1/hub/${path} HTTP/1.1`,
            `Host: ${host.includes(':') ? `[${host}]` : host}:${port}`, 'Connection: close',
            ...token ? [`Authorization: Bearer ${token}`] : [],
            ...body ? ['Content-Type: application/json', `Content-Length: ${content.length}`] : [], '', ''].join('\r\n'));
        const request = new Uint8Array(head.length + content.length);
        request.set(head); request.set(content, head.length);
        await finish(callback => connection.get_output_stream().write_all_async(request, GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.write_all_finish(result));
        let start = -1, length = -1, status = 0, received = '';
        const answer = await readBytes(connection.get_input_stream(), cancellable, (chunks, size) => {
            if (start < 0) {
                received += Array.from(chunks.at(-1), byte => String.fromCharCode(byte)).join('');
                const end = received.indexOf('\r\n\r\n');
                if (end < 0) return size > 65536;
                start = end + 4;
                const lines = received.slice(0, end).split('\r\n');
                status = Number(/^HTTP\/1\.[01] (\d{3})( |$)/.exec(lines[0])?.[1]) || 0;
                length = Number(lines.map(line => /^content-length: *(\d+) *$/i.exec(line)?.[1]).find(Boolean) ?? -1);
            }
            return length < 0 || size >= start + length;
        });
        if (!status || length < 0 || answer.length < start + length) throw unreachable();
        return {status, bytes: answer.subarray(start, start + length)};
    } finally { connection.close_async(GLib.PRIORITY_DEFAULT, null, null); }
}

async function sendPublic(url, {method, path, token, body}, cancellable, connected) {
    const session = new Soup.Session();
    const message = Soup.Message.new(method, `${url}/v1/hub/${path}`);
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    if (token) message.get_request_headers().append('Authorization', `Bearer ${token}`);
    if (body) message.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
    message.connect('starting', connected);
    let stream;
    try {
        stream = await finish(callback => session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.send_finish(result));
        return {status: message.get_status(), bytes: await readBytes(stream, cancellable)};
    } finally { stream?.close(null); session.abort(); }
}

// One request to one address. Throws `unreachable` errors while another address may do better.
async function send(address, pin, request, cancellable) {
    const attempt = new Gio.Cancellable();
    const stop = cancellable.connect(() => attempt.cancel());
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CONNECT_SECONDS, () => { timer = 0; attempt.cancel(); return GLib.SOURCE_REMOVE; });
    const connected = () => { if (timer) GLib.source_remove(timer); timer = 0; };
    try {
        const {status, bytes} = address.trust === 'pin' ? await sendPinned(address.url, pin, request, attempt, connected)
            : await sendPublic(address.url, request, attempt, connected);
        if ([502, 503, 504].includes(status)) throw unreachable();
        let document = null;
        try { document = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); } catch { /* Not a hub. */ }
        return {status, document, address: address.url};
    } finally { connected(); cancellable.disconnect(stop); }
}

// Tries the address that worked last, then the others, until a hub answers.
async function askHub({pin, addresses, last}, request, cancellable, timeout) {
    const ordered = [...addresses].sort((a, b) => (b.url === last) - (a.url === last));
    const limit = new Gio.Cancellable();
    const stop = cancellable.connect(() => limit.cancel());
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeout, () => { timer = 0; limit.cancel(); return GLib.SOURCE_REMOVE; });
    let other = null, failure = null;
    try {
        for (const address of ordered) {
            try {
                const answer = await send(address, pin, request, limit);
                if (answer.document?.schema || typeof answer.document?.error === 'string' || answer.status === 401) return answer;
                other ||= answer;
            } catch (error) { if (!error.unreachable) throw error; failure = error; }
            if (limit.is_cancelled()) break;
        }
        if (other) return other;
        throw failure || unreachable();
    } finally { if (timer) GLib.source_remove(timer); cancellable.disconnect(stop); }
}

export async function fetchHub(hub, cancellable = new Gio.Cancellable(), timeout = 15) {
    if (!hub?.token || /[\r\n]/.test(hub.token) || !hub.addresses.length) throw new Error(SETUP);
    const {status, document, address} = await askHub(hub, {method: 'GET', path: 'snapshot', token: hub.token}, cancellable, timeout);
    if (status === 401) throw new Error('The hub removed this computer. Pair it again');
    if (document?.error === 'access_denied') throw new Error('This computer may not view the hub. Pair it again');
    if (status === 404 && document?.error === 'hub_disabled') throw new Error('The hub has no paired computers. Pair this one again');
    if (status !== 200 || !document) throw new Error(`No usagestat hub at this address (HTTP ${status})`);
    validateHub(document);
    if (document.hub.id !== hub.id) throw new Error('Another hub answered at this address');
    const addresses = hubAddresses(document.hub.addresses);
    rememberHub(hub, {name: document.hub.name, last: address, ...addresses.length ? {addresses} : {}});
    return document;
}
const connectionKey = hub => hub ? `${hub.id} ${hub.token}` : '';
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
            if (changedFile.get_basename() !== 'hubs' || !this.selected) return;
            // Every refresh may record an address; only another connection matters here.
            const next = connectionKey(loadHub());
            if (next === this.connection) return;
            // Cancel at once; one replacement emits several events.
            this.cancel();
            if (this.debounce) GLib.source_remove(this.debounce);
            this.debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                this.debounce = 0;
                const hub = loadHub();
                if (hub?.id !== this.document?.hub.id) this.reset();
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
        const hub = loadHub();
        this.connection = connectionKey(hub);
        let received = null;
        let warning = '';
        try {
            const document = await fetchHub(hub, cancellable);
            if (generation !== this.generation) return;
            this.document = document;
            this.receivedAt = new Date().toISOString();
            cacheHubEntries(document);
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
