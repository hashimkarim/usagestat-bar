import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {cacheHubEntries, fetchHub, forgetHub, loadHub, pairHub, pairingAttempt, saveHub, selectedSource} from './hub.js';

// Where usage comes from. Must never read or create the local configuration.
export const SourcePage = GObject.registerClass(
class UsageStatSourcePage extends Adw.PreferencesPage {
    _init(settings, gettext = text => text) {
        super._init({name: 'source', title: gettext('Source'), icon_name: 'network-server-symbolic'});
        this._settings = settings;
        this._text = gettext;
        this._externalSignals = [];
        this.add(this._buildChoice());
        this.add(this._buildConnection());
        this._sync();
    }

    _buildChoice() {
        const _ = this._text;
        const group = new Adw.PreferencesGroup({title: _('Usage source'),
            description: _('Read usage on this computer, or show what a usagestat hub has collected.')});
        this._choices = new Map();
        for (const [id, title, subtitle] of [
            ['local', _('This computer'), _('Uses the usagestat CLI and the logins on this computer.')],
            ['hub', _('A hub'), _('Shows usage combined from your computers. Needs no CLI or provider logins here.')],
        ]) {
            const check = new Gtk.CheckButton({valign: Gtk.Align.CENTER, group: this._choices.get('local') || null});
            const row = new Adw.ActionRow({title, subtitle, activatable_widget: check});
            row.add_prefix(check);
            check.connect('toggled', () => {
                if (!check.active || selectedSource(this._settings) === id) return;
                this._settings.set_string('usage-source', id);
                this._settings.set_boolean('source-selected', true);
                this._sync();
            });
            this._choices.set(id, check);
            group.add(row);
        }
        return group;
    }

    _buildConnection() {
        const _ = this._text;
        this._connection = new Adw.PreferencesGroup({title: _('Hub')});
        this._hub = new Adw.ActionRow({use_markup: false, subtitle_lines: 3});
        this._check = new Gtk.Button({label: _('Check'), valign: Gtk.Align.CENTER});
        this._check.connect('clicked', () => this._run(cancellable => this._read(cancellable)));
        this._forget = new Gtk.Button({label: _('Forget'), valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        this._forget.connect('clicked', () => { this._cancellable?.cancel(); forgetHub(); this._say(''); this._show(); });
        this._hub.add_suffix(this._check);
        this._hub.add_suffix(this._forget);
        this._code = new Adw.EntryRow();
        this._pair = new Gtk.Button({label: _('Pair'), valign: Gtk.Align.CENTER, css_classes: ['suggested-action']});
        this._pair.connect('clicked', () => this._run(cancellable => this._join(cancellable)));
        this._code.add_suffix(this._pair);
        this._code.connect('changed', () => { this._say(''); this._show(); });
        this._code.connect('entry-activated', () => this._pair.sensitive && this._pair.emit('clicked'));
        this._result = new Adw.ActionRow({use_markup: false, title_lines: 4, visible: false});
        for (const row of [this._hub, this._code, this._result]) this._connection.add(row);
        return this._connection;
    }

    _sync() {
        const source = selectedSource(this._settings);
        if (this._choices.has(source)) this._choices.get(source).active = true;
        this._connection.visible = source === 'hub';
        this._show();
    }

    _show() {
        const _ = this._text;
        const hub = loadHub();
        this._hub.visible = Boolean(hub);
        if (hub) {
            this._hub.title = hub.name;
            this._hub.subtitle = hub.last.replace(/^https?:\/\//, '');
        }
        this._connection.description = hub ? ''
            : _('On the hub, run “usagestat hub pair”. Paste the code it prints here within 10 minutes.');
        this._code.title = hub ? _('Replace with another hub') : _('Pairing code');
        this._pair.sensitive = !this._busy && this._code.text.trim() !== '';
        this._check.sensitive = !this._busy;
    }

    _say(text, failed = false) {
        this._result.visible = Boolean(text);
        this._result.title = text;
        if (failed) this._result.add_css_class('error'); else this._result.remove_css_class('error');
    }

    async _run(action) {
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._busy = true;
        this._say(this._text('Connecting…'));
        this._show();
        let text, failed = false;
        try { text = await action(cancellable); } catch (error) { text = error.message; failed = true; }
        if (cancellable !== this._cancellable || this._closed) return;
        this._busy = false;
        // Forgetting the hub cancels a check; there is nothing left to report.
        this._say(cancellable.is_cancelled() ? '' : text, failed);
        this._show();
    }

    async _join(cancellable) {
        // The same attempt again, in case only the hub's answer was lost.
        if (this._attempt?.text !== this._code.text) this._attempt = {text: this._code.text, ...pairingAttempt(this._code.text)};
        const hub = await pairHub(this._attempt, cancellable);
        saveHub(hub);
        this._attempt = null;
        this._code.text = '';
        return this._read(cancellable);
    }

    async _read(cancellable) {
        const _ = this._text;
        const document = await fetchHub(loadHub(), cancellable);
        cacheHubEntries(document);
        const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;
        return [_('Connected to %s').replace('%s', document.hub.name),
            count(document.machines.length, _('computer'), _('computers')),
            count(document.providers.length, _('provider'), _('providers'))].join(' · ');
    }

    // closePage() in preferences.js runs this through _stopHubEntries.
    _stopHubEntries() { this._cancellable?.cancel(); }
});
