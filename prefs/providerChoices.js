import {providerBaseId, providerKey} from '../core/config.js';
import {_} from './i18n.js';

const TIERS = ['primary', 'secondary', 'tertiary', 'quaternary'];
const SUPPLEMENTAL_IDS = ['extraUsage', 'costSummary', 'credits', 'codeReview'];
const SUPPLEMENTAL_WORDS = /\b(credit|cost|spend|spent|quota|extra usage|today|yesterday|last \d+ days?)\b/;

const isLine = id => id.startsWith('text:') || id.startsWith('badge:');

/** Whether a meter is about money or credits instead of a usage limit. */
const isSupplemental = ([id, label]) => SUPPLEMENTAL_IDS.includes(id) || isLine(id)
    || SUPPLEMENTAL_WORDS.test(`${id} ${label}`.toLowerCase());

/** What someone chose per provider: its icon, its panel meter and which meters are hidden. */
export class ProviderChoices {
    constructor(settings) {
        this._settings = settings;
    }

    get(provider, key) {
        return this._read('provider-usage-settings')[providerKey(provider)]?.[key] || null;
    }

    /** Saves a choice. Null goes back to the default. */
    set(provider, key, value) {
        const all = this._read('provider-usage-settings');
        const id = providerKey(provider);
        const {[key]: _old, ...choices} = all[id] ?? {};
        if (value)
            choices[key] = value;
        all[id] = choices;
        if (!Object.keys(choices).length)
            delete all[id];
        this._settings.set_string('provider-usage-settings', JSON.stringify(all));
    }

    isHidden(provider, meterId) {
        return this._hidden(provider).includes(meterId);
    }

    setHidden(provider, meterId, hidden) {
        const others = this._hidden(provider).filter(id => id !== meterId);
        const next = hidden ? [...others, meterId] : others;
        this.set(provider, 'hiddenWindows', next.length ? next : null);
    }

    /** The limits the popup can show, as [id, label] pairs. */
    limits(provider) {
        return this._meters(provider).filter(meter => !isSupplemental(meter));
    }

    /** The credit and cost lines the popup can show, as [id, label] pairs. */
    supplements(provider) {
        return this._meters(provider).filter(isSupplemental);
    }

    /** The meters the panel can show, as [id, label] pairs. */
    panelMeters(provider) {
        const auto = ['auto', _('Auto')];
        if (provider.windows)
            return [auto, ['primary', _('First limit')], ...provider.windows.map(({id, label}) => [id, label])];
        const labels = new Map(this._discovered(provider).filter(([id]) => !isLine(id)));
        const first = [...TIERS, 'extraUsage'].filter(id => labels.has(id));
        const ids = new Set([...first, ...labels.keys()]);
        if (!ids.size)
            return [auto, ['primary', _('Session')], ['secondary', _('Weekly')]];
        return [auto, ...[...ids].map(id => [id, labels.get(id)])];
    }

    _hidden(provider) {
        const hidden = this.get(provider, 'hiddenWindows');
        return Array.isArray(hidden) ? hidden : [];
    }

    _meters(provider) {
        const discovered = this._discovered(provider);
        if (discovered.length || provider.windows)
            return discovered;
        return this.panelMeters(provider).filter(([id]) => id !== 'auto');
    }

    // The bar saves which meters it has seen. A hub's providers also bring their own list.
    _discovered(provider) {
        const saved = this._read('provider-usage-windows');
        const own = saved[providerKey(provider)];
        const meters = provider.windows
            ? {...Object.fromEntries(provider.windows.map(({id, label}) => [id, label])), ...own}
            : own ?? saved[providerBaseId(provider)] ?? {};
        return Object.entries(meters)
            .filter(([, label]) => typeof label === 'string' && label.trim())
            .map(([id, label]) => [id, label.trim()]);
    }

    _read(key) {
        try {
            return JSON.parse(this._settings.get_string(key)) || {};
        } catch {
            return {};
        }
    }
}
