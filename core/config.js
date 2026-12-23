import GLib from 'gi://GLib';
import {addTable, assignPath, formatAssignment, isTable, isWholeNumber, startTable, tomlStatements} from './toml.js';

export const PROVIDERS = [
    ['codex', 'Codex'],
    ['claude', 'Claude'],
    ['cursor', 'Cursor'],
    ['opencode-go', 'OpenCode Go'],
    ['factory', 'Factory'],
    ['gemini', 'Gemini'],
    ['antigravity', 'Antigravity'],
    ['copilot', 'Copilot'],
    ['zai', 'z.ai'],
    ['minimax', 'MiniMax'],
    ['kimi', 'Kimi'],
    ['kilo', 'Kilo'],
    ['kiro', 'Kiro'],
    ['augment', 'Augment'],
    ['jetbrains-ai-assistant', 'JetBrains AI'],
    ['kimi-k2', 'Kimi K2'],
    ['amp', 'Amp'],
    ['ollama', 'Ollama'],
    ['synthetic', 'Synthetic'],
    ['warp', 'Warp'],
    ['openrouter', 'OpenRouter'],
    ['perplexity', 'Perplexity'],
    ['mistral', 'Mistral'],
    ['deepseek', 'DeepSeek'],
    ['codebuff', 'Codebuff'],
    ['crof', 'Crof'],
    ['doubao', 'Doubao'],
    ['nanogpt', 'NanoGPT'],
    ['openai-api', 'OpenAI API'],
    ['venice', 'Venice'],
    ['windsurf', 'Windsurf'],
];

const PROVIDER_NAMES = Object.fromEntries(PROVIDERS);
const PROVIDER_IDS = new Set(PROVIDERS.map(([id]) => id));
const DEPRECATED_PROVIDER_IDS = new Set(["mock"]);
export const DEFAULT_HIDDEN_IDS = new Set(["synthetic", "smoke"]);

export function configPath(binary = '') {
    const binaryName = binary ? GLib.path_get_basename(binary) : '';
    const configDir = binaryName.includes('usagestat-dev') ? 'usagestat-dev' : 'usagestat';
    return GLib.build_filenamev([GLib.get_user_config_dir(), configDir, 'config.toml']);
}

/** The configurations of the stable and the development CLI. */
export const localConfigPaths = () => [configPath(), configPath('usagestat-dev')];

/** The files that decide what a provider ID stands for: another plugin folder can give it another meaning. */
export const configOrigin = (configFile, {pluginDirs}) => JSON.stringify([configFile, ...pluginDirs]);

/** Where usage comes from: 'hub', 'local', or 'setup' until someone chooses. */
export function usageSource(settings, hasLocalConfig) {
    if (settings.get_string('usage-source') === 'hub')
        return 'hub';
    return settings.get_boolean('source-selected') || hasLocalConfig ? 'local' : 'setup';
}

export function defaultConfig() {
    return {
        refreshSec: 60,
        pluginDirs: [],
        providers: PROVIDERS.map(([id]) => ({
            id,
            enabled: id === 'codex',
        })),
    };
}

/**
 * What the first configuration of one CLI takes over from that of the other. Its
 * hooks and hub stay its own. With an error, what is missing may have disabled something.
 */
export const startingFrom = ({refreshSec, pluginDirs, providers, error}) =>
    error ? defaultConfig() : {refreshSec, pluginDirs, providers};

export function ensureProviderShape(config) {
    const next = (config && typeof config === 'object') ? {...config} : defaultConfig();
    next.refreshSec = Number.isInteger(next.refreshSec) && next.refreshSec > 0 ? next.refreshSec : 60;
    next.pluginDirs = Array.isArray(next.pluginDirs) ? next.pluginDirs.filter(item => typeof item === 'string' && item.trim()) : [];
    const existing = Array.isArray(next.providers) ? next.providers : [];
    const providers = [];
    const seenKeys = new Set();
    const seenBaseIds = new Set();

    for (const provider of existing) {
        if (!provider || typeof provider.id !== 'string' || !provider.id.trim())
            continue;

        const id = providerAlias(provider.id.trim());
        if (DEPRECATED_PROVIDER_IDS.has(id))
            continue;

        const nextProvider = {
            ...provider,
            id,
            enabled: provider.enabled !== false,
        };
        if (provider.workspaceID && !provider.workspaceId)
            nextProvider.workspaceId = provider.workspaceID;
        delete nextProvider.workspaceID;
        delete nextProvider.cookieSource;

        const key = providerKey(nextProvider);
        if (seenKeys.has(key))
            continue;

        providers.push(nextProvider);
        seenKeys.add(key);
        if (PROVIDER_IDS.has(id))
            seenBaseIds.add(id);
    }

    for (const [id] of PROVIDERS) {
        if (!seenBaseIds.has(id)) {
            providers.push({
                id,
                enabled: false,
                ...(DEFAULT_HIDDEN_IDS.has(id) ? {hidden: true} : {}),
            });
        }
    }

    next.providers = providers;
    return next;
}

/** Reads the text of a config file, filling in what it leaves out. */
export const parseConfig = text => ensureProviderShape(parseConfigToml(text));

/** Whether a provider is enabled and shown. One in the tab of another also needs that of the other. */
export function isInUse(provider, providers) {
    const isShown = ({enabled, hidden}) => enabled !== false && !hidden;
    return isShown(provider) && (!provider.tabParent
        || providers.some(other => providerKey(other) === provider.tabParent && isShown(other)));
}

export function enabledProviders(config) {
    const {providers} = ensureProviderShape(config);
    return providers.filter(provider => isInUse(provider, providers));
}

export function providerBaseId(provider) {
    if (typeof provider === 'string')
        return providerAlias(provider);
    return providerAlias(provider?.id || '');
}

export function providerKey(provider) {
    if (typeof provider === 'string')
        return providerAlias(provider);
    return provider?.instanceId || providerAlias(provider?.id || '');
}

export function providerDisplayName(provider) {
    if (!provider || typeof provider === 'string')
        return PROVIDER_NAMES[providerAlias(provider)] || provider || 'AI';
    return provider.displayName || PROVIDER_NAMES[providerBaseId(provider)] || providerBaseId(provider) || 'AI';
}

/** Whether both read the same usage, so that a reading of one also holds for the other. */
export function readsTheSame(provider, other) {
    return Boolean(other)
        && providerBaseId(provider) === providerBaseId(other)
        && (provider.source || 'auto') === (other.source || 'auto')
        && (provider.customCommand || '') === (other.customCommand || '');
}

/**
 * The configuration `text` with only this account as it is saved now, or null
 * when its provider has no other. Fails when the account was removed, replaced or
 * disabled, or when the text is not valid.
 */
export function accountConfig(text, provider) {
    const config = parseConfig(text);
    // What could not be read may be what disables it.
    if (config.error)
        throw new Error(`The usagestat configuration cannot be read. ${config.error}`);
    const accounts = config.providers.filter(other => providerBaseId(other) === providerBaseId(provider));
    const saved = accounts.find(other => providerKey(other) === providerKey(provider));
    if (!readsTheSame(provider, saved) || !isInUse(saved, config.providers))
        throw new Error(`${providerDisplayName(provider)} was changed meanwhile. Refresh to read it again.`);
    return accounts.length > 1 ? formatConfigToml({...config, providers: [saved]}) : null;
}

export function makeProviderInstanceId(id) {
    return `${id}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function providerAlias(id) {
    return {
        opencodego: 'opencode-go',
        kimik2: 'kimi-k2',
        jetbrains: 'jetbrains-ai-assistant',
        'z-ai': 'zai',
    }[id] || id;
}

/**
 * Reads what the bar uses. The rest belongs to the CLI, such as its hooks and
 * budgets, and is kept as text in `otherKeys` and `otherTables`. `error` says
 * what could not be read; saving would lose that.
 */
export function parseConfigToml(text) {
    const others = {otherKeys: '', otherTables: ''};
    const document = {};
    /** Where the keys and providers of the bar are. */
    const lines = new Map();
    let error;
    const fail = (line, reason) => {
        error ??= `Line ${line}: ${reason}`;
    };

    let kind = 'otherKeys';
    let target = document;
    for (const {raw, line, table, path, value, error: problem} of tomlStatements(text)) {
        const [name] = table?.path ?? path ?? [];
        if (table)
            kind = name === 'providers' ? 'providers' : 'otherTables';
        const isKnown = kind === 'providers' || kind === 'otherKeys' && KNOWN_KEYS.includes(name);
        if (!isKnown)
            others[kind] += raw;
        if (name && (table || target === document) && !lines.has(name))
            lines.set(name, line);
        if (problem)
            fail(line, problem);
        try {
            if (table) {
                // The keys below a table that has an error belong nowhere.
                target = {};
                target = (table.isList ? addTable : startTable)(document, table.path);
                lines.set(target, line);
            } else if (path) {
                assignPath(target, path, value);
            }
        } catch ({message}) {
            fail(line, message);
        }
    }

    const {refreshSec = 60, pluginDirs = [], providers = []} = document;
    if (!isWholeNumber(refreshSec))
        fail(lines.get('refreshSec'), 'refreshSec is not a whole number');
    if (!isListOf(pluginDirs, path => typeof path === 'string'))
        fail(lines.get('pluginDirs'), 'pluginDirs is not a list of folders');
    if (!isListOf(providers, isTable))
        fail(lines.get('providers'), 'providers is not a list of tables');
    const config = {
        refreshSec: isWholeNumber(refreshSec) ? Number(refreshSec) : 60,
        pluginDirs: Array.isArray(pluginDirs) ? pluginDirs : [],
        providers: Array.isArray(providers) ? providers.filter(isTable) : [],
    };
    for (const provider of config.providers) {
        const problem = providerProblem(provider);
        if (problem)
            fail(lines.get(provider) ?? lines.get('providers'), problem);
    }
    for (const [name, kept] of Object.entries(others)) {
        if (kept.trim())
            config[name] = kept.trim();
    }
    return error ? {...config, error} : config;
}

const KNOWN_KEYS = ['refreshSec', 'pluginDirs', 'providers'];

const isListOf = (value, isItem) => Array.isArray(value) && value.every(isItem);

/** A value that the CLI would not accept either, and that saving would lose or change. */
function providerProblem({id, enabled = true, hidden = false, settings = {}, ...fields}) {
    if (typeof id !== 'string' || !id.trim())
        return 'A provider has no id';
    if (typeof enabled !== 'boolean' || typeof hidden !== 'boolean')
        return `enabled and hidden of ${id} must be true or false`;
    const wrong = [...TEXT_KEYS, 'workspaceID'].find(key => fields[key] !== undefined && typeof fields[key] !== 'string');
    if (wrong)
        return `${wrong} of ${id} is not text in quotes`;
    return isTable(settings) ? null : `settings of ${id} is not a table`;
}

// The order in which they are written. The others follow.
const TEXT_KEYS = ['instanceId', 'tabParent', 'displayName', 'source', 'customCommand', 'iconPath',
    'apiKey', 'cookieHeader', 'region', 'workspaceId', 'loginUrl'];
const PROVIDER_KEYS = ['id', ...TEXT_KEYS, 'enabled', 'hidden', 'settings'];

function formatProvider(provider) {
    const {id, enabled, hidden, settings, ...fields} = provider;
    const isFilled = value => typeof value === 'string' ? value.trim() : value !== undefined && value !== null;
    const isUnknown = key => !PROVIDER_KEYS.includes(key) && fields[key] !== undefined && fields[key] !== null;
    const assignments = keys => keys.map(key => formatAssignment([key], fields[key]));
    return [
        '[[providers]]',
        formatAssignment(['id'], id),
        ...assignments(PROVIDER_KEYS.filter(key => isFilled(fields[key]))),
        formatAssignment(['enabled'], enabled !== false),
        ...hidden ? [formatAssignment(['hidden'], true)] : [],
        ...assignments(Object.keys(fields).filter(isUnknown)),
        ...Object.entries(settings && typeof settings === 'object' ? settings : {})
            .filter(([, value]) => value !== undefined && value !== null)
            .sort(([a], [b]) => a < b ? -1 : 1)
            .map(([key, value]) => formatAssignment(['settings', key], value)),
    ].join('\n');
}

export function formatConfigToml(config) {
    const {refreshSec, pluginDirs, otherKeys, otherTables, providers} = ensureProviderShape(config);
    const general = [
        formatAssignment(['refreshSec'], refreshSec),
        ...pluginDirs.length ? [formatAssignment(['pluginDirs'], pluginDirs)] : [],
        ...otherKeys ? [otherKeys] : [],
    ].join('\n');
    return `${[general, ...providers.map(formatProvider), ...otherTables ? [otherTables] : []].join('\n\n')}\n`;
}
