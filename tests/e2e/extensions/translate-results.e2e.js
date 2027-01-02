import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { bootTwoChats, createGate, FIRST, openChatOf, SECOND } from '../../support/helpers/two-chats.js';

const VIEWPORTS = [
    { name: 'desktop', viewport: { width: 1440, height: 900 } },
    { name: 'phone', viewport: { width: 390, height: 844 } },
];

/** @param {string} autoMode */
const translateSettings = autoMode => (settings) => {
    settings.extension_settings.translate = { ...settings.extension_settings.translate, provider: 'google', target_language: 'de', internal_language: 'en', auto_mode: autoMode };
};

/**
 * Chooses a row of the wand menu, as a user does.
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 */
async function chooseFromWandMenu(page, selector) {
    await page.locator('#extensionsMenuButton').click();
    await page.locator(selector).click();
}

const composer = page => page.locator('#send_textarea');
const messageTexts = page => page.locator('#chat .mes_text');

inEngines(() => {
    for (const { name, viewport } of VIEWPORTS) {
        test.describe(`Translate Input on ${name}`, () => {
            test.use({ viewport });

            test('keeps the text when the translation fails, and shows the error once', async ({ page }) => {
                await page.route('**/api/translate/google', route => route.fulfill({ status: 500 }));
                await bootTwoChats(page, { first: [{ mes: 'Hello.' }], second: [{ mes: 'Other.' }], settings: translateSettings('none') });
                await composer(page).fill('Mein Text');

                await chooseFromWandMenu(page, '#translate_input_message');

                await expect(toastWithText(page, 'Failed to translate message')).toHaveCount(1);
                await expect(composer(page)).toHaveValue('Mein Text');
            });

            test('keeps what the user types while the translation runs', async ({ page }) => {
                const answer = createGate();
                await page.route('**/api/translate/google', async (route) => {
                    await answer.wait;
                    await route.fulfill({ body: 'My text' });
                });
                await bootTwoChats(page, { first: [{ mes: 'Hello.' }], second: [{ mes: 'Other.' }], settings: translateSettings('none') });
                await composer(page).fill('Mein Text');
                const answered = page.waitForResponse('**/api/translate/google');

                await chooseFromWandMenu(page, '#translate_input_message');
                await composer(page).fill('Mein Text, und noch mehr');
                answer.open();
                await answered;

                await expect(toastWithText(page, 'Input Message is translating')).toHaveCount(0);
                await expect(composer(page)).toHaveValue('Mein Text, und noch mehr');
            });
        });
    }

    test('a sent message keeps its text when its translation fails', async ({ page }) => {
        await page.route('**/api/translate/google', route => route.fulfill({ status: 500 }));
        const app = await bootTwoChats(page, { first: [{ mes: 'Hello.' }], second: [{ mes: 'Other.' }], settings: translateSettings('inputs') });

        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/send Mein Text'));

        await expect(toastWithText(page, 'Failed to translate message')).toHaveCount(1);
        await expect(messageTexts(page).last()).toHaveText('Mein Text');
        const sent = await page.evaluate(async () => {
            const context = SillyTavern.getContext();
            await context.saveChat();
            return context.chat.at(-1).mes;
        });
        expect(sent).toBe('Mein Text');
        expect(app.savedChatOf(FIRST).at(-1).mes).toBe('Mein Text');
    });

    test('Translate Chat stops when another chat is opened, and keeps what it has done', async ({ page }) => {
        const second = createGate();
        await page.route('**/api/translate/google', async (route) => {
            const { text } = route.request().postDataJSON();
            if (text === 'Two') await second.wait;
            await route.fulfill({ body: `DE ${text}` });
        });
        const app = await bootTwoChats(page, {
            first: [{ mes: 'One' }, { mes: 'Two' }, { mes: 'Three' }],
            second: [{ mes: 'Other one' }, { mes: 'Other two' }, { mes: 'Other three' }],
            settings: translateSettings('none'),
        });
        const waiting = page.waitForRequest(request => request.url().endsWith('/api/translate/google') && request.postDataJSON().text === 'Two');
        const requested = [];
        page.on('request', request => request.url().endsWith('/api/translate/google') && requested.push(request.postDataJSON().text));

        await chooseFromWandMenu(page, '#translate_chat');
        await waiting;
        await openChatOf(page, SECOND);
        second.open();

        await expect(toastWithText(page, 'Chat translation stopped')).toContainText('A different chat was loaded. Messages translated so far remain translated');
        await expect(messageTexts(page)).toHaveText(['Other one', 'Other two', 'Other three']);
        expect(requested).toEqual(['One', 'Two']);
        expect(app.savedChatOf(SECOND).map(message => message.extra?.display_text)).toEqual([undefined, undefined, undefined]);

        await openChatOf(page, FIRST);
        await expect(messageTexts(page)).toHaveText(['DE One', 'Two', 'Three']);
    });

    test('Translate Chat does not speak of another chat when a message of its chat was deleted', async ({ page }) => {
        const second = createGate();
        await page.route('**/api/translate/google', async (route) => {
            const { text } = route.request().postDataJSON();
            if (text === 'Two') await second.wait;
            await route.fulfill({ body: `DE ${text}` });
        });
        await bootTwoChats(page, { first: [{ mes: 'One' }, { mes: 'Two' }, { mes: 'Three' }], second: [{ mes: 'Other.' }], settings: translateSettings('none') });
        const waiting = page.waitForRequest(request => request.url().endsWith('/api/translate/google') && request.postDataJSON().text === 'Two');

        await chooseFromWandMenu(page, '#translate_chat');
        await waiting;
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/cut 0'));
        second.open();

        await expect(toastWithText(page, 'Chat translation stopped')).toContainText('The chat changed in the meantime. Messages translated so far remain translated');
        await expect(messageTexts(page)).toHaveText(['Two', 'Three']);
    });
});
