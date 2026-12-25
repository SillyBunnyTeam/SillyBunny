import { expect } from '@playwright/test';

const SELECT_ITEM = page => page.getByRole('menuitem', { name: 'Select', exact: true });

/**
 * A row of a list opens its menu on the secondary click, the Menu key and Shift+F10, and none of them starts selection: the Select
 * item of that menu does, with that row chosen (DESIGN.md, Menus and Popovers, Selection Mode).
 *
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {import('@playwright/test').Locator} options.row The row to use. It is the same row for every route.
 * @param {import('@playwright/test').Locator} options.root The element that carries `data-selection-mode`.
 * @param {import('@playwright/test').Locator} [options.focusTarget] The control of the row that takes the keyboard, the row by default.
 * @param {import('@playwright/test').Locator} [options.pointerTarget] The part of the row that the secondary click hits, the row by default.
 * A row with a text field at its centre needs another part, because a field keeps its own menu.
 * @param {import('@playwright/test').Locator} [options.rowCheck] The check of the row, which is set once the selection has started.
 */
export async function expectRowMenuStartsSelection(page, { row, root, focusTarget = row, pointerTarget = row, rowCheck = row.locator('.sb-selection-check') }) {
    const select = SELECT_ITEM(page);
    const expectMenuOnly = async () => {
        await expect(select).toBeVisible();
        await expect(root).toHaveAttribute('data-selection-mode', 'false');
    };
    // Escape gives the focus back to the control that opened the menu, which is the row or a button inside it.
    const closeMenu = async () => {
        await page.keyboard.press('Escape');
        await expect(select).toBeHidden();
        await expect.poll(() => row.evaluate(node => node.contains(document.activeElement)), { message: 'the focus is on the row or in it after Escape' }).toBe(true);
    };

    await pointerTarget.click({ button: 'right' });
    await expectMenuOnly();
    await closeMenu();

    await focusTarget.focus();
    await page.keyboard.press('ContextMenu');
    await expectMenuOnly();
    await expect(select).toBeFocused();
    await closeMenu();

    await focusTarget.focus();
    await page.keyboard.press('Shift+F10');
    await expectMenuOnly();
    await closeMenu();

    await pointerTarget.click({ button: 'right' });
    await select.click();
    await expect(root).toHaveAttribute('data-selection-mode', 'true');
    await expect(rowCheck).toBeChecked();
    await expect(root.locator('.sb-selection-check:checked')).toHaveCount(1);
}
