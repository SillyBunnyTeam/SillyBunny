import { expect, test } from '@playwright/test';
import { bootMiscWithChat } from './helpers/dialog-accessibility-surfaces.js';

/*
 * Controls that have a click handler and no keyboard route of their own, and that the keyboard layer of `keyboard.js` now makes a Tab
 * stop with Enter and Space: the abort button of the composer and the thumbnails of the character gallery. The Help window's
 * sidebar divider is a separator that the arrow keys move; Enter and Space belong to no part of that pattern.
 */

test.describe.configure({ timeout: 120_000 });

const VIEWPORTS = [
    { name: '1440×900', width: 1440, height: 900 },
    { name: '390×844', width: 390, height: 844 },
];

/** Counts the clicks that a control gets, without running anything else that its click does. */
const countClicks = (page, selector) => page.evaluate((query) => {
    window.__clicks = 0;
    document.querySelector(query).addEventListener('click', () => { window.__clicks += 1; });
}, selector);

const clicks = page => page.evaluate(() => window.__clicks);

for (const viewport of VIEWPORTS) {
    test.describe(`at ${viewport.name}`, () => {
        test.use({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.width === 390, isMobile: viewport.width === 390 });

        test('the abort button of the composer is a named Tab stop that Enter and Space press', async ({ page, baseURL }) => {
            await bootMiscWithChat(page, baseURL, { width: viewport.width, height: viewport.height }, { motion: false });
            // The button shows while a reply is being made; the page shows it the same way.
            await page.evaluate(() => {
                document.querySelector('#send_form')?.classList.add('sb-generating-controls');
                const stop = document.querySelector('#mes_stop');
                stop.style.display = 'flex';
                stop.classList.add('active');
            });
            const stop = page.locator('#mes_stop');
            await expect(stop).toBeVisible();
            await expect(stop).toHaveAttribute('tabindex', '0');
            await expect(stop).toHaveAccessibleName('Abort request');
            await countClicks(page, '#mes_stop');
            await stop.focus();
            await expect(stop).toBeFocused();
            await page.keyboard.press('Enter');
            await expect.poll(() => clicks(page)).toBe(1);
            await page.keyboard.press('Space');
            await expect.poll(() => clicks(page)).toBe(2);
        });

        test('a thumbnail of the character gallery is a named Tab stop that Enter and Space press', async ({ page, baseURL }) => {
            await bootMiscWithChat(page, baseURL, { width: viewport.width, height: viewport.height }, { motion: false });
            // nanogallery2 draws each thumbnail as a div with a click handler and the label inside it.
            await page.evaluate(() => {
                const thumbnail = document.createElement('div');
                thumbnail.className = 'nGY2GThumbnail nGY2GThumbnail_l1';
                thumbnail.id = 'k6-gallery-thumbnail';
                thumbnail.style.cssText = 'position:fixed;left:20px;top:20px;width:80px;height:80px;z-index:99999';
                thumbnail.textContent = 'audit-image-1.png';
                document.body.append(thumbnail);
            });
            const thumbnail = page.locator('#k6-gallery-thumbnail');
            await expect(thumbnail).toHaveAttribute('tabindex', '0');
            await expect(thumbnail).toHaveAttribute('role', 'button');
            await expect(thumbnail).toHaveAccessibleName('audit-image-1.png');
            await countClicks(page, '#k6-gallery-thumbnail');
            await thumbnail.focus();
            await page.keyboard.press('Enter');
            await expect.poll(() => clicks(page)).toBe(1);
            await page.keyboard.press('Space');
            await expect.poll(() => clicks(page)).toBe(2);
        });
    });
}
