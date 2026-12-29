import { expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

test.each(['insertImageAsNewMessage', 'insertImageAsHiddenReply'])('the Undo of %s takes its message out, but not once the user has written in it', async (insert) => {
    const chat = [{ mes: 'Hello' }];
    const context = { chat, chatId: 'story', addOneMessage: () => {} };
    let undo;
    const sandbox = vm.createContext({
        Array, DOMException, Error,
        appendHiddenMessage: () => {},
        blobUrlToDataUrl: async url => url,
        createChatIdentitySnapshot: () => ({}),
        getContext: () => context,
        getContextMediaChatId: () => 'story',
        isChatIdentitySnapshotCurrent: () => true,
        lastPrompt: '',
        normalizeGenerationEntry: url => ({ url }),
        persistCurrentChat: jest.fn(async () => {}),
        registerConversationCheckpointInsertion: () => false,
        rememberChatInsertUndo: (value) => { undo = value; },
        resolveChatInsertImageUrl: async entry => entry.url,
        rethrowAfterRollbackPersistence: async (error) => { throw error; },
        rollbackInsertedMessage: (_ctx, messages, message) => { messages.splice(messages.indexOf(message), 1); },
        runDurableTransaction: async ({ mutate, persist }) => { mutate(); await persist(); },
        verifyRenderableImage: async () => {},
    });
    loadDeclarations(sandbox, 'scripts/extensions/quick-image-gen/index.js', [insert]);

    await sandbox[insert]('/image.png');
    chat[1].mes = 'What the user wrote under the picture';
    await expect(undo()).resolves.toBe(false);
    expect(chat).toHaveLength(2);

    chat.pop();
    await sandbox[insert]('/image.png');
    await expect(undo()).resolves.toBe(true);
    expect(chat).toHaveLength(1);
});
