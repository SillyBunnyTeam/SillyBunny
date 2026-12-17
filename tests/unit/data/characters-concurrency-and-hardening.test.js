import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

import { read as readCard } from '../../../src/character-card-parser.js';
import { acquireChatFileLockAsync, getChatFileLockPath } from '../../../src/chat-file-lock.js';
import { chatInfoCache, chatStateCache, currentTimeNs } from '../../../src/chat-io-fastpath.js';
import {
    createCharacterChatTarget,
    getChatRecoveryPaths,
    isChatRecoverable,
    loadActiveChatWithRecovery,
    writeLatestChatSnapshot,
} from '../../../src/chat-recovery.js';
import { removeEntityDateAddedAsync } from '../../../src/entity-date-added.js';
import { getEntityLastChat, setEntityLastChatAsync } from '../../../src/entity-last-chat.js';
import { createCardPng, createGradioCard, createImagePng, createV1Card, createV2Card } from '../../support/util/card-corpus.js';
import { startCharacterRouter } from '../../support/util/character-router-harness.js';

const REQUEST_TIMEOUT_MS = 10_000;
const CHAT_CONTENT = `${JSON.stringify({ user_name: 'User', character_name: 'Alice', create_date: '2026-01-01', chat_metadata: {} })}\n${JSON.stringify({ name: 'Alice', mes: 'Hello there.', is_user: false, send_date: '2026-01-01' })}\n`;
const UNCONVERTIBLE = { toString: 1 };

jest.setTimeout(30_000);

describe('character routes concurrency, locking, integrity, and hardening', () => {
    let harness;
    let characterIndex;

    const cardPath = (fileName = 'Alice.png') => path.join(harness.directories.characters, fileName);
    const chatsFolder = (owner = 'Alice') => path.join(harness.directories.chats, owner);
    const uploadsFolder = () => path.join(harness.root, '_uploads');
    const post = (route, body = {}) => harness.postJson(`/api/characters/${route}`, body);
    const readCardJson = (fileName = 'Alice.png') => JSON.parse(readCard(fs.readFileSync(cardPath(fileName))));
    const lockEntriesIn = (directory) => fs.existsSync(directory)
        ? fs.readdirSync(directory).filter(name => name.endsWith('.lock'))
        : [];
    const uploadEntries = () => fs.existsSync(uploadsFolder())
        ? fs.readdirSync(uploadsFolder())
        : [];

    beforeAll(async () => {
        harness = await startCharacterRouter('sillybunny-characters-hardening-', { requestTimeoutMs: REQUEST_TIMEOUT_MS });
        ({ characterIndex } = await import('../../../src/endpoints/characters.js'));
    });

    beforeEach(() => {
        harness.reset();
        // A rename moves the conversations of the card that are still in settings.json first, which needs the folder of the conversations of the user.
        harness.directories.conversations = path.join(harness.root, 'conversations');
        fs.mkdirSync(harness.directories.conversations);
        chatStateCache.clear();
        chatInfoCache.clear();
        for (const method of ['debug', 'error', 'info', 'log', 'warn']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        const v2 = createV2Card();
        v2.name = 'Alice';
        v2.data.name = 'Alice';
        v2.description = 'Original description';
        v2.data.description = 'Original description';
        v2.personality = 'Original personality';
        v2.data.personality = 'Original personality';
        fs.writeFileSync(cardPath('Alice.png'), createCardPng(v2));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        chatStateCache.clear();
        chatInfoCache.clear();
        harness.remove();
    });

    afterAll(async () => {
        await harness.close();
    });

    describe('per-character locking and expectedFileHash', () => {
        test('serializes concurrent merge-attributes writes on the same character without losing updates or leaving lock files', async () => {
            const updates = [
                { avatar: 'Alice.png', creator: 'Creator A', data: { creator: 'Creator A' } },
                { avatar: 'Alice.png', data: { character_version: '9.9' } },
                { avatar: 'Alice.png', data: { system_prompt: 'Updated system prompt' } },
                { avatar: 'Alice.png', data: { post_history_instructions: 'Updated PHI' } },
            ];

            const answers = await Promise.all(updates.map(update => post('merge-attributes', update)));

            expect(answers.map(answer => answer.status)).toEqual([200, 200, 200, 200]);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);

            const saved = readCardJson('Alice.png');
            expect(saved.data.creator).toBe('Creator A');
            expect(saved.data.character_version).toBe('9.9');
            expect(saved.data.system_prompt).toBe('Updated system prompt');
            expect(saved.data.post_history_instructions).toBe('Updated PHI');
        });

        test('serializes duplicate targets inside a batch merge-attributes call cleanly', async () => {
            const answer = await post('merge-attributes', {
                avatars: ['Alice.png', 'Alice.png', 'Alice.png'],
                data: { data: { creator: 'Batched Creator' } },
            });

            expect(answer.status).toBe(200);
            expect(answer.body.failed).toEqual([]);
            expect(answer.body.updated).toEqual(['Alice.png', 'Alice.png', 'Alice.png']);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
            expect(readCardJson('Alice.png').data.creator).toBe('Batched Creator');
        });

        test('serializes concurrent edit-attribute updates to different fields without losing either update', async () => {
            const [first, second] = await Promise.all([
                post('edit-attribute', {
                    avatar_url: 'Alice.png',
                    ch_name: 'Alice',
                    field: 'description',
                    value: 'Concurrent description',
                }),
                post('edit-attribute', {
                    avatar_url: 'Alice.png',
                    ch_name: 'Alice',
                    field: 'personality',
                    value: 'Concurrent personality',
                }),
            ]);

            expect(first.status).toBe(200);
            expect(second.status).toBe(200);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);

            const saved = readCardJson('Alice.png');
            expect(saved.description).toBe('Concurrent description');
            expect(saved.data.description).toBe('Concurrent description');
            expect(saved.personality).toBe('Concurrent personality');
            expect(saved.data.personality).toBe('Concurrent personality');
        });

        test('detects an uncoordinated external modification via expectedFileHash and refuses to clobber it', async () => {
            const targetPath = cardPath('Alice.png');
            const externalCard = createV2Card();
            externalCard.name = 'Alice';
            externalCard.data.name = 'Alice';
            externalCard.description = 'External writer won';
            externalCard.data.description = 'External writer won';
            const externalBytes = createCardPng(externalCard);

            const realStatSync = fs.statSync.bind(fs);
            let injected = false;
            // Intercept the no-options statSync inside writeCharacterData because it runs after the locked read captures expectedFileHash and before tryWriteFileSync checks it, which creates a deterministic race window without timers.
            jest.spyOn(fs, 'statSync').mockImplementation((filePath, ...rest) => {
                const stats = realStatSync(filePath, ...rest);
                if (!injected && path.resolve(String(filePath)) === path.resolve(targetPath) && rest.length === 0) {
                    const stack = new Error().stack ?? '';
                    if (stack.includes('writeCharacterData')) {
                        injected = true;
                        fs.writeFileSync(targetPath, externalBytes);
                    }
                }
                return stats;
            });

            const answer = await post('edit-attribute', {
                avatar_url: 'Alice.png',
                ch_name: 'Alice',
                field: 'description',
                value: 'Stale overwrite attempt',
            });

            expect(injected).toBe(true);
            expect(answer.status).toBe(500);
            expect(readCardJson('Alice.png').data.description).toBe('External writer won');
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });
    });

    describe('POST /rename integrity, locking, collision, cache rekey, and rollback', () => {
        test('returns 409 when target chats folder already exists and is non-empty, leaving all chats and metadata intact', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'alice-chat.jsonl'), CHAT_CONTENT);
            fs.mkdirSync(chatsFolder('Alicia'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alicia'), 'existing-chat.jsonl'), CHAT_CONTENT);
            await setEntityLastChatAsync(harness.root, 'Alice.png', 'alice-chat');

            const answer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(answer.status).toBe(409);
            expect(fs.existsSync(cardPath('Alice.png'))).toBe(true);
            expect(fs.existsSync(cardPath('Alicia.png'))).toBe(false);
            expect(fs.existsSync(path.join(chatsFolder('Alice'), 'alice-chat.jsonl'))).toBe(true);
            expect(fs.existsSync(path.join(chatsFolder('Alicia'), 'existing-chat.jsonl'))).toBe(true);
            expect(getEntityLastChat(harness.root, 'Alice.png')).toBe('alice-chat');
            expect(getEntityLastChat(harness.root, 'Alicia.png')).toBeUndefined();
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });

        test('moves chats cleanly when target chats folder already exists as an empty directory', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'alice-chat.jsonl'), CHAT_CONTENT);
            fs.mkdirSync(chatsFolder('Alicia'), { recursive: true });

            const answer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(answer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(fs.readFileSync(path.join(chatsFolder('Alicia'), 'alice-chat.jsonl'), 'utf8')).toBe(CHAT_CONTENT);
            expect(lockEntriesIn(chatsFolder('Alicia'))).toEqual([]);
        });

        test('waits for held chat file locks before moving chats and does not copy lock directories', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const oldChatPath = path.join(chatsFolder('Alice'), 'locked-chat.jsonl');
            fs.writeFileSync(oldChatPath, CHAT_CONTENT);

            const releaseChatLock = await acquireChatFileLockAsync(oldChatPath, { createDirectory: false });
            let settled = false;
            const renamePromise = post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' }).then(result => {
                settled = true;
                return result;
            });

            await new Promise(resolve => setTimeout(resolve, 60));
            expect(settled).toBe(false);
            expect(fs.existsSync(oldChatPath)).toBe(true);

            await releaseChatLock();
            const answer = await renamePromise;

            expect(answer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(fs.readdirSync(chatsFolder('Alicia'))).toEqual(['locked-chat.jsonl']);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });

        test('invalidates character and chat caches and rekeys _chat_recovery snapshots on rename', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const oldAvatarPath = cardPath('Alice.png');
            const oldChatPath = path.join(chatsFolder('Alice'), 'story.jsonl');
            fs.writeFileSync(oldChatPath, CHAT_CONTENT);

            expect((await post('get', { avatar_url: 'Alice.png' })).status).toBe(200);
            const oldStat = fs.statSync(oldAvatarPath);
            const oldTarget = createCharacterChatTarget({
                chatsDirectory: harness.directories.chats,
                backupDirectory: harness.directories.backups,
                owner: 'Alice',
                filename: 'story.jsonl',
            });
            writeLatestChatSnapshot(oldTarget, CHAT_CONTENT);
            expect(loadActiveChatWithRecovery(oldTarget).status).toBe('ok');
            const chatStats = fs.statSync(oldChatPath, { bigint: true });
            chatInfoCache.set(oldChatPath, chatStats, { mes: 'Hello there.', previewLimitCached: 1 }, currentTimeNs() + 60_000_000_000n);
            const indexDeleteSpy = jest.spyOn(characterIndex, 'delete');

            const renameAnswer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(renameAnswer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(indexDeleteSpy).toHaveBeenCalledWith(oldAvatarPath);
            expect(chatStateCache.get(oldChatPath)).toBeNull();
            expect(chatInfoCache.getIfStatMatches(oldChatPath, chatStats, 1)).toBeNull();

            const oldRecoveryPaths = getChatRecoveryPaths(oldTarget);
            expect(fs.existsSync(oldRecoveryPaths.latestPath)).toBe(false);

            const newTarget = createCharacterChatTarget({
                chatsDirectory: harness.directories.chats,
                backupDirectory: harness.directories.backups,
                owner: 'Alicia',
                filename: 'story.jsonl',
            });
            expect(isChatRecoverable(newTarget)).toBe(true);
            fs.writeFileSync(newTarget.activePath, '{corrupt active file', 'utf8');
            const recovered = loadActiveChatWithRecovery(newTarget);
            expect(recovered.status).toBe('ok');
            expect(recovered.recovered).toBe(true);
            expect(recovered.records[1].mes).toBe('Hello there.');

            // Verify memoryCache eviction even if a same-size/same-mtime replacement lands at the old avatar path.
            const replacement = createV2Card();
            replacement.name = 'BrandNew';
            replacement.data.name = 'BrandNew';
            replacement.description = 'Original description';
            replacement.data.description = 'Original description';
            replacement.personality = 'Original personality';
            replacement.data.personality = 'Original personality';
            const replacementBytes = createCardPng(replacement);
            fs.writeFileSync(oldAvatarPath, replacementBytes);
            fs.utimesSync(oldAvatarPath, oldStat.atime, oldStat.mtime);
            const fetched = await post('get', { avatar_url: 'Alice.png' });
            expect(fetched.status).toBe(200);
            expect(fetched.body.name).toBe('BrandNew');
        });

        test('restores the old entity-last-chat entry when rename fails mid-way and rolls back', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'kept.jsonl'), CHAT_CONTENT);
            await setEntityLastChatAsync(harness.root, 'Alice.png', 'kept');

            const oldAvatarPath = cardPath('Alice.png');
            const realUnlinkSync = fs.unlinkSync.bind(fs);
            jest.spyOn(fs, 'unlinkSync').mockImplementation((targetPath) => {
                if (path.resolve(String(targetPath)) === path.resolve(oldAvatarPath)) {
                    throw Object.assign(new Error('Old avatar locked'), { code: 'EBUSY' });
                }
                return realUnlinkSync(targetPath);
            });

            const answer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(answer.status).toBe(500);
            expect(fs.existsSync(oldAvatarPath)).toBe(true);
            expect(fs.existsSync(cardPath('Alicia.png'))).toBe(false);
            expect(fs.existsSync(path.join(chatsFolder('Alice'), 'kept.jsonl'))).toBe(true);
            expect(fs.existsSync(chatsFolder('Alicia'))).toBe(false);
            expect(getEntityLastChat(harness.root, 'Alice.png')).toBe('kept');
            expect(getEntityLastChat(harness.root, 'Alicia.png')).toBeUndefined();
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });

        test('ignores .lock.owner.json sidecars in target chats folder and does not copy source .lock.owner.json files', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const oldChatPath = path.join(chatsFolder('Alice'), 'story.jsonl');
            fs.writeFileSync(oldChatPath, CHAT_CONTENT);
            const oldOwnerFile = `${getChatFileLockPath(oldChatPath)}.owner.json`;
            fs.writeFileSync(oldOwnerFile, JSON.stringify({ pid: 999999 }), 'utf8');

            fs.mkdirSync(chatsFolder('Alicia'), { recursive: true });
            const newChatPath = path.join(chatsFolder('Alicia'), 'story.jsonl');
            const newOwnerFile = `${getChatFileLockPath(newChatPath)}.owner.json`;
            fs.writeFileSync(newOwnerFile, JSON.stringify({ pid: 999999 }), 'utf8');

            const answer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(answer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(fs.readFileSync(newChatPath, 'utf8')).toBe(CHAT_CONTENT);
            expect(fs.existsSync(path.join(chatsFolder('Alicia'), path.basename(oldOwnerFile)))).toBe(false);
            expect(fs.existsSync(newOwnerFile)).toBe(true);
            expect(fs.existsSync(oldChatPath)).toBe(false);
            expect(fs.existsSync(oldOwnerFile)).toBe(true);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });

        test('cleans up partial copied chats after a mid-copy fs.cpSync failure so a retry rename succeeds', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'chat-a.jsonl'), CHAT_CONTENT);
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'chat-b.jsonl'), CHAT_CONTENT);
            await setEntityLastChatAsync(harness.root, 'Alice.png', 'chat-a');

            const realCpSync = fs.cpSync.bind(fs);
            let failedOnce = false;
            const cpSpy = jest.spyOn(fs, 'cpSync').mockImplementation((source, destination, options) => {
                if (!failedOnce && path.resolve(String(source)) === path.resolve(chatsFolder('Alice'))) {
                    failedOnce = true;
                    fs.mkdirSync(String(destination), { recursive: true });
                    fs.writeFileSync(path.join(String(destination), 'chat-a.jsonl'), CHAT_CONTENT);
                    throw Object.assign(new Error('Disk full during chat copy'), { code: 'ENOSPC' });
                }
                return realCpSync(source, destination, options);
            });

            const failedAnswer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(failedOnce).toBe(true);
            expect(failedAnswer.status).toBe(500);
            expect(fs.existsSync(cardPath('Alice.png'))).toBe(true);
            expect(fs.existsSync(cardPath('Alicia.png'))).toBe(false);
            expect(fs.existsSync(path.join(chatsFolder('Alice'), 'chat-a.jsonl'))).toBe(true);
            expect(fs.existsSync(path.join(chatsFolder('Alice'), 'chat-b.jsonl'))).toBe(true);
            expect(fs.existsSync(chatsFolder('Alicia'))).toBe(false);
            expect(getEntityLastChat(harness.root, 'Alice.png')).toBe('chat-a');
            expect(getEntityLastChat(harness.root, 'Alicia.png')).toBeUndefined();
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);

            cpSpy.mockRestore();

            const retryAnswer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(retryAnswer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(fs.readdirSync(chatsFolder('Alicia')).sort()).toEqual(['chat-a.jsonl', 'chat-b.jsonl']);
            expect(getEntityLastChat(harness.root, 'Alicia.png')).toBe('chat-a');
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);
        });

        test('keeps held chat lock directories on disk until chat locks release during rename', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const oldChatPath = path.join(chatsFolder('Alice'), 'story.jsonl');
            fs.writeFileSync(oldChatPath, CHAT_CONTENT);
            const expectedLockPath = getChatFileLockPath(oldChatPath);

            const realRmSync = fs.rmSync.bind(fs);
            const realRmdir = fs.promises.rmdir.bind(fs.promises);
            let oldChatRemovedWhileLockHeld = false;
            let oldFolderRemovedAfterLockReleased = false;
            const deletedProtectedPaths = [];

            jest.spyOn(fs, 'rmSync').mockImplementation((targetPath, options) => {
                const resolved = path.resolve(String(targetPath));
                if (resolved === path.resolve(chatsFolder('Alice')) || resolved === path.resolve(expectedLockPath)) {
                    deletedProtectedPaths.push(resolved);
                }
                const isOldChat = resolved === path.resolve(oldChatPath);
                const lockHeldBefore = isOldChat && fs.existsSync(expectedLockPath);
                const result = realRmSync(targetPath, options);
                if (isOldChat && lockHeldBefore && fs.existsSync(expectedLockPath)) {
                    oldChatRemovedWhileLockHeld = true;
                }
                return result;
            });
            jest.spyOn(fs.promises, 'rmdir').mockImplementation(async (targetPath, options) => {
                if (path.resolve(String(targetPath)) === path.resolve(chatsFolder('Alice'))) {
                    oldFolderRemovedAfterLockReleased = !fs.existsSync(expectedLockPath);
                }
                return realRmdir(targetPath, options);
            });

            const answer = await post('rename', { avatar_url: 'Alice.png', new_name: 'Alicia' });

            expect(answer).toEqual({ status: 200, body: { avatar: 'Alicia.png' } });
            expect(deletedProtectedPaths).toEqual([]);
            expect(oldChatRemovedWhileLockHeld).toBe(true);
            expect(oldFolderRemovedAfterLockReleased).toBe(true);
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(fs.existsSync(expectedLockPath)).toBe(false);
            expect(console.error).not.toHaveBeenCalled();
        });
    });

    describe('POST /edit-attribute security and V1 card support', () => {
        test.each([
            ['__proto__', '__proto__'],
            ['constructor', 'constructor'],
            ['prototype', 'prototype'],
            ['inherited toString', 'toString'],
            ['inherited valueOf', 'valueOf'],
            ['number', 42],
            ['array', ['description']],
            ['unconvertible object', UNCONVERTIBLE],
            ['empty string', ''],
        ])('rejects invalid or prototype field (%s) with HTTP 400 and leaves card untouched', async (_label, field) => {
            const before = fs.readFileSync(cardPath('Alice.png'));

            const answer = await post('edit-attribute', {
                avatar_url: 'Alice.png',
                ch_name: 'Alice',
                field,
                value: 'polluted',
            });

            expect(answer.status).toBe(400);
            expect(fs.readFileSync(cardPath('Alice.png')).equals(before)).toBe(true);
        });

        test('edits an attribute on a V1 character card without char.data without crashing and rejects unknown fields with 400', async () => {
            const v1 = createV1Card();
            v1.name = 'LegacyV1';
            fs.writeFileSync(cardPath('LegacyV1.png'), createCardPng(v1));

            const unknownFieldAnswer = await post('edit-attribute', {
                avatar_url: 'LegacyV1.png',
                ch_name: 'LegacyV1',
                field: 'nonexistent_field',
                value: 'nope',
            });
            expect(unknownFieldAnswer.status).toBe(400);

            const answer = await post('edit-attribute', {
                avatar_url: 'LegacyV1.png',
                ch_name: 'LegacyV1',
                field: 'description',
                value: 'Updated V1 description',
            });

            expect(answer.status).toBe(200);
            const saved = readCardJson('LegacyV1.png');
            expect(saved.description).toBe('Updated V1 description');
            expect(saved.data.description).toBe('Updated V1 description');
        });
    });

    describe('POST /delete locking and cache eviction', () => {
        test('waits for held chat locks before deleting chats and evicts character caches immediately', async () => {
            const alicePath = cardPath('Alice.png');
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const chatPath = path.join(chatsFolder('Alice'), 'first.jsonl');
            fs.writeFileSync(chatPath, CHAT_CONTENT);

            expect((await post('get', { avatar_url: 'Alice.png' })).status).toBe(200);
            const beforeStat = fs.statSync(alicePath);
            const indexDeleteSpy = jest.spyOn(characterIndex, 'delete');

            const releaseChatLock = await acquireChatFileLockAsync(chatPath, { createDirectory: false });
            let settled = false;
            const deletePromise = post('delete', { avatar_url: 'Alice.png', delete_chats: true }).then(result => {
                settled = true;
                return result;
            });

            await new Promise(resolve => setTimeout(resolve, 60));
            expect(settled).toBe(false);
            expect(fs.existsSync(chatPath)).toBe(true);
            expect(fs.existsSync(alicePath)).toBe(true);

            await releaseChatLock();
            const answer = await deletePromise;

            expect(answer.status).toBe(200);
            expect(fs.existsSync(alicePath)).toBe(false);
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(indexDeleteSpy).toHaveBeenCalledWith(alicePath);
            expect(lockEntriesIn(harness.directories.characters)).toEqual([]);

            // Writing a different card at the same path with the old mtime must not serve the evicted memoryCache entry.
            // The date-added metadata hides a card whose change time is not after the deletion. A file system with a coarse clock (tmpfs,
            // about 6 ms behind Date.now()) can stamp the new card before the deletion, which this test is not about, so the deletion is
            // dated well before the new card instead of waiting for the file clock to pass it.
            await removeEntityDateAddedAsync(harness.directories.root, 'characters', 'Alice.png', Date.now() - 60_000);
            const replacement = createV2Card();
            replacement.name = 'Recreated';
            replacement.data.name = 'Recreated';
            replacement.description = 'Original description';
            replacement.data.description = 'Original description';
            replacement.personality = 'Original personality';
            replacement.data.personality = 'Original personality';
            fs.writeFileSync(alicePath, createCardPng(replacement));
            fs.utimesSync(alicePath, beforeStat.atime, beforeStat.mtime);

            const fetched = await post('get', { avatar_url: 'Alice.png' });
            expect(fetched.status).toBe(200);
            expect(fetched.body.name).toBe('Recreated');
        });

        test('keeps held chat lock directories on disk until chat locks release during delete', async () => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            const chatPath = path.join(chatsFolder('Alice'), 'story.jsonl');
            fs.writeFileSync(chatPath, CHAT_CONTENT);
            const expectedLockPath = getChatFileLockPath(chatPath);

            const realRmSync = fs.rmSync.bind(fs);
            const realPromisesRm = fs.promises.rm.bind(fs.promises);
            const realRmdir = fs.promises.rmdir.bind(fs.promises);
            let chatRemovedWhileLockHeld = false;
            let chatsDirRemovedAfterLockReleased = false;
            const deletedProtectedPaths = [];

            jest.spyOn(fs, 'rmSync').mockImplementation((targetPath, options) => {
                const resolved = path.resolve(String(targetPath));
                if (resolved === path.resolve(chatsFolder('Alice')) || resolved === path.resolve(expectedLockPath)) {
                    deletedProtectedPaths.push(resolved);
                }
                const isTargetChat = resolved === path.resolve(chatPath);
                const lockHeldBefore = isTargetChat && fs.existsSync(expectedLockPath);
                const result = realRmSync(targetPath, options);
                if (isTargetChat && lockHeldBefore && fs.existsSync(expectedLockPath)) {
                    chatRemovedWhileLockHeld = true;
                }
                return result;
            });
            jest.spyOn(fs.promises, 'rm').mockImplementation(async (targetPath, options) => {
                const resolved = path.resolve(String(targetPath));
                if (resolved === path.resolve(chatsFolder('Alice')) || resolved === path.resolve(expectedLockPath)) {
                    deletedProtectedPaths.push(resolved);
                }
                return realPromisesRm(targetPath, options);
            });
            jest.spyOn(fs.promises, 'rmdir').mockImplementation(async (targetPath, options) => {
                if (path.resolve(String(targetPath)) === path.resolve(chatsFolder('Alice'))) {
                    chatsDirRemovedAfterLockReleased = !fs.existsSync(expectedLockPath);
                }
                return realRmdir(targetPath, options);
            });

            const answer = await post('delete', { avatar_url: 'Alice.png', delete_chats: true });

            expect(answer.status).toBe(200);
            expect(deletedProtectedPaths).toEqual([]);
            expect(chatRemovedWhileLockHeld).toBe(true);
            expect(chatsDirRemovedAfterLockReleased).toBe(true);
            expect(fs.existsSync(cardPath('Alice.png'))).toBe(false);
            expect(fs.existsSync(chatsFolder('Alice'))).toBe(false);
            expect(fs.existsSync(expectedLockPath)).toBe(false);
            expect(console.error).not.toHaveBeenCalled();
        });
    });

    describe('route input validation, upload cleanup, and format compatibility', () => {
        test('cleans up temporary uploads in finally across rejected and failing create, edit, edit-avatar, and import requests', async () => {
            const samplePng = createImagePng();

            expect((await harness.upload('/api/characters/create', samplePng, 'avatar.png', { file_name: 'Nope' })).status).toBe(400);
            expect(uploadEntries()).toEqual([]);

            const populatedCard = createV2Card();
            populatedCard.name = 'Alice';
            populatedCard.data.name = 'Alice';
            fs.writeFileSync(cardPath('Alice.png'), createCardPng(populatedCard));
            expect((await harness.upload('/api/characters/edit', samplePng, 'avatar.png', {
                avatar_url: 'Alice.png',
                ch_name: 'Alice',
                description: '',
                personality: '',
                scenario: '',
                first_mes: '',
                mes_example: '',
            })).status).toBe(409);
            expect(uploadEntries()).toEqual([]);

            expect((await harness.upload('/api/characters/edit', samplePng, 'avatar.png', {
                avatar_url: 'Alice.png',
            })).status).toBe(400);
            expect(uploadEntries()).toEqual([]);

            expect((await harness.upload('/api/characters/edit-avatar', samplePng, 'avatar.png', {
                avatar_url: 'Missing.png',
            })).status).toBe(400);
            expect(uploadEntries()).toEqual([]);

            expect((await harness.importCard(Buffer.from('{}'), 'unsupported')).body).toEqual({ error: true });
            expect(uploadEntries()).toEqual([]);

            expect((await harness.importCard(Buffer.from('not a png'), 'png')).body).toEqual({ error: true });
            expect(uploadEntries()).toEqual([]);

            const recoveryPath = `${cardPath('Alice.png')}.sillybunny-write-recovery`;
            fs.writeFileSync(recoveryPath, 'corrupt');
            expect((await harness.importCard(createCardPng(createV2Card()), 'png', { preserved_name: 'Alice.png' })).status).toBe(500);
            expect(uploadEntries()).toEqual([]);
            fs.rmSync(recoveryPath, { force: true });
        });

        test('POST /all lists character cards with uppercase .PNG extensions', async () => {
            const upperCard = createV2Card();
            upperCard.name = 'UpperCase';
            upperCard.data.name = 'UpperCase';
            fs.writeFileSync(cardPath('UpperCase.PNG'), createCardPng(upperCard));

            const answer = await post('all');

            expect(answer.status).toBe(200);
            expect(answer.body.map(character => character.avatar)).toContain('UpperCase.PNG');
        });

        test('Gradio JSON import uses char_name for the initial chat name instead of undefined', async () => {
            const gradio = createGradioCard();
            gradio.char_name = 'GradioHero';

            const answer = await harness.importCard(Buffer.from(JSON.stringify(gradio), 'utf8'), 'json');

            expect(answer.status).toBe(200);
            expect(answer.body.file_name).toBe('GradioHero');
            const imported = readCardJson('GradioHero.png');
            expect(imported.name).toBe('GradioHero');
            expect(imported.chat).toMatch(/^GradioHero - /);
            expect(imported.chat).not.toContain('undefined');
        });

        test.each([
            ['missing', undefined],
            ['number', 123],
            ['array', ['Alice']],
            ['unconvertible object', UNCONVERTIBLE],
        ])('POST /create rejects non-string ch_name (%s) with HTTP 400 instead of throwing 500', async (_label, chName) => {
            const answer = await post('create', { ch_name: chName });
            expect(answer.status).toBe(400);
        });

        test.each([
            ['number', 123],
            ['array', ['story']],
            ['unconvertible object', UNCONVERTIBLE],
        ])('POST /chats rejects non-string file_name (%s) with HTTP 400 instead of throwing 500', async (_label, fileName) => {
            fs.mkdirSync(chatsFolder('Alice'), { recursive: true });
            fs.writeFileSync(path.join(chatsFolder('Alice'), 'story.jsonl'), CHAT_CONTENT);

            const answer = await post('chats', { avatar_url: 'Alice.png', file_name: fileName });
            expect(answer.status).toBe(400);
        });

        test('POST /import returns 400 and deletes temp uploads when JSON or YAML card names are non-strings', async () => {
            expect((await harness.importCard(Buffer.from(JSON.stringify({ name: 123 }), 'utf8'), 'json')).status).toBe(400);
            expect(uploadEntries()).toEqual([]);

            expect((await harness.importCard(Buffer.from(JSON.stringify({ char_name: { bad: true } }), 'utf8'), 'json')).status).toBe(400);
            expect(uploadEntries()).toEqual([]);

            expect((await harness.importCard(Buffer.from('name: 123\ncontext: Test\n', 'utf8'), 'yaml')).status).toBe(400);
            expect(uploadEntries()).toEqual([]);
        });
    });
});
