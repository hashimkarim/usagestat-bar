import {ExtensionPreferences, gettext} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {fillPreferencesWindow} from './prefs/window.js';

export default class UsageStatBarPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        fillPreferencesWindow(window, this.getSettings(), {gettext});
    }
}
