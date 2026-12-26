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

const flushMacrotask = () => new Promise(resolve => setTimeout(resolve, 0));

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

const conversationDataProxy = new Proxy({}, {
    get(_target, prop) {
        if (mockEnv.dataInstance && prop in mockEnv.dataInstance) {
            return mockEnv.dataInstance[prop];
        }
        if (prop === 'onRemoval' || prop === 'subscribe' || prop === 'onChatRead' || prop === 'onLoad') {
            return () => () => {};
        }
        if (prop === 'list') {
            return () => [];
        }
        if (prop === 'characterState') {
            return () => ({});
        }
        return () => null;
    },
});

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
const appendConversationMessage = jest.fn(async () => ({ id: 'img-1' }));
const selectRowDestroy = jest.fn();
const createSelectRow = jest.fn(({ select }) => {
    const row = document.createElement('div');
    row.append(select);
    return { row, destroy: selectRowDestroy };
});
const openDialog = jest.fn((options) => {
    if (mockEnv.activeDialogThrow) {
        throw new Error('dialog open failed');
    }
    const surface = document.createElement('div');
    const body = document.createElement('div');
    if (options?.content) {
        body.append(options.content);
    }
    const closed = new Promise((resolve) => {
        mockEnv.lastDialogResolveClosed = resolve;
    });
    return {
        surface,
        body,
        isOpen: true,
        setTitle: jest.fn(),
        setSubtitle: jest.fn(),
        close: jest.fn(),
        forceClose: jest.fn(),
        closed,
        push: jest.fn((pushOptions) => {
            let resolvePageClosed;
            const pageClosed = new Promise((resolve) => {
                resolvePageClosed = resolve;
            });
            const pageBody = document.createElement('div');
            if (pushOptions?.content) {
                pageBody.append(pushOptions.content);
            }
            const handle = {
                page: document.createElement('div'),
                body: pageBody,
                header: document.createElement('div'),
                headerStart: document.createElement('div'),
                headerEnd: document.createElement('div'),
                titleNode: document.createElement('div'),
                closeButton: document.createElement('button'),
                search: null,
                canClose: pushOptions?.canClose,
                closed: pageClosed,
                close: jest.fn(() => resolvePageClosed({ response: 'close' })),
                forceClose: jest.fn(),
                setResponseEnabled: jest.fn(),
                setTitle: jest.fn(),
                resolveClose: payload => resolvePageClosed(payload),
            };
            mockEnv.dialogHandles.push(handle);
            return handle;
        }),
    };
});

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
await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
    debounce: fn => fn,
    flashHighlight: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/world-info.js'), () => ({
    world_names: [],
}));
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (values[index] ?? ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-action-menu.js'), () => ({
    openPopover,
    openActionMenu,
    closeActionMenu,
    positionPopover: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
    confirmMessageDeletion: jest.fn(async () => false),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-connection-notices.js'), () => ({
    notifyNotConnected: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
    createIconButton: jest.fn(() => document.createElement('button')),
    openDialog,
    openAlert: jest.fn(async () => 'cancel'),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/select-row.js'), () => ({
    createSelectRow,
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-data-browser.js'), () => ({
    conversationData: conversationDataProxy,
    downloadConversationChat: jest.fn(),
    installConversationDataHooks: jest.fn(),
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
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/reply-finalizer-browser.js'), () => ({
    acknowledgeGenerations: jest.fn(),
    finalizePendingReplies: jest.fn(async () => []),
    installReplyFinalizer: jest.fn(),
    wasReplyLanded: () => false,
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/styles.js'), () => ({
    ensureDetailsStyles: jest.fn(async () => undefined),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/character-picker-options.js'), () => ({
    getCharacterPickerOptions: () => ({ items: [] }),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/bulk-actions.js'), () => ({
    deleteChats: jest.fn(async () => true),
    downloadAttachmentsArchive: jest.fn(async () => true),
    exportChatsArchive: jest.fn(async () => true),
    removeAttachmentsFromChat: jest.fn(async () => true),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/actions.js'), () => ({
    addMembersTo: jest.fn(async () => ({ switched: false })),
    identityOf: view => ({ avatar: view.characters[0], groupId: view.kind === 'group' ? view.id : '' }),
    openCharacterEditor: jest.fn(async () => undefined),
    openConversation: jest.fn(async () => true),
    openDirectConversationWith: jest.fn(async () => true),
    showMessageInTimeline: jest.fn(async () => undefined),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/pickers.js'), () => ({
    editUserPersonaStatus: jest.fn(),
    hideConversationPickers: jest.fn(),
    renderConversationPersonaPicker: jest.fn(),
    toggleStartDirectConversationPicker: jest.fn(),
    toggleConversationGroupPicker: jest.fn(),
    togglePersonaPicker: jest.fn(),
    toggleUserStatusPicker: jest.fn(),
    updateUserFooter: jest.fn(() => {
        if (mockEnv.failUserFooter) {
            throw new Error('footer update failed');
        }
    }),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-list-controls.js'), () => ({
    bindConversationListControls: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-folders-browser.js'), () => ({
    conversationFolders: { load: jest.fn(), subscribe: jest.fn() },
    installConversationFoldersHooks: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/selection.js'), () => ({
    enterConversationSelection: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/world-info.js'), () => ({
    getConversationWorldInfo: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/dialogs.js'), () => ({
    confirmConversationAction: jest.fn(async () => false),
    promptConversationText: jest.fn(async () => null),
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const { sendAutomaticMessage } = await import(pub('scripts/sillybunny-conversation/auto-engine.js'));
const { processSendQueue } = await import(pub('scripts/sillybunny-conversation/send-queue.js'));
const {
    buildConversationSystemPrompt,
} = await import(pub('scripts/sillybunny-conversation/prompt.js'));
const { scheduleConversationMemorySummary } = await import(pub('scripts/sillybunny-conversation/memory-summary.js'));
const { showLostReplyNotice } = await import(pub('scripts/sillybunny-conversation/reply-events-browser.js'));
const { bindReactionChips } = await import(pub('scripts/sillybunny-conversation/reactions-ui.js'));
const detailsWindow = await import(pub('scripts/sillybunny-conversation/details/window.js'));
const { buildPreferences } = await import(pub('scripts/sillybunny-conversation/details/pages/preferences.js'));
const {
    conversationState,
    groupAsideBusyKeys,
    groupAsideLastSent,
    memorySummaryTimers,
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

describe('secondary leaks and missing guards', () => {
    test('auto-engine re-validates target after awaiting generateConversationImage before attaching spontaneous selfie', async () => {
        const { data } = await seedData([makeConversation()]);
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });

        let resolveImage;
        generateConversationImage.mockImplementationOnce(() => new Promise((resolve) => {
            resolveImage = resolve;
        }));

        const sending = sendAutomaticMessage({
            origin: 'auto',
            anchorAvatar: 'alice.png',
            speaker: { avatar: 'alice.png', name: 'Alice' },
            chatId: 'main',
            directive: 'say hi',
            token: 'tok-spontaneous',
            settings: { image_gen_enabled: true, spontaneous_selfies: true },
            spontaneousImage: true,
        });

        await flushMicrotasks();
        expect(generateConversationImage).toHaveBeenCalledTimes(1);

        await data.deleteConversation('conv_direct_alice');
        resolveImage('/user/images/selfie.png');

        await expect(sending).resolves.toBe('posted');
        expect(appendConversationMessage).not.toHaveBeenCalled();
    });

    test('details/window guards indexOf !== -1 before splicing pages so a late close cannot evict a live page', async () => {
        await seedData([makeConversation()]);
        await detailsWindow.openConversationDetails('conv_direct_alice', { page: 'media' });
        expect(mockEnv.dialogHandles).toHaveLength(1);
        const staleHandle = mockEnv.dialogHandles[0];
        const dialogBody = openDialog.mock.results.at(-1).value.body;

        mockEnv.lastDialogResolveClosed();
        await flushMicrotasks();
        const clickNavButton = (label) => {
            const button = [...dialogBody.querySelectorAll('button')].find(node => node.textContent?.includes(label));
            expect(button).toBeDefined();
            button.click();
        };
        clickNavButton('Chats');
        expect(mockEnv.dialogHandles).toHaveLength(2);
        const liveChatsHandle = mockEnv.dialogHandles[1];

        // Enter selection mode so pushing the next page proves liveChatsHandle stayed in current.pages via leaveSelection.
        liveChatsHandle.headerEnd.querySelector('button').click();
        expect(liveChatsHandle.canClose('escape')).toBe(false);

        staleHandle.resolveClose({ response: 'close' });
        await flushMicrotasks();

        clickNavButton('Files');
        expect(mockEnv.dialogHandles).toHaveLength(3);
        expect(liveChatsHandle.canClose('escape')).toBe(true);
    });

    test('details/pages/preferences disposes createSelectRow handle on unmount and catches refreshUserFooter failures', async () => {
        await seedData([makeConversation()]);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const spec = buildPreferences({ nav: { push: jest.fn() } });

        expect(typeof spec.dispose).toBe('function');
        spec.dispose();
        expect(selectRowDestroy).toHaveBeenCalledTimes(1);

        mockEnv.failUserFooter = true;
        const statusEntry = spec.content.querySelector('[data-sb-editor-field="persona-status-message"] input');
        statusEntry.value = 'busy';
        statusEntry.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMacrotask();
        await flushMicrotasks();
        expect(warn).toHaveBeenCalled();
    });

    test('prompt replaces all {{char}} and {{user}} occurrences in authors_note and clears pending memory summary timers on removal and teardown', async () => {
        const { data } = await seedData([makeConversation()]);
        jest.useFakeTimers();

        const systemPrompt = buildConversationSystemPrompt({
            authors_note: '{{char}} teases {{user}} while {{char}} texts {{user}} again.',
        }, 'alice.png');
        expect(systemPrompt).toContain('Alice teases Devon while Alice texts Devon again.');
        expect(systemPrompt).not.toContain('{{char}}');
        expect(systemPrompt).not.toContain('{{user}}');

        scheduleConversationMemorySummary('alice.png', { chatId: 'main' });
        expect(memorySummaryTimers.size).toBe(1);
        await data.deleteConversation('conv_direct_alice');
        expect(memorySummaryTimers.size).toBe(0);

        await seedData([makeConversation()]);
        scheduleConversationMemorySummary('alice.png', { chatId: 'main' });
        expect(memorySummaryTimers.size).toBe(1);
        window.dispatchEvent(new Event('pagehide'));
        expect(memorySummaryTimers.size).toBe(0);
        jest.advanceTimersByTime(5000);
        expect(generateConversationRaw).not.toHaveBeenCalled();
    });

    test('send-queue tracks and clears its retry timer on teardown so it does not outlive pagehide', async () => {
        jest.useFakeTimers();
        sendQueue.push({ avatar: 'alice.png', chatId: 'main', coalesced: true });
        const processItem = jest.fn(async () => 'retry');
        const waitForRoleplay = jest.fn(async () => false);

        const firstRun = processSendQueue({ processItem, waitForRoleplay });
        await jest.advanceTimersByTimeAsync(0);
        await firstRun;
        expect(jest.getTimerCount()).toBe(1);

        window.dispatchEvent(new Event('pagehide'));
        expect(jest.getTimerCount()).toBe(0);

        const secondRun = processSendQueue({ processItem, waitForRoleplay });
        await jest.advanceTimersByTimeAsync(0);
        await secondRun;
        expect(jest.getTimerCount()).toBe(1);
        window.dispatchEvent(new Event('pagehide'));
        expect(jest.getTimerCount()).toBe(0);
    });

    test('reply-events-browser avoids javascript:void(0) while preserving Regenerate link behavior', () => {
        const regenerate = jest.fn();
        showLostReplyNotice({ item: {}, regenerate });

        const [content] = globalThis.toastr.warning.mock.calls[0];
        const link = content.querySelector('a');
        expect(link).not.toBeNull();
        expect(link.getAttribute('href')).toBe('#');
        expect(link.getAttribute('href')).not.toMatch(/javascript:/i);

        const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(clickEvent);
        expect(clickEvent.defaultPrevented).toBe(true);
        expect(globalThis.toastr.clear).toHaveBeenCalledWith({ id: 'toast-1' }, { force: true });
        expect(regenerate).toHaveBeenCalledTimes(1);
    });

    test('reactions-ui bindReactionChips is idempotent and teardown unbinds listeners cleanly', async () => {
        const { data } = await seedData([makeConversation()], async (path) => {
            if (path === '/chat/get') {
                return {
                    status: 200,
                    json: {
                        chat: makeChatRecords([{
                            id: 'm1',
                            role: 'character',
                            name: 'Alice',
                            mes: 'hi',
                            extra: { conversation_reactions: [{ emoji: '🔥', by: 'user', at: 1 }] },
                        }]),
                    },
                };
            }
            return undefined;
        });
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });
        conversationState.conversationWorkspaceOpen = true;
        conversationState.conversationSelectedAvatar = 'alice.png';

        const unbind1 = bindReactionChips();
        const unbind2 = bindReactionChips();
        expect(unbind2).toBe(unbind1);

        const chip = document.createElement('button');
        chip.className = 'sb-conversation-message-reaction-chip';
        chip.dataset.messageId = 'm1';
        chip.dataset.reaction = '🔥';
        document.body.append(chip);

        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(openPopover).toHaveBeenCalledTimes(1);

        unbind1();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(openPopover).toHaveBeenCalledTimes(1);
    });
});
