// Picks the limits, costs and other lines out of one provider's usage.
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {clampPercent} from './format.js';

const TIERS = ['primary', 'secondary', 'tertiary', 'quaternary'];
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
const WEEK_MINUTES = 7 * DAY_MINUTES;

function windowLabel(id, {label, windowMinutes, windowSeconds}) {
    if (label)
        return label;
    const minutes = windowMinutes || (windowSeconds || 0) / 60;
    if (minutes >= WEEK_MINUTES)
        return _('Weekly');
    if (minutes >= DAY_MINUTES)
        return _('%sd').format(Math.round(minutes / DAY_MINUTES));
    if (minutes >= HOUR_MINUTES)
        return _('%sh').format(Math.round(minutes / HOUR_MINUTES));
    return id.charAt(0).toUpperCase() + id.slice(1);
}

const hasUsage = window => window?.usedPercent !== undefined;

function tierWindows(usage) {
    return TIERS.filter(tier => hasUsage(usage[tier])).map(tier => {
        const window = usage[tier];
        return {id: window.id || tier, label: windowLabel(tier, window), window};
    });
}

/** Every limit a provider reports, as {id, label, window}. */
export function limitWindows(usage) {
    const extra = (usage.extraRateWindows || []).filter(({window}) => hasUsage(window)).map(({id, title, window}) => {
        const windowId = id || title || 'extra';
        return {id: windowId, label: title || windowLabel(windowId, window), window};
    });
    return [...tierWindows(usage), ...extra];
}

/** Spending against a budget, seen as another limit. */
export function costWindow(cost) {
    const limit = Number(cost?.limit);
    if (!(limit > 0))
        return null;
    return {
        usedPercent: clampPercent((Number(cost.used) || 0) / limit * 100),
        resetsAt: cost.resetsAt,
        resetDescription: cost.period || null,
    };
}

export const costLabel = cost => cost.currencyCode === 'Quota' ? _('Quota usage') : _('Extra usage');

const line = (type, label, value) => ({
    id: `${type}:${String(label || value).trim()}`,
    label: label || value,
    text: [label, value].filter(Boolean).join(': '),
});

export const badgeLines = usage => (usage.badges || []).map(({label, text}) => line('badge', label, text))
    .filter(({text}) => text);

export const textLines = usage => (usage.extraTextLines || []).map(({label, value}) => line('text', label, value))
    .filter(({text}) => text);

function hasCosts(summary) {
    return (summary?.lines || []).some(({costKnown, cost, tokens}) =>
        costKnown !== undefined || Number(cost) > 0 || Number(tokens) > 0);
}

/** Labels, by ID, of everything the preferences can show or hide for a provider. */
export function windowLabels({usage, credits, openaiDashboard}) {
    const labels = new Map(limitWindows(usage).map(({id, label}) => [id, label]));
    if (costWindow(usage.providerCost))
        labels.set('extraUsage', costLabel(usage.providerCost));
    if (hasCosts(usage.costSummary))
        labels.set('costSummary', _('Cost'));
    if (credits?.remaining !== undefined)
        labels.set('credits', _('Credits'));
    if (openaiDashboard?.codeReviewRemainingPercent !== undefined)
        labels.set('codeReview', _('Code review'));
    for (const {id, label} of [...textLines(usage), ...badgeLines(usage)])
        labels.set(id, label);
    return Object.fromEntries(labels);
}

/** Every window the panel can draw as a bar. `isVisible(id)` tells which are not hidden. */
export function panelWindows(usage, isVisible) {
    const windows = limitWindows(usage).filter(({id}) => isVisible(id)).map(({window}) => window);
    const cost = isVisible('extraUsage') ? costWindow(usage.providerCost) : null;
    return cost ? [...windows, cost] : windows;
}

// Extra usage once the main limit is used up, otherwise the average of the limits.
function automaticWindow(usage, isVisible) {
    if (usage.primary?.usedPercent >= 100 && isVisible('extraUsage')) {
        const cost = costWindow(usage.providerCost);
        if (cost)
            return cost;
    }
    const used = tierWindows(usage).filter(({id}) => isVisible(id))
        .map(({window}) => clampPercent(window.usedPercent));
    if (!used.length)
        return null;
    return {usedPercent: used.reduce((sum, percent) => sum + percent, 0) / used.length};
}

/** The one window that stands for a provider: the chosen one, or the automatic choice. */
export function mainWindow(usage, choice, isVisible) {
    if (choice === 'auto' || !isVisible(choice))
        return automaticWindow(usage, isVisible);
    if (choice === 'extraUsage')
        return costWindow(usage.providerCost) || usage.primary || usage.secondary || null;

    const chosen = limitWindows(usage).find(({id}) => id === choice);
    if (chosen)
        return chosen.window;
    // A choice may name a tier whose window has an ID of its own.
    const tier = TIERS.includes(choice) ? usage[choice] : null;
    if (hasUsage(tier) && isVisible(tier.id || choice))
        return tier;
    // A chosen limit that just reset must not be replaced by another one.
    if (usage.resetWindows?.length && !TIERS.includes(choice))
        return null;
    return automaticWindow(usage, isVisible);
}
