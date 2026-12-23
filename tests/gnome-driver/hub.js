// Hub mode in real GNOME and GTK windows, in a home without usagestat.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {assert, equal} from './assert.js';
import {connection, pairing, startHub} from './hub-fixture.js';

const UUID = 'usagestat-bar@hashimkarim';
const TOKEN = 'hub-fixture-token';
const out = GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR');
const config = GLib.get_user_config_dir();
const exists = path => Gio.File.new_for_path(path).query_exists(null);
const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));
const labels = actor => [actor.text || '', ...actor.get_children().flatMap(labels)].filter(Boolean);
const windows = title => global.get_window_actors().filter(actor => actor.mapped && actor.meta_window.get_title()?.includes(title));
function closeAll() { for (const actor of global.get_window_actors()) actor.meta_window.delete(global.get_current_time()); }

export async function runHub(driver) {
    const results = [];
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const check = async (name, action) => {
        try {
            await action();
            assert(!exists(`${config}/usagestat`), 'A local configuration was created');
            assert(!exists(GLib.getenv('USAGESTAT_SPY_LOG')), 'The CLI was run');
            results.push({name, status: 'passed'});
        } catch (error) { results.push({name, status: 'failed', error: `${error.message}\n${error.stack}`}); }
    };
    await driver._until(() => driver._app()?._indicator, 'the extension');
    const app = driver._app();
    Main.overview.hide();
    await pause(700);
    const hub = startHub();
    hub.code = pairing().content.secret;
    const popup = () => labels(app._indicator.popup.content);
    const says = text => assert(popup().some(line => line.includes(text)), `Popup lacks “${text}”: ${popup().join(' | ')}`);

    await check('a clean install asks for a source', async () => {
        app._indicator.menu.open();
        says('Choose a usage source');
        assert(app._indicator.panelView.get_children().some(child => child.icon_name), 'The panel shows nothing to click');
        await driver._screenshot('hub-01-setup');
    });
    await check('the hub fills the popup with its entries', async () => {
        GLib.mkdir_with_parents(`${config}/usagestat-bar`, 0o700);
        app._indicator.settings.set_string('usage-source', 'hub');
        app._indicator.settings.set_boolean('source-selected', true);
        GLib.file_set_contents(`${config}/usagestat-bar/hubs`, JSON.stringify({hubs: [connection(hub, TOKEN)]}));
        await driver._until(() => app._indicator.store.tabs.length === 5, 'five entries');
        equal(app._indicator.store.activeId, 'claude:a-8cee26579afd');
        equal(app._indicator.store.tabs.map(p => app._indicator.display.usedPercent(p.instanceId, app._indicator.store.usage.get(p.instanceId))).slice(0, 2), [42, 8]);
        says('From desktop, agent-1');
        app._indicator.settings.set_int('panel-bar-count', 3);
        await driver._screenshot('hub-02-reading');
    });
    const show = async (id, name) => {
        app._indicator.store.activate(app._indicator.store.tabs.find(p => p.id === id).instanceId);
        await driver._screenshot(name);
    };
    await check('uncertain costs, old readings and missing logins are explained', async () => {
        await show('codex', 'hub-03-uncertain-cost');
        says('≥');
        await show('copilot', 'hub-04-old-reading');
        says('Old reading');
        await show('openrouter', 'hub-05-missing-login');
        says('Sign in on the hub or reporting machine');
        says('Add an API key');
        assert(!popup().some(line => line === 'error' || line.includes('missing-auth')), 'An internal code is shown');
        assert(!popup().includes('Open Setup'), 'Local setup was offered');
    });
    await check('failures keep the numbers', async () => {
        app._indicator.store.activate(app._indicator.store.tabs[0].instanceId);
        hub.status = 503;
        await app._indicator.refresh();
        says('Hub unreachable. Last connected'); says('58% left');
        await driver._screenshot('hub-06-unreachable');
        hub.status = 401;
        await app._indicator.refresh();
        says('The hub removed this computer');
        await driver._screenshot('hub-07-token-rejected');
        hub.status = 200;
        await app._indicator.refresh();
        assert(!popup().some(line => line.includes('removed')), 'The warning stayed');
    });
    await check('a threshold crossing notifies once', async () => {
        app._indicator.settings.set_string('usage-thresholds', JSON.stringify([{id: 'high', label: 'High', percent: 75, color: '#ff5f57', notify: true}]));
        const count = () => Main.messageTray.getSources().flatMap(source => source.notifications).filter(n => n.title === 'AI usage threshold crossed').length;
        const metric = hub.body.providers[0].snapshot.metrics[0];
        metric.used = 80;
        await app._indicator.refresh(); await app._indicator.refresh();
        equal(count(), 1);
        // Neither the first reading after a source switch nor an old one alerts.
        app._indicator.settings.set_boolean('source-selected', false);
        app._indicator.settings.set_string('usage-source', 'local');
        equal(app._indicator.store.source, 'setup');
        app._indicator.settings.set_string('usage-source', 'hub');
        app._indicator.settings.set_boolean('source-selected', true);
        await driver._until(() => app._indicator.store.tabs.length === 5, 'entries after the switch');
        await app._indicator.refresh();
        equal(count(), 1);
        metric.used = 42;
        await app._indicator.refresh();
        metric.used = 80; hub.body.providers[0].stale = true;
        await app._indicator.refresh();
        equal(count(), 1);
        hub.body.providers[0].stale = false;
        metric.used = 42;
        await app._indicator.refresh();
        // An entry that was hidden meanwhile starts over.
        app._indicator.settings.set_strv('hub-hidden-entries', [hub.body.providers[0].key]);
        metric.used = 80;
        await app._indicator.refresh();
        app._indicator.settings.reset('hub-hidden-entries');
        await app._indicator.refresh();
        equal(count(), 1);
        metric.used = 42;
        await app._indicator.refresh();
        app._indicator.settings.reset('usage-thresholds');
    });
    await check('the numbers of a replaced hub are gone before the new hub answers', async () => {
        const {store} = app._indicator;
        const connect = target => GLib.file_set_contents(`${config}/usagestat-bar/hubs`,
            JSON.stringify({hubs: [connection(target, TOKEN, {id: target.body.hub.id})]}));
        const shown = () => [...popup(), ...labels(app._indicator.panelView)];
        const other = startHub();
        other.body.hub.id = 'cd'.repeat(16);
        other.hold = true;
        assert(shown().some(text => /\d%/.test(text)) && store.alerts._reached.size, 'Nothing to forget');
        connect(other);
        await driver._until(() => other.held.length === 1, 'the other hub is asked');
        says('Waiting for the hub');
        assert(!shown().some(text => /\d%/.test(text)), `Numbers of the previous hub: ${shown().join(' | ')}`);
        equal([store.usage.size, store.alerts._reached.size], [0, 0]);
        other.release();
        await driver._until(() => store.tabs.length === 5, 'the other hub');
        connect(hub);
        await driver._until(() => hub.body.hub.id === store.hub.document?.hub.id, 'the first hub again');
        other.close();
    });
    for (const [scheme, theme] of [['default', 'light'], ['prefer-dark', 'dark']]) {
        await check(`extension preferences open in ${theme}`, async () => {
            app._indicator.menu.close();
            interfaceSettings.set_string('color-scheme', scheme);
            await app.openPreferences();
            await driver._until(() => windows('UsageStat').length, 'preferences', 20000);
            await pause(700);
            await driver._screenshot(`hub-08-gnome-preferences-${theme}`);
            closeAll();
            await driver._until(() => !windows('UsageStat').length, 'closed preferences');
        });
    }
    // The GTK script drives real widgets and asks this process for screenshots.
    for (const script of ['hub-preferences', 'hub-companion']) {
        await check(`${script} in GTK`, async () => {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE});
            launcher.setenv('USAGESTAT_HUB_ADDRESS', hub.address, true);
            launcher.setenv('USAGESTAT_HUB_TOKEN', TOKEN, true);
            const root = GLib.getenv('USAGESTAT_TEST_SOURCE');
            const process = launcher.spawnv(['gjs', '-m', `${root}/tests/linux/${script}.js`]);
            let output = null;
            process.communicate_utf8_async(null, null, (proc, result) => { output = proc.communicate_utf8_finish(result)[1]; });
            const request = `${out}/screenshot-request`;
            await driver._until(() => {
                if (exists(request) && !driver._capturing) {
                    driver._capturing = true;
                    const [command, name] = new TextDecoder().decode(GLib.file_get_contents(request)[1]).split(' ');
                    if (command === 'scheme') interfaceSettings.set_string('color-scheme', name);
                    if (command === 'status') hub.status = Number(name);
                    (command === 'shot' ? driver._screenshot(name) : pause(0))
                        .finally(() => { GLib.unlink(request); driver._capturing = false; });
                }
                return output !== null;
            }, script, 60000);
            Gio.File.new_for_path(`${out}/${script}.log`).replace_contents(new TextEncoder().encode(output), null, false, Gio.FileCreateFlags.NONE, null);
            assert(process.get_successful(), output);
        });
    }
    assert(Main.panel.statusArea[UUID], 'The indicator disappeared');
    driver._finish(results);
}
