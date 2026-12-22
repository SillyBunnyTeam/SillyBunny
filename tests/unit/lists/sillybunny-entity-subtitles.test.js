import { describe, expect, test } from '@jest/globals';
import { characterSubtitle, groupMemberSubtitle, personaSubtitle } from '../../../public/scripts/sillybunny-entity-subtitles.js';

describe('entity subtitles', () => {
    test('personas use the title, otherwise just the first line, without skipping a blank line', () => {
        expect(personaSubtitle({ title: 'Navigator', description: 'Captain' })).toBe('Navigator');
        expect(personaSubtitle({ title: '', description: 'Pilot\nMore' })).toBe('Pilot');
        expect(personaSubtitle({ description: 'Captain\r\nMore' })).toBe('Captain');
        expect(personaSubtitle({ description: '\nMore' })).toBe('');
        expect(personaSubtitle()).toBe('');
    });

    test('restored personas with non-string fields still have text subtitles', () => {
        expect(personaSubtitle({ description: ['Pilot\nMore'] })).toBe('Pilot');
        expect(personaSubtitle({ title: 42, description: 'Pilot' })).toBe('42');
        expect(personaSubtitle({ title: null, description: null })).toBe('');
    });

    test('character subtitles use the configured auxiliary field and preview the creator notes with only name macros expanded', () => {
        const row = { name: 'Alice', characterVersion: 'v2', auxFieldValue: 'By Bob', creatorNotes: '{{char}} and <USER> {{random}}' };
        expect(characterSubtitle(row, 'Sam')).toBe('By Bob · Alice and Sam {{random}}');
        expect(characterSubtitle({ characterVersion: 'v2' })).toBe('v2');
        expect(characterSubtitle({ creatorNotes: 'n'.repeat(400) })).toBe('n'.repeat(320));
        expect(characterSubtitle({ creatorNotes: '', description: 'Not creator notes' })).toBe('');
        expect(characterSubtitle({})).toBe('');
    });

    test('groups show the member names, not the count', () => {
        expect(groupMemberSubtitle({ memberNamesText: 'Alice, Bob', memberCount: 2 })).toBe('Alice, Bob');
        expect(groupMemberSubtitle({ memberNamesText: 'n'.repeat(400) })).toBe('n'.repeat(320));
        expect(groupMemberSubtitle({ memberCount: 0 })).toBe('');
    });
});
