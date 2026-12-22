#!/usr/bin/env bash
set -euo pipefail
source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
test_root="$(mktemp -d -t usagestat-install-check.XXXXXX)"
trap 'rm -rf -- "$test_root"' EXIT
# Exercise invocation from outside the checkout and installation over a dev link.
cd "$test_root"
"$source_dir/build.sh" "$test_root/extension.zip"
mkdir "$test_root/old-link-target"
printf '%s\n' 'must survive' > "$test_root/old-link-target/sentinel"
install_target="$test_root/data/gnome-shell/extensions/usagestat-bar@hashimkarim"
mkdir -p "$(dirname "$install_target")"
ln -s "$test_root/old-link-target" "$install_target"
XDG_DATA_HOME="$test_root/data" "$source_dir/install.sh"
test -f "$test_root/old-link-target/sentinel"
test ! -L "$install_target"
python3 - "$test_root/extension.zip" "$install_target" "$source_dir" <<'PY'
import json
from pathlib import Path
import sys
import zipfile
archive, target = sys.argv[1:3]
expected = {'extension.js', 'prefs.js', 'core', 'hub', 'prefs', 'shell', 'stylesheet.css',
            'metadata.json', 'schemas', 'assets', 'LICENSE'}
with zipfile.ZipFile(archive) as package:
    paths = package.namelist()
    assert {name.split('/')[0] for name in paths} == expected
    assert 'schemas/gschemas.compiled' not in paths
    assert json.loads(package.read('metadata.json'))['uuid'] == 'usagestat-bar@hashimkarim'
    root = Path(sys.argv[3])
    modules = {str(path.relative_to(root)) for folder in ('core', 'hub', 'prefs', 'shell')
               for path in (root / folder).rglob('*') if path.is_file()} | {'extension.js', 'prefs.js'}
    folders = ('core/', 'hub/', 'prefs/', 'shell/')
    packaged = {name for name in paths if not name.endswith('/') and (name.startswith(folders) or name.endswith('.js'))}
    assert packaged == modules, packaged ^ modules
    prefix = 'assets/provider-icons/'
    assert not any(name.startswith(prefix + folder) for name in paths for folder in ['react/', 'sources/', 'scripts/'])
    assert not any(name.startswith(prefix) and name.endswith('.js') for name in paths)
    assert prefix + 'LICENSE' in paths and prefix + 'NOTICE' in paths
    catalog = json.loads(package.read(prefix + 'manifest.json'))
    for icon in catalog['icons'].values():
        for artwork in [icon, *icon.get('artworks', {}).values()]:
            for style in ['monochrome', 'color']:
                if style in artwork:
                    assert prefix + artwork[style] in paths
    for name in paths:
        if not name.endswith('/'):
            assert Path(target, name).read_bytes() == package.read(name), name
assert Path(target, 'schemas/gschemas.compiled').is_file()
print('Passed: runtime-only archive, installed files match, schemas compile, dev-link target preserved')
PY
