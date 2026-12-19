/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import '../../../src/fetch-patch.js';
import { RACY_WINDOW_MS } from '../../../src/file-stamp.js';
import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;

// A cache re-reads a file until it is older than the window in which its timestamps cannot tell writes apart.
const letFilesSettle = () => new Promise(resolve => setTimeout(resolve, RACY_WINDOW_MS + 20));
const {
    clearWorldInfoCaches,
    router: worldInfoRouter,
} = await import('../../../src/endpoints/worldinfo.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

describe('hot APIs media & extension optimizations', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    let tempRoot;
    let directories;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'perf-test-user', admin: true },
                directories,
            };
            next();
        });
        app.use('/api/worldinfo', worldInfoRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        clearWorldInfoCaches();

        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-media-'));
        directories = {
            root: tempRoot,
            avatars: path.join(tempRoot, 'User Avatars'),
            backgrounds: path.join(tempRoot, 'backgrounds'),
            characters: path.join(tempRoot, 'characters'),
            extensions: path.join(tempRoot, 'extensions'),
            worlds: path.join(tempRoot, 'worlds'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            thumbnailsBg: path.join(tempRoot, 'thumbnails', 'bg'),
            thumbnailsBgMobile: path.join(tempRoot, 'thumbnails', 'bg', 'mobile'),
            thumbnailsPersona: path.join(tempRoot, 'thumbnails', 'persona'),
            thumbnailsPersonaMobile: path.join(tempRoot, 'thumbnails', 'persona', 'mobile'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    describe('worldinfo.js', () => {
        test('POST /list caches headers by file stamp and invalidates only modified or deleted files', async () => {
            const bookA = path.join(directories.worlds, 'Alpha.json');
            const bookB = path.join(directories.worlds, 'Beta.json');
            fs.writeFileSync(bookA, JSON.stringify({ name: 'Alpha Book', extensions: { tag: 1 }, entries: {} }));
            fs.writeFileSync(bookB, JSON.stringify({ name: 'Beta Book', extensions: { tag: 2 }, entries: {} }));
            await letFilesSettle();

            const readSpy = jest.spyOn(fs.promises, 'readFile');

            const firstRes = await fetch(`${baseUrl}/api/worldinfo/list`, { method: 'POST' });
            expect(firstRes.status).toBe(200);
            expect(await firstRes.json()).toEqual([
                { file_id: 'Alpha', name: 'Alpha Book', extensions: { tag: 1 } },
                { file_id: 'Beta', name: 'Beta Book', extensions: { tag: 2 } },
            ]);
            expect(readSpy).toHaveBeenCalledTimes(2);

            // Unchanged files hit the file-stamp cache with zero file reads.
            readSpy.mockClear();
            const secondRes = await fetch(`${baseUrl}/api/worldinfo/list`, { method: 'POST' });
            expect(secondRes.status).toBe(200);
            expect(await secondRes.json()).toEqual([
                { file_id: 'Alpha', name: 'Alpha Book', extensions: { tag: 1 } },
                { file_id: 'Beta', name: 'Beta Book', extensions: { tag: 2 } },
            ]);
            expect(readSpy).toHaveBeenCalledTimes(0);

            // Modifying only Alpha re-reads only Alpha.
            fs.writeFileSync(bookA, JSON.stringify({ name: 'Alpha Updated', extensions: { tag: 99 }, entries: {} }));
            const thirdRes = await fetch(`${baseUrl}/api/worldinfo/list`, { method: 'POST' });
            expect(thirdRes.status).toBe(200);
            expect(await thirdRes.json()).toEqual([
                { file_id: 'Alpha', name: 'Alpha Updated', extensions: { tag: 99 } },
                { file_id: 'Beta', name: 'Beta Book', extensions: { tag: 2 } },
            ]);
            expect(readSpy).toHaveBeenCalledTimes(1);
            expect(readSpy).toHaveBeenCalledWith(bookA, 'utf8');

            // The entry for Alpha was stored right after the write, so it was not settled. The next listing reads it again
            // and keeps a settled entry.
            await letFilesSettle();
            await fetch(`${baseUrl}/api/worldinfo/list`, { method: 'POST' });

            // Deleting Beta drops it cleanly.
            fs.unlinkSync(bookB);
            readSpy.mockClear();
            const fourthRes = await fetch(`${baseUrl}/api/worldinfo/list`, { method: 'POST' });
            expect(fourthRes.status).toBe(200);
            expect(await fourthRes.json()).toEqual([
                { file_id: 'Alpha', name: 'Alpha Updated', extensions: { tag: 99 } },
            ]);
            expect(readSpy).toHaveBeenCalledTimes(0);
        });

        test('POST /get sends validated raw JSON without re-parsing unchanged files and preserves error semantics', async () => {
            const bookPath = path.join(directories.worlds, 'RawBook.json');
            const rawJson = '{\n    "name": "Raw Book",\n    "entries": {\n        "0": { "uid": 0, "content": "hello" }\n    }\n}';
            fs.writeFileSync(bookPath, rawJson);
            await letFilesSettle();

            const parseSpy = jest.spyOn(JSON, 'parse');

            // First call validates JSON once and returns raw JSON text.
            const firstRes = await fetch(`${baseUrl}/api/worldinfo/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'RawBook' }),
            });
            expect(firstRes.status).toBe(200);
            expect(firstRes.headers.get('content-type')).toMatch(/^application\/json\b/);
            const firstText = await firstRes.text();
            expect(firstText).toBe(rawJson);
            expect(parseSpy.mock.calls.filter(([text]) => text === rawJson)).toHaveLength(1);

            // Second call on unchanged file skips JSON.parse completely.
            parseSpy.mockClear();
            const secondRes = await fetch(`${baseUrl}/api/worldinfo/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'RawBook' }),
            });
            expect(secondRes.status).toBe(200);
            expect(await secondRes.text()).toBe(rawJson);
            expect(parseSpy.mock.calls.filter(([text]) => text === rawJson)).toHaveLength(0);

            // Invalid JSON returns 500; stored null returns 404; missing book returns 404.
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const brokenPath = path.join(directories.worlds, 'Broken.json');
            fs.writeFileSync(brokenPath, '{broken');
            const brokenRes = await fetch(`${baseUrl}/api/worldinfo/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Broken' }),
            });
            expect(brokenRes.status).toBe(500);

            const nullPath = path.join(directories.worlds, 'NullBook.json');
            fs.writeFileSync(nullPath, 'null');
            const nullRes = await fetch(`${baseUrl}/api/worldinfo/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'NullBook' }),
            });
            expect(nullRes.status).toBe(404);

            const missingRes = await fetch(`${baseUrl}/api/worldinfo/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'DoesNotExist' }),
            });
            expect(missingRes.status).toBe(404);
        });
    });
});
