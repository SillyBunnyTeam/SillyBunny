import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { hasPendingAsyncLock, lockFileAsync, lockFileSync } from './file-lock.js';
import { tryWriteFileSync } from './util.js';

const STORE_CACHE_MAX_ENTRIES = 64;
const LOCK_STALE_MS = 30_000;
const LOCK_UPDATE_MS = 10_000;

function getFileStamp(stat) {
    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

/**
 * Makes the store of one JSON sidecar file that lives in a user root.
 * A store is locked across processes, cached by file stamp, repaired when the file is corrupt,
 * and written only when an update changed it.
 * @template T
 * @param {object} config
 * @param {string} config.fileName Name of the JSON file inside the user root.
 * @param {string} config.label What the file holds, as it reads in an error message.
 * @param {() => T} config.createEmpty Makes the store of a file that does not exist.
 * @param {(value: any) => T} config.normalize Makes a store from parsed JSON, or throws when the format is not supported.
 * @param {boolean} [config.durable] Whether a write is flushed to disk before it counts as done.
 */
export function createSidecarJsonStore({ fileName, label, createEmpty, normalize, durable = false }) {
    const lockFileName = `${fileName}.lock`;
    const storeCache = new Map();
    const heldLockScope = new AsyncLocalStorage();

    function getLockInfo(userRoot) {
        const lockPath = path.join(userRoot, lockFileName);
        const resolvedLockPath = path.resolve(lockPath);
        const lockKey = process.platform === 'win32' ? resolvedLockPath.toLowerCase() : resolvedLockPath;
        return { lockPath, lockKey };
    }

    function getFilePath(userRoot) {
        if (typeof userRoot !== 'string' || !userRoot) {
            throw new TypeError(`A user root is required for ${label}.`);
        }

        return path.join(userRoot, fileName);
    }

    function setCachedStore(filePath, stamp, store) {
        if (storeCache.has(filePath)) {
            storeCache.delete(filePath);
        } else if (storeCache.size >= STORE_CACHE_MAX_ENTRIES) {
            const oldestKey = storeCache.keys().next().value;
            storeCache.delete(oldestKey);
        }
        storeCache.set(filePath, { stamp, store });
    }

    function refreshCachedStoreAfterWrite(filePath, store) {
        try {
            const stat = fs.statSync(filePath);
            setCachedStore(filePath, getFileStamp(stat), structuredClone(store));
        } catch {
            storeCache.delete(filePath);
        }
    }

    function writeStore(filePath, store) {
        tryWriteFileSync(filePath, `${JSON.stringify(store, null, 4)}\n`, 'utf8', { durable });
        refreshCachedStoreAfterWrite(filePath, store);
    }

    function parseStoreFromDisk(filePath) {
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch (error) {
            if (error?.code === 'ENOENT') {
                storeCache.delete(filePath);
                return { status: 'missing' };
            }
            throw error;
        }

        const stamp = getFileStamp(stat);
        const cached = storeCache.get(filePath);
        if (cached && cached.stamp === stamp) {
            storeCache.delete(filePath);
            storeCache.set(filePath, cached);
            return { status: 'ok', store: structuredClone(cached.store) };
        }

        // Read outside the parse try block so transient filesystem errors such as EBUSY are never treated as corrupt JSON.
        let rawText;
        try {
            rawText = fs.readFileSync(filePath, 'utf8');
        } catch (error) {
            if (error?.code === 'ENOENT') {
                storeCache.delete(filePath);
                return { status: 'missing' };
            }
            throw error;
        }

        try {
            const store = normalize(JSON.parse(rawText));
            setCachedStore(filePath, stamp, structuredClone(store));
            return { status: 'ok', store };
        } catch (error) {
            return { status: 'corrupt', error };
        }
    }

    function quarantineCorruptFile(filePath, error) {
        storeCache.delete(filePath);
        const corruptPath = `${filePath}.corrupt-${Date.now()}-${process.pid}`;
        try {
            fs.renameSync(filePath, corruptPath);
            console.error(`Could not read ${label} at ${filePath}. The corrupt file was moved to ${corruptPath}.`, error);
            return { filePath, store: createEmpty() };
        } catch (backupError) {
            throw new Error(`Could not preserve corrupt ${label} at ${filePath}.`, { cause: backupError });
        }
    }

    /**
     * Reads the store from the cache or the file. The caller may change the store it gets.
     * A corrupt file is moved aside under the store lock and an empty store is returned.
     * @param {string} userRoot User data root.
     * @returns {{ filePath: string, store: T }}
     */
    function read(userRoot) {
        const filePath = getFilePath(userRoot);
        const initial = parseStoreFromDisk(filePath);
        if (initial.status === 'missing') {
            return { filePath, store: createEmpty() };
        }
        if (initial.status === 'ok') {
            return { filePath, store: initial.store };
        }

        const { lockPath, lockKey } = getLockInfo(userRoot);
        if (heldLockScope.getStore()?.has(lockKey)) {
            return quarantineCorruptFile(filePath, initial.error);
        }

        // Hold the store lock before quarantining so an unlocked reader cannot move a file out from under a writer.
        const release = lockFileSync({
            filePath,
            lockPath,
            stale: LOCK_STALE_MS,
            update: LOCK_UPDATE_MS,
        });
        try {
            storeCache.delete(filePath);
            const rechecked = parseStoreFromDisk(filePath);
            if (rechecked.status === 'missing') {
                return { filePath, store: createEmpty() };
            }
            if (rechecked.status === 'ok') {
                return { filePath, store: rechecked.store };
            }
            return quarantineCorruptFile(filePath, rechecked.error);
        } finally {
            release();
        }
    }

    /**
     * Reads the store without a lock and without a write, only when the file exists and is valid.
     * The store is the cached one: the caller must not change it.
     * @param {string} userRoot User data root.
     * @returns {T|null}
     */
    function readCachedIfExists(userRoot) {
        const filePath = getFilePath(userRoot);
        // Skip the unlocked cache while an async write is queued or active so callers serialize behind it in FIFO order.
        if (hasPendingAsyncLock(path.join(userRoot, lockFileName))) {
            return null;
        }
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch {
            return null;
        }
        const stamp = getFileStamp(stat);
        const cached = storeCache.get(filePath);
        if (cached && cached.stamp === stamp) {
            return cached.store;
        }
        try {
            const store = normalize(JSON.parse(fs.readFileSync(filePath, 'utf8')));
            setCachedStore(filePath, stamp, store);
            return store;
        } catch {
            return null;
        }
    }

    /**
     * Runs a callback under an in-process async FIFO mutex and non-blocking cross-process lock
     * without ever blocking the event loop with Atomics.wait.
     * @template R
     * @param {string} userRoot User data root
     * @param {() => Promise<R> | R} callback Work to execute while locked
     * @returns {Promise<R>}
     */
    async function withLockAsync(userRoot, callback) {
        const { lockPath, lockKey } = getLockInfo(userRoot);
        const release = await lockFileAsync({
            filePath: path.join(userRoot, fileName),
            lockPath,
            directory: userRoot,
            queueKey: lockKey,
            stale: LOCK_STALE_MS,
            update: LOCK_UPDATE_MS,
        });

        try {
            const heldKeys = new Set(heldLockScope.getStore());
            heldKeys.add(lockKey);
            return await heldLockScope.run(heldKeys, callback);
        } finally {
            await release();
        }
    }

    function applyUpdate(userRoot, callback) {
        const state = read(userRoot);
        const before = JSON.stringify(state.store);
        const result = callback(state.store);

        if (before !== JSON.stringify(state.store)) {
            writeStore(state.filePath, state.store);
        }

        return result;
    }

    return {
        read,
        readCachedIfExists,
        withLockAsync,
        /**
         * Runs a callback on the current store under the lock. The store is written only when the callback changed it.
         * @template R
         * @param {string} userRoot User data root.
         * @param {(store: T) => R} callback Changes the store it gets and returns the result of the update.
         * @returns {Promise<R>}
         */
        async updateAsync(userRoot, callback) {
            return withLockAsync(userRoot, () => applyUpdate(userRoot, callback));
        },
        /**
         * Replaces the store under the async lock, whether or not it differs from the file.
         * @param {string} userRoot User data root.
         * @param {(current: T) => T} build Makes the store to write from the current one.
         * @returns {Promise<void>}
         */
        async replaceAsync(userRoot, build) {
            await withLockAsync(userRoot, () => {
                const state = read(userRoot);
                writeStore(state.filePath, build(state.store));
            });
        },
        clearCache() {
            storeCache.clear();
        },
    };
}
