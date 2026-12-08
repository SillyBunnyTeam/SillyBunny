/*
 * A window that carries a picture beside its content is wider by the width of that picture. The Dialog and Window
 * tiers read `--sb-dialog-aside` in their width rules (`css/sillybunny-theme.css`, `.sb-dialog--dialog` and
 * `.sb-dialog--window`), so the content column keeps the width that the tier gives it. A sheet ignores the property:
 * its width is the screen.
 */

const PROPERTY = '--sb-dialog-aside';

/**
 * Dispatched on the surface in the task that writes or removes the width. A layout inside the window that follows the
 * width of the window in a frame of its own, such as a sidebar, can listen and follow at once, so that the code that
 * widens the window reads the content at its new width.
 */
export const DIALOG_ASIDE_EVENT = 'sb-dialog-aside';

/**
 * @param {HTMLElement} surface The `.sb-dialog` element.
 * @returns {number} The extra width in CSS pixels, 0 when none is set.
 */
export function readDialogAside(surface) {
    const value = Number.parseFloat(surface.style.getPropertyValue(PROPERTY));
    return Number.isFinite(value) ? value : 0;
}

/**
 * @param {HTMLElement} surface The `.sb-dialog` element.
 * @param {number} pixels Extra width in CSS pixels. 0 or less removes it.
 */
export function writeDialogAside(surface, pixels) {
    if (pixels > 0) {
        surface.style.setProperty(PROPERTY, `${pixels}px`);
    } else {
        surface.style.removeProperty(PROPERTY);
    }
    surface.dispatchEvent(new Event(DIALOG_ASIDE_EVENT));
}
