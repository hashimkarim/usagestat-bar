import GLib from 'gi://GLib';

const LOOPBACK = ['127.0.0.1', '::1'];

export const isHex = (value, length) =>
    typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);

export const httpsUrl = url => /^https:\/\//i.test(url || '') ? url : '';

export function hubAddress(value) {
    try {
        const uri = GLib.Uri.parse(value.trim(), GLib.UriFlags.NONE);
        const plain = uri.get_userinfo() === null && uri.get_query() === null && uri.get_fragment() === null;
        const trusted = uri.get_scheme() === 'https'
            || uri.get_scheme() === 'http' && LOOPBACK.includes(uri.get_host());
        if (!uri.get_host() || !plain || !trusted)
            throw new Error();
        return uri.to_string().replace(/\/+$/, '');
    } catch {
        throw new Error('A hub address must use HTTPS (HTTP is allowed only on loopback).');
    }
}

/** Unusable addresses are dropped: a newer hub may list a kind this version does not know. */
export function hubAddresses(list) {
    const usable = [];
    for (const item of Array.isArray(list) ? list : []) {
        try {
            const url = hubAddress(item.url);
            if (item.trust === 'ca' || item.trust === 'pin' && url.startsWith('https://'))
                usable.push({url, trust: item.trust});
        } catch {
            continue;
        }
    }
    return usable;
}
