import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
import {assert, equal} from '../assert.js';
import {all, ask, run, until} from './hub-ui.js';
import {settings} from '../../platforms/linux/settings.js';
import {loadHub} from '../../hub.js';
import {encodeCode, pairing} from '../hub-fixture.js';
import {fillPreferencesWindow} from '../../preferences.js';

String.prototype.format ??= imports.format.format;
const address = GLib.getenv('USAGESTAT_HUB_ADDRESS');
const code = secret => encodeCode({...pairing().content, secret, addresses: [{url: address, trust: 'ca'}]});
const prefs = settings();
const app = new Adw.Application({application_id: 'io.github.HashimK.UsageStatHubPreferences'});
const row = (root, title) => all(root).find(w => w instanceof Adw.PreferencesRow && w.title === title)
    || (() => { throw new Error(`Missing row ${title}`); })();
const toggle = root => all(root).find(w => w instanceof Gtk.Switch);

run(app, async () => {
    GLib.unlink(`${GLib.get_user_config_dir()}/usagestat-bar/hubs`);
    GLib.unlink(`${GLib.get_user_config_dir()}/usagestat-bar/hub-entries`);
    const window = new Adw.PreferencesWindow({application: app, title: 'UsageStat Preferences'});
    fillPreferencesWindow(window, prefs, {desktopPlacement: true});
    window.present();
    const pages = () => all(window).filter(w => w instanceof Adw.PreferencesPage && w.title);
    const page = title => pages().find(p => p.title === title);
    equal(pages().map(p => p.title), ['Source']);
    await ask('scheme', 'default');
    await ask('shot', 'hub-10-choose-source-light');

    all(row(window, 'A hub')).find(w => w instanceof Gtk.CheckButton).active = true;
    equal(prefs.get_string('usage-source'), 'hub');
    equal(pages().map(p => p.title).sort(), ['Appearance', 'Behaviour', 'Providers', 'Source']);
    const source = page('Source');
    equal(window.get_visible_page(), source);
    await ask('shot', 'hub-11-not-paired-light');
    const pair = async (text, name) => {
        source._code.text = text;
        source._pair.emit('clicked');
        await until(() => !source._busy, name);
    };
    await pair('https://hub.example', 'wrong text');
    assert(source._result.title.includes('not a pairing code'), source._result.title);
    await pair(code('ff'.repeat(16)), 'unknown code');
    assert(source._result.title.includes('does not know') && source._result.has_css_class('error'), 'A refused code is not shown as an error');
    assert(!loadHub() && !source._hub.visible, 'A refused code was saved');
    await ask('shot', 'hub-11-code-refused-light');
    await pair(code(pairing().content.secret), 'pairing');
    equal(source._result.title, 'Connected to desktop · 3 computers · 5 providers');
    assert(!source._result.has_css_class('error') && source._hub.visible && source._code.text === '', 'The pairing is not shown');
    equal(loadHub().last, address);
    await ask('shot', 'hub-12-paired-light');

    const providers = page('Providers');
    window.set_visible_page(providers);
    await until(() => providers._hubRows.length === 5, 'cached providers');
    const first = providers._hubRows[0];
    first.expanded = true;
    const tier = row(first, 'Top bar usage window');
    const options = [...Array(tier.model.get_n_items()).keys()].map(i => tier.model.get_string(i));
    equal(options, ['Auto', 'First limit', 'Session', 'Weekly']);
    tier.selected = 3;
    equal(JSON.parse(prefs.get_string('provider-usage-settings'))['claude:a-8cee26579afd'].panelUsageTier, 'Weekly');
    await ask('shot', 'hub-13-providers-light');
    await ask('scheme', 'prefer-dark');
    await ask('shot', 'hub-14-providers-dark');
    toggle(providers._hubRows[1]).active = false;
    equal(prefs.get_strv('hub-hidden-entries'), ['claude:a-7fb7c56a7d88']);
    toggle(providers._hubRows[1]).active = true;
    equal(prefs.get_strv('hub-hidden-entries'), []);

    const appearance = page('Appearance');
    window.set_visible_page(appearance);
    prefs.set_int('panel-bar-count', 3);
    prefs.set_string('panel-pinned-providers', '["codex:local"]');
    appearance._savePinnedProviderKeys(['claude:a-7fb7c56a7d88']);
    equal(JSON.parse(prefs.get_string('panel-pinned-providers')), ['claude:a-7fb7c56a7d88', 'codex:local']);
    await ask('shot', 'hub-15-appearance-dark');
    window.set_visible_page(page('Behaviour'));
    await ask('shot', 'hub-16-behaviour-dark');
    window.set_visible_page(source);
    await ask('shot', 'hub-17-source-dark');
    source._forget.emit('clicked');
    assert(!loadHub() && !source._hub.visible, 'The hub was not forgotten');
    window.close();
    print('Passed: hub preferences');
});
