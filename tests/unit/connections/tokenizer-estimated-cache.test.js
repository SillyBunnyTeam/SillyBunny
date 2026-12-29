/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = path.join(repoRoot, 'data');

afterAll(() => {
    process.chdir(originalWorkingDirectory);
    if (originalDataRoot === undefined) {
        delete globalThis.DATA_ROOT;
    } else {
        globalThis.DATA_ROOT = originalDataRoot;
    }
});

const mockScriptState = {
    main_api: 'textgenerationwebui',
    this_chid: 0,
    characters: [{ chat: 'chat-estimated-test' }],
    online_status: 'connected',
};

const mockPowerUser = {
    tokenizer: 12,
    token_padding: 0,
};

const mockOaiSettings = {
    chat_completion_source: 'openai',
    openai_model: 'gpt-4o',
};

const mockObjectStore = {
    getItem: jest.fn(async () => ({})),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
};

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    localforage: {
        createInstance: () => mockObjectStore,
    },
}));

await jest.unstable_mockModule('../../../public/script.js', () => ({
    get characters() { return mockScriptState.characters; },
    event_types: { ONLINE_STATUS_CHANGED: 'online_status_changed', CHAT_DELETED: 'chat_deleted' },
    eventSource: { on: jest.fn() },
    get main_api() { return mockScriptState.main_api; },
    nai_settings: { model_novel: '' },
    get online_status() { return mockScriptState.online_status; },
    get this_chid() { return mockScriptState.this_chid; },
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
}));

// The real i18n module reaches secrets.js and the slash-command graph, which these tests do not load.
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    chat_completion_sources: { OPENAI: 'openai', OPENAI_RESPONSES: 'openai_responses', KOBOLDCPP: 'koboldcpp' },
    getChatCompletionModel: () => '',
    model_list: [],
    oai_settings: mockOaiSettings,
}));

await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    groups: [],
    selected_group: null,
}));

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    getStringHash: jest.fn((value) => {
        let hash = 0;
        const text = String(value);
        for (let i = 0; i < text.length; i++) {
            hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0;
        }
        return hash;
    }),
}));

await jest.unstable_mockModule('../../../public/scripts/kai-settings.js', () => ({
    kai_flags: {},
    kai_settings: { api_server: '' },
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
    countKoboldCppChatTokens: jest.fn(async () => null),
    isKoboldCppChatCompletion: () => mockOaiSettings.chat_completion_source === 'koboldcpp',
}));

const {
    ESTIMATED_TOKEN_COUNT_TTL_MS,
    countTokensOpenAI,
    countTokensOpenAIAsync,
    getTokenCacheStatsForTests,
    getTokenCount,
    getTokenCountAsync,
    guesstimate,
    guesstimateOpenAIMessage,
    isTokenCacheDirty,
    primeOpenAITokenCache,
    resetTokenizerPerfStateForTests,
    tokenizers,
} = await import('../../../public/scripts/tokenizers.js');

const {
    clearTokenCountCache,
    getSentencepiceTokenizer,
    getWebTokenizer,
    router: tokenizersRouter,
} = await import('../../../src/endpoints/tokenizers.js');

describe('client handling of server estimated token counts', () => {
    const sessionStore = new Map();
    let clockMs = 0;
    const waitOutEstimateLifetime = () => {
        clockMs += ESTIMATED_TOKEN_COUNT_TTL_MS;
    };

    beforeEach(() => {
        clockMs = 1_000;
        jest.spyOn(performance, 'now').mockImplementation(() => clockMs);
        resetTokenizerPerfStateForTests();
        mockScriptState.main_api = 'textgenerationwebui';
        mockPowerUser.tokenizer = tokenizers.LLAMA3;
        mockPowerUser.token_padding = 0;
        mockOaiSettings.chat_completion_source = 'openai';
        mockOaiSettings.openai_model = 'gpt-4o';
        sessionStore.clear();
        globalThis.sessionStorage = {
            getItem: (key) => sessionStore.get(key) ?? null,
            setItem: (key, value) => sessionStore.set(key, String(value)),
            removeItem: (key) => sessionStore.delete(key),
        };
        globalThis.jQuery = { ajax: jest.fn() };
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete globalThis.sessionStorage;
        delete globalThis.jQuery;
    });

    test('/count-batch caches exact entries and leaves estimated entries uncached even with padding', async () => {
        globalThis.jQuery.ajax.mockImplementationOnce(async (options) => {
            expect(options.url).toBe('/api/tokenizers/count-batch');
            const body = JSON.parse(options.data);
            expect(body.texts).toEqual(['exact-one', 'estimated-text', 'exact-two']);
            return {
                counts: [14, 99, 21],
                estimated: [false, true, false],
            };
        });

        const first = await Promise.all([
            getTokenCountAsync('exact-one', 0),
            getTokenCountAsync('estimated-text', 5),
            getTokenCountAsync('exact-two', 0),
        ]);
        expect(first).toEqual([14, 104, 21]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('exact-one', 0)).toBe(14);
        expect(await getTokenCountAsync('exact-two', 0)).toBe(21);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            expect(options.url).toBe('/api/tokenizers/llama3/encode');
            options.success({ count: 17 });
            return undefined;
        });

        waitOutEstimateLifetime();
        expect(await getTokenCountAsync('estimated-text', 5)).toBe(22);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('estimated-text', 5)).toBe(22);
        expect(await getTokenCountAsync('estimated-text', 0)).toBe(17);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });

    test('/count-batch fails closed on mismatched or malformed estimated flags and negative counts', async () => {
        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [10, 20],
            estimated: [false],
        });

        const mismatched = await Promise.all([
            getTokenCountAsync('mismatch-a'),
            getTokenCountAsync('mismatch-b'),
        ]);
        expect(mismatched).toEqual([10, 20]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [11, 22],
            estimated: true,
        });

        waitOutEstimateLifetime();
        const boolFlag = await Promise.all([
            getTokenCountAsync('mismatch-a'),
            getTokenCountAsync('mismatch-b'),
        ]);
        expect(boolFlag).toEqual([11, 22]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [12, 24],
            estimated: [false, null],
        });
        waitOutEstimateLifetime();
        const nonBoolEntry = await Promise.all([
            getTokenCountAsync('mismatch-a'),
            getTokenCountAsync('mismatch-b'),
        ]);
        expect(nonBoolEntry).toEqual([12, 24]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('mismatch-a')).toBe(12);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ count: 30 });
            return undefined;
        });
        waitOutEstimateLifetime();
        expect(await getTokenCountAsync('mismatch-b')).toBe(30);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        resetTokenizerPerfStateForTests();
        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [13, 26],
            estimated: 'invalid',
        });
        const invalidShape = await Promise.all([
            getTokenCountAsync('mismatch-a'),
            getTokenCountAsync('mismatch-b'),
        ]);
        expect(invalidShape).toEqual([13, 26]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        resetTokenizerPerfStateForTests();
        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [-1, '-5'],
        });
        const negativeCounts = await Promise.all([
            getTokenCountAsync('neg-a'),
            getTokenCountAsync('neg-b'),
        ]);
        expect(negativeCounts).toEqual([guesstimate('neg-a'), guesstimate('neg-b')]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
    });

    test('a null count in /count-batch falls back to the guesstimate without caching, and a zero count is an exact count', async () => {
        globalThis.jQuery.ajax.mockResolvedValueOnce({ counts: [null, 0, 5], estimated: [false, false, false] });

        const results = await Promise.all([
            getTokenCountAsync('null-count'),
            getTokenCountAsync('zero-count'),
            getTokenCountAsync('five-count'),
        ]);
        expect(results).toEqual([guesstimate('null-count'), 0, 5]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('zero-count')).toBe(0);
        expect(await getTokenCountAsync('five-count')).toBe(5);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ ids: [1, 2], count: 2, chunks: [] });
            return undefined;
        });
        expect(await getTokenCountAsync('null-count')).toBe(2);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
    });

    test('a null count in a per-message reply is counted again, and a zero count is cached', async () => {
        mockScriptState.main_api = 'openai';
        const msgA = { role: 'user', content: 'per-message null count' };
        const msgB = { role: 'user', content: 'per-message zero count' };
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_counts: [null, 0] });

        const results = await Promise.all([
            countTokensOpenAIAsync(msgA, true),
            countTokensOpenAIAsync(msgB, true),
        ]);
        expect(results).toEqual([guesstimateOpenAIMessage(msgA), 0]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        globalThis.jQuery.ajax.mockClear();
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 8 });
        expect(await countTokensOpenAIAsync(msgB, true)).toBe(0);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
        expect(await countTokensOpenAIAsync(msgA, true)).toBe(8);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
    });

    test('without /count-batch, the answers of the single route keep estimated texts out of the cache and exact ones in', async () => {
        globalThis.jQuery.ajax.mockImplementation((options) => {
            if (options.url === '/api/tokenizers/count-batch') {
                return Promise.reject({ status: 404, statusText: 'Not Found', readyState: 4 });
            }
            const exact = options.data.includes('single-exact');
            options.success(exact ? { count: 7 } : { count: 9, estimated: true });
            return undefined;
        });

        const first = await Promise.all([getTokenCountAsync('single-exact'), getTokenCountAsync('single-estimated')]);
        expect(first).toEqual([7, 9]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('single-exact')).toBe(7);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        waitOutEstimateLifetime();
        expect(await getTokenCountAsync('single-estimated')).toBe(9);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
    });

    test('deduplicated concurrent calls in one microtask stay uncached when the server returns estimated', async () => {
        globalThis.jQuery.ajax.mockResolvedValueOnce({
            counts: [33, 44],
            estimated: [true, false],
        });

        const plainResults = await Promise.all([
            getTokenCountAsync('dup-est'),
            getTokenCountAsync('dup-est'),
            getTokenCountAsync('dup-exact'),
        ]);
        expect(plainResults).toEqual([33, 33, 44]);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync('dup-exact')).toBe(44);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ count: 16 });
            return undefined;
        });
        waitOutEstimateLifetime();
        expect(await getTokenCountAsync('dup-est')).toBe(16);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        resetTokenizerPerfStateForTests();
        globalThis.jQuery.ajax.mockClear();
        mockScriptState.main_api = 'openai';
        const msg = { role: 'user', content: 'duplicate concurrent openai message' };
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 18, estimated: true });

        expect(await countTokensOpenAIAsync([msg, { ...msg }], true)).toBe(36);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
    });

    test('/openai/count?per_message=1 caches only exact messages and re-requests estimated ones', async () => {
        mockScriptState.main_api = 'openai';
        const msgA = { role: 'user', content: 'ordinary first message' };
        const msgB = { role: 'user', content: 'prefix <|endoftext|> suffix' };
        const msgC = { role: 'assistant', content: 'ordinary third message' };

        globalThis.jQuery.ajax.mockResolvedValueOnce({
            token_counts: [12, 7, 15],
            estimated: [false, true, false],
        });

        const first = await Promise.all([
            countTokensOpenAIAsync(msgA, true),
            countTokensOpenAIAsync(msgB, true),
            countTokensOpenAIAsync(msgC, true),
        ]);
        expect(first).toEqual([12, 7, 15]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        globalThis.jQuery.ajax.mockClear();
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 19 });

        expect(await countTokensOpenAIAsync(msgA, true)).toBe(12);
        expect(await countTokensOpenAIAsync(msgC, true)).toBe(15);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        waitOutEstimateLifetime();
        expect(await countTokensOpenAIAsync(msgB, true)).toBe(19);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(3);
    });

    test('primeOpenAITokenCache caches exact messages and skips estimated or mismatched ones', async () => {
        mockScriptState.main_api = 'openai';
        const msgA = { role: 'user', content: 'prime exact one' };
        const msgB = { role: 'user', content: 'prime estimated two' };
        const msgC = { role: 'assistant', content: 'prime exact three' };

        globalThis.jQuery.ajax.mockResolvedValueOnce({
            token_counts: [10, 44, 20],
            estimated: [false, true, false],
        });

        await primeOpenAITokenCache([msgA, msgB, msgC]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        globalThis.jQuery.ajax.mockClear();
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 13 });

        expect(await countTokensOpenAIAsync(msgA, true)).toBe(10);
        expect(await countTokensOpenAIAsync(msgC, true)).toBe(20);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        expect(await countTokensOpenAIAsync(msgB, true)).toBe(13);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        resetTokenizerPerfStateForTests();
        globalThis.jQuery.ajax.mockResolvedValueOnce({
            token_counts: [10, 20],
            estimated: [false],
        });
        await primeOpenAITokenCache([msgA, msgB]);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);
    });

    test('single-message /openai/count, single-text /encode, and remote tokenizers skip caching when estimated: true', async () => {
        mockScriptState.main_api = 'openai';
        const msg = { role: 'user', content: 'single estimated message' };

        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 31, estimated: true });
        expect(await countTokensOpenAIAsync(msg, true)).toBe(31);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        waitOutEstimateLifetime();
        globalThis.jQuery.ajax.mockResolvedValueOnce({ token_count: 11 });
        expect(await countTokensOpenAIAsync(msg, true)).toBe(11);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        resetTokenizerPerfStateForTests();
        mockScriptState.main_api = 'textgenerationwebui';
        mockPowerUser.tokenizer = tokenizers.LLAMA;

        const text = 'single estimated plain text';
        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            expect(options.url).toBe('/api/tokenizers/llama/encode');
            options.success({ ids: [], count: 42, chunks: undefined, estimated: true });
            return undefined;
        });
        expect(await getTokenCountAsync(text)).toBe(42);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        waitOutEstimateLifetime();
        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ ids: [], count: 0, chunks: [], estimated: true });
            return undefined;
        });
        expect(await getTokenCountAsync(text)).toBe(guesstimate(text));
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        waitOutEstimateLifetime();
        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ ids: [1, 2, 3], count: 8, chunks: ['a'] });
            return undefined;
        });
        expect(await getTokenCountAsync(text)).toBe(8);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        for (const [remoteTokenizer, expectedUrl] of [
            [tokenizers.API_KOBOLD, '/api/tokenizers/remote/kobold/count'],
            [tokenizers.API_TEXTGENERATIONWEBUI, '/api/tokenizers/remote/textgenerationwebui/encode'],
        ]) {
            resetTokenizerPerfStateForTests();
            mockPowerUser.tokenizer = remoteTokenizer;
            globalThis.jQuery.ajax.mockImplementationOnce((options) => {
                expect(options.url).toBe(expectedUrl);
                options.success({ count: 27, estimated: true });
                return undefined;
            });
            expect(await getTokenCountAsync('remote estimated text')).toBe(27);
            expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        }
    });

    test('while the tokenizer stays unavailable a second prompt build asks the server for none of the texts again', async () => {
        const texts = Array.from({ length: 50 }, (_, index) => `world info entry number ${index}`);
        globalThis.jQuery.ajax.mockImplementation((options) => {
            options.success({ ids: [], count: 0, chunks: [], estimated: true });
            return undefined;
        });

        // Awaiting one text after the other, as a loop over world info entries does, defeats the same-tick batching.
        const countAll = async () => {
            const counts = [];
            for (const text of texts) {
                counts.push(await getTokenCountAsync(text));
            }
            return counts;
        };

        const firstBuild = await countAll();
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(texts.length);

        globalThis.jQuery.ajax.mockClear();
        clockMs += ESTIMATED_TOKEN_COUNT_TTL_MS - 1;
        const secondBuild = await countAll();
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
        expect(secondBuild).toEqual(firstBuild);
        expect(firstBuild).toEqual(texts.map(text => guesstimate(text)));

        // The memo lives in memory only: nothing reaches the persistent cache.
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);
        expect(mockObjectStore.setItem).not.toHaveBeenCalled();
    });

    test('an exact count replaces a memoised estimate once its lifetime has passed', async () => {
        const text = 'a text counted while the tokenizer was down';
        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ ids: [], count: 0, chunks: [], estimated: true });
            return undefined;
        });
        const estimate = await getTokenCountAsync(text, 3);
        expect(estimate).toBe(guesstimate(text) + 3);

        clockMs += ESTIMATED_TOKEN_COUNT_TTL_MS - 1;
        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync(text, 3)).toBe(estimate);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();

        clockMs += 1;
        globalThis.jQuery.ajax.mockImplementationOnce((options) => {
            options.success({ ids: [1, 2, 3, 4, 5, 6], count: 6, chunks: [] });
            return undefined;
        });
        expect(await getTokenCountAsync(text, 3)).toBe(9);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        globalThis.jQuery.ajax.mockClear();
        expect(await getTokenCountAsync(text, 3)).toBe(9);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });

    test('a batch estimate is memoised per entry and an exact batch entry is cached', async () => {
        globalThis.jQuery.ajax.mockResolvedValueOnce({ counts: [14, 99], estimated: [false, true] });
        expect(await Promise.all([getTokenCountAsync('batch exact'), getTokenCountAsync('batch estimated')])).toEqual([14, 99]);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        globalThis.jQuery.ajax.mockClear();
        expect(await Promise.all([getTokenCountAsync('batch exact'), getTokenCountAsync('batch estimated')])).toEqual([14, 99]);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);
    });

    test('an OpenAI message that the server can only estimate is asked for once per lifetime, not once per prompt build', async () => {
        mockScriptState.main_api = 'openai';
        const messages = Array.from({ length: 20 }, (_, index) => ({ role: 'user', content: `message with <|endoftext|> number ${index}` }));
        globalThis.jQuery.ajax.mockImplementation(async () => ({ token_count: 7, estimated: true }));

        const build = async () => {
            const counts = [];
            for (const message of messages) {
                counts.push(await countTokensOpenAIAsync(message, true));
            }
            return counts;
        };

        expect(await build()).toEqual(messages.map(() => 7));
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(messages.length);

        globalThis.jQuery.ajax.mockClear();
        clockMs += ESTIMATED_TOKEN_COUNT_TTL_MS - 1;
        expect(await build()).toEqual(messages.map(() => 7));
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        clockMs += 1;
        globalThis.jQuery.ajax.mockImplementation(async () => ({ token_count: 5 }));
        expect(await countTokensOpenAIAsync(messages[0], true)).toBe(5);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);
    });

    test('deprecated sync countTokensOpenAI and getTokenCount skip caching estimated and errored counts', () => {
        mockScriptState.main_api = 'openai';
        const msg = { role: 'user', content: 'sync estimated message' };

        globalThis.jQuery.ajax.mockImplementationOnce(({ success }) => {
            success({ token_count: 25, estimated: true });
        });
        expect(countTokensOpenAI(msg, true)).toBe(25);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        globalThis.jQuery.ajax.mockImplementationOnce(({ success }) => {
            success({ token_count: 9 });
        });
        expect(countTokensOpenAI(msg, true)).toBe(9);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        resetTokenizerPerfStateForTests();
        mockScriptState.main_api = 'textgenerationwebui';
        mockPowerUser.tokenizer = tokenizers.LLAMA;

        globalThis.jQuery.ajax.mockImplementationOnce(({ success }) => {
            success({ ids: [], count: 19, estimated: true });
        });
        expect(getTokenCount('sync plain text')).toBe(19);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        globalThis.jQuery.ajax.mockImplementationOnce(({ error }) => {
            error({ status: 500 });
        });
        expect(getTokenCount('sync plain text')).toBe(0);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        globalThis.jQuery.ajax.mockImplementationOnce(({ success }) => {
            success({ ids: [1, 2], count: 4 });
        });
        expect(getTokenCount('sync plain text')).toBe(4);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);
    });
});

describe('integrated client-to-server estimated token count flow over HTTP', () => {
    /** @type {http.Server | null} */
    let server = null;
    let baseUrl = '';
    let requestLog = [];
    let clockMs = 0;
    const waitOutEstimateLifetime = () => {
        clockMs += ESTIMATED_TOKEN_COUNT_TTL_MS;
    };
    const sessionStore = new Map();

    beforeAll(async () => {
        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use('/api/tokenizers', tokenizersRouter);
        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(resolve));
            server = null;
        }
    });

    beforeEach(() => {
        clockMs = 1_000;
        jest.spyOn(performance, 'now').mockImplementation(() => clockMs);
        resetTokenizerPerfStateForTests();
        clearTokenCountCache();
        requestLog = [];
        mockScriptState.main_api = 'textgenerationwebui';
        mockPowerUser.tokenizer = tokenizers.LLAMA;
        mockPowerUser.token_padding = 0;
        mockOaiSettings.chat_completion_source = 'openai';
        mockOaiSettings.openai_model = 'gpt-4o';
        sessionStore.clear();
        globalThis.sessionStorage = {
            getItem: (key) => sessionStore.get(key) ?? null,
            setItem: (key, value) => sessionStore.set(key, String(value)),
            removeItem: (key) => sessionStore.delete(key),
        };
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});

        globalThis.jQuery = {
            ajax: (options) => {
                requestLog.push(options.url);
                const hasErrorCallback = typeof options.error === 'function';
                const promise = fetch(`${baseUrl}${options.url}`, {
                    method: options.type || 'POST',
                    headers: { 'Content-Type': options.contentType || 'application/json' },
                    body: options.data,
                }).then(async (res) => {
                    if (!res.ok) {
                        throw { status: res.status, statusText: res.statusText };
                    }
                    return res.json();
                }).then(
                    (body) => {
                        options.success?.(body);
                        return body;
                    },
                    (err) => {
                        if (hasErrorCallback) {
                            options.error(err);
                            return undefined;
                        }
                        throw err;
                    },
                );
                return promise;
            },
        };
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete globalThis.sessionStorage;
        delete globalThis.jQuery;
    });

    test('forced unavailable SentencePiece tokenizer returns estimates without caching and caches exact counts after recovery', async () => {
        const llamaTokenizer = getSentencepiceTokenizer('llama');
        const originalGet = llamaTokenizer.get.bind(llamaTokenizer);
        let available = false;
        jest.spyOn(llamaTokenizer, 'get').mockImplementation(async () => (available ? originalGet() : null));

        const textA = 'First integration text for llama fallback verification.';
        const textB = 'Second integration text for llama fallback verification.';

        const estimatedBatch = await Promise.all([
            getTokenCountAsync(textA),
            getTokenCountAsync(textB),
        ]);
        expect(estimatedBatch).toEqual([guesstimate(textA), guesstimate(textB)]);
        expect(requestLog).toEqual(['/api/tokenizers/count-batch']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);
        expect(isTokenCacheDirty()).toBe(false);

        requestLog.length = 0;
        waitOutEstimateLifetime();
        const estimatedSingle = await getTokenCountAsync(textA);
        expect(estimatedSingle).toBe(guesstimate(textA));
        expect(requestLog).toEqual(['/api/tokenizers/llama/encode']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        available = true;
        requestLog.length = 0;
        waitOutEstimateLifetime();
        const exactBatch = await Promise.all([
            getTokenCountAsync(textA),
            getTokenCountAsync(textB),
        ]);
        expect(requestLog).toEqual(['/api/tokenizers/count-batch']);
        expect(exactBatch[0]).toBeGreaterThan(0);
        expect(exactBatch[1]).toBeGreaterThan(0);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        requestLog.length = 0;
        expect(await getTokenCountAsync(textA)).toBe(exactBatch[0]);
        expect(await getTokenCountAsync(textB)).toBe(exactBatch[1]);
        expect(requestLog).toEqual([]);
    }, 30_000);

    test('real Tiktoken disallowed special token stays uncached across per_message, primeOpenAITokenCache, and single /openai/count', async () => {
        mockScriptState.main_api = 'openai';
        mockOaiSettings.openai_model = 'gpt-4o';

        const exactMsg = { role: 'user', content: 'Ordinary prompt message for exact caching.' };
        const specialMsg = { role: 'user', content: 'Prompt containing <|endoftext|> marker.' };

        await primeOpenAITokenCache([exactMsg, specialMsg]);
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=gpt-4o&per_message=1']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        requestLog.length = 0;
        const exactCount = await countTokensOpenAIAsync(exactMsg, true);
        expect(exactCount).toBeGreaterThan(0);
        expect(requestLog).toEqual([]);

        const specialCountFirst = await countTokensOpenAIAsync(specialMsg, true);
        expect(specialCountFirst).toBeGreaterThan(0);
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=gpt-4o']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);

        requestLog.length = 0;
        expect(await countTokensOpenAIAsync(specialMsg, true)).toBe(specialCountFirst);
        expect(requestLog).toEqual([]);

        waitOutEstimateLifetime();
        const specialCountSecond = await countTokensOpenAIAsync(specialMsg, true);
        expect(specialCountSecond).toBe(specialCountFirst);
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=gpt-4o']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(1);
    }, 30_000);

    test('forced unavailable WebTokenizer recovers cleanly across /llama3/encode, /openai/count, and per_message endpoints', async () => {
        const llama3Tokenizer = getWebTokenizer('llama3');
        const originalGet = llama3Tokenizer.get.bind(llama3Tokenizer);
        let available = false;
        jest.spyOn(llama3Tokenizer, 'get').mockImplementation(async () => (available ? originalGet() : null));

        mockScriptState.main_api = 'textgenerationwebui';
        mockPowerUser.tokenizer = tokenizers.LLAMA3;
        const singleText = 'Single llama3 text while unavailable.';
        const estSinglePlain = await getTokenCountAsync(singleText);
        expect(estSinglePlain).toBe(guesstimate(singleText));
        expect(requestLog).toEqual(['/api/tokenizers/llama3/encode']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        mockScriptState.main_api = 'openai';
        mockOaiSettings.openai_model = 'llama3';
        const msgA = { role: 'user', content: 'First llama3 message.' };
        const msgB = { role: 'assistant', content: 'Second llama3 message.' };

        requestLog.length = 0;
        const estSingleOai = await countTokensOpenAIAsync(msgA, true);
        expect(estSingleOai).toBe(guesstimate(JSON.stringify([msgA])));
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=llama3']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        requestLog.length = 0;
        waitOutEstimateLifetime();
        const estBatch = await Promise.all([
            countTokensOpenAIAsync(msgA, true),
            countTokensOpenAIAsync(msgB, true),
        ]);
        expect(estBatch).toEqual([
            guesstimate(JSON.stringify(msgA)),
            guesstimate(JSON.stringify(msgB)),
        ]);
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=llama3&per_message=1']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(0);

        available = true;
        requestLog.length = 0;
        waitOutEstimateLifetime();
        const exactBatch = await Promise.all([
            countTokensOpenAIAsync(msgA, true),
            countTokensOpenAIAsync(msgB, true),
        ]);
        expect(requestLog).toEqual(['/api/tokenizers/openai/count?model=llama3&per_message=1']);
        expect(exactBatch[0]).toBeGreaterThan(0);
        expect(exactBatch[1]).toBeGreaterThan(0);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(2);

        mockScriptState.main_api = 'textgenerationwebui';
        requestLog.length = 0;
        waitOutEstimateLifetime();
        const exactPlain = await getTokenCountAsync(singleText);
        expect(exactPlain).toBeGreaterThan(0);
        expect(requestLog).toEqual(['/api/tokenizers/llama3/encode']);
        expect(getTokenCacheStatsForTests().currentChatSize).toBe(3);
    }, 30_000);
});
