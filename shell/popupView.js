import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {providerDisplayName, providerKey} from '../core/config.js';
import {httpsUrl} from '../hub/address.js';
import {nextRefreshText, updatedText} from './format.js';
import {ProviderSection} from './providerSection.js';
import {stateColor} from './snapshots.js';
import {isExternalCommand} from './usageStore.js';
import {column, dot, fillWidth, iconButton, label, separator, wrappedLabel} from './widgets.js';

const {CENTER} = Clutter.ActorAlign;
const TILE_TRACK_WIDTH = 68;
const TILE_LOADING_WIDTH = 18;
const CLOCK_SECONDS = 30;

export const scrollStep = event => ({
    [Clutter.ScrollDirection.UP]: -1,
    [Clutter.ScrollDirection.LEFT]: -1,
    [Clutter.ScrollDirection.DOWN]: 1,
    [Clutter.ScrollDirection.RIGHT]: 1,
})[event.get_scroll_direction()] ?? 0;

/** The menu below the panel: a tab for each provider and the details of the active one. */
export class PopupView {
    constructor({menu, extension, settings, display, store, logos, refresh}) {
        this.settings = settings;
        this.display = display;
        this.store = store;
        this.path = extension.path;
        this._menu = menu;
        this._extension = extension;
        this._logos = logos;
        this._clockId = 0;

        menu.box.add_style_class_name('usagestat-menu');
        this._title = label('', 'usagestat-title', {x_expand: true, y_align: CENTER});
        const header = new St.BoxLayout({style_class: 'usagestat-header'});
        header.add_child(this._title);
        header.add_child(iconButton('view-refresh-symbolic', refresh));
        header.add_child(iconButton('document-edit-symbolic', () => this.openProviderPreferences(store.activeId)));
        header.add_child(iconButton('preferences-system-symbolic', () => this.openPreferences()));

        this.tabs = new St.BoxLayout({style_class: 'usagestat-provider-switcher', reactive: true});
        this.content = column('usagestat-content', {reactive: true});
        for (const actor of [this.tabs, this.content])
            actor.connect('scroll-event', (_actor, event) => this._onScroll(event));
        for (const actor of [header, this.tabs, this.content])
            menu.box.add_child(actor);
        menu.connectObject('open-state-changed',
            (_menu, isOpen) => isOpen ? this._startClock() : this._stopClock(), this);
    }

    destroy() {
        this._menu.disconnectObject(this);
        this._stopClock();
    }

    update() {
        this._title.set_text(this.store.loading ? _('Refreshing...') : _('UsageStat Bar'));
        this.tabs.destroy_all_children();
        this.content.destroy_all_children();
        this._updated = null;
        this._nextRefresh = null;
        for (const provider of this.store.tabs)
            this.tabs.add_child(this._tab(provider));
        for (const actor of this._details())
            this.content.add_child(actor);
    }

    openPreferences() {
        this._menu.close();
        this._extension.openPreferences();
    }

    openProviderPreferences(key) {
        if (key)
            this.settings.set_string('preferences-provider', key);
        this.openPreferences();
    }

    openUri(uri) {
        this._menu.close();
        // Another computer chose this address.
        if (this.store.source === 'hub' && !httpsUrl(uri))
            return;
        try {
            Gio.app_info_launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (error) {
            console.error(`UsageStat Bar: failed to open a link: ${error.message}`);
        }
    }

    _startClock() {
        this._stopClock();
        this._updateClock();
        this._clockId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CLOCK_SECONDS, () => {
            this._updateClock();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopClock() {
        if (this._clockId)
            GLib.source_remove(this._clockId);
        this._clockId = 0;
    }

    _updateClock() {
        if (!this._updated)
            return;
        this._updated.set_text(updatedText(this.store.usage.get(this.store.activeId)?.usage?.updatedAt));
        const next = nextRefreshText(this.store.lastRefreshAt, this.settings.get_int('refresh-interval'));
        this._nextRefresh.set_text(next);
        this._nextRefresh.visible = Boolean(next);
    }

    _onScroll(event) {
        const step = scrollStep(event);
        if (!step || !this.settings.get_boolean('scroll-popup-to-switch-provider'))
            return Clutter.EVENT_PROPAGATE;
        this.store.step(step);
        return Clutter.EVENT_STOP;
    }

    _tab(provider) {
        const key = providerKey(provider);
        const snapshot = this.store.usage.get(key);
        const error = this.store.errors.get(key);
        const percent = error ? 100 : this.display.usedPercent(key, snapshot);
        const isWaiting = this.store.loading && !snapshot && !error;

        const box = column('usagestat-provider-tile-box', {x_align: CENTER});
        box.add_child(this._logos.actor(provider, 22));
        box.add_child(label(providerDisplayName(provider), 'usagestat-provider-tile-label', {x_align: CENTER}));

        const color = error ? this.settings.get_string('danger-color') : this.display.colorFor(percent);
        const track = new St.BoxLayout({
            style_class: 'usagestat-provider-mini-track',
            visible: isWaiting || percent !== null,
        });
        track.add_child(new St.Widget({
            style_class: `usagestat-provider-mini-fill${isWaiting ? ' loading' : ''}`,
            style: `background-color: ${color};`,
            width: isWaiting ? TILE_LOADING_WIDTH : fillWidth(percent, TILE_TRACK_WIDTH),
        }));
        box.add_child(track);

        const state = new St.BoxLayout({style_class: 'usagestat-provider-tile-info', x_align: CENTER});
        state.add_child(dot(stateColor(snapshot, error, this.store.loading), 6));
        box.add_child(state);

        const tab = new St.Button({
            child: box,
            style_class: `usagestat-provider-tile${key === this.store.activeId ? ' active' : ''}`,
            can_focus: true,
        });
        tab.connect('clicked', () => this.store.activate(key));
        tab.connect('scroll-event', (_actor, event) => this._onScroll(event));
        return tab;
    }

    _details() {
        const {active} = this.store;
        if (!active)
            return this._emptyMessage();
        const {usage, errors} = this.store;
        if (this.store.cliMissing && !this.store.loading) {
            const message = this._message(_('usagestat CLI not found'),
                _('Install usagestat, add it to PATH, or set USAGESTAT_CLI before GNOME Shell starts.'));
            // Custom commands work without it.
            return [...message, ...this._accounts((key, account) =>
                usage.has(key) || errors.has(key) && isExternalCommand(account))];
        }
        const section = new ProviderSection(this, active);
        if (section.isWaiting)
            return [...section.waiting(), ...this._accounts(key => usage.has(key) || errors.has(key))];
        return [...section.actors([this._clock()]), ...this._accounts()];
    }

    /** The other accounts in the open tab. Each has its own credentials, so one can fail alone. */
    _accounts(isShown = () => true) {
        return this.store.accountsOf(this.store.activeId)
            .filter(account => isShown(providerKey(account), account))
            .map(account => new ProviderSection(this, account))
            .flatMap(account => [separator(), ...account.isWaiting ? account.waitingInTab() : account.actors()]);
    }

    _clock() {
        const row = new St.BoxLayout({style_class: 'usagestat-provider-meta'});
        this._updated = label('', 'usagestat-muted', {x_expand: true});
        this._nextRefresh = label('', 'usagestat-muted');
        row.add_child(this._updated);
        row.add_child(this._nextRefresh);
        this._updateClock();
        return row;
    }

    _message(title, body) {
        return [label(title, 'usagestat-message-title'), wrappedLabel(body, 'usagestat-message-body')];
    }

    _emptyMessage() {
        const {source, hub, loading} = this.store;
        if (!source)
            return [];
        if (source === 'local') {
            if (loading)
                return this._message(_('Fetching usage...'), '');
            return this._message(_('No providers enabled'),
                _('Enable providers in preferences or edit ~/.config/usagestat/config.toml.'));
        }
        return this._message(source === 'hub' ? hub.emptyText() : _('Choose a usage source'),
            _('Open preferences to choose local usage or connect to a hub.'));
    }
}
