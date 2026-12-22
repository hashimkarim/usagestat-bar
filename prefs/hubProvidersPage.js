import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {providerDisplayName, providerKey} from '../core/config.js';
import {watchHubProviders} from './hubProviders.js';
import {_} from './i18n.js';
import {ProviderListPage} from './providerListPage.js';
import {usageRows} from './usageRows.js';

export const HubProvidersPage = GObject.registerClass(
class UsageStatHubProvidersPage extends ProviderListPage {
    constructor(settings) {
        super(settings);
        this._providers = [];
        this.rows = [];
        this._group = new Adw.PreferencesGroup({
            title: _('Hub providers'),
            description: _('Providers are set up on the hub. Choose what this computer shows.'),
        });
        this.add(this._group);
        this.start();

        let target = this.takeTarget();
        this.onClose(watchHubProviders(providers => {
            this._providers = providers;
            this.render(target ?? this.expandedKey);
            target = null;
        }));
    }

    get expandedKey() {
        return this.rows.find(row => row.expanded)?.name ?? null;
    }

    render(expandedKey) {
        for (const row of this.rows)
            this._group.remove(row);
        this.rows = this._providers.map(provider => this._row(provider, expandedKey));
        if (!this.rows.length) {
            this.rows.push(new Adw.ActionRow({
                title: _('No hub providers yet'),
                subtitle: _('Connect on the Source page. Providers appear after the first reading.'),
            }));
        }
        for (const row of this.rows)
            this._group.add(row);
    }

    _row(provider, expandedKey) {
        const key = providerKey(provider);
        const hiddenKeys = () => this._settings.get_strv('hub-hidden-entries');
        const shown = new Gtk.Switch({
            active: !hiddenKeys().includes(key),
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Show on this computer'),
        });
        const row = new Adw.ExpanderRow({
            name: key,
            title: providerDisplayName(provider),
            use_markup: false,
            expanded: expandedKey === key,
        });
        const describe = () => {
            row.subtitle = shown.active ? '' : _('Hidden on this computer');
        };
        shown.connect('notify::active', () => {
            const others = hiddenKeys().filter(hidden => hidden !== key);
            this._settings.set_strv('hub-hidden-entries', shown.active ? others : [...others, key]);
            describe();
        });
        describe();

        row.add_prefix(this.icons.image(provider));
        row.add_suffix(shown);
        const {panel, limits, supplements} = usageRows(this.choices, provider);
        for (const child of [panel, this.appearanceRow(provider), limits, supplements])
            row.add_row(child);
        return row;
    }
});
