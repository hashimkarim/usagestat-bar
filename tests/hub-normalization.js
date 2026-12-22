import Gio from 'gi://Gio';
import {normalizeBackendSnapshot, normalizeCostSummary} from '../core/cli.js';
const fixture = JSON.parse(new TextDecoder().decode(Gio.File.new_for_path('tests/fixtures/hub/snapshot.json').load_contents(null)[1]));
const now = Date.parse('2026-12-19T00:30:00Z');
function check(value, name) {
    if (!value) throw new Error(name);
    print(`ok - ${name}`);
}
const options = {hub: true, now};
const summary = normalizeCostSummary(fixture.costs.claude, options);
check(summary.lines[0].cost === 11.05 && summary.lines[1].cost === 21.4, 'UTC cost dates');
check(normalizeCostSummary(null, options) === null, 'absent costs stay unavailable');
const zero = normalizeCostSummary({daily: [{date: '2026-12-19', totalCost: 0, costKnown: false}], totals: {totalCost: 0, costKnown: false}}, options);
check(zero.lines[0].cost === 0 && !zero.lines[0].costKnown && zero.lines[1].costKnown, 'uncertain zero differs from absent day');
check(normalizeCostSummary({daily: [], totals: {totalCost: 0}}, options).lines[0].cost === 0, 'known zero remains visible');
const original = fixture.providers[0].snapshot;
const input = {...original, pace: {text: 'pace'}, metrics: [
    {...original.metrics[0], id: 'expired', label: 'Same', resetsAt: '2026-12-18T00:00:00Z'},
    {...original.metrics[1], id: 'survivor', label: 'Same'},
    {type: 'text', label: 'Today', value: '$42 billing'},
]};
const normalized = normalizeBackendSnapshot(input, 'claude', options);
check(normalized.usage.primary.id === 'survivor', 'surviving stable window ID');
check(normalized.resetWindows.includes('Same') && normalized.pace === null, 'offline expiry clears pace and records label');
check(normalized.usage.extraTextLines[0].value === '$42 billing', 'hub billing survives normalization');
check(normalizeBackendSnapshot(input, 'claude').usage.extraTextLines.length === 0, 'local billing filtering unchanged');
check(input.metrics.length === 3 && input.resetWindows.length === 0, 'source reading not mutated');
