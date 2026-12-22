// Small building blocks shared by the panel and the popup.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {clampPercent} from './format.js';

const MIN_FILL = 5;

export function label(text, styleClass, params = {}) {
    return new St.Label({text: String(text), style_class: styleClass, ...params});
}

export function wrappedLabel(text, styleClass) {
    const actor = label(text, styleClass);
    actor.clutter_text.set({
        line_wrap: true,
        line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.NONE,
    });
    return actor;
}

export function column(styleClass, params = {}) {
    return new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: styleClass, ...params});
}

export function dot(color, size) {
    return new St.Widget({
        style: `background-color: ${color}; width: ${size}px; height: ${size}px; border-radius: ${Math.ceil(size / 2)}px;`,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

export const separator = () => new St.Widget({style_class: 'usagestat-separator'});

export function button(child, styleClass, onClicked) {
    const actor = new St.Button({child, style_class: styleClass, can_focus: true});
    actor.connect('clicked', onClicked);
    return actor;
}

export function iconButton(iconName, onClicked) {
    return button(new St.Icon({icon_name: iconName, icon_size: 16}), 'usagestat-icon-button', onClicked);
}

export function actionButton(text, iconName, onClicked) {
    const box = new St.BoxLayout({style_class: 'usagestat-action-button-box'});
    box.add_child(new St.Icon({icon_name: iconName, icon_size: 14, y_align: Clutter.ActorAlign.CENTER}));
    box.add_child(new St.Label({text, y_align: Clutter.ActorAlign.CENTER}));
    return button(box, 'usagestat-action-button', onClicked);
}

/** The filled width of a bar. Any usage at all stays visible. */
export function fillWidth(percent, width) {
    const clamped = clampPercent(percent);
    return clamped > 0 ? Math.max(MIN_FILL, Math.round(width * clamped / 100)) : 0;
}

/** A circle filled like a pie chart. */
export function pieChart(percent, size, color) {
    const [red, green, blue] = (color.match(/[0-9a-f]{2}/gi) ?? ['ff', 'ff', 'ff']).map(hex => parseInt(hex, 16) / 255);
    const area = new St.DrawingArea({width: size, height: size, y_align: Clutter.ActorAlign.CENTER});
    area.connect('repaint', () => {
        const context = area.get_context();
        const [width, height] = area.get_surface_size();
        const radius = Math.min(width, height) * 10 / 24;
        const top = -Math.PI / 2;
        context.translate(width / 2, height / 2);
        context.setSourceRGBA(red, green, blue, 0.18);
        context.arc(0, 0, radius, 0, 2 * Math.PI);
        context.fill();
        context.setSourceRGBA(red, green, blue, 1);
        context.moveTo(0, 0);
        context.arc(0, 0, radius, top, top + clampPercent(percent) / 100 * 2 * Math.PI);
        context.fill();
        context.$dispose();
    });
    return area;
}
