/* global globalThis */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { resolveExtensionManifestRegistration } from '../../../public/scripts/extension-boot-lifecycle/index.js';

const mockObjectStore = {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
};

const mockCharacters = [{ chat: 'chat-alpha' }];
const mockScriptState = {
    this_chid: 0,
    main_api: 'openai',
    online_status: 'connected',
};

const mockGroupState = {
    groups: [],
    selected_group: null,
};

const mockOaiSettings = {
    chat_completion_source: 'openai',
    openai_model: 'gpt-4o',
};

const mockPowerUser = {
    tokenizer: 12,
    token_padding: 64,
};

const hashInputs = [];

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    localforage: {
        createInstance: () => mockObjectStore,
    },
}));

await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: mockCharacters,
    event_types: { ONLINE_STATUS_CHANGED: 'online_status_changed' },
    eventSource: { on: jest.fn() },
    get main_api() {
        return mockScriptState.main_api;
    },
    nai_settings: {},
    get online_status() {
        return mockScriptState.online_status;
    },
    get this_chid() {
        return mockScriptState.this_chid;
    },
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    chat_completion_sources: {
        OPENAI: 'openai',
        OPENAI_RESPONSES: 'openai_responses',
        KOBOLDCPP: 'koboldcpp',
    },
    getChatCompletionModel: () => '',
    model_list: [],
    oai_settings: mockOaiSettings,
}));

await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    get groups() {
        return mockGroupState.groups;
    },
    get selected_group() {
        return mockGroupState.selected_group;
    },
}));

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    getStringHash: jest.fn((value) => {
        const str = String(value);
        hashInputs.push(str);
        let hash = 5381;
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
        }
        return hash;
    }),
    debounce: (fn) => fn,
    resetScrollHeight: jest.fn(async () => undefined),
}));

await jest.unstable_mockModule('../../../public/scripts/kai-settings.js', () => ({
    kai_flags: {},
    kai_settings: {},
}));

await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
    textgen_types: {},
    textgenerationwebui_settings: { type: 'ooba' },
    getTextGenServer: jest.fn(() => ''),
    getTextGenModel: jest.fn(() => ''),
}));

await jest.unstable_mockModule('../../../public/scripts/textgen-models.js', () => ({
    getCurrentDreamGenModelTokenizer: jest.fn(),
    getCurrentOpenRouterModelTokenizer: jest.fn(),
    openRouterModels: [],
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-koboldcpp-models.js', () => ({
    countKoboldCppChatTokens: jest.fn(),
    isKoboldCppChatCompletion: () => false,
}));

await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
    getContext: () => ({ chat: [] }),
    renderExtensionTemplateAsync: jest.fn(async () => '<div></div>'),
}));

await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommand.js', () => ({
    SlashCommand: { fromProps: (props) => props },
}));

await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandParser.js', () => ({
    SlashCommandParser: { addCommandObject: jest.fn() },
}));

await jest.unstable_mockModule('../../../public/scripts/constants.js', () => ({
    debounce_timeout: { relaxed: 0 },
}));

await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    POPUP_TYPE: { TEXT: 1 },
    callGenericPopup: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings) => strings[0],
}));

const {
    MAX_CACHED_CHATS,
    MAX_CACHE_ENTRIES_PER_CHAT,
    MAX_PERSISTED_ENTRIES_PER_CHAT,
    countTokensOpenAIAsync,
    getOpenAIMessageHash,
    getTextTokensAsync,
    getTokenCacheStatsForTests,
    getTokenCountAsync,
    guesstimateOpenAIMessage,
    isTokenCacheDirty,
    loadTokenCache,
    primeOpenAITokenCache,
    resetTokenCache,
    resetTokenizerPerfStateForTests,
    saveTokenCache,
    tokenizers,
} = await import('../../../public/scripts/tokenizers.js');

const { drawChunks } = await import('../../../public/scripts/extensions/token-counter/index.js');

// Load a second tokenizers.js instance bound to a non-OpenAI main_api so local plain-text
// /api/tokenizers/count-batch coalescing and 404 fallback are tested against real ESM bindings.
jest.resetModules();
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: mockCharacters,
    event_types: { ONLINE_STATUS_CHANGED: 'online_status_changed' },
    eventSource: { on: jest.fn() },
    main_api: 'textgenerationwebui',
    nai_settings: {},
    online_status: 'connected',
    this_chid: 0,
}));
const localTokenizers = await import('../../../public/scripts/tokenizers.js');

const indexHtmlSource = readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8');
const scriptSource = readFileSync(new URL('../../../public/script.js', import.meta.url), 'utf8');
const backgroundsSource = readFileSync(new URL('../../../public/scripts/backgrounds.js', import.meta.url), 'utf8');
const extensionsSource = readFileSync(new URL('../../../public/scripts/extensions.js', import.meta.url), 'utf8');
const splashSource = readFileSync(new URL('../../../public/scripts/sillybunny-splash.js', import.meta.url), 'utf8');
const ttsSource = readFileSync(new URL('../../../public/scripts/extensions/tts/index.js', import.meta.url), 'utf8');
const quickReplySource = readFileSync(new URL('../../../public/scripts/extensions/quick-reply/index.js', import.meta.url), 'utf8');
const inChatAgentsSource = readFileSync(new URL('../../../public/scripts/extensions/in-chat-agents/index.js', import.meta.url), 'utf8');
const catalogueSource = readFileSync(new URL('../../../public/scripts/extensions/in-chat-agents/catalogue.js', import.meta.url), 'utf8');

function extractSliceBetween(source, startMarker, endMarker) {
    const startIndex = source.indexOf(startMarker);
    if (startIndex < 0) {
        throw new Error(`Missing start marker: ${startMarker}`);
    }
    const endIndex = source.indexOf(endMarker, startIndex);
    if (endIndex < 0) {
        throw new Error(`Missing end marker: ${endMarker}`);
    }
    return source.slice(startIndex, endIndex);
}

/**
 * Runs the real firstLoadInit() from script.js in a vm sandbox. Every function it calls is a stub that resolves on a later
 * tick, except the ones in `overrides`, so the test observes the order that boot gives to the stubs it cares about.
 * @param {Record<string, unknown>} overrides Sandbox entries that replace the generated stubs.
 */
function createFirstLoadInitSandbox(overrides = {}) {
    const bootSlice = extractSliceBetween(scriptSource, 'async function firstLoadInit() {', 'async function fixViewport() {');
    const notCalls = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'async', 'await', 'return', 'typeof']);
    const callNames = new Set(
        Array.from(bootSlice.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g), match => match[1]).filter(name => !notCalls.has(name)),
    );

    const listeners = new Map();
    const eventSource = {
        on: (name, listener) => {
            listeners.set(name, [...(listeners.get(name) ?? []), listener]);
        },
        emit: async (name, ...args) => {
            for (const listener of listeners.get(name) ?? []) {
                await listener(...args);
            }
        },
    };
    const eventTypes = new Proxy({}, { get: (_target, name) => String(name) });
    const nextTick = () => new Promise(resolve => setImmediate(resolve));

    const sandbox = {
        console,
        toastr: { error: jest.fn(), info: jest.fn() },
        t: (strings) => strings[0],
        document: { querySelector: () => null },
        window: {
            requestIdleCallback: (callback) => setImmediate(callback),
            setTimeout: (callback) => setImmediate(callback),
            addEventListener: jest.fn(),
        },
        ToolManager: { initToolSlashCommands: jest.fn() },
        FILTER_TYPES: { TAG: 'tag' },
        power_user: {},
        tags: [],
        tag_map: {},
        characters: [],
        groups: [],
        accountStorage: {},
        entitiesFilter: {},
        user_avatar: 'user-default.png',
        showdown: {},
        event_types: eventTypes,
        eventSource,
    };
    // Functions that boot passes as values instead of calling.
    for (const name of [...callNames, 'forgetAllCardScripts', 'executeSlashCommandsWithOptions']) {
        sandbox[name] = jest.fn(nextTick);
    }
    sandbox.beginBootApiPrefetch = jest.fn(() => () => undefined);
    Object.assign(sandbox, overrides);
    sandbox.globalThis = sandbox;

    vm.runInNewContext(bootSlice, sandbox);
    return { sandbox, eventSource };
}

describe('tokenizers O(1) Map LRU, dirty flag, microtask batching, and multimodal hashing', () => {
    beforeEach(() => {
        resetTokenizerPerfStateForTests();
        localTokenizers.resetTokenizerPerfStateForTests();
        mockObjectStore.getItem.mockReset().mockResolvedValue(null);
        mockObjectStore.setItem.mockReset().mockResolvedValue(undefined);
        mockObjectStore.removeItem.mockReset().mockResolvedValue(undefined);
        mockCharacters[0].chat = 'chat-alpha';
        mockScriptState.this_chid = 0;
        mockScriptState.main_api = 'openai';
        mockOaiSettings.chat_completion_source = 'openai';
        mockOaiSettings.openai_model = 'gpt-4o';
        hashInputs.length = 0;
        globalThis.jQuery = { ajax: jest.fn() };
        globalThis.toastr = { success: jest.fn(), info: jest.fn() };
    });

    test('evicts oldest per-chat and chat-bucket LRU entries only on insert overflow while promoting hits in O(1)', async () => {
        const totalInsertions = MAX_CACHE_ENTRIES_PER_CHAT + 2;
        const messages = Array.from({ length: totalInsertions }, (_, index) => ({
            role: 'user',
            content: `lru-entry-${index}`,
        }));

        globalThis.jQuery.ajax.mockResolvedValueOnce({
            token_counts: messages.slice(0, MAX_CACHE_ENTRIES_PER_CHAT).map((_, i) => i + 10),
        });
        await primeOpenAITokenCache(messages.slice(0, MAX_CACHE_ENTRIES_PER_CHAT));
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(MAX_CACHE_ENTRIES_PER_CHAT);

        // Touch entry 0 so it moves to the MRU tail without triggering any network request or eviction.
        expect(await countTokensOpenAIAsync(messages[0], true)).toBe(10);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(MAX_CACHE_ENTRIES_PER_CHAT);

        // Insert 2 more entries: entries 1 and 2 must be evicted while entry 0 stays cached.
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_counts: [901, 902] });
        await primeOpenAITokenCache(messages.slice(MAX_CACHE_ENTRIES_PER_CHAT));
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(MAX_CACHE_ENTRIES_PER_CHAT);

        expect(await countTokensOpenAIAsync(messages[0], true)).toBe(10);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(2);

        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 777 });
        expect(await countTokensOpenAIAsync(messages[1], true)).toBe(777);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(3);

        // Verify chat-level LRU cap (MAX_CACHED_CHATS = 20) and promotion on hit.
        resetTokenizerPerfStateForTests();
        for (let chatIdx = 0; chatIdx < MAX_CACHED_CHATS; chatIdx++) {
            mockCharacters[0].chat = `chat-${chatIdx}`;
            globalThis.jQuery.ajax.mockResolvedValueOnce({ token_counts: [chatIdx + 1] });
            await primeOpenAITokenCache([{ role: 'user', content: `seed-${chatIdx}` }]);
        }
        expect(getTokenCacheStatsForTests().chatCount).toBe(MAX_CACHED_CHATS);

        // Promote chat-0 to MRU, then insert chat-20 -> chat-1 is evicted, chat-0 survives.
        mockCharacters[0].chat = 'chat-0';
        expect(await countTokensOpenAIAsync({ role: 'user', content: 'seed-0' }, true)).toBe(1);

        mockCharacters[0].chat = `chat-${MAX_CACHED_CHATS}`;
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_counts: [99] });
        await primeOpenAITokenCache([{ role: 'user', content: 'seed-overflow' }]);

        const stats = getTokenCacheStatsForTests();
        expect(stats.chatCount).toBe(MAX_CACHED_CHATS);
        expect(stats.chatKeys).toContain('chat-0');
        expect(stats.chatKeys).not.toContain('chat-1');
    });

    test.each([501, 1000, 2000])('keeps every count of a %i-message prompt cached across generations', async (messageCount) => {
        const messages = Array.from({ length: messageCount }, (_, index) => ({
            role: 'user',
            content: `working-set-${messageCount}-${index}`,
        }));
        globalThis.jQuery.ajax.mockImplementation(async (options) => ({
            token_counts: JSON.parse(options.data).map((_, index) => index + 1),
        }));

        await primeOpenAITokenCache(messages);
        const requestsAfterPriming = globalThis.jQuery.ajax.mock.calls.length;

        // The prompt builder walks the same messages in the same order on every generation.
        for (let generation = 0; generation < 3; generation++) {
            for (const message of messages) {
                await countTokensOpenAIAsync(message, true);
            }
        }

        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(requestsAfterPriming);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(messageCount);
    });

    test('writes at most MAX_PERSISTED_ENTRIES_PER_CHAT entries per chat to IndexedDB as a plain object and keeps the rest in memory', async () => {
        const messageCount = MAX_PERSISTED_ENTRIES_PER_CHAT + 200;
        const messages = Array.from({ length: messageCount }, (_, index) => ({
            role: 'user',
            content: `persisted-${index}`,
        }));
        globalThis.jQuery.ajax.mockImplementation(async (options) => ({
            token_counts: JSON.parse(options.data).map((_, index) => index + 1),
        }));

        await primeOpenAITokenCache(messages);
        await saveTokenCache();

        expect(mockObjectStore.setItem).toHaveBeenCalledTimes(1);
        const [storeKey, savedPayload] = mockObjectStore.setItem.mock.calls[0];
        expect(storeKey).toBe('tokenCache');
        expect(Object.getPrototypeOf(savedPayload)).toBe(Object.prototype);
        const savedChat = savedPayload['chat-alpha'];
        expect(Object.getPrototypeOf(savedChat)).toBe(Object.prototype);
        expect(Object.keys(savedChat)).toHaveLength(MAX_PERSISTED_ENTRIES_PER_CHAT);
        expect(Object.values(savedChat).every(value => typeof value === 'number')).toBe(true);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(messageCount);

        // A stored chat above the persisted bound loads trimmed to it.
        mockObjectStore.getItem.mockResolvedValueOnce({
            'chat-alpha': Object.fromEntries(Array.from({ length: messageCount }, (_, index) => [`stored-${index}`, index])),
        });
        await loadTokenCache();
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(MAX_PERSISTED_ENTRIES_PER_CHAT);
    });

    test('saveTokenCache is a 0-write no-op when clean and persists once when dirty', async () => {
        mockObjectStore.getItem.mockResolvedValueOnce({
            'chat-alpha': { 'gpt-4o-seeded': 15 },
        });
        await loadTokenCache();
        expect(isTokenCacheDirty()).toBe(false);

        await saveTokenCache();
        expect(mockObjectStore.setItem).not.toHaveBeenCalled();

        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 23 });
        const msg = { role: 'assistant', content: 'fresh message' };
        expect(await countTokensOpenAIAsync(msg, true)).toBe(23);
        expect(isTokenCacheDirty()).toBe(true);

        await saveTokenCache();
        expect(mockObjectStore.setItem).toHaveBeenCalledTimes(1);
        expect(isTokenCacheDirty()).toBe(false);
        const [, savedPayload] = mockObjectStore.setItem.mock.calls[0];
        expect(typeof savedPayload['chat-alpha']).toBe('object');

        // Cache hit does not mark cache dirty; subsequent saveTokenCache stays a no-op.
        expect(await countTokensOpenAIAsync(msg, true)).toBe(23);
        expect(isTokenCacheDirty()).toBe(false);
        await saveTokenCache();
        expect(mockObjectStore.setItem).toHaveBeenCalledTimes(1);

        await resetTokenCache({ toast: false });
        expect(mockObjectStore.removeItem).toHaveBeenCalledWith('tokenCache');
        expect(getTokenCacheStatsForTests().chatCount).toBe(0);
    });

    test('coalesces concurrent local getTokenCountAsync calls into one /api/tokenizers/count-batch with in-flight deduplication', async () => {
        mockPowerUser.tokenizer = localTokenizers.tokenizers.LLAMA3;

        globalThis.jQuery.ajax.mockImplementation(async (options) => {
            expect(options.url).toBe('/api/tokenizers/count-batch');
            const body = JSON.parse(options.data);
            expect(body).toEqual({
                model: 'llama3',
                texts: ['first uncached string', 'second uncached string'],
            });
            return { counts: [14, 29] };
        });

        const results = await Promise.all([
            localTokenizers.getTokenCountAsync('first uncached string'),
            localTokenizers.getTokenCountAsync('second uncached string'),
            localTokenizers.getTokenCountAsync('first uncached string'),
        ]);

        expect(results).toEqual([14, 29, 14]);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        // Subsequent calls hit the O(1) Map LRU with zero AJAX traffic.
        expect(await localTokenizers.getTokenCountAsync('second uncached string')).toBe(29);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
    });

    test('falls back seamlessly from /api/tokenizers/count-batch 404 to individual local tokenizer endpoints and remembers unavailability', async () => {
        mockPowerUser.tokenizer = localTokenizers.tokenizers.LLAMA3;

        const requestedUrls = [];
        globalThis.jQuery.ajax.mockImplementation((options) => {
            requestedUrls.push(options.url);
            if (options.url === '/api/tokenizers/count-batch') {
                return Promise.reject({ status: 404, statusText: 'Not Found', readyState: 4 });
            }
            if (options.url === '/api/tokenizers/llama3/encode') {
                const body = JSON.parse(options.data);
                const count = body.text.includes('one') || body.text.includes('three') ? 11 : 22;
                options.success?.({ count });
                return undefined;
            }
            throw new Error(`Unexpected URL: ${options.url}`);
        });

        const firstBatch = await Promise.all([
            localTokenizers.getTokenCountAsync('fallback-one'),
            localTokenizers.getTokenCountAsync('fallback-two'),
        ]);
        expect(firstBatch).toEqual([11, 22]);
        expect(requestedUrls).toEqual([
            '/api/tokenizers/count-batch',
            '/api/tokenizers/llama3/encode',
            '/api/tokenizers/llama3/encode',
        ]);
        expect(localTokenizers.getTokenCacheStatsForTests().countBatchEndpointAvailable).toBe(false);

        // Next concurrent batch skips the 404 round-trip directly to local endpoints.
        requestedUrls.length = 0;
        const secondBatch = await Promise.all([
            localTokenizers.getTokenCountAsync('fallback-three'),
            localTokenizers.getTokenCountAsync('fallback-four'),
        ]);
        expect(secondBatch).toEqual([11, 22]);
        expect(requestedUrls).toEqual([
            '/api/tokenizers/llama3/encode',
            '/api/tokenizers/llama3/encode',
        ]);
    });

    describe('a failed tokenizer request answers with an estimate that is not cached as an exact count', () => {
        const sessionStore = new Map();
        let consoleErrorSpy;

        beforeEach(() => {
            mockPowerUser.tokenizer = localTokenizers.tokenizers.LLAMA3;
            sessionStore.clear();
            globalThis.sessionStorage = {
                getItem: (key) => sessionStore.get(key) ?? null,
                setItem: (key, value) => sessionStore.set(key, String(value)),
            };
            consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
            consoleErrorSpy.mockRestore();
            delete globalThis.sessionStorage;
        });

        test('a single text whose HTTP count fails is counted again on the next call', async () => {
            const text = 'a text whose first count request fails';
            let serverUp = false;
            globalThis.jQuery.ajax.mockImplementation((options) => {
                if (options.url !== '/api/tokenizers/llama3/encode') {
                    throw new Error(`Unexpected URL: ${options.url}`);
                }
                if (serverUp) {
                    options.success({ count: 7 });
                } else {
                    options.error({ status: 500 });
                }
                return undefined;
            });

            const estimate = await localTokenizers.getTokenCountAsync(text);
            expect(estimate).toBe(localTokenizers.guesstimate(text));
            expect(localTokenizers.isTokenCacheDirty()).toBe(false);
            expect(localTokenizers.getTokenCacheStatsForTests().currentChatSize).toBe(0);

            serverUp = true;
            expect(await localTokenizers.getTokenCountAsync(text)).toBe(7);
            expect(localTokenizers.getTokenCacheStatsForTests().currentChatSize).toBe(1);

            // The exact count is cached: no further request.
            globalThis.jQuery.ajax.mockClear();
            expect(await localTokenizers.getTokenCountAsync(text)).toBe(7);
            expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
        });

        test('texts whose batch and per-text fallback both fail are counted again on the next call', async () => {
            let serverUp = false;
            globalThis.jQuery.ajax.mockImplementation((options) => {
                if (options.url === '/api/tokenizers/count-batch') {
                    return Promise.reject({ status: 500, statusText: 'Server Error', readyState: 4 });
                }
                if (options.url === '/api/tokenizers/llama3/encode') {
                    if (serverUp) {
                        options.success({ count: 9 });
                    } else {
                        options.error({ status: 500 });
                    }
                    return undefined;
                }
                throw new Error(`Unexpected URL: ${options.url}`);
            });

            const texts = ['batch failure one', 'batch failure two'];
            const estimates = await Promise.all(texts.map(text => localTokenizers.getTokenCountAsync(text)));
            expect(estimates).toEqual(texts.map(text => localTokenizers.guesstimate(text)));
            expect(localTokenizers.getTokenCacheStatsForTests().currentChatSize).toBe(0);

            serverUp = true;
            const exact = await Promise.all(texts.map(text => localTokenizers.getTokenCountAsync(text)));
            expect(exact).toEqual([9, 9]);
            expect(localTokenizers.getTokenCacheStatsForTests().currentChatSize).toBe(2);
        });
    });

    test('routes OpenAI bare { content } messages through /api/tokenizers/openai/count(?per_message=1) and never mixes raw /count-batch counts', async () => {
        mockScriptState.main_api = 'openai';
        const requestedUrls = [];

        globalThis.jQuery.ajax.mockImplementation(async (options) => {
            requestedUrls.push(options.url);
            expect(options.url).not.toBe('/api/tokenizers/count-batch');
            const payload = JSON.parse(options.data);
            if (options.url.includes('per_message=1')) {
                // Framed counts include +6 per-message overhead (e.g., 1 token + 6 = 7).
                return { token_counts: payload.map(msg => msg.content.length + 6) };
            }
            return { token_count: payload[0].content.length + 6 };
        });

        const batched = await Promise.all([
            getTokenCountAsync('hi'),
            getTokenCountAsync('hello'),
            getTokenCountAsync('hi'),
        ]);
        expect(batched).toEqual([8, 11, 8]);
        expect(requestedUrls).toEqual([
            '/api/tokenizers/openai/count?model=gpt-4o&per_message=1',
        ]);

        // Unframed / full=false call on a 1-char bare message stays positive and preserves framed parity.
        requestedUrls.length = 0;
        const framedSingle = await countTokensOpenAIAsync({ content: 'a' }, false);
        expect(framedSingle).toBe(5);
        expect(requestedUrls).toEqual([
            '/api/tokenizers/openai/count?model=gpt-4o',
        ]);
    });

    test('avoids JSON.stringifying multi-MB base64 payloads while hashing long multimodal text parts in full and estimating full text tokens', () => {
        const plainMessage = { role: 'user', content: 'short text message' };
        hashInputs.length = 0;
        const plainHash = getOpenAIMessageHash(plainMessage);
        expect(hashInputs).toEqual([JSON.stringify(plainMessage)]);
        expect(typeof plainHash).toBe('number');

        const twoMegBase64A = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}TAIL_ONE`;
        const twoMegBase64B = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}TAIL_TWO`;
        const multimodalA = {
            role: 'user',
            content: [
                { type: 'text', text: 'Describe this image' },
                { type: 'image_url', image_url: { url: twoMegBase64A } },
            ],
        };
        const multimodalB = {
            role: 'user',
            content: [
                { type: 'text', text: 'Describe this image' },
                { type: 'image_url', image_url: { url: twoMegBase64B } },
            ],
        };

        hashInputs.length = 0;
        const hashA = getOpenAIMessageHash(multimodalA);
        const hashB = getOpenAIMessageHash(multimodalB);

        expect(hashA).not.toBe(hashB);
        expect(hashInputs).toHaveLength(2);
        expect(hashInputs[0].length).toBeLessThan(1024);
        expect(hashInputs[1].length).toBeLessThan(1024);

        // Long text parts inside multimodal messages are hashed in full (no mid-string collision)
        // and guesstimated at full text length + fixed image overhead.
        const prefix = 'P'.repeat(200);
        const suffix = 'S'.repeat(200);
        const longProseA = `${prefix}ALPHA_SECTION_${'x'.repeat(2000)}${suffix}`;
        const longProseB = `${prefix}OMEGA_SECTION_${'x'.repeat(2000)}${suffix}`;
        expect(longProseA.length).toBe(longProseB.length);

        const multimodalTextA = {
            role: 'user',
            content: [
                { type: 'text', text: longProseA },
                { type: 'image_url', image_url: { url: twoMegBase64A } },
            ],
        };
        const multimodalTextB = {
            role: 'user',
            content: [
                { type: 'text', text: longProseB },
                { type: 'image_url', image_url: { url: twoMegBase64A } },
            ],
        };

        expect(getOpenAIMessageHash(multimodalTextA)).not.toBe(getOpenAIMessageHash(multimodalTextB));

        const estimatedTokens = guesstimateOpenAIMessage(multimodalTextA);
        // 2414-char text (~721 tokens) + fixed 256 image estimate (~980 total), never ~50 from truncated text
        // and never ~600,000 from stringifying the 2 MB base64 image.
        expect(estimatedTokens).toBeGreaterThan(900);
        expect(estimatedTokens).toBeLessThan(2000);
    });

    test('hashes and estimates long text in full when it only contains ";base64," or starts with "data:" prose', () => {
        const filler = 'lorem ipsum dolor sit amet '.repeat(200);
        const original = { role: 'user', content: `${filler} data:image/png;base64,AAAA ${'x'.repeat(2000)}` };
        const editedAt = 300;
        const edited = {
            role: 'user',
            content: `${original.content.slice(0, editedAt)}!${original.content.slice(editedAt + 1)}`,
        };
        expect(edited.content).toHaveLength(original.content.length);
        expect(edited.content).not.toBe(original.content);
        expect(getOpenAIMessageHash(original)).not.toBe(getOpenAIMessageHash(edited));

        const dataProse = `data: ${'alpha beta gamma '.repeat(300)}`;
        const editedDataProse = `${dataProse.slice(0, 2000)}!${dataProse.slice(2001)}`;
        expect(editedDataProse).toHaveLength(dataProse.length);
        expect(editedDataProse).not.toBe(dataProse);
        expect(getOpenAIMessageHash({ role: 'user', content: dataProse }))
            .not.toBe(getOpenAIMessageHash({ role: 'user', content: editedDataProse }));

        // A long text with the marker at its end is counted as text, not as one 256-token image.
        const longText = { role: 'user', content: `${'word '.repeat(10_000)} data:image/png;base64,AAAA` };
        expect(guesstimateOpenAIMessage(longText)).toBeGreaterThan(10_000);

        // A real data URI keeps the compact form: no JSON.stringify of the payload, and two images that differ at the tail do not collide.
        const imageA = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(5000)}ONE` } }] };
        const imageB = { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(5000)}TWO` } }] };
        hashInputs.length = 0;
        expect(getOpenAIMessageHash(imageA)).not.toBe(getOpenAIMessageHash(imageB));
        expect(hashInputs.every(input => input.length < 1024)).toBe(true);
        expect(guesstimateOpenAIMessage(imageA)).toBeLessThan(2000);
    });

    test('getTextTokensAsync encodes asynchronously and drawChunks commits via a single DocumentFragment', async () => {
        globalThis.jQuery.ajax.mockImplementation(({ async: isAsync, success }) => {
            expect(isAsync).toBe(true);
            success({ ids: [101, 102, 103], chunks: ['▁Hello', '\n', '<0x21>'] });
        });

        const ids = await getTextTokensAsync(tokenizers.LLAMA3, 'Hello\n!');
        expect(Array.from(ids)).toEqual([101, 102, 103]);
        expect(ids.chunks).toEqual(['▁Hello', '\n', '<0x21>']);

        const appendedNodes = [];
        const replaceChildrenCalls = [];
        const prevDocument = globalThis.document;
        try {
            globalThis.document = {
                createDocumentFragment: () => ({
                    nodes: appendedNodes,
                    appendChild(node) {
                        this.nodes.push(node);
                        return node;
                    },
                }),
                createElement: (tag) => ({
                    tagName: tag.toUpperCase(),
                    style: {},
                    textContent: '',
                    attributes: {},
                    setAttribute(name, val) {
                        this.attributes[name] = val;
                    },
                }),
            };

            const container = {
                replaceChildren(frag) {
                    replaceChildrenCalls.push(frag);
                },
            };

            drawChunks(ids.chunks, ids, container);
            expect(replaceChildrenCalls).toHaveLength(1);
            expect(appendedNodes).toHaveLength(3);
            expect(appendedNodes[0]).toMatchObject({ tagName: 'CODE', textContent: ' Hello' });
            expect(appendedNodes[1]).toMatchObject({ tagName: 'BR' });
            expect(appendedNodes[2]).toMatchObject({ tagName: 'CODE', textContent: '!' });
        } finally {
            globalThis.document = prevDocument;
        }
    });
});

describe('boot waterfall, inline extension manifests, loopback SW retirement, and script.js startup guards', () => {
    test('boot fills the background list before APP_INITIALIZED and APP_READY listeners run', async () => {
        const backgroundList = [];
        let backgroundLoad = null;
        const loadBackgrounds = () => {
            backgroundLoad ??= new Promise(resolve => setTimeout(() => {
                backgroundList.push('forest.png');
                resolve();
            }, 15));
            return backgroundLoad;
        };
        const { sandbox, eventSource } = createFirstLoadInitSandbox({
            getBackgrounds: jest.fn(loadBackgrounds),
            ensureBackgroundsLoaded: jest.fn(loadBackgrounds),
        });

        const seen = {};
        eventSource.on('APP_INITIALIZED', () => { seen.appInitialized = [...backgroundList]; });
        eventSource.on('APP_READY', () => { seen.appReady = [...backgroundList]; });

        await sandbox.firstLoadInit();

        expect(seen.appInitialized).toEqual(['forest.png']);
        expect(seen.appReady).toEqual(['forest.png']);
    });

    test('boot checks the OpenRouter sign-in return only after the settings have loaded', async () => {
        const steps = [];
        const slowStep = name => async () => {
            steps.push(`${name} starts`);
            await new Promise(resolve => setImmediate(resolve));
            steps.push(`${name} ends`);
        };
        const { sandbox } = createFirstLoadInitSandbox({
            getSettings: jest.fn(slowStep('getSettings')),
            checkOpenRouterAuth: jest.fn(slowStep('checkOpenRouterAuth')),
        });

        await sandbox.firstLoadInit();

        expect(steps).toEqual([
            'getSettings starts',
            'getSettings ends',
            'checkOpenRouterAuth starts',
            'checkOpenRouterAuth ends',
        ]);
    });

    describe('waitForDomContentLoaded gates boot on DOMContentLoaded', () => {
        const gateSlice = extractSliceBetween(scriptSource, 'function waitForDomContentLoaded() {', '// Configure toast library:');

        // A module script runs with readyState 'interactive' before DOMContentLoaded fires, and 'interactive' stays until window.load.
        const createGate = ({ readyState, domContentLoadedEventStart }) => {
            const listeners = new Map();
            const sandbox = {
                document: {
                    readyState,
                    addEventListener: jest.fn((type, listener) => listeners.set(type, listener)),
                },
                performance: {
                    getEntriesByType: () => (domContentLoadedEventStart === undefined ? [] : [{ domContentLoadedEventStart }]),
                },
            };
            vm.runInNewContext(gateSlice, sandbox);
            const settled = { value: false };
            sandbox.waitForDomContentLoaded().then(() => { settled.value = true; });
            return { listeners, settled, sandbox };
        };
        const flush = () => new Promise(resolve => setImmediate(resolve));

        test.each([
            ['loading', undefined],
            ['interactive', 0],
        ])('waits for the event while readyState is %s and the event has not started', async (readyState, domContentLoadedEventStart) => {
            const { listeners, settled, sandbox } = createGate({ readyState, domContentLoadedEventStart });
            await flush();
            expect(settled.value).toBe(false);
            expect(sandbox.document.addEventListener).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function), { once: true });

            listeners.get('DOMContentLoaded')();
            await flush();
            expect(settled.value).toBe(true);
        });

        test.each([
            ['complete', 0],
            ['interactive', 12.5],
            ['interactive', undefined],
        ])('does not wait when readyState is %s and the event start time is %s', async (readyState, domContentLoadedEventStart) => {
            const { settled, sandbox } = createGate({ readyState, domContentLoadedEventStart });
            await flush();
            expect(settled.value).toBe(true);
            expect(sandbox.document.addEventListener).not.toHaveBeenCalled();
        });

        test('never listens for window.load', () => {
            const { sandbox } = createGate({ readyState: 'loading' });
            expect(sandbox.document.addEventListener.mock.calls.map(([type]) => type)).toEqual(['DOMContentLoaded']);
            expect(gateSlice).not.toContain('\'load\'');
        });
    });

    describe('in-chat-agents template loading when a template file fails', () => {
        const readSlices = () => [
            extractSliceBetween(inChatAgentsSource, 'let templates = [];', 'let bundledAgentsReconciled'),
            extractSliceBetween(inChatAgentsSource, 'function getBundledAgentSyncContext() {', 'function getAgentListEntries() {'),
            extractSliceBetween(inChatAgentsSource, 'let bundledAgentsReconciled = false;', 'let consumedInitialSettingsSnapshot'),
            extractSliceBetween(inChatAgentsSource, 'function warmTemplatesForAgentsUi() {', 'let pathfinderExtensionsMountPromise'),
            extractSliceBetween(inChatAgentsSource, 'function getAgentListEntries() {', 'function currentAgentListEntry('),
            extractSliceBetween(inChatAgentsSource, 'async function loadTemplates() {', '/**\n * Creates a custom group from the user\'s current agents.'),
            extractSliceBetween(inChatAgentsSource, 'const BUNDLED_AGENT_SYNC_TOASTS = {', '(async function () {\n    const bulkEditHtml'),
        ].join('\n');

        /**
         * @param {Record<string, boolean>} fileOk Whether each template file answers ok.
         */
        const createTemplateSandbox = (fileOk) => {
            const slices = readSlices();
            const state = { now: 1_000_000, fetchedFiles: [], renders: 0, surfaceOpen: true };
            const respond = (filename) => {
                const ok = fileOk[filename];
                return { ok, json: async () => (filename === 'index.json' ? [{ id: 'tpl-a' }] : filename === 'regex-bundles.json' ? {} : []) };
            };
            const callNames = new Set(Array.from(slices.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g), match => match[1]));
            const sandbox = {
                console: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
                toastr: { success: jest.fn(), warning: jest.fn() },
                t: createI18nMock().t,
                Promise,
                Date: { now: () => state.now },
                String,
                Array,
                Set,
                REMOVED_BUNDLED_TEMPLATE_IDS: new Set(),
                REMOVED_BUNDLED_GROUP_IDS: new Set(),
                fetch: jest.fn(async (url) => {
                    const filename = String(url).split('/').pop().split('?')[0];
                    state.fetchedFiles.push(filename);
                    return respond(filename);
                }),
                getTemplateAssetUrl: (filename) => `/templates/${filename}?v=dev`,
                mergeTemplateDefaults: (template) => template,
                isAgentsSurfaceOpen: () => state.surfaceOpen,
                isPathfinderSubmoduleEnabled: () => false,
                getAgents: () => [],
                listAgentEntries: () => [],
                // The agent list re-reads its entries each time it renders.
                renderAgentList: () => {
                    state.renders += 1;
                    if (state.renders < 200) sandbox.getAgentListEntries();
                },
            };
            for (const name of callNames) {
                sandbox[name] ??= jest.fn(async () => 0);
            }
            const context = vm.createContext(sandbox);
            vm.runInContext(slices, context);
            // The slices declare `let` bindings, which are not properties of the sandbox.
            const read = (expression) => vm.runInContext(expression, context);
            return { sandbox, state, read };
        };
        const settle = async () => {
            for (let i = 0; i < 40; i++) {
                await new Promise(resolve => setImmediate(resolve));
            }
        };

        test('a missing groups.json leaves the templates usable and stops the render-driven reload', async () => {
            const { sandbox, state, read } = createTemplateSandbox({ 'index.json': true, 'regex-bundles.json': true, 'groups.json': false });
            sandbox.getAgentListEntries();
            await settle();

            expect(state.fetchedFiles.filter(file => file === 'index.json')).toHaveLength(1);
            expect(read('templates.length')).toBe(1);
            expect(read('templatesLoaded')).toBe(true);
            sandbox.getAgentListEntries();
            await settle();
            expect(state.fetchedFiles.filter(file => file === 'index.json')).toHaveLength(1);
        });

        test('a failing index.json is tried once per render burst and again only after the retry delay', async () => {
            const fileOk = { 'index.json': false, 'regex-bundles.json': true, 'groups.json': true };
            const { sandbox, state, read } = createTemplateSandbox(fileOk);
            sandbox.getAgentListEntries();
            await settle();

            const attempts = () => state.fetchedFiles.filter(file => file === 'index.json').length;
            expect(attempts()).toBe(1);
            expect(state.renders).toBeLessThan(10);

            // Further renders before the delay passes do not load again.
            sandbox.getAgentListEntries();
            await settle();
            expect(attempts()).toBe(1);

            // A user action that needs the templates loads them at once, whatever the delay.
            await sandbox.loadTemplates();
            expect(attempts()).toBe(2);

            // After the delay a render tries again, and a success ends the retries.
            state.now += 60_000;
            fileOk['index.json'] = true;
            sandbox.getAgentListEntries();
            await settle();
            expect(attempts()).toBe(3);
            expect(read('templatesLoaded')).toBe(true);
            sandbox.getAgentListEntries();
            await settle();
            expect(attempts()).toBe(3);
        });

        test('the context that the reconcile gives to syncBundledAgents reads the current templates and regex bundles, and persists with the store writer', async () => {
            const { sandbox, read } = createTemplateSandbox({ 'index.json': true, 'regex-bundles.json': true, 'groups.json': true });
            sandbox.persistAgentGlobalSettings = jest.fn();
            sandbox.ensureDefaultBundledAgents = jest.fn(async () => undefined);
            sandbox.syncToolAgentRegistrations = jest.fn();
            let syncContext = null;
            sandbox.syncBundledAgents = jest.fn(async (context) => { syncContext = context; });
            await sandbox.loadTemplates();
            await sandbox.reconcileBundledAgentsOnce();

            expect(sandbox.syncBundledAgents).toHaveBeenCalledTimes(1);
            expect(syncContext.templates).toBe(read('templates'));
            expect(syncContext.templates.map(template => template.id)).toEqual(['tpl-a']);
            expect(syncContext.regexBundles).toBe(read('templateRegexBundles'));
            expect(syncContext.persistState).toBe(sandbox.persistAgentGlobalSettings);

            // A later load replaces both variables. The context that the sync already holds must show the new ones.
            const nextBundles = { 'tpl-b': [{ id: 'script-b' }] };
            sandbox.fetch = jest.fn(async (url) => {
                const filename = String(url).split('/').pop().split('?')[0];
                const body = filename === 'index.json' ? [{ id: 'tpl-b' }] : filename === 'regex-bundles.json' ? nextBundles : [];
                return { ok: true, json: async () => body };
            });
            read('templatesLoaded = false');
            await sandbox.loadTemplates();

            expect(syncContext.templates.map(template => template.id)).toEqual(['tpl-b']);
            expect(syncContext.templates).toBe(read('templates'));
            expect(syncContext.regexBundles).toBe(nextBundles);
        });

        test('the loaded templates are merged with the regex bundles that the same load fetched', async () => {
            const { sandbox, read } = createTemplateSandbox({ 'index.json': true, 'regex-bundles.json': true, 'groups.json': true });
            const bundles = { 'tpl-a': [{ id: 'script-a' }] };
            sandbox.fetch = jest.fn(async (url) => {
                const filename = String(url).split('/').pop().split('?')[0];
                return { ok: true, json: async () => (filename === 'index.json' ? [{ id: 'tpl-a' }] : filename === 'regex-bundles.json' ? bundles : []) };
            });
            sandbox.mergeCatalogueTemplateDefaults = jest.fn((template, options) => ({ ...template, regexScripts: options.regexBundles[template.id] ?? [] }));
            // The real wrapper replaces the stub that the other tests use.
            vm.runInContext(
                extractSliceBetween(inChatAgentsSource, 'function mergeTemplateDefaults(template) {', 'function getDefaultBundledTemplates() {'),
                vm.createContext(sandbox),
            );
            await sandbox.loadTemplates();

            expect(read('templates').map(template => template.regexScripts)).toEqual([[{ id: 'script-a' }]]);
        });

        describe('after a boot load that failed', () => {
            // The migration steps themselves run inside syncBundledAgents (tests/unit/extensions/in-chat-agents-bundled-agent-sync.test.js).
            const reconcileSteps = ['ensureDefaultBundledAgents', 'syncBundledAgents'];
            const writers = ['saveAgent', 'deleteAgent', 'persistAgentGlobalSettings', 'syncToolAgentRegistrations'];

            // The init function loads the templates, then runs the reconcile once, before the Agents surface exists.
            const bootWithFailedLoad = async () => {
                const fileOk = { 'index.json': false, 'regex-bundles.json': true, 'groups.json': true };
                const harness = createTemplateSandbox(fileOk);
                harness.state.surfaceOpen = false;
                for (const name of reconcileSteps) {
                    harness.sandbox[name] = jest.fn(async () => undefined);
                }
                for (const name of writers) {
                    harness.sandbox[name] = jest.fn(async () => undefined);
                }
                // A step with templates saves the agents it seeds or rewrites.
                harness.sandbox.ensureDefaultBundledAgents = jest.fn(async () => { await harness.sandbox.saveAgent({ id: 'seeded' }); });
                harness.sandbox.syncBundledAgents = jest.fn(async () => { await harness.sandbox.saveAgent({ id: 'rewritten' }); });
                await harness.sandbox.loadTemplates();
                await harness.sandbox.reconcileBundledAgentsOnce();
                await settle();
                return { ...harness, fileOk };
            };
            const callsOfAll = (sandbox, names) => names.map(name => [name, sandbox[name].mock.calls.length]);
            const clearAll = (sandbox, names) => names.forEach(name => sandbox[name].mockClear());

            test('the boot reconcile still runs its steps once, as before the lazy load', async () => {
                const { sandbox, read } = await bootWithFailedLoad();

                expect(read('templatesLoaded')).toBe(false);
                for (const [name, calls] of callsOfAll(sandbox, reconcileSteps)) {
                    expect([name, calls]).toEqual([name, 1]);
                }
            });

            test('the boot reconcile shows one toast for each step that reports a count, and none for a count of 0', async () => {
                const { sandbox, read } = await bootWithFailedLoad();
                const toasts = Object.keys(read('BUNDLED_AGENT_SYNC_TOASTS'));
                const notices = Object.keys(read('BUNDLED_AGENT_SYNC_NOTICES'));
                const steps = [...toasts, ...notices];
                sandbox.toastr.success.mockClear();
                sandbox.toastr.warning.mockClear();
                sandbox.syncBundledAgents = jest.fn(async (_context, onStepDone) => {
                    for (const step of [...steps, 'levelUpLinks']) onStepDone(step, 2);
                    for (const step of steps) onStepDone(step, 0);
                });
                // The reconcile ran at boot, so a second run goes through the same function with a fresh flag.
                read('bundledAgentsReconciled = false');
                await sandbox.reconcileBundledAgentsOnce();

                expect(sandbox.syncBundledAgents).toHaveBeenCalledTimes(1);
                expect(sandbox.toastr.success).toHaveBeenCalledTimes(toasts.length);
                expect(sandbox.toastr.success.mock.calls.every(([message]) => typeof message === 'string')).toBe(true);
                expect(sandbox.toastr.warning).toHaveBeenCalledTimes(notices.length);
                expect(sandbox.toastr.warning.mock.calls.every(([, title]) => title.startsWith('2 '))).toBe(true);
            });

            test('an Agents render and an Agents tab click load the templates and save or migrate nothing', async () => {
                const { sandbox, state, read, fileOk } = await bootWithFailedLoad();
                clearAll(sandbox, [...reconcileSteps, ...writers]);
                sandbox.toastr.success.mockClear();

                // The server answers again; the user opens the Agents surface and then clicks its tab.
                fileOk['index.json'] = true;
                state.surfaceOpen = true;
                state.now += 60_000;
                sandbox.getAgentListEntries();
                await settle();
                state.now += 60_000;
                await sandbox.warmTemplatesForAgentsUi();
                await settle();

                expect(read('templatesLoaded')).toBe(true);
                expect(read('templates.length')).toBe(1);
                expect(callsOfAll(sandbox, [...reconcileSteps, ...writers]).filter(([, calls]) => calls > 0)).toEqual([]);
                expect(sandbox.toastr.success).not.toHaveBeenCalled();
            });

            test('a failed seed of the default agents is logged once and does not skip the sync steps', async () => {
                const { sandbox } = createTemplateSandbox({ 'index.json': true, 'regex-bundles.json': true, 'groups.json': true });
                sandbox.persistAgentGlobalSettings = jest.fn();
                sandbox.syncToolAgentRegistrations = jest.fn();
                sandbox.ensureDefaultBundledAgents = jest.fn(async () => { throw new Error('seed failed'); });
                sandbox.syncBundledAgents = jest.fn(async () => undefined);
                await sandbox.loadTemplates();
                await sandbox.reconcileBundledAgentsOnce();

                expect(sandbox.syncBundledAgents).toHaveBeenCalledTimes(1);
                expect(sandbox.syncToolAgentRegistrations).toHaveBeenCalledTimes(1);
                expect(sandbox.console.warn).toHaveBeenCalledTimes(1);
                expect(sandbox.console.warn.mock.calls[0].join(' ')).toContain('seed failed');
            });

            test('a step that threw at boot is not rerun by an Agents render or tab click', async () => {
                const fileOk = { 'index.json': true, 'regex-bundles.json': true, 'groups.json': true };
                const harness = createTemplateSandbox(fileOk);
                harness.state.surfaceOpen = false;
                const { sandbox, state } = harness;
                for (const name of reconcileSteps) {
                    sandbox[name] = jest.fn(async () => undefined);
                }
                for (const name of writers) {
                    sandbox[name] = jest.fn(async () => undefined);
                }
                sandbox.syncBundledAgents = jest.fn(async () => { throw new Error('save failed'); });
                await sandbox.loadTemplates();
                await sandbox.reconcileBundledAgentsOnce();
                await settle();
                clearAll(sandbox, [...reconcileSteps, ...writers]);

                state.surfaceOpen = true;
                sandbox.getAgentListEntries();
                await sandbox.warmTemplatesForAgentsUi();
                await settle();

                expect(callsOfAll(sandbox, [...reconcileSteps, ...writers]).filter(([, calls]) => calls > 0)).toEqual([]);
            });
        });
    });

    test('getBackgrounds after a change returns a list read after that change, not the one an earlier load is still fetching', async () => {
        const slices = [
            extractSliceBetween(backgroundsSource, 'let cachedSystemBackgrounds = [];', 'export let background_settings'),
            extractSliceBetween(backgroundsSource, 'export function getBackgrounds() {', '/**\n * Preloads all image metadata'),
        ].join('\n').replace(/export /g, '');

        let serverFiles = ['old.png'];
        const pendingResponses = [];
        const sandbox = {
            THUMBNAIL_CONFIG: {},
            generateUrlParameter: filename => `url("backgrounds/${encodeURIComponent(filename)}")`,
            getRequestHeaders: () => ({}),
            loadFolders: async () => undefined,
            preloadImageMetadata: async () => undefined,
            renderSystemBackgrounds: jest.fn(),
            highlightSelectedBackground: jest.fn(),
            // Each request reads the server list when it is sent and answers when the test releases it.
            fetch: jest.fn((url) => {
                const images = serverFiles.map(filename => ({ filename, isAnimated: false }));
                return new Promise(resolve => pendingResponses.push(() => resolve({
                    ok: true,
                    json: async () => ({ images, config: {} }),
                })));
            }),
            JSON,
        };
        const context = vm.createContext(sandbox);
        vm.runInContext(slices, context);
        const listedFiles = () => vm.runInContext('cachedSystemBackgrounds.map(img => img.filename)', context);
        const flush = () => new Promise(resolve => setImmediate(resolve));

        // A load starts, and the server list changes while its response is still pending.
        const firstLoad = sandbox.ensureBackgroundsLoaded();
        await flush();
        expect(sandbox.fetch).toHaveBeenCalledTimes(1);
        serverFiles = ['old.png', 'uploaded.png'];

        // The caller that made the change asks for a refresh and must see the change.
        const refresh = sandbox.getBackgrounds();
        let refreshed = false;
        refresh.then(() => { refreshed = true; });
        pendingResponses.shift()();
        await firstLoad;
        await flush();
        expect(refreshed).toBe(false);
        expect(sandbox.fetch).toHaveBeenCalledTimes(2);
        pendingResponses.shift()();
        await refresh;
        expect(listedFiles()).toEqual(['old.png', 'uploaded.png']);

        // Refreshes that arrive while one load runs share a single follow-up load.
        const secondLoad = sandbox.getBackgrounds();
        await flush();
        const callsBefore = sandbox.fetch.mock.calls.length;
        const sharedA = sandbox.getBackgrounds();
        const sharedB = sandbox.getBackgrounds();
        pendingResponses.shift()();
        await secondLoad;
        await flush();
        expect(sandbox.fetch).toHaveBeenCalledTimes(callsBefore + 1);
        pendingResponses.shift()();
        await Promise.all([sharedA, sharedB]);
        expect(sandbox.fetch).toHaveBeenCalledTimes(callsBefore + 1);
    });

    test('extensions getManifests uses inline manifests without HTTP fetches and falls back per-extension when absent', async () => {
        const discoverSlice = extractSliceBetween(
            extensionsSource,
            'async function discoverExtensions() {',
            'function onDisableExtensionClick()',
        );
        const getManifestsSlice = extractSliceBetween(
            extensionsSource,
            'export async function getManifests(',
            'async function activateExtensions(',
        ).replace('export async function getManifests', 'async function getManifests');

        const fetchCalls = [];
        const sandbox = {
            globalThis: {
                __sbBootPrefetch: {
                    extensionsDiscover: Promise.resolve({
                        ok: true,
                        bodyUsed: false,
                        json: async () => [
                            { name: 'tts', type: 'system', manifest: { display_name: 'TTS', loading_order: 1, js: 'index.js' } },
                            { name: 'third-party/custom', type: 'local' },
                        ],
                    }),
                },
            },
            fetch: jest.fn(async (url) => {
                fetchCalls.push(url);
                if (String(url).includes('third-party/custom/manifest.json')) {
                    return {
                        ok: true,
                        json: async () => ({ display_name: 'Custom Ext', loading_order: 5, js: 'index.js' }),
                    };
                }
                if (String(url) === '/api/extensions/discover?manifests=1') {
                    return {
                        ok: true,
                        json: async () => [{ name: 'fallback-ext', type: 'system' }],
                    };
                }
                return { ok: false };
            }),
            getExtensionAssetUrl: (name, file) => `/scripts/extensions/${name}/${file}`,
            resolveExtensionManifestRegistration,
            console: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
        };

        vm.runInNewContext(`${discoverSlice}\n${getManifestsSlice}`, sandbox);

        // First discover consumes one-shot __sbBootPrefetch without hitting fetch().
        const discovered = await sandbox.discoverExtensions();
        expect(discovered).toHaveLength(2);
        expect(fetchCalls).toHaveLength(0);
        expect(sandbox.globalThis.__sbBootPrefetch.extensionsDiscover).toBeUndefined();

        // Inline manifest skips fetch for 'tts' and fetches ONLY 'third-party/custom/manifest.json'.
        const inlineMap = new Map(discovered.filter(x => x.manifest).map(x => [x.name, x.manifest]));
        const manifests = await sandbox.getManifests(['tts', 'third-party/custom'], inlineMap);
        expect(Object.keys(manifests)).toEqual(['tts', 'third-party/custom']);
        expect(fetchCalls).toEqual(['/scripts/extensions/third-party/custom/manifest.json']);

        // Second discover falls back to /api/extensions/discover?manifests=1.
        fetchCalls.length = 0;
        const fallbackDiscovered = await sandbox.discoverExtensions();
        expect(fallbackDiscovered).toEqual([{ name: 'fallback-ext', type: 'system' }]);
        expect(fetchCalls).toEqual(['/api/extensions/discover?manifests=1']);
    });

    test('resets observedExtensionSettingsContainers when observeExtensionSettingsDrawers reconnects', () => {
        const observerSlice = extractSliceBetween(
            extensionsSource,
            'function observeExtensionSettingsContainer(',
            '/**\n * Loads manifest.json files',
        );

        class FakeElement {
            constructor(id, classes = [], children = []) {
                this.id = id;
                this.classList = {
                    contains: (name) => classes.includes(name),
                };
                this.children = children;
            }
        }

        const existingContainer = new FakeElement('ext-container-1', ['extension_container']);
        const host = new FakeElement('extensions_settings', [], [existingContainer]);
        const createdObservers = [];

        class FakeMutationObserver {
            constructor(callback) {
                this.callback = callback;
                this.observed = [];
                this.disconnected = false;
                createdObservers.push(this);
            }

            observe(target, options) {
                this.observed.push({ target, options });
            }

            disconnect() {
                this.disconnected = true;
            }
        }

        const sandbox = {
            HTMLElement: FakeElement,
            MutationObserver: FakeMutationObserver,
            extensionSettingsDedupeObserver: null,
            observedExtensionSettingsContainers: new WeakSet(),
            extensionSettingsHostIds: ['extensions_settings'],
            document: {
                getElementById: (id) => (id === 'extensions_settings' ? host : null),
            },
            scheduleExtensionSettingsDedupe: jest.fn(),
        };

        vm.runInNewContext(observerSlice, sandbox);

        sandbox.observeExtensionSettingsDrawers();
        expect(createdObservers).toHaveLength(1);
        expect(createdObservers[0].observed).toEqual([
            { target: host, options: { childList: true, subtree: false } },
            { target: existingContainer, options: { childList: true, subtree: false } },
        ]);

        // Second call disconnects the first observer and MUST re-observe existing .extension_container nodes.
        sandbox.observeExtensionSettingsDrawers();
        expect(createdObservers).toHaveLength(2);
        expect(createdObservers[0].disconnected).toBe(true);
        expect(createdObservers[1].observed).toEqual([
            { target: host, options: { childList: true, subtree: false } },
            { target: existingContainer, options: { childList: true, subtree: false } },
        ]);
    });

    test('retires service worker and purges sillybunny-cache-* on loopback & Android WebView while keeping remote HTTPS registration', async () => {
        const swSlice = extractSliceBetween(
            scriptSource,
            'function isLoopbackOrAndroidWebView(',
            'function scheduleDeferredStartupStylesheets(',
        );

        const runSwScenario = async ({ hostname, userAgent = 'Mozilla/5.0 Chrome/130.0', isSecureContext = true, withController = false, extraRegistrations = [] }) => {
            const idleCallbacks = [];
            const deletedCaches = [];
            const controllerMessages = [];
            const unregisterSpy = jest.fn(async () => true);
            const origin = `http://${hostname}`;
            // The registration of this app: the script is /sw.js and the scope is the whole origin.
            const ownRegistration = { scope: `${origin}/`, active: { scriptURL: `${origin}/sw.js?v=20261124a` }, unregister: unregisterSpy };
            const registerSpy = jest.fn(async () => ({ update: jest.fn(async () => undefined) }));

            const sandbox = {
                window: {
                    isSecureContext,
                    location: { hostname, origin },
                    requestIdleCallback: (cb) => idleCallbacks.push(cb),
                    setTimeout: (cb) => idleCallbacks.push(cb),
                    addEventListener: jest.fn(),
                },
                navigator: {
                    userAgent,
                    serviceWorker: {
                        controller: withController ? {
                            postMessage: jest.fn((msg) => { controllerMessages.push(msg); }),
                        } : null,
                        register: registerSpy,
                        getRegistrations: jest.fn(async () => [...extraRegistrations, ownRegistration]),
                    },
                },
                document: { readyState: 'complete' },
                URL,
                caches: {
                    keys: jest.fn(async () => ['sillybunny-cache-v4', 'sillybunny-cache-v3', 'third-party-cache']),
                    delete: jest.fn(async (key) => {
                        deletedCaches.push(key);
                        return true;
                    }),
                },
                console: { debug: jest.fn(), warn: jest.fn() },
            };
            sandbox.globalThis = sandbox;

            vm.runInNewContext(swSlice, sandbox);
            sandbox.registerSillyBunnyServiceWorker();
            for (const cb of idleCallbacks) {
                await cb();
            }
            // Flush promise continuations inside retireLoopbackServiceWorkerAndCaches.
            await new Promise(resolve => setImmediate(resolve));

            return { registerSpy, unregisterSpy, deletedCaches, controllerMessages };
        };

        for (const host of ['127.0.0.1', 'localhost', '[::1]', 'dev.localhost']) {
            const res = await runSwScenario({ hostname: host, withController: true });
            expect(res.registerSpy).not.toHaveBeenCalled();
            expect(res.controllerMessages).toEqual([{ type: 'SB_CLEAR_CACHES' }]);
            expect(res.unregisterSpy).toHaveBeenCalledTimes(1);
            expect(res.deletedCaches).toEqual(['sillybunny-cache-v4', 'sillybunny-cache-v3']);
        }

        // Registrations of other scripts on the same origin (an extension's own worker) are left alone, whichever state they are in.
        const thirdPartyUnregister = jest.fn(async () => true);
        const thirdPartyRes = await runSwScenario({
            hostname: '127.0.0.1',
            extraRegistrations: [
                { scope: 'http://127.0.0.1/scripts/extensions/third-party/offline/', active: { scriptURL: 'http://127.0.0.1/scripts/extensions/third-party/offline/sw.js' }, unregister: thirdPartyUnregister },
                { scope: 'http://127.0.0.1/', waiting: { scriptURL: 'http://127.0.0.1/other/sw.js' }, unregister: thirdPartyUnregister },
                { scope: 'http://127.0.0.1/', installing: { scriptURL: 'http://127.0.0.1/sw.js.map' }, unregister: thirdPartyUnregister },
                { scope: 'http://127.0.0.1/', unregister: thirdPartyUnregister },
            ],
        });
        expect(thirdPartyRes.unregisterSpy).toHaveBeenCalledTimes(1);
        expect(thirdPartyUnregister).not.toHaveBeenCalled();

        // A registration of /sw.js that is still installing or waiting is retired too.
        const waitingUnregister = jest.fn(async () => true);
        const waitingRes = await runSwScenario({
            hostname: 'localhost',
            extraRegistrations: [{ scope: 'http://localhost/', waiting: { scriptURL: 'http://localhost/sw.js?v=20260101a' }, unregister: waitingUnregister }],
        });
        expect(waitingUnregister).toHaveBeenCalledTimes(1);
        expect(waitingRes.unregisterSpy).toHaveBeenCalledTimes(1);

        const webviewRes = await runSwScenario({
            hostname: 'companion.example.com',
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A; wv) AppleWebKit/537.36 Version/4.0 Chrome/128.0 Mobile Safari/537.36',
        });
        expect(webviewRes.registerSpy).not.toHaveBeenCalled();
        expect(webviewRes.unregisterSpy).toHaveBeenCalledTimes(1);

        // Android Chrome-based browsers that send Version/4.0 and Chrome/ without the wv token are not WebViews and keep remote SW registration.
        const androidVersionChromeRes = await runSwScenario({
            hostname: 'sillybunny.example.com',
            userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-S908B) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.0.0 Mobile Safari/537.36',
        });
        expect(androidVersionChromeRes.registerSpy).toHaveBeenCalledWith('/sw.js?v=20261124a', { updateViaCache: 'none' });
        expect(androidVersionChromeRes.unregisterSpy).not.toHaveBeenCalled();

        // Non-Chrome Android browser containing Version/X.Y without wv/SillyBunnyAndroid keeps remote SW registration.
        const androidNonWebViewRes = await runSwScenario({
            hostname: 'sillybunny.example.com',
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Version/17.0 Mobile Safari/537.36',
        });
        expect(androidNonWebViewRes.registerSpy).toHaveBeenCalledWith('/sw.js?v=20261124a', { updateViaCache: 'none' });

        const remoteHttpsRes = await runSwScenario({ hostname: 'sillybunny.example.com' });
        expect(remoteHttpsRes.registerSpy).toHaveBeenCalledWith('/sw.js?v=20261124a', { updateViaCache: 'none' });
        expect(remoteHttpsRes.unregisterSpy).not.toHaveBeenCalled();
        expect(remoteHttpsRes.deletedCaches).toEqual([]);
    });

    test('enforces DOMContentLoaded boot gate, head prefetch, corrected avatar lazy-loading, scoped observers, and lazy bundled extensions', () => {
        // 0. <head> boot prefetch uses no-store CSRF headers matching script.js and preloads lib.js before script.js.
        expect(indexHtmlSource).toContain('window.__sbBootPrefetch = {');
        expect(indexHtmlSource).toContain('cache: \'no-store\'');
        expect(indexHtmlSource).toContain('\'Pragma\': \'no-cache\'');
        expect(indexHtmlSource).toContain('/api/extensions/discover?manifests=1');
        const libPreloadIdx = indexHtmlSource.indexOf('<link rel="modulepreload" href="lib.js">');
        const scriptPreloadIdx = indexHtmlSource.indexOf('<link rel="modulepreload" href="script.js">');
        expect(libPreloadIdx).toBeGreaterThan(-1);
        expect(scriptPreloadIdx).toBeGreaterThan(libPreloadIdx);

        // 1. Boot readiness does not wait for window.load and does not await dismissPreloader fade-out before getCharacters.
        expect(scriptSource).not.toContain('window.addEventListener(\'load\', () => resolve(), { once: true })');
        expect(scriptSource).toContain('void dismissPreloader();');

        // 2. Desktop thumbnail avatarImg + corrected bottom-up loading="lazy" + no inline --mes-avatar-original-url.
        expect(scriptSource).toContain('const viewportAvatarImg = isMobile() ? mobileAvatarImg : avatarImg;');
        expect(scriptSource).not.toContain('--mes-avatar-original-url');
        expect(scriptSource).toContain('loading: (chat.length - 1 - messageId) > 8 ? \'lazy\' : \'eager\'');
        const evaluateLoading = (chatLen, messageId) => ((chatLen - 1 - messageId) > 8 ? 'lazy' : 'eager');
        expect(evaluateLoading(100, 0)).toBe('lazy');
        expect(evaluateLoading(100, 90)).toBe('lazy');
        expect(evaluateLoading(100, 91)).toBe('eager');
        expect(evaluateLoading(100, 99)).toBe('eager');

        // 4. Streaming setFirstSwipe defaults isFinal = true; offscreen hljs avoids sync getBoundingClientRect, respects nohighlight, and flushes on beforeprint.
        expect(scriptSource).toContain('setFirstSwipe(messageId, { isFinal = true } = {})');
        const hljsSlice = extractSliceBetween(scriptSource, 'function highlightCodeElementNow(', 'export function addCopyToCodeBlocks(');
        expect(hljsSlice).not.toContain('getBoundingClientRect');
        expect(hljsSlice).toContain('nohighlight');
        expect(hljsSlice).toContain('beforeprint');

        // 5. Backgrounds ensureBackgroundsLoaded checks inFlightBackgroundsPromise before systemBackgroundsLoaded.
        expect(backgroundsSource).toContain('if (inFlightBackgroundsPromise) {\n        return inFlightBackgroundsPromise;\n    }');

        // 6. Extension observer is subtree: false and Kokoro prefetch is strictly gated.
        expect(extensionsSource).toContain('subtree: false');
        expect(extensionsSource).not.toContain('nanogallery2');
        expect(extensionsSource).toContain('extension_settings.tts?.currentProvider === \'Kokoro\'');

        // 7. TTS uses dynamic provider imports + conditional timer; quick-reply & in-chat-agents reuse initial settings snapshot without a persistent schema stamp.
        expect(ttsSource).not.toMatch(/^import \{[^}]+\} from '\.\/[a-z0-9-]+\.js';$/m);
        expect(ttsSource).toContain('const builtinTtsProviderLoaders = Object.freeze({');
        expect(ttsSource).toContain('syncTtsWorkerTimer()');
        expect(quickReplySource).toContain('__sbGetInitialSettingsSnapshot?.()');
        expect(inChatAgentsSource).toContain('__sbGetInitialSettingsSnapshot?.()');
        expect(inChatAgentsSource).not.toContain('bundledAgentsSchemaVersion');
        expect(catalogueSource).not.toContain('bundledAgentsSchemaVersion');
        expect(inChatAgentsSource).toContain('reconcileBundledAgentsOnce');
    });

    test('skips animated splash frames only on reduced-motion (keeping mobile loops active) and avoids boot settings POST for unread cleanup', () => {
        const evaluateSplashSkip = ({
            deviceMemory,
            userAgent = 'Mozilla/5.0 Windows NT 10.0',
            coarse = false,
            reducedMotion = false,
            saveData = false,
            effectiveType = '4g',
        }) => {
            const windowStub = {
                matchMedia: (query) => ({
                    matches: query === '(pointer: coarse)'
                        ? coarse
                        : query === '(prefers-reduced-motion: reduce)'
                            ? reducedMotion
                            : false,
                }),
                addEventListener: jest.fn(),
                setTimeout: jest.fn(),
            };
            const documentStub = {
                readyState: 'loading',
                getElementById: () => null,
                addEventListener: jest.fn(),
            };
            const sandbox = {
                window: windowStub,
                document: documentStub,
                navigator: { deviceMemory, userAgent, connection: { saveData, effectiveType } },
                Image: function Image() {},
            };
            vm.runInNewContext(splashSource, sandbox);
            return sandbox.window.SillyBunnySplash.shouldSkipLoop();
        };

        // Desktop and mobile devices (including constrained memory/network) play the splash loop unless Reduced Motion is set.
        expect(evaluateSplashSkip({ deviceMemory: 8, coarse: false })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 4, coarse: false })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 8, coarse: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 4, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', coarse: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 2, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 4a)', coarse: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 2, coarse: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: undefined, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', coarse: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 8, saveData: true })).toBe(false);
        expect(evaluateSplashSkip({ deviceMemory: 8, effectiveType: '3g' })).toBe(false);

        // Only Reduced Motion skips the splash loop.
        expect(evaluateSplashSkip({ deviceMemory: 8, reducedMotion: true })).toBe(true);

        const contextSource = readFileSync(
            new URL('../../../public/scripts/sillybunny-conversation/context.js', import.meta.url),
            'utf8',
        ).replace(/\r\n/g, '\n');
        const startIdx = contextSource.indexOf('const UNREAD_STORAGE_CLEANED_KEY =');
        const endIdx = contextSource.indexOf('\n// ---', startIdx);
        expect(startIdx).toBeGreaterThan(-1);
        expect(endIdx).toBeGreaterThan(startIdx);
        const unreadCleanupSlice = contextSource
            .slice(startIdx, endIdx)
            .replace(/export function /g, 'function ');

        let keyScanCount = 0;
        const removedKeys = [];
        const localData = new Map([
            ['sillybunny_conv_unread_alice', '3'],
            ['other_key', 'value'],
        ]);
        const convSandbox = {
            UNREAD_PREFIX: 'sillybunny_conv_unread_',
            localStorage: {
                get length() {
                    keyScanCount += 1;
                    return localData.size;
                },
                key: (idx) => Array.from(localData.keys())[idx] ?? null,
                getItem: (key) => localData.get(key) ?? null,
                setItem: (key, value) => localData.set(key, String(value)),
                removeItem: (key) => {
                    removedKeys.push(key);
                    localData.delete(key);
                },
            },
        };

        vm.runInNewContext(unreadCleanupSlice, convSandbox);

        // First call cleans unread keys once and stamps localStorage with UNREAD_STORAGE_CLEANED_KEY.
        expect(convSandbox.clearLegacyConversationUnreadStorage()).toBe(1);
        expect(removedKeys).toEqual(['sillybunny_conv_unread_alice']);
        expect(localData.get('sillybunny_conv_unread_cleaned_v1')).toBe('1');

        // Subsequent calls short-circuit before scanning localStorage keys.
        keyScanCount = 0;
        expect(convSandbox.clearLegacyConversationUnreadStorage()).toBe(0);
        expect(keyScanCount).toBe(0);
    });
});
