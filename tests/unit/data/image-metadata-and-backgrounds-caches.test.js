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
    getThumbnailMobileRuntimeSettings,
    getThumbnailRuntimeSettings,
    setThumbnailMobileRuntimeSettings,
    setThumbnailRuntimeSettings,
} = await import('../../../src/endpoints/thumbnails.js');
const {
    ensureAddedTimestamps,
    getThumbnailDimensions,
    getThumbnailMobileDimensions,
    isAnimatedImageHeader,
    queueMetadataGeneration,
    readIsAnimatedFromHeader,
    readMetadataIndex,
    readMetadataIndexCached,
    getThumbnailResolution,
    setThumbnailDimensions,
    setThumbnailMobileDimensions,
    writeMetadataIndex,
} = await import('../../../src/endpoints/image-metadata.js');
const { router: backgroundsRouter } = await import('../../../src/endpoints/backgrounds.js');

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
// Minimal APNG buffer (PNG signature + IHDR + acTL chunk inside first 200 bytes).
const FAKE_APNG = Buffer.concat([
    STATIC_PNG.subarray(0, 33),
    Buffer.from([0x00, 0x00, 0x00, 0x08]),
    Buffer.from('acTL', 'ascii'),
    Buffer.alloc(12),
]);
// Minimal GIF89a header.
const FAKE_GIF89A = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'latin1');
// Minimal static WebP and animated WebP headers.
const FAKE_STATIC_WEBP = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x1a, 0x00, 0x00, 0x00]),
    Buffer.from('WEBPVP8 ', 'ascii'),
    Buffer.alloc(16),
]);
const FAKE_ANIMATED_WEBP = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x28, 0x00, 0x00, 0x00]),
    Buffer.from('WEBPVP8X', 'ascii'),
    Buffer.alloc(14),
    Buffer.from('ANIM', 'ascii'),
    Buffer.alloc(10),
]);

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
        app.use('/api/backgrounds', backgroundsRouter);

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
        // Drain any background metadata generation queued by /api/backgrounds/all before deleting tempRoot.
        await queueMetadataGeneration(tempRoot, [], 'bg');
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

    describe('image-metadata.js and backgrounds.js', () => {
        test('caches image-metadata.json by file stamp and invalidates on write or disk edit', async () => {
            const initial = { version: 1, images: { 'backgrounds/a.png': { isAnimated: false, folderIds: [] } }, folders: [] };
            await writeMetadataIndex(tempRoot, initial);
            await letFilesSettle();

            const parseSpy = jest.spyOn(JSON, 'parse');

            const cached1 = await readMetadataIndexCached(tempRoot);
            const cached2 = await readMetadataIndexCached(tempRoot);
            expect(cached1).toBe(cached2);
            expect(parseSpy).toHaveBeenCalledTimes(1);

            // readMetadataIndex returns a clone so mutations do not pollute the cache.
            const cloned = await readMetadataIndex(tempRoot);
            cloned.folders.push({ id: 'mutated', name: 'Mutated', thumbnailFile: '' });
            expect((await readMetadataIndexCached(tempRoot)).folders).toEqual([]);
            expect(parseSpy).toHaveBeenCalledTimes(1);

            // Updating via writeMetadataIndex invalidates cache.
            const updated = { version: 1, images: initial.images, folders: [{ id: 'f1', name: 'Nature', thumbnailFile: '' }] };
            await writeMetadataIndex(tempRoot, updated);
            const cached3 = await readMetadataIndexCached(tempRoot);
            expect(cached3.folders).toEqual([{ id: 'f1', name: 'Nature', thumbnailFile: '' }]);
            expect(parseSpy).toHaveBeenCalledTimes(2);

            // External disk edit with different content invalidates cache too.
            const indexPath = path.join(tempRoot, 'image-metadata.json');
            fs.writeFileSync(indexPath, JSON.stringify({ version: 1, images: {}, folders: [{ id: 'ext', name: 'External', thumbnailFile: '' }] }));
            const cached4 = await readMetadataIndexCached(tempRoot);
            expect(cached4.folders).toEqual([{ id: 'ext', name: 'External', thumbnailFile: '' }]);
            expect(parseSpy).toHaveBeenCalledTimes(3);
        });

        describe('the added time that the Newest and Oldest sort reads', () => {
            const postBackgrounds = () => fetch(`${baseUrl}/api/backgrounds/all`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            const addedTimestampOf = file => {
                const stats = fs.statSync(path.join(directories.backgrounds, file));
                return Math.floor(stats.birthtimeMs || stats.mtimeMs);
            };

            test('is in the index when the list is answered, for files that have no metadata yet', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);
                fs.writeFileSync(path.join(directories.backgrounds, 'second.png'), STATIC_PNG);

                const response = await postBackgrounds();
                expect(response.status).toBe(200);

                // The queue has not been drained here: this is what the client's next request sees.
                const { images } = await readMetadataIndexCached(tempRoot);
                expect(images['backgrounds/first.png'].addedTimestamp).toBe(addedTimestampOf('first.png'));
                expect(images['backgrounds/second.png'].addedTimestamp).toBe(addedTimestampOf('second.png'));
            });

            test('leaves the hash and the dominant color to the queue, which keeps the time', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);

                await postBackgrounds();
                await queueMetadataGeneration(tempRoot, [], 'bg');

                const entry = (await readMetadataIndexCached(tempRoot)).images['backgrounds/first.png'];
                expect(typeof entry.hash).toBe('string');
                expect(typeof entry.dominantColor).toBe('string');
                expect(entry.addedTimestamp).toBe(addedTimestampOf('first.png'));
            });

            test('is added to a folder stub without losing its folders, and a complete entry is not touched', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'stub.png'), STATIC_PNG);
                fs.writeFileSync(path.join(directories.backgrounds, 'known.png'), STATIC_PNG);
                const knownMtime = fs.statSync(path.join(directories.backgrounds, 'known.png')).mtimeMs;
                await writeMetadataIndex(tempRoot, {
                    version: 1,
                    folders: [{ id: 'f1', name: 'Nature', thumbnailFile: '' }],
                    images: {
                        'backgrounds/stub.png': { folderIds: ['f1'] },
                        'backgrounds/known.png': {
                            hash: 'h', aspectRatio: 1, isAnimated: false, dominantColor: '#101010', folderIds: [],
                            addedTimestamp: 12345, mtime: knownMtime, thumbnailResolution: getThumbnailResolution('bg'),
                        },
                    },
                });

                await postBackgrounds();

                const { images } = await readMetadataIndexCached(tempRoot);
                expect(images['backgrounds/stub.png'].folderIds).toEqual(['f1']);
                expect(images['backgrounds/stub.png'].addedTimestamp).toBe(addedTimestampOf('stub.png'));
                expect(images['backgrounds/known.png'].addedTimestamp).toBe(12345);
                expect(images['backgrounds/known.png'].dominantColor).toBe('#101010');
            });

            test('does not write the index again for files that already have a time', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);
                await postBackgrounds();
                await queueMetadataGeneration(tempRoot, [], 'bg');

                const indexPath = path.join(tempRoot, 'image-metadata.json');
                const before = fs.statSync(indexPath, { bigint: true });
                await postBackgrounds();
                await queueMetadataGeneration(tempRoot, [], 'bg');
                const after = fs.statSync(indexPath, { bigint: true });

                expect(after.mtimeNs).toBe(before.mtimeNs);
                expect(after.ino).toBe(before.ino);
            });

            test('ensureAddedTimestamps skips a path whose file is missing and keeps going', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);

                await ensureAddedTimestamps(tempRoot, ['backgrounds/gone.png', 'backgrounds/first.png']);

                const { images } = await readMetadataIndexCached(tempRoot);
                expect(images['backgrounds/gone.png']).toBeUndefined();
                expect(images['backgrounds/first.png'].addedTimestamp).toBe(addedTimestampOf('first.png'));
            });

            test('POST /api/backgrounds/all still returns 200 and background flags when writing image-metadata.json fails', async () => {
                fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);
                fs.writeFileSync(path.join(directories.backgrounds, 'loop.gif'), FAKE_GIF89A);
                // Replace image-metadata.json with a directory so writeFileAtomic fails across Windows and POSIX without relying on chmod.
                const indexPath = path.join(tempRoot, 'image-metadata.json');
                fs.mkdirSync(indexPath, { recursive: true });
                const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => { });

                try {
                    const response = await postBackgrounds();
                    expect(response.status).toBe(200);
                    const payload = await response.json();
                    expect(payload.images).toEqual([
                        { filename: 'first.png', isAnimated: false, mediaType: 'image' },
                        { filename: 'loop.gif', isAnimated: true, mediaType: 'image' },
                    ]);
                    expect(warnSpy).toHaveBeenCalledWith(
                        '[Backgrounds] Failed to persist background added timestamps:',
                        expect.anything(),
                    );
                } finally {
                    await queueMetadataGeneration(tempRoot, [], 'bg');
                    warnSpy.mockRestore();
                    fs.rmSync(indexPath, { recursive: true, force: true });
                }
            });
        });

        test('POST /api/backgrounds/all logs the failed index write once, skips the queue while it keeps failing, and recovers after a write succeeds', async () => {
            const postBackgrounds = () => fetch(`${baseUrl}/api/backgrounds/all`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            fs.writeFileSync(path.join(directories.backgrounds, 'first.png'), STATIC_PNG);
            const indexPath = path.join(tempRoot, 'image-metadata.json');
            // A directory in place of the index fails the write on POSIX and on Windows without relying on chmod.
            fs.mkdirSync(indexPath, { recursive: true });
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => { });
            const persistWarnings = () => warnSpy.mock.calls.filter(([message]) => String(message).startsWith('[Backgrounds] Failed to persist'));
            const queueWarnings = () => warnSpy.mock.calls.filter(([message]) => String(message).startsWith('[ImageMetadata]'));

            try {
                for (let i = 0; i < 3; i++) {
                    expect((await postBackgrounds()).status).toBe(200);
                    await queueMetadataGeneration(tempRoot, [], 'bg');
                }
                expect(persistWarnings()).toHaveLength(1);
                // The queue would decode the image and fail to save its result, so it must not run.
                expect(queueWarnings()).toHaveLength(0);

                fs.rmSync(indexPath, { recursive: true, force: true });
                expect((await postBackgrounds()).status).toBe(200);
                await queueMetadataGeneration(tempRoot, [], 'bg');
                const entry = (await readMetadataIndexCached(tempRoot)).images['backgrounds/first.png'];
                expect(typeof entry.addedTimestamp).toBe('number');
                expect(typeof entry.hash).toBe('string');
                expect(persistWarnings()).toHaveLength(1);

                // A later failure is a new failure state, so it is logged again.
                fs.rmSync(indexPath);
                fs.mkdirSync(indexPath);
                fs.writeFileSync(path.join(directories.backgrounds, 'second.png'), STATIC_PNG);
                expect((await postBackgrounds()).status).toBe(200);
                await queueMetadataGeneration(tempRoot, [], 'bg');
                expect(persistWarnings()).toHaveLength(2);
            } finally {
                warnSpy.mockRestore();
                fs.rmSync(indexPath, { recursive: true, force: true });
            }
        });

        test('detects APNG, GIF, animated WebP, and static formats from header bytes alone', async () => {
            expect(isAnimatedImageHeader(STATIC_PNG)).toBe(false);
            expect(isAnimatedImageHeader(FAKE_APNG)).toBe(true);
            expect(isAnimatedImageHeader(FAKE_GIF89A)).toBe(true);
            expect(isAnimatedImageHeader(Buffer.from('GIF87a\x01\x00\x01\x00', 'latin1'))).toBe(true);
            expect(isAnimatedImageHeader(FAKE_STATIC_WEBP)).toBe(false);
            expect(isAnimatedImageHeader(FAKE_ANIMATED_WEBP)).toBe(true);
            expect(isAnimatedImageHeader(FAKE_JPEG)).toBe(false);

            const apngPath = path.join(directories.backgrounds, 'anim.png');
            const staticPath = path.join(directories.backgrounds, 'static.png');
            const gifPath = path.join(directories.backgrounds, 'loop.gif');
            const webpStaticPath = path.join(directories.backgrounds, 'still.webp');
            const webpAnimPath = path.join(directories.backgrounds, 'motion.webp');
            const videoPath = path.join(directories.backgrounds, 'clip.webm');
            fs.writeFileSync(apngPath, FAKE_APNG);
            fs.writeFileSync(staticPath, STATIC_PNG);
            fs.writeFileSync(gifPath, FAKE_GIF89A);
            fs.writeFileSync(webpStaticPath, FAKE_STATIC_WEBP);
            fs.writeFileSync(webpAnimPath, FAKE_ANIMATED_WEBP);
            fs.writeFileSync(videoPath, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));

            expect(await readIsAnimatedFromHeader(apngPath)).toBe(true);
            expect(await readIsAnimatedFromHeader(staticPath)).toBe(false);
            expect(await readIsAnimatedFromHeader(gifPath)).toBe(true);
            expect(await readIsAnimatedFromHeader(webpStaticPath)).toBe(false);
            expect(await readIsAnimatedFromHeader(webpAnimPath)).toBe(true);

            // POST /api/backgrounds/all classifies every file from headers without waiting for Jimp decode.
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const response = await fetch(`${baseUrl}/api/backgrounds/all`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(response.status).toBe(200);
            const { images } = await response.json();
            const byName = Object.fromEntries(images.map(item => [item.filename, item]));
            expect(byName['anim.png']).toEqual({ filename: 'anim.png', isAnimated: true, mediaType: 'image' });
            expect(byName['static.png']).toEqual({ filename: 'static.png', isAnimated: false, mediaType: 'image' });
            expect(byName['loop.gif']).toEqual({ filename: 'loop.gif', isAnimated: true, mediaType: 'image' });
            expect(byName['still.webp']).toEqual({ filename: 'still.webp', isAnimated: false, mediaType: 'image' });
            expect(byName['motion.webp']).toEqual({ filename: 'motion.webp', isAnimated: true, mediaType: 'image' });
            expect(byName['clip.webm']).toEqual({ filename: 'clip.webm', isAnimated: true, mediaType: 'video' });
        });
    });
});
