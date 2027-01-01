import path from 'node:path';
import fs from 'node:fs';

import { isPathUnderParent } from './util.js';
import { allowKeysExposure, SECRETS_FILE } from './endpoints/secrets.js';
import { getZipEntryName } from './zip-native-deflate.js';
import { sameFileIdentity } from './file-identity.js'; // SillyBunny: tolerate libuv < 1.51 Windows lstat dev === 0 when matching against fstat dev.

const SECRETS_MIGRATION_BACKUP_RE = /^backups\/secrets_migration_[^/]*\.json$/;
const ZIP32_MAX_ENTRIES = 0xffff;
export const ZIP32_MAX_FILE_BYTES = 0xffffffff;
const ZIP32_CONSERVATIVE_TOTAL_BYTES = 0xdfffffff;
const DEFAULT_ZIP64_THRESHOLDS = Object.freeze({
    maxEntries: ZIP32_MAX_ENTRIES,
    maxFileBytes: ZIP32_MAX_FILE_BYTES,
    maxTotalBytes: ZIP32_CONSERVATIVE_TOTAL_BYTES,
});

/**
 * Checks whether a relative POSIX path inside a user folder should be omitted from backups.
 * @param {string} relativePosixPath Relative POSIX path under the user's root directory
 * @returns {boolean} True when the file should be excluded
 */
function shouldIgnoreBackupEntry(relativePosixPath) {
    if (allowKeysExposure) {
        return false;
    }

    return relativePosixPath === SECRETS_FILE || SECRETS_MIGRATION_BACKUP_RE.test(relativePosixPath);
}

/**
 * Resolves the user root once, so that the walk runs on the real path.
 * The root itself may be a symlink, or sit below one (a user folder moved to another disk, a symlinked data root);
 * symlinks below it are the ones that are never followed.
 * @param {string} rootDir Absolute user root directory
 * @returns {Promise<string>} Real path of the user root
 */
export async function resolveBackupRoot(rootDir) {
    const resolvedRoot = await fs.promises.realpath(rootDir);
    const rootStat = await fs.promises.stat(resolvedRoot);
    if (!rootStat.isDirectory()) {
        throw new Error('User backup root is not a valid directory.');
    }
    return resolvedRoot;
}

/**
 * Gives the name that a file or an empty folder has inside the backup ZIP.
 * The ignore rules also apply to the cleaned name, so that a file such as `..\secrets.json` cannot appear under the name of an excluded file.
 * @param {string} relativePosixPath Path below the user root, with forward slashes
 * @param {boolean} [directory=false] Whether the entry is an empty folder, whose name then ends in `/`
 * @returns {string | null} The entry name, null when the backup leaves the file or folder out on purpose, and empty when no name is left for it
 */
function getBackupEntryName(relativePosixPath, directory = false) {
    const cleaned = getZipEntryName(directory ? `${relativePosixPath}/` : relativePosixPath);
    // getZipEntryName() reads a trailing backslash as the mark of a folder, so a file whose name ends in one would restore as an empty folder without its bytes.
    const name = directory || !cleaned.endsWith('/') ? cleaned : cleaned.slice(0, -1);
    if (!name) {
        console.warn(`Backup skipped "${relativePosixPath}": no name is left for it inside a ZIP.`);
        return '';
    }
    return shouldIgnoreBackupEntry(name) ? null : name;
}

/**
 * Returns true for filesystem errors caused by a path vanishing or turning into a non-directory or symlink during backup traversal or file open.
 * @param {unknown} error Caught filesystem error
 * @returns {boolean} True when the entry should be skipped rather than aborting the backup
 */
function isTransientBackupPathError(error) {
    const code = /** @type {{ code?: string } | null | undefined} */ (error)?.code;
    // ELOOP is what O_NOFOLLOW or a symlink loop reports; FreeBSD reports EMLINK.
    return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EMLINK';
}

/** SillyBunny: what the server itself writes and removes at any time: old backups, thumbnails, and the temporary files and locks of a write. */
const TRANSIENT_BACKUP_ENTRY_RE = /^(?:backups|thumbnails)\/|\.(?:\d+|tmp|lock|lock\.owner\.json|sillybunny-write-recovery)$/;

/**
 * SillyBunny: counts what a backup should hold and does not, for the account that asked for it.
 * @param {string} resolvedRoot Real path of the user root directory
 */
export function createLeftOutCounter(resolvedRoot) {
    let count = 0;
    return {
        /** A file whose name or place the archive cannot hold. */
        add: () => { count += 1; },
        /** A file or folder that was listed and is gone or something else now. What a folder held is not known, so it counts as one. @param {string} entryName */
        addVanished: (entryName) => { count += Number(!TRANSIENT_BACKUP_ENTRY_RE.test(entryName)); },
        /**
         * A link, which the backup does not follow. Nothing is lost with one that names nothing, or something in the user's folder: the
         * archive holds that under its own name. A link to a folder elsewhere counts as one.
         * @param {string} absolutePath
         */
        addLink: async (absolutePath) => {
            const target = await fs.promises.realpath(absolutePath).catch(() => null);
            count += Number(target !== null && !isPathUnderParent(resolvedRoot, target));
        },
        get count() {
            return count;
        },
    };
}

/**
 * Walks a resolved user root directory without following symlinks and yields its regular files in a stable order.
 * A folder with nothing in it is yielded as a directory entry (`directory: true`, name ending in `/`), because no file would otherwise recreate it.
 * The `entryName` of each entry is the cleaned name that the ZIP gets, which can differ from the path on disk (see getZipEntryName()).
 * @param {string} resolvedRoot Real path of the user root directory
 * @param {ReturnType<typeof createLeftOutCounter>} leftOut Counts what the archive will lack
 * @returns {AsyncGenerator<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>} Entries to archive
 */
export async function* walkBackupFiles(resolvedRoot, leftOut) {
    // SillyBunny: names on disk can clean to ZIP paths that clash, such as one path twice or a path below a file. The restore then fails or loses an entry, so each ZIP path goes to one entry.
    // An entry whose path on disk is already its ZIP name claims the path during the walk, so it wins over every renamed entry. A renamed entry waits until the walk ends, and renamed files claim before renamed empty folders because a folder has no bytes to lose. A waiting entry gets a new lstat at its turn, and an entry that is gone, became a link or changed its kind by then takes no path.
    const claimedFiles = new Set();
    /** ZIP paths that must stay folders, which are the empty folder entries and every folder above a claimed path. */
    const claimedFolders = new Set();
    /** @type {Array<{ absolutePath: string, entryName: string, archiveName: string }>} */
    const renamedFiles = [];
    /** @type {Array<{ absolutePath: string, entryName: string, archiveName: string }>} */
    const renamedFolders = [];
    /**
     * Gives a ZIP path to one entry and logs a warning for an entry that cannot have its path.
     * @param {string} entryName Path of the file or folder on disk, relative to the root
     * @param {string} archiveName Cleaned name that the ZIP gets; the name of a folder ends in `/`
     * @returns {boolean} False when a file or a folder already has the path, or when a file has the place of a folder above it
     */
    const claimArchivePath = (entryName, archiveName) => {
        const directory = archiveName.endsWith('/');
        const archivePath = directory ? archiveName.slice(0, -1) : archiveName;
        const foldersAbove = [];
        for (let end = archivePath.indexOf('/'); end !== -1; end = archivePath.indexOf('/', end + 1)) {
            foldersAbove.push(archivePath.slice(0, end));
        }
        const fileAbove = foldersAbove.find(folder => claimedFiles.has(folder));
        let clash = '';
        if (claimedFiles.has(archivePath)) {
            clash = `another file already has the path "${archivePath}" inside the ZIP`;
        } else if (claimedFolders.has(archivePath)) {
            clash = `the path "${archivePath}" inside the ZIP is already a folder`;
        } else if (fileAbove) {
            clash = `the path "${archivePath}" inside the ZIP would be below the file "${fileAbove}"`;
        }
        if (clash) {
            console.warn(`Backup skipped "${entryName}": ${clash}.`);
            return false;
        }
        (directory ? claimedFolders : claimedFiles).add(archivePath);
        for (const folder of foldersAbove) {
            claimedFolders.add(folder);
        }
        return true;
    };
    /**
     * @param {string} absolutePath File or empty folder found by the walk
     * @param {boolean} directory Whether the entry is an empty folder
     * @returns {Promise<fs.Stats | null>} Its lstat, or null when it vanished, is a symlink, or is no longer a regular file (a folder when `directory` is true)
     */
    const lstatEntry = async (absolutePath, directory) => {
        let stat;
        try {
            stat = await fs.promises.lstat(absolutePath);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }
        const sameKind = directory ? stat.isDirectory() : stat.isFile();
        return stat.isSymbolicLink() || !sameKind ? null : stat;
    };

    /**
     * @param {string} currentDir
     * @param {string} relativePrefix
     * @returns {AsyncGenerator<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>}
     */
    async function* walk(currentDir, relativePrefix) {
        // SillyBunny: skip subdirectories that vanish or turn into non-directories or symlinks between listing and reading so backup export does not abort on concurrent folder changes.
        let dirStat = null;
        if (relativePrefix) {
            try {
                dirStat = await fs.promises.lstat(currentDir);
            } catch (error) {
                if (isTransientBackupPathError(error)) {
                    leftOut.addVanished(relativePrefix);
                    return;
                }
                throw error;
            }
            if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
                leftOut.addVanished(relativePrefix);
                return;
            }
        }

        let dirents;
        try {
            dirents = await fs.promises.readdir(currentDir, { withFileTypes: true });
        } catch (error) {
            if (relativePrefix && isTransientBackupPathError(error)) {
                leftOut.addVanished(relativePrefix);
                return;
            }
            throw error;
        }
        dirents.sort((a, b) => a.name.localeCompare(b.name));

        if (dirents.length === 0 && relativePrefix && dirStat) {
            const directoryName = getBackupEntryName(relativePrefix, true);
            if (directoryName === `${relativePrefix}/`) {
                if (claimArchivePath(relativePrefix, directoryName)) {
                    yield { absolutePath: currentDir, entryName: directoryName, size: 0, directory: true, mtime: dirStat.mtime, mode: dirStat.mode };
                }
            } else if (directoryName) {
                renamedFolders.push({ absolutePath: currentDir, entryName: relativePrefix, archiveName: directoryName });
            }
            return;
        }

        for (const dirent of dirents) {
            const absolutePath = path.resolve(currentDir, dirent.name);
            const entryName = relativePrefix ? `${relativePrefix}/${dirent.name}` : dirent.name;
            if (dirent.isSymbolicLink()) {
                if (!shouldIgnoreBackupEntry(entryName)) {
                    await leftOut.addLink(absolutePath);
                }
                continue;
            }

            if (!isPathUnderParent(resolvedRoot, absolutePath)) {
                continue;
            }

            if (shouldIgnoreBackupEntry(entryName)) {
                continue;
            }

            if (dirent.isDirectory()) {
                yield* walk(absolutePath, entryName);
            } else if (dirent.isFile()) {
                const archiveName = getBackupEntryName(entryName);
                if (!archiveName) {
                    if (archiveName !== null) {
                        leftOut.add();
                    }
                    continue;
                }
                if (archiveName !== entryName) {
                    renamedFiles.push({ absolutePath, entryName, archiveName });
                    continue;
                }

                const stat = await lstatEntry(absolutePath, false);
                if (!stat) {
                    leftOut.addVanished(entryName);
                    continue;
                }
                if (!claimArchivePath(entryName, archiveName)) {
                    leftOut.add();
                    continue;
                }
                yield { absolutePath, entryName: archiveName, size: stat.size };
            }
        }
    }

    yield* walk(resolvedRoot, '');
    for (const file of renamedFiles) {
        const stat = await lstatEntry(file.absolutePath, false);
        if (stat && claimArchivePath(file.entryName, file.archiveName)) {
            yield { absolutePath: file.absolutePath, entryName: file.archiveName, size: stat.size };
        } else if (stat) {
            leftOut.add();
        } else {
            leftOut.addVanished(file.entryName);
        }
    }
    for (const folder of renamedFolders) {
        const stat = await lstatEntry(folder.absolutePath, true);
        if (stat && claimArchivePath(folder.entryName, folder.archiveName)) {
            yield { absolutePath: folder.absolutePath, entryName: folder.archiveName, size: 0, directory: true, mtime: stat.mtime, mode: stat.mode };
        }
    }
}

/**
 * Determines whether an archive exceeds ZIP32 bounds and must use the ZIP64 `archiver` fallback.
 * @param {{ entryCount: number, totalUncompressedBytes: number, maxFileBytes: number }} summary Size summary of the files walked so far
 * @param {{ maxEntries?: number, maxFileBytes?: number, maxTotalBytes?: number }} [thresholds] Optional threshold overrides
 * @returns {boolean} True when ZIP64 fallback is required
 */
function needsZip64Fallback(summary, thresholds = DEFAULT_ZIP64_THRESHOLDS) {
    const maxEntries = thresholds?.maxEntries ?? DEFAULT_ZIP64_THRESHOLDS.maxEntries;
    const maxFileBytes = thresholds?.maxFileBytes ?? DEFAULT_ZIP64_THRESHOLDS.maxFileBytes;
    const maxTotalBytes = thresholds?.maxTotalBytes ?? DEFAULT_ZIP64_THRESHOLDS.maxTotalBytes;

    return summary.entryCount > maxEntries
        || summary.maxFileBytes >= maxFileBytes
        || summary.totalUncompressedBytes >= maxTotalBytes;
}

/**
 * Lists the files of a backup, and stops as soon as a ZIP32 limit is crossed. The list is therefore never longer than
 * the entry limit, and an account that needs the ZIP64 fallback is walked again lazily by that fallback instead of
 * being held in memory.
 * @param {string} resolvedRoot Real path of the user root directory
 * @param {{ maxEntries?: number, maxFileBytes?: number, maxTotalBytes?: number }} [thresholds] Optional threshold overrides
 * @returns {Promise<{ needsZip64: boolean, files: Array<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>, leftOut: ReturnType<typeof createLeftOutCounter> }>} The entries, or an empty list when ZIP64 is needed
 */
export async function collectBackupFiles(resolvedRoot, thresholds = undefined) {
    /** @type {Array<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>} */
    const files = [];
    const summary = { entryCount: 0, totalUncompressedBytes: 0, maxFileBytes: 0 };
    const leftOut = createLeftOutCounter(resolvedRoot);

    for await (const file of walkBackupFiles(resolvedRoot, leftOut)) {
        files.push(file);
        summary.entryCount += 1;
        summary.totalUncompressedBytes += file.size;
        summary.maxFileBytes = Math.max(summary.maxFileBytes, file.size);

        if (needsZip64Fallback(summary, thresholds)) {
            return { needsZip64: true, files: [], leftOut };
        }
    }

    return { needsZip64: false, files, leftOut };
}

// Not defined on Windows, where the identity check in openBackupFile() is the only guard.
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const BACKUP_OPEN_ATTEMPTS = 2;

/**
 * Opens a regular file of a user folder for a backup, refusing anything that is no longer that file.
 * The walk only skips symlinks that exist when it looks, so the open must not follow one that replaced the file
 * afterwards: it uses O_NOFOLLOW where the platform has it, and it always checks that the opened descriptor is the
 * file that the preceding lstat saw (same device and inode). A file that was rewritten atomically in between gets one retry.
 * @param {string} absolutePath Absolute path of the file inside the real user root
 * @returns {Promise<{ fileHandle: fs.promises.FileHandle, stat: fs.Stats } | null>} The opened file, or null when it vanished, is a symlink or is not a regular file
 */
export async function openBackupFile(absolutePath) {
    for (let attempt = 0; attempt < BACKUP_OPEN_ATTEMPTS; attempt++) {
        let pathStat;
        try {
            pathStat = await fs.promises.lstat(absolutePath);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }
        if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
            return null;
        }

        let fileHandle;
        try {
            fileHandle = await fs.promises.open(absolutePath, fs.constants.O_RDONLY | O_NOFOLLOW);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }

        try {
            const fdStat = await fileHandle.stat();
            if (fdStat.isFile() && sameFileIdentity(fdStat, pathStat)) {
                return { fileHandle, stat: fdStat };
            }
        } catch (error) {
            await fileHandle.close().catch(() => {});
            throw error;
        }
        await fileHandle.close().catch(() => {});
    }

    console.warn(`Backup skipped "${absolutePath}": the file changed while it was being opened.`);
    return null;
}
