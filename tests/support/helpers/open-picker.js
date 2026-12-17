/**
 * The shared picker that is open now: a popover on desktop, a bottom sheet on phones.
 *
 * Closing a picker sets `hidden` on it at once and keeps it in the DOM until its exit animation ends. A bare
 * `.sb-picker` therefore matches the old picker and the new one for a moment, and strict mode fails when a
 * second picker opens right after a first one closed. `:not([hidden])` names the open picker only.
 */
export const OPEN_PICKER_POPOVER = '.sb-picker:not([hidden])';
export const OPEN_PICKER_SHEET = '.sb-picker-sheet:not([hidden])';

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} [mobile] True for the bottom sheet, false for the popover.
 */
export function openPicker(page, mobile) {
    return page.locator(mobile ? OPEN_PICKER_SHEET : OPEN_PICKER_POPOVER);
}
