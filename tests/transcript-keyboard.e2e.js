import { expect, test } from '@playwright/test';
import { FIXTURE_CHAT, FORMS, VIEWPORTS, focusTranscriptFromComposer, focusedPlace, walkTabStops } from './helpers/transcript.js';
import { inEngines } from './support/engines.js';

/*
 * The keys of the chat transcript, in roleplay and in Conversation mode, with a hardware keyboard on a desktop and on a phone
 * (DESIGN.md, Chat Transcript): the transcript is one Tab stop, arrow keys move between messages, the Menu key opens the
 * message menu, and focus comes back to the message. The fixture chat has 12 messages; the one at place 5 is taller than the view.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const LAST = FIXTURE_CHAT.length;
const TALL = 5;

const EDITORS = {
    roleplay: { open: '#curEditTextarea', cancel: '.mes:has(#curEditTextarea) .mes_edit_cancel', menuEdit: 'Edit' },
    conversation: { open: '.sb-conversation-message-edit-textarea', cancel: '.sb-conversation-message.is-editing .sb-conversation-message-edit-cancel', menuEdit: 'Edit Conversation Message' },
};

/** The avatar that a click zooms, inside a message of each form. */
const AVATARS = { roleplay: '.avatar', conversation: '.sb-conversation-message-avatar[data-sb-conversation-action="zoom-avatar"]' };
/** How many View Avatar items the menu of the user's own message holds. */
const AVATAR_ITEMS_FOR_USER = { roleplay: 1, conversation: 0 };

const placeOf = page => focusedPlace(page);

inEngines(() => {
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
        for (const form of Object.values(FORMS)) {
            test.describe(`${form.name} transcript at ${viewportName} width`, () => {
                test.use(viewport);

                test('is one Tab stop, and names its messages', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);

                    const roles = await page.evaluate(({ container, item }) => ({
                        container: document.querySelector(container).getAttribute('role'),
                        label: document.querySelector(container).getAttribute('aria-label'),
                        items: [...document.querySelectorAll(item)].map(element => [element.getAttribute('role'), element.getAttribute('aria-posinset'), element.getAttribute('aria-setsize'), Boolean(element.getAttribute('aria-labelledby')), Boolean(element.getAttribute('aria-describedby'))]),
                    }), { container: form.container, item: form.item });
                    expect(roles.container).toBe(form.name === 'roleplay' ? 'feed' : 'log');
                    expect(roles.label).toBeTruthy();
                    expect(roles.items).toEqual(FIXTURE_CHAT.map((_, index) => ['article', String(index + 1), String(LAST), true, true]));

                    // The message that Tab enters is the newest one on screen; every other message, and every control in it, is out of the Tab order.
                    await expect(page.locator(`${form.item}[tabindex="0"]`)).toHaveAttribute('aria-posinset', String(LAST));
                    const stray = await page.evaluate(({ item }) => [...document.querySelectorAll(item)]
                        .filter(element => element.getAttribute('tabindex') !== '0')
                        .flatMap(element => [element, ...element.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')])
                        .filter(element => element.tabIndex >= 0 && !element.closest('[inert], [hidden]'))
                        .map(element => element.className || element.tagName), { item: form.item });
                    expect(stray).toEqual([]);

                    const walk = await walkTabStops(page, form);
                    const places = new Set(walk.inTranscript.map(stop => stop.split('|')[0]));
                    expect([...places]).toEqual([String(LAST)]);
                    expect(walk.inTranscript[0]).toMatch(/^12\|article/);
                    // The message, then its own buttons: a handful of stops, where the chat held 38 before.
                    expect(walk.inTranscript.length).toBeGreaterThanOrEqual(2);
                    expect(walk.inTranscript.length).toBeLessThanOrEqual(8);
                });

                test('Tab enters on the message that last had focus, and Shift+Tab leads back to it', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);

                    await focusTranscriptFromComposer(page, form);
                    expect(await placeOf(page)).toBe(LAST);
                    await page.keyboard.press('ArrowUp');
                    await page.keyboard.press('ArrowUp');
                    expect(await placeOf(page)).toBe(LAST - 2);

                    await page.locator(form.composer).focus();
                    await focusTranscriptFromComposer(page, form);
                    expect(await placeOf(page)).toBe(LAST - 2);

                    // Tab walks that message's own controls and leaves the transcript.
                    await page.keyboard.press('Tab');
                    for (let step = 0; step < 8 && await page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), form.container); step++) {
                        await page.keyboard.press('Tab');
                    }
                    expect(await page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), form.container)).toBe(false);
                });

                test('moves between messages with the arrow keys, Home, End and the page keys', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);

                    await page.keyboard.press('Home');
                    await expect.poll(() => placeOf(page)).toBe(1);
                    await page.keyboard.press('ArrowUp');
                    expect(await placeOf(page)).toBe(1);
                    await page.keyboard.press('ArrowDown');
                    await expect.poll(() => placeOf(page)).toBe(2);
                    await page.keyboard.press('End');
                    await expect.poll(() => placeOf(page)).toBe(LAST);
                    await page.keyboard.press('ArrowDown');
                    expect(await placeOf(page)).toBe(LAST);

                    await page.keyboard.press('PageUp');
                    await expect.poll(() => placeOf(page)).toBeLessThan(LAST);
                    const afterPage = await placeOf(page);
                    expect(afterPage).toBeGreaterThan(0);
                    await page.keyboard.press('PageDown');
                    await expect.poll(() => placeOf(page)).toBeGreaterThan(afterPage);
                    // Keys with a modifier are not the transcript's.
                    await page.keyboard.press('End');
                    await page.keyboard.press('Shift+ArrowUp');
                    expect(await placeOf(page)).toBe(LAST);
                });

                test('scrolls a message that is taller than the view before focus moves on', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);
                    await page.keyboard.press('Home');
                    for (let index = 1; index < TALL; index++) await page.keyboard.press('ArrowDown');
                    await expect.poll(() => placeOf(page)).toBe(TALL);

                    const read = () => page.evaluate((container) => {
                        let node = document.querySelector(container);
                        while (node && !(node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
                        return (node ?? document.scrollingElement).scrollTop;
                    }, form.container);
                    const before = await read();
                    let presses = 0;
                    while (await placeOf(page) === TALL && presses < 60) {
                        await page.keyboard.press('ArrowDown');
                        presses++;
                    }
                    expect(presses, 'the tall message takes several presses').toBeGreaterThan(2);
                    expect(await placeOf(page)).toBe(TALL + 1);
                    expect(await read()).toBeGreaterThan(before);
                });

                test('opens the message menu with the Menu key and returns focus to the message', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);
                    await page.keyboard.press('ArrowUp');
                    const place = await placeOf(page);

                    for (const key of ['ContextMenu', 'Shift+F10']) {
                        await page.keyboard.press(key);
                        const menu = page.getByRole('menu', { name: 'Message Actions' });
                        await expect(menu).toBeVisible();
                        // The row's buttons are not Tab stops, so the menu lists every action, Edit first among the message's own.
                        await expect(menu.getByRole('menuitem', { name: EDITORS[form.name].menuEdit, exact: true })).toBeVisible();
                        await expect(page.locator('[role="menu"] [role^="menuitem"]:focus')).toHaveCount(1);
                        await page.keyboard.press('Escape');
                        await expect(menu).toBeHidden();
                        await expect(page.locator(`${form.item}[tabindex="0"]`)).toBeFocused();
                        expect(await placeOf(page)).toBe(place);
                    }
                });

                test('View Avatar in the message menu opens the view that a click on the avatar opens, and Escape returns focus to the message', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);
                    // The message above the newest is the character's: its avatar zooms in both forms.
                    await page.keyboard.press('ArrowUp');
                    const place = await placeOf(page);
                    expect(place).toBe(LAST - 1);

                    const zoomed = page.locator('.zoomed_avatar[forChar]');
                    const readZoomed = () => page.evaluate(() => {
                        const element = document.querySelector('.zoomed_avatar[forChar]');
                        // The picture's address as a path: a pointer resting on the picture makes the magnifier write it as a full URL.
                        const src = element?.querySelector('img')?.getAttribute('src');
                        return element ? { id: element.id, key: element.getAttribute('forChar'), src: src && new URL(src, location.href).pathname } : null;
                    });

                    await page.keyboard.press('ContextMenu');
                    const menu = page.getByRole('menu', { name: 'Message Actions' });
                    await expect(menu).toBeVisible();
                    const item = menu.getByRole('menuitem', { name: 'View Avatar', exact: true });
                    await expect(item).toHaveCount(1);
                    await item.focus();
                    await page.keyboard.press('Enter');
                    await expect(menu).toBeHidden();
                    await expect(zoomed).toHaveCount(1);
                    const fromMenu = await readZoomed();
                    expect(fromMenu.key).toMatch(/Seraphina$/);

                    // Escape closes the view and leaves focus where the menu returned it: on the message.
                    await page.keyboard.press('Escape');
                    await expect(zoomed).toHaveCount(0);
                    await expect(page.locator(`${form.item}[tabindex="0"]`)).toBeFocused();
                    expect(await placeOf(page)).toBe(place);

                    await page.locator(`${form.item}[aria-posinset="${place}"] ${AVATARS[form.name]}`).click();
                    await expect(zoomed).toHaveCount(1);
                    expect(await readZoomed()).toEqual(fromMenu);

                    // It is the same window, so its own Close button works as well.
                    await page.locator('.zoomed_avatar[forChar] .dragClose').click();
                    await expect(zoomed).toHaveCount(0);
                });

                test('View Avatar is offered only where the avatar zooms', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    // The newest message is the user's: roleplay zooms the persona's picture, Conversation draws no avatar for it.
                    await focusTranscriptFromComposer(page, form);
                    expect(await placeOf(page)).toBe(LAST);
                    await page.keyboard.press('ContextMenu');
                    const menu = page.getByRole('menu', { name: 'Message Actions' });
                    await expect(menu).toBeVisible();
                    await expect(menu.getByRole('menuitem', { name: 'View Avatar', exact: true })).toHaveCount(AVATAR_ITEMS_FOR_USER[form.name]);
                });

                test('Enter edits the message and the end of the edit returns focus to it', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);
                    await page.keyboard.press('ArrowUp');
                    const place = await placeOf(page);

                    await page.keyboard.press('Enter');
                    const editor = page.locator(EDITORS[form.name].open);
                    await expect(editor).toBeVisible();
                    // An editor is a small form: the controls of the message are Tab stops again while it is open.
                    const stops = await page.evaluate(() => [...document.querySelectorAll('.mes:has(#curEditTextarea) :is(.mes_edit_done, .mes_edit_cancel), .sb-conversation-message.is-editing button')].filter(element => element.tabIndex >= 0).length);
                    expect(stops).toBeGreaterThan(0);

                    // A phone keeps the edit buttons behind the menu button, so the press is the control's own click.
                    await page.evaluate(selector => document.querySelector(selector).click(), EDITORS[form.name].cancel);
                    await expect(editor).toHaveCount(0);
                    await expect(page.locator(`${form.item}[tabindex="0"]`)).toBeFocused();
                    expect(await placeOf(page)).toBe(place);
                });

                test('a printable key starts the next message, and Escape goes up from a link to its message', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);

                    // The link is in the message at place 7.
                    for (let step = LAST; step > 7; step--) await page.keyboard.press('ArrowUp');
                    await expect.poll(() => placeOf(page)).toBe(7);
                    let guard = 0;
                    while (await page.evaluate(() => document.activeElement?.tagName !== 'A') && guard++ < 10) await page.keyboard.press('Tab');
                    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('A');
                    await page.keyboard.press('Escape');
                    expect(await placeOf(page)).toBe(7);

                    await page.keyboard.press('h');
                    await expect(page.locator(form.composer)).toBeFocused();
                    await expect(page.locator(form.composer)).toHaveValue('h');
                });

                test('Escape closes a floating window that is open while focus is on a control in a message, and focus stays there', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    await focusTranscriptFromComposer(page, form);
                    for (let step = LAST; step > 7; step--) await page.keyboard.press('ArrowUp');
                    await expect.poll(() => placeOf(page)).toBe(7);
                    let guard = 0;
                    while (await page.evaluate(() => document.activeElement?.tagName !== 'A') && guard++ < 10) await page.keyboard.press('Tab');
                    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('A');

                    // A window that opens from the keyboard or the pointer without taking focus, such as the zoomed avatar or a popout.
                    await page.evaluate(() => {
                        const panel = document.createElement('div');
                        panel.id = 'escape-probe-window';
                        panel.className = 'draggable';
                        panel.style.cssText = 'display:block;position:fixed;left:40px;top:140px;width:220px;height:80px;z-index:99998;background:#333';
                        const close = document.createElement('div');
                        close.className = 'dragClose';
                        close.setAttribute('role', 'button');
                        close.tabIndex = 0;
                        close.textContent = 'Close';
                        close.addEventListener('click', () => { panel.style.display = 'none'; });
                        panel.append(close);
                        document.getElementById('movingDivs').append(panel);
                    });
                    await expect(page.locator('#escape-probe-window')).toBeVisible();

                    await page.keyboard.press('Escape');
                    await expect(page.locator('#escape-probe-window')).toBeHidden();
                    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('A');
                    expect(await placeOf(page)).toBe(0);

                    // With nothing open, the same key goes up to the message.
                    await page.keyboard.press('Escape');
                    expect(await placeOf(page)).toBe(7);
                });

                test('a capital letter and a question mark start the message as a small letter does', async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    await form.open(page, baseURL);
                    for (const [key, typed] of [['Shift+H', 'H'], ['Shift+Slash', '?'], ['Shift+Digit1', '!']]) {
                        await page.locator(form.composer).fill('');
                        await focusTranscriptFromComposer(page, form);
                        await page.keyboard.press(key);
                        await expect(page.locator(form.composer)).toBeFocused();
                        await expect(page.locator(form.composer)).toHaveValue(typed);
                    }
                });
            });
        }

        test.describe(`roleplay avatars at ${viewportName} width`, () => {
            test.use(viewport);

            test('no avatar is a Tab stop: the menu is the route to it', async ({ page, baseURL }) => {
                test.setTimeout(120_000);
                await FORMS.roleplay.open(page, baseURL);
                const stops = await page.evaluate(() => [...document.querySelectorAll('#chat > .mes .avatar')].filter(avatar => avatar.tabIndex >= 0).length);
                expect(stops).toBe(0);
                const walk = await walkTabStops(page, FORMS.roleplay);
                expect(walk.inTranscript.filter(stop => stop.endsWith('div:'))).toEqual([]);
            });
        });
    }
});
