import crypto from 'node:crypto';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

const PARTIAL_FILE_PATTERN = /^\.import-[0-9a-f]{16}\.partial$/;
const WINDOWS_RENAME_RETRY_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);
const WINDOWS_RENAME_RETRY_DELAYS_MS = [50, 125, 250];

/** Account folders with an import running, counted so that a second import does not sweep the first one's files. */
const runningImports = new Map();

/**
 * The name of the temporary file that a ZIP entry is written to before it is renamed into place.
 * It is short, so that it fits where the destination name is near the length limit.
 * @returns {string}
 */
export function createImportPartialName() {
    return `.import-${crypto.randomBytes(8).toString('hex')}.partial`;
}

/**
 * Renames a finished partial file over the file that it replaces, and throws the error of the last attempt.
 * Where files have POSIX modes, the new file takes the permission bits of the file that it replaces, because the rename
 * would otherwise give an owner-only file such as `secrets.json` the default mode of a new file. It takes no setuid,
 * setgid or sticky bit, so content from an uploaded archive never gains one. A file system that refuses the mode change
 * (an exFAT drive, some mounted storage) gets the file with the default mode.
 * On Windows a scanner or the search indexer can hold either file for a moment after it closes, and the rename then
 * fails with `EPERM`, `EBUSY` or `EACCES`, so it is tried again after each delay of `WINDOWS_RENAME_RETRY_DELAYS_MS`.
 * @param {string} partialPath
 * @param {string} destinationPath
 * @returns {Promise<void>}
 */
export async function movePartialFileIntoPlace(partialPath, destinationPath) {
    if (process.platform !== 'win32') {
        const replaced = await fsPromises.lstat(destinationPath).catch(() => null);
        if (replaced?.isFile()) {
            await fsPromises.chmod(partialPath, replaced.mode & 0o777).catch(() => { });
        }
    }

    await withWindowsRenameRetry(() => fsPromises.rename(partialPath, destinationPath));
}

/**
 * Runs `replace` again after each delay of `WINDOWS_RENAME_RETRY_DELAYS_MS` while it fails on Windows with a code of
 * `WINDOWS_RENAME_RETRY_CODES`, from a rename or from an error that names no `syscall`. Any other error is thrown at
 * once. When the delays are used up, the error of the last attempt is thrown.
 * @param {() => Promise<void>} replace Atomic replacement that can start again if Windows blocks the rename.
 */
export async function withWindowsRenameRetry(replace) {
    for (let attempt = 0; ; attempt++) {
        try {
            await replace();
            return;
        } catch (error) {
            const retryable = process.platform === 'win32'
                && WINDOWS_RENAME_RETRY_CODES.has(error?.code)
                && (!error.syscall || error.syscall === 'rename');
            if (!retryable || attempt >= WINDOWS_RENAME_RETRY_DELAYS_MS.length) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]));
        }
    }
}

/**
 * Removes the files that an import left when it stopped in the middle of an entry.
 * It removes regular files of the exact name of `createImportPartialName()` and follows no link: a link, a folder
 * that has such a name, and a link to a folder stay as they are.
 * @param {string} directory
 * @param {boolean} recursive Whether to enter the folders of `directory` that are not links
 */
async function removePartialFiles(directory, recursive) {
    let entries;
    try {
        entries = await fsPromises.readdir(directory, { withFileTypes: true });
    } catch {
        return;
    }

    for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isFile() && PARTIAL_FILE_PATTERN.test(entry.name)) {
            await fsPromises.rm(entryPath, { force: true }).catch(() => { });
        } else if (recursive && entry.isDirectory()) {
            await removePartialFiles(entryPath, true);
        }
    }
}

/**
 * Runs an import of ZIP entries into an account, after it removes the partial files of an earlier import that
 * stopped. Only the folders that an import writes to are swept: the account root without its subfolders, and each of
 * `importFolders` with everything in it. When another import into the same account runs, nothing is removed, because
 * its files are in use.
 * @template T
 * @param {string} accountRoot
 * @param {string[]} importFolders Names of the folders of the account that an import writes to
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function runImportAfterSweepingPartialFiles(accountRoot, importFolders, run) {
    const alreadyRunning = (runningImports.get(accountRoot) ?? 0) > 0;
    runningImports.set(accountRoot, (runningImports.get(accountRoot) ?? 0) + 1);
    try {
        if (!alreadyRunning) {
            await removePartialFiles(accountRoot, false);
            for (const folder of importFolders) {
                const folderPath = path.join(accountRoot, folder);
                const stats = await fsPromises.lstat(folderPath).catch(() => null);
                if (stats?.isDirectory()) {
                    await removePartialFiles(folderPath, true);
                }
            }
        }
        return await run();
    } finally {
        const remaining = runningImports.get(accountRoot) - 1;
        if (remaining > 0) {
            runningImports.set(accountRoot, remaining);
        } else {
            runningImports.delete(accountRoot);
        }
    }
}
