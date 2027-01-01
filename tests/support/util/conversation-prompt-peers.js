import { jest } from '@jest/globals';

export async function mockConversationPromptPeers() {
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({
        composeConversationPersonaDescription: () => '',
        getAvailabilityCopy: () => ({ label: 'Online' }),
        getConversationPersonaName: () => 'Moon Fan',
        getUserPersonaStatus: () => '',
        getUserStatus: () => 'online',
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/schedule.js', () => ({
        getCharacterStatus: () => ({ activity: null, status: 'online', source: 'manual' }),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/shared-helpers.js', () => ({
        buildConversationGroupReferenceContext: () => '',
        compileGeechanPrompt: () => 'Chat style prompt.',
        formatPromptText: value => String(value || ''),
        getGroundedDialogueRulesPrompt: () => '',
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
        getConversationMemorySummary: () => '',
        getSettings: () => ({}),
        saveConversationMemorySummary: jest.fn(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
        memorySummaryBusyAvatars: new Set(),
        memorySummaryTimers: new Map(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
        getConversationAttachmentSummary: () => '',
        getConversationFileAttachments: () => [],
        getConversationGroupMemorySummaries: () => [],
        getConversationMediaAttachments: () => [],
        getConversationMediaDisplay: () => 'list',
        getConversationMediaIndex: () => 0,
        getConversationPromptMediaAttachments: () => [],
        getConversationSoloMemorySummary: () => null,
        hasConversationMessageContent: message => Boolean(message?.mes),
    }));
}
