import { afterEach, describe, expect, jest, test } from '@jest/globals';

function isArrayIndexKey(prop) {
    if (typeof prop !== 'string' || prop.length === 0) return false;
    const index = Number(prop);
    return Number.isInteger(index) && index >= 0 && String(index) === prop;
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
const { SlashCommand } = await import('../../../public/scripts/slash-commands/SlashCommand.js');
const { PARSER_FLAG, SlashCommandParser } = await import('../../../public/scripts/slash-commands/SlashCommandParser.js');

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

describe('O(N) STScript parser benchmark', () => {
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
});
