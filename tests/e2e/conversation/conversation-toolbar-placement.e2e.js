import { expect, test } from '@playwright/test';
import { bootConversationPage, getCharacterAvatars, ITEM, openConversationList, rowNamed } from '../../support/helpers/conversation-list-steps.js';
import { seedConversation } from '../../support/helpers/conversation-seed.js';
import { BUNDLED_THEME_NAMES, selectTheme } from '../../support/helpers/page-contrast.js';
import { inEngines } from '../../support/engines.js';

/*
 * The hover toolbar of a message that continues a group (no name row) has the bubble of the same sender 2px above it. The
 * toolbar rests beside its own bubble, on the side away from the avatar column, so it never covers the last line of the
 * bubble above. Where the bubble leaves no room beside it, the toolbar moves back over the top corner of its own bubble and
 * stays inside the row. A message with a name row keeps the toolbar above its bubble, and a touch screen has no toolbar.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE_WIDTH_WINDOW = { width: 390, height: 844 };

const LONG = 'the quick brown fox jumps over the lazy dog while a small lamp lights the quiet room and rain taps softly on the window glass tonight';

/** Ids of the seeded messages: `head` and `ownHead` have a name row, the others continue the group of their sender. */
const IDS = { head: 'm0', wide: 'm1', oneWord: 'm2', ownHead: 'm3', ownWide: 'm4', ownNarrow: 'm5' };
const CONTINUATIONS = [IDS.wide, IDS.oneWord, IDS.ownWide, IDS.ownNarrow];

const TIMELINE = '#sb_conversation_timeline';
const messageOf = (page, id) => page.locator(`${TIMELINE} .sb-conversation-message[data-message-id="${id}"]`);

async function openSeededConversation(page, baseURL) {
    await bootConversationPage(page, baseURL);
    const { seraphina } = await getCharacterAvatars(page);
    const message = (role, mes, number) => ({ id: `m${number}`, role, mes });
    await seedConversation(page, {
        avatar: seraphina,
        replace: true,
        chats: [{
            messages: [
                message('character', `${LONG}.`, 0),
                message('character', `${LONG} ${LONG}.`, 1),
                message('character', 'Ok.', 2),
                message('user', `${LONG}.`, 3),
                message('user', `${LONG} ${LONG}.`, 4),
                message('user', 'Short answer.', 5),
            ],
        }],
    });
    await openConversationList(page);
    await rowNamed(page, 'Seraphina').locator(ITEM).click();
    await expect(messageOf(page, IDS.ownNarrow)).toBeVisible();
    await page.addStyleTag({ content: '#toast-container, #sb-toast-overlay { display: none !important; }' });
}

/** Puts the message 150px under the top of the timeline, so the bubble above it is in view. */
const scrollIntoPlace = message => message.evaluate((element) => {
    const timeline = document.getElementById('sb_conversation_timeline');
    timeline.scrollTop += element.getBoundingClientRect().top - (timeline.getBoundingClientRect().top + 150);
});

/** Moves the pointer onto the bubble of a message and waits until its toolbar shows. */
async function pointAt(page, id) {
    const message = messageOf(page, id);
    await page.mouse.move(2, 2);
    await scrollIntoPlace(message);
    const box = await message.locator('.sb-conversation-message-bubble').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => message.evaluate(element => element.matches(':hover'))).toBe(true);
    await expect(message.locator('.sb-conversation-message-actions')).toHaveCSS('opacity', '1');
    return message;
}

/** The boxes that the placement is judged by, and whether the timeline has a horizontal scroll. */
const measure = message => message.evaluate((element) => {
    const box = (node) => {
        const rect = node?.getBoundingClientRect();
        return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null;
    };
    const timeline = document.getElementById('sb_conversation_timeline');
    return {
        toolbar: box(element.querySelector('.sb-conversation-message-actions')),
        bubble: box(element.querySelector('.sb-conversation-message-bubble')),
        previous: box(element.previousElementSibling?.querySelector('.sb-conversation-message-bubble')),
        row: box(element),
        timeline: box(timeline),
        hiddenWidth: timeline.scrollWidth - timeline.clientWidth,
        scrollLeft: timeline.scrollLeft,
    };
});

const overlapOf = (first, second) => Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left))
    * Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));

/** What every hovered continuation must satisfy, wherever the toolbar sits. */
function expectRestingPlace(m, label) {
    expect(overlapOf(m.toolbar, m.previous), `${label}: the toolbar covers the bubble above`).toBeLessThanOrEqual(0.5);
    expect(m.toolbar.left, `${label}: the toolbar starts inside the timeline`).toBeGreaterThanOrEqual(m.timeline.left - 0.5);
    expect(m.toolbar.right, `${label}: the toolbar ends inside the timeline`).toBeLessThanOrEqual(m.timeline.right + 0.5);
    expect(m.toolbar.left, `${label}: the toolbar starts inside the row`).toBeGreaterThanOrEqual(m.row.left - 0.5);
    expect(m.toolbar.right, `${label}: the toolbar ends inside the row`).toBeLessThanOrEqual(m.row.right + 0.5);
    expect(m.hiddenWidth, `${label}: the timeline has no hidden width to scroll to`).toBeLessThanOrEqual(0);
    expect(m.scrollLeft, `${label}: the timeline is not scrolled sideways`).toBe(0);
}

/** Where the toolbar lies against its bubble: 'after' (past its right edge), 'before' (before its left edge) or 'over' it. */
function sideOf(m) {
    if (m.toolbar.left >= m.bubble.right) return 'after';
    return m.toolbar.right <= m.bubble.left ? 'before' : 'over';
}

/**
 * The sides that the toolbar may take when it should rest on `side` of the bubble: beside it whenever the row leaves room
 * for the toolbar and the 6px gap there, and over its top corner when it does not (a theme with wide letters or large
 * paddings can leave none).
 */
function allowedSides(m, side) {
    const room = side === 'after' ? m.row.right - m.bubble.right : m.bubble.left - m.row.left;
    return room >= m.toolbar.right - m.toolbar.left + 6 ? [side] : [side, 'over'];
}

inEngines(() => {
    test.describe('the toolbar of a message that continues a group', () => {
        test.describe.configure({ timeout: 120_000 });

        for (const [size, viewport] of [['1440×900', DESKTOP], ['390×844', PHONE_WIDTH_WINDOW]]) {
            test(`covers none of the bubble above and stays in the row at ${size}`, async ({ page, baseURL }) => {
                await page.setViewportSize(viewport);
                await openSeededConversation(page, baseURL);

                expect((await measure(messageOf(page, IDS.wide))).hiddenWidth, 'no pointer: no hidden width').toBeLessThanOrEqual(0);
                for (const id of CONTINUATIONS) {
                    expectRestingPlace(await measure(await pointAt(page, id)), `${id} at ${size}`);
                }
            });

            test(`rests beside a narrow bubble, on the side away from the avatar, at ${size}`, async ({ page, baseURL }) => {
                await page.setViewportSize(viewport);
                await openSeededConversation(page, baseURL);

                const incoming = await measure(await pointAt(page, IDS.oneWord));
                const own = await measure(await pointAt(page, IDS.ownNarrow));
                expect(allowedSides(incoming, 'after'), IDS.oneWord).toContain(sideOf(incoming));
                expect(allowedSides(own, 'before'), IDS.ownNarrow).toContain(sideOf(own));
            });
        }

        test('is mirrored in right-to-left text', async ({ page, baseURL }) => {
            await page.setViewportSize(DESKTOP);
            await openSeededConversation(page, baseURL);
            await page.evaluate(() => { document.documentElement.dir = 'rtl'; });

            const incoming = await measure(await pointAt(page, IDS.oneWord));
            expectRestingPlace(incoming, `${IDS.oneWord} in rtl`);
            expect(allowedSides(incoming, 'before'), `${IDS.oneWord} in rtl`).toContain(sideOf(incoming));
            expect(sideOf(incoming), `${IDS.oneWord} in rtl`).toBe('before');
            const own = await measure(await pointAt(page, IDS.ownNarrow));
            expectRestingPlace(own, `${IDS.ownNarrow} in rtl`);
            expect(allowedSides(own, 'after'), `${IDS.ownNarrow} in rtl`).toContain(sideOf(own));
            expect(sideOf(own), `${IDS.ownNarrow} in rtl`).toBe('after');
            for (const id of [IDS.wide, IDS.ownWide]) {
                expectRestingPlace(await measure(await pointAt(page, id)), `${id} in rtl`);
            }
        });

        test('shows for keyboard focus on the message, in the same place', async ({ page, baseURL }) => {
            await page.setViewportSize(DESKTOP);
            await openSeededConversation(page, baseURL);
            const message = messageOf(page, IDS.wide);
            await page.mouse.move(2, 2);
            await scrollIntoPlace(message);

            // The transcript is one Tab stop and the message is the stop; its toolbar buttons are stops only while it is the current
            // message, and the toolbar shows while the message has keyboard focus. The keys that a user presses get there: Shift+Tab
            // from the composer enters the transcript, and the arrow keys walk to the message.
            await page.locator('#sb_conversation_input').focus();
            for (let step = 0; step < 12 && !(await page.evaluate(() => Boolean(document.activeElement?.closest('#sb_conversation_timeline')))); step++) {
                await page.keyboard.press('Shift+Tab');
            }
            if (await page.evaluate(() => document.activeElement?.getAttribute('role') !== 'article')) await page.keyboard.press('Escape');
            for (let step = 0; step < 80 && !(await message.evaluate(element => element === document.activeElement)); step++) {
                await page.keyboard.press('ArrowUp');
            }

            await expect(message).toBeFocused();
            await expect(message.locator('.sb-conversation-message-actions')).toHaveCSS('opacity', '1');
            await expect(message.locator('.sb-conversation-message-actions button').first()).toHaveJSProperty('tabIndex', 0);
            expectRestingPlace(await measure(message), `${IDS.wide} with focus`);
        });

        test('measures again when the window is resized under a pointer that stays on the message', async ({ page, baseURL }) => {
            await page.setViewportSize(DESKTOP);
            await openSeededConversation(page, baseURL);
            const message = await pointAt(page, IDS.wide);
            const before = await measure(message);

            // A small step keeps the pointer on the same message while the room beside its bubble changes.
            await page.setViewportSize({ width: 1340, height: 900 });
            await expect.poll(() => message.evaluate(element => element.matches(':hover'))).toBe(true);
            await expect.poll(async () => {
                const m = await measure(message);
                return Math.round(m.row.right - m.row.left);
            }).not.toBe(Math.round(before.row.right - before.row.left));
            let last = '';
            await expect.poll(async () => {
                const m = await measure(message);
                const now = `${m.toolbar.left}|${m.toolbar.right}|${m.row.left}`;
                const stable = now === last;
                last = now;
                return stable;
            }, { message: 'the layout has settled' }).toBe(true);
            const resized = await measure(message);
            const box = await message.locator('.sb-conversation-message-bubble').boundingBox();
            await page.mouse.move(2, 2);
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await expect.poll(() => message.evaluate(element => element.matches(':hover'))).toBe(true);
            const fresh = await measure(message);

            expect(resized.toolbar.left).toBeCloseTo(fresh.toolbar.left, 0);
            expect(resized.toolbar.right).toBeCloseTo(fresh.toolbar.right, 0);
        });

        test('leaves the toolbar of a message with a name row above its bubble', async ({ page, baseURL }) => {
            await page.setViewportSize(DESKTOP);
            await openSeededConversation(page, baseURL);

            for (const id of [IDS.head, IDS.ownHead]) {
                const m = await measure(await pointAt(page, id));
                expect(m.toolbar.top, `${id}: the toolbar rises above the bubble`).toBeLessThan(m.bubble.top - 20);
                expect(m.toolbar.right, `${id}: the toolbar ends with the bubble`).toBeCloseTo(m.bubble.right, 0);
            }
        });

        // Each theme is a restyle and three measures, so the 56 themes run as a few tests that each fit the default limit.
        const THEME_GROUPS = 4;
        const groupSize = Math.ceil(BUNDLED_THEME_NAMES.length / THEME_GROUPS);
        for (const [size, viewport] of [['1440×900', DESKTOP], ['390×844', PHONE_WIDTH_WINDOW]]) {
            for (let group = 0; group < THEME_GROUPS; group++) {
                const themes = BUNDLED_THEME_NAMES.slice(group * groupSize, (group + 1) * groupSize);
                test(`keeps its place in the bundled themes, part ${group + 1} of ${THEME_GROUPS}, at ${size}`, async ({ page, baseURL }) => {
                    await page.setViewportSize(viewport);
                    await openSeededConversation(page, baseURL);

                    for (const theme of themes) {
                        await selectTheme(page, theme);
                        expectRestingPlace(await measure(await pointAt(page, IDS.wide)), `${IDS.wide} in ${theme} at ${size}`);
                        const incoming = await measure(await pointAt(page, IDS.oneWord));
                        expectRestingPlace(incoming, `${IDS.oneWord} in ${theme} at ${size}`);
                        expect(allowedSides(incoming, 'after'), `${IDS.oneWord} in ${theme} at ${size}`).toContain(sideOf(incoming));
                        const own = await measure(await pointAt(page, IDS.ownNarrow));
                        expectRestingPlace(own, `${IDS.ownNarrow} in ${theme} at ${size}`);
                        expect(allowedSides(own, 'before'), `${IDS.ownNarrow} in ${theme} at ${size}`).toContain(sideOf(own));
                    }
                });
            }
        }
    });

    test.describe('on a touch screen', () => {
        test.use({ hasTouch: true, isMobile: true });

        // Playwright's Firefox has no mobile emulation, so its pointer stays fine and the hover toolbar shows.
        test('has no toolbar, and the trigger sits beside the bubble as before', { tag: '@no-firefox' }, async ({ page, baseURL }) => {
            await page.setViewportSize(PHONE_WIDTH_WINDOW);
            await openSeededConversation(page, baseURL);

            for (const id of CONTINUATIONS) {
                const message = messageOf(page, id);
                await expect(message.locator('.sb-conversation-message-actions')).toBeHidden();
                const trigger = message.locator('.sb-conversation-mobile-menu-trigger');
                await expect(trigger).toBeVisible();
                const [triggerBox, bubbleBox] = await Promise.all([trigger.boundingBox(), message.locator('.sb-conversation-message-bubble').boundingBox()]);
                expect(triggerBox.y, `${id}: the trigger is at the top of the bubble`).toBeGreaterThanOrEqual(bubbleBox.y - 1);
                expect(triggerBox.y, `${id}: the trigger is at the top of the bubble`).toBeLessThan(bubbleBox.y + bubbleBox.height);
            }
            expect((await measure(messageOf(page, IDS.wide))).hiddenWidth).toBeLessThanOrEqual(0);
        });
    });
});
