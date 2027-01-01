import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { createMinimalPng } from '../../support/util/minimal-png.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { bootTwoChats, createGate, FIRST, openChatOf, SECOND } from '../../support/helpers/two-chats.js';

const PICTURE = createMinimalPng(8, 8);
const PICTURE_URL = '/user/images/qa/picture.png';

const messageTexts = page => page.locator('#chat .mes_text');

/** @param {Record<string, any>} settings */
function captionLocally(settings) {
    settings.extension_settings.caption = { ...settings.extension_settings.caption, source: 'local', template: 'A picture of {{caption}}', refine_mode: false, auto_mode: false };
}

/**
 * Holds the answer of the caption model back until the spec opens the gate.
 * @param {import('@playwright/test').Page} page
 */
async function holdCaption(page) {
    const answer = createGate();
    await page.route(`**${PICTURE_URL}`, route => route.fulfill({ contentType: 'image/png', body: PICTURE }));
    await page.route('**/api/images/upload', route => route.fulfill({ json: { path: PICTURE_URL } }));
    await page.route('**/api/extra/caption', async (route) => {
        await answer.wait;
        await route.fulfill({ json: { caption: 'a rabbit' } });
    });
    return answer;
}

inEngines(() => {
    test('a caption that arrives after another chat was opened is not posted there', async ({ page }) => {
        const answer = await holdCaption(page);
        const app = await bootTwoChats(page, { first: [{ mes: 'Hello.' }], second: [{ mes: 'Other.' }], settings: captionLocally });
        const asked = page.waitForRequest('**/api/extra/caption');

        await page.locator('#img_file').setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: PICTURE });
        await asked;
        await openChatOf(page, SECOND);
        answer.open();

        await expect(toastWithText(page, 'Failed to caption')).toContainText('The chat changed in the meantime');
        await expect(messageTexts(page)).toHaveText(['Other.']);
        expect(app.savedChatOf(SECOND).map(message => message.mes)).toEqual(['Other.']);
        expect(app.savedChatOf(FIRST).map(message => message.mes)).toEqual(['Hello.']);
    });

    test('a caption that arrives in its own chat is posted', async ({ page }) => {
        const answer = await holdCaption(page);
        answer.open();
        await bootTwoChats(page, { first: [{ mes: 'Hello.' }], second: [{ mes: 'Other.' }], settings: captionLocally });

        await page.locator('#img_file').setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: PICTURE });

        await expect(messageTexts(page)).toHaveText(['Hello.', 'A picture of a rabbit']);
    });

    test('a picture that is captioned again says so when its chat was closed in the meantime', async ({ page }) => {
        const answer = await holdCaption(page);
        const media = [{ url: PICTURE_URL, type: 'image', title: '' }];
        await bootTwoChats(page, { first: [{ mes: 'Look.', extra: { media, media_display: 'gallery', media_index: 0, inline_image: true } }], second: [{ mes: 'Other.' }], settings: captionLocally });
        const asked = page.waitForRequest('**/api/extra/caption');

        // The controls of a picture show on hover only, and a touch engine has none.
        await page.locator('#chat .mes_img_caption').first().dispatchEvent('click');
        await asked;
        await openChatOf(page, SECOND);
        answer.open();

        await expect(toastWithText(page, 'Failed to caption')).toContainText('The chat changed in the meantime');
        await expect(messageTexts(page)).toHaveText(['Other.']);
    });
});
