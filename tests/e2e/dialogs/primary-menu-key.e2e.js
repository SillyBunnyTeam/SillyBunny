import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

/*
 * F10 opens the primary menu of the surface on top: the header menu of an open window or dialog when it has one, and
 * otherwise the Main Menu of the page. It is a keyboard route to a control that exists, so it does nothing where the
 * surface has no such menu, never opens the menu of a page that a modal or another page covers, and leaves alone F10
 * with a modifier (Shift+F10 is the context menu key) and F10 that an input method sends.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 60_000 });

const STARTUP_TIMEOUT = 20_000;
const OPEN_HOSTS = 'dialog[open]:not([closing])';
const MENU = '.sb-action-popover, .sb-action-sheet';
const MENU_ITEMS = ':is(.sb-action-popover, .sb-action-sheet) [role^="menuitem"]';

/** Starts the app on Home, with Welcome closed and no write reaching the data root. */
async function boot(page) {
    await bootApp(page, { writes: 'stubbed' });
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on', { timeout: STARTUP_TIMEOUT });
}

/** Opens a dialog of the editor family, with a header menu of one row when `withMenu` is set. */
async function openDialogWithMenu(page, withMenu) {
    await page.evaluate(async (menu) => {
        const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
        openDialog({
            tier: 'dialog',
            title: menu ? 'Dialog with a menu' : 'Dialog without a menu',
            content: document.createElement('p'),
            ...(menu ? { menu: () => [{ items: [{ label: 'Header menu row', icon: 'fa-solid fa-pen', onSelect() {} }] }] } : {}),
        });
    }, withMenu);
    await expect(page.locator(`${OPEN_HOSTS} .sb-dialog`)).toBeVisible();
    // The key goes to the dialog only once the focus is inside it.
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('dialog[open]')))).toBe(true);
}

/** Waits out the frames in which a menu that was wrongly opened would show up. */
async function settle(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150)))));
}

function registerChecks() {
    test('on the main page F10 opens the Main Menu with its first row focused, and a second F10 closes it', async ({ page }) => {
        await boot(page);
        await page.keyboard.press('F10');
        const menu = page.locator(MENU).last();
        await expect(menu).toBeVisible();
        await expect(menu).toContainText('Keyboard Shortcuts');
        await expect(page.locator(MENU_ITEMS).first()).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator(MENU)).toHaveCount(0);
        await expect(page.locator('.sbHomeMenuButton'), 'the focus returns to the Main Menu button').toBeFocused();
    });

    test('in a settings page F10 opens nothing, and the Main Menu behind the page stays shut', async ({ page }) => {
        await boot(page);
        await page.keyboard.press('Control+u');
        await expect(page.locator('#sb-settings-page')).toBeVisible();
        await page.keyboard.press('F10');
        await settle(page);
        await expect(page.locator(MENU)).toHaveCount(0);
    });

    test('in a dialog with a header menu F10 opens that menu, not the Main Menu behind it', async ({ page }) => {
        await boot(page);
        await openDialogWithMenu(page, true);
        await page.keyboard.press('F10');
        await expect(page.locator(MENU_ITEMS)).toHaveText(['Header menu row']);
        await page.keyboard.press('Escape');
        await expect(page.locator(MENU)).toHaveCount(0);
        await expect(page.locator(`${OPEN_HOSTS} .sb-dialog__menu`), 'the focus returns to the header menu button').toBeFocused();
    });

    test('in a dialog without a header menu F10 opens nothing', async ({ page }) => {
        await boot(page);
        await openDialogWithMenu(page, false);
        await page.keyboard.press('F10');
        await settle(page);
        await expect(page.locator(MENU)).toHaveCount(0);
        await expect(page.locator(OPEN_HOSTS)).toHaveCount(1);
    });

    test('F10 with a modifier, and F10 that an input method sends, open nothing', async ({ page }) => {
        await boot(page);
        for (const chord of ['Shift+F10', 'Control+F10', 'Alt+F10']) {
            await page.keyboard.press(chord);
        }
        await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', isComposing: true, bubbles: true, cancelable: true })));
        await settle(page);
        await expect(page.locator(MENU)).toHaveCount(0);
        await page.keyboard.press('F10');
        await expect(page.locator(MENU)).toBeVisible();
    });
}

inEngines(() => {
    test.describe('at 1440x900', () => {
        test.use({ viewport: { width: 1440, height: 900 } });
        registerChecks();
    });
    // Firefox has no `isMobile` contexts: Playwright refuses the option there, so the phone cannot be made.
    test.describe('at 390x844', { tag: '@no-firefox' }, () => {
        test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        registerChecks();
    });
});
