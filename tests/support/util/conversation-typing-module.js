import { jest } from '@jest/globals';

/**
 * `sillybunny-conversation/typing.js` with one conversation and nothing else of Conversation mode.
 * @param {{ cards?: Map<string, number>, statuses?: Map<string, object> }} [parts] The talkativeness and the status of characters.
 * @returns {Promise<typeof import('../../../public/scripts/sillybunny-conversation/typing.js')>}
 */
export async function loadTypingModule({ cards = new Map(), statuses = new Map() } = {}) {
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
        getActiveConversationChat: jest.fn(),
        getConversationGroupIdForAvatar: () => '',
        getConversationPersonaId: () => 'persona-a.png',
        getConversationRecord: () => ({ activeChatId: 'main' }),
        getConversationKey: () => 'conv_1',
        getCurrentCharAvatar: () => 'char.png',
        parsePositiveInt: (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({ getCharacterForAvatar: jest.fn() }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/notifications.js', () => ({ isConversationActive: jest.fn(() => false) }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({ getAvailabilityCopy: () => ({ detail: 'Available for live DM replies.' }) }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({ afterConversationRender: () => {}, scheduleInterfaceRefresh: jest.fn(), scheduleTimelineRender: jest.fn() }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/reply-delay.js', () => ({ waitForDelay: jest.fn(async () => {}) }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/schedule.js', () => ({
        getCharacterStatus: avatar => statuses.get(avatar) ?? { status: 'online', activity: null, source: 'manual' },
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
        getConversationSessionMarker: () => '',
        getLastUserActivity: () => 0,
        setConversationSessionMarker: jest.fn(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({ activeTypingParticipants: new Map(), imageWorks: new Set() }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({ appendConversationChatMessage: jest.fn() }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/talkativeness.js', () => ({
        getTalkativeness: avatar => cards.get(avatar) ?? 0.5,
    }));
    return import('../../../public/scripts/sillybunny-conversation/typing.js');
}
