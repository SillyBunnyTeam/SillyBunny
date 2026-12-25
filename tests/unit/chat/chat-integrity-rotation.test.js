/* global globalThis */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

function chatWithIntegrity(integrity, message) {
    return [
        {
            chat_metadata: { integrity },
            user_name: 'unused',
            character_name: 'unused',
        },
        {
            name: 'User',
            is_user: true,
            send_date: '2026-06-06T00:00:00.000Z',
            mes: message,
        },
    ];
}

function chatWithMessages(integrity, messages) {
    return [
        {
            chat_metadata: { integrity },
            user_name: 'unused',
            character_name: 'unused',
        },
        ...messages.map((message, index) => ({
            name: index % 2 === 0 ? 'User' : 'Assistant',
            is_user: index % 2 === 0,
            send_date: `2026-06-06T00:00:${String(index).padStart(2, '0')}.000Z`,
            mes: message,
        })),
    ];
}

function noncanonicalChat(integrity) {
    const payload = chatWithIntegrity(integrity, 'café');
    payload[0].chat_metadata.layout = { alpha: 1, beta: 2 };

    return {
        payload,
        serialized: `\r\n{ "unknown_header": true, "character_name": "Original", "chat_metadata": { "layout": { "beta": 2, "alpha": 1 }, "integrity": ${JSON.stringify(integrity)} }, "user_name": "Original" }\r\n\r\n{"mes":"caf\\u00e9","send_date":"2026-06-06T00:00:00.000Z","is_user":true,"name":"User"}\r\n`,
    };
}

async function readHeader(filePath) {
    const content = await fs.readFile(filePath, 'utf8');
    return JSON.parse(content.split('\n')[0]);
}

describe('chat integrity rotation', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test('rotates integrity on save and rejects stale second writers', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const sharedIntegrity = 'shared-integrity';
        await fs.writeFile(chatFile, chatWithIntegrity(sharedIntegrity, 'original').map(JSON.stringify).join('\n'));

        const firstResult = await trySaveChat(
            chatWithIntegrity(sharedIntegrity, 'device one'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        );

        expect(firstResult?.integrity).toEqual(expect.any(String));
        expect(firstResult.integrity).not.toBe(sharedIntegrity);
        await expect(readHeader(chatFile)).resolves.toMatchObject({
            chat_metadata: { integrity: firstResult.integrity },
        });

        await expect(trySaveChat(
            chatWithIntegrity(sharedIntegrity, 'stale device two'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);
    });

    test('rejects an abandoned older save that arrives after a newer save of the same slug', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-late-abandoned-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        await fs.writeFile(chatFile, chatWithMessages('loaded-integrity', ['one']).map(JSON.stringify).join('\n'));

        // The client abandons a hung save after its hard timeout and sends the next one with the same slug.
        const newer = await trySaveChat(chatWithMessages('loaded-integrity', ['one', 'two', 'three']), chatFile, false, 'test-user', 'Test Card', backupDir);
        const newerContent = await fs.readFile(chatFile, 'utf8');
        expect(newer.integrity).not.toBe('loaded-integrity');

        await expect(trySaveChat(chatWithMessages('loaded-integrity', ['one', 'two']), chatFile, false, 'test-user', 'Test Card', backupDir))
            .rejects.toThrow(/integrity/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(newerContent);
    });

    test('rejects the second writer after a slugless chat receives its first integrity value', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-slugless-stale-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        await fs.writeFile(chatFile, chatWithIntegrity(undefined, 'original').map(JSON.stringify).join('\n'));

        const firstWriter = chatWithIntegrity(undefined, 'first writer');
        const staleWriter = chatWithIntegrity(undefined, 'stale second writer');
        const firstResult = await trySaveChat(firstWriter, chatFile, false, 'test-user', 'Test Card', backupDir);

        expect(firstResult.integrity).toEqual(expect.any(String));
        await expect(trySaveChat(staleWriter, chatFile, false, 'test-user', 'Test Card', backupDir)).rejects.toThrow(/integrity/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('first writer');
    });

    test('keeps forced-overwrite safety backup distinct from the same-second post-save backup', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-force-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('old-integrity', 'original disk chat').map(JSON.stringify).join('\n'));
        await trySaveChat(
            chatWithIntegrity('ignored-forced-integrity', 'forced overwrite chat'),
            chatFile,
            true,
            'forced-overwrite-user',
            'Test Card',
            backupDir,
        );

        const backupFiles = await fs.readdir(backupDir);
        const forcedBackup = backupFiles.find(fileName => fileName.startsWith('chat_forced_overwrite_test_card_'));
        const postSaveBackup = backupFiles.find(fileName => fileName.startsWith('chat_test_card_'));

        expect(backupFiles).toHaveLength(3);
        expect(forcedBackup).toEqual(expect.any(String));
        expect(postSaveBackup).toEqual(expect.any(String));
        expect(backupFiles.some(fileName => fileName.startsWith('chat_pre_write_test_card_'))).toBe(true);
        await expect(fs.readFile(path.join(backupDir, forcedBackup), 'utf8')).resolves.toContain('original disk chat');
        await expect(fs.readFile(path.join(backupDir, postSaveBackup), 'utf8')).resolves.toContain('forced overwrite chat');
    });

    test('creates a pre-write backup before every valid overwrite', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-prewrite-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const originalContent = chatWithIntegrity('valid-integrity', 'original disk chat').map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        await trySaveChat(
            chatWithIntegrity('valid-integrity', 'new disk chat'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        );

        const backupFiles = await fs.readdir(backupDir);
        const preWriteBackup = backupFiles.find(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(preWriteBackup).toEqual(expect.any(String));
        await expect(fs.readFile(path.join(backupDir, preWriteBackup), 'utf8')).resolves.toBe(originalContent);
    });

    test('skips duplicate post-save backups when only chat integrity changes', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-duplicate-backup-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        // The seeded chat differs from the first save so that save writes for real. The second save
        // repeats its content and only rotates the slug, which is the duplicate this test is about.
        await fs.writeFile(chatFile, chatWithIntegrity('valid-integrity', 'seeded chat').map(JSON.stringify).join('\n'));
        const firstResult = await trySaveChat(
            chatWithIntegrity('valid-integrity', 'same chat'),
            chatFile,
            false,
            'duplicate-backup-user',
            'Test Card',
            backupDir,
        );
        await trySaveChat(
            chatWithIntegrity(firstResult.integrity, 'same chat'),
            chatFile,
            false,
            'duplicate-backup-user',
            'Test Card',
            backupDir,
        );
        jest.runOnlyPendingTimers();

        const backupFiles = await fs.readdir(backupDir);
        const postSaveBackups = backupFiles.filter(fileName => fileName.startsWith('chat_test_card_'));
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(postSaveBackups).toHaveLength(1);
        expect(preWriteBackups).toHaveLength(1);
    });

    test('skips duplicate pre-write backups when on-disk content is unchanged', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-prewrite-dedup-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('original-integrity', 'original content').map(JSON.stringify).join('\n'));

        const firstResult = await trySaveChat(
            chatWithIntegrity('original-integrity', 'original content'),
            chatFile,
            false,
            'prewrite-dedup-user',
            'Test Card',
            backupDir,
        );

        const secondResult = await trySaveChat(
            chatWithIntegrity(firstResult.integrity, 'different content'),
            chatFile,
            false,
            'prewrite-dedup-user',
            'Test Card',
            backupDir,
        );

        await trySaveChat(
            chatWithIntegrity(secondResult.integrity, 'final content'),
            chatFile,
            false,
            'prewrite-dedup-user',
            'Test Card',
            backupDir,
        );

        const backupFiles = await fs.readdir(backupDir);
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(preWriteBackups).toHaveLength(2);
    });

    test('defers regular chat backups until a final non-deferred save', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-defer-backup-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('valid-integrity', 'original disk chat').map(JSON.stringify).join('\n'));
        const firstResult = await trySaveChat(
            chatWithIntegrity('valid-integrity', 'agent pass one'),
            chatFile,
            false,
            'deferred-backup-user',
            'Test Card',
            backupDir,
            { deferBackup: true },
        );
        const secondResult = await trySaveChat(
            chatWithIntegrity(firstResult.integrity, 'agent pass two'),
            chatFile,
            false,
            'deferred-backup-user',
            'Test Card',
            backupDir,
            { deferBackup: true },
        );
        const finalResult = await trySaveChat(
            chatWithIntegrity(secondResult.integrity, 'final post-processed chat'),
            chatFile,
            false,
            'deferred-backup-user',
            'Test Card',
            backupDir,
        );
        expect(finalResult?.integrity).toEqual(expect.any(String));
        jest.runOnlyPendingTimers();

        const backupFiles = await fs.readdir(backupDir);
        const postSaveBackups = backupFiles.filter(fileName => fileName.startsWith('chat_test_card_'));
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(postSaveBackups).toHaveLength(1);
        expect(preWriteBackups).toHaveLength(3);
        await expect(fs.readFile(path.join(backupDir, postSaveBackups[0]), 'utf8')).resolves.toContain('final post-processed chat');
    });

    test('preserves pre-turn baseline and avoids ring eviction across multi-pass agent sequences (#373)', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-agent-ring-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('initial-integrity', 'pristine pre-turn baseline').map(JSON.stringify).join('\n'));

        // Simulate 4 intermediate agent passes (e.g. tracker 1, tracker 2, prose polisher, companion)
        let previousIntegrity = 'initial-integrity';
        for (let pass = 1; pass <= 4; pass++) {
            const passResult = await trySaveChat(
                chatWithIntegrity(previousIntegrity, `agent pass ${pass} intermediate`),
                chatFile,
                false,
                'agent-ring-user',
                'Test Card',
                backupDir,
                { deferBackup: true, deferSequenceId: 'agent-run-seq-1' },
            );
            previousIntegrity = passResult.integrity;
        }

        // Final closing save
        const finalResult = await trySaveChat(
            chatWithIntegrity(previousIntegrity, 'final generated reply'),
            chatFile,
            false,
            'agent-ring-user',
            'Test Card',
            backupDir,
            { deferBackup: false, deferSequenceId: 'agent-run-seq-1' },
        );
        expect(finalResult?.integrity).toEqual(expect.any(String));
        jest.runOnlyPendingTimers();

        const backupFiles = await fs.readdir(backupDir);
        const postSaveBackups = backupFiles.filter(fileName => fileName.startsWith('chat_test_card_'));
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        // Exactly 1 post-save backup (final reply) and 1 pre-write backup (pristine pre-turn baseline)
        expect(postSaveBackups).toHaveLength(1);
        expect(preWriteBackups).toHaveLength(1);
        await expect(fs.readFile(path.join(backupDir, postSaveBackups[0]), 'utf8')).resolves.toContain('final generated reply');
        await expect(fs.readFile(path.join(backupDir, preWriteBackups[0]), 'utf8')).resolves.toContain('pristine pre-turn baseline');
    });

    test('abandoned deferred sequence does not suppress pre-write backup for subsequent user edits (#373)', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-abandoned-seq-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('initial-integrity', 'baseline before agent').map(JSON.stringify).join('\n'));

        // Agent starts deferred sequence and crashes/abandons after step 1
        const pass1 = await trySaveChat(
            chatWithIntegrity('initial-integrity', 'agent crashed intermediate'),
            chatFile,
            false,
            'abandon-user',
            'Test Card',
            backupDir,
            { deferBackup: true, deferSequenceId: 'crashed-sequence' },
        );

        // User makes an independent manual edit 10s later (no deferSequenceId)
        jest.advanceTimersByTime(10_000);
        await trySaveChat(
            chatWithIntegrity(pass1.integrity, 'user manual edit after crash'),
            chatFile,
            false,
            'abandon-user',
            'Test Card',
            backupDir,
        );
        jest.runOnlyPendingTimers();

        const backupFiles = await fs.readdir(backupDir);
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        // Must have TWO pre-write backups: 1 for baseline before agent, and 1 for intermediate state before user edit!
        expect(preWriteBackups).toHaveLength(2);
        const backupContents = await Promise.all(preWriteBackups.map(f => fs.readFile(path.join(backupDir, f), 'utf8')));
        expect(backupContents.some(c => c.includes('baseline before agent'))).toBe(true);
        expect(backupContents.some(c => c.includes('agent crashed intermediate'))).toBe(true);
    });

    test('leaves a semantically unchanged noncanonical chat untouched and returns its disk integrity', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-save-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const { payload, serialized } = noncanonicalChat('disk-integrity');
        await fs.writeFile(chatFile, serialized);
        const before = await fs.stat(chatFile);

        const result = await trySaveChat(
            payload,
            chatFile,
            false,
            'unchanged-save-user',
            'Test Card',
            backupDir,
        );
        jest.runOnlyPendingTimers();
        const after = await fs.stat(chatFile);

        expect(result).toEqual({ integrity: 'disk-integrity' });
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(serialized);
        // Writes rename a temp file over the target, so a surviving inode proves nothing was written.
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(after.birthtimeMs).toBe(before.birthtimeMs);

        const backupFiles = await fs.readdir(backupDir);
        expect(backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'))).toHaveLength(0);
    });

    test('preserves an existing chat file identity during a genuine shorter save', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-identity-save-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });

        const oldIntegrity = 'existing-integrity';
        const onDisk = chatWithIntegrity(oldIntegrity, 'a much longer message that must be truncated completely').map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, onDisk);
        const before = await fs.stat(chatFile);

        const result = await trySaveChat(
            chatWithIntegrity(oldIntegrity, 'short'),
            chatFile,
            false,
            'identity-save-user',
            'Test Card',
            backupDir,
            { deferBackup: true, recoveryTarget },
        );
        const after = await fs.stat(chatFile);
        const saved = await fs.readFile(chatFile, 'utf8');

        expect(result.integrity).toEqual(expect.any(String));
        expect(result.integrity).not.toBe(oldIntegrity);
        expect(after.ino).toBe(before.ino);
        expect(after.birthtimeMs).toBe(before.birthtimeMs);
        expect(after.size).toBeLessThan(before.size);
        expect(saved).toContain('"mes":"short"');
        expect(saved).not.toContain('truncated completely');
        expect((await readHeader(chatFile)).chat_metadata.integrity).toBe(result.integrity);

        const preWriteBackups = (await fs.readdir(backupDir)).filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));
        expect(preWriteBackups).toHaveLength(1);
        await expect(fs.readFile(path.join(backupDir, preWriteBackups[0]), 'utf8')).resolves.toBe(onDisk);
    });

    test('rejects an in-place save when the checked bytes change without changing identity', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget, getChatRecoveryPaths } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-content-race-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });
        await fs.writeFile(chatFile, chatWithIntegrity('existing-integrity', 'before').map(JSON.stringify).join('\n'));

        const openSync = fsSync.openSync.bind(fsSync);
        let replacedInPlace = false;
        jest.spyOn(fsSync, 'openSync').mockImplementation((target, flags, ...args) => {
            if (!replacedInPlace && target === chatFile && flags === 'r+') {
                replacedInPlace = true;
                fsSync.writeFileSync(chatFile, chatWithIntegrity('concurrent-integrity', 'concurrent writer').map(JSON.stringify).join('\n'));
            }
            return openSync(target, flags, ...args);
        });

        await expect(trySaveChat(
            chatWithIntegrity('existing-integrity', 'requested update'),
            chatFile,
            false,
            'race-user',
            owner,
            backupDir,
            { deferBackup: true, recoveryTarget },
        )).rejects.toThrow(/changed after it was checked/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('concurrent writer');
        await expect(fs.readFile(getChatRecoveryPaths(recoveryTarget).latestPath, 'utf8')).resolves.toContain('concurrent writer');
    });

    test('rejects a new chat save when another writer creates the checked path', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-create-race-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        const concurrentChat = chatWithIntegrity('concurrent-integrity', 'concurrent writer').map(JSON.stringify).join('\n');
        const existsSync = fsSync.existsSync.bind(fsSync);
        let createdConcurrently = false;
        jest.spyOn(fsSync, 'existsSync').mockImplementation((target) => {
            const exists = existsSync(target);
            if (!createdConcurrently && target === chatFile && !exists) {
                createdConcurrently = true;
                fsSync.writeFileSync(chatFile, concurrentChat);
            }
            return exists;
        });

        await expect(trySaveChat(
            chatWithIntegrity(undefined, 'requested new chat'),
            chatFile,
            false,
            'create-race-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/changed after it was checked/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(concurrentChat);
    });

    test('keeps a newer recovery snapshot when a rejected save sees an invalid active file', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget, getChatRecoveryPaths, writeLatestChatSnapshot } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-recovery-race-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });
        await fs.writeFile(chatFile, chatWithIntegrity('existing-integrity', 'before').map(JSON.stringify).join('\n'));
        const winnerSnapshot = chatWithIntegrity('winner-integrity', 'newer winner').map(JSON.stringify).join('\n');

        const openSync = fsSync.openSync.bind(fsSync);
        let invalidated = false;
        jest.spyOn(fsSync, 'openSync').mockImplementation((target, flags, ...args) => {
            if (!invalidated && target === chatFile && flags === 'r+') {
                invalidated = true;
                writeLatestChatSnapshot(recoveryTarget, winnerSnapshot);
                fsSync.writeFileSync(chatFile, '{"broken":');
            }
            return openSync(target, flags, ...args);
        });

        await expect(trySaveChat(
            chatWithIntegrity('existing-integrity', 'rejected update'),
            chatFile,
            false,
            'recovery-race-user',
            owner,
            backupDir,
            { deferBackup: true, recoveryTarget },
        )).rejects.toThrow(/changed after it was checked/i);
        await expect(fs.readFile(getChatRecoveryPaths(recoveryTarget).latestPath, 'utf8')).resolves.toBe(winnerSnapshot);
    });

    test('serializes cooperating saves after expected hash validation', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget, getChatRecoveryPaths } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-cooperating-race-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        await fs.writeFile(chatFile, chatWithIntegrity('shared-integrity', 'before').map(JSON.stringify).join('\n'));
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });
        const checkedIdentity = fsSync.statSync(chatFile, { bigint: true });
        const writeSync = fsSync.writeSync.bind(fsSync);
        let interleaved = false;
        let secondSave;
        let markSecondStarted;
        const secondStarted = new Promise(resolve => {
            markSecondStarted = resolve;
        });

        jest.spyOn(fsSync, 'writeSync').mockImplementation((descriptor, ...args) => {
            const stats = fsSync.fstatSync(descriptor, { bigint: true });
            const isActiveChat = stats.dev === checkedIdentity.dev && stats.ino === checkedIdentity.ino;
            if (!interleaved && isActiveChat) {
                interleaved = true;
                secondSave = trySaveChat(
                    chatWithIntegrity('shared-integrity', 'second writer'),
                    chatFile,
                    false,
                    'second-writer',
                    owner,
                    backupDir,
                    { deferBackup: true, recoveryTarget },
                );
                markSecondStarted();
            }
            return writeSync(descriptor, ...args);
        });

        const firstSave = trySaveChat(
            chatWithIntegrity('shared-integrity', 'first writer'),
            chatFile,
            false,
            'first-writer',
            owner,
            backupDir,
            { deferBackup: true, recoveryTarget },
        );
        await secondStarted;
        expect(secondSave).toBeDefined();

        const [firstResult, secondResult] = await Promise.allSettled([firstSave, secondSave]);
        expect(firstResult.status).toBe('fulfilled');
        expect(secondResult.status).toBe('rejected');

        const active = await fs.readFile(chatFile, 'utf8');
        const latest = await fs.readFile(getChatRecoveryPaths(recoveryTarget).latestPath, 'utf8');
        expect(active).toContain('first writer');
        expect(active).not.toContain('second writer');
        expect(latest).toBe(active);
    });

    test('replaces only the selected path when a chat has a hard-link alias', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-hardlink-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        const aliasFile = path.join(chatsDirectory, owner, 'alias.jsonl');
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        const original = chatWithIntegrity('existing-integrity', 'before').map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, original);
        await fs.link(chatFile, aliasFile);
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });

        await trySaveChat(
            chatWithIntegrity('existing-integrity', 'after'),
            chatFile,
            false,
            'hardlink-user',
            owner,
            backupDir,
            { deferBackup: true, recoveryTarget },
        );

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('after');
        await expect(fs.readFile(aliasFile, 'utf8')).resolves.toBe(original);
        expect((await fs.stat(chatFile)).ino).not.toBe((await fs.stat(aliasFile)).ino);
    });

    test('recovers the complete new chat after an interrupted identity-preserving write', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget, getChatRecoveryPaths, loadActiveChatWithRecovery } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-interrupted-save-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDir = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'chat.jsonl';
        const chatFile = path.join(chatsDirectory, owner, fileName);
        await fs.mkdir(path.dirname(chatFile), { recursive: true });
        await fs.mkdir(backupDir);
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory: backupDir, owner, filename: fileName });
        // The saved chat has to shrink for the write to reach a resize at all: resizeFileSync
        // skips ftruncateSync when writing already produced the target size, so an existing chat
        // shorter than the new one never enters the step this test interrupts.
        const existingMessage = 'before, and long enough that saving the new chat shrinks the file';
        await fs.writeFile(chatFile, chatWithIntegrity('existing-integrity', existingMessage).map(JSON.stringify).join('\n'));
        const truncateSpy = jest.spyOn(fsSync, 'ftruncateSync').mockImplementationOnce(() => {
            throw Object.assign(new Error('I/O failure'), { code: 'EIO' });
        });

        await expect(trySaveChat(
            chatWithIntegrity('existing-integrity', 'complete new chat'),
            chatFile,
            false,
            'interrupted-save-user',
            owner,
            backupDir,
            { deferBackup: true, recoveryTarget },
        )).rejects.toThrow('I/O failure');
        const interrupted = await fs.readFile(chatFile, 'utf8');
        expect(() => JSON.parse(interrupted.split('\n')[0])).toThrow();
        const expectedSnapshot = await fs.readFile(getChatRecoveryPaths(recoveryTarget).latestPath, 'utf8');

        truncateSpy.mockRestore();
        const recovered = loadActiveChatWithRecovery(recoveryTarget);
        expect(recovered.recovered).toBe(true);
        expect(recovered.records[1].mes).toBe('complete new chat');
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(expectedSnapshot);
    });

    test('keeps a concurrent writer valid after an unchanged save', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-cas-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        await fs.writeFile(chatFile, chatWithIntegrity('shared-integrity', 'shared chat').map(JSON.stringify).join('\n'));

        // Both tabs hold 'shared-integrity'. The first saves nothing, so the second must still be valid.
        const noopResult = await trySaveChat(
            chatWithIntegrity('shared-integrity', 'shared chat'),
            chatFile,
            false,
            'cas-user',
            'Test Card',
            backupDir,
        );
        expect(noopResult).toEqual({ integrity: 'shared-integrity' });

        const editResult = await trySaveChat(
            chatWithIntegrity('shared-integrity', 'edited by the second tab'),
            chatFile,
            false,
            'cas-user',
            'Test Card',
            backupDir,
        );
        expect(editResult.integrity).toEqual(expect.any(String));
        expect(editResult.integrity).not.toBe('shared-integrity');

        // The first tab is stale now that the content really changed.
        await expect(trySaveChat(
            chatWithIntegrity('shared-integrity', 'edited by the first tab'),
            chatFile,
            false,
            'cas-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);
    });

    test('resyncs a stale writer whose payload matches the file without writing', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-stale-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const { payload, serialized } = noncanonicalChat('current-integrity');
        payload[0].chat_metadata.integrity = 'stale-integrity';
        await fs.writeFile(chatFile, serialized);
        const before = await fs.stat(chatFile);

        // A client that lost the response to its own save holds the previous slug while its history
        // already matches the file, so it is handed the real slug rather than a forced page reload.
        const result = await trySaveChat(
            payload,
            chatFile,
            false,
            'stale-writer-user',
            'Test Card',
            backupDir,
        );
        jest.runOnlyPendingTimers();
        const after = await fs.stat(chatFile);

        expect(result).toEqual({ integrity: 'current-integrity' });
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(serialized);
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
    });

    test('accepts a stale writer that only appends to the chat on disk', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-stale-append-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const onDisk = chatWithMessages('current-integrity', ['one', 'two', 'three']);
        await fs.writeFile(chatFile, onDisk.map(JSON.stringify).join('\n'));

        const result = await trySaveChat(
            chatWithMessages('stale-integrity', ['one', 'two', 'three', 'four']),
            chatFile,
            false,
            'stale-append-user',
            'Test Card',
            backupDir,
        );

        expect(result.integrity).toEqual(expect.any(String));
        expect(result.integrity).not.toBe('current-integrity');
        expect(result.integrity).not.toBe('stale-integrity');
        const saved = await fs.readFile(chatFile, 'utf8');
        expect(saved).toContain('"mes":"four"');
        expect(saved).toContain('"mes":"one"');
        expect((await readHeader(chatFile)).chat_metadata.integrity).toBe(result.integrity);
    });

    test('rejects a stale append that would overwrite newer chat metadata', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-stale-metadata-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const onDisk = chatWithMessages('current-integrity', ['one', 'two', 'three']);
        onDisk[0].chat_metadata.variables = { owner: 'newer-client' };
        const originalContent = onDisk.map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        const staleAppend = chatWithMessages('stale-integrity', ['one', 'two', 'three', 'four']);
        staleAppend[0].chat_metadata.variables = { owner: 'stale-client' };
        await expect(trySaveChat(
            staleAppend,
            chatFile,
            false,
            'stale-metadata-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);
        await expect(fs.readdir(backupDir)).resolves.toHaveLength(0);
    });

    test('reports an unloaded chat save as destructive rather than as an integrity mismatch', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unloaded-save-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const originalContent = chatWithMessages('current-integrity', ['one', 'two', 'three']).map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        // A client that has cleared the old chat and not yet loaded the new one sends a bare header
        // with no slug. That fails the slug comparison too, but calling it an integrity mismatch makes
        // the client reload, which cannot repopulate the chat it failed to send, so it loops forever.
        await expect(trySaveChat(
            [{ chat_metadata: {}, user_name: 'unused', character_name: 'unused' }],
            chatFile,
            false,
            'unloaded-save-user',
            'Test Card',
            backupDir,
        )).rejects.toMatchObject({ reason: 'emptied' });

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);
        await expect(fs.readdir(backupDir)).resolves.toHaveLength(0);
    });

    test('still rejects a stale writer that rewrites an existing message', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-stale-divergent-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const originalContent = chatWithMessages('current-integrity', ['one', 'two', 'three']).map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        // Appending is safe because it cannot drop history; editing an existing message can.
        await expect(trySaveChat(
            chatWithMessages('stale-integrity', ['one', 'rewritten by another device', 'three', 'four']),
            chatFile,
            false,
            'stale-divergent-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);
        await expect(fs.readdir(backupDir)).resolves.toHaveLength(0);
    });

    test('still rejects a stale writer when the existing chat body is corrupt', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-corrupt-stale-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const header = chatWithIntegrity('current-integrity', 'unused')[0];
        const onDisk = `\r\n${JSON.stringify(header)}\r\n{"truncated":`;
        await fs.writeFile(chatFile, onDisk);

        await expect(trySaveChat(
            chatWithIntegrity('stale-integrity', 'replacement'),
            chatFile,
            false,
            'corrupt-stale-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(onDisk);
        await expect(fs.readdir(backupDir)).resolves.toHaveLength(0);
    });

    test('still rejects a stale writer when the existing chat starts with a byte-order mark', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-bom-stale-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const onDisk = `\uFEFF${chatWithIntegrity('current-integrity', 'current chat').map(JSON.stringify).join('\r\n')}`;
        await fs.writeFile(chatFile, onDisk);

        await expect(trySaveChat(
            chatWithIntegrity('stale-integrity', 'replacement'),
            chatFile,
            false,
            'bom-stale-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/integrity/i);

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(onDisk);
        await expect(fs.readdir(backupDir)).resolves.toHaveLength(0);
    });

    test('skips a forced overwrite that would rewrite identical content', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-forced-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const onDisk = chatWithIntegrity('disk-integrity', 'forced but identical').map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, onDisk);
        const before = await fs.stat(chatFile);

        const result = await trySaveChat(
            chatWithIntegrity('stale-integrity', 'forced but identical'),
            chatFile,
            true,
            'forced-unchanged-user',
            'Test Card',
            backupDir,
        );
        jest.runOnlyPendingTimers();
        const after = await fs.stat(chatFile);

        // Forcing an overwrite of the same bytes only costs the file its identity, so it is skipped
        // and the forcing client is resynced with the slug that is really on disk.
        expect(result).toEqual({ integrity: 'disk-integrity' });
        expect(after.ino).toBe(before.ino);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(onDisk);

        const backupFiles = await fs.readdir(backupDir);
        expect(backupFiles.filter(fileName => fileName.startsWith('chat_forced_overwrite_test_card_'))).toHaveLength(0);
        expect(backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'))).toHaveLength(0);
    });

    test('keeps an unchanged legacy chat slugless until its first genuine edit', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-legacy-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const payload = chatWithIntegrity(undefined, 'legacy chat');
        const onDisk = `\n${JSON.stringify({ name: 'Legacy Chat', unknown_header: true })}\r\n${JSON.stringify(payload[1])}\r\n`;
        await fs.writeFile(chatFile, onDisk);
        const before = await fs.stat(chatFile);

        const result = await trySaveChat(
            payload,
            chatFile,
            false,
            'legacy-chat-user',
            'Test Card',
            backupDir,
            { deferBackup: true },
        );
        const after = await fs.stat(chatFile);

        expect(result).toEqual({ integrity: '' });
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(onDisk);
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(after.birthtimeMs).toBe(before.birthtimeMs);
        expect(await fs.readdir(backupDir)).toHaveLength(0);

        const editResult = await trySaveChat(
            chatWithIntegrity(undefined, 'edited legacy chat'),
            chatFile,
            false,
            'legacy-chat-user',
            'Test Card',
            backupDir,
            { deferBackup: true },
        );

        expect(editResult.integrity).toEqual(expect.any(String));
        expect((await readHeader(chatFile)).chat_metadata.integrity).toBe(editResult.integrity);
    });

    test('keeps the regular backup when a deferred session ends on an unchanged save', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-unchanged-deferred-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('valid-integrity', 'before the run').map(JSON.stringify).join('\n'));

        const deferredResult = await trySaveChat(
            chatWithIntegrity('valid-integrity', 'agent run output'),
            chatFile,
            false,
            'deferred-unchanged-user',
            'Test Card',
            backupDir,
            { deferBackup: true },
        );

        // The run closes with a non-deferred save of content it already wrote. Skipping the backup
        // there would leave the whole run with none.
        const finalResult = await trySaveChat(
            chatWithIntegrity(deferredResult.integrity, 'agent run output'),
            chatFile,
            false,
            'deferred-unchanged-user',
            'Test Card',
            backupDir,
        );
        expect(finalResult).toEqual({ integrity: deferredResult.integrity });
        jest.runOnlyPendingTimers();

        const backupFiles = await fs.readdir(backupDir);
        const postSaveBackups = backupFiles.filter(fileName => fileName.startsWith('chat_test_card_'));
        expect(postSaveBackups).toHaveLength(1);
        await expect(fs.readFile(path.join(backupDir, postSaveBackups[0]), 'utf8')).resolves.toContain('agent run output');
    });

    test('refreshes exact recovery snapshots for deferred saves and restores missing active files', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { createCharacterChatTarget, getChatRecoveryPaths, loadActiveChatWithRecovery } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-recovery-save-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDirectory = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'Session.jsonl';
        const chatDirectory = path.join(chatsDirectory, owner);
        const chatFile = path.join(chatDirectory, fileName);
        await fs.mkdir(chatDirectory, { recursive: true });
        await fs.mkdir(backupDirectory);

        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory, owner, filename: fileName });
        await trySaveChat(
            chatWithIntegrity('initial-integrity', 'deferred recovery data'),
            chatFile,
            true,
            'recovery-user',
            owner,
            backupDirectory,
            { deferBackup: true, recoveryTarget },
        );

        const { latestPath } = getChatRecoveryPaths(recoveryTarget);
        await expect(fs.readFile(latestPath, 'utf8')).resolves.toContain('deferred recovery data');
        await fs.unlink(chatFile);

        const restored = loadActiveChatWithRecovery(recoveryTarget);
        expect(restored).toMatchObject({ status: 'ok', recovered: true });
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('deferred recovery data');
    });

    test('saves valid chats when the exact recovery directory is unavailable', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const { CHAT_RECOVERY_DIRECTORY, createCharacterChatTarget } = await import('../../../src/chat-recovery.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-recovery-unavailable-'));
        const chatsDirectory = path.join(tempDir, 'chats');
        const backupDirectory = path.join(tempDir, 'backups');
        const owner = 'Test Card';
        const fileName = 'Session.jsonl';
        const chatDirectory = path.join(chatsDirectory, owner);
        const chatFile = path.join(chatDirectory, fileName);
        await fs.mkdir(chatDirectory, { recursive: true });
        await fs.mkdir(backupDirectory);
        await fs.writeFile(path.join(backupDirectory, CHAT_RECOVERY_DIRECTORY), 'not a directory');
        await fs.writeFile(chatFile, chatWithIntegrity('initial-integrity', 'before recovery failed').map(JSON.stringify).join('\n'));
        const before = await fs.stat(chatFile);
        const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const recoveryTarget = createCharacterChatTarget({ chatsDirectory, backupDirectory, owner, filename: fileName });

        await expect(trySaveChat(
            chatWithIntegrity('initial-integrity', 'saved without recovery'),
            chatFile,
            true,
            'recovery-user',
            owner,
            backupDirectory,
            { deferBackup: true, recoveryTarget },
        )).resolves.toEqual({ integrity: expect.any(String) });

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('saved without recovery');
        expect((await fs.stat(chatFile)).ino).toBe(before.ino);
        expect(consoleWarn).toHaveBeenCalledWith(
            'Failed to write the exact chat recovery snapshot; continuing with the active chat save.',
            expect.any(Error),
        );
    });

    test('treats load-time media, swipe, and derived metadata normalization as unchanged', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-load-normalization-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        const header = {
            chat_metadata: { integrity: 'disk-integrity' },
            user_name: 'unused',
            character_name: 'unused',
        };
        const message = {
            name: 'Assistant',
            is_user: false,
            send_date: '2026-06-06T00:00:00.000Z',
            mes: 'legacy media',
            extra: { file: { url: 'note.txt' }, image: 'image.png' },
        };
        const serialized = [header, message].map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, serialized);
        const before = await fs.stat(chatFile);
        const normalizedExtra = {
            files: [{ url: 'note.txt' }],
            media: [{ type: 'image', url: 'image.png' }],
        };
        const loadedPayload = [
            {
                ...header,
                chat_metadata: { integrity: 'disk-integrity', chat_id_hash: 123, variables: {} },
            },
            {
                ...message,
                extra: normalizedExtra,
                swipes: ['legacy media'],
                swipe_id: 0,
                swipe_info: [{ send_date: message.send_date, extra: normalizedExtra }],
            },
        ];

        await expect(trySaveChat(loadedPayload, chatFile, false, 'load-user', 'Test Card', backupDir, { deferBackup: true }))
            .resolves.toEqual({ integrity: 'disk-integrity' });

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(serialized);
        const after = await fs.stat(chatFile);
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
    });

    test('treats client hydration empty media and swipe extras as unchanged on plain legacy chats (#706)', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-empty-media-706-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        // Chat on disk without media or files keys
        const header = {
            chat_metadata: { integrity: 'disk-slug-706' },
            user_name: 'User',
            character_name: 'Bot',
        };
        const userMsg = {
            name: 'User',
            is_user: true,
            send_date: '2026-08-01T12:00:00.000Z',
            mes: 'Hello there',
            extra: {},
        };
        const botMsg = {
            name: 'Bot',
            is_user: false,
            send_date: '2026-08-01T12:01:00.000Z',
            mes: 'Greetings!',
            extra: { dialogue_colors: { 0: '#3498db' } },
            swipes: ['Greetings!', 'Alt greeting'],
            swipe_id: 0,
            swipe_info: [
                { send_date: '2026-08-01T12:01:00.000Z', extra: { dialogue_colors: { 0: '#3498db' } } },
                { send_date: '2026-08-01T12:01:05.000Z', extra: {} },
            ],
        };
        const diskContent = [header, userMsg, botMsg].map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, diskContent);
        const beforeStat = await fs.stat(chatFile);

        // Client hydration runs ensureMessageMediaIsArray, injecting media: [] and files: []
        const clientPayload = [
            header,
            {
                ...userMsg,
                extra: { media: [], files: [] },
            },
            {
                ...botMsg,
                extra: { dialogue_colors: { 0: '#3498db' }, media: [], files: [] },
                swipe_info: [
                    { send_date: '2026-08-01T12:01:00.000Z', extra: { dialogue_colors: { 0: '#3498db' }, media: [], files: [] } },
                    { send_date: '2026-08-01T12:01:05.000Z', extra: { media: [], files: [] } },
                ],
            },
        ];

        // Save must recognize semantic identity, skip write, skip pre-write backup, and preserve disk mtime
        const result = await trySaveChat(clientPayload, chatFile, false, 'open-user', 'Test Bot', backupDir, { deferBackup: true });
        expect(result.integrity).toBe('disk-slug-706');

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(diskContent);
        const afterStat = await fs.stat(chatFile);
        expect(afterStat.ino).toBe(beforeStat.ino);
        expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

        // Verify zero pre-write backups created in backupDir
        const backups = await fs.readdir(backupDir);
        expect(backups.length).toBe(0);
    });

    test.each(['list', 'gallery'])('preserves saves with malformed inactive swipe media in %s mode', async (mediaDisplay) => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-inactive-media-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        try {
            const onDisk = chatWithMessages('disk-integrity', ['Hello', 'Active reply']);
            onDisk[2].extra = {};
            onDisk[2].swipe_id = 0;
            onDisk[2].swipes = ['Active reply', 'Inactive reply'];
            const inactiveExtra = {
                image: 'legacy.png',
                media_display: mediaDisplay,
                media: [null, null, {}, { unknown: true }, 'invalid', { type: 'image', url: 'legacy.png' }],
            };
            onDisk[2].swipe_info = [
                { send_date: onDisk[2].send_date, extra: {} },
                { send_date: onDisk[2].send_date, extra: inactiveExtra },
            ];
            const serialized = onDisk.map(JSON.stringify).join('\n');
            await fs.writeFile(chatFile, serialized);
            await fs.utimes(chatFile, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
            const before = await fs.stat(chatFile);
            const save = payload => trySaveChat(payload, chatFile, false, `inactive-${mediaDisplay}`, 'Test Card', backupDir, { deferBackup: true });

            await expect(save(structuredClone(onDisk))).resolves.toEqual({ integrity: 'disk-integrity' });
            await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(serialized);
            expect((await fs.stat(chatFile)).mtimeMs).toBe(before.mtimeMs);
            expect(await fs.readdir(backupDir)).toEqual([]);

            const edited = structuredClone(onDisk);
            edited[1].mes = 'Edited user message';
            const editResult = await save(edited);
            const saved = (await fs.readFile(chatFile, 'utf8')).split('\n').map(JSON.parse);
            expect(saved[1].mes).toBe('Edited user message');
            expect(saved[2].swipe_info[1].extra).toEqual(inactiveExtra);
            expect(editResult.integrity).not.toBe('disk-integrity');

            // Unknown entries must remain significant, not collapse into one missing-URL entry.
            saved[2].swipe_info[1].extra.media.shift();
            const removalResult = await save(saved);
            const afterRemoval = (await fs.readFile(chatFile, 'utf8')).split('\n').map(JSON.parse);
            expect(afterRemoval[2].swipe_info[1].extra.media).toEqual(inactiveExtra.media.slice(1));
            expect(removalResult.integrity).not.toBe(editResult.integrity);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test('persists derived metadata when an explicit rename flush requests it', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-derived-metadata-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        const onDisk = chatWithIntegrity('disk-integrity', 'same chat');
        await fs.writeFile(chatFile, onDisk.map(JSON.stringify).join('\n'));
        const renamePayload = structuredClone(onDisk);
        renamePayload[0].chat_metadata.chat_id_hash = 123;

        const result = await trySaveChat(
            renamePayload,
            chatFile,
            false,
            'rename-user',
            'Test Card',
            backupDir,
            { deferBackup: true, persistDerivedMetadata: true },
        );

        expect(result.integrity).not.toBe('disk-integrity');
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toContain('"chat_id_hash":123');
    });

    test('exposes default-off backup diagnostic logging for chat and settings backups', async () => {
        const configSource = await fs.readFile(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)), 'utf8');
        expect(configSource).toContain('logging: false');

        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-backup-logging-'));
        const loggingConfigPath = path.join(tempDir, 'config-logging.yaml');
        const userRoot = path.join(tempDir, 'log-user');
        const backupDir = path.join(userRoot, 'backups');
        const chatFile = path.join(tempDir, 'chat.jsonl');
        await fs.mkdir(backupDir, { recursive: true });
        await fs.writeFile(path.join(userRoot, 'settings.json'), JSON.stringify({ theme: 'dark' }));
        await fs.writeFile(chatFile, chatWithIntegrity('orig-int', 'initial message').map(JSON.stringify).join('\n'));
        await fs.writeFile(loggingConfigPath, configSource.replace('logging: false', 'logging: true'));

        const prevDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = tempDir;
        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            const { trySaveChat: defaultTrySaveChat } = await import('../../../src/endpoints/chats.js');
            await defaultTrySaveChat(
                chatWithIntegrity('orig-int', 'quiet save'),
                chatFile,
                false,
                'quiet-user',
                'Test Card',
                backupDir,
            );
            expect(infoSpy.mock.calls.flat().join('\n')).not.toContain('[Backup]');

            jest.resetModules();
            const { setConfigFilePath: setLoggingConfigFilePath } = await import('../../../src/util.js');
            setLoggingConfigFilePath(loggingConfigPath);
            const { trySaveChat: loggingTrySaveChat } = await import('../../../src/endpoints/chats.js');
            const { triggerAutoSave } = await import('../../../src/endpoints/settings.js');
            const currentLines = (await fs.readFile(chatFile, 'utf8')).trim().split('\n').map(JSON.parse);
            const currentIntegrity = currentLines[0].chat_metadata.integrity;

            await loggingTrySaveChat(
                chatWithIntegrity(currentIntegrity, 'deferred logged save'),
                chatFile,
                false,
                'log-user',
                'Test Card',
                backupDir,
                { deferBackup: true, deferSequenceId: 'seq-log-1' },
            );
            const afterDeferred = (await fs.readFile(chatFile, 'utf8')).trim().split('\n').map(JSON.parse);
            await loggingTrySaveChat(
                chatWithIntegrity(afterDeferred[0].chat_metadata.integrity, 'completed logged save'),
                chatFile,
                false,
                'log-user',
                'Test Card',
                backupDir,
                { deferBackup: false, completeDeferredBackup: true, deferSequenceId: 'seq-log-1' },
            );

            const afterCompleted = (await fs.readFile(chatFile, 'utf8')).trim().split('\n').map(JSON.parse);
            await loggingTrySaveChat(
                chatWithIntegrity(afterCompleted[0].chat_metadata.integrity, 'completed logged save'),
                chatFile,
                false,
                'log-user',
                'Test Card',
                backupDir,
            );

            triggerAutoSave('log-user');
            jest.runOnlyPendingTimers();
            triggerAutoSave('log-user');
            jest.advanceTimersByTime(10 * 60 * 1000 + 10);

            const logged = infoSpy.mock.calls.flat().join('\n');
            expect(logged).toContain('[Backup] chat-save-written');
            expect(logged).toContain('[Backup] chat-backup-skipped');
            expect(logged).toContain('reason="deferred"');
            expect(logged).toContain('[Backup] chat-backup-written');
            expect(logged).toContain('[Backup] settings-autosave-requested');
            expect(logged).toContain('[Backup] settings-autosave-fired');
            expect(logged).toContain('[Backup] settings-backup-written');
            expect(logged).toContain('[Backup] settings-backup-skipped');
        } finally {
            infoSpy.mockRestore();
            globalThis.DATA_ROOT = prevDataRoot;
            jest.resetModules();
            const { setConfigFilePath: restoreConfigFilePath } = await import('../../../src/util.js');
            restoreConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test('keeps distinct pre-write backups for rapid overwrites in the same second', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-prewrite-rapid-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        jest.setSystemTime(new Date('2026-06-06T12:34:56.000Z'));

        await fs.writeFile(chatFile, chatWithIntegrity('valid-integrity', 'original disk chat').map(JSON.stringify).join('\n'));
        const firstResult = await trySaveChat(
            chatWithIntegrity('valid-integrity', 'first replacement'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        );
        const secondResult = await trySaveChat(
            chatWithIntegrity(firstResult.integrity, 'second replacement'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        );
        await trySaveChat(
            chatWithIntegrity(secondResult.integrity, 'third replacement'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        );

        const backupFiles = await fs.readdir(backupDir);
        const preWriteBackups = backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(new Set(preWriteBackups).size).toBe(3);
        expect(preWriteBackups).toHaveLength(3);
    });

    test('rejects a suspicious shrink without overwriting the existing chat', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-shrink-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const originalChat = chatWithMessages('valid-integrity', ['one', 'two', 'three', 'four', 'five', 'six']);
        const originalContent = originalChat.map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        await expect(trySaveChat(
            chatWithIntegrity('valid-integrity', 'short replacement'),
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        )).rejects.toMatchObject({ reason: 'shrink' });

        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);

        // A rejected save must not spend a slot in the pre-write ring that holds the last good state.
        const backupFiles = await fs.readdir(backupDir);
        expect(backupFiles.filter(fileName => fileName.startsWith('chat_pre_write_test_card_'))).toHaveLength(0);
    });

    test('still overwrites a shrunken chat when the client forces the save', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-shrink-forced-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);
        const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const originalChat = chatWithMessages('valid-integrity', ['one', 'two', 'three', 'four', 'five', 'six']);
        const originalContent = originalChat.map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        await trySaveChat(
            chatWithIntegrity('valid-integrity', 'short replacement'),
            chatFile,
            true,
            'test-user',
            'Test Card',
            backupDir,
        );

        const backupFiles = await fs.readdir(backupDir);
        const preWriteBackup = backupFiles.find(fileName => fileName.startsWith('chat_pre_write_test_card_'));

        expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('Forced destructive chat save'));
        expect(preWriteBackup).toEqual(expect.any(String));
        await expect(fs.readFile(path.join(backupDir, preWriteBackup), 'utf8')).resolves.toBe(originalContent);

        consoleWarn.mockRestore();
    });

    test('rejects invalid save payloads without overwriting an existing chat', async () => {
        const { trySaveChat } = await import('../../../src/endpoints/chats.js');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-chat-integrity-invalid-'));
        const chatFile = path.join(tempDir, 'chat.jsonl');
        const backupDir = path.join(tempDir, 'backups');
        await fs.mkdir(backupDir);

        const originalContent = chatWithIntegrity('valid-integrity', 'original disk chat').map(JSON.stringify).join('\n');
        await fs.writeFile(chatFile, originalContent);

        await expect(trySaveChat(
            [],
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/invalid chat save payload/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);

        await expect(trySaveChat(
            [{ user_name: 'unused', character_name: 'unused' }],
            chatFile,
            false,
            'test-user',
            'Test Card',
            backupDir,
        )).rejects.toThrow(/invalid chat save payload/i);
        await expect(fs.readFile(chatFile, 'utf8')).resolves.toBe(originalContent);
    });
});
