import fs from 'node:fs';

import multer from 'multer';

const BACKUP_IMPORT_PATH = '/api/users/import-sillytavern/zip';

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
    return request.method === 'POST' && request.path === BACKUP_IMPORT_PATH && Boolean(request.user?.profile?.admin);
}

export function createUploadStorage(uploadsPath) {
    ensureUploadDirectory(uploadsPath);

    const storage = multer.diskStorage({
        destination: (_request, _file, callback) => callback(null, uploadsPath),
    });
    const handleFile = storage._handleFile.bind(storage);
    storage._handleFile = (request, file, callback) => {
        handleFile(request, file, (error, info) => {
            if (!error || !file.path) {
                return callback(error, info);
            }
            // Multer drops the file from its abort list when _handleFile errors after file.stream ends (for example ENOSPC on final flush), so unlink it here.
            storage._removeFile(request, file, () => callback(error));
        });
    };
    return storage;
}
