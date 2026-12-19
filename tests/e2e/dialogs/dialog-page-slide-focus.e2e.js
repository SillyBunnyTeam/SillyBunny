import { expect, test } from '@playwright/test';
import { DESKTOP, PHONE, SURFACES } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

// A pushed page slides in over the page under it, inside a box that clips it. Tab and Shift+Tab move the focus into the sliding
// page, and a browser scrolls a box that only hides its overflow to show the focused control. The slide is held at its start,
// where the page is still out of the box.

inEngines(() => {
    for (const viewport of [DESKTOP, PHONE]) {
        test(`Tab and Shift+Tab into a page that slides in leave the pages box unscrolled at ${viewport.width}x${viewport.height}`, async ({ page, baseURL }) => {
            const surface = SURFACES.find(entry => entry.id === 'tag-manager');
            const context = await surface.boot(page, baseURL, viewport, { motion: true });
            await surface.open(page, context);
            const scrolled = () => page.evaluate(() => {
                const box = document.querySelector('dialog[open] .sb-dialog__pages');
                return [box.scrollLeft, box.scrollTop];
            });

            // An animation that starts from now on is held at its first frame, so the keys land inside the slide at every speed of the machine.
            await page.evaluate(() => {
                const animate = Element.prototype.animate;
                Element.prototype.animate = function hold(...args) {
                    const animation = animate.apply(this, args);
                    animation.pause();
                    return animation;
                };
            });
            await page.locator('#tag_view_list .tag_view_item[id="qa-tag-alpha"]').focus();
            await page.keyboard.press('Enter');
            await expect(page.locator('dialog[open] .sb-dialog__page.is-sliding')).toHaveCount(1);

            const offsets = [];
            for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab']) {
                await page.keyboard.press(key);
                offsets.push(await scrolled());
            }
            await page.evaluate(() => document.getAnimations().filter(animation => animation.playState !== 'idle').forEach(animation => animation.finish()));

            expect(offsets, 'the pages box is not scrolled by the focus that moves into the sliding page').toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
        });
    }
});
