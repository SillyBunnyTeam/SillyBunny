/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockOaiSettings = {
    chat_completion_source: 'openai',
    openai_model: 'gpt-4-turbo',
};
const mockKoboldCpp = {
    count: jest.fn(),
    loadedModel: '',
};

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    localforage: {
        createInstance: () => ({
            getItem: jest.fn(async () => ({})),
            setItem: jest.fn(async () => undefined),
        }),
    },
}));

await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [],
    event_types: {},
    eventSource: { on: jest.fn() },
    main_api: 'openai',
    nai_settings: {},
    online_status: 'no_connection',
    this_chid: undefined,
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: { tokenizer: 0 },
    registerDebugFunction: jest.fn(),
}));

// The real i18n module reaches secrets.js and the slash-command graph, which these tests do not load.
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    chat_completion_sources: { OPENAI: 'openai', OPENAI_RESPONSES: 'openai_responses', KOBOLDCPP: 'koboldcpp' },
    getChatCompletionModel: () => mockKoboldCpp.loadedModel,
    model_list: [],
    oai_settings: mockOaiSettings,
}));

await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    groups: [],
    selected_group: null,
}));

// A real (if crude) hash, so distinct messages get distinct cache keys. The point of these
// tests is that priming and counting agree on the key, which a constant hash would hide.
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    getStringHash: jest.fn((value) => {
        let hash = 0;
        for (let i = 0; i < String(value).length; i++) {
            hash = (Math.imul(31, hash) + String(value).charCodeAt(i)) | 0;
        }
        return hash;
    }),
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
    countKoboldCppChatTokens: (...args) => mockKoboldCpp.count(...args),
    isKoboldCppChatCompletion: () => mockOaiSettings.chat_completion_source === 'koboldcpp',
}));

const {
    countTokensOpenAI,
    countTokensOpenAIAsync,
    getTokenizerModel,
    guesstimate,
    primeOpenAITokenCache,
} = await import('../../../public/scripts/tokenizers.js');

/**
 * Distinct messages, so every one of them needs its own cache entry. The token cache is
 * module state that outlives a single test, so each test passes its own tag to stay isolated.
 */
function makeMessages(count, tag) {
    return Array.from({ length: count }, (_, i) => ({ role: 'assistant', content: `${tag} message number ${i}` }));
}

describe('OpenAI token cache priming', () => {
    beforeEach(() => {
        globalThis.jQuery = { ajax: jest.fn() };
        mockOaiSettings.chat_completion_source = 'openai';
        mockOaiSettings.openai_model = 'gpt-4-turbo';
    });

    test.each(['openai', 'openai_responses'])('uses the selected Astra model for %s token counts', async (source) => {
        mockOaiSettings.chat_completion_source = source;
        mockOaiSettings.openai_model = 'gpt-6-astra';
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [7] });

        expect(getTokenizerModel()).toBe('gpt-6-astra');
        await primeOpenAITokenCache(makeMessages(1, source));
        expect(globalThis.jQuery.ajax.mock.calls[0][0].url).toContain('model=gpt-6-astra');
    });

    test.each([
        ['gpt-6-sol', 'openai'],
        ['gpt-6-sol', 'openai_responses'],
        ['gpt-6-luna', 'openai'],
        ['gpt-6-luna', 'openai_responses'],
    ])('uses the selected %s model for %s token counts', async (model, source) => {
        mockOaiSettings.chat_completion_source = source;
        mockOaiSettings.openai_model = model;
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [7] });

        expect(getTokenizerModel()).toBe(model);
        await primeOpenAITokenCache(makeMessages(1, `${model} ${source}`));
        expect(globalThis.jQuery.ajax.mock.calls[0][0].url).toContain(`model=${model}`);
    });

    test('counts a whole batch of messages in a single request', async () => {
        const messages = makeMessages(25, 'batch');
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: messages.map(() => 7) });

        await primeOpenAITokenCache(messages);

        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        const request = globalThis.jQuery.ajax.mock.calls[0][0];
        expect(request.url).toContain('per_message=1');
        expect(JSON.parse(request.data)).toHaveLength(25);
    });

    test('primed counts are reused by countTokensOpenAIAsync without further requests', async () => {
        const messages = makeMessages(3, 'reuse');
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [11, 22, 33] });

        await primeOpenAITokenCache(messages);
        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);

        // This is the contract that matters: the key primeOpenAITokenCache writes has to be
        // the key countTokensOpenAIAsync looks up, or priming silently does nothing.
        const counts = [];
        for (const message of messages) {
            counts.push(await countTokensOpenAIAsync(message, true));
        }

        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
        expect(counts).toEqual([11, 22, 33]);
    });

    test('skips messages that are already cached', async () => {
        const messages = makeMessages(2, 'skip');
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [5, 6] });

        await primeOpenAITokenCache(messages);
        await primeOpenAITokenCache(messages);

        expect(globalThis.jQuery.ajax).toHaveBeenCalledTimes(1);
    });

    test('sends each distinct message once even when the history repeats one', async () => {
        const repeated = { role: 'user', content: 'same text' };
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [9] });

        await primeOpenAITokenCache([repeated, { ...repeated }, { ...repeated }]);

        expect(JSON.parse(globalThis.jQuery.ajax.mock.calls[0][0].data)).toHaveLength(1);
    });

    test('a failed prime leaves counting to the unbatched path', async () => {
        const messages = makeMessages(2, 'failed');
        globalThis.jQuery.ajax.mockRejectedValue({ status: 500, statusText: 'Server Error', readyState: 4 });

        await expect(primeOpenAITokenCache(messages)).resolves.toBeUndefined();

        globalThis.jQuery.ajax.mockResolvedValue({ token_count: 4 });
        expect(await countTokensOpenAIAsync(messages[0], true)).toBe(4);
    });

    test('ignores a response that does not line up with the request', async () => {
        const messages = makeMessages(3, 'mismatch');
        globalThis.jQuery.ajax.mockResolvedValue({ token_counts: [1, 2] });

        await primeOpenAITokenCache(messages);

        globalThis.jQuery.ajax.mockResolvedValue({ token_count: 8 });
        expect(await countTokensOpenAIAsync(messages[0], true)).toBe(8);
    });

    test('does nothing when given no messages', async () => {
        await primeOpenAITokenCache([]);
        await primeOpenAITokenCache(undefined);

        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });
});

describe('KoboldCpp token counting', () => {
    beforeEach(() => {
        globalThis.jQuery = { ajax: jest.fn() };
        mockOaiSettings.chat_completion_source = 'koboldcpp';
        mockKoboldCpp.loadedModel = 'koboldcpp/Qwen3-0.6B-Q8_0';
        mockKoboldCpp.count.mockReset();
    });

    test('keys counts by the loaded model, or by the source while no model is loaded', () => {
        expect(getTokenizerModel()).toBe('koboldcpp/Qwen3-0.6B-Q8_0');

        mockKoboldCpp.loadedModel = '';
        expect(getTokenizerModel()).toBe('koboldcpp');
    });

    test('counts each message once with KoboldCpp and skips the batch request', async () => {
        const [message] = makeMessages(1, 'koboldcpp');
        mockKoboldCpp.count.mockResolvedValue(12);

        await primeOpenAITokenCache([message]);
        expect(await countTokensOpenAIAsync(message, true)).toBe(12);
        expect(await countTokensOpenAIAsync(message, true)).toBe(12);

        expect(mockKoboldCpp.count).toHaveBeenCalledTimes(1);
        expect(mockKoboldCpp.count).toHaveBeenCalledWith([message]);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });

    test('counts again after a switch to another model', async () => {
        const [message] = makeMessages(1, 'koboldcpp-switch');
        mockKoboldCpp.count.mockResolvedValueOnce(12).mockResolvedValueOnce(15);

        expect(await countTokensOpenAIAsync(message, true)).toBe(12);
        mockKoboldCpp.loadedModel = 'koboldcpp/SmolVLM-256M-Instruct-Q8_0';
        expect(await countTokensOpenAIAsync(message, true)).toBe(15);
    });

    test('keeps a failed count out of the cache', async () => {
        const [message] = makeMessages(1, 'koboldcpp-failed');
        mockKoboldCpp.count.mockResolvedValueOnce(null).mockResolvedValueOnce(9);

        expect(await countTokensOpenAIAsync(message, true)).toBe(guesstimate(JSON.stringify(message)));
        expect(await countTokensOpenAIAsync(message, true)).toBe(9);
    });

    test('keeps a count out of the cache while no loaded model is known', async () => {
        const [message] = makeMessages(1, 'koboldcpp-no-model');
        mockKoboldCpp.loadedModel = '';
        mockKoboldCpp.count.mockResolvedValueOnce(12).mockResolvedValueOnce(15);

        expect(await countTokensOpenAIAsync(message, true)).toBe(12);
        expect(await countTokensOpenAIAsync(message, true)).toBe(15);
    });

    test('estimates a synchronous count without asking the server', () => {
        const [message] = makeMessages(1, 'koboldcpp-sync-estimate');

        expect(countTokensOpenAI(message, true)).toBe(guesstimate(JSON.stringify(message)));
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });

    test('keeps a synchronous count out of the cache that holds the KoboldCpp counts', async () => {
        const [message] = makeMessages(1, 'koboldcpp-sync-cache');
        globalThis.jQuery.ajax.mockImplementation(({ success }) => success({ token_count: 5 }));
        mockKoboldCpp.count.mockResolvedValue(12);

        countTokensOpenAI(message, true);

        expect(await countTokensOpenAIAsync(message, true)).toBe(12);
    });

    test('reuses a cached KoboldCpp count in a synchronous count', async () => {
        const [message] = makeMessages(1, 'koboldcpp-sync-reuse');
        mockKoboldCpp.count.mockResolvedValue(12);

        await countTokensOpenAIAsync(message, true);

        expect(countTokensOpenAI(message, true)).toBe(12);
        expect(globalThis.jQuery.ajax).not.toHaveBeenCalled();
    });
});
