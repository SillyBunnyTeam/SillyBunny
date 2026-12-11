import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import _ from 'lodash';
import sanitize from 'sanitize-filename';

import {
    backupDedupeCache,
    computeNormalizedBackupHash,
    currentTimeNs,
    ensureBackupMtimeAfterSync,
    getLatestBackupFileInfo,
    isReliablePathStatTuple,
    isStatTupleRacy,
    pruneBackupsByPrefix,
    statTuplesEqual,
    tryHardLinkPreWriteBackupSync,
    withValidationTime,
    writeAtomicBackupFileSync,
} from './chat-io-fastpath.js';
import {
    color,
    formatBytes,
    generateTimestamp,
    getConfigValue,
    tryReadFileSync,
    tryWriteFileSync,
    uuidv4,
} from './util.js';

export const isBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
export const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const throttleInterval = Number(getConfigValue('backups.chat.throttleInterval', 10_000, 'number'));
const isBackupLoggingEnabled = !!getConfigValue('backups.chat.logging', false, 'boolean');

export const CHAT_BACKUPS_PREFIX = 'chat_';
export const CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX = 'chat_forced_overwrite_';
const CHAT_PRE_WRITE_BACKUPS_PREFIX = 'chat_pre_write_';
const PRE_WRITE_BACKUP_RING_SIZE = 3;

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
    const reservedPrefixes = [CHAT_PRE_WRITE_BACKUPS_PREFIX, CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX];
    pruneBackupsByPrefix(directory, CHAT_BACKUPS_PREFIX, limit, reservedPrefixes, options);
}

export function logBackupEvent(action, details = {}) {
    if (!isBackupLoggingEnabled) {
        return;
    }

    const fields = Object.entries(details)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(' ');
    console.info(color.cyan(`[Backup] ${action}${fields ? ` ${fields}` : ''}`));
}

/**
 * @param {string|Buffer} data
 * @param {number} [knownByteLength]
 */
export function getSerializedBackupSizeDetails(data, knownByteLength = undefined) {
    if (!isBackupLoggingEnabled) {
        return {};
    }
    const sizeBytes = typeof knownByteLength === 'number'
        ? knownByteLength
        : (Buffer.isBuffer(data) ? data.byteLength : Buffer.byteLength(String(data ?? ''), 'utf8'));
    return {
        bytes: sizeBytes,
        size: formatBytes(sizeBytes),
    };
}

function getChatBackupType(backupPrefix) {
    if (backupPrefix === CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX) {
        return 'forced-overwrite';
    }

    if (backupPrefix === CHAT_PRE_WRITE_BACKUPS_PREFIX) {
        return 'pre-write';
    }

    return 'regular';
}

function checkDuplicateChatBackup(directory, prefix, incomingNormalizedHash) {
    // Taken before the newest backup is listed and read, as `withValidationTime` requires.
    const validatedAtNs = currentTimeNs();
    const latestInfo = getLatestBackupFileInfo(directory, prefix);
    if (!latestInfo) {
        return { isDuplicate: false, latestInfo: null };
    }

    // A backup whose tuple is racy is read again, because skipping a backup that is not a duplicate loses history.
    const cached = backupDedupeCache.get(directory, prefix);
    if (cached
        && cached.filePath === latestInfo.filePath
        && latestInfo.tuple
        && isReliablePathStatTuple(latestInfo.tuple)
        && statTuplesEqual(latestInfo.tuple, cached.tuple)
        && !isStatTupleRacy(cached.tuple)) {
        return {
            isDuplicate: cached.size > 0n && cached.normalizedHash === incomingNormalizedHash,
            latestInfo,
        };
    }

    const latestBackupData = tryReadFileSync(latestInfo.filePath);
    if (!latestBackupData) {
        return { isDuplicate: false, latestInfo };
    }

    const latestNormalizedHash = computeNormalizedBackupHash(latestBackupData);
    if (latestInfo.tuple && isReliablePathStatTuple(latestInfo.tuple)) {
        backupDedupeCache.set(directory, prefix, {
            filePath: latestInfo.filePath,
            tuple: withValidationTime(latestInfo.tuple, validatedAtNs),
            size: latestInfo.tuple.size,
            normalizedHash: latestNormalizedHash,
        });
    }

    return {
        isDuplicate: latestNormalizedHash === incomingNormalizedHash,
        latestInfo,
    };
}

/**
 * Saves a chat to the backups directory.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string|Buffer} data The serialized chat to save.
 * @param {string} [backupPrefix] The file prefix. Typically CHAT_BACKUPS_PREFIX.
 * @param {string} [handle] User handle for diagnostic logging.
 * @param {{ normalizedHash?: string|null }} [meta] Optional precomputed backup metadata.
 */
export function backupChat(directory, name, data, backupPrefix = CHAT_BACKUPS_PREFIX, handle = '', meta = undefined) {
    const originalName = name;
    const backupType = getChatBackupType(backupPrefix);
    try {
        if (!isBackupEnabled) {
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'disabled' });
            return;
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            logBackupEvent('chat-backup-skipped', { type: backupType, handle, chat: originalName, reason: 'missing-directory' });
            return;
        }
        name = getBackupKey(name);
        const prefix = `${backupPrefix}${name}_`;
        const sizeDetails = getSerializedBackupSizeDetails(data);
        const isRegularBackup = backupPrefix === CHAT_BACKUPS_PREFIX;
        const normalizedHash = isRegularBackup
            ? (meta?.normalizedHash ?? computeNormalizedBackupHash(data))
            : null;

        // Retain latest backup metadata so ensureBackupMtimeAfterSync keeps mtimes monotonic.
        let latestInfo = null;
        if (isRegularBackup) {
            const dedupeResult = checkDuplicateChatBackup(directory, prefix, normalizedHash);
            latestInfo = dedupeResult.latestInfo;
            if (dedupeResult.isDuplicate) {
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

        // Write regular backups from memory rather than hard-linking .latest.jsonl because throttled backups can run after .latest.jsonl advances.
        let writtenTuple = null;
        if (isRegularBackup) {
            writtenTuple = writeAtomicBackupFileSync(backupFile, data);
        } else {
            tryWriteFileSync(backupFile, data);
        }
        // Keep backup mtimes monotonic across rapid saves before caching or pruning.
        writtenTuple = ensureBackupMtimeAfterSync(backupFile, latestInfo ? latestInfo.mtimeNs : null, writtenTuple);

        if (isRegularBackup && normalizedHash && writtenTuple && isReliablePathStatTuple(writtenTuple)) {
            backupDedupeCache.set(directory, prefix, {
                filePath: backupFile,
                tuple: writtenTuple,
                size: writtenTuple.size,
                normalizedHash,
            });
        }

        logBackupEvent('chat-backup-written', {
            type: backupType,
            handle,
            chat: originalName,
            sanitizedName: name,
            file: path.basename(backupFile),
            ...sizeDetails,
        });
        const commonBackupLimit = Number(getConfigValue('backups.common.numberOfBackups', 50, 'number'));
        // Preserve the just-written backup across rapid saves that land within one clock tick.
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
        // Keep the console format string static so chat names cannot inject format specifiers.
        console.error('Could not backup chat for %s', name, err);
    }
}

/**
 * Writes or hard-links a pre-write chat backup before mutating the active chat file.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string|Buffer|(() => string|Buffer)} dataOrGetter Serialized chat or lazy getter.
 * @param {string} [handle] User handle for diagnostic logging.
 * @param {{ normalizedHash?: string|null, byteLength?: number, hardLinkContext?: { latestPath?: string, latestTuple?: any, latestSha?: string|null } | null }} [options] Optional precomputed backup metadata.
 */
export function backupChatPreWrite(directory, name, dataOrGetter, handle = '', options = undefined) {
    const originalName = name;
    try {
        if (!isBackupEnabled) {
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'disabled' });
            return { skipped: true };
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'missing-directory' });
        }
        name = getBackupKey(name);
        const prefix = `${CHAT_PRE_WRITE_BACKUPS_PREFIX}${name}_`;
        /** @type {string|Buffer|null} */
        let materializedData = typeof dataOrGetter === 'function' ? null : dataOrGetter;
        /** @returns {string|Buffer} */
        const getData = () => {
            if (materializedData === null) {
                materializedData = typeof dataOrGetter === 'function' ? dataOrGetter() : '';
            }
            return materializedData;
        };

        const normalizedHash = options?.normalizedHash ?? computeNormalizedBackupHash(getData());
        const sizeDetails = getSerializedBackupSizeDetails(
            isBackupLoggingEnabled ? getData() : '',
            options?.byteLength,
        );

        const { isDuplicate, latestInfo } = checkDuplicateChatBackup(directory, prefix, normalizedHash);
        if (isDuplicate) {
            logBackupEvent('chat-backup-skipped', {
                type: 'pre-write',
                handle,
                chat: originalName,
                sanitizedName: name,
                reason: 'duplicate',
                ...sizeDetails,
            });
            return { duplicate: true, normalizedHash };
        }

        const backupFile = path.join(directory, `${CHAT_PRE_WRITE_BACKUPS_PREFIX}${name}_${generateTimestamp()}_${uuidv4()}.jsonl`);
        let linked = false;
        let writtenTuple = null;
        let bumpedSourceMtime = false;

        // Hard-link the already-durable `.latest.jsonl` before it is replaced by rename.
        const hardLinkContext = options?.hardLinkContext;
        if (hardLinkContext?.latestPath && hardLinkContext?.latestTuple) {
            const linkResult = tryHardLinkPreWriteBackupSync(
                hardLinkContext.latestPath,
                backupFile,
                hardLinkContext.latestTuple,
                latestInfo ? latestInfo.mtimeNs : null,
                hardLinkContext.latestSha ?? null,
            );
            if (linkResult.linked) {
                linked = true;
                writtenTuple = linkResult.tuple;
                bumpedSourceMtime = linkResult.bumpedMtime;
            }
        }

        if (!linked) {
            tryWriteFileSync(backupFile, getData());
            // Keep copy-fallback backup mtimes monotonic across rapid saves before caching or pruning.
            writtenTuple = ensureBackupMtimeAfterSync(backupFile, latestInfo ? latestInfo.mtimeNs : null);
        }

        if (writtenTuple && isReliablePathStatTuple(writtenTuple)) {
            backupDedupeCache.set(directory, prefix, {
                filePath: backupFile,
                tuple: writtenTuple,
                size: writtenTuple.size,
                normalizedHash,
            });
        }

        logBackupEvent('chat-backup-written', {
            type: 'pre-write',
            handle,
            chat: originalName,
            sanitizedName: name,
            file: path.basename(backupFile),
            ...sizeDetails,
        });
        // Preserve the just-written backup across rapid saves that land within one clock tick.
        const pruneOptions = { preserveFilePath: backupFile };
        pruneBackupsByPrefix(directory, prefix, PRE_WRITE_BACKUP_RING_SIZE, [], pruneOptions);
        if (isNaN(maxTotalChatBackups) || maxTotalChatBackups < 0) {
            return { duplicate: false, normalizedHash, bumpedSourceMtime, linked, writtenTuple };
        }
        pruneBackupsByPrefix(directory, CHAT_PRE_WRITE_BACKUPS_PREFIX, maxTotalChatBackups, [], pruneOptions);
        return { duplicate: false, normalizedHash, bumpedSourceMtime, linked, writtenTuple };
    } catch (err) {
        // Keep the console format string static so chat names cannot inject format specifiers.
        console.error('Could not create pre-write chat backup for %s', name, err);
        throw err;
    }
}

/**
 * @type {Map<string, import('lodash').DebouncedFunc<typeof backupChat>>}
 */
const backupFunctions = new Map();

// Track active deferred save sequences (e.g. multi-step in-chat agent runs) so one pre-write
// snapshot captures the pre-run on-disk state and later in-flight passes skip redundant churn (#373).
const deferredPreWriteBackupSequences = new Map();

function normalizeDeferredBackupPath(filePath) {
    return path.resolve(filePath);
}

function hasDeferredSequenceId(deferSequenceId) {
    return deferSequenceId !== undefined && deferSequenceId !== null && String(deferSequenceId).trim().length > 0;
}

export function clearActiveDeferredChatPreWrites() {
    deferredPreWriteBackupSequences.clear();
}

export function getDeferredPreWriteBackupDecision({
    filePath,
    deferBackup,
    deferSequenceId,
}) {
    const normalizedPath = normalizeDeferredBackupPath(filePath);
    const hasSequence = hasDeferredSequenceId(deferSequenceId);
    const activeSequence = deferredPreWriteBackupSequences.get(normalizedPath);

    // No token means this is an unrelated ordinary save. It must always retain
    // normal pre-write backup behavior and clear any stale abandoned sequence.
    if (!hasSequence) {
        return {
            normalizedPath,
            shouldCreateBackup: true,
            closeSequence: false,
            clearActiveSequenceAfterSuccess: Boolean(activeSequence),
        };
    }

    if (deferBackup === true) {
        if (activeSequence === deferSequenceId) {
            return {
                normalizedPath,
                shouldCreateBackup: false,
                closeSequence: false,
            };
        }

        // First save of this sequence preserves the pre-turn baseline.
        return {
            normalizedPath,
            shouldCreateBackup: true,
            beginSequence: true,
            closeSequence: false,
        };
    }

    // Closing save: only the matching sequence may skip the redundant backup.
    if (activeSequence === deferSequenceId) {
        return {
            normalizedPath,
            shouldCreateBackup: false,
            closeSequence: true,
        };
    }

    return {
        normalizedPath,
        shouldCreateBackup: true,
        closeSequence: false,
    };
}

export function commitDeferredPreWriteBackupDecision(decision, deferSequenceId) {
    if (decision.beginSequence) {
        deferredPreWriteBackupSequences.set(
            decision.normalizedPath,
            deferSequenceId,
        );
    }

    if (decision.closeSequence || decision.clearActiveSequenceAfterSuccess) {
        deferredPreWriteBackupSequences.delete(decision.normalizedPath);
    }
}

export function clearDeferredPreWriteBackupSequence(filePath) {
    deferredPreWriteBackupSequences.delete(
        normalizeDeferredBackupPath(filePath),
    );
}

/**
 * Gets a backup function for a user and chat.
 * Throttling is keyed per user and chat so that rapid saves in one chat cannot
 * swallow the throttled backup of another chat saved in the same window.
 * @param {string} handle User handle
 * @param {string} name The name of the chat, as passed to backupChat
 * @returns {typeof backupChat} Backup function
 */
export function getBackupFunction(handle, name) {
    const key = `${handle} ${name}`;
    if (!backupFunctions.has(key)) {
        backupFunctions.set(key, _.throttle(backupChat, throttleInterval, { leading: true, trailing: true }));
    }
    return backupFunctions.get(key) || (() => { });
}

process.on('exit', () => {
    for (const func of backupFunctions.values()) {
        func.flush();
    }
});
