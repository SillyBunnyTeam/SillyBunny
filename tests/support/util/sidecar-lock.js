import { createSidecarJsonStore } from '../../../src/sidecar-json-store.js';

/**
 * Runs a callback while this process holds the lock of one sidecar file, the same lock that the production store of that file name takes.
 * A store has no state in the lock: the in-process queue and the lock file are keyed on the path, so a second store of the same file name queues with the first.
 * @param {string} fileName Name of the sidecar file, such as `ENTITY_DATE_ADDED_FILE`.
 * @param {string} userRoot User data root.
 * @param {() => Promise<unknown> | unknown} callback Work to run while the lock is held.
 * @returns {Promise<unknown>}
 */
export function withSidecarLockAsync(fileName, userRoot, callback) {
    const store = createSidecarJsonStore({
        fileName,
        label: fileName,
        createEmpty: () => ({}),
        normalize: value => value,
    });
    return store.withLockAsync(userRoot, callback);
}
