/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

let activeScript = null;

afterEach(() => {
    activeScript?.cleanup();
    activeScript = null;
});

describe('public/script.js author\'s note persona prompt wiring', () => {
    test('hands the persona description at the top of the note to the Author\'s Note module without writing note_* keys to chat_metadata', async () => {
        const setNotePersonaDescription = jest.fn();
        const loaded = await importScriptModule({
            mocks: {
                'scripts/authors-note.js': {
                    NOTE_MODULE_NAME: 'note',
                    getAuthorsNoteDepth: jest.fn(() => 7),
                    getAuthorsNotePosition: jest.fn(() => 2),
                    getAuthorsNoteRole: jest.fn(() => 1),
                    initAuthorsNote: jest.fn(),
                    setFloatingPrompt: jest.fn(),
                    setNoteWorldInfo: jest.fn(),
                    setNotePersonaDescription,
                    shouldWIAddPrompt: true,
                },
            },
        });
        activeScript = loaded;

        const { script, state } = loaded;
        const PERSONA_POSITION_TOP_AN = 2;
        state.power_user.persona_description = 'Persona blurb';
        state.power_user.persona_description_position = PERSONA_POSITION_TOP_AN;
        state.extension_settings.note = { allowWIScan: true };
        script.setExtensionPrompt('note', 'Existing AN', 1, 4, false, 0);
        script.characters.push({
            name: 'Aster',
            avatar: 'aster.png',
            chat: 'chat-1',
            description: '',
            personality: '',
            scenario: '',
            mes_example: '',
        });
        script.setCharacterId(0);
        script.setCharacterName('Aster');
        script.chat.push({ is_user: true, name: 'User', mes: 'Hello' });

        await script.Generate('normal', { automatic_trigger: false, force_name2: false, quiet_prompt: '', quietToLoud: false, skipWIAN: false, force_chid: null, signal: null, quietImage: null, quietName: null }, true);

        expect(setNotePersonaDescription).toHaveBeenCalledWith('Persona blurb', true);
        expect(Object.keys(script.chat_metadata).filter(key => key.startsWith('note_'))).toEqual([]);
    });
});
