/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { importPersonasModule } from '../../support/util/personas-module-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const AVATAR = 'alice.png';

function createDescriptor(activeAppendices) {
    return {
        description: 'Base',
        appendices: [
            { id: 'heist', name: 'Heist', description: 'Planning a job.' },
            { id: 'night', name: 'Night Shift', description: 'Working late.' },
        ],
        activeAppendices,
    };
}

async function importPair({ activeAppendices, chatMetadata = {}, withCharacter = true, booted = true }) {
    const descriptor = createDescriptor(activeAppendices);
    const bundle = await importPersonasModule({
        power_user: { personas: { [AVATAR]: 'Alice' }, persona_descriptions: { [AVATAR]: descriptor } },
        characters: [{ avatar: 'char.png' }],
        this_chid: withCharacter ? 0 : undefined,
        chat_metadata: chatMetadata,
        extensions: { extension_settings: {} },
    });
    if (booted) bundle.personas.initUserAvatar(AVATAR);
    bundle.mocks.script.saveSettingsDebounced.mockClear();

    await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/context.js'), () => ({
        getConversationGroupIdForAvatar: () => '',
        getConversationPersonaId: value => String(typeof value === 'undefined' ? AVATAR : value || ''),
        getConversationRecord: () => null,
        getConversationStore: () => ({}),
        getConversationKey: (avatar, _groupId, { personaId } = {}) => `conv_${personaId}_${avatar}`,
        getCurrentCharAvatar: () => 'char.png',
        persistConversationStore: jest.fn(),
        isAvatarInConversationGroup: () => false,
    }));
    const conversation = await import('../../../public/scripts/sillybunny-conversation/personas.js');
    return { ...bundle, descriptor, conversation };
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('persona note selections that an older build stored as a plain list', () => {
    test('the roleplay normaliser keeps the list as the default scope and saves the new shape', async () => {
        const { personas, descriptor, mocks } = await importPair({ activeAppendices: ['heist'], booted: false });

        personas.getPersonaAppendixList(AVATAR);

        expect(descriptor.activeAppendices).toEqual({ __default__: ['heist'] });
        expect(mocks.script.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('Conversation Mode still reads the list after the start-up of roleplay mode normalised it first', async () => {
        const { conversation } = await importPair({ activeAppendices: ['heist'] });

        expect(conversation.getActiveConversationPersonaAppendixIds(AVATAR)).toEqual(['heist']);
    });

    test('Conversation Mode migrates the list when it is the first reader', async () => {
        const { descriptor, conversation, mocks } = await importPair({ activeAppendices: ['night'], booted: false });

        expect(conversation.getActiveConversationPersonaAppendixIds(AVATAR)).toEqual(['night']);
        expect(descriptor.activeAppendices).toEqual({ __default__: ['night'], [`conv_${AVATAR}_char.png`]: ['night'] });
        expect(mocks.script.saveSettingsDebounced).toHaveBeenCalled();
    });

    test('roleplay mode reads the migrated list only where no chat is open, and in no chat of its own', async () => {
        const open = await importPair({ activeAppendices: ['heist'] });
        expect(open.personas.getPersonaActiveAppendixIds(AVATAR)).toEqual([]);

        const closed = await importPair({ activeAppendices: ['heist'], withCharacter: false });
        expect(closed.personas.getPersonaActiveAppendixIds(AVATAR)).toEqual(['heist']);
    });
});

describe('roleplay mode read order of persona note selections', () => {
    test('a scope with its own entry wins, then the notes of the old chat metadata, then nothing', async () => {
        const own = await importPair({
            activeAppendices: { 'char.png': ['heist'], __default__: ['night'] },
            chatMetadata: { persona_appendices: { [AVATAR]: ['night'] } },
        });
        expect(own.personas.getPersonaActiveAppendixIds(AVATAR)).toEqual(['heist']);

        const legacy = await importPair({
            activeAppendices: { __default__: ['heist'] },
            chatMetadata: { persona_appendices: { [AVATAR]: ['night'] } },
        });
        expect(legacy.personas.getPersonaActiveAppendixIds(AVATAR)).toEqual(['night']);

        const none = await importPair({ activeAppendices: { __default__: ['heist'] } });
        expect(none.personas.getPersonaActiveAppendixIds(AVATAR)).toEqual([]);
    });

    test('an object-form selection is cleaned in memory and is not saved', async () => {
        const { personas, descriptor, mocks } = await importPair({
            booted: false,
            activeAppendices: { 'char.png': [' heist ', null, undefined, '', 'heist', 'gone'] },
        });

        personas.getPersonaAppendixList(AVATAR);

        expect(descriptor.activeAppendices).toEqual({ 'char.png': ['heist'] });
        expect(mocks.script.saveSettingsDebounced).not.toHaveBeenCalled();
    });
});
