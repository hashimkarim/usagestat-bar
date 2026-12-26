#!/usr/bin/env python3
"""Black-box checks through public D-Bus and a real panel in a private session."""
from collections import Counter
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import traceback
import gi
gi.require_version('Gio', '2.0')
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf, Gio, GLib
from interactions import Pointer

OUT = Path('/out')
TARGET = sys.argv[1]
BUS = 'io.github.HashimK.UsageStatBar'
OBJECT = '/io/github/HashimK/UsageStatBar'
IFACE = BUS + '1'
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
checks = []

def call(method, signature=None, value=None):
    return bus.call_sync(BUS, OBJECT, IFACE, method, GLib.Variant(signature, value) if signature else None,
                         None, Gio.DBusCallFlags.NONE, 5000, None).unpack()

def state():
    return json.loads(call('GetSnapshot')[0])

def wait_for(predicate, timeout=25):
    deadline = time.monotonic() + timeout
    error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value: return value
        except Exception as exc: error = exc
        time.sleep(.15)
    raise AssertionError(f'Timed out; last error: {error}')

def check(name, function):
    function()
    checks.append({'name':name, 'passed':True})
    print(f'Passed: {name}', flush=True)

def plasma_parent():
    return {**os.environ, 'WAYLAND_DISPLAY': os.environ['USAGESTAT_LAB_PARENT_DISPLAY']}

def plasma_click(x, y):
    # KWin only takes the click from an input device that stays connected.
    plasma_pointer.move(x - 5, y)
    time.sleep(.3)
    plasma_pointer.move(x, y)
    time.sleep(.3)
    plasma_pointer.button(1)

def screenshot(name):
    # These clients poll every two seconds. Capture after their next update,
    # otherwise a correct model can leave the screenshot on the previous state.
    time.sleep(3 if TARGET in ['plasma', 'i3', 'bspwm'] else .7)
    if TARGET == 'plasma':
        subprocess.run(['grim', str(OUT / name)], check=True, timeout=10, env=plasma_parent())
    elif TARGET in ['sway','budgie','cosmic','hyprland'] and os.environ.get('USAGESTAT_LAB_INPUT') != 'x11':
        subprocess.run(['grim', str(OUT / name)], check=True, timeout=10)
    else:
        subprocess.run(['magick', 'import', '-window', 'root', str(OUT / name)], check=True, timeout=10)

def scenario(name):
    (OUT / 'fixture-state.json').write_text(json.dumps({'scenario': name}))
    before = state()['revision']
    call('Refresh')
    return wait_for(lambda: s if (s := state())['revision'] > before and not s['loading'] else None)

def setting(key, value):
    subprocess.run(['gsettings', 'set', BUS, key, value], check=True)

def tray_setting(key, value):
    subprocess.run(['gsettings', 'set', BUS + '.Tray', key, value], check=True)

def registered():
    return bus.call_sync('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.freedesktop.DBus.Properties',
        'Get', GLib.Variant('(ss)', ('org.kde.StatusNotifierWatcher', 'RegisteredStatusNotifierItems')),
        None, Gio.DBusCallFlags.NONE, 3000, None).unpack()[0]

def item_call(item, interface, method, signature, values, path=None):
    name, _, suffix = item.partition('/')
    path = path or ('/' + suffix if suffix else '/StatusNotifierItem')
    return bus.call_sync(name, path, interface, method, GLib.Variant(signature, values),
        None, Gio.DBusCallFlags.NONE, 5000, None).unpack()

def mapped(title):
    if TARGET == 'plasma':
        # KWin's own window search; it lists open windows by title.
        found = bus.call_sync('org.kde.KWin', '/WindowsRunner', 'org.kde.krunner1', 'Match', GLib.Variant('(s)', (title,)),
            None, Gio.DBusCallFlags.NONE, 5000, None).unpack()[0]
        return any(title in match[1] for match in found)
    if TARGET == 'cosmic':
        from toplevels import titles
        return any(title in item for item in titles())
    if TARGET == 'hyprland':
        result = subprocess.run(['hyprctl','clients','-j'], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return any(title in c['title'] for c in json.loads(result.stdout))
    if TARGET in ['sway', 'budgie', 'cosmic', 'hyprland']:
        result = subprocess.run(['wlrctl', 'toplevel', 'list'], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return title in result.stdout
    return subprocess.run(['xdotool','search','--onlyvisible','--name', title], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).returncode == 0

def popup_colors(name):
    """Colors on a grid over the area where the native popup opens."""
    pix = GdkPixbuf.Pixbuf.new_from_file(str(OUT / name))
    data, stride, channels = pix.get_pixels(), pix.get_rowstride(), pix.get_n_channels()
    return Counter(tuple(data[y*stride+x*channels:y*stride+x*channels+3]) for y in range(60, 720, 4) for x in range(16, 490, 4))

def flat_share(name):
    colors = popup_colors(name)
    return max(colors.values()) / sum(colors.values())

def details_visible():
    # The COSMIC applet owns a panel popup. It is not a toplevel window and the
    # compositor lists no popups, so look for its flat surface on the screen.
    if TARGET != 'cosmic': return mapped('UsageStat Bar')
    screenshot('.popup.png')
    return flat_share('01-panel.png') < .3 and flat_share('.popup.png') > .5

try:
    initial = wait_for(lambda: s if not (s := state())['loading'] and len(s['providers']) == 3 else None)
    def initial_check():
        assert len(initial['panel']) == 2
        assert initial['providers'][0]['used'] == 25
        assert initial['providers'][0]['percent'] == 75
        assert initial['providers'][2]['parent'] == 'codex'
        assert len(initial['providers'][0]['cost']['lines']) == 3
    check('fixture accounts, grouping, default session meter and costs', initial_check)

    if TARGET in ['lxqt', 'budgie', 'cosmic']:
        def tray_check():
            call('EnableTray')
            wait_for(lambda: len(registered()) == 1)
            time.sleep(1)
            assert len(registered()) == 1, registered()
        check('one indicator registered with the real desktop tray by default', tray_check)
        def resize_tray():
            tray_setting('provider-mode', 'count')
            for count in [2, 1, 2]:
                tray_setting('provider-count', str(count))
                wait_for(lambda: len(registered()) == count)
        check('removing and restoring indicators leaves no stale tray items', resize_tray)
        def menu_check():
            item = registered()[0]
            props = item_call(item, 'org.freedesktop.DBus.Properties', 'GetAll', '(s)', ('org.kde.StatusNotifierItem',))[0]
            assert sorted((w,h,len(data)) for w,h,data in props['IconPixmap']) == [(size,size,size*size*4) for size in [16,22,24,32,48,64]]
            layout = item_call(item, 'com.canonical.dbusmenu', 'GetLayout', '(iias)', (0,-1,[]), props['Menu'])[1]
            assert {'Show usage','Refresh','Tray settings','Preferences','Quit UsageStat'} <= {entry[1]['label'] for entry in layout[2]}
        check('tray pixmaps and context menu implement the desktop protocol', menu_check)
    else:
        time.sleep(4)
        log = (OUT / 'panel.log').read_text()
        # Linux keeps the first 15 characters of a process name.
        required = {'xfce':'xfce4-panel', 'plasma':'plasmashell', 'cinnamon':'cinnamon', 'mate':'mate-panel', 'i3':'usagestat-polyb','bspwm':'usagestat-polyb','sway':'waybar','hyprland':'waybar'}[TARGET]
        subprocess.run(['pgrep','-x',required], check=True, stdout=subprocess.DEVNULL)
        assert not any(error in log for error in ['GLib-GIO-ERROR', 'JS ERROR', 'Error loading applet', 'TypeError:', 'ReferenceError:']), log[-3000:]
        assert 'io.github.HashimK.usagestat' not in log or 'Error loading' not in log
        checks.append({'name':'panel process launched; screenshot requires visual review', 'passed':True})
    def meter_drawn():
        # A slow panel can still be laying out the widget; a click would miss it.
        screenshot('01-panel.png')
        pix = GdkPixbuf.Pixbuf.new_from_file(str(OUT / '01-panel.png'))
        data, stride, channels = pix.get_pixels(), pix.get_rowstride(), pix.get_n_channels()
        return sum(data[y*stride+x*channels:y*stride+x*channels+3] == b'\x8a\xb4\xf8'
                   for y in range(pix.get_height()) for x in range(pix.get_width())) >= 20
    check('usage meter drawn in the panel', lambda: wait_for(meter_drawn))
    if TARGET == 'plasma':
        os.environ['USAGESTAT_INPUT_DISPLAY'] = os.environ['USAGESTAT_LAB_PARENT_DISPLAY']
        plasma_pointer = Pointer()
        plasma_click(60, 18)
        def popup_shown():
            # The popup is translucent; the selected provider's tab is solid.
            screenshot('07-native-popup.png')
            return popup_colors('07-native-popup.png')[(47, 125, 246)] > 150
        def native_popup():
            assert popup_colors('01-panel.png')[(47, 125, 246)] < 20
            wait_for(popup_shown)
        check('clicking the Plasma widget opens its native popup', native_popup)
        assert not any(error in (OUT / 'panel.log').read_text() for error in ['TypeError:', 'ReferenceError:'])
        plasma_click(1200, 700)
    if TARGET in ['lxqt', 'budgie', 'cosmic']:
        item_call(registered()[0], 'org.kde.StatusNotifierItem', 'Activate', '(ii)', (0,0))
    elif TARGET in ['xfce','cinnamon','mate','i3','bspwm']:
        x, y = (100, 984) if TARGET == 'cinnamon' else (100, 16)
        subprocess.run(['xdotool','mousemove',str(x),str(y),'click','1'],check=True)
    else:
        call('Details', '(s)', ('codex',))
    check('mapped GTK provider details window', lambda: wait_for(details_visible))
    call('Select', '(s)', ('codex',))
    screenshot('02-details.png')

    def switch():
        call('Cycle', '(i)', (1,))
        assert state()['active'] == 'claude'
        call('Select', '(s)', ('codex',))
        assert state()['active'] == 'codex'
    check('provider switching', switch)

    def display():
        setting('display-mode', 'used')
        wait_for(lambda: state()['mode'] == 'used')
        assert state()['providers'][0]['percent'] == 25
        setting('provider-usage-settings', '{"codex":{"panelUsageTier":"secondary"}}')
        wait_for(lambda: state()['providers'][0]['used'] == 80)
    check('settings update panel selection and used/remaining mode', display)
    screenshot('03-used.png')
    setting('provider-usage-settings', '{}')
    failed = scenario('failure')
    check('backend failure remains visible', lambda: (_ for _ in ()).throw(AssertionError('no error')) if not failed['providers'][0]['error'] else None)
    screenshot('04-error.png')
    recovered = scenario('normal')
    assert not recovered['providers'][0]['error']
    checks.append({'name':'backend recovers on next refresh', 'passed':True})
    if TARGET == 'lxqt':
        def notifications():
            setting('usage-thresholds', '[{"id":"warning","label":"Warning","percent":75,"color":"#f6d32d","notify":true}]')
            scenario('warning')
            wait_for(lambda: 'AI usage threshold crossed' in (OUT / 'notifications.log').read_text())
            screenshot('06-notification.png')
            before = (OUT / 'notifications.log').read_text().count('AI usage threshold crossed')
            scenario('warning')
            scenario('normal')
            time.sleep(.5)
            assert (OUT / 'notifications.log').read_text().count('AI usage threshold crossed') == before
            setting('usage-thresholds', '[{"id":"warning","label":"Warning","percent":75,"color":"#f6d32d","notify":false}]')
        check('real notification daemon receives upward crossings only', notifications)
    def supplementary():
        setting('show-pace', 'true')
        value = scenario('enriched')['providers'][0]
        assert value['credits'] == 17 and value['codeReview'] == 63
        assert value['windows'][-1]['format']['currency'] == 'EUR'
        assert value['serviceStatus']['description'] == 'Fixture service degradation'
        assert value['pace']['etaSeconds'] == 7200
    check('paid quota currency, credits, code review, pace and service status reach the view', supplementary)
    call('Details', '(s)', ('codex',))
    screenshot('08-supplementary.png')
    def appearance():
        setting('panel-pinned-providers', '["claude","codex"]')
        setting('panel-components', 'text,logo,bar,percent')
        setting('panel-usage-bar-count', '3')
        setting('provider-logo-fill-mode', 'pie')
        setting('usage-thresholds', '[{"id":"custom","label":"Custom","percent":20,"color":"#b35cff","notify":false}]')
        wait_for(lambda: state()['panel'] == ['claude', 'codex'] and state()['appearance']['bars'] == 3)
        assert state()['providers'][0]['color'] == '#b35cff'
    check('pin order, component order, multiple windows and custom threshold color', appearance)
    screenshot('09-appearance.png')
    if TARGET in ['plasma','cinnamon','mate','xfce','sway','hyprland']:
        if TARGET == 'plasma':
            subprocess.run(['gdbus','call','--session','--dest','org.kde.plasmashell','--object-path','/PlasmaShell',
                '--method','org.kde.PlasmaShell.evaluateScript',
                'var ps = panels(); for (var i=0;i<ps.length;i++) { var ws=ps[i].widgets(); for(var j=0;j<ws.length;j++) { if(ws[j].type === "io.github.HashimK.usagestat") ps[i].location="left"; } }'],check=True,stdout=subprocess.DEVNULL)
        elif TARGET == 'cinnamon':
            subprocess.run(['gsettings','set','org.cinnamon','panels-enabled',"['1:0:left']"],check=True)
        elif TARGET == 'mate':
            subprocess.run(['gsettings','set','org.mate.panel.toplevel:/org/mate/panel/toplevels/top/','orientation','left'],check=True)
        elif TARGET == 'xfce':
            subprocess.run(['xfconf-query','-c','xfce4-panel','-p','/panels/panel-1/mode','-n','-t','uint','-s','1'],check=True)
        else:
            config = json.loads(Path('/tmp/waybar.json').read_text())
            config.pop('height', None)
            config.update({'position':'left','width':40})
            config['cffi/usagestat']['vertical'] = True
            Path('/tmp/waybar.json').write_text(json.dumps(config))
            subprocess.run(['pkill','-x','waybar'],check=True)
            time.sleep(.5)
            with (OUT / 'panel-vertical.log').open('w') as log:
                subprocess.Popen(['waybar','-c','/tmp/waybar.json','-s','/src/platforms/waybar/style.css'],stdout=log,stderr=log)
        time.sleep(2)
        if TARGET == 'mate':
            window = subprocess.check_output(['xdotool','search','--onlyvisible','--name','^UsageStat Bar$'],text=True).splitlines()[0]
            subprocess.run(['xdotool','windowactivate','--sync',window,'key','Escape'],check=True)
            wait_for(lambda: not mapped('UsageStat Bar'))
            subprocess.run(['xdotool','mousemove','16','110','click','1'],check=True)
            check('rotated MATE indicator remains clickable beyond its old horizontal height', lambda: wait_for(lambda: mapped('UsageStat Bar')))
        screenshot('10-vertical.png')
        checks.append({'name':'native vertical panel configured; screenshot requires visual review','passed':True})
    if TARGET == 'sway':
        subprocess.run(['swaymsg','create_output'],check=True,stdout=subprocess.DEVNULL)
        outputs = json.loads(subprocess.check_output(['swaymsg','-t','get_outputs','-r'],text=True))
        assert len(outputs) == 2
        second = outputs[-1]['name']
        subprocess.run(['swaymsg',f'output {second} mode 1920x1080 scale 2'],check=True,stdout=subprocess.DEVNULL)
        subprocess.run(['swaymsg',f'[app_id="io.github.HashimK.UsageStatBar"] move container to output {second}'],check=True,stdout=subprocess.DEVNULL)
        (OUT / 'scaled-outputs.json').write_text(subprocess.check_output(['swaymsg','-t','get_outputs','-r'],text=True))
        screenshot('11-two-outputs.png')
        checks.append({'name':'two real compositor outputs with mixed 1x/2x scale and moved details window','passed':True})
    call('Preferences', '(s)', ('',))
    check('mapped existing preferences outside GNOME', lambda: wait_for(lambda: mapped('UsageStat Preferences')))
    time.sleep(3)  # A mapped window can still be unpainted with software rendering.
    screenshot('05-preferences.png')
    for name in ['many-windows','no-cost','cost-failure','legacy','array','zero','full']:
        value = scenario(name)
        assert not value['providers'][0]['error'], (name, value)
        if name == 'many-windows': assert len(value['providers'][0]['windows']) == 6
        if name in ['no-cost','cost-failure']: assert value['providers'][0]['cost'] is None
    checks.append({'name':'extra windows, optional cost, legacy, array and boundary fixtures', 'passed':True})
    scenario('normal')
    (OUT / 'snapshot.json').write_text(json.dumps(state(), indent=2))
    call('Quit')
    time.sleep(.5)
    subprocess.run(['usagestat-bar','snapshot'], stdout=subprocess.DEVNULL, check=True, timeout=15)
    check('service restart preserves appearance settings', lambda: wait_for(lambda: state()['mode'] == 'used'))
    call('Quit')
except Exception as error:
    try: screenshot('failure-desktop.png')
    except Exception: pass
    checks.append({'name':'desktop check failure', 'passed':False,'error':str(error),'traceback':traceback.format_exc()})
    print(traceback.format_exc(), file=sys.stderr)
finally:
    (OUT / 'result.json').write_text(json.dumps({'target':TARGET,'checks':checks,'passed':all(c['passed'] for c in checks)}, indent=2))
sys.exit(0 if all(c['passed'] for c in checks) else 1)
