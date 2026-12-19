// Helpers for GTK checks that run inside the hub GNOME session.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const request = `${GLib.getenv('USAGESTAT_TEST_OUTPUT_DIR')}/screenshot-request`;
export const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));
export async function until(predicate, name) {
    for (let n = 0; n < 100; n++) { if (predicate()) return; await pause(100); }
    throw new Error(`Timed out: ${name}`);
}
export async function ask(command, value) {
    await pause(500);
    GLib.file_set_contents(request, `${command} ${value}`);
    await until(() => !Gio.File.new_for_path(request).query_exists(null), `${command} ${value}`);
}
export const all = root => {
    const result = [root];
    for (let child = root.get_first_child?.(); child; child = child.get_next_sibling()) result.push(...all(child));
    return result;
};
export function run(app, action) {
    let failed = false;
    app.connect('activate', () => {
        app.hold();
        action().catch(error => { failed = true; print(`${error.message}\n${error.stack}`); }).finally(() => app.quit());
    });
    app.run([]);
    System.exit(failed ? 1 : 0);
}
