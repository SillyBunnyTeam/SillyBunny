/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { afterAll, afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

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
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('browser memory bounds and off-thread helpers', () => {
    afterEach(() => {
        invalidateWorldInfoSearchCache();
        resetSearchContextAccessor();
        jest.useRealTimers();
        jest.restoreAllMocks();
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
