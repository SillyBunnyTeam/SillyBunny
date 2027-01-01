/** @jest-environment jsdom */
/* global globalThis */
import vm from 'node:vm';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const allowExternalMedia = jest.fn();
const scheduleTimelineRender = jest.fn();
const conversationState = {};
const characters = [];
const groups = [];
const CONVERSATION_GROUP = { id: 'conv_2_group', name: 'Night Shift' };
const pub = file => `../../../public/${file}`;
let roleplayOwner;
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('script.js'), () => ({ characters, name2: 'Assistant' }));
await jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({ groups }));
await jest.unstable_mockModule(pub('scripts/chats.js'), () => ({ allowExternalMedia, getCurrentEntityId: () => roleplayOwner }));
await jest.unstable_mockModule(pub('scripts/server-generations.js'), () => ({ describeOpenChat: () => ({ name: roleplayOwner ? 'Trip <b>' : '', chat: { chat: { avatar: roleplayOwner }, file: 'Trip <b>' } }) }));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/context.js'), () => ({
    getCurrentCharAvatar: () => 'Orion.png',
    getConversationGroupById: id => (id === CONVERSATION_GROUP.id ? CONVERSATION_GROUP : null),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/state.js'), () => ({ conversationState }));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/render-scheduler.js'), () => ({ scheduleTimelineRender }));
const { createAllowMediaAction, showBlockedMedia } = await import('../../../public/scripts/sillybunny-blocked-media.js');

const TEXT = 'Enabling Ext. Media may allow external websites to see when you open this chat';
const live = () => globalThis.toastr.live;

beforeEach(() => {
    jest.clearAllMocks();
    globalThis.toastr = createToastrRecorder();
    roleplayOwner = 'Nova.png';
    characters.splice(0, characters.length, { name: 'Nova', avatar: 'Nova.png' }, { name: 'Orion', avatar: 'Orion.png' });
    groups.splice(0, groups.length, { name: 'Crew', id: 1700000000000 });
    Object.assign(conversationState, { conversationWorkspaceOpen: false, conversationSelectedGroupId: '', lastRenderedConversationKey: 'nova' });
});

describe('the message', () => {
    test('names the open chat as text, and ends with that chat', () => {
        showBlockedMedia('Nova.png');
        const [notice] = live();
        expect([notice.type, notice.title]).toEqual(['warning', 'External media in “Trip <b>” was blocked']);
        expect(notice.message.textContent).toBe(`${TEXT}Allow`);
        expect(notice.options.kept).toMatchObject({ chat: { file: 'Trip <b>' }, action: { name: 'allow-media', values: { entity: 'Nova.png' }, ends: true } });
    });

    test.each([
        ['a character', 'Orion.png', 'Orion', { avatar: 'Orion.png' }],
        ['a group', '1700000000000', 'Crew', { group: '1700000000000' }],
        ['a group of Conversation mode', 'conv_2_group', 'Night Shift', { conversation: 'conv_2_group' }],
    ])('names the owner of the rule when another chat is open by now: %s', (_name, entity, name, from) => {
        showBlockedMedia(entity);
        expect(live()[0]).toMatchObject({ title: `External media in “${name}” was blocked`, options: { from } });
        expect(live()[0].options.kept.chat).toBeUndefined();
    });

    test('has one message for each character, whatever the number of pictures', () => {
        showBlockedMedia('Nova.png');
        showBlockedMedia('Nova.png');
        showBlockedMedia('Orion.png');
        expect(live()).toHaveLength(2);
    });

    test('offers nothing to allow in a chat without a character', () => {
        roleplayOwner = null;
        showBlockedMedia(null);
        expect(live()[0]).toMatchObject({ title: 'External media in “Assistant” was blocked', text: TEXT });
        expect(live()[0].options.kept.action).toBeUndefined();
    });
});

test('a message of Conversation mode follows the rule of its own character, also while another chat is open in Roleplay', () => {
    const power_user = { forbid_external_media: true, external_media_allowed_overrides: ['Nova.png'], external_media_forbidden_overrides: [] };
    const context = vm.createContext({ selected_group: null, characters, this_chid: 0, power_user, conversationState: { drawnOwner: null } });
    loadDeclarations(context, 'scripts/chats.js', ['getCurrentEntityId', 'getMediaOwner', 'isExternalMediaAllowed']);
    expect(context.isExternalMediaAllowed()).toBe(true);
    context.conversationState.drawnOwner = 'Orion.png';
    expect(context.isExternalMediaAllowed()).toBe(false);
});

describe('Allow', () => {
    test('allows the media of the character that the message is about', () => {
        showBlockedMedia('Orion.png');
        live()[0].message.querySelector('button').click();
        expect(allowExternalMedia).toHaveBeenCalledWith('Orion.png');
        expect(scheduleTimelineRender).not.toHaveBeenCalled();
    });

    test('does nothing once the character is deleted, because another one can get its file name', () => {
        const action = createAllowMediaAction('Nova.png');
        expect(action.holds()).toBe(true);
        characters.shift();
        expect(action.holds()).toBe(false);
        action.run();
        expect(allowExternalMedia).not.toHaveBeenCalled();
    });

    test('draws the open conversation again, because none of its messages changed', () => {
        Object.assign(conversationState, { conversationWorkspaceOpen: true, conversationSelectedGroupId: 'conv_2_group' });
        createAllowMediaAction('Nova.png').run();
        expect(scheduleTimelineRender).not.toHaveBeenCalled();
        createAllowMediaAction('conv_2_group').run();
        expect(conversationState.lastRenderedConversationKey).toBe('');
        expect(scheduleTimelineRender).toHaveBeenCalledTimes(1);
    });
});
