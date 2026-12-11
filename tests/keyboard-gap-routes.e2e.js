import { expect, test } from '@playwright/test';
import { bootMiscWithChat } from './helpers/dialog-accessibility-surfaces.js';

/*
 * Controls that have a click handler and no keyboard route of their own, and that the keyboard layer of `keyboard.js` now makes a Tab
 * stop with Enter and Space: the abort button of the composer and the thumbnails of the character gallery (the real gallery, with three
 * images that the test serves).
 */

test.describe.configure({ timeout: 120_000 });

// A 1×1 transparent PNG.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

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

        test('a thumbnail of the character gallery is a named Tab stop, and Enter and Space open its image', async ({ page, baseURL }) => {
            await bootMiscWithChat(page, baseURL, { width: viewport.width, height: viewport.height }, { motion: false });
            // The real gallery of the page, listing three images that the test serves.
            await page.route('**/api/images/list', route => route.fulfill({ json: ['k6-image-1.png', 'k6-image-2.png', 'k6-image-3.png'] }));
            await page.route('**/api/files/sanitize-filename', route => route.fulfill({ json: { fileName: 'k6-gallery' } }));
            await page.route('**/user/images/**', route => route.fulfill({ contentType: 'image/png', body: PIXEL }));
            await page.evaluate(() => document.getElementById('show_gallery_wand_button').click());
            const thumbnails = page.locator('#gallery .nGY2GThumbnail');
            await expect(thumbnails).toHaveCount(3);
            const first = thumbnails.first();
            await expect(first).toHaveAttribute('tabindex', '0');
            await expect(first).toHaveAttribute('role', 'button');
            await expect(first).toHaveAccessibleName(/k6-image-\d\.png/);
            const viewer = page.locator('[id^="draggable_"]');
            for (const key of ['Enter', 'Space']) {
                await first.focus();
                await expect(first).toBeFocused();
                await expect(viewer).toHaveCount(0);
                await page.keyboard.press(key);
                await expect(viewer.first()).toBeVisible();
                await viewer.first().locator('.dragClose').click();
                await expect(viewer).toHaveCount(0);
            }
        });
    });
}
