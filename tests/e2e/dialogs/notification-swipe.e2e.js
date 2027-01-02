import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { createFinger } from '../../support/helpers/finger.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

/*
 * A finger swipes a banner or an entry of the notification centre away. Where the direction, the speed and the distance lie, and what each
 * kind of message does, has unit tests (sillybunny-notification-swipe.test.js); a spec is for what needs a browser: its touch input, its
 * scrolling, its clicks and what lies under the finger.
 */

const TABLET = { width: 820, height: 1180 };

test.use({ viewport: PHONE, hasTouch: true, contextOptions: { reducedMotion: 'no-preference' } });
// Each case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 90_000 });

const title = page => page.locator('#sb-topbar-title');
const mark = page => page.locator('.sb-topbar-brand');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const entries = page => centre(page).getByRole('listitem');
const entry = (page, name) => entries(page).filter({ hasText: name });
const banner = page => page.locator(NOTIFICATION_FORM_SELECTOR).filter({ visible: true });
const boxOf = async locator => /** @type {{ x: number, y: number, width: number, height: number }} */ (await locator.boundingBox());
const pressed = page => page.evaluate(() => window.sbPressed);
/** Its place is only sure once it has stopped. */
const atRest = locator => expect.poll(() => locator.evaluate(node => node.getAnimations().length)).toBe(0);

async function middleOf(locator) {
    await atRest(locator);
    const box = await boxOf(locator);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** What the finger has done to a card. */
const lookOf = locator => locator.evaluate((node) => {
    const { transform, opacity } = getComputedStyle(node);
    const { m41, m42 } = new DOMMatrixReadOnly(transform);
    return { x: Math.round(m41), y: Math.round(m42), opacity: Number(Number(opacity).toFixed(2)) };
});
const IN_PLACE = { x: 0, y: 0, opacity: 1 };

function applySettings(settings) {
    // Getting Started raises a message of its own when a chat opens.
    applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true }) });
    settings.power_user.reduced_motion = false;
}

/** The app with an empty list and no message on screen. */
async function start(page) {
    await bootApp(page, { writes: 'stubbed', settings: applySettings });
    await showToasts(page);
    await page.evaluate(async () => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        window.toastr.remove(undefined, { force: true });
        notificationStore.clear();
        window.sbPressed = [];
    });
}

/** A banner that stays for as long as the test looks at it. @param {import('@playwright/test').Page} page @param {Record<string, any>} [options] */
async function raise(page, name, options = {}) {
    await page.evaluate(async ([text, more]) => {
        window.toastr.error(`${text} text<div><button type="button">Restore</button></div>`, text, { timeOut: 60_000, escapeHtml: false, onclick: () => window.sbPressed.push(text), ...more })
            .find('.toast-message button').on('click', () => window.sbPressed.push('Restore'));
        // It comes with the first banner.
        await import('/scripts/sillybunny-notification-swipe.js');
    }, [name, options]);
    await expect(banner(page)).toContainText(name);
}

/** Puts messages into the list, oldest first, and opens it. */
async function openList(page, names) {
    await page.evaluate(async (all) => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        notificationStore.setDoNotDisturb(true);
        for (const name of all) {
            window.toastr.error(`${name} text`, name, { onclick: () => window.sbPressed.push(name) });
        }
        notificationStore.setDoNotDisturb(false);
    }, names);
    await title(page).click();
    await expect(entry(page, `${names.at(-1)} text`)).toBeVisible();
    await atRest(centre(page));
}

inEngines(() => {
    test('aside, to both sides, a banner and an entry follow the finger, fade and are gone, and no action runs', async ({ page }) => {
        await start(page);
        const finger = await createFinger(page);
        for (const direction of [1, -1]) {
            await raise(page, 'Backup failed');
            const { width } = await boxOf(banner(page));
            const from = await middleOf(banner(page));
            await finger.down(from.x, from.y);
            await finger.move(direction * 140, 0, 1.5);
            const look = await lookOf(banner(page));
            expect(look.x * direction, 'it follows from where its direction was known').toBeGreaterThan(80);
            expect(look.x * direction).toBeLessThanOrEqual(140);
            expect(look.opacity).toBeCloseTo(1 - Math.abs(look.x) / (width * 0.7), 1);
            await finger.up();
            await expect(banner(page)).toHaveCount(0);
        }
        await expect(mark(page), 'it is not in the list').toHaveAttribute('data-sb-notifications', 'none');

        await openList(page, ['First', 'Second', 'Third']);
        const before = await boxOf(entry(page, 'Second'));
        await finger.swipe(await middleOf(entry(page, 'Third')), [140, 0], 1.5);
        await expect(entries(page)).toHaveText([/Second/, /First/]);
        await expect.poll(async () => (await boxOf(entry(page, 'Second'))).y, 'the next one takes its place').toBeLessThan(before.y);
        await finger.swipe(await middleOf(entry(page, 'First')), [-140, 0], 1.5);
        await expect(entries(page)).toHaveText([/Second/]);
        expect(await lookOf(entry(page, 'Second'))).toEqual(IN_PLACE);
        await expect(centre(page), 'the list stays open').toBeVisible();
        expect(await pressed(page)).toEqual([]);
    });

    test('up, a banner hides and its message is in the list with the dot, and down it does not move', async ({ page }) => {
        await start(page);
        const finger = await createFinger(page);
        await raise(page, 'Backup failed');
        const from = await middleOf(banner(page));
        await finger.down(from.x, from.y);
        await finger.move(0, 60, 1);
        expect(await lookOf(banner(page))).toEqual(IN_PLACE);
        await finger.move(0, -110, 1);
        const look = await lookOf(banner(page));
        expect(look.y).toBeLessThan(-30);
        expect(look.opacity, 'it does not fade').toBe(1);
        await finger.up();
        await expect(banner(page)).toHaveCount(0);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'unseen');

        // A finger that ends on the title can press it at once. The clock stands still, because half a second can pass between the two.
        await raise(page, 'Import failed');
        const [origin, end] = [await middleOf(banner(page)), await middleOf(title(page))];
        await page.evaluate(() => { const now = performance.now(); performance.now = () => now; });
        await finger.swipe(origin, [end.x - origin.x, end.y - origin.y], 1);
        await page.touchscreen.tap(end.x, end.y);
        await expect(entries(page)).toHaveText([/Import failed/, /Backup failed/]);
        await page.evaluate(() => { delete performance.now; });
        expect(await lookOf(entry(page, 'Backup failed'))).toEqual(IN_PLACE);
        expect(await pressed(page)).toEqual([]);
    });

    test('too short, too slow or taken by the system, a card goes back, also when the swipe starts on a button', async ({ page }) => {
        await start(page);
        const finger = await createFinger(page);
        await raise(page, 'Backup failed');
        const button = await middleOf(banner(page).getByRole('button', { name: 'Restore' }));
        const isBack = async (card) => {
            await expect.poll(() => lookOf(card)).toEqual(IN_PLACE);
            await atRest(card);
        };
        await finger.swipe(button, [20, 0], 2);
        await isBack(banner(page));
        await finger.swipe(button, [150, 0], 0.6);
        await isBack(banner(page));
        await finger.swipe(button, [0, -30], 0.3);
        await isBack(banner(page));
        await finger.down(button.x, button.y);
        await finger.move(150, 0, 1.5);
        expect((await lookOf(banner(page))).x).toBeGreaterThan(80);
        await finger.cancel();
        await isBack(banner(page));
        expect(await pressed(page)).toEqual([]);

        await finger.swipe(button, [150, 0], 1.5);
        await expect(banner(page)).toHaveCount(0);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
        expect(await pressed(page), 'the button under the finger is not pressed').toEqual([]);
    });

    test('the entry that comes under the finger takes no press for half a second, and then it does', async ({ page }) => {
        await start(page);
        const finger = await createFinger(page);
        await openList(page, ['First', 'Second', 'Third']);
        const at = await middleOf(entry(page, 'Third'));
        const [x, y] = [at.x + 60, at.y];
        // The half second can pass on a slow machine between the swipe and the press.
        await page.evaluate(() => { const now = performance.now(); performance.now = () => now; });
        await finger.swipe({ x: x - 150, y }, [150, 0], 1.5);
        await expect(entries(page)).toHaveText([/Second/, /First/]);
        await atRest(entry(page, 'Second'));
        expect(await page.evaluate(([left, top]) => document.elementFromPoint(left, top).closest('.sb-form-notification').textContent, [x, y])).toContain('Second');
        await page.touchscreen.tap(x, y);
        // A card acts 250 ms after the press.
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)));
        expect(await pressed(page)).toEqual([]);
        await expect(centre(page)).toBeVisible();
        await page.evaluate(() => { delete performance.now; });
        await expect(async () => {
            await page.touchscreen.tap(x, y);
            await expect.poll(() => pressed(page), { timeout: 1000 }).toEqual(['Second']);
        }).toPass({ timeout: 5000 });
        await expect(centre(page)).toBeHidden();
    });

    test.describe('under reduced motion', () => {
        test.use({ contextOptions: { reducedMotion: 'reduce' } });

        test('a card still follows the finger, and then fades where it is', async ({ page }) => {
            await start(page);
            const finger = await createFinger(page);
            await openList(page, ['First', 'Second']);
            await page.evaluate(() => {
                window.sbMoved = [];
                const animate = Element.prototype.animate;
                Element.prototype.animate = function (keyframes, options) {
                    if (this.matches('.sb-form-notification') && !options?.pseudoElement) window.sbMoved.push(keyframes.map(({ transform, opacity, marginBlockEnd }) => [transform, opacity, marginBlockEnd]));
                    return animate.call(this, keyframes, options);
                };
            });
            const from = await middleOf(entry(page, 'Second'));
            await finger.down(from.x, from.y);
            await finger.move(140, 0, 1.5);
            const { x } = await lookOf(entry(page, 'Second'));
            expect(x).toBeGreaterThan(80);
            await finger.up();
            await expect(entries(page)).toHaveText([/First/]);
            const [[first, last]] = await page.evaluate(() => window.sbMoved);
            expect(last).toEqual([first[0], 0, undefined]);

            await finger.swipe(await middleOf(entry(page, 'First')), [40, 0], 0.3);
            expect(await lookOf(entry(page, 'First')), 'it is back at once').toMatchObject({ x: 0, y: 0 });
        });
    });

    test('a message that reads from right to left swipes to both sides too', async ({ page }) => {
        await start(page);
        await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
        const finger = await createFinger(page);
        await raise(page, 'שמירה', { rtl: true });
        await finger.swipe(await middleOf(banner(page)), [-140, 0], 1.5);
        await expect(banner(page)).toHaveCount(0);
        await openList(page, ['First', 'Second', 'Third']);
        await finger.swipe(await middleOf(entry(page, 'Third')), [140, 0], 1.5);
        await expect(entries(page)).toHaveText([/Second/, /First/]);
        await finger.swipe(await middleOf(entry(page, 'Second')), [-140, 0], 1.5);
        await expect(entries(page)).toHaveText([/First/]);
    });

    test.describe('on a tablet', () => {
        test.use({ viewport: TABLET });

        test('a banner and an entry of the first column swipe as on a phone', async ({ page }) => {
            await start(page);
            const finger = await createFinger(page);
            await raise(page, 'Backup failed');
            await finger.swipe(await middleOf(banner(page)), [0, -60], 1.5);
            await expect(banner(page)).toHaveCount(0);
            await openList(page, ['Second']);
            await expect(entries(page)).toHaveText([/Second/, /Backup failed/]);
            const { width } = await boxOf(entry(page, 'Second'));
            await finger.swipe(await middleOf(entry(page, 'Second')), [width * 0.75, 0], 0.4);
            await expect(entries(page), 'a slow push out of sight counts too').toHaveText([/Backup failed/]);
        });
    });
});

// Only Chromium takes real touch input here, and it is the browser that scrolls and that sends a click.
test('up and down on the entries scrolls the list, and swipes nothing', async ({ page }) => {
    await start(page);
    const finger = await createFinger(page);
    await openList(page, Array.from({ length: 12 }, (_, index) => `Failure ${index + 1}`));
    const view = page.locator('.sb-notification-centre__view');
    const from = await middleOf(entry(page, 'Failure 10'));
    await page.evaluate(() => {
        window.sbTransforms = [];
        new MutationObserver(changes => changes.forEach(({ target }) => target.style.transform && window.sbTransforms.push(target.style.transform)))
            .observe(document.getElementById('sb-notification-list'), { subtree: true, attributes: true, attributeFilter: ['style'] });
    });
    // Mostly up, and as far aside as a thumb goes on its way.
    await finger.swipe(from, [70, -160], 1);
    await expect.poll(() => view.evaluate(node => node.scrollTop)).toBeGreaterThan(80);
    await expect(entries(page)).toHaveCount(12);
    expect(await page.evaluate(() => window.sbTransforms)).toEqual([]);
    expect(await pressed(page)).toEqual([]);
});

test('a block of code that scrolls sideways in a card keeps its scroll, and the card swipes beside it', async ({ page }) => {
    await start(page);
    const finger = await createFinger(page);
    await page.evaluate(async () => {
        window.toastr.error(`<div>It stopped here</div><pre style="overflow-x: auto; white-space: pre">${'a long line of code '.repeat(20)}</pre>`, 'Script failed', { timeOut: 60_000, escapeHtml: false });
        await import('/scripts/sillybunny-notification-swipe.js');
    });
    const code = banner(page).locator('pre');
    await atRest(banner(page));
    await finger.swipe(await middleOf(code), [-140, 0], 1.5);
    await expect.poll(() => code.evaluate(node => node.scrollLeft)).toBeGreaterThan(60);
    await expect(banner(page)).toBeVisible();
    expect(await lookOf(banner(page))).toEqual(IN_PLACE);
    await finger.swipe(await middleOf(banner(page).getByText('It stopped here')), [-140, 0], 1.5);
    await expect(banner(page)).toHaveCount(0);
});

test('a swipe on a banner over the chat does not swipe the reply below it', async ({ page }) => {
    await start(page);
    await quietChatForSmoke(page);
    await selectSampleCharacter(page);
    await page.evaluate(() => {
        window.sbSwiped = [];
        for (const type of ['swiped-left', 'swiped-right']) {
            document.addEventListener(type, ({ target }) => target.closest('#sheld') && window.sbSwiped.push(type));
        }
        for (const button of document.querySelectorAll('.swipe_left, .swipe_right')) button.addEventListener('click', () => window.sbSwiped.push('button'));
    });
    const finger = await createFinger(page);
    await raise(page, 'Backup failed');
    const over = await middleOf(banner(page));
    expect(await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).some(node => node.id === 'chat'), over), 'it lies over the chat').toBe(true);
    for (const direction of [-1, 1]) {
        await finger.swipe(over, [direction * 140, 0], 1.5);
        await expect(banner(page)).toHaveCount(0);
        await raise(page, 'Backup failed');
        await atRest(banner(page));
    }
    expect(await page.evaluate(() => window.sbSwiped)).toEqual([]);
    // The same finger on the reply does.
    await page.evaluate(() => window.toastr.remove(undefined, { force: true }));
    await expect(banner(page)).toHaveCount(0);
    const chat = await boxOf(page.locator('#chat'));
    await finger.swipe({ x: chat.x + chat.width / 2, y: chat.y + chat.height - 40 }, [-140, 0], 1.5);
    await expect.poll(() => page.evaluate(() => window.sbSwiped)).toContain('swiped-left');
});

test('the tap after a flick reaches the page', async ({ page }) => {
    await start(page);
    const finger = await createFinger(page);
    await page.evaluate(() => {
        window.sbClicks = 0;
        document.getElementById('sheld').addEventListener('click', () => { window.sbClicks += 1; }, true);
    });
    await raise(page, 'Backup failed');
    const from = await middleOf(banner(page));
    for (const [way, waits] of [[[150, 0], 'aside'], [[0, -60], 'up']]) {
        const before = await page.evaluate(() => window.sbClicks);
        await finger.swipe(from, /** @type {[number, number]} */ (way), 2.5);
        await finger.down(PHONE.width / 2, PHONE.height / 2);
        finger.rest(40);
        await finger.up();
        await expect.poll(() => page.evaluate(() => window.sbClicks), `after a flick ${waits}`).toBe(before + 1);
        await raise(page, 'Backup failed');
        await atRest(banner(page));
    }
});

test('a pen swipes a card, also where it is a kind of mouse, whose drag selects text and whose release is a click', async ({ page }) => {
    await start(page);
    await raise(page, 'Backup failed');
    const { client } = await createFinger(page);
    await atRest(banner(page));
    // On its text, which a drag of a mouse selects.
    const from = await banner(page).locator('.toast-title').evaluate((node) => {
        const word = document.createRange();
        word.selectNodeContents(node);
        const { left, top, height } = word.getBoundingClientRect();
        return { x: left + 12, y: top + height / 2 };
    });
    let now = Date.now() / 1000;
    const pen = (type, x) => client.send('Input.dispatchMouseEvent', { type, x, y: from.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', timestamp: now += 0.016 });
    /** In steps that are shorter than the distance at which the direction is known. */
    const drag = async (distance) => {
        await pen('mousePressed', from.x);
        for (let far = 3; far <= distance; far += 3) await pen('mouseMoved', from.x + far);
    };
    await drag(60);
    expect((await lookOf(banner(page))).x).toBeGreaterThan(40);
    expect(await page.evaluate(() => String(getSelection()))).toBe('');
    await pen('mouseReleased', from.x + 60);
    await expect.poll(() => lookOf(banner(page))).toEqual(IN_PLACE);
    // A card acts 250 ms after a click.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)));
    expect(await pressed(page)).toEqual([]);
    await expect(banner(page)).toBeVisible();

    await drag(280);
    await pen('mouseReleased', from.x + 280);
    await expect(banner(page)).toHaveCount(0);
    expect(await pressed(page)).toEqual([]);
    await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
});
