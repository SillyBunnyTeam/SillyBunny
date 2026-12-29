import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import _ from 'lodash';

// SillyBunny: serialize chat saves and renames through non-blocking async file locks.
import { withChatFileLockAsync, withChatFileLocksAsync } from '../chat-file-lock.js';
import validateAvatarUrlMiddleware from '../middleware/validateFileName.js';
import { hasPathSeparator } from '../path-containment.js';
import { renameChatFile } from '../chat-rename.js';
import { CHAT_RECOVERED_HEADER } from '../middleware/sillybunny-page-headers.js'; // SillyBunny: a chat that comes from its recovery copy says so.
import { reportAutomaticBackup } from '../sillybunny-backup-health.js'; // SillyBunny: backups that fail reach the user in the app.
import { resolveConversationChatTarget } from '../conversation-paths.js';
// SillyBunny: fork-only backup bookkeeping, save comparison and search matching live in their own modules, so the upstream code stays in this file and a sync merges it without a hand port.
import {
    CHAT_BACKUPS_PREFIX,
    CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX,
    CHAT_PRE_WRITE_BACKUPS_PREFIX,
    backupChatPreWrite,
    checkDuplicateChatBackup,
    clearActiveDeferredChatPreWrites,
    clearDeferredPreWriteBackupSequence,
    getChatBackupType,
    getDeferredPreWriteBackupDecision,
    getSerializedBackupSizeDetails,
    logBackupEvent,
} from '../chat-backup-store.js';
import {
    INCREMENTAL_MATCHER_SYMBOL,
    createFragmentSearchMatcher,
} from '../chat-search-matcher.js';
import {
    getDestructiveChatSaveReasonByCount,
    isChatSaveExtensionFast,
    isChatSaveExtensionLegacy,
    isSameChatSaveContentFast,
    isSameChatSaveContentLegacy,
    normalizeChatHeaderForComparison,
    parseStrictPlainJsonObject,
    splitChatLinesForComparison,
} from '../chat-save-comparison.js';
// SillyBunny: bounded chat state/info/dedupe caches, crash-safe in-place writer, and backup pruning helpers.
import {
    backupDedupeCache,
    chatInfoCache,
    chatStateCache,
    computeNormalizedBackupHash,
    computeNormalizedBackupHashFromLines,
    computeSha256,
    confirmFileContentSync,
    currentTimeNs,
    ensureBackupMtimeAfterSync,
    extractStatTuple,
    getEntryRawBuffer,
    getEntryRawText,
    isReliablePathStatTuple,
    isStatTupleRacy,
    isValidUtf8Buffer,
    maybeInjectChatIoFault,
    pruneBackupsByPrefix,
    statTuplesEqual,
    statTuplesEqualExceptCtime,
    withValidationTime,
    writeChatFileInPlaceFast,
    writeAtomicBackupFileSync,
} from '../chat-io-fastpath.js';
// SillyBunny: tolerate libuv < 1.51 Windows lstat dev === 0 when matching against fstat dev.
import { sameFileIdentity } from '../file-identity.js';
import {
    CHAT_HEADER_FIXED_UP_SYMBOL,
    CHAT_RAW_ROWS_SYMBOL,
    clearChatRecoveryState,
    createCharacterChatTarget,
    createGroupChatTarget,
    getChatRecoveryPaths,
    isRecognizedChatHeader,
    loadActiveChatWithRecoveryAsync,
    markChatDeleted,
    readChatJsonlStrict,
    registerChatLockOwner,
    removeLatestChatSnapshotIfMatches,
    rekeyChatRecoveryState,
    runChatRecoveryBestEffort,
    seedLatestChatSnapshot,
    writeLatestChatSnapshot,
    writeLatestChatSnapshotTrusted,
} from '../chat-recovery.js';
import {
    getConfigValue,
    getUniqueName,
    humanizedDateTime,
    tryParse,
    generateTimestamp,
    formatBytes,
    recoverFileWriteSync,
    tryWriteFileSync,
    tryDeleteFile,
    isPathUnderParent,
    uuidv4,
} from '../util.js';

const isBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const throttleInterval = Number(getConfigValue('backups.chat.throttleInterval', 10_000, 'number'));
const checkIntegrity = !!getConfigValue('backups.chat.checkIntegrity', true, 'boolean');

// SillyBunny: keep the upstream export while the backup store owns this shared prefix.
export { CHAT_BACKUPS_PREFIX };

/**
 * Builds a stable filename key for a chat's backups.
 * Non-ASCII characters are replaced with underscores, so names such as CJK ones
 * would all collapse to the same key and share one backup quota. A short hash of
 * the raw name keeps those keys distinct while ASCII names stay unchanged (#5780).
 * @param {string} name The name of the chat.
 * @returns {string} Sanitized filename key for the backup files.
 */
export function getBackupKey(name) {
    const sanitized = sanitize(name).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    if (/[^\x20-\x7E]/.test(name)) {
        const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
        return `${sanitized}_${hash}`;
    }
    return sanitized;
}

/**
 * Trims regular chat backups only. `CHAT_BACKUPS_PREFIX` is a prefix of the pre-write and
 * forced-overwrite prefixes, so a plain prefix sweep would also rotate away those recovery layers.
 * Uses a Schwartzian transform (at most 1 `lstatSync` per file, sorted by nanosecond mtime).
 * @param {string} directory The user's backup directory.
 * @param {number} limit Maximum number of regular chat backups to keep.
 * @param {{ preserveFilePath?: string|null }} [options] Optional pruning guards.
 */
export function removeOldRegularChatBackups(directory, limit, options = undefined) {
    // SillyBunny: Schwartzian-transform 1-stat mtime pruning avoids O(N log N) stat calls.
    const reservedPrefixes = [CHAT_PRE_WRITE_BACKUPS_PREFIX, CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX];
    pruneBackupsByPrefix(directory, CHAT_BACKUPS_PREFIX, limit, reservedPrefixes, options);
}

/**
 * Saves a chat to the backups directory.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string|Buffer} data The serialized chat to save.
 * @param {string} backupPrefix The file prefix. Typically CHAT_BACKUPS_PREFIX.
 * @param {string} handle User handle for diagnostic logging.
 * @param {{ normalizedHash?: string|null }} [meta] Optional precomputed backup metadata.
 * @returns
 */
function backupChat(directory, name, data, backupPrefix = CHAT_BACKUPS_PREFIX, handle = '', meta = undefined) {
    const originalName = name;
    const backupType = getChatBackupType(backupPrefix);
    try {
        if (!isBackupEnabled) {
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'disabled' });
            return;
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            reportAutomaticBackup(handle, 'chat', false); // SillyBunny: tell the user.
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'missing-directory' });
            return;
        }
        // replace non-alphanumeric characters with underscores
        name = getBackupKey(name);
        const prefix = `${backupPrefix}${name}_`;
        const sizeDetails = getSerializedBackupSizeDetails(data);
        const isRegularBackup = backupPrefix === CHAT_BACKUPS_PREFIX;
        const normalizedHash = isRegularBackup
            ? (meta?.normalizedHash ?? computeNormalizedBackupHash(data))
            : null;

        // SillyBunny: retain latest backup metadata so ensureBackupMtimeAfterSync keeps mtimes monotonic.
        let latestInfo = null;
        if (isRegularBackup) {
            const dedupeResult = checkDuplicateChatBackup(directory, prefix, normalizedHash);
            latestInfo = dedupeResult.latestInfo;
            if (dedupeResult.isDuplicate) {
                reportAutomaticBackup(handle, 'chat', true);
                logBackupEvent('chat-backup-skipped', {
                    type: backupType,
                    handle,
                    chat: originalName,
                    sanitizedName: name,
                    reason: 'duplicate',
                    ...sizeDetails,
                });
                return;
            }
        }

        const backupFile = path.join(directory, `${backupPrefix}${name}_${generateTimestamp()}.jsonl`);

        // SillyBunny: regular chat backups never hard-link to live `.latest.jsonl` and are written from memory.
        let writtenTuple = null;
        if (isRegularBackup) {
            writtenTuple = writeAtomicBackupFileSync(backupFile, data);
        } else {
            tryWriteFileSync(backupFile, data);
        }
        // SillyBunny: keep backup mtimes monotonic across rapid saves before caching or pruning.
        writtenTuple = ensureBackupMtimeAfterSync(backupFile, latestInfo ? latestInfo.mtimeNs : null, writtenTuple);

        if (isRegularBackup && normalizedHash && writtenTuple && isReliablePathStatTuple(writtenTuple)) {
            backupDedupeCache.set(directory, prefix, {
                filePath: backupFile,
                tuple: writtenTuple,
                size: writtenTuple.size,
                normalizedHash,
            });
        }

        reportAutomaticBackup(handle, 'chat', true); // SillyBunny: end the notification of an earlier failure.
        logBackupEvent('chat-backup-written', {
            type: backupType,
            handle,
            chat: originalName,
            sanitizedName: name,
            file: path.basename(backupFile),
            ...sizeDetails,
        });
        const commonBackupLimit = Number(getConfigValue('backups.common.numberOfBackups', 50, 'number'));
        // SillyBunny: preserve the just-written backup across rapid saves that land within one clock tick.
        const pruneOptions = { preserveFilePath: backupFile };
        pruneBackupsByPrefix(directory, prefix, commonBackupLimit, [], pruneOptions);
        if (isNaN(maxTotalChatBackups) || maxTotalChatBackups < 0) {
            return;
        }
        if (isRegularBackup) {
            removeOldRegularChatBackups(directory, maxTotalChatBackups, pruneOptions);
            return;
        }
        pruneBackupsByPrefix(directory, backupPrefix, maxTotalChatBackups, [], pruneOptions);
    } catch (err) {
        // SillyBunny: keep the console format string static so chat names cannot inject format specifiers.
        console.error('Could not backup chat for %s', name, err);
        reportAutomaticBackup(handle, 'chat', false); // SillyBunny: tell the user.
    }
}

// SillyBunny: cap throttled backup wrappers with LRU eviction and idle cleanup so long-running servers do not retain entries for every historical chat.
const MAX_BACKUP_FUNCTIONS = 512;

/**
 * @type {Map<string, { invoke: typeof backupChat, flush: () => void, clearIdleTimer: () => void }>}
 */
const backupFunctions = new Map();

function deleteBackupFunctionEntry(key, { flush = false } = {}) {
    const entry = backupFunctions.get(key);
    if (!entry) {
        return;
    }
    entry.clearIdleTimer();
    backupFunctions.delete(key);
    if (flush) {
        try {
            entry.flush();
        } finally {
            entry.clearIdleTimer();
        }
    }
}

/**
 * Gets a backup function for a user and chat.
 * Throttling is keyed per user and chat so that rapid saves in one chat cannot
 * swallow the throttled backup of another chat saved in the same window.
 * @param {string} handle User handle
 * @param {string} name The name of the chat, as passed to backupChat
 * @returns {typeof backupChat} Backup function
 */
function getBackupFunction(handle, name) {
    // SillyBunny: a backup function that is replaced or dropped clears its idle timer, and flushes first when asked, so that no timer outlives it.
    const key = `${handle}\0${name}`;
    const existing = backupFunctions.get(key);
    if (existing) {
        backupFunctions.delete(key);
        backupFunctions.set(key, existing);
        return existing.invoke;
    }

    while (backupFunctions.size >= MAX_BACKUP_FUNCTIONS) {
        const oldestKey = backupFunctions.keys().next().value;
        deleteBackupFunctionEntry(oldestKey, { flush: true });
    }

    let idleTimer = null;
    const clearIdleTimer = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };
    const scheduleIdleEviction = () => {
        clearIdleTimer();
        if (backupFunctions.get(key) !== entry) {
            return;
        }
        const idleMs = Math.max(0, Number.isFinite(throttleInterval) ? throttleInterval : 0) + 50;
        idleTimer = setTimeout(() => {
            idleTimer = null;
            if (backupFunctions.get(key) === entry) {
                deleteBackupFunctionEntry(key, { flush: true });
            }
        }, idleMs);
        idleTimer.unref?.();
    };
    const throttled = _.throttle((directory, chatName, data, backupPrefix, userHandle, meta) => {
        scheduleIdleEviction();
        return backupChat(directory, chatName, data, backupPrefix, userHandle, meta);
    }, throttleInterval, { leading: true, trailing: true });
    /** @type {typeof backupChat} */
    const invoke = (directory, chatName, data, backupPrefix, userHandle, meta) => {
        scheduleIdleEviction();
        return throttled(directory, chatName, data, backupPrefix, userHandle, meta);
    };
    const entry = {
        invoke,
        flush: () => {
            clearIdleTimer();
            try {
                throttled.flush();
            } finally {
                clearIdleTimer();
            }
        },
        clearIdleTimer,
    };
    backupFunctions.set(key, entry);
    return entry.invoke;
}

/**
 * Gets a preview message from a chat message string.
 * @param {string} [lastMessage] - The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (!lastMessage) {
        return '';
    }

    return lastMessage.length > strlen
        ? '...' + lastMessage.substring(lastMessage.length - strlen)
        : lastMessage;
}

/**
 * @typedef {object} ChatFile
 * @property {string} [pngFile] - The avatar file name of the character the chat belongs to
 * @property {string} [groupId] - The ID of the group the chat belongs to
 * @property {string} filePath - The path to the chat file
 * @property {number} mtime - When the chat file was last changed
 */

/**
 * Lists all chat files of a user: character chats, group chats, and chats that belong to neither.
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @returns {Promise<ChatFile[]>} The chat files, in no particular order
 */
async function listAllChatFiles(directories) {
    /** @type {ChatFile[]} */
    const allChatFiles = [];

    const getCharacterChatFiles = async () => {
        const pngDirents = await fs.promises.readdir(directories.characters, { withFileTypes: true });
        const pngFiles = pngDirents.filter(e => e.isFile() && path.extname(e.name) === '.png').map(e => e.name);

        for (const pngFile of pngFiles) {
            // SillyBunny: all-chat search must keep the same path containment as character-scoped search.
            const chatDir = resolveCharacterChatsDirectory(directories.chats, pngFile);
            if (!chatDir) {
                continue;
            }
            const pathToChats = chatDir.directoryPath;
            if (!fs.existsSync(pathToChats)) {
                continue;
            }
            const pathStats = await fs.promises.stat(pathToChats);
            if (pathStats.isDirectory()) {
                const chatFiles = await fs.promises.readdir(pathToChats, { withFileTypes: true });
                const jsonlFiles = chatFiles.filter(file => file.isFile() && path.extname(file.name) === '.jsonl');

                for (const file of jsonlFiles) {
                    const filePath = path.join(pathToChats, file.name);
                    const stats = await fs.promises.stat(filePath);
                    allChatFiles.push({ pngFile, filePath, mtime: stats.mtimeMs });
                }
            }
        }
    };

    const getGroupChatFiles = async () => {
        const groupDirents = await fs.promises.readdir(directories.groups, { withFileTypes: true });
        const groups = groupDirents.filter(e => e.isFile() && path.extname(e.name) === '.json').map(e => e.name);

        for (const group of groups) {
            try {
                const groupPath = path.join(directories.groups, group);
                const groupContents = await fs.promises.readFile(groupPath, 'utf8');
                const groupData = JSON.parse(groupContents);

                if (Array.isArray(groupData.chats)) {
                    for (const chat of groupData.chats) {
                        // SillyBunny: getGroupChatPath() keeps a chat ID from the group file inside the group chats folder.
                        const filePath = getGroupChatPath(directories.groupChats, chat);
                        if (!filePath || !fs.existsSync(filePath)) {
                            continue;
                        }
                        const stats = await fs.promises.stat(filePath);
                        allChatFiles.push({ groupId: groupData.id, filePath, mtime: stats.mtimeMs });
                    }
                }
            } catch (error) {
                // Skip group files that can't be read or parsed
                continue;
            }
        }
    };

    const getRootChatFiles = async () => {
        const dirents = await fs.promises.readdir(directories.chats, { withFileTypes: true });
        const chatFiles = dirents.filter(e => e.isFile() && path.extname(e.name) === '.jsonl').map(e => e.name);

        for (const file of chatFiles) {
            const filePath = path.join(directories.chats, file);
            const stats = await fs.promises.stat(filePath);
            allChatFiles.push({ filePath, mtime: stats.mtimeMs });
        }
    };

    await Promise.allSettled([getCharacterChatFiles(), getGroupChatFiles(), getRootChatFiles()]);

    return allChatFiles;
}

/**
 * Cuts out the part of a message around the first search term found in it.
 * @param {string} message - The message text
 * @param {string[]} fragments - The lowercase search terms
 * @returns {string} The excerpt
 */
function getMatchPreview(message, fragments) {
    const strlen = 400;
    const lowered = message.toLowerCase();
    const positions = fragments.map(fragment => lowered.indexOf(fragment)).filter(index => index >= 0);
    const start = Math.max(0, Math.min(...positions, message.length) - strlen / 4);
    const end = start + strlen;
    return (start > 0 ? '...' : '') + message.substring(start, end) + (end < message.length ? '...' : '');
}

process.on('exit', () => {
    for (const key of [...backupFunctions.keys()]) {
        deleteBackupFunctionEntry(key, { flush: true });
    }
});

// SillyBunny: tests import these names from this endpoint, so they stay exported here although the code sits in its own module.
export {
    clearActiveDeferredChatPreWrites,
    createFragmentSearchMatcher,
    isChatSaveExtensionFast,
    isChatSaveExtensionLegacy,
    isSameChatSaveContentFast,
    isSameChatSaveContentLegacy,
    splitChatLinesForComparison,
};

/**
 * Imports a chat from Ooba's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string} Chat data
 */
function importOobaChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const arr of jsonData.data_visible) {
        if (arr[0]) {
            const userMessage = {
                name: userName,
                is_user: true,
                send_date: new Date().toISOString(),
                mes: arr[0],
                extra: {},
            };
            chat.push(userMessage);
        }
        if (arr[1]) {
            const charMessage = {
                name: characterName,
                is_user: false,
                send_date: new Date().toISOString(),
                mes: arr[1],
                extra: {},
            };
            chat.push(charMessage);
        }
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from Agnai's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Chat data
 * @returns {string} Chat data
 */
function importAgnaiChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.messages) {
        const isUser = !!message.userId;
        chat.push({
            name: isUser ? userName : characterName,
            is_user: isUser,
            send_date: new Date().toISOString(),
            mes: message.msg,
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from CAI Tools format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string[]} Converted data
 */
function importCAIChat(userName, characterName, jsonData) {
    /**
     * Converts the chat data to suitable format.
     * @param {object} history Imported chat data
     * @returns {object[]} Converted chat data
     */
    function convert(history) {
        const starter = {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        };

        const historyData = history.msgs.map((msg) => ({
            name: msg.src.is_human ? userName : characterName,
            is_user: msg.src.is_human,
            send_date: new Date().toISOString(),
            mes: msg.text,
            extra: {},
        }));

        return [starter, ...historyData];
    }

    return (jsonData.histories?.histories ?? []).map(history => convert(history).map(obj => JSON.stringify(obj)).join('\n'));
}

/**
 * Imports a chat from Kobold Lite format.
 * @param {string} fallbackUserName User name
 * @param {string} fallbackCharacterName Character name
 * @param {object} data JSON data
 * @returns {string} Chat data
 */
function importKoboldLiteChat(fallbackUserName, fallbackCharacterName, data) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';
    // SillyBunny: resolve names before the message helper and fall back to the request names when savedsettings omits them.
    const userName = data.savedsettings?.chatname != null ? String(data.savedsettings.chatname) : fallbackUserName;
    const characterName = data.savedsettings?.chatopponent != null
        ? String(data.savedsettings.chatopponent).split('||$||')[0]
        : fallbackCharacterName;

    /** @type {function(string): object} */
    function processKoboldMessage(msg) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date().toISOString(),
            extra: {},
        };
    }

    // Create the header
    const header = {
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    };
    // Format messages
    // SillyBunny: a Kobold Lite file with no list of actions imports as an empty chat instead of throwing.
    const formattedMessages = (Array.isArray(data.actions) ? data.actions : []).map(processKoboldMessage);
    // Add prompt if available
    if (data.prompt) {
        formattedMessages.unshift(processKoboldMessage(data.prompt));
    }
    // Combine header and messages
    const chatData = [header, ...formattedMessages];
    return chatData.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Flattens `msg` and `swipes` data from Chub Chat format.
 * Only changes enough to make it compatible with the standard chat serialization format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {string[]} lines serialised JSONL data
 * @returns {string} Converted data
 */
function flattenChubChat(userName, characterName, lines) {
    function flattenSwipe(swipe) {
        return swipe.message ? swipe.message : swipe;
    }

    function convert(line) {
        const lineData = tryParse(line);
        if (!lineData) return line;

        if (lineData.mes && lineData.mes.message) {
            lineData.mes = lineData?.mes.message;
        }

        if (lineData?.swipes && Array.isArray(lineData.swipes)) {
            lineData.swipes = lineData.swipes.map(swipe => flattenSwipe(swipe));
        }

        return JSON.stringify(lineData);
    }

    return (lines ?? []).map(convert).join('\n');
}

/**
 * Removes stored /inject filters from the metadata header of a JSONL chat file.
 * The injections themselves are kept; an imported chat starts without filters
 * until they are set again by running /inject in this installation.
 * @param {string} data JSONL chat file contents
 * @returns {string} Chat file contents without stored inject filters
 */
export function removeInjectFilters(data) {
    const newlineIndex = data.indexOf('\n');
    const headerLine = newlineIndex === -1 ? data : data.slice(0, newlineIndex);
    const rest = newlineIndex === -1 ? '' : data.slice(newlineIndex);
    const header = tryParse(headerLine);
    const injects = header?.chat_metadata?.script_injects;

    if (!_.isPlainObject(injects)) {
        return data;
    }

    let changed = false;
    for (const inject of Object.values(injects)) {
        if (_.isPlainObject(inject) && Object.hasOwn(inject, 'filter')) {
            delete inject.filter;
            changed = true;
        }
    }

    return changed ? JSON.stringify(header) + rest : data;
}

/**
 * Imports a chat from RisuAI format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Imported chat data
 * @returns {string} Chat data
 */
function importRisuChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.data.message) {
        const isUser = message.role === 'user';
        chat.push({
            name: message.name ?? (isUser ? userName : characterName),
            is_user: isUser,
            send_date: new Date(Number(message.time ?? Date.now())).toISOString(),
            mes: message.data ?? '',
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

// SillyBunny: reads a chat file together with its path and descriptor identity and checks both again afterwards, so a save can tell that the file changed while it was read (ESTALE) and stops before it overwrites newer data.
function readChatFileSnapshot(filePath) {
    let initialPathStats;
    try {
        initialPathStats = fs.lstatSync(filePath, { bigint: true });
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
    if (!initialPathStats.isFile() && !initialPathStats.isSymbolicLink()) {
        throw Object.assign(new Error(`Chat path is not a regular file: ${filePath}`), { code: 'EINVAL' });
    }

    const fileDescriptor = fs.openSync(filePath, 'r');
    try {
        const initialDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        if (!initialDescriptorStats.isFile() || initialDescriptorStats.size > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw Object.assign(new Error(`Chat file cannot be read safely: ${filePath}`), { code: 'EINVAL' });
        }
        const data = Buffer.alloc(Number(initialDescriptorStats.size));
        let offset = 0;
        while (offset < data.byteLength) {
            const bytesRead = fs.readSync(fileDescriptor, data, offset, data.byteLength - offset, offset);
            if (bytesRead === 0) break;
            offset += bytesRead;
        }

        const hash = computeSha256(data);
        const finalDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        const finalPathStats = fs.lstatSync(filePath, { bigint: true });
        const pathChanged = !sameFileIdentity(finalPathStats, initialPathStats);
        const descriptorChanged = finalDescriptorStats.dev !== initialDescriptorStats.dev
            || finalDescriptorStats.ino !== initialDescriptorStats.ino
            || finalDescriptorStats.size !== initialDescriptorStats.size
            || finalDescriptorStats.mtimeNs !== initialDescriptorStats.mtimeNs;
        const ctimeChanged = finalDescriptorStats.ctimeNs !== initialDescriptorStats.ctimeNs;
        const regularPathChangedTarget = initialPathStats.isFile()
            && !sameFileIdentity(initialDescriptorStats, initialPathStats);
        let contentConfirmedAfterCtimeChange = true;
        if (!pathChanged && !descriptorChanged && !regularPathChangedTarget && offset === data.byteLength && ctimeChanged) {
            if (initialPathStats.isSymbolicLink()) {
                // O_NOFOLLOW inside confirmFileContentSync refuses symlinks, so verify the open descriptor and current target.
                let currentTargetStats = null;
                try {
                    currentTargetStats = fs.statSync(filePath, { bigint: true });
                } catch {
                    currentTargetStats = null;
                }
                const verifyData = Buffer.alloc(data.byteLength);
                let verifyOffset = 0;
                while (verifyOffset < verifyData.byteLength) {
                    const bytesRead = fs.readSync(fileDescriptor, verifyData, verifyOffset, verifyData.byteLength - verifyOffset, verifyOffset);
                    if (bytesRead === 0) break;
                    verifyOffset += bytesRead;
                }
                const verifyStats = fs.fstatSync(fileDescriptor, { bigint: true });
                contentConfirmedAfterCtimeChange = currentTargetStats !== null
                    && currentTargetStats.isFile()
                    && statTuplesEqualExceptCtime(extractStatTuple(finalDescriptorStats), extractStatTuple(currentTargetStats))
                    && verifyOffset === verifyData.byteLength
                    && statTuplesEqualExceptCtime(extractStatTuple(finalDescriptorStats), extractStatTuple(verifyStats))
                    && computeSha256(verifyData) === hash;
            } else {
                const confirmed = confirmFileContentSync(filePath, hash);
                contentConfirmedAfterCtimeChange = Boolean(
                    confirmed && statTuplesEqualExceptCtime(extractStatTuple(finalDescriptorStats), confirmed.tuple),
                );
            }
        }
        if (pathChanged || descriptorChanged || regularPathChangedTarget || offset !== data.byteLength || !contentConfirmedAfterCtimeChange) {
            throw Object.assign(new Error(`Chat file changed while it was being read: ${filePath}`), { code: 'ESTALE' });
        }

        return {
            data: data.toString('utf8'),
            rawBuffer: data,
            hash,
            pathStats: initialPathStats,
            descriptorStats: initialDescriptorStats,
        };
    } finally {
        fs.closeSync(fileDescriptor);
    }
}

function assertChatFileSnapshotCurrent(filePath, expectedSnapshot) {
    const currentSnapshot = readChatFileSnapshot(filePath);
    if (!currentSnapshot
        || !sameFileIdentity(currentSnapshot.pathStats, expectedSnapshot.pathStats)
        || currentSnapshot.hash !== expectedSnapshot.hash) {
        throw Object.assign(new Error(`Chat file changed after it was checked: ${filePath}`), { code: 'ESTALE' });
    }
}

// SillyBunny: like upstream's integrity check, a new change time alone does not refuse a save. The content decides then, and also for a tuple that does not prove it.
function assertChatFileStatTupleCurrent(filePath, expectedStatTuple, expectedSha256, { provesContent }) {
    let currentStats;
    try {
        currentStats = fs.lstatSync(filePath, { bigint: true });
    } catch (error) {
        throw Object.assign(new Error(`Chat file changed after it was checked: ${filePath}`, { cause: error }), { code: 'ESTALE' });
    }
    const currentStatTuple = extractStatTuple(currentStats);
    const isCurrent = currentStats.isFile() && !currentStats.isSymbolicLink()
        && ((provesContent && statTuplesEqual(currentStatTuple, expectedStatTuple))
            || (statTuplesEqualExceptCtime(currentStatTuple, expectedStatTuple) && confirmFileContentSync(filePath, expectedSha256)));
    if (!isCurrent) {
        throw Object.assign(new Error(`Chat file changed after it was checked: ${filePath}`), { code: 'ESTALE' });
    }
}

function repairRejectedChatRecoverySnapshot(recoveryTarget, rejectedSnapshotData) {
    runChatRecoveryBestEffort(() => {
        const refreshedSnapshot = seedLatestChatSnapshot(recoveryTarget);
        if (!refreshedSnapshot.seeded) {
            removeLatestChatSnapshotIfMatches(recoveryTarget, rejectedSnapshotData);
        }
    }, 'Failed to reconcile chat recovery after a rejected save.');
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {number} [token_estimate] - The approximate number of tokens in the chat
 * @property {boolean} [is_empty] - Whether the file has no messages, at most the header with the chat details
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {boolean} [match] - Whether the chat matches the search criteria
 * @property {string} [match_message] - The message that completed the match, if a matcher found one
 */

/**
 * Reads the information from a chat file.
 * Uses a bounded stat-tuple cache when no search matcher is supplied, and O(M×F) incremental matching when supplied a fragment matcher.
 * @param {string} pathToFile - Path to the chat file
 * @param {object} additionalData - Additional data to include in the result
 * @param {boolean} withMetadata - Whether to read chat metadata
 * @param {ChatMatchFunction|null} matcher - Optional function to match messages
 * @returns {Promise<ChatInfo>}
 *
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null, previewMessageLimit = 0) {
    try {
        const parsedPath = path.parse(pathToFile);
        const validatedAtNs = currentTimeNs();
        // SillyBunny: bigint stat preserves full 64-bit NTFS inode IDs for ChatInfoCache validation.
        const stats = await fs.promises.stat(pathToFile, { bigint: true });
        const fileSize = Number(stats.size);
        const mtimeMs = typeof stats.mtimeNs === 'bigint'
            ? Number(stats.mtimeNs) / 1_000_000
            : Number(stats.mtimeMs);
        const hasMatcher = (typeof matcher === 'function');
        const previewLimit = Math.max(0, Number(previewMessageLimit) || 0);

        const chatData = {
            match: false,
            file_id: parsedPath.name,
            file_name: parsedPath.base,
            file_size: formatBytes(fileSize),
            chat_items: 0,
            token_estimate: 0,
            is_empty: true,
            mes: '[The chat is empty]',
            last_mes: mtimeMs,
            ...additionalData,
        };

        if (fileSize === 0) {
            return chatData;
        }

        // SillyBunny: reuse stat-verified ChatInfoCache summaries on unsearched scans.
        if (!hasMatcher) {
            const cachedInfo = chatInfoCache.getIfStatMatches(pathToFile, stats, previewLimit);
            if (cachedInfo) {
                chatData.chat_items = cachedInfo.chatItems;
                chatData.token_estimate = cachedInfo.tokenEstimate;
                // A headerless file with one message has zero chat items but is not empty, so the scan's own answer is cached.
                chatData.is_empty = cachedInfo.isEmpty;
                chatData.mes = cachedInfo.mes;
                chatData.last_mes = cachedInfo.lastMes;
                chatData.match = true;
                if (withMetadata && cachedInfo.chatMetadataJson !== null) {
                    chatData.chat_metadata = JSON.parse(cachedInfo.chatMetadataJson);
                }
                if (previewLimit > 0 && cachedInfo.previewMessagesJson !== null) {
                    const cachedPreviews = JSON.parse(cachedInfo.previewMessagesJson);
                    chatData.preview_messages = cachedPreviews.length > previewLimit
                        ? cachedPreviews.slice(-previewLimit)
                        : cachedPreviews;
                }
                return chatData;
            }
        }

        const incrementalMatcher = hasMatcher && typeof matcher[INCREMENTAL_MATCHER_SYMBOL] === 'function'
            ? matcher[INCREMENTAL_MATCHER_SYMBOL]()
            : null;

        const fileStream = fs.createReadStream(pathToFile);
        const rl = readline.createInterface({
            input: fileStream,
            crlfDelay: Infinity,
        });

        return await new Promise((res, rej) => {
            let lastLine;
            let itemCounter = 0;
            let hasAnyMatch = false;
            let matchBuffer = [];
            let messageCharacters = 0;
            let capturedChatMetadata = null;
            const previewMessages = [];

            fileStream.once('error', rej);
            rl.once('error', rej);

            rl.on('line', (line) => {
                const isMessageLine = itemCounter > 0;
                let jsonData = null;

                if (!isMessageLine) {
                    jsonData = tryParse(line);
                    if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                        capturedChatMetadata = jsonData.chat_metadata;
                        if (withMetadata) {
                            chatData.chat_metadata = jsonData.chat_metadata;
                        }
                    }
                }
                if (isMessageLine) {
                    jsonData = tryParse(line);
                    if (jsonData) {
                        // SillyBunny: nothing catches a throw in this event, and converting some objects to a string throws, so only string text counts.
                        const messageText = typeof jsonData.mes === 'string' ? jsonData.mes : '';
                        messageCharacters += messageText.length;

                        // Skip matching if any match was already found
                        if (hasMatcher && !hasAnyMatch) {
                            if (incrementalMatcher) {
                                if (incrementalMatcher(messageText)) {
                                    hasAnyMatch = true;
                                    chatData.match_message = messageText;
                                }
                            } else {
                                matchBuffer.push(messageText);
                                if (matcher(matchBuffer)) {
                                    hasAnyMatch = true;
                                    chatData.match_message = messageText;
                                    matchBuffer = [];
                                }
                            }
                        }

                        if (previewLimit > 0) {
                            previewMessages.push(jsonData);
                            if (previewMessages.length > previewLimit) {
                                previewMessages.shift();
                            }
                        }
                    }
                }
                itemCounter++;
                lastLine = line;
            });
            rl.on('close', () => {
                if (!lastLine) {
                    res(chatData);
                    return;
                }

                const jsonData = tryParse(lastLine);
                if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                    chatData.chat_items = (itemCounter - 1);
                    // SillyBunny: expose a cheap chat length indicator for chat selectors.
                    chatData.token_estimate = Math.round(messageCharacters / 4);
                    // A single line is the header, unless it is a message from a file without one.
                    chatData.is_empty = itemCounter === 1 && jsonData.mes === undefined;
                    chatData.mes = chatData.is_empty ? chatData.mes : (jsonData.mes || '[The message is empty]');
                    chatData.last_mes = jsonData.send_date || new Date(Math.round(mtimeMs)).toISOString();
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    if (previewLimit > 0) {
                        chatData.preview_messages = previewMessages;
                    }

                    const existingCached = chatInfoCache.getIfStatMatches(pathToFile, stats, 0);
                    if (!existingCached || previewLimit >= existingCached.previewLimitCached) {
                        chatInfoCache.set(pathToFile, stats, {
                            chatItems: chatData.chat_items,
                            tokenEstimate: chatData.token_estimate,
                            isEmpty: chatData.is_empty,
                            mes: chatData.mes,
                            lastMes: chatData.last_mes,
                            chatMetadataJson: capturedChatMetadata !== null ? JSON.stringify(capturedChatMetadata) : null,
                            previewLimitCached: previewLimit,
                            previewMessagesJson: previewLimit > 0 ? JSON.stringify(previewMessages) : null,
                        }, validatedAtNs);
                    }

                    res(chatData);
                } else {
                    console.warn('Found an invalid or corrupted last line in a chat file:', pathToFile);
                    chatData.chat_items = Math.max(itemCounter - 2, 0);
                    chatData.token_estimate = Math.round(messageCharacters / 4);
                    chatData.is_empty = false;
                    chatData.mes = '[The message is empty]';
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    if (previewLimit > 0) {
                        chatData.preview_messages = previewMessages;
                    }
                    res(chatData);
                }
            });
        });
    } catch (error) {
        if (error?.code === 'ENOENT') {
            console.warn('Chat file was deleted while it was being scanned:', pathToFile);
            return { match: false };
        }
        console.error('Failed to read chat info:', pathToFile, error);
        return {};
    }
}

export async function getListableGroupChatInfo(chatFilePath, id) {
    const chatInfo = await getChatInfo(chatFilePath);
    const fileName = String(chatInfo?.file_name ?? '').trim();

    if (fileName) {
        return chatInfo;
    }

    const fallbackFileName = sanitize(`${id}.jsonl`);
    const fallbackFileId = path.parse(fallbackFileName).name;
    const normalizedChatInfo = chatInfo && typeof chatInfo === 'object' ? chatInfo : {};

    // SillyBunny: keep corrupted group chats visible so chat selectors do not enter empty-list retry storms.
    return {
        ...normalizedChatInfo,
        file_id: String(normalizedChatInfo.file_id ?? '').trim() || fallbackFileId,
        file_name: fallbackFileName,
    };
}

// SillyBunny: group files keep chat IDs as clients send them, so a joined chat path must stay inside the group chats folder.
/**
 * Joins a chat ID from a group's chat list into the path of its chat file.
 * @param {string} groupChatsDirectory Group chats folder
 * @param {unknown} chatId Chat ID from a group's chat list
 * @returns {string|null} Path of the chat file, or null when the ID names no file inside the group chats folder
 */
export function getGroupChatPath(groupChatsDirectory, chatId) {
    if (typeof chatId !== 'string' && typeof chatId !== 'number') {
        return null;
    }

    const chatFilePath = path.join(groupChatsDirectory, `${chatId}.jsonl`);
    return isPathUnderParent(groupChatsDirectory, chatFilePath) ? chatFilePath : null;
}

// SillyBunny: require a direct child directory of chatsRoot so dot segments and ..png or ...png cannot target chatsRoot or its parent.
/**
 * Resolves a character avatar name to its strict direct child directory under the user chats directory.
 * @param {string} chatsRoot User chats directory
 * @param {unknown} avatarUrl Character avatar name from the request
 * @returns {{ characterName: string, directoryPath: string } | null} Resolved folder details, or null when invalid
 */
function resolveCharacterChatsDirectory(chatsRoot, avatarUrl) {
    // SillyBunny: a backslash is an ordinary name character off Windows, so a card file that holds one keeps its chats folder, as upstream's validator allows.
    if (typeof avatarUrl !== 'string' || !avatarUrl || avatarUrl.includes('\0') || hasPathSeparator(avatarUrl)) {
        return null;
    }

    // SillyBunny: strip the first lower-case .png occurrence, as upstream does, so dotted card names such as Dr.PNG Special.png keep their chat folder.
    const characterName = avatarUrl.replace('.png', '');
    if (!characterName || characterName === '.' || characterName === '..' || path.basename(characterName) !== characterName) {
        return null;
    }

    const resolvedRoot = path.resolve(chatsRoot);
    const directoryPath = path.resolve(resolvedRoot, characterName);
    if (!isPathUnderParent(resolvedRoot, directoryPath) || directoryPath === resolvedRoot || path.dirname(directoryPath) !== resolvedRoot) {
        return null;
    }

    return { characterName, directoryPath };
}

// SillyBunny: validate group chat IDs before appending .jsonl so Windows device names, dot segments, and non-strings answer 400.
/**
 * Resolves a group chat ID from a request to a direct child JSONL file under the group chats folder.
 * @param {string} groupChatsRoot User group chats directory
 * @param {unknown} rawId Group chat ID from the request
 * @returns {{ id: string, chatFileName: string, chatFilePath: string } | null} Resolved file details, or null when invalid
 */
function resolveGroupChatFile(groupChatsRoot, rawId) {
    if (typeof rawId !== 'string' || !rawId) {
        return null;
    }

    const sanitizedBase = sanitize(rawId);
    const chatFileName = sanitize(`${rawId}.jsonl`);
    if (!sanitizedBase || !chatFileName || chatFileName === '.jsonl') {
        return null;
    }

    const resolvedRoot = path.resolve(groupChatsRoot);
    const chatFilePath = path.resolve(resolvedRoot, chatFileName);
    if (!isPathUnderParent(resolvedRoot, chatFilePath) || path.dirname(chatFilePath) !== resolvedRoot) {
        return null;
    }

    return { id: rawId, chatFileName, chatFilePath };
}

export const router = express.Router();

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error
// SillyBunny: the three save errors are exported so that the conversation store can tell a refused save from a failed one.
export class IntegrityMismatchError extends Error {
    constructor(...params) {
        // Pass remaining arguments (including vendor specific ones) to parent constructor
        super(...params);
        // Maintains proper stack trace for where our error was thrown (non-standard)
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, IntegrityMismatchError);
        }
        this.date = new Date();
    }
}

export class InvalidChatDataError extends Error {
    constructor(...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, InvalidChatDataError);
        }
        this.date = new Date();
    }
}

// SillyBunny: a save that would destroy an existing chat is rejected unless the client forces it.
export class DestructiveChatSaveError extends Error {
    constructor(reason, ...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, DestructiveChatSaveError);
        }
        this.reason = reason;
        this.date = new Date();
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidChatSavePayload(chatData) {
    return Array.isArray(chatData)
        && chatData.length > 0
        && isPlainObject(chatData[0])
        && isPlainObject(chatData[0].chat_metadata)
        && chatData.every(isPlainObject);
}

function createChatRecoveryTarget(request, isGroup, fileName) {
    if (isGroup) {
        return createGroupChatTarget({
            groupChatsDirectory: request.user.directories.groupChats,
            backupDirectory: request.user.directories.backups,
            filename: fileName,
            maxRecoveryStates: maxTotalChatBackups,
        });
    }

    return createCharacterChatTarget({
        chatsDirectory: request.user.directories.chats,
        backupDirectory: request.user.directories.backups,
        // SillyBunny: strip the first lower-case .png occurrence so recovery targets match resolveCharacterChatsDirectory for dotted card names.
        owner: String(request.body.avatar_url).replace('.png', ''),
        filename: fileName,
        maxRecoveryStates: maxTotalChatBackups,
    });
}

/** SillyBunny: loads a chat, and tells the user when its recovery copy cannot be written. */
const loadChatOf = (handle, target) => loadActiveChatWithRecoveryAsync(target, { onSnapshot: succeeded => reportAutomaticBackup(handle, 'chat-recovery', succeeded) });

async function sendChatLoadResponse(response, target, { allowCreate = false, allowMissing = false } = {}) {
    // SillyBunny: serialize slow-path recovery with active writers through the async lock and never let malformed JSONL fall through.
    const result = isBackupEnabled
        ? await loadChatOf(response.req.user.profile.handle, target)
        : readChatJsonlStrict(target.activePath);

    if (result.status === 'ok') {
        if (result.recovered) {
            console.warn(`Recovered chat file from its latest valid snapshot: ${target.activePath}`);
            response.set(CHAT_RECOVERED_HEADER, 'true'); // SillyBunny: the page that asked tells the user.
        }
        // SillyBunny: stream validated raw JSONL rows directly as a JSON array when no header fixup is needed.
        const rawRows = result[CHAT_RAW_ROWS_SYMBOL];
        const headerFixedUp = result[CHAT_HEADER_FIXED_UP_SYMBOL] === true;
        if (!headerFixedUp && Array.isArray(rawRows) && rawRows.length > 0) {
            return response.type('application/json').send(`[${rawRows.join(',')}]`);
        }
        return response.send(result.records);
    }

    // SillyBunny: a missing chat opens empty only when no snapshot could restore it, because the greetings that fill an empty
    // chat are saved over the snapshot. Without backups there are no snapshots.
    const nothingToRestore = !isBackupEnabled || result.recoveryReason === 'no-snapshot' || result.recoveryReason === 'tombstoned';
    if (result.status === 'missing' && (allowCreate || (allowMissing && nothingToRestore))) {
        return response.send([]);
    }

    const status = result.status === 'missing' ? 404 : 422;
    return response.status(status).send({ error: result.status });
}

/**
 * Tries to save the chat data to a file, performing an integrity check if required.
 * @param {Array} chatData The chat array to save.
 * @param {string} filePath Target file path for the data.
 * @param {boolean} skipIntegrityCheck If undefined, the chat's integrity will not be checked.
 * @param {string} handle The users handle, passed to getBackupFunction.
 * @param {string} cardName Passed to backupChat.
 * @param {string} backupDirectory Passed to backupChat.
 * @param {object} [options] Additional save options.
 * @param {boolean} [options.deferBackup] Skip the regular chat backup for this save.
 * @param {object} [options.recoveryTarget] Exact chat recovery target.
 * @param {boolean} [options.allowShrink] The client is deliberately removing messages, so allow a smaller chat.
 * @param {boolean} [options.persistDerivedMetadata] Persist metadata normally ignored during load-only saves.
 * @param {string} [options.integrity] Integrity slug to write instead of a fresh one; only for restoring a chat's exact earlier state.
 * @param {boolean} [options.createDirectory=true] Create the target chat folder when missing; pass false when a deleted parent must not be recreated.
 * @param {() => void} [options.beforeSave] Runs once the save holds the lock, before it writes; a throw refuses the save. A caller that checked a precondition before awaiting the lock checks it again here.
 * @param {boolean} [options.isNewChat] The client just started this chat, so it must not replace a chat that has messages.
 */
export async function trySaveChat(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory, options = {}) {
    if (!isValidChatSavePayload(chatData)) {
        throw new InvalidChatDataError('Invalid chat save payload. Expected a non-empty chat array with a metadata header.');
    }

    // SillyBunny: serialize concurrent saves with a non-blocking async lock so lock contention does not block the event loop.
    return await withChatFileLockAsync(
        filePath,
        () => {
            const clearLockOwner = registerChatLockOwner(filePath);
            try {
                options.beforeSave?.();
                return trySaveChatLocked(chatData, filePath, skipIntegrityCheck, handle, cardName, backupDirectory, options);
            } finally {
                clearLockOwner();
            }
        },
        { createDirectory: options.createDirectory !== false },
    );
}

function trySaveChatLocked(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory, { deferBackup = false, deferSequenceId = undefined, recoveryTarget = null, allowShrink = false, persistDerivedMetadata = false, integrity = '', isNewChat = false } = {}) {
    const doIntegrityCheck = (checkIntegrity && !skipIntegrityCheck);
    const incomingIntegrity = chatData?.[0]?.chat_metadata?.integrity;
    const chatIntegritySlug = doIntegrityCheck && typeof incomingIntegrity === 'string' ? incomingIntegrity : '';
    const ignoreDerivedMetadata = !persistDerivedMetadata;

    // SillyBunny: set when the payload represents the same loaded chat apart from the rotating
    // integrity slug and the discarded outer header envelope. The save then keeps the exact bytes
    // already on disk, so the recovery snapshot and regular backup mirror the authoritative file.
    let unchangedChatData = null;
    let unchangedIntegrity;
    let backupDecision = null;
    let preserveFileIdentity = false;
    let replaceFileOnly = false;
    let expectedFileIdentity;
    let expectedFileHash;
    let currentSnapshot = null;
    let cachedEntry = null;
    let existingFile = false;
    let currentStatTuple = null;
    let currentSha256 = null;
    let diskLines = null;
    let diskSplit = null;
    let diskRawText = null;
    let diskValidated = false;
    let diskParsedHeader = null;
    let snapshotStartedAtNs = null;

    try {
        if (recoverFileWriteSync(filePath)) {
            chatStateCache.invalidate(filePath);
        }
        existingFile = fs.existsSync(filePath);
        if (existingFile) {
            // SillyBunny: reuse validated ChatStateCache entry on exact 5-field regular-file stat match.
            const pathStats = fs.lstatSync(filePath, { bigint: true });
            if (pathStats.isFile() && !pathStats.isSymbolicLink()) {
                cachedEntry = chatStateCache.getIfStatMatches(filePath, pathStats);
            }
            if (cachedEntry) {
                preserveFileIdentity = pathStats.isFile() && pathStats.nlink === 1n;
                replaceFileOnly = !preserveFileIdentity;
                const resolvedDev = cachedEntry.dev || pathStats.dev;
                expectedFileIdentity = { dev: resolvedDev, ino: pathStats.ino };
                expectedFileHash = cachedEntry.sha256;
                currentSha256 = cachedEntry.sha256;
                const pathTuple = extractStatTuple(pathStats);
                currentStatTuple = pathTuple
                    ? withValidationTime({ ...pathTuple, dev: resolvedDev }, cachedEntry.validatedAtNs)
                    : null;
                diskLines = cachedEntry.lines;
                diskParsedHeader = cachedEntry.header;
                diskValidated = true;
            } else {
                // SillyBunny: taken before the read, because a write that lands during the read can keep the timestamps the read ends with.
                snapshotStartedAtNs = currentTimeNs();
                currentSnapshot = readChatFileSnapshot(filePath);
            }
        } else {
            chatStateCache.invalidate(filePath);
        }
    } catch (error) {
        chatStateCache.invalidate(filePath);
        if (error?.code === 'ESTALE') {
            throw new IntegrityMismatchError(`Chat changed while it was being checked: "${filePath}".`, { cause: error });
        }
        if (!skipIntegrityCheck) {
            throw new DestructiveChatSaveError('unreadable', `Refused a chat save for "${cardName}": the existing chat file could not be read, so it cannot be backed up before being replaced.`);
        }
        existingFile = fs.existsSync(filePath);
    }

    let incomingHeaderLine = null;
    let incomingHeaderParsed = null;
    let incomingMessageLines = null;

    const getIncomingHeaderLine = () => {
        if (incomingHeaderLine === null) {
            incomingHeaderLine = JSON.stringify(chatData[0]);
        }
        return incomingHeaderLine;
    };

    const getIncomingHeaderParsed = () => {
        if (incomingHeaderParsed === null) {
            incomingHeaderParsed = JSON.parse(getIncomingHeaderLine());
        }
        return incomingHeaderParsed;
    };

    const getIncomingMessageLines = () => {
        if (incomingMessageLines === null) {
            incomingMessageLines = new Array(chatData.length - 1);
            for (let index = 1; index < chatData.length; index++) {
                incomingMessageLines[index - 1] = JSON.stringify(chatData[index]);
            }
        }
        return incomingMessageLines;
    };

    const getCurrentRawText = () => {
        if (diskRawText === null && cachedEntry) {
            diskRawText = getEntryRawText(cachedEntry);
        }
        return diskRawText;
    };

    if (existingFile) {
        if (currentSnapshot) {
            const activeFileStats = currentSnapshot.pathStats;
            const descriptorMatchesPath = activeFileStats.isFile()
                && !activeFileStats.isSymbolicLink()
                && sameFileIdentity(currentSnapshot.descriptorStats, activeFileStats);
            preserveFileIdentity = activeFileStats.isFile() && activeFileStats.nlink === 1n && descriptorMatchesPath;
            replaceFileOnly = !preserveFileIdentity;
            expectedFileIdentity = {
                dev: (descriptorMatchesPath && currentSnapshot.descriptorStats.dev) || activeFileStats.dev,
                ino: activeFileStats.ino,
            };
            expectedFileHash = currentSnapshot.hash;
            currentSha256 = currentSnapshot.hash;
            currentStatTuple = descriptorMatchesPath
                ? withValidationTime(extractStatTuple(currentSnapshot.descriptorStats), snapshotStartedAtNs)
                : null;
            diskRawText = currentSnapshot.data;
            diskSplit = diskRawText ? splitChatLinesForComparison(diskRawText) : { lines: [], hasBom: false, isCanonical: true };
            diskLines = diskSplit.lines;
        } else if (!cachedEntry) {
            const activeFileStats = fs.lstatSync(filePath, { bigint: true });
            replaceFileOnly = true;
            expectedFileIdentity = { dev: activeFileStats.dev, ino: activeFileStats.ino };
        }

        // An existing chat that cannot be read can be neither checked nor backed up, so never overwrite it blind.
        if (!cachedEntry && !currentSnapshot && !skipIntegrityCheck) {
            throw new DestructiveChatSaveError('unreadable', `Refused a chat save for "${cardName}": the existing chat file could not be read, so it cannot be backed up before being replaced.`);
        }

        const hasExistingNonEmptyData = Boolean(cachedEntry || (diskRawText !== null && diskRawText.length > 0));
        let existingIntegrity = '';
        let destructiveReason = '';
        const existingLineCount = hasExistingNonEmptyData ? diskLines.length : 0;

        if (hasExistingNonEmptyData) {
            if (doIntegrityCheck && isNewChat && existingLineCount > 1) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". A new chat would replace an existing chat.`);
            }

            // Parse only row 0 on cache miss; cache hits already hold parsed row 0.
            let integrityHeader;
            if (cachedEntry) {
                integrityHeader = cachedEntry.header;
            } else {
                const headerLine = diskLines[0] ?? '';
                integrityHeader = tryParse(headerLine.replace(/^\uFEFF/, ''));
            }

            if (doIntegrityCheck && !isPlainObject(integrityHeader)) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}": the existing header is unparseable and requires explicit overwrite confirmation.`);
            }

            const rawDiskIntegrity = integrityHeader?.chat_metadata?.integrity;
            existingIntegrity = typeof rawDiskIntegrity === 'string' && rawDiskIntegrity ? rawDiskIntegrity : '';
            destructiveReason = getDestructiveChatSaveReasonByCount(chatData.length, existingLineCount);

            // SillyBunny: classify a history-destroying save before the integrity check, so the client is
            // told what is actually wrong with it. A client that lost its slug and a client sending an
            // unloaded chat both fail the slug comparison, but only the second is destructive, and
            // reporting it as a slug mismatch sends the client into a reload loop it cannot resolve:
            // reloading never repopulates the chat it failed to send.
            // Reject before the pre-write ring runs, so a rejected save cannot evict the last good state.
            // Deliberate message deletion sets allowShrink, which is not the same confirmation as an integrity overwrite.
            if (destructiveReason && !skipIntegrityCheck && !allowShrink) {
                throw new DestructiveChatSaveError(destructiveReason, `Refused a destructive chat save for "${cardName}" (${destructiveReason}): incoming payload has ${chatData.length} JSONL rows, existing file has ${existingLineCount} rows.`);
            }

            // SillyBunny: the slug rotates on every save and only reaches the client in the response
            // body, so a dropped response leaves a remote client holding the previous slug forever.
            // Accept that retry when it merely appends to what is on disk, because a superset save
            // cannot lose history; a genuinely divergent save still fails the check.
            if (doIntegrityCheck && existingIntegrity && existingIntegrity !== chatIntegritySlug) {
                const canExtend = chatData.length >= existingLineCount && isChatSaveExtensionFast(
                    {
                        lines: [getIncomingHeaderLine(), ...getIncomingMessageLines()],
                        header: getIncomingHeaderParsed(),
                        validated: true,
                    },
                    {
                        lines: diskLines,
                        header: cachedEntry ? cachedEntry.header : null,
                        validated: diskValidated,
                        rawText: diskRawText ?? undefined,
                        getRawText: getCurrentRawText,
                    },
                    { ignoreDerivedMetadata },
                );
                if (!canExtend) {
                    throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The expected integrity slug was "${chatIntegritySlug}".`);
                }
            }

            // SillyBunny: compare parsed records because loading canonicalizes legacy JSONL formatting.
            // Replacing equivalent content through atomic temp-and-rename would swap the file identity
            // for no gain. Legacy chats remain slugless until their first genuine content change.
            backupDecision = getDeferredPreWriteBackupDecision({
                filePath,
                deferBackup,
                deferSequenceId,
            });

            let isUnchanged = false;
            if (chatData.length === existingLineCount) {
                const inHeaderNorm = normalizeChatHeaderForComparison(getIncomingHeaderParsed(), { ignoreDerivedMetadata });
                const diskHeaderForCompare = cachedEntry ? cachedEntry.header : parseStrictPlainJsonObject(diskLines[0] ?? '');
                const diskHeaderNorm = diskHeaderForCompare
                    ? normalizeChatHeaderForComparison(diskHeaderForCompare, { ignoreDerivedMetadata })
                    : null;
                if (inHeaderNorm && diskHeaderNorm && isDeepStrictEqual(inHeaderNorm, diskHeaderNorm)) {
                    isUnchanged = isSameChatSaveContentFast(
                        {
                            lines: [getIncomingHeaderLine(), ...getIncomingMessageLines()],
                            header: getIncomingHeaderParsed(),
                            validated: true,
                        },
                        {
                            lines: diskLines,
                            header: diskHeaderForCompare,
                            validated: diskValidated,
                        },
                        { ignoreDerivedMetadata },
                    );
                    if (isUnchanged) {
                        diskParsedHeader = diskHeaderForCompare;
                        // SillyBunny: only trust raw disk bytes on cache miss when they pass strict UTF-8 validation.
                        if (cachedEntry || (currentSnapshot?.rawBuffer && isValidUtf8Buffer(currentSnapshot.rawBuffer))) {
                            diskValidated = true;
                        }
                    }
                }
            }

            if (isUnchanged) {
                unchangedChatData = getCurrentRawText();
                unchangedIntegrity = existingIntegrity;
            } else {
                if (backupDecision.shouldCreateBackup) {
                    const prewriteHardLinkContext = (isBackupEnabled && recoveryTarget && cachedEntry?.latestEqualsActive && cachedEntry?.latestTuple)
                        ? {
                            latestPath: getChatRecoveryPaths(recoveryTarget).latestPath,
                            latestTuple: cachedEntry.latestTuple,
                            latestSha: cachedEntry.latestSha,
                        }
                        : null;
                    const prewriteResult = backupChatPreWrite(backupDirectory, cardName, getCurrentRawText, handle, {
                        enabled: isBackupEnabled,
                        backupKey: getBackupKey(cardName),
                        maxTotalBackups: maxTotalChatBackups,
                        normalizedHash: cachedEntry?.normalizedBackupHash ?? undefined,
                        byteLength: currentStatTuple ? Number(currentStatTuple.size) : undefined,
                        hardLinkContext: prewriteHardLinkContext,
                    });
                    // SillyBunny: fs.linkSync updates ctimeNs (and utimesSync may update mtimeNs) on the shared inode.
                    if ((prewriteResult?.linked || prewriteResult?.bumpedSourceMtime) && cachedEntry) {
                        chatStateCache.update(filePath, { latestTuple: prewriteResult.writtenTuple ?? null });
                        cachedEntry = chatStateCache.get(filePath);
                    }
                } else {
                    logBackupEvent('chat-backup-skipped', {
                        type: 'pre-write',
                        handle,
                        chat: cardName,
                        reason: backupDecision.closeSequence ? 'deferred-closed' : 'deferred-intermediate',
                    });
                }

                if (destructiveReason) {
                    console.warn(`Forced destructive chat save for "${cardName}" (${destructiveReason}): incoming payload has ${chatData.length} JSONL rows, existing file has ${existingLineCount} rows.`);
                }

                if (skipIntegrityCheck) {
                    backupChat(backupDirectory, cardName, getCurrentRawText(), CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX, handle);
                }
            }
        }
    }

    // Generate nextIntegrity and assemble JSONL only after rejection & unchanged checks pass.
    let nextIntegrity;
    let nextHeaderObj = null;
    let nextLines = null;
    let jsonlData = null;
    let jsonlBuffer = null;
    let nextSha256 = null;
    let nextNormalizedBackupHash = null;

    if (unchangedChatData === null) {
        // SillyBunny: taking back a server-written reply restores the chat's earlier slug, so the save of the page that claimed it still passes.
        nextIntegrity = typeof integrity === 'string' && integrity ? integrity : uuidv4();
        nextHeaderObj = {
            ...chatData[0],
            chat_metadata: { ...(chatData[0]?.chat_metadata || {}), integrity: nextIntegrity },
        };
        const nextHeaderLine = JSON.stringify(nextHeaderObj);
        const messageLines = getIncomingMessageLines();
        nextLines = [nextHeaderLine, ...messageLines];
        jsonlData = nextLines.join('\n');
        jsonlBuffer = Buffer.from(jsonlData, 'utf8');
        nextSha256 = computeSha256(jsonlBuffer);
        nextNormalizedBackupHash = computeNormalizedBackupHashFromLines(nextHeaderObj, messageLines);
    }

    const persistedChatData = unchangedChatData ?? jsonlData;
    const persistedBuffer = unchangedChatData !== null
        ? (currentSnapshot?.rawBuffer ?? (cachedEntry ? getEntryRawBuffer(cachedEntry) : Buffer.from(unchangedChatData, 'utf8')))
        : jsonlBuffer;
    const persistedSha256 = unchangedChatData !== null ? currentSha256 : nextSha256;
    const persistedNormalizedBackupHash = unchangedChatData !== null
        ? (cachedEntry?.normalizedBackupHash ?? computeNormalizedBackupHash(unchangedChatData))
        : nextNormalizedBackupHash;

    const savedChatSizeDetails = getSerializedBackupSizeDetails(persistedBuffer, persistedBuffer.byteLength);
    logBackupEvent('chat-save', {
        handle,
        chat: cardName,
        rows: Array.isArray(chatData) ? chatData.length : undefined,
        force: Boolean(skipIntegrityCheck),
        deferBackup: Boolean(deferBackup),
        ...savedChatSizeDetails,
    });

    // SillyBunny: the regular backup still runs for an unchanged save. An agent run defers every
    // backup and closes with one non-deferred save, which can land unchanged; skipping it there would
    // leave the whole run without a backup. checkDuplicateChatBackup collapses the steady state.
    let hasRecoverySnapshot = false;
    let latestSnapshotTuple = cachedEntry?.latestTuple ?? null;
    let latestSnapshotSha = cachedEntry?.latestSha ?? null;

    if (isBackupEnabled && recoveryTarget) {
        // SillyBunny: exact snapshots are immediate and are not subject to history backup throttling.
        // Destructive payloads are rejected above, so this cannot mirror a chat-destroying write.
        try {
            const canUseTrustedSnapshot = unchangedChatData === null || diskValidated;
            let snapshot;
            if (canUseTrustedSnapshot) {
                snapshot = writeLatestChatSnapshotTrusted(recoveryTarget, persistedBuffer, {
                    dataSha: persistedSha256,
                    cachedLatestTuple: latestSnapshotTuple,
                    cachedLatestSha: latestSnapshotSha,
                });
                latestSnapshotTuple = snapshot.latestTuple;
                latestSnapshotSha = snapshot.latestSha;
            } else {
                snapshot = writeLatestChatSnapshot(recoveryTarget, persistedChatData);
            }
            hasRecoverySnapshot = snapshot.stored === true;
            reportAutomaticBackup(handle, 'chat-recovery', true);
            maybeInjectChatIoFault('after_latest_snapshot');
        } catch (error) {
            reportAutomaticBackup(handle, 'chat-recovery', false);
            // Recovery storage is supplementary and must not prevent the active chat save.
            console.warn('Failed to write the exact chat recovery snapshot; continuing with the active chat save.', error);
        }
    }

    // SillyBunny: a tuple that an external same-size write could have left unchanged (see `isStatTupleRacy`) proves
    // nothing about the bytes on disk, so the checks below fall back to comparing content for it.
    const settledStatTuple = (currentStatTuple && isReliablePathStatTuple(currentStatTuple) && !isStatTupleRacy(currentStatTuple))
        ? currentStatTuple
        : null;

    if (unchangedChatData !== null && (currentStatTuple || currentSnapshot)) {
        try {
            if (currentSnapshot && !settledStatTuple) {
                assertChatFileSnapshotCurrent(filePath, currentSnapshot);
            } else {
                assertChatFileStatTupleCurrent(filePath, currentStatTuple, currentSha256, { provesContent: Boolean(settledStatTuple) });
            }
        } catch (error) {
            chatStateCache.invalidate(filePath);
            if (hasRecoverySnapshot && recoveryTarget) {
                repairRejectedChatRecoverySnapshot(recoveryTarget, persistedChatData);
            }
            throw new IntegrityMismatchError(`Chat changed after it was checked: "${filePath}".`, { cause: error });
        }
    }

    if (unchangedChatData === null) {
        let postWriteStatTuple = null;
        try {
            // SillyBunny: when a durable redo snapshot exists, write in place with Barriers #1 to #3.
            if (preserveFileIdentity && hasRecoverySnapshot) {
                postWriteStatTuple = writeChatFileInPlaceFast(filePath, jsonlBuffer, {
                    expectedFileIdentity,
                    expectedFileHash,
                    expectedStatTuple: settledStatTuple,
                    getRollbackBuffer: () => {
                        if (currentSnapshot?.rawBuffer) {
                            return currentSnapshot.rawBuffer;
                        }
                        if (cachedEntry) {
                            return getEntryRawBuffer(cachedEntry);
                        }
                        return Buffer.from(diskRawText ?? '', 'utf8');
                    },
                });
            } else {
                tryWriteFileSync(filePath, jsonlData, 'utf8', {
                    preserveFileIdentity,
                    expectedFileIdentity,
                    expectedFileHash,
                    expectedFileAbsent: !existingFile,
                    invalidateBeforeWrite: false,
                    replaceFileOnly,
                    durable: !existingFile,
                });
                try {
                    const postStats = fs.lstatSync(filePath, { bigint: true });
                    if (postStats.isFile() && !postStats.isSymbolicLink()) {
                        postWriteStatTuple = withValidationTime(extractStatTuple(postStats));
                    }
                } catch {
                    postWriteStatTuple = null;
                }
            }
        } catch (error) {
            chatStateCache.invalidate(filePath);
            chatInfoCache.invalidate(filePath);
            if (['EMLINK', 'ESTALE'].includes(error?.code)) {
                // SillyBunny: keep .latest.jsonl when the active file was already mutated and not restored, because it is the only intact recovery copy.
                if (hasRecoverySnapshot && recoveryTarget && !error?.targetMutated) {
                    repairRejectedChatRecoverySnapshot(recoveryTarget, persistedChatData);
                }
                throw new IntegrityMismatchError(`Chat changed after it was checked: "${filePath}".`, { cause: error });
            }
            throw error;
        }

        chatInfoCache.invalidate(filePath);
        if (postWriteStatTuple && isReliablePathStatTuple(postWriteStatTuple)) {
            chatStateCache.set(filePath, {
                ...postWriteStatTuple,
                sha256: nextSha256,
                lines: nextLines,
                header: nextHeaderObj,
                headerFixedUp: false,
                isCanonical: true,
                rawBuffer: null,
                latestTuple: latestSnapshotTuple,
                latestSha: latestSnapshotSha,
                latestEqualsActive: hasRecoverySnapshot,
                normalizedBackupHash: nextNormalizedBackupHash,
            });
        } else {
            chatStateCache.invalidate(filePath);
        }

        logBackupEvent('chat-save-written', {
            handle,
            chat: cardName,
            mode: preserveFileIdentity ? 'in-place' : replaceFileOnly ? 'replace' : 'atomic',
            ...savedChatSizeDetails,
        });
    } else {
        if (cachedEntry) {
            chatStateCache.update(filePath, {
                latestTuple: latestSnapshotTuple,
                latestSha: latestSnapshotSha,
                latestEqualsActive: hasRecoverySnapshot || cachedEntry.latestEqualsActive,
                normalizedBackupHash: persistedNormalizedBackupHash,
            });
        } else if (currentStatTuple && isReliablePathStatTuple(currentStatTuple) && diskValidated && diskParsedHeader) {
            const isCanonical = diskSplit?.isCanonical === true;
            chatStateCache.set(filePath, {
                ...currentStatTuple,
                sha256: currentSha256,
                lines: diskLines,
                header: diskParsedHeader,
                headerFixedUp: !isPlainObject(diskParsedHeader.chat_metadata),
                isCanonical,
                rawBuffer: isCanonical ? null : (currentSnapshot?.rawBuffer ?? Buffer.from(unchangedChatData, 'utf8')),
                latestTuple: latestSnapshotTuple,
                latestSha: latestSnapshotSha,
                latestEqualsActive: hasRecoverySnapshot,
                normalizedBackupHash: persistedNormalizedBackupHash,
            });
        }
        logBackupEvent('chat-save-skipped', { handle, chat: cardName, reason: 'unchanged', force: Boolean(skipIntegrityCheck), ...savedChatSizeDetails });
    }
    backupDecision?.commit({ wroteChanges: unchangedChatData === null });
    if (!deferBackup) {
        getBackupFunction(handle, cardName)(backupDirectory, cardName, persistedChatData, CHAT_BACKUPS_PREFIX, handle, {
            normalizedHash: persistedNormalizedBackupHash,
        });
    } else {
        logBackupEvent('chat-backup-skipped', { type: 'regular', handle, chat: cardName, reason: 'deferred', ...savedChatSizeDetails });
    }
    return { integrity: unchangedIntegrity ?? nextIntegrity };
}

/**
 * SillyBunny: read-modify-write of a chat on the server's own behalf, with the same locking,
 * integrity, backup and recovery handling as a browser save. The save is checked against the slug
 * that was read, so a browser save landing in between turns this into a conflict, not an overwrite.
 * @param {{ profile: { handle: string }, directories: import('../users.js').UserDirectoryList }} user Request user
 * @param {{ avatarUrl?: string|null, groupChatId?: string|null, fileName?: string, conversationChat?: { conversationId: string, chatId: string }|null }} target Character chat (avatar + file name), group chat id, or a chat of a conversation
 * @param {(records: object[]) => ({ records: object[], integrity?: string, allowShrink?: boolean }|null)} update Receives the parsed file, header first; returns the records to save (when restoring an earlier state, also the slug that state had and whether it may be shorter), or null to leave the file alone
 * @returns {Promise<{ status: 'saved', integrity: string, previousIntegrity: string } | { status: 'unchanged'|'missing'|'conflict', reason?: string }>}
 */
export async function updateChatRecords(user, { avatarUrl = null, groupChatId = null, fileName = '', conversationChat = null }, update) {
    // SillyBunny: a chat of a conversation lives under conversations/<id>/chats/, so its location and its recovery target come from the conversation paths module.
    if (conversationChat) {
        const conversationTarget = resolveConversationChatTarget(user.directories, conversationChat, maxTotalChatBackups);
        return conversationTarget ? updateChatRecordsAt(user, conversationTarget, update) : { status: 'missing', reason: 'invalid-target' };
    }
    const isGroup = groupChatId !== null;
    let cardName;
    let chatFileName;
    let rootDirectory;
    let filePath;
    if (isGroup) {
        const groupChat = resolveGroupChatFile(user.directories.groupChats, groupChatId);
        if (!groupChat) {
            return { status: 'missing', reason: 'invalid-target' };
        }
        cardName = groupChat.id;
        chatFileName = groupChat.chatFileName;
        rootDirectory = user.directories.groupChats;
        filePath = groupChat.chatFilePath;
    } else {
        const chatDir = resolveCharacterChatsDirectory(user.directories.chats, avatarUrl);
        if (!chatDir) {
            return { status: 'missing', reason: 'invalid-target' };
        }
        cardName = chatDir.characterName;
        chatFileName = sanitize(`${String(fileName)}.jsonl`);
        rootDirectory = chatDir.directoryPath;
        filePath = path.join(rootDirectory, chatFileName);
    }
    if (!chatFileName || !isPathUnderParent(rootDirectory, filePath) || path.resolve(filePath) === path.resolve(rootDirectory)) {
        return { status: 'missing', reason: 'invalid-target' };
    }
    const recoveryTarget = isGroup
        ? createGroupChatTarget({ groupChatsDirectory: user.directories.groupChats, backupDirectory: user.directories.backups, filename: chatFileName, maxRecoveryStates: maxTotalChatBackups })
        : createCharacterChatTarget({ chatsDirectory: user.directories.chats, backupDirectory: user.directories.backups, owner: cardName, filename: chatFileName, maxRecoveryStates: maxTotalChatBackups });
    return updateChatRecordsAt(user, { cardName, filePath, recoveryTarget }, update);
}

async function updateChatRecordsAt(user, { cardName, filePath, recoveryTarget }, update) {
    const current = readChatJsonlStrict(filePath);
    if (current.status !== 'ok') {
        return { status: 'missing', reason: current.status };
    }
    const next = update(current.records);
    if (!next) {
        return { status: 'unchanged' };
    }
    const previousIntegrity = String(/** @type {any} */ (current.records[0])?.chat_metadata?.integrity ?? '');
    // The check compares against the file as read: a save landing in between is still a conflict.
    const [header, ...messages] = next.records;
    const records = [{ ...header, chat_metadata: { ...(/** @type {any} */ (header)?.chat_metadata ?? {}), integrity: previousIntegrity } }, ...messages];
    // SillyBunny: a delete that was queued ahead of this save removes the file while the save waits, and a save of an absent file would write it again.
    let lockHeld = false;
    let fileGone = false;
    try {
        // SillyBunny: keep createDirectory off so an in-flight update cannot recreate a deleted conversation or character folder while awaiting the chat lock.
        const result = await trySaveChat(records, filePath, false, user.profile.handle, cardName, user.directories.backups, {
            recoveryTarget,
            integrity: next.integrity,
            allowShrink: next.allowShrink === true,
            createDirectory: false,
            beforeSave: () => {
                lockHeld = true;
                fileGone = !fs.existsSync(filePath);
                if (fileGone) {
                    throw new Error(`The chat file is gone: "${filePath}".`);
                }
            },
        });
        return { status: 'saved', integrity: result.integrity, previousIntegrity };
    } catch (error) {
        // An ENOENT after the lock is held is a failed write, not a missing chat.
        if (fileGone || (!lockHeld && error?.code === 'ENOENT')) {
            return { status: 'missing', reason: 'missing' };
        }
        if (error instanceof IntegrityMismatchError || error instanceof DestructiveChatSaveError || error instanceof InvalidChatDataError) {
            return { status: 'conflict', reason: error.message };
        }
        throw error;
    }
}

router.post('/save', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const handle = request.user.profile.handle;
        // SillyBunny: require a direct child character chat directory before creating or writing chat files.
        const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
        if (!chatDir) {
            return response.sendStatus(400);
        }
        const cardName = chatDir.characterName;
        const chatData = request.body.chat;
        const chatFileName = `${String(request.body.file_name)}.jsonl`;
        const sanitizedChatFileName = sanitize(chatFileName);
        if (!sanitizedChatFileName) {
            return response.sendStatus(400);
        }
        const chatFilePath = path.join(chatDir.directoryPath, sanitizedChatFileName);
        if (!isPathUnderParent(chatDir.directoryPath, chatFilePath) || path.resolve(chatFilePath) === chatDir.directoryPath) {
            return response.sendStatus(400);
        }

        if (Array.isArray(chatData)) {
            const recoveryTarget = createChatRecoveryTarget(request, false, sanitizedChatFileName);
            const saveResult = await trySaveChat(chatData, chatFilePath, request.body.force, handle, cardName, request.user.directories.backups, {
                deferBackup: request.body.deferBackup === true,
                deferSequenceId: typeof request.body.deferSequenceId === 'string' ? request.body.deferSequenceId : undefined,
                allowShrink: request.body.allowShrink === true,
                recoveryTarget,
                isNewChat: request.body.new_chat === true,
            });
            return response.send({ ok: true, integrity: saveResult.integrity });
        } else {
            return response.status(400).send({ error: 'The request\'s body.chat is not an array.' });
        }
    } catch (error) {
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return response.status(400).send({ error: 'integrity' });
        }
        if (error instanceof DestructiveChatSaveError) {
            console.error(error.message);
            return response.status(409).send({ error: 'destructive', reason: error.reason });
        }
        if (error instanceof InvalidChatDataError) {
            console.error(error.message);
            return response.status(400).send({ error: error.message });
        }
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

/**
 * Gets the chat as an object.
 * @param {string} chatFilePath The full chat file path.
 * @returns {Array} [] if the file is missing or empty. Throws if the file or any of its lines cannot be read.
 */
export function getChatData(chatFilePath) {
    let chatData = [];

    // A missing file is an empty chat. A file that exists but cannot be read must not look like one.
    let chatJSON = '';
    // SillyBunny: remember a missing file, so that only an existing empty file logs the warning below.
    let isMissing = false;
    try {
        chatJSON = fs.readFileSync(chatFilePath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
        isMissing = true;
    }
    if (chatJSON.length > 0) {
        // Strip a UTF-8 BOM an external editor may have added, so that the header can be parsed.
        const lines = chatJSON.replace(/^\uFEFF/, '').split('\n').filter(line => line.trim());
        // A line that can't be parsed would be left out of the chat and lost at its next save, so the chat must not load.
        chatData = lines.map(line => {
            const data = tryParse(line);
            if (!data) {
                throw new Error(`A line of ${chatFilePath} could not be read`);
            }
            return data;
        });
    } else if (!isMissing) {
        // SillyBunny: stale group chat IDs probe missing files routinely, so only an existing empty file is worth a warning.
        console.warn(`Chat file is empty: ${chatFilePath}.`);
    }

    return chatData;
}

router.post('/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        // SillyBunny: require a direct child character chat directory so dot segments cannot target chatsRoot.
        const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
        if (!chatDir) {
            return response.sendStatus(400);
        }
        if (request.body.file_name === undefined || request.body.file_name === null || request.body.file_name === '') {
            return response.send([]);
        }
        // SillyBunny: reject non-string file_name values before string conversion so malformed payloads answer 400.
        if (typeof request.body.file_name !== 'string') {
            return response.sendStatus(400);
        }

        const fileName = request.body.file_name;
        // SillyBunny: reject dot segments and reserved names before appending .jsonl so sanitize('..jsonl') and sanitize('...jsonl') cannot pass.
        const baseName = fileName.endsWith('.jsonl') ? fileName.slice(0, -6) : fileName;
        if (!sanitize(baseName)) {
            return response.sendStatus(400);
        }
        const sanitizedChatFileName = sanitize(`${fileName}.jsonl`);
        if (!sanitizedChatFileName) {
            return response.sendStatus(400);
        }
        const recoveryTarget = createChatRecoveryTarget(request, false, sanitizedChatFileName);
        return await sendChatLoadResponse(response, recoveryTarget, { allowCreate: request.body.allow_create === true });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body || !request.body.original_file || !request.body.renamed_file) {
            return response.sendStatus(400);
        }

        let pathToFolder;
        if (request.body.is_group) {
            pathToFolder = path.resolve(request.user.directories.groupChats);
        } else {
            const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
            if (!chatDir) {
                return response.sendStatus(400);
            }
            pathToFolder = chatDir.directoryPath;
        }
        const originalFileName = sanitize(request.body.original_file);
        const renamedFileName = sanitize(request.body.renamed_file);
        if (!originalFileName || !renamedFileName) {
            return response.sendStatus(400);
        }
        const pathToOriginalFile = path.join(pathToFolder, originalFileName);
        const pathToRenamedFile = path.join(pathToFolder, renamedFileName);
        if (
            !isPathUnderParent(pathToFolder, pathToOriginalFile)
            || !isPathUnderParent(pathToFolder, pathToRenamedFile)
            || path.resolve(pathToOriginalFile) === pathToFolder
            || path.resolve(pathToRenamedFile) === pathToFolder
        ) {
            return response.sendStatus(400);
        }
        const sanitizedFileName = path.parse(pathToRenamedFile).name;
        console.debug('Old chat name', pathToOriginalFile);
        console.debug('New chat name', pathToRenamedFile);

        // SillyBunny: lock both paths asynchronously in canonical order and send after release so renames avoid deadlocks, event-loop stalls, and leftover lock files.
        let renameOutcome;
        let enteredCallback = false;
        try {
            renameOutcome = await withChatFileLocksAsync([pathToOriginalFile, pathToRenamedFile], () => {
                enteredCallback = true;
                if (!fs.existsSync(pathToOriginalFile) || fs.existsSync(pathToRenamedFile)) {
                    console.error('Either Source or Destination files are not available');
                    return { ok: false };
                }

                const sourceRecoveryTarget = createChatRecoveryTarget(request, request.body.is_group, originalFileName);
                const destinationRecoveryTarget = createChatRecoveryTarget(request, request.body.is_group, renamedFileName);
                const requestedChatIdHash = request.body.chat_id_hash;
                if (Number.isSafeInteger(requestedChatIdHash)) {
                    const sourceChat = readChatJsonlStrict(pathToOriginalFile);
                    const storedChatIdHash = sourceChat.records?.[0]?.chat_metadata?.chat_id_hash;
                    const storedMainChat = sourceChat.records?.[0]?.chat_metadata?.main_chat;
                    const hasStableMainChat = typeof storedMainChat === 'string' && storedMainChat.trim().length > 0;
                    if (sourceChat.status === 'ok' && !Number.isSafeInteger(storedChatIdHash) && !hasStableMainChat) {
                        sourceChat.records[0] = {
                            ...sourceChat.records[0],
                            chat_metadata: {
                                ...(sourceChat.records[0].chat_metadata || {}),
                                chat_id_hash: requestedChatIdHash,
                            },
                        };
                        trySaveChatLocked(
                            sourceChat.records,
                            pathToOriginalFile,
                            false,
                            request.user.profile.handle,
                            path.parse(originalFileName).name,
                            request.user.directories.backups,
                            { deferBackup: true, recoveryTarget: sourceRecoveryTarget, persistDerivedMetadata: true },
                        );
                    }
                }
                if (isBackupEnabled) {
                    runChatRecoveryBestEffort(
                        () => seedLatestChatSnapshot(sourceRecoveryTarget),
                        'Failed to prepare chat recovery state; continuing with chat rename.',
                    );
                }

                // SillyBunny: atomic renames prevent interrupted chat renames from leaving cloned files behind.
                const renameResult = renameChatFile(pathToOriginalFile, pathToRenamedFile);
                chatStateCache.invalidate(pathToOriginalFile);
                chatStateCache.invalidate(pathToRenamedFile);
                chatInfoCache.invalidate(pathToOriginalFile);
                chatInfoCache.invalidate(pathToRenamedFile);
                clearDeferredPreWriteBackupSequence(pathToOriginalFile);
                if (isBackupEnabled) {
                    const rekeyResult = runChatRecoveryBestEffort(
                        () => rekeyChatRecoveryState(sourceRecoveryTarget, destinationRecoveryTarget),
                        'Failed to move chat recovery state; continuing with renamed chat.',
                    );
                    if (!rekeyResult.ok) {
                        runChatRecoveryBestEffort(
                            () => clearChatRecoveryState(sourceRecoveryTarget),
                            'Failed to clear source chat recovery state after rename.',
                        );
                        runChatRecoveryBestEffort(
                            () => clearChatRecoveryState(destinationRecoveryTarget),
                            'Failed to clear destination chat recovery state after rename.',
                        );
                    }
                }
                console.info(`Successfully renamed chat file (${renameResult.method}).`);
                renameOutcome = { ok: true, sanitizedFileName };
                return renameOutcome;
            }, { createDirectory: false });
        } catch (lockError) {
            if (renameOutcome?.ok) {
                // SillyBunny: the file is renamed already, so a failed lock release (for example rmdir EPERM on Windows) must not turn the answer into a 500.
                console.error('Could not release the chat file locks after a rename:', lockError);
            } else if (!enteredCallback && lockError?.code === 'ENOENT') {
                console.error('Either Source or Destination files are not available');
                return response.status(400).send({ error: true });
            } else {
                throw lockError;
            }
        }
        if (!renameOutcome.ok) {
            return response.status(400).send({ error: true });
        }
        return response.send(renameOutcome);
    } catch (error) {
        console.error('Error renaming chat file:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body || typeof request.body.chatfile !== 'string' || !request.body.chatfile) {
            return response.sendStatus(400);
        }
        // SillyBunny: require a direct child character chat directory before deleting any chat file.
        const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
        if (!chatDir) {
            return response.sendStatus(400);
        }
        // SillyBunny: reject dot segments and reserved names before appending .jsonl so sanitize('..jsonl') and sanitize('...jsonl') cannot pass.
        if (!sanitize(request.body.chatfile)) {
            return response.sendStatus(400);
        }
        if (!path.extname(request.body.chatfile)) {
            request.body.chatfile += '.jsonl';
        }

        const chatFileName = String(request.body.chatfile);
        const sanitizedChatFileName = sanitize(chatFileName);
        if (!sanitizedChatFileName) {
            return response.sendStatus(400);
        }
        const chatFilePath = path.join(chatDir.directoryPath, sanitizedChatFileName);
        if (!isPathUnderParent(chatDir.directoryPath, chatFilePath) || path.resolve(chatFilePath) === chatDir.directoryPath) {
            return response.sendStatus(400);
        }
        const recoveryTarget = createChatRecoveryTarget(request, false, sanitizedChatFileName);

        // SillyBunny: wait for queued saves before deleting so a concurrent save cannot resurrect the file, and reply after release so clients never observe a lingering lock.
        let chatFileDeleted = false;
        let enteredCallback = false;
        try {
            await withChatFileLockAsync(chatFilePath, () => {
                enteredCallback = true;
                const clearLockOwner = registerChatLockOwner(chatFilePath);
                try {
                    if (isBackupEnabled) {
                        runChatRecoveryBestEffort(
                            () => markChatDeleted(recoveryTarget),
                            'Failed to mark chat recovery state for deletion; continuing with chat deletion.',
                        );
                    }

                    //Return success if the file was deleted.
                    try {
                        chatFileDeleted = tryDeleteFile(chatFilePath);
                    } finally {
                        // SillyBunny: a chat that survived the delete must not keep a tombstone blocking its recovery.
                        if (isBackupEnabled && !chatFileDeleted) {
                            runChatRecoveryBestEffort(
                                () => seedLatestChatSnapshot(recoveryTarget),
                                'Failed to clear the chat recovery tombstone after a failed deletion.',
                            );
                        }
                    }

                    if (chatFileDeleted) {
                        // SillyBunny: invalidate in-process chat caches on delete.
                        chatStateCache.invalidate(chatFilePath);
                        chatInfoCache.invalidate(chatFilePath);
                        clearDeferredPreWriteBackupSequence(chatFilePath);
                        runChatRecoveryBestEffort(
                            () => clearChatRecoveryState(recoveryTarget),
                            'Failed to clear chat recovery state after deletion.',
                        );
                    }
                } finally {
                    clearLockOwner();
                }
            }, { createDirectory: false });
        } catch (lockError) {
            if (chatFileDeleted) {
                // SillyBunny: the file is deleted already, so a failed lock release (for example rmdir EPERM on Windows) must not turn the answer into a 500.
                console.error('Could not release the chat file lock after a delete:', lockError);
            } else if (!enteredCallback && (lockError?.code === 'ENOENT' || lockError?.code === 'ENOTDIR' || lockError?.code === 'ENAMETOOLONG')) {
                console.error('The chat file was not deleted.');
                return response.sendStatus(400);
            } else {
                throw lockError;
            }
        }

        if (chatFileDeleted) {
            return response.send({ ok: true });
        } else {
            console.error('The chat file was not deleted.');
            return response.sendStatus(400);
        }
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    // SillyBunny: Express does not catch an error that leaves an async route, so the whole handler runs inside this try block.
    try {
        if (typeof request.body.file !== 'string' || (!request.body.avatar_url && request.body.is_group === false)) {
            return response.sendStatus(400);
        }
        // SillyBunny: a name that sanitizes to an empty string names the chat folder itself.
        const chatFileName = sanitize(request.body.file);
        if (!chatFileName) {
            return response.sendStatus(400);
        }
        let pathToFolder;
        if (request.body.is_group) {
            pathToFolder = path.resolve(request.user.directories.groupChats);
        } else {
            const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
            if (!chatDir) {
                return response.sendStatus(400);
            }
            pathToFolder = chatDir.directoryPath;
        }
        const filename = path.join(pathToFolder, chatFileName);
        if (!isPathUnderParent(pathToFolder, filename) || path.resolve(filename) === pathToFolder) {
            return response.sendStatus(400);
        }
        let exportfilename = request.body.exportfilename;
        if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
            const errorMessage = {
                message: `Could not find JSONL file to export. Source chat file: ${filename}.`,
            };
            console.error(errorMessage.message);
            return response.status(404).json(errorMessage);
        }
        // Short path for JSONL files
        if (request.body.format === 'jsonl') {
            try {
                const rawFile = fs.readFileSync(filename, 'utf8');
                const successMessage = {
                    message: `Chat saved to ${exportfilename}`,
                    result: rawFile,
                };

                console.info(`Chat exported as ${exportfilename}`);
                return response.status(200).json(successMessage);
            } catch (err) {
                console.error(err);
                const errorMessage = {
                    message: `Could not read JSONL file to export. Source chat file: ${filename}.`,
                };
                console.error(errorMessage.message);
                return response.status(500).json(errorMessage);
            }
        }

        const readStream = fs.createReadStream(filename);
        const rl = readline.createInterface({
            input: readStream,
        });
        // SillyBunny: a throw in a stream event escapes this try block, so the stream settles a promise and a line that is not a chat message is skipped.
        const buffer = await new Promise((resolve, reject) => {
            let text = '';
            let skippedLines = 0;
            // readline re-emits input stream errors; without a listener the emit throws
            readStream.once('error', reject);
            rl.once('error', reject);
            rl.on('line', (line) => {
                try {
                    const data = JSON.parse(line);
                    // Skip non-printable/prompt-hidden messages
                    if (data.is_system) {
                        return;
                    }
                    if (data.mes) {
                        const name = data.name;
                        const message = (data?.extra?.display_text || data?.mes || '').replace(/\r?\n/g, '\n');
                        text += (`${name}: ${message}\n\n`);
                    }
                } catch {
                    skippedLines++;
                }
            });
            rl.on('close', () => {
                if (skippedLines > 0) {
                    console.warn(`Skipped ${skippedLines} lines that are not chat messages while exporting ${filename}.`);
                }
                resolve(text);
            });
        });
        const successMessage = {
            message: `Chat saved to ${exportfilename}`,
            result: buffer,
        };
        console.info(`Chat exported as ${exportfilename}`);
        return response.status(200).json(successMessage);
    } catch (err) {
        console.error('chat export failed.', err);
        return response.sendStatus(400);
    }
});

router.post('/group/import', function (request, response) {
    try {
        const filedata = request.file;

        if (!filedata) {
            return response.sendStatus(400);
        }

        const chatname = humanizedDateTime();
        const pathToUpload = path.join(filedata.destination, filedata.filename);
        const pathToNewFile = path.join(request.user.directories.groupChats, `${chatname}.jsonl`);
        const data = fs.readFileSync(pathToUpload, 'utf8');
        const importedData = removeInjectFilters(data);
        if (importedData !== data) {
            writeFileAtomicSync(pathToNewFile, importedData, 'utf8');
        } else {
            fs.copyFileSync(pathToUpload, pathToNewFile);
        }
        // SillyBunny: invalidate chat caches for imported group chat file.
        chatStateCache.invalidate(pathToNewFile);
        chatInfoCache.invalidate(pathToNewFile);
        fs.unlinkSync(pathToUpload);
        return response.send({ res: chatname });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }
});

router.post('/import', validateAvatarUrlMiddleware, function (request, response) {
    const pathToUpload = request.file ? path.join(request.file.destination, request.file.filename) : null;
    try {
        if (!request.body || !request.file || !pathToUpload) {
            return response.sendStatus(400);
        }

        // SillyBunny: reject unsupported formats and non-string form fields before reading or writing files so unknown file_type never hangs.
        const format = request.body.file_type;
        if (format !== 'json' && format !== 'jsonl') {
            return response.sendStatus(400);
        }
        if ((request.body.character_name !== undefined && typeof request.body.character_name !== 'string')
            || (request.body.user_name !== undefined && typeof request.body.user_name !== 'string')) {
            return response.sendStatus(400);
        }

        // SillyBunny: require a direct child character chat directory so dot segments cannot write imports into chatsRoot.
        const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, request.body.avatar_url);
        if (!chatDir) {
            return response.sendStatus(400);
        }
        const directoryPath = chatDir.directoryPath;
        const characterName = (typeof request.body.character_name === 'string' ? sanitize(request.body.character_name) : '') || 'Character';
        const userName = (typeof request.body.user_name === 'string' ? sanitize(request.body.user_name) : '') || 'User';
        const fileNames = [];

        const data = fs.readFileSync(pathToUpload, 'utf8');

        if (format === 'json') {
            const jsonData = JSON.parse(data);

            /** @type {function(string, string, object): string|string[]} */
            let importFunc;

            if (jsonData.savedsettings !== undefined) { // Kobold Lite format
                importFunc = importKoboldLiteChat;
            } else if (jsonData.histories !== undefined) { // CAI Tools format
                importFunc = importCAIChat;
            } else if (Array.isArray(jsonData.data_visible)) { // oobabooga's format
                importFunc = importOobaChat;
            } else if (Array.isArray(jsonData.messages)) { // Agnai's format
                importFunc = importAgnaiChat;
            } else if (jsonData.type === 'risuChat') { // RisuAI format
                importFunc = importRisuChat;
            } else { // Unknown format
                console.error('Incorrect chat format .json');
                return response.send({ error: true });
            }

            const handleChat = (chat) => {
                const base = `${characterName} - ${humanizedDateTime()} imported`;
                const name = getUniqueName(base, candidate => fs.existsSync(path.join(directoryPath, `${candidate}.jsonl`)), { startIndex: 0 });
                if (!name) {
                    throw new Error('Could not allocate an imported chat name');
                }
                const fileName = `${name}.jsonl`;
                const filePath = path.join(directoryPath, fileName);
                fileNames.push(fileName);
                writeFileAtomicSync(filePath, chat, 'utf8');
                // SillyBunny: invalidate chat caches for imported character chat file.
                chatStateCache.invalidate(filePath);
                chatInfoCache.invalidate(filePath);
            };

            const chat = importFunc(userName, characterName, jsonData);
            // SillyBunny: create the character chat folder after conversion succeeds so new characters can receive imports.
            fs.mkdirSync(directoryPath, { recursive: true });

            if (Array.isArray(chat)) {
                chat.forEach(handleChat);
            } else {
                handleChat(chat);
            }

            return response.send({ res: true, fileNames });
        }

        if (format === 'jsonl') {
            const importedData = removeInjectFilters(data);
            let lines = importedData.split('\n');
            const header = lines[0];

            const jsonData = JSON.parse(header);

            if (!isRecognizedChatHeader(jsonData)) {
                console.error('Incorrect chat format .jsonl');
                return response.send({ error: true });
            }

            // Do a tiny bit of work to import Chub Chat data
            // Processing the entire file is so fast that it's not worth checking if it's a Chub chat first
            let flattenedChat = importedData;
            try {
                // flattening is unlikely to break, but it's not worth failing to
                // import normal chats in an attempt to import a Chub chat
                flattenedChat = flattenChubChat(userName, characterName, lines);
            } catch (error) {
                console.warn('Failed to flatten Chub Chat data: ', error);
            }

            // SillyBunny: create the character chat folder when importing into a new character with no chats yet.
            fs.mkdirSync(directoryPath, { recursive: true });

            const fileName = `${characterName} - ${humanizedDateTime()} imported.jsonl`;
            const filePath = path.join(directoryPath, fileName);
            fileNames.push(fileName);
            if (flattenedChat !== data) {
                writeFileAtomicSync(filePath, flattenedChat, 'utf8');
            } else {
                fs.copyFileSync(pathToUpload, filePath);
            }
            // SillyBunny: invalidate chat caches for imported JSONL chat file.
            chatStateCache.invalidate(filePath);
            chatInfoCache.invalidate(filePath);
            return response.send({ res: true, fileNames });
        }
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    } finally {
        // SillyBunny: remove the uploaded temp file on every exit path so failed or invalid imports do not leak files.
        if (pathToUpload) {
            fs.rmSync(pathToUpload, { force: true });
        }
    }
});

router.post('/group/get', async (request, response) => {
    try {
        const groupChat = resolveGroupChatFile(request.user.directories.groupChats, request.body?.id);
        if (!groupChat) {
            return response.sendStatus(400);
        }

        const recoveryTarget = createChatRecoveryTarget(request, true, groupChat.chatFileName);
        // SillyBunny: upstream opens a removed group's active chat as empty so that its member greetings can seed a replacement.
        // Only an id that is already a valid file name opens empty; an id that sanitising changed still answers 404.
        const allowMissing = sanitize(groupChat.id) === groupChat.id && groupChat.chatFileName === `${groupChat.id}.jsonl`;
        return await sendChatLoadResponse(response, recoveryTarget, { allowCreate: request.body.allow_create === true, allowMissing });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/info', async (request, response) => {
    try {
        const groupChat = resolveGroupChatFile(request.user.directories.groupChats, request.body?.id);
        if (!groupChat) {
            return response.sendStatus(400);
        }

        const { id, chatFileName, chatFilePath } = groupChat;
        const recoveryTarget = createChatRecoveryTarget(request, true, chatFileName);
        const loadResult = isBackupEnabled
            ? await loadChatOf(request.user.profile.handle, recoveryTarget)
            : readChatJsonlStrict(chatFilePath);

        if (loadResult.status === 'missing') {
            return response.status(404).send({ error: 'not_found' });
        }
        if (loadResult.status === 'corrupt' && loadResult.data === null) {
            return response.status(422).send({ error: 'unsafe_chat_file' });
        }
        // SillyBunny: this read restored the file, so the load that follows has nothing left to say.
        if (loadResult.status === 'ok' && loadResult.recovered) {
            response.set(CHAT_RECOVERED_HEADER, 'true');
        }

        const chatInfo = await getListableGroupChatInfo(chatFilePath, id);
        return response.send(chatInfo);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/delete', async (request, response) => {
    try {
        const groupChat = resolveGroupChatFile(request.user.directories.groupChats, request.body?.id);
        if (!groupChat) {
            return response.sendStatus(400);
        }

        const { chatFileName, chatFilePath } = groupChat;
        const recoveryTarget = createChatRecoveryTarget(request, true, chatFileName);

        // SillyBunny: wait for queued saves before deleting so a concurrent save cannot resurrect the file, and reply after release so clients never observe a lingering lock.
        let chatFileDeleted = false;
        let enteredCallback = false;
        try {
            await withChatFileLockAsync(chatFilePath, () => {
                enteredCallback = true;
                const clearLockOwner = registerChatLockOwner(chatFilePath);
                try {
                    if (isBackupEnabled) {
                        runChatRecoveryBestEffort(
                            () => markChatDeleted(recoveryTarget),
                            'Failed to mark chat recovery state for deletion; continuing with chat deletion.',
                        );
                    }

                    //Return success if the file was deleted.
                    try {
                        chatFileDeleted = tryDeleteFile(chatFilePath);
                    } finally {
                        // SillyBunny: a chat that survived the delete must not keep a tombstone blocking its recovery.
                        if (isBackupEnabled && !chatFileDeleted) {
                            runChatRecoveryBestEffort(
                                () => seedLatestChatSnapshot(recoveryTarget),
                                'Failed to clear the chat recovery tombstone after a failed deletion.',
                            );
                        }
                    }

                    if (chatFileDeleted) {
                        // SillyBunny: invalidate in-process chat caches on delete.
                        chatStateCache.invalidate(chatFilePath);
                        chatInfoCache.invalidate(chatFilePath);
                        clearDeferredPreWriteBackupSequence(chatFilePath);
                        runChatRecoveryBestEffort(
                            () => clearChatRecoveryState(recoveryTarget),
                            'Failed to clear chat recovery state after deletion.',
                        );
                    }
                } finally {
                    clearLockOwner();
                }
            }, { createDirectory: false });
        } catch (lockError) {
            if (chatFileDeleted) {
                // SillyBunny: the file is deleted already, so a failed lock release (for example rmdir EPERM on Windows) must not turn the answer into a 500.
                console.error('Could not release the group chat file lock after a delete:', lockError);
            } else if (!enteredCallback && (lockError?.code === 'ENOENT' || lockError?.code === 'ENOTDIR' || lockError?.code === 'ENAMETOOLONG')) {
                console.error('The group chat file was not deleted.');
                return response.sendStatus(400);
            } else {
                throw lockError;
            }
        }

        if (chatFileDeleted) {
            return response.send({ ok: true });
        } else {
            console.error('The group chat file was not deleted.');
            return response.sendStatus(400);
        }
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/save', async function (request, response) {
    try {
        // SillyBunny: resolveGroupChatFile() refuses an id that is not a plain file name before the path of the chat is built.
        const groupChat = resolveGroupChatFile(request.user.directories.groupChats, request.body?.id);
        if (!groupChat) {
            return response.sendStatus(400);
        }

        const { id, chatFileName, chatFilePath } = groupChat;
        const handle = request.user.profile.handle;
        const chatData = request.body.chat;

        if (Array.isArray(chatData)) {
            const recoveryTarget = createChatRecoveryTarget(request, true, chatFileName);
            const saveResult = await trySaveChat(chatData, chatFilePath, request.body.force, handle, id, request.user.directories.backups, {
                deferBackup: request.body.deferBackup === true,
                deferSequenceId: typeof request.body.deferSequenceId === 'string' ? request.body.deferSequenceId : undefined,
                allowShrink: request.body.allowShrink === true,
                recoveryTarget,
                isNewChat: request.body.new_chat === true,
            });
            return response.send({ ok: true, integrity: saveResult.integrity });
        } else {
            return response.status(400).send({ error: 'The request\'s body.chat is not an array.' });
        }
    } catch (error) {
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return response.status(400).send({ error: 'integrity' });
        }
        if (error instanceof DestructiveChatSaveError) {
            console.error(error.message);
            return response.status(409).send({ error: 'destructive', reason: error.reason });
        }
        if (error instanceof InvalidChatDataError) {
            console.error(error.message);
            return response.status(400).send({ error: error.message });
        }
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

router.post('/search', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { query, avatar_url, group_id, all, max } = request.body;

        /** @type {Partial<ChatFile>[]} */
        let chatFiles = [];

        if (all) {
            // Every chat of the user, latest first
            chatFiles = (await listAllChatFiles(request.user.directories)).sort((a, b) => b.mtime - a.mtime);
        } else if (group_id) {
            // Find group's chat IDs first
            const groupDir = path.join(request.user.directories.groups);
            const groupFiles = fs.readdirSync(groupDir)
                .filter(file => path.extname(file) === '.json');

            let targetGroup;
            for (const groupFile of groupFiles) {
                try {
                    const groupData = JSON.parse(fs.readFileSync(path.join(groupDir, groupFile), 'utf8'));
                    if (groupData.id === group_id) {
                        targetGroup = groupData;
                        break;
                    }
                } catch (error) {
                    console.warn(groupFile, 'group file is corrupted:', error);
                }
            }

            if (!Array.isArray(targetGroup?.chats)) {
                return response.send([]);
            }

            // Find group chat files for given group ID
            const groupChatsDir = path.join(request.user.directories.groupChats);
            // SillyBunny: skip a chat ID that names no file inside the group chats folder, so that one stored ID cannot fail the search.
            chatFiles = targetGroup.chats
                .map(chatId => getGroupChatPath(groupChatsDir, chatId))
                .filter(filePath => filePath && fs.existsSync(filePath))
                .map(filePath => ({ filePath }));
        } else {
            // Regular character chat directory
            // SillyBunny: a request that names no character finds nothing, as upstream answers; a given avatar_url that fails containment, the empty string included, answers 400.
            if (avatar_url === undefined || avatar_url === null) {
                return response.send([]);
            }
            // SillyBunny: require a direct child directory of chatsRoot so avatar_url cannot search chatsRoot or its parent.
            const chatDir = resolveCharacterChatsDirectory(request.user.directories.chats, avatar_url);
            if (!chatDir) {
                return response.sendStatus(400);
            }
            if (!chatDir.directoryPath || !fs.existsSync(chatDir.directoryPath)) {
                return response.send([]);
            }

            chatFiles = fs.readdirSync(chatDir.directoryPath, { withFileTypes: true })
                .filter(file => file.isFile() && path.extname(file.name) === '.jsonl')
                .map(file => ({ filePath: path.join(chatDir.directoryPath, file.name) }));
        }

        /**
         * @type {SearchChatResult[]}
         * @typedef {object} SearchChatResult
         * @property {string} [file_name] - The name of the chat file
         * @property {string} [file_size] - The size of the chat file in a human-readable format
         * @property {number} [message_count] - The number of messages in the chat
         * @property {number} [token_estimate] - The approximate number of tokens in the chat
         * SillyBunny: the cheap chat length figure of getChatInfo(), which the chat selectors show.
         * @property {number|string} [last_mes] - The timestamp of the last message
         * @property {boolean} [is_empty] - Whether the chat has no messages
         * @property {string} [preview_message] - A preview of the last message
         * @property {string} [match_message] - An excerpt of the message that matched the query, if one did
         * @property {string} [avatar] - The avatar of the character the chat belongs to, when searching all chats
         * @property {string} [group] - The ID of the group the chat belongs to, when searching all chats
         */
        const results = [];

        /** @type {string[]} */
        const fragments = query ? query.trim().toLowerCase().split(/\s+/).filter(x => x) : [];

        // SillyBunny: incremental Set matcher avoids O(M^2) rescanning across messages and skips scanning on filename match.
        /** @type {ChatMatchFunction} */
        const hasTextMatch = createFragmentSearchMatcher(fragments);

        const limit = Number(max) > 0 ? Number(max) : Number.MAX_SAFE_INTEGER;
        for (const { filePath, pngFile, groupId } of chatFiles) {
            if (results.length >= limit) {
                break;
            }
            const fileId = path.parse(filePath).name;
            const fileIdMatches = query ? hasTextMatch([fileId]) : false;
            const matcher = (query && !fileIdMatches) ? hasTextMatch : null;
            const chatInfo = await getChatInfo(filePath, {}, false, matcher);
            const hasMatch = fileIdMatches || chatInfo.match;

            // Skip corrupted or invalid chat files
            if (!chatInfo.file_name) {
                continue;
            }

            // Empty chats without a file name match are skipped when searching with a query
            if (query && chatInfo.chat_items === 0 && !hasMatch) {
                continue;
            }

            // If no search query or a match was found, include the chat in results
            if (!query || hasMatch) {
                results.push({
                    file_name: chatInfo.file_id,
                    file_size: chatInfo.file_size,
                    message_count: chatInfo.chat_items,
                    token_estimate: chatInfo.token_estimate,
                    is_empty: chatInfo.is_empty,
                    last_mes: chatInfo.last_mes,
                    preview_message: getPreviewMessage(chatInfo.mes),
                    match_message: chatInfo.match_message ? getMatchPreview(chatInfo.match_message, fragments) : undefined,
                    avatar: pngFile,
                    group: groupId,
                });
            }
        }

        return response.send(results);
    } catch (error) {
        console.error('Chat search error:', error);
        return response.status(500).json({ error: 'Search failed' });
    }
});

router.post('/recent', async function (request, response) {
    try {
        /** @type {import('../../public/scripts/welcome-screen.js').PinnedChat[]} */
        const pinnedChats = Array.isArray(request.body.pinned) ? request.body.pinned : [];
        const allChatFiles = await listAllChatFiles(request.user.directories);

        const parsedMax = parseInt(request.body.max ?? Number.MAX_SAFE_INTEGER);
        const max = (Number.isFinite(parsedMax) ? parsedMax : Number.MAX_SAFE_INTEGER) + pinnedChats.length;
        // SillyBunny: pre-index pinned chats in O(1) Sets instead of O(N*P) scans inside the sort comparator.
        const pinnedAvatarKeys = new Set();
        const pinnedGroupKeys = new Set();
        const pinnedRootNames = new Set();
        for (const pinned of pinnedChats) {
            if (!pinned || typeof pinned.file_name !== 'string') {
                continue;
            }
            if (pinned.avatar !== undefined) {
                pinnedAvatarKeys.add(`${pinned.avatar}\0${pinned.file_name}`);
            }
            if (pinned.group !== undefined) {
                pinnedGroupKeys.add(`${pinned.group}\0${pinned.file_name}`);
            }
            if (pinned.avatar === undefined && pinned.group === undefined) {
                pinnedRootNames.add(pinned.file_name);
            }
        }
        for (const chatFile of allChatFiles) {
            const baseName = path.basename(chatFile.filePath);
            chatFile.pinned = (chatFile.pngFile !== undefined && pinnedAvatarKeys.has(`${chatFile.pngFile}\0${baseName}`))
                || (chatFile.groupId !== undefined && pinnedGroupKeys.has(`${chatFile.groupId}\0${baseName}`))
                || (chatFile.pngFile === undefined && chatFile.groupId === undefined && pinnedRootNames.has(baseName));
        }
        const sortRecentChatFiles = (/** @type {ChatFile} */ a, /** @type {ChatFile} */ b) => {
            if (a.pinned !== b.pinned) {
                return a.pinned ? -1 : 1;
            }

            return b.mtime - a.mtime;
        };
        /**
         * Keeps Recent Chats filters populated when one chat category dominates the newest files.
         * @param {ChatFile[]} sortedChatFiles Chat files sorted by recency
         * @param {number} limit Maximum number of files to include per recent-chat bucket
         * @returns {ChatFile[]} Balanced recent chat files
         */
        const getBalancedRecentChatFiles = (sortedChatFiles, limit) => {
            if (limit >= sortedChatFiles.length) {
                return sortedChatFiles;
            }

            /** @type {Map<string, ChatFile>} */
            const selectedChats = new Map();
            const addChat = (/** @type {ChatFile} */ chatFile) => {
                selectedChats.set(`${chatFile.groupId || ''}\0${chatFile.pngFile || ''}\0${chatFile.filePath}`, chatFile);
            };

            sortedChatFiles.slice(0, limit).forEach(addChat);

            // SillyBunny: include the same recent depth per filter so Individual does not disappear behind a busy Groups list.
            let groupCount = 0;
            let individualCount = 0;

            for (const chatFile of sortedChatFiles) {
                if (chatFile.groupId) {
                    if (groupCount < limit) {
                        addChat(chatFile);
                        groupCount++;
                    }
                } else if (individualCount < limit) {
                    addChat(chatFile);
                    individualCount++;
                }

                if (groupCount >= limit && individualCount >= limit) {
                    break;
                }
            }

            return Array.from(selectedChats.values()).sort(sortRecentChatFiles);
        };
        const sortedChatFiles = allChatFiles.sort(sortRecentChatFiles);
        const recentChats = getBalancedRecentChatFiles(sortedChatFiles, max);
        const jsonFilesPromise = recentChats.map((file) => {
            const withMetadata = !!request.body.metadata;
            const previewMessageLimit = Math.max(0, Math.min(20, Number(request.body.previewMessages) || 0));
            return file.groupId
                ? getChatInfo(file.filePath, { group: file.groupId }, withMetadata, null, previewMessageLimit)
                : getChatInfo(file.filePath, { avatar: file.pngFile }, withMetadata, null, previewMessageLimit);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise)).filter(x => x.status === 'fulfilled').map(x => x.value);
        const validFiles = chatData.filter(i => i.file_name);

        return response.send(validFiles);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
