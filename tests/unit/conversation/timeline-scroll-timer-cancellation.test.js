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

const openPopover = jest.fn((options) => {
    document.body.append(options.content);
    let open = true;
    const surface = {
        close: jest.fn(() => {
            if (open) {
                open = false;
                options.content.remove();
                options.onClose?.();
            }
        }),
        get isOpen() {
            return open;
        },
    };
    mockEnv.popoverSurfaces.push({ options, surface });
    return surface;
});
const openActionMenu = jest.fn((options) => {
    mockEnv.lastActionMenuOptions = options;
});
const closeActionMenu = jest.fn();
const generateConversationReply = jest.fn(async () => 'Mock reply');
const generateConversationRaw = jest.fn(async () => 'Mock summary');
const postCharacterReply = jest.fn(async text => text);
const postMemberConversationReply = jest.fn(async () => true);
const reportConversationGenerationError = jest.fn();
const generateConversationImage = jest.fn(async () => '/user/images/selfie.png');

await jest.unstable_mockModule(pub('script.js'), () => ({
    characters: mockEnv.characters,
    chat: mockEnv.chat,
    default_user_avatar: 'default.png',
    getMobileThumbnailUrl: (_type, file) => `/thumb/${file || 'none'}`,
    getThumbnailUrl: (_type, file) => `/thumb/${file || 'none'}`,
    is_send_press: false,
    messageFormatting: value => String(value || ''),
    name1: 'Devon',
    online_status: 'Connected',
    saveSettingsDebounced: jest.fn(),
    this_chid: undefined,
}));
await jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({
    groups: mockEnv.groups,
    selected_group: 'rp_group_42',
}));
await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({
    extension_settings: mockEnv.extensionSettings,
}));
await jest.unstable_mockModule(pub('scripts/personas.js'), () => ({
    user_avatar: 'persona.png',
    normalizePersonaAppendixSelections: () => [],
    setUserAvatar: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/power-user.js'), () => ({
    power_user: { persona_description: '' },
    playMessageSound: jest.fn(),
    fuzzySearchCharacters: () => [],
    fuzzySearchGroups: () => [],
    fuzzySearchPersonas: () => [],
    fuzzySearchTags: () => [],
    fuzzySearchWorldInfo: () => [],
}));
await jest.unstable_mockModule(pub('scripts/RossAscends-mods.js'), () => ({
    getMessageTimeStamp: () => '2026-07-01',
    shouldSendOnEnter: () => true,
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-action-menu.js'), () => ({
    openPopover,
    openActionMenu,
    closeActionMenu,
    positionPopover: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/generation.js'), () => ({
    generateConversationReply,
    generateConversationRaw,
    postCharacterReply,
    postMemberConversationReply,
    reportConversationGenerationError,
    editConversationMessage: jest.fn(),
    commitCharacterReplyCommands: jest.fn(),
    extractCharacterReplyCommands: jest.fn(v => ({ text: v, selfieRequests: [] })),
    generateSelfieFromContext: jest.fn(),
    getCharacterReplyCommandMetadata: () => null,
    getConversationErrorDetail: err => String(err?.message || err || ''),
    getConversationReplySpeakers: () => [],
    normalizeConversationOutputText: v => String(v || ''),
    splitMemberChatroomMessages: () => [],
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/media.js'), () => ({
    buildCharacterImagePrompt: (_tpl, scene, avatar) => `${avatar}:${scene}`,
    generateConversationImage,
    getCharacterAuthorNote: () => '',
    getCharacterForAvatar: avatar => mockEnv.characters.find(c => c.avatar === avatar) || null,
    getCharacterImageDetails: () => null,
    getCharacterIndexForAvatar: avatar => mockEnv.characters.findIndex(c => c.avatar === avatar),
    getConversationDisplayName: avatar => avatar,
    getConversationMemberAvatars: () => [],
    getConversationParticipants: () => [],
    getEffectiveConversationStatus: () => 'online',
    getParticipantNamesForDisplay: () => [],
    renderConversationParticipantStack: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/message-menu.js'), () => ({
    initializeConversationMessageMenu: jest.fn(),
    openConversationMessageMenuAt: jest.fn(),
    registerMessageMenuReactions: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/world-info.js'), () => ({
    getConversationWorldInfo: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/dialogs.js'), () => ({
    confirmConversationAction: jest.fn(async () => false),
    promptConversationText: jest.fn(async () => null),
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const { renderConversationTimeline } = await import(pub('scripts/sillybunny-conversation/timeline-render.js'));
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

describe('scroll timer cancellation', () => {
    test('timeline-render cancels 75ms/250ms bottom-scroll timers immediately on user wheel/touchstart/pointerdown', async () => {
        const { data } = await seedData([makeConversation()]);
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });
        jest.useFakeTimers();

        conversationState.conversationWorkspaceOpen = true;
        conversationState.conversationSelectedAvatar = 'alice.png';

        for (const cancelEvent of ['wheel', 'touchstart', 'pointerdown']) {
            document.body.replaceChildren();
            const timeline = document.createElement('div');
            timeline.id = 'sb_conversation_timeline';
            Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1200 });
            Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 400 });
            timeline.scrollTop = 0;
            document.body.append(timeline);

            conversationState.lastTimelineFingerprint = '';
            conversationState.lastRenderedConversationKey = '';
            conversationState.lastRenderedAvatar = null;
            conversationState.lastRenderedMessageCount = 0;

            renderConversationTimeline();
            expect(timeline.scrollTop).toBe(800);

            timeline.scrollTop = 200;
            timeline.dispatchEvent(new Event(cancelEvent, { bubbles: true }));
            jest.advanceTimersByTime(300);
            expect(timeline.scrollTop).toBe(200);
        }
    });
});
