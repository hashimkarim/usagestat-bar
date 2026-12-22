// Turns numbers and dates into the words shown in the popup.
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK_MINUTES = 7 * DAY / MINUTE;

const CLOCK = {hour: '2-digit', minute: '2-digit'};
const WEEKDAY_CLOCK = {weekday: 'short', ...CLOCK};
const DATE_CLOCK = {month: 'short', day: 'numeric', ...CLOCK};

export const clampPercent = value => Math.max(0, Math.min(100, Number(value) || 0));

export function durationText(seconds) {
    if (seconds < MINUTE)
        return _('%ss').format(seconds);
    if (seconds < HOUR)
        return _('%sm').format(Math.round(seconds / MINUTE));
    if (seconds >= DAY)
        return _('%sd').format(Math.round(seconds / DAY));
    const hours = Math.floor(seconds / HOUR);
    const minutes = Math.round((seconds % HOUR) / MINUTE);
    return minutes > 0 ? _('%sh %sm').format(hours, minutes) : _('%sh').format(hours);
}

export function updatedText(value) {
    const date = new Date(value ?? NaN);
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (Number.isNaN(seconds) || seconds < MINUTE)
        return _('Updated just now');
    if (seconds < HOUR)
        return _('Updated %sm ago').format(Math.round(seconds / MINUTE));
    if (seconds < DAY)
        return _('Updated %sh ago').format(Math.round(seconds / HOUR));
    return _('Updated %sd ago').format(Math.round(seconds / DAY));
}

/** When the next automatic refresh happens; empty when there is none. */
export function nextRefreshText(lastRefreshAt, intervalMinutes) {
    if (!lastRefreshAt || intervalMinutes <= 0)
        return '';
    const nextRefresh = lastRefreshAt.getTime() + intervalMinutes * MINUTE * 1000;
    const seconds = Math.round((nextRefresh - Date.now()) / 1000);
    return seconds < 30 ? _('Refreshing soon') : _('Next in %s').format(durationText(seconds));
}

function resetDateText(date, windowMinutes, mode) {
    const now = new Date();
    const seconds = Math.max(0, Math.round((date.getTime() - now.getTime()) / 1000));
    if (mode === 'relative')
        return durationText(seconds);
    if (mode === 'time')
        return date.toLocaleTimeString([], CLOCK);
    if (mode === 'weekday-time')
        return date.toLocaleDateString([], WEEKDAY_CLOCK);
    if (mode === 'date-time')
        return date.toLocaleDateString([], DATE_CLOCK);

    if (windowMinutes >= WEEK_MINUTES)
        return date.toLocaleDateString([], WEEKDAY_CLOCK);
    if (seconds < DAY && date.toDateString() === now.toDateString())
        return durationText(seconds);
    return date.toLocaleDateString([], seconds < 7 * DAY ? WEEKDAY_CLOCK : DATE_CLOCK);
}

/** `mode` is the value of the reset-time-format setting. */
export function resetText({resetDescription, resetsAt, windowMinutes}, mode) {
    if (resetDescription)
        return resetDescription;
    const date = new Date(resetsAt || NaN);
    if (Number.isNaN(date.getTime()))
        return '';
    return _('Resets %s').format(resetDateText(date, Number(windowMinutes) || 0, mode));
}

export function moneyText(value, currency) {
    const code = currency || 'USD';
    const amount = Number(value) || 0;
    try {
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: code,
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        }).format(amount);
    } catch {
        // Providers may report units that are not ISO currency codes.
        return `${code} ${amount.toFixed(2)}`;
    }
}

export function compactNumber(value) {
    const number = Math.max(0, Number(value) || 0);
    const units = [[1e9, _('%sB')], [1e6, _('%sM')], [1e3, _('%sK')]];
    const unit = units.find(([size]) => number >= size);
    if (!unit)
        return String(Math.round(number));
    const [size, label] = unit;
    const scaled = number / size;
    return label.format(scaled.toFixed(scaled >= 10 ? 0 : 1).replace(/\.0$/, ''));
}

export function costText({period, currencyCode, used, limit}) {
    const amount = value => currencyCode === 'Quota'
        ? Math.round(Number(value) || 0)
        : moneyText(value, currencyCode);
    return _('%s: %s / %s').format(period || _('This month'), amount(used), amount(limit));
}
