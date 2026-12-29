/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

describe.each(['insertImageAsNewMessage', 'insertImageAsHiddenReply'])('the Undo of %s', (insert) => {
    let chat;
    let undo;
    let whileSaving;
    let run;

    beforeEach(() => {
        document.body.innerHTML = '<div class="mes" mesid="0"></div><div class="mes" mesid="1"></div>';
        chat = [{ mes: 'Hello' }];
        whileSaving = () => {};
        const context = { chat, chatId: 'story', addOneMessage: () => {} };
        const sandbox = vm.createContext({
            Array, DOMException, Error, document,
            blobUrlToDataUrl: async url => url,
            createChatIdentitySnapshot: () => ({}),
            getContext: () => context,
            getContextMediaChatId: () => 'story',
            isChatIdentitySnapshotCurrent: () => true,
            lastPrompt: '',
            normalizeGenerationEntry: url => ({ url }),
            persistCurrentChat: jest.fn(async () => whileSaving()),
            registerConversationCheckpointInsertion: () => false,
            rememberChatInsertUndo: (value) => { undo = value; },
            resolveChatInsertImageUrl: async entry => entry.url,
            rethrowAfterRollbackPersistence: async (error) => { throw error; },
            rollbackInsertedMessage: (_ctx, messages, message) => { messages.splice(messages.indexOf(message), 1); },
            runDurableTransaction: async ({ mutate, persist }) => { mutate(); await persist(); },
            verifyRenderableImage: async () => {},
        });
        loadDeclarations(sandbox, 'scripts/extensions/quick-image-gen/index.js', ['describeInsertedMessage', 'isInsertedMessageUntouched', insert]);
        run = () => sandbox[insert]('/image.png');
    });

    test('takes its message out', async () => {
        await run();
        await expect(undo()).resolves.toBe(true);
        expect(chat).toEqual([{ mes: 'Hello' }]);
    });

    test('leaves a message that was edited while it was being saved', async () => {
        whileSaving = () => { chat[1].mes = 'What the user wrote under the picture'; };
        await run();
        await expect(undo()).resolves.toBe(false);
        expect(chat[1].mes).toBe('What the user wrote under the picture');
    });

    test.each([
        ['got another picture', () => chat[1].extra.media.push({ url: '/another.png' })],
        ['got a file', () => { chat[1].extra.files = [{ url: '/notes.txt' }]; }],
        ['is open for an edit', () => { document.querySelector('[mesid="1"]').innerHTML = '<textarea id="curEditTextarea"></textarea>'; }],
    ])('leaves a message that %s', async (name, change) => {
        await run();
        change();
        await expect(undo()).resolves.toBe(false);
        expect(chat).toHaveLength(2);
    });

    test('is not stopped by an edit of another message', async () => {
        await run();
        document.querySelector('[mesid="0"]').innerHTML = '<textarea id="curEditTextarea"></textarea>';
        await expect(undo()).resolves.toBe(true);
    });
});
