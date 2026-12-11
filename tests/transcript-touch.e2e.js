import { expect, test } from '@playwright/test';
import { FORMS, VIEWPORTS } from './helpers/transcript.js';
import { inEngines } from './support/engines.js';

/*
 * A touch user without a keyboard sees nothing of the transcript keys: a tap on a message focuses it (it is focusable, so that a
 * keyboard reaches it), and that focus shows no ring and reveals no toolbar or action row, because only focus that a keyboard
 * made (:focus-visible) does. No key is pressed in these tests.
 */

test.use({ ...VIEWPORTS.phone, contextOptions: { reducedMotion: 'reduce' } });

/** What a message and its action surfaces look like, as the page paints them. */
const look = (page, item) => page.evaluate((selector) => {
    const message = document.querySelector(selector);
    const bubble = message.querySelector('.sb-conversation-message-bubble') ?? message;
    const actions = message.querySelector('.sb-conversation-message-actions, .mes_buttons');
    const paint = (element) => {
        const style = getComputedStyle(element);
        return { outline: `${style.outlineStyle} ${style.outlineColor}`, shadow: style.boxShadow };
    };
    return {
        message: paint(message),
        bubble: paint(bubble),
        actionsOpacity: actions ? getComputedStyle(actions).opacity : null,
        actionsDisplay: actions ? getComputedStyle(actions).display : null,
        focusVisible: message.matches(':focus-visible'),
    };
}, item);

inEngines(() => {
    for (const form of Object.values(FORMS)) {
        test(`${form.name}: a tap on a message focuses it with no ring, and shows no toolbar that it did not show before`, async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await form.open(page, baseURL);
            // A message in the middle of the chat: short, and on screen.
            const item = `${form.item}:nth-last-child(3)`;
            const target = page.locator(item);
            await target.scrollIntoViewIfNeeded();
            const before = await look(page, item);

            const box = await target.boundingBox();
            await page.touchscreen.tap(box.x + box.width / 2, box.y + Math.min(box.height / 2, 30));
            const after = await look(page, item);

            // The message may take the focus from the tap (a focusable element does), but nothing shows that it has it.
            expect(after.focusVisible).toBe(false);
            expect(after.message).toEqual(before.message);
            expect(after.bubble).toEqual(before.bubble);
            expect(after.actionsOpacity).toBe(before.actionsOpacity);
            expect(after.actionsDisplay).toBe(before.actionsDisplay);

            // The roles that a screen reader reads are there for a touch user too (VoiceOver and TalkBack read them).
            await expect(target).toHaveAttribute('role', 'article');
            await expect(target).toHaveAttribute('aria-posinset', /\d+/);
        });
    }
});
