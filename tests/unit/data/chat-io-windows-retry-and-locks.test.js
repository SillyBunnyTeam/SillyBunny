/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import express from 'express';
import multer from 'multer';

import { setConfigFilePath } from '../../../src/util.js';
import { canCreateFileSymlinks } from '../../support/util/platform-capabilities.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
const BACKUP_THROTTLE_INTERVAL_MS = 30_000;

const {
    backupDedupeCache,
    chatInfoCache,
    chatStateCache,
    computeSha256,
    extractStatTuple,
    getLatestBackupFileInfo,
    pruneBackupsByPrefix,
    withValidationTime,
    writeAtomicBackupFileSync,
    writeChatFileInPlaceFast,
} = await import('../../../src/chat-io-fastpath.js');

const { tryWriteFileSync } = await import('../../../src/durable-file-write.js');
const { getChatFileLockPath, withChatFileLockAsync } = await import('../../../src/chat-file-lock.js');
const {
    clearActiveDeferredChatPreWrites,
    clearDeferredPreWriteBackupSequence,
    getDeferredPreWriteBackupDecision,
} = await import('../../../src/chat-backup-store.js');
const {
    clearChatRecoveryRuntimeCaches,
    createCharacterChatTarget,
    createGroupChatTarget,
    getChatRecoveryPaths,
    loadActiveChatWithRecovery,
    loadActiveChatWithRecoveryAsync,
    registerChatLockOwner,
    writeLatestChatSnapshot,
} = await import('../../../src/chat-recovery.js');
const hadThrottleIntervalEnv = Object.hasOwn(process.env, 'SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL');
const previousThrottleIntervalEnv = process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL;
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = String(BACKUP_THROTTLE_INTERVAL_MS);
let chatsModule;
try {
    chatsModule = await import('../../../src/endpoints/chats.js');
} finally {
    if (hadThrottleIntervalEnv) {
        process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = previousThrottleIntervalEnv;
    } else {
        delete process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL;
    }
}
const {
    IntegrityMismatchError,
    router: chatsRouter,
    trySaveChat,
} = chatsModule;

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
const fileLockRequire = createRequire(new URL('../../../src/file-lock.js', import.meta.url));
const gracefulFs = createRequire(fileLockRequire.resolve('proper-lockfile'))('graceful-fs');
const describeWithFileSymlinks = canCreateFileSymlinks() ? describe : describe.skip;

function withPlatform(platform, fn) {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    let restored = false;
    const restore = () => {
        if (!restored) {
            restored = true;
            Object.defineProperty(process, 'platform', originalPlatformDescriptor);
        }
    };
    try {
        const result = fn();
        if (result && typeof result.finally === 'function') {
            return result.finally(restore);
        }
        restore();
        return result;
    } catch (error) {
        restore();
        throw error;
    }
}

function makeChatPayload(messageText, integrity = undefined) {
    return [
        {
            chat_metadata: integrity ? { integrity } : {},
            user_name: 'User',
            character_name: 'Character',
        },
        {
            name: 'Character',
            is_user: false,
            mes: messageText,
        },
    ];
}

function makeChatJsonl(messageText, integrity = undefined) {
    return makeChatPayload(messageText, integrity).map(row => JSON.stringify(row)).join('\n');
}

function makeWindowsError(code = 'EBUSY') {
    return Object.assign(new Error(`Simulated Windows ${code}`), { code });
}

describe('Chat I/O Windows retries, locking races, and endpoint hardening', () => {
    let tempRoot;
    let directories;
    let uploadsDir;
    let server;
    let baseUrl;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'test-user' },
                directories,
            };
            next();
        });
        const upload = multer({
            storage: multer.diskStorage({
                destination: (_req, _file, cb) => cb(null, uploadsDir),
                filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${file.originalname}`),
            }),
        });
        app.use('/api/chats/import', upload.single('avatar'));
        app.use('/api/chats', chatsRouter);

        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-chat-io-'));
        uploadsDir = path.join(tempRoot, '_uploads');
        directories = {
            backups: path.join(tempRoot, 'backups'),
            chats: path.join(tempRoot, 'chats'),
            characters: path.join(tempRoot, 'characters'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
        };
        for (const directory of [...Object.values(directories), uploadsDir]) {
            fs.mkdirSync(directory, { recursive: true });
        }
        chatStateCache.clear();
        chatInfoCache.clear();
        backupDedupeCache.clear();
        clearChatRecoveryRuntimeCaches();
        clearActiveDeferredChatPreWrites();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        clearActiveDeferredChatPreWrites();
        clearChatRecoveryRuntimeCaches();
        chatStateCache.clear();
        chatInfoCache.clear();
        backupDedupeCache.clear();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    afterAll(async () => {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
        }
    });

    function postJson(routePath, body) {
        return fetch(`${baseUrl}${routePath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    function postImportMultipart(fields, file) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) {
            if (Array.isArray(value)) {
                for (const item of value) {
                    form.append(key, item);
                }
            } else {
                form.append(key, value);
            }
        }
        if (file) {
            form.append('avatar', new Blob([file.content], { type: file.type ?? 'application/octet-stream' }), file.name);
        }
        return fetch(`${baseUrl}/api/chats/import`, {
            method: 'POST',
            body: form,
        });
    }

    describe('Windows in-place retry after Barrier #1 byte-0 poison and recovery snapshot preservation', () => {
        test('writeChatFileInPlaceFast retries after Barrier #1 transient EBUSY without failing pre-mutation checks', () => {
            withPlatform('win32', () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const chatDir = path.join(directories.chats, 'RetryCard');
                fs.mkdirSync(chatDir, { recursive: true });
                const chatFile = path.join(chatDir, 'retry.jsonl');
                const originalBytes = Buffer.from(makeChatJsonl('original message', 'slug-1'), 'utf8');
                const nextBytes = Buffer.from(makeChatJsonl('updated message after retry', 'slug-2'), 'utf8');
                fs.writeFileSync(chatFile, originalBytes);

                const initialStats = fs.lstatSync(chatFile, { bigint: true });
                const settledTuple = withValidationTime(extractStatTuple(initialStats), initialStats.ctimeNs + 500_000_000n);
                const realFsync = fs.fsyncSync.bind(fs);
                let targetFsyncCalls = 0;
                jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
                    const st = fs.fstatSync(fd, { bigint: true });
                    if (st.ino === initialStats.ino) {
                        targetFsyncCalls++;
                        if (targetFsyncCalls === 2) {
                            throw makeWindowsError('EBUSY');
                        }
                    }
                    return realFsync(fd);
                });

                const postTuple = writeChatFileInPlaceFast(chatFile, nextBytes, {
                    expectedFileIdentity: { dev: initialStats.dev, ino: initialStats.ino },
                    expectedFileHash: computeSha256(originalBytes),
                    expectedStatTuple: settledTuple,
                });

                expect(postTuple).not.toBeNull();
                expect(targetFsyncCalls).toBe(5);
                expect(fs.readFileSync(chatFile)).toEqual(nextBytes);
            });
        });

        test('trySaveChat completes cleanly when Barrier #2 hits transient Windows EBUSY after Barrier #1', async () => {
            await withPlatform('win32', async () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const owner = 'RetrySaveCard';
                const fileName = 'session.jsonl';
                const chatDir = path.join(directories.chats, owner);
                fs.mkdirSync(chatDir, { recursive: true });
                const chatFile = path.join(chatDir, fileName);
                const recoveryTarget = createCharacterChatTarget({
                    chatsDirectory: directories.chats,
                    backupDirectory: directories.backups,
                    owner,
                    filename: fileName,
                });

                const first = await trySaveChat(makeChatPayload('turn one'), chatFile, false, 'u1', owner, directories.backups, {
                    recoveryTarget,
                    deferBackup: true,
                });
                const activeStats = fs.lstatSync(chatFile, { bigint: true });
                const realFsync = fs.fsyncSync.bind(fs);
                let activeFsyncs = 0;
                jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
                    const st = fs.fstatSync(fd, { bigint: true });
                    if (st.ino === activeStats.ino) {
                        activeFsyncs++;
                        if (activeFsyncs === 2) {
                            throw makeWindowsError('EBUSY');
                        }
                    }
                    return realFsync(fd);
                });

                const second = await trySaveChat(makeChatPayload('turn two', first.integrity), chatFile, false, 'u1', owner, directories.backups, {
                    recoveryTarget,
                    deferBackup: true,
                });

                expect(second.integrity).not.toBe(first.integrity);
                const { latestPath } = getChatRecoveryPaths(recoveryTarget);
                expect(fs.existsSync(latestPath)).toBe(true);
                expect(fs.readFileSync(chatFile, 'utf8')).toContain('turn two');
                expect(fs.readFileSync(latestPath, 'utf8')).toContain('turn two');
            });
        });

        test('trySaveChat preserves .latest.jsonl when retry fails with EMLINK after Barrier #1 mutated active bytes', async () => {
            await withPlatform('win32', async () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const owner = 'HardlinkRaceCard';
                const fileName = 'race.jsonl';
                const chatDir = path.join(directories.chats, owner);
                fs.mkdirSync(chatDir, { recursive: true });
                const chatFile = path.join(chatDir, fileName);
                const hardlinkPath = path.join(chatDir, 'race-link.jsonl');
                const recoveryTarget = createCharacterChatTarget({
                    chatsDirectory: directories.chats,
                    backupDirectory: directories.backups,
                    owner,
                    filename: fileName,
                });

                const first = await trySaveChat(makeChatPayload('turn one'), chatFile, false, 'u1', owner, directories.backups, {
                    recoveryTarget,
                    deferBackup: true,
                });
                const activeStats = fs.lstatSync(chatFile, { bigint: true });
                const realFsync = fs.fsyncSync.bind(fs);
                let activeFsyncs = 0;
                jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
                    const st = fs.fstatSync(fd, { bigint: true });
                    if (st.ino === activeStats.ino) {
                        activeFsyncs++;
                        if (activeFsyncs === 2) {
                            fs.linkSync(chatFile, hardlinkPath);
                            throw makeWindowsError('EBUSY');
                        }
                    }
                    return realFsync(fd);
                });

                await expect(
                    trySaveChat(makeChatPayload('turn two saved only in latest', first.integrity), chatFile, false, 'u1', owner, directories.backups, {
                        recoveryTarget,
                        deferBackup: true,
                    }),
                ).rejects.toBeInstanceOf(IntegrityMismatchError);

                const { latestPath } = getChatRecoveryPaths(recoveryTarget);
                expect(fs.existsSync(latestPath)).toBe(true);
                expect(fs.readFileSync(latestPath, 'utf8')).toContain('turn two saved only in latest');

                fs.unlinkSync(hardlinkPath);
                const recovered = await loadActiveChatWithRecoveryAsync(recoveryTarget);
                expect(recovered.status).toBe('ok');
                expect(recovered.recovered).toBe(true);
                expect(recovered.records[1].mes).toBe('turn two saved only in latest');
            });
        });

        test('writeChatFileInPlaceFast does not overwrite a replacement file on retry ESTALE and marks targetMutated', () => {
            withPlatform('win32', () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const chatDir = path.join(directories.chats, 'ReplaceRaceCard');
                fs.mkdirSync(chatDir, { recursive: true });
                const chatFile = path.join(chatDir, 'replace.jsonl');
                const originalBytes = Buffer.from(makeChatJsonl('original', 'slug-1'), 'utf8');
                const replacementBytes = Buffer.from(makeChatJsonl('external replacement', 'slug-ext'), 'utf8');
                const nextBytes = Buffer.from(makeChatJsonl('my write', 'slug-2'), 'utf8');
                fs.writeFileSync(chatFile, originalBytes);

                const initialStats = fs.lstatSync(chatFile, { bigint: true });
                const realFsync = fs.fsyncSync.bind(fs);
                let activeFsyncs = 0;
                jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
                    const st = fs.fstatSync(fd, { bigint: true });
                    if (st.ino === initialStats.ino) {
                        activeFsyncs++;
                        if (activeFsyncs === 2) {
                            throw makeWindowsError('EBUSY');
                        }
                    }
                    return realFsync(fd);
                });
                const realClose = fs.closeSync.bind(fs);
                let replacedAfterFirstClose = false;
                jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
                    realClose(fd);
                    if (!replacedAfterFirstClose && activeFsyncs === 2) {
                        replacedAfterFirstClose = true;
                        const staged = `${chatFile}.staged`;
                        fs.writeFileSync(staged, replacementBytes);
                        fs.renameSync(staged, chatFile);
                    }
                });

                let caught;
                try {
                    writeChatFileInPlaceFast(chatFile, nextBytes, {
                        expectedFileIdentity: { dev: initialStats.dev, ino: initialStats.ino },
                        expectedFileHash: computeSha256(originalBytes),
                    });
                } catch (error) {
                    caught = error;
                }

                expect(caught?.code).toBe('ESTALE');
                expect(caught?.targetMutated).toBe(true);
                expect(fs.readFileSync(chatFile)).toEqual(replacementBytes);
            });
        });

        test('trySaveChat still reconciles .latest.jsonl when rejected before mutation (targetMutated is false)', async () => {
            const owner = 'PreMutationRejectCard';
            const fileName = 'pre-reject.jsonl';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, fileName);
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner,
                filename: fileName,
            });

            const first = await trySaveChat(makeChatPayload('original valid chat'), chatFile, false, 'u1', owner, directories.backups, {
                recoveryTarget,
                deferBackup: true,
            });

            const externalBytes = makeChatJsonl('external valid chat', 'external-slug');
            const realOpen = fs.openSync.bind(fs);
            let tampered = false;
            jest.spyOn(fs, 'openSync').mockImplementation((target, flags, ...rest) => {
                if (!tampered && target === chatFile && flags === 'r+') {
                    tampered = true;
                    const staged = `${chatFile}.ext`;
                    fs.writeFileSync(staged, externalBytes, 'utf8');
                    fs.renameSync(staged, chatFile);
                }
                return realOpen(target, flags, ...rest);
            });

            await expect(
                trySaveChat(makeChatPayload('rejected save', first.integrity), chatFile, false, 'u1', owner, directories.backups, {
                    recoveryTarget,
                    deferBackup: true,
                }),
            ).rejects.toBeInstanceOf(IntegrityMismatchError);

            const { latestPath } = getChatRecoveryPaths(recoveryTarget);
            expect(fs.readFileSync(latestPath, 'utf8')).toBe(externalBytes);
        });
    });

    describe('Durable file writes, unique fallback temp names, and symlink/hardlink guards', () => {
        test('tryWriteFileSync invalidateBeforeWrite retries after Barrier #1 EBUSY without re-failing expectedFileHash', () => {
            withPlatform('win32', () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const filePath = path.join(tempRoot, 'guarded-retry.jsonl');
                const originalText = makeChatJsonl('before guarded retry', 's1');
                const nextText = makeChatJsonl('after guarded retry', 's2');
                fs.writeFileSync(filePath, originalText, 'utf8');
                const stats = fs.lstatSync(filePath, { bigint: true });
                const expectedFileHash = computeSha256(Buffer.from(originalText, 'utf8'));

                const realFsync = fs.fsyncSync.bind(fs);
                let targetFsyncs = 0;
                jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
                    const st = fs.fstatSync(fd, { bigint: true });
                    if (st.ino === stats.ino) {
                        targetFsyncs++;
                        if (targetFsyncs === 2) {
                            throw makeWindowsError('EBUSY');
                        }
                    }
                    return realFsync(fd);
                });

                tryWriteFileSync(filePath, nextText, 'utf8', {
                    preserveFileIdentity: true,
                    expectedFileIdentity: { dev: stats.dev, ino: stats.ino },
                    expectedFileHash,
                    invalidateBeforeWrite: true,
                });

                expect(targetFsyncs).toBe(5);
                expect(fs.readFileSync(filePath, 'utf8')).toBe(nextText);
            });
        });

        test('tryWriteFileSync fallback refuses copyFileSync and direct write onto a hard-linked target', () => {
            withPlatform('win32', () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                jest.spyOn(console, 'debug').mockImplementation(() => {});
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                const filePath = path.join(tempRoot, 'hardlinked.json');
                const aliasPath = path.join(tempRoot, 'hardlinked-alias.json');
                fs.writeFileSync(filePath, 'keep-original', 'utf8');
                fs.linkSync(filePath, aliasPath);

                const copySpy = jest.spyOn(fs, 'copyFileSync');
                jest.spyOn(fs, 'renameSync').mockImplementation(() => {
                    throw makeWindowsError('EBUSY');
                });

                let caught;
                try {
                    tryWriteFileSync(filePath, 'must-not-overwrite', 'utf8');
                } catch (error) {
                    caught = error;
                }

                expect(caught?.code).toBe('EMLINK');
                expect(copySpy).not.toHaveBeenCalled();
                expect(fs.readFileSync(filePath, 'utf8')).toBe('keep-original');
                expect(fs.readFileSync(aliasPath, 'utf8')).toBe('keep-original');
                expect(fs.readdirSync(tempRoot).filter(name => name.endsWith('.tmp'))).toEqual([]);
            });
        });

        describeWithFileSymlinks('when file symbolic links can be created', () => {
            test('tryWriteFileSync fallback refuses overwriting a symlink target in place', () => {
                withPlatform('win32', () => {
                    jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                    jest.spyOn(console, 'debug').mockImplementation(() => {});
                    jest.spyOn(console, 'warn').mockImplementation(() => {});
                    const targetPath = path.join(tempRoot, 'symlink-real.json');
                    const linkPath = path.join(tempRoot, 'symlink-alias.json');
                    fs.writeFileSync(targetPath, 'do-not-mutate', 'utf8');
                    fs.symlinkSync(targetPath, linkPath);

                    const copySpy = jest.spyOn(fs, 'copyFileSync');
                    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
                        throw makeWindowsError('EBUSY');
                    });

                    let caught;
                    try {
                        tryWriteFileSync(linkPath, 'evil-write', 'utf8');
                    } catch (error) {
                        caught = error;
                    }

                    expect(caught?.code).toBe('EINVAL');
                    expect(copySpy).not.toHaveBeenCalled();
                    expect(fs.readFileSync(targetPath, 'utf8')).toBe('do-not-mutate');
                });
            });
        });

        test('writeAtomicBackupFileSync uses a unique temp filename and refuses hard-linked in-place fallback', () => {
            withPlatform('win32', () => {
                jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
                const backupPath = path.join(directories.backups, 'chat_unique_backup.jsonl');
                const aliasPath = path.join(directories.backups, 'chat_unique_alias.jsonl');
                fs.writeFileSync(backupPath, 'original-backup', 'utf8');
                fs.linkSync(backupPath, aliasPath);

                const writeFileSpy = jest.spyOn(fs, 'writeFileSync');
                const copySpy = jest.spyOn(fs, 'copyFileSync');
                jest.spyOn(fs, 'renameSync').mockImplementation(() => {
                    throw makeWindowsError('EBUSY');
                });

                let caught;
                try {
                    writeAtomicBackupFileSync(backupPath, 'new-backup');
                } catch (error) {
                    caught = error;
                }

                expect(caught?.code).toBe('EMLINK');
                expect(copySpy).not.toHaveBeenCalled();
                const tempWritePaths = writeFileSpy.mock.calls.map(call => String(call[0]));
                expect(tempWritePaths).toHaveLength(1);
                expect(tempWritePaths[0]).not.toBe(`${backupPath}.tmp`);
                expect(tempWritePaths[0]).toMatch(new RegExp(`\\.${process.pid}\\.[0-9a-f]{16}\\.tmp$`));
                expect(fs.readFileSync(aliasPath, 'utf8')).toBe('original-backup');
            });
        });
    });

    describe('Async delete locks and locked slow-path recovery', () => {
        test('POST /api/chats/delete waits for an active chat lock, releases before responding, and never recreates missing dirs', async () => {
            const owner = 'LockDeleteCard';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, 'locked.jsonl');
            fs.writeFileSync(chatFile, makeChatJsonl('delete me'), 'utf8');

            let releaseHolder;
            let holderEntered;
            const holderReady = new Promise((resolve) => {
                holderEntered = resolve;
            });
            const holderDone = withChatFileLockAsync(chatFile, async () => {
                holderEntered();
                await new Promise((resolve) => {
                    releaseHolder = resolve;
                });
            });
            await holderReady;

            let deleteSettled = false;
            const deletePromise = postJson('/api/chats/delete', {
                avatar_url: `${owner}.png`,
                chatfile: 'locked.jsonl',
            }).then((res) => {
                deleteSettled = true;
                return res;
            });

            await new Promise(resolve => setTimeout(resolve, 60));
            expect(deleteSettled).toBe(false);
            expect(fs.existsSync(chatFile)).toBe(true);

            releaseHolder();
            await holderDone;
            const deleteResponse = await deletePromise;

            expect(deleteResponse.status).toBe(200);
            await expect(deleteResponse.json()).resolves.toEqual({ ok: true });
            expect(fs.existsSync(chatFile)).toBe(false);
            expect(fs.existsSync(getChatFileLockPath(chatFile))).toBe(false);

            const missingDir = path.join(directories.chats, 'NeverCreatedCard');
            const missingResponse = await postJson('/api/chats/delete', {
                avatar_url: 'NeverCreatedCard.png',
                chatfile: 'missing.jsonl',
            });
            expect(missingResponse.status).toBe(400);
            expect(fs.existsSync(missingDir)).toBe(false);
        });

        test('POST /api/chats/group/delete waits for an active chat lock and releases before responding', async () => {
            const chatId = 'locked-group-chat';
            const chatFile = path.join(directories.groupChats, `${chatId}.jsonl`);
            fs.writeFileSync(chatFile, makeChatJsonl('group delete me'), 'utf8');

            let releaseHolder;
            let holderEntered;
            const holderReady = new Promise((resolve) => {
                holderEntered = resolve;
            });
            const holderDone = withChatFileLockAsync(chatFile, async () => {
                holderEntered();
                await new Promise((resolve) => {
                    releaseHolder = resolve;
                });
            });
            await holderReady;

            let deleteSettled = false;
            const deletePromise = postJson('/api/chats/group/delete', { id: chatId }).then((res) => {
                deleteSettled = true;
                return res;
            });

            await new Promise(resolve => setTimeout(resolve, 60));
            expect(deleteSettled).toBe(false);
            expect(fs.existsSync(chatFile)).toBe(true);

            releaseHolder();
            await holderDone;
            const deleteResponse = await deletePromise;

            expect(deleteResponse.status).toBe(200);
            await expect(deleteResponse.json()).resolves.toEqual({ ok: true });
            expect(fs.existsSync(chatFile)).toBe(false);
            expect(fs.existsSync(getChatFileLockPath(chatFile))).toBe(false);
        });

        test('loadActiveChatWithRecoveryAsync waits for an in-flight writer poisoning byte 0 without quarantining or overwriting', async () => {
            const owner = 'MidWriteReadCard';
            const fileName = 'midwrite.jsonl';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, fileName);
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner,
                filename: fileName,
            });
            const oldBytes = Buffer.from(makeChatJsonl('old snapshot message', 'old-slug'), 'utf8');
            const freshBytes = Buffer.from(makeChatJsonl('fresh writer message', 'fresh-slug'), 'utf8');
            fs.writeFileSync(chatFile, oldBytes);
            writeLatestChatSnapshot(recoveryTarget, oldBytes);

            let releaseWriter;
            let writerPoisoned;
            const poisonedReady = new Promise((resolve) => {
                writerPoisoned = resolve;
            });
            const writerPromise = withChatFileLockAsync(chatFile, async () => {
                const poisoned = Buffer.from(freshBytes);
                poisoned[0] ^= 0xFF;
                fs.writeFileSync(chatFile, poisoned);
                writerPoisoned();
                await new Promise((resolve) => {
                    releaseWriter = resolve;
                });
                fs.writeFileSync(chatFile, freshBytes);
            });
            await poisonedReady;

            const syncResult = loadActiveChatWithRecovery(recoveryTarget);
            expect(syncResult).toMatchObject({
                status: 'corrupt',
                recovered: false,
                recoveryReason: 'locked',
            });

            const getPromise = postJson('/api/chats/get', {
                avatar_url: `${owner}.png`,
                file_name: 'midwrite',
            });
            await new Promise(resolve => setTimeout(resolve, 60));

            releaseWriter();
            await writerPromise;

            const response = await getPromise;
            expect(response.status).toBe(200);
            const records = await response.json();
            expect(records[1].mes).toBe('fresh writer message');
            expect(fs.readFileSync(chatFile)).toEqual(freshBytes);

            const { quarantinePaths } = getChatRecoveryPaths(recoveryTarget);
            expect(quarantinePaths.every(p => !fs.existsSync(p))).toBe(true);
        });

        test('loadActiveChatWithRecovery recovers immediately when an orphaned lock belongs to a dead PID', () => {
            const owner = 'DeadOwnerCard';
            const fileName = 'orphaned.jsonl';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, fileName);
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner,
                filename: fileName,
            });
            const snapshotBytes = Buffer.from(makeChatJsonl('recovered after dead pid'), 'utf8');
            writeLatestChatSnapshot(recoveryTarget, snapshotBytes);
            const poisoned = Buffer.from(snapshotBytes);
            poisoned[0] ^= 0xFF;
            fs.writeFileSync(chatFile, poisoned);

            // An exited child provides a guaranteed-dead PID without relying on a hardcoded number.
            const exitedChild = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
            const lockPath = getChatFileLockPath(chatFile);
            fs.mkdirSync(lockPath);
            const lockStats = fs.lstatSync(lockPath, { bigint: true });
            fs.writeFileSync(`${lockPath}.owner.json`, JSON.stringify({
                pid: exitedChild.pid,
                lockIno: String(lockStats.ino),
                lockBirthtimeNs: String(lockStats.birthtimeNs),
                lockMtimeNs: String(lockStats.mtimeNs),
            }), 'utf8');

            const recovered = loadActiveChatWithRecovery(recoveryTarget);
            expect(recovered.status).toBe('ok');
            expect(recovered.recovered).toBe(true);
            expect(recovered.records[1].mes).toBe('recovered after dead pid');
            expect(fs.existsSync(lockPath)).toBe(false);
            expect(fs.existsSync(`${lockPath}.owner.json`)).toBe(false);
        });

        test('dead-owner cleanup does not match birthtimeNs === 0n when mtimeNs changed and registerChatLockOwner omits zero birthtime', () => {
            jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
            const owner = 'ZeroBirthtimeCard';
            const fileName = 'zero-birthtime.jsonl';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, fileName);
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner,
                filename: fileName,
            });
            const snapshotBytes = Buffer.from(makeChatJsonl('snapshot on overlayfs'), 'utf8');
            writeLatestChatSnapshot(recoveryTarget, snapshotBytes);
            const poisoned = Buffer.from(snapshotBytes);
            poisoned[0] ^= 0xFF;
            fs.writeFileSync(chatFile, poisoned);

            const lockPath = getChatFileLockPath(chatFile);
            const ownerPath = `${lockPath}.owner.json`;
            fs.mkdirSync(lockPath);
            const realLockStats = fs.lstatSync(lockPath, { bigint: true });
            const zeroBirthStats = Object.assign(Object.create(Object.getPrototypeOf(realLockStats)), realLockStats, {
                birthtimeNs: 0n,
            });
            const realLstatSync = fs.lstatSync.bind(fs);
            jest.spyOn(fs, 'lstatSync').mockImplementation((target, options) => {
                if (target === lockPath && options?.bigint) {
                    return zeroBirthStats;
                }
                return realLstatSync(target, options);
            });

            const cleanup = registerChatLockOwner(chatFile);
            const registeredRecord = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
            expect(registeredRecord).not.toHaveProperty('lockBirthtimeNs');
            expect(registeredRecord.lockIno).toBe(String(realLockStats.ino));
            expect(registeredRecord.lockMtimeNs).toBe(String(realLockStats.mtimeNs));
            cleanup();
            expect(fs.existsSync(ownerPath)).toBe(false);

            const exitedChild = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
            for (const candidateRecord of [
                {
                    pid: exitedChild.pid,
                    lockIno: String(realLockStats.ino),
                    lockBirthtimeNs: '0',
                    lockMtimeNs: String(realLockStats.mtimeNs - 5_000_000_000n),
                },
                {
                    pid: exitedChild.pid,
                    lockIno: String(realLockStats.ino),
                    lockMtimeNs: String(realLockStats.mtimeNs - 5_000_000_000n),
                },
            ]) {
                fs.writeFileSync(ownerPath, JSON.stringify(candidateRecord), 'utf8');
                const result = loadActiveChatWithRecovery(recoveryTarget);
                expect(result).toMatchObject({
                    status: 'corrupt',
                    recovered: false,
                    recoveryReason: 'locked',
                });
                expect(fs.existsSync(lockPath)).toBe(true);
                expect(fs.existsSync(ownerPath)).toBe(true);
            }
        });

        test('dead-owner cleanup leaves near-stale and future-skewed locks untouched for proper-lockfile', () => {
            jest.spyOn(globalThis.Atomics, 'wait').mockImplementation(() => 'timed-out');
            const owner = 'NearStaleLockCard';
            const fileName = 'near-stale.jsonl';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, fileName);
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner,
                filename: fileName,
            });
            const snapshotBytes = Buffer.from(makeChatJsonl('snapshot near stale'), 'utf8');
            writeLatestChatSnapshot(recoveryTarget, snapshotBytes);
            const poisoned = Buffer.from(snapshotBytes);
            poisoned[0] ^= 0xFF;
            fs.writeFileSync(chatFile, poisoned);

            const exitedChild = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
            const lockPath = getChatFileLockPath(chatFile);
            const ownerPath = `${lockPath}.owner.json`;
            fs.mkdirSync(lockPath);

            const rmdirSpy = jest.spyOn(fs, 'rmdirSync');
            // Use -291.5s so lockAgeMs stays past the 290s cutoff while remaining below 300s across lockFileSync's 5s retry budget.
            for (const offsetMs of [-291_500, 120_000]) {
                const timestamp = new Date(Date.now() + offsetMs);
                fs.utimesSync(lockPath, timestamp, timestamp);
                const lockStats = fs.lstatSync(lockPath, { bigint: true });
                fs.writeFileSync(ownerPath, JSON.stringify({
                    pid: exitedChild.pid,
                    lockIno: String(lockStats.ino),
                    ...(lockStats.birthtimeNs > 0n ? { lockBirthtimeNs: String(lockStats.birthtimeNs) } : {}),
                    lockMtimeNs: String(lockStats.mtimeNs),
                }), 'utf8');

                const result = loadActiveChatWithRecovery(recoveryTarget);
                expect(result).toMatchObject({
                    status: 'corrupt',
                    recovered: false,
                    recoveryReason: 'locked',
                });
                expect(rmdirSpy).not.toHaveBeenCalled();
                expect(fs.existsSync(lockPath)).toBe(true);
                expect(fs.existsSync(ownerPath)).toBe(true);
            }
        });

        test('registerChatLockOwner refuses symlink or directory owner paths and opens with O_NOFOLLOW', () => {
            const owner = 'OwnerPathGuardCard';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            const chatFile = path.join(chatDir, 'guard.jsonl');
            fs.writeFileSync(chatFile, makeChatJsonl('guard'), 'utf8');

            const lockPath = getChatFileLockPath(chatFile);
            const ownerPath = `${lockPath}.owner.json`;
            fs.mkdirSync(lockPath);

            fs.mkdirSync(ownerPath);
            const openSpy = jest.spyOn(fs, 'openSync');
            const dirCleanup = registerChatLockOwner(chatFile);
            expect(openSpy).not.toHaveBeenCalled();
            dirCleanup();
            expect(fs.lstatSync(ownerPath).isDirectory()).toBe(true);
            fs.rmdirSync(ownerPath);

            // Simulate a symlink via lstatSync so the guard runs even when OS privileges prevent creating real symlinks.
            const realLstatSync = fs.lstatSync.bind(fs);
            const lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((target, options) => {
                if (target === ownerPath) {
                    return /** @type {any} */ ({ isSymbolicLink: () => true, isFile: () => false });
                }
                return realLstatSync(target, options);
            });
            const mockSymlinkCleanup = registerChatLockOwner(chatFile);
            expect(openSpy).not.toHaveBeenCalled();
            mockSymlinkCleanup();
            lstatSpy.mockRestore();

            const normalCleanup = registerChatLockOwner(chatFile);
            const expectedFlags = fs.constants.O_WRONLY
                | fs.constants.O_CREAT
                | fs.constants.O_TRUNC
                | (fs.constants.O_NOFOLLOW ?? 0);
            expect(openSpy).toHaveBeenCalledWith(ownerPath, expectedFlags, 0o600);
            expect(fs.existsSync(ownerPath)).toBe(true);
            normalCleanup();
            expect(fs.existsSync(ownerPath)).toBe(false);
        });

        describeWithFileSymlinks('when file symbolic links can be created', () => {
            test('registerChatLockOwner refuses to follow a symlink at ownerPath', () => {
                const owner = 'OwnerSymlinkCard';
                const chatDir = path.join(directories.chats, owner);
                fs.mkdirSync(chatDir, { recursive: true });
                const chatFile = path.join(chatDir, 'symlink.jsonl');
                fs.writeFileSync(chatFile, makeChatJsonl('symlink'), 'utf8');

                const lockPath = getChatFileLockPath(chatFile);
                const ownerPath = `${lockPath}.owner.json`;
                const victimPath = path.join(tempRoot, 'owner-victim.txt');
                fs.mkdirSync(lockPath);
                fs.writeFileSync(victimPath, 'untouched-victim', 'utf8');
                fs.symlinkSync(victimPath, ownerPath);

                const cleanup = registerChatLockOwner(chatFile);
                expect(fs.readFileSync(victimPath, 'utf8')).toBe('untouched-victim');
                expect(fs.lstatSync(ownerPath).isSymbolicLink()).toBe(true);

                cleanup();
                expect(fs.lstatSync(ownerPath).isSymbolicLink()).toBe(true);
                expect(fs.readFileSync(victimPath, 'utf8')).toBe('untouched-victim');
            });
        });
    });

    describe('Chat import formats, group ID validation, bounded backupFunctions, and Windows case normalization', () => {
        test('POST /api/chats/import supports CAI Tools and Kobold Lite formats, creates missing character dirs, and cleans temp uploads', async () => {
            const caiPayload = {
                histories: {
                    histories: [
                        {
                            msgs: [
                                { src: { is_human: true }, text: 'Hello CAI' },
                                { src: { is_human: false }, text: 'Hi from CAI' },
                            ],
                        },
                    ],
                },
            };
            const caiResponse = await postImportMultipart(
                {
                    file_type: 'json',
                    avatar_url: 'BrandNewCaiCard.png',
                    character_name: 'BrandNewCaiCard',
                    user_name: 'Tester',
                },
                { name: 'cai.json', content: JSON.stringify(caiPayload), type: 'application/json' },
            );

            expect(caiResponse.status).toBe(200);
            const caiBody = await caiResponse.json();
            expect(caiBody.res).toBe(true);
            expect(caiBody.fileNames).toHaveLength(1);
            const caiSaved = fs.readFileSync(path.join(directories.chats, 'BrandNewCaiCard', caiBody.fileNames[0]), 'utf8');
            expect(caiSaved).toContain('"mes":"Hello CAI"');
            expect(caiSaved).toContain('"mes":"Hi from CAI"');
            expect(fs.readdirSync(uploadsDir)).toEqual([]);

            const koboldPayload = {
                savedsettings: { chatname: 'Hero', chatopponent: 'Dragon||$||extra' },
                actions: ['{{[INPUT]}} Charge!', '{{[OUTPUT]}} Roar!'],
            };
            const koboldResponse = await postImportMultipart(
                {
                    file_type: 'json',
                    avatar_url: 'BrandNewKoboldCard.png',
                    character_name: 'FallbackChar',
                    user_name: 'FallbackUser',
                },
                { name: 'kobold.json', content: JSON.stringify(koboldPayload), type: 'application/json' },
            );

            expect(koboldResponse.status).toBe(200);
            const koboldBody = await koboldResponse.json();
            expect(koboldBody.res).toBe(true);
            const koboldSaved = fs.readFileSync(path.join(directories.chats, 'BrandNewKoboldCard', koboldBody.fileNames[0]), 'utf8');
            expect(koboldSaved).toContain('"name":"Hero"');
            expect(koboldSaved).toContain('"name":"Dragon"');
            expect(fs.readdirSync(uploadsDir)).toEqual([]);

            const koboldFallbackPayload = {
                savedsettings: {},
                actions: ['{{[INPUT]}} Hi', '{{[OUTPUT]}} Hello'],
            };
            const koboldFallbackResponse = await postImportMultipart(
                {
                    file_type: 'json',
                    avatar_url: 'KoboldFallbackCard.png',
                    character_name: 'FallbackChar',
                    user_name: 'FallbackUser',
                },
                { name: 'kobold-fallback.json', content: JSON.stringify(koboldFallbackPayload), type: 'application/json' },
            );
            expect(koboldFallbackResponse.status).toBe(200);
            const koboldFallbackBody = await koboldFallbackResponse.json();
            const koboldFallbackSaved = fs.readFileSync(path.join(directories.chats, 'KoboldFallbackCard', koboldFallbackBody.fileNames[0]), 'utf8');
            expect(koboldFallbackSaved).toContain('"name":"FallbackUser"');
            expect(koboldFallbackSaved).toContain('"name":"FallbackChar"');
            expect(fs.readdirSync(uploadsDir)).toEqual([]);
        });

        test('POST /api/chats/import rejects unknown file_type and non-string form fields with 400 and cleans up temp uploads', async () => {
            const badFormatRes = await postImportMultipart(
                {
                    file_type: 'xml',
                    avatar_url: 'SomeCard.png',
                    character_name: 'SomeCard',
                    user_name: 'User',
                },
                { name: 'bad.xml', content: '<chat/>' },
            );
            expect(badFormatRes.status).toBe(400);
            expect(fs.readdirSync(uploadsDir)).toEqual([]);

            const badFieldTypeRes = await postImportMultipart(
                {
                    file_type: 'jsonl',
                    avatar_url: 'SomeCard.png',
                    character_name: ['dup1', 'dup2'],
                    user_name: 'User',
                },
                { name: 'chat.jsonl', content: makeChatJsonl('hello') },
            );
            expect(badFieldTypeRes.status).toBe(400);
            expect(fs.readdirSync(uploadsDir)).toEqual([]);

            const badJsonRes = await postImportMultipart(
                {
                    file_type: 'json',
                    avatar_url: 'SomeCard.png',
                    character_name: 'SomeCard',
                    user_name: 'User',
                },
                { name: 'broken.json', content: '{not-valid-json' },
            );
            expect(badJsonRes.status).toBe(200);
            await expect(badJsonRes.json()).resolves.toEqual({ error: true });
            expect(fs.readdirSync(uploadsDir)).toEqual([]);
        });

        test('group chat routes return 400 instead of 500 for Windows reserved names, dot segments, and non-string IDs', async () => {
            const invalidIds = ['CON', 'NUL', 'PRN', 'AUX', 'COM1', 'aux.txt', '.', '..', '', 123, ['arr'], { nested: true }];
            const routes = [
                { path: '/api/chats/group/get', extra: {} },
                { path: '/api/chats/group/info', extra: {} },
                { path: '/api/chats/group/delete', extra: {} },
                { path: '/api/chats/group/save', extra: { chat: makeChatPayload('hello') } },
            ];

            for (const route of routes) {
                for (const id of invalidIds) {
                    const res = await postJson(route.path, { id, ...route.extra });
                    expect(res.status).toBe(400);
                }
            }
        });

        test('POST /api/chats/get rejects dot segments and Windows reserved names before appending .jsonl', async () => {
            const owner = 'GetGuardCard';
            const chatDir = path.join(directories.chats, owner);
            fs.mkdirSync(chatDir, { recursive: true });
            fs.writeFileSync(path.join(chatDir, 'valid.jsonl'), makeChatJsonl('hello get'), 'utf8');

            for (const badName of ['.', '..', '...', '.jsonl', '..jsonl', 'CON', 'NUL', 'PRN', 'AUX', 'COM1', 'CON.jsonl']) {
                const res = await postJson('/api/chats/get', {
                    avatar_url: `${owner}.png`,
                    file_name: badName,
                });
                expect(res.status).toBe(400);
            }

            const emptyRes = await postJson('/api/chats/get', {
                avatar_url: `${owner}.png`,
                file_name: '',
            });
            expect(emptyRes.status).toBe(200);
            await expect(emptyRes.json()).resolves.toEqual([]);

            const validRes = await postJson('/api/chats/get', {
                avatar_url: `${owner}.png`,
                file_name: 'valid',
            });
            expect(validRes.status).toBe(200);
            const records = await validRes.json();
            expect(records[1].mes).toBe('hello get');
        });

        test('backupFunctions LRU eviction flushes the oldest pending trailing backup once more than 512 distinct chats save', async () => {
            const realSetTimeout = globalThis.setTimeout.bind(globalThis);
            const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
            const trackedTimers = new Set();
            const idleEvictionCallbacks = new Map();
            const evictionIdleTimers = new Set();
            let watchEvictionIdleTimers = false;
            // Idle eviction timers use BACKUP_THROTTLE_INTERVAL_MS + 50 ms, so watching that delay catches any timer re-armed by the evicted flush.
            const idleEvictionDelayMs = BACKUP_THROTTLE_INTERVAL_MS + 50;
            const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn, delay, ...args) => {
                const handle = realSetTimeout(fn, delay, ...args);
                if (delay === BACKUP_THROTTLE_INTERVAL_MS || delay === idleEvictionDelayMs || fn?.name === 'timerExpired') {
                    trackedTimers.add(handle);
                }
                if (delay === idleEvictionDelayMs) {
                    idleEvictionCallbacks.set(handle, () => fn(...args));
                    if (watchEvictionIdleTimers) {
                        evictionIdleTimers.add(handle);
                    }
                }
                return handle;
            });
            const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout').mockImplementation((handle) => {
                trackedTimers.delete(handle);
                idleEvictionCallbacks.delete(handle);
                evictionIdleTimers.delete(handle);
                return realClearTimeout(handle);
            });

            try {
                const firstDir = path.join(directories.chats, 'LruCard0');
                fs.mkdirSync(firstDir, { recursive: true });
                const firstFile = path.join(firstDir, 'chat0.jsonl');

                const firstSave = await trySaveChat(makeChatPayload('v1'), firstFile, false, 'lru-user', 'LruCard0', directories.backups, {
                    deferBackup: false,
                });
                await trySaveChat(makeChatPayload('v2-pending-trailing', firstSave.integrity), firstFile, false, 'lru-user', 'LruCard0', directories.backups, {
                    deferBackup: false,
                });

                const readCard0Backups = () => fs.readdirSync(directories.backups)
                    .filter(name => name.startsWith('chat_lrucard0_'))
                    .map(name => fs.readFileSync(path.join(directories.backups, name), 'utf8'));

                expect(readCard0Backups().some(body => body.includes('v2-pending-trailing'))).toBe(false);

                // An unchanged file and missing backup folder skip disk I/O so all 512 fills finish inside the throttle window.
                const fillerDir = path.join(directories.chats, 'Filler');
                fs.mkdirSync(fillerDir, { recursive: true });
                const fillerFile = path.join(fillerDir, 'shared.jsonl');
                const fillerSeed = await trySaveChat(makeChatPayload('filler-static'), fillerFile, false, 'lru-user', 'FillerSeed', directories.backups, {
                    deferBackup: true,
                });
                const missingBackupDir = path.join(tempRoot, 'missing-filler-backups');
                const fillerPayload = makeChatPayload('filler-static', fillerSeed.integrity);
                jest.spyOn(console, 'error').mockImplementation(() => {});

                for (let index = 1; index <= 511; index++) {
                    await trySaveChat(fillerPayload, fillerFile, false, 'lru-user', `LruFiller${index}`, missingBackupDir, {
                        deferBackup: false,
                    });
                }

                expect(readCard0Backups().some(body => body.includes('v2-pending-trailing'))).toBe(false);

                watchEvictionIdleTimers = true;
                await trySaveChat(fillerPayload, fillerFile, false, 'lru-user', 'LruFiller512', missingBackupDir, {
                    deferBackup: false,
                });
                watchEvictionIdleTimers = false;

                expect(readCard0Backups().some(body => body.includes('v2-pending-trailing'))).toBe(true);
                expect(evictionIdleTimers.size).toBe(1);
            } finally {
                setTimeoutSpy.mockRestore();
                clearTimeoutSpy.mockRestore();
                for (const handle of trackedTimers) {
                    realClearTimeout(handle);
                }
                trackedTimers.clear();
                for (const evict of [...idleEvictionCallbacks.values()]) {
                    evict();
                }
                idleEvictionCallbacks.clear();
            }
        });

        test('deferred backup path tracking and backup prefix matching normalize case on win32', () => {
            withPlatform('win32', () => {
                const upperPath = path.join(tempRoot, 'Chats', 'Alice', 'Chat.jsonl');
                const lowerPath = path.join(tempRoot, 'chats', 'alice', 'chat.jsonl');

                const openDecision = getDeferredPreWriteBackupDecision({
                    filePath: upperPath,
                    deferBackup: true,
                    deferSequenceId: 'seq-win-case',
                });
                expect(openDecision.shouldCreateBackup).toBe(true);
                openDecision.commit({ wroteChanges: true });

                const midDecision = getDeferredPreWriteBackupDecision({
                    filePath: lowerPath,
                    deferBackup: true,
                    deferSequenceId: 'seq-win-case',
                });
                expect(midDecision.shouldCreateBackup).toBe(false);

                clearDeferredPreWriteBackupSequence(lowerPath);
                const afterClear = getDeferredPreWriteBackupDecision({
                    filePath: upperPath,
                    deferBackup: true,
                    deferSequenceId: 'seq-win-case',
                });
                expect(afterClear.shouldCreateBackup).toBe(true);

                const t1 = new Date(Date.now() - 10_000);
                const t2 = new Date(Date.now() - 5_000);
                const mixedOlder = path.join(directories.backups, 'Chat_Alice_20260101-000001.jsonl');
                const mixedNewer = path.join(directories.backups, 'CHAT_ALICE_20260101-000002.jsonl');
                const mixedExcluded = path.join(directories.backups, 'Chat_Pre_Write_Alice_20260101-000003.jsonl');
                for (const [p, t] of [[mixedOlder, t1], [mixedNewer, t2], [mixedExcluded, t1]]) {
                    fs.writeFileSync(p, path.basename(p), 'utf8');
                    fs.utimesSync(p, t, t);
                }

                expect(getLatestBackupFileInfo(directories.backups, 'chat_alice_')?.fileName).toBe(path.basename(mixedNewer));
                pruneBackupsByPrefix(directories.backups, 'chat_', 1, ['chat_pre_write_']);
                const remaining = fs.readdirSync(directories.backups).sort();
                expect(remaining).toContain(path.basename(mixedNewer));
                expect(remaining).toContain(path.basename(mixedExcluded));
                expect(remaining).not.toContain(path.basename(mixedOlder));
            });
        });

        test('POST /api/chats/group/info waits for an in-flight writer instead of returning corrupt or quarantining', async () => {
            const chatId = 'info-midwrite';
            const chatFile = path.join(directories.groupChats, `${chatId}.jsonl`);
            const recoveryTarget = createGroupChatTarget({
                groupChatsDirectory: directories.groupChats,
                backupDirectory: directories.backups,
                filename: `${chatId}.jsonl`,
            });
            const oldBytes = Buffer.from(makeChatJsonl('old group msg', 'g1'), 'utf8');
            const newBytes = Buffer.from(makeChatJsonl('new group msg', 'g2'), 'utf8');
            fs.writeFileSync(chatFile, oldBytes);
            writeLatestChatSnapshot(recoveryTarget, oldBytes);

            let releaseWriter;
            let poisonedReadyResolve;
            const poisonedReady = new Promise((resolve) => {
                poisonedReadyResolve = resolve;
            });
            const writer = withChatFileLockAsync(chatFile, async () => {
                const poisoned = Buffer.from(newBytes);
                poisoned[0] ^= 0xFF;
                fs.writeFileSync(chatFile, poisoned);
                poisonedReadyResolve();
                await new Promise((resolve) => {
                    releaseWriter = resolve;
                });
                fs.writeFileSync(chatFile, newBytes);
            });
            await poisonedReady;

            const infoPromise = postJson('/api/chats/group/info', { id: chatId });
            await new Promise(resolve => setTimeout(resolve, 60));
            releaseWriter();
            await writer;

            const infoRes = await infoPromise;
            expect(infoRes.status).toBe(200);
            const infoBody = await infoRes.json();
            expect(infoBody.mes).toBe('new group msg');
            const { quarantinePaths } = getChatRecoveryPaths(recoveryTarget);
            expect(quarantinePaths.every(p => !fs.existsSync(p))).toBe(true);
        });

        test('POST /api/chats/get, /delete, and /group/delete handle POSIX ENAMETOOLONG lock errors without returning 500', async () => {
            const longAvatar = 'a'.repeat(300);
            const longAvatarPng = `${longAvatar}.png`;
            const longChatDir = path.resolve(directories.chats, longAvatar);
            const groupLockPath = getChatFileLockPath(path.join(directories.groupChats, 'long-group.jsonl'));
            const makeNameTooLong = () => Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' });

            const realLstatSync = fs.lstatSync.bind(fs);
            jest.spyOn(fs, 'lstatSync').mockImplementation((target, ...rest) => {
                if (typeof target === 'string' && path.resolve(target).startsWith(longChatDir)) {
                    throw makeNameTooLong();
                }
                return realLstatSync(target, ...rest);
            });

            const realMkdir = gracefulFs.mkdir.bind(gracefulFs);
            let injectedAsyncErrors = 0;
            jest.spyOn(gracefulFs, 'mkdir').mockImplementation((target, ...args) => {
                const callback = args[args.length - 1];
                if (typeof target === 'string' && (path.resolve(target).startsWith(longChatDir) || path.resolve(target) === path.resolve(groupLockPath))) {
                    injectedAsyncErrors++;
                    callback(makeNameTooLong());
                    return;
                }
                return realMkdir(target, ...args);
            });

            const realMkdirSync = gracefulFs.mkdirSync.bind(gracefulFs);
            let injectedSyncErrors = 0;
            jest.spyOn(gracefulFs, 'mkdirSync').mockImplementation((target, ...args) => {
                if (typeof target === 'string' && path.resolve(target).startsWith(longChatDir)) {
                    injectedSyncErrors++;
                    throw makeNameTooLong();
                }
                return realMkdirSync(target, ...args);
            });

            jest.spyOn(console, 'error').mockImplementation(() => {});

            const getRes = await postJson('/api/chats/get', { avatar_url: longAvatar, file_name: 'seed' });
            expect(getRes.status).toBe(422);
            expect(await getRes.json()).toEqual({ error: 'corrupt' });

            const getPngRes = await postJson('/api/chats/get', { avatar_url: longAvatarPng, file_name: 'seed' });
            expect(getPngRes.status).toBe(422);
            expect(await getPngRes.json()).toEqual({ error: 'corrupt' });

            const syncTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner: longAvatar,
                filename: 'seed.jsonl',
            });
            const syncResult = loadActiveChatWithRecovery(syncTarget);
            expect(syncResult).toMatchObject({
                status: 'corrupt',
                reason: 'read-error',
                errorCode: 'ENAMETOOLONG',
                recovered: false,
                recoveryReason: 'no-snapshot',
            });

            const deleteRes = await postJson('/api/chats/delete', { avatar_url: longAvatar, chatfile: 'seed.jsonl' });
            expect(deleteRes.status).toBe(400);
            await deleteRes.text();

            const groupDeleteRes = await postJson('/api/chats/group/delete', { id: 'long-group' });
            expect(groupDeleteRes.status).toBe(400);
            await groupDeleteRes.text();

            expect(injectedAsyncErrors).toBe(4);
            expect(injectedSyncErrors).toBe(1);
        });

        test('loadActiveChatWithRecovery sync and async rethrow ENAMETOOLONG without recreating directories when a snapshot is recoverable', async () => {
            const recoveryTarget = createCharacterChatTarget({
                chatsDirectory: directories.chats,
                backupDirectory: directories.backups,
                owner: 'PathMaxCard',
                filename: 'chat.jsonl',
            });
            writeLatestChatSnapshot(recoveryTarget, Buffer.from(makeChatJsonl('recoverable line', 'pm1'), 'utf8'));

            const targetLockPath = path.resolve(getChatFileLockPath(recoveryTarget.activePath));
            const makeNameTooLong = () => Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' });

            const realMkdir = gracefulFs.mkdir.bind(gracefulFs);
            jest.spyOn(gracefulFs, 'mkdir').mockImplementation((target, ...args) => {
                const callback = args[args.length - 1];
                if (typeof target === 'string' && path.resolve(target) === targetLockPath) {
                    callback(makeNameTooLong());
                    return;
                }
                return realMkdir(target, ...args);
            });

            const realMkdirSync = gracefulFs.mkdirSync.bind(gracefulFs);
            jest.spyOn(gracefulFs, 'mkdirSync').mockImplementation((target, ...args) => {
                if (typeof target === 'string' && path.resolve(target) === targetLockPath) {
                    throw makeNameTooLong();
                }
                return realMkdirSync(target, ...args);
            });

            const fsMkdirSyncSpy = jest.spyOn(fs, 'mkdirSync');

            expect(() => loadActiveChatWithRecovery(recoveryTarget)).toThrow(/ENAMETOOLONG/);
            await expect(loadActiveChatWithRecoveryAsync(recoveryTarget)).rejects.toThrow(/ENAMETOOLONG/);
            expect(fsMkdirSyncSpy).not.toHaveBeenCalledWith(recoveryTarget.activeDirectory, { recursive: true });
            expect(fs.existsSync(recoveryTarget.activeDirectory)).toBe(false);
        });
    });
});
