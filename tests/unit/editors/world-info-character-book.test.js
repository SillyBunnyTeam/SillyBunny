/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

import '../../../src/fetch-patch.js';
import { escapeCharacterBookRegex, buildCardEntries, findCardRecordIndex, getFreeCharacterBookEntryId, normalizeCharacterBookPosition, normalizeWorldInfoPosition, repairCardRecords, serializeCharacterBookKeys, serializeWorldInfoEntry, WORLD_INFO_POSITIONS } from '../../../public/scripts/world-info-character-book.js';
import { importWorldInfoModule } from '../../support/util/world-info-module-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const positions = {
    before: 0,
    after: 1,
    ANTop: 2,
    ANBottom: 3,
    atDepth: 4,
    EMTop: 5,
    EMBottom: 6,
    outlet: 7,
};

describe('normalizeWorldInfoPosition', () => {
    test('passes through valid numeric enum positions', () => {
        expect(normalizeWorldInfoPosition(0, positions)).toBe(positions.before);
        expect(normalizeWorldInfoPosition(1, positions)).toBe(positions.after);
        expect(normalizeWorldInfoPosition(4, positions)).toBe(positions.atDepth);
    });

    test('returns undefined for out-of-enum integers', () => {
        expect(normalizeWorldInfoPosition(12, positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition(-1, positions)).toBeUndefined();
    });

    test('normalizes numeric string positions', () => {
        expect(normalizeWorldInfoPosition('0', positions)).toBe(positions.before);
        expect(normalizeWorldInfoPosition('1', positions)).toBe(positions.after);
    });

    test('returns undefined for out-of-enum numeric strings', () => {
        expect(normalizeWorldInfoPosition('99', positions)).toBeUndefined();
    });

    test('maps before_char and its aliases', () => {
        expect(normalizeWorldInfoPosition('before_char', positions)).toBe(positions.before);
        expect(normalizeWorldInfoPosition('before', positions)).toBe(positions.before);
        expect(normalizeWorldInfoPosition('before character', positions)).toBe(positions.before);
    });

    test('maps after_char and its aliases', () => {
        expect(normalizeWorldInfoPosition('after_char', positions)).toBe(positions.after);
        expect(normalizeWorldInfoPosition('after', positions)).toBe(positions.after);
        expect(normalizeWorldInfoPosition('after character', positions)).toBe(positions.after);
    });

    test('maps depth aliases', () => {
        expect(normalizeWorldInfoPosition('at_depth', positions)).toBe(positions.atDepth);
        expect(normalizeWorldInfoPosition('depth', positions)).toBe(positions.atDepth);
    });

    test('maps AN aliases', () => {
        expect(normalizeWorldInfoPosition('an_top', positions)).toBe(positions.ANTop);
        expect(normalizeWorldInfoPosition('author_note_top', positions)).toBe(positions.ANTop);
        expect(normalizeWorldInfoPosition('an_bottom', positions)).toBe(positions.ANBottom);
        expect(normalizeWorldInfoPosition('author_note_bottom', positions)).toBe(positions.ANBottom);
    });

    test('maps EM aliases', () => {
        expect(normalizeWorldInfoPosition('em_top', positions)).toBe(positions.EMTop);
        expect(normalizeWorldInfoPosition('examples_top', positions)).toBe(positions.EMTop);
        expect(normalizeWorldInfoPosition('em_bottom', positions)).toBe(positions.EMBottom);
        expect(normalizeWorldInfoPosition('examples_bottom', positions)).toBe(positions.EMBottom);
    });

    test('maps outlet alias', () => {
        expect(normalizeWorldInfoPosition('outlet', positions)).toBe(positions.outlet);
    });

    test('returns undefined for unknown strings', () => {
        expect(normalizeWorldInfoPosition('garbage', positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition('', positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition('   ', positions)).toBeUndefined();
    });

    test('returns undefined for non-string non-number values', () => {
        expect(normalizeWorldInfoPosition(undefined, positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition(null, positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition({}, positions)).toBeUndefined();
        expect(normalizeWorldInfoPosition(true, positions)).toBeUndefined();
    });
});

describe('normalizeCharacterBookPosition', () => {
    test('normalizes CC/ST before_char extension positions', () => {
        expect(normalizeCharacterBookPosition('before_char', 'after_char', positions)).toBe(positions.before);
    });

    test('normalizes CC/ST after_char entry positions', () => {
        expect(normalizeCharacterBookPosition(undefined, 'after_char', positions)).toBe(positions.after);
    });

    test('preserves numeric World Info positions', () => {
        expect(normalizeCharacterBookPosition(positions.atDepth, 'before_char', positions)).toBe(positions.atDepth);
    });

    test('normalizes numeric string positions from imported metadata', () => {
        expect(normalizeCharacterBookPosition('0', 'after_char', positions)).toBe(positions.before);
    });

    test('falls back to after when no known position exists', () => {
        expect(normalizeCharacterBookPosition('unknown', undefined, positions)).toBe(positions.after);
    });

    test('falls back to after for out-of-enum integer positions', () => {
        expect(normalizeCharacterBookPosition(99, 12, positions)).toBe(positions.after);
    });
});

describe('serializeCharacterBookKeys', () => {
    test('serializes unflagged regexes without delimiters', () => {
        expect(serializeCharacterBookKeys(['/foo/'], ['/bar/'])).toEqual({
            keys: ['foo'],
            secondaryKeys: ['bar'],
            useRegex: true,
        });
    });

    test('preserves delimiters when they carry regex flags', () => {
        expect(serializeCharacterBookKeys(['/foo/i'], [])).toEqual({
            keys: ['/foo/i'],
            secondaryKeys: [],
            useRegex: true,
        });
    });

    test('keeps internal keys unchanged when regex and plaintext keys are mixed', () => {
        expect(serializeCharacterBookKeys(['/foo/i'], ['bar'])).toEqual({
            keys: ['/foo/i'],
            secondaryKeys: ['bar'],
            useRegex: false,
        });
    });

    test('does not classify plaintext with unescaped slashes as regex', () => {
        expect(serializeCharacterBookKeys(['/foo/bar/'], [])).toEqual({
            keys: ['/foo/bar/'],
            secondaryKeys: [],
            useRegex: false,
        });
    });

    test('round-trips delimiter slashes without accumulating backslashes', () => {
        const rawKey = 'foo/bar';
        const internalKey = `/${escapeCharacterBookRegex(rawKey)}/`;
        const serialized = serializeCharacterBookKeys([internalKey], []);

        expect(internalKey).toBe('/foo\\/bar/');
        expect(serialized.keys).toEqual([rawKey]);
        expect(`/${escapeCharacterBookRegex(serialized.keys[0])}/`).toBe(internalKey);
    });

    test('preserves literal backslashes before delimiter slashes', () => {
        const rawKey = String.raw`foo\\/bar`;
        const internalKey = `/${escapeCharacterBookRegex(rawKey)}/`;
        expect(serializeCharacterBookKeys([internalKey], []).keys).toEqual([rawKey]);
    });
});

describe('serializeWorldInfoEntry', () => {
    test('serializes a fully populated entry to the character book shape', () => {
        const entry = {
            uid: 3,
            key: ['/foo/'],
            keysecondary: ['/bar/'],
            comment: 'A comment',
            content: 'Some content',
            constant: true,
            selective: true,
            order: 42,
            disable: true,
            position: positions.atDepth,
            caseSensitive: true,
            excludeRecursion: true,
            preventRecursion: true,
            delayUntilRecursion: 2,
            displayIndex: 5,
            probability: 50,
            useProbability: true,
            depth: 2,
            selectiveLogic: 1,
            outletName: 'outlet-a',
            group: 'g1,g2',
            groupOverride: true,
            groupWeight: 150,
            scanDepth: 7,
            matchWholeWords: true,
            useGroupScoring: true,
            automationId: 'auto-1',
            role: 2,
            vectorized: true,
            sticky: 3,
            cooldown: 4,
            delay: 5,
            matchPersonaDescription: true,
            matchCharacterDescription: true,
            matchCharacterPersonality: true,
            matchCharacterDepthPrompt: true,
            matchScenario: true,
            matchCreatorNotes: true,
            triggers: ['normal'],
            ignoreBudget: true,
            agentBlacklisted: true,
            characterFilter: {
                isExclude: true,
                names: ['alice.png'],
                tags: ['tag-1'],
            },
            extensions: { foreign_field: 'kept' },
        };

        expect(serializeWorldInfoEntry(entry, positions)).toEqual({
            id: 3,
            keys: ['foo'],
            secondary_keys: ['bar'],
            comment: 'A comment',
            content: 'Some content',
            constant: true,
            selective: true,
            insertion_order: 42,
            enabled: false,
            position: 'after_char',
            use_regex: true,
            case_sensitive: true,
            character_filter: {
                isExclude: true,
                names: ['alice.png'],
                tags: ['tag-1'],
            },
            extensions: {
                foreign_field: 'kept',
                position: positions.atDepth,
                exclude_recursion: true,
                display_index: 5,
                probability: 50,
                useProbability: true,
                depth: 2,
                selectiveLogic: 1,
                outlet_name: 'outlet-a',
                group: 'g1,g2',
                group_override: true,
                group_weight: 150,
                prevent_recursion: true,
                delay_until_recursion: 2,
                scan_depth: 7,
                match_whole_words: true,
                use_group_scoring: true,
                case_sensitive: true,
                automation_id: 'auto-1',
                role: 2,
                vectorized: true,
                sticky: 3,
                cooldown: 4,
                delay: 5,
                match_persona_description: true,
                match_character_description: true,
                match_character_personality: true,
                match_character_depth_prompt: true,
                match_scenario: true,
                match_creator_notes: true,
                triggers: ['normal'],
                ignore_budget: true,
                agent_blacklisted: true,
            },
        });
    });

    test('normalizes a legacy string position to before_char with a numeric extension position', () => {
        const record = serializeWorldInfoEntry({ uid: 0, position: '0' }, positions);
        expect(record.position).toBe('before_char');
        expect(record.extensions.position).toBe(0);
    });

    test('serializes plain keys without regex mode', () => {
        const record = serializeWorldInfoEntry({ uid: 1, key: ['alpha'], keysecondary: ['beta'] }, positions);
        expect(record.keys).toEqual(['alpha']);
        expect(record.secondary_keys).toEqual(['beta']);
        expect(record.use_regex).toBe(false);
    });

    test('preserves unknown source metadata while replacing stale native fields', () => {
        const originalEntry = {
            id: 2,
            comment: 'Stale comment',
            character_filter: { isExclude: true, names: ['stale.png'], tags: [] },
            foreign_top_level: 'kept',
            extensions: {
                display_index: 1,
                foreign_extension: 'kept',
            },
        };
        const entry = {
            uid: 9,
            comment: 'Current comment',
            displayIndex: 12,
            characterFilter: { isExclude: false, names: ['current.png'], tags: ['tag-2'] },
        };

        expect(serializeWorldInfoEntry(entry, positions, originalEntry)).toMatchObject({
            id: 2,
            comment: 'Current comment',
            character_filter: entry.characterFilter,
            foreign_top_level: 'kept',
            extensions: {
                display_index: 12,
                foreign_extension: 'kept',
            },
        });
    });

    test('does not restore a stale character filter when the native entry has none', () => {
        const record = serializeWorldInfoEntry({ uid: 7 }, positions, {
            character_filter: { isExclude: true, names: ['stale.png'], tags: [] },
        });
        expect(record).not.toHaveProperty('character_filter');
    });

    test('preserves original ID zero and allocates a separate ID for new card records', () => {
        expect(serializeWorldInfoEntry({ uid: 1 }, positions, { id: 0 }).id).toBe(0);
        expect(getFreeCharacterBookEntryId([{ id: 74 }, { id: 0 }])).toBe(1);
        expect(getFreeCharacterBookEntryId([{ id: '0' }, { id: 1 }, { id: 74 }])).toBe(2);
        expect(getFreeCharacterBookEntryId([])).toBe(0);
    });

    test('allocates a card ID past null card records', () => {
        expect(getFreeCharacterBookEntryId([null, { id: 0 }, undefined, 'bad', []])).toBe(1);
    });

    test('applies server-parity defaults for absent fields', () => {
        const record = serializeWorldInfoEntry({ uid: 7 }, positions);
        expect(record).not.toHaveProperty('character_filter');
        expect(record).toMatchObject({
            id: 7,
            keys: [],
            secondary_keys: [],
            comment: '',
            content: '',
            constant: false,
            selective: false,
            insertion_order: 100,
            enabled: true,
            position: 'after_char',
            use_regex: false,
            case_sensitive: null,
        });
        expect(record.extensions).toMatchObject({
            probability: null,
            useProbability: false,
            depth: 4,
            selectiveLogic: 0,
            group_weight: null,
            delay_until_recursion: false,
            sticky: null,
            cooldown: null,
            delay: null,
            triggers: [],
            ignore_budget: false,
            agent_blacklisted: false,
        });
    });
});

describe('card records of imported books', () => {
    test('the map alone finds the record of a mapped UID', () => {
        const book = { originalData: { entries: [{ id: 5 }, null, { id: 1 }] }, originalDataUidMap: { 0: 0, 1: 1, 2: -1 } };
        expect(findCardRecordIndex(book, 0)).toBe(0);
        expect(findCardRecordIndex(book, '0')).toBe(0);
        expect(findCardRecordIndex(book, 1)).toBe(-1);
        expect(findCardRecordIndex(book, 2)).toBe(-1);
    });

    test('the search by card ID skips the records that the map gives to another UID', () => {
        const book = { originalData: { entries: [{ id: 3 }, null, { id: 4 }, { uid: 6 }] }, originalDataUidMap: { 9: 0 } };
        expect(findCardRecordIndex(book, 3)).toBe(-1);
        expect(findCardRecordIndex(book, 4)).toBe(2);
        expect(findCardRecordIndex(book, 6)).toBe(3);
        expect(findCardRecordIndex({ originalData: { entries: [null, { id: 7 }] } }, 7)).toBe(1);
        expect(findCardRecordIndex({ entries: {} }, 0)).toBe(-1);
    });

    test('a repair leaves a book unchanged when each entry has its own record', () => {
        const createRecord = jest.fn();
        const books = [
            { entries: { 0: { uid: 0 }, 1: { uid: 1 } }, originalData: { entries: [{ id: 8 }, { id: 9 }] }, originalDataUidMap: { 0: 1, 1: 0 } },
            { entries: { 0: { uid: 0 }, 1: { uid: 1 } }, originalData: { entries: [{ id: 1 }, { id: 0 }] } },
            { entries: { 0: { uid: 0 } } },
        ];
        for (const book of books) {
            const before = structuredClone(book);
            expect(repairCardRecords(book, createRecord)).toBe(false);
            expect(book).toEqual(before);
        }
        expect(createRecord).not.toHaveBeenCalled();
    });

    test('a repair gives each entry without its own record a new record with a free card ID', () => {
        const kept = { id: 2, content: 'Kept' };
        const orphan = { id: 0, content: 'Deleted entry' };
        const book = {
            entries: {
                0: { uid: 0, content: 'Mapped to null' },
                1: { uid: 1, content: 'Kept' },
                2: { uid: 2, content: 'Shares a slot' },
                3: { uid: 3, content: 'Unmapped' },
                4: { uid: 4, content: 'Mapped to -1' },
            },
            originalData: { entries: [null, kept, orphan, null] },
            originalDataUidMap: { 0: 0, 1: 1, 2: 1, 4: -1, 7: 3 },
        };
        expect(repairCardRecords(book, (entry, id) => ({ id, content: entry.content }))).toBe(true);
        expect(book.originalData.entries[0]).toBe(kept);
        expect(book.originalData.entries[1]).toBe(orphan);
        expect(book.originalData.entries.slice(2)).toEqual([
            { id: 1, content: 'Mapped to null' },
            { id: 3, content: 'Shares a slot' },
            { id: 4, content: 'Unmapped' },
            { id: 5, content: 'Mapped to -1' },
        ]);
        expect(book.originalDataUidMap).toEqual({ 1: 0, 0: 2, 2: 3, 3: 4, 4: 5 });
    });

    test('a repair drops holes, and an entry that no record can be made from keeps none', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const records = [{ id: 0 }];
        records[2] = { id: 1 };
        const book = {
            entries: { 0: { uid: 0 }, 1: { uid: 1 }, 2: { uid: 2, key: 'not a list' }, 3: { uid: 3 } },
            originalData: { entries: records },
        };
        const createRecord = (entry, id) => {
            if (!Array.isArray(entry.key ?? [])) throw new TypeError('key is not a list');
            return { id };
        };
        expect(repairCardRecords(book, createRecord)).toBe(true);
        expect(book.originalData.entries).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }]);
        expect(book.originalDataUidMap).toEqual({ 0: 0, 1: 1, 2: -1, 3: 2 });
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();

        const holeRecords = [{ id: 0 }];
        holeRecords[2] = { id: 1 };
        const holeOnly = { entries: { 0: { uid: 0 }, 1: { uid: 1 } }, originalData: { entries: holeRecords } };
        expect(repairCardRecords(holeOnly, createRecord)).toBe(true);
        expect(holeOnly.originalData.entries).toEqual([{ id: 0 }, { id: 1 }]);
    });

    test('a malformed entry keeps a -1 mapping after failed repair and cannot hijack or export a deleted orphan record', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const book = {
            entries: {
                0: { uid: 0, key: ['a'], content: 'Good' },
                1: { uid: 1, key: 'not-a-list', content: 'Malformed' },
            },
            originalData: {
                entries: [null, { id: 10, content: 'Good' }, { id: 1, content: 'Deleted entry' }],
            },
            originalDataUidMap: { 0: 1, 1: 0 },
        };
        try {
            expect(repairCardRecords(book, (entry, id) => serializeWorldInfoEntry(entry, WORLD_INFO_POSITIONS, { id }))).toBe(true);
            expect(book.originalDataUidMap).toEqual({ 0: 0, 1: -1 });
            expect(findCardRecordIndex(book, 1)).toBe(-1);
            expect(buildCardEntries(book, WORLD_INFO_POSITIONS).map(entry => [entry.id, entry.content])).toEqual([[10, 'Good']]);
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });

    test('buildCardEntries preserves legacy uid-only record IDs and tri-state useGroupScoring null', () => {
        const book = {
            entries: {
                0: { uid: 0, key: ['a'], content: 'First', useGroupScoring: null },
                1: { uid: 1, key: ['b'], content: 'Second', useGroupScoring: false },
            },
            originalData: {
                entries: [{ uid: 5, content: 'Old first' }, { id: 0, content: 'Old second' }],
            },
            originalDataUidMap: { 0: 0, 1: 1 },
        };
        const entries = buildCardEntries(book, WORLD_INFO_POSITIONS);
        expect(entries.map(entry => entry.id)).toEqual([5, 0]);
        expect(entries[0].extensions.use_group_scoring).toBeNull();
        expect(entries[1].extensions.use_group_scoring).toBe(false);
    });

    test('a repair handles an own __proto__ entry key without losing its mapping or polluting prototypes', () => {
        const book = JSON.parse('{"entries":{"__proto__":{"uid":"__proto__","key":["a"],"content":"X"}},"originalData":{"entries":[null]}}');
        const createRecord = (entry, id) => serializeWorldInfoEntry(entry, WORLD_INFO_POSITIONS, { id });
        expect(repairCardRecords(book, createRecord)).toBe(true);
        expect(Object.hasOwn(book.originalDataUidMap, '__proto__')).toBe(true);
        expect(Object.getPrototypeOf(book.originalDataUidMap)).toBe(Object.prototype);
        expect(repairCardRecords(book, createRecord)).toBe(false);
        expect(book.originalData.entries).toHaveLength(1);
    });

    test('the card entries take the current fields of each entry over its record, in record order, without records that no entry owns', () => {
        const book = {
            entries: { 0: { uid: 0, key: ['a'], content: 'New text' }, 1: { uid: 1, key: ['b'], content: 'Second' } },
            originalData: { entries: [{ id: 5, content: 'Second, old', only: 'card' }, { id: 6, content: 'Deleted' }, { id: 7, content: 'Old text' }] },
            originalDataUidMap: { 0: 2, 1: 0 },
        };
        const entries = buildCardEntries(book, WORLD_INFO_POSITIONS);
        expect(entries.map(entry => [entry.id, entry.content, entry.keys])).toEqual([[5, 'Second', ['b']], [7, 'New text', ['a']]]);
        expect(entries[0].only).toBe('card');
        expect(book.originalData.entries[2].content).toBe('Old text');
        expect(buildCardEntries({ originalData: { entries: [{ id: 1 }, null] } }, WORLD_INFO_POSITIONS)).toEqual([{ id: 1 }]);
    });

    test('an entry that cannot be written over its record goes into the card as its record was', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const book = { entries: { 0: { uid: 0, key: 'not a list' } }, originalData: { entries: [{ id: 3, content: 'Kept' }] }, originalDataUidMap: { 0: 0 } };
        expect(buildCardEntries(book, WORLD_INFO_POSITIONS)).toEqual([{ id: 3, content: 'Kept' }]);
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    test('a repair of a book without a map matches each UID to its card ID in one pass', () => {
        const size = 20000;
        const entries = Object.fromEntries(Array.from({ length: size }, (_, uid) => [uid, { uid }]));
        const book = { entries, originalData: { entries: Array.from({ length: size }, (_, uid) => ({ id: size - 1 - uid })) } };
        const started = performance.now();
        expect(repairCardRecords(book, () => ({}))).toBe(false);
        expect(performance.now() - started).toBeLessThan(1000);
    });
});

describe('convertCharacterBook', () => {
    const originalWorkingDirectory = process.cwd();
    const diskCacheEnvironmentKey = 'SILLYTAVERN_PERFORMANCE_USEDISKCACHE';
    const originalDiskCacheSetting = process.env[diskCacheEnvironmentKey];
    let worldInfo;
    let baseUrl;
    let directories;
    let server;
    let tempRoot;

    beforeAll(async () => {
        const loaded = await importWorldInfoModule();
        worldInfo = loaded.worldInfo;

        process.env[diskCacheEnvironmentKey] = 'false';
        process.chdir(repoRoot);
        const { setConfigFilePath } = await import('../../../src/util.js');
        setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
        const { router: charactersRouter } = await import('../../../src/endpoints/characters.js');

        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'wi-character-book-test' },
                directories,
            };
            next();
        });
        app.use('/api/characters', charactersRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-wi-charbook-'));
        directories = {
            root: tempRoot,
            backups: path.join(tempRoot, 'backups'),
            chats: path.join(tempRoot, 'chats'),
            characters: path.join(tempRoot, 'characters'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            worlds: path.join(tempRoot, 'worlds'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    afterAll(async () => {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
        }
        if (originalDiskCacheSetting === undefined) {
            delete process.env[diskCacheEnvironmentKey];
        } else {
            process.env[diskCacheEnvironmentKey] = originalDiskCacheSetting;
        }
        process.chdir(originalWorkingDirectory);
    });

    async function embedNativeBookInCard(bookName, bookData) {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        fs.writeFileSync(path.join(directories.worlds, `${bookName}.json`), JSON.stringify(bookData));
        const createRes = await fetch(`${baseUrl}/api/characters/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ch_name: 'Alice', file_name: 'Alice' }),
        });
        expect(createRes.status).toBe(200);
        const getRes = await fetch(`${baseUrl}/api/characters/get`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ avatar_url: 'Alice.png' }),
        });
        const character = await getRes.json();
        const editRes = await fetch(`${baseUrl}/api/characters/edit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                avatar_url: 'Alice.png',
                ch_name: character.name,
                description: character.description,
                personality: character.personality,
                scenario: character.scenario,
                first_mes: character.first_mes,
                mes_example: character.mes_example,
                creator_notes: character.data.creator_notes,
                system_prompt: character.data.system_prompt,
                post_history_instructions: character.data.post_history_instructions,
                creator: character.data.creator,
                character_version: character.data.character_version,
                alternate_greetings: character.data.alternate_greetings,
                tags: character.tags.join(','),
                talkativeness: character.talkativeness,
                fav: String(character.fav),
                world: bookName,
                depth_prompt_prompt: character.data.extensions.depth_prompt.prompt,
                depth_prompt_depth: character.data.extensions.depth_prompt.depth,
                depth_prompt_role: character.data.extensions.depth_prompt.role,
                chat: character.chat,
                create_date: character.create_date,
                json_data: character.json_data,
            }),
        });
        expect(editRes.status).toBe(200);
        const png = fs.readFileSync(path.join(directories.characters, 'Alice.png'));
        const ccv3Chunk = extract(new Uint8Array(png))
            .filter(chunk => chunk.name === 'tEXt')
            .map(chunk => PNGtext.decode(chunk.data))
            .find(chunk => chunk.keyword.toLowerCase() === 'ccv3');
        const decoded = JSON.parse(Buffer.from(ccv3Chunk.text, 'base64').toString('utf8'));
        return decoded.data.character_book;
    }

    test('maps CharacterBook filters to native entries', () => {
        const characterFilter = { isExclude: true, names: ['Alice'], tags: ['tag'] };
        const result = worldInfo.convertCharacterBook({ entries: [{ id: 74, content: 'Entry', character_filter: characterFilter }] });
        expect(result.entries[0].characterFilter).toEqual(characterFilter);
    });

    test('keeps the current CharacterBook filter array unchanged in both directions', () => {
        const characterFilter = [
            { type: 'character', name: 'Alice', state: 'oneOf' },
            { type: 'tag', name: 'tag', state: 'required' },
            { type: 'persona', name: 'me.png', state: 'excluded' },
            { type: 'extension-kind', name: 'future', state: 'custom' },
        ];
        const result = worldInfo.convertCharacterBook({ entries: [{ id: 74, content: 'Entry', character_filter: characterFilter }] });
        expect(result.entries[0].characterFilter).toEqual(characterFilter);
        expect(result.originalData.entries[0].character_filter).toEqual(characterFilter);
        result.entries[0].characterFilter[0].state = 'required';
        worldInfo.syncWIOriginalDataEntry(result, 0);
        expect(result.originalData.entries[0].character_filter).toEqual(result.entries[0].characterFilter);
    });

    test('real import, resync, create, duplicate and cross-book append keep distinct original card IDs', async () => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const native = worldInfo.convertCharacterBook({ entries: [
            { id: 74, content: 'First', foreign: 'kept', extensions: { foreign: { retained: true } } },
            { id: 0, content: 'Second', extensions: {} },
        ] });
        native.entries[0].content = 'Edited';
        worldInfo.syncWIOriginalDataEntry(native, 0);
        worldInfo.syncWIOriginalDataEntry(native, 1);
        expect(native.originalData.entries.map(entry => entry.id)).toEqual([74, 0]);
        expect(native.originalData.entries[0]).toMatchObject({ content: 'Edited', foreign: 'kept' });

        const created = worldInfo.createWorldInfoEntry('Book', native);
        const duplicated = worldInfo.duplicateWorldInfoEntry(native, 0);
        worldInfo.syncWIOriginalDataEntry(native, duplicated.uid);
        expect(native.originalData.entries.map(entry => entry.id)).toEqual([74, 0, 1, 2]);
        expect(native.originalData.entries[native.originalDataUidMap[created.uid]].id).toBe(1);
        expect(native.originalData.entries[native.originalDataUidMap[duplicated.uid]]).toMatchObject({
            id: 2, foreign: 'kept', extensions: { foreign: { retained: true } },
        });

        const destination = worldInfo.convertCharacterBook({ entries: [{ id: 74, content: 'Destination' }, { id: 0, content: 'Other' }] });
        const books = new Map([
            ['Source', structuredClone(native)],
            ['Destination', structuredClone(destination)],
        ]);
        const origFetch = globalThis.fetch;
        globalThis.fetch = jest.fn(async (url, init) => {
            const body = JSON.parse(init.body);
            if (url === '/api/worldinfo/get') {
                return { ok: books.has(body.name), json: async () => structuredClone(books.get(body.name)) };
            }
            if (url === '/api/worldinfo/edit') {
                books.set(body.name, structuredClone(body.data));
                return { ok: true, json: async () => ({ name: body.name }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });
        try {
            worldInfo.worldInfoCache.clear();
            worldInfo.setWorldInfoSettings({}, { world_names: ['Source', 'Destination'] });
            await expect(worldInfo.moveWorldInfoEntry('Source', 'Destination', 0, { deleteOriginal: false })).resolves.toBe(true);
            const updatedDest = books.get('Destination');
            expect(updatedDest.originalData.entries.map(entry => entry.id)).toEqual([74, 0, 1]);
            expect(updatedDest.originalData.entries[2]).toMatchObject({ foreign: 'kept', extensions: { foreign: { retained: true } } });
            expect(books.get('Source').originalData.entries[0].id).toBe(74);
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    test('native book to card to native roundtrip keeps layout and entry node IDs through UID renumbering', async () => {
        const extensions = { foreign: { nested: ['kept'] }, sillybunny_pathfinder: { version: 1, tree: { id: 'root', children: [{ id: 'place' }] } } };
        const native = {
            extensions,
            entries: {
                7: { uid: 7, displayIndex: 1, content: 'Second', extensions: { foreign: 'seven', sillybunny_pathfinder: { version: 1, nodeId: 'place' } } },
                42: { uid: 42, displayIndex: 0, content: 'First', extensions: { foreign: 'forty-two', sillybunny_pathfinder: { version: 1, nodeId: 'root' } } },
            },
        };
        const card = await embedNativeBookInCard('Lore', native);
        const restored = worldInfo.convertCharacterBook(card);

        expect(card.entries.map(entry => entry.id)).toEqual([42, 7]);
        expect(restored.extensions).toEqual(extensions);
        expect(restored.originalData.extensions).toEqual(extensions);
        expect(restored.originalDataUidMap).toEqual({ 0: 0, 1: 1 });
        expect(restored.entries[0]).toMatchObject({ uid: 0, content: 'First', extensions: native.entries[42].extensions });
        expect(restored.entries[1]).toMatchObject({ uid: 1, content: 'Second', extensions: native.entries[7].extensions });
        expect(native).not.toHaveProperty('originalData');
        card.extensions.foreign.nested.push('card-only');
        expect(native.extensions.foreign.nested).toEqual(['kept']);
        expect(restored.extensions.foreign.nested).toEqual(['kept']);
    });

    test('imported books preserve foreign book and entry metadata alongside Pathfinder metadata', () => {
        const card = {
            name: 'Imported', foreign: 'original book metadata',
            extensions: { foreign: 'book extension', sillybunny_pathfinder: { version: 1, tree: { id: 'root' } } },
            entries: [{ id: 91, content: 'Imported entry', foreign: 'original entry metadata', extensions: { foreign: 'entry extension', sillybunny_pathfinder: { version: 1, nodeId: 'root' } } }],
        };
        const native = worldInfo.convertCharacterBook(card);
        const exported = structuredClone(native.originalData);
        const restored = worldInfo.convertCharacterBook(exported);
        expect(exported).toEqual(card);
        expect(restored.extensions).toEqual(card.extensions);
        expect(restored.entries[0]).toMatchObject({ uid: 0, extensions: card.entries[0].extensions });
        expect(restored.originalData.entries[0]).toMatchObject({ id: 91, foreign: 'original entry metadata' });
    });

    test('a card holds each native entry of its imported lorebook with its current fields, and no deleted entry', async () => {
        const record = { id: 74, keys: ['place'], content: 'Old text', foreign: 'card only', extensions: { foreign: 'kept' } };
        const imported = {
            entries: {
                0: { uid: 0, key: ['place'], content: 'A place', useGroupScoring: null },
                1: { uid: 1, key: [], content: 'Lost record' },
                2: { uid: 2, key: ['new'], content: 'Never recorded' },
            },
            originalData: { entries: [null, record, { id: 99, content: 'Deleted entry' }, null], extensions: {} },
            originalDataUidMap: { 0: 1, 1: 0 },
        };
        const card = await embedNativeBookInCard('Lore', imported);
        expect(card.entries).toEqual([
            expect.objectContaining({ id: 74, keys: ['place'], content: 'A place', foreign: 'card only', extensions: expect.objectContaining({ foreign: 'kept', use_group_scoring: null }) }),
            expect.objectContaining({ id: 0, keys: [], content: 'Lost record' }),
            expect.objectContaining({ id: 1, keys: ['new'], content: 'Never recorded' }),
        ]);
        expect(JSON.parse(fs.readFileSync(path.join(directories.worlds, 'Lore.json'), 'utf8'))).toEqual(imported);

        const repairedInBrowser = structuredClone(imported);
        repairCardRecords(repairedInBrowser, (entry, id) => serializeWorldInfoEntry(entry, worldInfo.world_info_position, { id }));
        expect(card.entries).toEqual(buildCardEntries(repairedInBrowser, worldInfo.world_info_position));
        expect(WORLD_INFO_POSITIONS).toEqual(worldInfo.world_info_position);
        const restored = worldInfo.convertCharacterBook(card);
        expect(Object.values(restored.entries).map(entry => entry.content)).toEqual(['A place', 'Lost record', 'Never recorded']);
        expect(restored.entries[0].useGroupScoring).toBeNull();
    });

    test('an import skips the null records of a card lorebook', () => {
        const card = { entries: [null, { id: 5, keys: ['a'], content: 'A' }, null, { id: 9, keys: ['b'], content: 'B' }], extensions: {} };
        const cardBefore = structuredClone(card);
        const result = worldInfo.convertCharacterBook(card);
        expect(Object.values(result.entries).map(entry => [entry.uid, entry.content])).toEqual([[0, 'A'], [1, 'B']]);
        expect(result.originalData.entries.map(entry => entry.id)).toEqual([5, 9]);
        expect(result.originalDataUidMap).toEqual({ 0: 0, 1: 1 });
        expect(card).toEqual(cardBefore);
    });

    test('native book without extensions exports empty extensions on the card', async () => {
        const card = await embedNativeBookInCard('EmptyLore', { entries: {} });
        expect(card.extensions).toEqual({});
    });
});
