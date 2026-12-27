import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import multer from 'multer';
import { getConfigValue } from '../util.js';
import { mayExceedUploadLimit, STORAGE_FULL_MESSAGE } from './uploadStorage.js';

const MEGABYTE = 1024 * 1024;
// SillyBunny: upstream's fixed text field limit, which getUploadMiddleware() keeps as a ceiling.
const MAX_FIELD_SIZE = 500 * MEGABYTE;

/**
 * Decodes a file name from Latin1 to UTF-8.
 * @param {string} str Input string
 * @returns {string} Decoded file name
 */
function decodeFileName(str) {
    return Buffer.from(str, 'latin1').toString('utf-8');
}

/**
 * Middleware to decode file names from Latin1 to UTF-8.
 * See: https://github.com/expressjs/multer/issues/1104
 * @param {import('express').Request} req Request
 * @param {import('express').Response} _res Response
 * @param {import('express').NextFunction} next Next middleware
 */
export default function multerMonkeyPatch(req, _res, next) {
    try {
        if (req.file) {
            req.file.originalname = decodeFileName(req.file.originalname);
        }

        next();
    } catch (error) {
        console.error('Error in multerMonkeyPatch:', error);
        next();
    }
}

/**
 * Middleware to remove the temporary file of an upload once the request is over.
 * Most endpoints move or delete the file themselves. This covers the ones that do not expect a file, and failed requests.
 * @param {import('express').Request} req Request
 * @param {import('express').Response} res Response
 * @param {import('express').NextFunction} next Next middleware
 */
export function removeUploadWhenDone(req, res, next) {
    const uploadPath = req.file?.path;

    if (uploadPath) {
        res.once('close', () => {
            fs.promises.rm(uploadPath, { force: true }).catch(error => {
                console.warn('Could not remove the temporary upload file', uploadPath, error?.message);
            });
        });
    }

    next();
}

/**
 * Creates the middleware that stores the uploaded file of a request in the uploads folder.
 * A file larger than `uploads.maxFileSizeMb` is not stored, and the request is answered with 413.
 * SillyBunny: server-main.js passes its own storage, which avoids Bun's recursive mkdir bug on read-only Windows folders.
 * SillyBunny: a text field takes the smaller of the file limit and upstream's 500 MB. Multer holds fields in memory,
 * so `uploads.maxFileSizeMb: 0` (no file limit) must not remove the field limit.
 * SillyBunny: an admin's backup import has no file limit, and a full disk is answered with 507.
 * @param {string} uploadsPath Path to the uploads folder
 * @param {import('multer').StorageEngine} [storage] Storage engine that replaces the uploads folder
 * @returns {import('express').RequestHandler} Upload middleware
 */
export function getUploadMiddleware(uploadsPath, storage) {
    const maxFileSizeMb = Number(getConfigValue('uploads.maxFileSizeMb', 500, 'number'));
    const fileSize = maxFileSizeMb > 0 ? maxFileSizeMb * MEGABYTE : Infinity;
    const fieldSize = Math.min(fileSize, MAX_FIELD_SIZE);
    const createUpload = (/** @type {number} */ maxFileSize) => multer({ ...(storage ? { storage } : { dest: uploadsPath }), limits: { fieldSize, fileSize: maxFileSize } }).single('avatar');
    const upload = createUpload(fileSize);
    const uploadAnySize = createUpload(Infinity);

    return function (req, res, next) {
        const handleUpload = mayExceedUploadLimit(req) ? uploadAnySize : upload;
        handleUpload(req, res, (error) => {
            if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
                console.warn(`Upload to ${req.originalUrl} rejected: the file is larger than ${maxFileSizeMb} MB. The limit is uploads.maxFileSizeMb in config.yaml.`);
                return res.status(413).send(`The file is larger than the upload limit of ${maxFileSizeMb} MB.`);
            }

            if (error?.code === 'ENOSPC') {
                console.warn(`Upload to ${req.originalUrl} failed: ${error.message}`);
                return res.status(507).type('text/plain').send(STORAGE_FULL_MESSAGE);
            }

            next(error);
        });
    };
}
