import { expect, test } from '@playwright/test';
import { bootMiscWithChat } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

/*
 * The Quick Reply popout is a floating panel. When the user opens it with the Popout button of the bar, the focus moves into it
 * (DESIGN.md, Side Panels: "Opening moves focus into the panel"). A popout that opens on its own, because the page loaded with it
 * open, leaves the focus where it is.
 *
 * The Popout button is hidden at 1000px and under, so the phone width only has the popout that a saved setting opens.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

async function addSet(page) {
    await page.evaluate(async () => {
        const api = window.quickReplyApi;
        api.settings.isEnabled = true;
        await api.createSet('Popout focus set');
        api.createQuickReply('Popout focus set', 'First reply', { message: 'one' });
        api.createQuickReply('Popout focus set', 'Second reply', { message: 'two' });
        api.addGlobalSet('Popout focus set');
        api.settings.save();
        // Each quick reply queues a save of its set. When the save ends, the set draws its buttons again and removes the one that has the focus, so the popout must open after it.
        await api.getSetByName('Popout focus set').save();
    });
    await expect(page.locator('#qr--bar')).toBeAttached();
}

inEngines(() => {
    test('the Quick Reply popout opens with the focus inside it when the Popout button opens it', async ({ page, baseURL }) => {
        await bootMiscWithChat(page, baseURL, { width: 1440, height: 900 }, { motion: false });
        await addSet(page);
        await page.locator('#qr--popoutTrigger').click();
        const first = page.locator('#qr--popout .qr--button').first();
        await expect(first).toBeVisible();
        await expect(first).toBeFocused();
    });

    test('a Quick Reply popout that opens on its own leaves the focus where it was', async ({ page, baseURL }) => {
        await bootMiscWithChat(page, baseURL, { width: 390, height: 844 }, { motion: false });
        await addSet(page);
        await page.locator('#send_textarea').focus();
        await page.evaluate(() => {
            window.quickReplyApi.settings.isPopout = true;
            window.quickReplyApi.settings.save();
        });
        await expect(page.locator('#qr--popout .qr--button').first()).toBeVisible();
        await expect(page.locator('#send_textarea')).toBeFocused();
    });
});
