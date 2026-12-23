// Runs the usagestat CLI the way the settings say.
import {runAsync} from '../core/cli.js';
import {configPath} from '../core/config.js';
import {findAiUsage} from '../core/localSetup.js';
import {_} from './i18n.js';

export const settingsBinary = settings => findAiUsage(settings.get_string('usagestat-cli-path')) || '';

export const settingsPluginDir = settings => settings.get_string('usagestat-plugin-dir').trim();

/** The global options every usagestat command needs. */
export function usagestatArgv(settings, args, {json = false, configFile = null} = {}) {
    const binary = settingsBinary(settings);
    if (!binary)
        throw new Error(_('usagestat CLI was not found on PATH or in common install locations.'));
    const pluginDir = settingsPluginDir(settings);
    return [
        binary,
        ...json ? ['--json'] : [],
        '--config', configFile ?? configPath(binary),
        ...pluginDir ? ['--plugin-dir', pluginDir] : [],
        ...args,
    ];
}

export const firstLine = text => text.trim().split('\n')[0];

/** Runs a command and returns its output. Fails with its first line of errors. */
export async function runChecked(argv, cancellable, input = null) {
    const {stdout, stderr, status} = await runAsync(argv, cancellable, undefined, input);
    if (status !== 0)
        throw new Error(firstLine(stderr || stdout) || _('Exited with status %s').format(status));
    return {stdout, stderr};
}
