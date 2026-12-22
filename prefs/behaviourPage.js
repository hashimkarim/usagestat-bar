import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import {selectedSource} from '../core/localSetup.js';
import {binarySection, iconLibrarySection, pluginSection} from './cliRows.js';
import {_} from './i18n.js';
import {Page} from './page.js';
import {shortcutsGroup} from './shortcuts.js';
import {settingChoiceRow, settingSpinRow, settingSwitchRow} from './widgets.js';

export const BehaviourPage = GObject.registerClass(
class UsageStatBehaviourPage extends Page {
    /** `host` says what surrounds the window, see fillPreferencesWindow(). */
    constructor(settings, host, pluginsRescanned) {
        super({title: _('Behaviour'), icon_name: 'preferences-system-symbolic'});
        const isLocal = selectedSource(settings) === 'local';
        this._settings = settings;
        this.add(this._dataGroup(isLocal));
        this.add(this._interactionGroup(host));
        this.add(this._popupGroup());
        if (!host.desktopPlacement)
            this.add(shortcutsGroup(this, settings));

        const software = new Adw.PreferencesGroup({title: isLocal ? _('CLI') : _('Artwork')});
        if (isLocal) {
            software.add(binarySection(this, settings));
            software.add(pluginSection(this, settings, pluginsRescanned));
        }
        software.add(iconLibrarySection(this));
        this.add(software);
    }

    _dataGroup(isLocal) {
        const group = new Adw.PreferencesGroup({title: _('Data')});
        group.add(settingSpinRow(this._settings, 'refresh-interval', _('Refresh interval'), [1, 1440], {
            subtitle: isLocal
                ? _('Minutes between usagestat CLI refreshes')
                : _('Minutes between requests to the hub'),
        }));
        group.add(settingChoiceRow(this._settings, 'display-mode', _('Meter meaning'), [
            ['remaining', _('Remaining')],
            ['used', _('Used')],
        ]));
        group.add(settingChoiceRow(this._settings, 'reset-time-format', _('Reset display'), [
            ['smart', _('Smart')],
            ['relative', _('Relative')],
            ['time', _('Time only')],
            ['weekday-time', _('Day and time')],
            ['date-time', _('Date and time')],
        ], {subtitle: _('Smart includes weekday for weekly resets.')}));
        return group;
    }

    _interactionGroup({trayOnly, desktopPlacement}) {
        const group = new Adw.PreferencesGroup({title: _('Interaction')});
        if (!trayOnly) {
            group.add(settingSwitchRow(this._settings, 'scroll-to-switch-provider', _('Scroll to switch provider'),
                _('Scroll on the panel indicator to cycle through active providers.')));
        }
        group.add(settingSwitchRow(this._settings, 'scroll-popup-to-switch-provider',
            _('Scroll popup to switch provider'), desktopPlacement
                ? _('Scroll over the header or provider tabs to switch providers. The details body scrolls through usage.')
                : _('Scroll inside the popup to cycle through every provider, including pinned providers.')));
        return group;
    }

    _popupGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Popup'),
            description: _('What appears in the usage popup for each provider.'),
        });
        for (const [key, title, subtitle] of [
            ['show-pace', _('Show pace indicator'), _('Whether usage is ahead or behind the expected burn rate.')],
            ['show-dashboard-link', _('Show usage dashboard link'),
                _('Button in the provider header that opens the provider\'s usage dashboard.')],
            ['show-status-link', _('Show status page link'),
                _('Button in the provider header that opens the provider\'s status page.')],
        ])
            group.add(settingSwitchRow(this._settings, key, title, subtitle));
        return group;
    }
});
