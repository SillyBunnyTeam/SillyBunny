import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { filterNameLabel, filterNameValue, filterTargets } from '../../../public/scripts/sillybunny-world-info-filter-names.js';
import { createHarness } from '../../support/util/world-info-harness.js';

const context = {
    characters: [
        { name: 'Alice', avatar: 'Alice.png' },
        { name: 'alice', avatar: 'Alice_2.png' },
        { name: 'Bob', avatar: 'bob-card.webp' },
        { name: 'No Avatar' },
    ],
    tags: [{ id: '1700000000001', name: 'Fantasy' }, { id: '1700000000002', name: 'Dark Fantasy' }],
    powerUserSettings: { personas: { 'user-default.png': 'User', 'persona-2.png': 'Reisen' } },
};

describe('the names of character filter items', () => {
    test('each item stores what the scan compares: a character\'s avatar file without its extension, a tag\'s ID, a persona\'s avatar ID', () => {
        expect(filterTargets('character', context).map(({ value, label }) => [value, label])).toEqual(expect.arrayContaining([
            ['Alice', 'Alice (Alice)'], ['Alice_2', 'alice (Alice_2)'], ['bob-card', 'Bob'], ['No Avatar', 'No Avatar'],
        ]));
        expect(filterTargets('tag', context).map(({ value, label }) => [value, label])).toEqual([['1700000000002', 'Dark Fantasy'], ['1700000000001', 'Fantasy']]);
        expect(filterTargets('persona', context).map(({ value, label }) => [value, label])).toEqual([['persona-2.png', 'Reisen'], ['user-default.png', 'User']]);
    });

    test('an unknown type and damaged lists have no names', () => {
        expect(filterTargets('future-type', context)).toEqual([]);
        expect(filterTargets('persona', { powerUserSettings: { personas: null } })).toEqual([]);
        expect(filterTargets('tag', {})).toEqual([]);
        expect(filterTargets('character', undefined)).toEqual([]);
    });

    test('a typed name of one item, in any case, is stored as its value, and the value shows as that name', () => {
        const tags = filterTargets('tag', context);
        expect(filterNameValue('fantasy', tags)).toBe('1700000000001');
        expect(filterNameLabel('1700000000001', tags)).toBe('Fantasy');
        const personas = filterTargets('persona', context);
        expect(filterNameValue(' REISEN ', personas)).toBe('persona-2.png');
        expect(filterNameLabel('persona-2.png', personas)).toBe('Reisen');
        const characters = filterTargets('character', context);
        expect(filterNameValue('bob', characters)).toBe('bob-card');
        expect(filterNameLabel('bob-card', characters)).toBe('Bob');
    });

    test('two characters of one name stay apart: the name alone is stored as typed, the label with the file name names one', () => {
        const characters = filterTargets('character', context);
        expect(filterNameValue('ALICE', characters)).toBe('ALICE');
        expect(filterNameValue('alice (alice_2)', characters)).toBe('Alice_2');
        expect(filterNameLabel('Alice_2', characters)).toBe('alice (Alice_2)');
    });

    test('anything else is stored as typed, and a value that no longer exists shows as it is', () => {
        const tags = filterTargets('tag', context);
        expect(filterNameValue('Fant', tags)).toBe('Fant');
        expect(filterNameValue('   ', tags)).toBe('');
        expect(filterNameLabel('1699999999999', tags)).toBe('1699999999999');
        expect(filterNameLabel('', tags)).toBe('');
    });
});

describe('a scan of items named as the editor names them', () => {
    beforeEach(() => {
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('matches the active character, its tag and the persona, in each state, and nothing of another', async () => {
        // The harness chat is with Bram, under the persona default-user.png. The avatar files differ from the names, so a name
        // stored as typed would match nothing.
        const names = {
            characters: [{ name: 'Aster', avatar: 'aster-card.png' }, { name: 'Bram', avatar: 'bram-v2.png' }],
            tags: [{ id: 'tag-bram', name: 'Night Owl' }, { id: 'tag-day', name: 'Early Bird' }],
            powerUserSettings: { personas: { 'default-user.png': 'Roleplay User', 'other.png': 'Someone Else' } },
        };
        const typed = { character: ['bram', 'aster'], tag: ['night owl', 'early bird'], persona: ['roleplay user', 'someone else'] };
        const entries = {};
        const expected = [];
        let uid = 0;
        for (const [type, [matching, other]] of Object.entries(typed)) {
            for (const [name, matches] of [[matching, true], [other, false]]) {
                for (const state of ['oneOf', 'required', 'excluded']) {
                    uid++;
                    const value = filterNameValue(name, filterTargets(type, names));
                    entries[uid] = { uid, key: ['star'], keysecondary: [], content: `${type} ${name} ${state}`, position: 0, order: 100, characterFilter: [{ type, name: value, state }] };
                    if (matches === (state !== 'excluded')) expected.push(uid);
                }
            }
        }
        const harness = await createHarness({
            books: { 'Filter Book': { entries } },
            selectedWorldInfo: ['Filter Book'],
            charLore: [],
            state: { this_chid: 1, name2: 'Bram', characters: [...names.characters], tagMap: { 'aster-card.png': [], 'bram-v2.png': ['tag-bram'] } },
            fresh: true,
        });
        const result = await harness.checkWorldInfo(['Roleplay User: A star.'], 8000, true, harness.defaultGlobalScanData);
        expect([...result.allActivatedEntries.values()].map(entry => entry.uid).sort((first, second) => first - second)).toEqual(expected);
    });
});
