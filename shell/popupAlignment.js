import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const ALIGNMENTS = {left: 0, center: 0.5, right: 1};

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

/**
 * Lines the popup's edges up with the whole panel button.
 *
 * Shell aligns the arrow inside the popup's rounded corners instead, so its
 * position is corrected here. Only this extension's own menu is changed.
 */
export class PopupAlignment {
    constructor(menu, settings) {
        this._menu = menu;
        this._settings = settings;
        const pointer = menu._boxPointer;
        const reposition = pointer._reposition.bind(pointer);
        pointer._reposition = box => {
            reposition(box);
            this._align(pointer, box);
        };
        this._laterId = 0;
        // Icons load after the popup opens and can make the button wider.
        menu.sourceActor.connectObject('notify::allocation', () => this._realign(), this);
        this.update();
    }

    destroy() {
        this._menu.sourceActor.disconnectObject(this);
        // Uncovers Shell's own method again.
        delete this._menu._boxPointer._reposition;
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
    }

    // An actor cannot ask for a new layout while it is being laid out.
    _realign() {
        if (this._laterId || !this._menu.isOpen)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._menu._boxPointer.queue_relayout();
            return false;
        });
    }

    update() {
        this._menu._arrowAlignment = this._alignment;
        this._menu._boxPointer.setSourceAlignment(this._alignment);
    }

    get _alignment() {
        return ALIGNMENTS[this._settings.get_string('popup-alignment')] ?? ALIGNMENTS.center;
    }

    _align(pointer, box) {
        const source = pointer._sourceActor;
        if (!source)
            return;
        const isHorizontal = [St.Side.TOP, St.Side.BOTTOM].includes(pointer._arrowSide);
        const [sourceX, sourceY] = source.get_transformed_position();
        const [sourceWidth, sourceHeight] = source.get_transformed_size();
        const [, , width, height] = pointer.get_preferred_size();
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.findIndexForActor(source));
        const [start, length, size, areaStart, areaLength] = isHorizontal
            ? [sourceX, sourceWidth, width, area.x, area.width]
            : [sourceY, sourceHeight, height, area.y, area.height];

        const theme = pointer.get_theme_node();
        const inset = theme.get_length('-arrow-rise');
        const position = clamp(start + (length - size) * this._alignment,
            areaStart + inset, areaStart + areaLength - size - inset);
        const [isValid, x, y] = pointer.get_parent().transform_stage_point(
            isHorizontal ? position : sourceX, isHorizontal ? sourceY : position);
        if (!isValid)
            return;
        box.set_origin(isHorizontal ? Math.round(x) : box.x1, isHorizontal ? box.y1 : Math.round(y));

        // Keep the arrow out of the rounded corners. It never moves the popup.
        const corner = theme.get_length('-arrow-border-radius') + theme.get_length('-arrow-base') / 2;
        pointer.setArrowOrigin(clamp(start + length / 2 - position, corner, size - corner));
    }
}
