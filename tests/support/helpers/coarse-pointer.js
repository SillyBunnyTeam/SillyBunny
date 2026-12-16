/**
 * Whether the page has a coarse pointer. There the app does not focus a text field when a page, picker, popup or chat
 * opens, so that the soft keyboard stays down (`public/scripts/sillybunny-editor/touch-focus.js`). This module has no
 * Playwright import, so that the surface registry can use it in Jest.
 * @param {{ evaluate: (fn: () => boolean) => Promise<boolean> }} page
 * @returns {Promise<boolean>}
 */
export function hasCoarsePointer(page) {
    return page.evaluate(() => matchMedia('(pointer: coarse)').matches);
}
