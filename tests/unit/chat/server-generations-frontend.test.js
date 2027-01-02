/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';

const PAGE_ID = 'page-a';
const CHAT_CHANGED = 'chat_id_changed';

const scriptEvents = new EventEmitter();
/** The open message editor, as document.getElementById('curEditTextarea') finds it. */
const dom = { editor: null };

/**
 * @param {number} mesId Message being edited
 * @param {string} value Text in the editor
 */
function fakeEditor(mesId, value) {
    return { value, style: {}, scrollHeight: 40, closest: () => ({ getAttribute: () => String(mesId) }) };
}

const script = {
    characters: [{ avatar: 'Seraphina.png', chat: 'Seraphina - chat' }],
    chat: [],
    Generate: jest.fn(async () => {}),
    reloadCurrentChat: jest.fn(async () => scriptEvents.emit(CHAT_CHANGED)),
    isGenerating: jest.fn(() => false),
    isGenerationRunActive: jest.fn(() => false),
    messageEdit: jest.fn(async (mesId) => {
        dom.editor = fakeEditor(mesId, String(script.chat[mesId]?.mes ?? ''));
    }),
    setEditedMessageId: jest.fn(),
};
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: script.characters,
    chat: script.chat,
    cleanUpMessage: ({ getMessage }) => getMessage,
    event_types: { CHAT_CHANGED, MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered' },
    eventSource: { on: (name, handler) => scriptEvents.on(name, handler), emit: jest.fn(async () => {}) },
    Generate: script.Generate,
    getCurrentChatId: () => 'Seraphina - chat',
    getGeneratingApi: () => 'openai',
    getGeneratingModel: () => 'gpt-test',
    getRequestHeaders: () => ({}),
    getThumbnailUrl: () => '',
    isGenerating: script.isGenerating,
    isGenerationRunActive: script.isGenerationRunActive,
    main_api: 'openai',
    messageEdit: script.messageEdit,
    name2: 'Seraphina',
    reloadCurrentChat: script.reloadCurrentChat,
    saveChatConditional: jest.fn(async () => true),
    setEditedMessageId: script.setEditedMessageId,
    setSendButtonState: jest.fn(),
    swipe: jest.fn(),
    swipeState: 'none',
    this_chid: 0,
    updateMessageBlock: jest.fn(async () => {}),
    updateMessageTokenAccounting: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    getGroupRoundRemaining: () => [],
    group_generation_id: null,
    resumeGroupRound: jest.fn(async () => {}),
    selected_group: null,
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ getCurrentReasoningEffort: () => null }));
await jest.unstable_mockModule('../../../public/scripts/reasoning.js', () => ({
    parseAutoReasoningFromString: () => null,
    parseReasoningInSwipes: () => {},
}));

const resumable = {
    activeIds: [],
    /** @type {(() => void)|null} */
    onActiveChange: null,
    /** @type {((plan: any) => void)|null} */
    onMissing: null,
};
await jest.unstable_mockModule('../../../public/scripts/resumable-generation.js', () => ({
    getActiveGenerationIds: () => [...resumable.activeIds],
    onActiveGenerationsChange: (listener) => {
        resumable.onActiveChange = listener;
        return () => undefined;
    },
    onServerOwnedReplyMissing: (listener) => {
        resumable.onMissing = listener;
        return () => undefined;
    },
    pageId: PAGE_ID,
}));

class FakeEventSource {
    /** @type {FakeEventSource[]} */
    static instances = [];

    constructor(url) {
        this.url = url;
        this.closed = false;
        /** @type {Map<string, (event: any) => void>} */
        this.listeners = new Map();
        FakeEventSource.instances.push(this);
    }

    addEventListener(type, listener) {
        this.listeners.set(type, listener);
    }

    close() {
        this.closed = true;
    }

    /**
     * @param {any[]} pending Generations the server lists for the chat
     */
    push(pending) {
        this.listeners.get('message')?.({ data: JSON.stringify({ pending }) });
    }

    static get open() {
        return FakeEventSource.instances.filter(source => !source.closed);
    }
}

const documentEvents = new EventEmitter();
globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (name, handler) => documentEvents.on(name, handler),
    getElementById: (id) => (id === 'curEditTextarea' ? dom.editor : null),
};
globalThis.EventSource = FakeEventSource;
const toast = {
    append: () => toast,
    text: jest.fn(() => toast),
    on: (name, handler) => {
        if (name === 'click') toast.onClick = handler;
        return toast;
    },
    onClick: null,
};
globalThis.$ = () => toast;
globalThis.toastr = { info: jest.fn(() => ({})), warning: jest.fn(() => ({})), error: jest.fn(() => ({})), clear: jest.fn() };
globalThis.fetch = jest.fn(async () => new Response(null, { status: 204 }));

const { createGenerationCommitPlan, initServerGenerations } = await import('../../../public/scripts/server-generations.js');
const { getMessageIdentity } = await import('../../../public/scripts/generation-commit-plan.js');
const temporaryChat = await import('../../../public/scripts/sillybunny-temporary-chat-state.js');
initServerGenerations();

/** Lets CHAT_CHANGED handling and reload chains settle. */
async function settle() {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

/**
 * @param {'visible'|'hidden'} state Page visibility
 */
function setVisibility(state) {
    globalThis.document.visibilityState = state;
    documentEvents.emit('visibilitychange');
}

/**
 * @returns {string[]} Ids the page acknowledged
 */
function acknowledged() {
    return globalThis.fetch.mock.calls
        .filter(([url]) => url === '/api/resumable-generations/acknowledge')
        .flatMap(([, init]) => JSON.parse(init.body).ids);
}

beforeEach(async () => {
    setVisibility('visible');
    resumable.activeIds = [];
    dom.editor = null;
    toast.onClick = null;
    script.chat.length = 0;
    script.isGenerating.mockReturnValue(false);
    script.isGenerationRunActive.mockReturnValue(false);
    scriptEvents.emit(CHAT_CHANGED);
    await settle();
    FakeEventSource.instances.length = 0;
    // The open chat follows its events again from a clean slate for each test.
    scriptEvents.emit(CHAT_CHANGED);
    await settle();
    jest.clearAllMocks();
});

describe('generation commit plan', () => {
    const plan = () => createGenerationCommitPlan({ type: 'normal', started: new Date('2026-01-01T00:00:00Z') });

    // The other tests in this file read the same character, so each one here puts it back.
    afterEach(() => {
        script.characters[0].chat = 'Seraphina - chat';
        temporaryChat.exitTemporaryState();
    });

    test('tells the server to write the reply into the open chat file', () => {
        expect(plan()).toMatchObject({ chat: { avatar: 'Seraphina.png' }, file: 'Seraphina - chat', kind: 'append' });
    });

    test('plans nothing for a character without a chat file name', () => {
        script.characters[0].chat = '';

        expect(plan()).toBeNull();
    });

    test('plans nothing for a temporary chat, so the server never writes a reply into a file', () => {
        script.characters[0].chat = temporaryChat.enterTemporaryState({ avatar: 'Seraphina.png', previousChatName: 'Seraphina - chat' });

        expect(plan()).toBeNull();
    });
});

describe('server-generations event stream', () => {
    test('a hidden tab lets go of its event stream unless it is reading a reply of its own', () => {
        expect(FakeEventSource.open).toHaveLength(1);

        setVisibility('hidden');
        expect(FakeEventSource.open).toHaveLength(0);

        resumable.activeIds = ['a'.repeat(32)];
        resumable.onActiveChange();
        expect(FakeEventSource.open).toHaveLength(1);
        expect(FakeEventSource.open[0].url).toContain(`page=${PAGE_ID}`);

        resumable.activeIds = [];
        resumable.onActiveChange();
        expect(FakeEventSource.open).toHaveLength(0);

        setVisibility('visible');
        expect(FakeEventSource.open).toHaveLength(1);
    });

    test('reloads once for a reply another page already finished, then marks it seen', async () => {
        const id = 'b'.repeat(32);
        const pending = [{ id, state: 'committed', kind: 'append', page: 'page-b' }];
        FakeEventSource.open[0].push(pending);
        await settle();
        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);

        // The reload found no mark for it and reconnected; the server still lists it.
        FakeEventSource.open[0].push(pending);
        await settle();
        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
        expect(acknowledged()).toEqual([id]);
    });

    test('reloads the chat this page reads its own reply from once the server kept that reply', async () => {
        const id = 'c'.repeat(32);
        FakeEventSource.open[0].push([{ id, state: 'committed', kind: 'append', page: PAGE_ID }]);
        await settle();
        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
    });

    test('waits for this page to stop reading its reply before acting on it', async () => {
        const id = 'd'.repeat(32);
        resumable.activeIds = [id];
        FakeEventSource.open[0].push([{ id, state: 'committed', kind: 'append', page: PAGE_ID }]);
        await settle();
        expect(script.reloadCurrentChat).not.toHaveBeenCalled();
    });

    test('reloads the chat when the server no longer has a reply this page was reading', async () => {
        resumable.onMissing({ chat: { avatar: 'Other.png' }, file: 'Other - chat' });
        await settle();
        expect(script.reloadCurrentChat).not.toHaveBeenCalled();

        jest.useFakeTimers();
        try {
            // The broken stream's generation is still unwinding when the server says the reply is gone.
            script.isGenerating.mockReturnValue(true);
            resumable.onMissing({ chat: { avatar: 'Seraphina.png' }, file: 'Seraphina - chat' });
            await jest.advanceTimersByTimeAsync(1000);
            expect(script.reloadCurrentChat).not.toHaveBeenCalled();

            // Send shows again before the run has ended.
            script.isGenerating.mockReturnValue(false);
            script.isGenerationRunActive.mockReturnValue(true);
            await jest.advanceTimersByTimeAsync(1000);
            expect(script.reloadCurrentChat).not.toHaveBeenCalled();

            script.isGenerationRunActive.mockReturnValue(false);
            await jest.advanceTimersByTimeAsync(1000);
            expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    test('tells about a lost reply of this page once it stops reading it, and acknowledges its own failed commits quietly', async () => {
        const lost = { id: 'e'.repeat(32), state: 'lost', kind: 'append', page: PAGE_ID, index: 2, anchor: null, started: '' };
        const failed = { id: 'f'.repeat(32), state: 'failed', kind: 'append', page: PAGE_ID, reason: 'chat-changed' };

        resumable.activeIds = [lost.id];
        FakeEventSource.open[0].push([lost, failed]);
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
        expect(acknowledged()).toEqual([failed.id]);

        resumable.activeIds = [];
        FakeEventSource.open[0].push([lost]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
        expect(acknowledged()).toEqual([failed.id, lost.id]);
    });

    test('keeps the message about a lost reply while its chat is loaded again, and ends it with its chat', async () => {
        const message = [{ isConnected: true }];
        globalThis.toastr.warning.mockReturnValueOnce(message);
        FakeEventSource.open[0].push([{ id: 'a4'.repeat(16), state: 'lost', kind: 'append', page: 'page-b', index: 0, anchor: null, started: '' }]);
        scriptEvents.emit(CHAT_CHANGED);
        await settle();
        expect(globalThis.toastr.clear).not.toHaveBeenCalled();

        script.characters[0].chat = 'Seraphina - another chat';
        try {
            scriptEvents.emit(CHAT_CHANGED);
            await settle();
        } finally {
            script.characters[0].chat = 'Seraphina - chat';
        }
        expect(globalThis.toastr.clear.mock.calls).toEqual([[message, { force: true }]]);
    });

    test('offers a lost reply again only where that adds to the chat, and says that the chat changed only when it did', () => {
        const said = (send_date, fields) => ({ name: 'Seraphina', is_user: false, send_date, mes: send_date, extra: {}, ...fields });
        const started = '2026-12-29T10:00:00.000Z';
        const push = (id, item) => {
            toast.text.mockClear();
            FakeEventSource.open[0].push([{ id: id.repeat(16), state: 'lost', page: 'page-b', started, ...item }]);
            const texts = toast.text.mock.calls.map(([text]) => text);
            return { link: texts.includes('Regenerate'), changed: texts.some(text => text.includes('The chat has changed since')) };
        };
        script.chat.push(said('one'));
        const anchor = getMessageIdentity(script.chat[0]);

        expect(push('b1', { kind: 'append', index: 1, anchor })).toEqual({ link: true, changed: false });
        expect(push('b2', { kind: 'continue', index: 0, target: anchor })).toEqual({ link: true, changed: false });

        script.chat.push(said('unfinished', { gen_started: started }));
        expect(push('b3', { kind: 'append', index: 1, anchor })).toEqual({ link: false, changed: false });

        // The open page holds gen_started as a Date until the chat is saved and loaded again.
        script.chat[1] = said('unfinished', { gen_started: new Date(started) });
        expect(push('b3b', { kind: 'append', index: 1, anchor })).toEqual({ link: false, changed: false });

        script.chat[1] = said('two');
        expect(push('b4', { kind: 'append', index: 1, anchor })).toEqual({ link: false, changed: true });
        expect(push('b5', { kind: 'continue', index: 0, target: anchor })).toEqual({ link: false, changed: true });
    });

    test('tells about a lost reply when the unfinished message has a gen_started outside the range of a Date', () => {
        const said = (send_date, fields) => ({ name: 'Seraphina', is_user: false, send_date, mes: send_date, extra: {}, ...fields });
        script.chat.push(said('one'));
        script.chat.push(said('unfinished', { gen_started: 1e20 }));
        toast.text.mockClear();
        FakeEventSource.open[0].push([{
            id: 'b6'.repeat(16),
            state: 'lost',
            page: 'page-b',
            started: '2026-12-29T10:00:00.000Z',
            kind: 'append',
            index: 1,
            anchor: getMessageIdentity(script.chat[0]),
        }]);
        expect(toast.text.mock.calls.flat()).toContain('The server restarted while a reply for this chat was being written, so the reply was lost. The chat has changed since, so it cannot be regenerated in place.');
    });

    test('keeps the message about a lost reply while a reply runs, and clears it only when its Regenerate starts', () => {
        const said = (send_date) => ({ name: 'Seraphina', is_user: false, send_date, mes: send_date, extra: {} });
        script.chat.push({ name: 'Test User', is_user: true, send_date: 'sent one', mes: 'one', extra: {} }, said('two'));
        const message = {};
        globalThis.toastr.warning.mockReturnValueOnce(message);
        FakeEventSource.open[0].push([{ id: 'd1'.repeat(16), state: 'lost', kind: 'append', page: 'page-b', started: '', index: 2, anchor: getMessageIdentity(script.chat[1]) }]);

        script.isGenerating.mockReturnValue(true);
        toast.onClick({ stopPropagation: () => {} });
        expect(script.Generate).not.toHaveBeenCalled();
        expect(globalThis.toastr.clear).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenLastCalledWith('Wait for the current reply to finish, then regenerate');

        script.isGenerating.mockReturnValue(false);
        toast.onClick({ stopPropagation: () => {} });
        expect(script.Generate).toHaveBeenCalledWith('normal', { suppressUserMessage: true });
        expect(globalThis.toastr.clear.mock.calls).toEqual([[message, { force: true }]]);
    });

    test('refuses a lost reply while an edit of the message it would change is open, and keeps its message', () => {
        const said = (is_user, send_date) => ({ name: is_user ? 'Test User' : 'Seraphina', is_user, send_date, mes: send_date, extra: {} });
        script.chat.push(said(true, 'one'), said(false, 'two'));
        const message = {};
        globalThis.toastr.warning.mockReturnValueOnce(message);
        FakeEventSource.open[0].push([{ id: 'd2'.repeat(16), state: 'lost', kind: 'continue', page: 'page-b', started: '', index: 1, target: getMessageIdentity(script.chat[1]) }]);
        dom.editor = fakeEditor(1, 'edited text');

        toast.onClick({ stopPropagation: () => {} });
        expect(script.Generate).not.toHaveBeenCalled();
        expect(globalThis.toastr.clear).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenLastCalledWith('Finish the edit before starting a generation.', 'You cannot continue the message you are editing.');

        FakeEventSource.open[0].push([{ id: 'd3'.repeat(16), state: 'lost', kind: 'append', page: 'page-b', started: '', index: 2, anchor: getMessageIdentity(script.chat[1]) }]);
        toast.onClick({ stopPropagation: () => {} });
        expect(script.Generate).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenLastCalledWith('Finish the edit before starting a generation.', 'You cannot regenerate the message you are editing.');
    });

    test('replaces the message about a lost reply when the chat changed after it was shown', () => {
        const said = (send_date) => ({ name: 'Seraphina', is_user: false, send_date, mes: send_date, extra: {} });
        script.chat.push(said('one'));
        const first = {};
        globalThis.toastr.warning.mockReturnValueOnce(first);
        FakeEventSource.open[0].push([{ id: 'd4'.repeat(16), state: 'lost', kind: 'append', page: 'page-b', started: '', index: 1, anchor: getMessageIdentity(script.chat[0]) }]);
        script.chat[0] = said('changed');
        toast.text.mockClear();

        toast.onClick({ stopPropagation: () => {} });
        expect(script.Generate).not.toHaveBeenCalled();
        expect(globalThis.toastr.clear.mock.calls).toEqual([[first, { force: true }]]);
        expect(toast.text.mock.calls.flat()).toContain('The server restarted while a reply for this chat was being written, so the reply was lost. The chat has changed since, so it cannot be regenerated in place.');
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);
    });

    test('reopens a message edit that the reload for a server-written reply closed', async () => {
        script.chat.push({ name: 'Seraphina', is_user: false, send_date: '2026-10-03T09:00:00.000Z', mes: 'Greetings.', extra: {} });
        dom.editor = fakeEditor(0, 'Greetings, traveller');
        script.reloadCurrentChat.mockImplementationOnce(async () => {
            dom.editor = null;
            // The server appended its reply after the message being edited.
            script.chat.push({ name: 'Seraphina', is_user: false, send_date: '2026-10-03T10:00:30.000Z', mes: 'The forest stirs.', extra: {} });
            scriptEvents.emit(CHAT_CHANGED);
        });

        FakeEventSource.open[0].push([{ id: 'a2'.repeat(16), state: 'committed', kind: 'append', page: 'page-b' }]);
        await settle();

        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
        expect(script.setEditedMessageId).toHaveBeenCalledWith(undefined);
        expect(script.messageEdit).toHaveBeenCalledWith(0);
        expect(dom.editor.value).toBe('Greetings, traveller');
    });

    test('leaves the edit closed when the server-written reply changed the message being edited', async () => {
        script.chat.push({ name: 'Seraphina', is_user: false, send_date: '2026-10-03T09:00:00.000Z', mes: 'The forest', extra: {} });
        dom.editor = fakeEditor(0, 'The meadow');
        script.reloadCurrentChat.mockImplementationOnce(async () => {
            dom.editor = null;
            // A continue written by the server gives the message a new send date.
            script.chat[0] = { ...script.chat[0], send_date: '2026-10-03T10:00:30.000Z', mes: 'The forest stirs.' };
            scriptEvents.emit(CHAT_CHANGED);
        });

        FakeEventSource.open[0].push([{ id: 'a3'.repeat(16), state: 'committed', kind: 'continue', page: 'page-b' }]);
        await settle();

        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
        expect(script.setEditedMessageId).toHaveBeenCalledWith(undefined);
        expect(script.messageEdit).not.toHaveBeenCalled();
    });
});
