import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, describe, expect, jest, test } from '@jest/globals';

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

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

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
    sendSystemMessage: jest.fn(),
    substituteParams: jest.fn(text => text),
    this_chid: 0,
}));

await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    callGenericPopup: jest.fn(),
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
    escapeHtml: value => value,
    includesIgnoreCaseAndAccents: (text, searchTerm) => String(text).toLowerCase().includes(String(searchTerm).toLowerCase()),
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

const { executeSlashCommandsWithOptions } = await import('../../../public/scripts/slash-commands.js');
const { SlashCommand } = await import('../../../public/scripts/slash-commands/SlashCommand.js');
const { SlashCommandAbortController } = await import('../../../public/scripts/slash-commands/SlashCommandAbortController.js');
const { ARGUMENT_TYPE, SlashCommandArgument } = await import('../../../public/scripts/slash-commands/SlashCommandArgument.js');
const { SlashCommandParser } = await import('../../../public/scripts/slash-commands/SlashCommandParser.js');
const { SlashCommandScope } = await import('../../../public/scripts/slash-commands/SlashCommandScope.js');
const { QuickReplySet } = await import('../../../public/scripts/extensions/quick-reply/src/QuickReplySet.js');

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

describe('Quick Reply run isolation', () => {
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
});
