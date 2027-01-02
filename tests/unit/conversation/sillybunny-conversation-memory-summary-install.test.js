/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

let incomingListener;
const onIncomingMessage = jest.fn(listener => {
    incomingListener = listener;
    return () => {
        incomingListener = null;
    };
});
const schedule = jest.fn(() => 41);
const cancel = jest.fn();
const memorySummaryTimers = new Map();

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/constants.js', () => ({
    MEMORY_SUMMARY_INTERVAL_MESSAGES: 1,
    MEMORY_SUMMARY_MIN_MESSAGES: 1,
    MEMORY_SUMMARY_MIN_RESPONSE_TOKENS: 1,
    MEMORY_SUMMARY_RECENT_MESSAGES: 1,
    MEMORY_SUMMARY_RESPONSE_TOKENS: 1,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationChatName: () => 'Nova',
    getConversationName: () => 'Nova',
    getActiveConversationChat: jest.fn(),
    getConversationGroupIdForAvatar: jest.fn(() => ''),
    getConversationPersonaId: jest.fn(() => 'persona'),
    getConversationRecord: jest.fn(() => ({ activeChatId: 'main' })),
    getConversationKey: (avatar, groupId, { personaId }) => `${personaId}:${avatar}:${groupId}`,
    getCurrentCharAvatar: jest.fn(() => 'character'),
    parsePositiveInt: (value, fallback) => Number(value) || fallback,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js', () => ({
    conversationData: { onRemoval: jest.fn() },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/generation.js', () => ({ generateConversationRaw: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/message-identity-utils.js', () => ({ getConversationMessagesRevision: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/pending-reply.js', () => ({ isPendingServerReply: jest.fn(() => false) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({
    getCharacterForAvatar: jest.fn(),
    getConversationDisplayName: jest.fn(() => 'Nova'),
    getConversationParticipants: jest.fn(() => []),
    getParticipantNamesForDisplay: jest.fn(() => []),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({ getConversationPersonaName: jest.fn(() => 'User') }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/prompt.js', () => ({ formatConversationTranscript: jest.fn(() => '') }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
    getConversationMemorySummary: jest.fn(() => ''),
    getSettings: jest.fn(() => ({})),
    saveConversationMemorySummary: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
    memorySummaryBusyAvatars: new Set(),
    memorySummaryTimers,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({ hasConversationMessageContent: jest.fn(() => true) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/message-writer.js', () => ({ onIncomingMessage }));

const { installMemorySummary } = await import('../../../public/scripts/sillybunny-conversation/memory-summary.js');

afterEach(() => {
    delete globalThis.window;
    incomingListener = null;
    memorySummaryTimers.clear();
    jest.clearAllMocks();
});

describe('installMemorySummary', () => {
    test('installs one incoming-message listener that schedules the same chat and identity', () => {
        globalThis.window = {
            addEventListener: jest.fn(),
            clearTimeout: cancel,
            setTimeout: schedule,
        };

        installMemorySummary();
        installMemorySummary();
        incomingListener('character', { chatId: 'history', groupId: 'group', personaId: 'persona' });

        expect(onIncomingMessage).toHaveBeenCalledTimes(1);
        expect(memorySummaryTimers.has('persona:character:group:history')).toBe(true);
        expect(schedule).toHaveBeenCalledWith(expect.any(Function), 2500);
    });
});
