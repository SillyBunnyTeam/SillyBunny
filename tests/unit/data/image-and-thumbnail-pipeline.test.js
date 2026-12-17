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
import { imageSize } from 'image-size';

import { setConfigFilePath } from '../../../src/util.js';
import { Jimp, JimpMime } from '../../../src/jimp.js';
import { MAX_SAFE_COVER_DIMENSION, MAX_SAFE_COVER_PIXELS, safeCover } from '../../../src/jimp-safe.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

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

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('Image & Thumbnail Pipeline Modernization', () => {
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
