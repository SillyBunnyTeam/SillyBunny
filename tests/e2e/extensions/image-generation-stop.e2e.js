import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { createMinimalPng } from '../../support/util/minimal-png.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { bootTwoChats, createGate } from '../../support/helpers/two-chats.js';

const PICTURE = createMinimalPng(8, 8);
const PICTURE_URL = '/user/images/qa/generated.png';

/**
 * Opens a chat whose paintbrush asks a provider that answers every request with a picture, except the ones that the spec holds.
 * @param {import('@playwright/test').Page} page
 * @param {{ held?: number, reviewsPrompt?: boolean }} [options] `held` is the number of the first requests without an answer
 */
async function openChatWithPaintbrush(page, { held = 0, reviewsPrompt = false } = {}) {
    const requests = [];
    const never = createGate();
    await page.route(`**${PICTURE_URL}`, route => route.fulfill({ contentType: 'image/png', body: PICTURE }));
    await page.route('**/api/images/upload', route => route.fulfill({ json: { path: PICTURE_URL } }));
    await page.route('**/api/sd/**', async (route) => {
        if (!route.request().url().endsWith('/generate')) return route.fulfill({ json: [] });
        requests.push(route.request());
        if (requests.length <= held) await never.wait;
        return route.fulfill({ json: { images: [PICTURE.toString('base64')] } }).catch(() => {});
    });
    await bootTwoChats(page, {
        first: [{ mes: 'A rabbit in the snow.' }],
        second: [{ mes: 'Other.' }],
        settings: (settings) => {
            settings.extension_settings.sd = { ...settings.extension_settings.sd, source: 'auto', auto_url: 'http://127.0.0.1:9', refine_mode: reviewsPrompt };
        },
    });
    return { requests, release: never.open };
}

// The message menu clicks this button too. It is hidden while the menu is closed.
const paintbrush = page => page.locator('#chat .sd_message_gen').first();
const pressPaintbrush = page => paintbrush(page).dispatchEvent('click');

async function stopInMessage(page) {
    await showToasts(page);
    await toastWithText(page, 'Generating an image').locator('.action-loader-stop').click();
}

const pictures = page => page.locator('#chat .mes_img');
const failure = page => toastWithText(page, 'SD prompt text generation failed');

inEngines(() => {
    for (const { name, stop } of [
        { name: 'a second press of the paintbrush', stop: pressPaintbrush },
        { name: 'Stop in the message', stop: stopInMessage },
    ]) {
        test(`the paintbrush makes a picture again after ${name} stopped one`, async ({ page }) => {
            const provider = await openChatWithPaintbrush(page, { held: 1 });

            await pressPaintbrush(page);
            await expect.poll(() => provider.requests.length).toBe(1);
            await stop(page);
            await expect(toastWithText(page, 'Image generation stopped.')).toHaveCount(1);
            await expect(paintbrush(page)).toHaveClass(/fa-paintbrush/);

            await pressPaintbrush(page);

            await expect(pictures(page)).toHaveCount(1);
            expect(provider.requests).toHaveLength(2);
            provider.release();
        });
    }

    test('Cancel in the prompt review of a command stops the picture, and is no failure', async ({ page }) => {
        const provider = await openChatWithPaintbrush(page, { reviewsPrompt: true });

        const result = page.evaluate(async () => (await SillyTavern.getContext().executeSlashCommandsWithOptions('/imagine raw_last')).pipe);
        await page.locator('dialog.popup[open]').getByRole('button', { name: 'Cancel' }).click();

        expect(await result).toBe('');
        await expect(toastWithText(page, 'Image generation stopped.')).toHaveCount(1);
        await expect(failure(page)).toHaveCount(0);
        expect(provider.requests).toHaveLength(0);
    });

    test('Cancel in the prompt review of the paintbrush leaves no error', async ({ page }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const provider = await openChatWithPaintbrush(page, { reviewsPrompt: true });

        await pressPaintbrush(page);
        await page.locator('dialog.popup[open]').getByRole('button', { name: 'Cancel' }).click();

        await expect(toastWithText(page, 'Image generation stopped.')).toHaveCount(1);
        await expect(paintbrush(page)).toHaveClass(/fa-paintbrush/);
        expect(errors).toEqual([]);
        expect(provider.requests).toHaveLength(0);
    });
});
