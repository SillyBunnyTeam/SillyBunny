import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { chat, createSandboxUser, line, listBackups, PERSONA } from '../../support/util/conversation-store-sandbox.js';

// The real lock module, kept so that the tests can hold a real chat-file lock. The wrapper below holds the lock of one
// save open after its work is done, so that a test can run a delete while a save holds the lock.
const realLock = await import('../../../src/chat-file-lock.js');
let holdNextSave = null;
jest.unstable_mockModule('../../../src/chat-file-lock.js', () => ({
    ...realLock,
    withChatFileLockAsync: (filePath, callback, options) => {
        const hold = holdNextSave;
        holdNextSave = null;
        return realLock.withChatFileLockAsync(filePath, async () => {
            const result = await callback();
            if (hold) {
                hold.entered();
                await hold.open;
            }
            return result;
        }, options);
    },
}));

const { createConversation, deleteChat, createChat, loadChat, readConversation, saveChat } = await import('../../../src/conversation-store.js');
const { trySaveChat, updateChatRecords } = await import('../../../src/endpoints/chats.js');
const { getChatRecoveryPaths } = await import('../../../src/chat-recovery.js');
const { resolveConversationChatTarget } = await import('../../../src/conversation-paths.js');

let sandbox;
let user;
let conversationId;

beforeEach(() => {
    // The regular chat backup is throttled, and a second save inside the window leaves a timer that would fire after the test.
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sandbox = createSandboxUser();
    user = sandbox.user;
    conversationId = createConversation(user, {
        kind: 'group',
        personaId: PERSONA,
        characters: ['Nova.png', 'Orion.png'],
        id: 'conv_1700000000000_abcdef0123',
        chats: [{ id: 'main', name: 'Main', createdAt: 100 }],
    }).conversation.id;
    createChat(user, conversationId, { id: 'second', name: 'Second', createdAt: 200 });
});

afterEach(() => {
    holdNextSave = null;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    sandbox.cleanup();
});

const chatsDirectory = () => path.join(user.directories.conversations, conversationId, 'chats');
const chatFile = chatId => path.join(chatsDirectory(), `${chatId}.jsonl`);
const recoveryLatestPath = (chatId) => {
    const { recoveryTarget } = resolveConversationChatTarget(user.directories, { conversationId, chatId }, 25);
    return getChatRecoveryPaths(recoveryTarget).latestPath;
};

/** The error that a promise rejects with, or null. Attaching the handler at once keeps a rejection from going unhandled. */
const outcomeOf = promise => promise.then(() => null, error => error);

/** Starts a call so that a synchronous throw of it also becomes a rejection, as it does for an async function. */
const startAsync = work => (async () => work())();

describe('a delete of a chat while a save of it waits for the chat file lock', () => {
    test('removes the file after the save, refuses the save, and leaves no recovery copy', async () => {
        const release = await realLock.acquireChatFileLockAsync(chatFile('second'));
        const saving = outcomeOf(saveChat(user, conversationId, 'second', chat(2, { prefix: 's' })));
        const deleting = outcomeOf(startAsync(() => deleteChat(user, conversationId, 'second')));

        await release();

        expect(await deleting).toBeNull();
        expect(await saving).toMatchObject({ code: 'not_found' });
        expect(fs.readdirSync(chatsDirectory())).toEqual(['main.jsonl']);
        expect(fs.existsSync(recoveryLatestPath('second'))).toBe(false);
        expect(listBackups(user)).toEqual([]);
        expect(readConversation(user, conversationId).chats.map(item => item.id)).toEqual(['main']);
    });
});

describe('a delete of a chat while a save of it holds the chat file lock', () => {
    test('waits for the save, and then removes the file and the recovery copy that the save wrote', async () => {
        let enteredSave;
        const entered = new Promise((resolve) => {
            enteredSave = resolve;
        });
        let openSave;
        const open = new Promise((resolve) => {
            openSave = resolve;
        });
        holdNextSave = { entered: enteredSave, open };

        const saving = outcomeOf(saveChat(user, conversationId, 'second', chat(2, { prefix: 's' })));
        await entered;
        expect(fs.existsSync(chatFile('second'))).toBe(true);
        expect(fs.existsSync(recoveryLatestPath('second'))).toBe(true);

        const deleting = outcomeOf(startAsync(() => deleteChat(user, conversationId, 'second')));
        openSave();

        expect(await saving).toBeNull();
        expect(await deleting).toBeNull();
        expect(fs.readdirSync(chatsDirectory())).toEqual(['main.jsonl']);
        expect(fs.existsSync(recoveryLatestPath('second'))).toBe(false);
        expect(readConversation(user, conversationId).chats.map(item => item.id)).toEqual(['main']);
    });
});

describe('a delete of a chat while the same chat id is created again', () => {
    test('keeps the file that the second creation wrote', async () => {
        // A listed chat whose file is gone leaves the id free for createChat() while the delete waits for the lock.
        fs.rmSync(chatFile('second'));
        const release = await realLock.acquireChatFileLockAsync(chatFile('second'));
        const deleting = outcomeOf(startAsync(() => deleteChat(user, conversationId, 'second')));

        createChat(user, conversationId, { id: 'second', name: 'Again', createdAt: 300 });
        await release();

        expect(await deleting).toBeNull();
        expect(fs.existsSync(chatFile('second'))).toBe(true);
        expect(readConversation(user, conversationId).chats.map(item => item.id)).toEqual(['main', 'second']);
        expect(loadChat(user, conversationId, 'second')).toHaveLength(1);
    });
});

describe('trySaveChat with a check that runs under the lock', () => {
    test('writes nothing when the check throws, and releases the lock', async () => {
        const filePath = chatFile('second');
        const before = fs.readFileSync(filePath, 'utf8');

        await expect(trySaveChat(chat(2, { prefix: 's' }), filePath, false, user.profile.handle, 'second', user.directories.backups, {
            createDirectory: false,
            beforeSave: () => {
                throw new Error('refused');
            },
        })).rejects.toThrow('refused');

        expect(fs.readFileSync(filePath, 'utf8')).toBe(before);
        const release = await realLock.acquireChatFileLockAsync(filePath);
        await release();
    });
});

describe('updateChatRecords while the chat is deleted behind a held lock', () => {
    beforeEach(async () => {
        await saveChat(user, conversationId, 'second', chat(2, { prefix: 's' }));
    });

    test('answers missing and does not write the chat file back', async () => {
        const release = await realLock.acquireChatFileLockAsync(chatFile('second'));
        const updating = updateChatRecords(user, { conversationChat: { conversationId, chatId: 'second' } }, records => ({ records: [...records] }));
        const updated = updating.then(result => result, error => error);

        // What a delete that was queued ahead of the update does to the file before the update gets the lock.
        fs.rmSync(chatFile('second'));
        await release();

        expect(await updated).toEqual({ status: 'missing', reason: 'missing' });
        expect(fs.existsSync(chatFile('second'))).toBe(false);
    });

    test('rethrows an ENOENT that the save raises after it holds the lock', async () => {
        const filePath = chatFile('second');
        const originalOpenSync = fs.openSync;
        jest.spyOn(fs, 'openSync').mockImplementation((target, flags, ...rest) => {
            if (String(target) === filePath && flags === 'r+') {
                throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
            }
            return originalOpenSync(target, flags, ...rest);
        });

        await expect(updateChatRecords(user, { conversationChat: { conversationId, chatId: 'second' } }, records => ({ records: [...records, line('reply', 'written by the server', { minute: 50 })] })))
            .rejects.toMatchObject({ code: 'ENOENT' });
        expect(loadChat(user, conversationId, 'second')).toHaveLength(3);
    });
});
