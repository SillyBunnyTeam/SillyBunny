import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { TextDecoder } from 'node:util';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { resizeFileSync, writeAllSync } from './durable-file-write.js';
import { fsyncDirectorySync } from './util.js';
import { runtimeHasZeroPathStatDev, sameFileDev, sameFileIdentity } from './file-identity.js';

const fatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

const CHAT_STATE_CACHE_MAX_BYTES = process.env.SILLYBUNNY_ANDROID_APP === '1'
    ? 24 * 1024 * 1024
    : 96 * 1024 * 1024;

const CHAT_INFO_CACHE_MAX_BYTES = process.env.SILLYBUNNY_ANDROID_APP === '1'
    ? 8 * 1024 * 1024
    : 32 * 1024 * 1024;

const CHAT_INFO_CACHE_MAX_ENTRIES = 2000;
const BACKUP_DEDUPE_CACHE_MAX_ENTRIES = 512;
/**
 * Timestamps that are all multiples of this value come from a volume that stores coarse timestamps:
 * whole seconds, the 2 second modification time of FAT, and the 10 ms units of FAT creation times and exFAT.
 * A filesystem that keeps nanoseconds produces such a value by chance only about once in 10^7 stamps.
 */
const COARSE_TIMESTAMP_MODULO_NS = 10_000_000n;

/**
 * A filesystem stamps a write with a clock that advances once per tick, so two writes within one tick
 * leave the same (mtime, ctime). A cached tuple therefore proves "unchanged" only when the cache validated
 * the file at least this long after the file's newest timestamp. Any later write then falls into a later tick.
 * The margin must stay above the coarsest tick of a supported platform (Linux 4 to 10 ms, Windows about 16 ms).
 */
export const STAT_TIMESTAMP_RACY_MARGIN_NS = 100_000_000n;

const WINDOWS_RETRY_DELAYS_MS = [50, 125, 250];
const HARDLINK_FALLBACK_ERROR_CODES = new Set([
    'EXDEV',
    'EPERM',
    'ENOTSUP',
    'EEXIST',
    'EMLINK',
    'ENOSYS',
    'EACCES',
    'EBUSY',
    'EROFS',
    'ENOENT',
    'EINVAL',
    'UNKNOWN',
]);

function isPlainObject(value) {
    if (value === null || typeof value !== 'object') {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/**
 * Computes a SHA-256 hex digest for a string or Buffer.
 * @param {string|Buffer|Uint8Array} data Input bytes or UTF-8 string
 * @returns {string} Hex digest
 */
export function computeSha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Extracts the 5-field bigint stat tuple used to validate cached file state.
 * @param {import('node:fs').BigIntStats|null|undefined} stats BigInt stat result
 * @returns {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null}
 */
export function extractStatTuple(stats) {
    if (!stats || typeof stats.size !== 'bigint') {
        return null;
    }
    return {
        dev: stats.dev,
        ino: stats.ino,
        size: stats.size,
        mtimeNs: stats.mtimeNs,
        ctimeNs: stats.ctimeNs,
    };
}

/**
 * Returns true only when all 5 stat fields are non-zero (or `dev === 0n` is explicitly tolerated
 * for Windows libuv < 1.51 path-based stats) and the timestamps do not look like those of a coarse volume
 * (see `COARSE_TIMESTAMP_MODULO_NS`).
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} tuple
 * @param {{ allowZeroDev?: boolean }} [options]
 * @returns {boolean}
 */
export function isReliableStatTuple(tuple, { allowZeroDev = false } = {}) {
    if (!tuple) {
        return false;
    }
    if ((!allowZeroDev && tuple.dev === 0n) || tuple.ino === 0n || tuple.size === 0n || tuple.mtimeNs === 0n || tuple.ctimeNs === 0n) {
        return false;
    }
    if (tuple.mtimeNs % COARSE_TIMESTAMP_MODULO_NS === 0n && tuple.ctimeNs % COARSE_TIMESTAMP_MODULO_NS === 0n) {
        return false;
    }
    return true;
}

/**
 * Runtime stat-tuple reliability check that tolerates Windows libuv < 1.51 path stats reporting `dev === 0n`.
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} tuple
 * @returns {boolean}
 */
export function isReliablePathStatTuple(tuple) {
    return isReliableStatTuple(tuple, { allowZeroDev: runtimeHasZeroPathStatDev });
}

/**
 * Wall-clock time in nanoseconds, comparable with file timestamps of a local filesystem.
 * @returns {bigint}
 */
export function currentTimeNs() {
    return BigInt(Date.now()) * 1_000_000n;
}

/**
 * Attaches the instant at which a stat tuple was validated against the file's content.
 * Take `validatedAtNs` before the content was read, or right after the stat of a file this process wrote.
 * @template {object} T
 * @param {T|null|undefined} tuple
 * @param {bigint} [validatedAtNs]
 * @returns {(T & { validatedAtNs: bigint })|null}
 */
export function withValidationTime(tuple, validatedAtNs = currentTimeNs()) {
    return tuple ? { ...tuple, validatedAtNs } : null;
}

function toTimestampNs(value) {
    return typeof value === 'bigint' ? value : BigInt(Math.round(Number(value) * 1_000_000));
}

/**
 * Returns true when a write that happened after the tuple was validated could still leave the same
 * (mtime, ctime) as `tuple`, so that an equal stat tuple does not prove that the content is unchanged.
 * A tuple without a validation time, or with timestamps ahead of it, is racy.
 * @param {{ mtimeNs: bigint|number, ctimeNs: bigint|number, validatedAtNs?: bigint }|null|undefined} tuple
 * @returns {boolean}
 */
export function isStatTupleRacy(tuple) {
    if (!tuple || typeof tuple.validatedAtNs !== 'bigint') {
        return true;
    }
    const mtimeNs = toTimestampNs(tuple.mtimeNs);
    const ctimeNs = toTimestampNs(tuple.ctimeNs);
    const newestNs = mtimeNs > ctimeNs ? mtimeNs : ctimeNs;
    return tuple.validatedAtNs - newestNs < STAT_TIMESTAMP_RACY_MARGIN_NS;
}

/**
 * Reads a regular file and checks that its bytes still hash to `expectedSha256`. Used to confirm a racy cache
 * hit (see `isStatTupleRacy`), where an equal stat tuple cannot rule out a write that kept the tuple.
 * The validation time is taken before the read starts, because a write that lands during the read can
 * leave the content this function hashed behind the timestamps it reports.
 * @param {string} filePath
 * @param {string|null|undefined} expectedSha256
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null} [expectedTuple] When given, the file must also still carry this stat tuple
 * @returns {{ tuple: { dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }, validatedAtNs: bigint }|null} The stat tuple of the file and the time of its validation, or null when the content is not the expected one or could not be read stably
 */
export function confirmFileContentSync(filePath, expectedSha256, expectedTuple = null) {
    if (!expectedSha256) {
        return null;
    }
    const validatedAtNs = currentTimeNs();
    let descriptor;
    try {
        descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        const initialStats = fs.fstatSync(descriptor, { bigint: true });
        if (!initialStats.isFile()) {
            return null;
        }
        const data = fs.readFileSync(descriptor);
        const tuple = extractStatTuple(fs.fstatSync(descriptor, { bigint: true }));
        if (!statTuplesEqualExceptCtime(extractStatTuple(initialStats), tuple)
            || (expectedTuple && !statTuplesEqual(tuple, expectedTuple))
            || computeSha256(data) !== expectedSha256) {
            return null;
        }
        return { tuple, validatedAtNs };
    } catch {
        return null;
    } finally {
        if (descriptor !== undefined) {
            try {
                fs.closeSync(descriptor);
            } catch {
                // The content check already has its result.
            }
        }
    }
}

/**
 * Compares two 5-field bigint stat tuples, tolerating `dev === 0n` on Windows libuv < 1.51
 * and requiring exact equality on `ino`, `size`, `mtimeNs`, and `ctimeNs`.
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} left
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} right
 * @returns {boolean}
 */
export function statTuplesEqual(left, right) {
    return statTuplesEqualExceptCtime(left, right) && left.ctimeNs === right.ctimeNs;
}

/**
 * Compares two stat tuples like `statTuplesEqual()`, but without `ctimeNs`. Antivirus software, backup tools and file
 * sync change the metadata of a file and leave its content, so a tuple that differs only in `ctimeNs` proves neither
 * that the content changed nor that it is the same. The caller must then compare the content.
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} left
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null|undefined} right
 * @returns {boolean}
 */
export function statTuplesEqualExceptCtime(left, right) {
    return Boolean(left && right)
        && sameFileDev(left.dev, right.dev)
        && left.ino === right.ino
        && left.size === right.size
        && left.mtimeNs === right.mtimeNs;
}

// SillyBunny: reads a chat file together with its path and descriptor identity and checks both again afterwards, so a save can tell that the file changed while it was read (ESTALE) and stops before it overwrites newer data.
export function readChatFileSnapshot(filePath) {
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

export function assertChatFileSnapshotCurrent(filePath, expectedSnapshot) {
    const currentSnapshot = readChatFileSnapshot(filePath);
    if (!currentSnapshot
        || !sameFileIdentity(currentSnapshot.pathStats, expectedSnapshot.pathStats)
        || currentSnapshot.hash !== expectedSnapshot.hash) {
        throw Object.assign(new Error(`Chat file changed after it was checked: ${filePath}`), { code: 'ESTALE' });
    }
}

// SillyBunny: like upstream's integrity check, a new change time alone does not refuse a save. The content decides then, and also for a tuple that does not prove it.
export function assertChatFileStatTupleCurrent(filePath, expectedStatTuple, expectedSha256, { provesContent }) {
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

/**
 * Validates that a Buffer or Uint8Array contains strictly valid UTF-8 byte sequences.
 * @param {Buffer|Uint8Array} buffer
 * @returns {boolean}
 */
export function isValidUtf8Buffer(buffer) {
    if (!(buffer instanceof Uint8Array)) {
        return false;
    }
    try {
        fatalUtf8Decoder.decode(buffer);
        return true;
    } catch {
        return false;
    }
}

/**
 * Extracts a comparable stat tuple from `BigIntStats` (preferred, avoiding NTFS 64-bit `ino` precision loss)
 * or standard number-based `Stats` for ChatInfo caching.
 * Returns null when fields are missing/zero (except `dev === 0` on Windows libuv < 1.51) or appear to come from a coarse 1-second filesystem.
 * @param {import('node:fs').BigIntStats|import('node:fs').Stats|null|undefined} stats
 * @returns {{ dev: bigint|number, ino: bigint|number, size: bigint|number, mtimeNs: bigint|number, ctimeNs: bigint|number }|null}
 */
function extractChatInfoStatTuple(stats) {
    if (!stats) {
        return null;
    }
    const allowZeroDev = runtimeHasZeroPathStatDev;
    if (typeof stats.size === 'bigint') {
        const tuple = extractStatTuple(stats);
        return isReliableStatTuple(tuple, { allowZeroDev }) ? tuple : null;
    }
    if (typeof stats.dev !== 'number' || !Number.isFinite(stats.dev) || (!allowZeroDev && stats.dev === 0)
        || typeof stats.ino !== 'number' || !Number.isFinite(stats.ino) || stats.ino === 0
        || typeof stats.size !== 'number' || !Number.isFinite(stats.size) || stats.size <= 0
        || typeof stats.mtimeMs !== 'number' || !Number.isFinite(stats.mtimeMs) || stats.mtimeMs === 0
        || typeof stats.ctimeMs !== 'number' || !Number.isFinite(stats.ctimeMs) || stats.ctimeMs === 0) {
        return null;
    }
    const coarseModuloMs = Number(COARSE_TIMESTAMP_MODULO_NS / 1_000_000n);
    const isCoarseMtime = Number.isInteger(stats.mtimeMs) && stats.mtimeMs % coarseModuloMs === 0;
    const isCoarseCtime = Number.isInteger(stats.ctimeMs) && stats.ctimeMs % coarseModuloMs === 0;
    if (isCoarseMtime && isCoarseCtime) {
        return null;
    }
    return {
        dev: stats.dev,
        ino: stats.ino,
        size: stats.size,
        mtimeNs: stats.mtimeMs,
        ctimeNs: stats.ctimeMs,
    };
}

/**
 * Resolves a canonical cache key for a chat path using `realpathSync` when available,
 * walking up ancestor directories when the file or parent directories have already been deleted.
 * Callers must check `lstatSync` first so file symlinks never hit cached entries for their targets.
 * @param {string} filePath
 * @returns {string}
 */
export function getCanonicalChatCacheKey(filePath) {
    const absolutePath = path.resolve(filePath);
    let current = absolutePath;
    const trailingSegments = [];
    let resolved = absolutePath;
    while (true) {
        try {
            const realCurrent = fs.realpathSync(current);
            resolved = trailingSegments.length > 0
                ? path.join(realCurrent, ...trailingSegments.reverse())
                : realCurrent;
            break;
        } catch {
            const parent = path.dirname(current);
            if (parent === current) {
                resolved = absolutePath;
                break;
            }
            trailingSegments.push(path.basename(current));
            current = parent;
        }
    }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** @type {{ point: string, action: (point: string) => void }|null} */
let armedChatIoFault = null;

/**
 * Crash-test seam: runs `action` when the in-place writer or the save path reaches the fault point `point`.
 * Nothing reads the environment or the configuration, so only code that imports this function can arm a
 * fault, and a production process cannot be made to stop in the middle of a chat write.
 * Call it without arguments to disarm.
 * @param {string|null} [point] Fault point name, such as `after_barrier_1`
 * @param {((point: string) => void)|null} [action]
 */
export function armChatIoFault(point = null, action = null) {
    armedChatIoFault = point && typeof action === 'function' ? { point, action } : null;
}

/**
 * @param {string} point Fault point name
 * @returns {boolean} Whether a fault is armed at `point`
 */
function isChatIoFaultArmed(point) {
    return armedChatIoFault?.point === point;
}

/**
 * Runs the action armed by `armChatIoFault` for `point`. Does nothing when no fault is armed there.
 * @param {string} point Fault injection point name
 */
export function maybeInjectChatIoFault(point) {
    if (armedChatIoFault?.point === point) {
        armedChatIoFault.action(point);
    }
}

/**
 * Returns the exact raw UTF-8 text of a ChatStateCache entry.
 * @param {object} entry
 * @returns {string}
 */
export function getEntryRawText(entry) {
    if (entry.rawBuffer) {
        return entry.rawBuffer.toString('utf8');
    }
    return entry.lines.join('\n');
}

/**
 * Returns a copy of the exact raw Buffer bytes of a ChatStateCache entry, so the caller can change it freely.
 * @param {object} entry
 * @returns {Buffer}
 */
export function getEntryRawBuffer(entry) {
    if (entry.rawBuffer) {
        return Buffer.from(entry.rawBuffer);
    }
    return Buffer.from(entry.lines.join('\n'), 'utf8');
}

function deepFreeze(value) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }
    }
    return value;
}

/**
 * Copies the parts of an entry that a caller can also hold, so that nothing a caller does to its own objects
 * reaches the cache and nothing that the cache hands out can be used to change it. The header is stored as the
 * JSON round trip of the caller's header, which is what a fresh read of the saved row produces.
 * @param {{ header?: object|null, lines?: string[], rawBuffer?: Buffer|null }} entryData
 */
function isolateChatStateEntryData(entryData) {
    return {
        header: entryData.header ? deepFreeze(JSON.parse(JSON.stringify(entryData.header))) : entryData.header,
        lines: Array.isArray(entryData.lines) ? Object.freeze([...entryData.lines]) : entryData.lines,
        rawBuffer: entryData.rawBuffer ? Buffer.from(entryData.rawBuffer) : entryData.rawBuffer,
    };
}

function estimateChatStateEntryBytes(entry) {
    const fileSize = typeof entry.size === 'bigint' ? Number(entry.size) : Number(entry.size || 0);
    const lineOverhead = Array.isArray(entry.lines) ? entry.lines.length * 64 : 0;
    const rawBufferBytes = entry.rawBuffer ? entry.rawBuffer.byteLength : 0;
    return Math.max(0, fileSize * 2) + lineOverhead + rawBufferBytes + 1024;
}

/**
 * Per-process byte-capped LRU cache for validated active chat state.
 */
export class ChatStateCache {
    /**
     * @param {number} [maxBytes]
     */
    constructor(maxBytes = CHAT_STATE_CACHE_MAX_BYTES) {
        this.maxBytes = Math.max(0, Number(maxBytes) || 0);
        /** @type {Map<string, any>} */
        this.entries = new Map();
        this.totalBytes = 0;
    }

    /**
     * Retrieves an entry by canonical key and promotes it to MRU.
     * @param {string} filePath
     * @returns {any|null}
     */
    get(filePath) {
        const key = getCanonicalChatCacheKey(filePath);
        const entry = this.entries.get(key);
        if (!entry) {
            return null;
        }
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry;
    }

    /**
     * Retrieves a cached entry only if `stats` describes a regular file whose 5-field stat tuple
     * is reliable and matches the cached entry exactly. An entry validated within the racy-timestamp
     * margin of its file's newest timestamp is served only after its bytes are read and hashed again;
     * the entry is dropped when they differ.
     * @param {string} filePath
     * @param {import('node:fs').BigIntStats} stats
     * @returns {any|null}
     */
    getIfStatMatches(filePath, stats) {
        if (!stats || stats.isSymbolicLink() || !stats.isFile()) {
            return null;
        }
        const tuple = extractStatTuple(stats);
        if (!isReliablePathStatTuple(tuple)) {
            return null;
        }
        const entry = this.get(filePath);
        if (!entry) {
            return null;
        }
        if (!statTuplesEqual(tuple, entry)) {
            return null;
        }
        if (isStatTupleRacy(entry)) {
            const confirmed = confirmFileContentSync(filePath, entry.sha256, tuple);
            if (!confirmed) {
                this.invalidate(filePath);
                return null;
            }
            entry.validatedAtNs = confirmed.validatedAtNs;
        }
        return entry;
    }

    /**
     * Stores or replaces an entry for `filePath`, evicting LRU entries to remain within `maxBytes`.
     * `entryData.validatedAtNs` is the time at which the entry's content was read or written (see `withValidationTime`).
     * The entry keeps its own copies of `header`, `lines` and `rawBuffer`; the header and the lines are frozen.
     * @param {string} filePath
     * @param {object} entryData
     * @returns {any|null}
     */
    set(filePath, entryData) {
        const tuple = extractStatTuple(entryData);
        if (!isReliablePathStatTuple(tuple)) {
            this.invalidate(filePath);
            return null;
        }
        const key = getCanonicalChatCacheKey(filePath);
        const estimatedBytes = estimateChatStateEntryBytes(entryData);
        const existing = this.entries.get(key);
        if (existing) {
            this.totalBytes -= existing.estimatedBytes;
            this.entries.delete(key);
        }
        if (this.maxBytes <= 0 || estimatedBytes > this.maxBytes) {
            return null;
        }
        const entry = {
            ...entryData,
            ...isolateChatStateEntryData(entryData),
            validatedAtNs: typeof entryData.validatedAtNs === 'bigint' ? entryData.validatedAtNs : currentTimeNs(),
            key,
            estimatedBytes,
        };
        this.entries.set(key, entry);
        this.totalBytes += estimatedBytes;
        while (this.totalBytes > this.maxBytes && this.entries.size > 0) {
            const oldestKey = this.entries.keys().next().value;
            const oldest = this.entries.get(oldestKey);
            this.entries.delete(oldestKey);
            if (oldest) {
                this.totalBytes -= oldest.estimatedBytes;
            }
        }
        return entry;
    }

    /**
     * Updates mutable recovery/backup metadata fields on an existing cached entry if present.
     * @param {string} filePath
     * @param {object} patch
     */
    update(filePath, patch) {
        const key = getCanonicalChatCacheKey(filePath);
        const entry = this.entries.get(key);
        if (!entry) {
            return;
        }
        Object.assign(entry, patch);
    }

    /**
     * Removes any cached entry for `filePath`.
     * @param {string} filePath
     */
    invalidate(filePath) {
        if (!filePath) {
            return;
        }
        const keys = new Set([
            getCanonicalChatCacheKey(filePath),
            process.platform === 'win32' ? path.resolve(filePath).toLowerCase() : path.resolve(filePath),
        ]);
        for (const key of keys) {
            const existing = this.entries.get(key);
            if (existing) {
                this.totalBytes -= existing.estimatedBytes;
                this.entries.delete(key);
            }
        }
    }

    clear() {
        this.entries.clear();
        this.totalBytes = 0;
    }

    getStats() {
        return {
            entries: this.entries.size,
            totalBytes: this.totalBytes,
            maxBytes: this.maxBytes,
        };
    }
}

/**
 * Bounded stat-tuple LRU cache for `getChatInfo` summaries.
 */
class ChatInfoCache {
    /**
     * @param {number} [maxEntries]
     * @param {number} [maxBytes]
     */
    constructor(maxEntries = CHAT_INFO_CACHE_MAX_ENTRIES, maxBytes = CHAT_INFO_CACHE_MAX_BYTES) {
        this.maxEntries = Math.max(0, Number(maxEntries) || 0);
        this.maxBytes = Math.max(0, Number(maxBytes) || 0);
        /** @type {Map<string, any>} */
        this.entries = new Map();
        this.totalBytes = 0;
    }

    /**
     * @param {string} filePath
     * @param {import('node:fs').Stats | import('node:fs').BigIntStats} stats
     * @param {number} previewLimit
     * @returns {any|null}
     */
    getIfStatMatches(filePath, stats, previewLimit = 0) {
        const tuple = extractChatInfoStatTuple(stats);
        if (!tuple) {
            return null;
        }
        const key = getCanonicalChatCacheKey(filePath);
        const entry = this.entries.get(key);
        if (!entry) {
            return null;
        }
        if (!sameFileDev(entry.dev, tuple.dev)
            || entry.ino !== tuple.ino
            || entry.size !== tuple.size
            || entry.mtimeNs !== tuple.mtimeNs
            || entry.ctimeNs !== tuple.ctimeNs) {
            return null;
        }
        if (previewLimit > 0 && entry.previewLimitCached < previewLimit) {
            return null;
        }
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry;
    }

    /**
     * Caches a summary only when the file's timestamps leave no racy window: a summary has no content hash to
     * confirm a later hit with, so a file changed within the margin before `validatedAtNs` is not cached.
     * @param {string} filePath
     * @param {import('node:fs').Stats | import('node:fs').BigIntStats} stats Stat taken before the file was scanned
     * @param {object} infoEntry
     * @param {bigint} [validatedAtNs] Time taken before `stats` was read
     */
    set(filePath, stats, infoEntry, validatedAtNs = currentTimeNs()) {
        const tuple = extractChatInfoStatTuple(stats);
        if (!tuple || isStatTupleRacy({ ...tuple, validatedAtNs }) || this.maxEntries <= 0 || this.maxBytes <= 0) {
            return;
        }
        const key = getCanonicalChatCacheKey(filePath);
        const estimatedBytes = 512
            + (typeof infoEntry.mes === 'string' ? infoEntry.mes.length * 2 : 0)
            + (infoEntry.chatMetadataJson ? infoEntry.chatMetadataJson.length * 2 : 0)
            + (infoEntry.previewMessagesJson ? infoEntry.previewMessagesJson.length * 2 : 0);
        const existing = this.entries.get(key);
        if (existing) {
            this.totalBytes -= existing.estimatedBytes;
            this.entries.delete(key);
        }
        if (estimatedBytes > this.maxBytes) {
            return;
        }
        const entry = {
            ...tuple,
            ...infoEntry,
            estimatedBytes,
        };
        this.entries.set(key, entry);
        this.totalBytes += estimatedBytes;
        while ((this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) && this.entries.size > 0) {
            const oldestKey = this.entries.keys().next().value;
            const oldest = this.entries.get(oldestKey);
            this.entries.delete(oldestKey);
            if (oldest) {
                this.totalBytes -= oldest.estimatedBytes;
            }
        }
    }

    invalidate(filePath) {
        if (!filePath) {
            return;
        }
        const keys = new Set([
            getCanonicalChatCacheKey(filePath),
            process.platform === 'win32' ? path.resolve(filePath).toLowerCase() : path.resolve(filePath),
        ]);
        for (const key of keys) {
            const existing = this.entries.get(key);
            if (existing) {
                this.totalBytes -= existing.estimatedBytes;
                this.entries.delete(key);
            }
        }
    }

    clear() {
        this.entries.clear();
        this.totalBytes = 0;
    }
}

const MAX_BACKUP_MTIME_FLOOR_DIRS = 64;
const MAX_BACKUP_MTIME_FUTURE_SKEW_MS = 60_000;
const MAX_VALID_DATE_MS = 8_640_000_000_000_000;
/** @type {Map<string, bigint>} */
const backupMtimeFloorByDir = new Map();

function normalizePathKey(filePath) {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function toMtimeFloorNs(value) {
    if (typeof value === 'bigint') {
        return value > 0n ? value : null;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        const wholeMs = Math.floor(value);
        const fracNs = Math.round((value - wholeMs) * 1_000_000);
        const ns = BigInt(wholeMs) * 1_000_000n + BigInt(fracNs);
        return ns > 0n ? ns : null;
    }
    return null;
}

function maxNullableBigInt(left, right) {
    if (left === null) {
        return right;
    }
    if (right === null) {
        return left;
    }
    return left >= right ? left : right;
}

function nextStrictMtimeMs(floorNs) {
    // Round up to whole milliseconds before adding 1 ms because libuv converts Date mtimes
    // through float64 seconds and can store a few hundred nanoseconds below the requested ms.
    return Number((floorNs + 999_999n) / 1_000_000n) + 1;
}

function sanitizeBackupFloorNs(mtimeNs, nowMs) {
    if (typeof mtimeNs !== 'bigint' || mtimeNs <= 0n) {
        return null;
    }
    // Reject far-future clock glitches so one skewed file cannot poison every backup mtime in the directory.
    const maxAllowedMs = Math.min(MAX_VALID_DATE_MS, nowMs + MAX_BACKUP_MTIME_FUTURE_SKEW_MS);
    const candidateMs = nextStrictMtimeMs(mtimeNs);
    if (!Number.isFinite(candidateMs) || candidateMs > maxAllowedMs) {
        return null;
    }
    return mtimeNs;
}

function getBackupMtimeFloorNs(directory) {
    return backupMtimeFloorByDir.get(normalizePathKey(directory)) ?? null;
}

function recordBackupMtimeFloorNs(directory, mtimeNs, nowMs = Date.now()) {
    if (typeof mtimeNs !== 'bigint' || mtimeNs <= 0n) {
        return;
    }
    const maxRecordNs = BigInt(Math.min(MAX_VALID_DATE_MS, nowMs + MAX_BACKUP_MTIME_FUTURE_SKEW_MS)) * 1_000_000n;
    if (mtimeNs > maxRecordNs) {
        return;
    }
    const key = normalizePathKey(directory);
    const previous = backupMtimeFloorByDir.get(key);
    if (previous !== undefined) {
        if (previous <= maxRecordNs && mtimeNs <= previous) {
            return;
        }
        backupMtimeFloorByDir.delete(key);
    } else if (backupMtimeFloorByDir.size >= MAX_BACKUP_MTIME_FLOOR_DIRS) {
        const oldestKey = backupMtimeFloorByDir.keys().next().value;
        if (oldestKey !== undefined) {
            backupMtimeFloorByDir.delete(oldestKey);
        }
    }
    backupMtimeFloorByDir.set(key, mtimeNs);
}

/**
 * Small bounded LRU cache mapping `(backupDirectory, prefix)` to its latest observed backup file metadata and normalized content hash.
 */
class BackupDedupeCache {
    constructor(maxEntries = BACKUP_DEDUPE_CACHE_MAX_ENTRIES) {
        this.maxEntries = maxEntries;
        /** @type {Map<string, any>} */
        this.entries = new Map();
    }

    _makeKey(directory, prefix) {
        const dirKey = normalizePathKey(directory);
        // SillyBunny: NTFS filenames are case-insensitive, so normalize backup prefixes on Windows.
        const prefixKey = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
        return `${dirKey}\0${prefixKey}`;
    }

    get(directory, prefix) {
        const key = this._makeKey(directory, prefix);
        const entry = this.entries.get(key);
        if (!entry) {
            return null;
        }
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry;
    }

    set(directory, prefix, value) {
        const key = this._makeKey(directory, prefix);
        this.entries.delete(key);
        this.entries.set(key, value);
        while (this.entries.size > this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            this.entries.delete(oldestKey);
        }
    }

    clear() {
        this.entries.clear();
        if (this === backupDedupeCache) {
            backupMtimeFloorByDir.clear();
        }
    }
}

export const chatStateCache = new ChatStateCache();
export const chatInfoCache = new ChatInfoCache();
export const backupDedupeCache = new BackupDedupeCache();

function serializeNormalizedBackupHeader(headerRecord) {
    if (isPlainObject(headerRecord) && isPlainObject(headerRecord.chat_metadata)) {
        const chatMetadata = { ...headerRecord.chat_metadata };
        delete chatMetadata.integrity;
        return JSON.stringify({ ...headerRecord, chat_metadata: chatMetadata });
    }
    return JSON.stringify(headerRecord);
}

/**
 * Computes the SHA-256 hash of `normalizeSerializedChatForBackupComparison(data)` without splitting
 * the entire serialized chat string or copying the body rows.
 * Matches legacy `normalizeSerializedChatForBackupComparison` byte-for-byte.
 * @param {string|Buffer} data Serialized chat JSONL
 * @returns {string} Hex SHA-256 digest
 */
export function computeNormalizedBackupHash(data) {
    const serialized = Buffer.isBuffer(data) ? data.toString('utf8') : String(data ?? '');
    const firstNewline = serialized.indexOf('\n');
    const firstLine = firstNewline === -1 ? serialized : serialized.slice(0, firstNewline);

    if (!firstLine) {
        return computeSha256(serialized);
    }

    try {
        const header = JSON.parse(firstLine);
        if (!isPlainObject(header?.chat_metadata)) {
            return computeSha256(serialized);
        }

        const hash = crypto.createHash('sha256');
        hash.update(serializeNormalizedBackupHeader(header));
        if (firstNewline !== -1) {
            hash.update(serialized.slice(firstNewline));
        }
        return hash.digest('hex');
    } catch {
        return computeSha256(serialized);
    }
}

/**
 * Stream-hashes a parsed header (without `chat_metadata.integrity`) and pre-serialized message rows
 * so backup deduplication avoids copying large chats into a single string.
 * @param {object} headerRecord Parsed chat header record
 * @param {string[]} messageLines Pre-serialized JSONL message lines
 * @returns {string} Hex SHA-256 digest matching `computeNormalizedBackupHash`
 */
export function computeNormalizedBackupHashFromLines(headerRecord, messageLines) {
    const hash = crypto.createHash('sha256');
    hash.update(serializeNormalizedBackupHeader(headerRecord));
    for (let index = 0; index < messageLines.length; index++) {
        hash.update('\n');
        hash.update(messageLines[index]);
    }
    return hash.digest('hex');
}

function isRetryableWindowsWriteError(error) {
    return process.platform === 'win32' && ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code);
}

function sleepSync(delayMs) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
}

function runWithWindowsRetries(operation) {
    let lastError;
    for (let attempt = 0; attempt <= WINDOWS_RETRY_DELAYS_MS.length; attempt++) {
        try {
            return { ok: true, value: operation() };
        } catch (error) {
            if (!isRetryableWindowsWriteError(error)) {
                throw error;
            }
            lastError = error;
            if (attempt < WINDOWS_RETRY_DELAYS_MS.length) {
                sleepSync(WINDOWS_RETRY_DELAYS_MS[attempt]);
            }
        }
    }
    return { ok: false, error: lastError };
}

function safeLstatTuple(filePath) {
    try {
        const tuple = extractStatTuple(fs.lstatSync(filePath, { bigint: true }));
        return withValidationTime(tuple);
    } catch {
        return null;
    }
}

/**
 * Atomically writes a durable file with exactly ONE file fsync (inside `write-file-atomic`)
 * plus one directory fsync on POSIX, avoiding the duplicate re-open + fsync performed by `tryWriteFileSync(..., { durable: true })`.
 * @param {string} filePath Target path
 * @param {string|Buffer} data File contents
 * @param {string|object} [options] Encoding or options passed to `write-file-atomic`
 * @returns {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null} Post-write stat tuple
 */
export function writeDurableAtomicFileSync(filePath, data, options = undefined) {
    const directory = path.dirname(filePath);
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
    }

    const atomicResult = runWithWindowsRetries(() => writeFileAtomicSync(filePath, data, options));
    if (atomicResult.ok) {
        fsyncDirectorySync(directory);
        return safeLstatTuple(filePath);
    }

    const encoding = typeof options === 'string' ? options : options?.encoding || 'utf8';
    const dataBuffer = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
    const createdTempPaths = new Set();
    let tempFilePath = null;
    try {
        const writeTempResult = runWithWindowsRetries(() => {
            const candidatePath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
            const fd = fs.openSync(candidatePath, 'wx');
            createdTempPaths.add(candidatePath);
            try {
                writeAllSync(fd, dataBuffer);
                resizeFileSync(fd, dataBuffer.byteLength);
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            tempFilePath = candidatePath;
        });
        if (!writeTempResult.ok) {
            throw writeTempResult.error;
        }
        const renameResult = runWithWindowsRetries(() => fs.renameSync(tempFilePath, filePath));
        if (renameResult.ok) {
            createdTempPaths.delete(tempFilePath);
            fsyncDirectorySync(directory);
            return safeLstatTuple(filePath);
        }

        // Never fall back to in-place copyFileSync when target is hard-linked (nlink > 1), a symlink,
        // or non-regular: copyFileSync mutates the existing inode and would corrupt hard-linked pre-write backups.
        const assertSafeForInPlaceCopy = () => {
            let targetStats = null;
            try {
                targetStats = fs.lstatSync(filePath, { bigint: true });
            } catch (statError) {
                if (statError?.code !== 'ENOENT') {
                    throw renameResult.error;
                }
            }
            if (targetStats && (targetStats.isSymbolicLink() || !targetStats.isFile() || targetStats.nlink !== 1n)) {
                throw renameResult.error;
            }
        };
        assertSafeForInPlaceCopy();

        const copyResult = runWithWindowsRetries(() => {
            assertSafeForInPlaceCopy();
            fs.copyFileSync(tempFilePath, filePath);
            const fd = fs.openSync(filePath, 'r+');
            try {
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
        });
        if (copyResult.ok) {
            fsyncDirectorySync(directory);
            return safeLstatTuple(filePath);
        }
        throw copyResult.error;
    } finally {
        for (const candidatePath of createdTempPaths) {
            try {
                fs.unlinkSync(candidatePath);
            } catch {
                // Best-effort cleanup of temp file.
            }
        }
    }
}

/**
 * Atomically writes a backup file from memory, preserving Windows retries. `write-file-atomic` fsyncs the
 * temporary file before the rename, so a power cut cannot leave a zero-length or partial backup under its
 * final name. The directory is not fsynced, so a power cut can lose the newest backup but not corrupt it.
 * @param {string} filePath Target path
 * @param {string|Buffer} data File contents
 * @param {string} [encoding]
 * @returns {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null}
 */
export function writeAtomicBackupFileSync(filePath, data, encoding = 'utf8') {
    const directory = path.dirname(filePath);
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
    }

    const atomicOptions = Buffer.isBuffer(data) ? {} : { encoding };
    const atomicResult = runWithWindowsRetries(() => writeFileAtomicSync(filePath, data, atomicOptions));
    if (atomicResult.ok) {
        return safeLstatTuple(filePath);
    }

    // SillyBunny: use a per-process unique temp name so concurrent backup writers do not collide.
    const tempFilePath = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    const assertSafeForInPlaceFallback = (cause) => {
        let targetStats = null;
        try {
            targetStats = fs.lstatSync(filePath, { bigint: true });
        } catch (statError) {
            if (statError?.code !== 'ENOENT') {
                throw statError;
            }
        }
        if (targetStats && (targetStats.isSymbolicLink() || !targetStats.isFile())) {
            throw Object.assign(new Error(`Refused to overwrite a non-regular file or symlink in place: ${filePath}`), { code: 'EINVAL', cause });
        }
        if (targetStats && targetStats.nlink !== 1n) {
            throw Object.assign(new Error(`Refused to overwrite a hard-linked file in place: ${filePath}`), { code: 'EMLINK', cause });
        }
    };
    try {
        const writeTempResult = runWithWindowsRetries(() => fs.writeFileSync(tempFilePath, data, encoding));
        if (!writeTempResult.ok) {
            throw writeTempResult.error;
        }
        const renameResult = runWithWindowsRetries(() => fs.renameSync(tempFilePath, filePath));
        if (renameResult.ok) {
            return safeLstatTuple(filePath);
        }
        // Unlike renameSync, copyFileSync and writeFileSync follow symlinks and overwrite shared hard-link aliases in place.
        assertSafeForInPlaceFallback(renameResult.error);
        const copyResult = runWithWindowsRetries(() => {
            assertSafeForInPlaceFallback(renameResult.error);
            fs.copyFileSync(tempFilePath, filePath);
        });
        if (copyResult.ok) {
            return safeLstatTuple(filePath);
        }
        assertSafeForInPlaceFallback(copyResult.error);
        const directResult = runWithWindowsRetries(() => {
            assertSafeForInPlaceFallback(copyResult.error);
            fs.writeFileSync(filePath, data, encoding);
        });
        if (directResult.ok) {
            return safeLstatTuple(filePath);
        }
        throw directResult.error;
    } finally {
        try {
            if (fs.existsSync(tempFilePath)) {
                fs.unlinkSync(tempFilePath);
            }
        } catch {
            // Best-effort cleanup of temp file.
        }
    }
}

/**
 * Identity-preserving in-place chat writer used ONLY when a durable redo snapshot (`.latest.jsonl`)
 * has already been stored (Invariants I2, I3, I4).
 *
 * Crash-durability barriers:
 * - Barrier #1: write poisoned byte 0 (`dataBuffer[0] ^ 0xFF`) + `fsyncSync(fd)`
 * - Barrier #2: write body bytes `[1..end]` + `ftruncateSync` + `fsyncSync(fd)`
 * - Barrier #3: restore byte 0 (`dataBuffer[0]`) + `fsyncSync(fd)`
 *
 * Barrier #3 makes the complete, valid file reach the disk before the save is acknowledged. Without
 * it a power cut after the response can leave the poisoned byte 0 on disk. Recovery would repair
 * that from `.latest.jsonl` when the chat is opened, but every reader that does not go through
 * recovery (chat lists, export, other tools) would see an unparseable file until then.
 *
 * When a reliable pre-verified `expectedStatTuple` is provided, verifies all 5 stat fields on the
 * open file descriptor and path instead of re-reading and re-hashing the active file. When only
 * `ctimeNs` differs, the file is read and compared with `expectedFileHash`.
 *
 * @param {string} filePath Active chat path
 * @param {Buffer} dataBuffer New UTF-8 JSONL bytes
 * @param {{
 *   expectedFileIdentity?: { dev: bigint, ino: bigint },
 *   expectedFileHash?: string,
 *   expectedStatTuple?: { dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }|null,
 *   getRollbackBuffer?: () => Buffer,
 * }} options
 * @returns {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint }} Post-write stat tuple
 */
export function writeChatFileInPlaceFast(filePath, dataBuffer, {
    expectedFileIdentity = undefined,
    expectedFileHash = undefined,
    expectedStatTuple = null,
    getRollbackBuffer = undefined,
} = {}) {
    const dataLength = dataBuffer.byteLength;
    // SillyBunny: keep mutation state across Windows retries so Barrier #1 byte-0 poison does not fail pre-mutation checks on retry.
    let targetMutated = false;
    let readOriginalData = null;
    let verifiedIdentity = expectedFileIdentity ?? null;

    const markTargetMutated = (error) => {
        if (error && typeof error === 'object') {
            try {
                error.targetMutated = true;
            } catch {
                // Keep the original error when its properties cannot be modified.
            }
        }
        return error;
    };

    const writeInPlace = () => {
        const fileDescriptor = fs.openSync(filePath, 'r+');
        let operationFailed = false;
        let descriptorMatchesTarget = false;

        try {
            const descriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
            const pathStats = fs.lstatSync(filePath, { bigint: true });
            const matchesExpectedIdentity = !verifiedIdentity
                || sameFileIdentity(descriptorStats, verifiedIdentity);
            if (!descriptorStats.isFile() || !pathStats.isFile()
                || !sameFileIdentity(descriptorStats, pathStats)
                || !matchesExpectedIdentity) {
                throw Object.assign(new Error(`Refused to overwrite a replaced file: ${filePath}`), { code: 'ESTALE' });
            }
            if (descriptorStats.nlink !== 1n || pathStats.nlink !== 1n) {
                throw Object.assign(new Error(`Refused to overwrite a hard-linked file: ${filePath}`), { code: 'EMLINK' });
            }

            if (!targetMutated) {
                const descriptorTuple = extractStatTuple(descriptorStats);
                const pathTuple = extractStatTuple(pathStats);
                const isExpectedTuple = isEqual => isEqual(descriptorTuple, expectedStatTuple) && isEqual(pathTuple, expectedStatTuple);
                const hasExpectedTuple = Boolean(expectedStatTuple) && isReliablePathStatTuple(expectedStatTuple);
                const isProvenByTuple = hasExpectedTuple && isExpectedTuple(statTuplesEqual);
                if (hasExpectedTuple && !isProvenByTuple && !(expectedFileHash && isExpectedTuple(statTuplesEqualExceptCtime))) {
                    throw Object.assign(new Error(`Refused to overwrite a changed file: ${filePath}`), { code: 'ESTALE' });
                }
                if (!isProvenByTuple && expectedFileHash) {
                    readOriginalData = Buffer.alloc(Number(descriptorStats.size));
                    let offset = 0;
                    while (offset < readOriginalData.byteLength) {
                        const bytesRead = fs.readSync(fileDescriptor, readOriginalData, offset, readOriginalData.byteLength - offset, offset);
                        if (bytesRead === 0) break;
                        offset += bytesRead;
                    }
                    // The read stops at the size from before it, so an append since then shows only in a new stat.
                    if (computeSha256(readOriginalData) !== expectedFileHash
                        || !statTuplesEqualExceptCtime(extractStatTuple(fs.fstatSync(fileDescriptor, { bigint: true })), descriptorTuple)) {
                        throw Object.assign(new Error(`Refused to overwrite a changed file: ${filePath}`), { code: 'ESTALE' });
                    }
                }
                verifiedIdentity ??= { dev: descriptorStats.dev, ino: descriptorStats.ino };
            }
            descriptorMatchesTarget = true;

            if (dataLength > 0) {
                targetMutated = true;
                // Barrier #1: poison byte 0 and fsync so any crash during body write triggers snapshot recovery.
                writeAllSync(fileDescriptor, Buffer.from([dataBuffer[0] ^ 0xFF]));
                fs.fsyncSync(fileDescriptor);
                maybeInjectChatIoFault('after_barrier_1');

                // Barrier #2: write body + resize/truncate and fsync so complete payload is durable before restoring byte 0.
                if (dataLength > 1) {
                    const body = dataBuffer.subarray(1);
                    if (isChatIoFaultArmed('during_body_write') && body.byteLength > 2) {
                        const half = Math.floor(body.byteLength / 2);
                        writeAllSync(fileDescriptor, body.subarray(0, half), 1);
                        maybeInjectChatIoFault('during_body_write');
                    }
                    writeAllSync(fileDescriptor, body, 1);
                }
                resizeFileSync(fileDescriptor, dataLength);
                fs.fsyncSync(fileDescriptor);
                maybeInjectChatIoFault('after_barrier_2');

                // Barrier #3: restore byte 0 and fsync, so the valid file is on disk before the save is acknowledged.
                maybeInjectChatIoFault('before_restore_byte0');
                writeAllSync(fileDescriptor, dataBuffer.subarray(0, 1));
                maybeInjectChatIoFault('after_restore_byte0_before_close');
                try {
                    fs.fsyncSync(fileDescriptor);
                } catch (error) {
                    try {
                        // A byte 0 that may not have reached the disk must not pass for a complete file.
                        writeAllSync(fileDescriptor, Buffer.from([dataBuffer[0] ^ 0xFF]));
                        fs.fsyncSync(fileDescriptor);
                    } catch {
                        // The original flush error is more useful; recovery still has the exact snapshot.
                    }
                    throw error;
                }
            }

            const finalDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
            const finalPathStats = fs.lstatSync(filePath, { bigint: true });
            if (!sameFileIdentity(finalDescriptorStats, finalPathStats)
                || finalDescriptorStats.nlink !== 1n || finalPathStats.nlink !== 1n) {
                throw Object.assign(new Error(`Refused to finish writing a replaced or hard-linked file: ${filePath}`), { code: 'ESTALE' });
            }

            return withValidationTime(extractStatTuple(finalDescriptorStats));
        } catch (error) {
            operationFailed = true;
            if (targetMutated && descriptorMatchesTarget && ['EMLINK', 'ESTALE'].includes(error?.code)) {
                const rollbackData = readOriginalData ?? (typeof getRollbackBuffer === 'function' ? getRollbackBuffer() : null);
                if (rollbackData) {
                    try {
                        writeAllSync(fileDescriptor, rollbackData);
                        resizeFileSync(fileDescriptor, rollbackData.byteLength);
                        fs.fsyncSync(fileDescriptor);
                        targetMutated = false;
                    } catch (rollbackError) {
                        throw markTargetMutated(new AggregateError([error, rollbackError], `Failed to write and restore ${filePath}.`));
                    }
                }
            }
            throw error;
        } finally {
            try {
                fs.closeSync(fileDescriptor);
            } catch (error) {
                if (!operationFailed) {
                    console.warn(`Failed to close ${filePath} after its data was flushed.`, error?.code);
                }
            }
        }
    };

    try {
        const retryResult = runWithWindowsRetries(writeInPlace);
        if (retryResult.ok) {
            return retryResult.value;
        }
        throw targetMutated ? markTargetMutated(retryResult.error) : retryResult.error;
    } catch (error) {
        if (targetMutated) {
            markTargetMutated(error);
        }
        throw error;
    }
}

/**
 * Attempts to create a pre-write backup by hard-linking the already-durable `.latest.jsonl` snapshot
 * before the new snapshot is renamed into place (0 bytes copied, 0 data fsyncs).
 * Safely falls back on cross-device, permission, FAT/SAF, or unsupported-hardlink errors.
 *
 * @param {string} sourceLatestPath Path to `.latest.jsonl`
 * @param {string} destinationBackupPath Path to pre-write backup file
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint, validatedAtNs?: bigint }} expectedSourceTuple
 * @param {bigint|number|null} [newestExistingMtime] Mtime (`mtimeNs` bigint or `mtimeMs` number) of the newest existing pre-write backup for this prefix, if any
 * @param {string|null} [expectedSourceSha256] SHA-256 of the source bytes. A source whose tuple is racy is linked only after its bytes are read and match this hash.
 * @returns {{ linked: true, tuple: object|null, bumpedMtime: boolean } | { linked: false }}
 */
export function tryHardLinkPreWriteBackupSync(sourceLatestPath, destinationBackupPath, expectedSourceTuple, newestExistingMtime = null, expectedSourceSha256 = null) {
    if (!sourceLatestPath || !expectedSourceTuple || !isReliablePathStatTuple(expectedSourceTuple)) {
        return { linked: false };
    }

    let sourceStats;
    try {
        sourceStats = fs.lstatSync(sourceLatestPath, { bigint: true });
    } catch {
        return { linked: false };
    }
    if (sourceStats.isSymbolicLink() || !sourceStats.isFile()) {
        return { linked: false };
    }
    if (!statTuplesEqual(extractStatTuple(sourceStats), expectedSourceTuple)) {
        return { linked: false };
    }
    // The backup must hold the pre-image of the chat. A source that an external write could have changed
    // without changing its tuple is copied from memory by the caller instead of linked.
    if (isStatTupleRacy(expectedSourceTuple) && !confirmFileContentSync(sourceLatestPath, expectedSourceSha256, expectedSourceTuple)) {
        return { linked: false };
    }

    try {
        fs.linkSync(sourceLatestPath, destinationBackupPath);
    } catch (error) {
        if (HARDLINK_FALLBACK_ERROR_CODES.has(error?.code)) {
            return { linked: false };
        }
        throw error;
    }

    const destDir = path.dirname(destinationBackupPath);
    let bumpedMtime = false;
    const nowMs = Date.now();
    const nowNs = BigInt(nowMs) * 1_000_000n;
    const floorNs = maxNullableBigInt(
        sanitizeBackupFloorNs(getBackupMtimeFloorNs(destDir), nowMs),
        sanitizeBackupFloorNs(toMtimeFloorNs(newestExistingMtime), nowMs),
    );
    const needsBump = sourceStats.mtimeNs < nowNs || (floorNs !== null && sourceStats.mtimeNs <= floorNs);
    if (needsBump) {
        const minTargetMs = Math.max(
            nowMs,
            floorNs !== null ? nextStrictMtimeMs(floorNs) : 0,
        );
        const canUpdateMtime = Number.isFinite(minTargetMs) && minTargetMs <= MAX_VALID_DATE_MS;
        let updatedMtime = false;
        if (canUpdateMtime) {
            try {
                const targetTime = new Date(minTargetMs);
                fs.utimesSync(destinationBackupPath, targetTime, targetTime);
                bumpedMtime = true;
                updatedMtime = true;
            } catch {
                updatedMtime = false;
            }
        }
        if (!updatedMtime) {
            // If mtime cannot be updated on the hard link, global mtime pruning could immediately
            // delete a brand-new pre-write backup of an older chat. Remove the link and fall back to copy.
            try {
                fs.unlinkSync(destinationBackupPath);
            } catch {
                // Best-effort cleanup before copy fallback.
            }
            return { linked: false };
        }
    }

    fsyncDirectorySync(destDir);
    const tuple = safeLstatTuple(destinationBackupPath);
    if (tuple) {
        recordBackupMtimeFloorNs(destDir, tuple.mtimeNs, nowMs);
    }
    return {
        linked: true,
        tuple,
        bumpedMtime,
    };
}

/**
 * Advances a newly written backup file's mtime when it ties with or trails the newest known backup
 * in the same directory so rapid writes stay strictly ordered for pruning and duplicate checks.
 * Swallows `utimesSync` failures so filesystems that refuse timestamp changes still keep the backup.
 * @param {string} backupFilePath Path to the newly written backup file
 * @param {bigint|number|null} [newestExistingMtime] Known newest backup mtime (`mtimeNs` bigint or `mtimeMs` number)
 * @param {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint, validatedAtNs?: bigint }|null} [existingTuple] Optional pre-read stat tuple
 * @returns {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint, ctimeNs: bigint, validatedAtNs?: bigint }|null}
 */
export function ensureBackupMtimeAfterSync(backupFilePath, newestExistingMtime = null, existingTuple = null) {
    const directory = path.dirname(backupFilePath);
    const currentTuple = existingTuple ?? safeLstatTuple(backupFilePath);
    if (!currentTuple) {
        return null;
    }

    const nowMs = Date.now();
    const floorNs = maxNullableBigInt(
        sanitizeBackupFloorNs(getBackupMtimeFloorNs(directory), nowMs),
        sanitizeBackupFloorNs(toMtimeFloorNs(newestExistingMtime), nowMs),
    );
    if (floorNs !== null && currentTuple.mtimeNs <= floorNs) {
        const targetMs = Math.max(nowMs, nextStrictMtimeMs(floorNs));
        if (Number.isFinite(targetMs) && targetMs <= MAX_VALID_DATE_MS) {
            try {
                const targetTime = new Date(targetMs);
                fs.utimesSync(backupFilePath, targetTime, targetTime);
            } catch {
                // Keep the freshly written backup when the filesystem refuses timestamp updates.
                recordBackupMtimeFloorNs(directory, currentTuple.mtimeNs, nowMs);
                return currentTuple;
            }
            const bumpedTuple = safeLstatTuple(backupFilePath);
            if (bumpedTuple) {
                recordBackupMtimeFloorNs(directory, bumpedTuple.mtimeNs, nowMs);
            }
            return bumpedTuple;
        }
    }

    recordBackupMtimeFloorNs(directory, currentTuple.mtimeNs, nowMs);
    return currentTuple;
}

/**
 * Finds the newest backup file matching `prefix` using a single stat per matching file (no O(N log N) stat calls
 * and never relying on timestamp filenames across DST/TZ changes).
 * @param {string} directory Backup directory
 * @param {string} prefix Filename prefix
 * @returns {{ fileName: string, filePath: string, mtimeNs: bigint, mtimeMs: number, tuple: object|null }|null}
 */
export function getLatestBackupFileInfo(directory, prefix) {
    const isWin32 = process.platform === 'win32';
    const normalizedPrefix = isWin32 ? prefix.toLowerCase() : prefix;
    let best = null;
    for (const fileName of fs.readdirSync(directory)) {
        const candidateName = isWin32 ? fileName.toLowerCase() : fileName;
        if (!candidateName.startsWith(normalizedPrefix)) {
            continue;
        }
        const filePath = path.join(directory, fileName);
        let stats;
        try {
            stats = fs.lstatSync(filePath, { bigint: true });
        } catch (error) {
            if (error?.code === 'ENOENT') {
                continue;
            }
            throw error;
        }
        if (stats.isDirectory()) {
            continue;
        }
        const mtimeNs = stats.mtimeNs;
        if (!best
            || mtimeNs > best.mtimeNs
            || (mtimeNs === best.mtimeNs && fileName.localeCompare(best.fileName) > 0)) {
            best = {
                fileName,
                filePath,
                mtimeNs,
                mtimeMs: Number(mtimeNs) / 1_000_000,
                tuple: extractStatTuple(stats),
            };
        }
    }
    return best;
}

/**
 * Prunes old backup files matching `prefix` down to `limit` using a Schwartzian transform
 * (at most 1 `lstatSync` per matching file, sorted by nanosecond mtime with deterministic filename tie-breaking).
 * When `options.preserveFilePath` is provided and `limit >= 1`, that file sorts newest so ties or clock skew cannot unlink it.
 * `preserveFilePath` matches a listed file by its resolved path, so the caller builds it from the same `directory` it prunes.
 * @param {string} directory Backup directory
 * @param {string} prefix Filename prefix
 * @param {number} limit Maximum files to keep
 * @param {string[]} [excludedPrefixes] Prefixes to ignore
 * @param {{ preserveFilePath?: string|null }} [options] Optional pruning guards
 */
export function pruneBackupsByPrefix(directory, prefix, limit, excludedPrefixes = [], options = undefined) {
    if (typeof limit !== 'number' || Number.isNaN(limit) || limit === Infinity) {
        return;
    }
    const safeLimit = Math.floor(Math.max(0, limit));
    const isWin32 = process.platform === 'win32';
    const normalizedPrefix = isWin32 ? prefix.toLowerCase() : prefix;
    const normalizedExcluded = isWin32
        ? excludedPrefixes.map(excluded => excluded.toLowerCase())
        : excludedPrefixes;
    const matchingFiles = fs.readdirSync(directory)
        .filter((file) => {
            const candidate = isWin32 ? file.toLowerCase() : file;
            return candidate.startsWith(normalizedPrefix)
                && !normalizedExcluded.some(excluded => candidate.startsWith(excluded));
        });

    if (matchingFiles.length <= safeLimit) {
        return;
    }

    const preserveKey = typeof options?.preserveFilePath === 'string' && options.preserveFilePath.length > 0
        ? normalizePathKey(options.preserveFilePath)
        : null;

    const entries = [];
    for (const fileName of matchingFiles) {
        const filePath = path.join(directory, fileName);
        let stats;
        try {
            stats = fs.lstatSync(filePath, { bigint: true });
        } catch (error) {
            if (error?.code === 'ENOENT') {
                continue;
            }
            throw error;
        }
        if (stats.isDirectory()) {
            continue;
        }
        entries.push({
            fileName,
            filePath,
            mtimeNs: stats.mtimeNs,
            preserved: preserveKey !== null && normalizePathKey(filePath) === preserveKey,
        });
    }

    if (entries.length <= safeLimit) {
        return;
    }

    entries.sort((left, right) => {
        // Keep the caller's just-written backup at the newest end so ties or clock skew never unlink it when limit >= 1.
        if (left.preserved !== right.preserved) {
            return left.preserved ? 1 : -1;
        }
        if (left.mtimeNs !== right.mtimeNs) {
            return left.mtimeNs < right.mtimeNs ? -1 : 1;
        }
        return left.fileName.localeCompare(right.fileName);
    });

    const removeCount = entries.length - safeLimit;
    for (let index = 0; index < removeCount; index++) {
        try {
            fs.unlinkSync(entries[index].filePath);
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                throw error;
            }
        }
    }
}
