/** @jest-environment jsdom */
import { describe, expect, jest, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const harness = createConversationHarness();
const { pub, mockEnv, makeConversation } = harness;

await harness.mockHost();
await harness.mockBrowserData();
const { postCharacterReply } = await harness.mockGeneration();
await jest.unstable_mockModule(pub('scripts/sillybunny-connection-notices.js'), () => ({ notifyNotConnected: jest.fn() }));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/timers.js'), () => ({
    clearConversationTimeouts: jest.fn(() => { mockEnv.scheduledTimeouts.length = 0; }),
    setConversationTimeout: jest.fn(fn => {
        mockEnv.scheduledTimeouts.push(fn);
        return mockEnv.scheduledTimeouts.length;
    }),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/reply-finalizer-browser.js'), () => ({
    acknowledgeGenerations: jest.fn(),
    finalizePendingReplies: jest.fn(async () => []),
    installReplyFinalizer: jest.fn(),
    wasReplyLanded: () => false,
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const { getCurrentGroupConversationMembers } = await import(pub('scripts/sillybunny-conversation/conversation-list.js'));
const { checkGroupChatMention, triggerGroupAside } = await import(pub('scripts/sillybunny-conversation/auto-engine.js'));
const { handleRoleplayCharacterMessage } = await import(pub('scripts/sillybunny-conversation/runtime.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const seedData = harness.bind(createConversationData, state);

describe('roleplay group aside direct settings lookup', () => {
    test('uses direct conversation settings for roleplay group asides while Conversation Mode groups still use their own group settings', async () => {
        const directAlice = makeConversation({
            id: 'conv_direct_alice',
            kind: 'direct',
            characters: ['alice.png'],
            settings: { roleplay_reactions: true },
        });
        const directBob = makeConversation({
            id: 'conv_direct_bob',
            kind: 'direct',
            characters: ['bob.png'],
            settings: { roleplay_reactions: false },
        });
        const convGroup = makeConversation({
            id: 'conv_group_1',
            kind: 'group',
            characters: ['alice.png', 'bob.png'],
            settings: { roleplay_reactions: false, authors_note: 'Group-only note' },
        });
        await seedData([directAlice, directBob, convGroup]);

        const roleplayGroup = { id: 'rp_group_42', members: ['alice.png', 'bob.png'], disabled_members: [] };
        mockEnv.groups.splice(0, mockEnv.groups.length, roleplayGroup);
        mockEnv.chat.splice(0, mockEnv.chat.length,
            { id: 0, role: 'user', is_user: true, name: 'Devon', mes: 'Hey @Alice, what do you think?' },
            { id: 1, role: 'character', is_user: false, name: 'Alice', mes: 'Sounds good!', original_avatar: 'alice.png' },
        );

        const convGroupMembers = getCurrentGroupConversationMembers({ groupId: 'conv_group_1' });
        expect(convGroupMembers).toHaveLength(2);
        expect(convGroupMembers[0].settings.roleplay_reactions).toBe(false);
        expect(convGroupMembers[0].settings.authors_note).toBe('Group-only note');

        const rpMembers = getCurrentGroupConversationMembers({ group: roleplayGroup, requireRoleplayReactions: true });
        expect(rpMembers.map(item => item.character.avatar)).toEqual(['alice.png']);

        await checkGroupChatMention(0);
        expect(mockEnv.scheduledTimeouts).toHaveLength(1);
        const posted = await triggerGroupAside(mockEnv.characters[0], {
            personaId: 'persona.png',
            reason: 'mention',
            sourceGroup: roleplayGroup,
            sourceGroupId: 'rp_group_42',
            sourceMessageId: 0,
        });
        expect(posted).toBe(true);
        expect(postCharacterReply).toHaveBeenCalledTimes(1);
        expect(postCharacterReply.mock.calls[0][2]).toMatchObject({ groupId: null, chatId: 'main' });

        mockEnv.scheduledTimeouts.length = 0;
        jest.spyOn(Math, 'random').mockReturnValue(0);
        handleRoleplayCharacterMessage(1);
        expect(mockEnv.scheduledTimeouts).toHaveLength(1);
    });
});
