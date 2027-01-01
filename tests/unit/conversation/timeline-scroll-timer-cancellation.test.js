/** @jest-environment jsdom */
import { describe, expect, jest, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const harness = createConversationHarness();
const { pub, makeConversation } = harness;

await harness.mockHost();
await harness.mockMenu();
await harness.mockGeneration();
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/message-menu.js'), () => ({
    initializeConversationMessageMenu: jest.fn(),
    openConversationMessageMenuAt: jest.fn(),
    registerMessageMenuReactions: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/world-info.js'), () => ({
    getConversationWorldInfo: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/dialogs.js'), () => ({
    confirmConversationAction: jest.fn(async () => false),
    promptConversationText: jest.fn(async () => null),
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const { renderConversationTimeline } = await import(pub('scripts/sillybunny-conversation/timeline-render.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const { conversationState } = state;
const seedData = harness.bind(createConversationData, state);

describe('scroll timer cancellation', () => {
    test('timeline-render cancels 75ms/250ms bottom-scroll timers immediately on user wheel/touchstart/pointerdown', async () => {
        const { data } = await seedData([makeConversation()]);
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });
        jest.useFakeTimers();

        conversationState.conversationWorkspaceOpen = true;
        conversationState.conversationSelectedAvatar = 'alice.png';

        for (const cancelEvent of ['wheel', 'touchstart', 'pointerdown']) {
            document.body.replaceChildren();
            const timeline = document.createElement('div');
            timeline.id = 'sb_conversation_timeline';
            Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1200 });
            Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 400 });
            timeline.scrollTop = 0;
            document.body.append(timeline);

            conversationState.lastTimelineFingerprint = '';
            conversationState.lastRenderedConversationKey = '';
            conversationState.lastRenderedAvatar = null;
            conversationState.lastRenderedMessageCount = 0;

            renderConversationTimeline();
            expect(timeline.scrollTop).toBe(800);

            timeline.scrollTop = 200;
            timeline.dispatchEvent(new Event(cancelEvent, { bubbles: true }));
            jest.advanceTimersByTime(300);
            expect(timeline.scrollTop).toBe(200);
        }
    });
});
