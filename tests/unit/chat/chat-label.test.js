import { describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    escapeRegex: value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
}));

const {
    CHAT_LABEL_TITLE_LIMIT,
    extractGeneratedChatLabel,
    getKnownChatName,
    normalizeGeneratedChatLabel,
} = await import('../../../public/scripts/chat-label.js');

describe('chat auto-label parser', () => {
    test('accepts valid structured and plain labels', () => {
        const cases = [
            ['{"title":"Moonlit Escape"}', 'Moonlit Escape'],
            ['{"label":"A Pact at Dawn"}', 'A Pact at Dawn'],
            ['{"name":"The Hidden Observatory"}', 'The Hidden Observatory'],
            ['"Letters from the North"', 'Letters from the North'],
            ['"[Letters] from {the North}"', 'Letters from the North'],
            ['{"title":null,"label":"The Silver Compass"}', 'The Silver Compass'],
            ['```json\n{"title":"A Dance in Winter"}\n```', 'A Dance in Winter'],
            ['<think>This needs a concise title.</think>\n{"title":"The Last Lantern"}', 'The Last Lantern'],
            ['A Quiet Morning', 'A Quiet Morning'],
            ['Chat title: Rowan - Midnight / Escape?', 'Midnight Escape'],
            ['**Label:** The {Moonlit} [Garden]', 'The Moonlit Garden'],
            ['I considered several options.\nTitle: The Clockwork Masquerade\nThis one is concise.', 'The Clockwork Masquerade'],
        ];

        for (const [response, expected] of cases) {
            expect(extractGeneratedChatLabel(response, 'Rowan')).toBe(expected);
        }
    });

    test('preserves title length and generic-label behavior', () => {
        expect(extractGeneratedChatLabel('Conversation')).toBe('');
        expect(extractGeneratedChatLabel('A'.repeat(CHAT_LABEL_TITLE_LIMIT + 20))).toBe('A'.repeat(CHAT_LABEL_TITLE_LIMIT));
    });

    test('rejects non-string input', () => {
        const cases = [
            null,
            undefined,
            42,
            true,
            ['Moonlit Escape'],
            { title: 'Moonlit Escape' },
            new String('Moonlit Escape'),
        ];

        for (const response of cases) {
            expect(extractGeneratedChatLabel(response)).toBe('');
        }
    });

    test('rejects unsupported JSON values and wrappers', () => {
        const cases = [
            '{}',
            '[]',
            '["Moonlit Escape"]',
            '{"content":"Moonlit Escape"}',
            '{"result":{"title":"Moonlit Escape"}}',
            '{"title":{"text":"Moonlit Escape"}}',
            '{"title":["Moonlit Escape"]}',
            '{"title":42}',
            '{"title":"Moonlit Escape","metadata":{"source":"model"}}',
            '[object Object]',
            'Title: [object Object]',
            'Title: ["Moonlit Escape"]',
            'Content: Moonlit Escape',
            'null',
            'true',
            '42',
        ];

        for (const response of cases) {
            expect(extractGeneratedChatLabel(response)).toBe('');
        }
    });

    test('fails closed for malformed machine-shaped output', () => {
        const cases = [
            '{"title":"Moonlit Escape"',
            'Here is the JSON: {"title":"Moonlit Escape"}',
            '```json\n{"title":"Moonlit Escape"\n```',
            '"title": "Moonlit Escape"',
            'Title: ["Moonlit Escape"',
            'Here is the object: {"result":"Moonlit Escape"}',
            '<content>Moonlit Escape</content>',
        ];

        for (const response of cases) {
            expect(extractGeneratedChatLabel(response)).toBe('');
        }
    });

    test('does not use multiline explanations as a label', () => {
        expect(extractGeneratedChatLabel('Moonlit Escape\nA concise title for the conversation.')).toBe('');
        expect(extractGeneratedChatLabel('Title: Moonlit Escape\nLabel: A Different Choice')).toBe('');
    });

    test('normalization strips filename punctuation and rejects arbitrary values', () => {
        expect(normalizeGeneratedChatLabel('Name: A {Map} [Beyond] / Time?')).toBe('A Map Beyond Time');
        expect(normalizeGeneratedChatLabel({ title: 'Moonlit Escape' })).toBe('');
    });
});

describe('what the user knows a chat by', () => {
    test.each([
        ['a new chat', 'Seraphina - 2026-12-29@15h07m55s628ms'],
        ['a new chat of a group', '2026-12-29@15h07m55s628ms'],
        ['a chat from before the milliseconds', 'Seraphina - 2024-1-5@09h12m03s'],
        ['a chat of an old version', 'Seraphina - 2023-4-5 @12h 34m 56s 789ms'],
        ['a chat from before the character was renamed', 'Sera - the first - 2026-12-29@15h07m55s628ms'],
        ['an import', 'Seraphina - 2026-12-29@15h07m55s628ms imported'],
        ['a second import', 'Seraphina - 2026-12-29@15h07m55s628ms imported (1)'],
        ['a branch', 'Seraphina - 2026-12-29@15h07m55s628ms - Branch #2'],
        ['a checkpoint of a branch', 'Seraphina - 2026-12-29@15h07m55s628ms - Branch #2 - Checkpoint #1'],
    ])('is its character or group while it has an automatic name: %s', (kind, chatName) => {
        expect(getKnownChatName(chatName, 'Seraphina')).toBe('Seraphina');
        expect(getKnownChatName(chatName)).toBe(chatName);
    });

    test.each([
        'The old mill',
        'Seraphina - The old mill',
        'The old mill - Branch #1',
        'Seraphina - 2026-12-29@15h07m55s628ms at the mill',
        '2026-12-29',
        'Main',
    ])('is the name that the user gave it: %s', (chatName) => {
        expect(getKnownChatName(chatName, 'Seraphina')).toBe(chatName);
    });

    test('is the conversation for a chat of a conversation that has no name of its own', () => {
        const chats = { main: 'Main', second: 'Chat 2', blank: '', trip: 'The trip', moved: 'Seraphina - 2026-12-29@15h07m55s628ms' };
        const context = vm.createContext({
            conversationData: { get: () => ({ chats: Object.entries(chats).map(([id, name]) => ({ id, name })) }) },
            getConversationName: () => 'Seraphina',
            getKnownChatName,
        });
        loadDeclarations(context, 'scripts/sillybunny-conversation/context.js', ['AUTOMATIC_CHAT_NAME', 'getConversationChatName']);
        const names = [...Object.keys(chats), 'deleted'].map(id => context.getConversationChatName('conv_1', id));
        expect(names).toEqual(['Seraphina', 'Seraphina', 'Seraphina', 'The trip', 'Seraphina', 'Seraphina']);
    });
});
