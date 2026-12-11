import { expect } from '@playwright/test';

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
 * @param {{ node: string, rows: string, from?: 'row'|'frame' }} menu The menu's selector, the selector of its rows, and where the
 *     focus is when it opens: on its first row (the default), or on its frame, which the first arrow key leaves for the first row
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
    if (menu.from === 'frame') {
        await press('ArrowDown', 'the first row, from the frame', ({ index }) => index === 0);
    }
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

/** The controls of a popover that takes the Tab key as a trap: the selector that the popover's own Tab handling uses. */
export const POPOVER_CONTROLS = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
