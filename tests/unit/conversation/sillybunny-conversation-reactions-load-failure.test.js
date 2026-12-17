/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

// The mock of a module holds for the whole file, so the failure of the chooser's load has a file of its own.
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/emoji/emoji-chooser.js', () => {
    throw new Error('the chooser module could not be fetched');
});
await jest.unstable_mockModule('../../../public/script.js', () => ({ getThumbnailUrl: () => '/thumb.png' }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openPopover: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationStore: () => ({}),
    getCurrentCharAvatar: () => 'char.png',
    persistConversationStore: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    getConversationMessages: () => [],
    updateConversationChatMessageReactions: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/media.js', () => ({ getCharacterForAvatar: () => null }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/message-menu.js', () => ({ registerMessageMenuReactions: jest.fn() }));

const { openReactionChooser } = await import('../../../public/scripts/sillybunny-conversation/reactions-ui.js');

describe('More Reactions when the emoji chooser cannot be loaded', () => {
    let warn;
    let trigger;
    let message;

    beforeEach(() => {
        document.body.replaceChildren();
        message = document.createElement('article');
        message.className = 'sb-conversation-message';
        message.dataset.messageId = 'm1';
        trigger = document.createElement('button');
        message.append(trigger);
        document.body.append(message);
        globalThis.toastr = { warning: jest.fn() };
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        delete globalThis.toastr;
        jest.restoreAllMocks();
    });

    test('tells the user with a warning toast, and does not mark the message as having an open menu', async () => {
        await openReactionChooser('m1', trigger);

        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('The emoji chooser could not load.');
        expect(message.classList.contains('has-open-menu')).toBe(false);
    });

    test('writes the cause to the console, so that the failure can be found', async () => {
        await openReactionChooser('m1', trigger);

        expect(warn).toHaveBeenCalledWith('Conversation Mode: the emoji chooser could not be loaded', expect.any(Error));
    });
});
