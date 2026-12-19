import { describe, expect, jest, test } from '@jest/globals';

const entries = [
    { id: 'picture', preview: '', previewKind: 'image' },
    { id: 'clip', preview: '', previewKind: 'video' },
    { id: 'voice', preview: '', previewKind: 'audio' },
    { id: 'document', preview: '', previewKind: 'file' },
    { id: 'caption', preview: 'look at this', previewKind: 'image' },
    { id: 'empty', preview: '', previewKind: '' },
];
const conversationData = {
    resolve: () => ({ conversationId: 'conv_1_direct01', chatId: 'picture' }),
    get: () => ({ id: 'conv_1_direct01', activeChatId: 'picture', chats: entries }),
    chat: () => null,
};

await jest.unstable_mockModule('../../../public/script.js', () => ({ characters: [], saveSettingsDebounced: jest.fn(), this_chid: undefined }));
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {} }));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ groups: [], selected_group: null }));
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({ user_avatar: 'persona.png' }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js', () => ({ conversationData }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({ conversationState: {} }));

const { getConversationChats } = await import('../../../public/scripts/sillybunny-conversation/context.js');

describe('what the list shows for a chat whose last message is an attachment', () => {
    test('names the kind of the attachment, and shows the text of a message that has one', () => {
        const previews = Object.fromEntries(getConversationChats('Nova.png', { groupId: '', personaId: 'persona.png' }).map(chat => [chat.id, chat.preview]));

        expect(previews).toEqual({
            picture: 'Picture',
            clip: 'Video',
            voice: 'Audio',
            document: 'File',
            caption: 'look at this',
            empty: 'Conversation ready',
        });
    });
});
