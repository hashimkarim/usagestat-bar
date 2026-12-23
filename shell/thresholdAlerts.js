import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** Notifies when usage rises past a threshold, once per crossing. */
export class ThresholdAlerts {
    constructor(display) {
        this._display = display;
        this._reached = new Map();
    }

    reset() {
        this._reached.clear();
    }

    forget(key) {
        this._reached.delete(key);
    }

    /** Forgets the providers without a reading. */
    keepOnly(usage) {
        for (const key of this._reached.keys()) {
            if (!usage.has(key))
                this._reached.delete(key);
        }
    }

    check(key, name, snapshot) {
        const percent = this._display.usedPercent(key, snapshot);
        if (!Number.isFinite(percent))
            return;
        const threshold = this._display.thresholdFor(percent);
        const rank = this._rank(threshold?.id);
        // The first reading says nothing about when a threshold was crossed.
        const previous = this._reached.has(key) ? this._rank(this._reached.get(key)) : Infinity;
        this._reached.set(key, threshold?.id);
        if (rank <= previous || !threshold.notify)
            return;
        Main.notify(
            _('AI usage threshold crossed'),
            _('%s is now %s%% used (%s)').format(name, Math.round(percent), threshold.label));
    }

    _rank(id) {
        return this._display.thresholds.findIndex(threshold => threshold.id === id);
    }
}
