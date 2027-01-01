import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readPublic = relPath => readFileSync(path.join(repoRoot, 'public', relPath), 'utf8');

function isArrayIndexKey(prop) {
    if (typeof prop !== 'string' || prop.length === 0) return false;
    const index = Number(prop);
    return Number.isInteger(index) && index >= 0 && String(index) === prop;
}

// Placing one character reply at the midpoint forces both forward and backward lookaheads into quadratic work.
function measureReceiptMapWork(count) {
    const midpoint = Math.floor(count / 2);
    const counts = { arrayReads: 0, fieldReads: 0 };
    const raw = Array.from({ length: count }, (_, i) => {
        const id = `m-${i}`;
        const role = i === midpoint ? 'character' : 'user';
        const createdAt = 1000 + i;
        return {
            get id() {
                counts.fieldReads += 1;
                return id;
            },
            get role() {
                counts.fieldReads += 1;
                return role;
            },
            get created_at() {
                counts.fieldReads += 1;
                return createdAt;
            },
        };
    });
    const proxy = new Proxy(raw, {
        get(target, prop, receiver) {
            if (isArrayIndexKey(prop)) {
                counts.arrayReads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    const map = buildConversationReceiptMap(proxy, 0);
    return { map, midpoint, counts };
}

// Seed minimal localStorage so i18n module load stays quiet in Node Jest.
if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// i18n.js creates its MutationObserver while the module loads, and Node has none.
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}
const mockCharacters = [];
const mockPowerUser = {
    stscript: {
        autocomplete: {
            state: 1,
            showInAllMacroFields: false,
        },
    },
    experimental_macro_engine: false,
};
const mockSaveSettingsDebounced = jest.fn();

await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: mockCharacters,
    chat: [],
    default_user_avatar: 'img/user-default.png',
    eventSource: { on: jest.fn(), emit: jest.fn(), removeListener: jest.fn() },
    event_types: { APP_READY: 'app_ready', CHAT_CHANGED: 'chat_changed' },
    getRequestHeaders: jest.fn(() => ({})),
    getThumbnailUrl: jest.fn((_type, file) => `/thumb/${file}`),
    is_send_press: false,
    messageFormatting: jest.fn(text => text),
    name1: 'User',
    saveSettingsDebounced: mockSaveSettingsDebounced,
    substituteParams: jest.fn(text => text),
    this_chid: 0,
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
    fuzzySearchCharacters: jest.fn(() => []),
    fuzzySearchGroups: jest.fn(() => []),
    loadMovingUIState: jest.fn(),
    playMessageSound: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationKey: avatar => avatar,
    getActiveConversationChat: () => null,
    getConversationChats: () => [],
    getConversationGroupById: () => null,
    getConversationGroupIdForAvatar: () => '',
    getConversationPersonaId: () => 'persona-a.png',
    getConversationRecord: () => null,
    getCurrentCharAvatar: () => '',
    getCurrentCharName: () => '',
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    addConversationReminder: jest.fn(),
    buildConversationMessageReplyReference: jest.fn(),
    getConversationAttachmentSummary: jest.fn(() => ''),
    getConversationSeenAt: jest.fn(() => 0),
    getConversationMessages: jest.fn(() => []),
    saveConversationMessages: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-list.js', () => ({
    getConversationMessageAvatar: jest.fn(() => ''),
    getConversationMessageReceipt: jest.fn(() => ''),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/members.js', () => ({
    escapeRegExp: s => String(s || ''),
    getCharacterMentionHandles: () => [],
    parseAvatarList: () => [],
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({
    getCharacterForAvatar: avatar => mockCharacters.find(c => c.avatar === avatar) ?? null,
    getConversationParticipants: () => [],
    getEffectiveConversationStatus: () => 'online',
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/reactions-ui.js', () => ({
    createReactionChips: jest.fn(() => null),
    createToolbarReactionButtons: jest.fn(() => []),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
    getSettings: () => ({}),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/typing.js', () => ({
    getActiveTypingParticipants: () => [],
    getPrimaryTypingParticipant: () => null,
    stripPreviewText: value => String(value || ''),
    updateLastPreviewFromConversation: jest.fn(),
    withTypingParticipant: async (_c, fn) => fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/generation.js', () => ({
    commitCharacterReplyCommands: jest.fn(),
    extractCharacterReplyCommands: jest.fn(() => ({ text: '', commands: [] })),
    generateConversationRaw: jest.fn(),
    generateSelfieFromContext: jest.fn(),
    getCharacterReplyCommandMetadata: jest.fn(() => ({})),
    reportConversationGenerationError: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/prompt.js', () => ({
    buildConversationPromptMessages: jest.fn(() => []),
    buildConversationSystemPrompt: jest.fn(() => ''),
    renderConversationAttachments: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/world-info.js', () => ({
    getConversationWorldInfo: jest.fn(() => ''),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/timeline-slash-commands.js', () => ({
    appendConversationOocNote: jest.fn(),
    handleConversationSlashAction: jest.fn(),
    parseConversationReminderArgs: jest.fn(),
    parseConversationSlashCommand: jest.fn(),
    quickConversationSummarize: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    Popup: class FakePopup {},
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
}));

const {
    bindConversationMessageMenuTimeline,
    registerMessageMenuReactions,
} = await import('../../../public/scripts/sillybunny-conversation/message-menu.js');

const {
    buildConversationReceiptMap,
} = await import('../../../public/scripts/sillybunny-conversation/timeline-render.js');

const originalGlobals = {
    document: global.document,
    window: global.window,
    HTMLElement: global.HTMLElement,
    Element: global.Element,
    MutationObserver: global.MutationObserver,
    localStorage: global.localStorage,
    fetch: global.fetch,
    scheduler: global.scheduler,
    $: global.$,
};

afterEach(() => {
    jest.clearAllMocks();
    mockCharacters.length = 0;
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    global.document = originalGlobals.document;
    global.window = originalGlobals.window;
    global.HTMLElement = originalGlobals.HTMLElement;
    global.Element = originalGlobals.Element;
    global.MutationObserver = originalGlobals.MutationObserver;
    global.localStorage = originalGlobals.localStorage;
    global.fetch = originalGlobals.fetch;
    global.scheduler = originalGlobals.scheduler;
    global.$ = originalGlobals.$;
});

describe('Conversation Mode O(N) receipts, delegated hover & cross-tab worker lock', () => {
    test('buildConversationReceiptMap matches O(N^2) semantics and scales linearly in operation count', () => {
        const messages = [
            { id: 'u1', role: 'user', created_at: 1000 },
            { id: 'c1', role: 'character', created_at: 2000 },
            { id: 'u2', role: 'user', created_at: 3000 },
            { id: 's1', role: 'system', created_at: 3500 },
            { id: 'u3', role: 'user', created_at: 5000 },
        ];
        const map = buildConversationReceiptMap(messages, 4000);
        expect(map.get('u1')).toBe('Seen'); // followed by character reply c1
        expect(map.get('c1')).toBe(''); // non-user message
        expect(map.get('u2')).toBe('Seen'); // created_at <= seenAt (4000)
        expect(map.get('s1')).toBe(''); // system message
        expect(map.get('u3')).toBe('Delivered'); // created_at > seenAt and no reply after

        const smallCount = 500;
        const largeCount = 2000;
        const small = measureReceiptMapWork(smallCount);
        const large = measureReceiptMapWork(largeCount);

        expect(large.map.size).toBe(largeCount);
        expect(large.map.get('m-0')).toBe('Seen');
        expect(large.map.get(`m-${large.midpoint - 1}`)).toBe('Seen');
        expect(large.map.get(`m-${large.midpoint}`)).toBe('');
        expect(large.map.get(`m-${large.midpoint + 1}`)).toBe('Delivered');
        expect(large.map.get(`m-${largeCount - 1}`)).toBe('Delivered');

        expect(large.counts.arrayReads).toBeGreaterThanOrEqual(largeCount);
        expect(large.counts.fieldReads).toBeGreaterThanOrEqual(largeCount);
        expect(large.counts.arrayReads).toBeLessThanOrEqual(3 * largeCount);
        expect(large.counts.fieldReads).toBeLessThanOrEqual(8 * largeCount);
        expect((large.counts.arrayReads / largeCount) / (small.counts.arrayReads / smallCount)).toBeLessThan(1.5);
        expect((large.counts.fieldReads / largeCount) / (small.counts.fieldReads / smallCount)).toBeLessThan(1.5);

        const timelineSrc = readPublic('scripts/sillybunny-conversation/timeline-render.js');
        expect(timelineSrc).toContain('getCachedEffectiveStatus');
        expect(timelineSrc).toContain('insertConversationDayDividers(timeline, messages, nodeById)');
        expect(timelineSrc).toContain('sb-conversation-timeline-mounted');
        expect(timelineSrc).toContain('updateMessageReactionsInPlace');
        expect(timelineSrc).toContain('placePinEventRows');
    });

    test('message-menu.js delegates hover/focus on #sb_conversation_timeline, deduplicates pointerover, and syncs toolbar reactions', () => {
        const source = readPublic('scripts/sillybunny-conversation/message-menu.js');
        expect(source).not.toMatch(/document\.addEventListener\(\s*['"]pointerover['"]/);
        expect(source).not.toMatch(/document\.addEventListener\(\s*['"]focusin['"]/);
        expect(source).toContain('export function bindConversationMessageMenuTimeline');
        expect(source).toContain('lastHoveredItem');
        expect(source).toContain('syncToolbarQuickRow(item)');

        class FakeElement {
            constructor() {
                this.dataset = {};
                this.attrs = new Map();
                this.listeners = new Map();
            }
            addEventListener(type, fn) {
                if (!this.listeners.has(type)) this.listeners.set(type, []);
                this.listeners.get(type).push(fn);
            }
            dispatch(type, event) {
                for (const fn of this.listeners.get(type) ?? []) fn(event);
            }
            hasAttribute(name) { return this.attrs.has(name); }
            toggleAttribute(name, force) {
                if (force) this.attrs.set(name, '');
                else this.attrs.delete(name);
            }
            closest() { return null; }
            querySelector() { return null; }
        }
        class FakeHTMLElement extends FakeElement {}
        global.Element = FakeElement;
        global.HTMLElement = FakeHTMLElement;
        global.document = { body: { classList: { contains: () => false } } };

        const makeMessageItem = (id) => {
            const item = new FakeHTMLElement();
            item.id = id;
            item.dataset = { messageId: id, showHeader: 'true' };
            const toolbarMeasure = jest.fn(() => ({ left: 100, right: 200, width: 100 }));
            const toolbar = new FakeHTMLElement();
            toolbar.getBoundingClientRect = toolbarMeasure;
            const metaChild = { getBoundingClientRect: () => ({ left: 10, right: 50, width: 40 }) };
            const meta = new FakeHTMLElement();
            meta.children = [metaChild];
            item.closest = selector => (selector === '.sb-conversation-message' ? item : null);
            item.querySelector = (selector) => {
                if (selector === '.sb-conversation-message-actions') return toolbar;
                if (selector === '.sb-conversation-message-meta') return meta;
                return null;
            };
            const innerTarget = new FakeHTMLElement();
            innerTarget.closest = selector => (selector === '.sb-conversation-message' ? item : null);
            return { item, innerTarget, toolbarMeasure };
        };

        const syncToolbarReactions = jest.fn();
        const bindReactionChips = jest.fn();
        registerMessageMenuReactions({
            buildMenuReactions: () => [],
            syncToolbarReactions,
            bindReactionChips,
        });
        expect(bindReactionChips).toHaveBeenCalledTimes(1);

        const timeline = new FakeHTMLElement();
        bindConversationMessageMenuTimeline(timeline);
        expect(timeline.dataset.sbConversationMenuBound).toBe('1');

        const first = makeMessageItem('m1');
        const second = makeMessageItem('m2');

        // Repeated pointerover inside the same message deduplicates toolbar sync and layout measurement.
        timeline.dispatch('pointerover', { target: first.innerTarget });
        timeline.dispatch('pointerover', { target: first.innerTarget });
        expect(syncToolbarReactions).toHaveBeenCalledTimes(1);
        expect(syncToolbarReactions).toHaveBeenLastCalledWith(first.item);
        expect(first.toolbarMeasure).toHaveBeenCalledTimes(1);

        // Moving to a second message syncs both quick row and clearance for the new item.
        timeline.dispatch('pointerover', { target: second.innerTarget });
        expect(syncToolbarReactions).toHaveBeenCalledTimes(2);
        expect(syncToolbarReactions).toHaveBeenLastCalledWith(second.item);
        expect(second.toolbarMeasure).toHaveBeenCalledTimes(1);

        // Keyboard focusin also syncs toolbar reactions and meta clearance.
        timeline.dispatch('focusin', { target: first.innerTarget });
        expect(syncToolbarReactions).toHaveBeenCalledTimes(3);
        expect(syncToolbarReactions).toHaveBeenLastCalledWith(first.item);
    });

    test('auto-engine.js gates background worker ticks via createWorkerLock and createWorkerRunner', () => {
        const source = readPublic('scripts/sillybunny-conversation/auto-engine.js');
        expect(source).toContain('import { createWorkerLock } from \'./worker-lock.js\'');
        expect(source).toContain('import { createWorkerRunner } from \'./worker-runner.js\'');
        expect(source).toContain('createWorkerRunner({');
        expect(source).toContain('lock: createWorkerLock()');
    });
});
