import { afterEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

afterEach(() => {
    jest.restoreAllMocks();
});

describe('OpenAI squashSystemMessages single-pass, Message.createAsync name, and multimodal 32-entry LRU', () => {
    function loadOpenAiHelpers() {
        const countAsync = jest.fn(async (msg) => {
            const text = typeof msg?.content === 'string' ? msg.content : '';
            const nameBonus = msg?.name ? 2 : 0;
            return text.split(/\s+/).filter(Boolean).length + nameBonus;
        });

        const context = vm.createContext({
            console,
            Map,
            WeakMap,
            Set,
            Promise,
            Math,
            Number,
            String,
            Array,
            Object,
            JSON,
            structuredClone,
            chat_completion_sources: {
                OPENAI: 'openai',
                OPENROUTER: 'openrouter',
                MAKERSUITE: 'makersuite',
                MISTRALAI: 'mistralai',
                VERTEXAI: 'vertexai',
            },
            oai_settings: {
                chat_completion_source: 'openrouter',
                inline_image_quality: 'high',
            },
            default_settings: {
                inline_image_quality: 'auto',
            },
            MEDIA_TYPE: { IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio' },
            RUNTIME_AGENTS_IDENTIFIER: 'sillybunnyRuntimeAgents',
            tokenHandler: { countAsync },
            isDataURL: value => typeof value === 'string' && value.startsWith('data:'),
            getStringHash: value => [...String(value)].reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0),
            getImageSizeFromDataURL: jest.fn(async () => ({ width: 1024, height: 1024 })),
            createThumbnail: jest.fn(async img => `${img}#compressed`),
            getBase64Async: jest.fn(async blob => String(blob)),
            getVideoDurationFromDataURL: jest.fn(async () => 1),
            getAudioDurationFromDataURL: jest.fn(async () => 1),
            collectInChatAgentInspectionRecords: jest.fn(() => []),
            fetch: jest.fn(),
        });

        loadDeclarations(context, 'scripts/openai.js', [
            'MULTIMODAL_IMAGE_CACHE_MAX',
            'MULTIMODAL_IMAGE_CACHE_MAX_BYTES',
            'multimodalImageCache',
            'multimodalImageCacheBytes',
            'estimateMultimodalImageCacheBytes',
            'COMPRESS_IMAGE_SOURCES',
            'getMultimodalImageCompressMode',
            'getMultimodalImageCacheKey',
            'getCachedMultimodalImage',
            'setCachedMultimodalImage',
            'clearMultimodalImageCache',
            'getMultimodalImageCacheSize',
            'getMultimodalImageCacheBytes',
            'calculateImageTokensFromDimensions',
            'prepareMultimodalImage',
            'prepareInlineMediaAttachment',
            'Message',
            'MessageCollection',
            'ChatCompletion',
        ]);
        Object.assign(context, vm.runInContext('({ Message, MessageCollection, ChatCompletion })', context));
        return { context, countAsync };
    }

    test('squashSystemMessages counts each merged run once in parallel while preserving upstream squashing boundaries', async () => {
        const { context, countAsync } = loadOpenAiHelpers();
        const cc = new context.ChatCompletion();
        cc.setTokenBudget(4096, 256);

        const m1 = await context.Message.createAsync('system', 'Main rule one', 'main');
        const m2 = await context.Message.createAsync('system', 'Static card description', 'charDescription');
        const wi = await context.Message.createAsync('system', 'Dynamic dragon lore', 'worldInfoBefore');
        const u1 = await context.Message.createAsync('user', 'Hello', 'chatHistory-1');
        const s1 = await context.Message.createAsync('system', 'Post history note one', 'jailbreak');
        const s2 = await context.Message.createAsync('system', 'Post history note two', 'authorsNote');

        cc.add(new context.MessageCollection('main', m1));
        cc.add(new context.MessageCollection('charDescription', m2));
        cc.add(new context.MessageCollection('worldInfoBefore', wi));
        cc.add(new context.MessageCollection('chatHistory', u1));
        cc.add(new context.MessageCollection('jailbreak', s1));
        cc.add(new context.MessageCollection('authorsNote', s2));

        countAsync.mockClear();
        await cc.squashSystemMessages();

        // Only the 2 merged runs (3 leading system -> 1, 2 trailing system -> 1) are counted once each,
        // avoiding O(S^2) intermediate prefix counts while matching upstream squashing verbatim.
        expect(countAsync).toHaveBeenCalledTimes(2);
        const flat = cc.getChat();
        expect(flat).toHaveLength(3);
        expect(flat[0].content).toBe('Main rule one\nStatic card description\nDynamic dragon lore');
        expect(flat[1]).toEqual({ role: 'user', content: 'Hello' });
        expect(flat[2].content).toBe('Post history note one\nPost history note two');
    });

    test('Message.createAsync accepts optional name and counts only once without discarding initial count', async () => {
        const { context, countAsync } = loadOpenAiHelpers();
        const named = await context.Message.createAsync('user', 'Greetings traveler', 'chatHistory-1', 'Alice');

        expect(countAsync).toHaveBeenCalledTimes(1);
        expect(countAsync).toHaveBeenCalledWith({ role: 'user', content: 'Greetings traveler', name: 'Alice' });
        expect(named.name).toBe('Alice');
        expect(named.getTokens()).toBe(4);
    });

    test('multimodal attachment LRU reuses cached result by (url, compressMode, quality) and evicts past 32 entries', async () => {
        const { context } = loadOpenAiHelpers();
        context.clearMultimodalImageCache();

        const fetchDataUrl = jest.fn(async url => `data:image/png;base64,${url}`);
        const compressImage = jest.fn(async img => `${img}#opt`);
        const getImageSize = jest.fn(async () => ({ width: 512, height: 512 }));

        const first = await context.prepareMultimodalImage('https://example.com/a.png', {
            compressMode: 'compress',
            quality: 'auto',
            fetchDataUrl,
            compressImage,
            getImageSize,
        });
        const second = await context.prepareMultimodalImage('https://example.com/a.png', {
            compressMode: 'compress',
            quality: 'auto',
            fetchDataUrl,
            compressImage,
            getImageSize,
        });

        expect(second).toEqual(first);
        expect(fetchDataUrl).toHaveBeenCalledTimes(1);
        expect(compressImage).toHaveBeenCalledTimes(1);
        expect(getImageSize).toHaveBeenCalledTimes(1);

        // Changing quality or compressMode misses the cache cleanly.
        await context.prepareMultimodalImage('https://example.com/a.png', {
            compressMode: 'compress',
            quality: 'high',
            fetchDataUrl,
            compressImage,
            getImageSize,
        });
        expect(fetchDataUrl).toHaveBeenCalledTimes(2);

        // Fill past 32 entries and verify bounded LRU eviction.
        for (let i = 0; i < 35; i++) {
            await context.prepareMultimodalImage(`https://example.com/img-${i}.png`, {
                compressMode: 'compress',
                quality: 'low',
                fetchDataUrl,
                compressImage,
                getImageSize,
            });
        }
        expect(context.getMultimodalImageCacheSize()).toBe(32);

        // The earliest entry (img-0) was evicted, while the most recent (img-34) stays cached.
        const callsBefore = fetchDataUrl.mock.calls.length;
        await context.prepareMultimodalImage('https://example.com/img-34.png', {
            compressMode: 'compress',
            quality: 'low',
            fetchDataUrl,
            compressImage,
            getImageSize,
        });
        expect(fetchDataUrl.mock.calls.length).toBe(callsBefore);

        await context.prepareMultimodalImage('https://example.com/img-0.png', {
            compressMode: 'compress',
            quality: 'low',
            fetchDataUrl,
            compressImage,
            getImageSize,
        });
        expect(fetchDataUrl.mock.calls.length).toBe(callsBefore + 1);

        context.clearMultimodalImageCache();
        expect(context.getMultimodalImageCacheBytes()).toBe(0);

        const largeChunk = `data:image/png;base64,${'A'.repeat(6 * 1024 * 1024)}`;
        const fetchLarge = jest.fn(async () => largeChunk);
        const identity = jest.fn(async img => img);
        for (let i = 0; i < 4; i++) {
            await context.prepareMultimodalImage(`https://example.com/large-${i}.png`, {
                compressMode: 'passthrough',
                quality: 'low',
                fetchDataUrl: fetchLarge,
                compressImage: identity,
                getImageSize,
            });
        }
        expect(context.getMultimodalImageCacheSize()).toBe(2);
        expect(context.getMultimodalImageCacheBytes()).toBeLessThanOrEqual(32 * 1024 * 1024);

        const sizeBeforeOversized = context.getMultimodalImageCacheSize();
        const bytesBeforeOversized = context.getMultimodalImageCacheBytes();
        const hugePayload = `data:image/png;base64,${'B'.repeat(17 * 1024 * 1024)}`;
        const hugeResult = await context.prepareMultimodalImage('https://example.com/huge.png', {
            compressMode: 'passthrough',
            quality: 'low',
            fetchDataUrl: async () => hugePayload,
            compressImage: identity,
            getImageSize,
        });
        expect(hugeResult.dataUrl).toBe(hugePayload);
        expect(context.getMultimodalImageCacheSize()).toBe(sizeBeforeOversized);
        expect(context.getMultimodalImageCacheBytes()).toBe(bytesBeforeOversized);

        context.clearMultimodalImageCache();
        expect(context.getMultimodalImageCacheSize()).toBe(0);
        expect(context.getMultimodalImageCacheBytes()).toBe(0);
    });
});
