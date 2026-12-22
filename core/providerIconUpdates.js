// Keeps the icon library up to date from its own releases. An update brings only
// data: a catalog and SVG files, all validated and never executed.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Soup from 'gi://Soup?version=3.0';
import {createFile, createFolder, folderNames, isNotFound, modifiedAt, readFile, readJson, writeFile, writeJson} from './files.js';
import {activateProviderCatalog, bundledProviderIconVersion, providerIconVersion} from './providerMetadata.js';
import {compareIconVersions, iconRelease, iconArchiveData, validateIconCatalog} from './iconUpdateData.js';

Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');
Gio._promisify(Soup.Session.prototype, 'send_async');

const RELEASE_URL = 'https://api.github.com/repos/agenticdriver/provider-icons/releases/latest';
const RELEASE_LIMIT = 1000 * 1000;
const ARCHIVE_LIMIT = 16 * 1024 * 1024;
const UNPACKED_LIMIT = 64 * 1024 * 1024;
const DAY_SECONDS = 24 * 60 * 60;
const CHECK_SECONDS = 60 * 60;
const LEASE_SECONDS = 5 * 60;
const GENERATION = /^[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{64}$/;

const decoder = new TextDecoder('utf-8', {fatal: true});
const parseJson = bytes => JSON.parse(decoder.decode(bytes));
const unixTime = () => Math.floor(Date.now() / 1000);
const checksum = bytes => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, new GLib.Bytes(bytes));

async function readStream(stream, limit, cancellable) {
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const bytes = await stream.read_bytes_async(64 * 1024, GLib.PRIORITY_DEFAULT, cancellable);
            const chunk = bytes.get_data();
            if (!chunk.length)
                break;
            size += chunk.length;
            if (size > limit)
                throw new Error('Icon download exceeds its size limit');
            chunks.push(chunk);
        }
    } finally {
        stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
    }
    return result;
}

function gunzip(bytes, cancellable) {
    const stream = new Gio.ConverterInputStream({
        base_stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytes)),
        converter: new Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.GZIP}),
    });
    return readStream(stream, UNPACKED_LIMIT, cancellable);
}

// The desktop draws the icons with the same loader, so a file that fails here
// would leave a hole in the panel.
function checkArtwork(name, bytes) {
    const loader = GdkPixbuf.PixbufLoader.new_with_type('svg');
    let failure = null;
    try {
        // Large enough that a wide logo's height never rounds to zero.
        loader.set_size(64, 64);
        loader.write(bytes);
    } catch (error) {
        failure = error;
    }
    try {
        // A loader must be closed even after a failed write.
        loader.close();
    } catch (error) {
        failure ??= error;
    }
    if (failure)
        throw new Error(`Invalid provider icon SVG ${name}: ${failure.message}`);
}

/**
 * One cache folder is shared by GNOME Shell, its preferences and the desktop
 * apps. `lease.json` lets one of them download while the others wait, and
 * `active.json` tells all of them which downloaded generation to use.
 */
export class ProviderIconUpdater {
    constructor({root, fetch, clock = unixTime, automatic = true, onActivate = null} = {}) {
        this.root = root || `${GLib.get_user_cache_dir()}/usagestat-bar/provider-icon-catalog`;
        this.fetch = fetch || ((url, limit) => this._download(url, limit));
        this.clock = clock;
        this.automatic = automatic;
        this.onActivate = onActivate;
        this.listeners = new Set();
        this.status = {bundled: bundledProviderIconVersion, active: providerIconVersion};
        this.generation = null;
        this._reloading = Promise.resolve();
        this._pause = null;
    }

    async start() {
        // A previous host lifecycle may have left live bindings pointing at a
        // cache generation that has since been removed or damaged.
        activateProviderCatalog();
        this.cancel = new Gio.Cancellable();
        this.session = new Soup.Session({timeout: 45, user_agent: 'UsageStat-Bar-provider-icons'});
        try {
            await this._watchCache();
            await this.reload();
        } catch (error) {
            this.status.error = error.message;
        }
        if (this.cancel.is_cancelled())
            return;
        this._notify();
        if (this.automatic)
            this._scheduleChecks();
    }

    stop() {
        this.cancel.cancel();
        this.session.abort();
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._endPause();
        if (this._monitorId)
            this._monitor.disconnect(this._monitorId);
        this._monitorId = 0;
        this._monitor?.cancel();
        this._monitor = null;
        this.listeners.clear();
    }

    subscribe(callback) {
        this.listeners.add(callback);
        callback(this.status, true);
        return () => this.listeners.delete(callback);
    }

    /** Reads the shared cache again, one reload after another. */
    reload() {
        this._reloading = this._reloading.then(() => this._reload());
        return this._reloading;
    }

    /** Checks for a release. Without `force`, at most once a day. */
    update(force = true) {
        if (this.pending)
            return this.pending;
        if (!force && this.status.checkedAt && this.clock() - this.status.checkedAt < DAY_SECONDS)
            return Promise.resolve();
        this.pending = this._update().finally(() => {
            this.pending = null;
            return this.cancel.is_cancelled() ? null : this.reload();
        });
        this._notify();
        return this.pending;
    }

    _path(name) {
        return `${this.root}/${name}`;
    }

    async _watchCache() {
        await createFolder(this.root, this.cancel);
        this.cancel.set_error_if_cancelled();
        this._monitor = Gio.File.new_for_path(this.root).monitor_directory(Gio.FileMonitorFlags.NONE, this.cancel);
        this._monitorId = this._monitor.connect('changed', (_monitor, changed) => {
            if (['active.json', 'status.json'].includes(changed.get_basename()))
                this.reload();
        });
    }

    _scheduleChecks() {
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CHECK_SECONDS, () => {
            this.update(false);
            return GLib.SOURCE_CONTINUE;
        });
        this.update(false);
    }

    _notify(changed = false) {
        this.status = {
            ...this.status,
            bundled: bundledProviderIconVersion,
            active: providerIconVersion,
            busy: Boolean(this.pending),
        };
        for (const callback of this.listeners)
            callback(this.status, changed);
    }

    async _reload() {
        const previous = this.generation;
        let cacheError = null;
        try {
            await this._activateCached();
        } catch (error) {
            if (this.cancel.is_cancelled())
                return;
            this._activateBundled();
            if (!isNotFound(error))
                cacheError = error.message;
        }
        const saved = await this._savedStatus();
        if (this.cancel.is_cancelled())
            return;
        this.status = {...this.status, ...saved};
        if (cacheError)
            this.status.error = cacheError;
        this._notify(this.generation !== previous);
    }

    _activateBundled() {
        if (this.generation)
            activateProviderCatalog();
        this.generation = null;
    }

    async _activateCached() {
        const active = await readJson(this._path('active.json'), this.cancel);
        if (!GENERATION.test(active.generation))
            throw new Error('Invalid cached icon generation');
        if (compareIconVersions(active.version, bundledProviderIconVersion) <= 0) {
            this._activateBundled();
            return;
        }
        const directory = this._path(active.generation);
        const {bytes} = await readFile(`${directory}/manifest.json`, this.cancel);
        if (checksum(bytes) !== active.manifestSha256)
            throw new Error('Cached icon manifest is damaged');
        const catalog = parseJson(bytes);
        const present = await folderNames(directory, this.cancel);
        for (const name of validateIconCatalog(catalog, active.version)) {
            if (!present.has(name))
                throw new Error('Cached icon artwork is missing');
        }
        if (active.generation === this.generation)
            return;
        await this.onActivate?.(directory);
        this.cancel.set_error_if_cancelled();
        activateProviderCatalog(catalog, directory);
        this.generation = active.generation;
    }

    async _savedStatus() {
        try {
            return await readJson(this._path('status.json'), this.cancel);
        } catch {
            // The first launch, or another window is writing it.
            return {};
        }
    }

    async _download(url, limit) {
        const message = Soup.Message.new('GET', url);
        if (url === RELEASE_URL)
            message.request_headers.append('Accept', 'application/vnd.github+json');
        const stream = await this.session.send_async(message, GLib.PRIORITY_DEFAULT, this.cancel);
        if (message.status_code !== Soup.Status.OK) {
            stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
            throw new Error(`GitHub returned HTTP ${message.status_code}`);
        }
        return readStream(stream, limit, this.cancel);
    }

    /** Returns null while another window holds the lease. */
    async _claimLease() {
        const path = this._path('lease.json');
        const stamp = this.clock();
        let current = await this._readLease(path);
        if (!current) {
            try {
                await createFile(path, this.cancel);
            } catch (error) {
                if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    return null;
                throw error;
            }
            current = {expires: 0, etag: (await readFile(path, this.cancel)).etag};
        }
        if (current.expires > stamp)
            return null;

        const expires = stamp + LEASE_SECONDS;
        const lease = {expires, token: GLib.uuid_string_random()};
        try {
            return {path, expires, etag: await writeJson(path, lease, {etag: current.etag, cancellable: this.cancel})};
        } catch (error) {
            if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
                return null;
            throw error;
        }
    }

    async _readLease(path) {
        let file;
        try {
            file = await readFile(path, this.cancel);
        } catch (error) {
            if (isNotFound(error))
                return null;
            throw error;
        }
        try {
            return {expires: parseJson(file.bytes).expires, etag: file.etag};
        } catch {
            // Its owner stopped between creating and filling it.
            return {expires: await modifiedAt(path, this.cancel) + LEASE_SECONDS, etag: file.etag};
        }
    }

    async _update() {
        let lease = null;
        try {
            lease = await this._claimLease();
            if (!lease) {
                this.status = {...this.status, message: 'Another window is updating provider icons'};
                return;
            }
            const checkedAt = this.clock();
            await writeJson(this._path('status.json'), {checkedAt, error: null}, {cancellable: this.cancel});
            const release = iconRelease(parseJson(await this.fetch(RELEASE_URL, RELEASE_LIMIT)));
            let {updatedAt = null} = this.status;
            if (compareIconVersions(release.version, providerIconVersion) > 0) {
                await this._install(release, lease);
                updatedAt = this.clock();
            }
            await writeJson(this._path('status.json'),
                {checkedAt, latest: release.version, updatedAt, error: null}, {cancellable: this.cancel});
        } catch (error) {
            if (!this.cancel.is_cancelled())
                await this._saveFailure(error);
        } finally {
            if (lease)
                await this._releaseLease(lease);
        }
    }

    async _install(release, lease) {
        const compressed = await this.fetch(release.url, ARCHIVE_LIMIT);
        if (checksum(compressed) !== release.sha256)
            throw new Error('Provider icons checksum mismatch');
        const {files} = iconArchiveData(await gunzip(compressed, this.cancel), release.version);
        await this._checkArtworks(files);

        const generation = `${release.version}-${release.sha256}`;
        for (const [name, bytes] of files)
            await writeFile(this._path(`${generation}/${name}`), bytes, {cancellable: this.cancel});

        const {etag} = await readFile(lease.path, this.cancel);
        if (lease.expires <= this.clock() || etag !== lease.etag)
            throw new Error('Icon update lease expired; retry');
        await writeJson(this._path('active.json'), {
            generation,
            version: release.version,
            manifestSha256: checksum(files.get('manifest.json')),
        }, {cancellable: this.cancel});
    }

    async _checkArtworks(files) {
        let checked = 0;
        for (const [name, bytes] of files) {
            if (!name.endsWith('.svg'))
                continue;
            this.cancel.set_error_if_cancelled();
            checkArtwork(name, bytes);
            // Let the desktop draw between batches.
            if (++checked % 16 === 0)
                await this._waitForIdle();
        }
    }

    _waitForIdle() {
        return new Promise(resolve => {
            const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._pause = null;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._pause = {id, resolve};
        });
    }

    _endPause() {
        if (!this._pause)
            return;
        GLib.source_remove(this._pause.id);
        this._pause.resolve();
        this._pause = null;
    }

    async _saveFailure(error) {
        const failed = {checkedAt: this.clock(), error: error.message};
        this.status = {...this.status, ...failed};
        try {
            await writeJson(this._path('status.json'), failed, {cancellable: this.cancel});
        } catch {
            // A full or read-only cache must not break the bar.
        }
    }

    async _releaseLease({path, etag}) {
        try {
            await writeJson(path, {expires: 0}, {etag});
        } catch {
            // An expired lease may already belong to another updater.
        }
    }
}

// One process has at most one updater, however many windows watch it.
let shared = null;
let watchers = 0;

/**
 * Starts updating the icons and reports every change to `callback(status, changed)`.
 * `onActivate(directory)` runs before a downloaded generation is used.
 * Returns a function that stops watching.
 */
export function watchProviderIcons(callback, {onActivate = null} = {}) {
    if (!shared) {
        const automatic = GLib.getenv('USAGESTAT_ICON_UPDATES') !== '0';
        shared = new ProviderIconUpdater({automatic, onActivate});
        shared.start();
    }
    watchers++;
    const unsubscribe = shared.subscribe(callback);
    return () => {
        unsubscribe();
        if (--watchers === 0) {
            shared.stop();
            shared = null;
        }
    };
}

export function updateProviderIcons() {
    return shared?.update(true);
}
