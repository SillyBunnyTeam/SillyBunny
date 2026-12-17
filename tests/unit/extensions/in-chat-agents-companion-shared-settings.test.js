/* eslint-disable playwright/no-standalone-expect -- Jest unit contracts do not use a browser. */
import { describe, expect, test } from '@jest/globals';
import {
    DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE,
    getActiveChatroomCharacterAvatarKeys,
    getChatroomCustomStylesSetting,
    getDirectorCustomVoicesSetting,
    normalizeChatroomCustomStyleName,
    normalizeChatroomExtraCharacterAvatars,
    normalizeChatroomStyle,
    normalizeDirectorCommentaryVoice,
    normalizeDirectorCustomVoiceName,
    parseChatroomCustomStyles,
    parseDirectorCustomVoices,
} from '../../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';

describe('chatroom style settings', () => {
    test('a known style is lower-cased and trimmed, an unknown one falls back to mixed', () => {
        expect(normalizeChatroomStyle('  Reddit ')).toBe('reddit');
        expect(normalizeChatroomStyle('thread-board/4chan')).toBe('thread-board/4chan');
        expect(normalizeChatroomStyle('custom')).toBe('custom');
        expect(normalizeChatroomStyle('nope')).toBe('mixed');
        expect(normalizeChatroomStyle()).toBe('mixed');
        expect(normalizeChatroomStyle(null)).toBe('mixed');
    });

    test('custom styles parse as one "Name: prompt" line each', () => {
        const parsed = parseChatroomCustomStyles('  Noir : Dark and wet.  \r\n\r\nPulp: Fast.\rno separator\n: no name\nEmpty:   ');
        expect(parsed).toEqual([
            { name: 'Noir', prompt: 'Dark and wet.' },
            { name: 'Pulp', prompt: 'Fast.' },
        ]);
    });

    test('a repeated name is dropped without regard to case', () => {
        expect(parseChatroomCustomStyles('Noir: One\nNOIR: Two\nnoir: Three')).toEqual([{ name: 'Noir', prompt: 'One' }]);
    });

    test('the name limit is 80 characters and the prompt limit is 2000', () => {
        const [style] = parseChatroomCustomStyles(`${'n'.repeat(120)}: ${'p'.repeat(3000)}`);
        expect(style.name).toHaveLength(80);
        expect(style.prompt).toHaveLength(2000);
        expect(normalizeChatroomCustomStyleName(`  ${'x'.repeat(100)}  `)).toBe('x'.repeat(80));
    });

    test('the whole list is cut at 6000 characters before it is parsed', () => {
        const lines = Array.from({ length: 400 }, (_, index) => `Style${index}: ${'p'.repeat(30)}`).join('\n');
        const setting = getChatroomCustomStylesSetting({ chatroomCustomStyles: lines });
        expect(setting).toHaveLength(6000);
        expect(parseChatroomCustomStyles(lines).length).toBeLessThan(400);
    });

    test('the setting falls back to the legacy single custom style', () => {
        expect(getChatroomCustomStylesSetting({ chatroomCustomStyle: '  Gritty  ' })).toBe('Custom: Gritty');
        expect(getChatroomCustomStylesSetting({ chatroomCustomStyles: 'A: b', chatroomCustomStyle: 'Gritty' })).toBe('A: b');
        expect(getChatroomCustomStylesSetting({ chatroomCustomStyles: '  \n ', chatroomCustomStyle: ' ' })).toBe('');
        expect(getChatroomCustomStylesSetting()).toBe('');
    });
});

describe('chatroom extra character avatars', () => {
    test('an array and a comma or line list give the same trimmed, de-duplicated result', () => {
        expect(normalizeChatroomExtraCharacterAvatars(' a.png , B.png\nb.PNG,,c.png ')).toEqual(['a.png', 'B.png', 'c.png']);
        expect(normalizeChatroomExtraCharacterAvatars([' a.png ', 'A.PNG', '', null, 'c.png'])).toEqual(['a.png', 'c.png']);
        expect(normalizeChatroomExtraCharacterAvatars()).toEqual([]);
    });

    test('at most 12 avatars of 256 characters are kept', () => {
        const many = Array.from({ length: 20 }, (_, index) => `avatar-${index}.png`);
        expect(normalizeChatroomExtraCharacterAvatars(many)).toEqual(many.slice(0, 12));
        expect(normalizeChatroomExtraCharacterAvatars(['x'.repeat(400)])[0]).toHaveLength(256);
    });

    test('the active avatars of a single chat are its character, lower-cased', () => {
        const context = { characterId: '1', characters: [{ avatar: 'Zero.png' }, { avatar: ' One.PNG ' }] };
        expect([...getActiveChatroomCharacterAvatarKeys(context)]).toEqual(['one.png']);
        expect([...getActiveChatroomCharacterAvatarKeys({ characterId: 7, characters: [] })]).toEqual([]);
        expect([...getActiveChatroomCharacterAvatarKeys(undefined)]).toEqual([]);
    });

    test('the active avatars of a group chat are the members of that group', () => {
        const context = {
            groupId: 'g2',
            characters: [{ avatar: 'a.png' }],
            groups: [{ id: 'g1', members: ['x.png'] }, { id: 'g2', members: [' B.png ', '', 'c.png'] }],
        };
        expect([...getActiveChatroomCharacterAvatarKeys(context)]).toEqual(['b.png', 'c.png']);
        expect([...getActiveChatroomCharacterAvatarKeys({ groupId: 'gone', groups: [] })]).toEqual([]);
    });
});

describe('director commentary voice settings', () => {
    test('a known voice is lower-cased and trimmed, an unknown one falls back to active', () => {
        expect(normalizeDirectorCommentaryVoice(' Cruel-Realism ')).toBe('cruel-realism');
        expect(normalizeDirectorCommentaryVoice(DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE)).toBe('custom');
        expect(normalizeDirectorCommentaryVoice('randomised')).toBe('randomised');
        expect(normalizeDirectorCommentaryVoice('nope')).toBe('active');
        expect(normalizeDirectorCommentaryVoice()).toBe('active');
    });

    test('custom voices parse as one "Name: prompt" line each, without repeated names', () => {
        expect(parseDirectorCustomVoices(' Dry : Quiet.\r\nWry: Loud.\nDRY: Again\nbad line\n:x')).toEqual([
            { name: 'Dry', prompt: 'Quiet.' },
            { name: 'Wry', prompt: 'Loud.' },
        ]);
    });

    test('the name limit is 80 characters and the prompt limit is 2000', () => {
        const [voice] = parseDirectorCustomVoices(`${'n'.repeat(120)}: ${'p'.repeat(3000)}`);
        expect(voice.name).toHaveLength(80);
        expect(voice.prompt).toHaveLength(2000);
        expect(normalizeDirectorCustomVoiceName(`  ${'x'.repeat(100)}  `)).toBe('x'.repeat(80));
    });

    test('the whole list is cut at 6000 characters and the setting falls back to the legacy voice', () => {
        const lines = Array.from({ length: 400 }, (_, index) => `Voice${index}: ${'p'.repeat(30)}`).join('\n');
        expect(getDirectorCustomVoicesSetting({ directorCommentaryCustomVoices: lines })).toHaveLength(6000);
        expect(getDirectorCustomVoicesSetting({ directorCommentaryCustomVoice: ' Gentle ' })).toBe('Custom: Gentle');
        expect(getDirectorCustomVoicesSetting({ directorCommentaryCustomVoices: 'A: b', directorCommentaryCustomVoice: 'Gentle' })).toBe('A: b');
        expect(getDirectorCustomVoicesSetting()).toBe('');
    });
});
