/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const selectConversation = jest.fn();
const openConversationDetails = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: () => ({}) }));
await jest.unstable_mockModule('../../../public/scripts/request-compression.js', () => ({ compressRequest: async init => init }));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ playMessageSound: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/lazy-parts.js', () => ({ selectConversation }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/chrome.js', () => ({ openConversationDetails }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({ getSettings: () => ({}) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    clearLegacyConversationUnreadStorage: () => 0,
    getCharacterForAvatar: avatar => ({ avatar, name: 'Nova' }),
    getConversationGroupIdForAvatar: () => '',
    getConversationKey: () => ADDRESS.conversationId,
    getConversationName: () => 'Nova',
    getConversationPersonaId: () => 'user.png',
    getConversationRecord: () => null,
    getCurrentCharAvatar: () => '',
    shouldSurfaceConversationNotification: () => true,
}));

const { conversationData } = await import('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js');

const { installConversationDataNotices, notifyNewConversationMessage, reportMissedReminder } = await import('../../../public/scripts/sillybunny-conversation/notifications.js');

const ADDRESS = { conversationId: 'conv_1_direct01', chatId: 'main' };
const REMINDER = { id: 'rem_1', avatar: 'Nova.png', chatId: 'main', text: 'water the plants', triggerAt: new Date(2026, 0, 2, 9, 30).getTime(), fired: false, skippedAt: 1 };
const UNSAVED = 'error | Your conversation with Nova could not be saved | Check the server connection and keep this page open until the chat saves';
const UNDONE = 'error | Your changes to the conversation with Nova were undone | Saving them would have removed most of its messages';
const NO_LIST = 'error | Conversations are not available | Loading is tried again automatically.';

let toastr;
/** The status and body that the server answers on a path. Without one the request gets no answer at all. */
const answers = new Map();

function serve() {
    const messages = [{ name: 'Nova', mes: 'Hi', is_user: false, id: 'm1', extra: {} }];
    answers.set('/list', [200, {
        conversations: [{
            id: ADDRESS.conversationId, kind: 'direct', personaId: 'user.png', characters: ['Nova.png'], activeChatId: 'main', reminders: [REMINDER],
            chats: [{ id: 'main', name: 'Main', unread: 0, messageCount: 1 }], unread: 0, createdAt: 1, updatedAt: 1,
        }],
    }]);
    answers.set('/characters/get', [200, { version: 1, characters: {} }]);
    answers.set('/chat/get', [200, { chat: [{ chat_metadata: { integrity: 'first' } }, ...messages] }]);
    answers.set('/chat/save', [200, { integrity: 'next' }]);
    answers.set('/update', [200, { conversation: answers.get('/list')[1].conversations[0] }]);
}

async function write(text) {
    conversationData.commitChat(ADDRESS, (draft) => {
        draft.messages.push({ name: 'You', mes: text, is_user: true, id: text, extra: {} });
    });
    await conversationData.flush();
    // The three later tries of a save that gets no answer.
    await jest.advanceTimersByTimeAsync(120_000);
}

beforeEach(async () => {
    jest.useFakeTimers();
    toastr = createToastrRecorder();
    Object.assign(globalThis, {
        toastr,
        structuredClone: value => JSON.parse(JSON.stringify(value)),
        fetch: jest.fn(async (url) => {
            const answer = answers.get(String(url).replace('/api/sillybunny-conversation', ''));
            if (!answer) {
                throw new TypeError('Failed to fetch');
            }
            return { status: answer[0], headers: { get: () => null }, json: async () => answer[1] };
        }),
    });
    serve();
});

afterEach(() => {
    jest.useRealTimers();
    delete globalThis.toastr;
    delete globalThis.fetch;
});

installConversationDataNotices();

// The module holds one state for the page, so the tests follow each other as a page does.
describe('what the user hears of the conversations of the page', () => {
    test('a list that cannot be read raises one message, and it goes when the list is back', async () => {
        answers.delete('/list');
        void conversationData.start();
        await jest.advanceTimersByTimeAsync(0);
        expect(toastr.lines()).toEqual([NO_LIST]);
        expect(toastr.live[0].options.timeOut).toBeUndefined();

        await jest.advanceTimersByTimeAsync(300_000);
        expect(toastr.error).toHaveBeenCalledTimes(1);

        serve();
        await jest.advanceTimersByTimeAsync(300_000);
        await conversationData.whenReady();
        expect(toastr.live).toEqual([]);
    });

    test('a chat that is still unsaved after every try raises one message that stays, and the next save withdraws it', async () => {
        await conversationData.loadChat(ADDRESS);
        await write('saved at once');
        expect(toastr.live).toEqual([]);

        answers.delete('/chat/save');
        await write('unsaved');
        await write('unsaved too');
        expect(toastr.lines()).toEqual([UNSAVED]);
        expect(toastr.live[0].options.timeOut).toBe(0);

        serve();
        await write('saved again');
        expect(toastr.live).toEqual([]);
    });

    test('messages that come in raise one notification with the newest text, and it goes when the conversation is read', async () => {
        const receive = async (text) => {
            conversationData.commitChat(ADDRESS, (draft) => {
                draft.messages.push({ name: 'Nova', mes: text, is_user: false, id: text, extra: {} });
            });
            notifyNewConversationMessage('Nova.png', { name: 'Nova', mes: text, role: 'character' }, true);
            await jest.advanceTimersByTimeAsync(0);
        };
        await conversationData.markRead(ADDRESS);
        await receive('First');
        await receive('Second <b>bold</b>');
        expect(conversationData.get(ADDRESS.conversationId).unread).toBe(2);
        expect(toastr.lines()).toEqual(['info | New message from Nova | Second bold']);
        expect(toastr.live[0].options.escapeHtml).toBe(true);

        toastr.live[0].options.onclick();
        expect(selectConversation).toHaveBeenCalledWith('Nova.png', expect.objectContaining({ showToast: false }));

        await conversationData.markRead(ADDRESS);
        await jest.advanceTimersByTimeAsync(0);
        expect(toastr.live).toEqual([]);
    });

    test('a reminder that was given up raises one notification that opens the reminders, and goes when it is delivered late', async () => {
        const view = conversationData.get(ADDRESS.conversationId);
        reportMissedReminder(view, REMINDER);
        expect(toastr.live).toHaveLength(1);
        const [{ type, title, text, options }] = toastr.live;
        expect([type, title]).toEqual(['error', 'Reminder from Nova could not be delivered']);
        expect(text).toMatch(/^“water the plants” was due at .*9:30/);

        selectConversation.mockResolvedValueOnce(true);
        options.onclick();
        await jest.advanceTimersByTimeAsync(0);
        expect(openConversationDetails).toHaveBeenCalledWith(ADDRESS.conversationId, { page: 'behaviour' });

        conversationData.patchReminder(view.id, REMINDER.id, { attempts: 5 });
        await jest.advanceTimersByTimeAsync(0);
        expect(toastr.live).toHaveLength(1);
        conversationData.patchReminder(view.id, REMINDER.id, { fired: true });
        await jest.advanceTimersByTimeAsync(0);
        expect(toastr.live).toEqual([]);
    });

    test('a save that would remove most of the chat says that the changes were undone', async () => {
        answers.set('/chat/save', [409, { error: 'destructive' }]);
        await write('undone');
        await write('undone again');
        expect(toastr.lines()).toEqual([UNDONE]);
        expect(toastr.live[0].options.timeOut).toBeUndefined();
    });
});
