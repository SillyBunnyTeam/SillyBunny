/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import { createCardPng, createV2Card } from '../../support/util/card-corpus.js';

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
const { calculateChatSize, characterIndex, router: charactersRouter } = await import('../../../src/endpoints/characters.js');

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

describe('calculateChatSize cache invalidation on append', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-chat-size-'));
    });

    afterEach(() => {
        removeTempDir(tempRoot);
    });

    test('invalidates cached chat size when appending to a chat file even if parent directory mtime is unchanged', async () => {
        const charDir = path.join(tempRoot, 'Alice');
        fs.mkdirSync(charDir, { recursive: true });
        const chatFile = path.join(charDir, 'chat1.jsonl');
        fs.writeFileSync(chatFile, '{"mes":"hello"}\n', 'utf8');
        const initialSize = fs.statSync(chatFile).size;
        const fixedDirTime = new Date(1_700_000_000_000);
        fs.utimesSync(charDir, fixedDirTime, fixedDirTime);

        const first = await calculateChatSize(charDir);
        expect(first.chatSize).toBe(initialSize);
        expect(first.dateLastChat).toBeGreaterThan(0);

        // Second call with unchanged files hits the cache and returns the same totals.
        const second = await calculateChatSize(charDir);
        expect(second).toEqual(first);

        // Append bytes to the existing file while keeping the parent directory mtime identical.
        const extra = '{"mes":"appended message payload"}\n';
        fs.appendFileSync(chatFile, extra, 'utf8');
        fs.utimesSync(charDir, fixedDirTime, fixedDirTime);

        const afterAppend = await calculateChatSize(charDir);
        expect(afterAppend.chatSize).toBe(initialSize + Buffer.byteLength(extra, 'utf8'));

        // Adding a second chat file updates the total.
        const secondChat = path.join(charDir, 'chat2.jsonl');
        fs.writeFileSync(secondChat, '{"mes":"second"}\n', 'utf8');
        const afterAdd = await calculateChatSize(charDir);
        expect(afterAdd.chatSize).toBe(afterAppend.chatSize + fs.statSync(secondChat).size);

        // Removing the directory resets to zeros.
        fs.rmSync(charDir, { recursive: true, force: true });
        expect(await calculateChatSize(charDir)).toEqual({ chatSize: 0, dateLastChat: 0 });
    });
});

describe('/api/characters/all fileStat passthrough, bulk index query, and memoryCache population', () => {
    let baseUrl;
    let directories;
    let server;
    let tempRoot;

    beforeAll(async () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-chars-route-'));
        globalThis.DATA_ROOT = tempRoot;
        characterIndex.close();
        directories = {
            root: tempRoot,
            backups: path.join(tempRoot, 'backups'),
            characters: path.join(tempRoot, 'characters'),
            chats: path.join(tempRoot, 'chats'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            userImages: path.join(tempRoot, 'user', 'images'),
            worlds: path.join(tempRoot, 'worlds'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }

        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'perf-test-user' }, directories };
            next();
        });
        app.use('/api/characters', charactersRouter);
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        characterIndex.close();
        globalThis.DATA_ROOT = defaultDataRoot;
        removeTempDir(tempRoot);
    });

    test('uses one getDirectoryEntries query, skips per-card statSync, batches index writes, and populates memoryCache on SQLite hit', async () => {
        for (let i = 0; i < 5; i++) {
            const card = createV2Card();
            card.name = `Hero ${i}`;
            card.data.name = `Hero ${i}`;
            fs.writeFileSync(path.join(directories.characters, `Hero_${i}.png`), createCardPng(card));
        }

        const getSpy = jest.spyOn(characterIndex, 'get');
        const getDirSpy = jest.spyOn(characterIndex, 'getDirectoryEntries');
        const setManySpy = jest.spyOn(characterIndex, 'setMany');
        const statSyncSpy = jest.spyOn(fs, 'statSync');

        // Cold request: parses cards, writes in one setMany batch, and never calls per-card index.get or statSync on the PNGs.
        const coldRes = await fetch(`${baseUrl}/api/characters/all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        expect(coldRes.status).toBe(200);
        const coldCards = await coldRes.json();
        expect(coldCards).toHaveLength(5);
        expect(getDirSpy).toHaveBeenCalledTimes(1);
        expect(getSpy).not.toHaveBeenCalled();
        expect(setManySpy).toHaveBeenCalledTimes(1);
        expect(setManySpy.mock.calls[0][0]).toHaveLength(5);
        const cardStatSyncCalls = statSyncSpy.mock.calls.filter(([p]) => String(p).endsWith('.png'));
        expect(cardStatSyncCalls).toHaveLength(0);

        // Simulate a card that is only in SQLite (not yet in memoryCache) by writing a new PNG and pre-seeding SQLite.
        const warmCard = createV2Card();
        warmCard.name = 'SqliteHit';
        warmCard.data.name = 'SqliteHit';
        const warmPath = path.join(directories.characters, 'SqliteHit.png');
        fs.writeFileSync(warmPath, createCardPng(warmCard));
        const warmStat = fs.statSync(warmPath);
        const sentinelJson = JSON.stringify({ ...warmCard, description: 'From SQLite', data: { ...warmCard.data, description: 'From SQLite' } });
        characterIndex.set(warmPath, warmStat, sentinelJson);

        // First listing loads SqliteHit from SQLite and populates memoryCache.
        const hitRes = await fetch(`${baseUrl}/api/characters/all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        expect(hitRes.status).toBe(200);
        const hitCards = await hitRes.json();
        expect(hitCards.find(c => c.avatar === 'SqliteHit.png')?.description).toBe('From SQLite');

        // Replace SQLite entry with different text while keeping the file untouched; memoryCache must serve the cached entry.
        characterIndex.set(warmPath, warmStat, JSON.stringify({ ...warmCard, description: 'Changed in SQLite', data: { ...warmCard.data, description: 'Changed in SQLite' } }));
        const memRes = await fetch(`${baseUrl}/api/characters/all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        expect(memRes.status).toBe(200);
        const memCards = await memRes.json();
        expect(memCards.find(c => c.avatar === 'SqliteHit.png')?.description).toBe('From SQLite');
    });
});
