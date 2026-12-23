// Hub mode through the Linux model, in a home without usagestat.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {assert, equal} from '../assert.js';
import {connection, startHub, liveFixture} from '../hub-fixture.js';
import {settings} from '../../platforms/linux/settings.js';
import {Model, selectedUsage} from '../../platforms/linux/model.js';
import {renderFiles, waybarOutput} from '../../platforms/linux/render.js';
import {forgetHub, saveHub, mergeKeys} from '../../hub/store.js';

const prefs = settings();
const config = GLib.get_user_config_dir();
const exists = path => Gio.File.new_for_path(path).query_exists(null);
const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));
async function until(predicate, name) { for (let n = 0; n < 100; n++) { if (predicate()) return; await pause(50); } throw new Error(`Timed out: ${name}`); }
const untouched = () => {
    assert(!exists(`${config}/usagestat`) && !exists(`${config}/usagestat-dev`), 'Hub mode created a local configuration');
    assert(!exists(GLib.getenv('USAGESTAT_SPY_LOG')), 'Hub mode ran the CLI');
};
const passed = name => { untouched(); print(`ok - ${name}`); };

prefs.set_int('refresh-interval', 0);
prefs.set_string('panel-pinned-providers', '["claude:local-work"]');
const notified = [];
const model = new Model(prefs, () => {}, (_title, body) => notified.push(body));
const view = () => renderFiles(model.snapshot());
await model.refresh();
equal(view().emptyMessage, 'Choose a usage source');
passed('a clean install asks for a source before creating anything');

const hub = startHub();
prefs.set_string('usage-source', 'hub');
await model.refresh();
assert(view().emptyMessage.includes('Pair this computer'), view().emptyMessage);
equal(hub.calls, 0);
passed('hub mode without a pairing asks for setup');

const pair = (token, more) => saveHub(connection(hub, token, more));
await pair('first');
await until(() => view().providers.length === 5, 'first reading');
await pause(250); // The token watcher may read once more.
const [max, team, codex] = view().providers;
equal([max.key, team.key], ['claude:a-8cee26579afd', 'claude:a-7fb7c56a7d88']);
equal([max.used, team.used], [42, 8]);
equal(max.cost, team.cost);
assert(codex.cost.lines.some(line => line.moneyText.startsWith('≥')), 'Incomplete costs are marked');
const stale = view().providers.find(p => p.id === 'copilot'), missing = view().providers.find(p => p.id === 'openrouter');
assert(stale.stale && stale.notes.some(note => note.startsWith('Old reading')) && stale.windows.length, 'Old readings keep their numbers');
equal(missing.error, 'Sign in on the hub or reporting machine');
assert(view().providers.every(p => !p.dashboardUrl || p.dashboardUrl.startsWith('https://')), 'Links are HTTPS');
passed('the example document renders with its own identities, costs and states');

let calls = hub.calls;
await Promise.all([model.refresh(), model.refresh(), model.refresh()]);
equal(hub.calls, calls + 1);
passed('overlapping refreshes share one request');

for (const [status, text] of [[503, 'Hub unreachable'], [401, 'The hub removed this computer'], [404, 'No usagestat hub at this address']]) {
    hub.status = status;
    await model.refresh();
    const state = view();
    assert(state.connection.startsWith(text) && state.connection.includes('Last connected'), state.connection);
    equal(state.providers.map(p => p.used), [max, team, codex, ...state.providers.slice(3)].map(p => p.used));
    assert(waybarOutput(state).tooltip.startsWith(text), 'The collapsed tooltip names the problem');
}
hub.status = 200;
await model.refresh();
equal(view().connection, '');
passed('failures keep the last numbers and name the problem');

const use = (key, used) => { hub.body.providers.find(p => p.key === key).snapshot.metrics[0].used = used; };
prefs.set_string('usage-thresholds', JSON.stringify([{id: 'high', label: 'High', percent: 75, color: '#ff5f57', notify: true}]));
equal(notified, []);
use(max.key, 80); await model.refresh(); await model.refresh();
equal(notified.length, 1);
assert(notified[0].includes('Claude (Max)'), notified[0]);
const entry = hub.body.providers.find(p => p.key === team.key);
use(team.key, 95); entry.stale = true; await model.refresh();
equal(notified.length, 1);
passed('a threshold alerts once, and never from an old reading');

prefs.set_string('provider-usage-settings', JSON.stringify({[max.key]: {panelUsageTier: 'Weekly'}, [team.key]: {hiddenWindows: ['Session']}}));
let state = view();
equal(state.providers[0].used, 61);
equal(state.providers[1].windows.map(w => w.id), ['Weekly']);
equal(state.providers[0].windows.map(w => w.id), ['Session', 'Weekly']);
hub.body.providers[0].snapshot.metrics[0].resetsAt = new Date(Date.now() - 1000).toISOString();
await model.refresh();
state = view();
equal(state.providers[0].windows.map(w => w.id), ['Weekly']);
equal(state.providers[0].used, 61);
assert(state.providers[0].notes.some(note => note.startsWith('Session reset')), 'A reset limit says it is waiting');
assert(JSON.parse(prefs.get_string('provider-usage-windows'))[max.key].Session, 'A reset limit stays selectable');
equal(selectedUsage({secondary: {id: 'b', usedPercent: 9}, resetWindows: ['A']}, {panelUsageTier: 'a'}), null);
prefs.set_string('provider-usage-settings', '{}');
passed('limit choices follow ids for each account when another limit resets');

prefs.set_strv('hub-hidden-entries', [max.key]);
equal(view().providers.length, 4);
assert(view().active !== max.key, 'A hidden entry cannot stay active');
prefs.set_strv('hub-hidden-entries', []);
equal(mergeKeys(['local', 'a', 'b'], ['a', 'b'], ['b']), ['b', 'local']);
passed('entries can be hidden here, and saving pins keeps the other source');

{
    const before = [codex.used, notified.length];
    const read = async (used, hidden) => {
        prefs.set_strv('hub-hidden-entries', hidden);
        use(codex.key, used);
        await model.refresh();
        return notified.length - before[1];
    };
    equal([await read(10, []), await read(80, [codex.key]), await read(80, [])], [0, 0, 0]);
    equal([await read(10, []), await read(80, [])], [0, 1]);
    // Also when nothing was read while it was hidden.
    await read(10, []);
    prefs.set_strv('hub-hidden-entries', [codex.key]);
    equal(await read(80, []), 1);
    await read(before[0], []);
}
passed('an entry that is shown again alerts only for what it crosses from then on');

calls = hub.calls;
await pair('second');
await until(() => hub.tokens.at(-1) === 'Bearer second', 'replaced token');
await pause(250);
equal(hub.calls, calls + 1);
assert(!JSON.stringify(view()).includes('second'), 'The view contains the token');
passed('a new pairing with the same hub is used at once');

calls = hub.calls;
await pair('second', {name: 'renamed', last: 'elsewhere'});
await pause(400);
equal(hub.calls, calls);
passed('recording an address does not start a request');

await pair('third', {id: 'ab'.repeat(16), addresses: [{url: 'https://127.0.0.1:1', trust: 'pin'}]});
await until(() => view().emptyMessage === 'Hub unreachable', 'another hub');
assert(!hub.tokens.includes('Bearer third') && !view().providers.length, 'Another hub kept the old numbers');
passed('another hub replaces the view, and its token goes nowhere else');

// An unreachable hub never answered; a refresh is the first to read the next pairing.
model.hub._connectionChanged = () => {};
hub.hold = true;
await pair('second');
model.refresh();
await until(() => hub.held.length === 1, 'the reachable hub is asked');
equal(view().emptyMessage, 'Waiting for the hub…');
hub.release();
await until(() => view().providers.length === 5, 'the reachable hub answers');
delete model.hub._connectionChanged;
passed('the warning of a replaced hub is gone before the new hub answers');

// An entry hidden while an answer is being saved must not alert.
const cache = model.hub._cache;
const alertsBefore = notified.length;
use(max.key, 10);
hub.body.providers[0].snapshot.metrics[0].resetsAt = new Date(Date.now() + 3600000).toISOString();
await model.refresh();
use(max.key, 99);
model.hub._cache = async () => prefs.set_strv('hub-hidden-entries', [max.key]);
await model.refresh();
equal([notified.length, view().providers.length], [alertsBefore, 4]);
model.hub._cache = cache;
prefs.reset('hub-hidden-entries');
await model.refresh();
passed('an entry hidden while an answer is saved raises no alert');

const other = startHub();
other.body.hub.id = 'cd'.repeat(16);
const session = body => body.providers.find(p => p.key === max.key).snapshot.metrics[0];
session(other.body).used = 99;
Object.assign(session(hub.body), {used: 10, resetsAt: session(other.body).resetsAt});
const pairOther = () => saveHub(connection(other, 'other', {id: other.body.hub.id}));
const waiting = () => !view().providers.length && view().emptyMessage === 'Waiting for the hub…';
// The watcher sees the new pairing, or a refresh reads it first.
for (const watched of [true, false]) {
    await pair('second');
    await until(() => view().providers.length === 5, 'the first hub again');
    await pause(250);
    const alerts = notified.length;
    other.hold = true;
    if (!watched) model.hub._connectionChanged = () => {};
    await pairOther();
    if (!watched) model.refresh();
    await until(() => other.held.length === 1, 'the other hub is asked');
    assert(waiting(), 'The numbers of the previous hub stay until the new one answers');
    other.release();
    await until(() => view().providers.length === 5, 'the other hub answers');
    equal([view().providers.find(p => p.key === max.key).used, notified.length], [99, alerts]);
    delete model.hub._connectionChanged;
    await pause(250);
}
other.close();
passed('the numbers of a replaced hub are gone before the new hub answers');

await pair('second');
await until(() => view().providers.length === 5, 'restored pairing');
await forgetHub();
await until(() => view().emptyMessage.includes('Pair this computer') && !view().providers.length, 'forgotten hub');
passed('forgetting the hub clears its numbers');

await pair('second');
await until(() => view().providers.length === 5, 'pairing again');
await pause(250);
calls = hub.calls;
model.previousThreshold.set(max.key, 'high');
prefs.set_string('usagestat-plugin-dir', '/usr');
await pause(200);
equal([hub.calls, model.previousThreshold.get(max.key), view().providers.length], [calls, 'high', 5]);
prefs.reset('usagestat-plugin-dir');
passed('settings of the CLI do not touch the hub');

// The watcher is still reading the new pairing when another source is chosen.
await forgetHub();
const noticed = model.hub._connectionChanged();
prefs.set_string('usage-source', 'local');
model.previousThreshold.set('codex', 'high');
await noticed;
equal([model.previousThreshold.get('codex'), model.hub._debounceId], ['high', 0]);
model.previousThreshold.clear();
prefs.set_string('usage-source', 'hub');
await pair('second');
await until(() => view().providers.length === 5, 'the hub is chosen again');
await pause(250);
passed('a new pairing read late does not touch another source');

hub.hold = true;
const late = model.refresh();
await until(() => hub.held.length === 1, 'held request');
prefs.set_string('usage-source', 'local');
assert(model.source === 'setup' && !view().providers.length, 'Switching clears the old view');
hub.release();
await late; await pause(200);
equal(view().providers.length, 0);
passed('a late answer cannot repopulate another source');

equal(JSON.parse(prefs.get_string('panel-pinned-providers')), ['claude:local-work']);
model.close();
hub.close();
