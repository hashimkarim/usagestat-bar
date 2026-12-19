// The desktop companion's window, as opened from Waybar, Cinnamon and tray hosts.
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
import {assert, equal} from '../assert.js';
import {all, ask, run, until} from './hub-ui.js';
import {saveHubToken} from '../../hub.js';
import {settings} from '../../platforms/linux/settings.js';
import {Model} from '../../platforms/linux/model.js';
import {renderFiles} from '../../platforms/linux/render.js';
import {DetailsWindow} from '../../platforms/linux/ui.js';

const prefs = settings();
prefs.set_int('refresh-interval', 0);
prefs.set_string('usage-source', 'hub');
prefs.set_string('hub-url', GLib.getenv('USAGESTAT_HUB_ADDRESS'));
saveHubToken(GLib.getenv('USAGESTAT_HUB_ADDRESS'), GLib.getenv('USAGESTAT_HUB_TOKEN'));
prefs.set_string('provider-usage-settings', '{}');
prefs.set_string('panel-pinned-providers', '[]');
const app = new Adw.Application({application_id: 'io.github.HashimK.UsageStatHubCompanion'});
run(app, async () => {
    let details;
    const model = new Model(prefs, state => details?.update(renderFiles(state)));
    details = new DetailsWindow(app, model, () => {});
    details.update(renderFiles(model.snapshot()));
    details.window.present();
    const text = () => all(details.window).filter(w => w instanceof Gtk.Label).map(w => w.label);
    const says = value => assert(text().some(line => line.includes(value)), `Window lacks “${value}”: ${text().join(' | ')}`);
    await model.refresh();
    equal(model.snapshot().providers.length, 5);
    const show = id => model.select(model.snapshot().providers.find(p => p.id === id).key);
    equal(details.refreshButton.tooltip_text, 'Refresh from hub');
    for (const [scheme, theme] of [['default', 'light'], ['prefer-dark', 'dark']]) {
        await ask('scheme', scheme);
        await until(() => Adw.StyleManager.get_default().dark === (theme === 'dark'), theme);
        show('claude');
        await ask('shot', `hub-20-window-reading-${theme}`);
        show('copilot'); says('Old reading');
        await ask('shot', `hub-21-window-old-${theme}`);
        show('codex'); says('≥');
        await ask('shot', `hub-22-window-uncertain-${theme}`);
        show('openrouter'); says('Sign in on the hub or reporting machine');
        assert(!all(details.window).some(w => w instanceof Gtk.Button && w.label === 'Open provider setup'), 'Local setup was offered');
        show('claude');
        await ask('status', 503);
        await model.refresh();
        says('Hub unreachable. Last connected'); says('58% left');
        await ask('shot', `hub-23-window-unreachable-${theme}`);
        await ask('status', 401);
        await model.refresh();
        says('Hub rejected the token');
        await ask('shot', `hub-24-window-rejected-${theme}`);
        await ask('status', 200);
        await model.refresh();
    }
    model.close();
    details.dispose();
    print('Passed: hub companion');
});
