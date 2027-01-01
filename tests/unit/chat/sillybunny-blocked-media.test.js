/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const allowExternalMedia = jest.fn();
const scheduleTimelineRender = jest.fn();
const conversationState = { conversationWorkspaceOpen: false, lastRenderedConversationKey: 'nova' };
let openChat;
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/chats.js', () => ({ allowExternalMedia }));
await jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ describeOpenChat: () => ({ name: 'Nova <b>' }) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-open-chat.js', () => ({ readOpenChat: () => openChat }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({ conversationState }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({ scheduleTimelineRender }));
const { allowBlockedMedia, showBlockedMedia } = await import('../../../public/scripts/sillybunny-blocked-media.js');

const TEXT = 'Enabling Ext. Media may allow external websites to see when you open this chat';

beforeEach(() => {
    jest.clearAllMocks();
    globalThis.toastr = createToastrRecorder();
    openChat = { name: 'Nova', from: { character: 'Nova.png' } };
    Object.assign(conversationState, { conversationWorkspaceOpen: false, lastRenderedConversationKey: 'nova' });
});

test('names the chat as text, and its button allows the media of that character', () => {
    showBlockedMedia('Nova.png');
    const [notice] = globalThis.toastr.live;
    expect([notice.type, notice.title]).toEqual(['warning', 'External media in “Nova <b>” was blocked']);
    expect(notice.message.textContent).toBe(`${TEXT}Allow`);
    expect(notice.options.kept.action).toMatchObject({ name: 'allow-media', values: { entity: 'Nova.png' } });

    notice.message.querySelector('button').click();
    expect(allowExternalMedia).toHaveBeenCalledWith('Nova.png');
    expect(scheduleTimelineRender).not.toHaveBeenCalled();
});

test('has one message for each character, whatever the number of pictures', () => {
    showBlockedMedia('Nova.png');
    showBlockedMedia('Nova.png');
    showBlockedMedia('Orion.png');
    expect(globalThis.toastr.live).toHaveLength(2);
});

test('offers nothing to allow in a chat without a character', () => {
    showBlockedMedia(null);
    const [notice] = globalThis.toastr.live;
    expect(notice.text).toBe(TEXT);
    expect(notice.options.kept.action).toBeUndefined();
});

test('draws an open conversation again, because none of its messages changed', () => {
    conversationState.conversationWorkspaceOpen = true;
    allowBlockedMedia('Nova.png');
    expect(conversationState.lastRenderedConversationKey).toBe('');
    expect(scheduleTimelineRender).toHaveBeenCalledTimes(1);
});
