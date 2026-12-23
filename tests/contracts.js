import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {assert, equal, rejects} from './assert.js';
import {trackSources} from './live-sources.js';
import {fetchProviderManifests, fetchProviderUsage, locateUsagestat, normalizeBackendSnapshot,
    normalizeCostSummary, parseUsageJson, runAsync} from '../core/cli.js';
import {configPath, defaultConfig, enabledProviders, ensureProviderShape, formatConfigToml,
    parseConfigToml, providerBaseId, providerDisplayName, providerKey, startingFrom} from '../core/config.js';
import {bundledProviderIds, findAiUsage, loadConfig, saveConfig} from '../core/localSetup.js';
import {folderNames, writeFile} from '../core/files.js';
import * as metadata from '../core/providerMetadata.js';
import {hasLocalConfig, loadConfig as loadConfigAsync, watchConfig} from '../shell/localConfig.js';

const root = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));
const fixture = `${root}/tests/fixtures/usagestat`;
// These tests replace the configuration, which must never be a person's own.
if (!GLib.get_user_config_dir().startsWith(`${GLib.get_tmp_dir()}/usagestat-contract.`))
    throw new Error('Run tests/run.sh, which prepares a temporary home');
const tests = [];
const test = (name, callback) => tests.push({name, callback});
const read = path => new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]);
const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const usage = (provider = {id: 'codex'}, options = {}) => fetchProviderUsage(provider, null, {cliPath: fixture, ...options});

test('fixture backend is executable and missing explicit paths do not fall back', () => {
    equal(findAiUsage(fixture), fixture);
    equal(findAiUsage('/does-not-exist/usagestat'), null);
    equal(findAiUsage(root), null);
});
test('manifest discovery uses the actual subprocess adapter', async () => {
    const manifests = await fetchProviderManifests(null, {cliPath: fixture});
    equal(manifests.map(p => p.id), ['codex', 'claude']);
});
test('normal usage preserves quota units, windows, reset time and provider metadata', async () => {
    const snapshot = await usage();
    equal(snapshot.provider, 'codex');
    equal(snapshot.usage.primary, {label: 'Session', usedPercent: 25, used: 25, limit: 100,
        format: null, resetsAt: '2099-01-15T17:00:00Z', windowMinutes: 300});
    equal(snapshot.usage.secondary.usedPercent, 80);
    equal(snapshot.usage.secondary.windowMinutes, 10080);
    equal(snapshot.usage.updatedAt, '2026-01-15T12:00:00Z');
    equal(snapshot.dashboardUrl, 'https://example.invalid/usage');
    equal(snapshot.usage.extraTextLines, [{label: 'Account', value: 'Fixture account', subtitle: ''}]);
    equal(snapshot.usage.badges[0].text, 'Fixture');
});
test('each account of a provider is asked for with its own credentials', async () => {
    const account = details => ({source: 'api', enabled: true, ...details});
    const providers = [
        account({id: 'openrouter', instanceId: 'openrouter:first', apiKey: '11'}),
        account({id: 'openrouter', apiKey: '22'}),
        account({id: 'zai', apiKey: '33'}),
    ];
    const configFile = `${GLib.getenv('XDG_CONFIG_HOME')}/accounts.toml`;
    GLib.file_set_contents(configFile, formatConfigToml({providers}));
    const answers = [];
    for (const provider of providers) {
        const {usage: {primary}} = await fetchProviderUsage(provider, null,
            {cliPath: `${root}/tests/fixtures/account-cli`, configFile});
        answers.push(primary.usedPercent);
    }
    equal(answers, [11, 22, 33]);
    // A request that waited its turn uses what is saved by then.
    const [first] = providers;
    const save = changed => GLib.file_set_contents(configFile, formatConfigToml({providers: [changed, ...providers.slice(1)]}));
    const ask = () => fetchProviderUsage(first, null, {cliPath: `${root}/tests/fixtures/account-cli`, configFile});
    save({...first, apiKey: '44'});
    equal((await ask()).usage.primary.usedPercent, 44);
    save({...first, source: 'web'});
    await rejects(ask, /changed meanwhile/);
    save({...first, instanceId: 'openrouter:other'});
    await rejects(ask, /changed meanwhile/);
    GLib.file_set_contents(configFile, formatConfigToml({providers: providers.slice(1)}));
    await rejects(ask, /changed meanwhile/);
    // Neither one that was disabled, also with its tab, nor the only account of a provider.
    save({...first, enabled: false});
    await rejects(ask, /changed meanwhile/);
    save({...first, tabParent: 'zai'});
    equal((await ask()).usage.primary.usedPercent, 11);
    for (const change of [{enabled: false}, {hidden: true}]) {
        const [, other, tab] = providers;
        const changed = [{...first, tabParent: 'zai'}, other, {...tab, ...change}];
        GLib.file_set_contents(configFile, formatConfigToml({providers: changed}));
        await rejects(ask, /changed meanwhile/);
    }
    const command = {id: 'zai', source: 'custom', customCommand: 'echo {}', enabled: true};
    GLib.file_set_contents(configFile, formatConfigToml({providers: [{...command, enabled: false}]}));
    await rejects(() => fetchProviderUsage(command, null, {configFile}), /changed meanwhile/);
    await rejects(() => fetchProviderUsage(command, null, {configFile: `${configFile}.gone`}), /No such file/);
    const mark = `${configFile}.ran`;
    const marking = {...command, customCommand: `touch ${GLib.shell_quote(mark)}`};
    GLib.file_set_contents(configFile, formatConfigToml({providers: [marking]}).replace('enabled = true', 'enabled = flase'));
    await rejects(() => fetchProviderUsage(marking, null, {configFile}), /cannot be read. Line \d+/);
    equal(GLib.file_test(mark, GLib.FileTest.EXISTS), false);
    GLib.file_set_contents(configFile, '[[providers]]\nid = "codex"\n');
    await rejects(() => fetchProviderUsage({id: 'zai', enabled: true}, null,
        {cliPath: `${root}/tests/fixtures/account-cli`, configFile}), /changed meanwhile/);
});
test('an account in the tab of a disabled provider is not used but stays saved', () => {
    const tab = {id: 'codex', enabled: true};
    const child = {id: 'codex', instanceId: 'codex:work', tabParent: 'codex', enabled: true};
    const keys = providers => enabledProviders({providers}).map(provider => provider.instanceId ?? provider.id);
    equal(keys([tab, child]), ['codex', 'codex:work']);
    for (const change of [{enabled: false}, {enabled: false, hidden: true}, {hidden: true}]) {
        const config = {providers: [{...tab, ...change}, child]};
        equal(keys(config.providers), []);
        equal(ensureProviderShape(config).providers.find(({instanceId}) => instanceId).enabled, true);
    }
});
test('cost is presented once, with today/yesterday/period totals', async () => {
    const summary = (await usage()).usage.costSummary;
    equal(summary.currency, 'USD');
    equal(summary.lines, [
        {label: 'Today', cost: 2.5, tokens: 2000, currency: 'USD'},
        {label: 'Yesterday', cost: 1.25, tokens: 1000, currency: 'USD'},
        {label: 'Last 30 Days', cost: 12.5, tokens: 10000, currency: 'USD'},
    ]);
});
for (const [scenario, expected] of [['zero', 0], ['warning', 75], ['danger', 90], ['full', 100]]) {
    test(`${scenario} scenario preserves exact quota boundary`, async () => {
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', scenario, true);
        equal((await usage()).usage.primary.usedPercent, expected);
    });
}
test('out-of-range metrics clamp display percentage but preserve raw units', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'over-limit', true);
    const snapshot = await usage();
    equal(snapshot.usage.primary.usedPercent, 100);
    equal(snapshot.usage.primary.used, 125);
    equal(snapshot.usage.secondary.usedPercent, 0);
});
test('more than four quota windows remain available in order', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'many-windows', true);
    const {usage: result} = await usage();
    equal(result.tertiary.label, 'Extra 1');
    equal(result.quaternary.label, 'Extra 2');
    equal(result.extraRateWindows.map(w => [w.id, w.window.usedPercent]), [['Extra 3', 30], ['Extra 4', 40]]);
});
test('missing optional fields and unusable limits do not hide valid metrics', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'missing-fields', true);
    const snapshot = await usage();
    equal(snapshot.provider, 'codex');
    equal(snapshot.usage.primary.usedPercent, 20);
    equal(snapshot.usage.secondary, undefined);
});
for (const scenario of ['legacy', 'array']) {
    test(`${scenario} usage payload stays compatible`, async () => {
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', scenario, true);
        equal((await usage()).usage.primary.usedPercent, 25);
    });
}
for (const scenario of ['no-cost', 'cost-failure']) {
    test(`${scenario} keeps quota available when cost is unavailable`, async () => {
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', scenario, true);
        const snapshot = await usage();
        equal(snapshot.usage.primary.usedPercent, 25);
        equal(snapshot.usage.costSummary, undefined);
    });
}
test('empty cost summaries are absent and token-only totals still count', () => {
    equal(normalizeCostSummary({totals: {}, daily: []}), null);
    equal(normalizeCostSummary({totals: {totalTokens: 20}}).lines[2].tokens, 20);
});
test('TypeSafe billing preserves spend and balance without inventing a quota', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'typesafe-billing', true);
    const result = await usage({id: 'typesafe', source: 'web'});
    equal(result.provider, 'typesafe');
    equal(result.usage.primary, undefined);
    equal(result.usage.costSummary, undefined);
    equal(result.usage.extraTextLines, [
        {label: 'September 2026', value: 'USD 0.01', subtitle: ''},
        {label: 'Balance', value: 'USD 4.98', subtitle: ''},
        {label: 'Plan', value: 'Free', subtitle: ''},
    ]);
});
test('TypeSafe protection errors survive the backend badge contract', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'typesafe-blocked', true);
    const result = await usage({id: 'typesafe'});
    equal(result.source, 'error');
    assert(result.usage.badges[0].text.includes('Cloudflare'));
    equal(result.usage.primary, undefined);
});
for (const [scenario, pattern] of [
    ['empty', /exited with status 0/], ['malformed', /Could not parse usagestat JSON/],
    ['failure', /Fixture backend failed/], ['api-error', /Fixture account needs setup/],
]) {
    test(`${scenario} reports an actionable error and the next refresh recovers`, async () => {
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', scenario, true);
        await rejects(() => usage(), pattern);
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'normal', true);
        equal((await usage()).usage.primary.usedPercent, 25);
    });
}
test('an empty manifest list is supported', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'empty', true);
    equal(await fetchProviderManifests(null, {cliPath: fixture}), []);
});
test('source, alias, config and plugin paths are passed as separate arguments', async () => {
    await usage({id: 'opencodego', source: 'api'}, {configFile: '/tmp/config with spaces.toml', pluginDir: '/tmp/plugin dir'});
    const calls = read(GLib.getenv('USAGESTAT_FIXTURE_LOG')).trim().split('\n').map(JSON.parse);
    const call = calls.filter(c => c.command === 'usage').at(-1);
    equal(call.options, {'--config': '/tmp/config with spaces.toml', '--plugin-dir': '/tmp/plugin dir',
        '--provider': 'opencode-go', '--source': 'api'});
});
test('custom commands use the legacy payload contract', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'legacy', true);
    const result = await usage({id: 'custom-fixture', source: 'custom',
        customCommand: `${GLib.shell_quote(fixture)} --json usage --provider fixture`});
    equal(result.provider, 'fixture');
    equal(result.usage.primary.usedPercent, 25);
});
test('an empty custom command reports a configuration error', async () => {
    await rejects(() => usage({id: 'custom-fixture', custom: true}), /command is empty/);
});
test('JSON parse errors retain their source name', async () => {
    await rejects(() => parseUsageJson('{bad', 'custom command'), /Could not parse custom command JSON/);
});
test('legacy snapshots pass through without dropping extra provider fields', () => {
    const snapshot = {provider: 'fixture', usage: {primary: {usedPercent: 13}}, extra: 'preserved'};
    equal(normalizeBackendSnapshot(snapshot, 'fallback'), snapshot);
});
test('config uses the isolated XDG directory, including the dev backend variant', () => {
    equal(configPath(), `${GLib.getenv('XDG_CONFIG_HOME')}/usagestat/config.toml`);
    equal(configPath('/tmp/usagestat-dev'), `${GLib.getenv('XDG_CONFIG_HOME')}/usagestat-dev/config.toml`);
});
test('provider normalization preserves order, groups and distinct source instances', () => {
    const config = ensureProviderShape({providers: [
        {id: 'claude', enabled: true}, {id: 'opencodego'},
        {id: 'claude', instanceId: 'work', tabParent: 'claude', source: 'api', workspaceID: 'test'},
        {id: 'claude'}, {id: 'mock'},
    ]});
    equal(enabledProviders(config).map(providerKey), ['claude', 'opencode-go', 'work']);
    equal(config.providers[2].workspaceId, 'test');
    equal(providerBaseId(config.providers[2]), 'claude');
    equal(providerDisplayName({...config.providers[2], displayName: 'Work'}), 'Work');
    assert(!config.providers.some(p => p.id === 'mock'));
});
test('new built-in providers are disabled and default config enables only Codex', () => {
    equal(enabledProviders(defaultConfig()).map(providerKey), ['codex']);
    equal(enabledProviders({providers: []}), []);
});
test('config round-trip retains quoted commands, credentials and source settings', () => {
    const config = {refreshSec: 12, pluginDirs: ['/tmp/plugins'], providers: [{
        id: 'fixture', instanceId: 'work', tabParent: 'claude', displayName: 'A "quoted" # name',
        source: 'custom', customCommand: 'printf "hello\\world"\nprintf "next"',
        apiKey: 'fake-test-token', cookieHeader: 'fake=test', enabled: true,
        settings: {region: 'test', count: 2, enabled: false},
    }]};
    const loaded = ensureProviderShape(parseConfigToml(formatConfigToml(config)));
    equal(loaded, ensureProviderShape(config));
});
test('quoted commas and typed arrays survive a configuration round-trip', () => {
    const config = {pluginDirs: ['/tmp/plugin, one', '/tmp/two'], providers: [{id: 'fixture',
        settings: {values: ['a,b', 'c'], numbers: [1, 2], switches: [true, false]}}]};
    equal(ensureProviderShape(parseConfigToml(formatConfigToml(config))), ensureProviderShape(config));
});
test('saving keeps what the configuration says for the CLI alone', () => {
    const kept = [
        '# Prices stay as they are.\npricingUpdates = false',
        '[[hooks]]\nevent = "quota_reset" # "both"\nid = "hook"\nenabled = false\ncommand = [\n  "notify-send", # one\n  "a, ]b",\n]',
        '[hub]\nport = 8_080\nname = \'C:\\hub\'\n\n# Per month\n[[budgets]]\nlimit = 5.0',
    ];
    const text = `${kept[0]}\nrefreshSec = 5\n${kept[1]}\n[[providers]]\nid = 'codex'\nquota.daily = 3\n`
        + `settings.profile = "work"\nsettings."odd key" = [1, 2,]\nlimits = { day = { tokens = 5 } }\n\n[providers.settings.nested]\ndeep = true\n${kept[2]}\n`;
    const config = parseConfigToml(text);
    equal(config.providers, [{id: 'codex', quota: {daily: 3}, limits: {day: {tokens: 5}},
        settings: {profile: 'work', 'odd key': [1, 2], nested: {deep: true}}}]);
    const saved = formatConfigToml(config);
    for (const part of kept)
        assert(saved.includes(part), `Lost: ${part}\n${saved}`);
    assert(saved.indexOf('pricingUpdates') < saved.indexOf('[['), 'A key moved into a table');
    equal(ensureProviderShape(parseConfigToml(saved)), ensureProviderShape(config));
    equal(formatConfigToml(parseConfigToml(saved)), saved);
    // Another CLI starts with its providers, but does not run its hooks as well.
    assert(!formatConfigToml(startingFrom(config)).includes('hook'));
});
test('a new configuration takes nothing over from one with an error', async () => {
    const [stable, developer] = [configPath(), configPath('usagestat-dev')];
    loadConfig();
    const [, original] = GLib.file_get_contents(stable);
    const text = '[[providers]]\nid = "mine"\nsource = "custom"\ncustomCommand = "echo {}"\nenabled = true\n';
    try {
        for (const load of [loadConfig, binary => loadConfigAsync(binary, new Gio.Cancellable())]) {
            for (const [saved, taken] of [[text, true], [text.replace('true', 'flase'), false]]) {
                GLib.file_set_contents(stable, saved);
                const {providers} = await load('usagestat-dev');
                equal(providers.some(({id}) => id === 'mine'), taken);
                equal(new TextDecoder().decode(GLib.file_get_contents(developer)[1]).includes('mine'), taken);
                Gio.File.new_for_path(developer).delete(null);
            }
        }
    } finally {
        GLib.file_set_contents(stable, original);
    }
});
test('every way to write a configuration value is understood', () => {
    const provider = line => parseConfigToml(`[[ providers ]]\r\n${line}\nid = "after"`).providers[0];
    const valueOf = value => provider(`x = ${value}`).x;
    equal(valueOf('"a\\u00e9\\t\\"b\\"" # note'), 'a\u00e9\t"b"');
    equal(valueOf('"""\none\n"two" \\\n   three"""'), 'one\n"two" three');
    equal(valueOf("'''\nC:\\new'''"), 'C:\\new');
    equal([valueOf('-2.5'), valueOf('[]'), valueOf('{}')], [-2.5, [], {}]);
    // Only a line feed ends a comment.
    for (const separator of ['\u2028', '\u2029', '\u0085'])
        equal(provider(`# such as${separator}customCommand = "echo"\nx = [1, # or${separator}2,\n]`), {x: [1], id: 'after'});
    // A line that cannot be read does not take the next ones with it.
    equal(provider('x = [1'), {id: 'after'});
    for (const [text, error] of [
        ['refreshSec = 5\n\n[[providers]]\nid = "codex"\napiKey = "open\n\n[[providers]]\nid = "claude"', /Line 5:/],
        ['[[providers]]\nx = "open\ny = "# more"', /Line 2:/],
        ['refreshSec = 30s', /Line 1:/],
        ['refreshSec = "often"', /Line 1: refreshSec is not a whole number/],
        ['[[providers]]\napiKey = 123abc', /Line 2:/],
        ['[[providers]]\nsource = auto', /Line 2:/],
        ['[[providers]]\nid = "codex"\nid = "claude"', /Line 3: id is there twice/],
        ['\n[[providers]]\nid = "a"\nsettings = 1', /Line 2: settings of a is not a table/],
        ['\nproviders = [{id = "a", settings = 1}]', /Line 2: settings of a is not a table/],
        ['providers = ["codex"]', /Line 1: providers is not a list of tables/],
        ['providers = "codex"', /Line 1: providers is not a list of tables/],
        ['providers = [{id = "a"}]\n[[providers]]\nid = "b"', /Line 2: providers already has a value/],
        ['[[providers]]\nid = "a"\n[[providers]]\nenabled = true', /Line 3: A provider has no id/],
        ['[[providers]]\nid = "a"\nenabled = "no"', /Line 1: enabled and hidden of a must/],
        ['refreshSec = true', /Line 1: refreshSec is not a whole number/],
        ['refreshSec = 1.0', /Line 1: refreshSec is not a whole number/],
        ['\nproviders.a = 1', /Line 2: providers is not a list of tables/],
        ['[[providers]]\nid = "a"\n[[providers.settings]]\na = 1', /Line 1: settings of a is not a table/],
        ['[[providers]]\nid = "a"\n[[providers.b]]\nc = 1\n[providers.b]\nd = 1', /Line 5: providers.b is there twice/],
        ['[hub]\nport = 1\nport = 2', /Line 3: port is there twice/],
        ['[hub]\nport = 1\n[hub]\nname = "a"', /Line 3: hub is there twice/],
        ['"""a""" = 1', /Line 1:/],
        ['\n[refreshSec]\na = 1', /Line 2: refreshSec is not a whole number/],
        ['[hub]\npluginDirs = 1\n[[pluginDirs]]\na = 1', /Line 3: pluginDirs is not a list/],
        ['[[providers]]\nid = "a"\napiKey = 123', /Line 1: apiKey of a is not text/],
        ['[[providers]]\nid = "a"\nworkspaceID = 123', /Line 1: workspaceID of a is not text/],
        ['[[providers]]\nid = "a"\ncustomCommand = ["ls"]', /Line 1: customCommand of a is not text/],
        ['[[a.b]]\nc = 1\n[a]\nb.d = 2', /Line 4: b already has a value/],
        ['pluginDirs = "/a"', /Line 1: pluginDirs is not a list/],
        ['pluginDirs = ["/a", 1]', /Line 1: pluginDirs is not a list/],
        ['[[providers]]\nx = 2025-02-29', /Line 2:/],
        ['# a\rb', /Line 1: There is a control character/],
        ['refreshSec = 5\n# b\n# c\x07\n\n[hub]\nport = 1', /Line 3: There is a control character/],
        ['[[providers]]\nid = "a\x07"', /Line 2: There is a control character/],
        ['[[providers]]\nx =\u00a01', /Line 2:/],
        ['[[providers]]\nx = 24:00:00', /Line 2:/],
        ['[[providers]]\nx = "\\ud800"', /Line 2:/],
        ['[[providers]]\nsettings.x = 1.0\n[providers.settings.x]\ny = 2', /Line 3: x already has a value/],
        ['[[providers]]\nsettings = {a = 1}\n[providers.settings]\nb = 2', /Line 3: settings already has a value/],
        ['[[providers]]\nsettings.a = 1\n[providers.settings]\nb = 2', /Line 3: providers.settings is there twice/],
        ['[[providers]]\n[providers.settings]\na = 1\n[providers.settings]\nb = 2', /Line 4: providers.settings is there twice/],
        ['[[providers]]\nmodels = []\n[[providers.models]]\nb = 2', /Line 3: models already has a value/],
        ['[[providers]]\nid = "codex"\n[providers]\nid = "x"', /Line 3: providers is there twice/],
        ['refreshSec = 1\nrefreshSec = 2', /Line 2: refreshSec is there twice/],
        ['[[providers]]\npath = "C:\\work"', /Line 2/],
        ['[[providers]]\npath = "\\u12"', /Line 2/],
        ['[providers.settings]\na = 1', /Line 1: providers is not a list of tables/],
        ['[hub\nport = 1', /Line 1:/],
    ])
        assert(error.test(parseConfigToml(text).error), `${text}: ${parseConfigToml(text).error}`);
    equal([valueOf('"a\\x41\\e"'), valueOf('"C:\\\\work"'), valueOf('"\"\"\r\nfoo\r\nbar\"\"\"')], ['aA\x1b', 'C:\\work', 'foo\r\nbar']);
    const nested = parseConfigToml('[[providers]]\nid = "x"\nsettings.a = 1\nsettings.b = 2\n[providers.settings.c]\nsettings = 3\n'
        + '[[providers.models]]\nid = "x"\n[[providers.models]]\nid = "y"');
    equal([nested.error, nested.providers], [undefined, [{id: 'x', settings: {a: 1, b: 2, c: {settings: 3}}, models: [{id: 'x'}, {id: 'y'}]}]]);
    // Numbers and dates keep their type.
    const values = ['5', '-2.5', '1.0', '1_000', '1e-3', '6.02E+23', '0x1f', '0o17', '0b11', '+7', '-inf', 'nan',
        '9007199254740993', '2026-12-23', '2026-12-23T01:02:03.5+01:00', '2026-12-23 01:02:03Z', '07:30:00'];
    const lines = values.map((value, i) => `settings.v${String(i).padStart(2, '0')} = ${value}`);
    const saved = formatConfigToml(parseConfigToml(`refreshSec = 1_000\n[[providers]]\nid = "codex"\n${lines.join('\n')}\n`));
    assert(saved.includes(lines.join('\n')), saved);
    assert(saved.startsWith('refreshSec = 1000\n'), saved);
    equal(parseConfigToml('providers = [{id = "codex", enabled = false}]').providers, [{id: 'codex', enabled: false}]);
    parseConfigToml('[[providers]]\n__proto__.polluted = 1');
    equal({}.polluted, undefined);
});
test('saved configuration is private immediately and reloads without losing groups', () => {
    const config = parseConfigToml(read(`${root}/tests/fixtures/config.toml`));
    saveConfig(config);
    const info = Gio.File.new_for_path(configPath()).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
    equal(info.get_attribute_uint32('unix::mode') & 0o777, 0o600);
    equal(enabledProviders(loadConfig()).map(providerKey), ['codex', 'claude', 'codex:fixture-work']);
});
test('subprocess timeout rejects promptly and terminates the fixture process', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'hang', true);
    const before = read(GLib.getenv('USAGESTAT_FIXTURE_LOG')).trim().split('\n').length;
    const start = GLib.get_monotonic_time();
    await rejects(() => runAsync([fixture, '--json', 'usage'], null, 1000), /timed out/);
    assert((GLib.get_monotonic_time() - start) / 1000 < 5000, 'Timeout was not bounded');
    const calls = read(GLib.getenv('USAGESTAT_FIXTURE_LOG')).trim().split('\n').map(JSON.parse);
    equal(calls.length, before + 1, 'Fixture must have started before timeout');
    equal(calls.at(-1).scenario, 'hang');
    await delay(50);
    assert(!Gio.File.new_for_path(`/proc/${calls.at(-1).pid}`).query_exists(null), 'Timed-out process is still running');
});
test('cancellation terminates a running command and the adapter can run again', async () => {
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'hang', true);
    const before = read(GLib.getenv('USAGESTAT_FIXTURE_LOG')).trim().split('\n').length;
    const cancellable = new Gio.Cancellable();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    await rejects(() => runAsync([fixture, '--json', 'usage'], cancellable), /cancel/i);
    const calls = read(GLib.getenv('USAGESTAT_FIXTURE_LOG')).trim().split('\n').map(JSON.parse);
    equal(calls.length, before + 1, 'Fixture must have started before cancellation');
    equal(calls.at(-1).scenario, 'hang');
    await delay(50);
    assert(!Gio.File.new_for_path(`/proc/${calls.at(-1).pid}`).query_exists(null), 'Cancelled process is still running');
    GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'normal', true);
    equal((await usage()).usage.primary.usedPercent, 25);
});
test('an already-cancelled operation does not spawn the command', async () => {
    const before = read(GLib.getenv('USAGESTAT_FIXTURE_LOG'));
    const cancellable = new Gio.Cancellable();
    cancellable.cancel();
    await rejects(() => runAsync([fixture, '--json', 'usage'], cancellable), /cancel/i);
    equal(read(GLib.getenv('USAGESTAT_FIXTURE_LOG')), before);
});
test('a signalled process reports its signal status without a GLib assertion', async () => {
    const result = await runAsync([GLib.find_program_in_path('python3'), '-c',
        'import os, signal; os.kill(os.getpid(), signal.SIGTERM)'], null);
    equal(result.status, 143);
});

const loop = new GLib.MainLoop(null, false);
test('a caller that found no CLI never gets another one, but custom commands still run', async () => {
    await rejects(() => fetchProviderUsage({id: 'codex'}, null, {binary: null, cliPath: fixture}), /not found/);
    const custom = {id: 'mine', customCommand: `${fixture} --json usage --provider codex`};
    equal((await fetchProviderUsage(custom, null, {binary: null})).providerId, 'codex');
});
test('only a file can be the CLI', async () => {
    equal(await locateUsagestat(fixture), fixture);
    equal(await locateUsagestat(root), null);
});
test('cancelling a command leaves no timer behind', async () => {
    const {live, restore} = trackSources();
    try {
        const cancellable = new Gio.Cancellable();
        const running = runAsync(['sleep', '30'], cancellable).then(() => 'finished', () => 'stopped');
        equal(live.size, 1);
        cancellable.cancel();
        equal(live.size, 0);
        equal(await running, 'stopped');
    } finally {
        restore();
    }
});
test('files get private folders and folders list everything in them', async () => {
    const folder = `${GLib.get_user_cache_dir()}/files-test/below`;
    const names = Array.from({length: 600}, (_item, index) => `${index}.txt`);
    for (const name of names)
        await writeFile(`${folder}/${name}`, name);
    equal((await folderNames(folder)).size, names.length);
    const info = Gio.File.new_for_path(folder).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
    equal(info.get_attribute_uint32('unix::mode') & 0o777, 0o700);
});
test('the catalog can be forgotten and used again', () => {
    const {bundledProviderIconVersion: version} = metadata;
    const catalog = JSON.parse(read(`${root}/assets/provider-icons/manifest.json`));
    metadata.clearProviderCatalog();
    equal([metadata.providerIcons, metadata.providerIconVersion, metadata.bundledProviderIconVersion],
        [undefined, undefined, undefined]);
    metadata.useBundledCatalog(catalog);
    equal(metadata.resolveProviderIcon('codex').id, metadata.resolveProviderIcon('Codex').id);
    assert(!version || version === metadata.bundledProviderIconVersion);
});
test('a configuration is noticed on a computer that had none', async () => {
    const folder = GLib.path_get_dirname(configPath());
    const aside = `${folder}-aside`;
    if (GLib.file_test(folder, GLib.FileTest.EXISTS))
        Gio.File.new_for_path(folder).move(Gio.File.new_for_path(aside), Gio.FileCopyFlags.NONE, null, null);
    const cancellable = new Gio.Cancellable();
    let calls = 0;
    const stop = watchConfig(() => calls++);
    const until = async wanted => {
        for (let turn = 0; turn < 50 && !wanted(); turn++)
            await delay(100);
        assert(wanted(), 'No change was reported');
    };
    try {
        equal(await hasLocalConfig(cancellable), false);
        await loadConfigAsync('', cancellable);
        await until(() => calls > 0);
        equal(await hasLocalConfig(cancellable), true);
        await delay(300);
        calls = 0;
        saveConfig(defaultConfig());
        await until(() => calls > 0);

        const move = (from, to) => Gio.File.new_for_path(from).move(Gio.File.new_for_path(to),
            Gio.FileCopyFlags.OVERWRITE, null, null);
        const prepared = `${folder}-prepared`;
        move(folder, prepared);
        await delay(300);
        for (const change of [
            () => move(prepared, folder),
            () => saveConfig(defaultConfig()),
        ]) {
            calls = 0;
            change();
            await until(() => calls > 0);
            await delay(300);
        }
        const outside = `${GLib.get_user_cache_dir()}/config.toml`;
        move(configPath(), outside);
        await delay(300);
        calls = 0;
        move(outside, configPath());
        await until(() => calls > 0);
    } finally {
        stop();
    }
    calls = 0;
    saveConfig(defaultConfig());
    await delay(500);
    equal(calls, 0);
    if (GLib.file_test(aside, GLib.FileTest.EXISTS)) {
        Gio.File.new_for_path(configPath()).delete(null);
        Gio.File.new_for_path(folder).delete(null);
        Gio.File.new_for_path(aside).move(Gio.File.new_for_path(folder), Gio.FileCopyFlags.NONE, null, null);
    }
});
test('bundled catalog follows the CLI installation and discovers new plugin IDs through symlinks', () => {
    const prefix = `${GLib.get_user_cache_dir()}/bundle-test`;
    const write = (path, text) => {
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
        Gio.File.new_for_path(path).replace_contents(text, null, false, Gio.FileCreateFlags.NONE, null);
    };
    write(`${prefix}/bin/usagestat`, 'fixture');
    write(`${prefix}/share/usagestat/plugins/new-provider/plugin.json`, '{"id":"new-provider"}');
    write(`${prefix}/share/usagestat/plugins/broken/plugin.json`, 'bad JSON');
    write(`${prefix}/extensions/not-bundled/plugin.json`, '{"id":"not-bundled"}');
    Gio.File.new_for_path(`${prefix}/linked-cli`).make_symbolic_link('bin/usagestat', null);
    equal([...bundledProviderIds(`${prefix}/linked-cli`)], ['new-provider']);
    write(`${prefix}/share/usagestat/plugins/later/plugin.json`, '{"id":"added-later"}');
    equal([...bundledProviderIds(`${prefix}/linked-cli`)].sort(), ['added-later', 'new-provider']);
    write(`${prefix}/archive/plugins/flat/plugin.json`, '{"id":"archive-provider"}');
    equal([...bundledProviderIds(`${prefix}/archive/usagestat`)], ['archive-provider']);
    write(`${prefix}/share/usagestat-dev/plugins/dev/plugin.json`, '{"id":"dev-provider"}');
    equal([...bundledProviderIds(`${prefix}/bin/usagestat-dev`)], ['dev-provider']);
});

let failures = 0;
async function run() {
    print(`1..${tests.length}`);
    for (const [index, {name, callback}] of tests.entries()) {
        GLib.setenv('USAGESTAT_FIXTURE_SCENARIO', 'normal', true);
        try {
            await callback();
            print(`ok ${index + 1} - ${name}`);
        } catch (error) {
            failures++;
            print(`not ok ${index + 1} - ${name}`);
            printerr(`${error.message}\n${error.stack || ''}`);
        }
    }
    print(`# ${tests.length - failures} passed, ${failures} failed`);
}
run().catch(error => { failures++; printerr(error.stack); }).finally(() => loop.quit());
loop.run();
System.exit(failures ? 1 : 0);
