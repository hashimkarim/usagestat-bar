import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {providerDisplayName, providerKey} from '../core/config.js';
import {clampPercent} from './format.js';
import {label} from './widgets.js';

const {CENTER} = Clutter.ActorAlign;
const METER_WIDTH = 18;
const MAX_BARS = 3;
const ICON_SHARE_OF_PANEL = 0.55;
export const STALE_OPACITY = 140;

/** The providers in the top bar. */
export const PanelView = GObject.registerClass(
class PanelView extends St.BoxLayout {
    constructor({settings, display, store, logos}) {
        super({style_class: 'usagestat-panel', y_align: CENTER, y_expand: true});
        this._settings = settings;
        this._display = display;
        this._store = store;
        this._logos = logos;
    }

    update() {
        this.destroy_all_children();
        this.set_style(`spacing: ${Math.max(0, this._settings.get_int('panel-provider-spacing'))}px;`);
        const count = Math.max(1, this._settings.get_int('panel-bar-count'));
        for (const provider of this._store.panelProviders(count))
            this.add_child(this._provider(provider));
        // Without entries the panel still needs something to click.
        if (['hub', 'setup'].includes(this._store.source) && !this.get_n_children())
            this.add_child(this._placeholder());
    }

    get _iconHeight() {
        return Math.max(1, Math.round(Main.panel.height * ICON_SHARE_OF_PANEL));
    }

    _placeholder() {
        return new St.Icon({
            icon_name: 'network-server-symbolic',
            icon_size: this._iconHeight,
            style_class: 'usagestat-panel-icon',
            style: `color: ${this._display.neutralColor};`,
        });
    }

    _provider(provider) {
        const key = providerKey(provider);
        const snapshot = this._store.usage.get(key);
        const window = this._display.mainWindow(key, snapshot);
        const percent = window ? this._display.shownPercent(window) : null;
        const parts = {
            bar: () => this._bars(key, snapshot),
            percent: () => this._text(percent === null ? '—' : `${Math.round(percent)}%`),
            logo: () => this._logo(provider, percent),
            text: () => this._text(providerDisplayName(provider)),
        };

        const box = new St.BoxLayout({
            style_class: 'usagestat-panel-provider-box',
            style: 'spacing: 6px;',
            y_align: CENTER,
            y_expand: true,
            opacity: snapshot?.stale ? STALE_OPACITY : 255,
        });
        const actors = this._display.panelComponents.map(component => parts[component]()).filter(Boolean);
        for (const actor of actors.length ? actors : [parts.percent()])
            box.add_child(actor);
        return box;
    }

    _text(text) {
        return label(text, 'usagestat-panel-label', {
            style: `color: ${this._display.neutralColor};`,
            y_align: CENTER,
        });
    }

    _logo(provider, percent) {
        const logo = this._logos.gauge(provider, this._iconHeight, percent);
        logo.add_style_class_name('usagestat-panel-icon');
        logo.set_y_align(CENTER);
        return logo;
    }

    _bars(key, snapshot) {
        const windows = this._barWindows(key, snapshot);
        if (!windows.length)
            return null;
        const vertical = windows.length > 1 && this._settings.get_string('panel-usage-bar-layout') !== 'horizontal';
        const direction = vertical ? 'vertical' : 'horizontal';
        const stack = new St.BoxLayout({
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            style_class: `usagestat-panel-provider-stack ${direction} bars-${windows.length}`,
            x_align: CENTER,
            y_align: CENTER,
        });
        for (const window of windows)
            stack.add_child(this._meter(window));
        return new St.Bin({
            child: stack,
            style_class: 'usagestat-panel-provider-frame',
            y_align: CENTER,
            y_expand: true,
        });
    }

    _barWindows(key, snapshot) {
        const count = Math.min(MAX_BARS, Math.max(1, this._settings.get_int('panel-usage-bar-count')));
        if (count === 1)
            return [this._display.mainWindow(key, snapshot)].filter(Boolean);
        return this._display.panelWindows(key, snapshot).slice(0, count);
    }

    _meter(window) {
        const meter = new St.BoxLayout({
            style_class: 'usagestat-panel-meter',
            style: `border-color: ${this._display.neutralColor};`,
            y_align: CENTER,
        });
        meter.add_child(new St.Widget({
            style_class: 'usagestat-panel-meter-fill',
            style: `background-color: ${this._display.colorFor(clampPercent(window.usedPercent))};`,
            width: Math.round(METER_WIDTH * this._display.shownPercent(window) / 100),
        }));
        return meter;
    }
});
