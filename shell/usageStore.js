import Gio from 'gi://Gio';
import {fetchProviderManifests, fetchProviderUsage, locateUsagestat} from '../core/cli.js';
import {
    configOrigin, configPath, enabledProviders, providerBaseId, providerDisplayName, providerKey, readsTheSame, usageSource,
} from '../core/config.js';
import {HubSource} from '../hub/source.js';
import {hubProvider} from '../hub/store.js';
import {hasLocalConfig, loadConfig, watchConfig} from './localConfig.js';
import {ThresholdAlerts} from './thresholdAlerts.js';
import {windowLabels} from './usageWindows.js';

/** Whether a provider works without the CLI. */
export const isExternalCommand = provider => provider.customCommand || provider.custom || provider.source === 'custom';

/**
 * The enabled providers and their latest usage, from the local CLI or a hub.
 * `changed()` is called after every change.
 */
export class UsageStore {
    constructor(settings, display, changed) {
        this._settings = settings;
        this._display = display;
        this._changed = changed;
        this.alerts = new ThresholdAlerts(display);
        this._lifetime = new Gio.Cancellable();
        /** Cancelled when another source or CLI is selected. */
        this._cancellable = new Gio.Cancellable();
        this._loading = false;
        /** Null until `start` has looked for it. */
        this._hasLocalConfig = null;
        this._binary = null;
        /** The configuration and the plugin folders it names. */
        this._origin = null;
        this.hub = new HubSource(settings, received => this._hubChanged(received));
        this._stopWatching = watchConfig(() => this._configChanged());
        this.activeId = null;
        this._clear();
    }

    /** Finds out where usage comes from and reads it. */
    async start() {
        this._hasLocalConfig = await hasLocalConfig(this._lifetime);
        if (this._lifetime.is_cancelled())
            return;
        if (this._selectedSource === this.source)
            await this.refresh();
        else
            await this.syncSource();
    }

    destroy() {
        this._lifetime.cancel();
        this._cancellable.cancel();
        this._stopWatching();
        this.hub.dispose();
    }

    get loading() {
        return this.source === 'hub' ? this.hub.loading : this._loading;
    }

    /** The CLI is needed but not installed. */
    get cliMissing() {
        const {active} = this;
        return this.source === 'local' && !this._binary && active !== null && !isExternalCommand(active);
    }

    /** Providers with a tab of their own; the others are accounts inside one. */
    get tabs() {
        return this.providers.filter(provider => !provider.tabParent);
    }

    get active() {
        return this.provider(this.activeId);
    }

    get pinnedKeys() {
        return this._display.pinnedKeys(this.tabs.map(providerKey));
    }

    provider(key) {
        return this.providers.find(provider => providerKey(provider) === key) ?? null;
    }

    accountsOf(key) {
        return this.providers.filter(provider => provider.tabParent === key);
    }

    /** What the CLI knows about a provider: its links and its plugin's icon. */
    manifest(provider) {
        return this.manifests.get(providerBaseId(provider)) ?? null;
    }

    activate(key) {
        this.activeId = key;
        this._changed();
    }

    /** Moves to the next or previous of the given providers. */
    step(direction, providers = this.tabs) {
        if (!providers.length)
            return;
        const current = Math.max(0, providers.findIndex(provider => providerKey(provider) === this.activeId));
        this.activate(providerKey(providers[(current + direction + providers.length) % providers.length]));
    }

    stepUnpinned(direction) {
        const pinned = this.pinnedKeys;
        this.step(direction, this.tabs.filter(provider => !pinned.includes(providerKey(provider))));
    }

    /** The providers in the panel: the pinned ones, then the active one and those after it. */
    panelProviders(count) {
        const pinnedKeys = this.pinnedKeys.slice(0, Math.max(0, count - 1));
        const pinned = pinnedKeys.map(key => this.provider(key));
        const others = this.tabs.filter(provider => !pinnedKeys.includes(providerKey(provider)));
        const start = Math.max(0, others.findIndex(provider => providerKey(provider) === this.activeId));
        const rotated = [...others.slice(start), ...others.slice(0, start)];
        return [...pinned, ...rotated.slice(0, Math.max(0, count - pinned.length))];
    }

    /** Starts over when the setting names another source. */
    async syncSource() {
        if (this._selectedSource === this.source)
            return;
        this._stopRefresh();
        this.hub.reset();
        this._clear();
        this._changed();
        await this.refresh();
    }

    /** Reads everything again with another CLI or plugin folder. */
    async restart() {
        if (this.source !== 'local')
            return;
        this._stopRefresh();
        this.manifests = new Map();
        this._clearReadings();
        this._changed();
        await this.refresh();
    }

    async refresh() {
        if (this.source === 'local') {
            await this._refreshLocal();
        } else if (this.source === 'hub') {
            const finished = this.hub.refresh();
            this._changed();
            await finished;
        }
    }

    /** Shows hub entries again after some were hidden or shown. */
    updateHubEntries() {
        if (this.source !== 'hub')
            return;
        const entries = this.hub.entries();
        this.usage = new Map(entries.map(({key, snapshot}) => [key, snapshot]));
        this._setProviders(entries.map(hubProvider));
    }

    async reloadProviders() {
        if (this.source !== 'local')
            return;
        await this._loadProviders(this._cancellable);
    }

    /** Null while it depends on a configuration that `start` is still looking for. */
    get _selectedSource() {
        const source = usageSource(this._settings, this._hasLocalConfig);
        return source === 'setup' && this._hasLocalConfig === null ? null : source;
    }

    _stopRefresh() {
        this._cancellable.cancel();
        this._cancellable = new Gio.Cancellable();
        this._loading = false;
    }

    _clear() {
        this.source = this._selectedSource;
        this.providers = [];
        this.manifests = new Map();
        this.lastRefreshAt = null;
        this._clearReadings();
    }

    _clearReadings() {
        this.usage = new Map();
        this.errors = new Map();
        this.alerts.reset();
    }

    _setProviders(providers) {
        this.providers = providers;
        const keys = this.tabs.map(providerKey);
        if (!keys.includes(this.activeId))
            this.activeId = this.pinnedKeys[0] ?? keys[0] ?? null;
    }

    async _configChanged() {
        this._hasLocalConfig = await hasLocalConfig(this._lifetime);
        if (this._lifetime.is_cancelled())
            return;
        await this.syncSource();
        const origin = this._origin;
        await this.reloadProviders();
        // A running refresh may still use the previous plugins.
        if (origin !== null && origin !== this._origin)
            await this.restart();
    }

    async _readSetup(cancellable) {
        const binary = await locateUsagestat(this._settings.get_string('usagestat-cli-path'), cancellable);
        const config = await loadConfig(binary ?? '', cancellable);
        const configFile = configPath(binary ?? '');
        return {binary, configFile, origin: configOrigin(configFile, config), providers: enabledProviders(config)};
    }

    /**
     * Reads which CLI and providers to use, or null once cancelled. When the
     * settings change meanwhile, the newest answer is shown, but `providers` are
     * the ones this call found.
     */
    async _loadProviders(cancellable) {
        let reading, setup, found;
        this._reading = this._readSetup(cancellable);
        do {
            reading = this._reading;
            try {
                setup = await reading;
                found ??= setup.providers;
            } catch (error) {
                if (cancellable.is_cancelled())
                    return null;
                throw error;
            }
        } while (reading !== this._reading);
        if (cancellable.is_cancelled())
            return null;
        this._binary = setup.binary;
        // The same provider can be another account in the configuration of another CLI.
        if (setup.origin !== this._origin) {
            this.manifests = new Map();
            this._clearReadings();
        }
        this._origin = setup.origin;
        const previous = this.providers;
        this._setProviders(setup.providers);
        this._forgetReplaced(previous);
        this._changed();
        return {...setup, providers: found};
    }

    /** Drops the readings of providers that were removed or are read in another way now. */
    _forgetReplaced(previous) {
        for (const provider of previous) {
            const key = providerKey(provider);
            if (readsTheSame(provider, this.provider(key)))
                continue;
            this.usage.delete(key);
            this.errors.delete(key);
            this.alerts.forget(key);
        }
    }

    async _refreshLocal() {
        if (this._loading)
            return;
        const cancellable = this._cancellable;
        this._loading = true;
        this._changed();
        try {
            await this._readUsage(cancellable);
        } finally {
            // Another source or CLI has its own refresh by now.
            if (!cancellable.is_cancelled()) {
                this._loading = false;
                this.lastRefreshAt = new Date();
                this._changed();
            }
        }
    }

    async _readUsage(cancellable) {
        const setup = await this._loadProviders(cancellable);
        if (!setup)
            return;
        const {binary, configFile, providers} = setup;
        const options = {binary, configFile, pluginDir: this._settings.get_string('usagestat-plugin-dir')};
        await this._loadManifests(options, cancellable);
        for (const provider of providers) {
            if (cancellable.is_cancelled())
                return;
            // One edited since the refresh began is left to the next one.
            if (readsTheSame(provider, this.provider(providerKey(provider))))
                await this._fetchUsage(provider, options, cancellable);
        }
    }

    async _loadManifests(options, cancellable) {
        if (!options.binary)
            return;
        try {
            const manifests = await fetchProviderManifests(cancellable, options);
            if (!cancellable.is_cancelled())
                this.manifests = new Map(manifests.map(manifest => [manifest.id, manifest]));
        } catch {
            // Bundled icons and links remain available without them.
        }
    }

    async _fetchUsage(provider, options, cancellable) {
        const key = providerKey(provider);
        const isOutdated = () => cancellable.is_cancelled() || !readsTheSame(provider, this.provider(key));
        try {
            const snapshot = await fetchProviderUsage(provider, cancellable, options);
            if (isOutdated())
                return;
            this.usage.set(key, snapshot);
            this.errors.delete(key);
            this._rememberWindows(key, snapshot);
            this.alerts.check(key, providerDisplayName(provider), snapshot);
        } catch (error) {
            if (isOutdated())
                return;
            this.errors.set(key, error.message);
        }
        this._changed();
    }

    _hubChanged(received) {
        if (this.source !== 'hub')
            return;
        this.updateHubEntries();
        // The first reading of another hub or of a provider that was away crosses nothing.
        this.alerts.keepOnly(this.usage);
        for (const {key, displayName, stale, snapshot} of received ?? []) {
            this._rememberWindows(key, snapshot);
            if (!stale && !snapshot.resetWindows.length)
                this.alerts.check(key, displayName, snapshot);
        }
        this.lastRefreshAt = this.hub.finishedAt;
        this._changed();
    }

    _rememberWindows(key, snapshot) {
        if (!snapshot.usage)
            return;
        const waitingForReset = Boolean(snapshot.usage.resetWindows?.length);
        this._display.rememberWindows(key, windowLabels(snapshot), {waitingForReset});
    }
}
