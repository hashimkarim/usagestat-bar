import {isHex} from './address.js';

const isText = value => typeof value === 'string' && value.length > 0;
const isDate = value => isText(value) && Number.isFinite(Date.parse(value));

function checkVersion(document) {
    if (document.schema === 'usagestat.hub.v1')
        return;
    const version = Number(/^usagestat\.hub\.v(\d+)$/.exec(document.schema)?.[1]);
    if (!version)
        throw new Error('No usagestat hub at this address (HTTP 200)');
    throw new Error(version > 1
        ? 'This hub is newer than UsageStat Bar. Update UsageStat Bar.'
        : 'This hub is too old. Update usagestat on the hub.');
}

function checkWindows(metrics) {
    const ids = new Set();
    for (const metric of metrics) {
        if (!metric || typeof metric.type !== 'string')
            throw new Error('Malformed hub metric');
        if (metric.type !== 'progress')
            continue;
        if (!isText(metric.id) || ids.has(metric.id)
            || !Number.isFinite(metric.used) || !Number.isFinite(metric.limit))
            throw new Error('Malformed hub window');
        ids.add(metric.id);
    }
}

function checkProvider(provider) {
    const snapshot = provider?.snapshot;
    if (!isText(provider?.key) || !isText(provider.providerId) || !isText(provider.displayName)
        || !Array.isArray(provider.machines) || typeof provider.stale !== 'boolean'
        || snapshot?.providerId !== provider.providerId
        || (snapshot.state != null && !isText(snapshot.state)) || !isDate(snapshot.fetchedAt)
        || !Array.isArray(snapshot.metrics) || !Array.isArray(snapshot.resetWindows))
        throw new Error('Malformed hub provider');
    checkWindows(snapshot.metrics);
}

export function validateHub(document) {
    if (!document || typeof document !== 'object')
        throw new Error('Malformed hub document');
    checkVersion(document);
    const {hub, costs} = document;
    if (!isDate(document.generatedAt) || !isHex(hub?.id, 32) || !isText(hub.name) || !isText(hub.version)
        || !Array.isArray(document.machines) || !Array.isArray(document.providers)
        || !costs || typeof costs !== 'object' || Array.isArray(costs))
        throw new Error('Malformed hub document');

    const keys = new Set();
    for (const provider of document.providers) {
        checkProvider(provider);
        if (keys.has(provider.key))
            throw new Error('Malformed hub provider');
        keys.add(provider.key);
    }
    return document;
}
