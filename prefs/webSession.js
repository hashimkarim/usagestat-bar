// Browser sessions: signing in, importing cookies and explaining how to copy a request.
import {runAsync} from '../core/cli.js';
import {isInUse, providerBaseId, providerDisplayName, providerKey} from '../core/config.js';
import {PROVIDER_DASHBOARD_URLS} from '../core/providerMetadata.js';
import {firstLine, runChecked, usagestatArgv} from './command.js';
import {_} from './i18n.js';

// Where to sign in. Most dashboards ask for it themselves.
const LOGIN_URLS = {
    ...PROVIDER_DASHBOARD_URLS,
    claude: 'https://claude.ai/',
    codex: 'https://chatgpt.com/',
};

const parseFirst = text => [JSON.parse(text)].flat()[0];

/** The first text that says why an import failed. */
function importMessage(result, stderr) {
    const error = result?.error;
    const texts = [result?.message, result?.details, error?.message, error?.details, error, error?.code, stderr];
    return texts.find(text => typeof text === 'string' && text.trim())?.trim() ?? _('No browser cookies found.');
}

/** The browser session of one provider. */
export class WebSession {
    constructor(page, settings, setup, provider) {
        this._page = page;
        this._settings = settings;
        this._setup = setup;
        this._provider = provider;
    }

    /** The provider was deleted, or another CLI with its own providers was chosen. */
    get _isGone() {
        return !this._setup.providers.includes(this._provider);
    }

    /** T3 Chat needs a whole request instead of a cookie. */
    get needsCurl() {
        return providerBaseId(this._provider) === 't3chat';
    }

    get loginUrl() {
        const manifest = this._setup.manifestOf(this._provider);
        return this._provider.loginUrl
            || this._provider.settings?.loginUrl
            || manifest?.usageDashboardUrl
            || manifest?.webUrl
            || LOGIN_URLS[providerBaseId(this._provider)]
            || '';
    }

    /** Shows the provider's rows again when they were replaced during an import. */
    redraw() {
        this._page.redrawProvider(this._provider);
    }

    openLogin() {
        this._page.openUri(this.loginUrl);
    }

    /** Reads the cookies of this computer's browsers and passes them to `imported`. */
    async importCookies(imported) {
        try {
            // The plugin may know a better sign-in page.
            await this._setup.load();
            if (this._isGone)
                return;
            const argv = usagestatArgv(this._settings,
                ['auth', 'import-cookies', '--provider', providerBaseId(this._provider), '--format', 'json']);
            const {stdout, stderr, status} = await runAsync(argv, this._page.cancellable);
            if (this._isGone)
                return;
            if (!stdout.trim())
                throw new Error(stderr.trim() || _('No cookies were imported.'));
            const result = parseFirst(stdout);
            const cookies = result?.cookieHeader || result?.cookie_header;
            if (status === 0 && cookies)
                imported(cookies);
            else if (status !== 0 && [result?.error, result?.error?.code].includes('SESSION_NOT_FOUND'))
                this._askToSignIn(importMessage(result, stderr), imported);
            else
                throw new Error(importMessage(result, stderr));
        } catch (error) {
            if (!this._isGone)
                this._page.showError(_('Could not import cookies'), error);
        }
    }

    _askToSignIn(message, imported) {
        this._page.ask(_('Could not import cookies'), message, {
            cancel: _('Cancel'),
            rescan: _('Rescan'),
            ...this.loginUrl ? {login: _('Open Login')} : {},
        }, response => {
            if (response === 'rescan')
                this.importCookies(imported);
            if (response === 'login') {
                this.openLogin();
                this._askToRescan(imported);
            }
        });
    }

    _askToRescan(imported) {
        const name = providerDisplayName(this._provider);
        this._page.ask(_('Import browser cookies'),
            _('After signing in to %s in the browser, rescan for cookies.').format(name),
            {cancel: _('Cancel'), rescan: _('Rescan')},
            response => {
                if (response === 'rescan')
                    this.importCookies(imported);
            });
    }

    /** `isWanted` tells after loading whether the explanation is still of use. */
    async showCurlHelp(isWanted = () => !this._isGone) {
        let help;
        try {
            const argv = usagestatArgv(this._settings,
                ['auth', 'curl', '--provider', providerBaseId(this._provider), '--format', 'json']);
            const {stdout, stderr} = await runChecked(argv, this._page.cancellable);
            if (!stdout.trim())
                throw new Error(firstLine(stderr) || _('No cURL instructions were returned.'));
            help = {...parseFirst(stdout)};
        } catch (error) {
            if (isWanted())
                this._page.showError(_('Could not load cURL instructions'), error);
            return;
        }
        if (!isWanted())
            return;
        const {webUrl, requestNameContains, steps, note} = help;
        const paragraphs = [
            webUrl && _('Open: %s').format(webUrl),
            requestNameContains && _('Find request: %s').format(requestNameContains),
            Array.isArray(steps) && steps.map((step, index) => `${index + 1}. ${step}`).join('\n'),
            note,
        ].filter(Boolean);
        this._page.ask(_('How to copy cURL'),
            paragraphs.join('\n\n') || _('No cURL capture instructions were returned.'),
            {close: _('Close'), ...webUrl ? {open: _('Open Page')} : {}},
            response => {
                if (response === 'open')
                    this._page.openUri(webUrl);
            });
    }

    /** Whether copying a request again would solve a failed check. */
    canHelpWith(message) {
        return this.needsCurl && /t3 ?chat/i.test(message)
            && /not configured|cookie|curl|vercel|challenge/i.test(message);
    }

    /** Explains it unasked when the site blocked the request, once per saved request. */
    offerCurlHelp(message) {
        const request = `${providerKey(this._provider)}:${this._provider.cookieHeader ?? ''}`;
        if (!this.needsCurl || !/vercel|challenge/i.test(message) || this._page.explainedRequests.has(request))
            return;
        this._page.explainedRequests.add(request);
        this.showCurlHelp(() => isInUse(this._provider, this._setup.providers) && !this._isGone);
    }
}
