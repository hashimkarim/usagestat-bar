// Both GNOME's preferences window and the desktop app use these pages. Only
// GNOME can translate them, so the host brings its own function.
let translate = text => text;

export function setTranslator(gettext) {
    translate = gettext;
}

export const _ = text => translate(text);
