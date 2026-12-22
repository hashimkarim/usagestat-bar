// Asks a hub for one document, trying each of its addresses.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {hubAddresses} from './address.js';
import {rememberHub} from './store.js';
import {validateHub} from './validate.js';

const CONNECT_SECONDS = 3;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_HEADER_BYTES = 65536;
const GATEWAY_ERRORS = [502, 503, 504];

const pinOf = certificate =>
    GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, new GLib.Bytes(certificate.certificate));

const unreachable = () => Object.assign(new Error('Hub unreachable'), {unreachable: true});

/** Runs one GIO operation. Any failure means this address is unreachable. */
function perform(start, end) {
    return new Promise((resolve, reject) => {
        start((source, result) => {
            try {
                resolve(end(source, result));
            } catch {
                reject(unreachable());
            }
        });
    });
}

function join(chunks, size) {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
}

/** Reads to the end, or until `done` says the bytes so far are enough. */
async function readBytes(stream, cancellable, done = () => false) {
    const chunks = [];
    let size = 0;
    while (true) {
        const bytes = await perform(
            callback => stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.read_bytes_finish(result).get_data());
        size += bytes.length;
        if (size > MAX_BYTES)
            throw new Error('Hub document exceeds 8 MiB');
        if (bytes.length)
            chunks.push(bytes);
        if (!bytes.length || done(chunks, size))
            return join(chunks, size);
    }
}

function httpRequest(uri, port, {method, path, token, body}) {
    const host = uri.get_host();
    const content = new TextEncoder().encode(body ? JSON.stringify(body) : '');
    const lines = [
        `${method} ${uri.get_path()}/v1/hub/${path} HTTP/1.1`,
        `Host: ${host.includes(':') ? `[${host}]` : host}:${port}`,
        'Connection: close',
    ];
    if (token)
        lines.push(`Authorization: Bearer ${token}`);
    if (body)
        lines.push('Content-Type: application/json', `Content-Length: ${content.length}`);
    const head = new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`);
    return join([head, content], head.length + content.length);
}

async function readHttpAnswer(stream, cancellable) {
    let start = -1, length = -1, status = 0, received = '';
    const bytes = await readBytes(stream, cancellable, (chunks, size) => {
        if (start < 0) {
            received += Array.from(chunks.at(-1), byte => String.fromCharCode(byte)).join('');
            const end = received.indexOf('\r\n\r\n');
            if (end < 0)
                return size > MAX_HEADER_BYTES;
            start = end + 4;
            const [first, ...headers] = received.slice(0, end).split('\r\n');
            status = Number(/^HTTP\/1\.[01] (\d{3})( |$)/.exec(first)?.[1]) || 0;
            const lengths = headers.map(line => /^content-length: *(\d+) *$/i.exec(line)?.[1]);
            length = Number(lengths.find(Boolean) ?? -1);
        }
        return length < 0 || size >= start + length;
    });
    if (!status || length < 0 || bytes.length < start + length)
        throw unreachable();
    return {status, bytes: bytes.subarray(start, start + length)};
}

// The hub's own listener. GLib reports certificates through signals, sometimes on
// a thread where GJS blocks every callback, so a check there can be skipped. This
// opens the connection itself and sends nothing before it has compared the pin.
async function sendPinned(url, pin, request, cancellable, connected) {
    const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
    const port = uri.get_port() > 0 ? uri.get_port() : 443;
    const client = new Gio.SocketClient({
        tls: true,
        enable_proxy: false,
        tls_validation_flags: Gio.TlsCertificateFlags.NO_FLAGS,
    });
    const connection = await perform(
        callback => client.connect_async(Gio.NetworkAddress.new(uri.get_host(), port), cancellable, callback),
        (source, result) => source.connect_finish(result));
    try {
        connected();
        const secure = connection instanceof Gio.TcpWrapperConnection ? connection.get_base_io_stream() : connection;
        const certificate = secure instanceof Gio.TlsConnection ? secure.get_peer_certificate() : null;
        if (!certificate || pinOf(certificate) !== pin)
            throw unreachable();
        const output = connection.get_output_stream();
        await perform(
            callback => output.write_all_async(httpRequest(uri, port, request), GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.write_all_finish(result));
        return await readHttpAnswer(connection.get_input_stream(), cancellable);
    } finally {
        connection.close_async(GLib.PRIORITY_DEFAULT, null, null);
    }
}

async function sendPublic(url, {method, path, token, body}, cancellable, connected) {
    const session = new Soup.Session();
    const message = Soup.Message.new(method, `${url}/v1/hub/${path}`);
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    if (token)
        message.get_request_headers().append('Authorization', `Bearer ${token}`);
    if (body) {
        const content = new TextEncoder().encode(JSON.stringify(body));
        message.set_request_body_from_bytes('application/json', new GLib.Bytes(content));
    }
    message.connect('starting', connected);
    let stream;
    try {
        stream = await perform(
            callback => session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, callback),
            (source, result) => source.send_finish(result));
        return {status: message.get_status(), bytes: await readBytes(stream, cancellable)};
    } finally {
        stream?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        session.abort();
    }
}

/** A cancellable that also stops after a number of seconds. `clear` ends both. */
function deadline(parent, seconds) {
    const cancellable = new Gio.Cancellable();
    let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
        timer = 0;
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    const stopTimer = () => {
        if (timer)
            GLib.source_remove(timer);
        timer = 0;
    };
    const parentId = parent.connect(() => {
        stopTimer();
        cancellable.cancel();
    });
    return {
        cancellable,
        stopTimer,
        clear() {
            stopTimer();
            parent.disconnect(parentId);
        },
    };
}

function parseDocument(bytes) {
    try {
        return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch {
        return null;
    }
}

/** One request to one address. Throws `unreachable` errors while another address may do better. */
async function send({url, trust}, pin, request, parent) {
    const connecting = deadline(parent, CONNECT_SECONDS);
    try {
        const {status, bytes} = trust === 'pin'
            ? await sendPinned(url, pin, request, connecting.cancellable, connecting.stopTimer)
            : await sendPublic(url, request, connecting.cancellable, connecting.stopTimer);
        if (GATEWAY_ERRORS.includes(status))
            throw unreachable();
        return {status, document: parseDocument(bytes), address: url};
    } finally {
        connecting.clear();
    }
}

const isHubAnswer = ({status, document}) =>
    Boolean(document?.schema) || typeof document?.error === 'string' || status === 401;

/** Tries the address that worked last, then the others, until a hub answers. */
export async function askHub({pin, addresses, last}, request, cancellable, timeout) {
    const ordered = [...addresses].sort((a, b) => (b.url === last) - (a.url === last));
    const limit = deadline(cancellable, timeout);
    let other = null;
    try {
        for (const address of ordered) {
            try {
                const answer = await send(address, pin, request, limit.cancellable);
                if (isHubAnswer(answer))
                    return answer;
                other ||= answer;
            } catch (error) {
                if (!error.unreachable)
                    throw error;
            }
            if (limit.cancellable.is_cancelled())
                break;
        }
    } finally {
        limit.clear();
    }
    if (other)
        return other;
    throw unreachable();
}

function checkAccess({status, document}) {
    if (status === 401)
        throw new Error('The hub removed this computer. Pair it again');
    if (document?.error === 'access_denied')
        throw new Error('This computer may not view the hub. Pair it again');
    if (status === 404 && document?.error === 'hub_disabled')
        throw new Error('The hub has no paired computers. Pair this one again');
    if (status !== 200 || !document)
        throw new Error(`No usagestat hub at this address (HTTP ${status})`);
}

export async function fetchHub(hub, cancellable = new Gio.Cancellable(), timeout = 15) {
    if (!hub?.token || /[\r\n]/.test(hub.token) || !hub.addresses.length)
        throw new Error('Pair this computer with a hub in preferences');
    const answer = await askHub(hub, {method: 'GET', path: 'snapshot', token: hub.token}, cancellable, timeout);
    checkAccess(answer);
    const document = validateHub(answer.document);
    if (document.hub.id !== hub.id)
        throw new Error('Another hub answered at this address');
    const addresses = hubAddresses(document.hub.addresses);
    try {
        await rememberHub(hub, {
            name: document.hub.name,
            last: answer.address,
            ...addresses.length && {addresses},
        });
    } catch (error) {
        // The reading is worth showing even when nothing can be saved.
        console.error(`UsageStat Bar: failed to save the hub's address: ${error.message}`);
    }
    return document;
}
