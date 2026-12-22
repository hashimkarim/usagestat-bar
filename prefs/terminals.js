import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {_} from './i18n.js';

/** Every known terminal as [program, name, options before the command]. */
const terminals = () => [
    ['kgx', _('GNOME Console'), ['--']],
    ['ptyxis', _('Ptyxis'), ['--']],
    ['gnome-terminal', _('GNOME Terminal'), ['--']],
    ['x-terminal-emulator', _('System default terminal'), ['-e']],
    ['konsole', _('Konsole'), ['-e']],
    ['yakuake', _('Yakuake'), ['-e']],
    ['xfce4-terminal', _('Xfce Terminal'), ['-e']],
    ['alacritty', _('Alacritty'), ['-e']],
    ['kitty', _('Kitty'), []],
    ['ghostty', _('Ghostty'), ['-e']],
    ['foot', _('Foot'), []],
    ['xterm', _('XTerm'), ['-e']],
    ['urxvt', _('rxvt-unicode'), ['-e']],
    ['wezterm', _('WezTerm'), ['start']],
    ['terminator', _('Terminator'), ['-e']],
    ['tilix', _('Tilix'), ['-e']],
    ['lxterminal', _('LXTerminal'), ['-e']],
    ['mate-terminal', _('MATE Terminal'), ['-e']],
    ['guake', _('Guake'), ['--execute-command=']],
    ['st', _('st'), ['-e']],
    ['terminology', _('Terminology'), ['-e']],
    ['sakura', _('Sakura'), ['-e']],
    ['contour', _('Contour'), ['terminal']],
    ['rio', _('Rio'), ['-e']],
    ['qterminal', _('QTerminal'), ['-e']],
    ['cool-retro-term', _('Cool Retro Term'), ['-e']],
];

// These want the whole command as one argument.
const TAKES_ONE_ARGUMENT = ['xfce4-terminal', 'terminator', 'lxterminal', 'mate-terminal', 'qterminal'];

/** The installed terminals as [program, name]. */
export const installedTerminals = () => terminals()
    .filter(([program]) => GLib.find_program_in_path(program))
    .map(([program, name]) => [program, name]);

function terminalArgv(program, script) {
    const [, , options] = terminals().find(([known]) => known === program);
    const command = `bash -lc ${GLib.shell_quote(script)}`;
    if (program === 'guake')
        return [program, `${options[0]}${command}`];
    if (TAKES_ONE_ARGUMENT.includes(program))
        return [program, ...options, command];
    return [program, ...options, 'bash', '-lc', script];
}

/** Runs a command in the preferred terminal, or in the first one that starts. Returns whether one did. */
export function runInTerminal(argv, preferred) {
    const command = argv.map(argument => GLib.shell_quote(argument)).join(' ');
    const script = [
        `printf '\\033[1m$ %s\\033[0m\\n' ${GLib.shell_quote(command)}`,
        command,
        'status=$?',
        'printf "\\nExit status: %s\\n" "$status"',
        'read -r -p "Press enter to close..."',
    ].join('; ');
    const programs = installedTerminals().map(([program]) => program)
        .sort((a, b) => (b === preferred) - (a === preferred));
    return programs.some(program => {
        try {
            Gio.Subprocess.new(terminalArgv(program, script), Gio.SubprocessFlags.NONE);
            return true;
        } catch (error) {
            console.error(`UsageStat Bar: failed to launch ${program}: ${error.message}`);
            return false;
        }
    });
}
