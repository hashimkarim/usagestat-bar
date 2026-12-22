import Gio from 'gi://Gio';
import {fetchProviderManifests, fetchProviderUsage, locateUsagestat} from '../core/cli.js';
import {configPath, enabledProviders, providerBaseId, providerDisplayName, providerKey} from '../core/config.js';
import {HubSource} from '../hub/source.js';
import {hubProvider, selectedSource} from '../hub/store.js';
import {loadConfig, watchConfig} from './localConfig.js';
import {ThresholdAlerts} from './thresholdAlerts.js';
import {windowLabels} from './usageWindows.js';

const isExternalCommand = provider => provider.customCommand || provider.custom || provider.source === 'custom';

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
        this._cancellable = new Gio.Cancellable();
        this._loading = false;
        this._binary = null;
        this.hub = new HubSource(settings, received => this._hubChanged(received));
        this._stopWatching = watchConfig(() => this._configChanged());
        this.activeId = null;
        this._clear();
    }

    destroy() {
        this._cancellable.cancel();
        this._stopWatching();
        this.hub.dispose();
    }

    get loading() {
        return this.source === 'hub' ? this.hub.loading : this._loading;
    }

    /** The CLI is needed but not installed. */
    get cliMissing() {
        return this.source === 'local' && !this._binary && !isExternalCommand(this.active);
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
        if (selectedSource(this._settings) === this.source)
            return;
        this._cancellable.cancel();
        this._cancellable = new Gio.Cancellable();
        this._loading = false;
        this.hub.reset();
        this._clear();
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
        const cancellable = this._cancellable;
        await this._loadProviders(cancellable);
        if (!cancellable.is_cancelled())
            this._changed();
    }

    _clear() {
        this.source = selectedSource(this._settings);
        this.providers = [];
        this.usage = new Map();
        this.errors = new Map();
        this.manifests = new Map();
        this.lastRefreshAt = null;
        this.alerts.reset();
    }

    _setProviders(providers) {
        this.providers = providers;
        const keys = this.tabs.map(providerKey);
        if (!keys.includes(this.activeId))
            this.activeId = this.pinnedKeys[0] ?? keys[0] ?? null;
    }

    async _configChanged() {
        await this.syncSource();
        await this.reloadProviders();
    }

    async _loadProviders(cancellable) {
        const binary = await locateUsagestat(this._settings.get_string('usagestat-cli-path'), cancellable);
        const config = await loadConfig(binary ?? '');
        if (cancellable.is_cancelled())
            return;
        this._binary = binary;
        this._setProviders(enabledProviders(config));
    }

    async _refreshLocal() {
        if (this._loading)
            return;
        const cancellable = this._cancellable;
        this._loading = true;
        this._changed();

        await this._loadProviders(cancellable);
        const options = {
            cliPath: this._binary ?? '',
            pluginDir: this._settings.get_string('usagestat-plugin-dir'),
            configFile: configPath(this._binary ?? ''),
        };
        await this._loadManifests(options, cancellable);
        for (const provider of this.providers) {
            if (cancellable.is_cancelled())
                return;
            await this._fetchUsage(provider, options, cancellable);
        }
        if (cancellable.is_cancelled())
            return;
        this._loading = false;
        this.lastRefreshAt = new Date();
        this._changed();
    }

    async _loadManifests(options, cancellable) {
        if (!this._binary)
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
        try {
            const snapshot = await fetchProviderUsage(provider, cancellable, options);
            if (cancellable.is_cancelled())
                return;
            this.usage.set(key, snapshot);
            this.errors.delete(key);
            this._rememberWindows(key, snapshot);
            this.alerts.check(key, providerDisplayName(provider), snapshot);
        } catch (error) {
            if (cancellable.is_cancelled())
                return;
            this.errors.set(key, error.message);
        }
        this._changed();
    }

    _hubChanged(received) {
        if (this.source !== 'hub')
            return;
        this.updateHubEntries();
        for (const {key, displayName, stale, snapshot} of received ?? []) {
            this._rememberWindows(key, snapshot);
            if (!stale && !snapshot.resetWindows.length)
                this.alerts.check(key, displayName, snapshot);
        }
        if (!this.hub.loading)
            this.lastRefreshAt = new Date();
        this._changed();
    }

    _rememberWindows(key, snapshot) {
        if (!snapshot.usage)
            return;
        const waitingForReset = Boolean(snapshot.usage.resetWindows?.length);
        this._display.rememberWindows(key, windowLabels(snapshot), {waitingForReset});
    }
}
