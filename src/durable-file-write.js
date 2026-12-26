import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

import { sync as writeFileAtomicSync } from 'write-file-atomic';
// Tolerate libuv < 1.51 Windows lstat/stat dev === 0 when matching against fstat dev.
import { sameFileIdentity } from './file-identity.js';

const FILE_WRITE_RECOVERY_SUFFIX = '.sillybunny-write-recovery';
// The codes of a file system that cannot make a hard link: FAT and exFAT, some network and Android storage.
// `sillybunny-publish-file.js` names the same codes, but it imports `util.js`, which imports this module.
const NO_HARD_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS']);

function getFileWriteRecoveryPath(filePath) {
    return `${filePath}${FILE_WRITE_RECOVERY_SUFFIX}`;
}

function hashFileWriteData(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

export function fsyncDirectorySync(directory) {
    if (process.platform === 'win32') {
        return;
    }

    const directoryDescriptor = fs.openSync(directory, 'r');
    try {
        try {
            fs.fsyncSync(directoryDescriptor);
        } catch (error) {
            if (!['EBADF', 'EINVAL', 'ENOTSUP'].includes(error?.code)) {
                throw error;
            }
        }
    } finally {
        fs.closeSync(directoryDescriptor);
    }
}

export function writeAllSync(fileDescriptor, data, position = 0) {
    let offset = 0;
    while (offset < data.byteLength) {
        const bytesWritten = fs.writeSync(fileDescriptor, data, offset, data.byteLength - offset, position + offset);
        if (bytesWritten === 0) {
            throw new Error('Could not finish writing the file.');
        }
        offset += bytesWritten;
    }
}

export function resizeFileSync(fileDescriptor, size) {
    // Windows can reject SetEndOfFile on a mapped file even when its size already matches.
    if (fs.fstatSync(fileDescriptor, { bigint: true }).size !== BigInt(size)) {
        fs.ftruncateSync(fileDescriptor, size);
    }
}

function removeFileWriteRecovery(recoveryPath) {
    const retryDelaysMs = process.platform === 'win32' ? [0, 50, 125, 250] : [0];
    for (const delayMs of retryDelaysMs) {
        if (delayMs) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
        }
        try {
            fs.unlinkSync(recoveryPath);
            fsyncDirectorySync(path.dirname(recoveryPath));
            return;
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return;
            }
            const isRetryable = ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code);
            if (!isRetryable || delayMs === retryDelaysMs.at(-1)) {
                throw Object.assign(new Error(`Failed to remove completed write recovery file ${recoveryPath}.`, { cause: error }), { code: 'ERECOVERYCLEANUP' });
            }
        }
    }
}

function finishDurableWriteSync(filePath) {
    const retryDelaysMs = process.platform === 'win32' ? [0, 50, 125, 250] : [0];
    for (const delayMs of retryDelaysMs) {
        if (delayMs) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
        }
        try {
            const fileDescriptor = fs.openSync(filePath, 'r+');
            try {
                fs.fsyncSync(fileDescriptor);
            } finally {
                fs.closeSync(fileDescriptor);
            }
            fsyncDirectorySync(path.dirname(filePath));
            return;
        } catch (error) {
            const isRetryable = ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code);
            if (!isRetryable || delayMs === retryDelaysMs.at(-1)) {
                throw error;
            }
        }
    }
}

/**
 * Restores a file left partially updated by an interrupted identity-preserving write.
 * @param {string} filePath
 * @returns {boolean} Whether the original bytes were restored.
 */
function recoverFileWriteOnceSync(filePath) {
    const recoveryPath = getFileWriteRecoveryPath(filePath);
    if (!fs.existsSync(recoveryPath)) {
        return false;
    }

    const record = JSON.parse(fs.readFileSync(recoveryPath, 'utf8'));
    const originalData = Buffer.from(record.originalData, 'base64');
    if (record.version !== 1 || hashFileWriteData(originalData) !== record.originalHash) {
        throw new Error(`Invalid write recovery file: ${recoveryPath}`);
    }

    if (!fs.existsSync(filePath)) {
        const restoreTempPath = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.restore`;
        let restoreTempCreated = false;
        try {
            const restoreDescriptor = fs.openSync(restoreTempPath, 'wx');
            restoreTempCreated = true;
            try {
                writeAllSync(restoreDescriptor, originalData);
                resizeFileSync(restoreDescriptor, originalData.byteLength);
                fs.fsyncSync(restoreDescriptor);
            } finally {
                fs.closeSync(restoreDescriptor);
            }
            try {
                fs.linkSync(restoreTempPath, filePath);
            } catch (error) {
                if (error?.code === 'EEXIST') {
                    return recoverFileWriteOnceSync(filePath);
                }
                if (!NO_HARD_LINK_CODES.has(error?.code)) {
                    throw error;
                }
                // A copy is not atomic and its bytes are not on disk yet. It refuses a file that appeared since the check,
                // like the link does. The record stays until the copy is flushed, and a copy that failed is removed,
                // so a stop leaves no half card and the record can restore it again.
                try {
                    fs.copyFileSync(restoreTempPath, filePath, fs.constants.COPYFILE_EXCL);
                    finishDurableWriteSync(filePath);
                } catch (copyError) {
                    if (copyError?.code === 'EEXIST') {
                        return recoverFileWriteOnceSync(filePath);
                    }
                    fs.rmSync(filePath, { force: true });
                    throw copyError;
                }
            }
            fsyncDirectorySync(path.dirname(filePath));
            removeFileWriteRecovery(recoveryPath);
            return true;
        } finally {
            if (restoreTempCreated) {
                try {
                    fs.unlinkSync(restoreTempPath);
                } catch (error) {
                    if (error?.code !== 'ENOENT') {
                        // Use a static format string so file paths with percent sequences are logged literally.
                        console.warn('Failed to clean up recovery temp file for %s.', filePath, error?.code);
                    }
                }
            }
        }
    }

    const currentData = fs.readFileSync(filePath);
    const currentHash = hashFileWriteData(currentData);
    if (currentHash === record.originalHash || currentHash === record.nextHash) {
        removeFileWriteRecovery(recoveryPath);
        return false;
    }

    const pathStats = fs.lstatSync(filePath, { bigint: true });
    // A recycled inode makes a replacement card indistinguishable from the interrupted one, so the
    // creation time is checked alongside dev/ino whenever the record carries one. Records written
    // before this field existed, and those the write path could not vouch for, have none and fall
    // back to dev/ino on its own.
    if (!sameFileIdentity(pathStats, record)
        || (record.birthtime !== undefined && String(pathStats.birthtimeNs) !== record.birthtime)) {
        throw Object.assign(new Error(`Refused to recover a replaced file: ${filePath}`), { code: 'ESTALE' });
    }
    if (!pathStats.isFile() || pathStats.nlink !== 1n) {
        throw Object.assign(new Error(`Refused to recover a hard-linked file: ${filePath}`), { code: 'EMLINK' });
    }

    const fileDescriptor = fs.openSync(filePath, 'r+');
    try {
        const descriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        if (!sameFileIdentity(descriptorStats, pathStats) || !sameFileIdentity(descriptorStats, record) || descriptorStats.nlink !== 1n) {
            throw Object.assign(new Error(`Refused to recover a replaced file: ${filePath}`), { code: 'ESTALE' });
        }
        writeAllSync(fileDescriptor, originalData);
        resizeFileSync(fileDescriptor, originalData.byteLength);
        fs.fsyncSync(fileDescriptor);

        const finalDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
        const finalPathStats = fs.lstatSync(filePath, { bigint: true });
        if (!sameFileIdentity(finalDescriptorStats, finalPathStats)
            || finalDescriptorStats.nlink !== 1n || finalPathStats.nlink !== 1n) {
            removeFileWriteRecovery(recoveryPath);
            throw Object.assign(new Error(`Refused to finish recovering a replaced file: ${filePath}`), { code: 'ESTALE' });
        }
    } finally {
        fs.closeSync(fileDescriptor);
    }

    removeFileWriteRecovery(recoveryPath);
    return true;
}

/**
 * Restores a file left partially updated by an interrupted identity-preserving write.
 * @param {string} filePath
 * @returns {boolean} Whether the original bytes were restored.
 */
export function recoverFileWriteSync(filePath) {
    const retryDelaysMs = process.platform === 'win32' ? [0, 50, 125, 250] : [0];
    for (const delayMs of retryDelaysMs) {
        if (delayMs) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
        }
        try {
            return recoverFileWriteOnceSync(filePath);
        } catch (error) {
            const isRetryable = ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code);
            if (!isRetryable || delayMs === retryDelaysMs.at(-1)) {
                throw error;
            }
        }
    }
    return false;
}

/**
 * Recovers every interrupted identity-preserving write in a directory.
 * @param {string} directory
 * @returns {number} Number of files restored.
 */
export function recoverFileWritesInDirectorySync(directory) {
    if (!fs.existsSync(directory)) {
        return 0;
    }

    let restored = 0;
    for (const fileName of fs.readdirSync(directory)) {
        if (!fileName.endsWith(FILE_WRITE_RECOVERY_SUFFIX)) {
            continue;
        }
        const filePath = path.join(directory, fileName.slice(0, -FILE_WRITE_RECOVERY_SUFFIX.length));
        restored += recoverFileWriteSync(filePath) ? 1 : 0;
    }
    return restored;
}

/**
 * Writes to a file, creating it's parent directories if needed.
 * @param {string} filePath
 * @param {string|Buffer} data
 * @param {import('node:fs').WriteFileOptions} [options]
 * @param {{preserveFileIdentity?: boolean, expectedFileIdentity?: {dev: bigint, ino: bigint}, expectedFileHash?: string, expectedFileAbsent?: boolean, invalidateBeforeWrite?: boolean, replaceFileOnly?: boolean, durable?: boolean}} [writeOptions]
 */
export function tryWriteFileSync(filePath, data, options = typeof data === 'string' ? 'utf8' : undefined, { preserveFileIdentity = false, expectedFileIdentity = undefined, expectedFileHash = undefined, expectedFileAbsent = false, invalidateBeforeWrite = false, replaceFileOnly = false, durable = false } = {}) {
    const isRetryableWindowsWriteError = (error) => process.platform === 'win32' && ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code);
    const sleepSync = (delayMs) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    const retryDelaysMs = [50, 125, 250];
    let lastError;
    const runWithWindowsRetries = (operation) => {
        for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
            try {
                operation();
                return true;
            } catch (error) {
                if (!isRetryableWindowsWriteError(error)) {
                    throw error;
                }

                lastError = error;
                if (attempt < retryDelaysMs.length) {
                    sleepSync(retryDelaysMs[attempt]);
                }
            }
        }

        return false;
    };
    const directory = path.dirname(filePath);
    //Ensure the directory exists.
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
    }

    if (expectedFileAbsent) {
        const encoding = typeof options === 'string' ? options : options?.encoding || 'utf8';
        const dataBuffer = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
        let fileDescriptor;
        let createdIdentity;
        try {
            fileDescriptor = fs.openSync(filePath, 'wx', typeof options === 'object' ? options?.mode : undefined);
            const createdStats = fs.fstatSync(fileDescriptor, { bigint: true });
            createdIdentity = { dev: createdStats.dev, ino: createdStats.ino };
            writeAllSync(fileDescriptor, dataBuffer);
            fs.ftruncateSync(fileDescriptor, dataBuffer.byteLength);
            if (durable) {
                fs.fsyncSync(fileDescriptor);
            }
            const finalPathStats = fs.lstatSync(filePath, { bigint: true });
            if (!sameFileIdentity(finalPathStats, createdIdentity)) {
                throw Object.assign(new Error(`Refused to finish creating a changed file: ${filePath}`), { code: 'ESTALE' });
            }
        } catch (error) {
            if (fileDescriptor !== undefined) {
                try {
                    fs.closeSync(fileDescriptor);
                } catch {
                    // Preserve the original write error.
                }
                fileDescriptor = undefined;
                try {
                    const pathStats = fs.lstatSync(filePath, { bigint: true });
                    if (createdIdentity && sameFileIdentity(pathStats, createdIdentity)) {
                        fs.unlinkSync(filePath);
                    }
                } catch {
                    // A later recovery attempt can handle a partial file that could not be removed.
                }
            }
            if (error?.code === 'EEXIST') {
                throw Object.assign(new Error(`Refused to create a file that appeared after it was checked: ${filePath}`, { cause: error }), { code: 'ESTALE' });
            }
            throw error;
        } finally {
            if (fileDescriptor !== undefined) {
                fs.closeSync(fileDescriptor);
            }
        }
        if (durable) {
            fsyncDirectorySync(directory);
        }
        return;
    }

    // Some existing user data carries filesystem metadata that replacement would discard.
    if (preserveFileIdentity) {
        if (!invalidateBeforeWrite) {
            recoverFileWriteSync(filePath);
        }

        const encoding = typeof options === 'string' ? options : options?.encoding || 'utf8';
        const dataBuffer = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
        const dataLength = dataBuffer.byteLength;
        // SillyBunny: keep mutation state across Windows retries so retries do not re-check pre-mutation hashes against already-mutated bytes.
        let targetMutated = false;
        let originalData = null;
        let recoveryPath = null;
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
                    originalData = Buffer.alloc(Number(descriptorStats.size));
                    let offset = 0;
                    while (offset < originalData.byteLength) {
                        const bytesRead = fs.readSync(fileDescriptor, originalData, offset, originalData.byteLength - offset, offset);
                        if (bytesRead === 0) break;
                        offset += bytesRead;
                    }
                    if (expectedFileHash && hashFileWriteData(originalData) !== expectedFileHash) {
                        throw Object.assign(new Error(`Refused to overwrite a changed file: ${filePath}`), { code: 'ESTALE' });
                    }
                    verifiedIdentity ??= { dev: descriptorStats.dev, ino: descriptorStats.ino };
                }
                descriptorMatchesTarget = true;

                if (invalidateBeforeWrite && dataLength > 0) {
                    targetMutated = true;
                    writeAllSync(fileDescriptor, Buffer.from([dataBuffer[0] ^ 0xFF]));
                    fs.fsyncSync(fileDescriptor);
                    writeAllSync(fileDescriptor, dataBuffer.subarray(1), 1);
                    resizeFileSync(fileDescriptor, dataLength);
                    fs.fsyncSync(fileDescriptor);
                    writeAllSync(fileDescriptor, dataBuffer.subarray(0, 1));
                    try {
                        fs.fsyncSync(fileDescriptor);
                    } catch (error) {
                        try {
                            writeAllSync(fileDescriptor, Buffer.from([dataBuffer[0] ^ 0xFF]));
                            fs.fsyncSync(fileDescriptor);
                        } catch {
                            // The original flush error is more useful; recovery still has the exact snapshot.
                        }
                        throw error;
                    }
                } else {
                    if (!recoveryPath) {
                        const nextRecoveryPath = getFileWriteRecoveryPath(filePath);
                        const recoveryRecord = {
                            version: 1,
                            dev: String(descriptorStats.dev),
                            ino: String(descriptorStats.ino),
                            originalHash: hashFileWriteData(originalData),
                            nextHash: hashFileWriteData(dataBuffer),
                            originalData: originalData.toString('base64'),
                        };
                        // dev/ino alone does not survive the gap between the crash that
                        // strands this record and the start that reads it. Deleting a card frees its
                        // inode and the next file created in that directory can be handed the very same
                        // one - on ext4 that is not a rare draw but the normal outcome - so a card the
                        // user replaced in the meantime would look like the interrupted write and get
                        // stamped back to the old bytes. A creation time is not recycled along with the
                        // inode, so it tells the two apart.
                        //
                        // Only a creation time this file proves is real gets recorded. Filesystems
                        // without one report ctime in its place, and every write moves that, so a
                        // recovery reading it back would refuse the interrupted card it exists to
                        // restore. A card already modified since it was created has the two apart and
                        // settles it; a card still carrying its original bytes cannot, and its first
                        // identity-preserving write falls back to dev/ino as before. That gap closes
                        // for good on the write after it.
                        if (descriptorStats.birthtimeNs !== descriptorStats.ctimeNs) {
                            recoveryRecord.birthtime = String(descriptorStats.birthtimeNs);
                        }
                        writeFileAtomicSync(nextRecoveryPath, JSON.stringify(recoveryRecord), 'utf8');
                        fsyncDirectorySync(path.dirname(nextRecoveryPath));
                        recoveryPath = nextRecoveryPath;
                    }

                    targetMutated = true;
                    writeAllSync(fileDescriptor, dataBuffer);
                    resizeFileSync(fileDescriptor, dataLength);
                    fs.fsyncSync(fileDescriptor);
                }

                const finalDescriptorStats = fs.fstatSync(fileDescriptor, { bigint: true });
                const finalPathStats = fs.lstatSync(filePath, { bigint: true });
                if (!sameFileIdentity(finalDescriptorStats, finalPathStats)
                    || finalDescriptorStats.nlink !== 1n || finalPathStats.nlink !== 1n) {
                    throw Object.assign(new Error(`Refused to finish writing a replaced or hard-linked file: ${filePath}`), { code: 'ESTALE' });
                }
            } catch (error) {
                operationFailed = true;
                const shouldRestoreOriginal = targetMutated && descriptorMatchesTarget
                    && (recoveryPath || ['EMLINK', 'ESTALE'].includes(error?.code));
                if (shouldRestoreOriginal && originalData) {
                    try {
                        writeAllSync(fileDescriptor, originalData);
                        resizeFileSync(fileDescriptor, originalData.byteLength);
                        fs.fsyncSync(fileDescriptor);
                        if (recoveryPath) {
                            removeFileWriteRecovery(recoveryPath);
                            recoveryPath = null;
                        }
                        targetMutated = false;
                    } catch (rollbackError) {
                        throw markTargetMutated(new AggregateError([error, rollbackError], `Failed to write and restore ${filePath}.`));
                    }
                }
                throw error;
            } finally {
                try {
                    fs.closeSync(fileDescriptor);
                } catch (error) {
                    if (!operationFailed) {
                        // Use a static format string so file paths with percent sequences are logged literally.
                        console.warn('Failed to close %s after its data was flushed.', filePath, error?.code);
                    }
                }
            }
            if (recoveryPath) {
                removeFileWriteRecovery(recoveryPath);
                recoveryPath = null;
            }
        };

        try {
            if (runWithWindowsRetries(writeInPlace)) {
                return;
            }

            throw targetMutated ? markTargetMutated(lastError) : lastError;
        } catch (error) {
            if (targetMutated) {
                markTargetMutated(error);
            }
            throw error;
        }
    }

    const assertExpectedPathState = () => {
        if (!expectedFileIdentity && !expectedFileHash) {
            return;
        }
        const initialStats = fs.lstatSync(filePath, { bigint: true });
        if (expectedFileIdentity && !sameFileIdentity(initialStats, expectedFileIdentity)) {
            throw Object.assign(new Error(`Refused to replace a changed file: ${filePath}`), { code: 'ESTALE' });
        }
        if (expectedFileHash) {
            const currentData = fs.readFileSync(filePath);
            const finalStats = fs.lstatSync(filePath, { bigint: true });
            if (!sameFileIdentity(finalStats, initialStats)
                || hashFileWriteData(currentData) !== expectedFileHash) {
                throw Object.assign(new Error(`Refused to replace a changed file: ${filePath}`), { code: 'ESTALE' });
            }
        }
    };

    if (replaceFileOnly) {
        const tempFilePaths = new Set();
        let tempFilePath;
        try {
            assertExpectedPathState();
            if (!runWithWindowsRetries(() => {
                const candidatePath = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
                const targetStats = fs.lstatSync(filePath, { bigint: true });
                const tempDescriptor = fs.openSync(candidatePath, 'wx', Number(targetStats.mode & 0o777n));
                tempFilePaths.add(candidatePath);
                try {
                    const encoding = typeof options === 'string' ? options : options?.encoding || 'utf8';
                    const dataBuffer = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
                    writeAllSync(tempDescriptor, dataBuffer);
                    resizeFileSync(tempDescriptor, dataBuffer.byteLength);
                    fs.fsyncSync(tempDescriptor);
                } finally {
                    fs.closeSync(tempDescriptor);
                }
                tempFilePath = candidatePath;
            })) {
                throw lastError;
            }
            assertExpectedPathState();
            if (!runWithWindowsRetries(() => {
                assertExpectedPathState();
                fs.renameSync(tempFilePath, filePath);
            })) {
                throw lastError;
            }
            fsyncDirectorySync(directory);
            return;
        } finally {
            for (const createdTempPath of tempFilePaths) {
                try {
                    fs.unlinkSync(createdTempPath);
                } catch (error) {
                    if (error?.code !== 'ENOENT') {
                        // Use a static format string so file paths with percent sequences are logged literally.
                        console.warn('Failed to clean up temp write file for %s.', filePath, error?.code);
                    }
                }
            }
        }
    }

    if (runWithWindowsRetries(() => writeFileAtomicSync(filePath, data, options))) {
        if (durable) {
            finishDurableWriteSync(filePath);
        }
        return;
    }

    if (lastError) {
        // Use a static format string so file paths with percent sequences are logged literally.
        console.debug('Atomic write failed for %s. Falling back to a temp file rename.', filePath, lastError?.code);
    }

    // SillyBunny: use a per-process unique temp name so concurrent fallback writes do not collide on one shared path.
    const tempFilePath = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    const assertSafeForInPlaceFallback = () => {
        let targetStats = null;
        try {
            targetStats = fs.lstatSync(filePath, { bigint: true });
        } catch (statError) {
            if (statError?.code !== 'ENOENT') {
                throw statError;
            }
        }
        if (targetStats && (targetStats.isSymbolicLink() || !targetStats.isFile())) {
            throw Object.assign(new Error(`Refused to overwrite a non-regular file or symlink in place: ${filePath}`), { code: 'EINVAL', cause: lastError });
        }
        if (targetStats && targetStats.nlink !== 1n) {
            throw Object.assign(new Error(`Refused to overwrite a hard-linked file in place: ${filePath}`), { code: 'EMLINK', cause: lastError });
        }
    };
    const cleanupTempFile = () => {
        try {
            if (fs.existsSync(tempFilePath)) {
                fs.unlinkSync(tempFilePath);
            }
        } catch (error) {
            // Use a static format string so file paths with percent sequences are logged literally.
            console.warn('Failed to clean up temp write file for %s.', filePath, error?.code);
        }
    };

    try {
        if (!runWithWindowsRetries(() => fs.writeFileSync(tempFilePath, data, options))) {
            throw lastError;
        }

        if (runWithWindowsRetries(() => fs.renameSync(tempFilePath, filePath))) {
            if (durable) {
                finishDurableWriteSync(filePath);
            }
            return;
        }

        // Unlike renameSync, copyFileSync and writeFileSync follow symlinks and overwrite shared hard-link aliases in place.
        assertSafeForInPlaceFallback();

        // Use a static format string so file paths with percent sequences are logged literally.
        console.warn('Temp file rename failed for %s. Falling back to a copy replacement.', filePath, lastError?.code);
        if (runWithWindowsRetries(() => {
            assertSafeForInPlaceFallback();
            fs.copyFileSync(tempFilePath, filePath);
        })) {
            if (durable) {
                finishDurableWriteSync(filePath);
            }
            return;
        }

        assertSafeForInPlaceFallback();

        // Use a static format string so file paths with percent sequences are logged literally.
        console.warn('Temp file copy failed for %s. Falling back to a direct write.', filePath, lastError?.code);
        if (runWithWindowsRetries(() => {
            assertSafeForInPlaceFallback();
            fs.writeFileSync(filePath, data, options);
        })) {
            if (durable) {
                finishDurableWriteSync(filePath);
            }
            return;
        }

        throw lastError;
    } finally {
        cleanupTempFile();
    }
}
