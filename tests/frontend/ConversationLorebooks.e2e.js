import { test, expect } from '@playwright/test';
import { bootApp } from '../support/app/boot.js';

const TRANSCRIPT_HEADER = 'Conversation transcript:';

function getSystemPrompt(body) {
    return body.messages.find(message => message.role === 'system')?.content ?? '';
}

test.describe('Conversation lorebooks', () => {
    // A service worker that controls the page would answer requests before page.route sees them.
    test.use({ serviceWorkers: 'block' });
    test.beforeEach(async ({ page }) => {
        // Settings writes stay in this page, so the global switch never reaches the server. The fixture conversation does, and the test removes it.
        let settingsVersion = Date.now();
        await page.route('**/api/settings/save', route => route.fulfill({ status: 200, json: { version: ++settingsVersion } }));
        await bootApp(page, { writes: 'real' });
    });

    test('sends linked lorebook entries in Conversation replies until the switch is off', async ({ page }) => {
        test.setTimeout(120_000);
        const suffix = Date.now();
        const bookName = `CONV_LORE_${suffix}`;
        const entryText = `Lexicon entry ${suffix}: the moon rabbit pounds rice cakes.`;
        const requests = [];
        const replyRequests = () => requests.filter(body => body.messages?.some(message => message.content === TRANSCRIPT_HEADER));
        let avatar = '';

        await page.route('**/api/backends/chat-completions/generate', async (route) => {
            requests.push(route.request().postDataJSON());
            await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: 'Noted.' }, text: 'Noted.' }] } });
        });

        try {
            avatar = await page.evaluate(async ({ bookName, characterName, entryText }) => {
                const { getCharacters, getRequestHeaders } = await import('./script.js');
                const { convertCharacterBook, saveWorldInfo, updateWorldInfoList } = await import('./scripts/world-info.js');
                const book = convertCharacterBook({
                    entries: [{ id: 1, comment: 'Lexicon', content: entryText, keys: ['lexicon'], insertion_order: 100, enabled: true }],
                });
                if (!await saveWorldInfo(bookName, book, true)) {
                    throw new Error('Could not save the fixture lorebook');
                }
                await updateWorldInfoList();
                const response = await fetch('/api/characters/create', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ ch_name: characterName, description: 'A fixture character.', world: bookName }),
                });
                if (!response.ok) {
                    throw new Error(`Could not create the fixture character: ${response.status}`);
                }
                const createdAvatar = await response.text();
                await getCharacters();
                return createdAvatar;
            }, { bookName, characterName: `Lore Fixture ${suffix}`, entryText });

            await page.evaluate(async (fixtureAvatar) => {
                const { openConversationWorkspaceForAvatar } = await import('./scripts/sillybunny-conversation.js');
                if (!await openConversationWorkspaceForAvatar(fixtureAvatar, { showToast: false, enable: true })) {
                    throw new Error('Could not open the fixture Conversation');
                }
            }, avatar);

            // The throwaway data root has no API connection, and a disconnected composer disables Send.
            await page.evaluate(async () => (await import('./script.js')).setOnlineStatus('Connected'));

            const input = page.locator('#sb_conversation_input');
            const send = page.locator('#sb_conversation_send');
            await expect(send).toBeEnabled();
            await input.fill('Tell me about the lexicon.');
            await send.click();
            await expect.poll(() => replyRequests().length, { timeout: 30_000 }).toBe(1);
            expect(getSystemPrompt(replyRequests()[0])).toContain(entryText);

            // The switch is mode-wide, so it is in Preferences, which the Main Menu of the list opens.
            await page.evaluate(async () => (await import('./scripts/sillybunny-conversation/chrome.js')).openConversationPreferences());
            const lorebookSwitch = page.getByRole('switch', { name: 'Use Character Lorebooks' });
            await expect(lorebookSwitch).toBeChecked();
            await lorebookSwitch.uncheck();
            await page.keyboard.press('Escape');
            await expect(lorebookSwitch).toHaveCount(0);

            await input.fill('Is the lexicon still there?');
            await send.click();
            await expect.poll(() => replyRequests().length, { timeout: 30_000 }).toBe(2);
            expect(getSystemPrompt(replyRequests()[1])).not.toContain(entryText);
        } finally {
            await page.evaluate(async ({ bookName, fixtureAvatar }) => {
                const { getCharacters, getRequestHeaders } = await import('./script.js');
                const { deleteWorldInfo, world_names } = await import('./scripts/world-info.js');
                if (fixtureAvatar) {
                    const listed = await (await fetch('/api/sillybunny-conversation/list', { method: 'POST', headers: getRequestHeaders(), body: '{}' })).json();
                    for (const conversation of listed.conversations ?? []) {
                        if (conversation.characters.includes(fixtureAvatar)) {
                            await fetch('/api/sillybunny-conversation/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ id: conversation.id }) });
                        }
                    }
                    await fetch('/api/characters/delete', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ avatar_url: fixtureAvatar, delete_chats: true }),
                    });
                    await getCharacters();
                }
                if (world_names.includes(bookName)) {
                    await deleteWorldInfo(bookName);
                }
            }, { bookName, fixtureAvatar: avatar });
        }
    });
});
