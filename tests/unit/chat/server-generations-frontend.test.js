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
    deleteLastMessage: jest.fn(),
    Generate: jest.fn(),
    online_status: 'Valid',
    setSendButtonState: jest.fn(),
    event_types: { CHAT_CHANGED, APP_READY: 'app_ready', CHAT_DELETED: 'chat_deleted', CHAT_RENAMED: 'chat_renamed', GROUP_CHAT_DELETED: 'group_chat_deleted', MESSAGE_DELETED: 'message_deleted', MESSAGE_SENT: 'message_sent', MESSAGE_SWIPED: 'message_swiped', MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered' },
    eventSource: { on: (name, handler) => scriptEvents.on(name, handler), once: (name, handler) => scriptEvents.once(name, handler), emit: jest.fn(async () => {}) },
    getCurrentChatId: () => 'Seraphina - chat',
    getGeneratingApi: () => 'openai',
    getGeneratingModel: () => 'gpt-test',
    getRequestHeaders: () => ({}),
    getThumbnailUrl: () => '',
    isGenerating: script.isGenerating,
    isGenerationRunActive: script.isGenerationRunActive,
    main_api: 'openai',
    messageEdit: script.messageEdit,
    openCharacterChat: jest.fn(),
    selectCharacterById: jest.fn(),
    name2: 'Seraphina',
    reloadCurrentChat: script.reloadCurrentChat,
    saveChatConditional: jest.fn(async () => true),
    setEditedMessageId: script.setEditedMessageId,
    swipe: jest.fn(),
    this_chid: 0,
    updateMessageBlock: jest.fn(async () => {}),
    updateMessageTokenAccounting: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    getGroupRoundRemaining: () => [],
    group_generation_id: null,
    groups: [],
    openGroupById: jest.fn(),
    openGroupChat: jest.fn(),
    findGroupSpeakers: avatars => avatars,
    resumeGroupRound: jest.fn(async () => {}),
    selected_group: null,
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const raiseNotice = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-request-errors.js', () => ({ describeFailedReply: jest.fn(), followNotificationStore: jest.fn(), hasNotice: () => false, raiseNotice, settleNotices: jest.fn(), withdrawNotice: jest.fn(), withdrawNotices: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({ notifyNotConnected: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave: async () => true }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-temporary-chat.js', () => ({ leaveTemporaryChat: async () => true }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-toast-motion.js', () => ({ notificationStore: {} }));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ trimSpaces: text => text.trim() }));
await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ getCurrentReasoningEffort: () => null }));
await jest.unstable_mockModule('../../../public/scripts/reasoning.js', () => ({
    parseAutoReasoningFromString: () => null,
    parseReasoningInSwipes: () => {},
}));

const resumable = {
    activeIds: [],
    /** @type {string[]} */
    leftReplies: [],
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
    getLeftReplies: () => resumable.leftReplies,
    forgetLeftReply: (id) => { resumable.leftReplies = resumable.leftReplies.filter(reply => reply.id !== id); },
}));
const showServerNotification = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-server-notifications.js', () => ({ showServerNotification }));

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
const toast = { append: () => toast, text: () => toast, on: (_event, listener) => { toast.press = () => listener({ stopPropagation() {} }); return toast; } };
globalThis.$ = () => toast;
globalThis.toastr = { info: jest.fn(() => ({})), warning: jest.fn(() => ({})), error: jest.fn(() => ({})), clear: jest.fn() };
globalThis.fetch = jest.fn(async () => new Response(null, { status: 204 }));

const { createGenerationCommitPlan, initServerGenerations } = await import('../../../public/scripts/server-generations.js');
const { isTokenForThisPage } = await import('../../../public/scripts/csrf-token-refresh.js');
isTokenForThisPage({ handle: 'alice' });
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
        expect(FakeEventSource.open[0].url).toContain(`page=${PAGE_ID}&account=alice`);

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

    test('stops the reply that is being written now, also when another one was first', async () => {
        const reply = (id, state) => ({ id, state, page: 'another-page' });
        FakeEventSource.open[0].push([reply('first', 'running')]);
        await settle();
        FakeEventSource.open[0].push([reply('first', 'running'), reply('second', 'running')]);
        FakeEventSource.open[0].push([reply('second', 'running')]);
        await settle();
        globalThis.fetch.mockClear();
        toast.press();
        const cancelled = globalThis.fetch.mock.calls.filter(([url]) => String(url).includes('cancel')).map(([, { body }]) => JSON.parse(body).id);
        expect(cancelled).toEqual(['second']);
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
        expect(raiseNotice).not.toHaveBeenCalled();
        expect(acknowledged()).toEqual([failed.id]);

        resumable.activeIds = [];
        FakeEventSource.open[0].push([lost]);
        expect(raiseNotice).toHaveBeenCalledTimes(1);
        expect(acknowledged()).toEqual([failed.id, lost.id]);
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
        expect(raiseNotice).toHaveBeenCalledTimes(1);
        expect(raiseNotice.mock.calls[0][1]).toMatchObject({
            title: 'Your message edit in “Seraphina - chat” was closed',
            text: 'A new reply replaced the message before your edit was saved',
            critical: true,
            button: { label: 'Show Text' },
        });
    });

    test('says nothing of a closed edit in which nothing was changed', async () => {
        script.chat.push({ name: 'Seraphina', is_user: false, send_date: '2026-10-03T09:00:00.000Z', mes: 'The forest', extra: {} });
        dom.editor = fakeEditor(0, 'The forest');
        script.reloadCurrentChat.mockImplementationOnce(async () => {
            dom.editor = null;
            script.chat[0] = { ...script.chat[0], send_date: '2026-10-03T10:00:30.000Z', mes: 'The forest stirs.' };
            scriptEvents.emit(CHAT_CHANGED);
        });

        FakeEventSource.open[0].push([{ id: 'a4'.repeat(16), state: 'committed', kind: 'continue', page: 'page-b' }]);
        await settle();

        expect(script.reloadCurrentChat).toHaveBeenCalledTimes(1);
        expect(raiseNotice).not.toHaveBeenCalled();
    });
});

describe('a reply that the page before this one left to the server', () => {
    const answers = [];
    const asked = () => globalThis.fetch.mock.calls.filter(([url]) => url.endsWith('/outcome')).map(([, init]) => JSON.parse(init.body).id);

    beforeEach(() => {
        jest.useFakeTimers();
        answers.length = 0;
        showServerNotification.mockClear();
        globalThis.fetch.mockClear();
        globalThis.fetch.mockImplementation(async (url) => {
            const answer = url.endsWith('/outcome') ? answers.shift() : new Response(null, { status: 204 });
            if (answer instanceof Error) throw answer;
            return answer;
        });
    });

    afterEach(() => {
        jest.useRealTimers();
        globalThis.fetch.mockImplementation(async () => new Response(null, { status: 204 }));
    });

    /** Starts the app again, as a reload does. The listeners of the first start stay, so the ready event runs once here. */
    async function start(ids) {
        scriptEvents.removeAllListeners('app_ready');
        const { initServerGenerations: init } = await import('../../../public/scripts/server-generations.js');
        init();
        resumable.leftReplies = ids.map(id => ({ id, until: Date.now() + 60 * 60_000 }));
        scriptEvents.emit('app_ready');
    }

    test('shows its banner when it is done, and the page then stops asking', async () => {
        const notification = { id: 'n1', kind: 'reply-ready', values: {} };
        answers.push(Response.json({ isRunning: true, notification: null }), new Error('offline'), new Response(null, { status: 502 }), Response.json({ isRunning: false, notification }));
        await start(['left-reply']);
        await jest.advanceTimersByTimeAsync(60_000);

        expect(asked()).toEqual(Array(4).fill('left-reply'));
        expect(resumable.leftReplies).toEqual([]);
        expect(showServerNotification.mock.calls).toEqual([[notification, { banner: true }]]);
    });

    test('is still there for the next reload while it runs, and while the account is signed out', async () => {
        answers.push(Response.json({ isRunning: true, notification: null }), new Response(null, { status: 403 }));
        await start(['left-reply']);
        await jest.advanceTimersByTimeAsync(11_000);

        expect(asked()).toHaveLength(2);
        expect(resumable.leftReplies).toHaveLength(1);
    });

    test.each([
        ['was written into a chat that is open', () => Response.json({ isRunning: false, notification: null })],
        ['is not known to the server any more', () => new Response(null, { status: 404 })],
    ])('shows nothing when it %s', async (_name, answer) => {
        answers.push(answer());
        await start(['left-reply']);
        await jest.advanceTimersByTimeAsync(60_000);

        expect(asked()).toHaveLength(1);
        expect(showServerNotification).not.toHaveBeenCalled();
    });

    test('is asked about by nobody when the page left none', async () => {
        await start([]);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(asked()).toEqual([]);
    });
});
