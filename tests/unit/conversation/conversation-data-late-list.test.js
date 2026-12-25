import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createConversationData } from '../../../public/scripts/sillybunny-conversation/conversation-data.js';
import { line, PERSONA, recordCalls, seedConversations, settle, startConversationServer } from '../../support/util/conversation-data-fixture.js';
import { addCharacters } from '../../support/util/conversation-store-sandbox.js';

const {
    deleteChat: deleteStoredChat,
    deleteConversation: deleteStoredConversation,
    loadChat: loadStoredChat,
} = await import('../../../src/conversation-store.js');

let server;
let data;
let removals;

beforeEach(async () => {
    server = await startConversationServer();
    addCharacters(server.user, ['Nova.png', 'Orion.png']);
    removals = [];
});

afterEach(async () => {
    data?.destroy();
    await server.stop();
    jest.restoreAllMocks();
});

const DIRECT = { id: 'conv_1_direct01', characters: ['Nova.png'], chats: [{ id: 'main', name: 'Main', messages: ['hello', 'hi there'], readThrough: 'main-1' }] };

/**
 * Starts the module over the real routes. `holdNextList()` makes the next read of the list answer late: the server
 * answers at once, and the module gets the answer when `release()` is called, as a slow network would deliver it.
 * `holdNextUpdate()` does the same with the answer to the next patch, until `releaseUpdate()`. `holdNextChatCreate()`
 * holds the next chat create before the server sees it, until `releaseChatCreate()`.
 * @param {object[]} descriptors Conversations to seed
 * @param {object} [adapterOverrides] Members that replace those of the route adapter
 */
async function started(descriptors, adapterOverrides = {}) {
    seedConversations(server, descriptors);
    const base = recordCalls(server.adapter(adapterOverrides));
    let release = null;
    let arrived = null;
    let releaseUpdate = null;
    let updateArrived = null;
    let releaseChatCreate = null;
    let chatCreateArrived = null;
    const adapter = {
        ...base,
        async fetchJson(path, body, options) {
            if (path === '/chat/create' && releaseChatCreate === false) {
                await new Promise((resolve) => {
                    releaseChatCreate = resolve;
                    chatCreateArrived();
                });
            }
            const answer = await base.fetchJson(path, body, options);
            if (path === '/list' && release === false) {
                await new Promise((resolve) => {
                    release = resolve;
                    arrived();
                });
            }
            if (path === '/update' && releaseUpdate === false) {
                await new Promise((resolve) => {
                    releaseUpdate = resolve;
                    updateArrived();
                });
            }
            return answer;
        },
    };
    data = createConversationData(adapter);
    data.onRemoval(target => removals.push(target));
    await data.start();
    await data.whenReady();
    return {
        /** @returns {Promise<void>} Resolves when the server has answered the list that is held. */
        holdNextList() {
            release = false;
            return new Promise((resolve) => {
                arrived = resolve;
            });
        },
        /** @returns {Promise<void>} Resolves when the server has answered the patch that is held. */
        holdNextUpdate() {
            releaseUpdate = false;
            return new Promise((resolve) => {
                updateArrived = resolve;
            });
        },
        holdNextChatCreate() {
            releaseChatCreate = false;
            return new Promise((resolve) => {
                chatCreateArrived = resolve;
            });
        },
        releaseChatCreate: () => typeof releaseChatCreate === 'function' ? releaseChatCreate() : undefined,
        releaseUpdate: () => releaseUpdate(),
        release: () => release(),
    };
}

describe('the answer of a list that was asked for before the page learned of a conversation', () => {
    test('does not remove a conversation that the page made while the list was out, nor the message that it holds', async () => {
        const list = await started([DIRECT]);
        const held = list.holdNextList();
        const lateRefresh = data.refresh();
        await held;

        const { conversation } = await data.createConversation({ kind: 'direct', personaId: PERSONA, characters: ['Orion.png'] });
        const address = { conversationId: conversation.id, chatId: conversation.activeChatId };
        await data.loadChat(address);
        data.commitChat(address, (draft) => {
            draft.messages.push(line('sent-1', 'a message that is sent while the list is out', { minute: 10, user: true }));
        });
        list.release();
        await lateRefresh;
        await data.flush();
        await settle();

        expect(data.get(conversation.id)).not.toBeNull();
        expect(data.chat(address)?.messages.map(message => message.id)).toEqual(['sent-1']);
        expect(removals).not.toContainEqual({ conversationId: conversation.id });
        expect(loadStoredChat(server.user, conversation.id, conversation.activeChatId).slice(1).map(message => message.id)).toEqual(['sent-1']);
    });

    test('neither removes the conversation that replaced another one on the server, nor brings the replaced one back', async () => {
        const list = await started([DIRECT]);
        const held = list.holdNextList();
        const lateRefresh = data.refresh();
        await held;

        deleteStoredConversation(server.user, DIRECT.id);
        const [replacement] = seedConversations(server, [{ ...DIRECT, id: 'conv_2_direct02', chats: [{ id: 'main', name: 'Main', messages: ['hello again'], readThrough: 'main-0' }] }]);
        await data.refresh();
        const address = { conversationId: replacement.id, chatId: 'main' };
        await data.loadChat(address);
        data.commitChat(address, (draft) => {
            draft.messages.push(line('sent-2', 'a message to the replacement', { minute: 10, user: true }));
        });
        removals.length = 0;
        list.release();
        await lateRefresh;
        await data.flush();
        await settle();

        expect(data.list().map(view => view.id)).toEqual([replacement.id]);
        expect(removals).toEqual([]);
        expect(data.chat(address)?.messages.map(message => message.id)).toEqual(['main-0', 'sent-2']);
        expect(loadStoredChat(server.user, replacement.id, 'main').slice(1).map(message => message.id)).toEqual(['main-0', 'sent-2']);
    });
});

describe('the answer of a list that was asked for before the page made or deleted a chat in a conversation that it knew', () => {
    test('keeps a locally created chat while its create request has not reached the server', async () => {
        const list = await started([DIRECT]);
        const createStarted = list.holdNextChatCreate();

        try {
            const { address } = data.createChat(DIRECT.id, { name: 'New chat', activate: true });
            data.commitChat(address, draft => {
                draft.messages.push(line('sent-4', 'a message to the new chat', { minute: 10, user: true }));
            });
            await createStarted;

            const held = list.holdNextList();
            const lateRefresh = data.refresh();
            await held;
            list.release();
            await lateRefresh;

            expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toContain(address.chatId);
            expect(data.chat(address)?.messages.map(message => message.id)).toEqual(['sent-4']);
            expect(data.get(DIRECT.id).activeChatId).toBe(address.chatId);
            expect(removals).not.toContainEqual(address);

            list.releaseChatCreate();
            await data.flush();
            expect(loadStoredChat(server.user, DIRECT.id, address.chatId).slice(1).map(message => message.id)).toEqual(['sent-4']);
        } finally {
            list.releaseChatCreate();
        }
    });

    test('keeps a locally created chat when its older list answer arrives after the create succeeds', async () => {
        const list = await started([DIRECT]);
        const createStarted = list.holdNextChatCreate();

        try {
            const { address } = data.createChat(DIRECT.id, { name: 'New chat', activate: true });
            data.commitChat(address, draft => {
                draft.messages.push(line('sent-5', 'a message to the new chat', { minute: 10, user: true }));
            });
            await createStarted;

            const held = list.holdNextList();
            const lateRefresh = data.refresh();
            await held;
            list.releaseChatCreate();
            await data.flush();
            list.release();
            await lateRefresh;

            expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toContain(address.chatId);
            expect(data.chat(address)?.messages.map(message => message.id)).toEqual(['sent-5']);
            expect(loadStoredChat(server.user, DIRECT.id, address.chatId).slice(1).map(message => message.id)).toEqual(['sent-5']);
        } finally {
            list.releaseChatCreate();
        }
    });

    test('keeps the chat, its place as the active chat and its message, and announces no removal of it', async () => {
        const list = await started([DIRECT]);
        const held = list.holdNextList();
        const lateRefresh = data.refresh();
        await held;

        const { address } = data.createChat(DIRECT.id, { name: 'New chat', activate: true });
        data.commitChat(address, (draft) => {
            draft.messages.push(line('sent-3', 'a message to the new chat', { minute: 10, user: true }));
        });
        await data.flush();
        list.release();
        await lateRefresh;
        await data.flush();
        await settle();

        expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toEqual(['main', address.chatId]);
        expect(data.get(DIRECT.id).activeChatId).toBe(address.chatId);
        expect(removals).not.toContainEqual(address);
        expect(loadStoredChat(server.user, DIRECT.id, address.chatId).slice(1).map(message => message.id)).toEqual(['sent-3']);
    });

    test('does not bring back a chat that the page deleted while the list was out, nor make it the active chat again', async () => {
        const list = await started([{ ...DIRECT, chats: [...DIRECT.chats, { id: 'trip', name: 'Trip', messages: ['to the sea'] }], activeChatId: 'trip' }]);
        const held = list.holdNextList();
        const lateRefresh = data.refresh();
        await held;

        await data.deleteChat({ conversationId: DIRECT.id, chatId: 'trip' });
        list.release();
        await lateRefresh;
        await data.flush();
        await settle();

        expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toEqual(['main']);
        expect(data.get(DIRECT.id).activeChatId).toBe('main');
    });

    test('still takes out a chat that the page made when a list that was asked for after that no longer has it', async () => {
        await started([DIRECT]);
        const { address } = data.createChat(DIRECT.id, { name: 'New chat', activate: true });
        await data.flush();
        await deleteStoredChat(server.user, DIRECT.id, address.chatId);

        await data.refresh();

        expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toEqual(['main']);
        expect(data.get(DIRECT.id).activeChatId).toBe('main');
        expect(removals).toContainEqual(address);
    });
});

describe('an answer that the server gave before it had a chat that the page created', () => {
    test('of a patch keeps the chat and its place as the active chat, and announces no removal of it', async () => {
        const list = await started([DIRECT]);
        const answered = list.holdNextUpdate();
        data.patchConversation(DIRECT.id, { name: 'Renamed' });
        const flushing = data.flush();
        await answered;

        const { address } = data.createChat(DIRECT.id, { name: 'New chat', activate: true });
        list.releaseUpdate();
        await flushing;
        await data.flush();
        await settle();

        expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toEqual(['main', address.chatId]);
        expect(data.get(DIRECT.id).activeChatId).toBe(address.chatId);
        expect(removals).not.toContainEqual(address);
    });

    test('of the first of two chat creates keeps the second chat, and announces no removal of it', async () => {
        let created = 0;
        await started([DIRECT], { random: () => `n${++created}` });

        const first = data.createChat(DIRECT.id, { name: 'First' });
        const second = data.createChat(DIRECT.id, { name: 'Second', activate: true });
        await data.flush();
        await settle();

        expect(data.get(DIRECT.id).chats.map(entry => entry.id)).toEqual(['main', first.address.chatId, second.address.chatId]);
        expect(data.get(DIRECT.id).activeChatId).toBe(second.address.chatId);
        expect(removals).not.toContainEqual(second.address);
    });
});
