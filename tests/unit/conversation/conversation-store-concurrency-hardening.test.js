import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { chat, createSandboxUser, header, line, PERSONA } from '../../support/util/conversation-store-sandbox.js';
import { buildLegacySettingsFixture } from '../../support/util/conversation-legacy-fixture.js';
import { populateUser, ROLEPLAY_GROUP_FILE } from '../../support/util/conversation-migration-harness.js';

// Child process tests spawn real Node runtimes on Windows, which can exceed Jest's 5 s default.
jest.setTimeout(30_000);

const realLock = await import('../../../src/chat-file-lock.js');
let holdNextLock = null;
let beforeNextLock = null;

jest.unstable_mockModule('../../../src/chat-file-lock.js', () => ({
    ...realLock,
    withChatFileLockAsync: async (filePath, callback, options) => {
        if (beforeNextLock && beforeNextLock.matches(filePath)) {
            const hook = beforeNextLock;
            beforeNextLock = null;
            await hook.run();
        }
        const hold = holdNextLock && holdNextLock.matches(filePath) ? holdNextLock : null;
        if (hold) {
            holdNextLock = null;
        }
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

const {
    ConversationStoreError,
    createChat,
    createChatFromMessages,
    createConversation,
    deleteConversation,
    listConversations,
    loadChat,
    readCharacterState,
    readConversation,
    readConversationFolders,
    saveChat,
    updateCharacterState,
    updateConversationFolders,
} = await import('../../../src/conversation-store.js');
const { DONE_MARKER_FILE_NAME, MARKER_FILE_NAME, runMigration } = await import('../../../src/conversation-migration.js');
const { getChatRecoveryPaths } = await import('../../../src/chat-recovery.js');
const { getCharactersJsonPath, getFoldersJsonPath, resolveConversationChatTarget } = await import('../../../src/conversation-paths.js');
const { isFileLockHeld, lockFileSync } = await import('../../../src/file-lock.js');

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const configPath = fileURLToPath(new URL('../../../default/config.yaml', import.meta.url));
const utilUrl = new URL('../../../src/util.js', import.meta.url).href;
const storeUrl = new URL('../../../src/conversation-store.js', import.meta.url).href;
const migrationUrl = new URL('../../../src/conversation-migration.js', import.meta.url).href;
const lockUrl = new URL('../../../src/chat-file-lock.js', import.meta.url).href;

const messages = (count = 2, prefix = 'm') => Array.from(
    { length: count },
    (_, index) => line(`${prefix}${index}`, `${prefix} text ${index}`, { user: index % 2 === 1, minute: index }),
);

async function codeOfAsync(promise) {
    try {
        await promise;
    } catch (error) {
        return error instanceof ConversationStoreError ? error.code : error;
    }
    return undefined;
}

function outcomeOf(promise) {
    return promise.then(() => null, error => error);
}

function spawnModule(script) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        stdout += chunk;
    });
    child.stderr.on('data', chunk => {
        stderr += chunk;
    });
    const exit = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
    const waitForOutput = (marker) => new Promise((resolve, reject) => {
        if (stdout.includes(marker)) {
            resolve();
            return;
        }
        const onData = () => {
            if (stdout.includes(marker)) {
                cleanup();
                resolve();
            }
        };
        const onExit = (code, signal) => {
            cleanup();
            reject(new Error(`Child exited before "${marker}" (code=${code}, signal=${signal}): ${stderr || stdout}`));
        };
        const cleanup = () => {
            child.stdout.off('data', onData);
            child.off('close', onExit);
        };
        child.stdout.on('data', onData);
        child.once('close', onExit);
    });
    return { child, exit, waitForOutput };
}

async function waitUntil(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() >= deadline) {
            throw new Error('Timed out waiting for asynchronous cleanup condition.');
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

describe('createChatFromMessages concurrency hardening', () => {
    let sandbox;
    let user;
    let conversationId;

    beforeEach(() => {
        // Regular chat backups use a throttled timer that would outlive the test without fake timers.
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        sandbox = createSandboxUser();
        user = sandbox.user;
        conversationId = createConversation(user, {
            kind: 'direct',
            personaId: PERSONA,
            characters: ['Nova.png'],
            id: 'conv_1700000000000_create0001',
            chats: [{ id: 'main', name: 'Main', createdAt: 100 }],
        }).conversation.id;
    });

    afterEach(() => {
        holdNextLock = null;
        beforeNextLock = null;
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        jest.restoreAllMocks();
        sandbox.cleanup();
    });

    const chatFile = chatId => path.join(user.directories.conversations, conversationId, 'chats', `${chatId}.jsonl`);
    const recoveryLatestPath = (chatId) => {
        const { recoveryTarget } = resolveConversationChatTarget(user.directories, { conversationId, chatId }, 25);
        return getChatRecoveryPaths(recoveryTarget).latestPath;
    };

    test('refuses with exists and preserves a concurrently created 1-row chat without deleting it', async () => {
        const targetPath = chatFile('race-chat');
        beforeNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(targetPath),
            run: () => {
                createChat(user, conversationId, { id: 'race-chat', name: 'Live One-Row' });
            },
        };

        const code = await codeOfAsync(createChatFromMessages(user, conversationId, {
            id: 'race-chat',
            name: 'Competing Branch',
            messages: messages(2, 'branch'),
        }));

        expect(code).toBe('exists');
        expect(fs.existsSync(targetPath)).toBe(true);
        expect(loadChat(user, conversationId, 'race-chat')).toEqual([header()]);
        expect(readConversation(user, conversationId).chats.find(item => item.id === 'race-chat')).toMatchObject({
            id: 'race-chat',
            name: 'Live One-Row',
        });
    });

    test('keeps the winning chat and its recovery snapshot when two createChatFromMessages calls race on the same id', async () => {
        const [first, second] = await Promise.allSettled([
            createChatFromMessages(user, conversationId, { id: 'shared-branch', name: 'First', messages: messages(2, 'first') }),
            createChatFromMessages(user, conversationId, { id: 'shared-branch', name: 'Second', messages: messages(3, 'second') }),
        ]);

        const fulfilled = [first, second].filter(result => result.status === 'fulfilled');
        const rejected = [first, second].filter(result => result.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toBeInstanceOf(ConversationStoreError);
        expect(rejected[0].reason.code).toBe('exists');

        const winner = fulfilled[0].value;
        const stored = loadChat(user, conversationId, 'shared-branch');
        expect(stored[0].chat_metadata.integrity).toBe(winner.integrity);
        expect(fs.existsSync(recoveryLatestPath('shared-branch'))).toBe(true);
        expect(readConversation(user, conversationId).chats.filter(item => item.id === 'shared-branch')).toHaveLength(1);
    });

    test('keeps a stray unlisted file on disk when it appears before the chat lock is acquired', async () => {
        const targetPath = chatFile('late-stray');
        const strayBytes = JSON.stringify(header({ stray: true }));
        beforeNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(targetPath),
            run: () => {
                fs.writeFileSync(targetPath, strayBytes);
            },
        };

        const code = await codeOfAsync(createChatFromMessages(user, conversationId, {
            id: 'late-stray',
            messages: messages(2, 'new'),
        }));

        expect(code).toBe('exists');
        expect(fs.readFileSync(targetPath, 'utf8')).toBe(strayBytes);
        expect(readConversation(user, conversationId).chats.map(item => item.id)).toEqual(['main']);
    });

    test('discardUnlistedChat never deletes a chat file or recovery copy when listing already contains the id', async () => {
        const targetPath = chatFile('listed-on-error');
        const convJsonPath = path.join(user.directories.conversations, conversationId, 'conversation.json');
        const originalReadFileSync = fs.readFileSync;
        let injectedConcurrentList = false;

        // Intercept the listing read inside mutateConversation to simulate another writer listing the chat before a write failure.
        jest.spyOn(fs, 'readFileSync').mockImplementation((filePath, ...rest) => {
            if (!injectedConcurrentList && path.resolve(String(filePath)) === path.resolve(convJsonPath) && fs.existsSync(targetPath)) {
                injectedConcurrentList = true;
                const current = JSON.parse(originalReadFileSync(convJsonPath, 'utf8'));
                current.chats.push({
                    id: 'listed-on-error',
                    name: 'Concurrent Live Chat',
                    createdAt: 250,
                    readThrough: '',
                    followupCount: 0,
                    lastAutoMessageAt: 0,
                    lastActivity: 0,
                    sessionMarkers: {},
                });
                fs.writeFileSync(convJsonPath, JSON.stringify(current, null, 4));
                throw Object.assign(new Error('transient read error'), { code: 'EIO' });
            }
            return originalReadFileSync(filePath, ...rest);
        });

        await expect(createChatFromMessages(user, conversationId, {
            id: 'listed-on-error',
            messages: messages(2, 'kept'),
        })).rejects.toMatchObject({ code: 'EIO' });

        jest.restoreAllMocks();
        expect(fs.existsSync(targetPath)).toBe(true);
        expect(fs.existsSync(recoveryLatestPath('listed-on-error'))).toBe(true);
        expect(readConversation(user, conversationId).chats.some(item => item.id === 'listed-on-error')).toBe(true);
    });

    test('discardUnlistedChat removes an unlisted chat file and its recovery copy when listing fails', async () => {
        const targetPath = chatFile('unlisted-rollback');
        const convJsonPath = path.join(user.directories.conversations, conversationId, 'conversation.json');
        const originalRenameSync = fs.renameSync;

        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (path.resolve(String(to)) === path.resolve(convJsonPath)) {
                throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
            }
            return originalRenameSync(from, to);
        });

        await expect(createChatFromMessages(user, conversationId, {
            id: 'unlisted-rollback',
            messages: messages(2, 'rollback'),
        })).rejects.toMatchObject({ code: 'ENOSPC' });

        jest.restoreAllMocks();
        expect(fs.existsSync(targetPath)).toBe(false);
        expect(fs.existsSync(recoveryLatestPath('unlisted-rollback'))).toBe(false);
        expect(readConversation(user, conversationId).chats.map(item => item.id)).toEqual(['main']);
    });

    test('discardUnlistedChat clears recovery state when the conversation folder disappears before locking', async () => {
        const targetPath = chatFile('gone-before-lock');
        const convDir = path.join(user.directories.conversations, conversationId);
        const convJsonPath = path.join(convDir, 'conversation.json');
        const originalRenameSync = fs.renameSync;
        const originalRealpathSync = fs.realpathSync;
        const originalLstatSync = fs.lstatSync;
        let listingFailed = false;
        let readyForExistsCheck = false;
        let removed = false;

        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (path.resolve(String(to)) === path.resolve(convJsonPath)) {
                listingFailed = true;
                throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
            }
            return originalRenameSync(from, to);
        });
        jest.spyOn(fs, 'realpathSync').mockImplementation((target, ...rest) => {
            if (listingFailed && path.resolve(String(target)) === path.resolve(targetPath)) {
                readyForExistsCheck = true;
            }
            return originalRealpathSync(target, ...rest);
        });
        jest.spyOn(fs, 'lstatSync').mockImplementation((target, ...rest) => {
            const stats = originalLstatSync(target, ...rest);
            if (readyForExistsCheck && !removed && path.resolve(String(target)) === path.resolve(convDir)) {
                removed = true;
                // Remove the conversations root after the existence check succeeds so the folder lock fails with not_found.
                fs.rmSync(user.directories.conversations, { recursive: true, force: true });
            }
            return stats;
        });

        await expect(createChatFromMessages(user, conversationId, {
            id: 'gone-before-lock',
            messages: messages(2, 'orphan'),
        })).rejects.toMatchObject({ code: 'ENOSPC' });

        expect(removed).toBe(true);
        expect(console.warn).not.toHaveBeenCalled();
        jest.restoreAllMocks();
        expect(fs.existsSync(recoveryLatestPath('gone-before-lock'))).toBe(false);
    });
});

describe('createConversation direct-conversation serialization', () => {
    let sandbox;
    let user;

    beforeEach(() => {
        sandbox = createSandboxUser();
        user = sandbox.user;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        sandbox.cleanup();
    });

    test('cross-process concurrent direct creates produce exactly one conversation', async () => {
        const releasePath = path.join(sandbox.root, 'release-direct-create');
        const makeChildScript = (label, pauseOnScan) => `
            import fs from 'node:fs';
            import { setConfigFilePath } from ${JSON.stringify(utilUrl)};
            setConfigFilePath(${JSON.stringify(configPath)});
            globalThis.DATA_ROOT = ${JSON.stringify(sandbox.root)};
            const { createConversation } = await import(${JSON.stringify(storeUrl)});
            const user = ${JSON.stringify(user)};
            ${pauseOnScan ? `
            const origReaddir = fs.readdirSync.bind(fs);
            let paused = false;
            fs.readdirSync = (dir, ...args) => {
                const result = origReaddir(dir, ...args);
                if (!paused && String(dir) === user.directories.conversations) {
                    paused = true;
                    process.stdout.write('${label}-locked\\n');
                    while (!fs.existsSync(${JSON.stringify(releasePath)})) {
                        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
                    }
                }
                return result;
            };
            ` : `process.stdout.write('${label}-starting\\n');`}
            const outcome = createConversation(user, { kind: 'direct', personaId: ${JSON.stringify(PERSONA)}, characters: ['Nova.png'] });
            process.stdout.write('RESULT:' + JSON.stringify({ id: outcome.conversation.id, created: outcome.created }) + '\\n');
        `;

        const first = spawnModule(makeChildScript('first', true));
        await first.waitForOutput('first-locked');

        const second = spawnModule(makeChildScript('second', false));
        await second.waitForOutput('second-starting');
        // Allow the second process to reach the direct-create lock before releasing the first process.
        await new Promise(resolve => setTimeout(resolve, 150));
        fs.writeFileSync(releasePath, 'go');

        const [firstExit, secondExit] = await Promise.all([first.exit, second.exit]);
        expect(firstExit.code).toBe(0);
        expect(secondExit.code).toBe(0);

        const parseResult = (output) => JSON.parse(output.split('\n').find(entry => entry.startsWith('RESULT:')).slice('RESULT:'.length));
        const firstResult = parseResult(firstExit.stdout);
        const secondResult = parseResult(secondExit.stdout);

        expect(firstResult.id).toBe(secondResult.id);
        expect([firstResult.created, secondResult.created].sort()).toEqual([false, true]);
        expect(listConversations(user).conversations).toHaveLength(1);
        expect(fs.readdirSync(user.directories.conversations)).toEqual([firstResult.id]);
    });
});

describe('deleteConversation serialization against in-flight chat saves', () => {
    let sandbox;
    let user;
    let conversationId;

    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        sandbox = createSandboxUser();
        user = sandbox.user;
        conversationId = createConversation(user, {
            kind: 'group',
            personaId: PERSONA,
            characters: ['Nova.png', 'Orion.png'],
            id: 'conv_1700000000000_delete0001',
            chats: [{ id: 'main', name: 'Main', createdAt: 100 }],
        }).conversation.id;
    });

    afterEach(() => {
        holdNextLock = null;
        beforeNextLock = null;
        jest.restoreAllMocks();
        sandbox.cleanup();
    });

    const convDirectory = () => path.join(user.directories.conversations, conversationId);
    const chatFile = (chatId = 'main') => path.join(convDirectory(), 'chats', `${chatId}.jsonl`);
    const recoveryLatestPath = (chatId = 'main') => {
        const { recoveryTarget } = resolveConversationChatTarget(user.directories, { conversationId, chatId }, 25);
        return getChatRecoveryPaths(recoveryTarget).latestPath;
    };

    test('defers folder removal behind an active in-process saveChat and refuses queued saves immediately', async () => {
        const targetPath = chatFile('main');
        let enteredSave;
        const entered = new Promise(resolve => {
            enteredSave = resolve;
        });
        let openSave;
        const open = new Promise(resolve => {
            openSave = resolve;
        });
        holdNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(targetPath),
            entered: enteredSave,
            open,
        };

        const firstSave = outcomeOf(saveChat(user, conversationId, 'main', chat(2, { prefix: 's' }), { deferBackup: true }));
        await entered;
        expect(fs.existsSync(recoveryLatestPath('main'))).toBe(true);

        const queuedSave = outcomeOf(saveChat(user, conversationId, 'main', chat(3, { prefix: 'q' }), { deferBackup: true }));

        deleteConversation(user, conversationId);
        // Unlisting happens synchronously so readers and queued saves immediately see the conversation as deleted.
        expect(() => readConversation(user, conversationId)).toThrow(expect.objectContaining({ code: 'not_found' }));

        openSave();
        expect(await firstSave).toBeNull();
        expect(await queuedSave).toMatchObject({ code: 'not_found' });

        await waitUntil(() => !fs.existsSync(convDirectory()));
        expect(fs.existsSync(convDirectory())).toBe(false);
        expect(fs.existsSync(recoveryLatestPath('main'))).toBe(false);
    });

    test('aborts deferred chat and folder removal when a conversation is recreated with the same id before chat locks are acquired', async () => {
        const targetPath = chatFile('main');
        let enteredSave;
        const entered = new Promise(resolve => {
            enteredSave = resolve;
        });
        let openSave;
        const open = new Promise(resolve => {
            openSave = resolve;
        });
        holdNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(targetPath),
            entered: enteredSave,
            open,
        };

        const firstSave = outcomeOf(saveChat(user, conversationId, 'main', chat(2, { prefix: 'old' }), { deferBackup: true }));
        await entered;
        expect(fs.existsSync(recoveryLatestPath('main'))).toBe(true);

        deleteConversation(user, conversationId);

        fs.rmSync(convDirectory(), { recursive: true, force: true });
        createConversation(user, {
            kind: 'group',
            personaId: PERSONA,
            characters: ['Nova.png', 'Orion.png'],
            id: conversationId,
            chats: [
                { id: 'main', name: 'Recreated Main', createdAt: 500, records: chat(2, { prefix: 'fresh' }) },
                { id: 'extra', name: 'Fresh Extra', createdAt: 600, records: chat(2, { prefix: 'extra' }) },
            ],
        });

        openSave();
        expect(await firstSave).toBeNull();

        // Acquire both locks after releasing the save so queued deferred cleanup runs before the assertions.
        await realLock.withChatFileLockAsync(targetPath, () => {}, { createDirectory: false });
        await realLock.withChatFileLockAsync(convDirectory(), () => {}, { createDirectory: false });
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(fs.existsSync(convDirectory())).toBe(true);
        expect(fs.existsSync(targetPath)).toBe(true);
        expect(readConversation(user, conversationId).chats.map(item => ({ id: item.id, name: item.name }))).toEqual([
            { id: 'main', name: 'Recreated Main' },
            { id: 'extra', name: 'Fresh Extra' },
        ]);
        const stored = loadChat(user, conversationId, 'main');
        expect(stored).toHaveLength(3);
        expect(stored[1].mes).toBe('fresh text 0');
        expect(fs.existsSync(recoveryLatestPath('main'))).toBe(true);
        expect(console.error).not.toHaveBeenCalled();
    });

    test('aborts deferred folder removal when a conversation is recreated with the same id before the folder lock is acquired', async () => {
        const targetPath = chatFile('main');
        let enteredSave;
        const entered = new Promise(resolve => {
            enteredSave = resolve;
        });
        let openSave;
        const open = new Promise(resolve => {
            openSave = resolve;
        });
        let recreatedDone;
        const recreated = new Promise(resolve => {
            recreatedDone = resolve;
        });
        holdNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(targetPath),
            entered: enteredSave,
            open,
        };
        beforeNextLock = {
            matches: filePath => path.resolve(filePath) === path.resolve(convDirectory()),
            run: async () => {
                fs.rmSync(convDirectory(), { recursive: true, force: true });
                createConversation(user, {
                    kind: 'group',
                    personaId: PERSONA,
                    characters: ['Nova.png', 'Orion.png'],
                    id: conversationId,
                    chats: [{ id: 'main', name: 'Recreated Before Folder Lock', createdAt: 700, records: chat(2, { prefix: 'reborn' }) }],
                });
                await saveChat(user, conversationId, 'main', chat(3, { prefix: 'reborn' }), { deferBackup: true });
                recreatedDone();
            },
        };

        const firstSave = outcomeOf(saveChat(user, conversationId, 'main', chat(2, { prefix: 'old' }), { deferBackup: true }));
        await entered;

        deleteConversation(user, conversationId);
        openSave();
        expect(await firstSave).toBeNull();
        await recreated;

        // Yield once before acquiring the folder lock so deferred cleanup enters the lock queue first.
        await new Promise(resolve => setTimeout(resolve, 0));
        await realLock.withChatFileLockAsync(convDirectory(), () => {}, { createDirectory: false });
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(fs.existsSync(convDirectory())).toBe(true);
        expect(readConversation(user, conversationId).chats).toHaveLength(1);
        expect(readConversation(user, conversationId).chats[0]).toMatchObject({
            id: 'main',
            name: 'Recreated Before Folder Lock',
        });
        const stored = loadChat(user, conversationId, 'main');
        expect(stored).toHaveLength(4);
        expect(stored[1].mes).toBe('reborn text 0');
        expect(fs.existsSync(recoveryLatestPath('main'))).toBe(true);
        expect(console.error).not.toHaveBeenCalled();
    });

    test('waits for a cross-process chat file lock holder before deleting chat files and conversation directory', async () => {
        const targetPath = chatFile('main');
        const holderReleasePath = path.join(sandbox.root, 'release-chat-lock');
        const holderScript = `
            import fs from 'node:fs';
            import { acquireChatFileLockAsync } from ${JSON.stringify(lockUrl)};
            const filePath = ${JSON.stringify(targetPath)};
            const release = await acquireChatFileLockAsync(filePath, { createDirectory: false });
            try {
                process.stdout.write('chat-locked\\n');
                while (!fs.existsSync(${JSON.stringify(holderReleasePath)})) {
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
                }
                const existedWhileLocked = fs.existsSync(filePath);
                process.stdout.write('EXISTED:' + existedWhileLocked + '\\n');
            } finally {
                await release();
            }
        `;
        const holder = spawnModule(holderScript);
        await holder.waitForOutput('chat-locked');

        // Run deleteConversation in a second process so the parent can release the holder after deleteConversation blocks on the lock.
        const deleterScript = `
            import { setConfigFilePath } from ${JSON.stringify(utilUrl)};
            setConfigFilePath(${JSON.stringify(configPath)});
            globalThis.DATA_ROOT = ${JSON.stringify(sandbox.root)};
            const { deleteConversation } = await import(${JSON.stringify(storeUrl)});
            process.stdout.write('delete-starting\\n');
            deleteConversation(${JSON.stringify(user)}, ${JSON.stringify(conversationId)});
            process.stdout.write('delete-finished\\n');
        `;
        const deleter = spawnModule(deleterScript);
        await deleter.waitForOutput('delete-starting');
        await new Promise(resolve => setTimeout(resolve, 150));

        expect(fs.existsSync(targetPath)).toBe(true);
        fs.writeFileSync(holderReleasePath, 'go');

        const [holderExit, deleterExit] = await Promise.all([holder.exit, deleter.exit]);
        expect(holderExit.code).toBe(0);
        expect(holderExit.stdout).toContain('EXISTED:true');
        expect(deleterExit.code).toBe(0);
        expect(deleterExit.stdout).toContain('delete-finished');
        expect(fs.existsSync(convDirectory())).toBe(false);
        expect(fs.readdirSync(user.directories.conversations)).toEqual([]);
    });
});

describe('locked corrupt-JSON quarantine for characters.json and folders.json', () => {
    let sandbox;
    let user;

    beforeEach(() => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        sandbox = createSandboxUser();
        user = sandbox.user;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        sandbox.cleanup();
    });

    test('re-reads characters.json under lock and keeps valid JSON written by a concurrent writer without quarantining', () => {
        updateCharacterState(user, 'Nova.png', { statusOverride: 'dnd' });
        const filePath = getCharactersJsonPath(user.directories);
        const lockPath = realLock.getChatFileLockPath(filePath);
        const originalReadFileSync = fs.readFileSync;
        let readCount = 0;
        let lockedOnSecondRead = false;

        jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
            if (path.resolve(String(target)) === path.resolve(filePath)) {
                readCount++;
                if (readCount === 1) {
                    return '{ torn write';
                }
                lockedOnSecondRead = isFileLockHeld(lockPath);
            }
            return originalReadFileSync(target, ...rest);
        });

        const state = readCharacterState(user);

        expect(readCount).toBe(2);
        expect(lockedOnSecondRead).toBe(true);
        expect(state.characters['Nova.png']).toEqual({ statusOverride: 'dnd' });
        expect(fs.existsSync(filePath)).toBe(true);
        expect(fs.readdirSync(user.directories.conversations).some(name => name.includes('.corrupt-'))).toBe(false);
    });

    test('re-reads folders.json under lock and keeps valid JSON written by a concurrent writer without quarantining', () => {
        updateConversationFolders(user, PERSONA, [{ op: 'createFolder', id: 'fld_1764000000000_a1b2c3d4e5f6', name: 'Work' }]);
        const filePath = getFoldersJsonPath(user.directories);
        const lockPath = realLock.getChatFileLockPath(filePath);
        const originalReadFileSync = fs.readFileSync;
        let readCount = 0;
        let lockedOnSecondRead = false;

        jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
            if (path.resolve(String(target)) === path.resolve(filePath)) {
                readCount++;
                if (readCount === 1) {
                    return '{ torn write';
                }
                lockedOnSecondRead = isFileLockHeld(lockPath);
            }
            return originalReadFileSync(target, ...rest);
        });

        const folders = readConversationFolders(user);

        expect(readCount).toBe(2);
        expect(lockedOnSecondRead).toBe(true);
        expect(folders.personas[PERSONA].folders).toHaveLength(1);
        expect(fs.existsSync(filePath)).toBe(true);
        expect(fs.readdirSync(user.directories.conversations).some(name => name.includes('.corrupt-'))).toBe(false);
    });

    test('holds the file lock while renaming genuinely corrupt characters.json and folders.json', () => {
        const charactersPath = getCharactersJsonPath(user.directories);
        const foldersPath = getFoldersJsonPath(user.directories);
        fs.writeFileSync(charactersPath, '{ corrupt characters');
        fs.writeFileSync(foldersPath, '{ corrupt folders');

        const originalRenameSync = fs.renameSync;
        const lockStates = {};
        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            const resolved = path.resolve(String(from));
            if (resolved === path.resolve(charactersPath)) {
                lockStates.characters = isFileLockHeld(realLock.getChatFileLockPath(charactersPath));
            }
            if (resolved === path.resolve(foldersPath)) {
                lockStates.folders = isFileLockHeld(realLock.getChatFileLockPath(foldersPath));
            }
            return originalRenameSync(from, to);
        });

        expect(readCharacterState(user)).toEqual({ version: 1, characters: {} });
        expect(readConversationFolders(user)).toEqual({ version: 1, personas: {} });
        expect(lockStates).toEqual({ characters: true, folders: true });
    });

    test('never quarantines characters.json or folders.json when another holder owns the lock', () => {
        const charactersPath = getCharactersJsonPath(user.directories);
        const foldersPath = getFoldersJsonPath(user.directories);
        fs.writeFileSync(charactersPath, '{ mid-write');
        fs.writeFileSync(foldersPath, '{ mid-write');

        const releaseCharacters = realLock.acquireChatFileLock(charactersPath);
        const releaseFolders = realLock.acquireChatFileLock(foldersPath);
        try {
            expect(() => readCharacterState(user)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(() => readConversationFolders(user)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(fs.existsSync(charactersPath)).toBe(true);
            expect(fs.existsSync(foldersPath)).toBe(true);
            expect(fs.readdirSync(user.directories.conversations).some(name => name.includes('.corrupt-'))).toBe(false);
        } finally {
            releaseFolders();
            releaseCharacters();
        }
    });

    test.each(['EBUSY', 'EACCES', 'EPERM'])('never quarantines characters.json or folders.json on transient %s read errors', (code) => {
        const charactersPath = getCharactersJsonPath(user.directories);
        const foldersPath = getFoldersJsonPath(user.directories);
        fs.writeFileSync(charactersPath, JSON.stringify({ version: 1, characters: { 'Nova.png': { statusOverride: 'dnd' } } }));
        fs.writeFileSync(foldersPath, JSON.stringify({ version: 1, personas: {} }));

        const originalReadFileSync = fs.readFileSync;
        jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
            const resolved = path.resolve(String(target));
            if (resolved === path.resolve(charactersPath) || resolved === path.resolve(foldersPath)) {
                throw Object.assign(new Error(`transient ${code}`), { code });
            }
            return originalReadFileSync(target, ...rest);
        });

        expect(() => readCharacterState(user)).toThrow(expect.objectContaining({ code }));
        expect(() => readConversationFolders(user)).toThrow(expect.objectContaining({ code }));
        expect(fs.existsSync(charactersPath)).toBe(true);
        expect(fs.existsSync(foldersPath)).toBe(true);
        expect(fs.readdirSync(user.directories.conversations).some(name => name.includes('.corrupt-'))).toBe(false);
    });
});

describe('runMigration cross-process locking', () => {
    let sandbox;

    beforeEach(() => {
        sandbox = createSandboxUser();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        sandbox.cleanup();
    });

    function createLegacyUser() {
        const fixture = buildLegacySettingsFixture();
        const userDirectories = {
            ...sandbox.user.directories,
            groups: path.join(sandbox.root, 'groups'),
            userImages: path.join(sandbox.root, 'user', 'images'),
        };
        const populated = populateUser('migration-race-user', userDirectories, {
            settings: fixture.settings,
            groups: { [ROLEPLAY_GROUP_FILE.id]: ROLEPLAY_GROUP_FILE },
        });
        return { user: populated.user, settingsPath: populated.settingsPath, fixture };
    }

    test('serializes concurrent cross-process runMigration calls so migration runs once with zero duplicates', async () => {
        const { user, settingsPath } = createLegacyUser();
        const initialVersion = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))._version ?? 0;
        const releasePath = path.join(sandbox.root, 'release-migration');
        const lockPath = path.join(user.directories.conversations, `${DONE_MARKER_FILE_NAME}.lock`);

        const makeChildScript = (label, pauseInsideLock) => `
            import fs from 'node:fs';
            import { setConfigFilePath } from ${JSON.stringify(utilUrl)};
            setConfigFilePath(${JSON.stringify(configPath)});
            globalThis.DATA_ROOT = ${JSON.stringify(sandbox.root)};
            const { runMigration } = await import(${JSON.stringify(migrationUrl)});
            const user = ${JSON.stringify(user)};
            ${pauseInsideLock ? `
            const origRead = fs.readFileSync.bind(fs);
            let paused = false;
            fs.readFileSync = (target, ...args) => {
                if (!paused && String(target) === ${JSON.stringify(settingsPath)}) {
                    paused = true;
                    process.stdout.write('${label}-locked\\n');
                    while (!fs.existsSync(${JSON.stringify(releasePath)})) {
                        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
                    }
                }
                return origRead(target, ...args);
            };
            ` : `
            const { default: lockfile } = await import('proper-lockfile');
            const originalLockSync = lockfile.lockSync;
            lockfile.lockSync = (file, options) => {
                try {
                    return originalLockSync(file, options);
                } catch (error) {
                    if (options?.lockfilePath === ${JSON.stringify(lockPath)} && error.code === 'ELOCKED') {
                        lockfile.lockSync = originalLockSync;
                        process.stdout.write('${label}-contended\\n');
                        // lockFileSync() gives up after a few seconds, and a slow runner can need longer for the migration that the first process does now.
                        while (fs.existsSync(${JSON.stringify(lockPath)})) {
                            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
                        }
                    }
                    throw error;
                }
            };
            `}
            const result = runMigration(user);
            process.stdout.write('RESULT:' + JSON.stringify({ state: result.state, hasReport: Boolean(result.report), migratedConversations: result.report?.migrated?.conversations ?? 0 }) + '\\n');
        `;

        const first = spawnModule(makeChildScript('first', true));
        let second;
        let firstExit;
        try {
            await first.waitForOutput('first-locked');
            second = spawnModule(makeChildScript('second', false));
            await second.waitForOutput('second-contended');
        } finally {
            fs.writeFileSync(releasePath, 'go');
            firstExit = await first.exit;
        }
        const secondExit = await second.exit;
        assert.equal(firstExit.code, 0, `First child (signal=${firstExit.signal}): ${firstExit.stderr}`);
        assert.equal(secondExit.code, 0, `Second child (signal=${secondExit.signal}): ${secondExit.stderr}`);

        const parseResult = (output) => JSON.parse(output.split('\n').find(entry => entry.startsWith('RESULT:')).slice('RESULT:'.length));
        const firstResult = parseResult(firstExit.stdout);
        const secondResult = parseResult(secondExit.stdout);

        expect(firstResult.state).toBe('migrated');
        expect(secondResult.state).toBe('migrated');
        expect([firstResult.hasReport, secondResult.hasReport].sort()).toEqual([false, true]);

        const expectedCount = firstResult.hasReport ? firstResult.migratedConversations : secondResult.migratedConversations;
        expect(expectedCount).toBeGreaterThan(0);
        expect(listConversations(user).conversations).toHaveLength(expectedCount);
        expect(fs.existsSync(path.join(user.directories.conversations, DONE_MARKER_FILE_NAME))).toBe(true);
        expect(fs.existsSync(path.join(user.directories.conversations, MARKER_FILE_NAME))).toBe(false);
        expect(fs.existsSync(path.join(user.directories.conversations, `${DONE_MARKER_FILE_NAME}.lock`))).toBe(false);

        const finalSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        expect(finalSettings.extension_settings.sillybunny_conversation.version).toBe(2);
        expect(finalSettings._version).toBe(initialVersion + 1);
    });

    test('runMigration fails fast with ELOCKED when the same process already holds the migration lock', () => {
        const { user } = createLegacyUser();
        const donePath = path.join(user.directories.conversations, DONE_MARKER_FILE_NAME);
        const lockPath = `${donePath}.lock`;
        const release = lockFileSync({ filePath: donePath, lockPath, stale: 30_000, update: 10_000 });
        try {
            expect(() => runMigration(user)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
        } finally {
            release();
        }
    });
});
