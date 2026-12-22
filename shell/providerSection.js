import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {providerDisplayName, providerKey} from '../core/config.js';
import {hubNotes} from '../hub/readings.js';
import {clampPercent, compactNumber, costText, durationText, moneyText, resetText} from './format.js';
import {STALE_OPACITY} from './panelView.js';
import {dashboardUrl, needsSetup, plainError, setupText, snapshotError, stateColor} from './snapshots.js';
import {badgeLines, costLabel, costWindow, limitWindows, textLines} from './usageWindows.js';
import {actionButton, button, column, dot, fillWidth, label, pieChart, separator, wrappedLabel} from './widgets.js';

const {CENTER} = Clutter.ActorAlign;
const TRACK_WIDTH = 390;
const LOADING_FILL_WIDTH = 54;

/**
 * Everything the popup says about one provider or account.
 * `popup` holds the shared objects and actions, see PopupView.
 */
export class ProviderSection {
    constructor(popup, provider) {
        this._popup = popup;
        this._settings = popup.settings;
        this._display = popup.display;
        this._store = popup.store;
        this._provider = provider;
        this._key = providerKey(provider);
        this._snapshot = popup.store.usage.get(this._key);
        this._error = popup.store.errors.get(this._key);
    }

    /** Neither usage nor an error has arrived yet. */
    get isWaiting() {
        return !this._error && !this._snapshot;
    }

    /** `belowHeading` goes between the provider's name and its account. A heading with it ends in a line. */
    actors(belowHeading = []) {
        const detail = this._detail();
        const heading = [this._heading(), ...belowHeading, ...detail];
        if (belowHeading.length)
            heading.push(separator());
        if (this._error)
            return [...heading, ...this._problem(this._error)];

        const problem = snapshotError(this._snapshot);
        const messages = [...this._hubMessages(), ...problem ? this._problem(problem) : []];
        // A hub keeps the last numbers next to an error.
        if (problem && !this._snapshot.hub)
            return [...heading, ...messages];
        const usage = this._usage();
        if (this._snapshot.stale)
            usage.forEach(actor => actor.set_opacity(STALE_OPACITY));
        return [...heading, ...messages, ...usage];
    }

    _isVisible(id) {
        return this._display.isWindowVisible(this._key, id);
    }

    _heading() {
        const {usage = {}, version, source} = this._snapshot ?? {};
        const name = new St.BoxLayout({x_expand: true});
        const state = dot(stateColor(this._snapshot, this._error, this._store.loading), 9);
        state.set_style(`${state.get_style()} margin-right: 6px;`);
        name.add_child(state);
        name.add_child(label([providerDisplayName(this._provider), version].filter(Boolean).join(' '),
            'usagestat-provider-heading', {y_align: CENTER}));
        const peakHours = (usage.badges || []).find(badge => badge.label === 'Peak Hours')?.text;
        for (const text of [usage.plan || usage.loginMethod, source, peakHours].filter(Boolean))
            name.add_child(label(text, 'usagestat-chip', {y_align: CENTER}));

        const heading = new St.BoxLayout({style_class: 'usagestat-provider-heading-box'});
        heading.add_child(name);
        for (const link of this._links())
            heading.add_child(link);
        return heading;
    }

    _links() {
        const manifest = this._store.manifest(this._provider);
        const dashboard = dashboardUrl(this._snapshot, this._provider, manifest);
        const statusPage = this._snapshot?.statusPageUrl || manifest?.statusPageUrl;
        const links = [];
        if (dashboard && this._settings.get_boolean('show-dashboard-link'))
            links.push(this._link(this._dashboardIcon(), dashboard));
        if (statusPage && this._settings.get_boolean('show-status-link')) {
            const icon = Gio.File.new_for_path(`${this._popup.path}/assets/status-icons/uptimekit-light.svg`);
            links.push(this._link(new St.Icon({gicon: Gio.FileIcon.new(icon), icon_size: 16, y_align: CENTER}), statusPage));
        }
        return links;
    }

    _link(icon, uri) {
        return button(icon, 'usagestat-icon-button', () => this._popup.openUri(uri));
    }

    _dashboardIcon() {
        const percent = this._display.usedPercent(this._key, this._snapshot);
        if (percent === null)
            return new St.Icon({icon_name: 'web-browser-symbolic', icon_size: 16, y_align: CENTER});
        return pieChart(percent, 16, this._display.neutralColor);
    }

    _detail() {
        const {usage = {}, status} = this._snapshot ?? {};
        const parts = [usage.accountEmail, usage.accountOrganization, status?.description].filter(Boolean);
        return parts.length ? [label(parts.join('  |  '), 'usagestat-detail')] : [];
    }

    waiting() {
        const name = providerDisplayName(this._provider);
        if (!this._store.loading) {
            return [
                label(name, 'usagestat-message-title'),
                wrappedLabel(_('No usage fetched yet.'), 'usagestat-message-body'),
            ];
        }
        const status = new St.BoxLayout({style_class: 'usagestat-provider-meta'});
        status.add_child(label(_('Fetching usage...'), 'usagestat-muted', {x_expand: true}));
        status.add_child(new St.Icon({
            icon_name: 'process-working-symbolic',
            icon_size: 14,
            style_class: 'usagestat-loading-icon',
        }));
        const placeholders = [_('Session'), _('Weekly'), _('Extra usage')].map(title => {
            const track = this._track('usagestat-track loading', 'usagestat-track-fill loading', LOADING_FILL_WIDTH);
            return this._window(title, track, label(_('Loading...'), 'usagestat-muted'));
        });
        return [label(name, 'usagestat-provider-heading'), status, separator(), ...placeholders];
    }

    /** The same for an account below another one: a line instead of placeholders. */
    waitingInTab() {
        return [
            label(providerDisplayName(this._provider), 'usagestat-provider-heading'),
            label(this._store.loading ? _('Fetching usage...') : _('No usage fetched yet.'), 'usagestat-muted'),
        ];
    }

    _hubMessages() {
        if (!this._snapshot.hub)
            return [];
        const connection = this._store.hub.connectionText();
        return [
            ...connection ? [wrappedLabel(connection, 'usagestat-hub-warning')] : [],
            ...hubNotes(this._snapshot).map(note => wrappedLabel(note, 'usagestat-muted')),
        ];
    }

    _problem(error) {
        // A hub's logins cannot be set up from this computer.
        if (this._store.source === 'hub' || !needsSetup(this._provider, error))
            return [wrappedLabel(error, 'usagestat-message-body')];
        const actions = new St.BoxLayout({style_class: 'usagestat-action-row'});
        actions.add_child(actionButton(_('Open Setup'), 'document-edit-symbolic',
            () => this._popup.openProviderPreferences(this._key)));
        return [
            label(_('%s setup required').format(providerDisplayName(this._provider)), 'usagestat-message-title danger'),
            wrappedLabel(setupText(this._provider), 'usagestat-message-body'),
            wrappedLabel(plainError(error), 'usagestat-error-detail'),
            actions,
        ];
    }

    _usage() {
        const {usage = {}, credits, openaiDashboard, pace} = this._snapshot;
        const actors = limitWindows(usage)
            .filter(({id}) => this._isVisible(id))
            .map(({label: title, window}) => this._limit(title, window));
        if (costWindow(usage.providerCost) && this._isVisible('extraUsage'))
            actors.push(this._extraUsage(usage.providerCost));
        if (pace?.stage && this._settings.get_boolean('show-pace'))
            actors.push(this._pace(pace));
        for (const {id, text} of [...badgeLines(usage), ...textLines(usage)]) {
            if (this._isVisible(id))
                actors.push(label(text, 'usagestat-credits'));
        }
        const costs = (usage.costSummary?.lines || []).filter(line => line?.label);
        if (costs.length && this._isVisible('costSummary'))
            actors.push(this._costs(costs, usage.costSummary.currency));
        if (credits?.remaining !== undefined && this._isVisible('credits'))
            actors.push(label(_('Credits: %s left').format(credits.remaining), 'usagestat-credits'));
        const codeReview = openaiDashboard?.codeReviewRemainingPercent;
        if (codeReview !== undefined && this._isVisible('codeReview'))
            actors.push(label(_('Code review: %s%% left').format(Math.round(codeReview)), 'usagestat-credits'));
        return actors;
    }

    _track(styleClass, fillClass, width, style = null) {
        const track = new St.BoxLayout({style_class: styleClass});
        track.add_child(new St.Widget({style_class: fillClass, style, width}));
        return track;
    }

    _window(title, ...actors) {
        const box = column('usagestat-window');
        for (const actor of [label(title, 'usagestat-window-title'), ...actors])
            box.add_child(actor);
        return box;
    }

    _meteredWindow(title, window, text, note) {
        const color = this._display.colorFor(clampPercent(window.usedPercent));
        const track = this._track('usagestat-track', 'usagestat-track-fill',
            fillWidth(this._display.shownPercent(window), TRACK_WIDTH), `background-color: ${color};`);
        const footer = new St.BoxLayout();
        footer.add_child(label(text, 'usagestat-window-percent', {x_expand: true}));
        footer.add_child(label(note, 'usagestat-muted'));
        return this._window(title, track, footer);
    }

    _limit(title, window) {
        const percent = this._display.percentText(this._display.shownPercent(window));
        return this._meteredWindow(title, window, percent, resetText(window, this._settings.get_string('reset-time-format')));
    }

    _extraUsage(cost) {
        const window = costWindow(cost);
        const used = _('%s%% used').format(Math.round(window.usedPercent));
        return this._meteredWindow(costLabel(cost), window, costText(cost), used);
    }

    _pace({stage, deltaPercent, willLastToReset, etaSeconds}) {
        const good = '#33d17a';
        const accent = this._display.accentColor;
        const warning = this._settings.get_string('warning-color');
        const danger = this._settings.get_string('danger-color');
        const [text, color] = {
            well_under: [_('Well under pace'), good],
            under: [_('Under pace'), good],
            slightly_under: [_('Slightly under pace'), accent],
            on_track: [_('On track'), accent],
            slightly_over: [_('Slightly over pace'), warning],
            over: [_('Over pace'), danger],
            well_over: [_('Well over pace'), danger],
        }[stage] ?? [stage, accent];

        const row = new St.BoxLayout({style_class: 'usagestat-window'});
        const add = (value, styleClass, params = {}) => row.add_child(label(value, styleClass, {y_align: CENTER, ...params}));
        add(_('Pace:'), 'usagestat-muted');
        add(` ${text}`, null, {style: `color: ${color};`});
        const delta = Number(deltaPercent);
        if (Number.isFinite(delta) && stage !== 'on_track')
            add(`  ${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}%`, 'usagestat-muted');
        if (!willLastToReset && Number(etaSeconds) > 0)
            add(_(' · runs out in %s').format(durationText(Math.round(Number(etaSeconds)))), 'usagestat-danger');
        return row;
    }

    _costs(lines, currency) {
        const box = column('usagestat-cost');
        box.add_child(label(_('Cost'), 'usagestat-window-title'));
        for (const line of lines) {
            const cost = (line.costKnown === false ? '≥ ' : '') + moneyText(line.cost, line.currency || currency);
            const tokens = (line.tokensKnown === false ? '≥ ' : '') + compactNumber(line.tokens);
            const row = new St.BoxLayout({style_class: 'usagestat-cost-row'});
            row.add_child(label(line.label, 'usagestat-muted', {x_expand: true}));
            row.add_child(label(_('%s · %s tokens').format(cost, tokens), 'usagestat-credits'));
            box.add_child(row);
        }
        return box;
    }
}
