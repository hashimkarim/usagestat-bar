// Checks whether a source works by reading its usage once.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {accountRequest, checkSaved} from '../core/cli.js';
import {configPath, isInUse, providerBaseId, providerKey} from '../core/config.js';
import {runChecked, settingsBinary, settingsPluginDir, usagestatArgv} from './command.js';
import {_} from './i18n.js';
import {isCustom} from './providerSetup.js';
import {iconButton} from './widgets.js';

const TYPING_PAUSE_SECONDS = 10;
const COLORS = {ok: '#33d17a', waiting: '#f6d32d', failed: '#ff5f57'};

/** Everything that decides how a check ends. */
const fingerprint = provider => JSON.stringify([
    providerKey(provider),
    provider.source,
    provider.customCommand,
    provider.apiKey,
    provider.cookieHeader,
    provider.region,
    provider.workspaceId,
    provider.settings,
]);

function errorOf(snapshot) {
    const badge = snapshot.metrics?.find(({type, label}) => type === 'badge' && /error/i.test(label));
    return snapshot.error?.message || snapshot.error || badge?.text || _('Source returned an error.');
}

function judge(stdout) {
    if (!stdout.trim())
        throw new Error(_('No output from source validation.'));
    let output;
    try {
        output = JSON.parse(stdout);
    } catch (error) {
        throw new Error(_('Validation returned invalid JSON: %s').format(error.message));
    }
    const snapshot = Array.isArray(output) ? output[0] : output;
    if (!snapshot || typeof snapshot !== 'object')
        throw new Error(_('Source validation returned an unexpected response.'));
    if (snapshot.source === 'error' || snapshot.error)
        throw new Error(errorOf(snapshot));
    return snapshot.metrics?.length
        ? {state: 'ok', message: _('Source validated successfully.')}
        : {state: 'waiting', message: _('Source responded, but no usage metrics were returned.')};
}

/** Runs the checks of one page. Rows that are drawn again reuse the last result. */
export class SourceChecks {
    constructor(settings, cancellable) {
        this._settings = settings;
        this._cancellable = cancellable;
        this._checks = new Map();
        this._timers = new Map();
    }

    /** Checks a source, unless nothing changed since the last time. */
    result(provider) {
        const key = fingerprint(provider);
        if (!this._checks.has(key)) {
            const check = {isRunning: true};
            check.result = this._run(provider)
                .catch(error => ({state: 'failed', message: error.message}))
                .finally(() => {
                    check.isRunning = false;
                });
            this._checks.set(key, check);
        }
        return this._checks.get(key).result;
    }

    /** Lets the next check of a source run again. */
    forget(provider) {
        const key = fingerprint(provider);
        if (!this._checks.get(key)?.isRunning)
            this._checks.delete(key);
    }

    /** Another CLI may answer differently. */
    forgetAll() {
        this._checks.clear();
    }

    /** Calls back once nobody typed for a while. */
    afterTyping(provider, callback) {
        this.stopWaiting(provider);
        const key = providerKey(provider);
        this._timers.set(key, GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TYPING_PAUSE_SECONDS, () => {
            this._timers.delete(key);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    stopWaiting(provider) {
        const key = providerKey(provider);
        if (this._timers.has(key))
            GLib.source_remove(this._timers.get(key));
        this._timers.delete(key);
    }

    /** Drops the checks waiting for typing to stop, for when the rows close or are drawn again. */
    stopAllWaiting() {
        for (const id of this._timers.values())
            GLib.source_remove(id);
        this._timers.clear();
    }

    async _run(provider) {
        const {stdout} = isCustom(provider) ? await this._runCommand(provider) : await this._askCli(provider);
        return judge(stdout);
    }

    /** Reads what a check needs from the configuration in use. Fails when the settings name another one meanwhile. */
    async _prepare(read, provider) {
        const binary = settingsBinary(this._settings);
        const pluginDir = settingsPluginDir(this._settings);
        const result = await read(provider, configPath(binary), this._cancellable);
        if (binary !== settingsBinary(this._settings) || pluginDir !== settingsPluginDir(this._settings))
            throw new Error(_('Another CLI or plugin folder was chosen meanwhile.'));
        return result;
    }

    async _runCommand(provider) {
        await this._prepare(checkSaved, provider);
        return runChecked(['bash', '-lc', provider.customCommand || ''], this._cancellable);
    }

    async _askCli(provider) {
        const source = provider.source || 'auto';
        const {configFile, input} = await this._prepare(accountRequest, provider);
        const argv = usagestatArgv(this._settings, [
            'usage', '--provider', providerBaseId(provider),
            ...source === 'auto' ? [] : ['--source', source],
        ], {json: true, configFile});
        return runChecked(argv, this._cancellable, input);
    }
}

/** The colored dot of a source with its buttons. `session` explains how to sign in. */
export class SourceStatus {
    constructor(page, checks, provider, session) {
        this._page = page;
        this._checks = checks;
        this._provider = provider;
        this._session = session;
        this._dot = new Gtk.Label({use_markup: true, valign: Gtk.Align.CENTER});
        this._help = iconButton('dialog-question-symbolic', _('Show setup instructions'),
            () => session.showCurlHelp(), ['flat']);
        this.box = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
        this.box.append(this._dot);
        this.box.append(this._help);
        this.box.append(iconButton('view-refresh-symbolic', _('Check source now'), () => this.recheck(), ['flat']));
        this._check();
    }

    get _isInUse() {
        return isInUse(this._provider, this._page.setup.providers);
    }

    recheck() {
        this._checks.stopWaiting(this._provider);
        this._checks.forget(this._provider);
        this._check();
    }

    /** Checks again when typing stops. */
    edited() {
        if (!this._isInUse)
            return;
        this._show('waiting', _('Waiting for edits...'));
        this._checks.afterTyping(this._provider, () => this.recheck());
    }

    async _check() {
        if (!this._isInUse) {
            this._show('waiting', _('Disabled'));
            return;
        }
        this._show('waiting', _('Checking source...'));
        const checked = fingerprint(this._provider);
        const {state, message} = await this._checks.result(this._provider);
        // Once the source is edited or its row is drawn again, another check takes over.
        const isShown = !this._page.closed && this.box.get_root() !== null;
        if (!isShown || !this._isInUse || checked !== fingerprint(this._provider))
            return;
        this._show(state, message);
        if (state === 'failed')
            this._session.offerCurlHelp(message);
    }

    _show(state, message) {
        this._dot.label = `<span foreground="${COLORS[state]}" size="large">●</span>`;
        this._dot.tooltip_text = message;
        this._help.visible = state === 'failed' && this._session.canHelpWith(message);
    }
}
