import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {accountConfig, providerBaseId} from './config.js';
import {isExecutable, readText} from './files.js';

const COMMAND_TIMEOUT_SECONDS = 90;

/** Where the CLI may be: only the chosen path, or else the common install locations. */
export const usagestatPaths = override => override ? [override] : [
    GLib.getenv('USAGESTAT_CLI'),
    `${GLib.get_home_dir()}/.local/bin/usagestat`,
    '/home/linuxbrew/.linuxbrew/bin/usagestat',
    `${GLib.get_home_dir()}/.linuxbrew/bin/usagestat`,
    '/opt/homebrew/bin/usagestat',
    '/usr/local/bin/usagestat',
    '/usr/bin/usagestat',
].filter(Boolean);

// A desktop session may not have the PATH a login shell sets up.
export const LOGIN_SHELL_LOOKUP = ['bash', '-lc', 'command -v usagestat'];

/** The path of the CLI, or null. A chosen path that does not work is never replaced by another CLI. */
export async function locateUsagestat(override = '', cancellable = null) {
    for (const path of usagestatPaths(override)) {
        if (await isExecutable(path, cancellable))
            return path;
    }
    if (override)
        return null;
    try {
        const {stdout} = await runAsync(LOGIN_SHELL_LOOKUP, cancellable);
        return stdout.trim() || null;
    } catch {
        return null;
    }
}

/** Runs a command, passes it `input` and resolves with what it printed. */
export function runAsync(argv, cancellable, timeoutMs = COMMAND_TIMEOUT_SECONDS * 1000, input = null) {
    return new Promise((resolve, reject) => {
        cancellable?.set_error_if_cancelled();
        const proc = Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
                | (input === null ? Gio.SubprocessFlags.NONE : Gio.SubprocessFlags.STDIN_PIPE),
        );

        let timedOut = false;
        let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            timeoutId = 0;
            timedOut = true;
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        const stopTimer = () => {
            if (timeoutId)
                GLib.source_remove(timeoutId);
            timeoutId = 0;
        };
        const cancelId = cancellable?.connect(() => {
            stopTimer();
            proc.force_exit();
        });

        proc.communicate_utf8_async(input, cancellable, (process, result) => {
            stopTimer();
            if (cancelId)
                cancellable.disconnect(cancelId);

            try {
                const [, stdout, stderr] = process.communicate_utf8_finish(result);
                if (timedOut)
                    throw new Error(`Command timed out after ${timeoutMs} ms.`);
                resolve({
                    stdout: stdout || '',
                    stderr: stderr || '',
                    status: process.get_if_exited() ? process.get_exit_status() : 128 + process.get_term_sig(),
                });
            } catch (error) {
                reject(error);
            }
        });
    });
}

/**
 * The configuration to ask for one account's usage with. The CLI answers for the
 * first account of a provider, so it gets only the wanted one when there are more:
 * as input, because credentials do not belong in another file.
 */
export async function accountRequest(provider, configFile, cancellable) {
    let text;
    try {
        text = await readText(configFile, cancellable);
    } catch {
        cancellable?.set_error_if_cancelled();
        // The CLI says itself what is wrong with its configuration.
        return {configFile, input: null};
    }
    const input = accountConfig(text, provider);
    return {configFile: input === null ? configFile : '/dev/stdin', input};
}

/** Fails when a provider was edited, disabled or removed since. For before running its own command. */
export async function checkSaved(provider, configFile, cancellable) {
    accountConfig(await readText(configFile, cancellable), provider);
}

/**
 * Reads one provider's usage. A caller that has already looked for the CLI passes
 * `binary`, null when there is none; otherwise it is looked for at `cliPath`.
 */
export async function fetchProviderUsage(provider, cancellable, options = {}) {
    const {configFile = '', onUsage = null} = options;
    const pluginDir = (options.pluginDir ?? '').trim();
    const providerId = providerBaseId(provider);
    if (provider?.customCommand || provider?.custom === true || provider?.source === 'custom') {
        if (configFile)
            await checkSaved(provider, configFile, cancellable);
        return fetchCustomCommandUsage(provider, cancellable);
    }

    const {binary = await locateUsagestat(options.cliPath, cancellable)} = options;
    if (!binary)
        throw new Error('usagestat CLI was not found on PATH or in common install locations.');

    const request = configFile ? await accountRequest(provider, configFile, cancellable) : {input: null};
    const argv = [binary, '--json'];
    if (request.configFile)
        argv.push('--config', request.configFile);
    if (pluginDir)
        argv.push('--plugin-dir', pluginDir);
    argv.push('usage', '--provider', providerId);
    if (provider?.source && provider.source !== 'auto')
        argv.push('--source', provider.source);

    const result = await runAsync(argv, cancellable, undefined, request.input);

    const stdout = result.stdout.trim();
    if (!stdout) {
        const detail = result.stderr.trim().split('\n')[0] || `usagestat exited with status ${result.status}`;
        throw new Error(detail);
    }

    const payload = parseUsageJson(stdout, 'usagestat');
    if (payload?.error) {
        const message = payload.error.message || payload.error.code || JSON.stringify(payload.error);
        throw new Error(message);
    }
    const snapshot = normalizeBackendSnapshot(payload, providerId);
    // Desktop clients can display quotas while optional cost aggregation runs.
    onUsage?.(snapshot);
    try {
        const costSummary = await fetchProviderCostSummary(binary, providerId, cancellable, {pluginDir, configFile});
        if (costSummary) {
            snapshot.usage ||= {};
            snapshot.usage.costSummary = costSummary;
        }
    } catch {
        // Cost data is optional; keep live quota rendering usable if it is unavailable.
    }
    return snapshot;
}

/** Lists what the CLI's plugins say about themselves. The options are those of `fetchProviderUsage`. */
export async function fetchProviderManifests(cancellable, options = {}) {
    const {configFile = ''} = options;
    const pluginDir = (options.pluginDir ?? '').trim();
    const {binary = await locateUsagestat(options.cliPath, cancellable)} = options;
    if (!binary)
        throw new Error('usagestat CLI was not found on PATH or in common install locations.');

    const argv = [binary, '--json'];
    if (configFile)
        argv.push('--config', configFile);
    if (pluginDir)
        argv.push('--plugin-dir', pluginDir);
    argv.push('list');

    const result = await runAsync(argv, cancellable);
    const stdout = result.stdout.trim();
    if (!stdout) {
        const detail = result.stderr.trim().split('\n')[0] || `usagestat exited with status ${result.status}`;
        throw new Error(detail);
    }

    const payload = JSON.parse(stdout);
    return Array.isArray(payload) ? payload : [];
}

async function fetchProviderCostSummary(binary, providerId, cancellable, {pluginDir = '', configFile = ''} = {}) {
    const argv = [binary, '--json'];
    if (configFile)
        argv.push('--config', configFile);
    if (pluginDir)
        argv.push('--plugin-dir', pluginDir);
    argv.push('cost', '--provider', providerId);

    const result = await runAsync(argv, cancellable);
    const stdout = result.stdout.trim();
    if (!stdout)
        return null;

    const payload = parseUsageJson(stdout, 'usagestat cost');
    return normalizeCostSummary(payload);
}

async function fetchCustomCommandUsage(provider, cancellable) {
    const command = provider.customCommand?.trim() || '';
    if (!command)
        throw new Error('Custom provider command is empty.');

    const result = await runAsync(['bash', '-lc', command], cancellable);
    const stdout = result.stdout.trim();
    if (!stdout) {
        const detail = result.stderr.trim().split('\n')[0] || `custom command exited with status ${result.status}`;
        throw new Error(detail);
    }

    const payload = parseUsageJson(stdout, 'custom command');
    if (payload?.error) {
        const message = payload.error.message || payload.error.code || JSON.stringify(payload.error);
        throw new Error(message);
    }
    return payload;
}

export function parseUsageJson(stdout, sourceName) {
    try {
        const parsed = JSON.parse(stdout);
        return Array.isArray(parsed) ? parsed[0] : parsed;
    } catch (error) {
        if (error instanceof SyntaxError)
            throw new Error(`Could not parse ${sourceName} JSON: ${error.message}`);
        throw error;
    }
}

export function normalizeBackendSnapshot(snapshot, fallbackProviderId, {hub = false, now = Date.now()} = {}) {
    if (!Array.isArray(snapshot?.metrics))
        return snapshot;

    const progress = [];
    const extraTextLines = [];
    const badges = [];
    const resetWindows = [...(snapshot.resetWindows || [])];

    for (const metric of snapshot.metrics) {
        if (metric?.type === 'progress') {
            if (hub && metric.resetsAt && Date.parse(metric.resetsAt) <= now) {
                resetWindows.push(metric.label);
                continue;
            }
            const used = Number(metric.used) || 0;
            const limit = Number(metric.limit) || 0;
            if (limit <= 0)
                continue;
            progress.push({
                id: hub ? metric.id : metric.label || `metric-${progress.length + 1}`,
                title: metric.label || null,
                window: {
                    ...(hub ? {id: metric.id} : {}),
                    label: metric.label || null,
                    usedPercent: Math.max(0, Math.min(100, used / limit * 100)),
                    used,
                    limit,
                    format: metric.format || null,
                    resetsAt: metric.resetsAt || null,
                    windowMinutes: metric.periodDurationMs ? Math.round(Number(metric.periodDurationMs) / 60000) : undefined,
                },
            });
        } else if (metric?.type === 'text') {
            if (!hub && isCostTextMetric(metric))
                continue;
            extraTextLines.push({
                label: metric.label || '',
                value: metric.value || '',
                subtitle: metric.subtitle || '',
            });
        } else if (metric?.type === 'badge') {
            badges.push({
                label: metric.label || '',
                text: metric.text || '',
                subtitle: metric.subtitle || '',
                color: metric.color || '',
            });
        }
    }

    const usage = {
        ...snapshot.usage,
        updatedAt: snapshot.fetchedAt || new Date().toISOString(),
        plan: snapshot.plan || null,
        extraTextLines,
        badges,
        extraRateWindows: [],
        providerCost: snapshot.providerCost || snapshot.usage?.providerCost || null,
    };

    if (hub) {
        for (const tier of ['primary', 'secondary', 'tertiary', 'quaternary']) delete usage[tier];
        usage.resetWindows = [...new Set(resetWindows)];
    }
    for (const [index, tier] of ['primary', 'secondary', 'tertiary', 'quaternary'].entries()) {
        if (progress[index])
            usage[tier] = progress[index].window;
    }
    for (const item of progress.slice(4))
        usage.extraRateWindows.push(item);

    return {
        ...snapshot,
        provider: snapshot.providerId || fallbackProviderId,
        displayName: snapshot.displayName || null,
        source: snapshot.source || null,
        plan: snapshot.plan || null,
        usage,
        rawMetrics: snapshot.metrics,
        ...(hub ? {resetWindows: usage.resetWindows} : {}),
        pace: hub && resetWindows.length ? null : snapshot.pace || null,
        statusPageUrl: snapshot.statusPageUrl || null,
        dashboardUrl: snapshot.usageDashboardUrl || snapshot.dashboardUrl || null,
    };
}

export function normalizeCostSummary(summary, {hub = false, now = Date.now()} = {}) {
    if (!summary || typeof summary !== 'object')
        return null;

    const currency = summary.currency || summary.currencyCode || 'USD';
    const daily = Array.isArray(summary.daily) ? summary.daily : [];
    const byDate = new Map(daily
        .filter(day => typeof day?.date === 'string')
        .map(day => [normalizeCostDate(day.date), day])
        .filter(([date]) => date));

    const today = hub ? new Date(now).toISOString().slice(0, 10) : localDateString(0);
    const yesterday = hub ? new Date(now - 86400000).toISOString().slice(0, 10) : localDateString(-1);
    const totals = summary.totals || {};
    if (!hub && !hasCostData(totals) && !daily.some(hasCostData))
        return null;

    return {
        currency,
        lines: [
            costLine('Today', byDate.get(today), currency, hub),
            costLine('Yesterday', byDate.get(yesterday), currency, hub),
            costLine(`Last ${Number(summary.periodDays) || 30} Days`, totals, currency, hub),
        ],
    };
}

function hasCostData(source) {
    return Number(source?.totalCost) > 0
        || Number(source?.totalTokens) > 0
        || Number(source?.inputTokens) > 0
        || Number(source?.outputTokens) > 0
        || Number(source?.cacheCreationTokens) > 0
        || Number(source?.cacheReadTokens) > 0;
}

function costLine(label, source, currency, hub = false) {
    return {
        label,
        ...(hub ? {costKnown: source?.costKnown !== false, tokensKnown: source?.tokensKnown !== false} : {}),
        cost: Number(source?.totalCost) || 0,
        tokens: Number(source?.totalTokens) || 0,
        currency,
    };
}

function localDateString(offsetDays) {
    const date = GLib.DateTime.new_now_local().add_days(offsetDays);
    return date.format('%Y-%m-%d');
}

function normalizeCostDate(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value))
        return value;

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime()))
        return '';
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function isCostTextMetric(metric) {
    const label = String(metric?.label || '').toLowerCase();
    return label === 'today' || label === 'yesterday' || /^last \d+ days$/.test(label);
}
