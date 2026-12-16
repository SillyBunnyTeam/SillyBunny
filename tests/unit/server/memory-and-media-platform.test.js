/* eslint-disable playwright/no-standalone-expect */
/* global globalThis, Atomics */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import compression from 'compression';
import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { imageSize } from 'image-size';

import { setConfigFilePath } from '../../../src/util.js';
import { RACY_WINDOW_MS } from '../../../src/file-stamp.js';
import { Jimp, JimpMime } from '../../../src/jimp.js';
import { MAX_SAFE_COVER_DIMENSION, MAX_SAFE_COVER_PIXELS, safeCover } from '../../../src/jimp-safe.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import {
    ANDROID_SQLITE_MMAP_SIZE,
    CharacterIndex,
    DESKTOP_SQLITE_MMAP_SIZE,
    SQLITE_CACHE_SIZE_KIB,
} from '../../../src/character-index.js';
import { getSqliteCachePragmas } from '../../../src/sqlite-cache.js';
import {
    acquireChatFileLock,
    acquireChatFileLockAsync,
    getChatFileLockPath,
    withChatFileLockAsync,
} from '../../../src/chat-file-lock.js';
import {
    clearEntityDateAddedCache,
    ENTITY_DATE_ADDED_FILE,
    ensureEntityDateAddedAsync,
    reconcileEntityDateAddedAsync,
} from '../../../src/entity-date-added.js';
import {
    clearEntityLastChatCache,
    ENTITY_LAST_CHAT_FILE,
    getEntityLastChat,
    setEntityLastChatAsync,
} from '../../../src/entity-last-chat.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';
import getResponseCompressionMiddleware, {
    compressZstdBuffer,
    isZstdSupported,
    MAX_ACCEPT_ENCODING_LENGTH,
    negotiateCompressionEncoding,
    parseAcceptEncoding,
    shouldCompressResponse,
} from '../../../src/middleware/response-compression.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const {
    ANDROID_MAX_ACTIVE_TOKENIZERS,
    ANDROID_TOKENIZER_IDLE_TTL_MS,
    clearTokenCountCache,
    DESKTOP_MAX_ACTIVE_TOKENIZERS,
    DESKTOP_TOKENIZER_IDLE_TTL_MS,
    disposeAllTokenizers,
    getSentencepiceTokenizer,
    getTiktokenTokenizer,
    getTokenizerResidencyStatus,
    getWebTokenizer,
    isLowMemoryTokenizerHost,
    router: tokenizersRouter,
    TokenizerResidencyManager,
    tokenizerResidencyManager,
} = await import('../../../src/endpoints/tokenizers.js');

const {
    generateThumbnail,
    getThumbnailMobileRuntimeSettings,
    getThumbnailRuntimeSettings,
    normalizeThumbnailFormat,
    publicRouter: thumbnailPublicRouter,
    readFileHeader,
    readImageDimensionsHeaderFirst,
    setThumbnailMobileRuntimeSettings,
    setThumbnailRuntimeSettings,
} = await import('../../../src/endpoints/thumbnails.js');

const {
    AVERAGE_COLOR_MAX_DIMENSION,
    getAverageColorWithJimp,
    getThumbnailDimensions,
} = await import('../../../src/endpoints/image-metadata.js');

const { createLazyRouter } = await import('../../../src/server-startup.js');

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

const {
    applyStatIncrements,
    router: statsRouter,
} = await import('../../../src/endpoints/stats.js');

const {
    getWorldInfoEntrySearchText,
    getWorldInfoSearchCacheSize,
    invalidateWorldInfoSearchCache,
    primeWorldInfoSearchCache,
    pruneWorldInfoSearchCache,
    resetSearchContextAccessor,
    setSearchContextAccessor,
    WORLD_INFO_SEARCH_CACHE_MAX_ENTRIES,
} = await import('../../../public/scripts/sillybunny-search-entities.js');

const nativeFetch = global.fetch;

// Node's fetch cannot load file: WASM URLs used by Jimp codecs in Jest.
async function fetchWithFileSupport(input, init) {
    const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
    if (url.protocol === 'file:') {
        const body = await fs.promises.readFile(fileURLToPath(url));
        return new Response(body, { headers: { 'Content-Type': 'application/wasm' } });
    }
    return nativeFetch(input, init);
}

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

function extractTopLevelFunctionSource(source, name) {
    const startRegex = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
    const match = startRegex.exec(source);
    if (!match) {
        throw new Error(`Could not find function ${name}`);
    }
    const startIndex = match.index;
    const openBrace = source.indexOf('{', startIndex);
    let depth = 0;
    for (let i = openBrace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) {
                return source.slice(startIndex, i + 1);
            }
        }
    }
    throw new Error(`Unterminated function ${name}`);
}

afterAll(() => {
    disposeAllTokenizers();
    clearTokenCountCache();
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('1. Tokenizer WASM Residency Manager', () => {
    const originalConfig = tokenizerResidencyManager.getConfig();

    afterEach(() => {
        disposeAllTokenizers();
        clearTokenCountCache();
        tokenizerResidencyManager.configure(originalConfig);
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test('bounds active heavy instances by LRU and calls dispose on eviction', () => {
        const disposed = [];
        const manager = new TokenizerResidencyManager({ maxActive: 2, idleTtlMs: 0 });

        manager.touch('tok-a', () => disposed.push('tok-a'));
        manager.touch('tok-b', () => disposed.push('tok-b'));
        expect(manager.getActiveKeys()).toEqual(['tok-a', 'tok-b']);

        // Refresh tok-a so tok-b becomes least-recently-used.
        manager.touch('tok-a', () => disposed.push('tok-a'));
        manager.touch('tok-c', () => disposed.push('tok-c'));

        expect(disposed).toEqual(['tok-b']);
        expect(manager.getActiveKeys()).toEqual(['tok-a', 'tok-c']);
    });

    test('disposes idle instances via an unref-ed TTL timer', () => {
        jest.useFakeTimers();
        const unrefMock = jest.fn();
        const setTimeoutSpy = jest.fn((fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref = unrefMock;
            return handle;
        });
        const disposed = [];
        const manager = new TokenizerResidencyManager({
            maxActive: ANDROID_MAX_ACTIVE_TOKENIZERS,
            idleTtlMs: ANDROID_TOKENIZER_IDLE_TTL_MS,
            setTimeoutFn: setTimeoutSpy,
            clearTimeoutFn: clearTimeout,
        });

        manager.touch('sp:llama', () => disposed.push('sp:llama'));
        expect(unrefMock).toHaveBeenCalledTimes(1);
        expect(manager.size).toBe(1);

        jest.advanceTimersByTime(ANDROID_TOKENIZER_IDLE_TTL_MS - 1);
        expect(disposed).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(disposed).toEqual(['sp:llama']);
        expect(manager.size).toBe(0);
    });

    test('detects Android/Termux low-memory hosts and applies expected defaults', () => {
        expect(isLowMemoryTokenizerHost({ TERMUX_VERSION: '0.118.0' })).toBe(true);
        expect(isLowMemoryTokenizerHost({ ANDROID_ROOT: '/system' })).toBe(true);
        expect(isLowMemoryTokenizerHost({ SILLYBUNNY_ANDROID_APP: '1' })).toBe(true);
        expect(ANDROID_MAX_ACTIVE_TOKENIZERS).toBe(1);
        expect(DESKTOP_MAX_ACTIVE_TOKENIZERS).toBe(2);
        expect(ANDROID_TOKENIZER_IDLE_TTL_MS).toBe(90_000);
        expect(DESKTOP_TOKENIZER_IDLE_TTL_MS).toBe(300_000);
    });

    test('evicts real Tiktoken WASM encoders with .free(), preserves JS count cache, and lazily reloads', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const gpt4 = getTiktokenTokenizer('gpt-4');
            const freeSpy = jest.spyOn(gpt4, 'free');
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:cl100k_base']);

            // Count via HTTP to populate the lightweight JS count cache.
            const firstCountRes = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=gpt-4`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: 'Residency cache check phrase' }]),
            });
            const firstCount = JSON.parse(firstCountRes.body.toString('utf8')).token_count;
            expect(firstCount).toBeGreaterThan(0);
            expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(0);

            // Loading a second model with maxActive=1 evicts gpt-4 and calls .free().
            getTiktokenTokenizer('gpt-4o');
            expect(freeSpy).toHaveBeenCalledTimes(1);
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:o200k_base']);

            // Evicting all WASM instances still preserves the lightweight JS count cache.
            disposeAllTokenizers();
            expect(getTokenizerResidencyStatus().activeCount).toBe(0);
            expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(0);

            // Counting the already-cached phrase hits the JS cache without even reloading WASM!
            const cachedCountRes = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=gpt-4`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: 'Residency cache check phrase' }]),
            });
            expect(JSON.parse(cachedCountRes.body.toString('utf8')).token_count).toBe(firstCount);
            expect(getTokenizerResidencyStatus().activeCount).toBe(0);

            // Next request for uncached text transparently reloads the WASM encoder.
            const reloaded = getTiktokenTokenizer('gpt-4');
            expect(reloaded).not.toBe(gpt4);
            expect(reloaded.encode('fresh reload').length).toBeGreaterThan(0);
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:cl100k_base']);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('keeps a digest and the count in the token count cache, never the text', async () => {
        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const countTokens = async (model, text) => {
            const response = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=${model}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: text }]),
            });
            return JSON.parse(response.body.toString('utf8')).token_count;
        };

        const storedKeys = [];
        const originalSet = Map.prototype.set;
        const setSpy = jest.spyOn(Map.prototype, 'set').mockImplementation(function (key, value) {
            if (typeof key === 'string') {
                storedKeys.push(key);
            }
            return originalSet.call(this, key, value);
        });

        try {
            // One request per cached code path: Tiktoken values, the Claude web tokenizer and Sentencepiece.
            for (const model of ['gpt-4', 'claude', 'llama']) {
                const text = `private chat line for ${model} `.repeat(200);
                const sizeBefore = getTokenizerResidencyStatus().countCacheSize;

                const firstCount = await countTokens(model, text);
                expect(firstCount).toBeGreaterThan(0);
                expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(sizeBefore);
                expect(storedKeys.filter(key => key.includes('private chat line'))).toEqual([]);

                const cacheKeys = storedKeys.filter(key => key.includes('\0'));
                expect(cacheKeys.length).toBeGreaterThan(0);
                for (const key of cacheKeys) {
                    expect(key.length).toBeLessThan(128);
                }

                disposeAllTokenizers();
                expect(await countTokens(model, text)).toBe(firstCount);
                expect(getTokenizerResidencyStatus().activeCount).toBe(0);
            }
        } finally {
            setSpy.mockRestore();
            await new Promise(resolve => server.close(resolve));
        }
    }, 60_000);

    test('disposes SentencePieceProcessor and ClaudeTokenizer WASM instances cleanly and reloads on demand', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const claudeWrapper = getWebTokenizer('claude');
        const claudeFirst = await claudeWrapper.get();
        expect(claudeFirst).toBeTruthy();
        const claudeFreeSpy = jest.spyOn(claudeFirst.tokenizer, 'free');
        expect(getTokenizerResidencyStatus().activeKeys).toEqual(['web:claude']);

        const spWrapper = getSentencepiceTokenizer('llama');
        const spFirst = await spWrapper.get();
        expect(spFirst).toBeTruthy();
        expect(claudeFreeSpy).toHaveBeenCalledTimes(1);
        expect(getTokenizerResidencyStatus().activeKeys).toEqual(['sp:llama']);

        const deleteSpy = jest.spyOn(spFirst.processor, 'delete');
        disposeAllTokenizers();
        expect(deleteSpy).toHaveBeenCalledTimes(1);
        expect(spFirst.processor).toBeNull();
        expect(spFirst.sentencepiece).toBeNull();
        expect(getTokenizerResidencyStatus().activeCount).toBe(0);

        const claudeReloaded = await claudeWrapper.get();
        expect(claudeReloaded).not.toBe(claudeFirst);
        expect(claudeReloaded.encode('hello world').length).toBeGreaterThan(0);
    }, 30_000);

    // With one resident tokenizer every request for another tokenizer evicts and frees the instance
    // that the request before it loaded. A handler that waits for a later task between get() and its
    // last use would call a freed WASM object, which throws, and the handler turns the throw into an
    // empty answer and a console.error. The routes start from separate tasks, so only such a wait
    // lets the requests interleave.
    test('concurrent requests for different tokenizers never call an instance that another request evicted', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const encode = async name => {
            const response = await openRawHttpRequest(`${baseUrl}/api/tokenizers/${name}/encode`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: 'Residency interleaving check phrase for every tokenizer family' }),
            });
            return JSON.parse(response.body.toString('utf8'));
        };

        // Sentencepiece, web tokenizers (one of them the Claude wrapper) and Tiktoken.
        const names = ['llama', 'mistral', 'claude', 'llama3', 'gpt2'];

        try {
            const expectedCounts = {};
            for (const name of names) {
                const answer = await encode(name);
                expect(answer.count).toBeGreaterThan(0);
                expectedCounts[name] = answer.count;
            }

            const rounds = 4;
            const requested = Array.from({ length: rounds * names.length }, (_, index) => names[(index + Math.floor(index / names.length)) % names.length]);
            const answers = await Promise.all(requested.map(name => encode(name)));

            expect(answers.map((answer, index) => [requested[index], answer.count, answer.ids.length])).toEqual(
                requested.map(name => [name, expectedCounts[name], expectedCounts[name]]),
            );
            expect(errorSpy.mock.calls).toEqual([]);
            expect(getTokenizerResidencyStatus().activeCount).toBeLessThanOrEqual(1);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    }, 60_000);
});

describe('2. Image & Thumbnail Pipeline Modernization', () => {
    const originalThumbnailSettings = getThumbnailRuntimeSettings();
    const originalMobileSettings = getThumbnailMobileRuntimeSettings();
    let tempRoot;

    beforeEach(() => {
        global.fetch = fetchWithFileSupport;
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-media-'));
    });

    afterEach(() => {
        global.fetch = nativeFetch;
        setThumbnailRuntimeSettings(originalThumbnailSettings);
        setThumbnailMobileRuntimeSettings(originalMobileSettings);
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('safeCover enlarges by default and keeps the source size only with withoutEnlargement', () => {
        const enlarged = new Jimp({ width: 400, height: 600, color: 0x336699ff });
        safeCover(enlarged, { w: 864, h: 1280 });
        expect(enlarged.bitmap.width).toBe(864);
        expect(enlarged.bitmap.height).toBe(1280);

        const smallCard = new Jimp({ width: 400, height: 600, color: 0x336699ff });
        safeCover(smallCard, { w: 864, h: 1280, withoutEnlargement: true });
        expect(smallCard.bitmap.width).toBe(400);
        expect(smallCard.bitmap.height).toBe(593);

        const largeCard = new Jimp({ width: 1600, height: 2400, color: 0x336699ff });
        safeCover(largeCard, { w: 400, h: 600 });
        expect(largeCard.bitmap.width).toBe(400);
        expect(largeCard.bitmap.height).toBe(600);
    });

    test('a 300x300 source is enlarged by the avatar crop path and not by the thumbnail path', async () => {
        const { applyAvatarCropResize } = await import('../../../src/endpoints/characters.js');
        const sourcePng = createMinimalPng(300, 300);

        const cropped = await applyAvatarCropResize(await Jimp.read(sourcePng), {
            x: 0,
            y: 0,
            width: 300,
            height: 300,
            want_resize: true,
        });
        expect(imageSize(cropped)).toMatchObject({ width: 512, height: 768 });

        const directories = {
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(path.join(directories.characters, 'Small.png'), sourcePng);
        setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 90 });

        const result = await generateThumbnail(directories, 'avatar', 'Small.png', true);
        expect(result.path).toBe(path.join(directories.thumbnailsAvatar, 'Small.png'));
        const thumbnailSize = imageSize(fs.readFileSync(result.path));
        const [boxWidth, boxHeight] = getThumbnailDimensions().avatar;
        expect(thumbnailSize.width).toBeLessThanOrEqual(300);
        expect(thumbnailSize.height).toBeLessThanOrEqual(300);
        expect(thumbnailSize.width / thumbnailSize.height).toBeCloseTo(boxWidth / boxHeight, 1);
    });

    test('safeCover bounds extreme aspect-ratio intermediate resizes and rejects oversized or invalid targets', () => {
        expect(MAX_SAFE_COVER_DIMENSION).toBe(8192);
        expect(MAX_SAFE_COVER_PIXELS).toBe(33_554_432);

        const guardResize = (img) => {
            const origResize = img.resize.bind(img);
            const calls = [];
            jest.spyOn(img, 'resize').mockImplementation((options) => {
                calls.push({ w: options.w, h: options.h });
                if (
                    options.w > MAX_SAFE_COVER_DIMENSION
                    || options.h > MAX_SAFE_COVER_DIMENSION
                    || options.w * options.h > MAX_SAFE_COVER_PIXELS
                ) {
                    throw new Error(`Unbounded intermediate resize attempted: ${options.w}x${options.h}`);
                }
                return origResize(options);
            });
            return calls;
        };

        const tallStrip = new Jimp({ width: 1, height: 10_000, color: 0x336699ff });
        const tallCalls = guardResize(tallStrip);
        safeCover(tallStrip, { w: 512, h: 768 });
        expect(tallStrip.bitmap.width).toBe(512);
        expect(tallStrip.bitmap.height).toBe(768);
        expect(tallCalls.length).toBeGreaterThan(0);

        const wideStrip = new Jimp({ width: 10_000, height: 1, color: 0x336699ff });
        const wideCalls = guardResize(wideStrip);
        safeCover(wideStrip, { w: 512, h: 768 });
        expect(wideStrip.bitmap.width).toBe(512);
        expect(wideStrip.bitmap.height).toBe(768);
        expect(wideCalls.length).toBeGreaterThan(0);

        // When pre-crop ceil rounding would still push the intermediate bitmap past 8192px, fall back directly to target size.
        const syntheticCalls = [];
        const syntheticImage = {
            bitmap: {
                width: 1,
                height: 10_000,
                data: Buffer.alloc(1 * 10_000 * 4),
            },
            resize(options) {
                syntheticCalls.push({ w: options.w, h: options.h });
                this.bitmap.width = options.w;
                this.bitmap.height = options.h;
                this.bitmap.data = Buffer.alloc(4);
                return this;
            },
        };
        safeCover(syntheticImage, { w: 4500, h: 7000 });
        expect(syntheticCalls).toEqual([{ w: 4500, h: 7000 }]);
        expect(syntheticImage.bitmap.width).toBe(4500);
        expect(syntheticImage.bitmap.height).toBe(7000);

        const sample = new Jimp({ width: 16, height: 16, color: 0x336699ff });
        for (const bad of [
            { w: MAX_SAFE_COVER_DIMENSION + 1, h: 100 },
            { w: 100, h: MAX_SAFE_COVER_DIMENSION + 1 },
            { w: MAX_SAFE_COVER_DIMENSION, h: MAX_SAFE_COVER_DIMENSION },
            { w: 6000, h: 6000 },
            { w: 0, h: 512 },
            { w: -10, h: 512 },
            { w: Number.NaN, h: 512 },
            { w: Number.POSITIVE_INFINITY, h: 512 },
        ]) {
            expect(() => safeCover(sample, bad)).toThrow(RangeError);
        }
    });

    test('safeCover caps a target only when it enlarges the source', () => {
        // A tall source above the side cap: a target equal to the source is a no-op and one inside it only crops.
        const tallSource = new Jimp({ width: 2, height: 9000, color: 0x336699ff });
        const sourceBitmap = tallSource.bitmap.data;
        safeCover(tallSource, { w: 2, h: 9000 });
        expect(tallSource.bitmap.width).toBe(2);
        expect(tallSource.bitmap.height).toBe(9000);
        expect(tallSource.bitmap.data).toBe(sourceBitmap);

        const insideSource = new Jimp({ width: 2, height: 9000, color: 0x336699ff });
        safeCover(insideSource, { w: 2, h: 8500 });
        expect(insideSource.bitmap.width).toBe(2);
        expect(insideSource.bitmap.height).toBe(8500);

        // Enlarging past the cap still throws, whatever the source size.
        const tallEnlarged = new Jimp({ width: 2, height: 9000, color: 0x336699ff });
        expect(() => safeCover(tallEnlarged, { w: 2, h: 9001 })).toThrow(RangeError);
        expect(() => safeCover(tallEnlarged, { w: MAX_SAFE_COVER_DIMENSION + 1, h: 100 })).toThrow(RangeError);
    });

    test('applyAvatarCropResize clamps unresized output to cropped bitmap and rejects out-of-bounds crop payloads', async () => {
        const { applyAvatarCropResize } = await import('../../../src/endpoints/characters.js');
        const tinyPng = createMinimalPng(16, 16);

        for (const badCrop of [
            { x: 0, y: 0, width: 0, height: 16, want_resize: false },
            { x: 0, y: 0, width: -1, height: 16, want_resize: false },
            { x: 0, y: 0, width: Number.NaN, height: 16, want_resize: false },
            { x: Number.POSITIVE_INFINITY, y: 0, width: 16, height: 16, want_resize: false },
        ]) {
            await expect(applyAvatarCropResize(await Jimp.read(tinyPng), badCrop)).rejects.toThrow(RangeError);
        }

        // Crop dimensions larger than the source bitmap must clamp to the cropped bitmap, not enlarge.
        const clampedOutput = await applyAvatarCropResize(await Jimp.read(tinyPng), {
            x: 0,
            y: 0,
            width: 5000,
            height: 5000,
            want_resize: false,
        });
        expect(imageSize(clampedOutput)).toMatchObject({ width: 16, height: 16 });

        // A crop far larger than the source clamps to the source and is not refused by a size cap.
        const hugeCropOutput = await applyAvatarCropResize(await Jimp.read(tinyPng), {
            x: 0,
            y: 0,
            width: 100_000,
            height: 100_000,
            want_resize: false,
        });
        expect(imageSize(hugeCropOutput)).toMatchObject({ width: 16, height: 16 });

        // 1px Cropper.js rounding overshoot clamps cleanly to the source dimensions when want_resize is false.
        const roundingPng = createMinimalPng(300, 200);
        const roundedOutput = await applyAvatarCropResize(await Jimp.read(roundingPng), {
            x: 0,
            y: 0,
            width: 301,
            height: 201,
            want_resize: false,
        });
        expect(imageSize(roundedOutput)).toMatchObject({ width: 300, height: 200 });

        // Explicit null crop must not throw a TypeError.
        const nullCropOutput = await applyAvatarCropResize(await Jimp.read(tinyPng), null);
        expect(imageSize(nullCropOutput)).toMatchObject({ width: 16, height: 16 });

        // Extreme aspect-ratio image with want_resize: true succeeds at 512x768 without unbounded intermediate allocation.
        const stripPng = createMinimalPng(1, 5000);
        const resizedStrip = await applyAvatarCropResize(await Jimp.read(stripPng), {
            x: 0,
            y: 0,
            width: 1,
            height: 5000,
            want_resize: true,
        });
        expect(imageSize(resizedStrip)).toMatchObject({ width: 512, height: 768 });
    });

    test('applyAvatarCropResize accepts sources and crops taller than the cover cap when nothing is enlarged', async () => {
        const { applyAvatarCropResize } = await import('../../../src/endpoints/characters.js');
        const tallPng = createMinimalPng(2, 9000);

        const noCrop = await applyAvatarCropResize(await Jimp.read(tallPng), undefined);
        expect(imageSize(noCrop)).toMatchObject({ width: 2, height: 9000 });

        const unresizedCrop = await applyAvatarCropResize(await Jimp.read(tallPng), {
            x: 0,
            y: 0,
            width: 2,
            height: 8500,
            want_resize: false,
        });
        expect(imageSize(unresizedCrop)).toMatchObject({ width: 2, height: 8500 });

        const resizedCrop = await applyAvatarCropResize(await Jimp.read(tallPng), {
            x: 0,
            y: 0,
            width: 2,
            height: 9000,
            want_resize: true,
        });
        expect(imageSize(resizedCrop)).toMatchObject({ width: 512, height: 768 });
    });

    test('safeCover still refuses an enlargement above the cap on a source that is itself tall', () => {
        const tallSource = new Jimp({ width: 2, height: 9000, color: 0x336699ff });
        expect(() => safeCover(tallSource, { w: 4, h: 9500 })).toThrow(RangeError);
    });

    test('stripped Jimp keeps resize + WebP MIME and drops unused plugins', () => {
        const img = new Jimp({ width: 16, height: 16, color: 0xff0000ff });
        expect(typeof img.resize).toBe('function');
        expect(JimpMime.webp).toBe('image/webp');
        for (const removedMethod of ['fisheye', 'displace', 'circle', 'blit', 'quantize', 'threshold', 'sepia']) {
            expect(img[removedMethod]).toBeUndefined();
        }
    });

    test('thumbnails support WebP format validation, encoding, and RIFF/WEBP content-type sniffing', async () => {
        expect(normalizeThumbnailFormat('webp')).toBe('webp');
        expect(normalizeThumbnailFormat('WEBP')).toBe('webp');
        expect(normalizeThumbnailFormat('png')).toBe('png');
        expect(normalizeThumbnailFormat('jpg')).toBe('jpg');
        expect(normalizeThumbnailFormat('invalid', 'jpg')).toBe('jpg');

        const directories = {
            root: tempRoot,
            avatars: path.join(tempRoot, 'User Avatars'),
            backgrounds: path.join(tempRoot, 'backgrounds'),
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            thumbnailsBg: path.join(tempRoot, 'thumbnails', 'bg'),
            thumbnailsBgMobile: path.join(tempRoot, 'thumbnails', 'bg', 'mobile'),
            thumbnailsPersona: path.join(tempRoot, 'thumbnails', 'persona'),
            thumbnailsPersonaMobile: path.join(tempRoot, 'thumbnails', 'persona', 'mobile'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const sourcePng = createMinimalPng(32, 48);
        fs.writeFileSync(path.join(directories.characters, 'Card.png'), sourcePng);
        setThumbnailRuntimeSettings({ enabled: true, format: 'webp', quality: 82 });
        expect(getThumbnailRuntimeSettings().format).toBe('webp');

        const app = express();
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'thumb-webp' }, directories };
            next();
        });
        app.use('/thumbnail', thumbnailPublicRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const res = await openRawHttpRequest(`http://127.0.0.1:${server.address().port}/thumbnail?type=avatar&file=Card.png`);
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toMatch(/^image\/webp\b/);
            expect(res.body.subarray(0, 4).toString('ascii')).toBe('RIFF');
            expect(res.body.subarray(8, 12).toString('ascii')).toBe('WEBP');
            expect(imageSize(res.body).type).toBe('webp');
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('warm thumbnail dimension check uses bounded header read without full-file fs.readFileSync', async () => {
        const directories = {
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const largePng = createMinimalPng(64, 96, { idatPaddingBytes: 256 * 1024 });
        const origPath = path.join(directories.characters, 'Big.png');
        const thumbPath = path.join(directories.thumbnailsAvatar, 'Big.png');
        fs.writeFileSync(origPath, largePng);
        fs.writeFileSync(thumbPath, largePng);
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(origPath, past, past);

        const header = await readFileHeader(thumbPath, 512);
        expect(header.length).toBe(512);
        expect(await readImageDimensionsHeaderFirst(thumbPath, largePng.length)).toMatchObject({ width: 64, height: 96, type: 'png' });

        const readFileSyncSpy = jest.spyOn(fs, 'readFileSync');
        const readFileAsyncSpy = jest.spyOn(fs.promises, 'readFile');
        const result = await generateThumbnail(directories, 'avatar', 'Big.png', false, false, 'desktop');

        expect(result.path).toBe(thumbPath);
        expect(result.aspectRatio).toBeCloseTo(64 / 96, 4);
        expect(readFileSyncSpy).not.toHaveBeenCalled();
        expect(readFileAsyncSpy).not.toHaveBeenCalled();
    });

    test('getAverageColorWithJimp downscales >256px images before 1x1 reduction and preserves hex output', async () => {
        const img = new Jimp({ width: 320, height: 320, color: 0x336699ff });
        const pngBuffer = await img.getBuffer(JimpMime.png);
        expect(AVERAGE_COLOR_MAX_DIMENSION).toBe(256);

        const resizeCalls = [];
        const originalRead = Jimp.read.bind(Jimp);
        jest.spyOn(Jimp, 'read').mockImplementation(async (...args) => {
            const decoded = await originalRead(...args);
            const originalResize = decoded.resize.bind(decoded);
            decoded.resize = (opts) => {
                resizeCalls.push(opts);
                return originalResize(opts);
            };
            return decoded;
        });

        const hex = await getAverageColorWithJimp(pngBuffer);

        expect(hex).toBe('#336699');
        expect(resizeCalls).toHaveLength(2);
        expect(resizeCalls[0].w).toBeLessThanOrEqual(256);
        expect(resizeCalls[0].h).toBeLessThanOrEqual(256);
        expect(resizeCalls[1]).toEqual({ w: 1, h: 1 });
    });
});

describe('3. Lazy Startup, Native Zstd, Async Locks, SQLite & Endpoint Caches', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-platform-'));
    });

    afterEach(() => {
        clearEntityDateAddedCache();
        clearEntityLastChatCache();
        clearGroupsCache();
        clearSpritesCache();
        clearAssetsCache();
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('createLazyRouter defers module loading until the first request', async () => {
        const routerLoader = jest.fn(async () => {
            const router = express.Router();
            router.get('/ping', (_req, res) => res.json({ pong: true }));
            return { router };
        });
        const app = express();
        app.use('/lazy', createLazyRouter(routerLoader));
        expect(routerLoader).not.toHaveBeenCalled();

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        try {
            const first = await openRawHttpRequest(`http://127.0.0.1:${server.address().port}/lazy/ping`);
            const second = await openRawHttpRequest(`http://127.0.0.1:${server.address().port}/lazy/ping`);
            expect(first.statusCode).toBe(200);
            expect(JSON.parse(first.body.toString('utf8'))).toEqual({ pong: true });
            expect(second.statusCode).toBe(200);
            expect(routerLoader).toHaveBeenCalledTimes(1);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('createLazyRouter answers through next(error) when the cold router throws synchronously or fails to load', async () => {
        const unhandledRejections = [];
        const recordRejection = reason => unhandledRejections.push(reason);
        process.on('unhandledRejection', recordRejection);

        const app = express();
        const throwingLoader = jest.fn(async () => ({
            router: () => {
                throw new Error('router threw on dispatch');
            },
        }));
        const failingLoader = jest.fn(async () => {
            throw new Error('router failed to load');
        });
        app.use('/throws', createLazyRouter(throwingLoader));
        app.use('/fails', createLazyRouter(failingLoader));
        app.use((error, _req, res, _next) => {
            res.status(500).json({ message: error.message });
        });

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const thrown = await openRawHttpRequest(`${baseUrl}/throws/any`, { timeoutMs: 3000 });
            expect(thrown.statusCode).toBe(500);
            expect(JSON.parse(thrown.body.toString('utf8'))).toEqual({ message: 'router threw on dispatch' });

            const failed = await openRawHttpRequest(`${baseUrl}/fails/any`, { timeoutMs: 3000 });
            expect(failed.statusCode).toBe(500);
            expect(JSON.parse(failed.body.toString('utf8'))).toEqual({ message: 'router failed to load' });

            expect(unhandledRejections).toEqual([]);
        } finally {
            process.off('unhandledRejection', recordRejection);
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('native zstd negotiation compresses JSON and streamed responses while respecting q-values and SSE/no-transform', async () => {
        expect(isZstdSupported()).toBe(true);
        expect(parseAcceptEncoding('gzip;q=0.5, zstd;q=1.0').get('zstd')).toBe(1);
        expect(negotiateCompressionEncoding('zstd;q=0, gzip')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip;q=1, zstd;q=0.5')).toBe('gzip');
        expect(negotiateCompressionEncoding('zstd', { zstdSupported: false })).toBeNull();

        const rawPayload = Buffer.from('zstd payload check '.repeat(200));
        const directCompressed = await compressZstdBuffer(rawPayload);
        expect(zlib.zstdDecompressSync(directCompressed).equals(rawPayload)).toBe(true);

        const largeJson = { payload: 'compressible zstd text '.repeat(200) };
        const pipedFilePath = path.join(tempRoot, 'large-static.css');
        const pipedPayload = Buffer.from('.zstd-rule { color: #123456; padding: 8px; }\n'.repeat(4500));
        fs.writeFileSync(pipedFilePath, pipedPayload);

        const app = express();
        app.use(getResponseCompressionMiddleware({ loopbackBypass: false }));
        app.get('/json', (_req, res) => res.json(largeJson));
        app.get('/stream', (_req, res) => {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.write('stream chunk one '.repeat(120));
            res.end('stream chunk two '.repeat(120));
        });
        app.get('/piped-file', (_req, res) => {
            res.setHeader('Content-Type', 'text/css; charset=utf-8');
            fs.createReadStream(pipedFilePath).pipe(res);
        });
        app.get('/small', (_req, res) => res.json({ ok: true }));
        app.get('/no-transform', (_req, res) => {
            res.setHeader('Cache-Control', 'public, no-transform');
            res.json(largeJson);
        });
        app.get('/sse', (_req, res) => {
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.flushHeaders();
            res.end('data: hello\n\n');
        });

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const jsonRes = await openRawHttpRequest(`${baseUrl}/json`, { headers: { 'Accept-Encoding': 'gzip;q=0.5, zstd' } });
            expect(jsonRes.headers['content-encoding']).toBe('zstd');
            expect(jsonRes.headers.vary?.toLowerCase()).toContain('accept-encoding');
            expect(JSON.parse(zlib.zstdDecompressSync(jsonRes.body).toString('utf8'))).toEqual(largeJson);

            const streamRes = await openRawHttpRequest(`${baseUrl}/stream`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(streamRes.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(streamRes.body).toString('utf8')).toBe('stream chunk one '.repeat(120) + 'stream chunk two '.repeat(120));

            const pipedRes = await openRawHttpRequest(`${baseUrl}/piped-file`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(pipedRes.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(pipedRes.body).equals(pipedPayload)).toBe(true);

            const smallRes = await openRawHttpRequest(`${baseUrl}/small`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(smallRes.headers['content-encoding']).toBeUndefined();

            const noTransformRes = await openRawHttpRequest(`${baseUrl}/no-transform`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(noTransformRes.headers['content-encoding']).toBeUndefined();

            const sseRes = await openRawHttpRequest(`${baseUrl}/sse`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(sseRes.headers['content-encoding']).toBeUndefined();
            expect(sseRes.body.toString('utf8')).toBe('data: hello\n\n');
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('encoding negotiation picks zstd only when the client ranks it strictly above brotli and gzip', () => {
        const browserHeader = 'gzip, deflate, br, zstd';
        expect(negotiateCompressionEncoding(browserHeader)).toBe('br');
        expect(negotiateCompressionEncoding(browserHeader, { zstdSupported: false })).toBe('br');
        expect(negotiateCompressionEncoding('zstd, br')).toBe('br');
        expect(negotiateCompressionEncoding('br, zstd;q=0.9')).toBe('br');
        expect(negotiateCompressionEncoding('br;q=0.5, zstd;q=0.5, gzip;q=0.4')).toBe('br');
        expect(negotiateCompressionEncoding('gzip, br, zstd;q=0.5')).toBe('br');
        expect(negotiateCompressionEncoding('gzip, br;q=0.5, zstd;q=0.5')).toBe('gzip');

        expect(negotiateCompressionEncoding('gzip, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, deflate, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, br;q=0, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, br;q=0.5, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, deflate, zstd', { zstdSupported: false })).toBe('gzip');

        expect(negotiateCompressionEncoding('gzip;q=0.5, zstd;q=1')).toBe('zstd');
        expect(negotiateCompressionEncoding('gzip;q=0.5, br;q=0.5, zstd')).toBe('zstd');
        expect(negotiateCompressionEncoding('br;q=0.8, zstd')).toBe('zstd');
        expect(negotiateCompressionEncoding('br;q=0.8, zstd;q=0.9, gzip;q=0.7')).toBe('zstd');
        expect(negotiateCompressionEncoding('zstd')).toBe('zstd');
    });

    // Each row: a weight parameter and the weight that parseAcceptEncoding() reads from it. A plain decimal
    // from 0 to 1 gives the number that negotiator (`parseFloat` of the text after `=`) gives. `Q=` and
    // spaces around `=` are read here and ignored by negotiator, which takes them as weight 1.
    const READ_WEIGHT_ROWS = [
        ['q=0', 0],
        ['q=1', 1],
        ['q=0.5', 0.5],
        ['q=1.0', 1],
        ['q=0.001', 0.001],
        ['q=1.000', 1],
        ['q=.5', 0.5],
        ['q=0.12345', 0.12345],
        ['q=1.0000', 1],
        ['q=1.', 1],
        ['q=0.', 0],
        ['q=00.5', 0.5],
        ['q= 0.8', 0.8],
        ['q = 0.8', 0.8],
        ['q =0.8', 0.8],
        ['Q=0.3', 0.3],
    ];

    // Every other form of the weight is left to the compression package, which reads each of them as
    // some number or as NaN (not acceptable).
    const LEFT_TO_COMPRESSION_WEIGHTS = [
        'q=2', 'q=1.5', 'q=10', 'q=-1', 'q=abc', 'q=', 'q', 'q=.', 'q=NaN', 'q=Infinity', 'q=1e-1', 'q=0.5x', 'q=+1', 'q=0x1', 'q=5.5.5',
    ];

    test.each(READ_WEIGHT_ROWS)('weight parameter %j is read as the number %j', (parameter, expected) => {
        expect(parseAcceptEncoding(`gzip;${parameter}`).get('gzip')).toBe(expected);
    });

    test.each(LEFT_TO_COMPRESSION_WEIGHTS)('weight parameter %j leaves the header to the compression package', (parameter) => {
        expect(parseAcceptEncoding(`gzip;${parameter}`).size).toBe(0);
        expect(negotiateCompressionEncoding(`zstd;${parameter}`)).toBeNull();
    });

    // Each row: header, answer of the compression package alone (measured on `staging`), answer of this middleware.
    // A header whose weights are all well-formed gets zstd only when zstd ranks strictly above brotli and gzip.
    // A header with a malformed weight, or with two weights for one coding, gets the answer of the compression package.
    const ACCEPT_ENCODING_ROWS = [
        ['zstd', 'identity', 'zstd'],
        ['zstd;q=0.5', 'identity', 'zstd'],
        ['zstd;q=.5', 'identity', 'zstd'],
        ['zstd;q=1.', 'identity', 'zstd'],
        ['zstd;q=1.0000', 'identity', 'zstd'],
        ['zstd;q=0.12345', 'identity', 'zstd'],
        ['ZSTD;Q=0.3', 'identity', 'zstd'],
        ['zstd;q = 0.8', 'identity', 'zstd'],
        ['gzip;q=0.5, zstd', 'gzip', 'zstd'],
        ['gzip;q=0.12345, zstd;q=0.5', 'gzip', 'zstd'],
        ['gzip;q=0.1, zstd;q=0.12345', 'gzip', 'zstd'],
        ['zstd;q=1.0000, gzip;q=0.5', 'gzip', 'zstd'],
        ['zstd;x=1;q=0.9, gzip;q=0.5', 'gzip', 'zstd'],

        ['gzip;q=0.5, zstd;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=1.0000, zstd', 'gzip', 'gzip'],
        ['gzip;q=0.5, zstd;q=0.4999', 'gzip', 'gzip'],
        ['br;q=0.5, zstd;q=0.5', 'br', 'br'],
        ['zstd;q=0', 'identity', 'identity'],
        ['zstd;q=0., gzip', 'gzip', 'gzip'],
        ['gzip, zstd;q=1.0000', 'gzip', 'gzip'],

        ['zstd;q=2', 'identity', 'identity'],
        ['zstd;q=2, gzip;q=0.5', 'gzip', 'gzip'],
        ['zstd;q=-1, gzip;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=0.1, zstd;q=abc', 'gzip', 'gzip'],
        ['zstd;q=', 'identity', 'identity'],
        ['zstd;q=, gzip;q=0.5', 'gzip', 'gzip'],
        ['zstd;q', 'identity', 'identity'],
        ['zstd;q, gzip;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=abc, zstd', 'identity', 'identity'],
        ['gzip;q=-1, zstd', 'identity', 'identity'],
        ['gzip;q=2, zstd', 'gzip', 'gzip'],
        ['br;q=2, zstd', 'br', 'br'],
        ['deflate;q=abc, zstd', 'identity', 'identity'],
        ['gzip;q=, zstd', 'identity', 'identity'],
        ['zstd;q=0.5x', 'identity', 'identity'],
        ['zstd;q=1e-1', 'identity', 'identity'],
        ['zstd;q=+1', 'identity', 'identity'],
        ['zstd;q=0x1', 'identity', 'identity'],
        ['zstd;q=Infinity', 'identity', 'identity'],
        ['zstd;q=5.5.5', 'identity', 'identity'],
        ['zstd;q=.', 'identity', 'identity'],
        ['zstd;q=0.9;q=0.1', 'identity', 'identity'],
        ['zstd;q=0;q=1', 'identity', 'identity'],
        ['gzip;q=0.5;q=abc, zstd;q=0.7', 'gzip', 'gzip'],
    ];

    test('Accept-Encoding headers with odd weights get the compression package answer unless zstd is ranked first by well-formed weights', async () => {
        const payload = { text: 'compressible response body for the weight table check '.repeat(150) };
        const mount = middleware => {
            const app = express();
            app.use(middleware);
            app.get('/json', (_req, res) => res.json(payload));
            return new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
        };
        const servers = [
            await mount(getResponseCompressionMiddleware({ loopbackBypass: false })),
            await mount(compression({ filter: shouldCompressResponse })),
        ];
        const [ours, reference] = servers.map(srv => `http://127.0.0.1:${srv.address().port}/json`);
        const encodingOf = async (url, acceptEncoding) => {
            const response = await openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });
            expect(response.statusCode).toBe(200);
            return response.headers['content-encoding'] ?? 'identity';
        };

        try {
            for (const [header, staging, expected] of ACCEPT_ENCODING_ROWS) {
                expect({ header, reference: await encodingOf(reference, header) }).toEqual({ header, reference: staging });
                expect({ header, ours: await encodingOf(ours, header) }).toEqual({ header, ours: expected });
            }
        } finally {
            await Promise.all(servers.map(srv => new Promise(resolve => srv.close(resolve))));
        }
    });

    test('an oversized or hostile Accept-Encoding header gets the answer of the header without the bad segment', async () => {
        const payload = { text: 'compressible response body for the hostile header check '.repeat(150) };
        const app = express();
        app.use(getResponseCompressionMiddleware({ loopbackBypass: false }));
        app.get('/json', (_req, res) => res.json(payload));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const url = `http://127.0.0.1:${server.address().port}/json`;
        const request = acceptEncoding => openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });

        try {
            const clean = await request('gzip');
            expect(clean.statusCode).toBe(200);
            expect(clean.headers['content-encoding']).toBe('gzip');

            // About 16 KB, the largest header block that Node.js and Bun accept by default.
            for (const hostileSegment of [`x-hostile;q=${'1'.repeat(15000)}x`, `x-hostile;q=0.${'1'.repeat(15000)}x`, `x-hostile;q=${'1'.repeat(7500)}.${'1'.repeat(7500)}x`, `x-hostile;${' '.repeat(15000)}q=1`]) {
                const hostile = await request(`gzip, ${hostileSegment}`);
                expect(hostile.statusCode).toBe(clean.statusCode);
                expect(hostile.headers['content-encoding']).toBe(clean.headers['content-encoding']);
                expect(hostile.body.equals(clean.body)).toBe(true);
            }
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('a header over the parse limit is left to the compression package, one at the limit is parsed', () => {
        const withPadding = length => `gzip;q=0.5,${' '.repeat(length - 'gzip;q=0.5,zstd'.length)}zstd`;
        expect(withPadding(MAX_ACCEPT_ENCODING_LENGTH)).toHaveLength(MAX_ACCEPT_ENCODING_LENGTH);
        expect(negotiateCompressionEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH))).toBe('zstd');
        expect(negotiateCompressionEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH + 1))).toBeNull();
        expect(negotiateCompressionEncoding(withPadding(64 * 1024))).toBeNull();
        expect(parseAcceptEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH + 1)).size).toBe(0);
    });

    test('the weight of an Accept-Encoding parameter is read in linear time', () => {
        // The limit is raised so that the weight reader itself sees the whole run of digits.
        const options = { maxLength: 64 * 1024 };
        const digitRun = `gzip;q=${'1'.repeat(64000)}x`;
        const hostileValues = [
            digitRun,
            digitRun,
            digitRun,
            `gzip;q=${'1'.repeat(32000)}.${'1'.repeat(32000)}x`,
            `gzip;q=.${'1'.repeat(64000)}x`,
            `gzip;q=${' '.repeat(64000)}x`,
        ];

        const startedAt = Date.now();
        const sizes = hostileValues.map(value => parseAcceptEncoding(value, options).size);
        const elapsedMs = Date.now() - startedAt;

        // Guard against quadratic backtracking, not a speed test. The linear parse needs a few
        // milliseconds for all six values, a quadratic expression needs about three seconds for
        // each copy of the digit run, and the bound is far above what a loaded machine adds.
        expect(elapsedMs).toBeLessThan(5000);
        expect(sizes).toEqual([0, 0, 0, 0, 0, 0]);
    });

    test('every Accept-Encoding that does not rank zstd strictly first gets the compression package answer byte for byte', async () => {
        const payload = { text: 'compressible response body for the negotiation order check '.repeat(150) };
        const mount = middleware => {
            const app = express();
            app.use(middleware);
            app.get('/json', (_req, res) => res.json(payload));
            return new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
        };
        const servers = [
            await mount(getResponseCompressionMiddleware({ loopbackBypass: false })),
            await mount(compression({ filter: shouldCompressResponse })),
        ];
        const [ours, reference] = servers.map(srv => `http://127.0.0.1:${srv.address().port}/json`);

        try {
            const request = (url, acceptEncoding) => openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });
            const expectedJson = JSON.stringify(payload);

            const browser = await request(ours, 'gzip, deflate, br, zstd');
            expect(browser.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(browser.body).toString('utf8')).toBe(expectedJson);
            expect(browser.body.equals((await request(reference, 'gzip, deflate, br, zstd')).body)).toBe(true);

            const gzipOnly = await request(ours, 'gzip, deflate');
            expect(gzipOnly.headers['content-encoding']).toBe('gzip');
            expect(zlib.gunzipSync(gzipOnly.body).toString('utf8')).toBe(expectedJson);
            expect(gzipOnly.body.equals((await request(reference, 'gzip, deflate')).body)).toBe(true);

            for (const header of ['gzip, zstd', 'gzip, deflate, zstd']) {
                const gzipAndZstd = await request(ours, header);
                expect(gzipAndZstd.headers['content-encoding']).toBe('gzip');
                expect(zlib.gunzipSync(gzipAndZstd.body).toString('utf8')).toBe(expectedJson);
                expect(gzipAndZstd.body.equals((await request(reference, header)).body)).toBe(true);
            }

            const brotliAheadOfZstd = await request(ours, 'br, zstd;q=0.9');
            expect(brotliAheadOfZstd.headers['content-encoding']).toBe('br');
            expect(brotliAheadOfZstd.body.equals((await request(reference, 'br, zstd;q=0.9')).body)).toBe(true);

            const zstdRankedFirst = await request(ours, 'gzip;q=0.5, zstd;q=1');
            expect(zstdRankedFirst.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(zstdRankedFirst.body).toString('utf8')).toBe(expectedJson);
        } finally {
            await Promise.all(servers.map(srv => new Promise(resolve => srv.close(resolve))));
        }
    });

    test('async lock queues serialize concurrent callers without calling Atomics.wait', async () => {
        const atomicsWaitSpy = jest.spyOn(Atomics, 'wait');
        const chatPath = path.join(tempRoot, 'chats', 'hero', 'chat.jsonl');
        fs.mkdirSync(path.dirname(chatPath), { recursive: true });
        fs.writeFileSync(chatPath, '{"chat_metadata":{}}\n', 'utf8');

        const order = [];
        const first = withChatFileLockAsync(chatPath, async () => {
            order.push('first-enter');
            await new Promise(resolve => setTimeout(resolve, 25));
            order.push('first-exit');
        });
        const second = (async () => {
            const release = await acquireChatFileLockAsync(chatPath);
            try {
                order.push('second-enter');
            } finally {
                await release();
            }
        })();

        await Promise.all([first, second]);
        expect(order).toEqual(['first-enter', 'first-exit', 'second-enter']);

        // Also test async mutex queues on entity-date-added & entity-last-chat.
        const userRoot = path.join(tempRoot, 'user-root');
        fs.mkdirSync(userRoot);
        await Promise.all([
            reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 1000 }], 2000),
            withSidecarLockAsync(ENTITY_DATE_ADDED_FILE, userRoot, async () => {
                await new Promise(resolve => setTimeout(resolve, 10));
            }),
            setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-1'),
            withSidecarLockAsync(ENTITY_LAST_CHAT_FILE, userRoot, async () => {
                await new Promise(resolve => setTimeout(resolve, 10));
            }),
        ]);

        // Warm steady-state reads hit stat-validated caches without acquiring locks or re-reading JSON.
        const readFileSpy = jest.spyOn(fs, 'readFileSync');
        expect((await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 9999 }], 3000)).get('Alice.png')).toBe(1000);
        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 9999, 3000)).toBe(1000);
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('chat-1');
        expect(await setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-1')).toBe('chat-1');
        expect(readFileSpy).not.toHaveBeenCalled();
        expect(atomicsWaitSpy).not.toHaveBeenCalled();
    });

    // A second server on the same data folder can hold a lock for as long as a large save takes. A child
    // process takes the lock and releases it after HELD_LOCK_MS, which is longer than a wait budget of a
    // second or two and well inside the budget of the locks (SYNC_LOCK_MAX_WAIT_MS and the async retry
    // limit). A synchronous caller blocks its own thread, so it cannot signal the child. The child writes
    // a marker file just before it releases, so a caller that got the lock has waited for the release when
    // the marker is there, and one that gave up throws ELOCKED. No wall-clock measurement is needed.
    const HELD_LOCK_MS = 2000;
    async function expectLockWaitsForOtherProcess({ filePath, lockfilePath }, callWhileHeld) {
        const markerPath = `${lockfilePath}.released`;
        const holderScript = `
            const { createRequire } = require('node:module');
            const fs = require('node:fs');
            const lockfile = createRequire(${JSON.stringify(path.join(repoRoot, 'package.json'))})('proper-lockfile');
            const release = lockfile.lockSync(${JSON.stringify(filePath)}, {
                lockfilePath: ${JSON.stringify(lockfilePath)},
                realpath: false,
                stale: 300000,
            });
            process.stdout.write('held\\n');
            setTimeout(() => { fs.writeFileSync(${JSON.stringify(markerPath)}, 'released'); release(); process.exit(0); }, ${HELD_LOCK_MS});
        `;
        const holder = spawn(process.execPath, ['-e', holderScript], { stdio: ['ignore', 'pipe', 'inherit'] });
        const holderExit = new Promise(resolve => holder.once('exit', resolve));

        try {
            await new Promise((resolve, reject) => {
                holder.stdout.once('data', resolve);
                holder.once('error', reject);
                holder.once('exit', () => reject(new Error('The lock holder exited before it held the lock')));
            });

            await callWhileHeld();

            expect(fs.existsSync(markerPath)).toBe(true);
        } finally {
            holder.kill('SIGKILL');
            await holderExit;
        }
    }

    test('the synchronous chat file lock waits for another process that holds the lock for a few seconds', async () => {
        const chatPath = path.join(tempRoot, 'chats', 'held-elsewhere.jsonl');
        fs.mkdirSync(path.dirname(chatPath), { recursive: true });

        await expectLockWaitsForOtherProcess(
            { filePath: chatPath, lockfilePath: getChatFileLockPath(chatPath) },
            () => {
                const release = acquireChatFileLock(chatPath);
                expect(release).toBeInstanceOf(Function);
                release();
            },
        );
    }, 20_000);

    test('the async date-added store lock waits for another process that holds the lock for a few seconds', async () => {
        const userRoot = path.join(tempRoot, 'held-date-added');
        fs.mkdirSync(userRoot, { recursive: true });
        const filePath = path.join(userRoot, ENTITY_DATE_ADDED_FILE);

        await expectLockWaitsForOtherProcess(
            { filePath, lockfilePath: `${filePath}.lock` },
            async () => expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 1000, 2000)).toBe(1000),
        );
        clearEntityDateAddedCache();
    }, 20_000);

    test('the async last-chat store lock waits for another process that holds the lock for a few seconds', async () => {
        const userRoot = path.join(tempRoot, 'held-last-chat');
        fs.mkdirSync(userRoot, { recursive: true });
        const filePath = path.join(userRoot, ENTITY_LAST_CHAT_FILE);

        await expectLockWaitsForOtherProcess(
            { filePath, lockfilePath: `${filePath}.lock` },
            async () => expect(await setEntityLastChatAsync(userRoot, 'Alice.png', 'Chat 1')).toBe('Chat 1'),
        );
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('Chat 1');
        clearEntityLastChatCache();
    }, 20_000);

    test('CharacterIndex tunes SQLite pragmas and wraps prune deletes in transactions with capped vacuum', async () => {
        const desktopPragmas = getSqliteCachePragmas({ isAndroid: false });
        const androidPragmas = getSqliteCachePragmas({ isAndroid: true });
        expect(desktopPragmas).toContain('PRAGMA temp_store = MEMORY');
        expect(desktopPragmas).toContain(`PRAGMA cache_size = ${SQLITE_CACHE_SIZE_KIB}`);
        expect(desktopPragmas).toContain(`PRAGMA mmap_size = ${DESKTOP_SQLITE_MMAP_SIZE}`);
        expect(androidPragmas).toContain(`PRAGMA mmap_size = ${ANDROID_SQLITE_MMAP_SIZE}`);

        const prevDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = tempRoot;
        const index = new CharacterIndex({ enabled: true });
        try {
            const charsDir = path.join(tempRoot, 'user', 'characters');
            fs.mkdirSync(charsDir, { recursive: true });
            const keepFile = path.join(charsDir, 'Keep.png');
            const dropFile = path.join(charsDir, 'Drop.png');
            fs.writeFileSync(keepFile, 'keep');
            fs.writeFileSync(dropFile, 'drop');

            index.set(keepFile, fs.statSync(keepFile), 'keep-data');
            index.set(dropFile, fs.statSync(dropFile), 'drop-data');

            index.pruneDirectory(charsDir, ['Keep.png']);
            expect(index.get(keepFile, fs.statSync(keepFile))).toBe('keep-data');
            expect(index.get(dropFile, fs.statSync(dropFile))).toBeUndefined();

            // Re-add Drop.png and remove file on disk so prune() deletes it inside BEGIN IMMEDIATE ... COMMIT + incremental_vacuum(200).
            index.set(dropFile, fs.statSync(dropFile), 'drop-data');
            fs.rmSync(dropFile);
            await index.prune([{ characters: charsDir }]);
            expect(index.get(keepFile, fs.statSync(keepFile))).toBe('keep-data');
        } finally {
            index.close();
            globalThis.DATA_ROOT = prevDataRoot;
        }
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

describe('4. Per-Turn charStats Delta & Browser Memory / Off-Thread Helpers', () => {
    afterEach(() => {
        invalidateWorldInfoSearchCache();
        resetSearchContextAccessor();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test('POST /api/stats/increment applies single and batched deltas while preserving /get and /update', async () => {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'stats-delta-user' }, directories: {} };
            next();
        });
        app.use('/api/stats', statsRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            // Seed via /update (backwards compatibility).
            const updateRes = await openRawHttpRequest(`${baseUrl}/api/stats/update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    'Alice.png': {
                        total_gen_time: 1000,
                        user_word_count: 10,
                        non_user_word_count: 20,
                        user_msg_count: 1,
                        non_user_msg_count: 1,
                        total_swipe_count: 0,
                        date_first_chat: 1_700_000_000_000,
                        date_last_chat: 1_700_000_000_000,
                    },
                }),
            });
            expect(updateRes.statusCode).toBe(200);

            // Apply batched increment via /increment.
            const incRes = await openRawHttpRequest(`${baseUrl}/api/stats/increment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    increments: {
                        'Alice.png': {
                            total_gen_time: 500,
                            user_word_count: 4,
                            non_user_word_count: 12,
                            user_msg_count: 1,
                            non_user_msg_count: 1,
                            total_swipe_count: 2,
                            date_last_chat: 1_700_000_050_000,
                            date_first_chat: 1_700_000_050_000,
                        },
                        'Bob.png': {
                            user_msg_count: 1,
                            user_word_count: 7,
                            date_first_chat: 1_700_000_060_000,
                            date_last_chat: 1_700_000_060_000,
                        },
                    },
                }),
            });
            expect(incRes.statusCode).toBe(200);

            // Verify merged values via /get.
            const getRes = await openRawHttpRequest(`${baseUrl}/api/stats/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            const stats = JSON.parse(getRes.body.toString('utf8'));
            expect(stats['Alice.png']).toMatchObject({
                total_gen_time: 1500,
                user_word_count: 14,
                non_user_word_count: 32,
                user_msg_count: 2,
                non_user_msg_count: 2,
                total_swipe_count: 2,
                date_first_chat: 1_700_000_000_000,
                date_last_chat: 1_700_000_050_000,
            });
            expect(stats['Bob.png']).toMatchObject({
                user_msg_count: 1,
                user_word_count: 7,
                non_user_word_count: 0,
            });

            // Reject invalid / prototype-pollution payloads with 400.
            expect(applyStatIncrements('stats-delta-user', { avatar: '__proto__', delta: { user_msg_count: 1 } })).toBe(false);
            const badRes = await openRawHttpRequest(`${baseUrl}/api/stats/increment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            expect(badRes.statusCode).toBe(400);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('client stats.js batches multiple turns into one debounced POST /api/stats/increment', async () => {
        jest.useFakeTimers();
        const savedFetch = globalThis.fetch;
        const savedToastr = globalThis.toastr;
        const fetchCalls = [];
        globalThis.toastr = { error: jest.fn(), success: jest.fn() };
        globalThis.fetch = jest.fn(async (url, init) => {
            fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
            return { ok: true, status: 200, json: async () => ({}) };
        });

        await jest.unstable_mockModule('../../../public/lib.js', () => ({ moment: () => ({}) }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: () => ({}), characters: [], this_chid: '0' }));
        await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ humanizeGenTime: () => '' }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ callGenericPopup: jest.fn(), POPUP_TYPE: {} }));
        await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ registerDebugFunction: jest.fn() }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: (s, ...v) => String.raw({ raw: s }, ...v), translate: v => v }));

        const statsClient = await import('../../../public/scripts/stats.js?perf-batch');
        statsClient.resetPendingStatIncrements();
        const chars = [{ name: 'Reisen', avatar: 'Reisen.png' }];

        try {
            await statsClient.statMesProcess({ is_user: true, mes: 'hello world' }, 'user', chars, '0', '');
            await statsClient.statMesProcess({ is_user: false, mes: 'one two three four' }, 'swipe', chars, '0', '');
            expect(fetchCalls).toHaveLength(0);
            expect(statsClient.getPendingStatIncrementsCount()).toBe(1);

            await jest.advanceTimersByTimeAsync(1500);
            expect(fetchCalls).toHaveLength(1);
            expect(fetchCalls[0].url).toBe('/api/stats/increment');
            expect(fetchCalls[0].body.increments['Reisen.png']).toMatchObject({
                user_msg_count: 1,
                user_word_count: 2,
                non_user_msg_count: 1,
                non_user_word_count: 4,
                total_swipe_count: 1,
            });
        } finally {
            statsClient.resetPendingStatIncrements();
            globalThis.fetch = savedFetch;
            globalThis.toastr = savedToastr;
        }
    });

    test('request-compression uses native CompressionStream("gzip") when available and falls back to fflate', async () => {
        const source = fs.readFileSync(path.join(repoRoot, 'public/scripts/request-compression.js'), 'utf8')
            .replace(/^import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\s*$/m, '')
            .replace(/\bexport\s+(?=async\s+function|function)/g, '');

        const fflateGzipMock = jest.fn((input, callback) => {
            const compressed = zlib.gzipSync(Buffer.from(input));
            callback(null, new Uint8Array(compressed));
            return () => {};
        });

        const loadModule = (gzipImpl) => new Function('gzip', `${source}\nreturn { setRequestCompressionConfig, compressRequest };`)(gzipImpl);
        const { setRequestCompressionConfig, compressRequest } = loadModule(fflateGzipMock);
        setRequestCompressionConfig({ enabled: true, minPayloadSize: 64, maxPayloadSize: 1024 * 1024, timeout: 4000 });

        const payload = JSON.stringify({ data: 'repeat compressible string '.repeat(80) });

        // Native CompressionStream path (available on Node 24 / Bun 1.4 / modern browsers).
        const nativeResult = await compressRequest({ body: payload, headers: { 'Content-Type': 'application/json' } });
        expect(nativeResult.headers.get('Content-Encoding')).toBe('gzip');
        expect(fflateGzipMock).not.toHaveBeenCalled();
        expect(zlib.gunzipSync(Buffer.from(nativeResult.body)).toString('utf8')).toBe(payload);

        // Automatic fallback to fflate when CompressionStream is unavailable.
        const originalCS = globalThis.CompressionStream;
        try {
            globalThis.CompressionStream = undefined;
            const fallbackResult = await compressRequest({ body: payload, headers: { 'Content-Type': 'application/json' } });
            expect(fallbackResult.headers.get('Content-Encoding')).toBe('gzip');
            expect(fflateGzipMock).toHaveBeenCalledTimes(1);
            expect(zlib.gunzipSync(Buffer.from(fallbackResult.body)).toString('utf8')).toBe(payload);

            // Automatic fallback to fflate when CompressionStream throws on construction.
            fflateGzipMock.mockClear();
            globalThis.CompressionStream = class BrokenCompressionStream {
                constructor() {
                    throw new TypeError('Unsupported format');
                }
            };
            const brokenFallback = await compressRequest({ body: payload, headers: { 'Content-Type': 'application/json' } });
            expect(brokenFallback.headers.get('Content-Encoding')).toBe('gzip');
            expect(fflateGzipMock).toHaveBeenCalledTimes(1);
        } finally {
            globalThis.CompressionStream = originalCS;
        }
    });

    test('zero-copy DataView extractDataFromPng skips large IDAT payloads and bounds dateCache LRU at 500', () => {
        const utilsSource = fs.readFileSync(path.join(repoRoot, 'public/scripts/utils.js'), 'utf8');
        const extractFnSource = extractTopLevelFunctionSource(utilsSource, 'extractDataFromPng').replace(/^export\s+/, '');
        const extractDataFromPng = new Function(`${extractFnSource}\nreturn extractDataFromPng;`)();
        jest.spyOn(console, 'log').mockImplementation(() => {});

        const cardPayload = { name: 'Reisen', description: 'Moon rabbit' };
        const base64Json = Buffer.from(JSON.stringify(cardPayload), 'utf8').toString('base64');
        const pngWithLargeIdat = createMinimalPng(64, 64, {
            idatPaddingBytes: 2 * 1024 * 1024,
            extraChunks: [
                ['tEXt', Buffer.from(`chara2\0${Buffer.from('{"wrong":true}').toString('base64')}`, 'latin1')],
                ['tEXt', Buffer.from(`chara\0${base64Json}`, 'latin1')],
            ],
        });

        // Wrap inside a larger ArrayBuffer with non-zero byteOffset to verify DataView offset handling.
        const padded = new Uint8Array(pngWithLargeIdat.length + 17);
        padded.set(pngWithLargeIdat, 17);
        const slicedView = padded.subarray(17);

        expect(extractDataFromPng(slicedView, 'chara')).toEqual(cardPayload);
        expect(extractDataFromPng(new Uint8Array([1, 2, 3, 4]))).toBeNull();

        // Verify dateCache LRU bound of 500 entries in public/scripts/utils.js.
        expect(utilsSource).toContain('const DATE_CACHE_MAX_ENTRIES = 500;');
        const timestampFnSource = extractTopLevelFunctionSource(utilsSource, 'timestampToMoment').replace(/^export\s+/, '');
        let momentInvocations = 0;
        const fakeMoment = (iso) => {
            momentInvocations++;
            return { iso, locale: () => ({ iso }) };
        };
        fakeMoment.invalid = () => ({ invalid: true });
        const { timestampToMoment, dateCache } = new Function('moment', 'parseTimestamp', 'getCurrentLocale', `
            const DATE_CACHE_MAX_ENTRIES = 500;
            const dateCache = new Map();
            ${timestampFnSource}
            return { timestampToMoment, dateCache };
        `)(fakeMoment, v => String(v), () => 'en');

        for (let i = 0; i < 600; i++) {
            timestampToMoment(`2026-01-01T00:00:${String(i).padStart(4, '0')}Z`);
        }
        expect(dateCache.size).toBe(500);
        const beforeHit = momentInvocations;
        timestampToMoment('2026-01-01T00:00:0599Z');
        expect(momentInvocations).toBe(beforeHit);
    });

    test('vectors/index.js bounds hashCache LRU at 2,000 entries', () => {
        const vectorsSource = fs.readFileSync(path.join(repoRoot, 'public/scripts/extensions/vectors/index.js'), 'utf8');
        expect(vectorsSource).toContain('const HASH_CACHE_MAX_ENTRIES = 2000;');
        const getStringHashSource = extractTopLevelFunctionSource(vectorsSource, 'getStringHash');

        let computeCalls = 0;
        const { getStringHash, hashCache } = new Function('calculateHash', `
            const HASH_CACHE_MAX_ENTRIES = 2000;
            const hashCache = new Map();
            ${getStringHashSource}
            return { getStringHash, hashCache };
        `)(str => {
            computeCalls++;
            return str.length;
        });

        for (let i = 0; i < 2200; i++) {
            getStringHash(`msg-${i}`);
        }
        expect(hashCache.size).toBe(2000);
        expect(hashCache.has('msg-0')).toBe(false);
        expect(hashCache.has('msg-2199')).toBe(true);

        const callsBeforeHit = computeCalls;
        expect(getStringHash('msg-2199')).toBe('msg-2199'.length);
        expect(computeCalls).toBe(callsBeforeHit);
    });

    test('sillybunny-search-entities.js bounds worldInfoSearchCache LRU and supports invalidation', async () => {
        expect(WORLD_INFO_SEARCH_CACHE_MAX_ENTRIES).toBe(256);
        const listeners = new Map();
        const eventSource = {
            on(event, handler) {
                listeners.set(event, handler);
            },
        };
        const names = Array.from({ length: 270 }, (_, i) => `Book-${i}`);
        setSearchContextAccessor(() => ({
            eventSource,
            eventTypes: { WORLDINFO_UPDATED: 'worldinfo_updated' },
            loadWorldInfo: async (name) => ({
                entries: { 0: { comment: `comment-${name}`, key: [`key-${name}`] } },
            }),
        }));

        await primeWorldInfoSearchCache({ names, budgetMs: 5000 });
        expect(getWorldInfoSearchCacheSize()).toBe(WORLD_INFO_SEARCH_CACHE_MAX_ENTRIES);
        expect(getWorldInfoEntrySearchText('Book-269')).toContain('comment-book-269');

        // Explicit single-book invalidation via WORLDINFO_UPDATED event.
        listeners.get('worldinfo_updated')('Book-269');
        expect(getWorldInfoEntrySearchText('Book-269')).toBe('');

        // Pruning drops books no longer in the active list.
        pruneWorldInfoSearchCache(['Book-268']);
        expect(getWorldInfoSearchCacheSize()).toBe(1);
        expect(getWorldInfoEntrySearchText('Book-268')).toContain('comment-book-268');

        invalidateWorldInfoSearchCache();
        expect(getWorldInfoSearchCacheSize()).toBe(0);
    });
});
