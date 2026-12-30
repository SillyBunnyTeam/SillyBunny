import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { openDetailsApp } from '../../support/helpers/conversation-details.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

/*
 * The messages of the notification centre about things that fail or end, raised the way a user reaches them. The words, the
 * repeats and the cases that show nothing have unit tests; a spec is for what needs the page: the control that starts the
 * job, the request that fails, and where a click on the message leads.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
// Each case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 90_000 });

const banner = (page, text) => page.locator(NOTIFICATION_FORM_SELECTOR).filter({ hasText: text });
const entries = page => page.getByRole('dialog', { name: 'Notifications' }).getByRole('listitem');

/** Answers each request of a route with a failure, until the returned function is called. */
async function failRoute(page, url, answer) {
    let isBroken = true;
    await page.route(url, route => (isBroken ? route.fulfill(answer) : route.fulfill({ json: {} })));
    return () => { isBroken = false; };
}

/** Shows the app as connected, because Send is off without a connection. No case here reaches a model. */
const connect = page => page.evaluate(async () => (await import('/script.js')).setOnlineStatus('Connected'));

for (const viewport of [DESKTOP, PHONE]) {
    test.describe(`at ${viewport.width}px`, () => {
        test.use({ viewport });

        test('a Roleplay chat that is not saved says so until it is saved, and leaves nothing in the list', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            const repair = await failRoute(page, '**/api/chats/save', { status: 500, body: 'Internal Server Error' });
            await showToasts(page);
            await quietChatForSmoke(page);
            await selectSampleCharacter(page);
            await connect(page);
            const send = async (text) => {
                await page.locator('#send_textarea').fill(`/send ${text}`);
                await page.locator('#send_but').click();
            };

            await send('First');
            const message = banner(page, 'Your chat could not be saved');
            await expect(message).toContainText('Check the server connection and keep this page open until the chat saves');
            await send('Second');
            await expect(page.locator('#chat .mes_text').last()).toHaveText('Second');
            await expect(message).toHaveCount(1);

            repair();
            await send('Third');
            await expect(message).toHaveCount(0);
            await page.locator('#sb-topbar-title').click();
            await expect(entries(page).filter({ hasText: 'could not be saved' })).toHaveCount(0);
        });

        test('Vectorize All that ended opens the settings of Vector Storage on a click, from another page too', async ({ page }) => {
            await page.route('**/api/vector/**', route => route.fulfill({ json: [] }));
            await bootApp(page, {
                writes: 'stubbed',
                settings: (settings) => { settings.extension_settings.vectors = { ...settings.extension_settings.vectors, enabled_chats: true, source: 'transformers' }; },
            });
            await showToasts(page);
            await quietChatForSmoke(page);
            await selectSampleCharacter(page);
            const message = banner(page, 'Vectorization successful');
            // On a busy machine the sync of the chat that has just opened still runs. Vectorize All then says that it stopped, and is pressed again.
            await expect(async () => {
                // The page of the extension is not open, so the button takes the click of a script.
                await page.locator('#vectors_vectorize_all').dispatchEvent('click');
                await expect(message).toContainText('All messages of “Seraphina” vectorized', { timeout: 3000 });
            }).toPass({ timeout: 30_000 });
            await expect(page.locator('.vectors_settings')).not.toBeInViewport();

            await message.click();
            await expect(page.locator('.vectors_settings')).toBeInViewport();
            await expect(message).toHaveCount(0);
        });

        test('a click on the result of Vectorize All opens the settings after a reload of the page too', async ({ page }) => {
            const settings = (all) => { all.extension_settings.vectors = { ...all.extension_settings.vectors, source: 'transformers' }; };
            await bootApp(page, { writes: 'stubbed', settings });
            // As the extension raises it.
            await page.evaluate(async () => {
                const { raiseNotice } = await import('/scripts/sillybunny-request-errors.js');
                raiseNotice('vectorize-files', { type: 'success', title: 'Vectorization successful', text: 'All files vectorized', onclick: () => {}, action: { name: 'open-extension-settings', values: { extension: 'vectors' } } });
            });
            await reloadApp(page);
            await page.locator('#sb-topbar-title').click();
            await entries(page).filter({ hasText: 'Vectorization successful' }).click();
            await expect(page.locator('.vectors_settings')).toBeInViewport();
            await page.locator('#sb-topbar-title').click();
            await expect(entries(page)).toHaveCount(0);
        });

        test('the first message to a character, when its conversation cannot be made, stays in the box and is reported', async ({ page }) => {
            const { avatars, names } = await openDetailsApp(page);
            await showToasts(page);
            await page.evaluate(async (avatar) => {
                const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
                await openConversationWorkspaceForAvatar(avatar, { showToast: false });
                stopConversationAutoWorker();
            }, avatars[0]);
            await connect(page);
            await page.route('**/api/sillybunny-conversation/**', route => (route.request().method() === 'POST' ? route.abort() : route.fallback()));
            const input = page.locator('#sb_conversation_input');
            await input.fill('Are you there?');
            await input.press('Enter');
            await expect(banner(page, `Message to ${names[avatars[0]]} could not be sent`)).toContainText('Your message remains saved');
            await expect(input).toHaveValue('Are you there?');
        });
    });
}

test.describe('a refused request shows the reason that the server gives', () => {
    test.use({ viewport: DESKTOP });

    test('for a character file', async ({ page }) => {
        await bootApp(page, { writes: 'stubbed' });
        await showToasts(page);
        await page.route('**/api/characters/import', route => route.fulfill({ status: 507, json: { error: 'Not enough free storage.' } }));
        await page.setInputFiles('#character_import_file', { name: 'nova.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
        await expect(banner(page, 'Could not import character')).toContainText('Not enough free storage.');
    });

    test('for a settings snapshot, and a snapshot that works ends the message', async ({ page }) => {
        await bootApp(page, { writes: 'stubbed' });
        await showToasts(page);
        const repair = await failRoute(page, '**/api/settings/make-snapshot', { status: 500, contentType: 'text/plain', body: 'Internal Server Error' });
        await page.route('**/api/settings/get-snapshots', route => route.fulfill({ json: [] }));
        await openPage(page, 'right:data-security');
        await page.locator('[data-sb-panel="data-security"]').getByRole('button', { name: /Snapshots/ }).click();
        const make = page.getByRole('button', { name: 'Make a Snapshot' });
        const message = banner(page, 'Your settings snapshot could not be created');
        await make.click();
        await expect(message).toContainText('Check the server connection, then try again');
        repair();
        await make.click();
        await expect(message).toHaveCount(0);
    });
});

test('the text of a closed edit stays until the clipboard has it', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await bootApp(page, { writes: 'stubbed' });
    await showToasts(page);
    await page.evaluate(async () => {
        window.sbCopied = [];
        window.sbCopies = false;
        // A browser without permission for the clipboard, where the older way to copy fails too.
        navigator.clipboard.writeText = async (text) => { if (!window.sbCopies) throw new Error('denied'); window.sbCopied.push(text); };
        document.execCommand = () => false;
        const { reportClosedEdit } = await import('/scripts/server-generations.js');
        reportClosedEdit({ mesId: 1, identity: 'a', text: 'The only copy' });
    });
    const message = banner(page, 'Your message edit in');
    await message.getByRole('button', { name: 'Show Text' }).click();
    const dialog = page.getByRole('dialog', { name: 'Unsaved Text' });
    await expect(dialog.getByRole('textbox')).toHaveValue('The only copy');
    await dialog.getByRole('button', { name: 'Copy' }).click();
    await expect(page.locator('.toast', { hasText: 'Could not copy message text' })).toHaveCount(1);
    await expect(dialog).toBeVisible();
    await expect(message).toHaveCount(1);

    await page.evaluate(() => { window.sbCopies = true; });
    await dialog.getByRole('button', { name: 'Copy' }).click();
    await expect(dialog).toBeHidden();
    await expect(message).toHaveCount(0);
    expect(await page.evaluate(() => window.sbCopied)).toEqual(['The only copy']);
});

test('Reload on the message of an updated extension asks while a chat is not saved', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await bootApp(page, { writes: 'stubbed' });
    const repair = await failRoute(page, '**/api/chats/save', { status: 500, body: 'Internal Server Error' });
    await showToasts(page);
    await quietChatForSmoke(page);
    await selectSampleCharacter(page);
    await connect(page);
    await page.evaluate(async () => { window.sbSamePage = true; (await import('/scripts/extension-load-errors.js')).raiseReloadNotice('/Dice', name => `Extension ${name} updated to a1b2c3d`); });
    await page.locator('#send_textarea').fill('/send Only here');
    await page.locator('#send_but').click();
    await expect(banner(page, 'Your chat could not be saved')).toHaveCount(1);

    const reload = page.locator('.toast', { hasText: 'Extension Dice updated' }).locator('button', { hasText: 'Reload' });
    await reload.dispatchEvent('click');
    const question = page.locator('dialog.popup[open]', { hasText: 'You have unsaved changes' });
    await question.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.sbSamePage)).toBe(true);
    await expect(reload).toHaveCount(1);
    await expect(banner(page, 'Your chat could not be saved')).toHaveCount(1);

    // The save works again, so the reload saves the chat first and has nothing to ask.
    repair();
    const saved = page.waitForRequest('**/api/chats/save');
    await reload.dispatchEvent('click');
    await saved;
    await page.waitForFunction(() => window.sbSamePage === undefined);
});

test('a chat that could not be saved asks before another one opens, and is given up only with Discard', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await bootApp(page, { writes: 'stubbed' });
    await failRoute(page, '**/api/chats/save', { status: 500, body: 'Internal Server Error' });
    await showToasts(page);
    await quietChatForSmoke(page);
    await selectSampleCharacter(page);
    await connect(page);
    await page.locator('#send_textarea').fill('/send Only here');
    await page.locator('#send_but').click();
    const message = banner(page, 'Your chat could not be saved');
    await expect(message).toHaveCount(1);
    const closeChat = () => page.evaluate(() => { document.getElementById('option_close_chat').click(); });
    const question = page.locator('dialog.popup[open]', { hasText: 'You have unsaved changes' });
    const newest = page.locator('#chat .mes', { hasText: 'Only here' });

    await closeChat();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    await expect(newest).toHaveCount(1);
    await expect(message).toHaveCount(1);

    await closeChat();
    await question.locator('.sb-editor-discard').click();
    await expect(newest).toHaveCount(0);
    await expect(message).toHaveCount(0);
});
