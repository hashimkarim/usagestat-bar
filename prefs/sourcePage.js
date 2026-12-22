import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {selectedSource} from '../core/localSetup.js';
import {fetchHub} from '../hub/client.js';
import {pairHub, pairingAttempt} from '../hub/pairing.js';
import {cacheHubEntries, forgetHub, loadHub, saveHub} from '../hub/store.js';
import {_} from './i18n.js';
import {Page} from './page.js';
import {textButton} from './widgets.js';

const countText = (number, one, many) => `${number} ${number === 1 ? one : many}`;

/** Where usage comes from. Must never read or create the local configuration. */
export const SourcePage = GObject.registerClass(
class UsageStatSourcePage extends Page {
    constructor(settings) {
        super({name: 'source', title: _('Source'), icon_name: 'network-server-symbolic'});
        this._settings = settings;
        /** Cancels the running action only; the page has its own cancellable. */
        this._action = new Gio.Cancellable();
        this._running = Promise.resolve();
        this.onClose(() => this._action.cancel());
        this._busy = false;
        this._paired = null;
        this.add(this._buildChoice());
        this.add(this._buildConnection());
        this._sync();
        this._showPairedHub();
    }

    _buildChoice() {
        const group = new Adw.PreferencesGroup({
            title: _('Usage source'),
            description: _('Read usage on this computer, or show what a usagestat hub has collected.'),
        });
        this._choices = new Map();
        for (const [id, title, subtitle] of [
            ['local', _('This computer'), _('Uses the usagestat CLI and the logins on this computer.')],
            ['hub', _('A hub'), _('Shows usage combined from your computers. Needs no CLI or provider logins here.')],
        ]) {
            const check = new Gtk.CheckButton({valign: Gtk.Align.CENTER, group: this._choices.get('local') ?? null});
            const row = new Adw.ActionRow({title, subtitle, activatable_widget: check});
            row.add_prefix(check);
            check.connect('toggled', () => this._choose(id, check.active));
            this._choices.set(id, check);
            group.add(row);
        }
        return group;
    }

    _buildConnection() {
        this._hub = new Adw.ActionRow({use_markup: false, subtitle_lines: 3});
        this._check = textButton(_('Check'), () => this._run(cancellable => this._read(cancellable)));
        this._forget = textButton(_('Forget'), () => this._forgetHub(), ['destructive-action']);
        this._hub.add_suffix(this._check);
        this._hub.add_suffix(this._forget);

        this._code = new Adw.EntryRow();
        this._pair = textButton(_('Pair'), () => this._run(cancellable => this._join(cancellable)),
            ['suggested-action']);
        this._code.add_suffix(this._pair);
        this._code.connect('changed', () => {
            this._say('');
            this._show();
        });
        this._code.connect('entry-activated', () => {
            if (this._pair.sensitive)
                this._pair.emit('clicked');
        });

        this._result = new Adw.ActionRow({use_markup: false, title_lines: 4, visible: false});
        this._connection = new Adw.PreferencesGroup({title: _('Hub')});
        for (const row of [this._hub, this._code, this._result])
            this._connection.add(row);
        return this._connection;
    }

    _choose(id, active) {
        if (!active || selectedSource(this._settings) === id)
            return;
        this._settings.set_string('usage-source', id);
        this._settings.set_boolean('source-selected', true);
        this._sync();
    }

    _sync() {
        const source = selectedSource(this._settings);
        this._choices.get(source)?.set_active(true);
        this._connection.visible = source === 'hub';
        this._show();
    }

    async _showPairedHub() {
        const reading = loadHub();
        this._newestReading = reading;
        const hub = await reading;
        if (this.closed || reading !== this._newestReading)
            return;
        this._paired = hub;
        this._show();
    }

    _show() {
        const hub = this._paired;
        this._hub.visible = Boolean(hub);
        if (hub) {
            this._hub.title = hub.name;
            this._hub.subtitle = (hub.last ?? '').replace(/^https?:\/\//, '');
        }
        this._connection.description = hub
            ? ''
            : _('On the hub, run “usagestat hub pair”. Paste the code it prints here within 10 minutes.');
        this._code.title = hub ? _('Replace with another hub') : _('Pairing code');
        this._pair.sensitive = !this._busy && this._code.text.trim() !== '';
        this._check.sensitive = !this._busy;
    }

    _say(text, failed = false) {
        this._result.visible = Boolean(text);
        this._result.title = text;
        this._result.set_css_classes(failed ? [...this._resultClasses, 'error'] : this._resultClasses);
    }

    get _resultClasses() {
        return this._result.get_css_classes().filter(name => name !== 'error');
    }

    /** Cancels the running action and starts the next one when it has ended, so they never write at once. */
    _replaceAction(action) {
        this._action.cancel();
        const cancellable = new Gio.Cancellable();
        this._action = cancellable;
        const previous = this._running;
        const next = (async () => {
            await previous;
            cancellable.set_error_if_cancelled();
            return action(cancellable);
        })();
        this._running = next.catch(() => {});
        return {cancellable, finished: next};
    }

    /** Runs an action and shows how it ended, unless a newer one replaced it. */
    async _run(action) {
        const {cancellable, finished} = this._replaceAction(action);
        this._busy = true;
        this._say(_('Connecting…'));
        this._show();
        let text, failed = false;
        try {
            text = await finished;
        } catch (error) {
            text = error.message;
            failed = true;
        }
        if (cancellable.is_cancelled())
            return;
        this._busy = false;
        this._say(text, failed);
        await this._showPairedHub();
    }

    async _forgetHub() {
        this._action.cancel();
        // Not cancellable: someone who then closes the window still wants it forgotten.
        const finished = this._running.then(() => forgetHub());
        this._running = finished.catch(() => {});
        this._busy = false;
        this._say('');
        try {
            await finished;
        } catch (error) {
            if (!this.closed && !this._busy)
                this._say(error.message, true);
        }
        await this._showPairedHub();
    }

    async _join(cancellable) {
        const {text} = this._code;
        // The same attempt again, in case only the hub's answer was lost.
        if (this._attempt?.text !== text)
            this._attempt = {text, ...pairingAttempt(text)};
        const hub = await pairHub(this._attempt, cancellable);
        cancellable.set_error_if_cancelled();
        await saveHub(hub);
        cancellable.set_error_if_cancelled();
        this._attempt = null;
        this._code.text = '';
        return this._read(cancellable);
    }

    async _read(cancellable) {
        const document = await fetchHub(await loadHub(), cancellable);
        await cacheHubEntries(document);
        return [
            _('Connected to %s').format(document.hub.name),
            countText(document.machines.length, _('computer'), _('computers')),
            countText(document.providers.length, _('provider'), _('providers')),
        ].join(' · ');
    }
});
