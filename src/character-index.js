import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import {
    ANDROID_SQLITE_MMAP_SIZE,
    DESKTOP_SQLITE_MMAP_SIZE,
    SQLITE_CACHE_SIZE_KIB,
    SQLITE_INCREMENTAL_VACUUM_PAGES,
    SqliteCache,
    getCacheDirectory,
    getFileKey,
    getFileStamp,
    getSqliteCachePragmas,
    hasNulCharacter,
} from './sqlite-cache.js';

export {
    ANDROID_SQLITE_MMAP_SIZE,
    DESKTOP_SQLITE_MMAP_SIZE,
    SQLITE_CACHE_SIZE_KIB,
    SQLITE_INCREMENTAL_VACUUM_PAGES,
    getSqliteCachePragmas as getCharacterIndexPragmas,
};

// Raise the version when the stored data for an unchanged card file changes, for example after a parser fix.
// An index file with another version is deleted and built again.
const SCHEMA_VERSION = 1;
// Rows per transaction when many cards are stored at once, so a cold start commits once per batch instead of once per card.
const SET_BATCH_SIZE = 200;

const SCHEMA = `CREATE TABLE characters (
    directory TEXT NOT NULL,
    file_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime REAL NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (directory, file_name)
)`;

const STATEMENTS = {
    get: 'SELECT data FROM characters WHERE directory = ? AND file_name = ? AND size = ? AND mtime = ?',
    set: 'INSERT OR REPLACE INTO characters (directory, file_name, size, mtime, data) VALUES (?, ?, ?, ?, ?)',
    delete: 'DELETE FROM characters WHERE directory = ? AND file_name = ?',
    listDirectory: 'SELECT file_name FROM characters WHERE directory = ?',
    listDirectoryEntries: 'SELECT file_name, size, mtime, data FROM characters WHERE directory = ?',
    listAll: 'SELECT directory, file_name FROM characters',
};

const MESSAGES = {
    nodeTooOld: 'The character cache needs Node.js 22.13 or newer, so cards are read from their files.',
    failed: 'Character index error. Cards are read from their files until the server restarts:',
    closeFailed: 'Could not close the character index:',
};

/**
 * @param {string} directory Characters directory
 * @returns {Set<string>} Names of the card files in the directory
 */
function listCardFiles(directory) {
    try {
        return new Set(fs.readdirSync(directory).filter(file => file.endsWith('.png')));
    } catch {
        return new Set();
    }
}

/**
 * Keeps parsed character cards in a SQLite file, so a restart does not parse every card PNG again.
 * The card files stay the source of truth: an entry is used only while its file has the same size and
 * modification time as when the card was parsed, and the database file can be deleted at any time.
 */
export class CharacterIndex {
    #cache;

    /**
     * @param {object} options Index options
     * @param {boolean} options.enabled Keep parsed cards on disk
     */
    constructor({ enabled }) {
        this.#cache = new SqliteCache({
            fileName: 'characters.sqlite',
            enabled,
            schemaVersion: SCHEMA_VERSION,
            schema: SCHEMA,
            statements: STATEMENTS,
            messages: MESSAGES,
        });
    }

    /**
     * @returns {string}
     */
    get filePath() {
        return this.#cache.filePath;
    }

    /**
     * @param {string} filePath Card file path
     * @param {fs.Stats} fileStat Card file metadata
     * @returns {string|undefined} Card data, or undefined if the index is off or has no entry for this size and modification time
     */
    get(filePath, fileStat) {
        return this.#cache.use(statements => statements.get.get(...getFileKey(filePath), ...getFileStamp(fileStat))?.data);
    }

    /**
     * Reads every stored card of a directory with one query, for callers that read all cards of the directory.
     * @param {string} directory Characters directory
     * @returns {Map<string, { size: number, mtimeMs: number, data: string }>} Stored cards by file name. A card is
     * current only while its file has this size and modification time. Empty if the index is off.
     */
    getDirectoryEntries(directory) {
        return this.#cache.use((statements) => {
            const entries = new Map();
            for (const row of statements.listDirectoryEntries.all(path.resolve(directory))) {
                entries.set(row.file_name, { size: Number(row.size), mtimeMs: row.mtime, data: row.data });
            }
            return entries;
        }, new Map());
    }

    /**
     * @param {string} filePath Card file path
     * @param {fs.Stats} fileStat Card file metadata, read before the card was parsed. Metadata read after parsing can
     * belong to a newer version of the file than the data, and the index would then return the old data for it.
     * @param {string} data Card data
     */
    set(filePath, fileStat, data) {
        this.setMany([{ filePath, fileStat, data }]);
    }

    /**
     * Stores many cards, committing up to 200 at a time. Each batch runs synchronously, so a transaction never stays
     * open while other code runs.
     * @param {{ filePath: string, fileStat: fs.Stats, data: string }[]} entries Cards to store, with the metadata
     * that was read before each card was parsed
     */
    setMany(entries) {
        // Node.js 22 returns a stored TEXT value only up to its first NUL character, so the index would return a cut-off card.
        const storable = entries.filter(entry => !hasNulCharacter(entry.data));
        if (!storable.length) {
            return;
        }

        if (storable.length === 1) {
            const [{ filePath, fileStat, data }] = storable;
            this.#cache.use((statements) => {
                statements.set.run(...getFileKey(filePath), ...getFileStamp(fileStat), data);
            });
            return;
        }

        for (let start = 0; start < storable.length; start += SET_BATCH_SIZE) {
            const batch = storable.slice(start, start + SET_BATCH_SIZE);
            const committed = this.#cache.use((statements, run) => {
                run('BEGIN IMMEDIATE');
                try {
                    for (const { filePath, fileStat, data } of batch) {
                        statements.set.run(...getFileKey(filePath), ...getFileStamp(fileStat), data);
                    }
                    run('COMMIT');
                    return true;
                } catch (error) {
                    try {
                        run('ROLLBACK');
                    } catch {
                        // SQLite rolls back by itself after some errors, and SqliteCache closes the database anyway.
                    }
                    throw error;
                }
            }, false);
            if (!committed) {
                return;
            }
        }
    }

    /**
     * @param {string} filePath Card file path
     */
    delete(filePath) {
        this.#cache.use(statements => {
            statements.delete.run(...getFileKey(filePath));
        });
    }

    /**
     * @param {string} directory Characters directory
     * @param {string[]} fileNames Names of the card files in the directory
     */
    pruneDirectory(directory, fileNames) {
        this.#cache.use((statements, run) => {
            const resolvedDirectory = path.resolve(directory);
            const existingFiles = new Set(fileNames);
            const toDelete = [];
            for (const { file_name: fileName } of statements.listDirectory.all(resolvedDirectory)) {
                if (!existingFiles.has(fileName)) {
                    toDelete.push(fileName);
                }
            }
            if (toDelete.length > 0) {
                run('BEGIN IMMEDIATE');
                try {
                    for (const fileName of toDelete) {
                        statements.delete.run(resolvedDirectory, fileName);
                    }
                    run('COMMIT');
                } catch (transactionError) {
                    try {
                        run('ROLLBACK');
                    } catch {
                        // Ignore rollback failures after a transaction error.
                    }
                    throw transactionError;
                }
            }
        });
    }

    /**
     * Removes the cards whose files are not in any user's characters directory, and deletes the
     * node-persist cache directory that this index replaces.
     * @param {import('./users.js').UserDirectoryList[]} directoriesList Directories of all users
     * @returns {Promise<void>}
     */
    async prune(directoriesList) {
        try {
            await fsPromises.rm(path.join(getCacheDirectory(), 'characters'), { recursive: true, force: true });
        } catch (error) {
            console.warn('Could not delete the old character disk cache:', error);
        }

        this.#cache.use((statements, run) => {
            const cardFiles = new Map(directoriesList.map(directories => {
                const directory = path.resolve(directories.characters);
                return [directory, listCardFiles(directory)];
            }));
            const toDelete = [];
            for (const { directory, file_name: fileName } of statements.listAll.all()) {
                if (!cardFiles.get(directory)?.has(fileName)) {
                    toDelete.push([directory, fileName]);
                }
            }
            if (toDelete.length > 0) {
                run('BEGIN IMMEDIATE');
                try {
                    for (const [directory, fileName] of toDelete) {
                        statements.delete.run(directory, fileName);
                    }
                    run('COMMIT');
                } catch (transactionError) {
                    try {
                        run('ROLLBACK');
                    } catch {
                        // Ignore rollback failures after a transaction error.
                    }
                    throw transactionError;
                }
            }
            run(`PRAGMA incremental_vacuum(${SQLITE_INCREMENTAL_VACUUM_PAGES})`);
        });
    }

    /**
     * While the index is on, the next call that uses it opens the database file again.
     */
    close() {
        this.#cache.close();
    }
}
