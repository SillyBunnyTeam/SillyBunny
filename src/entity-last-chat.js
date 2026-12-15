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

    return readEntry(sidecar.read(userRoot).store.characters, id);
}

function isLastChatUnchanged(userRoot, id, normalizedChatName) {
    const cachedStore = sidecar.readCachedIfExists(userRoot);
    if (!cachedStore) {
        return false;
    }
    const current = readEntry(cachedStore.characters, id);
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

function readEntry(scope, id) {
    return Object.hasOwn(scope.entries, id) ? scope.entries[id] : undefined;
}

function applyPrepareMove(scope, oldId, newId, fallback) {
    const chatName = normalizeChatName(readEntry(scope, oldId)) || normalizeChatName(fallback);
    delete scope.entries[oldId];
    if (chatName) {
        scope.entries[newId] = chatName;
    } else {
        delete scope.entries[newId];
    }
    return chatName || undefined;
}

/**
 * Carries a character's last-opened chat across a rename, under the sidecar lock.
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

function applyStageMove(scope, oldId, newId, fallback) {
    const previousOldChat = readEntry(scope, oldId);
    const previousNewChat = readEntry(scope, newId);
    const chatName = normalizeChatName(previousOldChat) || normalizeChatName(fallback);
    // Keep oldId intact until the file rename commits so a crash or rollback cannot lose the original entry.
    if (chatName) {
        scope.entries[newId] = chatName;
    } else {
        delete scope.entries[newId];
    }
    return {
        chatName: chatName || undefined,
        previousOldChat,
        previousNewChat,
    };
}

/**
 * Stages a character's last-opened chat under the new ID while keeping the old ID intact until commit.
 * Returns the prior values of both IDs so a failed rename can restore them with rollbackEntityLastChatMoveAsync().
 * @param {string} userRoot User data root.
 * @param {string} oldId Previous avatar filename.
 * @param {string} newId New avatar filename.
 * @param {string} [fallback] Chat name to adopt when the old ID was not indexed.
 * @returns {Promise<{ chatName: string|undefined, previousOldChat: string|undefined, previousNewChat: string|undefined }>}
 */
export async function stageEntityLastChatMoveAsync(userRoot, oldId, newId, fallback) {
    if (typeof oldId !== 'string' || !oldId || typeof newId !== 'string' || !newId) {
        throw new TypeError('Entity last-chat moves require non-empty string IDs.');
    }

    return updateStoreAsync(userRoot, scope => applyStageMove(scope, oldId, newId, fallback));
}

function applyRollbackMove(scope, oldId, newId, previousOldChat, previousNewChat) {
    const restoredOld = normalizeChatName(previousOldChat);
    const restoredNew = normalizeChatName(previousNewChat);
    if (restoredOld) {
        scope.entries[oldId] = restoredOld;
    } else {
        delete scope.entries[oldId];
    }
    if (newId !== oldId) {
        if (restoredNew) {
            scope.entries[newId] = restoredNew;
        } else {
            delete scope.entries[newId];
        }
    }
}

/**
 * Restores both IDs to their pre-rename last-opened chat entries after a failed rename, under the sidecar lock.
 * @param {string} userRoot User data root.
 * @param {string} oldId Previous avatar filename.
 * @param {string} newId New avatar filename.
 * @param {{ previousOldChat?: string|undefined, previousNewChat?: string|undefined }} [snapshot] Prior entries returned by stageEntityLastChatMoveAsync().
 * @returns {Promise<void>}
 */
export async function rollbackEntityLastChatMoveAsync(userRoot, oldId, newId, { previousOldChat, previousNewChat } = {}) {
    if (typeof oldId !== 'string' || !oldId || typeof newId !== 'string' || !newId) {
        throw new TypeError('Entity last-chat rollback requires non-empty string IDs.');
    }

    await updateStoreAsync(userRoot, scope => applyRollbackMove(scope, oldId, newId, previousOldChat, previousNewChat));
}

function applyRemove(scope, id) {
    const chatName = readEntry(scope, id);
    delete scope.entries[id];
    return chatName;
}

/**
 * Drops a character's persisted last-opened chat, under the sidecar lock.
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
