// Counts the main-loop sources that code under test adds and has not removed.
import GLib from 'gi://GLib';

export function trackSources() {
    const live = new Set();
    const originals = {};
    const replace = (name, make) => {
        originals[name] = GLib[name];
        GLib[name] = make(originals[name]);
    };
    for (const name of ['timeout_add', 'timeout_add_seconds', 'idle_add']) {
        replace(name, add => (...args) => {
            const callback = args.pop();
            const id = add(...args, () => {
                const again = callback();
                if (!again)
                    live.delete(id);
                return again;
            });
            live.add(id);
            return id;
        });
    }
    replace('source_remove', remove => id => {
        live.delete(id);
        return remove(id);
    });
    return {live, restore: () => Object.assign(GLib, originals)};
}
