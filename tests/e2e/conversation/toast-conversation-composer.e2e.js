import { expect, test } from '@playwright/test';
import { openDetailsApp, seedAndOpen } from '../../support/helpers/conversation-details.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { NOTIFICATION_FORM_SELECTOR, TOAST_FORM_SELECTOR, TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { inEngines } from '../../support/engines.js';

/*
 * In the Conversation style the composer is `#sb_conversation_form`, and `#form_sheld` of the Roleplay style is hidden. A
 * toast and a notification that sit at the bottom stay above the composer and against its sides, as they do over the
 * composer of the Roleplay style (toast-composer-cover.e2e.js).
 */

const STAY = { timeOut: 0, extendedTimeOut: 0, stays: true };
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const aboveComposer = (box, composer) => expect(box.bottom, 'the message ends above the top of the composer').toBeLessThanOrEqual(composer.top + 1);

/** What each position of the toasts holds against the composer: every one ends above it, and a bottom one sits against its sides. */
const CHECKS = {
    'toast-top-left': aboveComposer,
    'toast-top-center': aboveComposer,
    'toast-top-right': aboveComposer,
    'toast-bottom-left': (box, composer) => {
        aboveComposer(box, composer);
        expect(box.left, 'it starts at the left side of the composer').toBeGreaterThanOrEqual(composer.left - 1);
    },
    'toast-bottom-center': (box, composer) => {
        aboveComposer(box, composer);
        expect(Math.abs(box.centre - composer.centre), 'it is centred on the composer').toBeLessThanOrEqual(1);
    },
    'toast-bottom-right': (box, composer) => {
        aboveComposer(box, composer);
        expect(box.right, 'it ends at the right side of the composer').toBeGreaterThanOrEqual(composer.right - 1);
    },
};

test.use({ contextOptions: { reducedMotion: 'no-preference' } });

/**
 * Waits until the placement has been written for the composer where it is now, and no message and no container is moving,
 * so that a box that is read is the one it rests at. A bar that moves while messages are shown makes the containers glide to
 * their new place by a transition on the container, which the animations of the messages do not list, and the glide starts
 * a moment after the bar moved.
 */
const settled = page => expect.poll(() => page.evaluate(() => {
    const composer = document.getElementById('sb_conversation_form').getBoundingClientRect();
    const inset = document.getElementById('sb-toast-overlay').style.getPropertyValue('--sb-toast-bottom-inset');
    const moving = [...document.querySelectorAll('#toast-container, #sb-toast-overlay, #toast-container > .toast, #sb-toast-overlay > .toast')]
        .reduce((count, node) => count + node.getAnimations().filter(animation => animation.playState !== 'finished').length, 0);
    return { placed: inset === `${Math.round(document.documentElement.clientHeight - composer.top)}px`, moving };
}), { message: 'the toasts are placed above the composer of the Conversation and have stopped moving' }).toEqual({ placed: true, moving: 0 });

async function openConversation(page, viewport, position) {
    await page.setViewportSize(viewport);
    const { avatars } = await openDetailsApp(page);
    await showToasts(page);
    await seedAndOpen(page, { avatar: avatars[0] });
    await page.evaluate(async (where) => {
        const motion = await import('/scripts/sillybunny-toast-motion.js');
        motion.setToastPosition(where);
        motion.setNotificationPosition(where);
    }, position);
    await expect(page.locator('#sb_conversation_form')).toBeVisible();
    await expect(page.locator('#form_sheld'), 'the Roleplay composer is hidden in this style').toBeHidden();
    await page.evaluate(() => window.toastr.clear(undefined, { force: true }));
    await expect(page.locator(TOAST_SELECTOR)).toHaveCount(0);
}

/** The box of an element as numbers, from the left and the right edge of the window. */
const boxOf = locator => locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: width - rect.right, centre: (rect.left + rect.right) / 2 };
});

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`at ${viewport.width}px`, () => {
            for (const [position, check] of Object.entries(CHECKS)) {
                test(`a toast and a notification at ${position} keep clear of the composer of a Conversation`, async ({ page }) => {
                    await openConversation(page, viewport, position);
                    await page.evaluate((options) => {
                        window.toastr.success('Probe toast', '', options);
                        window.toastr.warning('Probe body text', 'Probe notification', options);
                    }, STAY);
                    const toast = page.locator(TOAST_FORM_SELECTOR, { hasText: 'Probe toast' });
                    const notification = page.locator(NOTIFICATION_FORM_SELECTOR, { hasText: 'Probe notification' });
                    await expect(toast).toBeVisible();
                    await expect(notification).toBeVisible();
                    await settled(page);

                    const composer = await boxOf(page.locator('#sb_conversation_form'));
                    for (const message of [toast, notification]) {
                        const box = await boxOf(message);
                        check(box, composer);
                    }
                });
            }
        });
    }
});
