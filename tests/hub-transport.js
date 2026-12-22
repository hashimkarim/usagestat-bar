import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {hubAddress} from '../hub/address.js';
import {fetchHub} from '../hub/client.js';
import {parsePairingCode, pairingAttempt, pairHub} from '../hub/pairing.js';
import {hubState} from '../hub/readings.js';
import {hubEntries, watchHubFiles, cacheHubEntries, saveHub, loadHub, forgetHub} from '../hub/store.js';
import {HubSource} from '../hub/source.js';
import {trackSources} from './live-sources.js';
import {connection, encodeCode, fixture, pairing, startHub} from './hub-fixture.js';

const TOKEN = 'fixture-read-token';
function check(ok, name) { if (!ok) throw new Error(name); print(`ok - ${name}`); }
async function message(action, secrets) {
    try { await action(); return ''; } catch (error) {
        check(!secrets.some(secret => `${error.message}${error.stack}`.includes(secret)), 'failure text has no secret');
        return error.message;
    }
}
const failure = (...args) => message(() => fetchHub(...args), [TOKEN]);

for (const url of ['http://example.com', 'http://localhost', 'https://user:pass@example.com', 'https://example.com?q=x', 'https://example.com#x', 'example.com', '']) {
    let rejected = false;
    try { hubAddress(url); } catch { rejected = true; }
    check(rejected, `address refused: ${url || '(empty)'}`);
}
check(hubAddress(' https://example.com/usage/ ') === 'https://example.com/usage', 'HTTPS path prefix accepted');
check(hubAddress('http://[::1]:80/prefix/') === 'http://[::1]:80/prefix', 'IPv6 loopback accepted');

const example = pairing();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const {v: _version, ...content} = example.content;
check(same(parsePairingCode(example.code), content), 'the contract’s code decodes to its content');
check(same(parsePairingCode(`  ${example.code.slice(0, 90)}\n ${example.code.slice(90)}\n`), content), 'white space in a pasted code is ignored');
for (const [text, says] of [
    ['', 'not a pairing code'], ['https://hub.example', 'not a pairing code'], [example.code.slice(0, 120), 'incomplete'],
    [encodeCode({...example.content, v: 2}), 'Update UsageStat Bar'], [encodeCode({...example.content, pin: 'x'}), 'incomplete'],
    [encodeCode({...example.content, addresses: [{url: 'http://192.168.1.20:6737', trust: 'pin'}]}), 'incomplete'],
    [encodeCode(null), 'incomplete'],
]) check((await message(async () => parsePairingCode(text), [example.content.secret])).includes(says), `code refused: ${says}`);

const hub = startHub();
const address = `${hub.address}/prefix`;
const prefixed = [{url: address, trust: 'ca'}];
hub.addresses = hub.body.hub.addresses = prefixed;
hub.code = example.content.secret;
const codeFor = (addresses, more = {}) => encodeCode({...example.content, addresses, ...more});
const attempt = pairingAttempt(codeFor(prefixed));
const paired = await pairHub(attempt);
check(await loadHub() === null, 'pairing alone saves no connection');
const keys = value => Object.keys(value).sort();
const [request] = hub.pairings;
check(same(keys(request), keys(example.request)) && same(keys(request.peer), keys(example.request.peer)) && request.peer.kind === 'bar'
    && same(request.access, ['read']) && /^[0-9a-f]{64}$/.test(request.token) && /^[0-9a-f]{32}$/.test(request.peer.id)
    && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(request.peer.name), 'the request has the contract’s form');
check(paired.id === example.answer.hub.id && paired.token === request.token && paired.last === address, 'the answer becomes a connection');
await pairHub(attempt);
check(hub.pairings[1].token === request.token, 'a repeated attempt is the same request');
await pairHub(pairingAttempt(codeFor(prefixed)));
check(hub.pairings[2].token !== request.token && hub.pairings[2].peer.id === request.peer.id, 'a new attempt has a new token and the same computer ID');
hub.code = 'another';
check((await message(() => pairHub(attempt), [attempt.secret, attempt.token])).includes('does not know'), 'an unknown code is explained');
check((await message(() => pairHub(pairingAttempt(codeFor([{url: 'https://127.0.0.1:1', trust: 'pin'}]))), [attempt.secret])).includes('127.0.0.1:1. Both computers'),
    'an unreachable hub names the addresses tried');

const saved = connection(hub, TOKEN, {addresses: prefixed, last: address});
await saveHub(saved);
const hubsPath = `${GLib.get_user_config_dir()}/usagestat-bar/hubs`;
const mode = Gio.File.new_for_path(hubsPath).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
check((mode & 0o777) === 0o600, 'the connection file is private');
check((await loadHub()).token === TOKEN, 'the connection is kept');

const before = hub.calls;
const document = await fetchHub(saved);
check(document.providers.length === 5 && hub.calls === before + 1, 'one request returns every entry');
check(hub.path === '/prefix/v1/hub/snapshot' && hub.method === 'GET' && hub.tokens.at(-1) === `Bearer ${TOKEN}`, 'authenticated GET under the prefix');

const disabled = '{"error":"hub_disabled"}';
for (const [status, body, expected] of [
    [502, '<html>', 'Hub unreachable'], [503, '', 'Hub unreachable'], [503, '{"error":"busy"}', 'Hub unreachable'], [504, '{}', 'Hub unreachable'],
    [401, '', 'removed this computer'], [403, '{"error":"access_denied"}', 'may not view'],
    [404, disabled, 'no paired computers'], [404, '{}', 'No usagestat hub at this address (HTTP 404)'], [404, 'null', '(HTTP 404)'],
    [500, '{}', '(HTTP 500)'], [200, '<html>', 'No usagestat hub at this address (HTTP 200)'], [200, '{}', '(HTTP 200)'],
    [200, '{"schema":"usagestat.hub.v2"}', 'Update UsageStat Bar'], [200, '{"schema":"usagestat.hub.v1"}', 'Malformed'],
]) {
    hub.status = status; hub.body = body;
    check((await failure(saved)).includes(expected), `HTTP ${status} ${body.slice(0, 32)}: ${expected}`);
}

const other = startHub();
hub.status = 302; hub.body = ''; hub.headers = {Location: `${other.address}/v1/hub/snapshot`};
check((await failure(saved)).includes('(HTTP 302)') && other.calls === 0, 'redirects are not followed');
other.close();
hub.status = 200; hub.headers = {};

hub.body = `"${'x'.repeat(8 * 1024 * 1024 + 1)}"`;
check((await failure(saved)).includes('8 MiB'), 'oversized answers are refused');

hub.body = fixture(); hub.hold = true;
check(await failure(saved, new Gio.Cancellable(), 1) === 'Hub unreachable', 'a silent hub times out');
hub.release();

const twice = fixture(); twice.providers.push(twice.providers[0]); hub.body = twice;
check((await failure(saved)).includes('Malformed'), 'duplicate keys are refused');
const stranger = fixture(); stranger.hub.id = 'ab'.repeat(16); hub.body = stranger;
check((await failure(saved)).includes('Another hub'), 'another hub at the address is refused');
const loose = fixture(); delete loose.providers[0].snapshot.state; loose.providers[1].snapshot.state = 'from-the-future'; loose.later = 1; hub.body = loose;
check((await fetchHub(saved)).providers.length === 5, 'missing or unknown states and fields are accepted');
for (const state of [undefined, null, 'ready', 'from-the-future']) check(!hubState(state).error && !hubState(state).note, `state ${state} counts as ready`);
for (const state of ['no-data', 'unsupported']) check(!hubState(state).error && hubState(state).note, `${state} is a neutral message`);
for (const state of ['missing-auth', 'credential-denied', 'credential-unavailable', 'credential-account-mismatch', 'credential-malformed', 'timed-out', 'failed'])
    check(hubState(state).error && !hubState(state).error.includes(state), `${state} is a readable error`);

await cacheHubEntries(fixture());
const reset = fixture(); reset.providers[0].snapshot.metrics.shift(); reset.providers[0].snapshot.resetWindows = ['Session'];
await cacheHubEntries(reset);
check((await hubEntries())[0].windows.some(window => window.id === 'Session'), 'a limit that just reset stays selectable');
const cached = new TextDecoder().decode(Gio.File.new_for_path(hubsPath.replace('hubs', 'hub-entries')).load_contents(null)[1]);
check(!cached.includes(TOKEN) && !cached.includes('"used"'), 'the entry cache has no token or readings');

// Showing usage matters more than saving what the preferences list.
const entriesFile = Gio.File.new_for_path(hubsPath.replace('hubs', 'hub-entries'));
entriesFile.delete(null);
entriesFile.get_child('blocked').make_directory_with_parents(null);
hub.body = fixture(); hub.body.hub.addresses = prefixed;
await saveHub(saved);
const settings = {get_string: () => 'hub', get_strv: () => []};
let shown = null;
const source = new HubSource(settings, received => { shown = received; });
await source.refresh();
check(shown?.length === 5 && source.warning === '' && source.entries().length === 5, 'a reading is shown when its entries cannot be saved');
entriesFile.get_child('blocked').delete(null);
entriesFile.delete(null);
source.dispose();

let noticed = 0;
const watch = watchHubFiles(['hubs'], () => noticed++);
await watch.ready;
await saveHub({...saved, name: 'renamed'});
for (let turn = 0; turn < 50 && !noticed; turn++) await new Promise(resolve => setTimeout(resolve, 20));
watch.stop();
check(noticed > 0, 'every change after ready is noticed');
await saveHub(saved);

const {live, restore} = trackSources();
hub.hold = true;
const leaving = new HubSource(settings, () => {});
const ended = leaving.refresh();
while (!hub.held.length) await new Promise(resolve => setTimeout(resolve, 20));
const running = live.size;
leaving.dispose();
check(running >= 2 && live.size === 0, 'leaving during a request leaves no timer behind');
hub.release();
await ended;
restore();

await saveHub({...saved, id: 'ab'.repeat(16)});
check((await hubEntries()).length === 0, 'entries belong to one hub');
await forgetHub();
check(await loadHub() === null && JSON.parse(new TextDecoder().decode(GLib.file_get_contents(hubsPath)[1])).id === request.peer.id,
    'forgetting a hub keeps this computer’s ID');
hub.close();

// Addresses and certificates.
const settle = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => { resolve(); return GLib.SOURCE_REMOVE; }));
const openssl = GLib.find_program_in_path('openssl');
if (!openssl) throw new Error('openssl is required for the certificate check');
const directory = GLib.get_user_config_dir();
const run = (...args) => Gio.Subprocess.new([openssl, ...args], Gio.SubprocessFlags.STDERR_SILENCE).wait_check(null);
const makeCertificate = (name, ...more) => {
    run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', `/CN=${name}`,
        '-keyout', `${directory}/${name}.key`, '-out', `${directory}/${name}.crt`, ...more);
    return Gio.TlsCertificate.new_from_files(`${directory}/${name}.crt`, `${directory}/${name}.key`);
};
const pinOf = certificate => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, new GLib.Bytes(certificate.certificate));
const own = makeCertificate('hub'), foreign = makeCertificate('foreign');
const secure = startHub({certificate: own}), stand_in = startHub({certificate: foreign});
const pinned = {...connection(secure, TOKEN), pin: pinOf(own)};
const at = (...urls) => ({...pinned, addresses: urls.map(url => ({url, trust: 'pin'})), last: urls[0]});
check((await fetchHub(at(secure.address))).providers.length === 5, 'the pinned certificate is accepted');
check(await failure({...at(secure.address), addresses: [{url: secure.address, trust: 'ca'}]}) === 'Hub unreachable' && secure.calls === 1,
    'a public address needs a trusted certificate');
const refused = await failure(at(stand_in.address));
await settle(); // A request already sent would have arrived by now.
check(refused === 'Hub unreachable' && stand_in.calls === 0, 'another certificate is refused before sending');

// An authority the system trusts signs a certificate that is right in every way but the pin.
makeCertificate('authority');
GLib.file_set_contents(`${directory}/san`, 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
run('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=leaf', '-keyout', `${directory}/leaf.key`, '-out', `${directory}/leaf.csr`);
run('x509', '-req', '-in', `${directory}/leaf.csr`, '-CA', `${directory}/authority.crt`, '-CAkey', `${directory}/authority.key`, '-days', '1',
    '-set_serial', '1', '-extfile', `${directory}/san`, '-out', `${directory}/leaf.crt`);
const trusted = startHub({certificate: Gio.TlsCertificate.new_from_files(`${directory}/leaf.crt`, `${directory}/leaf.key`)});
const backend = Gio.TlsBackend.get_default(), system = backend.get_default_database();
backend.set_default_database(Gio.TlsFileDatabase.new(`${directory}/authority.crt`));
const visitor = {...at(trusted.address), addresses: [{url: trusted.address, trust: 'ca'}]};
check((await fetchHub(visitor)).providers.length === 5, 'the test authority is trusted');
const pairAt = server => pairHub(pairingAttempt(codeFor([{url: server.address, trust: 'pin'}], {pin: pinOf(own)})));
for (const server of [secure, stand_in, trusted]) server.code = example.content.secret;
check((await pairAt(secure)).last === secure.address && secure.pairings.length === 1, 'pairing accepts the pinned certificate');
for (const [server, name] of [[stand_in, 'a foreign'], [trusted, 'a trusted but foreign']]) {
    const says = await message(() => pairAt(server), [example.content.secret]);
    await settle();
    check(says.startsWith('Cannot reach the hub') && server.pairings.length === 0, `${name} certificate never receives the pairing secret`);
}
const withoutPin = await failure(at(trusted.address));
await settle();
check(withoutPin === 'Hub unreachable' && trusted.calls === 1, 'a trusted certificate without the pin is refused before sending');
backend.set_default_database(system);

// The first address never answers, as on a network without the hub.
const silent = new Gio.SocketListener();
const port = silent.add_any_inet_port(null);
const roaming = at(`https://127.0.0.1:${port}`, stand_in.address, secure.address);
await saveHub(roaming);
let started = GLib.get_monotonic_time();
await fetchHub(roaming);
check(GLib.get_monotonic_time() - started < 5e6, 'a dead address costs less than five seconds');
check((await loadHub()).last === secure.address && same((await loadHub()).addresses, secure.addresses), 'the working address and the hub’s own list are kept');
started = GLib.get_monotonic_time();
await fetchHub({...roaming, last: secure.address});
check(GLib.get_monotonic_time() - started < 1e6 && stand_in.calls === 0, 'the address that worked is tried first');
await saveHub({...roaming, token: 'replaced'});
await fetchHub(roaming);
check((await loadHub()).token === 'replaced', 'a late answer cannot undo a new pairing');
for (const server of [secure, stand_in, trusted]) server.close();
silent.close();
