import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createSandboxUser, PERSONA } from '../../support/util/conversation-store-sandbox.js';

// Each write of conversation.json notes which chat files exist at that moment. A process that stops between two writes
// leaves the state of the earlier one, so the order of the writes decides what a crash can leave behind.
const writesOfConversationJson = [];
const actualUtil = await import('../../../src/util.js');
await jest.unstable_mockModule('../../../src/util.js', () => ({
    ...actualUtil,
    tryWriteFileSync: (filePath, ...rest) => {
        if (path.basename(String(filePath)) === 'conversation.json') {
            const chatsFolder = path.join(path.dirname(String(filePath)), 'chats');
            writesOfConversationJson.push(fs.existsSync(chatsFolder) ? fs.readdirSync(chatsFolder).sort() : []);
        }
        return actualUtil.tryWriteFileSync(filePath, ...rest);
    },
}));

const { createChat, createConversation, deleteChat } = await import('../../../src/conversation-store.js');

let sandbox;
let conversationId;

beforeEach(() => {
    jest.useFakeTimers();
    sandbox = createSandboxUser();
    conversationId = createConversation(sandbox.user, {
        kind: 'direct',
        personaId: PERSONA,
        characters: ['Nova.png'],
        id: 'conv_1700000000000_abcdef0123',
        chats: [{ id: 'main', name: 'Main', createdAt: 100 }],
    }).conversation.id;
    writesOfConversationJson.length = 0;
});

afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    sandbox.cleanup();
});

describe('the order of the writes of a chat and its listing', () => {
    test('a new chat has its file before it is listed, so that a crash leaves an unlisted file and never a listed chat with no file', () => {
        const { chat } = createChat(sandbox.user, conversationId, { name: 'Trip' });

        expect(writesOfConversationJson).toEqual([['main.jsonl', `${chat.id}.jsonl`].sort()]);
    });

    test('a deleted chat is unlisted before its file goes, so that a crash leaves an unlisted file and never a listed chat with no file', async () => {
        const { chat } = createChat(sandbox.user, conversationId, { name: 'Trip' });
        writesOfConversationJson.length = 0;

        await deleteChat(sandbox.user, conversationId, chat.id);

        expect(writesOfConversationJson).toEqual([['main.jsonl', `${chat.id}.jsonl`].sort()]);
        expect(fs.readdirSync(path.join(sandbox.user.directories.conversations, conversationId, 'chats'))).toEqual(['main.jsonl']);
    });
});
