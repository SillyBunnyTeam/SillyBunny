import { createSidecarJsonStore } from './sidecar-json-store.js';

export const ENTITY_LAST_CHAT_FILE = 'entity-last-chat.json';
const STORE_VERSION = 1;
const MAX_CHAT_NAME_LENGTH = 255;

// SillyBunny: upstream keeps the last opened chat inside the character card, so
// every chat switch re-encodes the PNG. This sidecar holds it instead. Groups are
// absent on purpose: their active chat already lives in the group file.

function createStore() {
    return {
        version: STORE_VERSION,
        characters: { entries: {} },
    };
}

function normalizeChatName(value) {
    if (typeof value !== 'string') {
        return '';
    }

    const trimmed = value.trim();
    return trimmed.length > MAX_CHAT_NAME_LENGTH ? '' : trimmed;
}

function normalizeStore(value) {
    if (!value || typeof value !== 'object' || value.version !== STORE_VERSION) {
        throw new Error('Unsupported entity last-chat metadata format.');
    }

    const store = createStore();
    const sourceScope = value.characters;
    if (!sourceScope || typeof sourceScope !== 'object') {
        return store;
    }

    if (!sourceScope.entries || typeof sourceScope.entries !== 'object' || Array.isArray(sourceScope.entries)) {
        return store;
    }

    for (const [id, chatName] of Object.entries(sourceScope.entries)) {
        const normalizedChatName = normalizeChatName(chatName);
        if (id && normalizedChatName) {
            store.characters.entries[id] = normalizedChatName;
        }
    }

    return store;
}

const sidecar = createSidecarJsonStore({
    fileName: ENTITY_LAST_CHAT_FILE,
    label: 'entity last-chat metadata',
    createEmpty: createStore,
    normalize: normalizeStore,
});

export function clearEntityLastChatCache() {
    sidecar.clearCache();
}

/**
 * Runs a callback under an in-process async FIFO mutex and non-blocking cross-process lock
 * without ever blocking the event loop with Atomics.wait.
 * @template T
 * @param {string} userRoot User data root
 * @param {() => Promise<T> | T} callback Work to execute while locked
 * @returns {Promise<T>}
 */
export function withEntityLastChatLockAsync(userRoot, callback) {
    return sidecar.withLockAsync(userRoot, callback);
}

function updateStore(userRoot, callback) {
    return sidecar.update(userRoot, store => callback(store.characters));
}

function updateStoreAsync(userRoot, callback) {
    return sidecar.updateAsync(userRoot, store => callback(store.characters));
}

/**
 * Reads every persisted last-opened chat name.
 * Lock-free: writes land atomically, so a reader never observes a partial file.
 * @param {string} userRoot User data root.
 * @returns {Map<string, string>} Chat names keyed by avatar filename.
 */
export function readEntityLastChats(userRoot) {
    const { store } = sidecar.read(userRoot);
    return new Map(Object.entries(store.characters.entries));
}

/**
 * Reads one character's persisted last-opened chat name.
 * @param {string} userRoot User data root.
 * @param {string} id Avatar filename.
 * @returns {string|undefined} Persisted chat name.
 */
export function getEntityLastChat(userRoot, id) {
    if (typeof id !== 'string' || !id) {
        throw new TypeError('Entity last-chat metadata requires a non-empty string ID.');
    }

    return sidecar.read(userRoot).store.characters.entries[id];
}

function isLastChatUnchanged(userRoot, id, normalizedChatName) {
    const cachedStore = sidecar.readCachedIfExists(userRoot);
    if (!cachedStore) {
        return false;
    }
    const current = cachedStore.characters.entries[id];
    return (Boolean(normalizedChatName) && current === normalizedChatName)
        || (!normalizedChatName && current === undefined);
}

function applySetLastChat(scope, id, normalizedChatName) {
    if (normalizedChatName) {
        scope.entries[id] = normalizedChatName;
    } else {
        delete scope.entries[id];
    }
    return normalizedChatName;
}

/**
 * Records the chat a character most recently had open.
 * @param {string} userRoot User data root.
 * @param {string} id Avatar filename.
 * @param {string} chatName Chat filename without its extension.
 * @returns {string} Persisted chat name.
 */
export function setEntityLastChat(userRoot, id, chatName) {
    if (typeof id !== 'string' || !id) {
        throw new TypeError('Entity last-chat metadata requires a non-empty string ID.');
    }

    const normalizedChatName = normalizeChatName(chatName);
    if (isLastChatUnchanged(userRoot, id, normalizedChatName)) {
        return normalizedChatName;
    }

    return updateStore(userRoot, scope => applySetLastChat(scope, id, normalizedChatName));
}

/**
 * Non-blocking async counterpart to setEntityLastChat using the in-process mutex queue.
 * @param {string} userRoot User data root.
 * @param {string} id Avatar filename.
 * @param {string} chatName Chat filename without its extension.
 * @returns {Promise<string>} Persisted chat name.
 */
export async function setEntityLastChatAsync(userRoot, id, chatName) {
    if (typeof id !== 'string' || !id) {
        throw new TypeError('Entity last-chat metadata requires a non-empty string ID.');
    }

    const normalizedChatName = normalizeChatName(chatName);
    if (isLastChatUnchanged(userRoot, id, normalizedChatName)) {
        return normalizedChatName;
    }

    return updateStoreAsync(userRoot, scope => applySetLastChat(scope, id, normalizedChatName));
}

function applyPrepareMove(scope, oldId, newId, fallback) {
    const chatName = normalizeChatName(scope.entries[oldId]) || normalizeChatName(fallback);
    delete scope.entries[oldId];
    if (chatName) {
        scope.entries[newId] = chatName;
    }
    return chatName || undefined;
}

/**
 * Carries a character's last-opened chat across a rename.
 * @param {string} userRoot User data root.
 * @param {string} oldId Previous avatar filename.
 * @param {string} newId New avatar filename.
 * @param {string} [fallback] Chat name to adopt when the old ID was not indexed.
 * @returns {string|undefined} Chat name assigned to the new ID.
 */
export function prepareEntityLastChatMove(userRoot, oldId, newId, fallback) {
    if (typeof oldId !== 'string' || !oldId || typeof newId !== 'string' || !newId) {
        throw new TypeError('Entity last-chat moves require non-empty string IDs.');
    }

    return updateStore(userRoot, scope => applyPrepareMove(scope, oldId, newId, fallback));
}

/**
 * Non-blocking async counterpart to prepareEntityLastChatMove using the in-process mutex queue.
 * @param {string} userRoot User data root.
 * @param {string} oldId Previous avatar filename.
 * @param {string} newId New avatar filename.
 * @param {string} [fallback] Chat name to adopt when the old ID was not indexed.
 * @returns {Promise<string|undefined>} Chat name assigned to the new ID.
 */
export async function prepareEntityLastChatMoveAsync(userRoot, oldId, newId, fallback) {
    if (typeof oldId !== 'string' || !oldId || typeof newId !== 'string' || !newId) {
        throw new TypeError('Entity last-chat moves require non-empty string IDs.');
    }

    return updateStoreAsync(userRoot, scope => applyPrepareMove(scope, oldId, newId, fallback));
}

function applyRemove(scope, id) {
    const chatName = scope.entries[id];
    delete scope.entries[id];
    return chatName;
}

/**
 * Drops a character's persisted last-opened chat.
 * @param {string} userRoot User data root.
 * @param {string} id Avatar filename.
 * @returns {string|undefined} Removed chat name.
 */
export function removeEntityLastChat(userRoot, id) {
    if (typeof id !== 'string' || !id) {
        throw new TypeError('Entity last-chat removal requires a non-empty string ID.');
    }

    return updateStore(userRoot, scope => applyRemove(scope, id));
}

/**
 * Non-blocking async counterpart to removeEntityLastChat using the in-process mutex queue.
 * @param {string} userRoot User data root.
 * @param {string} id Avatar filename.
 * @returns {Promise<string|undefined>} Removed chat name.
 */
export async function removeEntityLastChatAsync(userRoot, id) {
    if (typeof id !== 'string' || !id) {
        throw new TypeError('Entity last-chat removal requires a non-empty string ID.');
    }

    return updateStoreAsync(userRoot, scope => applyRemove(scope, id));
}

/**
 * Merges metadata from an account import without dropping concurrent local writes.
 * @param {string} userRoot User data root.
 * @param {string|Buffer|object} value Imported metadata.
 * @returns {Promise<void>}
 */
export async function importEntityLastChat(userRoot, value) {
    const parsed = typeof value === 'string' || Buffer.isBuffer(value)
        ? JSON.parse(value.toString())
        : value;
    const importedStore = normalizeStore(parsed);

    await sidecar.replaceAsync(userRoot, (current) => {
        for (const [id, chatName] of Object.entries(current.characters.entries)) {
            if (!Object.hasOwn(importedStore.characters.entries, id)) {
                importedStore.characters.entries[id] = chatName;
            }
        }

        return importedStore;
    });
}
