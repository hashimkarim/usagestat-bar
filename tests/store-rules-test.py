#!/usr/bin/env python3
"""Checks the code GNOME reviews against the rules of extensions.gnome.org.

https://gjs.guide/extensions/review-guidelines/review-guidelines.html
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LONGEST_LINE = 200
IMPORT = re.compile(r"""^(?:import|export)\s(?:[^'"]*?\sfrom\s)?['"]([^'"]+)['"]""", re.M)
BLOCKING = re.compile(
    r'\b(?:load_contents|replace_contents|load_bytes|query_info|query_exists|make_directory_with_parents'
    r'|enumerate_children|communicate_utf8|communicate|wait|wait_check|send_and_read|spawn_command_line_sync'
    r'|spawn_sync|file_get_contents|file_set_contents)\(')
SHELL_ONLY = {'St', 'Clutter', 'Meta', 'Shell'}
PREFERENCES_ONLY = {'Gtk', 'Gdk', 'Adw'}


def imports(path):
    return IMPORT.findall(path.read_text())


def graph(entry):
    """Every module that starting `entry` also loads."""
    found, pending = set(), [ROOT / entry]
    while pending:
        path = pending.pop()
        if path in found:
            continue
        found.add(path)
        pending += [(path.parent / name).resolve() for name in imports(path) if name.startswith('.')]
    return found


def libraries(modules):
    return {match[1] for path in modules for name in imports(path) if (match := re.match(r'gi://(\w+)', name))}


SHELL = graph('extension.js')
PREFERENCES = graph('prefs.js')


class StoreRules(unittest.TestCase):
    def test_processes_only_load_their_own_toolkit(self):
        self.assertEqual(libraries(SHELL) & PREFERENCES_ONLY, set())
        self.assertEqual(libraries(PREFERENCES) & SHELL_ONLY, set())

    def test_shell_never_waits_for_files_or_processes(self):
        found = [f'{path.relative_to(ROOT)}: {match[0]}' for path in SHELL for match in BLOCKING.finditer(path.read_text())]
        self.assertEqual(found, [])

    def test_code_is_readable(self):
        long = [f'{path.relative_to(ROOT)}:{number}' for path in SHELL | PREFERENCES
                for number, line in enumerate(path.read_text().splitlines(), 1) if len(line) > LONGEST_LINE]
        self.assertEqual(long, [])

    def test_preferences_modules_stay_out_of_shell(self):
        self.assertEqual([path for path in SHELL if path.is_relative_to(ROOT / 'prefs')], [])

    def test_every_shipped_module_is_used(self):
        shipped = {path for folder in ('core', 'hub', 'prefs', 'shell') for path in (ROOT / folder).glob('*.js')}
        self.assertEqual(shipped - SHELL - PREFERENCES, set())


if __name__ == '__main__':
    unittest.main()
