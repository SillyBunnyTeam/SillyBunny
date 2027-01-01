import http from 'node:http';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';

// A command that is typed in the chat box runs inside a send, and these commands reload the chat. The chat file is the real
// one, because the tests compare it with the screen and because its integrity check answers a save of an old chat.

const USER = 'QA Typist';
const REPLY = 'The reply.';
const REAL_WRITES = /\/api\/(?:chats\/save|characters\/(?:create|rename|delete))$/;

/** The name of the character that the test made. */
let characterName = '';

test.afterEach(async ({ page }) => {
    if (!characterName) return;
    await page.evaluate(async (name) => {
        const { characters, getRequestHeaders } = await import('/script.js');
        // A renamed character has another file, and its new name starts with the old one.
        for (const { avatar } of characters.filter(character => character.name.startsWith(name))) {
            await fetch('/api/characters/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, delete_chats: true }) });
        }
    }, characterName);
    characterName = '';
});

test('/chat-reload shows the chat of the file, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);
    await page.evaluate(() => { SillyTavern.getContext().chat[1].mes = 'Only in memory'; });

    await type(page, '/chat-reload');

    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4']]));
    await editMessage(page, 'S2', 'S2 edited');
    await deleteMessage(page, 'U1');
    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [name, 'S2 edited'], [USER, 'U3'], [name, 'S4']]));
});

test('/delname removes the messages from the screen, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);

    await type(page, `/delname ${USER}`);

    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [name, 'S2'], [name, 'S4']]));
    await editMessage(page, 'S2', 'S2 edited');
    await deleteMessage(page, 'S4');
    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [name, 'S2 edited']]));
});

test('/sendas with at= shows the message in its place, and the next edit and delete change the message that is shown', async ({ page }) => {
    const name = await openChat(page);

    await type(page, `/sendas name="${name}" at=1 Inserted`);

    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [name, 'Inserted'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4']]));
    await editMessage(page, 'U1', 'U1 edited');
    await deleteMessage(page, 'S2');
    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [name, 'Inserted'], [USER, 'U1 edited'], [USER, 'U3'], [name, 'S4']]));
});

test('/rename-char with chats=true shows the new name, and the next message is saved', async ({ page }) => {
    const name = await openChat(page);
    const renamed = `${name} Renamed`;

    await type(page, `/rename-char silent=true chats=true ${renamed}`);

    const messages = [[renamed, 'S0'], [USER, 'U1'], [renamed, 'S2'], [USER, 'U3'], [renamed, 'S4']];
    await expect.poll(() => readChat(page)).toEqual(everywhere(messages));
    await type(page, 'Hello');
    await expect.poll(() => readChat(page)).toEqual(everywhere([...messages, [USER, 'Hello'], [renamed, REPLY]]));
    await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('a reload while a reply streams stops the reply and keeps the text that arrived', async ({ page }) => {
    const model = await startEndlessModel();
    try {
        const name = await openChat(page, { model });
        await type(page, 'Hello');
        await page.waitForFunction(() => (SillyTavern.getContext().streamingProcessor?.result ?? '').includes('word3'));

        // The text is read in the task that asks for the reload, so no chunk can arrive between the two.
        const arrived = await page.evaluate(async () => {
            const { reloadCurrentChat } = await import('/script.js');
            const { result } = SillyTavern.getContext().streamingProcessor;
            await reloadCurrentChat();
            return result.trim();
        });

        await expect.poll(() => model.openReplies(), 'the request has ended').toBe(0);
        await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4'], [USER, 'Hello'], [name, arrived]]));
    } finally {
        model.close();
    }
});

/**
 * Makes a character and opens a chat with it that holds S0, U1, S2, U3 and S4, saved in its file.
 * @param {import('@playwright/test').Page} page
 * @param {{ model?: { url: string } }} [options] `model` answers in place of a stub that replies at once.
 * @returns {Promise<string>} The name of the character
 */
async function openChat(page, { model } = {}) {
    // fetch() sends the request to the server on purpose, where fallback() would hand it to the stub of bootApp().
    await page.route(REAL_WRITES, async (route) => {
        const answer = await fetchBodyOrSkip(route, response => response.body());
        if (answer) await route.fulfill(answer);
    });
    if (!model) {
        await page.route('**/api/backends/chat-completions/generate', (route) => {
            const event = { choices: [{ index: 0, delta: { content: REPLY } }] };
            return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
        });
    }
    await bootApp(page, { writes: 'stubbed', backend: 'openai' });
    const name = `QA Typed ${Date.now()}`;
    characterName = name;
    await page.evaluate(async ({ name, user, url }) => {
        const [script, { oai_settings }] = await Promise.all([import('/script.js'), import('/scripts/openai.js')]);
        script.changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_url: url, custom_model: 'stub-model', stream_openai: true });
        script.setOnlineStatus('Valid');
        script.setUserName(user, { toastPersonaNameChange: false });

        const form = new FormData();
        form.append('ch_name', name);
        form.append('first_mes', 'S0');
        const created = await fetch('/api/characters/create', { method: 'POST', headers: script.getRequestHeaders({ omitContentType: true }), body: form });
        if (!created.ok) throw new Error(`The character was not created (${created.status}).`);
        const avatar = (await created.text()).trim();
        await script.getCharacters();
        await script.selectCharacterById(script.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        for (const [index, mes] of ['U1', 'S2', 'U3', 'S4'].entries()) {
            const isUser = index % 2 === 0;
            script.chat.push({ name: isUser ? user : name, is_user: isUser, is_system: false, send_date: new Date().toISOString(), mes, extra: {} });
        }
        await script.saveChatConditional();
        await script.reloadCurrentChat();
    }, { name, user: USER, url: model?.url ?? '' });
    await expect.poll(() => readChat(page)).toEqual(everywhere([[name, 'S0'], [USER, 'U1'], [name, 'S2'], [USER, 'U3'], [name, 'S4']]));
    return name;
}

/** Sends the text with Enter, and returns when a command in it has ended. */
async function type(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
    await expect(page.locator('#send_textarea')).toHaveValue('');
    await expect(page.locator('#form_sheld')).not.toHaveClass(/isExecutingCommandsFromChatInput/);
}

/** Reads the chat from the screen, the memory of the page and the file on the server, with the message numbers on the screen. */
function readChat(page) {
    return page.evaluate(async () => {
        const { characters, chat, getRequestHeaders, this_chid } = await import('/script.js');
        const { avatar, chat: file_name, name: ch_name } = characters[this_chid];
        const response = await fetch('/api/chats/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, ch_name, file_name }) });
        const [, ...saved] = await response.json();
        const shown = [...document.querySelectorAll('#chat .mes')];
        const read = ({ name, mes }) => [name, mes.trim()];
        return {
            screen: shown.map(message => ['.name_text', '.mes_text'].map(part => message.querySelector(part).textContent.trim())),
            numbers: shown.map(message => Number(message.getAttribute('mesid'))),
            memory: chat.map(read),
            file: saved.map(read),
        };
    });
}

/**
 * What `readChat()` gives when the screen, the memory and the file hold the same messages.
 * @param {string[][]} messages The name and the text of each message
 */
function everywhere(messages) {
    return { screen: messages, numbers: messages.map((_, index) => index), memory: messages, file: messages };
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
