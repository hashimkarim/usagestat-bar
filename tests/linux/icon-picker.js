import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import GdkPixbuf from 'gi://GdkPixbuf';
import {fillPreferencesWindow} from '../../prefs/window.js';
import {ProvidersPage} from '../../prefs/providersPage.js';
import {SourceChecks, SourceStatus} from '../../prefs/sourceChecks.js';
import {WebSession} from '../../prefs/webSession.js';
import {settings, ROOT} from '../../platforms/linux/settings.js';
import {configPath, formatConfigToml, providerKey} from '../../core/config.js';
import {loadConfig} from '../../core/localSetup.js';
import {providerIcons, providerIconVersion} from '../../core/providerMetadata.js';
import {assert, equal} from '../assert.js';

String.prototype.format ??= imports.format.format;
const out = GLib.getenv('USAGESTAT_ICON_TEST_OUTPUT');
if (!out || GLib.getenv('GSETTINGS_BACKEND') !== 'memory') throw new Error('Isolated icon test environment required');
const prefs = settings();
const fixture = `${ROOT}/tests/fixtures/usagestat`;
const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));
async function wait(predicate) {
    for (let i = 0; i < 100; i++) { if (predicate()) return; await pause(50); }
    throw new Error('UI condition timed out');
}
function all(root) {
    const result = [root];
    for (let child = root.get_first_child?.(); child; child = child.get_next_sibling()) result.push(...all(child));
    return result;
}
// GJS before 1.81.90 drops signals emitted between the slices of a garbage
// collection (GNOME/gjs!859). Finish a running one before acting on a widget.
function settle() { if (System.version < 18190) System.gc(); }
function row(root, title) {
    settle();
    const found = all(root).find(w => w instanceof Adw.PreferencesRow && w.title === title);
    assert(found, `Missing row ${title}`); return found;
}
function provider(page, key) {
    settle();
    const found = all(page).find(w => w instanceof Gtk.ListBoxRow && w.name === key);
    assert(found, `Missing provider ${key}`); return found;
}
function button(root, tooltip) {
    settle();
    const found = all(root).find(w => w instanceof Gtk.Button && (!tooltip || w.tooltip_text === tooltip));
    assert(found, `Missing button ${tooltip || ''}`); return found;
}
function entry(root, title, value) {
    const found = all(row(root, title)).find(w => w instanceof Gtk.Entry);
    assert(found, `Missing entry ${title}`); found.set_text(value); return found;
}
function savedIcons() { return JSON.parse(prefs.get_string('provider-usage-settings')); }
function config() { return loadConfig(fixture).providers; }
async function screenshot(name) {
    // Let the mapped window, theme transition and asynchronous image loads paint.
    await pause(1000);
    Gio.Subprocess.new(['import', '-window', 'root', `${out}/${name}.png`], Gio.SubprocessFlags.NONE).wait_check(null);
}

const app = new Adw.Application({application_id: 'io.github.HashimK.UsageStatIconTest'});
let failed = false;
const checks = [];
app.connect('activate', () => {
    app.hold();
    (async () => {
        prefs.set_string('usagestat-cli-path', fixture);
        const window = new Adw.PreferencesWindow({application: app, title: 'UsageStat Icon Picker', default_width: 860, default_height: 760});
        fillPreferencesWindow(window, prefs, {desktopPlacement: true});
        window.present();
        const page = all(window).find(w => w instanceof Adw.PreferencesPage && w.title === 'Providers');
        window.set_visible_page(page);
        await wait(() => page.setup.manifests.size === 2);
        const binary = row(window, 'Binary');
        binary.expanded = true;
        const plugins = row(window, 'Plugin folder');
        for (const [answer, message] of [['{}', 'Failed to parse output'], ['[]', 'No providers found'], ['null', 'Failed to parse output']]) {
            const listing = `${GLib.get_tmp_dir()}/usagestat-list-${GLib.uuid_string_random()}`;
            GLib.file_set_contents(listing, `#!/bin/sh\necho '${answer}'\n`);
            GLib.chmod(listing, 0o700);
            prefs.set_string('usagestat-cli-path', listing);
            await wait(() => all(plugins).some(w => w instanceof Gtk.Label && w.label === message));
            if (answer === '[]') {
                // Its plugins were there before.
                page.setup.manifests = new Map([['codex', {id: 'codex'}]]);
                button(plugins, 'Rescan plugin folder').emit('clicked');
                await wait(() => page.setup.manifests.size === 0);
            }
            Gio.File.new_for_path(listing).delete(null);
        }
        prefs.set_string('usagestat-cli-path', fixture);
        await wait(() => page.setup.manifests.size === 2);
        checks.push('a plugin list that is not a list is told apart from an empty one');
        const replacement = `${GLib.get_tmp_dir()}/usagestat-refresh-${GLib.uuid_string_random()}`;
        const executable = Gio.File.new_for_path(replacement);
        const install = version => {
            executable.replace_contents(`#!/bin/sh\nif [ "$1" = --version ]; then echo 'usagestat ${version}'; else exec ${GLib.shell_quote(fixture)} "$@"; fi\n`,
                null, false, Gio.FileCreateFlags.NONE, null);
            executable.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
        };
        try {
            install('1.0.0');
            prefs.set_string('usagestat-cli-path', replacement);
            await wait(() => binary.subtitle.startsWith('usagestat 1.0.0 ·'));
            install('2.0.0');
            button(binary, 'Refresh binary version').emit('clicked');
            await wait(() => binary.subtitle === `usagestat 2.0.0 · ${replacement}`);
            assert(all(row(binary, 'Status')).some(w => w instanceof Gtk.Label && w.label === 'usagestat 2.0.0'));
            checks.push('binary refresh reads the replaced executable and updates status and summary');
        } finally {
            prefs.set_string('usagestat-cli-path', fixture);
            executable.delete(null);
        }
        const toolsPage = all(window).find(w => w instanceof Adw.PreferencesPage && w.title === 'Tools');
        const dashboardButton = button(row(toolsPage, 'Open usagestat dashboard'), 'Open dashboard');
        const dashboardLog = Gio.File.new_for_path(`${replacement}.log`);
        const installDashboard = exitCode => {
            executable.replace_contents(`#!/bin/sh\nif [ "$1" = dashboard ]; then echo "$*" > ${GLib.shell_quote(dashboardLog.get_path())}; echo 'Dashboard fixture failure' >&2; exit ${exitCode}; fi\nexec ${GLib.shell_quote(fixture)} "$@"\n`,
                null, false, Gio.FileCreateFlags.NONE, null);
            executable.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
        };
        try {
            installDashboard(0);
            prefs.set_string('usagestat-cli-path', replacement);
            window.set_visible_page(toolsPage);
            dashboardButton.emit('clicked');
            assert(!dashboardButton.sensitive, 'Dashboard launch should prevent duplicate clicks');
            await wait(() => dashboardLog.query_exists(null) && dashboardButton.sensitive);
            equal(new TextDecoder().decode(dashboardLog.load_contents(null)[1]).trim(), 'dashboard');
            installDashboard(1);
            dashboardButton.emit('clicked');
            await wait(() => dashboardButton.sensitive && Gtk.Window.list_toplevels().some(w =>
                w instanceof Adw.MessageDialog && w.heading === 'Could not open dashboard'));
            const errorDialog = Gtk.Window.list_toplevels().find(w => w instanceof Adw.MessageDialog && w.heading === 'Could not open dashboard');
            equal(errorDialog.body, 'Dashboard fixture failure');
            await screenshot('dashboard-launch-error');
            errorDialog.close();
            checks.push('dashboard launches the configured CLI directly and reports failures without a terminal');
        } finally {
            prefs.set_string('usagestat-cli-path', fixture);
            executable.delete(null);
            if (dashboardLog.query_exists(null)) dashboardLog.delete(null);
            window.set_visible_page(page);
        }
        const sourceRun = page._checks._run;
        const codex = page.setup.providers.find(p => providerKey(p) === 'codex');
        const before = codex.source;
        try {
            const started = [];
            page._checks._run = ({source}) => new Promise(resolve => started.push({source, resolve}));
            page._checks._checks.clear();
            page.render('codex');
            await wait(() => started.some(({source}) => source === before));
            const mode = row(provider(page, 'codex'), 'Mode');
            const other = [...Array(mode.model.get_n_items()).keys()].find(i => i !== mode.selected);
            mode.selected = other;
            const chosen = mode.model.get_string(other);
            equal(codex.source, chosen);
            await wait(() => started.some(({source}) => source === chosen));
            const says = text => all(provider(page, 'codex')).some(w => w instanceof Gtk.Label && w.tooltip_text === text);
            started.find(({source}) => source === before).resolve({state: 'failed', message: 'The old source'});
            await pause(100);
            assert(!says('The old source'), 'A check of the previous source was shown');
            started.find(({source}) => source === chosen).resolve({state: 'ok', message: 'The new source'});
            await wait(() => says('The new source'));
            // A check that ends after its source was switched off must not explain anything.
            let explained = 0;
            const request = () => started.at(-1).resolve({state: 'failed', message: 'T3 Chat: vercel challenge'});
            const count = started.length;
            const status = new SourceStatus(page, page._checks, {...codex, apiKey: 'other'},
                {offerCurlHelp: () => explained++, canHelpWith: () => false, showCurlHelp() {}});
            equal(started.length, count + 1);
            request();
            await pause(100);
            equal(explained, 0);
            page.enabledList.append(status.box);
            status.recheck();
            request();
            await pause(100);
            equal(explained, 1);
            page._checks.afterTyping(codex, () => {});
            page.render('codex');
            equal(page._checks._timers.size, 0);
            checks.push('changing the source checks the new one and drops answers and timers of the old one');
        } finally {
            page._checks._run = sourceRun;
            page.setup.assign(codex, 'source', before);
            page.render();
        }
        {
            const slow = `${GLib.get_tmp_dir()}/usagestat-curl-${GLib.uuid_string_random()}`;
            Gio.File.new_for_path(slow).replace_contents(`#!/bin/sh\nsleep 0.3\necho '{"steps": ["Copy it"]}'\n`,
                null, false, Gio.FileCreateFlags.NONE, null);
            Gio.File.new_for_path(slow).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
            const chat = {id: 't3chat', enabled: true};
            const setup = {providers: [chat]};
            const asked = [];
            const fake = {cancellable: page.cancellable, explainedRequests: new Set(),
                ask: (_heading, body) => asked.push(body), showError: (_heading, error) => asked.push(error.message)};
            const session = new WebSession(fake, {get_string: () => slow}, setup, chat);
            let shown;
            const show = session.showCurlHelp.bind(session);
            session.showCurlHelp = isWanted => { shown = show(isWanted); };
            const offer = async change => {
                fake.explainedRequests.clear();
                session.offerCurlHelp('T3 Chat: vercel challenge');
                change();
                await shown;
                return asked.splice(0);
            };
            equal(await offer(() => {}), ['1. Copy it']);
            equal(await offer(() => { chat.enabled = false; }), []);
            chat.enabled = true;
            equal(await offer(() => { setup.providers = []; }), []);
            setup.providers = [chat];
            session.showCurlHelp();
            setup.providers = [];
            await shown;
            equal(asked, []);
            setup.providers = [chat];
            for (const empty of ['null', '[]', '{"steps": null}']) {
                GLib.file_set_contents(slow, `#!/bin/sh\necho '${empty}'\n`);
                GLib.chmod(slow, 0o700); // Older GLib replaces the file without keeping its mode.
                await show();
                equal(asked.splice(0), ['No cURL capture instructions were returned.']);
            }
            Gio.File.new_for_path(slow).delete(null);
            checks.push('cURL help that loads after its provider was disabled or deleted stays closed');
        }
        {
            const read = name => new TextDecoder().decode(GLib.file_get_contents(
                `${GLib.get_user_config_dir()}/${name}/config.toml`)[1]);
            const developer = `${GLib.get_tmp_dir()}/usagestat-dev-${GLib.uuid_string_random()}`;
            Gio.File.new_for_path(developer).make_symbolic_link(fixture, null);
            GLib.mkdir_with_parents(`${GLib.get_user_config_dir()}/usagestat-dev`, 0o700);
            GLib.file_set_contents(`${GLib.get_user_config_dir()}/usagestat-dev/config.toml`,
                '[[providers]]\nid = "codex"\ndisplayName = "Developer"\n');
            const shown = () => provider(page, 'codex').child.title;
            const stable = read('usagestat');
            const title = shown();
            try {
                const checked = page._checks._checks.values().next().value;
                assert(checked, 'No source was checked');
                prefs.set_string('usagestat-cli-path', developer);
                equal(shown(), 'Developer');
                assert(![...page._checks._checks.values()].includes(checked), 'A check by the other CLI was kept');
                entry(provider(page, 'codex'), 'Name', 'Renamed');
                assert(read('usagestat-dev').includes('displayName = "Renamed"'), 'The edit was not saved');
                equal(read('usagestat'), stable);
                // The CLI goes away while its providers are shown, as during a reinstall.
                Gio.File.new_for_path(developer).delete(null);
                equal(await page.setup.load(), false);
                entry(provider(page, 'codex'), 'Name', 'Kept');
                assert(read('usagestat-dev').includes('displayName = "Kept"'), 'An edit was lost');
                await page.reload();
                equal(shown(), title);
                equal(read('usagestat'), stable);
            } finally {
                prefs.set_string('usagestat-cli-path', fixture);
            }
            equal(shown(), title);
            page.setup.save();
            assert(read('usagestat-dev').includes('displayName = "Kept"'), 'The stable settings replaced the others');
            equal(read('usagestat'), stable);
            checks.push('switching between the stable and the development CLI keeps their settings apart');
        }
        {
            // The CLI's dashboard and editors change the same file while this window is open.
            const {setup} = page;
            const file = configPath(fixture);
            const [, original] = GLib.file_get_contents(file);
            const at = key => setup.providers.find(p => providerKey(p) === key);
            const saved = key => config().find(p => providerKey(p) === key);
            const edit = change => {
                const next = loadConfig(fixture);
                change(next);
                GLib.file_set_contents(file, formatConfigToml(next));
            };
            try {
                const [codex, removed] = [at('codex'), at('codex:fixture-work')];
                edit(next => {
                    next.pluginDirs = ['/plugins/other'];
                    next.otherTables = '[hub]\nport = 9';
                    Object.assign(next.providers.find(p => providerKey(p) === 'codex'), {enabled: false, apiKey: '7'});
                    next.providers = next.providers.filter(p => providerKey(p) !== 'codex:fixture-work');
                });
                assert(removed && codex.enabled, 'The window shows the earlier state');
                entry(provider(page, 'claude'), 'Name', 'Edited here');
                equal([saved('claude').displayName, saved('codex').enabled, saved('codex').apiKey, saved('codex:fixture-work')],
                    ['Edited here', false, '7', undefined]);
                const {pluginDirs, otherTables} = loadConfig(fixture);
                equal([pluginDirs, otherTables], [['/plugins/other'], '[hub]\nport = 9']);
                assert(at('codex') === codex, 'Rows keep their provider');
                await wait(() => !all(page).some(w => w instanceof Gtk.ListBoxRow && w.name === 'codex:fixture-work'));
                // An edit of the removed account does not bring it back.
                setup.assign(removed, 'apiKey', '8');
                setup.add({id: 'codex', instanceId: 'late', tabParent: 'gone', enabled: true});
                equal([saved('codex:fixture-work'), saved('late')], [undefined, undefined]);
                for (const act of [
                    () => setup.setEnabled(at('claude'), true),
                    () => setup.setHidden(at('codex'), false),
                    () => setup.assignSetting(at('claude'), 'profile', 'one'),
                    () => setup.add({id: 'codex', instanceId: 'typed', enabled: true}),
                    () => setup.move('typed', 'claude'),
                    () => setup.remove('typed'),
                ]) {
                    const name = GLib.uuid_string_random();
                    edit(next => { next.providers.find(p => p.id === 'cursor').displayName = name; });
                    act();
                    equal(saved('cursor').displayName, name, `${act}`);
                }
                edit(next => { Object.assign(next.providers.find(p => p.id === 'claude'), {enabled: false, hidden: true}); });
                setup.setEnabled(at('claude'), true);
                equal([saved('claude').enabled, saved('claude').hidden], [true, undefined]);
                // Without a change nothing is written, so comments stay.
                const commented = '# Mine\n[[providers]]\nid = "claude"\nenabled = false\n\n[[providers]]\nid = "codex"\n';
                GLib.file_set_contents(file, commented);
                new ProvidersPage(prefs).close();
                equal(await setup.load(), true);
                // Not even when plugins were installed. Each is saved once it is edited.
                const find = (...ids) => {
                    setup.manifests = new Map(ids.map(id => [id, {id}]));
                    setup._listFound();
                };
                const text = () => new TextDecoder().decode(GLib.file_get_contents(file)[1]);
                find('fixture-new', 'fixture-other', 'z-ai');
                equal(setup.providers.filter(p => providerKey(p) === 'zai').length, 1);
                const [found, other] = [at('fixture-new'), at('fixture-other')];
                equal([found.enabled, other.enabled], [false, false]);
                setup.assign(at('claude'), 'region', '');
                setup.assign(found, 'region', '');
                setup.assignSetting(found, 'profile', '');
                equal(text(), commented);
                setup.setEnabled(at('claude'), true);
                equal([saved('claude').enabled, saved('fixture-new')], [true, undefined]);
                // The row's provider is the one that is edited, also when the file changed meanwhile.
                edit(next => { next.refreshSec = 77; });
                setup.setEnabled(found, true);
                equal([at('fixture-new') === found, saved('fixture-new').enabled, saved('fixture-other')], [true, true, undefined]);
                // An account in its tab needs it.
                setup.add({id: 'fixture-other', instanceId: 'fixture-second', tabParent: 'fixture-other', enabled: true});
                equal([saved('fixture-other').enabled, saved('fixture-second').tabParent], [false, 'fixture-other']);
                // One that is gone is listed only while it is saved.
                find('fixture-gone');
                assert(at('fixture-gone') && at('fixture-new'));
                find('fixture-late');
                equal([at('fixture-gone'), at('fixture-new') === found], [undefined, true]);
                prefs.set_string('usagestat-plugin-dir', GLib.get_tmp_dir());
                try {
                    setup.changeCli();
                    equal(at('fixture-late'), undefined);
                } finally {
                    prefs.set_string('usagestat-plugin-dir', '');
                }
                setup.setEnabled(at('claude'), false);
                equal([saved('fixture-gone'), saved('fixture-late')], [undefined, undefined]);
                await wait(() => setup.manifests.size === 2);
                // The file can name other plugin folders meanwhile. What the earlier ones had is gone then.
                find('fixture-gone');
                const gone = at('fixture-gone');
                const check = {result: Promise.resolve({state: 'ok', message: ''})};
                page._checks._checks.set('earlier', check);
                edit(next => { next.pluginDirs = ['/plugins/third']; });
                setup.setEnabled(gone, true);
                equal([at('fixture-gone'), saved('fixture-gone')], [undefined, undefined]);
                assert(!page._checks._checks.has('earlier'), 'A check with the earlier plugins was kept');
                await wait(() => setup.manifests.size === 2);
                // A rescan reads which folders are named now, so the next edit is not refused.
                edit(next => { next.pluginDirs = ['/plugins/fourth']; });
                await page.reload({isRescan: true});
                equal(setup.config.pluginDirs, ['/plugins/fourth']);
                // One that was saved is not dropped when others disable it again, here or elsewhere.
                for (const disable of [
                    key => setup.setEnabled(at(key), false),
                    key => edit(next => { next.providers.find(p => p.id === key).enabled = false; }),
                    key => edit(next => {
                        next.providers.find(p => p.id === key).enabled = false;
                        next.pluginDirs = ['/plugins/fifth'];
                    }),
                ]) {
                    await wait(() => setup.manifests.size === 2);
                    const id = `fixture-${GLib.uuid_string_random()}`;
                    find(id);
                    setup.setEnabled(at(id), true);
                    disable(id);
                    setup.assign(at('claude'), 'displayName', id);
                    equal([saved('claude').displayName, saved(id)], [id, {id, enabled: false}], `${disable}`);
                    equal(await setup.load(), true);
                }
                // Nor one that others saved while it was only listed here.
                find('fixture-theirs');
                edit(next => { next.providers.push({id: 'fixture-theirs', enabled: false}); });
                setup.assign(at('claude'), 'displayName', 'Mine');
                equal([saved('claude').displayName, saved('fixture-theirs')], ['Mine', {id: 'fixture-theirs', enabled: false}]);
                // A change that cannot be written is undone, not saved with a later one.
                setup.add({id: 'fixture-kept', enabled: false, customCommand: 'old'});
                page.render('fixture-kept');
                const refused = text();
                const listed = JSON.stringify(setup.providers);
                // Permissions would not stop root, which can run this test.
                setup.save = () => { throw new Error('Read-only file system'); };
                try {
                    entry(provider(page, 'fixture-kept'), 'CLI command', 'new').emit('activate');
                    setup.setEnabled(at('claude'), true);
                    setup.assignSetting(at('claude'), 'profile', 'two');
                    setup.add({id: 'codex', instanceId: 'refused', enabled: true});
                    setup.remove('fixture-kept');
                    setup.move('fixture-new', 'codex');
                    const form = row(page, 'Add Provider Source');
                    const chosen = row(form, 'Provider');
                    chosen.selected = chosen.model.get_n_items() - 1;
                    const command = entry(form, 'CLI command', 'echo typed');
                    button(row(form, 'Create source')).emit('clicked');
                    equal(command.text, 'echo typed');
                    command.text = '';
                    chosen.selected = 0;
                } finally {
                    delete setup.save;
                }
                equal([JSON.stringify(setup.providers), text()], [listed, refused]);
                const refusal = () => assert(page.description.includes('Read-only file system'), page.description);
                refusal();
                equal(setup.commandDrafts.get('fixture-kept'), 'new');
                setup.assign(at('claude'), 'displayName', 'Later');
                equal([saved('claude').displayName, saved('claude').enabled, saved('fixture-kept').customCommand, saved('refused')],
                    ['Later', false, 'old', undefined]);
                equal(page.description || '', '');
                setup.remove('fixture-kept');
                // The reason also stays when the plugins are asked for again.
                edit(next => { next.pluginDirs = ['/plugins/sixth']; });
                setup.save = () => { throw new Error('Read-only file system'); };
                setup.setEnabled(at('claude'), true);
                delete setup.save;
                refusal();
                await wait(() => setup.manifests.size === 2);
                refusal();
                // Only an edit creates the file again, not a rescan.
                Gio.File.new_for_path(file).delete(null);
                await page.reload({isRescan: true});
                assert(!GLib.file_test(file, GLib.FileTest.EXISTS), 'A rescan wrote the configuration');
                setup.assign(at('claude'), 'region', '');
                // It was removed, so its accounts and keys do not come back.
                equal([saved('claude').displayName, saved('codex').apiKey, saved('claude').enabled], [undefined, undefined, false]);
                // Without a place to write it the page still opens and says so.
                const folder = Gio.File.new_for_path(GLib.path_get_dirname(file));
                const aside = Gio.File.new_for_path(`${folder.get_path()}-aside`);
                folder.move(aside, Gio.FileCopyFlags.NONE, null, null);
                folder.make_symbolic_link('/proc/missing', null);
                try {
                    const blocked = new ProvidersPage(prefs);
                    await wait(() => blocked.setup.manifests.size === 2);
                    assert(blocked.description.includes(file), blocked.description);
                    const [first] = blocked.setup.providers;
                    blocked.setup.setEnabled(first, !first.enabled);
                    equal(first, loadConfig(fixture).providers[0]);
                    blocked.close();
                } finally {
                    folder.delete(null);
                    aside.move(folder, Gio.FileCopyFlags.NONE, null, null);
                }
                // A file that cannot be read is not replaced.
                const encoder = new TextEncoder();
                for (const [unreadable, reason] of [
                    [new Uint8Array([0x23, 0xff, 0x0a]), 'config.toml'],
                    [encoder.encode('[[providers]]\nid = "codex"\napiKey = "open\n\n[[providers]]\nid = "claude"\n'), 'Line 3:'],
                ]) {
                    const before = JSON.stringify(setup.providers);
                    GLib.file_set_contents(file, unreadable);
                    setup.setEnabled(at('claude'), !at('claude').enabled);
                    setup.remove('claude');
                    for (const act of [() => setup.assign(at('claude'), 'region', 'eu'), () => new ProvidersPage(prefs).close()]) {
                        act();
                        equal([...GLib.file_get_contents(file)[1]], [...unreadable]);
                    }
                    assert(page.description.includes(reason), page.description);
                    // What was not saved then must not be saved once the file is repaired.
                    equal(JSON.stringify(setup.providers), before);
                }
            } finally {
                GLib.file_set_contents(file, original);
                setup.assign(at('codex'), 'region', '');
                page.render();
            }
            equal(page.description || '', '');
            checks.push('an edit keeps what others saved while the window was open');
        }
        {
            const {setup} = page;
            const modes = () => setup.sourcesOf({id: 'codex'});
            const all6 = ['auto', 'web', 'cli', 'oauth', 'api', 'local'];
            await wait(() => setup.manifests.size === 2);
            setup.manifests.get('codex').supportedModes = ['api'];
            equal(modes(), ['auto', 'api']);
            const form = row(page, 'Add Provider Source');
            form.expanded = true;
            setup._setManifests(setup.manifests);
            const offered = () => {
                const {model} = row(form, 'Source');
                return [...Array(model.get_n_items()).keys()].map(i => model.get_string(i));
            };
            equal(offered(), modes());
            // The answer of the CLI also reaches a form that is open.
            await setup.load();
            equal([offered(), modes()], [all6, all6]);
            form.expanded = false;
            try {
                prefs.set_string('usagestat-cli-path', '/missing/usagestat');
                equal(modes(), all6);
                await pause(200);
                equal(modes(), all6);
            } finally {
                prefs.set_string('usagestat-cli-path', fixture);
            }
            await wait(() => setup.manifests.size === 2);
            // An answer for the previous plugin folder arrives after the folder changed.
            const late = setup.load();
            prefs.set_string('usagestat-plugin-dir', GLib.get_tmp_dir());
            equal(await late, false);
            prefs.set_string('usagestat-plugin-dir', '');
            await wait(() => setup.manifests.size === 2);
            checks.push('another CLI or plugin folder drops what the previous one said about its providers');
        }
        {
            const typed = {id: 'fixture-typed', enabled: true, source: 'custom', customCommand: 'echo {}'};
            page.setup.add(typed);
            page.render('fixture-typed');
            const saved = () => config().find(({id}) => id === 'fixture-typed').customCommand;
            const command = () => row(provider(page, 'fixture-typed'), 'CLI command');
            const text = () => all(command()).find(w => w instanceof Gtk.Entry).text;
            const confirm = () => button(command(), 'Save command');
            assert(!confirm().visible, 'Nothing to confirm yet');
            entry(provider(page, 'fixture-typed'), 'CLI command', 'echo');
            await screenshot('custom-command-edited');
            equal([typed.customCommand, saved(), confirm().visible], ['echo {}', 'echo {}', true]);
            // Drawing the rows again keeps what was typed, and it can still be confirmed.
            await page.reload();
            equal([text(), typed.customCommand, saved(), confirm().visible], ['echo', 'echo {}', 'echo {}', true]);
            // A rescan of the same folder checks every source again.
            const checked = () => [...page._checks._checks.values()];
            const [earlier] = checked();
            await page.reload();
            assert(checked().includes(earlier));
            await page.reload({isRescan: true});
            assert(!checked().includes(earlier), 'An earlier result stayed');
            confirm().emit('clicked');
            equal([typed.customCommand, saved(), confirm().visible], ['echo', 'echo', false]);
            entry(provider(page, 'fixture-typed'), 'CLI command', 'echo []').emit('activate');
            equal([typed.customCommand, saved(), confirm().visible], ['echo []', 'echo []', false]);
            page.render('fixture-typed');
            equal([text(), confirm().visible], ['echo []', false]);
            entry(provider(page, 'fixture-typed'), 'CLI command', 'unconfirmed');
            page.setup.remove('fixture-typed');
            equal(page.setup.commandDrafts.size, 0);
            page.render();
            checks.push('a custom command is saved once it is confirmed, not while it is typed');
        }
        {
            const slow = Gio.File.new_for_path(`${GLib.get_tmp_dir()}/usagestat-cookies-${GLib.uuid_string_random()}`);
            slow.replace_contents(`#!/bin/sh\ncase " $* " in *" auth "*) touch "$0-runs"; sleep 0.5; echo '{"cookieHeader": "a=b"}';; *) exec ${GLib.shell_quote(fixture)} "$@";; esac\n`,
                null, false, Gio.FileCreateFlags.NONE, null);
            slow.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
            const codex = page.setup.providers.find(p => providerKey(p) === 'codex');
            const subtitle = () => provider(page, 'codex').child.subtitle;
            try {
                prefs.set_string('usagestat-cli-path', slow.get_path());
                await wait(() => page.setup.manifests.size === 2);
                codex.enabled = false;
                page.render('codex');
                const mode = row(provider(page, 'codex'), 'Mode');
                mode.selected = [...Array(mode.model.get_n_items()).keys()].find(i => mode.model.get_string(i) === 'web');
                equal([codex.source, subtitle()], ['web', 'Disabled']);
                codex.enabled = true;
                page.render('codex');
                const header = () => all(row(provider(page, 'codex'), 'Cookie header')).find(w => w instanceof Gtk.PasswordEntry);
                button(row(provider(page, 'codex'), 'Cookie header'), 'Import browser cookies').emit('clicked');
                page.render('codex');
                await wait(() => codex.cookieHeader === 'a=b');
                equal(header().text, 'a=b');
                // A provider that is gone when the command fails gets no message.
                const {providers} = page.setup;
                const messages = [];
                page.showError = heading => messages.push(heading);
                const session = new WebSession(page, prefs, page.setup, {...codex});
                await session.importCookies(() => messages.push('imported'));
                for (const [gone, shown] of [[false, ['Could not import cookies']], [true, []]]) {
                    const cancellable = new Gio.Cancellable();
                    const failures = [];
                    const setup = {providers: [codex], load: () => page.setup.load()};
                    const started = Gio.File.new_for_path(`${slow.get_path()}-runs`);
                    if (started.query_exists(null)) started.delete(null);
                    const running = new WebSession({cancellable, showError: heading => failures.push(heading)}, prefs, setup, codex)
                        .importCookies(() => failures.push('imported'));
                    await wait(() => started.query_exists(null));
                    if (gone) setup.providers = [];
                    cancellable.cancel();
                    await running;
                    started.delete(null);
                    equal(failures, shown);
                }
                page.setup.manifests = new Map();
                prefs.set_string('usagestat-cli-path', '/missing/usagestat');
                await session.importCookies(() => messages.push('imported'));
                delete page.showError;
                equal([messages, page.setup.providers === providers], [[], true]);
            } finally {
                page.setup.assign(codex, 'cookieHeader', '');
                page.setup.assign(codex, 'source', undefined);
                prefs.set_string('usagestat-cli-path', fixture);
                slow.delete(null);
            }
            await wait(() => page.setup.manifests.size === 2);
            checks.push('imported cookies are shown when the rows were drawn again meanwhile');
        }
        {
            // Like the real CLI, this one answers for the first account in its configuration.
            const sources = new SourceChecks({get_string: key => key === 'usagestat-cli-path' ? `${ROOT}/tests/fixtures/account-cli` : ''},
                page.cancellable);
            const accounts = ['codex', 'codex:fixture-work'].map(key => page.setup.providers.find(p => providerKey(p) === key));
            for (const withKey of accounts) {
                page.setup.assign(withKey, 'apiKey', '12');
                const answers = accounts.map(account => sources._run(account).then(({state}) => state, error => error.message));
                equal(await Promise.all(answers), accounts.map(account => account === withKey ? 'ok' : 'No API key'));
                page.setup.assign(withKey, 'apiKey', '');
            }
            // A command is only run while it is saved like this.
            const mark = `${GLib.get_tmp_dir()}/usagestat-ran-${GLib.uuid_string_random()}`;
            const command = {id: 'fixture-command', enabled: true, source: 'custom', customCommand: `touch ${mark}; echo '{}'`};
            const ran = async () => {
                await sources._run(command).catch(() => {});
                const file = Gio.File.new_for_path(mark);
                return file.query_exists(null) && file.delete(null);
            };
            equal(await ran(), false);
            page.setup.add(command);
            equal(await ran(), true);
            // Nor when another CLI is chosen while the saved one is read.
            const {_settings} = sources;
            const late = sources._run(command).then(() => '', error => error.message);
            sources._settings = {get_string: () => '/another/usagestat'};
            assert((await late).includes('meanwhile'));
            sources._settings = _settings;
            assert(!Gio.File.new_for_path(mark).query_exists(null), 'The command of the previous CLI ran');
            page.setup.setEnabled(command, false);
            equal(await ran(), false);
            page.setup.remove('fixture-command');
            const said = [];
            const run = page._checks._run;
            page._checks._run = async provider => { said.push(providerKey(provider)); return {state: 'ok', message: ''}; };
            page._checks.forgetAll();
            accounts[0].enabled = false;
            const child = new SourceStatus({setup: page.setup, closed: false}, page._checks, accounts[1], {canHelpWith: () => false});
            equal([said, child._dot.tooltip_text], [[], 'Disabled']);
            accounts[0].enabled = true;
            child.recheck();
            equal(said, ['codex:fixture-work']);
            page._checks._run = run;
            page._checks.forgetAll();
            checks.push('an account is checked with its own credentials, not those of the first one');
        }
        const bundled = {id: 'fixture-bundled', enabled: false};
        const extension = {id: 'fixture-extension', enabled: false};
        const customSource = {id: 'fixture-custom', enabled: false, customCommand: 'echo custom'};
        const bundleRoot = `${GLib.get_user_cache_dir()}/grouping-cli`;
        GLib.mkdir_with_parents(`${bundleRoot}/plugins/new-plugin`, 0o700);
        Gio.File.new_for_path(`${bundleRoot}/plugins/new-plugin/plugin.json`).replace_contents(
            JSON.stringify({id: bundled.id}), null, false, Gio.FileCreateFlags.NONE, null);
        const bundleBinary = Gio.File.new_for_path(`${bundleRoot}/usagestat`);
        bundleBinary.replace_contents(`#!/bin/sh\nexec ${GLib.shell_quote(fixture)} "$@"\n`, null, false, Gio.FileCreateFlags.NONE, null);
        bundleBinary.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
        prefs.set_string('usagestat-cli-path', bundleBinary.get_path());
        await wait(() => page.setup.bundledIds.has(bundled.id));
        page.setup.config.providers.push(bundled, extension, customSource);
        page.render();
        const contains = (title, key) => all(row(page, title)).some(w => w.name === key);
        assert(contains('Bundled', bundled.id), 'New bundled plugin was classified as an extension');
        assert(contains('Third-party extensions', extension.id));
        assert(contains('Custom', customSource.id));
        assert(!all(page).some(w => w instanceof Adw.PreferencesGroup && w.title === 'Plugin Providers'));
        all(provider(page, bundled.id)).find(w => w instanceof Gtk.Switch).active = true;
        assert(all(page.enabledList).some(w => w.name === bundled.id));
        assert(!contains('Bundled', bundled.id));
        all(provider(page, bundled.id)).find(w => w instanceof Gtk.Switch).active = false;
        assert(contains('Bundled', bundled.id));
        assert(row(page, 'Bundled').expanded, 'Targeted disabled provider must reveal its category');
        for (const {expander, list} of page.disabledCategories.values()) {
            expander.expanded = false;
            for (let child = list.get_first_child(); child; child = child.get_next_sibling()) child.get_child().expanded = false;
        }
        for (const dark of [false, true]) {
            Adw.StyleManager.get_default().color_scheme = dark ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
            row(page, 'Third-party extensions').expanded = true;
            row(page, 'Custom').expanded = true;
            await pause(1000);
            const scroll = all(page).find(w => w instanceof Gtk.ScrolledWindow);
            scroll.vadjustment.value = scroll.vadjustment.upper - scroll.vadjustment.page_size;
            await pause(400);
            scroll.vadjustment.value = scroll.vadjustment.upper - scroll.vadjustment.page_size;
            await screenshot(`disabled-categories-${dark ? 'dark' : 'light'}`);
        }
        page.setup.config.providers = page.setup.config.providers.filter(p => ![bundled, extension, customSource].includes(p));
        prefs.set_string('usagestat-cli-path', fixture);
        page.setup.save();
        page.render();
        for (const {expander} of page.disabledCategories.values()) expander.expanded = false;
        checks.push('disabled providers are grouped by installed bundle, extensions and custom commands, and toggling preserves classification');
        const originalIcons = prefs.get_string('provider-usage-settings');
        const pluginIcon = `${ROOT}/assets/provider-icons/codex.svg`;
        page.setup.manifests.set('typesafe', {name: 'TypeSafe', icon: {path: pluginIcon}});
        page.setup.manifests.set('fixture-plugin', {name: 'Unknown fixture plugin', icon: {path: pluginIcon}});
        try {
            equal(page.icons.find({id: 'typesafe'}), 'typesafeai.svg');
            equal(page.icons.find({id: 'typesafe', instanceId: 'typesafe:work', displayName: 'Claude'}), 'typesafeai.svg');
            equal(page.icons.find({id: 'fixture-plugin'}), pluginIcon);
            page.setup.manifests.get('fixture-plugin').name = 'Command Code';
            equal(page.icons.find({id: 'fixture-plugin'}), 'commandcode.svg');
            prefs.set_string('provider-usage-settings', JSON.stringify({typesafe: {iconSource: 'openrouter'}}));
            equal(page.icons.find({id: 'typesafe'}), 'openrouter.svg');
            assert(page.icons.find({id: 'typesafe', iconPath: pluginIcon}).includes('/custom-icons/'));
            prefs.set_string('provider-usage-settings', originalIcons);
            equal(page.icons.find({id: 'typesafe', iconPath: '/missing/image.svg'}), 'typesafeai.svg');
            checks.push('new library defaults replace plugin artwork while custom choices and unknown-plugin fallbacks remain');
        } finally {
            prefs.set_string('provider-usage-settings', originalIcons);
            page.setup.manifests.delete('typesafe');
            page.setup.manifests.delete('fixture-plugin');
        }
        const choose = async (key, query, id) => {
            const appearance = row(provider(page, key), 'Appearance');
            assert(appearance instanceof Adw.ExpanderRow);
            appearance.expanded = true;
            equal(all(appearance).filter(w => w instanceof Adw.PreferencesRow && ['Style override', 'Icon library', 'Custom icon'].includes(w.title)).map(w => w.title),
                ['Style override', 'Icon library', 'Custom icon']);
            button(row(provider(page, key), 'Icon library')).emit('clicked');
            const picker = page.iconPicker;
            assert(picker?.visible, 'Picker did not open');
            const search = all(picker).find(w => w instanceof Gtk.SearchEntry);
            const cells = all(picker).filter(w => w instanceof Gtk.FlowBoxChild);
            equal(cells.map(w => w.name).sort(), Object.keys(providerIcons).sort());
            search.set_text(query);
            await wait(() => cells.find(w => w.name === id)?.get_child_visible() && cells.some(w => !w.get_child_visible()));
            cells.find(w => w.name === id).get_child().emit('clicked');
            await wait(() => !page.iconPicker);
            assert(row(provider(page, key), 'Appearance').expanded, 'Appearance collapsed after selecting an icon');
        };
        await choose('codex', 'openrouter', 'openrouter');
        equal(savedIcons().codex.iconSource, 'openrouter');
        equal(config().find(p => p.id === 'codex' && !p.instanceId).source, undefined);
        checks.push('built-in provider selects an unrelated library icon without changing its source');

        await choose('codex:fixture-work', 'anthropic', 'anthropic');
        equal(savedIcons()['codex:fixture-work'].iconSource, 'anthropic');
        equal(savedIcons().codex.iconSource, 'openrouter');
        equal(config().find(p => p.instanceId === 'codex:fixture-work').tabParent, 'codex');
        checks.push('grouped account keeps its own icon and provider identity');

        const add = row(page, 'Add Provider Source');
        const selector = row(add, 'Provider');
        selector.selected = selector.model.get_n_items() - 1;
        entry(add, 'Name', 'Custom icon test');
        entry(add, 'CLI command', `${GLib.shell_quote(fixture)} --json usage --provider codex`);
        button(row(add, 'Create source')).emit('clicked');
        const custom = config().find(p => p.displayName === 'Custom icon test');
        assert(custom, 'Custom provider missing');
        await choose(providerKey(custom), 'claude code', 'claudecode');
        equal(savedIcons()[providerKey(custom)].iconSource, 'claudecode');
        equal(config().find(p => providerKey(p) === providerKey(custom)).customCommand, custom.customCommand);
        checks.push('custom CLI provider selects a library icon and retains its command');

        const path = `${GLib.get_user_cache_dir()}/custom.png`;
        const pixels = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 40, 20);
        pixels.fill(0xff6600ff); pixels.savev(path, 'png', [], []);
        entry(provider(page, 'codex'), 'Custom icon', path).emit('activate');
        equal(config().find(p => p.id === 'codex' && !p.instanceId).iconPath, path);
        const selected = page.icons.find(config().find(p => p.id === 'codex' && !p.instanceId));
        assert(selected.includes('/custom-icons/'), 'Custom image did not override the built-in provider');
        button(row(provider(page, 'codex'), 'Custom icon'), 'Clear custom icon').emit('clicked');
        assert(!config().find(p => p.id === 'codex' && !p.instanceId).iconPath);
        equal(savedIcons().codex.iconSource, 'openrouter');
        checks.push('built-in provider accepts a PNG override and clearing it restores the library choice');

        entry(provider(page, 'codex'), 'Custom icon', '/missing/image.svg');
        assert(row(provider(page, 'codex'), 'Custom icon').subtitle.includes('Image unavailable'));
        equal(page.icons.find(config().find(p => p.id === 'codex' && !p.instanceId)), 'openrouter.svg');
        button(row(provider(page, 'codex'), 'Icon library'), 'Use default icon').emit('clicked');
        assert(!savedIcons().codex?.iconSource);
        assert(!config().find(p => p.id === 'codex' && !p.instanceId).iconPath);
        checks.push('missing image falls back and reset clears both overrides');

        for (const dark of [false, true]) {
            Adw.StyleManager.get_default().color_scheme = dark ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
            window.set_visible_page(toolsPage);
            await screenshot(`tools-dashboard-${dark ? 'dark' : 'light'}`);
            window.set_visible_page(page);
            const appearance = row(provider(page, 'codex'), 'Appearance');
            appearance.expanded = true;
            button(row(appearance, 'Icon library')).grab_focus();
            await screenshot(`provider-appearance-${dark ? 'dark' : 'light'}`);
            const cliPage = all(window).find(w => w instanceof Adw.PreferencesPage && all(w).includes(binary));
            window.set_visible_page(cliPage);
            button(binary, 'Refresh binary version').grab_focus();
            await pause(400);
            const scroll = all(cliPage).find(w => w instanceof Gtk.ScrolledWindow);
            scroll.vadjustment.value = scroll.vadjustment.upper - scroll.vadjustment.page_size;
            await screenshot(`binary-refresh-${dark ? 'dark' : 'light'}`);
            binary.expanded = false;
            const icons = row(cliPage, 'Provider icons');
            icons.expanded = true;
            button(icons, 'Update provider icons now').grab_focus();
            await pause(400);
            scroll.vadjustment.value = scroll.vadjustment.upper - scroll.vadjustment.page_size;
            await screenshot(`provider-icon-updates-${dark ? 'dark' : 'light'}`);
            Gio.File.new_for_path(`${GLib.get_user_cache_dir()}/usagestat-bar/provider-icon-catalog/status.json`)
                .replace_contents(JSON.stringify({latest: providerIconVersion, checkedAt: Math.floor(Date.now() / 1000), error: null}),
                    null, false, Gio.FileCreateFlags.PRIVATE, null);
            await wait(() => all(icons).some(w => w instanceof Gtk.Label && w.label === 'Up to date'));
            await screenshot(`provider-icon-updates-current-${dark ? 'dark' : 'light'}`);
            icons.expanded = false;
            binary.expanded = true;
            window.set_visible_page(page);
            button(row(provider(page, 'codex'), 'Icon library')).emit('clicked');
            const picker = page.iconPicker;
            await screenshot(`icon-library-${dark ? 'dark' : 'light'}`);
            const search = all(picker).find(w => w instanceof Gtk.SearchEntry);
            search.set_text('no-such-provider-xyz');
            await wait(() => all(picker).some(w => w instanceof Gtk.Label && w.label === 'No matching icons' && w.visible));
            search.set_text('ChatGPT');
            await wait(() => all(picker).some(w => w instanceof Gtk.FlowBoxChild && w.name === 'openai' && w.get_child_visible()));
            await screenshot(`icon-search-${dark ? 'dark' : 'light'}`);
            picker.close();
        }
        checks.push('search handles aliases and empty results in light and dark themes');
        button(row(provider(page, 'codex'), 'Icon library')).emit('clicked');
        window.close();
        await wait(() => page.closed && !page.iconPicker);
        checks.push('closing preferences also closes the icon picker');
    })().catch(error => { failed = true; printerr(`${error.message}\n${error.stack}`); }).finally(() => {
        Gio.File.new_for_path(`${out}/result.json`).replace_contents(JSON.stringify({passed: !failed, checks}, null, 2),
            null, false, Gio.FileCreateFlags.PRIVATE, null);
        for (const name of checks) print(`Passed: ${name}`);
        app.quit();
    });
});
app.run([]);
if (failed) imports.system.exit(1);
