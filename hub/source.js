import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {fetchHub} from './client.js';
import {ageText, hubNotes, hubReadings} from './readings.js';
import {cacheHubEntries, loadHub, watchHubFiles} from './store.js';

const CONNECTION_DEBOUNCE_MS = 100;
const CLOCK_SECONDS = 30;

const connectionKey = hub => hub ? `${hub.id} ${hub.token}` : '';

/**
 * The readings of the paired hub, kept while it cannot be reached.
 *
 * `changed(received)` is called with the entries of a new document, or null when
 * only the connection, the clock or the credentials changed.
 */
export class HubSource {
    constructor(settings, changed) {
        this._settings = settings;
        this._changed = changed;
        this._debounceId = 0;
        this._lifetime = new Gio.Cancellable();
        this._cancellable = new Gio.Cancellable();
        this.reset();
        this._watch = watchHubFiles(['hubs'], () => this._connectionChanged());
        // Windows expire and readings go stale without any new response.
        this._clockId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CLOCK_SECONDS, () => {
            if (this.selected && this.document && this._signature() !== this._shown)
                this._notify();
            return GLib.SOURCE_CONTINUE;
        });
    }

    dispose() {
        this._lifetime.cancel();
        this._cancel();
        this._watch.stop();
        GLib.source_remove(this._clockId);
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = 0;
    }

    get selected() {
        return this._settings.get_string('usage-source') === 'hub';
    }

    get loading() {
        return Boolean(this._pending);
    }

    reset() {
        this._cancel();
        this._forgetReadings();
    }

    _forgetReadings() {
        this.document = null;
        this.receivedAt = null;
        this.warning = '';
        /** When the hub last answered or failed to. */
        this.finishedAt = null;
    }

    refresh() {
        if (!this.selected)
            return Promise.resolve();
        if (!this._pending) {
            this._cancellable = new Gio.Cancellable();
            this._pending = this._load(this._cancellable);
        }
        return this._pending;
    }

    entries() {
        if (!this.document)
            return [];
        const hidden = this._settings.get_strv('hub-hidden-entries');
        return hubReadings(this.document).filter(entry => !hidden.includes(entry.key));
    }

    /** The connection line above retained readings; empty while the hub answers. */
    connectionText() {
        if (!this.warning || !this.receivedAt)
            return this.warning;
        return `${this.warning}. Last connected ${ageText(this.receivedAt)}`;
    }

    emptyText() {
        if (this.warning)
            return this.warning;
        if (!this.document)
            return 'Waiting for the hub…';
        return this.document.providers.length ? 'All hub entries are hidden' : 'The hub has no providers enabled';
    }

    _cancel() {
        this._cancellable.cancel();
        this._pending = null;
    }

    async _load(cancellable) {
        let isNew = false, warning = '';
        try {
            await this._watch.ready;
            const hub = await loadHub();
            if (cancellable.is_cancelled())
                return;
            const isReplaced = connectionKey(hub) !== this._connection && hub?.id !== this.document?.hub.id;
            this._connection = connectionKey(hub);
            if (isReplaced && (this.document || this.warning))
                this._dropReplacedHub();
            const document = await fetchHub(hub, cancellable);
            if (cancellable.is_cancelled())
                return;
            this.document = document;
            this.receivedAt = new Date().toISOString();
            isNew = true;
            await this._cache(document);
        } catch (error) {
            warning = error.message;
        }
        if (cancellable.is_cancelled())
            return;
        this.warning = warning;
        this.finishedAt = new Date();
        this._pending = null;
        this._notify(isNew ? this.entries() : null);
    }

    /** Only the preferences read the cache, so a full disk must not hide the reading. */
    async _cache(document) {
        try {
            await cacheHubEntries(document);
        } catch (error) {
            console.error(`UsageStat Bar: failed to save the hub's entries: ${error.message}`);
        }
    }

    // Every refresh may record an address; only another connection matters here.
    async _connectionChanged() {
        if (!this.selected)
            return;
        const hub = await loadHub();
        if (this._lifetime.is_cancelled() || !this.selected || connectionKey(hub) === this._connection)
            return;
        // An answer for the old connection must not arrive after this.
        this._cancel();
        if (!hub || hub.id !== this.document?.hub.id)
            this._dropReplacedHub();
        this._scheduleRefresh();
    }

    /** The readings of the previous hub must not stay on screen until the new one answers. */
    _dropReplacedHub() {
        this._forgetReadings();
        this._notify();
    }

    // One replacement emits several events.
    _scheduleRefresh() {
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONNECTION_DEBOUNCE_MS, () => {
            this._debounceId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _signature() {
        const notes = hubReadings(this.document).map(({key, snapshot}) => [key, hubNotes(snapshot)]);
        return JSON.stringify([this.connectionText(), notes]);
    }

    _notify(received = null) {
        this._shown = this.document ? this._signature() : '';
        this._changed(received);
    }
}
