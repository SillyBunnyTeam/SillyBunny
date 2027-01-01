import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import path from 'node:path';

import { lockFileAsync } from './file-lock.js';

// SillyBunny: keep character lock leases long enough for image re-encodes.
const CHARACTER_LOCK_STALE_MS = 60_000;
const CHARACTER_LOCK_UPDATE_MS = 20_000;
const heldCharacterLocksStorage = new AsyncLocalStorage();

// SillyBunny: serialize per-character card mutations without blocking the event loop, using canonical sorted order for multi-card operations such as rename.
export const toCanonicalLockKey = filePath => {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
const getCharacterFileLockPath = avatarPath => {
    const resolvedPath = path.resolve(avatarPath);
    const lockKey = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
    return path.join(path.dirname(resolvedPath), `.sillybunny-character-${crypto.createHash('sha256').update(lockKey).digest('hex')}.lock`);
};

export async function withCharacterFileLocksAsync(avatarPaths, callback, { createDirectory = false } = {}) {
    const heldKeys = heldCharacterLocksStorage.getStore();
    const targets = [...new Map(avatarPaths.map(avatarPath => {
        const resolvedPath = path.resolve(avatarPath);
        const lockPath = getCharacterFileLockPath(resolvedPath);
        return [toCanonicalLockKey(lockPath), { filePath: resolvedPath, lockPath }];
    })).entries()]
        .filter(([key]) => !heldKeys?.has(key))
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    if (targets.length === 0) {
        return await callback();
    }

    const releases = [];
    try {
        for (const [queueKey, target] of targets) {
            releases.push(await lockFileAsync({
                filePath: target.filePath,
                lockPath: target.lockPath,
                directory: path.dirname(target.filePath),
                createDirectory,
                queueKey,
                stale: CHARACTER_LOCK_STALE_MS,
                update: CHARACTER_LOCK_UPDATE_MS,
            }));
        }
    } catch (error) {
        for (const release of releases.reverse()) {
            try {
                await release();
            } catch {
                // Continue releasing earlier locks so a release failure does not hide the acquire error.
            }
        }
        throw error;
    }

    const nextHeldKeys = new Set(heldKeys);
    for (const [queueKey] of targets) {
        nextHeldKeys.add(queueKey);
    }

    let callbackError;
    let hasCallbackError = false;
    let callbackResult;
    try {
        callbackResult = await heldCharacterLocksStorage.run(nextHeldKeys, callback);
    } catch (error) {
        callbackError = error;
        hasCallbackError = true;
    }

    let firstReleaseError;
    for (const release of releases.reverse()) {
        try {
            await release();
        } catch (error) {
            firstReleaseError ??= error;
        }
    }

    if (hasCallbackError) {
        throw callbackError;
    }
    if (firstReleaseError) {
        throw firstReleaseError;
    }
    return callbackResult;
}

export function withCharacterFileLockAsync(avatarPath, callback, options = {}) {
    return withCharacterFileLocksAsync([avatarPath], callback, options);
}
