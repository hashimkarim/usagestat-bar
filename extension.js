import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {UsageIndicator} from './shell/indicator.js';

export default class UsageStatBarExtension extends Extension {
    enable() {
        this._indicator = new UsageIndicator(this);
    }

    disable() {
        this._indicator.destroy();
        this._indicator = null;
    }
}
