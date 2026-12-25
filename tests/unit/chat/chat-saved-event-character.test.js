/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

let loaded = null;
const chatSaved = jest.fn();

window.addEventListener('sb:chat-saved', chatSaved);

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    chatSaved.mockClear();
    jest.restoreAllMocks();
});

function answer(ok, body = {}) {
    return { ok, status: ok ? 200 : 500, statusText: 'failure', json: async () => body };
}

async function loadCharacterChat(response) {
    const fetchMock = jest.fn(async () => response);
    loaded = await importScriptModule({ fetch: fetchMock });
    loaded.script.characters.push({ name: 'Story', avatar: 'story.png', chat: 'story', data: { extensions: {} } });
    loaded.script.setCharacterId(0);
    loaded.script.setCharacterName('Story');
    loaded.script.chat.push({ name: 'Story', mes: 'original', extra: {}, is_user: false });
    return loaded.script;
}

describe('a character chat save tells Recent Chats once the file is on disk', () => {
    test('dispatches sb:chat-saved after a successful save of the active chat', async () => {
        const script = await loadCharacterChat(answer(true, { integrity: 'saved' }));

        await expect(script.saveChat({ throwOnError: true })).resolves.toBe(true);

        expect(chatSaved).toHaveBeenCalledTimes(1);
    });

    test('dispatches nothing when the server refuses the save', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const script = await loadCharacterChat(answer(false, { error: 'http' }));

        await expect(script.saveChat()).resolves.toBe(false);

        expect(chatSaved).not.toHaveBeenCalled();
    });

    test('dispatches nothing after a successful save of a chat that is not the active one', async () => {
        const script = await loadCharacterChat(answer(true, { integrity: 'saved' }));

        await expect(script.saveChat({ chatName: 'another chat', throwOnError: true })).resolves.toBe(true);

        expect(chatSaved).not.toHaveBeenCalled();
    });
});
