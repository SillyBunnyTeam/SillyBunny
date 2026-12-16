import { expect } from '@playwright/test';

/**
 * Waits until the focus is inside an overlay that a click or a key has just opened (an action menu, a sheet, a picker,
 * a side panel). An overlay moves the focus into itself in an animation frame after it is shown, and that step takes
 * the focus back from a row or a field that a test focused earlier. A key press, a row `focus()` or a `fill()` that
 * comes before the step goes to the wrong element, and the text of a `fill()` is lost when the step runs inside it.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string | import('@playwright/test').Locator} overlay A CSS selector of the overlay (several may be listed), or its locator.
 */
export async function waitForFocusInside(page, overlay) {
    const focusIsInside = typeof overlay === 'string'
        ? () => page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), overlay)
        : () => overlay.evaluate(node => node.contains(document.activeElement));
    await expect.poll(focusIsInside).toBe(true);
}
