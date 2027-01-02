import http from 'node:http';
import { expect, test } from '@playwright/test';
import { bootWithChatFiles, createCharacter, deleteNamed, expectChat, openCharacter, sendText, setMessages } from '../../support/helpers/chat-copies.js';

// A command that is typed in the chat box runs inside a send, and these commands reload the chat. The chat file is the real
// one, because the tests compare it with the screen and because its integrity check answers a save of an old chat.

const USER = 'QA Typist';
const REPLY = 'The reply.';

/** The name of the character that the test made. */
let characterName = '';

test.afterEach(async ({ page }) => {
    if (!characterName) return;
    await deleteNamed(page, characterName);
    characterName = '';
});

test('/chat-reload shows the chat of the file, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);
    await page.evaluate(() => { SillyTavern.getContext().chat[1].mes = 'Only in memory'; });

    await sendText(page, '/chat-reload');

    await expectChat(page, [[name, 'S0'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4']]);
    await editMessage(page, 'S2', 'S2 edited');
    await deleteMessage(page, 'U1');
    await expectChat(page, [[name, 'S0'], [name, 'S2 edited'], [USER, 'U3'], [name, 'S4']]);
});

test('/delname removes the messages from the screen, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);

    await sendText(page, `/delname ${USER}`);

    await expectChat(page, [[name, 'S0'], [name, 'S2'], [name, 'S4']]);
    await editMessage(page, 'S2', 'S2 edited');
    await deleteMessage(page, 'S4');
    await expectChat(page, [[name, 'S0'], [name, 'S2 edited']]);
});

test('/sendas with at= shows the message in its place, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);

    await sendText(page, `/sendas name="${name}" at=1 Inserted`);

    await expectChat(page, [[name, 'S0'], [name, 'Inserted'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4']]);
    await editMessage(page, 'U1', 'U1 edited');
    await deleteMessage(page, 'S2');
    await expectChat(page, [[name, 'S0'], [name, 'Inserted'], [USER, 'U1 edited'], [USER, 'U3'], [name, 'S4']]);
});

test('/rename-char with chats=true shows the new name, and the next message is saved', async ({ page }) => {
    const name = await openChat(page);
    const renamed = `${name} Renamed`;

    await sendText(page, `/rename-char silent=true chats=true ${renamed}`);

    const messages = [[renamed, 'S0'], [USER, 'U1'], [renamed, 'S2'], [USER, 'U3'], [renamed, 'S4']];
    await expectChat(page, messages);
    await sendText(page, 'Hello');
    await expectChat(page, [...messages, [USER, 'Hello'], [renamed, REPLY]]);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
});

for (const [name, end] of Object.entries({ 'a reload': 'reload', 'the Stop button': 'stop' })) {
    test(`${name} ends a reply that streams, and keeps the text that arrived`, async ({ page }) => {
        const model = await startEndlessModel();
        try {
            const name = await openChat(page, { model });
            // On a slow device, text arrives faster than the screen shows it. This screen shows nothing of it before the end.
            await page.evaluate(async () => { (await import('/scripts/power-user.js')).power_user.streaming_fps = 0.01; });
            await sendText(page, 'Hello');
            await page.waitForFunction(() => (SillyTavern.getContext().streamingProcessor?.result ?? '').includes('word3'));

            // The text is read in the task that ends the reply, so no chunk can arrive between the two.
            const arrived = await page.evaluate(async (end) => {
                const { reloadCurrentChat } = await import('/script.js');
                const { result } = SillyTavern.getContext().streamingProcessor;
                if (end === 'reload') await reloadCurrentChat();
                else document.getElementById('mes_stop').click();
                return result.trim();
            }, end);

            await expect.poll(() => model.openReplies(), 'the request has ended').toBe(0);
            await expectChat(page, [[name, 'S0'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4'], [USER, 'Hello'], [name, arrived]]);
        } finally {
            model.close();
        }
    });
}

/**
 * Makes a character and opens a chat with it that holds S0, U1, S2, U3 and S4, saved in its file.
 * @param {import('@playwright/test').Page} page
 * @param {{ model?: { url: string } }} [options] `model` answers in place of a stub that replies at once.
 * @returns {Promise<string>} The name of the character
 */
async function openChat(page, { model } = {}) {
    await bootWithChatFiles(page, { user: USER, reply: REPLY, model });
    characterName = `QA Typed ${Date.now()}`;
    await openCharacter(page, await createCharacter(page, characterName));
    await setMessages(page, [[characterName, 'S0'], [USER, 'U1'], [characterName, 'S2'], [USER, 'U3'], [characterName, 'S4']], USER);
    return characterName;
}

/** Opens the editor of the message that shows this text. */
async function openEditor(page, text) {
    const number = await page.locator('#chat .mes', { has: page.locator('.mes_text', { hasText: new RegExp(`^\\s*${text}\\s*$`) }) }).getAttribute('mesid');
    const message = page.locator(`#chat .mes[mesid="${number}"]`);
    await message.hover();
    await message.locator('.mes_edit').click();
    await expect(message.locator('#curEditTextarea')).toHaveValue(text);
    return message;
}

async function editMessage(page, text, newText) {
    const message = await openEditor(page, text);
    await message.locator('#curEditTextarea').fill(newText);
    await message.locator('.mes_edit_done').click();
    await expect(page.locator('#curEditTextarea')).toHaveCount(0);
}

async function deleteMessage(page, text) {
    const message = await openEditor(page, text);
    await message.locator('.mes_edit_delete').click();
    await page.locator('dialog[open]:not([closing])').getByRole('button', { name: 'Delete' }).click();
}

/** Starts an API whose replies stream one word after the other and never end. */
async function startEndlessModel() {
    const replies = new Set();
    const server = http.createServer((request, response) => {
        request.resume();
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        let count = 0;
        const timer = setInterval(() => {
            response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `word${count++} ` } }] })}\n\n`);
        }, 100);
        replies.add(response);
        response.on('close', () => {
            clearInterval(timer);
            replies.delete(response);
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}/v1`,
        openReplies: () => replies.size,
        close: () => {
            server.closeAllConnections();
            server.close();
        },
    };
}
