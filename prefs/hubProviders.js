import {hubEntries, hubProvider, watchHubFiles} from '../hub/store.js';

/**
 * The providers of the paired hub. Preferences run in their own process on
 * GNOME, so they come from the list the bar saved. Each has its limits as
 * `windows`. `changed(providers)` is called when they are read and when the bar
 * saves others. Returns a function that stops watching.
 */
export function watchHubProviders(changed) {
    let isWatching = true;
    let newest = null;
    const load = async () => {
        if (!isWatching)
            return;
        const reading = hubEntries();
        newest = reading;
        const entries = await reading;
        // A newer reading may have finished first.
        if (isWatching && reading === newest)
            changed(entries.map(entry => ({...hubProvider(entry), windows: entry.windows})));
    };
    const {ready, stop} = watchHubFiles(['hubs', 'hub-entries'], load);
    ready.then(load);
    return () => {
        isWatching = false;
        stop();
    };
}
