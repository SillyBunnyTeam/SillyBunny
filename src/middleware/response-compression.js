import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import compression from 'compression';
import mime from 'mime-types';

import { hasForwardingHeaders, isLoopbackAddress } from '../loopback-request.js';
import { isBunRuntime, isNativeTermuxEnvironment } from '../runtime.js';
import { getConfigValue } from '../util.js';

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

// The five headers that `requireHttps` checks, plus two more that proxies set. See `hasForwardingHeaders` for why the lists differ.
const BYPASS_FORWARDING_HEADERS = Object.freeze([
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'cf-connecting-ip',
    'via',
]);

const LOOPBACK_BYPASS_ENV_KEY = 'SILLYTAVERN_PERFORMANCE_COMPRESSION_LOOPBACKBYPASS';
const TEST_COMPRESSION_ENV_KEY = 'SILLYBUNNY_TEST_COMPRESSION';

export const ANDROID_STATIC_COMPRESSION_CACHE_BYTES = 32 * 1024 * 1024;
export const DESKTOP_STATIC_COMPRESSION_CACHE_BYTES = 128 * 1024 * 1024;
export const DEFAULT_COMPRESSION_THRESHOLD_BYTES = 2048;
// Keep half of libuv's default 4-thread pool free for live I/O while static warms run in the background.
export const MAX_CONCURRENT_STATIC_WARMS = 2;
export const MAX_QUEUED_STATIC_WARMS = 256;
// Bound concurrent cold-response capture buffers to half the Android static cache budget so
// slow remote requests cannot amplify memory use without bound.
export const MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES = 16 * 1024 * 1024;
const DEFAULT_ZSTD_LEVEL = 1;

const STATIC_COMPRESSIBLE_EXTENSIONS = new Set([
    '.css',
    '.htm',
    '.html',
    '.js',
    '.json',
    '.map',
    '.mjs',
    '.svg',
    '.txt',
    '.webmanifest',
    '.xml',
]);

/**
 * Longest Accept-Encoding value that is parsed here. Real clients send under 100 characters.
 * A longer value is left to the `compression` package, so the work done before every request
 * stays bounded by a constant whatever a client sends.
 */
export const MAX_ACCEPT_ENCODING_LENGTH = 1024;

function getHeaderValue(response, headerName) {
    const value = response?.getHeader?.(headerName);
    if (Array.isArray(value)) {
        return value.join(',');
    }

    return value === undefined || value === null ? '' : String(value);
}

function hasHeaderCacheDirective(headerValue, directive) {
    const raw = Array.isArray(headerValue) ? headerValue.join(',') : String(headerValue ?? '');
    if (!raw) {
        return false;
    }
    return raw.toLowerCase().split(',').some(part => part.trim() === directive);
}

function hasCacheDirective(response, directive) {
    return hasHeaderCacheDirective(getHeaderValue(response, 'Cache-Control'), directive);
}

function appendVaryAcceptEncoding(response) {
    const existing = getHeaderValue(response, 'Vary');
    if (!existing) {
        response.setHeader('Vary', 'Accept-Encoding');
        return;
    }

    const tokens = existing.split(',').map(part => part.trim().toLowerCase());
    if (!tokens.includes('accept-encoding')) {
        response.setHeader('Vary', `${existing}, Accept-Encoding`);
    }
}

/**
 * Feature-detects native zstd compression support on Bun 1.4+ or Node 22.15+/24+.
 * @returns {boolean}
 */
export function isZstdSupported() {
    return typeof globalThis.Bun?.zstdCompress === 'function'
        || typeof zlib.zstdCompress === 'function'
        || typeof zlib.createZstdCompress === 'function';
}

// Digits with an optional fraction, or a bare fraction. The fraction starts with a literal dot, so
// no digit can belong to two parts of the expression. An expression such as `\d*\.?\d+` can split a
// run of digits at every position and backtracks in quadratic time when the match fails.
const WEIGHT_NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * Reads the weight from one parameter of an Accept-Encoding entry.
 * @param {string} parameter A trimmed, non-empty segment that follows the coding name
 * @returns {number | null | undefined} The weight; null for a `q` parameter without a number from 0 to 1; undefined for any other parameter
 */
function readWeightParameter(parameter) {
    const equals = parameter.indexOf('=');
    const name = (equals === -1 ? parameter : parameter.slice(0, equals)).trim();
    if (name !== 'q' && name !== 'Q') {
        return undefined;
    }

    const value = equals === -1 ? '' : parameter.slice(equals + 1).trim();
    if (!WEIGHT_NUMBER.test(value)) {
        return null;
    }
    const weight = Number(value);
    return weight <= 1 ? weight : null;
}

/**
 * Parses an HTTP Accept-Encoding header into a coding -> quality map.
 * The map is empty when this module must not negotiate the header: it is empty, it is longer than
 * `maxLength`, or an entry has a `q` parameter that is not a number from 0 to 1, or has two of
 * them. The `compression` package then answers alone, so a header that it reads differently than
 * this module does never gets zstd.
 * @param {string | string[] | undefined} headerValue
 * @param {{ maxLength?: number }} [options] Longest header that is parsed
 * @returns {Map<string, number>}
 */
export function parseAcceptEncoding(headerValue, { maxLength = MAX_ACCEPT_ENCODING_LENGTH } = {}) {
    const qualities = new Map();
    const raw = Array.isArray(headerValue) ? headerValue.join(',') : String(headerValue ?? '');
    if (raw.length > maxLength || !raw.trim()) {
        return qualities;
    }

    for (const part of raw.split(',')) {
        const segments = part.split(';').map(segment => segment.trim()).filter(Boolean);
        if (segments.length === 0) {
            continue;
        }
        const coding = segments[0].toLowerCase();
        let quality = 1;
        let hasWeight = false;
        for (let i = 1; i < segments.length; i++) {
            const weight = readWeightParameter(segments[i]);
            if (weight === undefined) {
                continue;
            }
            if (weight === null || hasWeight) {
                return new Map();
            }
            hasWeight = true;
            quality = weight;
        }
        const existing = qualities.get(coding);
        if (existing === undefined || quality > existing) {
            qualities.set(coding, quality);
        }
    }

    return qualities;
}

/**
 * Negotiates the preferred response encoding for a client's Accept-Encoding header.
 * Native zstd is chosen only when the client ranks it strictly above both brotli and gzip.
 * At equal quality zstd at the speed-oriented level used here sends more bytes than either of
 * them, so every other case is left to the `compression` package (brotli, gzip or deflate).
 * @param {string | string[] | undefined} acceptEncodingHeader
 * @param {{ zstdSupported?: boolean }} [options]
 * @returns {'zstd' | 'br' | 'gzip' | null}
 */
export function negotiateCompressionEncoding(acceptEncodingHeader, { zstdSupported = isZstdSupported() } = {}) {
    const qualities = parseAcceptEncoding(acceptEncodingHeader);
    if (qualities.size === 0) {
        return null;
    }

    const wildcardQ = qualities.get('*') ?? 0;
    const zstdQ = qualities.has('zstd') ? qualities.get('zstd') : 0;
    const brQ = qualities.has('br') ? qualities.get('br') : wildcardQ;
    const gzipQ = qualities.has('gzip') ? qualities.get('gzip') : wildcardQ;

    if (zstdSupported && zstdQ > 0 && zstdQ > brQ && zstdQ > gzipQ) {
        return 'zstd';
    }
    if (brQ > 0 && brQ >= gzipQ) {
        return 'br';
    }
    if (gzipQ > 0) {
        return 'gzip';
    }

    return null;
}

/**
 * Compresses a Buffer with native zstd using Bun.zstdCompress or node:zlib.zstdCompress.
 * @param {Buffer} buffer
 * @param {number} [level=1]
 * @returns {Promise<Buffer>}
 */
export async function compressZstdBuffer(buffer, level = DEFAULT_ZSTD_LEVEL) {
    if (typeof globalThis.Bun?.zstdCompress === 'function') {
        const compressed = await globalThis.Bun.zstdCompress(buffer, { level });
        return Buffer.isBuffer(compressed) ? compressed : Buffer.from(compressed);
    }

    if (typeof zlib.zstdCompress === 'function') {
        const zstdOptions = zlib.constants?.ZSTD_c_compressionLevel !== undefined
            ? { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } }
            : {};
        return await new Promise((resolve, reject) => {
            zlib.zstdCompress(buffer, zstdOptions, (error, result) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(result);
                }
            });
        });
    }

    if (typeof zlib.createZstdCompress === 'function') {
        return await new Promise((resolve, reject) => {
            const stream = createZstdStream(level);
            const chunks = [];
            stream.on('data', chunk => chunks.push(chunk));
            stream.on('end', () => resolve(Buffer.concat(chunks)));
            stream.on('error', reject);
            stream.end(buffer);
        });
    }

    throw new Error('Native zstd compression is not available in this runtime.');
}

function createZstdStream(level = DEFAULT_ZSTD_LEVEL) {
    const zstdOptions = zlib.constants?.ZSTD_c_compressionLevel !== undefined
        ? { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } }
        : {};
    return zlib.createZstdCompress(zstdOptions);
}

function toBuffer(chunk, encoding) {
    if (Buffer.isBuffer(chunk)) {
        return chunk;
    }
    if (chunk instanceof Uint8Array) {
        return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    if (typeof chunk === 'string') {
        return Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    }
    return Buffer.alloc(0);
}

function parseContentLength(response) {
    const raw = getHeaderValue(response, 'Content-Length').trim();
    if (!raw) {
        return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * True only when the TCP peer is loopback and no reverse-proxy header is present.
 * A local reverse proxy (nginx/Caddy/Cloudflare Tunnel) connects over loopback on behalf
 * of remote clients, so any forwarding header disqualifies the loopback bypass. The
 * address and header tests are the ones `requireHttps` uses for its local exemption.
 * The address is read from the socket instead of `request.ip` because `request.ip`
 * follows `X-Forwarded-For` once `trust proxy` is enabled, and a client must never be
 * able to name itself loopback to switch compression off.
 * @param {import('express').Request} request Express request
 * @returns {boolean}
 */
export function isDirectLoopbackRequest(request) {
    return isLoopbackAddress(request?.socket?.remoteAddress) && !hasForwardingHeaders(request, BYPASS_FORWARDING_HEADERS);
}

function readLoopbackBypassSetting(explicitSetting, env = process.env) {
    if (explicitSetting !== undefined) {
        return explicitSetting;
    }
    if (env && LOOPBACK_BYPASS_ENV_KEY in env) {
        return env[LOOPBACK_BYPASS_ENV_KEY];
    }
    // Avoid calling getConfigValue when standalone unit tests have not initialized config.yaml.
    if (globalThis.COMMAND_LINE_ARGS) {
        return getConfigValue('performance.compression.loopbackBypass', 'auto');
    }
    return 'auto';
}

/**
 * Determines whether dynamic compression should be skipped for a loopback request.
 * @param {import('express').Request} request Express request
 * @param {object} [options]
 * @param {unknown} [options.loopbackBypass] Explicit bypass setting (`auto`, `true`, `false`)
 * @param {NodeJS.ProcessEnv} [options.env] Environment variables
 * @returns {boolean}
 */
export function shouldBypassLoopbackCompression(request, { loopbackBypass, env = process.env } = {}) {
    if (env?.[TEST_COMPRESSION_ENV_KEY] === '1') {
        return false;
    }

    const setting = readLoopbackBypassSetting(loopbackBypass, env);
    if (setting === false) {
        return false;
    }

    const normalized = String(setting ?? 'auto').trim().toLowerCase();
    if (normalized === 'false' || normalized === 'off' || normalized === '0' || normalized === 'never') {
        return false;
    }

    return isDirectLoopbackRequest(request);
}

function parseEncodingQuality(rawHeader, encodingName) {
    const parts = String(rawHeader || '').split(',');
    let wildcardQuality = null;

    for (const rawPart of parts) {
        const part = rawPart.trim();
        if (!part) {
            continue;
        }
        const [rawName, ...params] = part.split(';');
        const name = rawName.trim().toLowerCase();
        let quality = 1;
        for (const param of params) {
            const match = /^\s*q\s*=\s*(\d+(?:\.\d+)?)\s*$/i.exec(param);
            if (match) {
                quality = Number(match[1]);
            }
        }
        if (name === encodingName) {
            return quality;
        }
        if (name === '*') {
            wildcardQuality = quality;
        }
    }

    return wildcardQuality ?? 0;
}

/**
 * Selects the preferred static encoding (`br` on Node, `gzip` on Bun) from `Accept-Encoding`.
 * @param {string | string[] | undefined} acceptEncoding Raw header
 * @param {object} [options]
 * @param {boolean} [options.preferGzip] Prefer gzip over brotli
 * @returns {'br' | 'gzip' | null}
 */
export function negotiateStaticEncoding(acceptEncoding, { preferGzip = isBunRuntime() } = {}) {
    const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(', ') : String(acceptEncoding || '');
    if (!raw) {
        return null;
    }

    const brQuality = parseEncodingQuality(raw, 'br');
    const gzipQuality = parseEncodingQuality(raw, 'gzip');
    const order = preferGzip ? ['gzip', 'br'] : ['br', 'gzip'];

    for (const candidate of order) {
        const quality = candidate === 'br' ? brQuality : gzipQuality;
        if (quality > 0) {
            return /** @type {'br' | 'gzip'} */ (candidate);
        }
    }

    return null;
}

/**
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.platform]
 * @returns {number}
 */
export function getDefaultStaticCompressionCacheMaxBytes({ env = process.env, platform = process.platform } = {}) {
    const isAndroid = platform === 'android'
        || env?.SILLYBUNNY_ANDROID_APP === '1'
        || isNativeTermuxEnvironment();
    return isAndroid ? ANDROID_STATIC_COMPRESSION_CACHE_BYTES : DESKTOP_STATIC_COMPRESSION_CACHE_BYTES;
}

/**
 * Builds the lookup key for a static compressed asset.
 * @param {string} filePath Absolute or normalized path
 * @param {number} size Byte length of uncompressed file
 * @param {number} mtimeMs Modification timestamp in ms
 * @param {'br' | 'gzip'} encoding Compression encoding
 * @returns {string}
 */
export function buildStaticCompressionCacheKey(filePath, size, mtimeMs, encoding) {
    return `${path.resolve(filePath)}|${size}|${Math.trunc(mtimeMs)}|${encoding}`;
}

let activeStaticWarms = 0;
let activeStaticCaptureBytes = 0;
/** @type {Array<{ owner: object, run: () => void, cancel: () => void }>} */
const queuedStaticWarms = [];
/** @type {WeakMap<object, { minBytes: number, maxBytes: number, activeCaptures: Map<string, object>, getGeneration: () => number }>} */
const staticCacheInternals = new WeakMap();
/** @type {WeakMap<object, { arm: (plan: any) => boolean, disarm: () => void }>} */
const staticCompressionCaptures = new WeakMap();

function drainStaticWarmQueue() {
    while (activeStaticWarms < MAX_CONCURRENT_STATIC_WARMS && queuedStaticWarms.length > 0) {
        const nextTask = queuedStaticWarms.shift();
        if (!nextTask) {
            break;
        }
        activeStaticWarms += 1;
        nextTask.run();
    }
}

function scheduleStaticWarm(owner, task) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (!settled) {
                settled = true;
                resolve(value);
            }
        };

        const run = () => {
            Promise.resolve()
                .then(task)
                .then(finish, () => finish(null))
                .finally(() => {
                    activeStaticWarms = Math.max(0, activeStaticWarms - 1);
                    drainStaticWarmQueue();
                });
        };

        if (activeStaticWarms < MAX_CONCURRENT_STATIC_WARMS) {
            activeStaticWarms += 1;
            run();
            return;
        }

        queuedStaticWarms.push({
            owner,
            run,
            cancel: () => finish(null),
        });
    });
}

function cancelQueuedStaticWarms(owner) {
    for (let i = queuedStaticWarms.length - 1; i >= 0; i -= 1) {
        if (queuedStaticWarms[i].owner === owner) {
            const [removed] = queuedStaticWarms.splice(i, 1);
            removed.cancel();
        }
    }
}

// Node.js constructs `stat.mtime` by rounding fractional `mtimeMs`, whereas `Math.trunc(stat.mtimeMs)`
// truncates. Checking `getTime` by method instead of `instanceof Date` also survives cross-realm `fs.Stats`.
function getStatMtimeMs(stat) {
    return typeof stat?.mtime?.getTime === 'function'
        ? stat.mtime.getTime()
        : Math.trunc(stat.mtimeMs);
}

function isSameFileStat(expectedStat, currentStat) {
    if (typeof currentStat?.isFile === 'function' && !currentStat.isFile()) {
        return false;
    }
    if (
        currentStat.size !== expectedStat.size
        || Math.trunc(currentStat.mtimeMs) !== Math.trunc(expectedStat.mtimeMs)
    ) {
        return false;
    }
    if (typeof expectedStat?.mtime?.getTime === 'function') {
        return getStatMtimeMs(currentStat) === getStatMtimeMs(expectedStat);
    }
    return true;
}

function releaseCapturePlan(plan) {
    if (!plan || plan.released) {
        return;
    }
    plan.released = true;
    plan.chunks = null;
    if (plan.capturedBytes > 0) {
        activeStaticCaptureBytes = Math.max(0, activeStaticCaptureBytes - plan.capturedBytes);
        plan.capturedBytes = 0;
    }
    if (plan.activeCaptures && plan.activeCaptures.get(plan.cacheKey) === plan) {
        plan.activeCaptures.delete(plan.cacheKey);
    }
}

// Match the weak stat ETag emitted by `express.static` (`send`) so cold-to-warm revalidation
// hits 304 and `Range` + `If-Range` clients never receive a strong validator for compressed bytes.
function buildStaticEtag(stat) {
    return `W/"${stat.size.toString(16)}-${getStatMtimeMs(stat).toString(16)}"`;
}

/**
 * Bounded in-memory LRU cache for pre-compressed static asset buffers.
 * Entries are keyed by `(path, size, mtimeMs, encoding)` and computed asynchronously
 * off the critical request path so cache misses never stall response delivery.
 * @param {object} [options]
 * @param {number} [options.maxBytes] Maximum total compressed bytes retained in memory
 * @param {number} [options.minBytes] Minimum uncompressed file size eligible for caching
 * @param {number} [options.brotliQuality] Brotli quality for background static compression
 * @param {number} [options.gzipLevel] Gzip level for background static compression
 */
export function createStaticCompressionCache({
    maxBytes = getDefaultStaticCompressionCacheMaxBytes(),
    minBytes = DEFAULT_COMPRESSION_THRESHOLD_BYTES,
    brotliQuality = 5,
    gzipLevel = 6,
} = {}) {
    /** @type {Map<string, { buffer: Buffer, encoding: 'br' | 'gzip', etag: string, size: number, mtimeMs: number, pathSlotKey: string }>} */
    const entries = new Map();
    /** @type {Map<string, string>} Maps `${resolvedPath}|${encoding}` -> active cache key so stale mtimes evict immediately */
    const activeKeyByPathEncoding = new Map();
    /** @type {Map<string, Promise<{ buffer: Buffer, encoding: 'br' | 'gzip', etag: string, size: number, mtimeMs: number } | null>>} */
    const inFlight = new Map();
    /** @type {Map<string, object>} */
    const activeCaptures = new Map();
    const owner = {};

    let generation = 0;
    let bytesUsed = 0;
    let hits = 0;
    let misses = 0;

    function deleteKey(key) {
        const existing = entries.get(key);
        if (!existing) {
            return;
        }
        entries.delete(key);
        bytesUsed = Math.max(0, bytesUsed - existing.buffer.byteLength);
        if (activeKeyByPathEncoding.get(existing.pathSlotKey) === key) {
            activeKeyByPathEncoding.delete(existing.pathSlotKey);
        }
    }

    function get(filePath, { size, mtimeMs }, encoding) {
        const key = buildStaticCompressionCacheKey(filePath, size, mtimeMs, encoding);
        const entry = entries.get(key);
        if (!entry) {
            misses += 1;
            return null;
        }

        // Refresh Map insertion order for O(1) LRU promotion.
        entries.delete(key);
        entries.set(key, entry);
        hits += 1;
        return entry;
    }

    function set(filePath, fileStat, encoding, compressedBuffer) {
        const { size, mtimeMs } = fileStat;
        if (!Buffer.isBuffer(compressedBuffer) || size < minBytes) {
            return null;
        }
        if (compressedBuffer.byteLength >= size || compressedBuffer.byteLength > maxBytes) {
            return null;
        }

        const resolvedPath = path.resolve(filePath);
        const pathSlotKey = `${resolvedPath}|${encoding}`;
        const previousKey = activeKeyByPathEncoding.get(pathSlotKey);
        const key = buildStaticCompressionCacheKey(resolvedPath, size, mtimeMs, encoding);

        if (previousKey && previousKey !== key) {
            deleteKey(previousKey);
        }
        if (entries.has(key)) {
            deleteKey(key);
        }

        while (bytesUsed + compressedBuffer.byteLength > maxBytes && entries.size > 0) {
            const oldestKey = entries.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            deleteKey(oldestKey);
        }

        if (bytesUsed + compressedBuffer.byteLength > maxBytes) {
            return null;
        }

        const truncatedMtime = Math.trunc(mtimeMs);
        const entry = {
            buffer: compressedBuffer,
            encoding,
            etag: buildStaticEtag(fileStat),
            size,
            mtimeMs: truncatedMtime,
            pathSlotKey,
        };
        entries.set(key, entry);
        activeKeyByPathEncoding.set(pathSlotKey, key);
        bytesUsed += compressedBuffer.byteLength;
        return entry;
    }

    function warm(filePath, fileStat, encoding, rawBuffer) {
        const { size, mtimeMs } = fileStat;
        if (size < minBytes || maxBytes <= 0) {
            return Promise.resolve(null);
        }

        const key = buildStaticCompressionCacheKey(filePath, size, mtimeMs, encoding);
        const existing = entries.get(key);
        if (existing) {
            return Promise.resolve(existing);
        }

        const pending = inFlight.get(key);
        if (pending) {
            return pending;
        }

        if (activeStaticWarms >= MAX_CONCURRENT_STATIC_WARMS && queuedStaticWarms.length >= MAX_QUEUED_STATIC_WARMS) {
            return Promise.resolve(null);
        }

        const startGeneration = generation;
        const job = scheduleStaticWarm(owner, async () => {
            if (generation !== startGeneration) {
                return null;
            }
            const alreadyCached = entries.get(key);
            if (alreadyCached) {
                return alreadyCached;
            }
            const sourceBuffer = rawBuffer ?? await fs.promises.readFile(filePath);
            if (generation !== startGeneration || sourceBuffer.byteLength < minBytes) {
                return null;
            }
            let effectiveStat = fileStat;
            if (!rawBuffer) {
                if (sourceBuffer.byteLength !== size) {
                    return null;
                }
                const currentStat = await fs.promises.stat(filePath);
                if (generation !== startGeneration || !isSameFileStat(fileStat, currentStat)) {
                    return null;
                }
                effectiveStat = currentStat;
            }
            const compressed = encoding === 'br'
                ? await brotliCompressAsync(sourceBuffer, {
                    params: {
                        [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
                        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: sourceBuffer.byteLength,
                    },
                })
                : await gzipAsync(sourceBuffer, { level: gzipLevel });

            if (generation !== startGeneration) {
                return null;
            }

            return set(filePath, effectiveStat, encoding, compressed);
        }).finally(() => {
            if (inFlight.get(key) === job) {
                inFlight.delete(key);
            }
        });

        inFlight.set(key, job);
        return job;
    }

    function clear() {
        generation += 1;
        entries.clear();
        activeKeyByPathEncoding.clear();
        const staleCaptures = [...activeCaptures.values()];
        activeCaptures.clear();
        for (const plan of staleCaptures) {
            plan.aborted = true;
            releaseCapturePlan(plan);
        }
        inFlight.clear();
        bytesUsed = 0;
        cancelQueuedStaticWarms(owner);
    }

    function stats() {
        return {
            bytesUsed,
            maxBytes,
            entries: entries.size,
            inFlight: inFlight.size,
            hits,
            misses,
        };
    }

    const cacheApi = {
        get,
        set,
        warm,
        clear,
        stats,
    };
    staticCacheInternals.set(cacheApi, {
        minBytes,
        maxBytes,
        activeCaptures,
        getGeneration: () => generation,
    });
    return cacheApi;
}

let defaultStaticCompressionCache = null;

export function getDefaultStaticCompressionCache() {
    defaultStaticCompressionCache ??= createStaticCompressionCache();
    return defaultStaticCompressionCache;
}

// Same pattern that `send` (behind `express.static`) uses to refuse a path that climbs out of the root.
const PARENT_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

// `send` decodes `%2f` and `%5c` into path separators, and Windows accepts literal `\`. The build and browsers
// write `/` and never need them, and each one gives a file a second name that a check on the raw path misses.
const ENCODED_SEPARATOR_RE = /%(?:2f|5c)/i;

// On Windows NTFS, trailing dots/spaces and `:` stream suffixes (e.g. `::$DATA`) resolve to the underlying file
// while changing the basename so hashed-asset filename matching misses it.
const TRAILING_DOT_OR_SPACE_RE = /[. ]$/;

const REFUSED_REQUEST = Object.freeze({ type: 'refused' });
const DIRECTORY_REQUEST = Object.freeze({ type: 'directory' });

/**
 * Returns true when any segment of a relative path carries a Windows NTFS alias suffix
 * (trailing dot, trailing space, or colon alternate-data-stream marker).
 * @param {string} relativePath Relative static path
 * @returns {boolean}
 */
export function hasUnsafeStaticPathSegment(relativePath) {
    for (const segment of String(relativePath).split(/[\\/]/)) {
        if (!segment || segment === '.') {
            continue;
        }
        if (segment.includes(':') || TRAILING_DOT_OR_SPACE_RE.test(segment)) {
            return true;
        }
    }
    return false;
}

/**
 * Decides which file `express.static` with default options streams for a request path, by the same steps as `send`:
 * one percent-decoding, `.` segments dropped, `..` refused. A consumer that must agree with the sender about the
 * file (the compressed cache, and the integrity check of the immutable route) has to take the file from here and
 * never from the raw path, because one file has many spellings (`%2e` for a dot, a trailing `/.`).
 * @param {string} rootDir Static root directory
 * @param {string} requestPath Request path relative to the mount point, still percent-encoded
 * @returns {{ type: 'file', filePath: string } | { type: 'directory' } | { type: 'refused' }} `file`: the absolute path
 * that `send` streams. `directory`: `send` answers with an index file or a redirect, so the path names no file.
 * `refused`: `send` answers 400, 403 or 404, or the path holds a backslash, an encoded `/` or `\`, or an NTFS alias segment.
 */
export function resolveStaticRequest(rootDir, requestPath) {
    const rawPath = String(requestPath || '/');
    if (ENCODED_SEPARATOR_RE.test(rawPath) || rawPath.includes('\\')) {
        return REFUSED_REQUEST;
    }

    let decodedPath;
    try {
        decodedPath = decodeURIComponent(rawPath);
    } catch {
        return REFUSED_REQUEST;
    }

    if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        return REFUSED_REQUEST;
    }

    // Normalize first and refuse what is left of `..`, as `send` does. Resolving against the
    // root and then checking containment would accept `/x/../../<root name>/file`.
    const relativePath = path.normalize(`.${path.sep}${decodedPath}`);
    if (PARENT_SEGMENT_RE.test(relativePath)) {
        return REFUSED_REQUEST;
    }

    if (hasUnsafeStaticPathSegment(relativePath)) {
        return REFUSED_REQUEST;
    }

    // A trailing slash asks `send` for `<path>/index.html`, never for the file itself.
    if (relativePath === '.' || decodedPath.endsWith('/')) {
        return DIRECTORY_REQUEST;
    }

    // With `dotfiles` omitted, `send` hides only a file whose last segment starts with a dot;
    // a dot in a directory name is allowed (unlike explicit `dotfiles: 'ignore'`).
    if (path.basename(relativePath).startsWith('.')) {
        return REFUSED_REQUEST;
    }

    const resolvedRoot = path.resolve(rootDir);
    const candidate = path.normalize(path.join(resolvedRoot, relativePath));
    const relative = path.relative(resolvedRoot, candidate);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return REFUSED_REQUEST;
    }

    return { type: 'file', filePath: candidate };
}

/**
 * Maps a request path to a file under `rootDir`, or returns `null` for any path that
 * `express.static` with default options would not serve as that file. The cache must not
 * answer where the static handler refuses, or the answer would depend on whether the
 * cache is warm.
 * @param {string} rootDir Static root directory
 * @param {string} requestPath Request path relative to the mount point
 * @returns {string | null}
 */
function resolveStaticTargetPath(rootDir, requestPath) {
    const resolved = resolveStaticRequest(rootDir, requestPath);
    return resolved.type === 'file' ? resolved.filePath : null;
}

function probeStaticHeaders(response, setHeaders, targetPath, fileStat) {
    if (typeof setHeaders !== 'function') {
        return {
            noTransform: hasCacheDirective(response, 'no-transform'),
            etag: getHeaderValue(response, 'ETag').trim(),
            apply: () => {},
        };
    }

    const ops = [];
    const staged = new Map();
    const recorder = {
        setHeader(name, value) {
            staged.set(String(name).toLowerCase(), value);
            ops.push(['setHeader', name, value]);
            return this;
        },
        getHeader(name) {
            const key = String(name).toLowerCase();
            return staged.has(key) ? staged.get(key) : response.getHeader?.(name);
        },
        removeHeader(name) {
            staged.set(String(name).toLowerCase(), undefined);
            ops.push(['removeHeader', name]);
            return this;
        },
        set(field, value) {
            if (typeof field === 'string') {
                return this.setHeader(field, value);
            }
            if (field && typeof field === 'object') {
                for (const [key, val] of Object.entries(field)) {
                    this.setHeader(key, val);
                }
            }
            return this;
        },
    };

    setHeaders(recorder, targetPath, fileStat);
    const noTransform = hasCacheDirective(recorder, 'no-transform');
    const etag = getHeaderValue(recorder, 'ETag').trim();

    return {
        noTransform,
        etag,
        apply() {
            for (const [op, name, value] of ops) {
                if (op === 'setHeader') {
                    response.setHeader(name, value);
                } else {
                    response.removeHeader?.(name);
                }
            }
        },
    };
}

// A predicate that fails or that answers with anything but `true` must not let the cache answer: the cache is the
// copy that no later check sees, so the safe reading of an unclear answer is a refusal.
function isServeAllowed(canServe, targetPath, fileStat) {
    try {
        return canServe(targetPath, fileStat) === true;
    } catch {
        return false;
    }
}

function normalizeRequestHeader(value) {
    if (Array.isArray(value)) {
        return value.join(',');
    }
    return typeof value === 'string' ? value : '';
}

function parseHttpDate(value) {
    if (typeof value !== 'string' || !value.trim()) {
        return Number.NaN;
    }
    const timestamp = Date.parse(value);
    return typeof timestamp === 'number' ? timestamp : Number.NaN;
}

function parseTokenList(raw) {
    const tokens = [];
    let start = 0;
    let end = 0;

    for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i);
        if (code === 0x20 || code === 0x09) {
            if (start === end) {
                start = i + 1;
                end = i + 1;
            }
        } else if (code === 0x2c) {
            tokens.push(raw.slice(start, end));
            start = i + 1;
            end = i + 1;
        } else {
            end = i + 1;
        }
    }

    tokens.push(raw.slice(start, end));
    return tokens;
}

function stripWeakEtagPrefix(value) {
    return value.startsWith('W/') ? value.slice(2) : value;
}

// Match the freshness rules of `fresh` (used by `send`) so warm cache hits and `express.static`
// agree on `If-None-Match`, `If-Modified-Since`, and `Cache-Control: no-cache`.
function isFreshStaticRequest(requestHeaders, { etag, lastModified }) {
    const modifiedSince = normalizeRequestHeader(requestHeaders['if-modified-since']);
    const noneMatch = normalizeRequestHeader(requestHeaders['if-none-match']);
    if (!modifiedSince && !noneMatch) {
        return false;
    }

    if (hasHeaderCacheDirective(requestHeaders['cache-control'], 'no-cache')) {
        return false;
    }

    if (noneMatch && noneMatch.trim() !== '*') {
        if (!etag) {
            return false;
        }

        const targetTag = stripWeakEtagPrefix(etag);
        let etagMatched = false;
        for (const token of parseTokenList(noneMatch)) {
            if (token && stripWeakEtagPrefix(token) === targetTag) {
                etagMatched = true;
                break;
            }
        }
        if (!etagMatched) {
            return false;
        }
    }

    if (modifiedSince) {
        const lastModifiedMs = parseHttpDate(lastModified);
        const modifiedSinceMs = parseHttpDate(modifiedSince);
        if (!lastModified || !(lastModifiedMs <= modifiedSinceMs)) {
            return false;
        }
    }

    return true;
}

function extractWriteChunk(chunk, encoding) {
    if (chunk === undefined || chunk === null || typeof chunk === 'function') {
        return null;
    }
    return toBuffer(chunk, typeof encoding === 'string' ? encoding : undefined);
}

function isResponseClosed(request, response) {
    const socket = request?.socket ?? response?.socket ?? null;
    return Boolean(
        response.destroyed
        || response.writableEnded
        || response.writableAborted
        || response.errored
        || socket?.destroyed,
    );
}

// Tap compressed output below `compression` so cold static misses populate the LRU from the bytes
// already written to the client instead of reading and compressing the file a second time.
function attachStaticCompressionCapture(request, response) {
    if (staticCompressionCaptures.has(response)) {
        return;
    }

    const origWrite = response.write;
    const origEnd = response.end;
    const socket = request?.socket ?? response?.socket ?? null;
    let activePlan = null;
    let closed = isResponseClosed(request, response);

    const abortPlan = (plan) => {
        if (plan) {
            plan.aborted = true;
            releaseCapturePlan(plan);
        }
    };

    const cleanupDisconnectListeners = () => {
        response.off?.('close', onDisconnect);
        response.off?.('finish', cleanupDisconnectListeners);
        socket?.off?.('close', onDisconnect);
    };

    function onDisconnect() {
        closed = true;
        cleanupDisconnectListeners();
        if (activePlan) {
            activePlan.disconnected = true;
        }
        abortPlan(activePlan);
        activePlan = null;
    }

    const validateCaptureHeaders = (plan) => {
        if (!plan || plan.aborted) {
            return false;
        }
        if (plan.validatedHeaders) {
            return true;
        }
        plan.validatedHeaders = true;
        if (response.statusCode !== 200 || hasCacheDirective(response, 'no-transform')) {
            abortPlan(plan);
            return false;
        }
        const actualEncoding = getHeaderValue(response, 'Content-Encoding').trim().toLowerCase();
        if (actualEncoding !== plan.expectedEncoding) {
            abortPlan(plan);
            return false;
        }
        const actualEtag = getHeaderValue(response, 'ETag').trim();
        if (actualEtag !== plan.expectedEtag) {
            abortPlan(plan);
            return false;
        }
        plan.sameEncodingHandled = true;
        return true;
    };

    const appendChunk = (plan, chunk, encoding) => {
        if (!validateCaptureHeaders(plan)) {
            return;
        }
        const buf = extractWriteChunk(chunk, encoding);
        if (!buf || buf.byteLength === 0) {
            return;
        }
        if (plan.capturedBytes + buf.byteLength > plan.maxCaptureBytes) {
            // When the cache would accept more than the capture bound, the deferred warm can still store the file.
            plan.sameEncodingHandled = !plan.captureBoundBelowCache;
            abortPlan(plan);
            return;
        }
        if (activeStaticCaptureBytes + buf.byteLength > MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES) {
            abortPlan(plan);
            return;
        }
        plan.chunks.push(Buffer.from(buf));
        plan.capturedBytes += buf.byteLength;
        activeStaticCaptureBytes += buf.byteLength;
    };

    response.write = function captureWrite(...args) {
        if (activePlan && !activePlan.aborted) {
            appendChunk(activePlan, args[0], args[1]);
        }
        return origWrite.apply(this, args);
    };

    response.end = function captureEnd(...args) {
        const plan = activePlan;
        activePlan = null;
        const wasClosed = closed || isResponseClosed(request, response);
        closed = true;
        cleanupDisconnectListeners();
        let chunksToStore = null;

        if (plan && wasClosed) {
            plan.disconnected = true;
        }

        if (plan && !plan.aborted && !wasClosed) {
            appendChunk(plan, args[0], args[1]);
            if (!plan.aborted && plan.validatedHeaders && plan.capturedBytes > 0 && plan.chunks) {
                chunksToStore = plan.chunks;
            }
        }

        releaseCapturePlan(plan);

        if (chunksToStore && (!plan.getGeneration || plan.getGeneration() === plan.startGeneration)) {
            try {
                const currentStat = fs.statSync(plan.targetPath);
                if (isSameFileStat(plan.fileStat, currentStat)) {
                    const combined = chunksToStore.length === 1 ? chunksToStore[0] : Buffer.concat(chunksToStore);
                    plan.cache.set(
                        plan.targetPath,
                        currentStat,
                        plan.expectedEncoding,
                        combined,
                    );
                }
            } catch {
                // Skip caching this response when the file vanishes or becomes unreadable mid-stream.
            }
        }

        return origEnd.apply(this, args);
    };

    // Watch both response and socket close because Bun 1.3.x emits close only on the socket,
    // and detach on finish so reused keep-alive sockets never accumulate listeners.
    if (!closed) {
        response.once?.('close', onDisconnect);
        response.once?.('finish', cleanupDisconnectListeners);
        socket?.once?.('close', onDisconnect);
    }

    staticCompressionCaptures.set(response, {
        arm(plan) {
            if (activePlan) {
                activePlan.superseded = true;
                abortPlan(activePlan);
                activePlan = null;
            }
            if (closed || isResponseClosed(request, response)) {
                plan.aborted = true;
                plan.released = true;
                plan.chunks = null;
                return false;
            }
            activePlan = plan;
            plan.activeCaptures?.set(plan.cacheKey, plan);
            return true;
        },
        disarm() {
            if (activePlan) {
                activePlan.superseded = true;
                abortPlan(activePlan);
                activePlan = null;
            }
        },
    });
}

/**
 * Express middleware that serves pre-compressed static files from a bounded LRU cache.
 * Cold GET misses capture the compressed response stream when the outer compression middleware
 * produces the same encoding, and otherwise queue bounded background warming after completion.
 * A captured entry keeps the compression quality of the outer middleware, not the quality options of the cache.
 * @param {string} rootDir Static root directory
 * @param {object} [options]
 * @param {ReturnType<typeof createStaticCompressionCache>} [options.cache]
 * @param {unknown} [options.loopbackBypass]
 * @param {boolean} [options.preferGzip]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {(res: import('express').Response, filePath: string, stat: fs.Stats) => void} [options.setHeaders]
 * @param {(filePath: string, stat: fs.Stats) => boolean} [options.canServe] Called with the resolved absolute path and its
 * stat once the middleware is about to answer or warm the cache for a file. Only `true` allows it. Any other result, or a
 * throw, passes the request to the next handler before a header is set and before the cache is read or warmed. The route
 * behind this middleware uses it to refuse what that route would refuse, because a cache hit never reaches the route.
 * @returns {import('express').RequestHandler}
 */
export function createCompressedStaticMiddleware(rootDir, {
    cache = getDefaultStaticCompressionCache(),
    loopbackBypass,
    preferGzip = isBunRuntime(),
    env = process.env,
    setHeaders,
    canServe,
} = {}) {
    return function compressedStaticMiddleware(request, response, next) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            return next();
        }

        // Range and the two preconditions that can answer 206 or 412 are decided by `send`;
        // the cache would answer 200 for them.
        const requestHeaders = request.headers ?? {};
        if (requestHeaders.range || requestHeaders['if-match'] || requestHeaders['if-unmodified-since']) {
            return next();
        }

        if (shouldBypassLoopbackCompression(request, { loopbackBypass, env })) {
            return next();
        }

        const targetPath = resolveStaticTargetPath(rootDir, request.path);
        if (!targetPath) {
            return next();
        }

        const ext = path.extname(targetPath).toLowerCase();
        if (!STATIC_COMPRESSIBLE_EXTENSIONS.has(ext)) {
            return next();
        }

        let fileStat;
        try {
            fileStat = fs.statSync(targetPath);
        } catch {
            return next();
        }

        if (!fileStat.isFile()) {
            return next();
        }

        const capture = staticCompressionCaptures.get(response);
        const encoding = negotiateStaticEncoding(request.headers?.['accept-encoding'], { preferGzip });
        if (!encoding) {
            capture?.disarm();
            return next();
        }

        const headerProbe = probeStaticHeaders(response, setHeaders, targetPath, fileStat);
        if (headerProbe.noTransform) {
            capture?.disarm();
            return next();
        }

        if (canServe && !isServeAllowed(canServe, targetPath, fileStat)) {
            capture?.disarm();
            return next();
        }

        const cached = cache.get(targetPath, fileStat, encoding);
        if (!cached) {
            appendVaryAcceptEncoding(response);
            if (request.method === 'GET') {
                const cacheConfig = staticCacheInternals.get(cache);
                const cacheMinBytes = cacheConfig?.minBytes ?? DEFAULT_COMPRESSION_THRESHOLD_BYTES;
                const cacheMaxBytes = cacheConfig?.maxBytes ?? (cache.stats?.().maxBytes ?? 0);
                const cacheableBytes = Math.min(fileStat.size - 1, cacheMaxBytes);
                const maxCaptureBytes = Math.min(cacheableBytes, MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES);
                const cacheKey = buildStaticCompressionCacheKey(targetPath, fileStat.size, fileStat.mtimeMs, encoding);

                if (fileStat.size >= cacheMinBytes && maxCaptureBytes > 0) {
                    if (isResponseClosed(request, response)) {
                        capture?.disarm();
                        return next();
                    }
                    // Disarm any earlier static mount on this response before checking `activeCaptures`
                    // so a chained mount over the same key does not mistake its own capture for a concurrent request.
                    capture?.disarm();
                    if (capture && cacheConfig?.activeCaptures.has(cacheKey)) {
                        return next();
                    }

                    const expectedEtag = headerProbe.etag || buildStaticEtag(fileStat);
                    const plan = {
                        cache,
                        cacheKey,
                        activeCaptures: capture ? cacheConfig?.activeCaptures ?? null : null,
                        targetPath,
                        fileStat,
                        expectedEncoding: encoding,
                        expectedEtag,
                        maxCaptureBytes,
                        captureBoundBelowCache: maxCaptureBytes < cacheableBytes,
                        chunks: [],
                        capturedBytes: 0,
                        aborted: false,
                        disconnected: false,
                        released: false,
                        validatedHeaders: false,
                        sameEncodingHandled: false,
                        superseded: false,
                        getGeneration: cacheConfig?.getGeneration ?? null,
                        startGeneration: cacheConfig ? cacheConfig.getGeneration() : 0,
                    };
                    if (capture && !capture.arm(plan)) {
                        return next();
                    }
                    // Defer fallback warming until the cold response finishes so it does not compete with
                    // `express.static` and skips 304, 404, aborted, or already-captured responses.
                    response.once('finish', () => {
                        const socket = request?.socket ?? response?.socket ?? null;
                        if (
                            plan.superseded
                            || plan.sameEncodingHandled
                            || plan.disconnected
                            || response.statusCode !== 200
                            || response.writableAborted
                            || response.errored
                            || (!capture && (response.destroyed || socket?.destroyed))
                            || hasCacheDirective(response, 'no-transform')
                        ) {
                            return;
                        }
                        if (plan.getGeneration && plan.getGeneration() !== plan.startGeneration) {
                            return;
                        }
                        const actualEtag = getHeaderValue(response, 'ETag').trim();
                        if (actualEtag !== expectedEtag) {
                            return;
                        }
                        void cache.warm(targetPath, fileStat, encoding);
                    });
                } else {
                    capture?.disarm();
                }
            }
            return next();
        }

        capture?.disarm();
        headerProbe.apply();
        appendVaryAcceptEncoding(response);

        const etag = getHeaderValue(response, 'ETag').trim() || buildStaticEtag(fileStat);
        if (!response.getHeader('ETag')) {
            response.setHeader('ETag', etag);
        }
        const lastModified = getHeaderValue(response, 'Last-Modified') || fileStat.mtime.toUTCString();
        if (!response.getHeader('Last-Modified')) {
            response.setHeader('Last-Modified', lastModified);
        }

        const isCachableStatus = (response.statusCode >= 200 && response.statusCode < 300) || response.statusCode === 304;
        if (isCachableStatus && isFreshStaticRequest(requestHeaders, { etag, lastModified })) {
            response.removeHeader('Content-Encoding');
            response.removeHeader('Content-Language');
            response.removeHeader('Content-Length');
            response.removeHeader('Content-Range');
            response.removeHeader('Content-Type');
            response.status(304);
            return response.end();
        }

        const contentType = mime.contentType(ext);
        if (contentType && !response.getHeader('Content-Type')) {
            response.setHeader('Content-Type', contentType);
        }
        response.setHeader('Content-Encoding', cached.encoding);
        response.setHeader('Content-Length', String(cached.buffer.byteLength));
        if (request.method === 'HEAD') {
            return response.end();
        }

        return response.end(cached.buffer);
    };
}

/**
 * Keeps generic response compression away from live streams and no-transform responses.
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @returns {boolean}
 */
export function shouldCompressResponse(request, response) {
    const contentType = getHeaderValue(response, 'Content-Type').toLowerCase();
    if (contentType.split(';', 1)[0].trim() === 'text/event-stream') {
        return false;
    }

    if (hasCacheDirective(response, 'no-transform')) {
        return false;
    }

    return compression.filter(request, response);
}

/**
 * Wraps a compression middleware so that a client that ranks zstd above brotli and gzip gets native zstd.
 * Every other client goes to the fallback, which is the `compression` package.
 * @param {import('express').RequestHandler} fallbackMiddleware Middleware for every other client
 * @param {object} [options]
 * @param {number} [options.threshold] Minimum payload byte length to compress
 * @param {number} [options.level] zstd compression level
 * @param {((level: number) => import('node:stream').Transform) | null} [options.createStream] Optional streaming compressor override
 * @param {(input: Buffer, level?: number) => Promise<Buffer>} [options.compressBuffer] Optional async buffer compressor override
 * @returns {import('express').RequestHandler}
 */
export function createZstdResponseMiddleware(fallbackMiddleware, {
    threshold = DEFAULT_COMPRESSION_THRESHOLD_BYTES,
    level = DEFAULT_ZSTD_LEVEL,
    createStream = typeof zlib.createZstdCompress === 'function' ? createZstdStream : null,
    compressBuffer = compressZstdBuffer,
} = {}) {
    return function responseCompressionMiddleware(request, response, next) {
        if (request.method === 'HEAD' || negotiateCompressionEncoding(request.headers?.['accept-encoding']) !== 'zstd') {
            return fallbackMiddleware(request, response, next);
        }

        const origWrite = response.write;
        const origEnd = response.end;
        const origWriteHead = response.writeHead;
        const origFlush = response.flush;

        let decided = false;
        let passthrough = false;
        let zstdStream = null;
        let bufferedChunks = null;
        let endRequested = false;
        let streamEnded = false;
        let upstreamWaitingForDrain = false;
        let downstreamPaused = false;
        let emittingUpstreamDrain = false;

        const canCompress = (sizeHint, isFinalSingleShot) => {
            if (response.headersSent || response.destroyed || response.writableEnded) {
                return false;
            }
            if (response.statusCode < 200 || response.statusCode === 204 || response.statusCode === 304) {
                return false;
            }
            if (getHeaderValue(response, 'Content-Encoding')) {
                return false;
            }
            if (!shouldCompressResponse(request, response)) {
                return false;
            }
            const declaredLength = parseContentLength(response);
            if (isFinalSingleShot) {
                const effectiveSize = sizeHint ?? declaredLength ?? 0;
                if (effectiveSize < threshold) {
                    return false;
                }
            } else if (declaredLength !== null && declaredLength < threshold) {
                return false;
            }
            return true;
        };

        const cleanupStream = () => {
            if (zstdStream && !streamEnded) {
                streamEnded = true;
                zstdStream.destroy();
            }
        };

        // Once Content-Encoding: zstd headers are on the wire, ending normally writes a clean chunked EOF
        // and delivers a truncated or corrupt payload; destroying the socket signals premature truncation.
        const abortResponse = () => {
            if (response.socket && !response.socket.destroyed) {
                response.socket.destroy();
            }
            if (!response.destroyed) {
                response.destroy();
            }
        };

        const initStreamingZstd = () => {
            if (typeof createStream === 'function') {
                let stream;
                try {
                    stream = createStream(level);
                } catch {
                    passthrough = true;
                    return;
                }
                appendVaryAcceptEncoding(response);
                response.removeHeader('Content-Length');
                response.setHeader('Content-Encoding', 'zstd');
                zstdStream = stream;
                zstdStream.on('data', compressedChunk => {
                    if (streamEnded || response.destroyed || response.writableEnded) {
                        return;
                    }
                    if (origWrite.call(response, compressedChunk) === false) {
                        downstreamPaused = true;
                        zstdStream.pause();
                    }
                });
                zstdStream.on('drain', () => {
                    if (!upstreamWaitingForDrain || streamEnded || response.destroyed) {
                        return;
                    }
                    upstreamWaitingForDrain = false;
                    emittingUpstreamDrain = true;
                    try {
                        response.emit('drain');
                    } finally {
                        emittingUpstreamDrain = false;
                    }
                });
                zstdStream.on('end', () => {
                    if (streamEnded || response.destroyed || response.writableEnded) {
                        return;
                    }
                    streamEnded = true;
                    origEnd.call(response);
                });
                zstdStream.on('error', () => {
                    if (streamEnded) {
                        return;
                    }
                    streamEnded = true;
                    if (!zstdStream.destroyed) {
                        zstdStream.destroy();
                    }
                    if (response.destroyed || response.writableEnded) {
                        return;
                    }
                    if (response.headersSent) {
                        abortResponse();
                        return;
                    }
                    response.removeHeader('Content-Encoding');
                    response.removeHeader('Content-Length');
                    response.removeHeader('ETag');
                    response.removeHeader('Last-Modified');
                    response.setHeader('Cache-Control', 'no-store');
                    response.statusCode = 500;
                    origEnd.call(response);
                });
                response.on('drain', () => {
                    if (emittingUpstreamDrain || !downstreamPaused || streamEnded || response.destroyed) {
                        return;
                    }
                    downstreamPaused = false;
                    zstdStream?.resume();
                });
                response.on('close', cleanupStream);
            } else {
                appendVaryAcceptEncoding(response);
                response.removeHeader('Content-Length');
                response.setHeader('Content-Encoding', 'zstd');
                bufferedChunks = [];
            }
        };

        response.writeHead = function zstdWriteHead(statusCode, reasonPhrase, headers) {
            if (response.destroyed || response.writableEnded) {
                return this;
            }

            let headerArg = headers;
            let reasonArg = reasonPhrase;
            if (reasonPhrase && typeof reasonPhrase === 'object') {
                headerArg = reasonPhrase;
                reasonArg = undefined;
            }

            if (headerArg && typeof headerArg === 'object') {
                if (Array.isArray(headerArg)) {
                    for (let i = 0; i + 1 < headerArg.length; i += 2) {
                        response.setHeader(headerArg[i], headerArg[i + 1]);
                    }
                } else {
                    for (const [key, value] of Object.entries(headerArg)) {
                        if (value !== undefined) {
                            response.setHeader(key, value);
                        }
                    }
                }
            }

            response.statusCode = statusCode;

            if (!decided) {
                decided = true;
                if (canCompress(null, false)) {
                    initStreamingZstd();
                } else {
                    passthrough = true;
                }
            }

            if (!passthrough) {
                response.removeHeader('Content-Length');
            }

            if (reasonArg !== undefined) {
                return origWriteHead.call(this, statusCode, reasonArg);
            }
            return origWriteHead.call(this, statusCode);
        };

        response.write = function zstdWrite(chunk, encoding, callback) {
            if (!decided) {
                decided = true;
                const chunkLen = chunk ? toBuffer(chunk, encoding).length : 0;
                if (canCompress(chunkLen, false)) {
                    initStreamingZstd();
                } else {
                    passthrough = true;
                }
            }

            if (passthrough) {
                return origWrite.call(this, chunk, encoding, callback);
            }

            if (endRequested || streamEnded || response.destroyed || response.writableEnded) {
                const cb = typeof encoding === 'function' ? encoding : callback;
                if (typeof cb === 'function') {
                    cb(null);
                }
                return false;
            }

            if (zstdStream) {
                const canContinue = zstdStream.write(chunk, encoding, callback);
                if (!canContinue) {
                    upstreamWaitingForDrain = true;
                }
                return canContinue;
            }

            if (!bufferedChunks) {
                const cb = typeof encoding === 'function' ? encoding : callback;
                if (typeof cb === 'function') {
                    cb(null);
                }
                return false;
            }

            if (chunk) {
                bufferedChunks.push(toBuffer(chunk, encoding));
            }
            if (typeof encoding === 'function') {
                encoding();
            } else if (typeof callback === 'function') {
                callback();
            }
            return true;
        };

        response.end = function zstdEnd(chunk, encoding, callback) {
            let actualChunk = chunk;
            let actualEncoding = encoding;
            let actualCallback = callback;
            if (typeof actualChunk === 'function') {
                actualCallback = actualChunk;
                actualChunk = undefined;
                actualEncoding = undefined;
            } else if (typeof actualEncoding === 'function') {
                actualCallback = actualEncoding;
                actualEncoding = undefined;
            }

            // Single-shot fast path (res.json / res.send) using native async zstdCompress.
            if (!decided) {
                decided = true;
                const payload = actualChunk !== undefined && actualChunk !== null
                    ? toBuffer(actualChunk, actualEncoding)
                    : Buffer.alloc(0);

                if (payload.length === 0 || !canCompress(payload.length, true)) {
                    passthrough = true;
                    return origEnd.call(this, chunk, encoding, callback);
                }

                endRequested = true;
                appendVaryAcceptEncoding(response);
                response.removeHeader('Content-Length');
                response.setHeader('Content-Encoding', 'zstd');

                Promise.resolve()
                    .then(() => compressBuffer(payload, level))
                    .then(compressed => {
                        if (response.destroyed || response.writableEnded) {
                            actualCallback?.();
                            return;
                        }
                        origWrite.call(this, compressed);
                        origEnd.call(this, actualCallback);
                    })
                    .catch(() => {
                        if (response.destroyed || response.writableEnded) {
                            actualCallback?.();
                            return;
                        }
                        if (response.headersSent) {
                            abortResponse();
                            actualCallback?.();
                            return;
                        }
                        response.removeHeader('Content-Encoding');
                        response.removeHeader('Content-Length');
                        origEnd.call(this, payload, actualCallback);
                    });
                return this;
            }

            if (passthrough) {
                return origEnd.call(this, chunk, encoding, callback);
            }

            if (endRequested || streamEnded || response.destroyed || response.writableEnded) {
                actualCallback?.();
                return this;
            }

            endRequested = true;

            if (zstdStream) {
                if (actualCallback) {
                    response.once('finish', actualCallback);
                }
                if (actualChunk !== undefined && actualChunk !== null) {
                    zstdStream.end(actualChunk, actualEncoding);
                } else {
                    zstdStream.end();
                }
                return this;
            }

            if (!bufferedChunks) {
                actualCallback?.();
                return this;
            }

            if (actualChunk !== undefined && actualChunk !== null) {
                bufferedChunks.push(toBuffer(actualChunk, actualEncoding));
            }
            const combined = Buffer.concat(bufferedChunks);
            bufferedChunks = null;
            Promise.resolve()
                .then(() => compressBuffer(combined, level))
                .then(compressed => {
                    if (response.destroyed || response.writableEnded) {
                        actualCallback?.();
                        return;
                    }
                    origWrite.call(this, compressed);
                    origEnd.call(this, actualCallback);
                })
                .catch(() => {
                    if (response.destroyed || response.writableEnded) {
                        actualCallback?.();
                        return;
                    }
                    if (response.headersSent) {
                        abortResponse();
                        actualCallback?.();
                        return;
                    }
                    response.removeHeader('Content-Encoding');
                    response.removeHeader('Content-Length');
                    // The cast avoids TypeScript's pick of the (chunk, encoding, callback) overload for `.call`.
                    /** @type {Function} */ (origEnd).call(this, combined, actualCallback);
                });
            return this;
        };

        response.flush = function zstdFlush() {
            if (endRequested || streamEnded || response.destroyed || response.writableEnded) {
                return;
            }
            if (zstdStream && typeof zstdStream.flush === 'function') {
                zstdStream.flush();
                return;
            }
            if (typeof origFlush === 'function') {
                origFlush.call(this);
            }
        };

        return next();
    };
}

/**
 * Creates dynamic response compression middleware with a direct-loopback bypass and a
 * 2048-byte threshold. Gzip level and Brotli quality stay at the `compression` package
 * defaults on every runtime, so remote clients receive the same bytes as before.
 * A client that ranks zstd above brotli and gzip gets native zstd; no other client does.
 * @param {object} [options]
 * @param {unknown} [options.loopbackBypass] Override `performance.compression.loopbackBypass`
 * @param {number} [options.threshold] Minimum payload byte length to compress
 * @param {number} [options.zstdLevel] zstd compression level for clients that rank zstd first
 * @param {NodeJS.ProcessEnv} [options.env] Environment variables
 * @returns {import('express').RequestHandler}
 */
export default function getResponseCompressionMiddleware({
    loopbackBypass,
    threshold = DEFAULT_COMPRESSION_THRESHOLD_BYTES,
    zstdLevel = DEFAULT_ZSTD_LEVEL,
    env = process.env,
} = {}) {
    const dynamicCompression = createZstdResponseMiddleware(
        compression({
            filter: shouldCompressResponse,
            threshold,
        }),
        { threshold, level: zstdLevel },
    );

    return function responseCompressionMiddleware(request, response, next) {
        if (shouldBypassLoopbackCompression(request, { loopbackBypass, env })) {
            return next();
        }

        if (request.method === 'GET') {
            attachStaticCompressionCapture(request, response);
        }

        return dynamicCompression(request, response, next);
    };
}
