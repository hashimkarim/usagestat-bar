import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {providerBaseId, providerKey} from '../core/config.js';
import {customIconCachePath, customIconSvgFromBytes} from '../core/customIcons.js';
import {fileExists, readFile, readJson, readText, writeFile} from '../core/files.js';
import {bundledProviderIconVersion, clearProviderCatalog, providerIconPath, resolveProviderIcon, selectedProviderIcon, useBundledCatalog} from '../core/providerMetadata.js';
import {clampPercent} from './format.js';
import {fillLogo, FILL_MODES, svgViewBox} from './logoSvg.js';

const cacheFolder = () => `${GLib.get_user_cache_dir()}/usagestat-bar/provider-icons`;

async function readOrNull(read) {
    try {
        return await read();
    } catch {
        return null;
    }
}

/**
 * Provider logos in the chosen style, prepared in the background.
 * `changed()` is called when a logo that was asked for is ready.
 */
export class Logos {
    constructor({folder, display, settings, manifest, changed}) {
        this._folder = folder;
        this._display = display;
        this._settings = settings;
        this._manifest = manifest;
        this._changed = changed;
        this._cancellable = new Gio.Cancellable();
        this._prepared = new Map();
        this._shown = new Map();
    }

    destroy() {
        this._cancellable.cancel();
        clearProviderCatalog();
    }

    get isDestroyed() {
        return this._cancellable.is_cancelled();
    }

    async loadCatalog() {
        const catalog = await readJson(`${this._folder}/manifest.json`, this._cancellable);
        this._cancellable.set_error_if_cancelled();
        useBundledCatalog(catalog);
    }

    /** Looks at the files again the next time they are shown; someone may have replaced an image. */
    refresh() {
        for (const entry of this._prepared.values())
            entry.outdated = true;
    }

    actor(provider, height) {
        return this._actor(provider, height, null);
    }

    /** The logo filled to a percentage, when the settings ask for that. */
    gauge(provider, height, percent) {
        const mode = this._settings.get_string('provider-logo-fill-mode');
        const fill = Number.isFinite(percent) && FILL_MODES.includes(mode)
            ? {mode, percent: Math.round(clampPercent(percent))}
            : null;
        return this._actor(provider, height, fill);
    }

    /** Finds a provider's artwork as {path, svg}: the user's own image, the library's or the plugin's. */
    async artwork(provider) {
        const color = this._display.neutralColor;
        if (GLib.path_is_absolute(provider.iconPath ?? '')) {
            const file = await readOrNull(() => readFile(provider.iconPath, this._cancellable));
            const svg = file ? customIconSvgFromBytes(file.bytes, color) : '';
            if (svg)
                return {path: await this._save(customIconCachePath(svg), svg), svg};
        }
        this._cancellable.set_error_if_cancelled();
        for (const path of this._candidates(provider)) {
            const svg = await readOrNull(() => readText(path, this._cancellable));
            if (svg !== null)
                return {path, svg: path.endsWith('-color.svg') ? svg : svg.replaceAll('currentColor', color), original: svg};
        }
        return null;
    }

    async prepare(provider, fill) {
        const artwork = await this.artwork(provider);
        this._cancellable.set_error_if_cancelled();
        if (!artwork)
            return null;
        const {path, original = artwork.svg} = artwork;
        const svg = fill ? fillLogo(artwork.svg, fill.mode, fill.percent) ?? artwork.svg : artwork.svg;
        const {width, height} = svgViewBox(svg) ?? {width: 1, height: 1};
        if (svg === original)
            return {path, ratio: width / height};
        const name = GLib.path_get_basename(path).replace(/\.svg$/, '');
        const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, svg, -1).slice(0, 16);
        return {path: await this._save(`${cacheFolder()}/${name}-${hash}.svg`, svg), ratio: width / height};
    }

    async _save(path, svg) {
        if (!await fileExists(path, this._cancellable))
            await writeFile(path, svg, {cancellable: this._cancellable});
        return path;
    }

    _candidates(provider) {
        const key = providerKey(provider);
        const id = providerBaseId(provider);
        const style = this._display.iconStyle(key);
        const manifest = this._manifest(provider);
        const {iconSource} = this._display.forProvider(key);
        const brand = selectedProviderIcon(id, iconSource, 'monochrome', manifest);
        const library = resolveProviderIcon(brand?.id ?? id, {style});
        const {icon} = manifest ?? {};
        const plugin = icon?.[`${style}Path`] || icon?.variants?.[style]?.path || icon?.path;
        return [library && providerIconPath(library.file, this._folder), plugin]
            .filter(path => path && GLib.path_is_absolute(path));
    }

    _actor(provider, height, fill) {
        if (!bundledProviderIconVersion)
            return new St.Widget({width: height, height});
        const slot = `${providerKey(provider)} ${fill ? 'gauge' : 'logo'}`;
        const logo = this._lookUp(provider, fill);
        if (logo !== undefined)
            this._shown.set(slot, logo);
        // Until a new version is ready, keep showing the previous one.
        if (!this._shown.has(slot))
            return new St.Widget({width: height, height});
        return this._draw(this._shown.get(slot), height);
    }

    /** Undefined while the logo is being prepared, null when there is none. */
    _lookUp(provider, fill) {
        const wanted = JSON.stringify([provider.iconPath, this._candidates(provider), this._display.neutralColor, fill]);
        let entry = this._prepared.get(wanted);
        if (!entry) {
            entry = {logo: undefined, outdated: true};
            this._prepared.set(wanted, entry);
        }
        if (entry.outdated) {
            entry.outdated = false;
            this._fill(entry, provider, fill);
        }
        return entry.logo;
    }

    async _fill(entry, provider, fill) {
        let logo = null;
        try {
            logo = await this.prepare(provider, fill);
        } catch (error) {
            if (this._cancellable.is_cancelled())
                return;
            console.error(`UsageStat Bar: failed to prepare a logo: ${error.message}`);
        }
        if (this._cancellable.is_cancelled())
            return;
        const isNew = entry.logo === undefined || entry.logo?.path !== logo?.path;
        entry.logo = logo;
        if (isNew)
            this._changed();
    }

    _draw(logo, height) {
        if (!logo) {
            return new St.Icon({
                icon_name: 'applications-science-symbolic',
                icon_size: height,
                style_class: 'usagestat-provider-icon fallback',
            });
        }
        const file = Gio.File.new_for_path(logo.path);
        const width = Math.max(1, Math.round(height * logo.ratio));
        if (logo.ratio === 1) {
            return new St.Icon({
                gicon: Gio.FileIcon.new(file),
                icon_size: height,
                width,
                height,
                style_class: 'usagestat-provider-icon',
                y_align: Clutter.ActorAlign.CENTER,
            });
        }
        // St.Icon only draws squares, which would squash a wide logo.
        const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
        const image = St.TextureCache.get_default().load_file_async(file, width, height, scale, 1);
        image.set_size(width, height);
        return new St.Bin({
            child: image,
            width,
            height,
            style_class: 'usagestat-provider-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
    }
}
