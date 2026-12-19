import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';


test.use({ contextOptions: { reducedMotion: 'reduce' } });
// The case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 60_000 });

test('the persona menu ignores a click that the app dispatches and closes on a click outside', async ({ page }) => {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    const picker = page.locator('#sb-persona-picker');

    await page.locator('#sb-persona-bubble').click();
    await expect(picker).toBeVisible();

    // The app clicks and focuses the message box a moment after a chat loads. That click is the app's, not the user's.
    await page.evaluate(() => document.getElementById('send_textarea').click());
    await expect(picker).toBeVisible();

    await page.locator('#chat').click({ position: { x: 12, y: 12 } });
    await expect(picker).toHaveCount(0);
});

test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('the persona menu closes on a tap of the chat chip, which stops its click from bubbling', async ({ page }) => {
        await openQuietChatForSmoke(page, { writes: 'stubbed' });
        const picker = page.locator('#sb-persona-picker');

        await page.locator('#sb-persona-bubble').tap();
        await expect(picker).toBeVisible();

        await page.locator('.sb-bottom-chat-chip').tap();
        await expect(picker).toHaveCount(0);
    });
});

test('Escape closes the persona menu whether the focus is in it or has been moved to the message box', async ({ page }) => {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    const picker = page.locator('#sb-persona-picker');

    await page.locator('#sb-persona-bubble').click();
    await expect(picker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);

    // The app moves the focus to the message box a moment after a chat loads; the menu was opened before that.
    await page.locator('#sb-persona-bubble').click();
    await expect(picker).toBeVisible();
    await page.evaluate(() => document.getElementById('send_textarea').focus());
    await expect(page.locator('#send_textarea')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
});

test('the persona menu stays shown, in place, while a persona event renders it again', async ({ page }) => {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    const picker = page.locator('#sb-persona-picker');
    await page.locator('#sb-persona-bubble').click();
    await expect(picker).toBeVisible();
    await expect.poll(() => picker.evaluate(element => element.style.visibility)).toBe('');
    const placed = await picker.evaluate(element => ({ left: element.style.left, top: element.style.top }));

    // The event renders an open menu again on the next frame, and the frame after that is the one where a menu that is built
    // hidden would show itself. The menu is read on each of the next frames; a capture that finds it hidden opens its surface again.
    const frames = await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        const original = document.getElementById('sb-persona-picker');
        await context.eventSource.emit((context.eventTypes ?? context.event_types).PERSONA_UPDATED);
        const read = [];
        for (let frame = 0; frame < 6; frame++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const current = document.getElementById('sb-persona-picker');
            read.push({ present: Boolean(current), replaced: current !== original, visibility: current && getComputedStyle(current).visibility, left: current?.style.left, top: current?.style.top });
        }
        return read;
    });
    expect(frames.some(frame => frame.replaced), 'the event rendered the menu again').toBe(true);
    for (const frame of frames) {
        expect(frame).toMatchObject({ present: true, visibility: 'visible', ...placed });
    }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test.describe(`persona picker first open at ${viewport.width}px`, () => {
        test.use({ viewport });

        test('a second tap on the persona bubble while the picker module loads is dropped, and the picker opens once', async ({ page }) => {
            await openQuietChatForSmoke(page, { writes: 'stubbed' });
            const picker = page.locator('#sb-persona-picker');
            const requests = [];
            page.on('request', request => { if (/\/sillybunny-tabs\/persona-picker\.js/.test(request.url())) requests.push(request.url()); });
            await page.route(/\/sillybunny-tabs\/persona-picker\.js/, async route => {
                await new Promise(resolve => setTimeout(resolve, 600));
                await route.fallback();
            });
            const loadedBeforeTap = await page.evaluate(() => performance.getEntriesByType('resource').filter(entry => /\/sillybunny-tabs\/persona-picker\.js/.test(entry.name)).length);
            expect(loadedBeforeTap).toBe(0);

            const bubble = page.locator('#sb-persona-bubble');
            await bubble.dispatchEvent('click');
            await bubble.dispatchEvent('click');
            // A second tap that toggled the picker would close it again as soon as the module had loaded.
            // Give slow CI runners extra margin above the artificial route delay before asserting visibility.
            await expect(picker).toBeVisible({ timeout: 15_000 });
            await expect(picker).toHaveCount(1);
            expect(requests).toHaveLength(1);

            await bubble.click();
            await expect(picker).toHaveCount(0);
            await bubble.click();
            await expect(picker).toBeVisible();
            expect(requests).toHaveLength(1);
        });
    });
}
