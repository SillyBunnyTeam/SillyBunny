import { expect, test } from '@playwright/test';
import { bootUtilityDialogs, UTILITY_VIEWPORTS } from './helpers/utility-dialogs.js';
import { inEngines } from './support/engines.js';

/*
 * The context menu of a Quick Reply button, reached with the keyboard: rows that are Tab stops with a role, the arrow keys, submenus that
 * open and close with Right, Left and Escape, and the focus that goes back to the button. The button is a real QuickReply, drawn by its own
 * render(), so the menu opens the way the page opens it: from the secondary click, the Menu key, Shift+F10 and the expander.
 */

test.describe.configure({ timeout: 90_000 });

/** Draws a real Quick Reply button whose context menu lists Wave, Nested (with two leaves) and Nod. */
async function mountHost(page) {
    await page.evaluate(async () => {
        const { QuickReply } = await import('/scripts/extensions/quick-reply/src/QuickReply.js');
        const { QuickReplySet } = await import('/scripts/extensions/quick-reply/src/QuickReplySet.js');
        const { QuickReplyContextLink } = await import('/scripts/extensions/quick-reply/src/QuickReplyContextLink.js');
        const ran = [];
        window.__ran = ran;
        const reply = (label, extra = {}) => QuickReply.from({ label, title: '', message: `/pass ${label}`, icon: '', showLabel: true, isHidden: false, contextList: [], ...extra });
        const makeSet = (name, replies) => {
            const set = QuickReplySet.from({ name });
            set.qrList = replies;
            set.execute = qr => ran.push(qr.label);
            QuickReplySet.list.push(set);
            return set;
        };
        makeSet('K6 Leaves', [reply('Leaf one'), reply('Leaf two')]);
        makeSet('K6 Extras', [reply('Wave'), reply('Nested', { contextList: [QuickReplyContextLink.from({ set: 'K6 Leaves', isChained: false })] }), reply('Nod')]);
        const host = reply('Host', { contextList: [QuickReplyContextLink.from({ set: 'K6 Extras', isChained: false })] });
        const dom = host.render();
        dom.id = 'k6-qr-host';
        dom.style.cssText = 'position:fixed;left:120px;top:420px;z-index:2000';
        document.body.append(dom);
    });
    return page.locator('#k6-qr-host');
}

const menuOf = page => page.locator('.ctx-blocker > .ctx-menu');

inEngines(() => {
    for (const viewport of UTILITY_VIEWPORTS) {
        const size = `${viewport.width}×${viewport.height}`;

        test(`the Menu key and Shift+F10 on a Quick Reply button open its menu on the first row, and a secondary click focuses the menu at ${size}`, async ({ page }) => {
            await bootUtilityDialogs(page, viewport);
            const host = await mountHost(page);
            await expect(host).toHaveAttribute('tabindex', '0');
            const rows = menuOf(page).locator(':scope > .ctx-item');

            for (const key of ['ContextMenu', 'Shift+F10']) {
                await host.focus();
                await page.keyboard.press(key);
                await expect(rows.first()).toBeFocused();
                await page.keyboard.press('Escape');
                await expect(menuOf(page)).toHaveCount(0);
                await expect(host).toBeFocused();
            }

            await host.click({ button: 'right' });
            await expect(menuOf(page)).toBeFocused();
            await expect(menuOf(page)).toHaveAttribute('role', 'menu');
            await page.keyboard.press('ArrowDown');
            await expect(rows.first()).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(menuOf(page)).toHaveCount(0);

            // The expander is a click: it is not a secondary click, so it opens the menu on its first row too.
            await host.locator('.qr--button-expander').click();
            await expect(rows.first()).toBeFocused();
        });

        test(`the rows of the Quick Reply menu are menu items that the arrow keys walk, Enter runs, and submenus keep their state at ${size}`, async ({ page }) => {
            await bootUtilityDialogs(page, viewport);
            const host = await mountHost(page);
            await host.focus();
            await page.keyboard.press('ContextMenu');
            const rows = menuOf(page).locator(':scope > .ctx-item');
            await expect(rows).toHaveText(['Wave', 'Nested⋮', 'Nod']);
            for (const row of await rows.all()) {
                await expect(row).toHaveAttribute('tabindex', '0');
                await expect(row).toHaveAttribute('role', 'menuitem');
            }
            await expect(rows.first()).toBeFocused();
            await page.keyboard.press('ArrowDown');
            await expect(rows.nth(1)).toBeFocused();
            await expect(rows.nth(1)).toHaveAttribute('aria-haspopup', 'menu');
            await expect(rows.nth(1)).toHaveAttribute('aria-expanded', 'false');
            await page.keyboard.press('End');
            await expect(rows.nth(2)).toBeFocused();
            await page.keyboard.press('ArrowDown');
            await expect(rows.first()).toBeFocused();
            await page.keyboard.press('ArrowUp');
            await expect(rows.nth(2)).toBeFocused();
            await page.keyboard.press('Home');
            await expect(rows.first()).toBeFocused();

            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowRight');
            const subMenu = page.locator('.ctx-blocker > .ctx-sub-menu');
            const leaves = subMenu.locator(':scope > .ctx-item');
            await expect(subMenu).toHaveAttribute('role', 'menu');
            await expect(leaves).toHaveText(['Leaf one', 'Leaf two']);
            await expect(leaves.first()).toBeFocused();
            await expect(rows.nth(1)).toHaveAttribute('aria-expanded', 'true');
            await page.keyboard.press('ArrowDown');
            await expect(leaves.nth(1)).toBeFocused();

            // Left closes the submenu, and so does Escape, which leaves the menu itself open; the next Escape closes the menu.
            await page.keyboard.press('ArrowLeft');
            await expect(subMenu).toHaveCount(0);
            await expect(rows.nth(1)).toBeFocused();
            await expect(rows.nth(1)).toHaveAttribute('aria-expanded', 'false');
            await page.keyboard.press('ArrowRight');
            await expect(leaves.first()).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(subMenu).toHaveCount(0);
            await expect(menuOf(page)).toBeVisible();
            await expect(rows.nth(1)).toBeFocused();
            await expect(rows.nth(1)).toHaveAttribute('aria-expanded', 'false');
            await page.keyboard.press('Escape');
            await expect(menuOf(page)).toHaveCount(0);
            await expect(host).toBeFocused();

            await page.keyboard.press('ContextMenu');
            await page.keyboard.press('End');
            await page.keyboard.press('Enter');
            await expect.poll(() => page.evaluate(() => window.__ran)).toEqual(['Nod']);
        });
    }
});
