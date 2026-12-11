import { expect } from '@playwright/test';
import { waitForFocusInside } from './overlay-focus.js';

/*
 * The arrow keys of an open menu: Down and Up move the focus from row to row and wrap, Home and End go to the first and the
 * last, and the focus stays inside the menu. A menu opened from the keyboard puts the focus on its first row.
 */

/** The index of the row that holds the focus, or -1, and how many rows are shown; rows that are not shown are not counted. */
function readFocusedRow(page, { node, rows }) {
    return page.evaluate(({ nodeSelector, rowSelector }) => {
        const shown = [...document.querySelector(nodeSelector).querySelectorAll(rowSelector)].filter(row => row.getClientRects().length > 0);
        return { index: shown.findIndex(row => row === document.activeElement || row.contains(document.activeElement)), count: shown.length };
    }, { nodeSelector: node, rowSelector: rows });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ node: string, rows: string }} menu The menu's selector and the selector of its rows
 */
export async function expectArrowKeysMoveBetweenRows(page, menu) {
    // The rows that apply to the backend are decided after the menu is shown, so the count is read each time.
    const expectFocus = async (message, isExpected) => {
        await expect.poll(async () => isExpected(await readFocusedRow(page, menu)), { message }).toBe(true);
    };
    const press = async (key, label, isExpected) => {
        await page.keyboard.press(key);
        await expectFocus(`${key} moves the focus to ${label}`, isExpected);
    };
    await expectFocus('a menu opened from the keyboard puts the focus on its first row', ({ index }) => index === 0);
    expect((await readFocusedRow(page, menu)).count).toBeGreaterThanOrEqual(3);

    await press('ArrowDown', 'the second row', ({ index }) => index === 1);
    await press('ArrowDown', 'the third row', ({ index }) => index === 2);
    await press('ArrowUp', 'the second row', ({ index }) => index === 1);
    await press('End', 'the last row', ({ index, count }) => index === count - 1);
    await press('ArrowDown', 'the first row, past the end', ({ index }) => index === 0);
    await press('ArrowUp', 'the last row, past the start', ({ index, count }) => index === count - 1);
    await press('Home', 'the first row', ({ index }) => index === 0);
}

/**
 * The arrow keys over the controls of a popover or a sheet, which the test names itself (by role or label) so that the
 * implementation's own idea of a control cannot make the test agree with it. The walk starts on the first control, or on the
 * frame when `from` is 'frame'.
 * @param {import('@playwright/test').Page} page
 * @param {{ first: import('@playwright/test').Locator[], last: import('@playwright/test').Locator, from?: 'row'|'frame' }} walk
 *     `first` holds the first controls in order (at least two), `last` the last control of the surface
 */
export async function expectArrowKeysWalkControls(page, { first, last, from = 'row' }) {
    if (from === 'frame') {
        // The surface takes the focus in an animation frame after it opens. An arrow key that comes first goes to the trigger,
        // which the surface reads as a scroll outside it and closes.
        await waitForFocusInside(page, '.sb-action-popover, .sb-action-sheet');
        await page.keyboard.press('ArrowDown');
    }
    await expect(first[0]).toBeFocused();
    for (const control of first.slice(1)) {
        await page.keyboard.press('ArrowDown');
        await expect(control).toBeFocused();
    }
    await page.keyboard.press('ArrowUp');
    await expect(first.at(-2)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(first.at(-1)).toBeFocused();
    // End is pressed on a control that does not use it: a one-line field keeps it for its caret.
    await page.keyboard.press('End');
    await expect(last).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(first[0]).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(last).toBeFocused();
    await page.keyboard.press('Home');
    await expect(first[0]).toBeFocused();
}
