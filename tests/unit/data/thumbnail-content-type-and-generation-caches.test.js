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
import { createImageChunks, encodePng } from '../../support/util/card-corpus.js';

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
const {
    THUMBNAIL_CACHE_CONTROL,
    THUMBNAIL_REVALIDATE_CACHE_CONTROL,
    generateThumbnail,
    getThumbnailMobileRuntimeSettings,
    getThumbnailRuntimeSettings,
    invalidateThumbnail,
    publicRouter: thumbnailsRouter,
    setThumbnailMobileRuntimeSettings,
    setThumbnailRuntimeSettings,
} = await import('../../../src/endpoints/thumbnails.js');
const {
    getThumbnailDimensions,
    getThumbnailMobileDimensions,
    setThumbnailDimensions,
    setThumbnailMobileDimensions,
} = await import('../../../src/endpoints/image-metadata.js');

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

const originalThumbnailSettings = getThumbnailRuntimeSettings();
const originalMobileThumbnailSettings = getThumbnailMobileRuntimeSettings();
const originalThumbnailDimensions = getThumbnailDimensions();
const originalMobileThumbnailDimensions = getThumbnailMobileDimensions();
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

// Valid 8x8 static PNG.
const STATIC_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAABlBMVEX///+/v7+jQ3Y5AAAADklEQVQI12P4AIX8EAgALgAD/aNpbtEAAAAASUVORK5CYII=',
    'base64',
);
// Minimal JPEG signature header for content-type sniffing tests.
const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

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
        app.use('/thumbnail', thumbnailsRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        global.fetch = fetchWithFileSupport;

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
        global.fetch = nativeFetch;
        setThumbnailRuntimeSettings(originalThumbnailSettings);
        setThumbnailMobileRuntimeSettings(originalMobileThumbnailSettings);
        setThumbnailDimensions(originalThumbnailDimensions);
        setThumbnailMobileDimensions(originalMobileThumbnailDimensions);
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    describe('thumbnails.js', () => {
        test('caches sniffed content-type by (path, ctimeMs, size) and invalidates when rewritten', async () => {
            const file = 'avatar.png';
            const originalPath = path.join(directories.characters, file);
            const cachedPath = path.join(directories.thumbnailsAvatar, file);
            fs.writeFileSync(originalPath, STATIC_PNG);
            fs.writeFileSync(cachedPath, STATIC_PNG);

            const openSpy = jest.spyOn(fs.promises, 'open');

            const first = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}`);
            expect(first.status).toBe(200);
            expect(first.headers.get('content-type')).toMatch(/^image\/png\b/);
            expect(openSpy).toHaveBeenCalledTimes(1);

            const second = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}`);
            expect(second.status).toBe(200);
            expect(second.headers.get('content-type')).toMatch(/^image\/png\b/);
            expect(openSpy).toHaveBeenCalledTimes(1);

            // Overwrite cached thumbnail with JPEG bytes (different size & ctimeMs).
            fs.writeFileSync(cachedPath, FAKE_JPEG);
            const third = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}`);
            expect(third.status).toBe(200);
            expect(third.headers.get('content-type')).toMatch(/^image\/jpeg\b/);
            expect(openSpy).toHaveBeenCalledTimes(2);
        });

        test('sets private Cache-Control: max-age=86400 only with ?t= outside Firefox, private no-cache for unversioned non-Firefox, and keeps Firefox no-store with and without ?t=', async () => {
            const file = 'cached.png';
            fs.writeFileSync(path.join(directories.characters, file), STATIC_PNG);
            fs.writeFileSync(path.join(directories.thumbnailsAvatar, file), STATIC_PNG);

            const chromiumNoBust = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}`, {
                headers: { 'User-Agent': 'Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36' },
            });
            expect(chromiumNoBust.status).toBe(200);
            expect(chromiumNoBust.headers.get('cache-control')).toBe(THUMBNAIL_REVALIDATE_CACHE_CONTROL);
            expect(chromiumNoBust.headers.get('cache-control')).not.toContain('public');

            const chromiumWithBust = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}&t=1700000000000`, {
                headers: { 'User-Agent': 'Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36' },
            });
            expect(chromiumWithBust.status).toBe(200);
            expect(chromiumWithBust.headers.get('cache-control')).toBe(THUMBNAIL_CACHE_CONTROL);
            expect(chromiumWithBust.headers.get('cache-control')).not.toContain('public');

            const firefoxNoBust = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0' },
            });
            expect(firefoxNoBust.status).toBe(200);
            expect(firefoxNoBust.headers.get('cache-control')).toBe('must-understand, no-store');

            const firefoxWithBust = await fetch(`${baseUrl}/thumbnail?type=avatar&file=${file}&t=1700000000000`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0' },
            });
            expect(firefoxWithBust.status).toBe(200);
            expect(firefoxWithBust.headers.get('cache-control')).toBe('must-understand, no-store');
        });

        test('deduplicates concurrent thumbnail generation and reads original PNG only once', async () => {
            const file = 'concurrent.png';
            const originalPath = path.join(directories.backgrounds, file);
            fs.writeFileSync(originalPath, STATIC_PNG);
            setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
            setThumbnailDimensions({ ...originalThumbnailDimensions, bg: [4, 4] });

            const readFileSpy = jest.spyOn(fs.promises, 'readFile');
            const results = await Promise.all([
                generateThumbnail(directories, 'bg', file, false, null, 'desktop'),
                generateThumbnail(directories, 'bg', file, false, null, 'desktop'),
                generateThumbnail(directories, 'bg', file, false, null, 'desktop'),
                generateThumbnail(directories, 'bg', file, false, null, 'desktop'),
            ]);

            const expectedPath = path.join(directories.thumbnailsBg, file);
            for (const result of results) {
                expect(result.path).toBe(expectedPath);
                expect(result.aspectRatio).toBe(1);
            }
            expect(fs.existsSync(expectedPath)).toBe(true);
            // In-flight deduplication ensures all 4 concurrent callers share 1 file read, decode, and write.
            const originalReads = readFileSpy.mock.calls.filter(([p]) => p === originalPath);
            expect(originalReads).toHaveLength(1);

            // Single uncached generation must read the PNG exactly once (no double read between APNG check and Jimp).
            readFileSpy.mockClear();
            const singleFile = 'single.png';
            const singleOriginalPath = path.join(directories.backgrounds, singleFile);
            fs.writeFileSync(singleOriginalPath, STATIC_PNG);
            const singleResult = await generateThumbnail(directories, 'bg', singleFile, false, null, 'desktop');
            expect(singleResult.path).toBe(path.join(directories.thumbnailsBg, singleFile));
            const singleReads = readFileSpy.mock.calls.filter(([p]) => p === singleOriginalPath);
            expect(singleReads).toHaveLength(1);
        });

        test('forceGenerate does not reuse a stale in-flight generation when the original is replaced mid-flight', async () => {
            const file = 'replaced.png';
            const originalPath = path.join(directories.backgrounds, file);
            const expectedThumbPath = path.join(directories.thumbnailsBg, file);
            // 8x8 square (aspectRatio = 1) vs 4x2 wide (aspectRatio = 2).
            const widePng = encodePng([
                ...Object.values(createImageChunks({ width: 4, height: 2 })),
            ]);
            fs.writeFileSync(originalPath, STATIC_PNG);
            setThumbnailRuntimeSettings({ enabled: true, format: 'png', quality: 100 });
            setThumbnailDimensions({ ...originalThumbnailDimensions, bg: [8, 8] });

            /** @type {(value?: unknown) => void} */
            let releaseFirstRead = () => {};
            /** @type {(value?: unknown) => void} */
            let firstReadStarted = () => {};
            const firstReadEntered = new Promise(resolve => { firstReadStarted = resolve; });
            const origReadFile = fs.promises.readFile.bind(fs.promises);
            let interceptedFirst = false;

            jest.spyOn(fs.promises, 'readFile').mockImplementation(async (...args) => {
                if (!interceptedFirst && args[0] === originalPath) {
                    interceptedFirst = true;
                    const staleBytes = await origReadFile(...args);
                    firstReadStarted();
                    await new Promise(resolve => { releaseFirstRead = resolve; });
                    return staleBytes;
                }
                return origReadFile(...args);
            });

            const stalePromise = generateThumbnail(directories, 'bg', file, false, null, 'desktop');
            await firstReadEntered;

            // Replace original with wide 4x2 PNG and trigger invalidation + forced regeneration while stale run is paused.
            fs.writeFileSync(originalPath, widePng);
            invalidateThumbnail(directories, 'bg', file);
            const forcedPromise = generateThumbnail(directories, 'bg', file, true, null, 'desktop');

            releaseFirstRead();
            const [staleResult, forcedResult] = await Promise.all([stalePromise, forcedPromise]);

            expect(staleResult.path).toBeNull();
            expect(forcedResult.path).toBe(expectedThumbPath);
            expect(forcedResult.aspectRatio).toBe(2);
            expect(fs.existsSync(expectedThumbPath)).toBe(true);
        });
    });
});
