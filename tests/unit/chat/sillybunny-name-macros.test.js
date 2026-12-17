/* eslint-disable playwright/no-standalone-expect -- Jest contracts for a module. */
import { readFileSync } from 'node:fs';

import { describe, expect, test } from '@jest/globals';

import { read as readCardMetadata } from '../../../src/character-card-parser.js';
import { substituteNameMacros } from '../../../public/scripts/sillybunny-name-macros.js';

const names = { char: 'Assistant Reisen', user: 'Test User' };

describe('substituteNameMacros', () => {
    test('puts the character and the user into their macros, whatever the case and the spaces', () => {
        expect(substituteNameMacros('{{char}} greets {{USER}}, and {{ Char }} waves.', names)).toBe('Assistant Reisen greets Test User, and Assistant Reisen waves.');
    });

    test('puts them into the older angle forms too', () => {
        expect(substituteNameMacros('<BOT> and <CHAR> greet <USER>.', names)).toBe('Assistant Reisen and Assistant Reisen greet Test User.');
    });

    test('leaves every other macro as written, so a macro with an effect does not run in a list', () => {
        const text = '{{setvar::a::1}}{{random::x::y}}{{getvar::a}} <b>bold</b>';

        expect(substituteNameMacros(text, names)).toBe(text);
    });

    test('returns a text without a macro as it is', () => {
        expect(substituteNameMacros('A plain note.', names)).toBe('A plain note.');
        expect(substituteNameMacros('', names)).toBe('');
    });

    test('does not read a name that holds a macro or a replacement pattern as one', () => {
        expect(substituteNameMacros('{{char}} and {{user}}', { char: '$& {{user}}', user: '$1' })).toBe('$& {{user}} and $1');
    });

    test.each(['default_AssistantReisen', 'default_AssistantTewi'])('makes the creator notes of the bundled card %s name the card where the lorebook is announced', (fileName) => {
        const { data } = JSON.parse(readCardMetadata(readFileSync(new URL(`../../../default/content/${fileName}.png`, import.meta.url))));
        const notes = substituteNameMacros(data.creator_notes, { char: data.name, user: 'Test User' });

        expect(notes).toContain(`${data.name} comes bundled with a SillyBunny lexicon lorebook`);
        expect(notes).not.toContain('{{');
    });
});
