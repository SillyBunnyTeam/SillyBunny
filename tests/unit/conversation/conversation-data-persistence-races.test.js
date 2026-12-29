/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const { pub, makeConversation, makeChatRecords, flushMicrotasks, bind } = createConversationHarness();
const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const seedData = bind(createConversationData, state);

describe('conversation-data persistence races', () => {
    test('commitChat rolls back partial mutations and skips markDirty when edit throws', async () => {
        const saves = [];
        const { data } = await seedData([makeConversation()], async (path, body) => {
            if (path === '/chat/save') {
                saves.push(body);
                return { status: 200, json: { integrity: 'slug-2' } };
            }
            return undefined;
        });

        const address = { conversationId: 'conv_direct_alice', chatId: 'main' };
        const loaded = await data.loadChat(address);

        expect(() => data.commitChat(address, (draft) => {
            draft.messages.push({ id: 'corrupt', role: 'user', mes: 'half written' });
            draft.header.chat_metadata.corrupted = true;
            throw new Error('edit failed');
        })).toThrow('edit failed');

        await flushMicrotasks();
        expect(loaded.messages.map(m => m.id)).toEqual(['m1', 'm2']);
        expect(loaded.header.chat_metadata.corrupted).toBeUndefined();
        expect(data.hasPendingWrites()).toBe(false);
        expect(saves).toHaveLength(0);

        data.commitChat(address, (draft) => {
            draft.messages.push({ id: 'm3', role: 'user', mes: 'clean write' });
        });
        await data.flush();
        expect(saves).toHaveLength(1);
        expect(saves[0].chat.slice(1).map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
        expect(saves[0].chat[0].chat_metadata.corrupted).toBeUndefined();
    });

    test('discardLocalChat checks session state after await and never evicts a replacement session on catch', async () => {
        let getCalls = 0;
        let rejectDiscardGet;
        const { data } = await seedData([makeConversation()], async (path) => {
            if (path === '/chat/get') {
                getCalls += 1;
                if (getCalls === 1) return { status: 200, json: { chat: makeChatRecords() } };
                if (getCalls === 2) {
                    return await new Promise((_resolve, reject) => {
                        rejectDiscardGet = reject;
                    });
                }
                return { status: 200, json: { chat: makeChatRecords([{ id: 'fresh', role: 'user', mes: 'fresh' }]) } };
            }
            if (path === '/chat/save') {
                return { status: 409, json: { error: 'destructive' } };
            }
            return undefined;
        });

        const address = { conversationId: 'conv_direct_alice', chatId: 'main' };
        await data.loadChat(address);

        data.commitChat(address, (draft) => {
            draft.messages.splice(0, 1);
        });
        await flushMicrotasks();
        expect(typeof rejectDiscardGet).toBe('function');

        await data.deleteConversation('conv_direct_alice');
        await data.refresh();
        const replacement = await data.loadChat(address);
        expect(replacement.messages.map(m => m.id)).toEqual(['fresh']);

        rejectDiscardGet(new Error('network down'));
        await flushMicrotasks();
        expect(data.chat(address)).toBe(replacement);

        let resolveLateDiscard;
        const chatReads = [];
        const { data: data2 } = await seedData([makeConversation()], async (path) => {
            if (path === '/chat/get') {
                if (!resolveLateDiscard) {
                    resolveLateDiscard = 'loaded';
                    return { status: 200, json: { chat: makeChatRecords() } };
                }
                return await new Promise((resolve) => {
                    resolveLateDiscard = resolve;
                });
            }
            if (path === '/chat/save') {
                return { status: 409, json: { error: 'destructive' } };
            }
            return undefined;
        });
        await data2.loadChat(address);
        data2.onChatRead(addr => chatReads.push(addr));
        data2.commitChat(address, (draft) => {
            draft.messages.splice(0, 1);
        });
        await flushMicrotasks();
        expect(typeof resolveLateDiscard).toBe('function');

        await data2.deleteConversation('conv_direct_alice');
        resolveLateDiscard({ status: 200, json: { chat: makeChatRecords() } });
        await flushMicrotasks();
        expect(chatReads).toEqual([]);
    });

    test('deleteConversation restores pendingPatches and re-arms dirty session saves when /delete fails', async () => {
        const updates = [];
        const saves = [];
        let failFirstSave = true;
        const { data, clock } = await seedData([makeConversation()], async (path, body) => {
            if (path === '/chat/save') {
                if (failFirstSave) {
                    failFirstSave = false;
                    return { status: 503, json: { error: 'busy' } };
                }
                saves.push(body);
                return { status: 200, json: { integrity: 'slug-2' } };
            }
            if (path === '/update') {
                updates.push(body);
                return { status: 200, json: { conversation: makeConversation() } };
            }
            if (path === '/delete') {
                return { status: 500, json: { error: 'boom' } };
            }
            return undefined;
        });

        const address = { conversationId: 'conv_direct_alice', chatId: 'main' };
        await data.loadChat(address);
        data.patchConversation('conv_direct_alice', { chats: { main: { readThrough: 'm2' } } });
        data.commitChat(address, (draft) => {
            draft.messages.push({ id: 'm3', role: 'user', mes: 'keep me' });
        });
        await flushMicrotasks();

        await expect(data.deleteConversation('conv_direct_alice')).rejects.toMatchObject({ status: 500 });
        expect(data.hasPendingWrites()).toBe(true);

        await clock.advance(5000);
        expect(updates).toHaveLength(1);
        expect(updates[0].patch).toEqual({ chats: { main: { readThrough: 'm2' } } });
        expect(saves).toHaveLength(1);
        expect(saves[0].chat.slice(1).map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
    });

    test('deleteChat preserves reminders and re-arms dirty session saves when /chat/delete fails', async () => {
        const saves = [];
        let failFirstSave = true;
        const { data, clock } = await seedData([makeConversation()], async (path, body) => {
            if (path === '/chat/save') {
                if (failFirstSave) {
                    failFirstSave = false;
                    return { status: 503, json: { error: 'busy' } };
                }
                saves.push(body);
                return { status: 200, json: { integrity: 'slug-2' } };
            }
            if (path === '/chat/delete') {
                return { status: 500, json: { error: 'boom' } };
            }
            return undefined;
        });

        const address = { conversationId: 'conv_direct_alice', chatId: 'main' };
        await data.loadChat(address);
        data.commitChat(address, (draft) => {
            draft.messages.push({ id: 'm3', role: 'user', mes: 'keep me too' });
        });
        await flushMicrotasks();

        await expect(data.deleteChat(address)).rejects.toMatchObject({ status: 500 });
        expect(data.get('conv_direct_alice').reminders.map(r => r.id)).toEqual(['rem_1']);

        await clock.advance(5000);
        expect(saves).toHaveLength(1);
        expect(saves[0].chat.slice(1).map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
    });
});
