import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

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

const isBackupLoggingEnabled = !!getConfigValue('backups.chat.logging', false, 'boolean');

export const CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX = 'chat_forced_overwrite_';
export const CHAT_PRE_WRITE_BACKUPS_PREFIX = 'chat_pre_write_';
export const CHAT_BACKUPS_PREFIX = 'chat_';
const PRE_WRITE_BACKUP_RING_SIZE = 3;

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

export function getChatBackupType(backupPrefix) {
    if (backupPrefix === CHAT_FORCED_OVERWRITE_BACKUPS_PREFIX) {
        return 'forced-overwrite';
    }

    if (backupPrefix === CHAT_PRE_WRITE_BACKUPS_PREFIX) {
        return 'pre-write';
    }

    return 'regular';
}

// Dedupe regular and pre-write backups via stat-validated normalized SHA-256 hashes.
export function checkDuplicateChatBackup(directory, prefix, incomingNormalizedHash) {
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
 * Writes or hard-links a pre-write chat backup before mutating the active chat file.
 * The backup settings come from the caller because the chats endpoint owns them.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string|Buffer|(() => string|Buffer)} dataOrGetter Serialized chat or lazy getter.
 * @param {string} handle User handle for diagnostic logging.
 * @param {{ enabled: boolean, backupKey: string, maxTotalBackups: number, normalizedHash?: string|null, byteLength?: number, hardLinkContext?: { latestPath?: string, latestTuple?: any, latestSha?: string|null } | null }} options Backup settings and optional precomputed backup metadata. `backupKey` is the filename key of `name`.
 */
export function backupChatPreWrite(directory, name, dataOrGetter, handle, options) {
    const originalName = name;
    try {
        if (!options.enabled) {
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'disabled' });
            return { skipped: true };
        }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
            logBackupEvent('chat-backup-skipped', { type: 'pre-write', handle, chat: originalName, reason: 'missing-directory' });
        }
        name = options.backupKey;
        const prefix = `${CHAT_PRE_WRITE_BACKUPS_PREFIX}${name}_`;
        /** @type {string|Buffer|null} */
        let materializedData = typeof dataOrGetter === 'function' ? null : dataOrGetter;
        /** @returns {string|Buffer} */
        const getData = () => {
            if (materializedData === null) {
                materializedData = /** @type {() => string|Buffer} */ (dataOrGetter)();
            }
            return materializedData;
        };

        const normalizedHash = options.normalizedHash ?? computeNormalizedBackupHash(getData());
        const sizeDetails = getSerializedBackupSizeDetails(
            isBackupLoggingEnabled ? getData() : '',
            options.byteLength,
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
        const hardLinkContext = options.hardLinkContext;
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
        const { maxTotalBackups } = options;
        if (isNaN(maxTotalBackups) || maxTotalBackups < 0) {
            return { duplicate: false, normalizedHash, bumpedSourceMtime, linked, writtenTuple };
        }
        pruneBackupsByPrefix(directory, CHAT_PRE_WRITE_BACKUPS_PREFIX, maxTotalBackups, [], pruneOptions);
        return { duplicate: false, normalizedHash, bumpedSourceMtime, linked, writtenTuple };
    } catch (err) {
        // Keep the console format string static so chat names cannot inject format specifiers.
        console.error('Could not create pre-write chat backup for %s', name, err);
        throw err;
    }
}

// Track active deferred save sequences (e.g. multi-step in-chat agent runs) so one pre-write
// snapshot captures the pre-run on-disk state and later in-flight passes skip redundant churn (#373).
const deferredPreWriteBackupSequences = new Map();

function normalizeDeferredBackupPath(filePath) {
    // SillyBunny: NTFS paths are case-insensitive, so normalize drive and path casing on Windows.
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function hasDeferredSequenceId(deferSequenceId) {
    return deferSequenceId !== undefined && deferSequenceId !== null && String(deferSequenceId).trim().length > 0;
}

export function clearActiveDeferredChatPreWrites() {
    deferredPreWriteBackupSequences.clear();
}

function decideDeferredPreWriteBackup({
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

        // First save of this sequence: preserve the pre-turn baseline.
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

    // A closing save with no matching active sequence is an ordinary save.
    return {
        normalizedPath,
        shouldCreateBackup: true,
        closeSequence: false,
    };
}

/**
 * Decides whether a save needs a pre-write backup, given the deferred sequence it belongs to.
 * The sequence state changes only when the caller commits the decision after the save succeeded.
 * @param {{ filePath: string, deferBackup?: boolean, deferSequenceId?: string }} save The save that is about to run.
 * @returns {{ shouldCreateBackup: boolean, closeSequence: boolean, commit: (outcome: { wroteChanges: boolean }) => void }}
 */
export function getDeferredPreWriteBackupDecision({ filePath, deferBackup, deferSequenceId }) {
    const decision = decideDeferredPreWriteBackup({ filePath, deferBackup, deferSequenceId });
    return {
        shouldCreateBackup: decision.shouldCreateBackup,
        closeSequence: decision.closeSequence,
        commit({ wroteChanges }) {
            // A no-op cannot open a sequence: it has not captured a pre-write snapshot yet.
            if (decision.beginSequence && !wroteChanges) {
                return;
            }

            if (decision.beginSequence) {
                deferredPreWriteBackupSequences.set(decision.normalizedPath, deferSequenceId);
            }

            if (decision.closeSequence || decision.clearActiveSequenceAfterSuccess) {
                deferredPreWriteBackupSequences.delete(decision.normalizedPath);
            }
        },
    };
}

export function clearDeferredPreWriteBackupSequence(filePath) {
    deferredPreWriteBackupSequences.delete(
        normalizeDeferredBackupPath(filePath),
    );
}
