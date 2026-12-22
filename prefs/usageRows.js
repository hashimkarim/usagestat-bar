// Rows that choose which meters of a provider are shown.
import Adw from 'gi://Adw?version=1';
import {_} from './i18n.js';
import {choiceRow} from './widgets.js';

function panelMeterRow(choices, provider) {
    const meters = choices.panelMeters(provider);
    const saved = choices.get(provider, 'panelUsageTier') || 'primary';
    const selected = meters.some(([id]) => id === saved) ? saved : 'auto';
    return choiceRow(_('Top bar usage window'), meters, selected,
        id => choices.set(provider, 'panelUsageTier', id === 'primary' ? null : id),
        {subtitle: _('Usage measure shown when this provider is active.')});
}

function metersRow(choices, provider, meters, params, empty) {
    const row = new Adw.ExpanderRow(params);
    if (!meters.length)
        row.add_row(new Adw.ActionRow(empty));
    for (const [id, label] of meters) {
        const meter = new Adw.SwitchRow({title: label, active: !choices.isHidden(provider, id)});
        meter.connect('notify::active', () => choices.setHidden(provider, id, !meter.active));
        row.add_row(meter);
    }
    return row;
}

/** The rows for the panel meter, the limits and the cost lines. */
export function usageRows(choices, provider) {
    return {
        panel: panelMeterRow(choices, provider),
        limits: metersRow(choices, provider, choices.limits(provider), {
            title: _('Usage trackers'),
            subtitle: _('Choose which usage meters are shown in the popup and auto meter.'),
        }, {
            title: _('No usage trackers discovered yet'),
            subtitle: _('Refresh this provider once to populate tracker controls.'),
        }),
        supplements: metersRow(choices, provider, choices.supplements(provider), {
            title: _('Credits and cost'),
            subtitle: _('Choose which credit, quota, and spend lines are shown in the popup.'),
        }, {
            title: _('No credit or cost items discovered yet'),
            subtitle: _('Refresh this provider once to populate these controls.'),
        }),
    };
}
