#!/usr/bin/env python3
"""Checks the code GNOME reviews against the rules of extensions.gnome.org.

https://gjs.guide/extensions/review-guidelines/review-guidelines.html
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LONGEST_LINE = 200
IMPORT = re.compile(r"""^(?:import|export)\s(?:[^'"]*?\sfrom\s)?['"]([^'"]+)['"]""", re.M)
BLOCKING = re.compile(
    r'\b(?:load_contents|replace_contents|load_bytes|query_info|query_exists|make_directory_with_parents'
    r'|enumerate_children|communicate_utf8|communicate|wait|wait_check|send_and_read|spawn_command_line_sync'
    r'|spawn_sync|file_get_contents|file_set_contents|file_test|file_read_link|mkdir_with_parents|unlink'
    r'|make_directory|make_symbolic_link|set_attribute_\w+|delete|trash|copy|move|read_bytes|write_bytes)\('
    r'|\.close\((?:null)?\)')
# Methods that share a name with a blocking one but never touch a file.
HARMLESS = re.compile(r'\baccess\.set_attribute_uint32\(|\b(?:loader|_menu)\.close\(|\b(?:errors|listeners|usage|_reached)\.delete\(')
METADATA = {'uuid', 'name', 'description', 'shell-version', 'settings-schema', 'gettext-domain', 'url',
            'donations', 'version-name'}
DEPRECATED = re.compile(r'\bimports\.|gi://(?:Mainloop|Lang|ByteArray)|\b(?:ByteArray|Mainloop|Lang)\.')
SHELL_ONLY = {'St', 'Clutter', 'Meta', 'Shell'}
PREFERENCES_ONLY = {'Gtk', 'Gdk', 'Adw'}


def imports(path):
    source = path.read_text()
    assert not re.search(r'\bimport\(', source), f'{path}: a dynamic import hides what the module loads'
    return IMPORT.findall(source)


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
        found = [f'{path.relative_to(ROOT)}:{number}: {line.strip()}' for path in SHELL
                 for number, line in enumerate(path.read_text().splitlines(), 1)
                 if BLOCKING.search(HARMLESS.sub('', line))]
        self.assertEqual(found, [])

    def test_modules_are_current(self):
        self.assertEqual([path for path in SHELL | PREFERENCES if DEPRECATED.search(path.read_text())], [])

    def test_code_is_readable(self):
        long = [f'{path.relative_to(ROOT)}:{number}' for path in SHELL | PREFERENCES
                for number, line in enumerate(path.read_text().splitlines(), 1) if len(line) > LONGEST_LINE]
        self.assertEqual(long, [])

    def test_preferences_modules_stay_out_of_shell(self):
        self.assertEqual([path for path in SHELL if path.is_relative_to(ROOT / 'prefs')], [])
        self.assertEqual([path for path in PREFERENCES if path.is_relative_to(ROOT / 'shell')], [])

    def test_every_shipped_module_is_used(self):
        shipped = {path for folder in ('core', 'hub', 'prefs', 'shell') for path in (ROOT / folder).rglob('*.js')}
        self.assertEqual(shipped - SHELL - PREFERENCES, set())

    def test_every_setting_is_used(self):
        schema = next((ROOT / 'schemas').glob('*.xml')).read_text()
        code = '\n'.join(path.read_text() for path in SHELL | PREFERENCES)
        unused = [key for key in re.findall(r'<key name="([^"]+)"', schema)
                  if key not in code and not key.startswith('usagestat-shortcut-')]
        self.assertEqual(unused, [])

    def test_metadata_says_what_is_needed(self):
        metadata = json.loads((ROOT / 'metadata.json').read_text())
        self.assertEqual(metadata.keys() - METADATA, set())
        if any('get_clipboard' in path.read_text() for path in SHELL | PREFERENCES):
            self.assertIn('clipboard', metadata['description'].lower())


if __name__ == '__main__':
    unittest.main()
