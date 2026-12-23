import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {watchProviderIcons} from '../core/providerIconUpdates.js';
import {DisplaySettings} from './displaySettings.js';
import {Logos} from './logos.js';
import {PanelView} from './panelView.js';
import {PopupAlignment} from './popupAlignment.js';
import {PopupView, scrollStep} from './popupView.js';
import {UsageStore} from './usageStore.js';

// Settings that change nothing on screen.
const NOT_SHOWN = ['preferences-provider', 'provider-usage-windows', 'tools-terminal',
    'scroll-to-switch-provider', 'scroll-popup-to-switch-provider'];

/** The button in the top bar with its popup. Owns everything the extension runs. */
export const UsageIndicator = GObject.registerClass(
class UsageIndicator extends PanelMenu.Button {
    constructor(extension) {
        super(0.5, _('UsageStat Bar'));
        this.add_style_class_name('usagestat-panel-button');
        this.settings = extension.getSettings();
        this.display = new DisplaySettings(this.settings);
        this.store = new UsageStore(this.settings, this.display, () => this.update());
        this.logos = new Logos({
            folder: `${extension.path}/assets/provider-icons`,
            display: this.display,
            settings: this.settings,
            manifest: provider => this.store.manifest(provider),
            changed: () => this.update(),
        });
        const shared = {settings: this.settings, display: this.display, store: this.store, logos: this.logos};
        this.panelView = new PanelView(shared);
        this.add_child(this.panelView);
        this.popup = new PopupView({...shared, menu: this.menu, extension, refresh: () => this.refresh()});
        this._alignment = new PopupAlignment(this.menu, this.settings);

        this.menu.connectObject('open-state-changed', (_menu, isOpen) => {
            const [pinned] = this.store.pinnedKeys;
            if (isOpen && pinned && pinned !== this.store.activeId)
                this.store.activate(pinned);
        }, this);
        this.connect('scroll-event', (_actor, event) => this._onScroll(event));
        this.settings.connectObject('changed', (_settings, key) => this._onSettingChanged(key), this);
        this._addShortcuts();
        this._startTimer();
        Main.panel.addToStatusArea(extension.uuid, this,
            this.settings.get_int('panel-index'), this.settings.get_string('panel-position'));
        this.update();
        this._watchIcons();
        this.store.start();
    }

    destroy() {
        this.settings.disconnectObject(this);
        this.menu.disconnectObject(this);
        this._removeShortcuts();
        this._stopTimer();
        this._stopIconUpdates?.();
        this._alignment.destroy();
        this.popup.destroy();
        this.logos.destroy();
        this.store.destroy();
        super.destroy();
    }

    update() {
        this.panelView.update();
        this.popup.update();
    }

    async refresh() {
        this.logos.refresh();
        await this.store.refresh();
    }

    async _watchIcons() {
        try {
            await this.logos.loadCatalog();
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`UsageStat Bar: failed to read the icon library: ${error.message}`);
            return;
        }
        // The extension can be disabled just as the library is ready.
        if (this.logos.isDestroyed)
            return;
        this._stopIconUpdates = watchProviderIcons((_status, changed) => {
            if (changed)
                this.update();
        });
    }

    _addShortcuts() {
        const actions = {
            toggle: () => this.menu.toggle(),
            previous: () => this.store.step(-1),
            next: () => this.store.step(1),
            refresh: () => this.refresh(),
            preferences: () => this.popup.openPreferences(),
        };
        const modes = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP;
        this._shortcuts = Object.keys(actions).map(name => `usagestat-shortcut-${name}`);
        for (const [name, action] of Object.entries(actions)) {
            Main.wm.addKeybinding(`usagestat-shortcut-${name}`, this.settings,
                Meta.KeyBindingFlags.NONE, modes, action);
        }
    }

    _removeShortcuts() {
        for (const shortcut of this._shortcuts)
            Main.wm.removeKeybinding(shortcut);
    }

    _startTimer() {
        this._stopTimer();
        const minutes = this.settings.get_int('refresh-interval');
        if (minutes <= 0)
            return;
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTimer() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
    }

    _onSettingChanged(key) {
        if (NOT_SHOWN.includes(key) || this._shortcuts.includes(key))
            return;
        switch (key) {
        case 'usage-source':
        case 'source-selected':
            this.store.syncSource();
            break;
        case 'hub-hidden-entries':
            this.store.updateHubEntries();
            break;
        case 'usagestat-cli-path':
        case 'usagestat-plugin-dir':
            this.store.restart();
            break;
        case 'panel-position':
        case 'panel-index':
            this._move();
            break;
        case 'refresh-interval':
            this._startTimer();
            break;
        case 'popup-alignment':
            this._alignment.update();
            break;
        }
        this.update();
    }

    _move() {
        const boxes = {left: Main.panel._leftBox, center: Main.panel._centerBox, right: Main.panel._rightBox};
        const box = boxes[this.settings.get_string('panel-position')] ?? boxes.right;
        this.container.get_parent()?.remove_child(this.container);
        box.insert_child_at_index(this.container, this.settings.get_int('panel-index'));
    }

    _onScroll(event) {
        const step = scrollStep(event);
        if (!step || !this.settings.get_boolean('scroll-to-switch-provider'))
            return Clutter.EVENT_PROPAGATE;
        this.store.stepUnpinned(step);
        return Clutter.EVENT_STOP;
    }
});
