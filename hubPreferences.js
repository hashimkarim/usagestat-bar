import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {cacheHubEntries, fetchHub, hubAddress, loadHubToken, saveHubToken, selectedSource} from './hub.js';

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
            ['hub', _('A hub'), _('Reads one address. Needs no CLI or provider logins here.')],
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
        this._connection = new Adw.PreferencesGroup({title: _('Hub connection'),
            description: _('A successful test saves the address and token.')});
        this._address = new Adw.EntryRow({title: _('Address, for example https://usage.example.com'),
            text: this._settings.get_string('hub-url')});
        this._token = new Adw.PasswordEntryRow({title: _('Read token')});
        this._result = new Adw.ActionRow({title: _('Test connection'), use_markup: false, subtitle_lines: 3});
        this._test = new Gtk.Button({label: _('Test'), valign: Gtk.Align.CENTER});
        this._test.connect('clicked', () => this._connect());
        for (const row of [this._address, this._token]) {
            row.connect('changed', () => this._savedHint());
            row.connect('entry-activated', () => this._connect());
        }
        this._result.add_suffix(this._test);
        this._result.activatable_widget = this._test;
        for (const row of [this._address, this._token, this._result]) this._connection.add(row);
        return this._connection;
    }

    _sync() {
        const source = selectedSource(this._settings);
        if (this._choices.has(source)) this._choices.get(source).active = true;
        this._connection.visible = source === 'hub';
        this._savedHint();
    }

    // Never send a token saved for one address to another.
    _savedToken() {
        try { return loadHubToken(hubAddress(this._address.text)); } catch { return ''; }
    }

    _savedHint() {
        const _ = this._text;
        const saved = this._savedToken();
        this._token.title = saved ? _('Read token (saved; enter one to replace it)') : _('Read token');
        this._result.remove_css_class('error');
        this._result.subtitle = this._token.text ? '' : saved
            ? _('A token is saved for this address.') : _('Enter the address and its read token.');
    }

    async _connect() {
        const _ = this._text;
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._test.sensitive = false;
        this._result.remove_css_class('error');
        this._result.subtitle = _('Connecting…');
        let text, failed = false;
        try {
            const address = hubAddress(this._address.text);
            const token = this._token.text.trim() || this._savedToken();
            const document = await fetchHub(address, token, cancellable);
            if (cancellable.is_cancelled()) return;
            saveHubToken(address, token);
            cacheHubEntries(address, document);
            this._settings.set_string('hub-url', address);
            this._token.text = '';
            const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;
            text = [_('Connected to %s').replace('%s', document.hub.name), document.hub.version,
                count(document.machines.length, _('machine'), _('machines')),
                count(document.providers.length, _('provider'), _('providers'))].join(' · ');
        } catch (error) { text = error.message; failed = true; }
        if (cancellable !== this._cancellable || this._closed) return;
        this._result.subtitle = text;
        if (failed) this._result.add_css_class('error');
        this._test.sensitive = true;
    }

    // closePage() in preferences.js runs this through _stopHubEntries.
    _stopHubEntries() { this._cancellable?.cancel(); }
});
