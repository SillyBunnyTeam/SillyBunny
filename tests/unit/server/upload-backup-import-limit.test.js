import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import { getUploadMiddleware } from '../../../src/middleware/multerMonkeyPatch.js';
import { createUploadStorage } from '../../../src/middleware/uploadStorage.js';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

const BACKUP_IMPORT = '/api/users/import-sillytavern/zip';
const OVER_THE_LIMIT = Buffer.alloc(1.5 * 1024 * 1024);

const uploadsPath = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-upload-limit-'));
/** @type {Record<string, any>} */
const users = { admin: { profile: { admin: true } }, member: { profile: { admin: false } } };
const fullDisk = {
    _handleFile: (/** @type {any} */ _request, /** @type {any} */ file, /** @type {Function} */ callback) => {
        file.stream.resume();
        callback(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' }));
    },
    _removeFile: (/** @type {any} */ _request, /** @type {any} */ _file, /** @type {Function} */ callback) => callback(null),
};

/** @type {import('node:http').Server[]} */
const servers = [];

/** @param {any} storage */
async function start(storage) {
    const app = express();
    app.use((/** @type {any} */ request, _response, next) => {
        request.user = users[String(request.headers['x-test-user'])];
        next();
    });
    app.use(getUploadMiddleware(uploadsPath, storage));
    app.post('*', (/** @type {any} */ request, response) => response.json({ size: request.file.size }));
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
}

/**
 * @param {string} url
 * @param {string} user
 * @param {string} [method]
 */
async function upload(url, user, method = 'POST') {
    const body = new FormData();
    body.append('avatar', new Blob([OVER_THE_LIMIT]), 'backup.zip');
    const response = await fetch(url, { method, headers: { 'x-test-user': user }, body });
    return { status: response.status, text: await response.text() };
}

describe('a backup import above uploads.maxFileSizeMb', () => {
    /** @type {string} */
    let server;

    beforeAll(async () => {
        process.env.SILLYTAVERN_UPLOADS_MAXFILESIZEMB = '1';
        server = await start(createUploadStorage(uploadsPath));
    });

    beforeEach(() => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterAll(() => {
        delete process.env.SILLYTAVERN_UPLOADS_MAXFILESIZEMB;
        for (const open of servers) open.close();
        fs.rmSync(uploadsPath, { recursive: true, force: true });
    });

    test('is accepted from an admin', async () => {
        expect(await upload(server + BACKUP_IMPORT, 'admin')).toEqual({ status: 200, text: JSON.stringify({ size: OVER_THE_LIMIT.length }) });
    });

    test('is refused from a member, because the limit protects the disk of a shared server', async () => {
        expect(await upload(server + BACKUP_IMPORT, 'member')).toEqual({ status: 413, text: 'The file is larger than the upload limit of 1 MB.' });
    });

    test('does not lift the limit of another upload of an admin', async () => {
        expect((await upload(`${server}/api/characters/import`, 'admin')).status).toBe(413);
    });

    test('names a full disk instead of a server error', async () => {
        expect(await upload(await start(fullDisk) + BACKUP_IMPORT, 'admin')).toEqual({ status: 507, text: 'Not enough free storage.' });
    });

    test('keeps the upload limit on non-POST requests to the backup import path', async () => {
        expect((await upload(server + BACKUP_IMPORT, 'admin', 'PUT')).status).toBe(413);
    });

    test('removes the partial upload file when storage fails with ENOSPC', async () => {
        const isolatedUploads = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-enospc-cleanup-'));
        const writeSpy = jest.spyOn(fs, 'createWriteStream').mockImplementationOnce(/** @type {any} */ ((filePath) => {
            const stream = fs.createWriteStream(filePath);
            stream.once('finish', () => {
                stream.emit('error', Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' }));
            });
            return stream;
        }));
        try {
            const storage = createUploadStorage(isolatedUploads);
            const baseRemove = storage._removeFile.bind(storage);
            const removeSpy = jest.fn((req, file, cb) => baseRemove(req, file, cb));
            storage._removeFile = removeSpy;

            const error = await new Promise((resolve) => {
                storage._handleFile(/** @type {any} */ ({}), /** @type {any} */ ({
                    stream: Readable.from(['partial']),
                }), resolve);
            });
            expect(error?.code).toBe('ENOSPC');
            expect(removeSpy).toHaveBeenCalledTimes(1);
            expect(fs.readdirSync(isolatedUploads)).toEqual([]);
        } finally {
            writeSpy.mockRestore();
            fs.rmSync(isolatedUploads, { recursive: true, force: true });
        }
    });
});
