import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {makeProviderInstanceId, providerDisplayName, PROVIDERS} from '../core/config.js';
import {_} from './i18n.js';
import {buttonRow, choiceRow, entryRow, textButton} from './widgets.js';

const CUSTOM = 'custom';

/**
 * A form for another source, as {row, update}. `add(provider)` gets the new
 * one and returns whether it was saved; otherwise the form keeps what was typed.
 * Call `update` when the manifests have changed.
 */
export function addSourceRow(page, setup, add) {
    let id = PROVIDERS[0][0];
    let sources = [];
    const name = entryRow(_('Name'), '', _('Optional display name'));
    const command = entryRow(_('CLI command'), '', _('Command that prints usagestat-style usage JSON'));
    const source = new Adw.ComboRow({title: _('Source'), subtitle: _('Only used for built-in providers.')});

    const update = () => {
        const isCustom = id === CUSTOM;
        command.row.sensitive = isCustom;
        command.row.subtitle = isCustom
            ? _('Required. The command must print a single JSON object or an array with one usage object.')
            : _('Only used for custom CLI sources.');
        source.sensitive = !isCustom;
        if (isCustom)
            return;
        const current = sources[source.selected];
        sources = setup.sourcesOf({id});
        source.model = Gtk.StringList.new(sources);
        source.selected = Math.max(0, sources.indexOf(current));
    };

    const create = () => {
        const displayName = name.entry.text.trim();
        const customCommand = command.entry.text.trim();
        if (id === CUSTOM && !customCommand) {
            page.showError(_('Command required'), _('Custom providers need a CLI command that prints usage JSON.'));
            return;
        }
        const details = id === CUSTOM
            ? {source: CUSTOM, custom: true, customCommand, displayName: displayName || _('Custom Provider')}
            : {
                source: sources[source.selected],
                displayName: displayName || _('%s Source').format(providerDisplayName(id)),
            };
        if (!add({id, instanceId: makeProviderInstanceId(id), enabled: true, ...details}))
            return;
        name.entry.text = '';
        command.entry.text = '';
        row.expanded = false;
    };

    const row = new Adw.ExpanderRow({
        title: _('Add Provider Source'),
        subtitle: _('Pick a known provider or create a custom CLI source.'),
    });
    const provider = choiceRow(_('Provider'), [...PROVIDERS, [CUSTOM, _('Custom CLI command')]], id, chosen => {
        id = chosen;
        update();
    });
    const createRow = buttonRow(_('Create source'),
        _('New sources are enabled immediately and can be reordered above.'),
        textButton(_('OK'), create, ['suggested-action']));
    for (const child of [provider, name.row, command.row, source, createRow])
        row.add_row(child);
    update();
    return {row, update};
}
