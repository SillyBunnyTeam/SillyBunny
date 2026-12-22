import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createHarness } from '../../support/util/world-info-harness.js';

const OLD_INCLUDE_BRAM = { isExclude: false, names: ['bram'], tags: [] };
const OLD_EXCLUDE_ASTER = { isExclude: true, names: ['aster'], tags: [] };
const CHAT = ['Roleplay User: We watched the moon.'];

function entry(uid, fields) {
    return { uid, key: ['moon'], keysecondary: [], content: '', position: 0, order: 100, ...fields };
}

/** A book that SillyTavern 1.19 saved: its filters are objects, not lists. */
function bookSavedBy119() {
    return {
        entries: {
            1: entry(1, { characterFilter: structuredClone(OLD_INCLUDE_BRAM), content: 'Only for Bram.' }),
            2: entry(2, { characterFilter: structuredClone(OLD_EXCLUDE_ASTER), content: 'Never for Aster.' }),
            3: entry(3, { content: 'For everyone.' }),
        },
    };
}

/** Answers the World Info routes that a save and a scan use; every book read misses, so the scan uses only the cache. */
function createFetch() {
    return jest.fn(async (url, init) => {
        if (url === '/api/worldinfo/edit') {
            const { name } = JSON.parse(init.body);
            return { ok: true, json: async () => ({ name }) };
        }
        if (url === '/api/settings/get') {
            return { ok: true, json: async () => ({ world_names: [] }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
    });
}

beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('a 1.19 character filter in a book that reaches the cache without a load', () => {
    test('a book that an extension saves is scanned with its filters', async () => {
        const harness = await createHarness({ books: {}, fresh: true, fetch: createFetch(), selectedWorldInfo: ['Saved Book'] });

        await harness.worldInfo.saveWorldInfo('Saved Book', bookSavedBy119(), true);
        const result = await harness.checkWorldInfo(CHAT, 4000, true, harness.defaultGlobalScanData);

        expect(result.worldInfoBefore).toBe('For everyone.');
    });

    test('an imported embedded lorebook is scanned with its filters', async () => {
        const characterBook = {
            name: 'Card Book',
            entries: [
                { id: 1, keys: ['moon'], content: 'Only for Bram.', enabled: true, insertion_order: 100, extensions: { position: 0 }, character_filter: structuredClone(OLD_INCLUDE_BRAM) },
                { id: 2, keys: ['moon'], content: 'Never for Aster.', enabled: true, insertion_order: 100, extensions: { position: 0 }, character_filter: structuredClone(OLD_EXCLUDE_ASTER) },
                { id: 3, keys: ['moon'], content: 'For everyone.', enabled: true, insertion_order: 100, extensions: { position: 0 } },
            ],
        };
        const characters = [
            { name: 'Aster', avatar: 'aster.png', data: { extensions: {}, character_book: characterBook } },
            { name: 'Bram', avatar: 'bram.png', data: { extensions: {} } },
        ];
        const harness = await createHarness({ books: {}, fresh: true, fetch: createFetch(), selectedWorldInfo: ['Card Book'], state: { characters } });

        const imported = await harness.worldInfo.importEmbeddedWorldInfoForCharacter(0, { targetName: 'Card Book' });
        const result = await harness.checkWorldInfo(CHAT, 4000, true, harness.defaultGlobalScanData);

        expect(imported.status).toBe('imported');
        expect(result.worldInfoBefore).toBe('For everyone.');
    });
});
