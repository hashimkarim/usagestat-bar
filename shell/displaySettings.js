// How the user wants usage to be shown.
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {clampPercent} from './format.js';
import {mainWindow, panelWindows} from './usageWindows.js';

const PANEL_COMPONENTS = ['bar', 'percent', 'logo', 'text'];
const DEFAULT_PANEL_COMPONENTS = ['bar', 'percent', 'text'];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const DEFAULT_THRESHOLDS = [
    {id: 'warning', label: 'Warning', percent: 75, color: '#f6d32d'},
    {id: 'danger', label: 'Danger', percent: 90, color: '#ff5f57'},
    {id: 'limit', label: 'Limit reached', percent: 100, color: '#ff2d55'},
];

export class DisplaySettings {
    constructor(settings) {
        this._settings = settings;
    }

    get neutralColor() {
        return this._settings.get_string('neutral-color');
    }

    get accentColor() {
        return this._settings.get_string('accent-color');
    }

    get panelComponents() {
        const chosen = this._settings.get_string('panel-components').split(',')
            .map(component => component.trim())
            .filter(component => PANEL_COMPONENTS.includes(component));
        return chosen.length ? [...new Set(chosen)] : DEFAULT_PANEL_COMPONENTS;
    }

    get thresholds() {
        const saved = this._json('usage-thresholds', []);
        const thresholds = (Array.isArray(saved) ? saved : [])
            .filter(threshold => Number.isFinite(Number(threshold?.percent)))
            .map((threshold, index) => this._threshold(threshold, index))
            .sort((a, b) => a.percent - b.percent);
        return thresholds.length ? thresholds : DEFAULT_THRESHOLDS;
    }

    /** The highest threshold a used percentage has reached, or null. */
    thresholdFor(usedPercent) {
        if (!Number.isFinite(usedPercent))
            return null;
        return this.thresholds.findLast(({percent}) => clampPercent(usedPercent) >= percent) ?? null;
    }

    colorFor(usedPercent) {
        return this.thresholdFor(usedPercent)?.color ?? this.accentColor;
    }

    /** The percentage to show for a window: used or left, as chosen. */
    shownPercent(window) {
        const used = clampPercent(window.usedPercent);
        return this._showsUsed ? used : 100 - used;
    }

    percentText(shownPercent) {
        return `${Number(shownPercent.toFixed(1))}% ${this._showsUsed ? _('used') : _('left')}`;
    }

    /** Saved choices for one provider or account. */
    forProvider(key) {
        const all = this._json('provider-usage-settings', {});
        return all?.[key] || {};
    }

    isWindowVisible(key, windowId) {
        return !(this.forProvider(key).hiddenWindows || []).includes(windowId);
    }

    mainWindow(key, snapshot) {
        if (!snapshot?.usage)
            return null;
        const choice = this.forProvider(key).panelUsageTier || 'primary';
        return mainWindow(snapshot.usage, choice, id => this.isWindowVisible(key, id));
    }

    panelWindows(key, snapshot) {
        return snapshot?.usage ? panelWindows(snapshot.usage, id => this.isWindowVisible(key, id)) : [];
    }

    /** The used percentage that stands for a provider, or null when it is unknown. */
    usedPercent(key, snapshot) {
        const window = this.mainWindow(key, snapshot);
        return window ? clampPercent(window.usedPercent) : null;
    }

    iconStyle(key) {
        const {iconStyle} = this.forProvider(key);
        const style = ['color', 'monochromatic'].includes(iconStyle)
            ? iconStyle
            : this._settings.get_string('provider-icon-style');
        return style === 'color' ? 'color' : 'monochrome';
    }

    /** Pinned providers that exist; one panel slot always stays free. */
    pinnedKeys(keys) {
        const saved = this._json('panel-pinned-providers', []);
        const pinned = (Array.isArray(saved) ? saved : []).filter(key => keys.includes(key));
        const slots = Math.min(this._settings.get_int('panel-bar-count'), keys.length) - 1;
        return [...new Set(pinned)].slice(0, Math.max(0, slots));
    }

    /** Lets the preferences list windows without running the CLI. */
    rememberWindows(key, labels, {waitingForReset = false} = {}) {
        const all = this._json('provider-usage-windows', {});
        // Listing `labels` first keeps their order, last their newest names.
        const next = waitingForReset ? {...labels, ...all[key], ...labels} : labels;
        if (!Object.keys(next).length || JSON.stringify(all[key]) === JSON.stringify(next))
            return;
        this._settings.set_string('provider-usage-windows', JSON.stringify({...all, [key]: next}));
    }

    get _showsUsed() {
        return this._settings.get_string('display-mode') === 'used';
    }

    _threshold({id, label, percent, color, notify}, index) {
        return {
            id: String(id || `threshold-${index}`),
            label: String(label || _('Threshold')),
            percent: clampPercent(percent),
            color: HEX_COLOR.test(color) ? color.toLowerCase() : this._settings.get_string('warning-color'),
            notify: Boolean(notify),
        };
    }

    // These settings are also edited by hand.
    _json(key, fallback) {
        try {
            return JSON.parse(this._settings.get_string(key)) ?? fallback;
        } catch {
            return fallback;
        }
    }
}
