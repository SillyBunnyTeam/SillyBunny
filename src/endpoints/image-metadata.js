/**
 * Generic image metadata service.
 * Provides on-demand metadata generation with file mtime-based caching.
 */

import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs'; // SillyBunny: the background queue checks that its user root is still there
import path from 'node:path';
import crypto from 'node:crypto';
import { imageSize } from 'image-size';
import writeFileAtomic from 'write-file-atomic';
import express from 'express';
import { getConfigValue, isPathUnderParent, uuidv4 } from '../util.js';
import { createFileStamp, isFileStampCurrent } from '../file-stamp.js'; // SillyBunny: the metadata index cache validates against a file stamp
import { lockFileAsync } from '../file-lock.js'; // SillyBunny: writers of the metadata index take its lock
import { withWindowsRenameRetry } from '../import-partial-files.js'; // SillyBunny: on Windows, an open handle on the index, such as an unlocked reader or a scanner, blocks its replacement for a moment

export const METADATA_FILE = 'image-metadata.json';
// SillyBunny: cap intermediate bitmap size before average color sampling to avoid holding 4K RGBA buffers.
export const AVERAGE_COLOR_MAX_DIMENSION = 256;

// SillyBunny: Jimp, its WASM codecs and the resize strategy enum load on the first dominant-color decode, not at server start.
/** @type {Promise<{ Jimp: typeof import('../jimp.js').Jimp, ResizeStrategy: typeof import('@jimp/plugin-resize').ResizeStrategy }>|null} */
let jimpPromise = null;
function loadJimp() {
    jimpPromise ??= Promise.all([import('../jimp.js'), import('@jimp/plugin-resize')])
        .then(([jimpModule, resizeModule]) => ({ Jimp: jimpModule.Jimp, ResizeStrategy: resizeModule.ResizeStrategy }))
        .catch(error => {
            jimpPromise = null;
            throw error;
        });
    return jimpPromise;
}

/**
 * @typedef {Object} ImageMetadata
 * @property {string} [hash] - SHA-256 hash of the image file.
 * @property {number} [aspectRatio] - Aspect ratio (width / height) of the image.
 * @property {boolean} [isAnimated] - Whether the image is animated.
 * @property {string} [dominantColor] - Dominant color in hex format (e.g., '#RRGGBB').
 * @property {string[]} folderIds - Array of virtual folder IDs the image belongs to.
 * @property {number} [addedTimestamp] - Timestamp when the image was added.
 * @property {number} [thumbnailResolution] - Thumbnail resolution (width * height) for cache invalidation.
 * @property {number} [mtime] - File modification time for cache invalidation (internal use).
 */

/**
 * @typedef {Object} MetadataIndex
 * @property {number} version - Metadata version.
 * @property {Object.<string, ImageMetadata>} images - Mapping of relative paths to their metadata.
 * @property {Array<{id: string, name: string, thumbnailFile: string}>} folders - Virtual folders.
 */

/**
 * @typedef {'bg' | 'avatar' | 'persona'} ThumbnailType
 */

const THUMBNAIL_DIMENSION_DEFAULTS = Object.freeze({
    bg: Object.freeze([240, 135]),
    avatar: Object.freeze([864, 1280]),
    persona: Object.freeze([864, 1280]),
});

const THUMBNAIL_MOBILE_DIMENSION_DEFAULTS = Object.freeze({
    bg: Object.freeze([240, 135]),
    avatar: Object.freeze([320, 480]),
    persona: Object.freeze([320, 480]),
});

function normalizeDimensionPair(value, fallback) {
    const fallbackPair = Array.isArray(fallback) ? fallback : THUMBNAIL_DIMENSION_DEFAULTS.avatar;
    const sourcePair = Array.isArray(value) ? value : fallbackPair;
    const width = Math.min(4096, Math.max(1, Math.trunc(Number(sourcePair[0]) || fallbackPair[0])));
    const height = Math.min(4096, Math.max(1, Math.trunc(Number(sourcePair[1]) || fallbackPair[1])));
    return [width, height];
}

/** @type {Record<string, number[]>} */
export const thumbnailDimensions = {
    bg: normalizeDimensionPair(getConfigValue('thumbnails.dimensions.bg', THUMBNAIL_DIMENSION_DEFAULTS.bg), THUMBNAIL_DIMENSION_DEFAULTS.bg),
    avatar: normalizeDimensionPair(getConfigValue('thumbnails.dimensions.avatar', THUMBNAIL_DIMENSION_DEFAULTS.avatar), THUMBNAIL_DIMENSION_DEFAULTS.avatar),
    persona: normalizeDimensionPair(getConfigValue('thumbnails.dimensions.persona', THUMBNAIL_DIMENSION_DEFAULTS.persona), THUMBNAIL_DIMENSION_DEFAULTS.persona),
};

/** @type {Record<string, number[]>} */
export const thumbnailMobileDimensions = {
    bg: normalizeDimensionPair(getConfigValue('thumbnails.mobile.dimensions.bg', THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.bg), THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.bg),
    avatar: normalizeDimensionPair(getConfigValue('thumbnails.mobile.dimensions.avatar', THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.avatar), THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.avatar),
    persona: normalizeDimensionPair(getConfigValue('thumbnails.mobile.dimensions.persona', THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.persona), THUMBNAIL_MOBILE_DIMENSION_DEFAULTS.persona),
};

export function setThumbnailDimensions(nextDimensions = {}) {
    for (const type of Object.keys(THUMBNAIL_DIMENSION_DEFAULTS)) {
        thumbnailDimensions[type] = normalizeDimensionPair(nextDimensions?.[type], THUMBNAIL_DIMENSION_DEFAULTS[type]);
    }
}

export function setThumbnailMobileDimensions(nextDimensions = {}) {
    for (const type of Object.keys(THUMBNAIL_MOBILE_DIMENSION_DEFAULTS)) {
        thumbnailMobileDimensions[type] = normalizeDimensionPair(nextDimensions?.[type], THUMBNAIL_MOBILE_DIMENSION_DEFAULTS[type]);
    }
}

export function getThumbnailDimensions() {
    return {
        bg: [...thumbnailDimensions.bg],
        avatar: [...thumbnailDimensions.avatar],
        persona: [...thumbnailDimensions.persona],
    };
}

export function getThumbnailMobileDimensions() {
    return {
        bg: [...thumbnailMobileDimensions.bg],
        avatar: [...thumbnailMobileDimensions.avatar],
        persona: [...thumbnailMobileDimensions.persona],
    };
}

/**
 * Gets the configured resolution for a given thumbnail type.
 * @param {ThumbnailType} type Thumbnail type
 * @returns {number} Resolution (width * height)
 */
export function getThumbnailResolution(type) {
    const dims = thumbnailDimensions[type];
    if (Array.isArray(dims) && dims.length >= 2) {
        return Number(dims[0]) * Number(dims[1]);
    }
    return 0;
}

/**
 * Gets the configured mobile resolution for a given thumbnail type.
 * @param {ThumbnailType} type Thumbnail type
 * @returns {number} Resolution (width * height)
 */
export function getThumbnailMobileResolution(type) {
    const dims = thumbnailMobileDimensions[type];
    if (Array.isArray(dims) && dims.length >= 2) {
        return Number(dims[0]) * Number(dims[1]);
    }
    return 0;
}

/**
 * Checks if a buffer contains an animated PNG (APNG) by looking for the 'acTL' chunk.
 * @param {Buffer} buffer The file buffer.
 * @returns {boolean}
 */
export function isAnimatedApng(buffer) {
    return buffer.subarray(0, 200).includes('acTL');
}

/**
 * Checks if a WebP buffer is animated by looking for 'ANIM' or 'ANMF' chunks.
 * @param {Buffer} buffer The WebP file buffer (can be full file or header)
 * @returns {boolean} True if the WebP is animated
 */
export function isAnimatedWebP(buffer) {
    const headerBuffer = buffer.length > 200 ? buffer.subarray(0, 200) : buffer;
    return headerBuffer.includes('ANIM') || headerBuffer.includes('ANMF');
}

/** Bytes the animation checks above inspect. */
export const ANIMATION_HEADER_BYTES = 200;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Detects animation from an image's leading bytes, matching generateImageMetadata without decoding.
 * GIFs always count as animated; PNGs and WebPs use the same chunk checks as the full-file path.
 * @param {Buffer} header The first ANIMATION_HEADER_BYTES bytes of the file (or the whole file)
 * @returns {boolean} True if the image is animated
 */
export function isAnimatedImageHeader(header) {
    if (header.length >= 6 && (header.toString('latin1', 0, 6) === 'GIF87a' || header.toString('latin1', 0, 6) === 'GIF89a')) {
        return true;
    }
    if (header.length >= 8 && header.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return isAnimatedApng(header);
    }
    if (header.length >= 12 && header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8, 12) === 'WEBP') {
        return isAnimatedWebP(header);
    }
    return false;
}

/**
 * Reads only the leading bytes of an image file to tell whether it is animated.
 * @param {string} filePath Full path to the image
 * @returns {Promise<boolean>} True if animated; false if static, unreadable or missing
 */
export async function readIsAnimatedFromHeader(filePath) {
    let fileHandle = null;
    try {
        fileHandle = await fs.open(filePath, 'r');
        const header = Buffer.alloc(ANIMATION_HEADER_BYTES);
        const { bytesRead } = await fileHandle.read(header, 0, header.length, 0);
        return isAnimatedImageHeader(header.subarray(0, bytesRead));
    } catch {
        return false;
    } finally {
        await fileHandle?.close();
    }
}

/**
 * Calculate average color using Jimp.
 * Downscales large bitmaps to <= 256px before 1x1 reduction so 4K buffers are released promptly.
 * @param {Buffer} buffer The image buffer.
 * @returns {Promise<string>} The average color as a hex string (e.g., '#RRGGBB').
 */
export async function getAverageColorWithJimp(buffer) {
    try {
        const { Jimp, ResizeStrategy } = await loadJimp();
        const image = await Jimp.read(buffer);
        // SillyBunny: downscale large (>256px) decoded bitmaps first to drop multi-MB RGBA buffers promptly.
        const maxDimension = Math.max(image.bitmap.width, image.bitmap.height);
        if (maxDimension > AVERAGE_COLOR_MAX_DIMENSION) {
            const scale = AVERAGE_COLOR_MAX_DIMENSION / maxDimension;
            image.resize({
                w: Math.max(1, Math.round(image.bitmap.width * scale)),
                h: Math.max(1, Math.round(image.bitmap.height * scale)),
                mode: ResizeStrategy.NEAREST_NEIGHBOR,
            });
        }
        image.resize({ w: 1, h: 1 });

        const colorInt = image.getPixelColor(0, 0);
        const r = (colorInt >> 24) & 255;
        const g = (colorInt >> 16) & 255;
        const b = (colorInt >> 8) & 255;

        const toHex = (c) => c.toString(16).padStart(2, '0');
        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    } catch (error) {
        console.warn('[Jimp] Failed to calculate average color:', error.message);
        return '#808080';
    }
}

/**
 * SillyBunny: gets the time at which a file counts as added: its creation time, or its modification time where the file system has none.
 * @param {import('node:fs').Stats} stats Stats of the file
 * @returns {number} Milliseconds since the epoch
 */
function getAddedTimestamp(stats) {
    return Math.floor(stats.birthtimeMs || stats.mtimeMs);
}

/**
 * Generates metadata for a single image file.
 * @param {string} filePath - The full path to the image file.
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation.
 * @returns {Promise<ImageMetadata>} A metadata object. Throws an error if processing fails.
 */
export async function generateImageMetadata(filePath, type) {
    const buffer = await fs.readFile(filePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const dimensions = imageSize(buffer);

    if (!dimensions || !dimensions.width || !dimensions.height) {
        throw new Error('Could not determine image dimensions.');
    }

    const aspectRatio = dimensions.width / dimensions.height;
    let isAnimated = false;

    switch (dimensions.type) {
        case 'gif':
            isAnimated = true;
            break;
        case 'png':
            isAnimated = isAnimatedApng(buffer);
            break;
        case 'webp':
            isAnimated = isAnimatedWebP(buffer);
            break;
    }

    let dominantColor;
    if (isAnimated) {
        dominantColor = '#808080';
    } else {
        dominantColor = await getAverageColorWithJimp(buffer);
    }

    let addedTimestamp;
    try {
        addedTimestamp = getAddedTimestamp(await fs.stat(filePath));
    } catch {
        addedTimestamp = Date.now();
    }

    return {
        hash,
        aspectRatio: parseFloat(aspectRatio.toFixed(4)),
        isAnimated,
        dominantColor,
        folderIds: [],
        addedTimestamp,
        thumbnailResolution: getThumbnailResolution(type),
    };
}

// SillyBunny: the parsed index is kept per file and reused while its stamp is unchanged and settled,
// so read-only routes skip the disk read and JSON parse. Writers still get their own copy.
/** @type {Map<string, {stamp: import('../file-stamp.js').FileStamp, index: MetadataIndex}>} */
const metadataIndexCache = new Map();

function createEmptyMetadataIndex() {
    return { version: 1, images: {}, folders: [] };
}

/**
 * Reads the metadata index through the in-memory cache. The returned object is shared: never mutate it.
 * @param {string} userDataRoot - Path to the user data directory root
 * @returns {Promise<MetadataIndex>} The shared, read-only metadata index
 */
export async function readMetadataIndexCached(userDataRoot) {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    let stamp;
    try {
        stamp = createFileStamp(await fs.stat(indexPath, { bigint: true }));
    } catch {
        metadataIndexCache.delete(indexPath);
        return createEmptyMetadataIndex();
    }

    const cached = metadataIndexCache.get(indexPath);
    if (cached && isFileStampCurrent(cached.stamp, stamp)) {
        return cached.index;
    }

    try {
        const rawData = await fs.readFile(indexPath, 'utf8');
        const index = JSON.parse(rawData);
        metadataIndexCache.set(indexPath, { stamp, index });
        return index;
    } catch {
        metadataIndexCache.delete(indexPath);
        return createEmptyMetadataIndex();
    }
}

/**
 * Reads the centralized metadata index from the user data root.
 * @param {string} userDataRoot - Path to the user data directory root
 * @returns {Promise<MetadataIndex>} The metadata index, safe for the caller to mutate
 */
export async function readMetadataIndex(userDataRoot) {
    return structuredClone(await readMetadataIndexCached(userDataRoot));
}

/**
 * Writes the centralized metadata index to the user data root.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {MetadataIndex} metadata - The metadata to write
 */
export async function writeMetadataIndex(userDataRoot, metadata) {
    const indexPath = path.join(userDataRoot, METADATA_FILE);
    const jsonString = JSON.stringify(metadata, null, 4);
    metadataIndexCache.delete(indexPath);
    // SillyBunny: on Windows, a read of the index or a scanner can block the rename for a moment.
    // Retry under the index lock, so that the generated batch is not lost.
    await withWindowsRenameRetry(() => writeFileAtomic(indexPath, jsonString, 'utf8'));
    metadataIndexCache.delete(indexPath);
}

const METADATA_LOCK_STALE_MS = 30_000;
const METADATA_LOCK_UPDATE_MS = 10_000;

/**
 * SillyBunny: runs a read, change and write of the metadata index under its lock. Two requests that each read the
 * file, changed their part and wrote it would otherwise lose the change of the one that wrote first. The lock covers
 * the whole read and write, in this process and in another process on the same data folder.
 * @template T
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {() => Promise<T>} callback - Reads, changes and writes the index
 * @returns {Promise<T>}
 */
async function withMetadataIndexLock(userDataRoot, callback) {
    const lockPath = path.join(userDataRoot, `${METADATA_FILE}.lock`);
    // SillyBunny: no `directory`, so a write that was queued while its user was purged fails with ENOENT instead of making the user root again.
    const release = await lockFileAsync({
        filePath: path.join(userDataRoot, METADATA_FILE),
        lockPath,
        queueKey: path.resolve(lockPath),
        stale: METADATA_LOCK_STALE_MS,
        update: METADATA_LOCK_UPDATE_MS,
    });
    try {
        return await callback();
    } finally {
        await release();
    }
}

/**
 * Tells whether cached metadata is still current for a file.
 * @param {ImageMetadata|undefined} cached Cached metadata entry
 * @param {number} currentMtime Current mtime of the file
 * @param {ThumbnailType} type The thumbnail type for resolution calculation
 * @returns {boolean} True if the cached entry can be used as-is
 */
function isMetadataCurrent(cached, currentMtime, type) {
    return Boolean(cached) && cached.mtime === currentMtime && cached.thumbnailResolution === getThumbnailResolution(type);
}

/**
 * Gets metadata for multiple images, generating on-demand as needed.
 * Uses relative paths from the user data root as keys in the centralized index.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string[]} relativePaths - Array of relative paths from userDataRoot
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation.
 * @returns {Promise<{results: Object.<string, ImageMetadata>, generatedCount: number}>} Results map and count of newly generated
 */
export async function getOrGenerateMetadataBatch(userDataRoot, relativePaths, type) {
    /** @type {Object.<string, ImageMetadata>} */
    const results = {};
    const index = await readMetadataIndexCached(userDataRoot);
    /** @type {Map<string, ImageMetadata>} */
    const generated = new Map();

    for (const relativePath of relativePaths) {
        // Normalize the path to use forward slashes for consistent keys
        const posixPath = relativePath.replaceAll(path.sep, path.posix.sep);
        const fullPath = path.join(userDataRoot, relativePath);

        let stats;
        try {
            stats = await fs.stat(fullPath);
        } catch {
            continue; // File doesn't exist, skip
        }

        const currentMtime = stats.mtimeMs;
        const cached = index.images[posixPath];

        // If cached and not modified, use cached unless thumbnail dimensions changed.
        if (isMetadataCurrent(cached, currentMtime, type)) {
            results[relativePath] = cached;
            continue;
        }

        // Generate new metadata
        try {
            const metadata = await generateImageMetadata(fullPath, type);
            metadata.mtime = currentMtime;

            // Preserve folderIds if they existed
            if (cached?.folderIds) {
                metadata.folderIds = Array.isArray(cached.folderIds) ? [...cached.folderIds] : cached.folderIds;
            }

            generated.set(posixPath, metadata);
            results[relativePath] = metadata;
        } catch (error) {
            // SillyBunny: use a static format string so file paths with percent sequences are logged literally.
            console.warn('[ImageMetadata] Failed to generate metadata for %s:', relativePath, error.message);
        }
    }

    // SillyBunny: decoding can take a while, so merge into a fresh read of the index right before
    // writing, under the lock of the index. Folder changes saved meanwhile are kept instead of being
    // overwritten by a stale copy, and files deleted or renamed while decoding are not resurrected.
    if (generated.size > 0) {
        await withMetadataIndexLock(userDataRoot, async () => {
            const latestIndex = await readMetadataIndex(userDataRoot);
            let hasLiveUpdates = false;
            for (const [posixPath, metadata] of generated) {
                const fullPath = path.join(userDataRoot, posixPath);
                try {
                    await fs.access(fullPath);
                } catch {
                    continue;
                }
                const latestFolderIds = latestIndex.images[posixPath]?.folderIds;
                if (Array.isArray(latestFolderIds)) {
                    metadata.folderIds = [...latestFolderIds];
                }
                latestIndex.images[posixPath] = metadata;
                hasLiveUpdates = true;
            }
            if (hasLiveUpdates) {
                await writeMetadataIndex(userDataRoot, latestIndex);
            }
        });
    }

    return { results, generatedCount: generated.size };
}

/**
 * SillyBunny: records the added time of every listed image that has none in the index, so that a client that sorts by it gets
 * it in the same load. The time comes from one `stat`, so this does not decode the image. An image without an entry
 * gets a stub with no `mtime`, which stays stale for `getOrGenerateMetadataBatch`, so the hash and the dominant color
 * are still generated in full later.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string[]} relativePaths - Relative paths from userDataRoot
 * @returns {Promise<number>} How many entries received a time
 */
export async function ensureAddedTimestamps(userDataRoot, relativePaths) {
    const index = await readMetadataIndexCached(userDataRoot);
    const toPosix = relativePath => relativePath.replaceAll(path.sep, path.posix.sep);
    const missing = relativePaths.filter(relativePath => typeof index.images[toPosix(relativePath)]?.addedTimestamp !== 'number');
    if (missing.length === 0) {
        return 0;
    }

    /** @type {Map<string, number>} */
    const timestamps = new Map();
    let nextIndex = 0;
    const worker = async () => {
        while (nextIndex < missing.length) {
            const relativePath = missing[nextIndex++];
            try {
                timestamps.set(toPosix(relativePath), getAddedTimestamp(await fs.stat(path.join(userDataRoot, relativePath))));
            } catch {
                // The file is gone, so there is nothing to sort.
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(ANIMATION_SCAN_CONCURRENCY, missing.length) }, worker));
    if (timestamps.size === 0) {
        return 0;
    }

    // Merge into a fresh read, so folder changes saved while the files were read are kept.
    return withMetadataIndexLock(userDataRoot, async () => {
        const latestIndex = await readMetadataIndex(userDataRoot);
        let changed = 0;
        for (const [posixPath, addedTimestamp] of timestamps) {
            const entry = latestIndex.images[posixPath];
            if (typeof entry?.addedTimestamp === 'number') {
                continue;
            }
            if (entry) {
                entry.addedTimestamp = addedTimestamp;
            } else {
                latestIndex.images[posixPath] = { folderIds: [], addedTimestamp };
            }
            changed++;
        }
        if (changed > 0) {
            await writeMetadataIndex(userDataRoot, latestIndex);
        }
        return changed;
    });
}

/** @type {Map<string, {pending: Map<string, ThumbnailType>, running: Promise<void>|null}>} */
const metadataGenerationQueues = new Map();

/**
 * Queues metadata generation to run after the response, one batch per user data root at a time.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string[]} relativePaths - Relative paths whose metadata is missing or stale
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation
 * @returns {Promise<void>} Settles when every queued path for this root has been processed
 */
export function queueMetadataGeneration(userDataRoot, relativePaths, type) {
    let queue = metadataGenerationQueues.get(userDataRoot);
    if (!queue) {
        queue = { pending: new Map(), running: null };
        metadataGenerationQueues.set(userDataRoot, queue);
    }
    for (const relativePath of relativePaths) {
        queue.pending.set(relativePath, type);
    }

    if (!queue.running) {
        const activeQueue = queue;
        activeQueue.running = (async () => {
            try {
                while (activeQueue.pending.size > 0) {
                    /** @type {Map<ThumbnailType, string[]>} */
                    const byType = new Map();
                    for (const [relativePath, pathType] of activeQueue.pending) {
                        byType.set(pathType, [...(byType.get(pathType) ?? []), relativePath]);
                    }
                    activeQueue.pending.clear();
                    for (const [pathType, paths] of byType) {
                        try {
                            await getOrGenerateMetadataBatch(userDataRoot, paths, pathType);
                        } catch (error) {
                            // SillyBunny: the user was purged while the images were decoded, so there is nothing left to write.
                            if (!existsSync(userDataRoot)) {
                                activeQueue.pending.clear();
                                break;
                            }
                            console.warn('[ImageMetadata] Background metadata generation failed:', error.message);
                        }
                    }
                }
            } finally {
                activeQueue.running = null;
                if (metadataGenerationQueues.get(userDataRoot) === activeQueue && activeQueue.pending.size === 0) {
                    metadataGenerationQueues.delete(userDataRoot);
                }
            }
        })();
    }

    return queue.running;
}

/**
 * Tells whether each image is animated without decoding it: current cached metadata wins, and
 * missing or stale entries fall back to a header sniff and are reported for later generation.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string[]} relativePaths - Array of relative paths from userDataRoot
 * @param {ThumbnailType} type - The thumbnail type for resolution calculation
 * @returns {Promise<{animated: Object.<string, boolean>, stalePaths: string[]}>} Animation flag per path, and paths needing metadata
 */
export async function getAnimationFlagsBatch(userDataRoot, relativePaths, type) {
    const index = await readMetadataIndexCached(userDataRoot);
    /** @type {Object.<string, boolean>} */
    const animated = {};
    /** @type {boolean[]} */
    const isStale = new Array(relativePaths.length).fill(false);

    // Bounded so a large backgrounds folder cannot exhaust file handles on a cold index.
    let nextIndex = 0;
    const worker = async () => {
        while (nextIndex < relativePaths.length) {
            const position = nextIndex++;
            const relativePath = relativePaths[position];
            const posixPath = relativePath.replaceAll(path.sep, path.posix.sep);
            const fullPath = path.join(userDataRoot, relativePath);

            let stats;
            try {
                stats = await fs.stat(fullPath);
            } catch {
                continue; // File doesn't exist, skip
            }

            const cached = index.images[posixPath];
            if (isMetadataCurrent(cached, stats.mtimeMs, type) && typeof cached.isAnimated === 'boolean') {
                animated[relativePath] = cached.isAnimated;
                continue;
            }

            animated[relativePath] = await readIsAnimatedFromHeader(fullPath);
            isStale[position] = true;
        }
    };
    await Promise.all(Array.from({ length: Math.min(ANIMATION_SCAN_CONCURRENCY, relativePaths.length) }, worker));

    return { animated, stalePaths: relativePaths.filter((_, position) => isStale[position]) };
}

const ANIMATION_SCAN_CONCURRENCY = 32;

/**
 * Removes metadata for an image from the centralized index.
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string} relativePath - The relative path to remove
 */
export async function removeMetadata(userDataRoot, relativePath) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const posixPath = relativePath.replaceAll(path.sep, path.posix.sep);
        const index = await readMetadataIndex(userDataRoot);
        if (index.images[posixPath]) {
            delete index.images[posixPath];

            // Clear any folder thumbnailFile references that point to the deleted file
            const deletedFileName = path.posix.basename(posixPath);
            if (Array.isArray(index.folders)) {
                for (const folder of index.folders) {
                    if (folder.thumbnailFile === deletedFileName) {
                        folder.thumbnailFile = '';
                    }
                }
            }

            await writeMetadataIndex(userDataRoot, index);
        }
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Updates metadata for an image (e.g., after rename).
 * @param {string} userDataRoot - Path to the user data directory root
 * @param {string} oldRelativePath - The old relative path
 * @param {string} newRelativePath - The new relative path
 * @returns {Promise<ImageMetadata|null>} The updated metadata
 */
export async function renameMetadata(userDataRoot, oldRelativePath, newRelativePath) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const posixOldPath = oldRelativePath.replaceAll(path.sep, path.posix.sep);
        const posixNewPath = newRelativePath.replaceAll(path.sep, path.posix.sep);
        const index = await readMetadataIndex(userDataRoot);
        const data = index.images[posixOldPath];

        if (!data) {
            throw new Error(`Image '${oldRelativePath}' not found in metadata.`);
        }

        delete index.images[posixOldPath];
        index.images[posixNewPath] = data;

        // Update any folder thumbnailFile references that point to the old filename
        const oldFileName = path.posix.basename(posixOldPath);
        const newFileName = path.posix.basename(posixNewPath);
        if (oldFileName !== newFileName && Array.isArray(index.folders)) {
            for (const folder of index.folders) {
                if (folder.thumbnailFile === oldFileName) {
                    folder.thumbnailFile = newFileName;
                }
            }
        }

        await writeMetadataIndex(userDataRoot, index);

        return data;
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Cleans up orphaned entries from the metadata index.
 * Iterates over all entries and removes those whose files no longer exist.
 * @param {string} userDataRoot - Path to the user data directory root
 * @returns {Promise<string[]>} Array of removed paths
 */
export async function cleanupOrphanedMetadata(userDataRoot) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        const orphanedPaths = [];

        for (const relativePath of Object.keys(index.images)) {
            const fullPath = path.resolve(userDataRoot, relativePath);

            if (!isPathUnderParent(userDataRoot, fullPath)) {
                orphanedPaths.push(relativePath);
                delete index.images[relativePath];
                continue;
            }

            try {
                await fs.access(fullPath);
            } catch {
                // File doesn't exist, mark for removal
                orphanedPaths.push(relativePath);
                delete index.images[relativePath];
            }
        }

        if (orphanedPaths.length > 0) {
            await writeMetadataIndex(userDataRoot, index);
            console.log(`[ImageMetadata] Cleaned up ${orphanedPaths.length} orphaned metadata entries`);
        }

        return orphanedPaths;
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Creates a new virtual folder.
 * @param {string} userDataRoot
 * @param {string} name
 * @returns {Promise<{id: string, name: string, thumbnailFile: string}>}
 */
export async function createFolder(userDataRoot, name) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        const id = uuidv4();
        const folder = { id, name, thumbnailFile: '' };
        index.folders.push(folder);
        await writeMetadataIndex(userDataRoot, index);
        return folder;
    });
}

/**
 * Sets thumbnail files for multiple folders in a single atomic read-modify-write.
 * Folders not found in the index are silently skipped.
 * @param {string} userDataRoot
 * @param {{id: string, thumbnailFile: string}[]} updates
 * @returns {Promise<void>}
 */
export async function setFolderThumbnailsBatch(userDataRoot, updates) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        for (const { id, thumbnailFile } of updates) {
            const folder = index.folders.find(f => f.id === id);
            if (folder) {
                folder.thumbnailFile = thumbnailFile;
            }
        }
        await writeMetadataIndex(userDataRoot, index);
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Renames or updates a virtual folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {{name?: string, thumbnailFile?: string}} updates
 * @returns {Promise<{id: string, name: string, thumbnailFile: string}>}
 */
export async function updateFolder(userDataRoot, folderId, updates) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        const folder = index.folders.find(f => f.id === folderId);
        if (!folder) throw new Error(`Folder '${folderId}' not found.`);
        if (updates.name !== undefined) folder.name = updates.name;
        if (updates.thumbnailFile !== undefined) folder.thumbnailFile = updates.thumbnailFile;
        await writeMetadataIndex(userDataRoot, index);
        return folder;
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Deletes a virtual folder and removes its ID from all images.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @returns {Promise<void>}
 */
export async function deleteFolder(userDataRoot, folderId) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        const idx = index.folders.findIndex(f => f.id === folderId);
        if (idx === -1) throw new Error(`Folder '${folderId}' not found.`);
        index.folders.splice(idx, 1);
        // Remove folderId from all images
        for (const meta of Object.values(index.images)) {
            if (Array.isArray(meta.folderIds)) {
                const fi = meta.folderIds.indexOf(folderId);
                if (fi !== -1) meta.folderIds.splice(fi, 1);
            }
        }
        await writeMetadataIndex(userDataRoot, index);
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Assigns images to a folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {string[]} relativePaths
 * @returns {Promise<void>}
 */
export async function assignImagesToFolder(userDataRoot, folderId, relativePaths) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        if (!index.folders.some(f => f.id === folderId)) {
            throw new Error(`Folder '${folderId}' not found.`);
        }
        for (const rp of relativePaths) {
            // SillyBunny: skip non-string path entries before normalizing or indexing metadata.
            if (typeof rp !== 'string') {
                continue;
            }
            const posixPath = rp.replaceAll(path.sep, path.posix.sep);

            // Validate: must be a backgrounds/ path, and no path-traversal segments
            const normalized = path.posix.normalize(posixPath);
            if (!normalized.startsWith('backgrounds/') || normalized.split('/').some(seg => seg === '..')) {
                throw new Error(`Invalid background path: '${posixPath}'`);
            }

            // Validate: skip silently on missing files
            const absPath = path.join(userDataRoot, normalized);
            try {
                await fs.access(absPath);
            } catch {
                console.warn(`[ImageMetadata] Skipping missing background file: '${posixPath}'`);
                continue;
            }

            // SillyBunny: check own properties before reading or updating index.images so prototype keys cannot resolve.
            let meta = Object.hasOwn(index.images, normalized) ? index.images[normalized] : null;
            if (!meta) {
                // Create a stub entry so folderIds can be stored even before full metadata generation
                meta = { folderIds: [] };
                index.images[normalized] = meta;
            }
            if (!Array.isArray(meta.folderIds)) meta.folderIds = [];
            if (!meta.folderIds.includes(folderId)) {
                meta.folderIds.push(folderId);
            }
        }
        await writeMetadataIndex(userDataRoot, index);
    // SillyBunny: the index lock is released when this callback returns.
    });
}

/**
 * Unassigns images from a folder.
 * @param {string} userDataRoot
 * @param {string} folderId
 * @param {string[]} relativePaths
 * @returns {Promise<void>}
 */
export async function unassignImagesFromFolder(userDataRoot, folderId, relativePaths) {
    // SillyBunny: the read, change and write of the index run under its lock.
    return withMetadataIndexLock(userDataRoot, async () => {
        const index = await readMetadataIndex(userDataRoot);
        for (const rp of relativePaths) {
            // SillyBunny: skip non-string paths and check own properties so prototype keys like __proto__ or constructor are ignored.
            if (typeof rp !== 'string') continue;
            const posixPath = rp.replaceAll(path.sep, path.posix.sep);
            if (!Object.hasOwn(index.images, posixPath)) continue;
            const meta = index.images[posixPath];
            if (!meta || !Array.isArray(meta.folderIds)) continue;
            const fi = meta.folderIds.indexOf(folderId);
            if (fi !== -1) meta.folderIds.splice(fi, 1);
        }
        await writeMetadataIndex(userDataRoot, index);
    });
}

export const router = express.Router();

/**
 * POST /api/image-metadata/folders/get
 * List all virtual folders.
 */
router.post('/folders/get', async function (request, response) {
    try {
        const index = await readMetadataIndexCached(request.user.directories.root);
        return response.json(index.folders || []);
    } catch (error) {
        console.error('[ImageMetadata] Folders list error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/create
 * Create a new folder. Body: { name: string }
 */
router.post('/folders/create', async function (request, response) {
    try {
        const { name } = request.body;
        if (!name || typeof name !== 'string') {
            return response.status(400).json({ error: '"name" is required.' });
        }
        const folder = await createFolder(request.user.directories.root, name.trim());
        return response.json(folder);
    } catch (error) {
        console.error('[ImageMetadata] Folder create error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/set-thumbnails
 * Batch-set thumbnail files for multiple folders in one write. Body: { updates: [{id, thumbnailFile}] }
 */
router.post('/folders/set-thumbnails', async function (request, response) {
    try {
        const { updates } = request.body;
        if (!Array.isArray(updates) || updates.some(u => !u.id || typeof u.thumbnailFile !== 'string')) {
            return response.status(400).json({ error: '"updates" must be an array of {id, thumbnailFile}.' });
        }
        await setFolderThumbnailsBatch(request.user.directories.root, updates);
        return response.json({ ok: true });
    } catch (error) {
        console.error('[ImageMetadata] Folder set-thumbnails error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/update
 * Update a folder. Body: { id: string, name?: string, thumbnailFile?: string }
 */
router.post('/folders/update', async function (request, response) {
    try {
        const { id, ...updates } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        const folder = await updateFolder(request.user.directories.root, id, updates);
        return response.json(folder);
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder update error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/delete
 * Delete a folder and unassign all images. Body: { id: string }
 */
router.post('/folders/delete', async function (request, response) {
    try {
        const { id } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        await deleteFolder(request.user.directories.root, id);
        return response.json({ ok: true });
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder delete error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/assign
 * Assign images to a folder. Body: { id: string, paths: string[] }
 */
router.post('/folders/assign', async function (request, response) {
    try {
        const { id, paths } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        if (!Array.isArray(paths)) {
            return response.status(400).json({ error: '"paths" array is required.' });
        }
        await assignImagesToFolder(request.user.directories.root, id, paths);
        return response.json({ ok: true });
    } catch (error) {
        if (error.message.includes('not found')) {
            return response.status(404).json({ error: error.message });
        }
        console.error('[ImageMetadata] Folder assign error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/folders/unassign
 * Unassign images from a folder. Body: { id: string, paths: string[] }
 */
router.post('/folders/unassign', async function (request, response) {
    try {
        const { id, paths } = request.body;
        if (!id || typeof id !== 'string') {
            return response.status(400).json({ error: '"id" is required.' });
        }
        if (!Array.isArray(paths)) {
            return response.status(400).json({ error: '"paths" array is required.' });
        }
        await unassignImagesFromFolder(request.user.directories.root, id, paths);
        return response.json({ ok: true });
    } catch (error) {
        console.error('[ImageMetadata] Folder unassign error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata
 * Get metadata for image(s) by path.
 */
router.post('/', async function (request, response) {
    try {
        const { path: singlePath, paths, type } = request.body;

        if (!singlePath && !paths) {
            return response.status(400).json({ error: 'Either "path" or "paths" is required.' });
        }

        const userDataRoot = request.user.directories.root;

        // Helper to validate a path is under user data directory
        const validatePath = (relativePath) => {
            const fullPath = path.resolve(userDataRoot, relativePath);
            if (!isPathUnderParent(userDataRoot, fullPath)) {
                throw new Error(`Path "${relativePath}" is outside the user data directory.`);
            }
            return relativePath;
        };

        // Handle single path
        if (singlePath && !paths) {
            const relativePath = validatePath(singlePath);
            const fullPath = path.join(userDataRoot, relativePath);

            try {
                await fs.access(fullPath);
            } catch {
                return response.status(404).json({ error: 'File not found.' });
            }

            const { results: metadataResults } = await getOrGenerateMetadataBatch(userDataRoot, [relativePath], type);
            const metadata = metadataResults[relativePath];

            if (!metadata) {
                return response.status(404).json({ error: 'Could not generate metadata for file.' });
            }

            return response.json(metadata);
        }

        // Handle multiple paths
        if (paths && Array.isArray(paths)) {
            /** @type {Object.<string, ImageMetadata|{error: string}>} */
            const results = {};
            const validPaths = [];

            // Validate all paths first
            for (const relativePath of paths) {
                try {
                    validatePath(relativePath);
                    validPaths.push(relativePath);
                } catch (error) {
                    results[relativePath] = { error: error.message };
                }
            }

            // Process all valid paths in a single batch
            const { results: batchMetadata } = await getOrGenerateMetadataBatch(userDataRoot, validPaths, type);

            for (const relativePath of validPaths) {
                if (batchMetadata[relativePath]) {
                    results[relativePath] = batchMetadata[relativePath];
                } else {
                    results[relativePath] = { error: 'File not found or could not process.' };
                }
            }

            return response.json(results);
        }

        return response.status(400).json({ error: 'Invalid request format.' });
    } catch (error) {
        console.error('[ImageMetadata] API error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/all
 * Get all metadata from the index.
 * @body {string} [prefix] - Optional path prefix to filter results
 */
router.post('/all', async function (request, response) {
    try {
        const userDataRoot = request.user.directories.root;
        const prefix = String(request.body.prefix || '');
        const index = await readMetadataIndexCached(userDataRoot);

        // If prefix specified, filter to only matching paths
        if (prefix) {
            const filteredImages = {};
            for (const [key, value] of Object.entries(index.images)) {
                if (key.startsWith(prefix)) {
                    filteredImages[key] = value;
                }
            }
            return response.json({ version: index.version, images: filteredImages });
        }

        return response.json(index);
    } catch (error) {
        console.error('[ImageMetadata] Failed to read metadata index:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});

/**
 * POST /api/image-metadata/cleanup
 * Clean up orphaned metadata entries (files that no longer exist).
 */
router.post('/cleanup', async function (request, response) {
    try {
        const userDataRoot = request.user.directories.root;
        const removed = await cleanupOrphanedMetadata(userDataRoot);
        return response.json({ removed, count: removed.length });
    } catch (error) {
        console.error('[ImageMetadata] Cleanup error:', error);
        return response.status(500).json({ error: 'Internal server error.' });
    }
});
