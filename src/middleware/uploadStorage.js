import fs from 'node:fs';

import multer from 'multer';

const BACKUP_IMPORT_PATH = '/api/users/import-sillytavern/zip';

/** The answer to an upload or an import that filled the disk. */
export const STORAGE_FULL_MESSAGE = 'Not enough free storage.';

function isDirectory(directoryPath) {
    try {
        return fs.statSync(directoryPath).isDirectory();
    } catch {
        return false;
    }
}

export function ensureUploadDirectory(uploadsPath) {
    try {
        fs.mkdirSync(uploadsPath);
    } catch (error) {
        if (error?.code === 'EEXIST' && isDirectory(uploadsPath)) {
            return;
        }

        throw error;
    }
}

/**
 * Whether an upload may be larger than `uploads.maxFileSizeMb`. The limit keeps the accounts of a shared server from
 * filling its disk. An admin can change it, so for an admin it would only block the restore of their own large backup.
 * @param {import('express').Request} request Request with a user
 * @returns {boolean}
 */
export function mayExceedUploadLimit(request) {
    return request.path === BACKUP_IMPORT_PATH && Boolean(request.user?.profile?.admin);
}

export function createUploadStorage(uploadsPath) {
    ensureUploadDirectory(uploadsPath);

    return multer.diskStorage({
        destination: (_request, _file, callback) => callback(null, uploadsPath),
    });
}
