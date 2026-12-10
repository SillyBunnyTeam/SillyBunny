import crypto from 'node:crypto';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

const PARTIAL_FILE_PATTERN = /^\.import-[0-9a-f]{16}\.partial$/;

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
