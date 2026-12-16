/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { parse as parseJs } from 'acorn';
import * as walk from 'acorn-walk';
import * as chevrotain from 'chevrotain';
import express from 'express';
import Handlebars from 'handlebars';
import { Response as NodeFetchResponse } from 'node-fetch';

import { CHAT_COMPLETION_SOURCES } from '../../../src/constants.js';
import { loadDeclarations, readClientModule } from '../../support/util/load-declarations.js';
import { createHarness, DEFAULT_GLOBAL_SCAN_DATA, resetCachedHarness } from '../../support/util/world-info-harness.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('Track A: World Info batched counting, parallel loads, read-only snapshots, and regex cache', () => {
    const savedGlobals = new Map();
    // Restore globals installed by world-info-harness so later suites in this file keep Node's native fetch and clean globals.
    const HARNESS_GLOBALS = ['fetch', '$', 'jQuery', 'toastr', 'CSS', 'Option', 'document'];

    beforeAll(() => {
        for (const key of HARNESS_GLOBALS) {
            savedGlobals.set(key, [Object.hasOwn(globalThis, key), globalThis[key]]);
        }
    });

    beforeEach(() => {
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterAll(() => {
        resetCachedHarness();
        for (const [key, [existed, value]] of savedGlobals) {
            if (existed) {
                globalThis[key] = value;
            } else {
                delete globalThis[key];
            }
        }
    });

    test('batches per-entry token counts in parallel without O(K^2) cumulative prefix calls when under budget', async () => {
        const entries = {};
        for (let i = 1; i <= 20; i++) {
            entries[i] = {
                uid: i,
                key: ['dragon'],
                content: `Lore entry number ${i} about the ancient dragon.`,
                order: 1000 - i,
                position: 0,
            };
        }

        let activeCounts = 0;
        let maxConcurrentCounts = 0;
        const countedTexts = [];
        const harness = await createHarness({
            books: { Lore: { entries } },
            selectedWorldInfo: ['Lore'],
            charLore: [],
            settings: {
                world_info_budget: 50,
                world_info_budget_cap: 0,
            },
            state: {
                characters: [{ name: 'Aster', avatar: 'aster.png', data: { extensions: {} } }],
                chat_metadata: {},
                power_user: {},
            },
            getTokenCountAsync: async (text) => {
                countedTexts.push(text);
                activeCounts++;
                maxConcurrentCounts = Math.max(maxConcurrentCounts, activeCounts);
                await Promise.resolve();
                activeCounts--;
                return String(text).split(/\s+/).filter(Boolean).length;
            },
        });

        const result = await harness.checkWorldInfo(['The dragon awakens.'], 4000, false, harness.defaultGlobalScanData);

        expect(result.allActivatedEntries.size).toBe(20);
        // Must have executed per-entry counts concurrently via Promise.all rather than serially.
        expect(maxConcurrentCounts).toBeGreaterThanOrEqual(20);
        // None of the counted strings should be cumulative multi-entry prefixes.
        const multiEntryCounts = countedTexts.filter(text => (text.match(/Lore entry number/g) || []).length > 1);
        expect(multiEntryCounts).toHaveLength(0);
    });

    test('verifies exact joined prefix near budget and preserves exact cutoff and order', async () => {
        const entries = {
            1: { uid: 1, key: ['moon'], content: 'one two', order: 300, position: 0 },
            2: { uid: 2, key: ['moon'], content: 'three four', order: 200, position: 0 },
            3: { uid: 3, key: ['moon'], content: 'five six', order: 100, position: 0 },
        };

        const harness = await createHarness({
            books: { Lore: { entries } },
            selectedWorldInfo: ['Lore'],
            charLore: [],
            settings: {
                world_info_budget: 25,
                world_info_budget_cap: 5,
            },
            state: {
                characters: [{ name: 'Aster', avatar: 'aster.png', data: { extensions: {} } }],
                chat_metadata: {},
                power_user: {},
            },
        });

        const result = await harness.checkWorldInfo(['The moon rises.'], 1000, false, harness.defaultGlobalScanData);
        const uids = [...result.allActivatedEntries].map(e => e.uid);
        // Entry 1 (2 tokens) + Entry 2 (2 tokens) = 4 < 5; Entry 3 would reach 6 >= 5.
        expect(uids).toEqual([1, 2]);
    });

    test('loads multiple global and character books in parallel with readOnly snapshots', async () => {
        const gates = new Map();
        const started = [];
        const deferredFetch = jest.fn(async (url, init) => {
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(init.body);
                started.push(name);
                const gate = deferred();
                gates.set(name, gate);
                await gate.promise;
                return {
                    ok: true,
                    json: async () => ({
                        entries: { 0: { uid: 0, key: [name], content: `Content ${name}` } },
                        originalData: { entries: [{ id: 0, content: `Mirror ${name}` }] },
                    }),
                };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        const harness = await createHarness({
            selectedWorldInfo: ['BookA', 'BookB', 'BookC'],
            charLore: [{ name: 'aster', extraBooks: ['Extra1', 'Extra2'] }],
            state: {
                chat_metadata: {},
                power_user: {},
            },
            fetch: deferredFetch,
        });

        const loadPromise = harness.worldInfo.getSortedEntries();
        await Promise.resolve();

        // All 3 global books and all 3 character books (Aster Book + Extra1 + Extra2) start before any resolve.
        expect(started).toEqual(
            expect.arrayContaining(['BookA', 'BookB', 'BookC', 'Aster Book', 'Extra1', 'Extra2']),
        );
        expect(started).toHaveLength(6);

        for (const gate of gates.values()) {
            gate.resolve();
        }
        const sorted = await loadPromise;
        expect(sorted.map(entry => entry.world)).toEqual(
            expect.arrayContaining(['BookA', 'BookB', 'BookC', 'Aster Book', 'Extra1', 'Extra2']),
        );

        // getGlobalLore and getCharacterLore call module-local loadWorldInfo, so a cached second scan proves readOnly: true by avoiding whole-book clones.
        deferredFetch.mockClear();
        const cloneSpy = jest.spyOn(globalThis, 'structuredClone');
        await harness.worldInfo.getSortedEntries();
        expect(deferredFetch).not.toHaveBeenCalled();
        const clonedBookPayloads = cloneSpy.mock.calls.filter(([value]) => value && typeof value === 'object' && 'originalData' in value);
        expect(clonedBookPayloads).toHaveLength(0);
    });

    test('loadWorldInfo readOnly fast-path avoids cloning originalData and editor snapshots on cache hit', async () => {
        const harness = await createHarness();
        const cachedBook = {
            entries: { 0: { uid: 0, content: 'Entry 0' } },
            originalData: { entries: [{ id: 0, content: 'Large mirror' }] },
        };
        harness.worldInfo.worldInfoCache.set('CachedBook', cachedBook);

        const cloneSpy = jest.spyOn(globalThis, 'structuredClone');

        const readOnlyResult = await harness.worldInfo.loadWorldInfo('CachedBook', { readOnly: true });
        expect(readOnlyResult).toBe(cachedBook);
        expect(cloneSpy).not.toHaveBeenCalled();

        const editableResult = await harness.worldInfo.loadWorldInfo('CachedBook');
        expect(editableResult).not.toBe(cachedBook);
        expect(cloneSpy).toHaveBeenCalledTimes(2);

        // worldInfoDataSnapshots is module-private, so getFreeWorldEntryUid proves whether a snapshot links each copy to worldInfoCache.
        harness.worldInfo.worldInfoCache.set('CachedBook', {
            entries: { 0: { uid: 0, content: 'Entry 0' }, 1: { uid: 1, content: 'Entry 1' } },
            originalData: { entries: [{ id: 0, content: 'Large mirror' }] },
        });
        expect(harness.worldInfo.getFreeWorldEntryUid(readOnlyResult)).toBe(1);
        expect(harness.worldInfo.getFreeWorldEntryUid(editableResult)).toBe(2);
    });

    test('WorldInfoBuffer caches compiled slash-regex keys per scan and resets lastIndex on global regexes', () => {
        const context = vm.createContext({
            substituteParams: value => value,
            world_info_case_sensitive: false,
            world_info_match_whole_words: false,
        });
        loadDeclarations(context, 'scripts/world-info.js', ['MAX_SCAN_DEPTH', 'parseRegexFromString', 'WorldInfoBuffer']);
        const parseSpy = jest.fn(context.parseRegexFromString);
        context.parseRegexFromString = parseSpy;
        const WorldInfoBuffer = vm.runInContext('WorldInfoBuffer', context);

        const buffer = new WorldInfoBuffer(['dragon fire'], DEFAULT_GLOBAL_SCAN_DATA);
        const entry = { caseSensitive: false, matchWholeWords: false };

        expect(buffer.matchKeys('dragon fire', '/dragon/gi', entry)).toBe(true);
        expect(buffer.matchKeys('dragon fire', '/dragon/gi', entry)).toBe(true);
        expect(buffer.matchKeys('dragon fire', '/dragon/gi', entry)).toBe(true);
        expect(parseSpy).toHaveBeenCalledTimes(1);
    });
});

describe('Track A: OpenAI squashSystemMessages single-pass, Message.createAsync name, and multimodal 32-entry LRU', () => {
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

describe('Track A: Pre-send waterfall (itemizedPromptsDirty, ping freshness, OpenAI shadow guard, lazy greetings)', () => {
    test('itemizedPromptsDirty makes saveItemizedPrompts a no-op until mutated, while bookmark saves still write', async () => {
        jest.resetModules();
        const storage = new Map();
        const setItem = jest.fn(async (key, value) => {
            storage.set(key, structuredClone(value));
        });
        const getItem = jest.fn(async key => structuredClone(storage.get(key) ?? null));
        const emit = jest.fn(async () => {});

        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            DiffMatchPatch: class {},
            DOMPurify: { sanitize: value => value },
            localforage: {
                createInstance: () => ({
                    getItem,
                    setItem,
                    removeItem: jest.fn(async key => storage.delete(key)),
                    clear: jest.fn(async () => storage.clear()),
                }),
            },
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat: [],
            event_types: {
                ITEMIZED_PROMPTS_LOADED: 'loaded',
                ITEMIZED_PROMPTS_SAVED: 'saved',
                ITEMIZED_PROMPTS_DELETED: 'deleted',
                CHAT_DELETED: 'chat_deleted',
                GROUP_CHAT_DELETED: 'group_chat_deleted',
            },
            eventSource: { emit, on: jest.fn() },
            getCurrentChatId: jest.fn(() => 'chat-1'),
            reloadCurrentChat: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: strings => strings.join('') }));
        await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ oai_settings: {} }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ Popup: class {}, POPUP_TYPE: {} }));
        await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: {}, registerDebugFunction: jest.fn() }));
        await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
        await jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn(async () => '') }));
        await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({
            getFriendlyTokenizerName: () => ({ tokenizerName: 'test' }),
            getTokenCountAsync: jest.fn(async () => 0),
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn() }));

        const mod = await import('../../../public/scripts/itemized-prompts.js');
        storage.set('chat-1', [{ mesId: 1, rawPrompt: 'before' }]);

        await mod.loadItemizedPrompts('chat-1');
        expect(mod.isItemizedPromptsDirty()).toBe(false);

        // Clean save is an instant no-op.
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).not.toHaveBeenCalled();

        // Saving to a new chatId (e.g. bookmark/checkpoint copy) writes even when clean.
        await mod.saveItemizedPrompts('chat-bookmark');
        expect(setItem).toHaveBeenCalledTimes(1);

        // Mutating via replaceItemizedPromptText marks dirty and writes once.
        await mod.replaceItemizedPromptText(1, 'after');
        expect(mod.isItemizedPromptsDirty()).toBe(true);
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(2);
        expect(mod.isItemizedPromptsDirty()).toBe(false);

        // Subsequent clean save is a no-op again.
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(2);
    });

    test('pingServer skips /api/ping within 5 seconds of server contact and pings when cold or stale', async () => {
        const mockFetch = jest.fn(async () => ({ ok: true }));
        const context = vm.createContext({
            fetch: mockFetch,
            Date,
            console,
            getRequestHeaders: () => ({}),
        });
        loadDeclarations(context, 'script.js', [
            'SERVER_CONTACT_FRESHNESS_MS',
            'lastSuccessfulServerContactAt',
            'recordSuccessfulServerContact',
            'pingServer',
        ]);

        // Cold connection still pings.
        expect(await context.pingServer({ allowRecentContact: true, now: 10_000 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Fresh contact (< 5000 ms) skips /api/ping.
        context.recordSuccessfulServerContact(10_000);
        expect(await context.pingServer({ allowRecentContact: true, now: 14_999 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Stale contact (>= 5000 ms) pings again.
        expect(await context.pingServer({ allowRecentContact: true, now: 15_000 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(2);

        // Explicit ping without allowRecentContact always probes the network.
        context.recordSuccessfulServerContact(20_000);
        expect(await context.pingServer({ now: 20_100 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('script.js guards OpenAI shadow prompt counting, uses lazy card fields, and avoids sync getTokenCount in Generate', () => {
        const { ast } = readClientModule('script.js');
        const generateNode = ast.body
            .map(node => node.declaration ?? node)
            .find(node => node.type === 'FunctionDeclaration' && node.id?.name === 'Generate');
        expect(generateNode).toBeDefined();

        const isMainApiOpenAiCheck = (expr, operator) => expr?.type === 'BinaryExpression'
            && expr.operator === operator
            && expr.left?.type === 'Identifier'
            && expr.left.name === 'main_api'
            && expr.right?.type === 'Literal'
            && expr.right.value === 'openai';

        let hasLazyCardFieldsCall = false;
        let hasAllowRecentContactPing = false;
        let awaitedAutoContinueCounts = 0;
        let syncGetTokenCountCalls = 0;
        const messageTokenCountCallSites = [];

        walk.ancestor(generateNode, {
            CallExpression(node, ancestors) {
                if (node.callee?.type !== 'Identifier') return;
                const name = node.callee.name;
                if (name === 'getCharacterCardFieldsLazy') {
                    hasLazyCardFieldsCall = true;
                } else if (name === 'pingServer') {
                    const arg = node.arguments[0];
                    if (arg?.type === 'ObjectExpression' && arg.properties.some(prop => prop.type === 'Property'
                        && prop.key?.type === 'Identifier'
                        && prop.key.name === 'allowRecentContact'
                        && prop.value?.type === 'Literal'
                        && prop.value.value === true)) {
                        hasAllowRecentContactPing = true;
                    }
                } else if (name === 'countLastMessageForAutoContinue') {
                    const parent = ancestors[ancestors.length - 2];
                    if (parent?.type === 'AwaitExpression') {
                        awaitedAutoContinueCounts += 1;
                    }
                } else if (name === 'getTokenCount') {
                    syncGetTokenCountCalls += 1;
                } else if (name === 'getMessagesTokenCount') {
                    const guardedByOpenAiCheck = ancestors.some((anc, index) => {
                        const child = ancestors[index + 1];
                        if (anc.type === 'ConditionalExpression' || anc.type === 'IfStatement') {
                            return (isMainApiOpenAiCheck(anc.test, '===') && child === anc.alternate)
                                || (isMainApiOpenAiCheck(anc.test, '!==') && child === anc.consequent);
                        }
                        return false;
                    });
                    messageTokenCountCallSites.push(guardedByOpenAiCheck);
                }
            },
        });

        expect(hasLazyCardFieldsCall).toBe(true);
        expect(hasAllowRecentContactPing).toBe(true);
        expect(awaitedAutoContinueCounts).toBeGreaterThanOrEqual(3);
        expect(syncGetTokenCountCalls).toBe(0);
        expect(messageTokenCountCallSites.length).toBeGreaterThanOrEqual(1);
        expect(messageTokenCountCallSites.every(Boolean)).toBe(true);
    });
});

describe('Track A: Macro Engine 512-entry CST LRU, {{if}} fast-path, and Handlebars 64-entry template LRU', () => {
    async function loadMacroModules() {
        jest.resetModules();
        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            chevrotain,
            seedrandom: () => () => 0.5,
            droll: { roll: () => ({ total: 1 }) },
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat_metadata: {},
            main_api: 'openai',
            getMaxPromptTokens: () => 4096,
            getMaxContextTokens: () => 4096,
            getMaxResponseTokens: () => 512,
            extension_prompts: {},
            getCurrentChatId: () => 'chat-1',
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            getStringHash: () => 0,
            isFalseBoolean: value => ['false', 'off', '0'].includes(String(value).trim().toLowerCase()),
            isTrueBoolean: value => ['true', 'on', '1'].includes(String(value).trim().toLowerCase()),
        }));
        await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
            textgenerationwebui_banned_in_macros: [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/macros/engine/MacroDiagnostics.js', () => ({
            createMacroRuntimeError: ({ message }) => Object.assign(new Error(message), { name: 'MacroRuntimeError' }),
            logMacroGeneralError: () => {},
            logMacroInternalError: () => {},
            logMacroRegisterError: () => {},
            logMacroRegisterWarning: () => {},
            logMacroRuntimeWarning: () => {},
            logMacroSyntaxWarning: () => {},
        }));

        const { MacroEngine } = await import('../../../public/scripts/macros/engine/MacroEngine.js');
        const { MacroParser } = await import('../../../public/scripts/macros/engine/MacroParser.js');
        const { registerCoreMacros, clearIfElseSplitCache } = await import('../../../public/scripts/macros/definitions/core-macros.js');
        registerCoreMacros();
        return { MacroEngine, MacroParser, clearIfElseSplitCache };
    }

    test('MacroEngine caches CST parses up to 512 entries and skips re-parsing repeated templates', async () => {
        const { MacroEngine, MacroParser } = await loadMacroModules();

        MacroEngine.clearParseCache();
        const parseSpy = jest.spyOn(MacroParser, 'parseDocument');

        const env = {
            names: { user: 'Alice', char: 'Bob' },
            dynamicMacros: {
                user: 'Alice',
                char: 'Bob',
            },
            functions: { postProcess: value => value },
        };

        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(parseSpy).toHaveBeenCalledTimes(1);

        // Fill beyond 512 unique templates to verify bounded LRU eviction.
        for (let i = 0; i < 540; i++) {
            MacroEngine.evaluate(`Template #${i}: {{user}}`, env);
        }
        expect(MacroEngine.getParseCacheSize()).toBe(512);
        expect(MacroEngine.getParseCacheBytes()).toBeGreaterThan(0);
        expect(MacroEngine.getParseCacheBytes()).toBeLessThanOrEqual(16 * 1024 * 1024);

        MacroEngine.clearParseCache();
        expect(MacroEngine.getParseCacheBytes()).toBe(0);
        const denseBase = '{{user}}'.repeat(1800);
        for (let i = 0; i < 10; i++) {
            MacroEngine.evaluate(`${denseBase} #${i}`, env);
        }
        expect(MacroEngine.getParseCacheSize()).toBeLessThan(10);
        expect(MacroEngine.getParseCacheBytes()).toBeLessThanOrEqual(16 * 1024 * 1024);

        const sizeBeforeOversized = MacroEngine.getParseCacheSize();
        const bytesBeforeOversized = MacroEngine.getParseCacheBytes();
        const oversizedTemplate = '{{user}}'.repeat(4000);
        expect(MacroEngine.evaluate(oversizedTemplate, env)).toBe('Alice'.repeat(4000));
        expect(MacroEngine.getParseCacheSize()).toBe(sizeBeforeOversized);
        expect(MacroEngine.getParseCacheBytes()).toBe(bytesBeforeOversized);

        MacroEngine.clearParseCache();
        expect(MacroEngine.getParseCacheSize()).toBe(0);
        expect(MacroEngine.getParseCacheBytes()).toBe(0);
    });

    test('core-macros {{if}} avoids parsing bodies without {{else}} and caches top-level {{else}} splits', async () => {
        const { MacroEngine, MacroParser, clearIfElseSplitCache } = await loadMacroModules();

        MacroEngine.clearParseCache();
        clearIfElseSplitCache();

        const parseSpy = jest.spyOn(MacroParser, 'parseDocument');
        const env = {
            names: { user: 'Alice', char: 'Bob' },
            dynamicMacros: { show: 'true', hide: 'false', user: 'Alice' },
            functions: { postProcess: value => value },
        };

        // {{if}} without {{else}}: splitOnTopLevelElse must NOT call MacroParser.parseDocument on the body.
        const noElseResult = MacroEngine.evaluate('{{if {{show}}}}Welcome {{user}}!{{/if}}', env);
        expect(noElseResult).toBe('Welcome Alice!');
        // 1 outer parse + 1 condition ('{{show}}') + 1 chosen branch ('Welcome {{user}}!'), zero extra parse in splitOnTopLevelElse.
        const bodyOnlyCalls = parseSpy.mock.calls.filter(([text]) => text === 'Welcome {{user}}!');
        expect(bodyOnlyCalls).toHaveLength(1);

        // {{if}} with {{else}} and nested {{if}}: evaluates the right branch and caches the split.
        const withElseTemplate = '{{if {{hide}}}}{{if {{show}}}}inner{{/if}}{{else}}fallback {{user}}{{/if}}';
        expect(MacroEngine.evaluate(withElseTemplate, env)).toBe('fallback Alice');
        const callsAfterFirst = parseSpy.mock.calls.length;
        expect(MacroEngine.evaluate(withElseTemplate, env)).toBe('fallback Alice');
        expect(parseSpy.mock.calls.length).toBe(callsAfterFirst);
    });

    test('power-user Handlebars story string template LRU caches compiled templates up to 64 entries', () => {
        const compileSpy = jest.fn((tpl, opts) => Handlebars.compile(tpl, opts));
        const context = vm.createContext({
            Map,
            String,
            Handlebars: { compile: compileSpy },
        });
        loadDeclarations(context, 'scripts/power-user.js', [
            'STORY_STRING_TEMPLATE_CACHE_MAX',
            'storyStringTemplateCache',
            'clearStoryStringTemplateCache',
            'getStoryStringTemplateCacheSize',
            'getCompiledStoryStringTemplate',
        ]);

        const fn1 = context.getCompiledStoryStringTemplate('Hello {{char}}');
        const fn2 = context.getCompiledStoryStringTemplate('Hello {{char}}');
        expect(fn1).toBe(fn2);
        expect(fn1({ char: 'Reisen' })).toBe('Hello Reisen');
        expect(compileSpy).toHaveBeenCalledTimes(1);

        for (let i = 0; i < 70; i++) {
            context.getCompiledStoryStringTemplate(`Story template ${i}: {{char}}`);
        }
        expect(context.getStoryStringTemplateCacheSize()).toBe(64);
    });
});

describe('In-Chat Agents patch interceptors run in sequence', () => {
    let restoreGlobals = () => {};

    afterEach(() => {
        restoreGlobals();
    });

    async function loadAgentRunner() {
        jest.resetModules();
        const listeners = new Map();
        const eventTypes = {
            GENERATION_STARTED: 'generation_started',
            GENERATION_ENDED: 'generation_ended',
            GENERATION_STOPPED: 'generation_stopped',
            GENERATION_AFTER_COMMANDS: 'generation_after_commands',
            GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
            CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
            GENERATION_OUTPUT_BUFFERING_DECISION: 'generation_output_buffering_decision',
            MAIN_GENERATION_OUTPUT_READY: 'main_generation_output_ready',
            MESSAGE_RECEIVED: 'message_received',
            MESSAGE_SWIPED: 'message_swiped',
            MESSAGE_EDITED: 'message_edited',
            MESSAGE_DELETED: 'message_deleted',
            CHAT_CHANGED: 'chat_changed',
            WORLDINFO_UPDATED: 'worldinfo_updated',
            WORLDINFO_RENAMED: 'worldinfo_renamed',
            WORLDINFO_DELETED: 'worldinfo_deleted',
            STREAM_TOKEN_RECEIVED: 'stream_token_received',
        };
        const eventSource = {
            on: jest.fn((name, fn) => {
                if (!listeners.has(name)) listeners.set(name, []);
                listeners.get(name).push(fn);
            }),
            emit: jest.fn(async (name, ...args) => {
                for (const fn of listeners.get(name) ?? []) {
                    await fn(...args);
                }
            }),
        };

        let enabledAgents = [];
        // The default value of the setting that governs append agents: it must not change how patch interceptors run.
        const globalSettings = { appendAgentsExecutionMode: 'parallel' };
        let respond = async () => '';
        const generateQuietPrompt = jest.fn(async ({ quietPrompt }) => respond(quietPrompt));

        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat: [],
            chat_metadata: {},
            ensureSwipes: jest.fn(),
            extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
            extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
            extension_prompts: {},
            setExtensionPrompt: jest.fn(),
            setAgentGenerationContextProvider: jest.fn(),
            substituteParams: jest.fn(v => String(v ?? '')),
            substituteParamsExtended: jest.fn(v => String(v ?? '')),
            generateQuietPrompt,
            getCurrentChatId: jest.fn(() => 'chat-parallel'),
            itemizedPrompts: [],
            normalizeContentText: jest.fn(v => String(v ?? '')),
            saveChatDebounced: jest.fn(),
            stopGeneration: jest.fn(() => false),
            streamingProcessor: null,
            syncMesToSwipe: jest.fn(),
            updateMessageTokenAccounting: jest.fn(async () => ({})),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            getContext: jest.fn(() => ({ chat: [] })),
        }));
        await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
            eventSource,
            event_types: eventTypes,
        }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: strings => strings.join('') }));
        await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ is_group_generating: false }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            POPUP_RESULT: {},
            POPUP_TYPE: {},
            callGenericPopup: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/tool-calling.js', () => ({
            ToolManager: {
                RECURSE_LIMIT: 5,
                registerFunctionTool: jest.fn(),
                unregisterFunctionTool: jest.fn(),
            },
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
            areAgentsGloballyEnabled: () => true,
            getAgentById: id => enabledAgents.find(a => a.id === id) ?? null,
            getAgents: () => enabledAgents,
            getAgentRegexScripts: () => [],
            getEnabledAgents: () => enabledAgents,
            getEnabledToolAgents: () => [],
            getGlobalSettings: () => globalSettings,
            getPromptTransformMode: () => 'rewrite',
            isCompanionAgent: () => false,
            isTrackerFixAgent: () => false,
            isPathfinderSubmoduleEnabled: () => false,
            saveAgent: jest.fn(),
            isToolAgent: () => false,
            normalizePreProcessMaxTokens: () => 512,
            normalizePromptTransformMaxTokens: () => 512,
            resolveCompanionConnectionProfile: () => '',
            describeCompanionConnectionProfile: () => ({ id: '', fromSelectedProfile: false }),
            resolveConnectionProfile: () => '',
            resolveCompanionConnectionProfileForRequest: async () => '',
            resolveConnectionProfileForRequest: async () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(),
            uuidv4: () => 'uuid-1',
        }));
        await jest.unstable_mockModule('../../../public/scripts/chat-backup-sequence.js', () => ({
            resetChatBackupSequence: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/llm-utils.js', () => ({
            buildFallbackPromptText: () => '',
            extractProfileResponseText: () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
            getConnectionProfileDisplayName: () => '',
            getConnectionProfileModelName: () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/helper-prefill.js', () => ({
            appendHelperPrefillMessages: msgs => ({ promptMessages: msgs, allowAssistantPrefillTail: false }),
            parseHelperPrefillMessages: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tool-action-registry.js', () => ({
            getToolAction: () => null,
            getToolFormatter: () => null,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js', () => ({
            getSettings: () => ({}),
            replaceSettings: jest.fn(),
            isPathfinderSelfWrite: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js', () => ({
            onPathfinderWorldInfoUpdated: jest.fn(),
            onPathfinderWorldInfoRenamed: jest.fn(),
            onPathfinderWorldInfoDeleted: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/prompt-store.js', () => ({
            initializePromptStore: jest.fn(),
            setPromptStorePersistHook: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/default-prompts.js', () => ({
            getDefaultPrompts: () => ({}),
            getDefaultPipelines: () => ({}),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
            getPathfinderToolDefinitions: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({
            getContextualLorebooks: () => [],
            getForcedToolChoice: () => null,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js', () => ({
            confirmToolCall: jest.fn(async () => true),
            shouldConfirmToolCall: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js', () => ({
            injectPathfinderRetrieval: jest.fn(),
            PATHFINDER_RETRIEVAL_PROMPT_KEYS: [],
            runSidecarRetrieval: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/auto-summary.js', () => ({
            resetAutoSummaryCount: jest.fn(),
            shouldAutoSummarize: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js', () => ({
            buildRegexScriptRefsForAgent: () => [],
            cacheAgentRegexScripts: jest.fn(),
            migrateLegacyRegexSnapshotsInMessages: () => 0,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-scripts.js', () => ({
            AGENT_REGEX_PLACEMENT: {},
            applyRegexScriptList: value => value,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js', () => ({
            COMPANION_RESULTS_EXTRA_KEY: 'inChatAgentCompanionResults',
            collectRecentCompanionResultEntries: () => [],
            getCompanionReferenceIds: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tracker-state.js', () => ({
            getTrackerMetadataKey: () => '',
            getTrackerRepairPayload: () => ({ payload: '' }),
            inspectTrackerState: () => ({ status: 'valid' }),
            mergeTrackerRepairPayload: () => ({ changed: false, text: '' }),
            TRACKER_REPAIR_INSTRUCTION: '',
        }));

        const prevDocument = globalThis.document;
        const prevWindow = globalThis.window;
        const prevJquery = globalThis.$;
        const createJqueryMock = () => ({
            length: 0,
            filter: jest.fn(() => createJqueryMock()),
            find: jest.fn(() => createJqueryMock()),
            each: jest.fn(() => createJqueryMock()),
            text: jest.fn(() => ''),
            remove: jest.fn(() => createJqueryMock()),
            on: jest.fn(() => createJqueryMock()),
            off: jest.fn(() => createJqueryMock()),
            trim: jest.fn(() => ''),
        });
        globalThis.$ = jest.fn(() => createJqueryMock());
        globalThis.document = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            visibilityState: 'visible',
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
        };
        globalThis.window = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        };

        const { initAgentRunner } = await import('../../../public/scripts/extensions/in-chat-agents/agent-runner.js');
        initAgentRunner();

        restoreGlobals = () => {
            for (const [key, previous] of [['document', prevDocument], ['window', prevWindow], ['$', prevJquery]]) {
                if (previous === undefined) {
                    delete globalThis[key];
                } else {
                    globalThis[key] = previous;
                }
            }
        };

        return {
            eventSource,
            eventTypes,
            generateQuietPrompt,
            setAgents: agents => { enabledAgents = agents; },
            setResponder: fn => { respond = fn; },
            setSettings: update => { Object.assign(globalSettings, update); },
        };
    }

    const patchAgent = (id, order, tag, prompt, timing = 'pre-generation') => ({
        id,
        name: id,
        phase: 'pre',
        prompt,
        injection: { order, role: 0 },
        preProcess: { mode: 'intercept', interceptTiming: timing, applyMode: 'patch', patchStartTag: `<${tag}>`, patchEndTag: `</${tag}>` },
        conditions: {},
    });

    /** Answers each patch agent once its gate opens, and records what the second one was shown. */
    function createGatedResponder() {
        const gateFirst = deferred();
        const gateSecond = deferred();
        const started = [];
        const prompts = {};
        const respond = async (quietPrompt) => {
            if (quietPrompt.includes('First patch prompt')) {
                started.push('first');
                prompts.first = quietPrompt;
                await gateFirst.promise;
                return 'first patch note';
            }
            if (quietPrompt.includes('Second patch prompt')) {
                started.push('second');
                prompts.second = quietPrompt;
                await gateSecond.promise;
                return 'second patch note';
            }
            return '';
        };
        return { respond, gateFirst, gateSecond, started, prompts };
    }

    const nextTick = () => new Promise(resolve => setImmediate(resolve));

    test('the second patch agent waits for the first and sees its patch in the chat context', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        // The list is out of order on purpose: the injection order decides who runs first.
        runner.setAgents([
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);

        await nextTick();
        expect(started).toEqual(['first']);

        gateFirst.resolve();
        await nextTick();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.first).not.toContain('first patch note');
        expect(prompts.second).toContain('first patch note');
        expect(eventData.chat).toEqual([
            { role: 'user', content: 'Base prompt' },
            { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
            { role: 'system', content: '<p2>\nsecond patch note\n</p2>' },
        ]);
    });

    test('the second patch agent sees the first patch in a text prompt', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const textData = { prompt: 'Original text', dryRun: false };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);

        await nextTick();
        expect(started).toEqual(['first']);
        gateFirst.resolve();
        await nextTick();
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
        expect(textData.prompt.indexOf('first patch note')).toBeGreaterThan(-1);
        expect(textData.prompt.indexOf('first patch note')).toBeLessThan(textData.prompt.indexOf('second patch note'));
    });

    test('post-main patch agents run in sequence too, and the second sees the first patch in the generated text', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt', 'post-main-generation'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt', 'post-main-generation'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const data = { text: 'Generated reply' };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.MAIN_GENERATION_OUTPUT_READY, data);

        await nextTick();
        expect(started).toEqual(['first']);
        gateFirst.resolve();
        await nextTick();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
        expect(data.text.indexOf('first patch note')).toBeGreaterThan(-1);
        expect(data.text.indexOf('first patch note')).toBeLessThan(data.text.indexOf('second patch note'));
    });

    test('replace interceptors still run in sequence, and the second sees the rewritten text', async () => {
        const runner = await loadAgentRunner();
        const started = [];
        runner.setResponder(async quietPrompt => {
            if (quietPrompt.includes('Replace pass one')) {
                started.push('replace-1');
                return 'replaced-step-1';
            }
            if (quietPrompt.includes('Replace pass two')) {
                started.push('replace-2');
                return `saw:${quietPrompt.includes('replaced-step-1')}`;
            }
            return '';
        });
        const replaceAgent = (id, order, prompt) => ({
            id, name: id, phase: 'pre', prompt, injection: { order, role: 0 }, preProcess: { mode: 'intercept', applyMode: 'replace' }, conditions: {},
        });
        runner.setAgents([replaceAgent('rep-1', 10, 'Replace pass one'), replaceAgent('rep-2', 20, 'Replace pass two')]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const textData = { prompt: 'Original text', dryRun: false };
        await runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);

        expect(started).toEqual(['replace-1', 'replace-2']);
        expect(textData.prompt).toBe('saw:true');
    });

    // Runs microtasks only, so a test never waits on a timer to see that a request has started.
    const settle = async () => {
        for (let i = 0; i < 50; i++) await Promise.resolve();
    };

    test.each([
        ['missing', {}],
        ['null', { patchAgentsExecutionMode: null }],
        ['unknown', { patchAgentsExecutionMode: 'legacy' }],
        ['sequential', { patchAgentsExecutionMode: 'sequential' }],
    ])('the %s setting runs the second patch agent after the first', async (_, settings) => {
        const runner = await loadAgentRunner();
        runner.setSettings(settings);
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false });
        await settle();
        expect(started).toEqual(['first']);

        gateFirst.resolve();
        await settle();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
    });

    describe('with Patch Agents Execution set to Parallel', () => {
        async function loadParallelRunner() {
            const runner = await loadAgentRunner();
            runner.setSettings({ patchAgentsExecutionMode: 'parallel' });
            return runner;
        }

        test('two independent patch agents overlap, each is shown the original chat, and the patches are applied in list order', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            // The list is out of order on purpose: the injection order decides the order of the patches.
            runner.setAgents([
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();

            // Both requests are in flight while both gates are closed.
            expect(started).toEqual(['first', 'second']);

            // The second agent answers first, and nothing is applied until the first one has answered too.
            gateSecond.resolve();
            await settle();
            expect(eventData.chat).toEqual([{ role: 'user', content: 'Base prompt' }]);
            gateFirst.resolve();
            await pendingRun;

            expect(prompts.first).not.toContain('second patch note');
            expect(prompts.second).not.toContain('first patch note');
            expect(eventData.chat).toEqual([
                { role: 'user', content: 'Base prompt' },
                { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
                { role: 'system', content: '<p2>\nsecond patch note\n</p2>' },
            ]);
        });

        test('two independent patch agents overlap in a text prompt, and the patches are appended in list order', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const textData = { prompt: 'Original text', dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            gateSecond.resolve();
            gateFirst.resolve();
            await pendingRun;

            expect(prompts.second).not.toContain('first patch note');
            expect(textData.prompt).toBe('Original text\n\n<p1>\nfirst patch note\n</p1>\n\n<p2>\nsecond patch note\n</p2>');
        });

        test('an interceptor that is not a patch ends the batch, and later agents see its result', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started } = createGatedResponder();
            runner.setResponder(async quietPrompt => {
                if (quietPrompt.includes('Replace pass')) {
                    started.push('replace');
                    return `rewritten:${quietPrompt.includes('first patch note')}:${quietPrompt.includes('second patch note')}`;
                }
                if (quietPrompt.includes('Third patch prompt')) {
                    started.push('third');
                    return `third patch note:${quietPrompt.includes('rewritten')}`;
                }
                return respond(quietPrompt);
            });
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                { id: 'rep', name: 'rep', phase: 'pre', prompt: 'Replace pass', injection: { order: 30, role: 0 }, preProcess: { mode: 'intercept', applyMode: 'replace' }, conditions: {} },
                patchAgent('patch-third', 40, 'p3', 'Third patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const textData = { prompt: 'Original text', dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            gateFirst.resolve();
            gateSecond.resolve();
            await pendingRun;

            expect(started).toEqual(['first', 'second', 'replace', 'third']);
            expect(textData.prompt).toBe('rewritten:true:true\n\n<p3>\nthird patch note:true\n</p3>');
        });

        test('one failing agent leaves its patch out and does not stop the others', async () => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const runner = await loadParallelRunner();
            const { gateFirst, started } = createGatedResponder();
            runner.setResponder(async quietPrompt => {
                if (quietPrompt.includes('Second patch prompt')) {
                    started.push('second');
                    throw new Error('provider refused');
                }
                if (quietPrompt.includes('Third patch prompt')) {
                    started.push('third');
                    return 'third patch note';
                }
                started.push('first');
                await gateFirst.promise;
                return 'first patch note';
            });
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                patchAgent('patch-third', 30, 'p3', 'Third patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();
            // The failure of the second agent does not wait for the first one.
            expect(started).toEqual(['first', 'second', 'third']);

            gateFirst.resolve();
            await pendingRun;

            expect(eventData.chat).toEqual([
                { role: 'user', content: 'Base prompt' },
                { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
                { role: 'system', content: '<p3>\nthird patch note\n</p3>' },
            ]);
            expect(warn.mock.calls.some(([message]) => String(message).includes('"patch-second" failed'))).toBe(true);
        });

        test('a stop while the batch is in flight applies none of its patches', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            // The first agent has answered when the stop arrives, and the second answers after it.
            gateFirst.resolve();
            await settle();
            await runner.eventSource.emit(runner.eventTypes.GENERATION_STOPPED);
            gateSecond.resolve();
            await pendingRun;

            expect(eventData.chat).toEqual([{ role: 'user', content: 'Base prompt' }]);
            expect(started).toEqual(['first', 'second']);
        });

        test('post-main patch agents still run in sequence', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt', 'post-main-generation'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt', 'post-main-generation'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const data = { text: 'Generated reply' };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.MAIN_GENERATION_OUTPUT_READY, data);
            await settle();
            expect(started).toEqual(['first']);
            gateFirst.resolve();
            await settle();
            gateSecond.resolve();
            await pendingRun;

            expect(prompts.second).toContain('first patch note');
        });
    });
});

describe('Track A: Server TTFT, Vertex OAuth2 cache, OpenRouter SWR, KV cache alignment, async journal, UTF-8, netstat skip', () => {
    test('Vertex AI OAuth2 cache reuses access token + projectId within its expiry margin, evicts on invalidate, and bounds at 16 entries', async () => {
        const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-vertex-oauth-'));
        try {
            const configPath = path.join(tempDir, 'config.yaml');
            fs.writeFileSync(configPath, readRepoFile('default/config.yaml'));
            const { setConfigFilePath } = await import('../../../src/util.js');
            setConfigFilePath(configPath);
            const { SecretManager, SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
            const {
                getVertexAIAuth,
                invalidateVertexAIAuthCache,
                clearVertexAIAuthCache,
                getVertexAIAuthCacheSize,
            } = await import('../../../src/endpoints/google.js');

            clearVertexAIAuthCache();
            const secretManager = new SecretManager({ root: tempDir, backups: tempDir });
            const saJson = JSON.stringify({
                client_email: 'svc@proj-1.iam.gserviceaccount.com',
                private_key: pem,
                project_id: 'proj-alpha',
            });
            secretManager.writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, saJson);

            let nowMs = 1_000_000;
            let tokenCounter = 0;
            const fetchImpl = jest.fn(async () => new Response(JSON.stringify({
                access_token: `tok-${++tokenCounter}`,
                expires_in: 3600,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

            const req = {
                body: { vertexai_auth_mode: 'full' },
                user: { directories: { root: tempDir, backups: tempDir } },
            };

            const auth1 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            const auth2 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs + 10_000 });
            expect(auth1.authHeader).toBe('Bearer tok-1');
            expect(auth2.authHeader).toBe('Bearer tok-1');
            expect(auth1.projectId).toBe('proj-alpha');
            expect(fetchImpl).toHaveBeenCalledTimes(1);

            // Inside the safety margin before the 3600s expiry (at 3541s), the token refreshes.
            nowMs += 3541 * 1000;
            const auth3 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            expect(auth3.authHeader).toBe('Bearer tok-2');
            expect(fetchImpl).toHaveBeenCalledTimes(2);

            // Explicit eviction (e.g. after 401) forces immediate re-mint.
            invalidateVertexAIAuthCache(auth3.serviceAccountCacheKey);
            const auth4 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            expect(auth4.authHeader).toBe('Bearer tok-3');
            expect(fetchImpl).toHaveBeenCalledTimes(3);

            // Bounded 16-entry LRU.
            for (let i = 0; i < 18; i++) {
                secretManager.writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, JSON.stringify({
                    client_email: `svc-${i}@proj.iam.gserviceaccount.com`,
                    private_key: pem,
                    project_id: `proj-${i}`,
                }));
                await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            }
            expect(getVertexAIAuthCacheSize()).toBe(16);
            clearVertexAIAuthCache();
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('OpenRouter /models catalog uses stale-while-revalidate without stalling /generate on TTL expiry', async () => {
        const promptCaching = await import('../../../src/prompt-caching.js');
        promptCaching.resetOpenRouterCacheableModelsCache();

        let nowMs = 10_000_000;
        const slowRefresh = deferred();
        const fetchImpl = jest.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({
                data: [{ id: 'qwen/qwen3-max', pricing: { input_cache_write: '0.0000015' } }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
            .mockImplementationOnce(() => slowRefresh.promise);

        // Cold call awaits initial catalog.
        expect(await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs })).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(1);

        // After TTL expires, stale value returns immediately while slowRefresh is still pending!
        nowMs += promptCaching.OPENROUTER_MODELS_CACHE_TTL_MS + 1;
        const swrResult = await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs });
        expect(swrResult).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(2);

        // Once the background refresh completes with updated catalog data, subsequent calls read the fresh catalog.
        slowRefresh.resolve(new Response(JSON.stringify({
            data: [{ id: 'qwen/qwen3-max', pricing: { input_cache_write: '0' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));

        expect(await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs })).toBe(false);
        promptCaching.resetOpenRouterCacheableModelsCache();
    });

    test('prompt-caching breakpoint placement and openai payload remain unchanged outside OpenRouter catalog SWR', async () => {
        const promptCaching = await import('../../../src/prompt-caching.js');
        const promptConverters = await import('../../../src/prompt-converters.js');
        const { ast: openaiAst } = readClientModule('scripts/openai.js');
        const forbiddenLegacySymbols = new Set([
            'static_system_prefix_end',
            'chatStaticSystemPrefixEndMap',
            'DYNAMIC_SYSTEM_PROMPT_IDENTIFIERS',
        ]);
        const foundLegacySymbols = [];
        walk.simple(openaiAst, {
            Identifier(node) {
                if (forbiddenLegacySymbols.has(node.name)) foundLegacySymbols.push(node.name);
            },
            Literal(node) {
                if (typeof node.value === 'string' && forbiddenLegacySymbols.has(node.value)) {
                    foundLegacySymbols.push(node.value);
                }
            },
        });
        expect(foundLegacySymbols).toEqual([]);

        // 1) Native Claude still marks the final system prompt block as upstream/staging does.
        const converted = promptConverters.convertClaudeMessages([
            { role: 'system', content: 'Main static instructions' },
            { role: 'system', content: 'World info block' },
            { role: 'user', content: 'Turn 1' },
            { role: 'assistant', content: 'Reply 1' },
            { role: 'user', content: 'Turn 2' },
        ], '', true, false, {
            charName: 'Char',
            userName: 'User',
            startsWithGroupName: () => false,
        });

        const total = promptCaching.applyClaudeRequestCaching({
            systemPrompt: converted.systemPrompt,
            tools: [{ name: 'lookup', description: 'Lookup', input_schema: { type: 'object' } }],
            messages: converted.messages,
            useSystemPrompt: true,
            betaHeaders: [],
            config: {
                claude: { enableSystemPromptCache: true, cachingAtDepth: 0, extendedTTL: true, cacheTTL: '1h' },
                gemini: { enableSystemPromptCache: false },
            },
        });
        expect(total).toBe(4);
        expect(converted.systemPrompt[0].cache_control).toBeUndefined();
        expect(converted.systemPrompt[1].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });

        // 2) OpenRouter Gemini still marks the last message of the leading system run.
        const geminiMessages = [
            { role: 'system', content: 'Main static prompt' },
            { role: 'system', content: 'World info block' },
            { role: 'user', content: 'Hi' },
        ];
        await promptCaching.applyOpenRouterRequestCaching({
            requestBody: {
                model: 'google/gemini-3.5-flash',
                messages: geminiMessages,
            },
            bodyParams: {},
            isModelCacheable: async () => true,
            config: {
                claude: { enableSystemPromptCache: false, cachingAtDepth: -1, extendedTTL: false, cacheTTL: '5m' },
                gemini: { enableSystemPromptCache: true },
            },
        });
        expect(geminiMessages[0].content).toBe('Main static prompt');
        expect(geminiMessages[1].content).toEqual([
            { type: 'text', text: 'World info block', cache_control: { type: 'ephemeral' } },
        ]);
    });

    test('generation journal coalesces rapid mutations via async atomic writes without sync fsync stalls', async () => {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-journal-async-'));
        try {
            const journal = await import('../../../src/generation-journal.js');
            const user = { directories: { root: tempRoot } };
            const makePlan = index => ({
                chat: { avatar: 'Aster.png' },
                file: 'chat-1',
                kind: 'append',
                index,
                anchor: 'a1',
                target: null,
                started: '2026-11-26T00:00:00.000Z',
                page: 'page-1',
                message: { original_avatar: null },
                round: [],
            });

            const journalPath = path.join(tempRoot, journal.testExports.JOURNAL_FILE);
            journal.recordGeneration(user, 'gen-1', makePlan(1));
            journal.recordGeneration(user, 'gen-2', makePlan(2));
            // Not written synchronously before microtask flush.
            expect(fs.existsSync(journalPath)).toBe(false);

            await journal.flushJournal(journalPath);
            expect(fs.existsSync(journalPath)).toBe(true);
            const saved = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
            expect(saved.map(entry => entry.id)).toEqual(['gen-1', 'gen-2']);

            // Coalesce delete and verify file is removed cleanly.
            journal.forgetGeneration(user, 'gen-1');
            journal.forgetGeneration(user, 'gen-2');
            await journal.flushJournal(journalPath);
            expect(fs.existsSync(journalPath)).toBe(false);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('pollStreamingRequestConnection skips netstat polling on Node for win32/darwin', async () => {
        jest.resetModules();
        const execFileMock = jest.fn();
        await jest.unstable_mockModule('node:os', () => ({
            ...os,
            platform: () => 'win32',
            default: { ...os, platform: () => 'win32' },
        }));
        await jest.unstable_mockModule('node:child_process', () => ({
            ...childProcess,
            execFile: execFileMock,
            default: { ...childProcess, execFile: execFileMock },
        }));

        const checker = await import('../../../src/connection-state-checker.js');
        const { pollStreamingRequestConnection } = await import('../../../src/util.js');

        expect(checker.usesNetstatPolling('win32')).toBe(true);
        expect(checker.usesNetstatPolling('darwin')).toBe(true);
        expect(checker.usesNetstatPolling('linux')).toBe(false);

        const stop = pollStreamingRequestConnection(
            { socket: { destroyed: false, localAddress: '127.0.0.1', localPort: 8080, remoteAddress: '127.0.0.2', remotePort: 5555 } },
            { writableEnded: false, destroyed: false },
            jest.fn(),
        );
        await new Promise(resolve => setImmediate(resolve));
        stop();

        // Under Node (!isBunRuntime()), netstat must never be spawned.
        expect(execFileMock).not.toHaveBeenCalled();
    });

    test('gemini-long-decode fast-paths ordinary chunks without JSON.parse', async () => {
        const { continueGenerateContentStream } = await import('../../../src/gemini-long-decode.js');

        const parseSpy = jest.spyOn(JSON, 'parse');
        const plain1 = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] })}\r\n\r\n`;
        const plain2 = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'world' }] } }] })}\r\n\r\n`;
        const body = Readable.from([plain1, plain2], { objectMode: true });

        const response = continueGenerateContentStream(
            { ok: true, status: 200, statusText: 'OK', body },
            jest.fn(),
            new AbortController().signal,
        );

        const chunks = [];
        for await (const part of response.body) {
            chunks.push(Buffer.from(part));
        }
        expect(Buffer.concat(chunks).toString('utf8')).toBe(plain1 + plain2);
        expect(parseSpy).not.toHaveBeenCalled();
    });

    test('Responses and Interactions SSE streaming preserve split multi-byte UTF-8 via StringDecoder', async () => {
        jest.resetModules();
        const { default: actualNodeFetch } = await import('node-fetch');
        const nodeFetchMock = jest.fn((url, options) => actualNodeFetch(url, options));
        await jest.unstable_mockModule('node-fetch', () => ({ default: nodeFetchMock }));

        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-utf8-stream-'));
        const configPath = path.join(tempRoot, 'config.yaml');
        fs.writeFileSync(configPath, readRepoFile('default/config.yaml'));

        let server;
        try {
            const { setConfigFilePath } = await import('../../../src/util.js');
            setConfigFilePath(configPath);
            const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');
            const { SecretManager, SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
            const secretManager = new SecretManager({ root: tempRoot, backups: tempRoot });
            secretManager.writeSecret(SECRET_KEYS.OPENAI, 'test-openai-key');
            secretManager.writeSecret(SECRET_KEYS.MAKERSUITE, 'test-google-key');

            const app = express();
            app.use(express.json());
            app.use((req, _res, next) => {
                req.user = { directories: { root: tempRoot, backups: tempRoot } };
                next();
            });
            app.use('/api/backends/chat-completions', chatCompletionsRouter);
            await new Promise(resolve => {
                server = app.listen(0, '127.0.0.1', resolve);
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            const multiByteText = '日本語テスト🚀';
            const responsesPayload = Buffer.from(
                `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: multiByteText })}\n\n`
                + 'data: [DONE]\n\n',
                'utf8',
            );
            const splitAt = responsesPayload.indexOf(Buffer.from('🚀', 'utf8')) + 2;

            nodeFetchMock.mockImplementationOnce(async () => new NodeFetchResponse(
                Readable.from([responsesPayload.subarray(0, splitAt), responsesPayload.subarray(splitAt)], { objectMode: false }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            ));

            const res = await fetch(`${baseUrl}/api/backends/chat-completions/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
                    model: 'gpt-4.1',
                    stream: true,
                    max_tokens: 64,
                    messages: [{ role: 'user', content: 'Hi' }],
                }),
            });

            const bodyText = await res.text();
            expect(bodyText).toContain(multiByteText);
            expect(bodyText).not.toContain('\uFFFD');

            // Interactions API streaming path also preserves split multi-byte UTF-8 via StringDecoder.
            const interactionPayload = Buffer.from(
                `data: ${JSON.stringify({ event_type: 'content.delta', delta: { type: 'text', text: multiByteText } })}\n\n`
                + `data: ${JSON.stringify({ event_type: 'interaction.complete', interaction: { status: 'completed' } })}\n\n`,
                'utf8',
            );
            const interactionSplitAt = interactionPayload.indexOf(Buffer.from('🚀', 'utf8')) + 2;

            nodeFetchMock.mockImplementationOnce(async () => new NodeFetchResponse(
                Readable.from([interactionPayload.subarray(0, interactionSplitAt), interactionPayload.subarray(interactionSplitAt)], { objectMode: false }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            ));

            const interRes = await fetch(`${baseUrl}/api/backends/chat-completions/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.MAKERSUITE,
                    model: 'gemini-3-flash-preview',
                    use_interactions_api: true,
                    stream: true,
                    max_tokens: 64,
                    messages: [{ role: 'user', content: 'Hi' }],
                }),
            });

            const interBodyText = await interRes.text();
            expect(interBodyText).toContain(multiByteText);
            expect(interBodyText).not.toContain('\uFFFD');
        } finally {
            if (server) {
                await new Promise(resolve => server.close(resolve));
            }
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('outbound keep-alive follows cliArgs.enableKeepAlive in server-main.js on every runtime', () => {
        const serverMainAst = parseJs(readRepoFile('src/server-main.js'), { ecmaVersion: 'latest', sourceType: 'module' });
        const isMember = (node, objectName, propName) => node?.type === 'MemberExpression'
            && !node.computed
            && node.object?.type === 'Identifier'
            && node.object.name === objectName
            && node.property?.type === 'Identifier'
            && node.property.name === propName;
        const isKeepAliveOptionsCall = node => node?.type === 'CallExpression'
            && node.callee?.type === 'Identifier'
            && node.callee.name === 'getKeepAliveAgentOptions'
            && isMember(node.arguments[0], 'cliArgs', 'enableKeepAlive');

        const configuredAgents = new Set();
        let hasEnableKeepAliveOption = false;
        let hasProcessArgvRead = false;

        walk.simple(serverMainAst, {
            AssignmentExpression(node) {
                for (const protocol of ['http', 'https']) {
                    if (isMember(node.left, protocol, 'globalAgent')
                        && node.right?.type === 'NewExpression'
                        && isMember(node.right.callee, protocol, 'Agent')
                        && node.right.arguments[0]?.type === 'ObjectExpression'
                        && node.right.arguments[0].properties.some(prop => prop.type === 'SpreadElement' && isKeepAliveOptionsCall(prop.argument))) {
                        configuredAgents.add(protocol);
                    }
                }
            },
            Property(node) {
                if (!node.computed
                    && node.key?.type === 'Identifier'
                    && node.key.name === 'enableKeepAlive'
                    && isMember(node.value, 'cliArgs', 'enableKeepAlive')) {
                    hasEnableKeepAliveOption = true;
                }
            },
            MemberExpression(node) {
                if (isMember(node, 'process', 'argv')) {
                    hasProcessArgvRead = true;
                }
            },
        });

        expect(configuredAgents).toEqual(new Set(['http', 'https']));
        expect(hasEnableKeepAliveOption).toBe(true);
        expect(hasProcessArgvRead).toBe(false);
    });
});
