import { expect } from '@playwright/test';
import { bootApp } from '../app/boot.js';
import { fetchBodyOrSkip } from './route-fetch.js';

// A chat has three copies: the screen, the memory of the page and the file on the server. A chat reload brings them together, so
// these helpers open a chat with a real file and compare the three. Every other write of the page stays stubbed.

const REAL_WRITES = /\/api\/(?:chats\/(?:group\/)?save|characters\/(?:create|rename|delete)|groups\/(?:create|edit|delete))$/;

/**
 * Starts the app with a Chat Completion API that answers each request with the same reply.
 * @param {import('@playwright/test').Page} page
 * @param {{ user: string, reply?: string, streaming?: boolean, model?: { url: string } }} options `user` names the persona. `model` is an
 *   API that the server asks for real, in place of `reply`.
 */
export async function bootWithChatFiles(page, { user, reply, streaming = true, model }) {
    // fetch() sends the request to the server on purpose, where fallback() would hand it to the stub of bootApp().
    await page.route(REAL_WRITES, async (route) => {
        const answer = await fetchBodyOrSkip(route, response => response.body());
        if (answer) await route.fulfill(answer);
    });
    if (!model) {
        await page.route('**/api/backends/chat-completions/generate', (route) => {
            if (!streaming) return route.fulfill({ json: { choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] } });
            const event = { choices: [{ index: 0, delta: { content: reply } }] };
            return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
        });
    }
    await bootApp(page, { writes: 'stubbed', backend: 'openai' });
    await page.evaluate(async ({ user, streaming, url }) => {
        const [script, { oai_settings }] = await Promise.all([import('/script.js'), import('/scripts/openai.js')]);
        script.changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_url: url, custom_model: 'stub-model', stream_openai: streaming });
        script.setOnlineStatus('Valid');
        script.setUserName(user, { toastPersonaNameChange: false });
    }, { user, streaming, url: model?.url ?? '' });
}

/**
 * Makes a character on the server.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} Its avatar
 */
export function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        const script = await import('/script.js');
        const form = new FormData();
        form.append('ch_name', name);
        const created = await fetch('/api/characters/create', { method: 'POST', headers: script.getRequestHeaders({ omitContentType: true }), body: form });
        if (!created.ok) throw new Error(`The character was not created (${created.status}).`);
        await script.getCharacters();
        return (await created.text()).trim();
    }, name);
}

/** Opens a character that `createCharacter()` made. */
export function openCharacter(page, avatar) {
    return page.evaluate(async (avatar) => {
        const script = await import('/script.js');
        await script.selectCharacterById(script.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
}

/** Makes a group of these characters, and opens it. */
export function openNewGroup(page, name, members) {
    return page.evaluate(async ({ name, members }) => {
        const [script, groups] = await Promise.all([import('/script.js'), import('/scripts/group-chats.js')]);
        const id = String(Date.now());
        const created = await fetch('/api/groups/create', { method: 'POST', headers: script.getRequestHeaders(), body: JSON.stringify({ name, members, chat_id: id, chats: [id], activation_strategy: 1, generation_mode: 0, allow_self_responses: false, disabled_members: [] }) });
        if (!created.ok) throw new Error(`The group was not created (${created.status}).`);
        await script.getCharacters();
        await groups.openGroupById((await created.json()).id, { switchMenu: false });
    }, { name, members });
}

/**
 * Deletes the characters and groups whose name starts with a text. A renamed character keeps its name as the start of the new one.
 * @param {import('@playwright/test').Page} page
 * @param {string} prefix
 */
export function deleteNamed(page, prefix) {
    return page.evaluate(async (prefix) => {
        const [{ characters, getRequestHeaders }, { groups }] = await Promise.all([import('/script.js'), import('/scripts/group-chats.js')]);
        const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        for (const { id } of groups.filter(group => group.name.startsWith(prefix))) await post('/api/groups/delete', { id });
        for (const { avatar } of characters.filter(character => character.name.startsWith(prefix))) await post('/api/characters/delete', { avatar_url: avatar, delete_chats: true });
    }, prefix);
}

/**
 * Gives the open chat these messages in all three copies.
 * @param {import('@playwright/test').Page} page
 * @param {string[][]} messages The name and the text of each message
 * @param {string} user The name of the persona
 */
export async function setMessages(page, messages, user) {
    await page.evaluate(async ({ messages, user }) => {
        const script = await import('/script.js');
        script.chat.splice(0, script.chat.length, ...messages.map(([name, mes]) => ({ name, is_user: name === user, is_system: false, send_date: new Date().toISOString(), mes, extra: {} })));
        await script.saveChatConditional({ allowShrink: true });
        await script.reloadCurrentChat();
    }, { messages, user });
    await expectChat(page, messages);
}

/** Reads the three copies of the open chat, with the message numbers on the screen and the swipes of the last message. */
function readChat(page) {
    return page.evaluate(async () => {
        const [{ characters, chat, getCurrentChatId, getRequestHeaders, this_chid }, { selected_group }] = await Promise.all([import('/script.js'), import('/scripts/group-chats.js')]);
        const post = async (url, body) => (await fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) })).json();
        const character = characters[this_chid];
        const [, ...saved] = selected_group
            ? await post('/api/chats/group/get', { id: getCurrentChatId() })
            : await post('/api/chats/get', { avatar_url: character.avatar, ch_name: character.name, file_name: character.chat });
        const shown = [...document.querySelectorAll('#chat .mes')];
        const read = ({ name, mes }) => [name, mes.trim()];
        const readSwipes = messages => ({ swipe_id: messages.at(-1)?.swipe_id, swipes: messages.at(-1)?.swipes });
        return {
            copies: {
                screen: shown.map(message => ['.name_text', '.mes_text'].map(part => message.querySelector(part).textContent.trim())),
                numbers: shown.map(message => Number(message.getAttribute('mesid'))),
                memory: chat.map(read),
                file: saved.map(read),
            },
            lastSwipes: { memory: readSwipes(chat), file: readSwipes(saved) },
        };
    });
}

/**
 * Waits until the screen, the memory and the file hold these messages, and the screen has their numbers.
 * @param {import('@playwright/test').Page} page
 * @param {string[][]} messages The name and the text of each message
 */
export async function expectChat(page, messages) {
    await expect.poll(async () => (await readChat(page)).copies, { intervals: [100] })
        .toEqual({ screen: messages, numbers: messages.map((_, index) => index), memory: messages, file: messages });
}

/** Waits until the memory and the file hold these swipes of the last message. */
export async function expectLastSwipes(page, swipe_id, swipes) {
    await expect.poll(async () => (await readChat(page)).lastSwipes, { intervals: [100] }).toEqual({ memory: { swipe_id, swipes }, file: { swipe_id, swipes } });
}

/** Sends the text with Enter, and returns when a command in it has ended. */
export async function sendText(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
    await expect(page.locator('#send_textarea')).toHaveValue('');
    await expect(page.locator('#form_sheld')).not.toHaveClass(/isExecutingCommandsFromChatInput/);
}
