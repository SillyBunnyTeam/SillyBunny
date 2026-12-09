import { expect } from '@playwright/test';

/**
 * Records every animation that the code starts inside a dialog host, at the moment it starts. A test that polls
 * `getAnimations()` for a running slide misses one that starts after the poll's last look or ends between two looks;
 * the record keeps the animation either way, and `playState` tells whether it has ended.
 *
 * The dialog starts its slides with `Element.animate()`, so the wrapper sees all of them. The one-millisecond holds
 * that the dialog keeps for a shadow and a floor are no part of a slide and stay out of the record.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function watchDialogAnimations(page) {
    await page.evaluate(() => {
        if (!window.__dialogAnimationWatch) {
            const started = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function watchedAnimate(...args) {
                const animation = animate.apply(this, args);
                if (this.closest('dialog.sb-dialog-host') && animation.effect.getComputedTiming().endTime > 1) started.push(animation);
                return animation;
            };
            window.__dialogAnimationWatch = started;
        }
        window.__dialogAnimationWatch.length = 0;
    });
}

/**
 * Waits until an animation has started since the last call and every animation of the record has ended, then clears
 * the record for the next step.
 * @param {import('@playwright/test').Page} page
 */
export async function expectDialogAnimated(page) {
    await expect.poll(() => page.evaluate(() => window.__dialogAnimationWatch.length), { message: 'no animation started' }).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => window.__dialogAnimationWatch.every(animation => animation.playState !== 'running' && animation.playState !== 'pending'))).toBe(true);
    await page.evaluate(() => { window.__dialogAnimationWatch.length = 0; });
}
