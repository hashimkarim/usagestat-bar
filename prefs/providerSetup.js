import {configPath, DEFAULT_HIDDEN_IDS, formatConfigToml, PROVIDERS, providerBaseId, providerKey} from '../core/config.js';
import {bundledProviderIds, createConfig, loadConfig, saveConfig, savedConfig} from '../core/localSetup.js';
import {runChecked, settingsBinary, settingsPluginDir, usagestatArgv} from './command.js';

const SOURCES = ['auto', 'web', 'cli', 'oauth', 'api', 'local'];
const PRESET_IDS = new Set(PROVIDERS.map(([id]) => id));

export const isCustom = provider =>
    provider.custom === true || Boolean(provider.customCommand) || provider.source === 'custom';

const isEnabled = provider => provider.enabled !== false;

/** Puts the enabled providers first. */
function textToSave(config) {
    config.providers.sort((a, b) => isEnabled(b) - isEnabled(a));
    return formatConfigToml(config);
}

/** How a provider that only the CLI knows is listed. */
const foundProvider = id => ({id, enabled: false, ...DEFAULT_HIDDEN_IDS.has(id) ? {hidden: true} : {}});

/** Gives a provider other fields. Its row keeps the object. */
function refill(provider, fields) {
    for (const key of Object.keys(provider))
        delete provider[key];
    return Object.assign(provider, fields);
}

/** The local configuration, together with what the installed CLI knows about each provider. */
export class ProviderSetup {
    /**
     * `manifestsChanged` is called when the CLI has said something new about its
     * providers, `foldersChanged` when the file names other plugin folders, `updated`
     * when the rows no longer show what is saved, and `saved` after reading or
     * writing the file, with the reason when nothing can be saved.
     */
    constructor(settings, cancellable, {manifestsChanged, foldersChanged, updated, saved}) {
        this._manifestsChanged = manifestsChanged;
        this._foldersChanged = foldersChanged;
        this._updated = updated;
        this._saved = saved;
        this._settings = settings;
        this._cancellable = cancellable;
        this._binary = settingsBinary(settings);
        this._pluginDir = settingsPluginDir(settings);
        /** Provider ID to the plugin's description of itself. */
        this.manifests = new Map();
        /** The providers that are listed because the CLI has them, and are not saved. */
        this._found = new Set();
        this._load();
        this.bundledIds = bundledProviderIds(this._binary);
        /** Provider key to a custom command that was typed but not confirmed. */
        this.commandDrafts = new Map();
    }

    get providers() {
        return this.config.providers;
    }

    /** What decides which plugins the CLI has. */
    get _origin() {
        return JSON.stringify([this._binary, this._pluginDir, this.config.pluginDirs]);
    }

    _setManifests(manifests) {
        this.manifests = manifests;
        this._manifestsChanged();
    }

    _load() {
        this.config = loadConfig(this._binary);
        /** What the file said when it was last read or written here. */
        this._known = textToSave(this.config);
        this._readSaved();
    }

    /** The configuration as others see it, or null when it cannot be read in full. `create` makes a missing one. */
    _readSaved(create = createConfig) {
        let saved = null, problem = null;
        try {
            saved = savedConfig(this._binary) ?? create(this._binary);
        } catch (error) {
            problem = error;
        }
        if (saved || problem)
            this._report(problem);
        return saved;
    }

    _report(error) {
        this._saved(error && `${configPath(this._binary)}: ${error.message}`);
    }

    /** Writes the file only when it would say something else, because comments are lost. */
    save() {
        const config = {...this.config, providers: this.providers.filter(provider => !this._isUntouched(provider))};
        const text = textToSave(config);
        if (text === this._known)
            return;
        saveConfig(config, this._binary);
        this._known = text;
        this._found = new Set(this.providers.filter(provider => !config.providers.includes(provider)));
    }

    /** Whether a provider is only listed for having been found. Nothing was set here, and no source is in its tab. */
    _isUntouched(provider) {
        const text = fields => formatConfigToml({providers: [fields]});
        return this._found.has(provider) && !this.childrenOf(provider).length
            && text(provider) === text(foundProvider(provider.id));
    }

    /**
     * Takes over what others saved since, such as the CLI's dashboard or an
     * editor. Rows keep their provider objects. Returns whether there was any.
     * Without a file it starts over, as when the window opens.
     */
    _takeOver(saved) {
        const text = textToSave(saved);
        if (text === this._known)
            return false;
        this._known = text;
        const origin = this._origin;
        const current = new Map(this.providers.map(provider => [providerKey(provider), provider]));
        const providers = saved.providers.map(provider => refill(current.get(providerKey(provider)) ?? {}, provider));
        this.config = {...saved, providers};
        this._found.clear();
        if (origin !== this._origin) {
            this._setManifests(new Map());
            this._foldersChanged();
        }
        this._listFound(current);
        return true;
    }

    /** Returns a function that brings back the providers as they are now. */
    _remember() {
        const providers = this.providers.map(provider => [provider, {...provider}]);
        return () => {
            this.config.providers = providers.map(([provider, fields]) => refill(provider, fields));
        };
    }

    /**
     * Saves one change on top of what is saved now, and returns its result. Nothing
     * changes, and the result is null, when that cannot be read in full or written.
     */
    _edit(change) {
        const saved = this._readSaved();
        if (!saved) {
            this._updated();
            return null;
        }
        const origin = this._origin;
        let isUpdated = this._takeOver(saved);
        const undo = this._remember();
        let result = change();
        let problem = null;
        try {
            this.save();
        } catch (error) {
            undo();
            problem = error;
            isUpdated = true;
            result = null;
        }
        if (isUpdated)
            this._updated();
        if (origin !== this._origin)
            this._reload();
        // Last, because loading again reports that the file can be read.
        if (problem)
            this._report(problem);
        return result;
    }

    async _reload() {
        if (await this.load())
            this._updated();
    }

    /**
     * Uses the CLI and plugin folder that the settings name now. Returns whether
     * they are others; then `providers` may be new objects.
     */
    changeCli() {
        const {_binary, _pluginDir} = this;
        this._binary = settingsBinary(this._settings);
        this._pluginDir = settingsPluginDir(this._settings);
        this.bundledIds = bundledProviderIds(this._binary);
        const isAnother = _binary !== this._binary || _pluginDir !== this._pluginDir;
        if (isAnother) {
            this._setManifests(new Map());
            this._listFound();
        }
        // The stable and the development CLI have their own configurations.
        if (configPath(_binary) !== configPath(this._binary)) {
            this._load();
            this.commandDrafts.clear();
        }
        return isAnother;
    }

    /** Saves one field of a provider. Leaves the field out when it is empty. */
    assign(provider, key, value) {
        this._edit(() => {
            if (value)
                provider[key] = value;
            else
                delete provider[key];
        });
    }

    assignSetting(provider, key, value) {
        this._edit(() => {
            const settings = {...provider.settings, [key]: value};
            if (!value)
                delete settings[key];
            provider.settings = settings;
        });
    }

    setEnabled(provider, enabled) {
        this._edit(() => {
            provider.enabled = enabled;
            // Another program can have hidden it while its switch was shown here.
            if (enabled)
                delete provider.hidden;
        });
    }

    /** Hides a provider or shows it again. It is disabled either way. */
    setHidden(provider, hidden) {
        this._edit(() => {
            Object.assign(provider, {enabled: false, hidden});
        });
    }

    /** Returns whether the provider was added and saved. */
    add(provider) {
        return this._edit(() => {
            const {tabParent} = provider;
            if (tabParent && !this._find(tabParent))
                return false;
            this.providers.push(provider);
            return true;
        }) ?? false;
    }

    /** Removes a source and the sources in its tab. */
    remove(key) {
        const removed = this._edit(() => {
            const isRemoved = provider => providerKey(provider) === key || provider.tabParent === key;
            const sources = this.providers.filter(isRemoved);
            this.config.providers = this.providers.filter(provider => !isRemoved(provider));
            return sources;
        });
        for (const provider of removed ?? [])
            this.commandDrafts.delete(providerKey(provider));
    }

    /** Moves a source to the place of another one. Returns the moved source. */
    move(sourceKey, targetKey) {
        return this._edit(() => {
            const [source, target] = [sourceKey, targetKey].map(key => this._find(key));
            const canSwap = source && target && source !== target
                && [source, target].every(provider => isEnabled(provider) && !provider.hidden)
                && source.tabParent === target.tabParent;
            if (!canSwap)
                return null;
            const place = this.providers.indexOf(target);
            this.providers.splice(this.providers.indexOf(source), 1);
            this.providers.splice(place, 0, source);
            return source;
        });
    }

    _find(key) {
        return this.providers.find(provider => providerKey(provider) === key);
    }

    childrenOf(provider) {
        return this.providers.filter(({tabParent}) => tabParent === providerKey(provider));
    }

    manifestOf(provider) {
        return this.manifests.get(providerBaseId(provider)) ?? null;
    }

    /** 'custom', 'bundled' or 'extensions'. */
    categoryOf(provider) {
        if (isCustom(provider))
            return 'custom';
        const id = providerBaseId(provider);
        return this.bundledIds.has(id) || PRESET_IDS.has(id) ? 'bundled' : 'extensions';
    }

    sourcesOf(provider) {
        const supported = this.manifestOf(provider)?.supportedModes;
        if (!Array.isArray(supported) || !supported.length)
            return SOURCES;
        return SOURCES.filter(source => source === 'auto' || supported.includes(source));
    }

    /** The source in use, also when the plugin chooses it. */
    activeSourceOf(provider) {
        const source = provider.source || 'auto';
        return source === 'auto' ? this.manifestOf(provider)?.autoMode || 'auto' : source;
    }

    /**
     * Lists the CLI's providers that are not saved, and no longer those it had
     * before. Each is saved once it is edited. `current` has the objects of the rows.
     */
    _listFound(current = new Map(this.providers.map(provider => [providerKey(provider), provider]))) {
        for (const provider of this._found) {
            const place = this.providers.indexOf(provider);
            if (place >= 0 && this._isUntouched(provider))
                this.providers.splice(place, 1);
        }
        const known = new Set(this.providers.map(providerBaseId));
        const found = [...this.manifests.keys()].filter(id => id && !known.has(providerBaseId(id)))
            .map(id => refill(current.get(id) ?? {}, foundProvider(id)));
        this.providers.push(...found);
        this._found = new Set(found);
    }

    /** Asks the CLI for its providers and lists the ones that are not saved. Returns whether it answered. */
    async load() {
        // Another CLI may have been installed since; `changeCli` must switch to its configuration first.
        if (configPath(settingsBinary(this._settings)) !== configPath(this._binary))
            return false;
        // The CLI answers for the plugin folders that are saved now.
        const saved = this._readSaved(() => null);
        if (saved && this._takeOver(saved))
            this._updated();
        const origin = this._origin;
        let found;
        try {
            const {stdout} = await runChecked(usagestatArgv(this._settings, ['list'], {json: true}), this._cancellable);
            found = JSON.parse(stdout);
        } catch {
            // Without a CLI every source stays available; the Behaviour page says what is wrong.
            return false;
        }
        if (!Array.isArray(found) || origin !== this._origin || this._cancellable.is_cancelled())
            return false;
        this._setManifests(new Map(found.map(manifest => [manifest.id, manifest])));
        // It may have been installed only now.
        this.bundledIds = bundledProviderIds(settingsBinary(this._settings));
        this._listFound();
        return true;
    }
}
