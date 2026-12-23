import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {settingsBinary, usagestatArgv} from './command.js';
import {_} from './i18n.js';
import {Page} from './page.js';
import {installedTerminals, runInTerminal} from './terminals.js';
import {buttonRow, iconButton, settingChoiceRow} from './widgets.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const DOCS_URL = 'https://github.com/hashim-k/usagestat';

export const ToolsPage = GObject.registerClass(
class UsageStatToolsPage extends Page {
    constructor(settings) {
        super({title: _('Tools'), icon_name: 'applications-system-symbolic'});
        this._settings = settings;
        this.add(this._dashboardGroup());
        this.add(this._terminalGroup());
        this.add(this._commandGroup());
    }

    _dashboardGroup() {
        const group = new Adw.PreferencesGroup({title: _('Dashboard')});
        const button = iconButton('web-browser-symbolic', _('Open dashboard'), async () => {
            button.sensitive = false;
            try {
                await this._openDashboard();
            } catch (error) {
                this.showError(_('Could not open dashboard'), error);
            }
            button.sensitive = true;
        });
        group.add(buttonRow(_('Open usagestat dashboard'), _('Open the local dashboard in your browser.'), button));
        return group;
    }

    // Unlike other commands this one may keep running, so it has no time limit.
    async _openDashboard() {
        const binary = settingsBinary(this._settings);
        if (!binary)
            throw new Error(_('usagestat CLI was not found on PATH or in common install locations.'));
        const process = Gio.Subprocess.new([binary, 'dashboard'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const id = this.cancellable.connect(() => process.force_exit());
        try {
            const [, stderr] = await process.communicate_utf8_async(null, null);
            if (!process.get_successful())
                throw new Error(stderr.trim() || _('The dashboard command failed.'));
        } finally {
            this.cancellable.disconnect(id);
        }
    }

    _terminalGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Terminal'),
            description: _('Choose which terminal emulator opens CLI commands.'),
        });
        const installed = installedTerminals();
        group.add(settingChoiceRow(this._settings, 'tools-terminal', _('Open tools with'),
            [['auto', _('Auto')], ...installed]));
        if (!installed.length) {
            group.add(new Adw.ActionRow({
                title: _('No terminal detected'),
                subtitle: _('Install a terminal emulator to run CLI tools from preferences.'),
            }));
        }
        return group;
    }

    _commandGroup() {
        const group = new Adw.PreferencesGroup({title: _('usagestat CLI')});
        const previews = [];
        for (const [title, args] of [
            [_('Validate config'), ['config', 'validate']],
            [_('Dump normalized config'), ['config', 'dump']],
            [_('List providers'), ['list', '--all', '--plain']],
            [_('Show enabled usage'), ['usage']],
            [_('Show all usage JSON'), ['--json', 'usage', '--provider', 'all']],
            [_('Provider status'), ['status', '--provider', 'all', '--plain']],
            [_('Cost summary'), ['cost', '--provider', 'all']],
            [_('Export live usage JSON'), ['export', '--provider', 'all', '--format', 'json']],
            [_('Export live usage CSV'), ['export', '--provider', 'all', '--format', 'csv']],
            [_('Clear snapshots cache'), ['cache', 'clear', '--snapshots']],
            [_('usagestat help'), ['--help']],
        ]) {
            const row = buttonRow(title, '',
                iconButton('utilities-terminal-symbolic', _('Open in terminal'), () => this._run(args)));
            previews.push([row, args]);
            group.add(row);
        }
        const preview = () => {
            const binary = settingsBinary(this._settings) || 'usagestat';
            for (const [row, args] of previews)
                row.subtitle = [binary, ...args].map(argument => GLib.shell_quote(argument)).join(' ');
        };
        preview();
        this.listen(this._settings, 'changed::usagestat-cli-path', preview);
        group.add(buttonRow(_('usagestat docs'), _('Provider setup and config schema'),
            iconButton('help-browser-symbolic', _('Open in browser'), () => this.openUri(DOCS_URL))));
        return group;
    }

    _run(args) {
        let argv;
        try {
            argv = usagestatArgv(this._settings, args);
        } catch (error) {
            this.showError(_('Could not run the command'), error);
            return;
        }
        if (!runInTerminal(argv, this._settings.get_string('tools-terminal'))) {
            this.showError(_('No terminal found'), _('Install GNOME Console, GNOME Terminal, or another terminal emulator to run CLI tools from preferences.'));
        }
    }
});
