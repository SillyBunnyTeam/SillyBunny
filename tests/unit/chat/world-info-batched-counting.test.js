/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createHarness, DEFAULT_GLOBAL_SCAN_DATA, resetCachedHarness } from '../../support/util/world-info-harness.js';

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

describe('World Info batched counting, parallel loads, read-only snapshots, and regex cache', () => {
    const savedGlobals = new Map();
    // Restore the globals that world-info-harness installs, so Node's native fetch and a clean global scope come back after the last test.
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
