import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { JSDOM } from 'jsdom';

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

// Wrap the script in a boxed String proxy to verify linear work by exact operation counts without wall-clock jitter.
function measureSlashCommandParseWork(parser, raw) {
    const counts = {
        charReads: 0,
        sliceCalls: 0,
        slicedChars: 0,
        startsWithCalls: 0,
        fullTextScanCalls: 0,
        toPrimitiveCalls: 0,
        nonStickyRegexTests: 0,
    };
    const boxed = new String(raw);
    const fullScanMethods = new Set(['split', 'match', 'matchAll', 'replace', 'replaceAll', 'search', 'indexOf', 'lastIndexOf', 'includes', 'endsWith']);
    const proxy = new Proxy(boxed, {
        get(target, prop, receiver) {
            if (isArrayIndexKey(prop)) {
                counts.charReads += 1;
                return Reflect.get(target, prop, receiver);
            }
            if (prop === 'charCodeAt' || prop === 'codePointAt' || prop === 'charAt') {
                return (...args) => {
                    counts.charReads += 1;
                    return String.prototype[prop].apply(raw, args);
                };
            }
            if (prop === 'slice' || prop === 'substring' || prop === 'substr') {
                return (...args) => {
                    counts.sliceCalls += 1;
                    const out = String.prototype[prop].apply(raw, args);
                    counts.slicedChars += out.length;
                    return out;
                };
            }
            if (prop === 'startsWith') {
                return (...args) => {
                    counts.startsWithCalls += 1;
                    return raw.startsWith(...args);
                };
            }
            if (typeof prop === 'string' && fullScanMethods.has(prop)) {
                return (...args) => {
                    counts.fullTextScanCalls += 1;
                    return String.prototype[prop].apply(raw, args);
                };
            }
            if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'valueOf') {
                return () => {
                    counts.toPrimitiveCalls += 1;
                    return raw;
                };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(raw) : value;
        },
    });

    const originalExec = RegExp.prototype.exec;
    RegExp.prototype.exec = function countedExec(str) {
        if ((str === raw || str === proxy) && !this.sticky) {
            counts.nonStickyRegexTests += 1;
        }
        return originalExec.call(this, str);
    };
    try {
        const closure = parser.parse(proxy);
        return { closure, counts };
    } finally {
        RegExp.prototype.exec = originalExec;
    }
}

/** Splits a selector list at its top-level commas. */
function splitSelectorList(list) {
    const selectors = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < list.length; index++) {
        const char = list[index];
        if (char === '(' || char === '[') depth++;
        else if (char === ')' || char === ']') depth--;
        else if (char === ',' && depth === 0) {
            selectors.push(list.slice(start, index));
            start = index + 1;
        }
    }
    selectors.push(list.slice(start));
    return selectors.map(selector => selector.trim()).filter(Boolean);
}

/** Orders two [ids, classes, types] triples as the cascade does. */
function compareSpecificity(left, right) {
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * Specificity of one complex selector as [ids, classes and attributes and pseudo-classes, types and pseudo-elements].
 * `:where()` counts nothing; `:is()`, `:not()` and `:has()` count their most specific argument.
 */
function selectorSpecificity(selector) {
    const total = [0, 0, 0];
    const add = (triple) => { for (let i = 0; i < 3; i++) total[i] += triple[i]; };
    let index = 0;
    while (index < selector.length) {
        const rest = selector.slice(index);
        const token = /^(#[\w-]+|\.[\w-]+|::?[\w-]+|[A-Za-z][\w-]*)/.exec(rest);
        if (rest[0] === '[') {
            add([0, 1, 0]);
            index = selector.indexOf(']', index) + 1;
        } else if (!token) {
            index++;
        } else if (token[0][0] === '#') {
            add([1, 0, 0]);
            index += token[0].length;
        } else if (token[0][0] === '.') {
            add([0, 1, 0]);
            index += token[0].length;
        } else if (token[0][0] === ':') {
            const name = token[0].replace(/^:+/, '').toLowerCase();
            const isElement = token[0].startsWith('::') || ['before', 'after'].includes(name);
            index += token[0].length;
            if (selector[index] !== '(') {
                add(isElement ? [0, 0, 1] : [0, 1, 0]);
                continue;
            }
            let depth = 0;
            let end = index;
            for (; end < selector.length; end++) {
                if (selector[end] === '(') depth++;
                else if (selector[end] === ')' && --depth === 0) break;
            }
            const argument = selector.slice(index + 1, end);
            index = end + 1;
            if (name === 'where') continue;
            if (['is', 'not', 'has'].includes(name)) {
                add(splitSelectorList(argument).map(selectorSpecificity).sort(compareSpecificity).at(-1));
            } else {
                add([0, 1, 0]);
            }
        } else {
            add([0, 0, 1]);
            index += token[0].length;
        }
    }
    return total;
}

/** Selectors of the style rules in a stylesheet, without comments and at-rule preludes. */
function listStyleSelectors(css) {
    const selectors = [];
    for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
        const prelude = match[1].trim();
        if (!prelude.startsWith('@')) selectors.push(...splitSelectorList(prelude));
    }
    return selectors;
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

// Shared mock state for modules that depend on browser-boot singletons.
const mockExtensionSettings = {};
const mockCharacters = [];
const mockGroups = [];
const mockPowerUser = {
    stscript: {
        autocomplete: {
            state: 1,
            showInAllMacroFields: false,
        },
    },
    experimental_macro_engine: false,
};
const mockAutoCompleteTargets = [];
const mockFindMacroAtCursor = jest.fn(() => null);
const mockFindUnclosedScopes = jest.fn(() => []);
const mockSaveSettingsDebounced = jest.fn();

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    hljs: {
        BACKSLASH_ESCAPE: {},
        QUOTE_STRING_MODE: {},
        registerLanguage: jest.fn(),
        highlight: jest.fn(() => ({ value: '' })),
    },
    morphdom: jest.fn(),
    DOMPurify: { sanitize: value => value },
    Popper: { createPopper: jest.fn() },
    Readability: class FakeReadability {},
    isProbablyReaderable: jest.fn(() => false),
    lodash: {},
    Fuse: class FakeFuse {},
    localforage: {},
    Handlebars: {},
    css: {},
    Bowser: { getParser: () => ({ getResult: () => ({}) }) },
    DiffMatchPatch: class FakeDmp {},
    SVGInject: jest.fn(),
    showdown: {},
    markdownit: jest.fn(),
    markdownItEmoji: jest.fn(),
    markdownItCjkFriendly: jest.fn(),
    moment: jest.fn(() => ({ format: () => '' })),
    seedrandom: jest.fn(),
    droll: {},
    slideToggle: jest.fn(),
    chalk: {},
    yaml: {},
    chevrotain: {},
    gzipSync: jest.fn(),
    gzip: jest.fn(),
    sha256: jest.fn(() => ''),
    initLibraryShims: jest.fn(),
}));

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

await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
    extension_settings: mockExtensionSettings,
    saveMetadataDebounced: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    editGroup: jest.fn(),
    groups: mockGroups,
    selected_group: null,
}));

await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    user_avatar: 'persona-a.png',
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
    fuzzySearchCharacters: jest.fn(() => []),
    fuzzySearchGroups: jest.fn(() => []),
    loadMovingUIState: jest.fn(),
    playMessageSound: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    getRevealScrollTop: jest.fn(() => 0),
    positionPopover: jest.fn(),
    openActionMenu: jest.fn(),
    openPopover: jest.fn(),
    closeActionMenu: jest.fn(),
    isActionMenuOpen: jest.fn(() => false),
    getActionMenuTrigger: jest.fn(() => null),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getActiveConversationChat: () => null,
    getConversationChats: () => [],
    getConversationGroupById: () => null,
    getConversationGroupIdForAvatar: () => '',
    getConversationPersonaId: () => 'persona-a.png',
    getConversationRecord: () => null,
    getCurrentCharAvatar: () => '',
    getCurrentCharName: () => '',
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js', () => ({
    conversationData: {
        resolve: jest.fn(() => null),
        branchChat: jest.fn(),
    },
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

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/message-deletion.js', () => ({
    dropQueueItemsOfDeletedMessages: jest.fn(),
    removeChatMessages: jest.fn(() => []),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/pin-events-ui.js', () => ({
    createPinnedMark: jest.fn(() => ({})),
    detachPinEventRows: jest.fn(() => ({ rows: new Map(), focused: null })),
    placePinEventRows: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/reactions-ui.js', () => ({
    createReactionChips: jest.fn(() => null),
    createToolbarReactionButtons: jest.fn(() => []),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-key.js', () => ({
    buildConversationRenderKey: (...parts) => parts.join('|'),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/screen-target.js', () => ({
    getConversationRenderChatId: () => '',
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/safe-url.js', () => ({
    toSafeAttachmentUrl: value => value || '',
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
    getSettings: () => ({}),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/status-page.js', () => ({
    createStatusPage: values => ({ element: { classList: { add: jest.fn() }, values } }),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/typing.js', () => ({
    getActiveTypingParticipants: () => [],
    getPrimaryTypingParticipant: () => null,
    stripPreviewText: value => String(value || ''),
    updateLastPreviewFromConversation: jest.fn(),
    withTypingParticipant: async (_c, fn) => fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/dialogs.js', () => ({
    promptConversationText: jest.fn(),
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

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({
    registerConversationRenderer: jest.fn(),
    scheduleInterfaceRefresh: jest.fn(),
    scheduleConversationListRender: jest.fn(),
    scheduleTimelineRender: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/tts.js', () => ({
    narrateConversationMessage: jest.fn(),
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

await jest.unstable_mockModule('../../../public/scripts/sillybunny-settings-macros.js', () => ({
    formatSettingsMacroExamples: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({
    world_names: [],
}));

await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    Popup: class FakePopup {},
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
}));

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    debounce: fn => fn,
    debounceAsync: fn => fn,
    delay: async () => {},
    escapeRegex: s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    flashHighlight: jest.fn(),
    getSortableDelay: () => 0,
    showFontAwesomePicker: jest.fn(async () => null),
    uuidv4: () => '00000000-0000-4000-8000-000000000000',
}));

await jest.unstable_mockModule('../../../public/scripts/extensions/quick-reply/src/QuickReply.js', () => ({
    QuickReply: class FakeQuickReply {
        static from(props) { return Object.assign(new this(), props); }
    },
}));

await jest.unstable_mockModule('../../../public/scripts/slash-commands.js', () => ({
    executeSlashCommandsOnChatInput: jest.fn(async () => ({ pipe: '' })),
    executeSlashCommandsWithOptions: jest.fn(async () => ({ pipe: '' })),
    setSlashCommandAutoComplete: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/autocomplete/AutoComplete.js', () => ({
    AUTOCOMPLETE_STATE: { DISABLED: 0, ALL: 1, MIN_LENGTH: 2 },
    AutoComplete: class FakeAutoComplete {
        constructor(textarea) {
            mockAutoCompleteTargets.push(textarea);
            this.domWrap = { dataset: {} };
            this.detailsWrap = { dataset: {} };
        }
    },
}));

await jest.unstable_mockModule('../../../public/scripts/autocomplete/MacroAutoCompleteHelper.js', () => ({
    findMacroAtCursor: mockFindMacroAtCursor,
    findUnclosedScopes: mockFindUnclosedScopes,
    getMacroAutoCompleteAt: jest.fn(),
}));

const {
    resolveCssLengthPx,
    shouldIgnoreLayoutResizeEntries,
} = await import('../../../public/scripts/sillybunny-editor/side-panel.js');

const {
    createOffscreenMessageTracker,
    OFFSCREEN_MESSAGE_SIZED_CLASS,
} = await import('../../../public/scripts/chat-render-lifecycle/message-dom.js');

const {
    bindConversationMessageMenuTimeline,
    registerMessageMenuReactions,
} = await import('../../../public/scripts/sillybunny-conversation/message-menu.js');

const {
    buildConversationReceiptMap,
} = await import('../../../public/scripts/sillybunny-conversation/timeline-render.js');

const { executeSlashCommandsWithOptions } = await import('../../../public/scripts/slash-commands.js');
const { SlashCommand } = await import('../../../public/scripts/slash-commands/SlashCommand.js');
const { SlashCommandAbortController } = await import('../../../public/scripts/slash-commands/SlashCommandAbortController.js');
const { ARGUMENT_TYPE, SlashCommandArgument } = await import('../../../public/scripts/slash-commands/SlashCommandArgument.js');
const { PARSER_FLAG, SlashCommandParser } = await import('../../../public/scripts/slash-commands/SlashCommandParser.js');
const { SlashCommandScope } = await import('../../../public/scripts/slash-commands/SlashCommandScope.js');
const { QuickReplySet } = await import('../../../public/scripts/extensions/quick-reply/src/QuickReplySet.js');

const {
    MACRO_AUTOCOMPLETE_MODE,
    processMacroAutoCompleteMutations,
    shouldActivateMacroAutocomplete,
} = await import('../../../public/scripts/autocomplete/MacroAutoComplete.js');

const {
    createEditorSession,
    DIRTY_DEBOUNCE_MS,
    DRAFT_INTERVAL_MS,
} = await import('../../../public/scripts/sillybunny-editor/session.js');

const {
    applyListChange,
    captureListChange,
} = await import('../../../public/scripts/sillybunny-motion.js');

const {
    disconnectExtensionSettingsObservers,
    reconnectExtensionSettingsObservers,
    watchExtensionSettings,
} = await import('../../../public/scripts/sillybunny-settings-presentation.js');

const { TabManager } = await import('../../../public/scripts/extensions/third-party/ChatCompletionTabs/components/tab-manager.js');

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
    mockGroups.length = 0;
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

describe('Workstream 1: side-panel dock smoothness & offscreen content-visibility protection', () => {
    test('resolveCssLengthPx evaluates units, calc/min/max/clamp, and var() without DOM probe appends', () => {
        const customProps = new Map([
            ['--sheldWidth', 'min(62vw, 900px)'],
            ['--sb-gutter', '2rem'],
        ]);
        const metrics = {
            viewportWidth: 1440,
            viewportHeight: 900,
            rootFontSize: 16,
            readVar: name => customProps.get(name) ?? '',
        };

        expect(resolveCssLengthPx('480px', metrics)).toBe(480);
        expect(resolveCssLengthPx('50vw', metrics)).toBe(720);
        expect(resolveCssLengthPx('50%', metrics)).toBe(720);
        expect(resolveCssLengthPx('2.5rem', metrics)).toBe(40);
        expect(resolveCssLengthPx('calc(100vw - 4rem)', metrics)).toBe(1376);
        expect(resolveCssLengthPx('var(--sheldWidth)', metrics)).toBeCloseTo(892.8, 3);
        expect(resolveCssLengthPx('clamp(320px, var(--sb-gutter) + 400px, 600px)', metrics)).toBe(432);
        expect(resolveCssLengthPx('max(300px, min(50vw, 600px))', metrics)).toBe(600);

        const source = readPublic('scripts/sillybunny-editor/side-panel.js');
        expect(source).not.toMatch(/documentElement\.append\(/);
    });

    test('shouldIgnoreLayoutResizeEntries suppresses ResizeObserver ticks during dock transition and composer-only docked resizes', () => {
        const chatShell = {
            attributes: new Set(['data-sb-dock-moving']),
            hasAttribute(name) { return this.attributes.has(name); },
        };
        const composer = { id: 'form_sheld' };
        const bodyClasses = new Set(['sb-has-docked-panel']);
        const body = { classList: { contains: name => bodyClasses.has(name) } };

        // While #sheld[data-sb-dock-moving] is active, ignore #sheld RO ticks.
        expect(shouldIgnoreLayoutResizeEntries([{ target: chatShell }], { chatShell, body })).toBe(true);

        // Once settled, #sheld resize triggers layout, while #form_sheld-only resize is ignored in docked mode.
        chatShell.attributes.delete('data-sb-dock-moving');
        expect(shouldIgnoreLayoutResizeEntries([{ target: chatShell }], { chatShell, body })).toBe(false);
        expect(shouldIgnoreLayoutResizeEntries([{ target: composer }], { chatShell, body })).toBe(true);

        // In sheet mode, #form_sheld resize must NOT be ignored.
        bodyClasses.add('sb-has-side-panel-sheet');
        expect(shouldIgnoreLayoutResizeEntries([{ target: composer }], { chatShell, body })).toBe(false);
    });

    test('offscreen-messages pauses .sb-mes-sized invalidation during data-sb-dock-moving and flushes once after transitionend', () => {
        const listeners = new Map();
        const attrs = new Set();
        const transitionHost = {
            hasAttribute: name => attrs.has(name),
            addEventListener: (type, fn) => {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
            },
            removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
            dispatch(type, event) {
                for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
            },
        };

        let containerWidth = 800;
        const sizedClasses = new Set(['mes', OFFSCREEN_MESSAGE_SIZED_CLASS]);
        const msg = {
            classList: {
                add: c => sizedClasses.add(c),
                remove: c => sizedClasses.delete(c),
                contains: c => sizedClasses.has(c),
            },
            getBoundingClientRect: () => ({ height: 120 }),
        };
        const container = {
            get clientWidth() { return containerWidth; },
            getBoundingClientRect: () => ({ width: containerWidth }),
            querySelectorAll: () => [msg],
            closest: () => transitionHost,
        };

        const observers = [];
        class FakeRO {
            constructor(cb) { this.cb = cb; observers.push(this); }
            observe() {}
            unobserve() {}
            disconnect() {}
        }

        const scheduledTimers = [];
        const tracker = createOffscreenMessageTracker({
            container,
            transitionHost,
            ResizeObserverImpl: FakeRO,
            setTimeoutImpl: (fn, ms) => {
                const handle = { fn, ms, cleared: false };
                scheduledTimers.push(handle);
                return handle;
            },
            clearTimeoutImpl: handle => { if (handle) handle.cleared = true; },
            widthSettleMs: 120,
        });

        // Initial baseline container observation at 800px.
        observers[1].cb([{ target: container, contentRect: { width: 800 } }]);
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        // Container width changes mid-dock transition -> must NOT clear .sb-mes-sized yet.
        attrs.add('data-sb-dock-moving');
        containerWidth = 620;
        observers[1].cb([{ target: container, contentRect: { width: 700 } }]);
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        // Transition completes on width -> invalidation flushes ONCE at final settled width (620px).
        attrs.delete('data-sb-dock-moving');
        transitionHost.dispatch('transitionend', { target: transitionHost, propertyName: 'width' });
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(false);

        // Re-mark and trigger a dock transition that ends back at the same width (<1px delta) -> no redundant invalidation.
        sizedClasses.add(OFFSCREEN_MESSAGE_SIZED_CLASS);
        attrs.add('data-sb-dock-moving');
        containerWidth = 620.4;
        observers[1].cb([{ target: container, contentRect: { width: 620.4 } }]);
        attrs.delete('data-sb-dock-moving');
        transitionHost.dispatch('transitionend', { target: transitionHost, propertyName: 'width' });
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        tracker.dispose();
    });
});

describe('Workstream 2: Conversation Mode O(N) receipts, delegated hover & cross-tab worker lock', () => {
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

describe('Workstream 3: O(N) STScript parser benchmark, Quick Reply run isolation, and MacroAutoComplete wiring', () => {
    test('parses piped STScript commands with embedded macro pipes with linear operation counts', () => {
        if (!SlashCommandParser.commands.echo) {
            SlashCommandParser.addCommandObjectUnsafe(SlashCommand.fromProps({
                name: 'echo',
                callback: (_args, value) => String(value ?? ''),
            }));
        }

        const buildScript = count => Array.from({ length: count }, (_, i) => (
            i % 50 === 0
                ? `/echo {{random::alpha|beta|gamma}} item ${i}`
                : `/echo item ${i}`
        )).join(' | ');
        const smallScript = buildScript(250);
        const largeScript = buildScript(1000);
        const parser = new SlashCommandParser();

        const closure = parser.parse(largeScript);
        expect(closure.executorList).toHaveLength(1000);
        expect(closure.executorList[0].unnamedArgumentList[0].value).toBe('{{random::alpha|beta|gamma}} item 0');
        expect(closure.executorList[999].unnamedArgumentList[0].value).toBe('item 999');

        const small = measureSlashCommandParseWork(parser, smallScript);
        const large = measureSlashCommandParseWork(parser, largeScript);

        expect(large.closure.executorList).toHaveLength(1000);
        expect(large.counts.charReads).toBeGreaterThanOrEqual(largeScript.length);
        expect(large.counts.fullTextScanCalls).toBe(0);
        expect(large.counts.nonStickyRegexTests).toBe(0);
        expect(large.counts.sliceCalls).toBeLessThanOrEqual(small.counts.sliceCalls + 2);
        expect(large.counts.slicedChars).toBeLessThanOrEqual(2 * largeScript.length);
        expect((large.counts.charReads / largeScript.length) / (small.counts.charReads / smallScript.length)).toBeLessThan(1.5);
        expect(large.counts.startsWithCalls).toBeLessThanOrEqual(Math.max(1, small.counts.startsWithCalls) * (largeScript.length / smallScript.length) * 1.5);
        expect(large.counts.toPrimitiveCalls).toBeLessThanOrEqual(Math.max(1, small.counts.toPrimitiveCalls) * (largeScript.length / smallScript.length) * 1.5);
    });

    test('incremental isInsideMacroBraces and zero-slice testSymbol preserve split-brace and escaping edge cases', () => {
        if (!SlashCommandParser.commands.echo) {
            SlashCommandParser.addCommandObjectUnsafe(SlashCommand.fromProps({
                name: 'echo',
                callback: (_args, value) => String(value ?? ''),
            }));
        }

        const parser = new SlashCommandParser();
        // Split closing brace before pipe inside macro: `{{foo}|bar}}` stays inside macro!
        const c1 = parser.parse('/echo {{foo}|bar}} | /echo after');
        expect(c1.executorList).toHaveLength(2);
        expect(c1.executorList[0].unnamedArgumentList[0].value).toBe('{{foo}|bar}}');
        expect(c1.executorList[1].unnamedArgumentList[0].value).toBe('after');

        // Strict escaping with backslash sequences before pipe.
        const c2 = parser.parse('/echo a \\| b \\\\| /echo c', true, { [PARSER_FLAG.STRICT_ESCAPING]: true });
        expect(c2.executorList).toHaveLength(2);
        expect(c2.executorList[0].unnamedArgumentList[0].value).toBe('a | b \\');
        expect(c2.executorList[1].unnamedArgumentList[0].value).toBe('c');
    });

    test('startUnnamedArgs stays inside the text when an unclosed closure moves the parser index past its end', () => {
        if (!SlashCommandParser.commands.gen) {
            SlashCommandParser.addCommandObjectUnsafe(SlashCommand.fromProps({
                name: 'gen',
                callback: (_args, value) => String(value ?? ''),
            }));
        }

        // The autocomplete path parses without verification; a missing ":}" is taken as if present, so the index ends beyond the text.
        const text = '/gen raw=x right={:   ';
        const closure = new SlashCommandParser().parse(text, false);
        const command = closure.executorList[0];
        expect(command.name).toBe('gen');
        expect(command.startUnnamedArgs).toBe(text.length);
        expect(command.endUnnamedArgs).toBeGreaterThan(text.length);

        // With the whitespace inside the text, the first trailing space stays in front of the arguments.
        const closed = new SlashCommandParser().parse('/gen raw=x    ', false).executorList[0];
        expect(closed.startUnnamedArgs).toBe('/gen raw=x '.length);
    });

    test('addCommandObjectUnsafe defers Error.stack parsing until metadata properties are actually read', () => {
        let prepareCalls = 0;
        const originalPrepare = Error.prepareStackTrace;
        Error.prepareStackTrace = (err, stack) => {
            prepareCalls++;
            return originalPrepare
                ? originalPrepare(err, stack)
                : stack.map(frame => `    at ${frame.toString()}`).join('\n');
        };

        const cmdName = `perf_lazy_meta_${Date.now()}`;
        const cmd = SlashCommand.fromProps({ name: cmdName, callback: () => '' });
        try {
            SlashCommandParser.addCommandObjectUnsafe(cmd);

            // Registration defines lazy getters and must NOT eagerly format Error.stack!
            expect(prepareCalls).toBe(0);
            expect(typeof Object.getOwnPropertyDescriptor(cmd, 'source')?.get).toBe('function');

            // First read of .source resolves once and memoizes onto a plain own data property.
            const firstSource = cmd.source;
            expect(typeof firstSource).toBe('string');
            expect(prepareCalls).toBe(1);
            expect(Object.getOwnPropertyDescriptor(cmd, 'source')?.get).toBeUndefined();
            expect(cmd.isExtension).toBe(false);
            expect(cmd.isThirdParty).toBe(false);
            expect(prepareCalls).toBe(1);
        } finally {
            Error.prepareStackTrace = originalPrepare;
            delete SlashCommandParser.commands[cmdName];
        }
    });

    test('overlapping Quick Reply runs of the same script keep their own closures, scopes and abort controllers', async () => {
        const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));
        const textArgument = () => [SlashCommandArgument.fromProps({
            description: 'text',
            typeList: [ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.CLOSURE],
        })];
        const log = [];
        const gates = [];
        const commandNames = ['qrtestsetv', 'qrtestrec', 'qrtestdefer', 'qrtestwait'];
        const addCommand = props => SlashCommandParser.addCommandObjectUnsafe(SlashCommand.fromProps({ callback: async () => '', ...props }));
        addCommand({
            name: 'qrtestsetv',
            unnamedArgumentList: textArgument(),
            callback: async (args, value) => {
                args._scope.letVariable(args.key, value);
                return '';
            },
        });
        addCommand({
            name: 'qrtestrec',
            unnamedArgumentList: textArgument(),
            callback: async (_args, value) => {
                log.push(String(value));
                return String(value);
            },
        });
        addCommand({
            name: 'qrtestdefer',
            unnamedArgumentList: textArgument(),
            callback: async (_args, closure) => {
                await new Promise(resolve => gates.push(resolve));
                return (await closure.execute())?.pipe ?? '';
            },
        });
        addCommand({
            name: 'qrtestwait',
            unnamedArgumentList: textArgument(),
            callback: async () => {
                await new Promise(resolve => gates.push(resolve));
                return '';
            },
        });

        // Same shape as executeSlashCommandsWithOptions: every run parses its own closure tree.
        const parser = new SlashCommandParser();
        executeSlashCommandsWithOptions.mockImplementation(async (text, options = {}) => {
            const closure = parser.parse(text, true, options.parserFlags ?? null, options.abortController ?? new SlashCommandAbortController());
            closure.scope.parent = options.scope;
            closure.source = options.source;
            return closure.execute();
        });
        global.document = { querySelector: () => ({ value: '', focus: () => {} }) };

        const quickReplySet = new QuickReplySet({ name: 'Overlap' });
        const runQuickReply = (message, who, abortController = null) => {
            const scope = new SlashCommandScope();
            scope.setMacro('arg::who', who);
            const qr = { message, label: 'Run', abortController, updateEditorProgress: () => {} };
            const executionOptions = abortController ? { abortController } : {};
            return quickReplySet.executeWithOptions(qr, { isRun: true, scope, executionOptions });
        };

        try {
            // Run B starts while run A waits inside its deferred closure: each body must read its own scope.
            const variableScript = '/qrtestsetv key=who {{arg::who}} | /qrtestdefer {: /qrtestrec {{var::who}} :}';
            const runA = runQuickReply(variableScript, 'A');
            await nextTick();
            const runB = runQuickReply(variableScript, 'B');
            await nextTick();
            expect(gates).toHaveLength(2);
            gates.splice(0).forEach(open => open());
            await Promise.all([runA, runB]);
            expect(log).toEqual(['A', 'B']);

            // Aborting run A must not reach run B's closure, and run A's body must not run.
            log.length = 0;
            const abortScript = '/qrtestwait go | /qrtestdefer {: /qrtestrec ran-{{arg::who}} :}';
            const abortA = new SlashCommandAbortController();
            const abortB = new SlashCommandAbortController();
            const abortedRun = runQuickReply(abortScript, 'A', abortA);
            await nextTick();
            const otherRun = runQuickReply(abortScript, 'B', abortB);
            await nextTick();
            gates.splice(0).forEach(open => open());
            await nextTick();
            abortA.abort('stop A');
            gates.splice(0).forEach(open => open());
            await Promise.allSettled([abortedRun, otherRun]);
            expect(log).toEqual(['ran-B']);
        } finally {
            gates.splice(0).forEach(open => open());
            executeSlashCommandsWithOptions.mockImplementation(async () => ({ pipe: '' }));
            for (const name of commandNames) {
                delete SlashCommandParser.commands[name];
            }
        }
    });

    test('a command removed from the registry is unknown to the next Quick Reply run of the same script', async () => {
        const calls = [];
        SlashCommandParser.addCommandObjectUnsafe(SlashCommand.fromProps({
            name: 'qrtestgone',
            callback: async (_args, value) => {
                calls.push(String(value));
                return '';
            },
            unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'text', typeList: [ARGUMENT_TYPE.STRING] })],
        }));
        const parser = new SlashCommandParser();
        executeSlashCommandsWithOptions.mockImplementation(async (text, options = {}) => {
            const closure = parser.parse(text, true, options.parserFlags ?? null, new SlashCommandAbortController());
            closure.scope.parent = options.scope;
            return closure.execute();
        });
        global.document = { querySelector: () => ({ value: '', focus: () => {} }) };
        const quickReplySet = new QuickReplySet({ name: 'Removal' });
        const runScript = () => quickReplySet.executeWithOptions(
            { message: '/qrtestgone x', label: 'Run', updateEditorProgress: () => {} },
            { isRun: true, scope: new SlashCommandScope() },
        );

        try {
            await runScript();
            expect(calls).toEqual(['x']);
            delete SlashCommandParser.commands.qrtestgone;
            await expect(runScript()).rejects.toThrow(/Unknown command/);
            expect(calls).toEqual(['x']);
        } finally {
            executeSlashCommandsWithOptions.mockImplementation(async () => ({ pipe: '' }));
            delete SlashCommandParser.commands.qrtestgone;
        }
    });

    test('MacroAutoComplete gates MacroParser calls on shouldShowNormally && text.includes("{{")', () => {
        // Default: showInAllMacroFields=false -> must short-circuit before findMacroAtCursor/findUnclosedScopes.
        expect(shouldActivateMacroAutocomplete('{{user}} hello', 8, { isForced: false, autocompleteMode: MACRO_AUTOCOMPLETE_MODE.DEFAULT })).toBe(false);
        expect(mockFindMacroAtCursor).not.toHaveBeenCalled();
        expect(mockFindUnclosedScopes).not.toHaveBeenCalled();

        // Enabled mode, plain prose without '{{' -> must short-circuit without parsing!
        mockPowerUser.stscript.autocomplete.showInAllMacroFields = true;
        expect(shouldActivateMacroAutocomplete('Plain narrative text without macros.', 20)).toBe(false);
        expect(mockFindMacroAtCursor).not.toHaveBeenCalled();
        expect(mockFindUnclosedScopes).not.toHaveBeenCalled();

        // Enabled mode WITH '{{' -> proceeds to macro check.
        expect(shouldActivateMacroAutocomplete('Hello {{', 8)).toBe(true);
    });

    test('MacroAutoComplete observer wires data-macros inputs added inside message text and skips prose', async () => {
        const dom = new JSDOM(`<!doctype html><body>
            <div id="chat"><div class="mes"><div class="mes_block">
                <div class="mes_text"></div>
                <div class="mes_reasoning"></div>
            </div></div></div>
            <div id="elsewhere"></div>
        </body>`);
        const { window } = dom;
        Object.assign(global, {
            window,
            document: window.document,
            Element: window.Element,
            HTMLTextAreaElement: window.HTMLTextAreaElement,
            HTMLInputElement: window.HTMLInputElement,
        });
        const observer = new window.MutationObserver(processMacroAutoCompleteMutations);
        observer.observe(window.document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-macros'],
        });
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const mesText = window.document.querySelector('#chat .mes_text');
        const mesReasoning = window.document.querySelector('#chat .mes_reasoning');
        mockAutoCompleteTargets.length = 0;

        try {
            // messageEdit() appends this textarea straight into .mes_text.
            const editTextarea = window.document.createElement('textarea');
            editTextarea.id = 'curEditTextarea';
            editTextarea.dataset.macros = '';
            mesText.append(editTextarea);
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea]);

            // A real input inside a wrapper that is added to message text is found as well.
            const wrapper = window.document.createElement('div');
            const nestedInput = window.document.createElement('input');
            nestedInput.dataset.macros = 'true';
            wrapper.append(nestedInput);
            mesReasoning.append(wrapper);
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea, nestedInput]);

            // An existing field in message text that gains data-macros later is wired too.
            const lateTextarea = window.document.createElement('textarea');
            mesText.append(lateTextarea);
            await flush();
            lateTextarea.dataset.macros = '';
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea, nestedInput, lateTextarea]);

            // Prose churn adds no field and wires nothing.
            const paragraph = window.document.createElement('p');
            paragraph.innerHTML = 'Some <em>formatted</em> <span>reply</span> text';
            mesText.append(paragraph, window.document.createTextNode(' more'));
            await flush();
            expect(mockAutoCompleteTargets).toHaveLength(3);

            // The same field outside message text is wired as before.
            const otherTextarea = window.document.createElement('textarea');
            otherTextarea.dataset.macros = '';
            window.document.getElementById('elsewhere').append(otherTextarea);
            await flush();
            expect(mockAutoCompleteTargets).toHaveLength(4);
            expect(mockAutoCompleteTargets[3]).toBe(otherTextarea);
        } finally {
            observer.disconnect();
            delete global.HTMLTextAreaElement;
            delete global.HTMLInputElement;
        }
    });
});

describe('Workstream 4: editor session, picker windowing, list-focus cleanup, motion batching, QuickReply & CSS fixes', () => {
    test('session.js schedules zero intervals when clean and arms a single one-shot draft timer only on edits', () => {
        let model = { name: 'Alice' };
        let snapshotCalls = 0;
        const setIntervalSpy = jest.fn(() => 999);
        const clearIntervalSpy = jest.fn();
        const timeouts = new Map();
        let nextTimeoutId = 1;
        const timers = {
            setInterval: setIntervalSpy,
            clearInterval: clearIntervalSpy,
            setTimeout: jest.fn((fn, ms) => {
                const id = nextTimeoutId++;
                timeouts.set(id, { fn, ms });
                return id;
            }),
            clearTimeout: jest.fn(id => timeouts.delete(id)),
        };
        const drafts = { read: jest.fn(() => null), write: jest.fn(), remove: jest.fn() };
        const session = createEditorSession({
            captureSnapshot: () => { snapshotCalls++; return { ...model }; },
            restoreSnapshot: s => { model = { ...s }; },
            persist: async () => {},
            drafts,
            timers,
        });

        session.open({ mode: 'edit', entityId: 'alice.png' });
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(timeouts.size).toBe(0);

        const callsAfterOpen = snapshotCalls;
        expect(drafts.write).not.toHaveBeenCalled();
        expect(snapshotCalls).toBe(callsAfterOpen);

        // Editing arms one-shot dirty debounce (300ms) + one-shot draft timer (5000ms).
        model.name = 'Alice Updated';
        session.changed();
        const scheduledMs = [...timeouts.values()].map(t => t.ms).sort((a, b) => a - b);
        expect(scheduledMs).toEqual([DIRTY_DEBOUNCE_MS, DRAFT_INTERVAL_MS]);

        // Fire the 5s draft timeout once -> writes draft and does NOT reschedule itself.
        const draftEntry = [...timeouts.entries()].find(([, v]) => v.ms === DRAFT_INTERVAL_MS);
        timeouts.delete(draftEntry[0]);
        draftEntry[1].fn();
        expect(drafts.write).toHaveBeenCalledTimes(1);
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(false);

        // Another edit re-arms the one-shot draft timer; markSaved cancels it cleanly.
        model.name = 'Alice v3';
        session.changed();
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(true);
        session.markSaved();
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(false);
        session.close();
    });

    test('sillybunny-motion.js separates layout reads from writes in captureListChange and applyListChange', () => {
        const events = [];
        class FakeHTMLElement {
            constructor(id, top) {
                this.id = id;
                this.dataset = { id };
                this.isConnected = true;
                this.inert = false;
                this._top = top;
                this.style = {
                    getPropertyValue: () => '',
                    getPropertyPriority: () => '',
                    setProperty: () => {},
                    removeProperty: () => {},
                };
            }
            getBoundingClientRect() {
                events.push(`read:${this.id}`);
                return { left: 0, top: this._top, width: 200, height: 40 };
            }
            animate() {
                events.push(`write:animate:${this.id}`);
                return { cancel() {}, finished: new Promise(() => {}) };
            }
        }
        global.HTMLElement = FakeHTMLElement;
        global.window = { matchMedia: () => ({ matches: false }) };
        global.document = { body: { classList: { contains: () => false } } };

        const items = [
            new FakeHTMLElement('a', 0),
            new FakeHTMLElement('b', 40),
            new FakeHTMLElement('c', 80),
        ];
        const container = new FakeHTMLElement('list', 0);
        container.querySelectorAll = () => items;

        const snap = captureListChange(container);
        events.length = 0;

        // Reorder items and move positions.
        items[0]._top = 80;
        items[2]._top = 0;
        applyListChange(snap);

        const firstWriteIdx = events.findIndex(e => e.startsWith('write:'));
        const lastReadIdx = events.reduce((acc, e, idx) => (e.startsWith('read:') ? idx : acc), -1);
        expect(firstWriteIdx).toBeGreaterThan(-1);
        expect(lastReadIdx).toBeGreaterThan(-1);
        // Every getBoundingClientRect read MUST finish before the first animation write!
        expect(lastReadIdx).toBeLessThan(firstWriteIdx);
    });

    test('watchExtensionSettings observers disconnect on close and reconnect on reopen', () => {
        const createdObservers = [];
        class FakeHTMLElement {
            constructor() {
                this.isConnected = true;
                this.dataset = {};
                this.id = '';
            }
            querySelectorAll() { return []; }
            addEventListener() {}
        }
        class FakeMO {
            constructor(cb) {
                this.cb = cb;
                this.observing = false;
                this.disconnectCount = 0;
                this.observeCount = 0;
                createdObservers.push(this);
            }
            observe() { this.observing = true; this.observeCount++; }
            disconnect() { this.observing = false; this.disconnectCount++; }
            takeRecords() { return []; }
        }
        global.HTMLElement = FakeHTMLElement;
        global.MutationObserver = FakeMO;

        const scope = new FakeHTMLElement();
        watchExtensionSettings(scope);
        expect(createdObservers).toHaveLength(1);
        expect(createdObservers[0].observing).toBe(true);

        disconnectExtensionSettingsObservers();
        expect(createdObservers[0].observing).toBe(false);
        expect(createdObservers[0].disconnectCount).toBe(1);

        reconnectExtensionSettingsObservers();
        expect(createdObservers[0].observing).toBe(true);
        expect(createdObservers[0].observeCount).toBe(2);

        // Leave clean paused=false state.
        scope.isConnected = false;
        reconnectExtensionSettingsObservers();
    });

    test('Quick Reply modal rules keep the specificity that :has(#qr--modalEditor) gave them', () => {
        const qrSelectors = listStyleSelectors(readPublic('scripts/extensions/quick-reply/style.css'));
        const markerSelectors = qrSelectors.filter(selector => selector.includes('sb-qr-modal-editor-popup'));
        expect(markerSelectors.length).toBeGreaterThan(200);
        for (const selector of markerSelectors) {
            // The former :has(#qr--modalEditor) carried one ID; a bare class marker would lose to dialog chrome rules.
            expect(`${selector} -> ${selectorSpecificity(selector)[0] >= 1}`).toBe(`${selector} -> true`);
        }

        // While a script runs, the popup hides its own button row; the dialog chrome rule that shows it must lose.
        const themeSelectors = listStyleSelectors(readPublic('css/sillybunny-theme.css'));
        const chromeControls = 'dialog.popup.sb-dialog > .sb-dialog__header > .popup-controls';
        expect(themeSelectors).toContain(chromeControls);
        const hidingRule = qrSelectors.find(selector => selector.includes('sb-qr-modal-editor-executing') && selector.endsWith('.popup-controls'));
        expect(hidingRule).toBeDefined();
        expect(compareSpecificity(selectorSpecificity(hidingRule), selectorSpecificity(chromeControls))).toBeGreaterThan(0);
    });

    test('picker windowing, folder/tag focus cleanup, settings panel memoization, agent-list visibility gate, QuickReply & CSS hazards', () => {
        const pickerSrc = readPublic('scripts/sillybunny-editor/picker.js');
        expect(pickerSrc).toContain('RETAINED_ROWS_LIMIT');
        expect(pickerSrc).toContain('renderPagedOptions');
        expect(pickerSrc).toContain('reconcileChildren');

        const folderSrc = readPublic('scripts/sillybunny-folder-manager.js');
        expect(folderSrc).toContain('focusHandle.destroy()');
        expect(folderSrc).toContain('createDocumentFragment');

        const tagSrc = readPublic('scripts/sillybunny-tag-manager.js');
        expect(tagSrc).toContain('memberFocusHandle?.destroy()');
        expect(tagSrc).toContain('focusHandle.destroy()');
        expect(tagSrc).toContain('new Set(Object.entries(state.tagMap)');
        expect(tagSrc).toContain('createDocumentFragment');

        const tabsSrc = readPublic('scripts/sillybunny-tabs.js');
        const presentationSrc = readPublic('scripts/sillybunny-settings-presentation.js');
        expect(tabsSrc).toContain('composeSettingsPanel(');
        expect(presentationSrc).toContain('sbNormalizedSettingsPanels');
        expect(tabsSrc).toContain('disconnectExtensionSettingsObservers()');
        expect(tabsSrc).toContain('reconnectExtensionSettingsObservers()');

        const agentSrc = readPublic('scripts/extensions/in-chat-agents/ui/agent-list.js');
        expect(agentSrc).toContain('dirtyWhileHidden');
        expect(agentSrc).toContain('!controller.isVisible()');

        const qrJs = readPublic('scripts/extensions/quick-reply/src/QuickReply.js');
        expect(qrJs).toContain('loadQrEditorTemplateHtml');
        expect(qrJs).toContain('sb-qr-modal-editor-popup');
        expect(qrJs).toContain('inputOgMo.disconnect()');
        expect(qrJs).toContain('this.cloneObserver?.disconnect()');
        expect(qrJs).not.toContain('updateSyntaxLoop');

        const qrCss = readPublic('scripts/extensions/quick-reply/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(qrCss).not.toContain(':has(#qr--modalEditor');
        expect(qrCss).toContain('.sb-qr-modal-editor-popup');
        expect(qrCss).toContain('-webkit-backdrop-filter: unset;');
        expect(qrCss).toContain('backdrop-filter: unset;');

        const archiveSrc = readPublic('scripts/extensions/sillybunny-chats-archive/index.js');
        expect(archiveSrc).toContain('isButtonMounted');
        expect(archiveSrc).toContain('observer.observe(buttonContainer, { childList: true })');

        const brandsCss = readPublic('css/brands.min.css');
        expect(brandsCss).toContain('font-display:swap');
        expect(brandsCss).not.toContain('font-display:block');
    });
});

describe('Workstream 5: cold-load pollers, structuredClone polyfill gate, and locale application', () => {
    test('zero setInterval pollers remain in BunnyPresetTools, ChatCompletionTabs, and extensions.js menu watcher', () => {
        const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

        const bptSrc = stripComments(readPublic('scripts/extensions/third-party/BunnyPresetTools/content.js'));
        expect(bptSrc).not.toMatch(/setInterval\s*\(\s*bootstrap/);
        expect(bptSrc).toContain('stopBootstrapMountObserver');

        const tabMgrSrc = stripComments(readPublic('scripts/extensions/third-party/ChatCompletionTabs/components/tab-manager.js'));
        expect(tabMgrSrc).not.toMatch(/setInterval\s*\(/);

        const extSrc = stripComments(readPublic('scripts/extensions.js'));
        expect(extSrc).not.toMatch(/setInterval\s*\(\s*showHideExtensionsMenu/);
        expect(extSrc).toContain('extensionsMenuObserver?.disconnect()');
    });

    test('TabManager uses event lifecycle hooks without creating any setInterval and tears down on destroy', () => {
        const onSpy = jest.fn();
        const removeListenerSpy = jest.fn();
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        global.SillyTavern = {
            getContext: () => ({
                eventSource: { on: onSpy, removeListener: removeListenerSpy },
                eventTypes: {
                    APP_READY: 'app_ready',
                    SETTINGS_LOADED_AFTER: 'settings_loaded_after',
                    MAIN_API_CHANGED: 'main_api_changed',
                    OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
                },
            }),
        };
        global.document = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            querySelector: () => null,
            querySelectorAll: () => [],
        };

        const manager = new TabManager({
            containerSelector: '#test',
            tabs: { a: { label: 'A', icon: '', contentSelectors: [] } },
            checkCondition: () => false,
        });

        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(onSpy).toHaveBeenCalledTimes(4);

        manager.destroy();
        expect(removeListenerSpy).toHaveBeenCalledTimes(4);
        expect(global.document.removeEventListener).toHaveBeenCalledTimes(1);
        setIntervalSpy.mockRestore();
        delete global.SillyTavern;
    });

    test('structured-clone monkey-patch skips static import when native structuredClone exists', async () => {
        const src = readPublic('lib/structured-clone/monkey-patch.js');
        expect(src).not.toMatch(/^\s*import\s+structuredClone/m);
        expect(src).toContain('await import(\'./index.js\')');

        // Executing the module when native structuredClone exists leaves native function intact.
        const nativeRef = global.structuredClone;
        await import('../../../public/lib/structured-clone/monkey-patch.js');
        expect(global.structuredClone).toBe(nativeRef);
    });

    test('initLocales translates every [data-i18n] element in one pass and the observer then translates added ones', async () => {
        const dom = new JSDOM(`<!doctype html><html><body>
            <span id="visible" data-i18n="hello">hello</span>
            <div hidden id="panel"></div>
        </body></html>`);
        const { window } = dom;
        const panel = window.document.getElementById('panel');
        const localeMap = { hello: 'hola', late: 'tarde' };
        for (let i = 0; i < 250; i++) {
            const item = window.document.createElement('span');
            item.dataset.i18n = `item_${i}`;
            item.textContent = `item_${i}`;
            panel.append(item);
            localeMap[`item_${i}`] = `elemento_${i}`;
        }

        const storage = new Map([['language', 'es']]);
        const yieldSpy = jest.fn(async () => {});
        const jqueryShim = target => ({
            find: selector => ({
                each: callback => [...target.querySelectorAll(selector)].forEach((element, index) => callback.call(element, index, element)),
                filter: () => ({ append: () => {}, each: () => {}, on: () => {}, val: () => {} }),
            }),
        });
        Object.assign(global, {
            window,
            document: window.document,
            Document: window.Document,
            Element: window.Element,
            Node: window.Node,
            MutationObserver: window.MutationObserver,
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, String(value)),
                removeItem: key => storage.delete(key),
            },
            scheduler: { yield: yieldSpy },
            $: jqueryShim,
            fetch: jest.fn(async url => ({
                ok: true,
                json: async () => (String(url).includes('lang.json') ? [{ lang: 'es', display: 'Español' }] : localeMap),
            })),
        });

        try {
            const i18nModule = await import(`../../../public/scripts/i18n.js?initial_locale=${Date.now()}`);
            await i18nModule.initLocales();

            // One synchronous pass leaves no gap between applying the locale and attaching the observer.
            expect(yieldSpy).not.toHaveBeenCalled();
            expect(window.document.getElementById('visible').textContent).toBe('hola');
            expect(panel.firstElementChild.textContent).toBe('elemento_0');
            expect(panel.lastElementChild.textContent).toBe('elemento_249');

            const added = window.document.createElement('span');
            added.dataset.i18n = 'late';
            added.textContent = 'late';
            window.document.body.append(added);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(added.textContent).toBe('tarde');
        } finally {
            delete global.Document;
            delete global.Node;
        }
    });
});
