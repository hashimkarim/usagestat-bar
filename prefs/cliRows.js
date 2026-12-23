// Sections about the CLI, its plugins and the icon library: where they are and whether they work.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import {configPath} from '../core/config.js';
import {findAiUsage} from '../core/localSetup.js';
import {updateProviderIcons, watchProviderIcons} from '../core/providerIconUpdates.js';
import {providerIconChoices} from '../core/providerMetadata.js';
import {firstLine, runChecked, settingsBinary, settingsPluginDir} from './command.js';
import {_} from './i18n.js';
import {iconButton} from './widgets.js';

const STATUS_ICONS = {
    success: 'object-select-symbolic',
    warning: 'dialog-warning-symbolic',
    error: 'dialog-error-symbolic',
};

const valueLabel = (params = {}) => new Gtk.Label({
    valign: Gtk.Align.CENTER,
    ellipsize: Pango.EllipsizeMode.END,
    ...params,
});

/** Shows how a check ended, with a button to repeat it. */
class StatusRow {
    constructor(tooltip, repeat) {
        this._button = iconButton('view-refresh-symbolic', tooltip, repeat, ['flat']);
        this._spinner = new Gtk.Spinner({valign: Gtk.Align.CENTER, visible: false});
        this._icon = new Gtk.Image({valign: Gtk.Align.CENTER, visible: false});
        this._label = valueLabel({max_width_chars: 40});
        this.row = new Adw.ActionRow({title: _('Status')});
        for (const widget of [this._button, this._spinner, this._icon, this._label])
            this.row.add_suffix(widget);
    }

    start(text = '') {
        this._setBusy(true);
        this._icon.visible = false;
        this._label.set({label: text, tooltip_text: null, css_classes: []});
    }

    /** `level` is a key of STATUS_ICONS, or null for a plain text. */
    finish(level, text, tooltip = text) {
        this._setBusy(false);
        this._icon.set({visible: Boolean(level), icon_name: STATUS_ICONS[level] ?? null, css_classes: level ? [level] : []});
        this._label.set({label: text, tooltip_text: tooltip, css_classes: [level ?? 'dim-label']});
    }

    _setBusy(busy) {
        this._button.sensitive = !busy;
        this._spinner.set({visible: busy, spinning: busy});
    }
}

/** A section about one path: choose it, see which one is used and check that it works. */
class PathSection {
    constructor(page, settings, {key, title, browseTooltip, browse, refreshTooltip}) {
        this._page = page;
        this._settings = settings;
        this._key = key;
        this._browse = browse;
        this._run = 0;
        this._path = '';

        this._entry = new Adw.EntryRow({
            title: _('Set path'),
            text: settings.get_string(key),
            show_apply_button: true,
            input_hints: Gtk.InputHints.NO_SPELLCHECK,
            input_purpose: Gtk.InputPurpose.URL,
        });
        this._entry.connect('apply', () => settings.set_string(key, this._entry.text.trim()));
        this._entry.add_suffix(iconButton('document-open-symbolic', browseTooltip, () => this._choose(), ['flat']));

        this._detected = valueLabel({css_classes: ['dim-label']});
        this._copy = iconButton('edit-copy-symbolic', _('Copy'),
            () => page.get_clipboard().set(this._path), ['flat']);
        const detected = new Adw.ActionRow({title: _('Detected path')});
        detected.add_suffix(this._detected);
        detected.add_suffix(this._copy);

        this.status = new StatusRow(refreshTooltip, () => this.check(true));
        this.row = new Adw.ExpanderRow({title});
        for (const row of [this._entry, detected, this.status.row])
            this.row.add_row(row);
    }

    /**
     * Runs `inspect` now, on demand and when one of the settings changes. It returns
     * the `status`, and optionally a new `subtitle` and what to do `afterwards`.
     */
    watch(keys, inspect) {
        this._inspect = inspect;
        for (const key of keys)
            this._page.listen(this._settings, `changed::${key}`, () => this.check());
        this.check();
    }

    showPath(path) {
        this._path = path;
        this._detected.label = path || _('Not found');
        this._copy.sensitive = Boolean(path);
    }

    async check(requested = false) {
        const run = ++this._run;
        this.status.start();
        let result;
        try {
            result = await this._inspect(requested);
        } catch (error) {
            result = {status: ['error', error.message]};
        }
        // A newer check or the closed window has replaced this one.
        if (run !== this._run || this._page.closed)
            return;
        const {status, subtitle = this.row.subtitle, afterwards} = result;
        this.row.subtitle = subtitle;
        this.status.finish(...status);
        afterwards?.();
    }

    async _choose() {
        let file;
        try {
            file = await this._browse(this._page.get_root(), this._entry.text.trim());
        } catch {
            // Nothing was chosen.
            return;
        }
        const path = file.get_path();
        // A file on another computer may have none.
        if (!path)
            return;
        this._entry.text = path;
        this._settings.set_string(this._key, path);
    }
}

export function binarySection(page, settings) {
    const section = new PathSection(page, settings, {
        key: 'usagestat-cli-path',
        title: _('Binary'),
        browseTooltip: _('Choose executable'),
        refreshTooltip: _('Refresh binary version'),
        browse: (window, current) => {
            const start = current || findAiUsage();
            return new Gtk.FileDialog({
                title: _('Select usagestat executable'),
                initial_file: start ? Gio.File.new_for_path(start) : null,
            }).open(window, page.cancellable);
        },
    });
    section.watch(['usagestat-cli-path'], async () => {
        const binary = settingsBinary(settings);
        section.showPath(binary);
        section.row.subtitle = binary || _('Not found');
        if (!binary)
            return {status: ['error', _('Not found')]};
        let version;
        try {
            const {stdout} = await runChecked([binary, '--version'], page.cancellable);
            version = firstLine(stdout) || binary;
        } catch (error) {
            return {status: ['error', _('Failed to run'), error.message]};
        }
        return {status: ['success', version], subtitle: `${version} · ${binary}`};
    });
    return section.row;
}

function defaultPluginDir(binary) {
    const chosen = GLib.getenv('USAGESTAT_PLUGIN_DIR') || GLib.getenv('AI_USAGE_PLUGIN_DIR');
    if (chosen)
        return chosen;
    const name = GLib.path_get_basename(binary).includes('usagestat-dev') ? 'usagestat-dev' : 'usagestat';
    const shared = `/usr/share/${name}/plugins`;
    return GLib.file_test(shared, GLib.FileTest.IS_DIR) ? shared : `${GLib.get_user_data_dir()}/${name}/plugins`;
}

/** `rescanned` is called after the user asked for a new scan and the CLI answered. */
export function pluginSection(page, settings, rescanned) {
    const section = new PathSection(page, settings, {
        key: 'usagestat-plugin-dir',
        title: _('Plugin folder'),
        browseTooltip: _('Choose folder'),
        refreshTooltip: _('Rescan plugin folder'),
        browse: (window, current) => new Gtk.FileDialog({
            title: _('Select usagestat plugin folder'),
            initial_folder: Gio.File.new_for_path(current || defaultPluginDir(settingsBinary(settings))),
        }).select_folder(window, page.cancellable),
    });
    section.watch(['usagestat-cli-path', 'usagestat-plugin-dir'], async requested => {
        const binary = settingsBinary(settings);
        const chosen = settingsPluginDir(settings);
        const path = chosen || defaultPluginDir(binary);
        section.showPath(path);
        if (!binary) {
            section.row.subtitle = path;
            return {status: ['warning', _('No binary')]};
        }
        section.row.subtitle = (chosen ? _('%s (override)') : _('%s (binary default)')).format(path);

        const options = ['--json', '--config', configPath(binary), ...chosen ? ['--plugin-dir', chosen] : []];
        const {stdout} = await runChecked([binary, ...options, 'list'], page.cancellable);
        let providers;
        try {
            providers = JSON.parse(stdout);
        } catch {
            return {status: ['error', _('Failed to parse output')]};
        }
        if (!Array.isArray(providers))
            return {status: ['error', _('Failed to parse output')]};
        const afterwards = requested ? rescanned : null;
        if (!providers.length)
            return {status: ['warning', _('No providers found')], afterwards};
        const count = `${providers.length} ${providers.length === 1 ? _('provider') : _('providers')}`;
        return {
            status: ['success', count],
            subtitle: `${count} · ${path}${chosen ? ` ${_('(override)')}` : ''}`,
            afterwards,
        };
    });
    return section.row;
}

function updateStatus({error, latest, active}) {
    if (error)
        return ['error', _('Could not update'), error];
    if (!latest)
        return [null, _('Not checked')];
    return ['success', latest === active ? _('Up to date') : _('Update available')];
}

function factRow(title, subtitle = '') {
    const label = valueLabel();
    const row = new Adw.ActionRow({title, subtitle});
    row.add_suffix(label);
    return {row, label};
}

export function iconLibrarySection(page) {
    const version = factRow(_('Installed version'), _('Updates independently of the CLI and UsageStat Bar.'));
    const latest = factRow(_('Latest release'));
    const checked = factRow(_('Last checked'), _('Automatically checks once a day while the bar is running.'));
    const status = new StatusRow(_('Update provider icons now'), () => updateProviderIcons());
    const section = new Adw.ExpanderRow({title: _('Provider icons')});
    for (const {row} of [version, latest, checked, status])
        section.add_row(row);

    page.onClose(watchProviderIcons(state => {
        section.subtitle = _('v%s · %d icons').format(state.active, providerIconChoices().length);
        version.label.label = `v${state.active}`;
        version.label.tooltip_text = _('Bundled fallback: v%s').format(state.bundled);
        latest.label.label = state.latest ? `v${state.latest}` : _('Not checked');
        checked.label.label = state.checkedAt
            ? GLib.DateTime.new_from_unix_local(state.checkedAt).format('%x %R')
            : _('Never');
        if (state.busy)
            status.start(_('Updating…'));
        else
            status.finish(...updateStatus(state));
    }));
    return section;
}
