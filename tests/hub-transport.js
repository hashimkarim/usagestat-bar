import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {hubAddress, fetchHub, hubEntries, cacheHubEntries, saveHubToken, loadHubToken, hubState} from '../hub.js';
import {fixture, startHub} from './hub-fixture.js';

const TOKEN = 'fixture-read-token';
function check(ok, name) { if (!ok) throw new Error(name); print(`ok - ${name}`); }
async function failure(...args) {
    try { await fetchHub(...args); return ''; } catch (error) {
        check(!`${error.message}${error.stack}`.includes(TOKEN), 'failure text has no token');
        return error.message;
    }
}

for (const url of ['http://example.com', 'http://localhost', 'https://user:pass@example.com', 'https://example.com?q=x', 'https://example.com#x', 'example.com', '']) {
    let rejected = false;
    try { hubAddress(url); } catch { rejected = true; }
    check(rejected, `address refused: ${url || '(empty)'}`);
}
check(hubAddress(' https://example.com/usage/ ') === 'https://example.com/usage', 'HTTPS path prefix accepted');
check(hubAddress('http://[::1]:80/prefix/') === 'http://[::1]:80/prefix', 'IPv6 loopback accepted');

const hub = startHub();
const address = `${hub.address}/prefix`;
saveHubToken(address, TOKEN);
const tokenPath = `${GLib.get_user_config_dir()}/usagestat-bar/hub-token`;
const mode = Gio.File.new_for_path(tokenPath).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
check((mode & 0o777) === 0o600, 'token file is private');
check(loadHubToken(address) === TOKEN && loadHubToken('https://another.invalid') === '', 'token is bound to its address');

const document = await fetchHub(address, TOKEN);
check(document.providers.length === 5 && hub.calls === 1, 'one request returns every entry');
check(hub.path === '/prefix/v1/hub/snapshot' && hub.method === 'GET' && hub.tokens[0] === `Bearer ${TOKEN}`, 'authenticated GET under the prefix');

const disabled = '{"error":"hub_disabled"}';
for (const [status, body, expected] of [
    [502, '<html>', 'Hub unreachable'], [503, '', 'Hub unreachable'], [503, '{"error":"busy"}', 'Hub unreachable'], [504, '{}', 'Hub unreachable'],
    [401, '', 'Hub rejected the token'], [403, '{"error":"wrong_role"}', 'a read token is required'],
    [404, disabled, 'This server has no hub set up'], [404, '{}', 'No usagestat hub at this address (HTTP 404)'], [404, 'null', '(HTTP 404)'],
    [500, '{}', '(HTTP 500)'], [200, '<html>', 'No usagestat hub at this address (HTTP 200)'], [200, '{}', '(HTTP 200)'],
    [200, '{"schema":"usagestat.hub.v2"}', 'Update UsageStat Bar'], [200, '{"schema":"usagestat.hub.v1"}', 'Malformed'],
]) {
    hub.status = status; hub.body = body;
    check((await failure(address, TOKEN)).includes(expected), `HTTP ${status} ${body.slice(0, 32)}: ${expected}`);
}

const other = startHub();
hub.status = 302; hub.body = ''; hub.headers = {Location: `${other.address}/v1/hub/snapshot`};
check((await failure(address, TOKEN)).includes('(HTTP 302)') && other.calls === 0, 'redirects are not followed');
other.close();
hub.status = 200; hub.headers = {};

hub.body = `"${'x'.repeat(8 * 1024 * 1024 + 1)}"`;
check((await failure(address, TOKEN)).includes('8 MiB'), 'oversized answers are refused');

hub.body = fixture(); hub.hold = true;
check(await failure(address, TOKEN, new Gio.Cancellable(), 1) === 'Hub unreachable', 'a silent hub times out');
hub.release();

const twice = fixture(); twice.providers.push(twice.providers[0]); hub.body = twice;
check((await failure(address, TOKEN)).includes('Malformed'), 'duplicate keys are refused');
const loose = fixture(); delete loose.providers[0].snapshot.state; loose.providers[1].snapshot.state = 'from-the-future'; loose.later = 1; hub.body = loose;
check((await fetchHub(address, TOKEN)).providers.length === 5, 'missing or unknown states and fields are accepted');
for (const state of [undefined, null, 'ready', 'from-the-future']) check(!hubState(state).error && !hubState(state).note, `state ${state} counts as ready`);
for (const state of ['no-data', 'unsupported']) check(!hubState(state).error && hubState(state).note, `${state} is a neutral message`);
for (const state of ['missing-auth', 'credential-denied', 'credential-unavailable', 'credential-account-mismatch', 'credential-malformed', 'timed-out', 'failed'])
    check(hubState(state).error && !hubState(state).error.includes(state), `${state} is a readable error`);

cacheHubEntries(address, fixture());
const reset = fixture(); reset.providers[0].snapshot.metrics.shift(); reset.providers[0].snapshot.resetWindows = ['Session'];
cacheHubEntries(address, reset);
check(hubEntries(address)[0].windows.some(window => window.id === 'Session'), 'a limit that just reset stays selectable');
check(hubEntries('https://another.invalid').length === 0, 'entries belong to one address');
const cached = new TextDecoder().decode(Gio.File.new_for_path(tokenPath.replace('hub-token', 'hub-entries')).load_contents(null)[1]);
check(!cached.includes(TOKEN) && !cached.includes('"used"'), 'the entry cache has no token or readings');
hub.close();

const openssl = GLib.find_program_in_path('openssl');
if (!openssl) throw new Error('openssl is required for the certificate check');
const pem = `${GLib.get_user_config_dir()}/self-signed.pem`;
Gio.Subprocess.new([openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-keyout', pem, '-out', `${pem}.crt`], Gio.SubprocessFlags.STDERR_SILENCE).wait_check(null);
const secure = startHub({certificate: Gio.TlsCertificate.new_from_files(`${pem}.crt`, pem)});
check(await failure(secure.address, TOKEN) === 'Hub unreachable' && secure.calls === 0, 'an untrusted certificate is refused before sending');
secure.close();
