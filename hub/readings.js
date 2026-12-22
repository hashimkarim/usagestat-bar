// Turns a hub document into the snapshots the panel and popup show.
import {normalizeBackendSnapshot, normalizeCostSummary} from '../core/cli.js';
import {httpsUrl} from './address.js';

const STALE_MS = 20 * 60 * 1000;

// States that describe the account rather than a failure to read it.
const STATE_NOTES = {
    'no-data': 'This account has no usage yet',
    unsupported: 'This provider does not report usage',
};
const STATE_ERRORS = {
    'missing-auth': 'Sign in on the hub or reporting machine',
    'credential-denied': 'The hub or reporting machine was denied access to the saved login',
    'credential-unavailable': 'The saved login is unavailable on the hub or reporting machine',
    'credential-account-mismatch': 'The saved login belongs to another account',
    'credential-malformed': 'The saved login on the hub or reporting machine is damaged',
    'timed-out': 'The provider did not answer in time',
    failed: 'The hub could not read this provider',
};

/** A missing or unknown state counts as ready. */
export const hubState = state => ({error: STATE_ERRORS[state] || '', note: STATE_NOTES[state] || ''});

export function ageText(value, now = Date.now()) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
    if (minutes < 1)
        return 'just now';
    if (minutes < 60)
        return `${minutes}m ago`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

// The state already says what went wrong; keep only the provider's own words.
function withoutState(badge, state) {
    const prefix = `${state}: `;
    return badge.text?.startsWith(prefix) ? {...badge, text: badge.text.slice(prefix.length)} : badge;
}

function reading(entry, document, machineNames, now) {
    const {providerId, snapshot: raw} = entry;
    const stale = entry.stale || now - Date.parse(raw.fetchedAt) > STALE_MS;
    const snapshot = {
        ...normalizeBackendSnapshot(raw, providerId, {hub: true, now}),
        ...hubState(raw.state),
        hub: true,
        stale,
        machines: entry.machines.map(id => machineNames.get(id) || id),
        dashboardUrl: httpsUrl(entry.usageDashboardUrl),
        statusPageUrl: httpsUrl(entry.statusPageUrl),
    };
    if (snapshot.source === 'error')
        snapshot.source = null;
    snapshot.usage.badges = snapshot.usage.badges.map(badge => withoutState(badge, raw.state));
    snapshot.usage.costSummary = normalizeCostSummary(document.costs[providerId], {hub: true, now});
    return {...entry, stale, snapshot};
}

export function hubReadings(document, now = Date.now()) {
    const machineNames = new Map(document.machines.map(({id, name}) => [id, name]));
    return document.providers.map(entry => reading(entry, document, machineNames, now));
}

/** What a popup says about one reading besides its numbers. */
export function hubNotes({note, stale, fetchedAt, resetWindows, machines}) {
    return [
        note,
        stale ? `Old reading, from ${ageText(fetchedAt)}` : '',
        resetWindows.length ? `${resetWindows.join(', ')} reset; waiting for a new reading` : '',
        machines.length ? `From ${machines.join(', ')}` : '',
    ].filter(Boolean);
}
