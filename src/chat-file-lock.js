import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { isFileLockHeld, lockFileAsync, lockFileSync } from './file-lock.js';

const LOCK_STALE_MS = 300_000;

export function getChatFileLockPath(filePath) {
    const resolvedPath = path.resolve(filePath);
    const lockKey = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
    return path.join(path.dirname(filePath), `.sillybunny-chat-${crypto.createHash('sha256').update(lockKey).digest('hex')}.lock`);
}

/**
 * Acquires a chat file lock asynchronously using an in-process FIFO mutex queue
 * and non-blocking cross-process retry backoff (never calling Atomics.wait).
 * @param {string} filePath Target chat file path
 * @param {object} [options] Optional retry/staleness settings
 * @param {number} [options.staleMs] Stale lock age threshold in ms
 * @param {number} [options.retryLimit] Max cross-process ELOCKED retries
 * @param {number} [options.retryDelayMs] Delay between retries in ms
 * @returns {Promise<() => Promise<void>>} Async release callback
 */
export async function acquireChatFileLockAsync(filePath, {
    staleMs = LOCK_STALE_MS,
    retryLimit,
    retryDelayMs,
} = {}) {
    const lockPath = getChatFileLockPath(filePath);
    return lockFileAsync({
        filePath,
        lockPath,
        directory: path.dirname(filePath),
        queueKey: lockPath,
        stale: staleMs,
        update: Math.max(1000, Math.floor(staleMs / 3)),
        retryLimit,
        retryDelayMs,
    });
}

/**
 * Acquires locks for multiple chat files in deterministic path order asynchronously.
 * @param {string[]} filePaths Target chat file paths
 * @param {object} [options] Optional retry/staleness settings
 * @returns {Promise<() => Promise<void>>} Async release callback
 */
export async function acquireChatFileLocksAsync(filePaths, options = {}) {
    const uniquePaths = [...new Map(filePaths.map(filePath => [getChatFileLockPath(filePath), filePath])).entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, filePath]) => filePath);
    const releases = [];
    try {
        for (const filePath of uniquePaths) {
            releases.push(await acquireChatFileLockAsync(filePath, options));
        }
    } catch (error) {
        for (const release of releases.reverse()) {
            await release();
        }
        throw error;
    }

    return async () => {
        for (const release of releases.reverse()) {
            await release();
        }
    };
}

/**
 * Runs an async callback under the non-blocking chat file lock.
 * @template T
 * @param {string} filePath Target chat file path
 * @param {() => Promise<T> | T} callback Work to run while locked
 * @param {object} [options] Optional retry/staleness settings
 * @returns {Promise<T>}
 */
export async function withChatFileLockAsync(filePath, callback, options = {}) {
    const release = await acquireChatFileLockAsync(filePath, options);
    try {
        return await callback();
    } finally {
        await release();
    }
}

export function acquireChatFileLock(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const lockPath = getChatFileLockPath(filePath);
    if (isFileLockHeld(lockPath)) {
        throw Object.assign(new Error(`Chat file is already locked: ${filePath}`), { code: 'ELOCKED' });
    }

    return lockFileSync({
        filePath,
        lockPath,
        stale: LOCK_STALE_MS,
        update: LOCK_STALE_MS / 3,
    });
}

export function acquireChatFileLocks(filePaths) {
    const uniquePaths = [...new Map(filePaths.map(filePath => [getChatFileLockPath(filePath), filePath])).entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, filePath]) => filePath);
    const releases = [];
    try {
        for (const filePath of uniquePaths) {
            releases.push(acquireChatFileLock(filePath));
        }
    } catch (error) {
        for (const release of releases.reverse()) {
            release();
        }
        throw error;
    }

    return () => {
        for (const release of releases.reverse()) {
            release();
        }
    };
}
