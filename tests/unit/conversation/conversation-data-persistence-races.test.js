/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));

if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
}
globalThis.CSS ??= { escape: value => String(value).replace(/(["\\])/g, '\\$1') };

const flushMicrotasks = async (turns = 10) => {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve();
    }
};

function createManualClock(start = Date.UTC(2026, 6, 1, 12, 0, 0)) {
    let time = start;
    let nextId = 1;
    const timers = new Map();
    return {
        now: () => time,
        setTimer(callback, delay) {
            const id = nextId++;
            timers.set(id, { callback, at: time + delay });
            return id;
        },
        clearTimer(id) {
            timers.delete(id);
        },
        async advance(ms) {
            const end = time + ms;
            for (;;) {
                const due = [...timers.entries()]
                    .filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
                if (!due) {
                    break;
                }
                const [id, timer] = due;
                timers.delete(id);
                time = Math.max(time, timer.at);
                timer.callback();
                await flushMicrotasks();
            }
            time = end;
        },
    };
}

function setMatchMedia(matcher) {
    window.matchMedia = jest.fn(query => ({
        matches: Boolean(matcher(query)),
        media: query,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
    }));
}

function setMaxTouchPoints(value) {
    Object.defineProperty(window.navigator, 'maxTouchPoints', {
        configurable: true,
        value,
    });
}

function setUserActivation(isActive) {
    Object.defineProperty(window.navigator, 'userActivation', {
        configurable: true,
        value: isActive === undefined ? undefined : { isActive },
    });
}

// Mock only external dependencies so every Conversation Mode module under test runs unmocked.

const mockEnv = {
    characters: [],
    chat: [],
    groups: [],
    extensionSettings: {},
    isTemporary: false,
    dataInstance: null,
    activeDialogThrow: false,
    failUserFooter: false,
    popoverSurfaces: [],
    dialogHandles: [],
    lastDialogResolveClosed: null,
    lastActionMenuOptions: null,
    scheduledTimeouts: [],
};

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const {
    conversationState,
    groupAsideBusyKeys,
    groupAsideLastSent,
    sendQueue,
} = await import(pub('scripts/sillybunny-conversation/state.js'));

function makeConversation(overrides = {}) {
    return {
        id: 'conv_direct_alice',
        kind: 'direct',
        personaId: 'persona.png',
        characters: ['alice.png'],
        extras: [],
        name: 'Alice',
        description: '',
        avatar: '',
        favorite: false,
        activeChatId: 'main',
        createdAt: 100,
        updatedAt: 100,
        chats: [{
            id: 'main',
            name: 'Main',
            createdAt: 100,
            readThrough: '',
            messageCount: 2,
            lastMessageAt: 200,
            preview: 'hi',
            unread: 0,
            lastMessageRole: 'character',
            hasUserMessage: true,
        }],
        reminders: [{ id: 'rem_1', chatId: 'main', text: 'check in', triggerAt: 5000, fired: false }],
        settings: {},
        ...overrides,
    };
}

function makeChatRecords(messages = [
    { id: 'm1', role: 'user', name: 'Devon', mes: 'hello', created_at: 1000, extra: {} },
    { id: 'm2', role: 'character', name: 'Alice', mes: 'hi', created_at: 2000, extra: {} },
]) {
    return [{ chat_metadata: { integrity: 'slug-1' }, user_name: 'Devon', character_name: 'Alice' }, ...messages];
}

async function seedData(conversations, customFetch = null) {
    const clock = createManualClock();
    const data = createConversationData({
        fetchJson: async (path, body, options) => {
            if (customFetch) {
                const handled = await customFetch(path, body, options);
                if (handled !== undefined) {
                    return handled;
                }
            }
            if (path === '/list') return { status: 200, json: { conversations } };
            if (path === '/characters/get') return { status: 200, json: { version: 1, characters: {} } };
            if (path === '/chat/get') return { status: 200, json: { chat: makeChatRecords() } };
            if (path === '/chat/save') return { status: 200, json: { integrity: 'slug-2' } };
            if (path === '/update') return { status: 200, json: { conversation: conversations[0] } };
            if (path === '/delete') return { status: 200, json: {} };
            return { status: 200, json: {} };
        },
        now: clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        random: () => 'abc123',
        isSettingsStale: () => false,
        reloadPage: () => false,
    });
    mockEnv.dataInstance = data;
    await data.start();
    return { data, clock };
}

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    setMatchMedia(() => false);
    setMaxTouchPoints(0);
    setUserActivation(undefined);
    mockEnv.characters.splice(0, mockEnv.characters.length,
        { avatar: 'alice.png', name: 'Alice' },
        { avatar: 'bob.png', name: 'Bob' },
    );
    mockEnv.chat.length = 0;
    mockEnv.groups.length = 0;
    for (const key of Object.keys(mockEnv.extensionSettings)) {
        delete mockEnv.extensionSettings[key];
    }
    mockEnv.isTemporary = false;
    mockEnv.activeDialogThrow = false;
    mockEnv.failUserFooter = false;
    mockEnv.popoverSurfaces.length = 0;
    mockEnv.dialogHandles.length = 0;
    mockEnv.lastDialogResolveClosed = null;
    mockEnv.lastActionMenuOptions = null;
    mockEnv.scheduledTimeouts.length = 0;
    sendQueue.length = 0;
    groupAsideBusyKeys.clear();
    groupAsideLastSent.clear();
    window.dispatchEvent(new Event('pagehide'));
    Object.assign(conversationState, {
        autoWorkerBusy: false,
        conversationReplyBusy: false,
        conversationWorkspaceOpen: false,
        conversationSelectedAvatar: null,
        conversationSelectedGroupId: null,
        conversationSearchOpen: false,
        conversationTimelineSearchQuery: '',
        lastRenderedAvatar: null,
        lastRenderedConversationKey: '',
        lastRenderedMessageCount: 0,
        lastTimelineFingerprint: '',
        sendQueueProcessing: false,
        sendQueueNeedsProcessing: false,
        timelineBottomScrollPending: false,
    });
    globalThis.toastr = {
        warning: jest.fn(() => ({ id: 'toast-1' })),
        error: jest.fn(),
        info: jest.fn(),
        success: jest.fn(),
        clear: jest.fn(),
    };
});

afterEach(() => {
    mockEnv.dataInstance?.destroy();
    mockEnv.dataInstance = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const { surface } of [...mockEnv.popoverSurfaces]) {
        surface.close();
    }
    delete globalThis.toastr;
});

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
