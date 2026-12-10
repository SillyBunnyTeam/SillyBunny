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

function toCanonicalLockKey(lockPath) {
    const resolved = path.resolve(lockPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Acquires a chat file lock asynchronously using an in-process FIFO mutex queue
 * and non-blocking cross-process retry backoff (never calling Atomics.wait).
 * @param {string} filePath Target chat file path
 * @param {object} [options] Optional retry/staleness settings
 * @param {number} [options.staleMs] Stale lock age threshold in ms
 * @param {number} [options.retryLimit] Max cross-process ELOCKED retries
 * @param {number} [options.retryDelayMs] Delay between retries in ms
 * @param {boolean} [options.createDirectory=true] Create parent directory before locking
 * @returns {Promise<() => Promise<void>>} Async release callback
 */
export async function acquireChatFileLockAsync(filePath, {
    staleMs = LOCK_STALE_MS,
    retryLimit,
    retryDelayMs,
    createDirectory = true,
} = {}) {
    const lockPath = getChatFileLockPath(filePath);
    return lockFileAsync({
        filePath,
        lockPath,
        directory: path.dirname(filePath),
        createDirectory,
        queueKey: toCanonicalLockKey(lockPath),
        stale: staleMs,
        update: Math.max(1000, Math.floor(staleMs / 3)),
        retryLimit,
        retryDelayMs,
    });
}

/**
 * Runs an async callback under the non-blocking chat file lock.
 * @template T
 * @param {string} filePath Target chat file path
 * @param {() => Promise<T> | T} callback Work to run while locked
 * @param {object} [options] Optional retry, staleness, and directory creation settings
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

/**
 * Acquires multiple chat file locks asynchronously in canonical sorted order so concurrent
 * multi-file operations (such as renames) cannot deadlock each other.
 * @param {string[]} filePaths Target chat file paths
 * @param {object} [options] Optional retry, staleness, and directory creation settings
 * @returns {Promise<() => Promise<void>>} Async release callback
 */
async function acquireChatFileLocksAsync(filePaths, options = {}) {
    const uniquePaths = [...new Map(filePaths.map(filePath => [toCanonicalLockKey(getChatFileLockPath(filePath)), filePath])).entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([, filePath]) => filePath);
    const releases = [];
    try {
        for (const filePath of uniquePaths) {
            releases.push(await acquireChatFileLockAsync(filePath, options));
        }
    } catch (error) {
        for (const release of releases.reverse()) {
            try {
                await release();
            } catch {
                // Keep rolling back remaining locks so a release error does not leak earlier locks or mask the acquire failure.
            }
        }
        throw error;
    }

    let released = false;
    return async () => {
        if (released) {
            return;
        }
        released = true;
        let firstError;
        for (const release of releases.reverse()) {
            try {
                await release();
            } catch (error) {
                firstError ??= error;
            }
        }
        if (firstError) {
            throw firstError;
        }
    };
}

/**
 * Runs an async callback while holding multiple non-blocking chat file locks in canonical order.
 * @template T
 * @param {string[]} filePaths Target chat file paths
 * @param {() => Promise<T> | T} callback Work to run while locked
 * @param {object} [options] Optional retry, staleness, and directory creation settings
 * @returns {Promise<T>}
 */
export async function withChatFileLocksAsync(filePaths, callback, options = {}) {
    const release = await acquireChatFileLocksAsync(filePaths, options);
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
