// Rows that set up where a provider's usage comes from.
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import {providerBaseId, providerKey} from '../core/config.js';
import {_} from './i18n.js';
import {isCustom} from './providerSetup.js';
import {choiceRow, entryRow, iconButton, textAreaRow, textButton} from './widgets.js';

const REGIONAL = ['zai', 'minimax', 'doubao'];
const WITH_WORKSPACE = ['opencode-go', 'openai-api'];

function sourceHint(source) {
    return {
        auto: _('Uses usagestat provider defaults.'),
        api: _('Uses a provider API token.'),
        web: _('Uses browser session cookies.'),
        cli: _('Uses local CLI/app state, with optional profile or path hints.'),
        oauth: _('Uses OAuth login state, with optional account or token path hints.'),
        local: _('Uses local files, databases, caches, or services.'),
    }[source] ?? _('Uses usagestat %s source.').format(source);
}

/** The fields under `settings` that a source understands, as [key, title, placeholder]. */
function sourceSettings(source) {
    return {
        cli: [
            ['profile', _('CLI profile'), _('Optional provider CLI profile')],
            ['path', _('CLI path'), _('Optional config, database, or executable path')],
        ],
        oauth: [
            ['account', _('OAuth account'), _('Optional account label')],
            ['tokenPath', _('Token path'), _('Optional OAuth token file')],
        ],
        local: [
            ['path', _('Local path'), _('Optional local database, cache, or log path')],
            ['project', _('Project'), _('Optional project or workspace label')],
        ],
    }[source] ?? [];
}

/** Builds the setup rows of one source and saves what is entered. */
export class SourceRows {
    constructor(setup, provider, status, session) {
        this._setup = setup;
        this._provider = provider;
        this._status = status;
        this._session = session;
    }

    /** `sourceChanged` is called after another source is selected. */
    build(sourceChanged) {
        return isCustom(this._provider) ? this._customRows() : [this._sourceRow(sourceChanged)];
    }

    _sourceRow(sourceChanged) {
        const row = new Adw.ExpanderRow({title: _('Source')});
        const value = new Gtk.Label({css_classes: ['dim-label'], valign: Gtk.Align.CENTER});
        row.add_suffix(value);

        let fields = [];
        const update = () => {
            const source = this._provider.source || 'auto';
            value.label = source;
            row.subtitle = sourceHint(source);
            for (const field of fields)
                row.remove(field);
            fields = this._fields();
            for (const field of fields)
                row.add_row(field);
        };
        const sources = this._setup.sourcesOf(this._provider).map(source => [source, source]);
        row.add_row(choiceRow(_('Mode'), sources, this._provider.source || 'auto', source => {
            this._setup.assign(this._provider, 'source', source);
            update();
            sourceChanged();
            this._status.recheck();
        }));
        update();
        return row;
    }

    _customRows() {
        return [
            this._commandRow(),
            new Adw.ActionRow({
                title: _('Custom source'),
                subtitle: _('The command output should be a usage JSON object or an array containing one usage object.'),
            }),
        ];
    }

    /** Saved when it is confirmed: the bar runs what is saved, so it must never be half typed. */
    _commandRow() {
        const key = providerKey(this._provider);
        const drafts = this._setup.commandDrafts;
        const {row, entry} = entryRow(_('CLI command'), drafts.get(key) ?? this._provider.customCommand,
            _('Command that prints usagestat-style usage JSON'));
        const save = () => {
            const command = entry.text.trim();
            this._setup.assign(this._provider, 'customCommand', command);
            // It stays a draft while the configuration cannot be read or written.
            if ((this._provider.customCommand ?? '') !== command)
                return;
            drafts.delete(key);
            confirm.visible = false;
            this._status.recheck();
        };
        const confirm = iconButton('object-select-symbolic', _('Save command'), save, ['suggested-action']);
        confirm.visible = drafts.has(key);
        row.add_suffix(confirm);
        entry.connect('activate', save);
        entry.connect('changed', () => {
            drafts.set(key, entry.text);
            confirm.visible = true;
        });
        return row;
    }

    _fields() {
        const id = providerBaseId(this._provider);
        const source = this._setup.activeSourceOf(this._provider);
        const rows = sourceSettings(source).map(field => this._settingRow(...field));
        if (source === 'api')
            rows.push(this._textRow('apiKey', _('API key'), _('Provider API token'), {secret: true}));
        if (source === 'web')
            rows.push(this._session.needsCurl ? this._requestRow() : this._cookieRow());
        if (REGIONAL.includes(id))
            rows.push(this._textRow('region', _('Region'), _('Provider-specific region')));
        if (WITH_WORKSPACE.includes(id))
            rows.push(this._textRow('workspaceId', _('Workspace ID'), _('Provider-specific workspace')));
        return rows;
    }

    _save(key, value) {
        this._setup.assign(this._provider, key, value);
        this._status.edited();
    }

    _textRow(key, title, placeholder, params) {
        const {row, entry} = entryRow(title, this._provider[key], placeholder, params);
        entry.connect('changed', () => this._save(key, entry.text.trim()));
        return row;
    }

    _settingRow(key, title, placeholder) {
        const {row, entry} = entryRow(title, this._provider.settings?.[key], placeholder);
        entry.connect('changed', () => {
            this._setup.assignSetting(this._provider, key, entry.text.trim());
            this._status.edited();
        });
        return row;
    }

    _cookieRow() {
        const {row, entry} = entryRow(_('Cookie header'), this._provider.cookieHeader,
            _('name=value; other=value'), {secret: true});
        entry.connect('changed', () => this._save('cookieHeader', entry.text.trim()));
        if (this._session.loginUrl)
            row.add_suffix(this._loginButton());
        row.add_suffix(iconButton('folder-download-symbolic', _('Import browser cookies'),
            () => this._session.importCookies(cookies => {
                if (entry.get_root()) {
                    entry.text = cookies;
                    this._status.recheck();
                } else {
                    // The rows were drawn again meanwhile.
                    this._setup.assign(this._provider, 'cookieHeader', cookies);
                    this._session.redraw();
                }
            }), ['suggested-action']));
        return row;
    }

    _requestRow() {
        const {row, buffer, buttons} = textAreaRow(_('Cookie header or full cURL'), this._provider.cookieHeader);
        // Kept as pasted: a request can span lines.
        buffer.connect('changed', () => this._save('cookieHeader', buffer.text));
        if (this._session.loginUrl)
            buttons.append(this._loginButton());
        buttons.append(textButton(_('Clear'), () => buffer.set_text('', -1)));
        buttons.append(textButton(_('How to copy cURL'), () => this._session.showCurlHelp()));
        return row;
    }

    _loginButton() {
        return iconButton('web-browser-symbolic', _('Open provider login'), () => this._session.openLogin());
    }
}
