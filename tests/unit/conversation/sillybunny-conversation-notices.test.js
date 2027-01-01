/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const ADDRESS = { conversationId: 'conv_1_direct01', chatId: 'main' };
const GROUP = 'conv_2_group01';
const REMINDER = { id: 'rem_1', avatar: 'Nova.png', chatId: 'main', text: 'water the plants', triggerAt: new Date(2026, 0, 2, 9, 30).getTime(), fired: false, skippedAt: 1 };
const UNSAVED = 'error | Your conversation with Nova could not be saved | Check the server connection and keep this page open until the chat saves';
const UNDONE = 'error | Your changes to the conversation with Nova were undone | Saving them would have removed most of its messages';
const NO_LIST = 'error | Your conversations could not be loaded | SillyBunny will try again automatically';
const mode = name => `../../../public/scripts/sillybunny-conversation/${name}.js`;

const selectConversation = jest.fn();
const openConversationDetails = jest.fn();
const confirmActiveEditorLeave = jest.fn();
/** The status and body that the server answers on a path. Without one the request gets no answer at all. */
const answers = new Map();
/** Requests about one chat that get no answer, as `path chat`. */
const unanswered = new Set();
/** The characters that are in the library. */
let library;
let toastr;
let conversationData;
let conversationState;
let notices;

const chatOf = (id, details) => ({ id, name: id === 'main' ? 'Main' : id, unread: 0, messageCount: 1, readThrough: 'm1', ...details });
const conversationOf = (id, details) => ({ id, kind: 'direct', personaId: 'user.png', characters: ['Nova.png'], activeChatId: 'main', reminders: [], chats: [chatOf('main'), chatOf('trip')], unread: 0, createdAt: 1, updatedAt: 1, ...details });

function serve() {
    answers.set('/list', [200, { conversations: [
        conversationOf(ADDRESS.conversationId, { reminders: [REMINDER] }),
        conversationOf(GROUP, { kind: 'group', characters: ['Nova.png', 'Orion.png'] }),
    ] }]);
    answers.set('/characters/get', [200, { version: 1, characters: {} }]);
    answers.set('/chat/get', [200, { chat: [{ chat_metadata: { integrity: 'first' } }, { name: 'Nova', mes: 'Hi', is_user: false, id: 'm1', extra: {} }] }]);
    answers.set('/chat/save', [200, { integrity: 'next' }]);
    answers.set('/chat/delete', [200, {}]);
    answers.set('/update', [200, {}]);
}

const settle = () => jest.advanceTimersByTimeAsync(0);

/** Each test has a page of its own, whose list and chat are loaded unless it says otherwise. */
async function openPage({ isLoaded = true } = {}) {
    jest.resetModules();
    await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
    await jest.unstable_mockModule('../../../public/script.js', () => ({ characters: [], getRequestHeaders: () => ({}) }));
    await jest.unstable_mockModule('../../../public/scripts/request-compression.js', () => ({ compressRequest: async init => init }));
    await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ playMessageSound: jest.fn() }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave }));
    await jest.unstable_mockModule(mode('lazy-parts'), () => ({ selectConversation }));
    await jest.unstable_mockModule(mode('chrome'), () => ({ openConversationDetails }));
    await jest.unstable_mockModule(mode('settings-store'), () => ({ getSettings: () => ({}) }));
    await jest.unstable_mockModule(mode('context'), () => ({
        clearLegacyConversationUnreadStorage: () => 0,
        getCharacterForAvatar: avatar => (library.has(avatar) ? { avatar, name: avatar.replace('.png', '') } : null),
        getConversationGroupIdForAvatar: () => '',
        getConversationKey: (_avatar, groupId) => groupId || ADDRESS.conversationId,
        getConversationName: () => 'Nova',
        getConversationPersonaId: () => 'user.png',
        getConversationRecord: () => null,
        getCurrentCharAvatar: () => 'Nova.png',
        shouldSurfaceConversationNotification: () => true,
    }));
    ({ conversationData } = await import('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js'));
    ({ conversationState } = await import('../../../public/scripts/sillybunny-conversation/state.js'));
    notices = await import('../../../public/scripts/sillybunny-conversation/notifications.js');
    notices.installConversationDataNotices();
    if (isLoaded) {
        await conversationData.start();
        await conversationData.whenReady();
        await conversationData.loadChat(ADDRESS);
        await settle();
    }
}

async function write(text, address = ADDRESS) {
    conversationData.commitChat(address, (draft) => {
        draft.messages.push({ name: 'You', mes: text, is_user: true, id: text, extra: {} });
    });
    await conversationData.flush();
    // The three later tries of a save that gets no answer.
    await jest.advanceTimersByTimeAsync(120_000);
}

/** A message of a character comes in, in a chat that is not on screen. */
async function receive(text, { address = ADDRESS, groupId = null, avatar = 'Nova.png' } = {}) {
    if (conversationData.chat(address)) {
        conversationData.commitChat(address, (draft) => {
            draft.messages.push({ name: 'Nova', mes: text, is_user: false, id: text, extra: {} });
        });
    }
    notices.notifyNewConversationMessage(avatar, { name: 'Nova', mes: text, role: 'character' }, true, { chatId: address.chatId, groupId });
    await settle();
}

/** The user opens a conversation, as `selectConversation()` does it. */
async function show(conversationId, chatId = 'main') {
    conversationState.conversationWorkspaceOpen = true;
    conversationState.conversationSelectedGroupId = conversationId === GROUP ? GROUP : '';
    conversationData.get(conversationId).activeChatId = chatId;
    window.dispatchEvent(new CustomEvent('sb:conversation-opened'));
    await jest.advanceTimersByTimeAsync(1);
}

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    library = new Set(['Nova.png', 'Orion.png']);
    confirmActiveEditorLeave.mockResolvedValue(true);
    selectConversation.mockImplementation(async (_avatar, { groupId, chatId }) => {
        await show(groupId || ADDRESS.conversationId, chatId || 'main');
        return true;
    });
    toastr = createToastrRecorder();
    Object.assign(globalThis, {
        toastr,
        structuredClone: value => JSON.parse(JSON.stringify(value)),
        fetch: jest.fn(async (url, init) => {
            const { chatId } = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
            const path = String(url).replace('/api/sillybunny-conversation', '');
            const answer = unanswered.has(`${path} ${chatId}`) ? null : answers.get(path);
            if (!answer) {
                throw new TypeError('Failed to fetch');
            }
            return { status: answer[0], headers: { get: () => null }, json: async () => JSON.parse(JSON.stringify(answer[1])) };
        }),
    });
    unanswered.clear();
    serve();
});

afterEach(() => {
    jest.useRealTimers();
    delete globalThis.toastr;
    delete globalThis.fetch;
});

test('a list that cannot be read raises one message, and it goes when the list is back', async () => {
    await openPage({ isLoaded: false });
    answers.delete('/list');
    void conversationData.start();
    await settle();
    expect(toastr.lines()).toEqual([NO_LIST]);
    expect(toastr.live[0].options.timeOut).toBeUndefined();

    await jest.advanceTimersByTimeAsync(300_000);
    expect(toastr.error).toHaveBeenCalledTimes(1);

    serve();
    await jest.advanceTimersByTimeAsync(300_000);
    await conversationData.whenReady();
    expect(toastr.live).toEqual([]);
});

describe('a chat that is not saved', () => {
    beforeEach(() => openPage());

    test('raises one message that stays, and the next save withdraws it', async () => {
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

    test('keeps the message of its own chat when another chat of the conversation is saved', async () => {
        await conversationData.loadChat({ ...ADDRESS, chatId: 'trip' });
        unanswered.add('/chat/save main');
        await write('unsaved');
        await write('saved', { ...ADDRESS, chatId: 'trip' });
        expect(toastr.lines()).toEqual([UNSAVED]);
    });

    test('keeps its message through a conflict while its own additions are not saved, and names the conflict', async () => {
        answers.delete('/chat/save');
        await write('mine');
        expect(toastr.lines()).toEqual([UNSAVED]);

        // The server has another version, and takes nothing after the merge either.
        answers.set('/chat/save', [409, { error: 'integrity' }]);
        await write('mine too');
        expect(toastr.lines()).toEqual(['error | Your conversation with Nova could not be saved | Another page or device is currently editing this conversation. Keep this page open until the chat saves']);
    });

    test('keeps its message when it could not be deleted, and loses it once it is deleted', async () => {
        answers.delete('/chat/save');
        await write('unsaved');
        answers.delete('/chat/delete');
        const failed = conversationData.deleteChat(ADDRESS).catch(() => 'failed');
        await jest.advanceTimersByTimeAsync(120_000);
        await expect(failed).resolves.toBe('failed');
        expect(toastr.lines()).toContain(UNSAVED);

        serve();
        answers.set('/chat/delete', [200, { conversation: conversationOf(ADDRESS.conversationId, { activeChatId: 'trip', chats: [chatOf('trip')] }) }]);
        const deleted = conversationData.deleteChat(ADDRESS);
        await jest.advanceTimersByTimeAsync(120_000);
        await deleted;
        await settle();
        expect(toastr.lines()).not.toContain(UNSAVED);
    });

    test('whose save would remove most of it says that the changes were undone', async () => {
        answers.set('/chat/save', [409, { error: 'destructive' }]);
        await write('undone');
        expect(toastr.lines()).toEqual([UNDONE]);
        expect(toastr.live[0].options.timeOut).toBeUndefined();
    });
});

describe('a new message in a conversation that is not open', () => {
    beforeEach(() => openPage());

    test('raises one notification with the newest text, which opens the chat, and goes when that chat is read', async () => {
        await receive('First');
        await receive('Second <b>bold</b>');
        expect(conversationData.get(ADDRESS.conversationId).unread).toBe(2);
        expect(toastr.lines()).toEqual(['info | New message from Nova | Second bold']);
        expect(toastr.live[0].options.escapeHtml).toBe(true);

        await conversationData.markRead(ADDRESS);
        await settle();
        expect(toastr.live).toEqual([]);
    });

    test('goes when its chat is opened, also when the chat counts nothing as unread because it has no read marker', async () => {
        await receive('In a chat that is not loaded', { address: { ...ADDRESS, chatId: 'trip' } });
        await show(ADDRESS.conversationId, 'main');
        expect(toastr.live).toHaveLength(1);
        await show(ADDRESS.conversationId, 'trip');
        expect(toastr.live).toEqual([]);
    });

    test('goes when its chat is deleted, while another chat of the conversation is unread', async () => {
        await receive('In the first chat');
        await receive('In the second', { address: { ...ADDRESS, chatId: 'trip' } });
        const view = conversationData.get(ADDRESS.conversationId);
        view.chats.splice(view.chats.findIndex(({ id }) => id === 'trip'), 1);
        await receive('In the group', { address: { conversationId: GROUP, chatId: 'main' }, groupId: GROUP });
        await write('any change of the list');
        expect(toastr.lines()).toEqual(['info | New message from Nova | In the group']);
    });

    test('of a group opens the group through a member that is still there, and not the conversation of the one who left', async () => {
        await receive('Hi all', { address: { conversationId: GROUP, chatId: 'main' }, groupId: GROUP });
        const { onclick } = toastr.live[0].options;
        conversationData.get(GROUP).characters = ['Orion.png'];
        onclick();
        await jest.advanceTimersByTimeAsync(10);
        expect(selectConversation.mock.calls).toEqual([['Orion.png', { chatId: 'main', groupId: GROUP, personaId: 'user.png', showToast: false }]]);
    });

    test.each([
        ['the user stays in an editor', () => confirmActiveEditorLeave.mockResolvedValue(false)],
        ['its chat is gone', () => { conversationData.get(ADDRESS.conversationId).chats = [chatOf('trip')]; }],
        ['its character is gone', () => library.clear()],
    ])('opens nothing when %s', async (name, change) => {
        await receive('Hello');
        change();
        await expect(notices.openConversationById(ADDRESS.conversationId, { chatId: 'main' })).resolves.toBe(false);
        expect(selectConversation).not.toHaveBeenCalled();
    });
});

describe('a reminder that was given up', () => {
    beforeEach(() => openPage());

    test('raises one notification that opens the reminders, and goes when it is delivered late', async () => {
        notices.reportMissedReminder(conversationData.get(ADDRESS.conversationId), REMINDER);
        expect(toastr.live).toHaveLength(1);
        const [{ type, title, text, options }] = toastr.live;
        expect([type, title]).toEqual(['error', 'Reminder from Nova could not be delivered']);
        expect(text).toMatch(/^“water the plants” was due at .*9:30/);

        options.onclick();
        // The two modules that the click loads.
        for (let turn = 0; turn < 50 && !openConversationDetails.mock.calls.length; turn++) {
            await jest.advanceTimersByTimeAsync(1);
        }
        expect(openConversationDetails).toHaveBeenCalledWith(ADDRESS.conversationId, { page: 'behaviour' });

        conversationData.patchReminder(ADDRESS.conversationId, REMINDER.id, { attempts: 5 });
        await settle();
        expect(toastr.live).toHaveLength(1);
        conversationData.patchReminder(ADDRESS.conversationId, REMINDER.id, { fired: true });
        await settle();
        expect(toastr.live).toEqual([]);
    });
});
