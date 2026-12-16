import { describe, expect, jest, test } from '@jest/globals';

import { pendingReply } from '../../support/util/conversation-pending-reply.js';

await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
    conversationState: { conversationTimelineChannel: 'main', conversationTimelineSearchQuery: '' },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    getConversationAttachmentLabels: () => [],
    getConversationAttachmentSummary: () => '',
}));

const { hasConversationMessageContent: storeHasContent, safeParseMessages } = await import('../../../public/scripts/sillybunny-conversation/conversation-store-utils.js');
const { hasConversationMessageContent: promptHasContent } = await import('../../../public/scripts/sillybunny-conversation/shared-helpers.js');
const { getConversationTimelineMessages } = await import('../../../public/scripts/sillybunny-conversation/timeline-search.js');

const message = (id, mes, extra = {}) => ({ id, role: 'character', name: 'Nova', mes, extra });

describe('the timeline', () => {
    test('does not show a reply that the server wrote and no page has landed yet, in any channel or search', () => {
        const pending = pendingReply({ text: 'RAW unsplit reply' });
        const messages = [message('a', 'hello', { conversation_pinned: true }), { ...pending, extra: { ...pending.extra, conversation_pinned: true } }];

        expect(getConversationTimelineMessages(messages).map(item => item.id)).toEqual(['a']);
        expect(getConversationTimelineMessages(messages, { channel: 'pinned' }).map(item => item.id)).toEqual(['a']);
        expect(getConversationTimelineMessages(messages, { query: 'unsplit' })).toEqual([]);
    });
});

describe('the content helpers', () => {
    test.each([
        ['of the store', storeHasContent],
        ['of the prompts', promptHasContent],
    ])('%s still count a pending reply as content, because the readers that must skip it filter it themselves', (_name, hasContent) => {
        expect(hasContent(pendingReply({ text: 'RAW unsplit reply' }))).toBe(true);
    });

    test('a read of the stored messages keeps a pending reply, so that a save does not drop the message that the finalizer replaces', () => {
        const pending = pendingReply({ text: 'RAW unsplit reply' });

        expect(safeParseMessages([pending]).map(item => item.id)).toEqual([pending.id]);
    });
});
