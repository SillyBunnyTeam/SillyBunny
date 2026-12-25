import { Buffer } from 'node:buffer';
import path from 'node:path';
import fs from 'node:fs';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileSyncAtomic } from 'write-file-atomic';

import { validateAssetFileName } from './assets.js';
import { clientRelativePath, isPathUnderParent } from '../util.js';

export const router = express.Router();

router.post('/sanitize-filename', async (request, response) => {
    try {
        // SillyBunny: check the raw value first, because String(undefined) is the non-empty text `undefined`.
        if (!request.body.fileName) {
            return response.status(400).send('No fileName specified');
        }

        const fileName = String(request.body.fileName);

        const sanitizedFilename = sanitize(fileName);
        return response.send({ fileName: sanitizedFilename });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/upload', async (request, response) => {
    try {
        if (!request.body.name) {
            return response.status(400).send('No upload name specified');
        }

        if (!request.body.data) {
            return response.status(400).send('No upload data specified');
        }

        // Validate filename
        const validation = validateAssetFileName(request.body.name);
        if (validation.error)
            return response.status(400).send(validation.message);

        const pathToUpload = path.join(request.user.directories.files, request.body.name);
        // SillyBunny: Bun before 1.4 ignores fs.writeSync string encodings, so decode before the atomic write.
        writeFileSyncAtomic(pathToUpload, Buffer.from(String(request.body.data), 'base64'));
        const url = clientRelativePath(request.user.directories.root, pathToUpload);
        console.info(`Uploaded file: ${url} from ${request.user.profile.handle}`);
        return response.send({ path: url });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/delete', async (request, response) => {
    try {
        if (!request.body.path) {
            return response.status(400).send('No path specified');
        }

        const pathToDelete = path.join(request.user.directories.root, request.body.path);
        // SillyBunny: a prefix match also accepts sibling folders whose names start with the files folder name.
        if (!isPathUnderParent(request.user.directories.files, pathToDelete)) {
            return response.status(400).send('Invalid path');
        }

        if (!fs.existsSync(pathToDelete)) {
            return response.status(404).send('File not found');
        }

        fs.unlinkSync(pathToDelete);
        console.info(`Deleted file: ${request.body.path} from ${request.user.profile.handle}`);
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/verify', async (request, response) => {
    try {
        if (!Array.isArray(request.body.urls)) {
            return response.status(400).send('No URLs specified');
        }

        const verified = {};

        for (const url of request.body.urls) {
            const pathToVerify = path.join(request.user.directories.root, url);
            // SillyBunny: a prefix match also accepts sibling folders whose names start with the files folder name.
            if (!isPathUnderParent(request.user.directories.files, pathToVerify)) {
                console.warn(`File verification: Invalid path: ${pathToVerify}`);
                continue;
            }
            const fileExists = fs.existsSync(pathToVerify);
            verified[url] = fileExists;
        }

        return response.send(verified);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/list', async (request, response) => {
    try {
        // Only names that start with the prefix are returned. Without a prefix, all files are
        const prefix = String(request.body?.prefix ?? '');
        const entries = await fs.promises.readdir(request.user.directories.files, { withFileTypes: true });
        const fileNames = entries.filter(entry => entry.isFile() && entry.name.startsWith(prefix)).map(entry => entry.name);
        return response.send(fileNames);
    } catch (error) {
        console.error('Failed to list user files:', error);
        return response.sendStatus(500);
    }
});
