import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import { initContractConfig } from '../../support/util/lower-risk-contract-harness.js';

// Initialize config before importing the files router because module evaluation reads whitelistImportDomains at import time.
const contractConfig = await initContractConfig('sillybunny-data-bank-files-cfg-');
const { router: filesRouter } = await import('../../../src/endpoints/files.js');

const OUTSIDE_SECRET_CONTENT = 'outside-root-secret-sentinel';
const SIBLING_SENTINEL_CONTENT = 'files-sibling-prefix-sentinel';
const USER_ROOT_SENTINEL_CONTENT = 'user-root-outside-files-sentinel';

let server = null;
let baseUrl = '';
let tempRoot = '';
let userRoot = '';
let filesDir = '';
let siblingFilesDir = '';
let outsideDir = '';
let outsideSecretPath = '';
let outsideSentinelPath = '';
let siblingEvilPath = '';
let siblingSentinelPath = '';
let userRootOutsideFilesPath = '';

async function postJson(route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Connection': 'close',
        },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    if (text.length > 0) {
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
    }
    return { status: response.status, text, json };
}

function resetFixtureFiles() {
    for (const entry of fs.readdirSync(filesDir)) {
        fs.rmSync(path.join(filesDir, entry), { recursive: true, force: true });
    }
    fs.writeFileSync(outsideSecretPath, OUTSIDE_SECRET_CONTENT, 'utf8');
    fs.writeFileSync(outsideSentinelPath, OUTSIDE_SECRET_CONTENT, 'utf8');
    fs.writeFileSync(siblingEvilPath, SIBLING_SENTINEL_CONTENT, 'utf8');
    fs.writeFileSync(siblingSentinelPath, SIBLING_SENTINEL_CONTENT, 'utf8');
    fs.writeFileSync(userRootOutsideFilesPath, USER_ROOT_SENTINEL_CONTENT, 'utf8');
}

describe('Data Bank files endpoint contract', () => {
    beforeAll(async () => {
        tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-data-bank-files-'));
        userRoot = path.join(tempRoot, 'user');
        filesDir = path.join(userRoot, 'user', 'files');
        siblingFilesDir = path.join(userRoot, 'user', 'files-sibling');
        outsideDir = path.join(tempRoot, 'outside');

        fs.mkdirSync(filesDir, { recursive: true });
        fs.mkdirSync(siblingFilesDir, { recursive: true });
        fs.mkdirSync(outsideDir, { recursive: true });

        outsideSecretPath = path.join(outsideDir, 'secret.txt');
        outsideSentinelPath = path.join(outsideDir, 'sentinel.txt');
        siblingEvilPath = path.join(siblingFilesDir, 'evil.txt');
        siblingSentinelPath = path.join(siblingFilesDir, 'sentinel.txt');
        userRootOutsideFilesPath = path.join(userRoot, 'user', 'outside-files.txt');

        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use((req, _res, next) => {
            req.user = {
                profile: { handle: 'data-bank-test-user' },
                directories: {
                    root: userRoot,
                    files: filesDir,
                },
            };
            next();
        });
        app.use('/api/files', filesRouter);

        server = await new Promise((resolve, reject) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
            listener.once('error', reject);
        });
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
        baseUrl = `http://127.0.0.1:${port}`;
    });

    beforeEach(() => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        resetFixtureFiles();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => {
                server.close(error => (error && error.code !== 'ERR_SERVER_NOT_RUNNING') ? reject(error) : resolve());
            });
            server = null;
        }
        if (tempRoot) {
            fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5 });
        }
        contractConfig.cleanup();
    });

    describe('POST /api/files/sanitize-filename', () => {
        test('preserves a valid filename', async () => {
            const res = await postJson('/api/files/sanitize-filename', {
                fileName: 'lore-entry_01.txt',
            });

            expect(res.status).toBe(200);
            expect(res.json).toEqual({ fileName: 'lore-entry_01.txt' });
        });

        test('strips unsafe path and shell characters and reserved names', async () => {
            const unsafeRes = await postJson('/api/files/sanitize-filename', {
                fileName: 'dir/sub:name*?<>|".txt',
            });
            expect(unsafeRes.status).toBe(200);
            expect(unsafeRes.json).toEqual({ fileName: 'dirsubname.txt' });

            const reservedRes = await postJson('/api/files/sanitize-filename', {
                fileName: 'CON',
            });
            expect(reservedRes.status).toBe(200);
            expect(reservedRes.json).toEqual({ fileName: '' });
        });

        test('returns 400 when fileName is an empty string', async () => {
            const res = await postJson('/api/files/sanitize-filename', {
                fileName: '',
            });

            expect(res.status).toBe(400);
            expect(res.text).toBe('No fileName specified');
        });

        test.each([
            ['is missing', {}],
            ['is null', { fileName: null }],
        ])('returns 400 when fileName %s', async (_label, body) => {
            const res = await postJson('/api/files/sanitize-filename', body);

            expect(res.status).toBe(400);
            expect(res.text).toBe('No fileName specified');
        });
    });

    describe('POST /api/files/upload', () => {
        test('decodes base64 UTF-8 text, writes atomically without stray temp files, and returns clientRelativePath', async () => {
            const utf8Content = 'Heading: cafe\u0301\nKanji: \u65e5\u672c\u8a9e\nEmoji: \ud83d\udc30\n';
            const res = await postJson('/api/files/upload', {
                name: 'utf8-notes_01.txt',
                data: Buffer.from(utf8Content, 'utf8').toString('base64'),
            });

            expect(res.status).toBe(200);
            expect(res.json).toEqual({ path: '/user/files/utf8-notes_01.txt' });

            const diskPath = path.join(filesDir, 'utf8-notes_01.txt');
            expect(fs.readFileSync(diskPath, 'utf8')).toBe(utf8Content);
            expect(fs.readdirSync(filesDir)).toEqual(['utf8-notes_01.txt']);
        });

        test('preserves arbitrary binary bytes losslessly across base64 upload', async () => {
            const allBytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
            const pngSignature = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
            const payload = Buffer.concat([pngSignature, allBytes]);

            const res = await postJson('/api/files/upload', {
                name: 'sample-binary.bin',
                data: payload.toString('base64'),
            });

            expect(res.status).toBe(200);
            expect(res.json).toEqual({ path: '/user/files/sample-binary.bin' });

            const diskBytes = fs.readFileSync(path.join(filesDir, 'sample-binary.bin'));
            expect(diskBytes.equals(payload)).toBe(true);
            expect(fs.readdirSync(filesDir)).toEqual(['sample-binary.bin']);
        });

        test('overwrites an existing file atomically with new content and leaves no temp files', async () => {
            const initialPayload = Buffer.from('initial-longer-payload-contents-for-overwrite-check', 'utf8');
            const updatedPayload = Buffer.from('short-v2', 'utf8');

            const firstRes = await postJson('/api/files/upload', {
                name: 'overwrite-target.txt',
                data: initialPayload.toString('base64'),
            });
            expect(firstRes.status).toBe(200);
            expect(fs.readFileSync(path.join(filesDir, 'overwrite-target.txt')).equals(initialPayload)).toBe(true);

            const secondRes = await postJson('/api/files/upload', {
                name: 'overwrite-target.txt',
                data: updatedPayload.toString('base64'),
            });
            expect(secondRes.status).toBe(200);
            expect(secondRes.json).toEqual({ path: '/user/files/overwrite-target.txt' });
            expect(fs.readFileSync(path.join(filesDir, 'overwrite-target.txt')).equals(updatedPayload)).toBe(true);
            expect(fs.readdirSync(filesDir)).toEqual(['overwrite-target.txt']);
        });

        test.each([
            ['missing name field', { data: Buffer.from('abc').toString('base64') }, 'No upload name specified'],
            ['empty name string', { name: '', data: Buffer.from('abc').toString('base64') }, 'No upload name specified'],
            ['missing data field', { name: 'note.txt' }, 'No upload data specified'],
            ['empty data string', { name: 'note.txt', data: '' }, 'No upload data specified'],
        ])('returns 400 on %s without writing files', async (_label, body, expectedMessage) => {
            const res = await postJson('/api/files/upload', body);

            expect(res.status).toBe(400);
            expect(res.text).toBe(expectedMessage);
            expect(fs.readdirSync(filesDir)).toEqual([]);
        });

        test.each([
            ['parent traversal with forward slash', '../escape.txt'],
            ['parent traversal with backslash', '..\\escape.txt'],
            ['nested subdirectory path', 'sub/file.txt'],
            ['Windows reserved bare name', 'CON'],
            ['Windows reserved name with extension', 'CON.txt'],
            ['whitespace-only name', '   '],
            ['name containing spaces', 'bad name.txt'],
            ['dotfile', '.hidden'],
            ['dot-dot segment', '..'],
            ['forbidden js extension', 'payload.js'],
            ['forbidden uppercase exe extension', 'tool.EXE'],
            ['overlong filename', `${'a'.repeat(260)}.txt`],
            ['numeric name', 12345],
            ['array name', ['escape.txt']],
            ['object name', { name: 'escape.txt' }],
        ])('rejects invalid upload name (%s) with 400 and zero disk writes', async (_label, invalidName) => {
            const outsideBefore = fs.readdirSync(outsideDir).sort();
            const siblingBefore = fs.readdirSync(siblingFilesDir).sort();
            const userDirBefore = fs.readdirSync(path.join(userRoot, 'user')).sort();

            const res = await postJson('/api/files/upload', {
                name: invalidName,
                data: Buffer.from('blocked-content').toString('base64'),
            });

            expect(res.status).toBe(400);
            expect(fs.readdirSync(filesDir)).toEqual([]);
            expect(fs.readdirSync(outsideDir).sort()).toEqual(outsideBefore);
            expect(fs.readdirSync(siblingFilesDir).sort()).toEqual(siblingBefore);
            expect(fs.readdirSync(path.join(userRoot, 'user')).sort()).toEqual(userDirBefore);
        });
    });

    describe('POST /api/files/verify', () => {
        test('reports true for existing files, false for missing files inside files/, and omits traversal and sibling-prefix paths', async () => {
            const uploadRes = await postJson('/api/files/upload', {
                name: 'present.txt',
                data: Buffer.from('stored-file').toString('base64'),
            });
            expect(uploadRes.status).toBe(200);
            const uploadedUrl = uploadRes.json.path;

            const verifyRes = await postJson('/api/files/verify', {
                urls: [
                    uploadedUrl,
                    'user/files/present.txt',
                    '/user/files/missing.txt',
                    'user/files/missing.txt',
                    '../outside/secret.txt',
                    'user/files/../../../outside/secret.txt',
                    'user/files-sibling/evil.txt',
                    '/user/files-sibling/evil.txt',
                    'user/outside-files.txt',
                ],
            });

            expect(verifyRes.status).toBe(200);
            expect(verifyRes.json).toEqual({
                [uploadedUrl]: true,
                'user/files/present.txt': true,
                '/user/files/missing.txt': false,
                'user/files/missing.txt': false,
            });
            expect(Object.hasOwn(verifyRes.json, '../outside/secret.txt')).toBe(false);
            expect(Object.hasOwn(verifyRes.json, 'user/files/../../../outside/secret.txt')).toBe(false);
            expect(Object.hasOwn(verifyRes.json, 'user/files-sibling/evil.txt')).toBe(false);
            expect(Object.hasOwn(verifyRes.json, '/user/files-sibling/evil.txt')).toBe(false);
            expect(Object.hasOwn(verifyRes.json, 'user/outside-files.txt')).toBe(false);
        });

        test('returns an empty object for an empty urls array', async () => {
            const res = await postJson('/api/files/verify', { urls: [] });

            expect(res.status).toBe(200);
            expect(res.json).toEqual({});
        });

        test.each([
            ['missing urls field', {}],
            ['string urls', { urls: '/user/files/present.txt' }],
            ['null urls', { urls: null }],
            ['numeric urls', { urls: 42 }],
            ['object urls', { urls: { a: '/user/files/present.txt' } }],
        ])('returns 400 when urls is invalid (%s)', async (_label, body) => {
            const res = await postJson('/api/files/verify', body);

            expect(res.status).toBe(400);
            expect(res.text).toBe('No URLs specified');
        });
    });

    describe('POST /api/files/delete', () => {
        test('deletes an uploaded file by its returned clientRelativePath and removes it from disk', async () => {
            const uploadRes = await postJson('/api/files/upload', {
                name: 'delete-me.txt',
                data: Buffer.from('temporary-entry').toString('base64'),
            });
            expect(uploadRes.status).toBe(200);
            const uploadedPath = uploadRes.json.path;
            const diskPath = path.join(filesDir, 'delete-me.txt');
            expect(fs.existsSync(diskPath)).toBe(true);

            const deleteRes = await postJson('/api/files/delete', { path: uploadedPath });
            expect(deleteRes.status).toBe(200);
            expect(fs.existsSync(diskPath)).toBe(false);
            expect(fs.readdirSync(filesDir)).toEqual([]);

            const verifyAfterDelete = await postJson('/api/files/verify', { urls: [uploadedPath] });
            expect(verifyAfterDelete.status).toBe(200);
            expect(verifyAfterDelete.json).toEqual({ [uploadedPath]: false });
        });

        test('deletes a file referenced without a leading slash inside user/files', async () => {
            const uploadRes = await postJson('/api/files/upload', {
                name: 'relative-delete.txt',
                data: Buffer.from('bye').toString('base64'),
            });
            expect(uploadRes.status).toBe(200);

            const deleteRes = await postJson('/api/files/delete', { path: 'user/files/relative-delete.txt' });
            expect(deleteRes.status).toBe(200);
            expect(fs.existsSync(path.join(filesDir, 'relative-delete.txt'))).toBe(false);
        });

        test('returns 404 for a nonexistent file inside files/', async () => {
            const res = await postJson('/api/files/delete', {
                path: '/user/files/nonexistent.txt',
            });

            expect(res.status).toBe(404);
            expect(res.text).toBe('File not found');
        });

        test.each([
            ['missing path', {}],
            ['empty path', { path: '' }],
            ['null path', { path: null }],
        ])('returns 400 on %s', async (_label, body) => {
            const res = await postJson('/api/files/delete', body);

            expect(res.status).toBe(400);
            expect(res.text).toBe('No path specified');
        });

        test.each([
            ['parent traversal outside user root', '../outside/sentinel.txt'],
            ['nested traversal escaping files/', 'user/files/../../../outside/sentinel.txt'],
            ['sibling-prefix folder without leading slash', 'user/files-sibling/sentinel.txt'],
            ['sibling-prefix folder with leading slash', '/user/files-sibling/sentinel.txt'],
            ['file inside user root outside files/', 'user/outside-files.txt'],
        ])('returns 400 for %s without deleting sentinel files', async (_label, targetPath) => {
            const res = await postJson('/api/files/delete', { path: targetPath });

            expect(res.status).toBe(400);
            expect(res.text).toBe('Invalid path');
            expect(fs.readFileSync(outsideSentinelPath, 'utf8')).toBe(OUTSIDE_SECRET_CONTENT);
            expect(fs.readFileSync(siblingSentinelPath, 'utf8')).toBe(SIBLING_SENTINEL_CONTENT);
            expect(fs.readFileSync(userRootOutsideFilesPath, 'utf8')).toBe(USER_ROOT_SENTINEL_CONTENT);
        });
    });
});
