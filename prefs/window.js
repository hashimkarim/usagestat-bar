import Gtk from 'gi://Gtk?version=4.0';
import '../core/bundledIcons.js';
import {selectedSource} from '../core/localSetup.js';
import {AppearancePage} from './appearancePage.js';
import {BehaviourPage} from './behaviourPage.js';
import {HubProvidersPage} from './hubProvidersPage.js';
import {setTranslator} from './i18n.js';
import {ProvidersPage} from './providersPage.js';
import {SourcePage} from './sourcePage.js';
import {ToolsPage} from './toolsPage.js';

/** The pages for a usage source. Until one is chosen, nothing local may be read. */
function sourcePages(source, settings, host) {
    if (source === 'setup')
        return [];
    const providers = source === 'hub' ? new HubProvidersPage(settings) : new ProvidersPage(settings);
    const behaviour = new BehaviourPage(settings, host, () => providers.reload({isRescan: true}));
    const pages = [behaviour, new AppearancePage(settings, host), ...host.extraPages, providers];
    return source === 'local' ? [...pages, new ToolsPage(settings)] : pages;
}

/**
 * Fills the window of GNOME's extension settings and of the desktop app.
 *
 * `gettext` translates a text. `desktopPlacement` means another desktop places
 * the widget, `desktopActions` are its rows about that, `trayOnly` means there
 * is only a tray icon, and `extraPages` are the pages only the app has.
 */
export function fillPreferencesWindow(window, settings, options = {}) {
    const host = {desktopPlacement: false, desktopActions: [], trayOnly: false, extraPages: [], ...options};
    setTranslator(host.gettext ?? (text => text));
    if (host.desktopPlacement)
        Gtk.Settings.get_for_display(window.get_display()).gtk_icon_theme_name = 'Adwaita';
    window.set_default_size(760, 760);

    const hasTarget = settings.get_string('preferences-provider') !== '';
    const sourcePage = new SourcePage(settings);
    const keptPages = [sourcePage, ...host.extraPages];
    let source = null;
    let pages = [];

    const build = () => {
        source = selectedSource(settings);
        for (const page of pages)
            window.remove(page);
        for (const page of pages.filter(old => !keptPages.includes(old)))
            page.close();
        pages = sourcePages(source, settings, host);
        // Existing local users keep opening on their usual first page.
        if (source === 'local')
            pages.push(sourcePage);
        else
            pages.unshift(sourcePage);
        for (const page of pages)
            window.add(page);
    };
    build();
    for (const key of ['usage-source', 'source-selected']) {
        sourcePage.listen(settings, `changed::${key}`, () => {
            if (selectedSource(settings) === source)
                return;
            build();
            window.set_visible_page(sourcePage);
        });
    }
    window.connect('close-request', () => {
        for (const page of new Set([...pages, ...keptPages]))
            page.close();
        return false;
    });
    const providers = pages.find(page => page instanceof ProvidersPage || page instanceof HubProvidersPage);
    if (hasTarget && providers)
        window.set_visible_page(providers);
}
