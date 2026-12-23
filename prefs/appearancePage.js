import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import {enabledProviders} from '../core/config.js';
import {loadConfig, selectedSource} from '../core/localSetup.js';
import {settingsBinary} from './command.js';
import {watchHubProviders} from './hubProviders.js';
import {_} from './i18n.js';
import {Page} from './page.js';
import {PanelComponents} from './panelComponents.js';
import {PinnedProviders} from './pinnedProviders.js';
import {Thresholds} from './thresholds.js';
import {buttonRow, colorControls, settingChoiceRow, settingSpinRow, textButton} from './widgets.js';

export const AppearancePage = GObject.registerClass(
class UsageStatAppearancePage extends Page {
    /** `host` says what surrounds the window, see fillPreferencesWindow(). */
    constructor(settings, host) {
        super({title: _('Appearance'), icon_name: 'preferences-desktop-display-symbolic'});
        this._settings = settings;
        this.add(host.desktopPlacement ? this._desktopGroup(host) : this._panelGroup());
        this.add(this._iconGroup(host));
        if (!host.trayOnly) {
            for (const group of new PanelComponents(settings).groups)
                this.add(group);
        }
        this.add(new Thresholds(settings).group);
        this.add(this._colorGroup());
    }

    _panelGroup() {
        const group = new Adw.PreferencesGroup({title: _('Panel'), description: _('Placement and display controls.')});
        group.add(settingChoiceRow(this._settings, 'panel-position', _('Panel position'), [
            ['left', _('Left')],
            ['center', _('Center')],
            ['right', _('Right')],
        ]));
        group.add(this._alignmentRow());
        group.add(settingSpinRow(this._settings, 'panel-index', _('Position index'), [0, 20],
            {subtitle: _('Lower values sit closer to the panel edge for that box')}));
        this._addProviderRows(group);
        return group;
    }

    // Outside GNOME the desktop or bar decides where the widget goes.
    _desktopGroup({desktopActions, trayOnly}) {
        const group = new Adw.PreferencesGroup({title: _('Panel'), description: _('Placement and display controls.')});
        group.add(this._alignmentRow());
        if (desktopActions.length) {
            for (const row of desktopActions.flatMap(action => action.rows ?? this._actionRow(action)))
                group.add(row);
        } else {
            group.description = _('Placement is controlled by your desktop or bar. Configure UsageStat’s display below.');
        }
        if (trayOnly) {
            group.add(buttonRow(_('Tray icons'),
                _('Manage provider count, scrolling, logo fill and usage bars on the Tray page.'),
                textButton(_('Tray settings'), () => this.get_root().set_visible_page_name('tray'))));
        } else {
            this._addProviderRows(group);
        }
        return group;
    }

    _actionRow({title, subtitle, label, run}) {
        if (!run)
            return new Adw.ActionRow({title, subtitle});
        const button = textButton(label, async () => {
            button.sensitive = false;
            try {
                await run();
            } catch (error) {
                this.showError(_('Could not open desktop settings'), error);
            }
            button.sensitive = true;
        });
        return buttonRow(title, subtitle, button);
    }

    _alignmentRow() {
        const values = ['left', 'center', 'right'];
        const row = settingChoiceRow(this._settings, 'popup-alignment', _('Popup alignment'), [
            ['left', _('Left')],
            ['center', _('Center')],
            ['right', _('Right')],
        ], {subtitle: _('Keep the popup aligned to the indicator. On side panels, Left / Right means Top / Bottom.')});
        this.listen(this._settings, 'changed::popup-alignment', () => {
            row.selected = Math.max(0, values.indexOf(this._settings.get_string('popup-alignment')));
        });
        return row;
    }

    _addProviderRows(group) {
        group.add(settingSpinRow(this._settings, 'panel-bar-count', _('Providers shown'), [1, 3],
            {subtitle: _('Number of providers shown simultaneously in the panel.')}));
        group.add(this._pinnedRow());

        const layout = new Adw.ExpanderRow({
            title: _('Multi-provider display'),
            subtitle: _('Adjust layout when showing multiple providers.'),
        });
        layout.add_row(settingSpinRow(this._settings, 'panel-usage-bar-count', _('Usage bars per provider'), [1, 3],
            {subtitle: _('Number of usage bars shown per provider in the panel.')}));
        layout.add_row(settingChoiceRow(this._settings, 'panel-usage-bar-layout', _('Usage bar layout'), [
            ['vertical', _('Vertical stack')],
            ['horizontal', _('Horizontal stack')],
        ], {subtitle: _('Vertical stacks shrink to fit the panel height.')}));
        layout.add_row(settingSpinRow(this._settings, 'panel-provider-spacing', _('Provider spacing'), [0, 16],
            {subtitle: _('Spacing between providers in the panel.')}));
        group.add(layout);
    }

    _pinnedRow() {
        this.pinned = new PinnedProviders(this._settings);
        this.listen(this._settings, 'changed::panel-bar-count', () => this.pinned.update());
        if (selectedSource(this._settings) === 'hub') {
            let entries = [];
            const show = () => {
                const hidden = this._settings.get_strv('hub-hidden-entries');
                this.pinned.show(entries.filter(({instanceId}) => !hidden.includes(instanceId)));
            };
            this.listen(this._settings, 'changed::hub-hidden-entries', show);
            this.onClose(watchHubProviders(providers => {
                entries = providers;
                show();
            }));
        } else {
            const show = () => {
                const providers = enabledProviders(loadConfig(settingsBinary(this._settings)));
                this.pinned.show(providers.filter(({tabParent}) => !tabParent));
            };
            // The Providers page may have changed the list.
            this.connect('map', show);
            show();
        }
        return this.pinned.row;
    }

    _iconGroup({trayOnly}) {
        const group = new Adw.PreferencesGroup({
            title: _('Provider Icons'),
            description: _('Choose the default logo style. Individual providers can override this.'),
        });
        group.add(settingChoiceRow(this._settings, 'provider-icon-style', _('Icon style'), [
            ['color', _('Color')],
            ['monochromatic', _('Monochromatic')],
        ]));
        if (!trayOnly) {
            group.add(settingChoiceRow(this._settings, 'provider-logo-fill-mode', _('Logo fill'), [
                ['full', _('Default')],
                ['vertical', _('Vertical fill')],
                ['horizontal', _('Horizontal fill')],
                ['pie', _('Pie chart')],
            ], {subtitle: _('How panel logos mirror the selected usage percentage.')}));
        }
        return group;
    }

    _colorGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Appearance Colors'),
            description: _('Threshold colors live in each threshold row. These colors cover normal state and panel text.'),
        });
        group.add(this._colorRow('accent-color', _('Normal')));
        group.add(this._colorRow('neutral-color', _('Text and outline')));
        return group;
    }

    _colorRow(key, title) {
        const color = this._settings.get_string(key);
        const row = new Adw.ActionRow({title, subtitle: color});
        const {entry, button} = colorControls(color, chosen => {
            row.subtitle = chosen;
            this._settings.set_string(key, chosen);
        });
        row.add_suffix(entry);
        row.add_suffix(button);
        row.activatable_widget = button;
        return row;
    }
});
