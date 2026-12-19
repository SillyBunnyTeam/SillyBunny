/* eslint-disable playwright/no-standalone-expect */
/* global globalThis, Atomics */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import {
    acquireChatFileLock,
    acquireChatFileLockAsync,
    getChatFileLockPath,
    withChatFileLockAsync,
} from '../../../src/chat-file-lock.js';
import {
    clearEntityDateAddedCache,
    ENTITY_DATE_ADDED_FILE,
    ensureEntityDateAddedAsync,
    reconcileEntityDateAddedAsync,
} from '../../../src/entity-date-added.js';
import {
    clearEntityLastChatCache,
    ENTITY_LAST_CHAT_FILE,
    getEntityLastChat,
    setEntityLastChatAsync,
} from '../../../src/entity-last-chat.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('async lock queues and lock waits across processes', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-platform-'));
    });

    afterEach(() => {
        clearEntityDateAddedCache();
        clearEntityLastChatCache();
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('async lock queues serialize concurrent callers without calling Atomics.wait', async () => {
        const atomicsWaitSpy = jest.spyOn(Atomics, 'wait');
        const chatPath = path.join(tempRoot, 'chats', 'hero', 'chat.jsonl');
        fs.mkdirSync(path.dirname(chatPath), { recursive: true });
        fs.writeFileSync(chatPath, '{"chat_metadata":{}}\n', 'utf8');

        const order = [];
        const first = withChatFileLockAsync(chatPath, async () => {
            order.push('first-enter');
            await new Promise(resolve => setTimeout(resolve, 25));
            order.push('first-exit');
        });
        const second = (async () => {
            const release = await acquireChatFileLockAsync(chatPath);
            try {
                order.push('second-enter');
            } finally {
                await release();
            }
        })();

        await Promise.all([first, second]);
        expect(order).toEqual(['first-enter', 'first-exit', 'second-enter']);

        // Also test async mutex queues on entity-date-added & entity-last-chat.
        const userRoot = path.join(tempRoot, 'user-root');
        fs.mkdirSync(userRoot);
        await Promise.all([
            reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 1000 }], 2000),
            withSidecarLockAsync(ENTITY_DATE_ADDED_FILE, userRoot, async () => {
                await new Promise(resolve => setTimeout(resolve, 10));
            }),
            setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-1'),
            withSidecarLockAsync(ENTITY_LAST_CHAT_FILE, userRoot, async () => {
                await new Promise(resolve => setTimeout(resolve, 10));
            }),
        ]);

        // Warm steady-state reads hit stat-validated caches without acquiring locks or re-reading JSON.
        const readFileSpy = jest.spyOn(fs, 'readFileSync');
        expect((await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 9999 }], 3000)).get('Alice.png')).toBe(1000);
        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 9999, 3000)).toBe(1000);
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('chat-1');
        expect(await setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-1')).toBe('chat-1');
        expect(readFileSpy).not.toHaveBeenCalled();
        expect(atomicsWaitSpy).not.toHaveBeenCalled();
    });

    // A second server on the same data folder can hold a lock for as long as a large save takes. A child
    // process takes the lock and releases it after HELD_LOCK_MS, which is longer than a wait budget of a
    // second or two and well inside the budget of the locks (SYNC_LOCK_MAX_WAIT_MS and the async retry
    // limit). A synchronous caller blocks its own thread, so it cannot signal the child. The child writes
    // a marker file just before it releases, so a caller that got the lock has waited for the release when
    // the marker is there, and one that gave up throws ELOCKED. No wall-clock measurement is needed.
    const HELD_LOCK_MS = 2000;
    async function expectLockWaitsForOtherProcess({ filePath, lockfilePath }, callWhileHeld) {
        const markerPath = `${lockfilePath}.released`;
        const holderScript = `
            const { createRequire } = require('node:module');
            const fs = require('node:fs');
            const lockfile = createRequire(${JSON.stringify(path.join(repoRoot, 'package.json'))})('proper-lockfile');
            const release = lockfile.lockSync(${JSON.stringify(filePath)}, {
                lockfilePath: ${JSON.stringify(lockfilePath)},
                realpath: false,
                stale: 300000,
            });
            process.stdout.write('held\\n');
            setTimeout(() => { fs.writeFileSync(${JSON.stringify(markerPath)}, 'released'); release(); process.exit(0); }, ${HELD_LOCK_MS});
        `;
        const holder = spawn(process.execPath, ['-e', holderScript], { stdio: ['ignore', 'pipe', 'inherit'] });
        const holderExit = new Promise(resolve => holder.once('exit', resolve));

        try {
            await new Promise((resolve, reject) => {
                holder.stdout.once('data', resolve);
                holder.once('error', reject);
                holder.once('exit', () => reject(new Error('The lock holder exited before it held the lock')));
            });

            await callWhileHeld();

            expect(fs.existsSync(markerPath)).toBe(true);
        } finally {
            holder.kill('SIGKILL');
            await holderExit;
        }
    }

    test('the synchronous chat file lock waits for another process that holds the lock for a few seconds', async () => {
        const chatPath = path.join(tempRoot, 'chats', 'held-elsewhere.jsonl');
        fs.mkdirSync(path.dirname(chatPath), { recursive: true });

        await expectLockWaitsForOtherProcess(
            { filePath: chatPath, lockfilePath: getChatFileLockPath(chatPath) },
            () => {
                const release = acquireChatFileLock(chatPath);
                expect(release).toBeInstanceOf(Function);
                release();
            },
        );
    }, 20_000);

    test('the async date-added store lock waits for another process that holds the lock for a few seconds', async () => {
        const userRoot = path.join(tempRoot, 'held-date-added');
        fs.mkdirSync(userRoot, { recursive: true });
        const filePath = path.join(userRoot, ENTITY_DATE_ADDED_FILE);

        await expectLockWaitsForOtherProcess(
            { filePath, lockfilePath: `${filePath}.lock` },
            async () => expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 1000, 2000)).toBe(1000),
        );
        clearEntityDateAddedCache();
    }, 20_000);

    test('the async last-chat store lock waits for another process that holds the lock for a few seconds', async () => {
        const userRoot = path.join(tempRoot, 'held-last-chat');
        fs.mkdirSync(userRoot, { recursive: true });
        const filePath = path.join(userRoot, ENTITY_LAST_CHAT_FILE);

        await expectLockWaitsForOtherProcess(
            { filePath, lockfilePath: `${filePath}.lock` },
            async () => expect(await setEntityLastChatAsync(userRoot, 'Alice.png', 'Chat 1')).toBe('Chat 1'),
        );
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('Chat 1');
        clearEntityLastChatCache();
    }, 20_000);
});
