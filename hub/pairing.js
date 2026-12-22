// Exchanges a code printed by `usagestat hub pair` for a connection.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {hubAddresses, isHex} from './address.js';
import {askHub} from './client.js';
import {ownId} from './store.js';

const PREFIX = 'usagestat-pair:';
const INCOMPLETE = 'This pairing code is incomplete. Copy the whole line.';
const PAIR_ERRORS = {
    invalid_code: 'The hub does not know this pairing code. Make a new one on the hub.',
    code_used: 'This pairing code was already used. Make a new one on the hub.',
    same_machine: 'This computer has the same ID as the hub. Pair another computer.',
    code_expired: 'This pairing code has expired. Make a new one on the hub.',
    access_denied: 'This pairing code does not allow viewing. Make a new one on the hub.',
    too_many_attempts: 'Too many attempts. Wait a minute, then try again.',
    invalid_pairing: 'The hub did not understand the request. Update usagestat and UsageStat Bar.',
    hub_disabled: 'The hub does not know this pairing code. Make a new one on the hub.',
};

function randomHex(length) {
    const stream = Gio.File.new_for_path('/dev/urandom').read(null);
    try {
        return Array.from(stream.read_bytes(length, null).get_data(), byte => byte.toString(16).padStart(2, '0')).join('');
    } finally {
        stream.close(null);
    }
}

function hostName() {
    const name = GLib.get_host_name().toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-')
        .replace(/^[^a-z0-9]+/, '');
    return name.slice(0, 64) || 'bar';
}

function decodeBase64Url(text) {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    return new TextDecoder('utf-8', {fatal: true}).decode(GLib.base64_decode(padded));
}

export function parsePairingCode(text) {
    const compact = text.replace(/\s+/g, '');
    if (!compact.startsWith(PREFIX))
        throw new Error('This is not a pairing code. Run “usagestat hub pair” on the hub to get one.');
    let code;
    try {
        code = JSON.parse(decodeBase64Url(compact.slice(PREFIX.length)));
    } catch {
        throw new Error(INCOMPLETE);
    }
    if (code?.v > 1)
        throw new Error('This hub is newer than UsageStat Bar. Update UsageStat Bar.');
    const addresses = hubAddresses(code?.addresses);
    if (code?.v !== 1 || !isHex(code.secret, 32) || !isHex(code.pin, 64) || !addresses.length)
        throw new Error(INCOMPLETE);
    return {secret: code.secret, pin: code.pin, addresses};
}

/** Trying again with the same attempt is safe if an answer was lost. */
export const pairingAttempt = text => ({...parsePairingCode(text), token: randomHex(32)});

function explainUnreachable(error, addresses) {
    if (!error.unreachable)
        return error;
    const hosts = addresses.map(({url}) => url.replace(/^https?:\/\//, '')).join(' or ');
    return new Error(`Cannot reach the hub at ${hosts}. Both computers must share a network or VPN, `
        + 'and a firewall on the hub must allow the port. A code older than 10 minutes no longer works.');
}

function checkAnswer({status, document}) {
    if (PAIR_ERRORS[document?.error])
        throw new Error(PAIR_ERRORS[document.error]);
    if (status !== 200 || !document)
        throw new Error(`No usagestat hub at this address (HTTP ${status})`);
    if (document.schema !== 'usagestat.hub-paired.v1')
        throw new Error('The hub uses another version of pairing. Update usagestat and UsageStat Bar.');
    if (!isHex(document.hub?.id, 32) || !document.hub.name || !Array.isArray(document.access))
        throw new Error('Malformed answer from the hub');
    if (!document.access.includes('read'))
        throw new Error(PAIR_ERRORS.access_denied);
}

/** Returns the connection. Saves nothing but this computer's ID. */
export async function pairHub(attempt, cancellable = new Gio.Cancellable(), timeout = 15) {
    const {secret, token, pin, addresses} = attempt;
    const request = {
        method: 'POST',
        path: 'pair',
        body: {
            schema: 'usagestat.hub-pair.v1',
            secret,
            token,
            access: ['read'],
            peer: {id: await ownId(() => randomHex(16)), name: hostName(), kind: 'bar'},
        },
    };
    let answer;
    try {
        answer = await askHub({pin, addresses}, request, cancellable, timeout);
    } catch (error) {
        throw explainUnreachable(error, addresses);
    }
    checkAnswer(answer);
    const {hub} = answer.document;
    const known = hubAddresses(hub.addresses);
    return {id: hub.id, name: hub.name, token, pin, addresses: known.length ? known : addresses, last: answer.address};
}
