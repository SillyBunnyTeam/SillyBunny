import { gunzipSync } from 'node:zlib';
import { expect } from '@playwright/test';
import { bootApp } from '../app/boot.js';
import { makeCharacterCard } from './assistant-library.js';
import { fetchJsonOrSkip } from './route-fetch.js';

/*
 * Two characters that each have a chat file, for a spec in which work starts in the chat of one and ends when the chat of
 * the other is open. The cards and the chats exist only in the answers of the page.
 */

export const FIRST = Object.freeze({ avatar: 'qa-first-chat.png', name: 'QA First' });
export const SECOND = Object.freeze({ avatar: 'qa-second-chat.png', name: 'QA Second' });

const chatFileOf = ({ avatar }) => `qa-chat-of-${avatar}`;

/** @param {import('@playwright/test').Request} request */
function readBody(request) {
    const body = request.postDataBuffer();
    return JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
}

/**
 * Starts the app in the chat of FIRST. A chat that the page saves is what the page reads when it opens that chat again.
 * @param {import('@playwright/test').Page} page
 * @param {{ first: object[], second: object[], settings?: (settings: Record<string, any>) => unknown, backend?: string }} options
 *   The messages of the two chats. A message needs only `mes`.
 * @returns {Promise<{ saves: { avatar: string, messages: object[] }[], savedChatOf: (character: { avatar: string }) => object[] }>}
 */
export async function bootTwoChats(page, { first, second, settings, backend = 'openai' }) {
    const fill = (messages, { name }) => messages.map(message => ({ name: message.is_user ? 'User' : name, is_user: false, is_system: false, send_date: '2026-01-01T00:00:00.000Z', extra: {}, ...message }));
    const files = new Map([[FIRST.avatar, fill(first, FIRST)], [SECOND.avatar, fill(second, SECOND)]]);
    const saves = [];

    await page.route('**/api/characters/all', async (route) => {
        const cards = await fetchJsonOrSkip(route);
        if (!cards) return;
        await route.fulfill({ json: [...cards, ...[FIRST, SECOND].map(character => ({ ...makeCharacterCard(character.avatar, character.name), chat: chatFileOf(character) }))] });
    });
    await page.route('**/api/characters/chats', (route) => {
        const character = [FIRST, SECOND].find(({ avatar }) => avatar === readBody(route.request()).avatar_url);
        return character ? route.fulfill({ json: [{ file_name: `${chatFileOf(character)}.jsonl`, last_mes: Date.UTC(2026, 0, 1) }] }) : route.fallback();
    });
    await page.route('**/api/chats/get', (route) => {
        const messages = files.get(readBody(route.request()).avatar_url);
        return messages ? route.fulfill({ json: [{ chat_metadata: {} }, ...messages] }) : route.fallback();
    });
    await page.route('**/api/chats/save', (route) => {
        const { avatar_url: avatar, chat } = readBody(route.request());
        const messages = chat.filter(entry => 'send_date' in entry && 'is_user' in entry);
        saves.push({ avatar, messages });
        if (files.has(avatar)) files.set(avatar, messages);
        return route.fallback();
    });

    await bootApp(page, { writes: 'stubbed', backend, settings });
    await openChatOf(page, FIRST);
    return { saves, savedChatOf: ({ avatar }) => files.get(avatar) };
}

/**
 * Opens the chat of a character and returns when its messages are on screen.
 * @param {import('@playwright/test').Page} page
 * @param {{ avatar: string, name: string }} character
 */
export async function openChatOf(page, character) {
    await page.evaluate(async (avatar) => {
        const { characters, selectCharacterById } = SillyTavern.getContext();
        await selectCharacterById(characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, character.avatar);
    await expect(page.locator('#chat .mes').first()).toHaveAttribute('ch_name', character.name);
}

/**
 * A promise that a spec ends, for an answer that it holds back.
 * @returns {{ wait: Promise<void>, open: () => void }}
 */
export function createGate() {
    let open = () => {};
    const wait = new Promise(resolve => { open = () => resolve(); });
    return { wait, open };
}
