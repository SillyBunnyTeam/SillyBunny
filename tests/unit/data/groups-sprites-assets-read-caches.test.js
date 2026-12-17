/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { setConfigFilePath } from '../../../src/util.js';
import { RACY_WINDOW_MS } from '../../../src/file-stamp.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const {
    clearGroupsCache,
    getGroupsCacheStats,
    router: groupsRouter,
} = await import('../../../src/endpoints/groups.js');

const {
    clearSpritesCache,
    getSpritesCacheStats,
    router: spritesRouter,
} = await import('../../../src/endpoints/sprites.js');

const {
    clearAssetsCache,
    getAssetsCacheStats,
    router: assetsRouter,
} = await import('../../../src/endpoints/assets.js');

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typeBuffer = Buffer.from(type, 'ascii');
    const crc = zlib.crc32(Buffer.concat([typeBuffer, data]));
    const crcBuffer = Buffer.alloc(4);
    crcBuffer.writeUInt32BE(crc >>> 0, 0);
    return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

function createMinimalPng(width, height, { extraChunks = [], idatPaddingBytes = 0 } = {}) {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const chunks = [pngChunk('IHDR', ihdr)];

    if (idatPaddingBytes > 0) {
        chunks.push(pngChunk('IDAT', Buffer.alloc(idatPaddingBytes, 0x5a)));
    } else {
        const rowSize = 1 + width * 3;
        const raw = Buffer.alloc(rowSize * height);
        for (let y = 0; y < height; y++) {
            raw[y * rowSize] = 0;
            for (let x = 0; x < width; x++) {
                const offset = y * rowSize + 1 + x * 3;
                raw[offset] = 0x20;
                raw[offset + 1] = 0x60;
                raw[offset + 2] = 0xa0;
            }
        }
        chunks.push(pngChunk('IDAT', zlib.deflateSync(raw)));
    }

    for (const [chunkType, chunkData] of extraChunks) {
        chunks.push(pngChunk(chunkType, chunkData));
    }
    chunks.push(pngChunk('IEND', Buffer.alloc(0)));
    return Buffer.concat([signature, ...chunks]);
}

function openRawHttpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const req = http.request({
            hostname: parsed.hostname,
            port: parsed.port,
            path: `${parsed.pathname}${parsed.search}`,
            method,
            headers,
        }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({
                statusCode: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks),
            }));
            response.on('error', reject);
        });
        req.on('error', reject);
        if (timeoutMs > 0) {
            req.setTimeout(timeoutMs, () => req.destroy(new Error(`No answer within ${timeoutMs} ms`)));
        }
        if (body !== null) {
            req.write(body);
        }
        req.end();
    });
}

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('groups, sprites and assets endpoint caches', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-platform-'));
    });

    afterEach(() => {
        clearGroupsCache();
        clearSpritesCache();
        clearAssetsCache();
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('groups, sprites, and assets endpoints cache reads by file stamp and invalidate on writes/deletes', async () => {
        const directories = {
            root: tempRoot,
            groups: path.join(tempRoot, 'groups'),
            groupChats: path.join(tempRoot, 'group chats'),
            backups: path.join(tempRoot, 'backups'),
            characters: path.join(tempRoot, 'characters'),
            assets: path.join(tempRoot, 'assets'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const groupPath = path.join(directories.groups, 'g1.json');
        fs.writeFileSync(groupPath, JSON.stringify({ id: 'g1', name: 'Guild One', members: [], chats: [] }), 'utf8');
        const spriteDir = path.join(directories.characters, 'Alice');
        fs.mkdirSync(spriteDir, { recursive: true });
        fs.writeFileSync(path.join(spriteDir, 'joy.png'), createMinimalPng(4, 4));
        // Pre-create all asset category folders before settling so POST /api/assets/get does not create fresh unsettled dirs on the first call.
        for (const category of ['bgm', 'ambient', 'blip', 'live2d', 'vrm', 'character', 'temp']) {
            fs.mkdirSync(path.join(directories.assets, category), { recursive: true });
        }
        fs.writeFileSync(path.join(directories.assets, 'bgm', 'theme.mp3'), 'audio-bytes');
        // Wait past RACY_WINDOW_MS so freshly seeded files settle before asserting cache hits.
        await new Promise(resolve => setTimeout(resolve, RACY_WINDOW_MS + 20));

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'cache-test' }, directories };
            next();
        });
        app.use('/api/groups', groupsRouter);
        app.use('/api/sprites', spritesRouter);
        app.use('/api/assets', assetsRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            // Groups: second POST /all reuses parsed JSON cache without re-reading g1.json.
            const gFirst = await openRawHttpRequest(`${baseUrl}/api/groups/all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(gFirst.body.toString('utf8'))[0].name).toBe('Guild One');
            expect(getGroupsCacheStats().size).toBe(1);

            const readFileSpy = jest.spyOn(fs, 'readFileSync');
            const gSecond = await openRawHttpRequest(`${baseUrl}/api/groups/all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(gSecond.body.toString('utf8'))[0].name).toBe('Guild One');
            expect(readFileSpy).not.toHaveBeenCalledWith(groupPath, 'utf8');
            readFileSpy.mockRestore();

            // Group edit invalidates cache immediately.
            await openRawHttpRequest(`${baseUrl}/api/groups/edit`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'g1', name: 'Guild Renamed', members: [], chats: [] }),
            });
            const gAfterEdit = await openRawHttpRequest(`${baseUrl}/api/groups/all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(gAfterEdit.body.toString('utf8'))[0].name).toBe('Guild Renamed');

            // Sprites: second GET /get hits cache; POST /delete invalidates.
            const sFirst = await openRawHttpRequest(`${baseUrl}/api/sprites/get?name=Alice`);
            expect(JSON.parse(sFirst.body.toString('utf8'))).toHaveLength(1);
            expect(getSpritesCacheStats().size).toBe(1);

            const readdirSpy = jest.spyOn(fs, 'readdirSync');
            const sSecond = await openRawHttpRequest(`${baseUrl}/api/sprites/get?name=Alice`);
            expect(JSON.parse(sSecond.body.toString('utf8'))).toHaveLength(1);
            expect(readdirSpy).not.toHaveBeenCalledWith(spriteDir);
            readdirSpy.mockRestore();

            await openRawHttpRequest(`${baseUrl}/api/sprites/delete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Alice', label: 'joy' }),
            });
            const sAfterDelete = await openRawHttpRequest(`${baseUrl}/api/sprites/get?name=Alice`);
            expect(JSON.parse(sAfterDelete.body.toString('utf8'))).toEqual([]);

            // Assets: second POST /get hits cache; POST /delete invalidates.
            const aFirst = await openRawHttpRequest(`${baseUrl}/api/assets/get`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(aFirst.body.toString('utf8')).bgm).toEqual(['assets/bgm/theme.mp3']);
            expect(getAssetsCacheStats().size).toBe(1);

            const assetsReaddirSpy = jest.spyOn(fs, 'readdirSync');
            const aSecond = await openRawHttpRequest(`${baseUrl}/api/assets/get`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(aSecond.body.toString('utf8')).bgm).toEqual(['assets/bgm/theme.mp3']);
            expect(assetsReaddirSpy).not.toHaveBeenCalled();
            assetsReaddirSpy.mockRestore();

            await openRawHttpRequest(`${baseUrl}/api/assets/delete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ category: 'bgm', filename: 'theme.mp3' }),
            });
            const aAfterDelete = await openRawHttpRequest(`${baseUrl}/api/assets/get`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            expect(JSON.parse(aAfterDelete.body.toString('utf8')).bgm).toEqual([]);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
