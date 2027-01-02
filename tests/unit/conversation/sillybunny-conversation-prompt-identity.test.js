/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const chat = {
    id: 'branch-a',
    memoryMessageCount: 0,
    messages: Array.from({ length: 24 }, (_, index) => ({
        id: `message-${index}`,
        role: index % 2 ? 'character' : 'user',
        name: index % 2 ? 'Aster' : 'User',
        mes: `message ${index}`,
    })),
};
const conversationRecord = {
    activeChatId: 'branch-a',
    chats: [chat],
    memoryMessageCount: 100,
};
const composeConversationPersonaDescription = jest.fn(() => 'captured persona appendix');
const generateConversationRaw = jest.fn(async () => 'new branch summary');
const getConversationGroupMemorySummaries = jest.fn(() => [{ groupId: 'group-a', groupName: 'Group A', summary: 'captured group memory' }]);
const getConversationParticipants = jest.fn(() => [{ avatar: 'char.png', name: 'Aster' }]);
const getConversationSoloMemorySummary = jest.fn(() => ({ summary: 'captured solo memory' }));
const saveConversationMemorySummary = jest.fn();

// The real function: the mock of the store below would hide what the prompt does with a message that is still pending.
const { hasConversationMessageContent } = await import('../../../public/scripts/sillybunny-conversation/conversation-store-utils.js');

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/script.js', () => ({ name1: 'User' }));
await jest.unstable_mockModule('../../../public/scripts/constants.js', () => ({ MEDIA_DISPLAY: { GALLERY: 'gallery', LIST: 'list' } }));
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({ user_avatar: 'persona-b.png' }));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: { persona_description: 'active persona fallback' } }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationChatName: () => 'Nova',
    getConversationName: () => 'Nova',
    getActiveConversationChat: () => chat,
    getConversationGroupIdForAvatar: () => '',
    getConversationPersonaId: value => String(typeof value === 'undefined' ? 'persona-b.png' : value || ''),
    getConversationKey: (_avatar, groupId, { personaId }) => `persona:${personaId}:${groupId || 'solo'}`,
    getConversationRecord: () => conversationRecord,
    getCurrentCharAvatar: () => 'char.png',
    getCurrentCharName: () => 'Aster',
    parsePositiveInt: (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/generation.js', () => ({ generateConversationRaw }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/message-writer.js', () => ({ onIncomingMessage: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({
    getCharacterAuthorNote: () => '',
    getCharacterForAvatar: avatar => ({ avatar, name: 'Aster' }),
    getConversationDisplayName: () => 'Aster',
    getConversationParticipants,
    getParticipantNamesForDisplay: participants => participants.map(participant => participant.name),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({
    composeConversationPersonaDescription,
    getAvailabilityCopy: () => ({ label: 'Online' }),
    getConversationPersonaName: personaId => personaId === 'persona-a.png' ? 'Captured User' : 'Active User',
    getUserPersonaStatus: () => '',
    getUserStatus: () => 'online',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/schedule.js', () => ({
    getCharacterStatus: () => ({ activity: null, status: 'online', source: 'manual' }),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/shared-helpers.js', () => ({
    buildConversationGroupReferenceContext: () => '',
    compileGeechanPrompt: () => '',
    formatPromptText: value => String(value || ''),
    getGroundedDialogueRulesPrompt: () => '',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
    getConversationMemorySummary: () => '',
    getSettings: () => ({}),
    saveConversationMemorySummary,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
    memorySummaryBusyAvatars: new Set(),
    memorySummaryTimers: new Map(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    getConversationAttachmentSummary: () => '',
    getConversationFileAttachments: () => [],
    getConversationGroupMemorySummaries,
    getConversationMediaAttachments: () => [],
    getConversationMediaDisplay: () => 'list',
    getConversationMediaIndex: () => 0,
    getConversationPromptMediaAttachments: () => [],
    getConversationSoloMemorySummary,
    hasConversationMessageContent,
}));

const {
    buildConversationPromptMessages,
    buildConversationSystemPrompt,
} = await import('../../../public/scripts/sillybunny-conversation/prompt.js');
const { updateConversationMemorySummary } = await import('../../../public/scripts/sillybunny-conversation/memory-summary.js');

describe('conversation prompt captured identity', () => {
    beforeEach(() => {
        chat.messages.forEach((message, index) => {
            message.mes = `message ${index}`;
            delete message.extra;
        });
        composeConversationPersonaDescription.mockClear();
        generateConversationRaw.mockReset().mockResolvedValue('new branch summary');
        getConversationGroupMemorySummaries.mockClear();
        getConversationParticipants.mockClear();
        getConversationSoloMemorySummary.mockClear();
        saveConversationMemorySummary.mockClear();
        globalThis.toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn() };
    });

    test('uses captured persona appendix scope and related memory without active-persona fallback', () => {
        const prompt = buildConversationSystemPrompt({ include_related_memory: true }, 'char.png', {
            chatId: 'branch-a',
            groupId: '',
            personaId: 'persona-a.png',
            anchorAvatar: 'char.png',
        });

        expect(prompt).toContain('captured persona appendix');
        expect(prompt).toContain('Captured User');
        expect(prompt).toContain('captured group memory');
        expect(prompt).not.toContain('active persona fallback');
        expect(composeConversationPersonaDescription).toHaveBeenCalledWith('persona-a.png', {
            avatar: 'char.png',
            groupId: '',
            personaId: 'persona-a.png',
        });
        expect(getConversationGroupMemorySummaries).toHaveBeenCalledWith('char.png', { max: 4, personaId: 'persona-a.png' });

        const groupPrompt = buildConversationSystemPrompt({ include_related_memory: true }, 'char.png', {
            chatId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-a.png',
            anchorAvatar: 'char.png',
        });
        expect(groupPrompt).toContain('captured solo memory');
        expect(getConversationSoloMemorySummary).toHaveBeenCalledWith('char.png', { personaId: 'persona-a.png' });
        expect(getConversationParticipants).toHaveBeenLastCalledWith('char.png', expect.any(Object), {
            chatId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-a.png',
        });
    });

    test('uses selected branch memory count instead of the thread-level count', async () => {
        await expect(updateConversationMemorySummary('char.png', {
            chatId: 'branch-a',
            groupId: '',
            personaId: 'persona-a.png',
        })).resolves.toBe(true);

        expect(generateConversationRaw).toHaveBeenCalledTimes(1);
        expect(generateConversationRaw.mock.calls[0][0].prompt).toContain('Captured User');
        expect(generateConversationRaw.mock.calls[0][0]).toMatchObject({ responseLengthCeiling: expect.any(Number) });
        expect(generateConversationRaw.mock.calls[0][0]).not.toHaveProperty('responseLength');
        expect(saveConversationMemorySummary).toHaveBeenCalledWith('char.png', 'new branch summary', 24, {
            chatId: 'branch-a',
            groupId: '',
            personaId: 'persona-a.png',
        });
    });

    test('does not save a memory completion after branch messages change', async () => {
        let resolveGeneration;
        generateConversationRaw.mockImplementationOnce(() => new Promise((resolve) => {
            resolveGeneration = resolve;
        }));

        const update = updateConversationMemorySummary('char.png', {
            chatId: 'branch-a',
            groupId: '',
            personaId: 'persona-a.png',
        });
        chat.messages[0].mes = 'edited while summarizing';
        resolveGeneration('stale summary');

        await expect(update).resolves.toBe(false);
        expect(saveConversationMemorySummary).not.toHaveBeenCalled();
    });

    describe('a message that the server wrote and no page has turned into bubbles yet', () => {
        const markLastPending = () => {
            chat.messages[23].mes = 'raw model text that waits for the finalizer';
            chat.messages[23].extra = { server_generation: { pending: true } };
        };

        test('is not in the transcript that a reply is asked from', async () => {
            markLastPending();

            const promptMessages = await buildConversationPromptMessages(chat.messages, 'Reply.', 'Aster');

            const text = promptMessages.map(item => item.content).join('\n');
            expect(text).toContain('message 22');
            expect(text).not.toContain('raw model text that waits for the finalizer');
        });

        test('is not counted towards the messages that a memory summary needs', async () => {
            markLastPending();

            await expect(updateConversationMemorySummary('char.png', { chatId: 'branch-a', groupId: '', personaId: 'persona-a.png' })).resolves.toBe(false);

            expect(generateConversationRaw).not.toHaveBeenCalled();
        });

        test('is not in the text that a memory summary reads, when the summary is forced', async () => {
            markLastPending();

            await updateConversationMemorySummary('char.png', { chatId: 'branch-a', force: true, groupId: '', personaId: 'persona-a.png' });

            const { prompt } = generateConversationRaw.mock.calls[0][0];
            expect(prompt).toContain('message 22');
            expect(prompt).not.toContain('raw model text that waits for the finalizer');
        });
    });
});
