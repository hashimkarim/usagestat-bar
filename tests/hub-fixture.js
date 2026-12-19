// A local hub that serves the contract's example, moved to the current time.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const path = GLib.filename_from_uri(import.meta.url)[0].replace(/[^/]*$/, 'fixtures/hub/snapshot.json');
export const fixture = () => JSON.parse(new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]));

export function liveFixture(now = Date.now()) {
    const document = fixture();
    const shift = now - Date.parse(document.generatedAt);
    const move = value => value ? new Date(Date.parse(value) + shift).toISOString() : value;
    document.generatedAt = move(document.generatedAt);
    for (const machine of document.machines) machine.lastReportAt = move(machine.lastReportAt);
    for (const {snapshot} of document.providers) {
        snapshot.fetchedAt = move(snapshot.fetchedAt);
        for (const metric of snapshot.metrics) if (metric.resetsAt) metric.resetsAt = move(metric.resetsAt);
    }
    const days = Math.floor(now / 86400000) - Math.floor((now - shift) / 86400000);
    for (const cost of Object.values(document.costs))
        for (const day of cost.daily) day.date = new Date(Date.parse(day.date) + days * 86400000).toISOString().slice(0, 10);
    return document;
}

export function startHub({certificate = null} = {}) {
    const hub = {calls: 0, tokens: [], status: 200, body: liveFixture(), headers: {}, held: [], hold: false};
    const server = new Soup.Server(certificate ? {tls_certificate: certificate} : {});
    server.add_handler(null, (_server, message, requestPath) => {
        hub.calls++;
        hub.path = requestPath;
        hub.method = message.get_method();
        hub.tokens.push(message.get_request_headers().get_one('Authorization'));
        message.set_status(hub.status, null);
        for (const [name, value] of Object.entries(hub.headers)) message.get_response_headers().append(name, value);
        const body = typeof hub.body === 'string' ? hub.body : JSON.stringify(hub.body);
        message.set_response('application/json', Soup.MemoryUse.COPY, body);
        if (hub.hold) { message.pause(); hub.held.push(message); }
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY | (certificate ? Soup.ServerListenOptions.HTTPS : 0));
    hub.address = server.get_uris()[0].to_string().replace(/\/$/, '');
    hub.release = () => { hub.hold = false; for (const message of hub.held.splice(0)) message.unpause(); };
    hub.close = () => server.disconnect();
    return hub;
}
