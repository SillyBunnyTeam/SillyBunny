/**
 * Helper functions for safe chat reload lifecycle barriers.
 * Guards against mid-stream overwrites, lost turns, and cross-chat splice collisions.
 */

/**
 * Checks whether generation or streaming is currently in-flight.
 * @param {object} [options]
 * @param {boolean} [options.isSendPressed=false]
 * @param {boolean} [options.hasActiveGenerationRun=false]
 * @returns {boolean}
 */
export function shouldAbortReloadForActiveGeneration({ isSendPressed = false, hasActiveGenerationRun = false } = {}) {
    return Boolean(isSendPressed || hasActiveGenerationRun);
}

/**
 * Decides what a chat reload does with the reply that is under way.
 * @param {object} [options]
 * @param {{ awaitsCommand: boolean, writesReply: boolean, chatGeneration: number }|null} [options.run] The generation that is under way.
 * @param {number} [options.chatGeneration] The chat that is open now, as the run counts chats.
 * @param {boolean} [options.isSendPressed=false]
 * @param {boolean} [options.isGroupGenerating=false]
 * @returns {{ stopsReply: boolean, keepsReply: boolean }} `stopsReply`: the reply is being written, so the reload stops and saves it
 *   first. `keepsReply`: the reply goes on after the reload, which draws the messages in memory again. Neither: the reload reads the file.
 */
export function resolveReloadDuringReply({ run = null, chatGeneration, isSendPressed = false, isGroupGenerating = false } = {}) {
    if (!run) {
        // Between two members of a group round, nothing is being written.
        return { stopsReply: isSendPressed && !isGroupGenerating, keepsReply: isGroupGenerating };
    }
    // A typed command runs before its run has changed the chat, and a run of a chat that was left changes nothing any more.
    const keepsReply = !run.writesReply && !run.awaitsCommand && run.chatGeneration === chatGeneration;
    return { stopsReply: run.writesReply, keepsReply };
}

/**
 * Determines whether chat navigation occurred during an asynchronous reload fetch.
 * @param {object} [options]
 * @param {string|null} options.initialChatId
 * @param {string|null} options.currentChatId
 * @returns {boolean}
 */
export function shouldDiscardReloadTarget({ initialChatId, currentChatId } = {}) {
    return initialChatId !== currentChatId;
}

/**
 * Fetches raw character chat data from the server without touching live state or DOM.
 * @param {object} options
 * @param {string} options.characterName
 * @param {string} options.fileName
 * @param {string} [options.avatarUrl]
 * @param {boolean} [options.allowCreate=false]
 * @param {object} [options.headers={}]
 * @param {typeof fetch} [options.fetchImpl=fetch]
 * @returns {Promise<{ messages: object[], metadata: object }>}
 */
export async function fetchChatRaw({
    characterName,
    fileName,
    avatarUrl = '',
    allowCreate = false,
    headers = {},
    fetchImpl = globalThis.fetch,
} = {}) {
    if (!characterName || !fileName) {
        throw new Error('characterName and fileName are required to fetch chat');
    }

    const response = await fetchImpl('/api/chats/get', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
        cache: 'no-cache',
        body: JSON.stringify({
            ch_name: characterName,
            file_name: fileName,
            avatar_url: avatarUrl,
            allow_create: allowCreate,
        }),
    });

    if (!response.ok) {
        throw new Error(`Chat could not be loaded: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
        throw new Error('Invalid chat payload: expected array');
    }

    const payload = Array.from(data);
    let metadata = {};
    if (payload.length > 0 && Object.hasOwn(payload[0], 'chat_metadata')) {
        const header = payload.shift();
        const rawMetadata = header?.chat_metadata;
        if (rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)) {
            metadata = rawMetadata;
        }
    }

    return {
        messages: payload,
        metadata,
    };
}

/**
 * Fetches raw group chat data from the server without touching live state or DOM.
 * @param {object} options
 * @param {string} options.chatId
 * @param {boolean} [options.allowCreate=false]
 * @param {object} [options.headers={}]
 * @param {typeof fetch} [options.fetchImpl=fetch]
 * @returns {Promise<{ messages: object[], metadata: object }>}
 */
export async function fetchGroupChatRaw({
    chatId,
    allowCreate = false,
    headers = {},
    fetchImpl = globalThis.fetch,
} = {}) {
    if (!chatId) {
        throw new Error('chatId is required to fetch group chat');
    }

    const response = await fetchImpl('/api/chats/group/get', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
        cache: 'no-cache',
        body: JSON.stringify({ id: chatId, allow_create: allowCreate }),
    });

    if (!response.ok) {
        throw new Error(`Could not load group chat ${chatId}: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
        throw new Error(`Invalid group chat data for ${chatId}: expected array`);
    }
    // The server answers a missing group chat file with an empty list, so that a group opens it as a new chat. A reload keeps the
    // chat that is open instead, and its next save writes the file again.
    if (data.length === 0 && !allowCreate) {
        throw new Error(`Group chat ${chatId} is missing`);
    }

    const payload = Array.from(data);
    let metadata = {};
    if (payload.length > 0 && Object.hasOwn(payload[0], 'chat_metadata')) {
        const header = payload.shift();
        const rawMetadata = header?.chat_metadata;
        if (rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)) {
            metadata = rawMetadata;
        }
    }

    return {
        messages: payload,
        metadata,
    };
}

/**
 * Synchronously commits an isolated staging chat into the live target chat array and metadata object.
 * @param {object} options
 * @param {{ messages: object[], metadata: object }} options.staging
 * @param {object[]} options.targetChat
 * @param {object} options.targetMetadata
 * @returns {boolean}
 */
export function commitChatStaging({ staging, targetChat, targetMetadata } = {}) {
    if (!staging || !Array.isArray(staging.messages) || !Array.isArray(targetChat)) {
        return false;
    }

    targetChat.splice(0, targetChat.length, ...staging.messages);

    if (targetMetadata && typeof targetMetadata === 'object' && !Array.isArray(targetMetadata)) {
        for (const key of Object.keys(targetMetadata)) {
            delete targetMetadata[key];
        }
        const newMetadata =
            staging.metadata && typeof staging.metadata === 'object' && !Array.isArray(staging.metadata)
                ? staging.metadata
                : {};
        Object.assign(targetMetadata, newMetadata);
    }

    return true;
}
