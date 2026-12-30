/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

/** The chats that the page knows, as `conversation/chat`. */
const existing = new Set();
const openConversationById = jest.fn();
let chatMessages = [];
let chatName = () => 'Nova and Orion';
const data = {
    chat: jest.fn(() => ({ messages: chatMessages })),
    get: jest.fn(() => null),
    subscribe: () => {},
};
const mode = name => `../../../public/scripts/sillybunny-conversation/${name}.js`;

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/script.js', () => ({ online_status: 'Valid' }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({ notifyNotConnected: jest.fn() }));
await jest.unstable_mockModule(mode('notifications'), () => ({ hasConversationChat: ({ conversationId, chatId }) => existing.has(`${conversationId}/${chatId}`), isListLoaded: () => true, openConversationById }));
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

const { settleNotices } = await import('../../../public/scripts/sillybunny-request-errors.js');
const { conversationState } = await import('../../../public/scripts/sillybunny-conversation/state.js');
const { showFailedReplyNotice, showLostReplyNotice } = await import('../../../public/scripts/sillybunny-conversation/reply-events-browser.js');

describe('the notice of a lost reply', () => {
    const item = { id: 'lost-1', conversation: 'conv_2', chat: 'main', member: 'Nova.png', round: ['Orion.png'] };
    const LOST = 'warning | Reply in “Nova and Orion” was lost | The server restarted before the reply was finished';
    const press = async (entry = globalThis.toastr.live[0]) => {
        globalThis.toastr.press(entry);
        await new Promise(resolve => setTimeout(resolve, 0));
    };

    beforeEach(() => {
        globalThis.toastr = createToastrRecorder();
        chatMessages = [{ id: 'u1', role: 'user', mes: 'Hi', extra: {} }];
        existing.add('conv_2/main').add('conv_3/main');
        Object.assign(conversationState, { conversationReplyBusy: false });
        openConversationById.mockReset().mockResolvedValue(true);
    });

    test('names the conversation, and has no button when the chat has moved on', () => {
        showLostReplyNotice({ item, regenerate: null });

        expect(globalThis.toastr.lines()).toEqual([LOST]);
        expect(globalThis.toastr.live[0].options.timeOut).toBeUndefined();
        expect(typeof globalThis.toastr.live[0].message).toBe('string');
    });

    // The notification centre keeps the newest message about a thing, and reads the thing from `about`.
    test.each([['with Regenerate', () => jest.fn()], ['without an action', () => null]])('two lost replies of one chat stay two messages, and each comes once (%s)', (_name, regenerate) => {
        for (const id of ['lost-1', 'lost-2', 'lost-1']) {
            showLostReplyNotice({ item: { ...item, id }, regenerate: regenerate() });
        }
        expect(globalThis.toastr.lines()).toEqual([LOST, LOST]);
        expect(globalThis.toastr.live.map(({ options }) => options.about)).toEqual(['lost-reply:lost-2', 'lost-reply:lost-1']);
    });

    test('opens its own conversation and chat, then asks for the reply once, and goes', async () => {
        const regenerate = [jest.fn(async () => true), jest.fn(async () => true)];
        chatName = (conversationId, chatId) => `${conversationId} ${chatId}`;
        showLostReplyNotice({ item, regenerate: regenerate[0] });
        showLostReplyNotice({ item: { ...item, id: 'lost-2', conversation: 'conv_3' }, regenerate: regenerate[1] });
        chatName = () => 'Nova and Orion';
        expect(globalThis.toastr.live.map(({ title }) => title)).toEqual(['Reply in “conv_2 main” was lost', 'Reply in “conv_3 main” was lost']);

        await press();
        expect(openConversationById).toHaveBeenCalledWith('conv_2', { chatId: 'main' });
        expect(regenerate[0]).toHaveBeenCalledTimes(1);
        expect(regenerate[1]).not.toHaveBeenCalled();
        expect(globalThis.toastr.live.map(({ title }) => title)).toEqual(['Reply in “conv_3 main” was lost']);
    });

    test('stays, and asks for nothing, when the user stays in an editor or another reply is being written', async () => {
        const regenerate = jest.fn(async () => true);
        showLostReplyNotice({ item: { ...item, id: 'lost-5' }, regenerate });
        openConversationById.mockResolvedValueOnce(false);
        await press();
        conversationState.conversationReplyBusy = true;
        await press();

        expect(regenerate).not.toHaveBeenCalled();
        expect(openConversationById).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.lines()).toEqual([LOST, 'warning |  | Wait for the current reply to finish, then regenerate']);
    });

    test.each([
        ['has a new message', () => { chatMessages = [...chatMessages, { id: 'u2', role: 'user', extra: {} }]; }],
        ['has another text in its last message, which keeps its id', () => { chatMessages = [{ ...chatMessages[0], mes: 'Hi there' }]; }],
        ['is deleted', () => { existing.delete('conv_2/main'); }],
    ])('goes when its chat %s, and not before', (name, change) => {
        showLostReplyNotice({ item: { ...item, id: `lost when it ${name}` }, regenerate: jest.fn() });
        settleNotices();
        expect(globalThis.toastr.live).toHaveLength(1);
        change();
        settleNotices();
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

    test.each(['trigger-changed', 'target-changed'])('says that the chat changed when a message was edited (%s)', (reason) => {
        globalThis.toastr = createToastrRecorder();
        showFailedReplyNotice({ id: 'gen-1', conversation: 'conv_2', chat: 'main', reason });
        expect(globalThis.toastr.lines()).toEqual(['warning | Reply in “Nova and Orion” was not added | The chat changed in the meantime']);
    });
});
