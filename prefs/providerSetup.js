import {configPath, DEFAULT_HIDDEN_IDS, PROVIDERS, providerBaseId, providerKey} from '../core/config.js';
import {bundledProviderIds, loadConfig, saveConfig} from '../core/localSetup.js';
import {runChecked, settingsBinary, settingsPluginDir, usagestatArgv} from './command.js';

const SOURCES = ['auto', 'web', 'cli', 'oauth', 'api', 'local'];
const PRESET_IDS = new Set(PROVIDERS.map(([id]) => id));

export const isCustom = provider =>
    provider.custom === true || Boolean(provider.customCommand) || provider.source === 'custom';

const isEnabled = provider => provider.enabled !== false;

/** The local configuration, together with what the installed CLI knows about each provider. */
export class ProviderSetup {
    /** `manifestsChanged` is called when the CLI has said something new about its providers. */
    constructor(settings, cancellable, manifestsChanged) {
        this._manifestsChanged = manifestsChanged;
        this._settings = settings;
        this._cancellable = cancellable;
        this._binary = settingsBinary(settings);
        this._pluginDir = settingsPluginDir(settings);
        this.config = loadConfig(this._binary);
        this.bundledIds = bundledProviderIds(this._binary);
        /** Provider ID to the plugin's description of itself. */
        this.manifests = new Map();
        /** Provider key to a custom command that was typed but not confirmed. */
        this.commandDrafts = new Map();
        this.save();
    }

    get providers() {
        return this.config.providers;
    }

    _setManifests(manifests) {
        this.manifests = manifests;
        this._manifestsChanged();
    }

    save() {
        this.providers.sort((a, b) => isEnabled(b) - isEnabled(a));
        saveConfig(this.config, this._binary);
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
        if (isAnother)
            this._setManifests(new Map());
        // The stable and the development CLI have their own configurations.
        if (configPath(_binary) !== configPath(this._binary)) {
            this.config = loadConfig(this._binary);
            this.commandDrafts.clear();
        }
        return isAnother;
    }

    /** Saves one field of a provider. Leaves the field out when it is empty. */
    assign(provider, key, value) {
        if (value)
            provider[key] = value;
        else
            delete provider[key];
        this.save();
    }

    assignSetting(provider, key, value) {
        const settings = {...provider.settings, [key]: value};
        if (!value)
            delete settings[key];
        this.assign(provider, 'settings', Object.keys(settings).length ? settings : null);
    }

    add(provider) {
        this.providers.push(provider);
        this.save();
    }

    /** Removes a source and the sources in its tab. */
    remove(key) {
        const isRemoved = provider => providerKey(provider) === key || provider.tabParent === key;
        for (const provider of this.providers.filter(isRemoved))
            this.commandDrafts.delete(providerKey(provider));
        this.config.providers = this.providers.filter(provider => !isRemoved(provider));
        this.save();
    }

    /** Moves a source to the place of another one. Returns the moved source. */
    move(sourceKey, targetKey) {
        const [source, target] = [sourceKey, targetKey].map(key =>
            this.providers.find(provider => providerKey(provider) === key));
        const canSwap = source && target && source !== target && isEnabled(source) && isEnabled(target)
            && source.tabParent === target.tabParent;
        if (!canSwap)
            return null;
        const place = this.providers.indexOf(target);
        this.providers.splice(this.providers.indexOf(source), 1);
        this.providers.splice(place, 0, source);
        this.save();
        return source;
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

    /** Asks the CLI for its providers and adds the ones that are new. Returns whether it answered. */
    async load() {
        const {_binary, _pluginDir} = this;
        // Another CLI may have been installed since; `changeCli` must switch to its configuration first.
        if (configPath(settingsBinary(this._settings)) !== configPath(_binary))
            return false;
        let found;
        try {
            const {stdout} = await runChecked(usagestatArgv(this._settings, ['list'], {json: true}), this._cancellable);
            found = JSON.parse(stdout);
        } catch {
            // Without a CLI every source stays available; the Behaviour page says what is wrong.
            return false;
        }
        const isOutdated = _binary !== this._binary || _pluginDir !== this._pluginDir;
        if (!Array.isArray(found) || isOutdated || this._cancellable.is_cancelled())
            return false;
        this._setManifests(new Map(found.map(manifest => [manifest.id, manifest])));
        // It may have been installed only now.
        this.bundledIds = bundledProviderIds(settingsBinary(this._settings));
        const known = new Set(this.providers.map(({id}) => id));
        const added = [...this.manifests.keys()].filter(id => id && !known.has(id));
        for (const id of added)
            this.providers.push({id, enabled: false, ...DEFAULT_HIDDEN_IDS.has(id) ? {hidden: true} : {}});
        if (added.length)
            this.save();
        return true;
    }
}
