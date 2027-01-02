/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

let currentAvatar = 'char.png';
let currentPersonaId = 'persona-a.png';
const stores = new Map();
const extractCharacterReplyCommands = jest.fn(rawText => ({ text: String(rawText || '').trim(), selfieRequests: [] }));
const generateConversationRaw = jest.fn();
const saveConversationMessages = jest.fn();
const commitCharacterReplyCommands = jest.fn();
const buildConversationPromptMessages = jest.fn(async () => []);
const buildConversationSystemPrompt = jest.fn(() => '');
const worldInfo = { before: 'Lore before.', after: '', authorsNoteBefore: '', authorsNoteAfter: '', depth: [] };
const getConversationWorldInfo = jest.fn(async () => worldInfo);

function storeKey(personaId, avatar, groupId = '') {
    return [personaId, avatar, groupId].join('|');
}

function getStore(avatar, groupId, personaId) {
    return stores.get(storeKey(personaId, avatar, groupId)) || null;
}

await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2, INPUT: 3 },
    Popup: class Popup {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/dialogs.js', () => ({
    confirmConversationAction: jest.fn(async () => false),
    promptConversationText: jest.fn(async () => null),
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [{ avatar: 'char.png', name: 'Aster' }],
    default_user_avatar: 'default.png',
    getThumbnailUrl: () => '',
    messageFormatting: value => value,
    name1: 'User',
}));
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({ user_avatar: 'persona-a.png' }));
// The settings pane is built from the shared rows, which load the motion helpers and need a browser; no test here builds it.
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/rows.js', () => ({
    createButtonRow: jest.fn(),
    createEntryRow: jest.fn(),
    createPrefGroup: jest.fn(),
    createRow: jest.fn(),
    createSpinRow: jest.fn(),
    createSwitchRow: jest.fn(),
    createTextAreaField: jest.fn(),
    releaseRowIds: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/select-row.js', () => ({ createSelectRow: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({ world_names: [] }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationKey: avatar => avatar,
    getActiveConversationChat: (avatar, options = {}) => {
        const store = getStore(avatar, options.groupId || '', options.personaId || currentPersonaId);
        const chat = store?.chats?.[options.chatId || store.activeChatId];
        return chat ? { ...chat, loaded: true } : null;
    },
    getConversationChats: avatar => Object.values(getStore(avatar, '', currentPersonaId)?.chats || {}),
    getConversationGroupById: () => null,
    getConversationGroupIdForAvatar: () => '',
    getConversationPersonaId: value => String(typeof value === 'undefined' ? currentPersonaId : value || ''),
    getConversationRecord: (avatar, options = {}) => {
        const store = getStore(avatar, options.groupId || '', options.personaId || currentPersonaId);
        return store ? { id: 'conv_test', activeChatId: store.activeChatId, chats: Object.values(store.chats) } : null;
    },
    getCurrentCharAvatar: () => currentAvatar,
    getCurrentCharName: () => 'Aster',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/generation.js', () => ({
    commitCharacterReplyCommands,
    extractCharacterReplyCommands,
    generateConversationRaw,
    generateSelfieFromContext: jest.fn(),
    getCharacterReplyCommandMetadata: parts => parts?.selfieRequests?.length ? { selfieRequests: parts.selfieRequests } : null,
    normalizeConversationOutputText: value => String(value || '').trim(),
    reportConversationGenerationError: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({
    getCharacterForAvatar: avatar => ({ avatar, name: 'Aster' }),
    getConversationParticipants: () => [],
    getEffectiveConversationStatus: () => 'online',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-list.js', () => ({
    getConversationMessageAvatar: () => '',
    getConversationMessageReceipt: () => '',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/members.js', () => ({
    escapeRegExp: value => value,
    getCharacterMentionHandles: () => [],
    parseAvatarList: () => [],
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({ getConnectionProfiles: () => [] }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/prompt.js', () => ({
    buildConversationPromptMessages,
    buildConversationSystemPrompt,
    renderConversationAttachments: jest.fn(),
}));
// The chips and the toolbar's reaction buttons are drawn by the reactions interface, which needs the action menu and a browser.
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/reactions-ui.js', () => ({
    createReactionChips: () => null,
    createToolbarReactionButtons: () => [],
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({
    afterConversationRender: () => {},
    registerConversationRenderer: jest.fn(),
    scheduleInterfaceRefresh: jest.fn(),
    scheduleConversationListRender: jest.fn(),
    scheduleTimelineRender: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-utils.js', () => ({
    escapeHtmlAttribute: value => value,
    escapeHtmlText: value => value,
    getConversationMessageExtraFingerprint: () => '',
    hashConversationRenderFingerprint: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({ getSettings: () => ({}) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/timeline-search.js', () => ({ getConversationTimelineMessages: messages => messages }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/timeline-slash-commands.js', () => ({
    appendConversationOocNote: jest.fn(),
    handleConversationSlashAction: jest.fn(),
    parseConversationReminderArgs: jest.fn(),
    parseConversationSlashCommand: jest.fn(),
    quickConversationSummarize: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/tts.js', () => ({ narrateConversationMessage: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    addConversationReminder: jest.fn(),
    buildConversationMessageReplyReference: message => ({
        messageId: message.id,
        name: message.name,
        role: message.role,
        text: message.mes,
    }),
    getConversationAttachmentSummary: () => '',
    getConversationSeenAt: () => 0,
    getConversationMessages: (avatar, options = {}) => {
        const store = getStore(avatar, options.groupId || '', options.personaId || currentPersonaId);
        return store?.chats?.[options.chatId || store.activeChatId]?.messages || [];
    },
    saveConversationMessages,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/typing.js', () => ({
    getActiveTypingParticipants: () => [],
    getPrimaryTypingParticipant: () => null,
    withTypingParticipant: (_participant, task) => task(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/world-info.js', () => ({ getConversationWorldInfo }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/status-page.js', () => ({
    createStatusPage: values => ({ element: { classList: { add: jest.fn() }, values } }),
}));

const stateModule = await import('../../../public/scripts/sillybunny-conversation/state.js');
const {
    formatConversationDayLabel,
    formatConversationMessageTime,
    getActiveConversationReplyTarget,
    getConversationTimelineGroupMeta,
    regenerateConversationMessage,
    renderConversationTimeline,
} = await import('../../../public/scripts/sillybunny-conversation/timeline-render.js');

function makeMessage(id, mes = `message ${id}`) {
    return {
        id,
        role: 'character',
        name: 'Aster',
        mes,
        created_at: 1,
        extra: {},
    };
}

function deferred() {
    let resolve;
    const promise = new Promise((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

describe('conversation timeline operation identity', () => {
    beforeEach(() => {
        currentAvatar = 'char.png';
        currentPersonaId = 'persona-a.png';
        stores.clear();
        stores.set(storeKey('persona-a.png', 'char.png'), {
            activeChatId: 'branch-a',
            chats: {
                'branch-a': { id: 'branch-a', messages: [makeMessage('message-1'), makeMessage('message-2')] },
                'branch-b': { id: 'branch-b', messages: [makeMessage('branch-b-message')] },
            },
        });
        stores.set(storeKey('persona-b.png', 'char.png'), {
            activeChatId: 'branch-b',
            chats: { 'branch-b': { id: 'branch-b', messages: [makeMessage('persona-b-message')] } },
        });
        generateConversationRaw.mockReset();
        extractCharacterReplyCommands.mockReset().mockImplementation(rawText => ({ text: String(rawText || '').trim(), selfieRequests: [] }));
        saveConversationMessages.mockClear();
        commitCharacterReplyCommands.mockClear();
        buildConversationPromptMessages.mockClear();
        buildConversationSystemPrompt.mockClear();
        getConversationWorldInfo.mockClear();
        stateModule.regenerationBusyKeys.clear();
        stateModule.activeConversationGenerationOperations.clear();
        stateModule.activeConversationReplyOperations.clear();
        stateModule.conversationState.externalGenerationActive = false;
        stateModule.conversationState.conversationReplyBusy = false;
        stateModule.conversationState.generationActive = false;
        stateModule.conversationState.conversationReplyTarget = null;
        globalThis.toastr = { success: jest.fn(), warning: jest.fn() };
    });

    test('isolates and clears reply targets when persona or branch changes', () => {
        stateModule.conversationState.conversationReplyTarget = {
            avatar: 'char.png',
            chatId: 'branch-a',
            groupId: '',
            personaId: 'persona-a.png',
            messageId: 'message-1',
            text: 'message 1',
        };
        expect(getActiveConversationReplyTarget()).not.toBeNull();

        stores.get(storeKey('persona-a.png', 'char.png')).activeChatId = 'branch-b';
        expect(getActiveConversationReplyTarget()).toBeNull();
        expect(stateModule.conversationState.conversationReplyTarget).toBeNull();

        stateModule.conversationState.conversationReplyTarget = {
            avatar: 'char.png',
            chatId: 'branch-b',
            groupId: '',
            personaId: 'persona-a.png',
            messageId: 'branch-b-message',
            text: 'branch message',
        };
        currentPersonaId = 'persona-b.png';
        expect(getActiveConversationReplyTarget()).toBeNull();
    });

    test('guards duplicate regeneration and keeps busy state until all operations finish', async () => {
        const first = deferred();
        const second = deferred();
        generateConversationRaw
            .mockImplementationOnce(() => first.promise)
            .mockImplementationOnce(() => second.promise);

        const firstRun = regenerateConversationMessage('message-1');
        const duplicateRun = regenerateConversationMessage('message-1');
        const secondRun = regenerateConversationMessage('message-2');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(generateConversationRaw).toHaveBeenCalledTimes(2);
        expect(stateModule.conversationState.conversationReplyBusy).toBe(true);

        first.resolve('first replacement');
        await firstRun;
        await duplicateRun;
        expect(stateModule.conversationState.conversationReplyBusy).toBe(true);

        second.resolve('second replacement');
        await secondRun;
        expect(stateModule.conversationState.conversationReplyBusy).toBe(false);
    });

    test('applies completion only to its captured persona and branch', async () => {
        const generation = deferred();
        generateConversationRaw.mockImplementationOnce(() => generation.promise);
        const oldMessage = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages[0];
        const newPersonaMessage = stores.get(storeKey('persona-b.png', 'char.png')).chats['branch-b'].messages[0];

        const run = regenerateConversationMessage('message-1');
        currentPersonaId = 'persona-b.png';
        generation.resolve('captured replacement');
        await run;

        expect(oldMessage.mes).toBe('captured replacement');
        expect(newPersonaMessage.mes).toBe('message persona-b-message');
    });

    test('drops a stale regeneration completion after the source message is revised', async () => {
        const generation = deferred();
        generateConversationRaw.mockImplementationOnce(() => generation.promise);
        const message = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages[0];

        const run = regenerateConversationMessage('message-1');
        message.mes = 'edited while generating';
        generation.resolve('stale replacement');
        await run;

        expect(message.mes).toBe('edited while generating');
        expect(saveConversationMessages).not.toHaveBeenCalled();
    });

    test('drops a regeneration completion after preceding prompt context changes', async () => {
        const generation = deferred();
        generateConversationRaw.mockImplementationOnce(() => generation.promise);
        const messages = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages;

        const run = regenerateConversationMessage('message-2');
        messages[0].mes = 'preceding context edited';
        generation.resolve('stale replacement');
        await run;

        expect(messages[1].mes).toBe('message message-2');
        expect(saveConversationMessages).not.toHaveBeenCalled();
        expect(extractCharacterReplyCommands).not.toHaveBeenCalled();
    });

    test('parses regeneration commands once and replaces stale command metadata', async () => {
        extractCharacterReplyCommands.mockReturnValueOnce({
            text: 'clean replacement',
            selfieRequests: ['at the park'],
        });
        generateConversationRaw.mockResolvedValueOnce('clean replacement [selfie: context="at the park"]');
        const message = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages[0];
        message.extra.conversation_commands = { selfieRequests: ['stale request'], stale: true };

        await regenerateConversationMessage('message-1');

        expect(extractCharacterReplyCommands).toHaveBeenCalledTimes(1);
        expect(message.mes).toBe('clean replacement');
        expect(message.extra.conversation_commands).toEqual({ selfieRequests: ['at the park'] });
    });

    test('removes stale command metadata when regenerated output has no commands', async () => {
        generateConversationRaw.mockResolvedValueOnce('plain replacement');
        const message = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages[0];
        message.extra.conversation_commands = { selfieRequests: ['stale request'] };

        await regenerateConversationMessage('message-1');

        expect(message.extra.conversation_commands).toBeUndefined();
    });

    test('scans lorebooks for the regenerated speaker without the replaced message', async () => {
        generateConversationRaw.mockResolvedValueOnce('replacement');
        const messages = stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages;

        await regenerateConversationMessage('message-2');

        expect(getConversationWorldInfo).toHaveBeenCalledWith([messages[0]], {}, {
            avatar: 'char.png',
            personaId: 'persona-a.png',
            trigger: 'regenerate',
        });
        expect(buildConversationPromptMessages.mock.calls[0][3]).toEqual({ groupId: '', personaId: 'persona-a.png', worldInfo });
        expect(buildConversationSystemPrompt.mock.calls[0][2]).toMatchObject({ personaId: 'persona-a.png', worldInfo });
        expect(generateConversationRaw.mock.calls[0][0]).not.toHaveProperty('responseLength');
    });

    test('changes the rendered thread identity when only the persona changes', () => {
        class FakeElement {
            constructor() {
                this.children = [];
                this.clientHeight = 400;
                this.dataset = {};
                this.innerHTML = '';
                this.isConnected = false;
                this.scrollHeight = 400;
                this.scrollTop = 0;
                this.textContent = '';
            }

            appendChild(child) {
                this.children.push(child);
                return child;
            }

            replaceChildren(...children) {
                this.children = children;
            }

            querySelectorAll() {
                return [];
            }
        }

        globalThis.HTMLElement = FakeElement;
        globalThis.HTMLInputElement = class HTMLInputElement extends FakeElement {};
        const timeline = new FakeElement();
        const elements = new Map([['sb_conversation_timeline', timeline]]);
        globalThis.document = {
            createElement: () => new FakeElement(),
            getElementById: id => elements.get(id),
        };
        stores.get(storeKey('persona-a.png', 'char.png')).chats['branch-a'].messages = [];
        stores.get(storeKey('persona-b.png', 'char.png')).chats['branch-b'].messages = [];
        stateModule.conversationState.lastRenderedConversationKey = '';
        stateModule.conversationState.lastRenderedMessageCount = 0;
        stateModule.conversationState.lastTimelineFingerprint = '';

        renderConversationTimeline();
        const personaAConversationKey = stateModule.conversationState.lastRenderedConversationKey;
        currentPersonaId = 'persona-b.png';
        renderConversationTimeline();

        expect(personaAConversationKey).toContain('persona-a.png');
        expect(stateModule.conversationState.lastRenderedConversationKey).toContain('persona-b.png');
        expect(stateModule.conversationState.lastRenderedConversationKey).not.toBe(personaAConversationKey);
    });
});

describe('conversation timeline grouping', () => {
    const localStamp = (year, month, day, hours, minutes = 0) => new Date(year, month, day, hours, minutes).getTime();

    test('groups consecutive same-speaker messages until a 20-minute gap or day boundary', () => {
        const messages = [
            { id: 'a', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 0) },
            { id: 'b', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 8) },
            { id: 'c', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 31) },
            { id: 'd', role: 'user', name: 'User', created_at: localStamp(2026, 9, 3, 10, 32) },
            { id: 'e', role: 'user', name: 'User', created_at: localStamp(2026, 9, 3, 10, 33) },
            { id: 'f', role: 'system', name: '', created_at: localStamp(2026, 9, 3, 10, 34) },
        ];

        expect(getConversationTimelineGroupMeta(messages).map(item => ({
            position: item.position,
            showHeader: item.showHeader,
            dayKey: item.dayKey,
        }))).toEqual([
            { position: 'start', showHeader: true, dayKey: '2026-10-03' },
            { position: 'end', showHeader: false, dayKey: '2026-10-03' },
            { position: 'single', showHeader: true, dayKey: '2026-10-03' },
            { position: 'start', showHeader: true, dayKey: '2026-10-03' },
            { position: 'end', showHeader: false, dayKey: '2026-10-03' },
            { position: 'single', showHeader: true, dayKey: '2026-10-03' },
        ]);
    });

    test('splits a group where a line of the timeline falls between two of its messages, so that the message after the line shows its header again', () => {
        const messages = [
            { id: 'a', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 0) },
            { id: 'b', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 2) },
            { id: 'c', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 10, 4) },
        ];
        const summary = meta => meta.map(item => `${item.position}:${item.showHeader}`);

        expect(summary(getConversationTimelineGroupMeta(messages))).toEqual(['start:true', 'middle:false', 'end:false']);
        expect(summary(getConversationTimelineGroupMeta(messages, { breaksAfter: new Set(['a']) }))).toEqual(['single:true', 'start:true', 'end:false']);
        expect(summary(getConversationTimelineGroupMeta(messages, { breaksAfter: new Set(['b']) }))).toEqual(['start:true', 'end:false', 'single:true']);
        expect(summary(getConversationTimelineGroupMeta(messages, { breaksAfter: new Set(['c', 'unknown']) }))).toEqual(['start:true', 'middle:false', 'end:false']);
    });

    test('splits groups on a calendar-day change even when the gap is under 20 minutes', () => {
        const messages = [
            { id: 'late', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 3, 23, 55) },
            { id: 'early', role: 'character', name: 'Aster', created_at: localStamp(2026, 9, 4, 0, 5) },
        ];

        expect(getConversationTimelineGroupMeta(messages).map(item => item.position)).toEqual(['single', 'single']);
        expect(getConversationTimelineGroupMeta(messages).map(item => item.dayKey)).toEqual(['2026-10-03', '2026-10-04']);
    });

    test('formats locale times and relative day labels instead of raw ISO strings', () => {
        const formatted = formatConversationMessageTime({ created_at: Date.UTC(2026, 9, 3, 15, 4) });
        expect(formatted.text).toMatch(/\d/);
        expect(formatted.text).not.toMatch(/T|Z/);
        expect(formatted.datetime).toBe('2026-10-03T15:04:00.000Z');

        const now = new Date(2026, 9, 3, 12);
        expect(formatConversationDayLabel('2026-10-03', now)).toBe('Today');
        expect(formatConversationDayLabel('2026-10-02', now)).toBe('Yesterday');
    });
});
