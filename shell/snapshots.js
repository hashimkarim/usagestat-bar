// Answers questions about one provider's latest reading.
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {providerBaseId} from '../core/config.js';
import {PROVIDER_DASHBOARD_URLS} from '../core/providerMetadata.js';

const STATE_COLORS = {working: '#33d17a', waiting: '#f6d32d', failed: '#ff5f57'};
const SETUP_HINTS = ['not configured', 'missing', 'api key', 'cookie', 'auth'];
const T3_CHAT_SETUP_HINTS = ['not configured', 'cookie', 'curl', 'vercel', 'challenge'];

/** The error inside a reading, or an empty string. */
export function snapshotError(snapshot) {
    if (snapshot?.hub)
        return snapshot.error;
    if (snapshot?.source !== 'error')
        return '';
    const badge = (snapshot.usage?.badges || []).find(({label, color}) =>
        label?.toLowerCase() === 'error' || color?.toLowerCase() === 'red');
    return [badge?.label, badge?.text].filter(Boolean).join(': ') || _('Provider returned an error.');
}

function providerState(snapshot, error, loading) {
    if (error || snapshotError(snapshot))
        return 'failed';
    if (!snapshot)
        return loading ? 'waiting' : 'working';
    const {indicator = 'none'} = snapshot.status ?? {};
    if (indicator === 'none' || indicator === 'unknown')
        return 'working';
    return indicator === 'minor' ? 'waiting' : 'failed';
}

export const stateColor = (snapshot, error, loading) => STATE_COLORS[providerState(snapshot, error, loading)];

export function dashboardUrl(snapshot, provider, manifest) {
    const sources = [snapshot, snapshot?.usage, provider, provider.settings];
    const urls = sources.flatMap(source => [source?.dashboardUrl, source?.usageDashboardUrl]);
    return [...urls, manifest?.usageDashboardUrl, manifest?.dashboardUrl]
        .find(Boolean) ?? PROVIDER_DASHBOARD_URLS[providerBaseId(provider)] ?? '';
}

/** Whether opening the provider's settings is likely to fix an error. */
export function needsSetup(provider, error) {
    const message = error.toLowerCase();
    const hints = providerBaseId(provider) === 't3chat' ? T3_CHAT_SETUP_HINTS : SETUP_HINTS;
    return hints.some(hint => message.includes(hint));
}

export function setupText(provider) {
    if (providerBaseId(provider) === 't3chat') {
        return _('Open setup, paste the full browser cURL capture into "Cookie header or full cURL", then refresh. ' +
            'Use the T3 getCustomerData request from DevTools.');
    }
    return _('Open provider setup and add the required credentials or source settings.');
}

export const plainError = error => error.replace(/^error:\s*/i, '').replace(/\s+/g, ' ').trim();
