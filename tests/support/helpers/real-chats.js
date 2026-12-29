import { randomUUID } from 'node:crypto';
import { fetchBodyOrSkip } from './route-fetch.js';
import { showToasts } from './maintainer-server.js';
import { bootApp } from '../app/boot.js';

/*
 * Roleplay chats whose files the server really writes, and a model of the test that really answers, for a spec about what a
 * generation leaves in a chat.
 */

/** A message of the user, and a reply, as a chat file holds them. */
export const user = mes => ({ name: 'Test User', is_user: true, mes, send_date: `sent ${mes}`, extra: {} });
export const reply = (mes, { name = 'Seraphina', ...extra } = {}) => ({ name, is_user: false, mes, send_date: `sent ${mes}`, extra, swipes: [mes], swipe_id: 0, swipe_info: [{ extra: {} }] });

/**
 * Boots the app with chat files that are really written and with a model that answers.
 * @param {import('@playwright/test').Page} page
 * @param {import('./gated-model.js').GatedModel} model
 * @returns {Promise<{ avatar: string, name: string }[]>} Three characters of the library, Seraphina first.
 */
export async function startWithRealChats(page, model) {
    await bootApp(page, { writes: 'stubbed' });
    await page.route(/\/api\/chats\/(?:group\/)?(?:get|save|delete)$/, async (route) => {
        const answered = await fetchBodyOrSkip(route, response => response.body());
        if (answered) await route.fulfill({ response: answered.response, body: answered.body });
    });
    await showToasts(page);
    return page.evaluate(async (base) => {
        const script = await import('/script.js');
        const { oai_settings } = await import('/scripts/openai.js');
        $('#main_api').val('openai').trigger('change');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_url: `${base}/v1`, custom_model: 'fake-model', stream_openai: false });
        script.setOnlineStatus('Valid');
        const { characters, getCharacters } = window.SillyTavern.getContext();
        if (!characters.length) await getCharacters();
        const all = window.SillyTavern.getContext().characters.map(({ avatar, name }) => ({ avatar, name }));
        return [...all.filter(({ name }) => name === 'Seraphina'), ...all.filter(({ name }) => name !== 'Seraphina')].slice(0, 3);
    }, `http://127.0.0.1:${model.port}`);
}

/** The chat files that a test has written. @type {WeakMap<import('@playwright/test').Page, { avatar?: string, group?: string, file: string }[]>} */
const written = new WeakMap();

/** Deletes the chats of a test. The next test of the worker has the same account, and opens the newest chat of a character. */
export async function removeChats(page) {
    // A save that is still on its way would write the file again.
    await page.route(/\/api\/chats\/(?:group\/)?save$/, route => route.abort());
    await page.evaluate(async (chats) => {
        const { getRequestHeaders } = await import('/script.js');
        for (const { avatar, group, file } of chats) {
            await fetch(group ? '/api/chats/group/delete' : '/api/chats/delete', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify(group ? { id: file } : { chatfile: `${file}.jsonl`, avatar_url: avatar }),
            });
        }
    }, written.get(page) ?? []);
}

/**
 * Writes a new chat file.
 * @param {import('@playwright/test').Page} page
 * @param {{ avatar?: string, group?: string }} owner
 * @param {object[]} messages
 * @returns {Promise<{ file: string, identities: string[] }>} `identities` names each message, as a commit plan does.
 */
export async function writeChat(page, { avatar, group }, messages) {
    const file = `qa-chat-${randomUUID().slice(0, 8)}`;
    const identities = await page.evaluate(async ({ avatar, group, file, messages }) => {
        const { getRequestHeaders } = await import('/script.js');
        const { getMessageIdentity } = await import('/scripts/generation-commit-plan.js');
        const chat = [{ chat_metadata: {}, user_name: 'unused', character_name: 'unused' }, ...messages];
        const response = await fetch(group ? '/api/chats/group/save' : '/api/chats/save', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(group ? { id: file, chat, new_chat: true } : { ch_name: 'Seraphina', file_name: file, avatar_url: avatar, chat, new_chat: true }),
        });
        if (!response.ok) throw new Error(`The chat was not written: ${response.status}`);
        return messages.map(getMessageIdentity);
    }, { avatar, group, file, messages });
    written.set(page, [...written.get(page) ?? [], { avatar, group, file }]);
    return { file, identities };
}

/** Opens a chat of a character the way a notification does. */
export const openChat = (page, { avatar }, file) => page.evaluate(async ({ avatar, file }) => {
    const { openRoleplayChat } = await import('/scripts/server-generations.js');
    if (!await openRoleplayChat({ chat: { avatar }, file })) throw new Error('The chat did not open');
}, { avatar, file });

/** The messages of a chat file on the server. */
export const readChat = (page, { avatar, group }, file) => page.evaluate(async ({ avatar, group, file }) => {
    const { getRequestHeaders } = await import('/script.js');
    const response = await fetch(group ? '/api/chats/group/get' : '/api/chats/get', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(group ? { id: file } : { ch_name: 'Seraphina', file_name: file, avatar_url: avatar }),
    });
    return (await response.json()).filter(entry => !entry.chat_metadata).map(({ name, mes, swipes }) => ({ name, mes, swipes }));
}, { avatar, group, file });
export const readTexts = async (page, owner, file) => (await readChat(page, owner, file)).map(({ mes }) => mes);
