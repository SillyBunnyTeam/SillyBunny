/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

let activeRuntime = null;

afterEach(() => {
    activeRuntime?.cleanup();
    activeRuntime = null;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

const answer = body => ({ ok: true, status: 200, json: async () => body, text: async () => '' });

/**
 * Starts script.js with two characters. The chat load of a file that `isSlow` names waits until `release()`.
 * @param {object} options
 * @param {(fileName: string) => boolean} options.isSlow
 * @param {(fileName: string) => boolean} [options.fails] The load of these files answers 500 once released.
 */
async function createRuntime({ isSlow, fails = () => false }) {
    let release = () => {};
    const gate = new Promise(resolve => { release = resolve; });
    let markSlowLoad = () => {};
    const slowLoadStarted = new Promise(resolve => { markSlowLoad = resolve; });
    const saves = [];
    const fetchMock = jest.fn(async (url, init) => {
        const target = String(url);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (target === '/api/characters/chats') {
            const prefix = body.avatar_url === 'fox.png' ? 'fox' : 'chat';
            return answer([`${prefix}-O`, `${prefix}-A`, `${prefix}-B`].map((name, index) => ({ file_name: `${name}.jsonl`, last_mes: index })));
        }
        if (target === '/api/chats/get') {
            const fileName = String(body.file_name);
            if (isSlow(fileName)) {
                markSlowLoad();
                await gate;
            }
            if (fails(fileName)) {
                return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
            }
            return answer([{ chat_metadata: { integrity: `slug-${fileName}` } }, { name: 'Bunny', is_user: false, is_system: false, mes: `first of ${fileName}`, extra: {} }]);
        }
        if (target === '/api/chats/save') {
            saves.push(body);
            return answer({ integrity: 'next' });
        }
        return answer({});
    });
    const runtime = await importScriptModule({
        fetch: fetchMock,
        keepReal: ['scripts/chat-save-guard.js', 'scripts/chat-backup-sequence.js', 'scripts/character-chat-resolver.js'],
    });
    activeRuntime = runtime;
    // Start-up runs before the characters exist, so that it opens no chat of its own.
    await runtime.runReady();
    runtime.$('#main_api').val('openai').trigger('change');
    runtime.script.characters.push(
        { name: 'Bunny', avatar: 'bunny.png', chat: 'chat-O', first_mes: 'Hello', data: { extensions: {} } },
        { name: 'Fox', avatar: 'fox.png', chat: 'fox-O', first_mes: 'Hi', data: { extensions: {} } },
    );
    runtime.script.setCharacterId(0);
    runtime.script.setCharacterName('Bunny');
    runtime.script.setOnlineStatus('connected');
    return { ...runtime, release, slowLoadStarted, saves };
}

describe('a chat open that a newer open overtakes', () => {
    test('leaves the chat name of the newer open of the same character, so its saves go to its own file', async () => {
        const runtime = await createRuntime({ isSlow: fileName => fileName === 'chat-A' });
        const { script } = runtime;

        const olderOpen = script.openCharacterChat('chat-A');
        await runtime.slowLoadStarted;
        await script.openCharacterChat('chat-B');
        runtime.release();
        await olderOpen;

        expect(script.chat.map(message => message.mes)).toEqual(['first of chat-B']);
        expect(script.getCurrentChatId()).toBe('chat-B');
        await script.saveChat();
        expect(runtime.saves.map(save => save.file_name)).toEqual(['chat-B']);
    });

    test('a new chat that a character switch overtakes leaves the chat name of the other character alone', async () => {
        const runtime = await createRuntime({ isSlow: fileName => fileName.startsWith('Bunny - ') });
        const { script } = runtime;

        const newChat = script.doNewChat();
        await runtime.slowLoadStarted;
        await expect(script.selectCharacterById(1, { switchMenu: false })).resolves.toBe(true);
        runtime.release();
        await newChat;

        expect(script.characters[1].chat).toBe('fox-O');
        expect(script.getCurrentChatId()).toBe('fox-O');
        expect(script.characters[0].chat).toBe('chat-O');
        await script.saveChat();
        expect(runtime.saves.map(save => [save.avatar_url, save.file_name])).toEqual([['fox.png', 'fox-O']]);
    });

    test('a chat that fails to open still gives the character its earlier chat name back', async () => {
        const runtime = await createRuntime({ isSlow: () => false, fails: fileName => fileName === 'chat-A' });
        const { script } = runtime;

        await script.openCharacterChat('chat-A');

        expect(script.this_chid).toBeUndefined();
        expect(script.characters[0].chat).toBe('chat-O');
    });
});
