import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const require = createRequire(import.meta.url);
const lockfile = require('proper-lockfile');

const LOCK_RETRY_DELAY_MS = 25;
const ASYNC_LOCK_RETRY_LIMIT = 200;
// Another process (a second server on the same data folder) can hold a lock for the length of a large save or a slow write, so the synchronous path keeps a multi-second budget.
const SYNC_LOCK_MAX_WAIT_MS = 5000;
// On Windows, a lock directory removed by a releasing holder can stay delete-pending in NTFS for a short window, making proper-lockfile's mkdir, stat, or stale rmdir throw EPERM, EACCES, or EBUSY instead of EEXIST or ENOENT.
const WINDOWS_TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WINDOWS_TRANSIENT_LOCK_SYSCALLS = new Set(['mkdir', 'stat', 'rmdir']);
// Lives with the queue because an entry must go before the queue lets the next caller in; a later delete would remove that caller's entry.
const heldLocks = new Set();
// Tracks in-flight async lock acquire/hold/release scopes so lockFileSync never deadlocks the single JS thread in Atomics.wait against an async holder.
const activeAsyncLockCounts = new Map();
// Tracks queued and active async locks so unlocked cache fast paths do not bypass in-flight async writes.
const pendingAsyncLockCounts = new Map();
const inProcessMutexQueues = new Map();
const syncWaitArray = new Int32Array(new SharedArrayBuffer(4));

function toLockKey(lockPath) {
    const resolved = path.resolve(lockPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function incrementLockCount(counts, lockKey) {
    counts.set(lockKey, (counts.get(lockKey) ?? 0) + 1);
}

function decrementLockCount(counts, lockKey) {
    const remaining = (counts.get(lockKey) ?? 0) - 1;
    if (remaining > 0) {
        counts.set(lockKey, remaining);
    } else {
        counts.delete(lockKey);
    }
}

function isRetryableLockError(error) {
    if (error?.code === 'ELOCKED') {
        return true;
    }
    return process.platform === 'win32'
        && WINDOWS_TRANSIENT_LOCK_CODES.has(error?.code)
        && WINDOWS_TRANSIENT_LOCK_SYSCALLS.has(error?.syscall);
}

function sleepAsync(delayMs) {
    // Keep the retry timer referenced because a process awaiting lockFileAsync exits with unsettled top-level await if it is unrefed.
    return new Promise(resolve => {
        setTimeout(resolve, delayMs);
    });
}

function acquireInProcessMutex(queueKey) {
    const previous = inProcessMutexQueues.get(queueKey) ?? Promise.resolve();
    let releaseCurrent;
    const current = new Promise(resolve => {
        releaseCurrent = resolve;
    });
    const tail = previous.then(() => current, () => current);
    inProcessMutexQueues.set(queueKey, tail);

    return previous.then(() => {
        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            if (inProcessMutexQueues.get(queueKey) === tail) {
                inProcessMutexQueues.delete(queueKey);
            }
            releaseCurrent();
        };
    });
}

/**
 * Tells whether this process holds the lock file, through either function of this module.
 * @param {string} lockPath Lock file path, as passed to the lock function.
 * @returns {boolean}
 */
export function isFileLockHeld(lockPath) {
    return heldLocks.has(toLockKey(lockPath));
}

/**
 * Tells whether an async lock for this path is queued or active in this process.
 * @param {string} lockPath Lock file path, as passed to the lock function.
 * @returns {boolean}
 */
export function hasPendingAsyncLock(lockPath) {
    return pendingAsyncLockCounts.has(toLockKey(lockPath));
}

/**
 * Takes the cross-process lock of a file and blocks the thread while another process holds it,
 * for at most 5 seconds by default. The caller makes the directory of the lock file first.
 * The lock is not reentrant: a second synchronous call from this process waits the full budget and throws ELOCKED,
 * while a synchronous call against an in-process async lock fails fast with ELOCKED.
 * @param {object} options
 * @param {string} options.filePath File to lock. proper-lockfile keys its registry on this path, so every file needs its own.
 * @param {string} options.lockPath Lock file of that file.
 * @param {number} options.stale Age in ms after which another process may take the lock over.
 * @param {number} options.update Interval in ms at which the lock file is touched.
 * @param {number} [options.maxWaitMs] Maximum time in ms to wait on retryable lock errors; defaults to SYNC_LOCK_MAX_WAIT_MS.
 * @returns {() => void} Release callback
 */
export function lockFileSync({ filePath, lockPath, stale, update, maxWaitMs }) {
    if (maxWaitMs !== undefined && (typeof maxWaitMs !== 'number' || !Number.isFinite(maxWaitMs) || maxWaitMs < 0)) {
        throw new RangeError('maxWaitMs must be a non-negative finite number.');
    }
    const waitBudgetMs = maxWaitMs ?? SYNC_LOCK_MAX_WAIT_MS;
    const lockKey = toLockKey(lockPath);
    let release;
    let waitedMs = 0;
    let nextDelayMs = 5;
    for (;;) {
        try {
            release = lockfile.lockSync(filePath, {
                lockfilePath: lockPath,
                realpath: false,
                stale,
                update,
            });
            break;
        } catch (error) {
            if (!isRetryableLockError(error) || activeAsyncLockCounts.has(lockKey) || waitedMs >= waitBudgetMs) {
                throw error;
            }
            const delayMs = Math.min(nextDelayMs, waitBudgetMs - waitedMs);
            Atomics.wait(syncWaitArray, 0, 0, delayMs);
            waitedMs += delayMs;
            nextDelayMs = Math.min(LOCK_RETRY_DELAY_MS, nextDelayMs + 5);
        }
    }

    heldLocks.add(lockKey);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        try {
            release?.();
        } finally {
            heldLocks.delete(lockKey);
        }
    };
}

/**
 * Takes the cross-process lock of a file without blocking the event loop (never calling Atomics.wait).
 * Callers of one queue key get the lock in the order they called, and the call joins the queue before its first await.
 * @param {object} options
 * @param {string} options.filePath File to lock. proper-lockfile keys its registry on this path, so every file needs its own.
 * @param {string} options.lockPath Lock file of that file.
 * @param {string} [options.directory] Directory to make once the call has its place in the queue when `createDirectory` is true. Leave it out for a directory that must exist already, such as the root of a user: a caller that waited in the queue while the user was purged would make the root again, and the lock then fails with ENOENT instead.
 * @param {boolean} [options.createDirectory=true] Create `directory` before locking; pass false when callers must not recreate a deleted parent directory.
 * @param {string} options.queueKey Callers with the same key wait for each other in this process.
 * @param {number} options.stale Age in ms after which another process may take the lock over.
 * @param {number} options.update Interval in ms at which the lock file is touched.
 * @param {number} [options.retryLimit] Max cross-process ELOCKED retries
 * @param {number} [options.retryDelayMs] Delay between retries in ms
 * @returns {Promise<() => Promise<void>>} Async release callback
 */
export async function lockFileAsync({
    filePath,
    lockPath,
    directory,
    createDirectory = true,
    queueKey,
    stale,
    update,
    retryLimit = ASYNC_LOCK_RETRY_LIMIT,
    retryDelayMs = LOCK_RETRY_DELAY_MS,
}) {
    // Join the queue before the first await, so that callers get the lock in the order they asked
    // for it. With the directory made first, two callers could pass each other while they waited for the disk.
    const lockKey = toLockKey(lockPath);
    incrementLockCount(pendingAsyncLockCounts, lockKey);
    let releaseInProcess;
    try {
        releaseInProcess = await acquireInProcessMutex(queueKey);
    } catch (error) {
        decrementLockCount(pendingAsyncLockCounts, lockKey);
        throw error;
    }
    incrementLockCount(activeAsyncLockCounts, lockKey);

    let releaseFileLock;
    try {
        if (directory && createDirectory) {
            await fs.promises.mkdir(directory, { recursive: true });
        }
        for (let attempt = 0; attempt <= retryLimit; attempt++) {
            try {
                releaseFileLock = await lockfile.lock(filePath, {
                    lockfilePath: lockPath,
                    realpath: false,
                    stale,
                    update,
                });
                break;
            } catch (error) {
                if (!isRetryableLockError(error) || attempt === retryLimit) {
                    throw error;
                }
                await sleepAsync(retryDelayMs);
            }
        }
    } catch (error) {
        decrementLockCount(activeAsyncLockCounts, lockKey);
        decrementLockCount(pendingAsyncLockCounts, lockKey);
        releaseInProcess();
        throw error;
    }

    heldLocks.add(lockKey);
    let released = false;
    return async () => {
        if (released) {
            return;
        }
        released = true;
        try {
            await releaseFileLock?.();
        } finally {
            heldLocks.delete(lockKey);
            decrementLockCount(activeAsyncLockCounts, lockKey);
            decrementLockCount(pendingAsyncLockCounts, lockKey);
            releaseInProcess();
        }
    };
}
