/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const listeners = { data: [], removal: [] };
let chatMessages = [];
const data = {
    name: 'Nova and Orion',
    chat: jest.fn(() => ({ messages: chatMessages })),
    get: jest.fn(() => null),
    onRemoval: listener => listeners.removal.push(listener),
    subscribe: listener => listeners.data.push(listener),
};
const mode = name => `../../../public/scripts/sillybunny-conversation/${name}.js`;

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({ event_types: {}, eventSource: { on: () => {} } }));
await jest.unstable_mockModule('../../../public/scripts/resumable-generation.js', () => ({
    getActiveGenerationIds: () => [],
    onActiveGenerationsChange: () => {},
    onServerOwnedReplyMissing: () => {},
    pageId: 'page',
}));
await jest.unstable_mockModule(mode('send-queue'), () => ({ queueForcedConversationReply: jest.fn() }));
await jest.unstable_mockModule(mode('context'), () => ({ getConversationName: () => data.name }));
await jest.unstable_mockModule(mode('conversation-data-browser'), () => ({ conversationData: data }));
await jest.unstable_mockModule(mode('media'), () => ({ getCharacterForAvatar: () => null }));
await jest.unstable_mockModule(mode('reply-finalizer-browser'), () => ({ acknowledgeGenerations: jest.fn(), finalizePendingReplies: jest.fn(), wasReplyLanded: () => false }));
await jest.unstable_mockModule(mode('settings-store'), () => ({ hasAnyConversationModeUsage: () => false }));

const { installReplyEvents, showFailedReplyNotice, showLostReplyNotice } = await import('../../../public/scripts/sillybunny-conversation/reply-events-browser.js');

installReplyEvents();

describe('the notice of a lost reply', () => {
    const item = { id: 'lost-1', conversation: 'conv_2', chat: 'main', member: 'Nova.png', round: ['Orion.png'] };
    const LOST = 'warning | Reply in “Nova and Orion” was lost | The server restarted before the reply was finished';
    const tellChat = () => listeners.data.forEach(listener => listener({ type: 'chat', address: { conversationId: 'conv_2', chatId: 'main' } }));

    beforeEach(() => {
        globalThis.toastr = createToastrRecorder();
        chatMessages = [{ id: 'u1', role: 'user', extra: {} }];
    });

    test('names the conversation, and has no button when the chat has moved on', () => {
        showLostReplyNotice({ item, regenerate: null });

        expect(globalThis.toastr.lines()).toEqual([LOST]);
        expect(globalThis.toastr.live[0].options.timeOut).toBeUndefined();
        expect(typeof globalThis.toastr.live[0].message).toBe('string');
    });

    test('names the chat too when the conversation has several', () => {
        data.get.mockReturnValueOnce({ chats: [{ id: 'main', name: 'Main' }, { id: 'trip', name: 'Trip' }] });
        showLostReplyNotice({ item: { ...item, chat: 'trip' }, regenerate: null });

        expect(globalThis.toastr.live[0].title).toBe('Reply in “Nova and Orion: Trip” was lost');
    });

    test('offers Regenerate, and one lost reply in each of two chats is one entry for each', () => {
        const regenerate = [jest.fn(), jest.fn()];
        showLostReplyNotice({ item, regenerate: regenerate[0] });
        data.name = 'Orion';
        showLostReplyNotice({ item: { ...item, id: 'lost-2', conversation: 'conv_3' }, regenerate: regenerate[1] });
        data.name = 'Nova and Orion';
        expect(globalThis.toastr.live).toHaveLength(2);

        globalThis.toastr.press(globalThis.toastr.live[0]);
        expect(regenerate[0]).toHaveBeenCalledTimes(1);
        expect(regenerate[1]).not.toHaveBeenCalled();
    });

    test('goes when the chat has a new message, and when the chat is deleted', () => {
        showLostReplyNotice({ item: { ...item, id: 'lost-3' }, regenerate: jest.fn() });
        tellChat();
        expect(globalThis.toastr.live).toHaveLength(1);
        chatMessages = [...chatMessages, { id: 'u2', role: 'user', extra: {} }];
        tellChat();
        expect(globalThis.toastr.live).toEqual([]);

        showLostReplyNotice({ item: { ...item, id: 'lost-4' }, regenerate: jest.fn() });
        listeners.removal.forEach(listener => listener({ conversationId: 'conv_2', chatId: 'other' }));
        expect(globalThis.toastr.live).toHaveLength(1);
        listeners.removal.forEach(listener => listener({ conversationId: 'conv_2' }));
        expect(globalThis.toastr.live).toEqual([]);
    });
});

describe('the notice of a failed reply', () => {
    test('says in which conversation the model returned no reply', () => {
        globalThis.toastr = createToastrRecorder();
        showFailedReplyNotice({ id: 'gen-1', conversation: 'conv_2', chat: 'main', reason: 'status-500' });

        expect(globalThis.toastr.lines()).toEqual(['error | Reply in “Nova and Orion” was not added | The model did not return a reply']);
        expect(globalThis.toastr.live[0].options.escapeHtml).toBe(true);
    });
});
