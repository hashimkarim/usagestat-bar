import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import {assert, equal} from './assert.js';

const UUID = 'usagestat-bar@hashimkarim';
const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const writeJson = (path, value) => Gio.File.new_for_path(path).replace_contents(
    new TextEncoder().encode(JSON.stringify(value, null, 2)), null, false,
    Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE, null);

export default class BaselineDriver extends Extension {
    enable() {
        this._stopped = false;
        this._run().catch(error => this._finish([{name: 'session setup', status: 'failed',
            error: `${error.message}\n${error.stack}`} ]));
    }

    disable() {
        this._stopped = true;
    }

    async _until(predicate, description, timeoutMs = 15000) {
        const deadline = GLib.get_monotonic_time() + timeoutMs * 1000;
        while (!this._stopped && GLib.get_monotonic_time() < deadline) {
            if (predicate())
                return;
            await delay(100);
        }
        throw new Error(`Timed out waiting for ${description}`);
    }

    _app() {
        return Main.extensionManager.lookup(UUID)?.stateObj;
    }

    async _ready() {
        await this._until(() => this._app()?._indicator && !this._app()._indicator.store.loading &&
            this._app()._indicator.store.usage.size === 3, 'three fixture provider instances');
        return this._app();
    }

    async _screenshot(name) {
        await delay(300);
        const path = GLib.build_filenamev([GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR'), `${name}.png`]);
        const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
        try {
            await new Shell.Screenshot().screenshot(false, stream);
        } finally {
            stream.close(null);
        }
    }

    _finish(results) {
        writeJson(`${GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR')}/result.json`, {
            status: results.some(result => result.status === 'failed') ? 'failed' : 'passed',
            referenceCommit: '9436c3834522745076c60937dc7c4c4a1649e6e8',
            shellVersion: Config.PACKAGE_VERSION,
            session: 'isolated GNOME Wayland',
            backend: 'credential-free fixture v1',
            results,
        });
    }

    async _run() {
        if (GLib.getenv('USAGESTAT_TEST_INTERACTIONS') === '1') {
            const {runInteractions} = await import('./interactions.js');
            return runInteractions(this);
        }
        if (GLib.getenv('USAGESTAT_TEST_HUB') === '1') {
            const {runHub} = await import('./hub.js');
            return runHub(this);
        }
        let app = await this._ready();
        Main.overview.hide();
        await delay(700);
        const results = [];
        const check = async (name, callback) => {
            try {
                await callback();
                results.push({name, status: 'passed'});
            } catch (error) {
                results.push({name, status: 'failed', error: `${error.message}\n${error.stack}`});
            }
        };
        const library = name => `${app.path}/assets/provider-icons/${name}`;
        const logo = async provider => (await app._indicator.logos.artwork(provider)).path;
        await check('native panel indicator and grouped fixture providers', () => {
            assert(Main.panel.statusArea[UUID] === app._indicator, 'Indicator not registered in the panel');
            assert(app._indicator.mapped, 'Panel indicator is not visible');
            equal(app._indicator.store.tabs.map(p => p.id), ['codex', 'claude']);
            equal(app._indicator.store.accountsOf('codex').map(p => p.instanceId), ['codex:fixture-work']);
            equal(app._indicator.store.usage.get('codex').usage.primary.usedPercent, 25);
        });
        await check('default session and explicit automatic meter selection', () => {
            equal(app._indicator.display.usedPercent('codex', app._indicator.store.usage.get('codex')), 25);
            app._indicator.settings.set_string('provider-usage-settings', JSON.stringify({codex: {panelUsageTier: 'auto'}}));
            equal(app._indicator.display.usedPercent('codex', app._indicator.store.usage.get('codex')), 52.5);
            app._indicator.settings.set_string('provider-usage-settings', '{}');
        });
        await check('used/remaining modes affect meter meaning and text', () => {
            app._indicator.settings.set_string('display-mode', 'used');
            equal(app._indicator.display.shownPercent({usedPercent: 25}), 25);
            equal(app._indicator.display.percentText(25), '25% used');
            app._indicator.settings.set_string('display-mode', 'remaining');
            equal(app._indicator.display.shownPercent({usedPercent: 25}), 75);
            equal(app._indicator.display.percentText(75), '75% left');
            equal(app._indicator.display.shownPercent({usedPercent: 125}), 0);
        });
        await check('panel window selection and hidden-window fallback', () => {
            app._indicator.settings.set_string('provider-usage-settings', JSON.stringify({codex: {panelUsageTier: 'secondary'}}));
            equal(app._indicator.display.usedPercent('codex', app._indicator.store.usage.get('codex')), 80);
            app._indicator.settings.set_string('provider-usage-settings', JSON.stringify({codex: {
                panelUsageTier: 'secondary', hiddenWindows: ['secondary'],
            }}));
            equal(app._indicator.display.usedPercent('codex', app._indicator.store.usage.get('codex')), 25);
            app._indicator.settings.set_string('provider-usage-settings', '{}');
        });
        await check('threshold boundaries and ascending-only notifications', () => {
            app._indicator.settings.set_string('usage-thresholds', JSON.stringify([
                {id: 'warning', label: 'Warning', percent: 75, color: '#f6d32d', notify: true},
                {id: 'danger', label: 'Danger', percent: 90, color: '#ff5f57', notify: true},
                {id: 'limit', label: 'Limit', percent: 100, color: '#ff2d55', notify: true},
            ]));
            equal(app._indicator.display.thresholdFor(74.9), null);
            equal(app._indicator.display.thresholdFor(75).id, 'warning');
            equal(app._indicator.display.thresholdFor(90).id, 'danger');
            equal(app._indicator.display.thresholdFor(100).id, 'limit');
            const notificationCount = () => Main.messageTray.getSources()
                .flatMap(source => source.notifications).filter(n => n.title === 'AI usage threshold crossed').length;
            const initial = notificationCount();
            const update = percent => app._indicator.store.alerts.check('codex', 'Codex', {usage: {primary: {usedPercent: percent}}});
            app._indicator.store.alerts.reset();
            update(90);
            equal(notificationCount(), initial, 'Initial high usage should not notify');
            update(25);
            update(75);
            equal(notificationCount(), initial + 1, 'Crossing should notify');
            update(75);
            update(50);
            equal(notificationCount(), initial + 1, 'Same/lower usage should not notify');
            update(90);
            equal(notificationCount(), initial + 2, 'A later ascending crossing should notify again');
        });
        await check('zero and full bar fills use the entire range', async () => {
            const {fillWidth} = await import(`file://${app.path}/shell/widgets.js`);
            equal(fillWidth(0, 100), 0);
            equal(fillWidth(100, 100), 100);
        });
        await check('logo clips preserve presentation attributes and actual fill geometry', async () => {
            const {fillLogo} = await import(`file://${app.path}/shell/logoSvg.js`);
            const source = '<svg viewBox="0 0 20 10" fill="#abcdef"><rect width="20" height="10"/></svg>';
            const horizontal = fillLogo(source, 'horizontal', 25);
            assert(horizontal.includes('width="5" height="10"'));
            assert(horizontal.includes('fill="#abcdef"'));
            assert(fillLogo(source, 'vertical', 25).includes('y="7.5" width="20" height="2.5"'));
            assert(fillLogo(source, 'pie', 25).includes('<path d="M '));
            assert(fillLogo(source, 'pie', 0).includes('<rect width="0" height="0"/>'));
        });
        await check('new library icons automatically replace GNOME plugin defaults without overriding custom choices', async () => {
            const settings = app._indicator.settings.get_string('provider-usage-settings');
            const manifests = new Map(app._indicator.store.manifests);
            const pluginIcon = `${app.path}/assets/provider-icons/codex.svg`;
            app._indicator.store.manifests.set('typesafe', {name: 'TypeSafe', icon: {path: pluginIcon}});
            app._indicator.store.manifests.set('fixture-plugin', {name: 'Unknown fixture plugin', icon: {path: pluginIcon}});
            try {
                equal(await logo({id: 'typesafe'}), library('typesafeai.svg'));
                equal(await logo({id: 'typesafe', instanceId: 'typesafe:work', displayName: 'Claude'}), library('typesafeai.svg'));
                equal(await logo({id: 'fixture-plugin'}), pluginIcon);
                app._indicator.store.manifests.get('fixture-plugin').name = 'Command Code';
                equal(await logo({id: 'fixture-plugin'}), library('commandcode.svg'));
                app._indicator.settings.set_string('provider-usage-settings', JSON.stringify({typesafe: {iconSource: 'openrouter'}}));
                equal(await logo({id: 'typesafe'}), library('openrouter.svg'));
                assert((await logo({id: 'typesafe', iconPath: pluginIcon})).includes('/custom-icons/'));
                app._indicator.settings.set_string('provider-usage-settings', settings);
                equal(await logo({id: 'typesafe', iconPath: '/missing/image.svg'}), library('typesafeai.svg'));
            } finally {
                app._indicator.store.manifests = manifests;
                app._indicator.settings.set_string('provider-usage-settings', settings);
            }
        });
        await check('library and raster overrides preserve built-in provider identity and GNOME logo fills', async () => {
            const {configPath} = await import(`file://${app.path}/core/config.js`);
            const {loadConfig, saveConfig} = await import(`file://${app.path}/core/localSetup.js`);
            const {svgViewBox} = await import(`file://${app.path}/shell/logoSvg.js`);
            const {svgPixels} = await import(`file://${app.path}/core/customIcons.js`);
            const configFile = Gio.File.new_for_path(configPath());
            const originalConfig = configFile.load_contents(null)[1];
            const config = loadConfig();
            const provider = config.providers.find(p => p.id === 'codex' && !p.instanceId);
            const settings = app._indicator.settings.get_string('provider-usage-settings');
            const oldFill = app._indicator.settings.get_string('provider-logo-fill-mode');
            const path = `${GLib.get_tmp_dir()}/usagestat-icon-${GLib.uuid_string_random()}.png`;
            const pixels = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 40, 20);
            pixels.fill(0xff6600ff); pixels.savev(path, 'png', [], []);
            try {
                app._indicator.settings.set_string('provider-usage-settings', JSON.stringify({codex: {iconSource: 'openrouter'}}));
                equal(await logo(provider), library('openrouter.svg'));
                equal(provider.id, 'codex');
                provider.iconPath = path;
                const selected = await logo(provider);
                assert(selected.includes('/custom-icons/'));
                const {svg: custom} = await app._indicator.logos.artwork(provider);
                equal(svgViewBox(custom), {x: 0, y: 0, width: 128, height: 64});
                for (const mode of ['vertical', 'horizontal', 'pie']) {
                    const {path: filled} = await app._indicator.logos.prepare(provider, {mode, percent: 25});
                    const svg = new TextDecoder().decode(Gio.File.new_for_path(filled).load_contents(null)[1]);
                    assert(svg.includes('clipPath') && svg.includes('data:image/png;base64,'));
                    const rendered = svgPixels(svg, 128, 64);
                    const bytes = rendered.get_pixels(), channels = rendered.get_n_channels();
                    let dim = false, full = false;
                    for (let i = 0; i < bytes.length; i += channels) {
                        // Allow librsvg's premultiplied-alpha rounding.
                        if (bytes[i] === 255 && Math.abs(bytes[i + 1] - 102) <= 3 && bytes[i + 2] === 0) {
                            if (bytes[i + 3] > 240) full = true;
                            if (bytes[i + 3] > 0 && bytes[i + 3] < 100) dim = true;
                        }
                    }
                    assert(dim && full, `${mode} must render the image with both dim and filled pixels`);
                }
                saveConfig(config);
                app._indicator.settings.set_string('provider-logo-fill-mode', 'horizontal');
                app._indicator.update();
                await this._until(() => app._indicator.store.providers.find(p => p.id === 'codex' && !p.instanceId).iconPath === path,
                    'the changed configuration');
                app._indicator.menu.open();
                await this._until(() => app._indicator.logos._shown.get('codex logo')?.path === selected, 'the custom image');
                await this._screenshot('08-custom-provider-icon');
                const capture = GdkPixbuf.Pixbuf.new_from_file(`${GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR')}/08-custom-provider-icon.png`);
                const data = capture.get_pixels(), stride = capture.get_rowstride(), channels = capture.get_n_channels();
                const [x, y] = app._indicator.popup.tabs.get_transformed_position(), [w, h] = app._indicator.popup.tabs.get_transformed_size();
                const scale = capture.get_width() / global.stage.width;
                let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
                for (let py = Math.max(0, Math.floor(y * scale)); py < Math.min(capture.height, (y + h) * scale); py++) {
                    for (let px = Math.max(0, Math.floor(x * scale)); px < Math.min(capture.width, (x + w) * scale); px++) {
                        const offset = py * stride + px * channels;
                        if (data[offset] === 255 && data[offset + 1] === 102 && data[offset + 2] === 0) {
                            left = Math.min(left, px); right = Math.max(right, px);
                            top = Math.min(top, py); bottom = Math.max(bottom, py);
                        }
                    }
                }
                assert(Number.isFinite(left) && Math.abs((right - left + 1) / (bottom - top + 1) - 2) < 0.1,
                    'Visible custom image must preserve its 2:1 aspect ratio');
                provider.iconPath = '/missing/custom-icon.png';
                equal(await logo(provider), library('openrouter.svg'));
            } finally {
                configFile.replace_contents(originalConfig, null, false, Gio.FileCreateFlags.PRIVATE, null);
                app._indicator.settings.set_string('provider-usage-settings', settings);
                app._indicator.settings.set_string('provider-logo-fill-mode', oldFill);
                Gio.File.new_for_path(path).delete(null);
                app._indicator.update();
            }
        });
        await check('detail popup renders usage, accounts and costs', async () => {
            app._indicator.store.activate('codex');
            app._indicator.menu.open();
            assert(app._indicator.popup.content.get_n_children() > 0);
            assert(app._indicator.store.usage.get('codex').usage.costSummary.lines.length === 3);
            await this._screenshot('01-provider-details');
        });
        await check('multiple panel providers and logo-fill modes render', async () => {
            app._indicator.settings.set_int('panel-bar-count', 2);
            app._indicator.settings.set_int('panel-usage-bar-count', 2);
            app._indicator.settings.set_string('panel-components', 'logo,bar,percent,text');
            app._indicator.settings.set_string('provider-logo-fill-mode', 'pie');
            app._indicator.settings.set_string('display-mode', 'used');
            app._indicator.update();
            await this._screenshot('02-multiple-providers-used');
            app._indicator.settings.set_string('provider-logo-fill-mode', 'vertical');
            app._indicator.settings.set_string('display-mode', 'remaining');
            app._indicator.update();
            await this._screenshot('03-multiple-providers-remaining');
        });
        await check('backend failure is visible and a later refresh recovers', async () => {
            writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'failure'});
            await app._indicator.refresh();
            assert(app._indicator.store.errors.get('codex').includes('Fixture backend failed'));
            await this._screenshot('04-backend-error');
            writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'normal'});
            await app._indicator.refresh();
            equal(app._indicator.store.errors.size, 0);
            equal(app._indicator.store.usage.get('codex').usage.primary.usedPercent, 25);
        });
        // A label repeats the text of the actor inside it.
        const texts = actor => actor.get_n_children() ? actor.get_children().flatMap(texts) : [actor.text].filter(Boolean);
        const popup = () => texts(app._indicator.popup.content);
        await check('accounts inside a tab show everything their provider reports', async () => {
            writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'enriched'});
            await app._indicator.refresh();
            for (const line of ['Credits: 17 left', 'Code review: 63% left'])
                equal(popup().filter(text => text === line).length, 2);
            writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'normal'});
            await app._indicator.refresh();
        });
        await check('an account is shown when the provider whose tab it is in failed', async () => {
            const {store} = app._indicator;
            const {usage, errors, _binary} = store;
            const shown = () => [popup().includes('Fixture work account'), popup().some(text => /\d%/.test(text))];
            try {
                store.usage = new Map([['codex:fixture-work', usage.get('codex:fixture-work')]]);
                store.errors = new Map([['codex', 'The session expired']]);
                app._indicator.update();
                equal([popup().includes('The session expired'), ...shown()], [true, true, true]);
                // A custom command works without the CLI.
                store._binary = null;
                app._indicator.update();
                equal([popup().includes('usagestat CLI not found'), ...shown()], [true, true, true]);
                store.usage = new Map();
                app._indicator.update();
                equal(shown(), [false, false]);
                // A failed command says so. The other accounts wait for the CLI.
                store.errors = new Map([['codex:fixture-work', 'Exit 1']]);
                app._indicator.update();
                equal(popup().includes('Exit 1'), false);
                store.provider('codex:fixture-work').customCommand = 'false';
                app._indicator.update();
                equal(popup().includes('Exit 1'), true);
                // Only the provider got another source, so only its reading was dropped.
                store._binary = _binary;
                store.errors = new Map();
                store.usage = new Map([['codex:fixture-work', usage.get('codex:fixture-work')]]);
                app._indicator.update();
                equal([popup().includes('No usage fetched yet.'), ...shown()], [true, true, true]);
            } finally {
                delete store.provider('codex:fixture-work').customCommand;
                Object.assign(store, {usage, errors, _binary});
                app._indicator.update();
            }
        });
        await check('waiting for usage shows placeholders once and a line for each account', async () => {
            const {store} = app._indicator;
            const {usage} = store;
            const waiting = () => popup().filter(text => text === 'Fetching usage...').length;
            try {
                store._loading = true;
                store.usage = new Map();
                app._indicator.update();
                equal([waiting(), popup().filter(text => text === 'Loading...').length], [1, 3]);
                app._indicator.popup._updateClock();
                store.usage = new Map([['codex', usage.get('codex')]]);
                app._indicator.update();
                assert(popup().includes('Fixture work account'));
                equal([waiting(), popup().filter(text => text === 'Loading...').length], [1, 0]);
            } finally {
                store._loading = false;
                store.usage = usage;
                app._indicator.update();
            }
        });
        await check('an unusable CLI path runs no other CLI and does not block later refreshes', async () => {
            const {settings, store} = app._indicator;
            const log = Gio.File.new_for_path(GLib.getenv('USAGESTAT_FIXTURE_LOG'));
            const runs = () => new TextDecoder().decode(log.load_contents(null)[1]).trim().split('\n').length;
            const path = settings.get_string('usagestat-cli-path');
            // Another CLI is installed, so falling back to it would show.
            GLib.setenv('USAGESTAT_CLI', path, true);
            try {
                settings.set_string('usagestat-cli-path', '/missing/usagestat');
                await this._until(() => store.cliMissing, 'the missing CLI');
                const before = runs();
                await app._indicator.refresh();
                equal(runs(), before);
                assert(popup().includes('usagestat CLI not found'), popup().join(' | '));
            } finally {
                GLib.unsetenv('USAGESTAT_CLI');
                settings.set_string('usagestat-cli-path', path);
            }
            await this._until(() => !store.cliMissing && !store.loading, 'the CLI');
            await app._indicator.refresh();
            equal(store.errors.size, 0);
        });
        await check('another CLI or an edited provider replaces the running refresh', async () => {
            const {settings, store} = app._indicator;
            const path = settings.get_string('usagestat-cli-path');
            const other = `${GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR')}/other-usagestat`;
            const slow = `#!/bin/sh\nsleep 1\nexec ${GLib.shell_quote(path)} "$@"\n`;
            Gio.File.new_for_path(other).replace_contents(new TextEncoder().encode(slow), null, false,
                Gio.FileCreateFlags.NONE, null);
            GLib.spawn_command_line_sync(`chmod 755 ${GLib.shell_quote(other)}`);
            const idle = () => this._until(() => !store.loading, 'the refresh');
            try {
                assert(store.usage.has('codex') && store.alerts._reached.has('codex'), 'Nothing to forget');
                settings.set_string('usagestat-cli-path', other);
                // Even with the same configuration it may answer differently, or not at all.
                equal([store.usage.size, store.alerts._reached.size], [0, 0]);
                const shown = [...popup(), ...texts(app._indicator.panelView)];
                assert(!shown.some(text => /\d%/.test(text)), `Readings of the previous CLI: ${shown.join(' | ')}`);
                await this._until(() => store._binary === other, 'the slow CLI');
                const old = store._cancellable;
                assert(store.loading);
                settings.set_string('usagestat-cli-path', path);
                assert(old.is_cancelled() && store._cancellable !== old);
                await idle();
                equal([store._binary, store.errors.size], [path, 0]);

                settings.set_string('usagestat-cli-path', other);
                await this._until(() => store._binary === other, 'the slow CLI');
                store.usage.delete('codex');
                store._setProviders(store.providers.map(p => p.id === 'codex' && !p.instanceId ? {...p, source: 'api'} : p));
                const [provider] = store.providers;
                const fetching = store._fetchUsage({...provider, source: 'web'}, {binary: path}, store._cancellable);
                await fetching;
                assert(!store.usage.has('codex'), 'The usage of a replaced source was shown');
            } finally {
                settings.set_string('usagestat-cli-path', path);
                await this._until(() => store._binary === path && !store.loading, 'the usual CLI');
            }
        });
        await check('readings of removed providers and replaced sources disappear', async () => {
            const {store} = app._indicator;
            const file = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/usagestat/config.toml`);
            const original = new TextDecoder().decode(file.load_contents(null)[1]);
            const write = text => file.replace_contents(new TextEncoder().encode(text), null, false,
                Gio.FileCreateFlags.NONE, null);
            const work = 'codex:fixture-work';
            try {
                await app._indicator.refresh();
                equal([...store.usage.keys()].sort(), ['claude', 'codex', work]);
                store.errors.set('claude', 'An old error').set(work, 'An old error');
                // Naming the source that is used anyway changes nothing.
                write(original.replace('id = "codex"\n', 'id = "codex"\nsource = "auto"\n')
                    .replace('source = "api"', 'source = "web"').replace('id = "claude"\nenabled = true', 'id = "claude"\nenabled = false'));
                await this._until(() => !store.provider('claude') && store.provider(work)?.source === 'web', 'the edited configuration');
                equal([...store.usage.keys()], ['codex']);
                equal([...store.alerts._reached.keys()], ['codex']);
                equal(store.errors.size, 0);
                write(original.replace('source = "api"', 'source = "custom"\ncustomCommand = "echo new"'));
                await this._until(() => store.provider(work)?.customCommand === 'echo new', 'the custom command');
                store.usage.set(work, store.usage.get('codex'));
                write(original.replace('source = "api"', 'source = "custom"\ncustomCommand = "echo newer"'));
                await this._until(() => store.provider(work)?.customCommand === 'echo newer', 'the newer command');
                equal([...store.usage.keys()], ['codex']);
                // An account goes with the provider whose tab it is in.
                write(original.replace('id = "codex"\nenabled = true', 'id = "codex"\nenabled = false'));
                await this._until(() => !store.provider('codex'), 'the disabled provider');
                equal([store.provider(work), store.usage.size], [null, 0]);
                write(original);
                await this._until(() => store.provider(work) && !store.loading, 'the enabled provider');
                await app._indicator.refresh();
                equal(store.usage.size, 3);
                const running = store._cancellable;
                write(`pluginDirs = ["/usr/share/other-plugins"]\n${original}`);
                await this._until(() => running.is_cancelled(), 'the plugins of another folder');
                equal([store.usage.size, store.alerts._reached.size], [0, 0]);
                await this._until(() => store.usage.size === 3 && !store.loading, 'usage from the other plugins');
            } finally {
                write(original);
                await this._until(() => store.provider(work)?.source === 'api' && store.provider('claude'), 'the usual configuration');
                await app._indicator.refresh();
            }
        });
        await check('a command edited during a refresh does not run before the next one', async () => {
            const {settings, store} = app._indicator;
            const file = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/usagestat/config.toml`);
            const original = new TextDecoder().decode(file.load_contents(null)[1]);
            const write = text => file.replace_contents(new TextEncoder().encode(text), null, false,
                Gio.FileCreateFlags.NONE, null);
            const path = settings.get_string('usagestat-cli-path');
            const out = GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR');
            const marker = Gio.File.new_for_path(`${out}/edited-command-ran`);
            const command = `touch ${GLib.shell_quote(marker.get_path())}`;
            const work = () => store.provider('codex:fixture-work');
            try {
                settings.set_string('usagestat-cli-path', `${out}/other-usagestat`);
                await this._until(() => store.loading && store._binary !== path, 'the slow CLI');
                write(original.replace('source = "api"', `source = "custom"\ncustomCommand = ${JSON.stringify(command)}`));
                await this._until(() => work()?.customCommand === command, 'the edited command');
                assert(store.loading, 'The refresh ended before the edit');
                await this._until(() => !store.loading, 'the refresh');
                assert(!marker.query_exists(null), 'The running refresh ran the edited command');
                settings.set_string('usagestat-cli-path', path);
                await this._until(() => !store.loading, 'the next refresh');
                assert(marker.query_exists(null), 'The next refresh did not run the edited command');
            } finally {
                settings.set_string('usagestat-cli-path', path);
                write(original);
                await this._until(() => work()?.source === 'api' && !store.loading, 'the usual configuration');
                await app._indicator.refresh();
            }
        });
        await check('a refresh skips what was edited while it read the configuration', async () => {
            const {UsageStore} = await import(`file://${app.path}/shell/usageStore.js`);
            const store = new UsageStore(app._indicator.settings, app._indicator.display, () => {});
            try {
                const reads = [], fetched = [];
                store.source = 'local';
                store._readSetup = () => new Promise(resolve => reads.push(providers =>
                    resolve({binary: null, configFile: '', providers})));
                store._fetchUsage = async provider => fetched.push(provider.customCommand);
                const [kept, whole, partial] = [['kept', 'kept'], ['edited', 'whole'], ['edited', 'who']]
                    .map(([id, customCommand]) => ({id, customCommand}));
                const refreshed = store.refresh();
                const reloaded = store.reloadProviders();
                reads[1]([kept, partial]);
                reads[0]([kept, whole]);
                await Promise.all([refreshed, reloaded]);
                equal(store.providers.map(provider => provider.customCommand), ['kept', 'who']);
                equal(fetched, ['kept']);
                const next = store.refresh();
                reads[2]([kept, whole]);
                await next;
                equal(fetched, ['kept', 'kept', 'whole']);
            } finally {
                store.destroy();
            }
        });
        await check('the development CLI does not show the readings of the stable one', async () => {
            const {settings, store} = app._indicator;
            const path = settings.get_string('usagestat-cli-path');
            const developer = `${GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR')}/usagestat-dev`;
            Gio.File.new_for_path(developer).replace_contents(
                new TextEncoder().encode('#!/bin/sh\nsleep 1\necho "Not signed in" >&2\nexit 1\n'), null, false,
                Gio.FileCreateFlags.NONE, null);
            GLib.spawn_command_line_sync(`chmod 755 ${GLib.shell_quote(developer)}`);
            // It has its configuration already; creating one would draw the bar again by itself.
            const config = name => `${GLib.get_user_config_dir()}/${name}/config.toml`;
            GLib.mkdir_with_parents(GLib.path_get_dirname(config('usagestat-dev')), 0o700);
            Gio.File.new_for_path(config('usagestat')).copy(Gio.File.new_for_path(config('usagestat-dev')),
                Gio.FileCopyFlags.OVERWRITE, null, null);
            await delay(1500);
            try {
                assert(store.usage.has('codex') && store.alerts._reached.has('codex'), 'Nothing to forget');
                assert([popup(), texts(app._indicator.panelView)].every(part => part.some(text => /\d%/.test(text))), 'No reading is shown');
                settings.set_string('usagestat-cli-path', developer);
                await this._until(() => store._binary === developer, 'the development CLI');
                assert(store.loading, 'The CLI answered too soon');
                const shown = [...popup(), ...texts(app._indicator.panelView)];
                assert(!shown.some(text => /\d%/.test(text)), `Readings of the stable CLI: ${shown.join(' | ')}`);
                await this._until(() => !store.loading, 'the answer of the development CLI');
                assert(store.errors.get('codex')?.includes('Not signed in'), store.errors.get('codex'));
                equal([store.usage.size, store.alerts._reached.size], [0, 0]);
            } finally {
                settings.set_string('usagestat-cli-path', path);
                await this._until(() => store._binary === path && !store.loading, 'the usual CLI');
            }
            equal([store.usage.size, store.errors.size], [3, 0]);
        });
        await check('a new store has no source until it has looked for a configuration', async () => {
            const {UsageStore} = await import(`file://${app.path}/shell/usageStore.js`);
            const {settings, display} = app._indicator;
            const chosen = settings.get_boolean('source-selected');
            settings.set_boolean('source-selected', false);
            const store = new UsageStore(settings, display, () => {});
            try {
                equal([store.source, store.cliMissing, store.tabs], [null, false, []]);
                const started = store.start();
                equal(store.source, null);
                await this._until(() => store.source === 'local', 'the local source');
                equal(store.cliMissing, false);
                await started;
                equal([store.usage.size, store.loading], [3, false]);
            } finally {
                store.destroy();
                settings.set_boolean('source-selected', chosen);
            }
        });
        await check('settings that change nothing on screen do not redraw it', async () => {
            const {settings, popup: view} = app._indicator;
            const first = view.content.get_first_child();
            settings.set_string('preferences-provider', 'codex');
            settings.set_strv('usagestat-shortcut-refresh', ['<Super>F9']);
            settings.set_boolean('scroll-to-switch-provider', !settings.get_boolean('scroll-to-switch-provider'));
            assert(view.content.get_first_child() === first, 'The popup was rebuilt');
            settings.reset('preferences-provider');
            settings.reset('usagestat-shortcut-refresh');
            settings.reset('scroll-to-switch-provider');
        });
        await check('TypeSafe billing and protection errors render without false quota meters', async () => {
            const labels = actor => [actor.text || '', ...(actor.get_children?.() || []).flatMap(labels)];
            const actors = actor => [actor, ...(actor.get_children?.() || []).flatMap(actors)];
            try {
                writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'typesafe-billing'});
                await app._indicator.refresh();
                for (const mode of ['used', 'remaining']) {
                    app._indicator.settings.set_string('display-mode', mode);
                    app._indicator.update();
                    equal(app._indicator.display.mainWindow('codex', app._indicator.store.usage.get('codex')), null);
                    equal(app._indicator.display.usedPercent('codex', app._indicator.store.usage.get('codex')), null);
                    const panel = labels(app._indicator.panelView);
                    assert(panel.includes('—'), 'Unknown quota must be explicit');
                    assert(panel.every(text => !text.includes('%')), 'Billing must not become a percentage');
                    assert(actors(app._indicator.panelView).every(actor => !actor.has_style_class_name?.('usagestat-panel-meter')));
                }
                assert(labels(app._indicator.popup.content).some(text => text.includes('Balance: USD 4.98')), 'Billing balance missing from popup');
                equal(app._indicator.display.thresholdFor(null), null);
                app._indicator.settings.set_string('panel-components', 'bar');
                app._indicator.update();
                assert(labels(app._indicator.panelView).includes('—'), 'Bar-only presentation must not disappear');
                await this._screenshot('06-typesafe-billing');
                writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'typesafe-blocked'});
                await app._indicator.refresh();
                assert(labels(app._indicator.popup.content).some(text => text.includes('Cloudflare')), 'Blocked request must show its reason');
                await this._screenshot('07-typesafe-blocked');
            } finally {
                app._indicator.settings.set_string('display-mode', 'remaining');
                app._indicator.settings.set_string('panel-components', 'logo,bar,percent,text');
                writeJson(GLib.getenv('USAGESTAT_FIXTURE_STATE'), {scenario: 'normal'});
                await app._indicator.refresh();
            }
        });
        await check('preferences window opens on the isolated desktop', async () => {
            app._indicator.menu.close();
            await app.openPreferences();
            await this._until(() => global.get_window_actors().some(actor =>
                actor.mapped && actor.visible && actor.width > 0 && actor.height > 0 &&
                actor.meta_window.get_title()?.includes('UsageStat')), 'mapped UsageStat preferences window', 30000);
            await delay(500);
            await this._screenshot('05-preferences');
            for (const actor of global.get_window_actors()) {
                if (actor.meta_window.get_title()?.includes('UsageStat'))
                    actor.meta_window.delete(global.get_current_time());
            }
        });
        await check('disable/re-enable preserves settings and restores the indicator', async () => {
            const alignment = app._indicator._alignment;
            const pointer = app._indicator.menu._boxPointer;
            assert(Object.hasOwn(pointer, '_reposition'));
            alignment.destroy();
            assert(!Object.hasOwn(pointer, '_reposition'), 'The popup keeps a replaced method');
            alignment.destroy = () => {};
            Main.extensionManager.disableExtension(UUID);
            await this._until(() => !this._app()?._indicator, 'extension disabled');
            Main.extensionManager.enableExtension(UUID);
            app = await this._ready();
            equal(app._indicator.settings.get_int('panel-bar-count'), 2);
            equal(app._indicator.settings.get_string('display-mode'), 'remaining');
            assert(Main.panel.statusArea[UUID] === app._indicator);
        });
        this._finish(results);
    }
}
