/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const listeners = { data: [], removal: [] };
let chatMessages = [];
let chatName = () => 'Nova and Orion';
const data = {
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
await jest.unstable_mockModule(mode('context'), () => ({ getConversationChatName: (...chat) => chatName(...chat) }));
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

    test('offers Regenerate, and one lost reply in each of two chats is one entry for each', () => {
        const regenerate = [jest.fn(), jest.fn()];
        chatName = (conversationId, chatId) => `${conversationId} ${chatId}`;
        showLostReplyNotice({ item, regenerate: regenerate[0] });
        showLostReplyNotice({ item: { ...item, id: 'lost-2', conversation: 'conv_3' }, regenerate: regenerate[1] });
        chatName = () => 'Nova and Orion';
        expect(globalThis.toastr.live.map(({ title }) => title)).toEqual(['Reply in “conv_2 main” was lost', 'Reply in “conv_3 main” was lost']);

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
    test.each([
        ['the model returned none', 'status-500', 'The model did not return a reply'],
        ['the server could not write it', 'error', 'Please check SillyBunny’s server console for details'],
        ['of a conflict that names a path', 'conflict: /home/user/x.jsonl changed', 'Please check SillyBunny’s server console for details'],
    ])('names the conversation when %s, and never shows the reason of the server', (name, reason, text) => {
        globalThis.toastr = createToastrRecorder();
        showFailedReplyNotice({ id: 'gen-1', conversation: 'conv_2', chat: 'main', reason });

        expect(globalThis.toastr.lines()).toEqual([`error | Reply in “Nova and Orion” was not added | ${text}`]);
        expect(globalThis.toastr.live[0].options.escapeHtml).toBe(true);
    });
});
