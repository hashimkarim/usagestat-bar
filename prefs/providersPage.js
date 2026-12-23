import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {isInUse, makeProviderInstanceId, providerBaseId, providerDisplayName, providerKey} from '../core/config.js';
import {addSourceRow} from './addSourceRow.js';
import {_} from './i18n.js';
import {ProviderListPage} from './providerListPage.js';
import {isCustom, ProviderSetup} from './providerSetup.js';
import {SourceChecks, SourceStatus} from './sourceChecks.js';
import {SourceRows} from './sourceRows.js';
import {usageRows} from './usageRows.js';
import {WebSession} from './webSession.js';
import {boxedList, buttonRow, dragHandle, entryRow, makeDraggable, textButton} from './widgets.js';

const byName = (a, b) => providerDisplayName(a).localeCompare(providerDisplayName(b));

function statusText(provider, providers) {
    if (!isInUse(provider, providers))
        return _('Disabled');
    return isCustom(provider)
        ? _('Enabled, custom CLI source')
        : _('Enabled, %s source').format(provider.source || 'auto');
}

function childrenOf(list) {
    const children = [];
    for (let child = list.get_first_child(); child; child = child.get_next_sibling())
        children.push(child);
    return children;
}

/** The providers set up on this computer. */
export const ProvidersPage = GObject.registerClass(
class UsageStatProvidersPage extends ProviderListPage {
    constructor(settings) {
        super(settings, provider => this.setup.manifestOf(provider));
        this._redrawId = 0;
        this.onClose(() => {
            if (this._redrawId)
                GLib.source_remove(this._redrawId);
            this._redrawId = 0;
        });
        this.setup = new ProviderSetup(settings, this.cancellable, {
            manifestsChanged: () => this._form.update(),
            foldersChanged: () => this._checks.forgetAll(),
            updated: () => this._redrawSoon(),
            saved: problem => {
                this.description = problem
                    ? _('Changes are not saved, because the configuration cannot be read or written. %s').format(problem)
                    : '';
            },
        });
        this._checks = new SourceChecks(settings, this.cancellable);
        this.onClose(() => this._checks.stopAllWaiting());
        /** Failed requests whose solution was already shown. */
        this.explainedRequests = new Set();

        this.enabledList = boxedList();
        const enabled = new Adw.PreferencesGroup({
            title: _('Enabled Providers'),
            description: _('Drag enabled providers to reorder the switcher.'),
        });
        enabled.add(new Adw.PreferencesRow({child: this.enabledList}));
        this.add(enabled);

        const add = new Adw.PreferencesGroup({
            title: _('Add Provider Source'),
            description: _('Add another built-in provider source, or define a custom command-backed source.'),
        });
        this._form = addSourceRow(this, this.setup, provider => this._add(provider));
        add.add(this._form.row);
        this.add(add);
        this._addDisabledGroup();
        this._addHiddenGroup();

        this.start(this.takeTarget());
        for (const key of ['usagestat-cli-path', 'usagestat-plugin-dir'])
            this.listen(settings, `changed::${key}`, () => this.reload());
        this.reload();
    }

    /** Asks the CLI again which providers it has. Those in the same folder can work since a rescan. */
    async reload({isRescan = false} = {}) {
        const isAnother = this.setup.changeCli();
        if (isAnother || isRescan)
            this._checks.forgetAll();
        if (isAnother)
            this.render(this.expandedKey);
        if (await this.setup.load())
            this.render(this.expandedKey);
    }

    /** Once the row that is being edited has finished with it. */
    _redrawSoon() {
        this._redrawId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._redrawId = 0;
            this.render(this.expandedKey);
            return GLib.SOURCE_REMOVE;
        });
    }

    get expandedKey() {
        const lists = [this.enabledList];
        for (const {expander, list} of this.disabledCategories.values()) {
            if (expander.expanded)
                lists.push(list);
        }
        return lists.flatMap(childrenOf).find(row => row.child.expanded)?.name ?? null;
    }

    render(expandedKey = null) {
        this._checks.stopAllWaiting();
        const shown = this.setup.providers.filter(({tabParent}) => !tabParent);
        const hidden = shown.filter(provider => provider.hidden).sort(byName);
        const disabled = shown.filter(provider => !provider.hidden && provider.enabled === false).sort(byName);
        const enabled = shown.filter(provider => !provider.hidden && provider.enabled !== false);

        this.enabledList.remove_all();
        for (const provider of enabled)
            this.enabledList.append(this._row(provider, expandedKey));

        for (const [category, {expander, list}] of this.disabledCategories) {
            const providers = disabled.filter(provider => this.setup.categoryOf(provider) === category);
            list.remove_all();
            for (const provider of providers)
                list.append(this._row(provider, expandedKey));
            expander.visible = providers.length > 0;
            if (providers.some(provider => providerKey(provider) === expandedKey))
                expander.expanded = true;
        }
        this._disabledGroup.visible = disabled.length > 0;

        for (const row of this._hiddenRows)
            this._hiddenExpander.remove(row);
        this._hiddenRows = hidden.map(provider => this._hiddenRow(provider));
        for (const row of this._hiddenRows)
            this._hiddenExpander.add_row(row);
        this._hiddenExpander.title = `${_('Hidden')} (${hidden.length})`;
        this._hiddenGroup.visible = hidden.length > 0;
    }

    _addDisabledGroup() {
        this._disabledGroup = new Adw.PreferencesGroup({
            title: _('Disabled Providers'),
            description: _('Enable a provider to start tracking it.'),
        });
        this.disabledCategories = new Map();
        for (const [category, title, subtitle] of [
            ['bundled', _('Bundled'), _('Providers shipped with usagestat.')],
            ['extensions', _('Third-party extensions'), _('Additional providers not shipped with this CLI.')],
            ['custom', _('Custom'), _('Your custom command-backed sources.')],
        ]) {
            const expander = new Adw.ExpanderRow({title, subtitle});
            const list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE});
            expander.add_row(new Adw.PreferencesRow({child: list}));
            this._disabledGroup.add(expander);
            this.disabledCategories.set(category, {expander, list});
        }
        this.add(this._disabledGroup);
    }

    _addHiddenGroup() {
        this._hiddenRows = [];
        this._hiddenExpander = new Adw.ExpanderRow();
        this._hiddenGroup = new Adw.PreferencesGroup();
        this._hiddenGroup.add(this._hiddenExpander);
        this.add(this._hiddenGroup);
    }

    _add(provider) {
        const isAdded = this.setup.add(provider);
        if (isAdded)
            this.redrawProvider(provider);
        return isAdded;
    }

    /** A list row, named after its provider, with the parts that tabs and their sources share. */
    _sourceRow(provider, params) {
        const row = new Adw.ExpanderRow({title: providerDisplayName(provider), ...params});
        const session = new WebSession(this, this._settings, this.setup, provider);
        const status = new SourceStatus(this, this._checks, provider, session);
        row.add_suffix(status.box);

        const name = entryRow(_('Name'), provider.displayName, providerDisplayName(providerBaseId(provider)));
        name.entry.connect('changed', () => {
            this.setup.assign(provider, 'displayName', name.entry.text.trim());
            row.title = providerDisplayName(provider);
        });
        row.add_row(name.row);
        const rows = new SourceRows(this.setup, provider, status, session);
        for (const child of rows.build(() => {
            row.subtitle = statusText(provider, this.setup.providers);
        }))
            row.add_row(child);

        const listRow = new Gtk.ListBoxRow({name: providerKey(provider), child: row});
        return {row, listRow};
    }

    _makeDraggable({row, listRow}) {
        row.add_prefix(dragHandle());
        makeDraggable(listRow, listRow.name, (source, target) => {
            const moved = this.setup.move(source, target);
            if (moved)
                this.redrawProvider(moved);
        });
    }

    _ownAppearanceRow(provider) {
        return this.appearanceRow(provider, path => this.setup.assign(provider, 'iconPath', path));
    }

    _row(provider, expandedKey) {
        const key = providerKey(provider);
        const isEnabled = provider.enabled !== false;
        const parts = this._sourceRow(provider, {
            subtitle: statusText(provider, this.setup.providers),
            expanded: expandedKey ? expandedKey === key : isEnabled && providerBaseId(provider) === 'codex',
        });
        const {row, listRow} = parts;
        if (isEnabled)
            this._makeDraggable(parts);
        row.add_prefix(this.icons.image(provider));

        const enabled = new Gtk.Switch({active: isEnabled, valign: Gtk.Align.CENTER});
        enabled.connect('notify::active', () => {
            this.setup.setEnabled(provider, enabled.active);
            this.redrawProvider(provider);
        });
        row.add_suffix(enabled);

        const {panel, limits, supplements} = usageRows(this.choices, provider);
        for (const child of [panel, this._ownAppearanceRow(provider), limits, supplements])
            row.add_row(child);
        this._addTabRows(row, provider);
        row.add_row(buttonRow(_('Hide provider'), _('Move to the Hidden section at the bottom of this page.'),
            textButton(_('Hide'), () => this._setHidden(provider, true))));
        if (provider.instanceId) {
            row.add_row(this._deleteRow(provider, _('Delete source'),
                _('Remove this extra source from the provider list.')));
        }
        return listRow;
    }

    _addTabRows(row, provider) {
        const children = this.setup.childrenOf(provider);
        if (children.length) {
            const list = boxedList();
            for (const child of children)
                list.append(this._childRow(child));
            row.add_row(new Adw.PreferencesRow({child: list}));
        }
        row.add_row(buttonRow(_('Add source to this tab'),
            _('Add account, API token, or custom command tracking under this provider tab.'),
            textButton(_('Add'), () => {
                const id = providerBaseId(provider);
                this._add({
                    id,
                    instanceId: makeProviderInstanceId(id),
                    enabled: true,
                    tabParent: providerKey(provider),
                    source: provider.source || 'auto',
                    displayName: _('%s Source').format(providerDisplayName(provider)),
                });
            })));
    }

    _childRow(provider) {
        const parts = this._sourceRow(provider, {subtitle: statusText(provider, this.setup.providers)});
        this._makeDraggable(parts);
        parts.row.add_row(this._ownAppearanceRow(provider));
        parts.row.add_row(this._deleteRow(provider, _('Delete from tab'),
            _('Remove this section from the provider popup tab.')));
        return parts.listRow;
    }

    _deleteRow(provider, title, subtitle) {
        return buttonRow(title, subtitle, textButton(_('Delete'), () => {
            this.setup.remove(providerKey(provider));
            this.render(provider.tabParent);
        }, ['destructive-action']));
    }

    _hiddenRow(provider) {
        const row = new Adw.ActionRow({title: providerDisplayName(provider), subtitle: providerBaseId(provider)});
        row.add_prefix(this.icons.image(provider));
        row.add_suffix(textButton(_('Unhide'), () => this._setHidden(provider, false), ['suggested-action']));
        return row;
    }

    _setHidden(provider, hidden) {
        this.setup.setHidden(provider, hidden);
        this.render();
    }
});
