import path from 'node:path';
import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { Buffer } from 'node:buffer';

import express from 'express';
import sanitize from 'sanitize-filename';
import yaml from 'yaml';
import _ from 'lodash';
import mime from 'mime-types';

import { AVATAR_WIDTH, AVATAR_HEIGHT, DEFAULT_AVATAR_PATH } from '../constants.js';
import { default as validateAvatarUrlMiddleware, getFileNameValidationFunction } from '../middleware/validateFileName.js';
import { deepMerge, humanizedDateTime, tryParse, MemoryLimitedMap, getConfigValue, mutateJsonString, clientRelativePath, getUniqueName, recoverFileWritesInDirectorySync, recoverFileWriteSync, sanitizeSafeCharacterReplacements, getArrayBufferSlice, tryWriteFileSync } from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.js';
import { parse, read, write } from '../character-card-parser.js';
// SillyBunny: fast PNG tEXt extraction for bulk directory reads walks the chunk headers and does not copy multi-MB IDAT chunks.
import { extractCharacterCardText } from '../png/extract.js';
import { readWorldInfoFile } from './worldinfo.js';
import { invalidateThumbnail, generateThumbnail } from './thumbnails.js';
import { importRisuSprites } from './sprites.js';
import { getChatInfo } from './chats.js';
import { ByafParser } from '../byaf.js';
// SillyBunny: names a backslash as a path separator on Windows only.
import { hasPathSeparator } from '../path-containment.js';
import { CharXParser, persistCharXAssets } from '../charx.js';
import { getSuspiciousEmptyCharacterDefinitionFields } from '../character-save-guard.js';
// SillyBunny: the simple chat listing reads the date of the last message from the end of each file.
import { readChatLastMessageDate } from '../chat-last-message-date.js';
// SillyBunny: a deleted or renamed card changes the conversations that name it.
import { deleteConversationsOfCharacter, renameCharacterInConversations } from '../conversation-cleanup.js';
import { ensureMigrated } from '../conversation-migration.js';
import { CharacterIndex } from '../character-index.js';
// SillyBunny: serialize character sidecar writes through non-blocking async locks so concurrent routes do not stall the event loop.
import { createEntityDateAddedAsync, ensureEntityDateAddedAsync, prepareEntityDateAddedMoveAsync, reconcileEntityDateAddedAsync, removeEntityDateAddedAsync } from '../entity-date-added.js';
import { getEntityLastChat, prepareEntityLastChatMoveAsync, readEntityLastChats, removeEntityLastChatAsync, setEntityLastChatAsync } from '../entity-last-chat.js';
import { localizeCharacterExternalMedia } from '../external-media-import.js';
import { restoreExternalMediaUrls } from '../external-media-manifest.js';
import { isImageFile } from '../image-file-type.js';
// SillyBunny: a card record made here must equal the one that the next save of the book writes.
import { buildCardEntries, repairCardRecords, serializeWorldInfoEntry, WORLD_INFO_POSITIONS } from '../../public/scripts/world-info-character-book.js';
// SillyBunny: tolerate libuv < 1.51 Windows stat/lstat dev === 0 when matching against fstat dev.
import { runtimeHasZeroPathStatDev, sameFileIdentity } from '../file-identity.js';
import {
    clearChatRecoveryState,
    createCharacterChatTarget,
    isChatRecoverable,
    markChatDeleted,
    readChatJsonlStrict,
    runChatRecoveryBestEffort,
} from '../chat-recovery.js';

// With 100 MB limit it would take roughly 3000 characters to reach this limit
const memoryCacheCapacity = getConfigValue('performance.memoryCacheCapacity', '100mb');
const memoryCache = new MemoryLimitedMap(memoryCacheCapacity);
// Some Android devices require tighter memory management
const isAndroid = process.platform === 'android';
// Use shallow character data for the character list
const useShallowCharacters = !!getConfigValue('performance.lazyLoadCharacters', false, 'boolean');
const useDiskCache = !!getConfigValue('performance.useDiskCache', true, 'boolean');
const isChatBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const BULK_MERGE_CONCURRENCY = 8;
const EXTENSION_UNSET_VALUE = '__@@UNSET@@__';
const CHARACTER_EMPTY_DEFINITION_SAVE_OVERRIDE = 'allow_empty_definition_save';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
// SillyBunny: check endsWith('.png') instead of path.extname() so bare ".png" is not turned into ".png.png".
const getPngFileName = fileName => fileName.toLowerCase().endsWith('.png')
    ? fileName
    : `${fileName}.png`;
// SillyBunny: allow POSIX-valid character names while keeping avatar access inside the character folder.
export const sanitiseFilenameForWindows = (filename) => process.platform === 'win32'
    ? sanitize(filename, { replacement: sanitizeSafeCharacterReplacements }) || 'character'
    : filename;
// SillyBunny: a backslash is a plain name character on POSIX, so a card file that exists with one stays listed and usable.
// A request cannot name a new card with a backslash, because only a file that already exists passes. Windows has no such file.
const isExistingBackslashCard = (directory, avatar) => path.sep === '/' && fs.existsSync(path.join(directory, avatar));
// SillyBunny: reject dot stems such as ..png and ...png so avatar names stay direct PNG children of directory.
/**
 * Resolves a character avatar file name to a direct PNG child inside the characters directory.
 * @param {string} directory Characters directory path
 * @param {unknown} avatar Requested avatar file name
 * @returns {string | null} Resolved avatar path, or null when the name is invalid or escapes the directory
 */
const resolveCharacterAvatarPath = (directory, avatar) => {
    if (
        typeof avatar !== 'string'
        || !avatar
        || avatar.includes('\0')
        || avatar.includes('/')
        || (avatar.includes('\\') && !isExistingBackslashCard(directory, avatar))
        || path.basename(avatar) !== avatar
        || path.extname(avatar).toLowerCase() !== '.png'
    ) {
        return null;
    }

    const stem = avatar.slice(0, -'.png'.length);
    const ownerStem = avatar.replace('.png', '');
    if (!stem || stem === '.' || stem === '..' || !ownerStem || ownerStem === '.' || ownerStem === '..') {
        return null;
    }

    const charactersDirectory = path.resolve(directory);
    const avatarPath = path.resolve(charactersDirectory, avatar);
    return path.dirname(avatarPath) === charactersDirectory ? avatarPath : null;
};
// SillyBunny: require character chat and asset folders to resolve as direct children of their parent directory. A backslash is a plain character of the name off Windows, so a card file that holds one keeps its folder.
/**
 * Resolves a single folder name to a direct child directory inside a parent directory.
 * @param {string} parentRoot Parent directory path
 * @param {unknown} childName Direct child folder name
 * @returns {string | null} Resolved child directory path, or null when the name is invalid or escapes the parent
 */
const resolveDirectChildDirectory = (parentRoot, childName) => {
    if (
        typeof childName !== 'string'
        || !childName
        || childName.includes('\0')
        || hasPathSeparator(childName)
        || path.basename(childName) !== childName
        || childName === '.'
        || childName === '..'
    ) {
        return null;
    }

    const resolvedRoot = path.resolve(parentRoot);
    const childPath = path.resolve(resolvedRoot, childName);
    return path.dirname(childPath) === resolvedRoot ? childPath : null;
};
/**
 * Resolves a character avatar name or stem to a direct child directory inside a parent directory.
 * @param {string} chatsRoot Parent directory path
 * @param {unknown} avatarOrStem Character avatar file name or stem
 * @returns {string | null} Resolved child directory path, or null when the name is invalid or escapes the parent
 */
const resolveCharacterChatsPath = (chatsRoot, avatarOrStem) => {
    if (
        typeof avatarOrStem !== 'string'
        || !avatarOrStem
        || avatarOrStem.includes('\0')
        || hasPathSeparator(avatarOrStem)
    ) {
        return null;
    }

    // SillyBunny: strip the first lower-case .png occurrence, as upstream does, so the chat folder name matches for Alice.png.backup.png -> Alice.backup.png and Dr.PNG Special.png -> Dr.PNG Special.
    return resolveDirectChildDirectory(chatsRoot, avatarOrStem.replace('.png', ''));
};
const getEntityDateAddedRoot = directories => directories.root || path.dirname(directories.characters);
const getCharacterDateAddedFallback = stat => [stat.ctimeMs, stat.birthtimeMs, stat.mtimeMs]
    .find(timestamp => Number.isFinite(timestamp) && timestamp > 0) ?? Date.now();
const isPngBuffer = buffer => buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
// SillyBunny: archive imports store a file under the extension it has in the archive, and the server serves it by that extension.
/**
 * Checks that a file from an archive is an image of the type that its extension names, and logs a file that is not.
 * @param {string} extension File extension with its dot
 * @param {Buffer|undefined} buffer File content
 * @param {string} name File name to log
 * @returns {boolean} True if the file is an image of that type
 */
function isArchiveImage(extension, buffer, name) {
    if (isImageFile(extension, buffer)) {
        return true;
    }
    console.warn(`Skipped ${name} from the archive, because it is not an image of the type that its extension names.`);
    return false;
}
const isSameFile = (firstPath, secondPath) => {
    if (path.resolve(firstPath) === path.resolve(secondPath)) {
        return true;
    }

    try {
        const firstStats = fs.statSync(firstPath, { bigint: true });
        const secondStats = fs.statSync(secondPath, { bigint: true });
        if (!sameFileIdentity(firstStats, secondStats, { requireNonZeroIno: true, requireMatchingBirthtime: true })) {
            return false;
        }
        // SillyBunny: Windows libuv < 1.51 leaves statSync dev at 0n, so compare drive roots alongside ino/birthtimeNs.
        if (runtimeHasZeroPathStatDev && firstStats.dev === 0n && secondStats.dev === 0n) {
            return path.parse(path.resolve(firstPath)).root.toLowerCase() === path.parse(path.resolve(secondPath)).root.toLowerCase();
        }
        return true;
    } catch {
        return false;
    }
};

// SillyBunny: a SQLite index that can be deleted and rebuilt at any time replaces upstream's node-persist DiskCache.
export const characterIndex = new CharacterIndex({ enabled: useDiskCache });

/**
 * Gets the cache key for the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {fs.Stats|undefined} fileStat - Image file metadata, or undefined if the file does not exist
 * @returns {string} - Cache key
 */
function getCacheKey(inputFile, fileStat) {
    // SillyBunny: the caller passes the metadata that it already read, so the key and the index lookup use one stat call.
    return fileStat ? `${inputFile}-${fileStat.mtimeMs}-${fileStat.size}` : inputFile;
}

/**
 * Reads the character card from the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {string} inputFormat - 'png'
 * @param {object} [options] - SillyBunny: options for callers that read a whole characters directory
 * @param {fs.Stats} [options.fileStat] - Card file metadata that the caller read after it recovered interrupted writes in the card's directory
 * @param {Map<string, { size: number, mtimeMs: number, data: string }>} [options.indexedEntries] - Index entries of the card's directory from characterIndex.getDirectoryEntries()
 * @param {{ filePath: string, fileStat: fs.Stats, data: string }[]} [options.pendingIndexWrites] - Collects parsed cards for one characterIndex.setMany() call instead of storing each card
 * @returns {Promise<string | undefined>} - Character card data
 */
async function readCharacterData(inputFile, inputFormat = 'png', { fileStat: knownFileStat, indexedEntries, pendingIndexWrites } = {}) {
    // SillyBunny: POST /all recovers the whole directory and reads every card's metadata first, so it passes that metadata instead of doing both again per card.
    if (!knownFileStat) {
        recoverFileWriteSync(inputFile);
    }
    // SillyBunny: read the metadata before the card is parsed, because the index keeps the card under this metadata and a later read can belong to a newer version of the file.
    const fileStat = knownFileStat ?? fs.statSync(inputFile, { throwIfNoEntry: false });
    const cacheKey = getCacheKey(inputFile, fileStat);
    if (memoryCache.has(cacheKey)) {
        return memoryCache.get(cacheKey);
    }
    // SillyBunny: a caller that read the directory's entries with one query looks the card up there instead of querying the index per card.
    let indexedData;
    if (indexedEntries) {
        const entry = fileStat && indexedEntries.get(path.basename(inputFile));
        indexedData = entry && entry.size === fileStat.size && entry.mtimeMs === fileStat.mtimeMs ? entry.data : undefined;
    } else {
        indexedData = fileStat && characterIndex.get(inputFile, fileStat);
    }
    if (indexedData) {
        // SillyBunny: keep a card read from the index in memory too, so the next read skips the index.
        !isAndroid && memoryCache.set(cacheKey, indexedData);
        return indexedData;
    }

    // SillyBunny: during bulk directory reads, walk PNG chunk headers directly for tEXt without copying multi-MB IDAT chunks. It still checks every chunk CRC, so a card that the single-card parser rejects is not listed.
    const result = inputFormat === 'png' && indexedEntries
        ? extractCharacterCardText(await fsPromises.readFile(inputFile))
        : await parse(inputFile, inputFormat);
    !isAndroid && memoryCache.set(cacheKey, result);
    if (fileStat && pendingIndexWrites) {
        pendingIndexWrites.push({ filePath: inputFile, fileStat, data: result });
    } else if (fileStat) {
        characterIndex.set(inputFile, fileStat, result);
    }
    return result;
}

/**
 * Writes the character card to the specified image file.
 * @param {string|Buffer} inputFile - Path to the image file or image buffer
 * @param {string} data - Character card data
 * @param {string} outputFile - Target image file name, with or without a PNG extension
 * @param {import('express').Request} request - Express request obejct
 * @param {Crop|undefined} crop - Crop parameters
 * @param {{preserveDateAdded?: boolean, preserveFileIdentity?: boolean}} [writeOptions]
 * @returns {Promise<boolean>} - True if the operation was successful
 */
async function writeCharacterData(inputFile, data, outputFile, request, crop = undefined, { preserveDateAdded = false, preserveFileIdentity = false } = {}) {
    try {
        const outputImageName = getPngFileName(outputFile);
        // SillyBunny: callers can pass names that come from imported card data, so write only a PNG file directly inside the characters folder.
        const outputImagePath = resolveCharacterAvatarPath(request.user.directories.characters, outputImageName);
        if (!outputImagePath) {
            throw new Error(`Invalid character file name: ${outputImageName}`);
        }
        const fileExists = fs.existsSync(outputImagePath);
        let expectedFileIdentity;
        let shouldPreserveFileIdentity = preserveFileIdentity;
        let shouldReplaceFileOnly = false;

        if (preserveFileIdentity && !fileExists) {
            throw new Error(`Character card does not exist: ${outputImageName}`);
        }

        if (preserveFileIdentity) {
            recoverFileWriteSync(outputImagePath);
            const activeFileStats = fs.lstatSync(outputImagePath, { bigint: true });
            shouldPreserveFileIdentity = activeFileStats.isFile() && activeFileStats.nlink === 1n;
            shouldReplaceFileOnly = !activeFileStats.isFile() || activeFileStats.nlink !== 1n;
            expectedFileIdentity = { dev: activeFileStats.dev, ino: activeFileStats.ino };
        }

        /**
         * Read the image, resize, and save it as a PNG into the buffer.
         * @returns {Promise<Buffer>} Image buffer
         */
        const getInputImage = async () => {
            try {
                let rawImage;
                // SillyBunny: metadata-only card edits must not rebuild an existing PNG through Jimp.
                const editsExistingCard = typeof inputFile === 'string' && isSameFile(inputFile, outputImagePath);
                if (editsExistingCard && (crop === undefined || crop === null)) {
                    rawImage = await fsPromises.readFile(inputFile);
                    if (isPngBuffer(rawImage)) {
                        return rawImage;
                    }
                }

                if (Buffer.isBuffer(inputFile)) {
                    return await parseImageBuffer(inputFile, crop);
                }
                if (rawImage) {
                    return await parseImageBuffer(rawImage, crop);
                }

                return await tryReadImage(inputFile, crop);
            } catch (error) {
                // SillyBunny: pass dynamic file paths as format arguments so untrusted names cannot inject console format specifiers.
                if (Buffer.isBuffer(inputFile)) {
                    console.warn('Failed to read image buffer. Using a fallback image.', error);
                } else {
                    console.warn('Failed to read image: %s. Using a fallback image.', inputFile, error);
                }
                return await fs.promises.readFile(DEFAULT_AVATAR_PATH);
            }
        };

        const inputImage = await getInputImage();

        // Get the chunks
        const outputImage = write(inputImage, data);
        const operationTime = Date.now();
        const migrationFallback = fileExists ? getCharacterDateAddedFallback(fs.statSync(outputImagePath)) : operationTime;

        if (preserveFileIdentity) {
            if (fs.readFileSync(outputImagePath).equals(outputImage)) {
                return true;
            }
        }

        // SillyBunny: ensure date-added metadata before evicting caches so no await separates eviction from tryWriteFileSync.
        if (fileExists) {
            await ensureEntityDateAddedAsync(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, migrationFallback, operationTime);
        }

        // Reset the cache only when the card actually changed.
        // SillyBunny: also evict outputImagePath when inputFile is a Buffer or an upload path, so memoryCache hits cannot serve stale data on coarse-mtime filesystems.
        const outputKeyPrefix = `${outputImagePath}-`;
        const inputKeyPrefix = typeof inputFile === 'string' ? `${inputFile}-` : null;
        for (const key of memoryCache.keys()) {
            if (
                key === outputImagePath ||
                key.startsWith(outputKeyPrefix) ||
                (inputKeyPrefix && (key === inputFile || key.startsWith(inputKeyPrefix)))
            ) {
                memoryCache.delete(key);
            }
        }
        // SillyBunny: a file system with coarse timestamps can give the edited card the same size and mtime, so the index cannot detect the change.
        characterIndex.delete(outputImagePath);

        tryWriteFileSync(outputImagePath, outputImage, undefined, {
            preserveFileIdentity: shouldPreserveFileIdentity,
            expectedFileIdentity,
            replaceFileOnly: shouldReplaceFileOnly,
        });
        if (!fileExists) {
            try {
                // SillyBunny: record new character date-added asynchronously so concurrent saves do not stall the event loop.
                if (preserveDateAdded) {
                    await ensureEntityDateAddedAsync(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, operationTime, operationTime);
                } else {
                    await createEntityDateAddedAsync(getEntityDateAddedRoot(request.user.directories), 'characters', outputImageName, operationTime);
                }
            } catch (metadataError) {
                console.error('Could not record date-added metadata after creating a character.', metadataError);
            }
        }
        return true;
    } catch (err) {
        console.error(err);
        return false;
    }
}

function deleteUnsetSentinels(value) {
    if (!value || typeof value !== 'object') {
        return;
    }

    for (const key of Object.keys(value)) {
        if (value[key] === EXTENSION_UNSET_VALUE) {
            delete value[key];
            continue;
        }

        deleteUnsetSentinels(value[key]);
    }
}

function applyUnsetSentinels(target, update, prefix = '') {
    if (!update || typeof update !== 'object') {
        return;
    }

    for (const [key, value] of Object.entries(update)) {
        const nextPath = prefix ? `${prefix}.${key}` : key;
        if (value === EXTENSION_UNSET_VALUE) {
            _.unset(target, nextPath);
            continue;
        }

        applyUnsetSentinels(target, value, nextPath);
    }
}

async function mergeCharacterUpdate(avatarPath, avatar, updateData, request, shouldSkip = () => false) {
    const pngStringData = await readCharacterData(avatarPath);

    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file.' };
    }

    let character = JSON.parse(pngStringData);

    if (shouldSkip(character)) {
        return { ok: false, skipped: true };
    }

    const update = structuredClone(updateData);
    _.unset(update, 'json_data');
    _.unset(update, 'avatar');
    _.unset(character, 'json_data');

    const beforeMerge = structuredClone(character);
    character = deepMerge(character, update);
    applyUnsetSentinels(character, update);
    deleteUnsetSentinels(character);

    // SillyBunny: writing re-encodes the whole PNG and drops the character caches,
    // so a merge that changed nothing must not touch the file.
    if (_.isEqual(character, beforeMerge)) {
        return { ok: true, unchanged: true };
    }

    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, error: validator.lastValidationError ?? 'Validation failed' };
    }

    const writeSucceeded = await writeCharacterData(avatarPath, JSON.stringify(character), avatar, request, undefined, { preserveFileIdentity: true });
    if (!writeSucceeded) {
        return { ok: false, error: 'Failed to write character data.' };
    }
    return { ok: true };
}

/**
 * @typedef {Object} Crop
 * @property {number} x X-coordinate
 * @property {number} y Y-coordinate
 * @property {number} width Width
 * @property {number} height Height
 * @property {boolean} want_resize Resize the image to the standard avatar size
 */

// SillyBunny: Jimp and its WASM codecs load only when cropping or writing an avatar image, not at server boot.
/** @type {Promise<{Jimp: typeof import('../jimp.js').Jimp, JimpMime: typeof import('../jimp.js').JimpMime, safeCrop: typeof import('../jimp-safe.js').safeCrop, safeCover: typeof import('../jimp-safe.js').safeCover}>|null} */
let characterJimpPromise = null;
function loadCharacterJimp() {
    characterJimpPromise ??= (async () => {
        const jimp = await import('../jimp.js');
        const safe = await import('../jimp-safe.js');
        return {
            Jimp: jimp.Jimp,
            JimpMime: jimp.JimpMime,
            safeCrop: safe.safeCrop,
            safeCover: safe.safeCover,
        };
    })().catch((error) => {
        characterJimpPromise = null;
        throw error;
    });
    return characterJimpPromise;
}

/**
 * Applies avatar crop and resize operations to an image.
 * I couldn't fix the type issue, so the first argument has {any} type.
 * @param {object} jimp Jimp image instance
 * @param {Crop|null|undefined} [crop] Crop parameters
 * @returns {Promise<Buffer>} Processed image buffer
 */
export async function applyAvatarCropResize(jimp, crop) {
    const { Jimp, JimpMime, safeCrop, safeCover } = await loadCharacterJimp();
    if (!(jimp instanceof Jimp)) {
        throw new TypeError('Expected a Jimp instance');
    }

    const image = /** @type {InstanceType<typeof Jimp>} */ (jimp);
    let finalWidth = image.bitmap.width, finalHeight = image.bitmap.height;

    // SillyBunny: bound crop values to finite positive numbers and clamp unresized output to the cropped bitmap to prevent unintended upscaling.
    if (crop !== null && typeof crop === 'object' && [crop.x, crop.y, crop.width, crop.height].every(value => typeof value === 'number')) {
        if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) {
            throw new RangeError('Avatar crop parameters must be finite numbers');
        }
        const cropWidth = Math.round(crop.width);
        const cropHeight = Math.round(crop.height);
        if (cropWidth < 1 || cropHeight < 1) {
            throw new RangeError(`Avatar crop dimensions (${cropWidth}x${cropHeight}) must be positive`);
        }

        safeCrop(image, { x: crop.x, y: crop.y, w: cropWidth, h: cropHeight });
        // Apply standard resize if requested
        if (crop.want_resize) {
            finalWidth = AVATAR_WIDTH;
            finalHeight = AVATAR_HEIGHT;
        } else {
            finalWidth = image.bitmap.width;
            finalHeight = image.bitmap.height;
        }
    }

    safeCover(image, { w: finalWidth, h: finalHeight });
    return await image.getBuffer(JimpMime.png);
}

/**
 * Parses an image buffer and applies crop if defined.
 * @param {Buffer} buffer Buffer of the image
 * @param {Crop|undefined} [crop] Crop parameters
 * @returns {Promise<Buffer>} Image buffer
 */
async function parseImageBuffer(buffer, crop) {
    const { Jimp } = await loadCharacterJimp();
    const image = await Jimp.fromBuffer(buffer);
    return await applyAvatarCropResize(image, crop);
}

/**
 * Reads an image file and applies crop if defined.
 * @param {string} imgPath Path to the image file
 * @param {Crop|undefined} crop Crop parameters
 * @returns {Promise<Buffer>} Image buffer
 */
async function tryReadImage(imgPath, crop) {
    try {
        const { Jimp } = await loadCharacterJimp();
        const rawImg = await Jimp.read(imgPath);
        return await applyAvatarCropResize(rawImg, crop);
    } catch (error) {
        // If it's an unsupported type of image (APNG) - just read the file as buffer
        // SillyBunny: keep the console format string static so file paths cannot inject format specifiers.
        console.error('Failed to read image: %s', imgPath, error);
        return fs.readFileSync(imgPath);
    }
}

// SillyBunny: cache per-character chat size totals keyed by every chat file's (size, mtimeMs),
// never by the parent directory's mtime alone because appending to a chat file leaves directory mtime unchanged.
const CHAT_SIZE_CACHE_MAX_ENTRIES = 5000;
/** @type {Map<string, { files: Map<string, { size: number, mtimeMs: number }>, chatSize: number, dateLastChat: number }>} */
const chatSizeCache = new Map();
const CHARACTER_LIST_CONCURRENCY = 32;
const normalizeChatDirKey = name => (process.platform === 'win32' || process.platform === 'darwin') ? name.toLowerCase() : name;

/**
 * Maps an array with bounded concurrency while preserving output order.
 * @template T, R
 * @param {T[]} items Items to process
 * @param {number} concurrency Maximum concurrent workers
 * @param {(item: T, index: number) => Promise<R>} mapper Async mapper
 * @returns {Promise<R[]>} Mapped results in input order
 */
async function mapWithConcurrency(items, concurrency, mapper) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const index = nextIndex++;
            results[index] = await mapper(items[index], index);
        }
    }));
    return results;
}

/**
 * calculateChatSize - Calculates the total chat size for a given character, using a bounded cache validated
 * against every chat file's (size, mtimeMs).
 *
 * @param  {string} charDir The directory where the chats are stored.
 * @return {Promise<{chatSize: number, dateLastChat: number}>} The total chat size and latest chat mtimeMs.
 */
export const calculateChatSize = async (charDir) => {
    let chats;
    try {
        chats = await fsPromises.readdir(charDir);
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            chatSizeCache.delete(charDir);
            return { chatSize: 0, dateLastChat: 0 };
        }
        throw error;
    }

    if (!Array.isArray(chats) || chats.length === 0) {
        chatSizeCache.delete(charDir);
        return { chatSize: 0, dateLastChat: 0 };
    }

    const cached = chatSizeCache.get(charDir);
    const stats = await Promise.all(chats.map(async (chat) => {
        try {
            const chatStat = await fsPromises.stat(path.join(charDir, chat));
            return { chat, size: chatStat.size, mtimeMs: chatStat.mtimeMs };
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return null;
            }
            throw error;
        }
    }));

    const validStats = stats.filter(Boolean);
    if (cached && cached.files.size === validStats.length) {
        let unchanged = true;
        for (const { chat, size, mtimeMs } of validStats) {
            const prev = cached.files.get(chat);
            if (!prev || prev.size !== size || prev.mtimeMs !== mtimeMs) {
                unchanged = false;
                break;
            }
        }
        if (unchanged) {
            chatSizeCache.delete(charDir);
            chatSizeCache.set(charDir, cached);
            return { chatSize: cached.chatSize, dateLastChat: cached.dateLastChat };
        }
    }

    let chatSize = 0;
    let dateLastChat = 0;
    const files = new Map();
    for (const { chat, size, mtimeMs } of validStats) {
        chatSize += size;
        dateLastChat = Math.max(dateLastChat, mtimeMs);
        files.set(chat, { size, mtimeMs });
    }

    chatSizeCache.delete(charDir);
    if (chatSizeCache.size >= CHAT_SIZE_CACHE_MAX_ENTRIES) {
        const oldestKey = chatSizeCache.keys().next().value;
        if (oldestKey !== undefined) {
            chatSizeCache.delete(oldestKey);
        }
    }
    chatSizeCache.set(charDir, { files, chatSize, dateLastChat });

    return { chatSize, dateLastChat };
};

// Calculate the total string length of the data object
const calculateDataSize = (data) => {
    return typeof data === 'object' ? Object.values(data).reduce((acc, val) => acc + String(val).length, 0) : 0;
};

/**
 * Only get fields that are used to display the character list.
 * @param {object} character Character object
 * @returns {{shallow: true, [key: string]: any}} Shallow character
 */
const toShallow = (character) => {
    return {
        shallow: true,
        name: character.name,
        avatar: character.avatar,
        chat: character.chat,
        fav: character.fav,
        date_added: character.date_added,
        create_date: character.create_date,
        date_last_chat: character.date_last_chat,
        chat_size: character.chat_size,
        data_size: character.data_size,
        tags: character.tags,
        data: {
            name: _.get(character, 'data.name', ''),
            character_version: _.get(character, 'data.character_version', ''),
            creator: _.get(character, 'data.creator', ''),
            creator_notes: _.get(character, 'data.creator_notes', ''),
            tags: _.get(character, 'data.tags', []),
            extensions: {
                fav: _.get(character, 'data.extensions.fav', false),
                world: _.get(character, 'data.extensions.world', ''),
            },
        },
    };
};

/**
 * processCharacter - Process a given character, read its data and calculate its statistics.
 *
 * @param  {string} item The name of the character.
 * @param  {import('../users.js').UserDirectoryList} directories User directories
 * @param  {object} options Options for the character processing
 * @param  {boolean} options.shallow If true, only return the core character's metadata
 * @param  {fs.Stats} [options.fileStat] Preloaded character file metadata
 * @param  {Map<string, { size: number, mtimeMs: number, data: string }>} [options.indexedEntries] Index entries of the characters directory
 * @param  {{ filePath: string, fileStat: fs.Stats, data: string }[]} [options.pendingIndexWrites] Collects parsed cards for one batched index write
 * @param  {Set<string>} [options.existingChatDirs] Preloaded set of existing character chat directory names
 * @return {Promise<object>}     A Promise that resolves when the character processing is done.
 */
const processCharacter = async (item, directories, { shallow, fileStat, indexedEntries, pendingIndexWrites, existingChatDirs }) => {
    try {
        const imgFile = resolveCharacterAvatarPath(directories.characters, item);
        if (!imgFile) throw new Error('Invalid character file name');
        // SillyBunny: pass the metadata and index entries that POST /all already read, so the card is not recovered, stat'ed and queried again.
        const imgData = await readCharacterData(imgFile, 'png', { fileStat, indexedEntries, pendingIndexWrites });
        if (imgData === undefined) throw new Error('Failed to read character file');

        let jsonObject = getCharaCardV2(JSON.parse(imgData), directories, false);
        jsonObject.avatar = item;
        const character = jsonObject;
        character.json_data = imgData;
        const charStat = fileStat ?? fs.statSync(imgFile);
        character.date_added = getCharacterDateAddedFallback(charStat);
        character.create_date = jsonObject.create_date || new Date(Math.round(charStat.ctimeMs)).toISOString();
        const chatsDirectory = resolveCharacterChatsPath(directories.chats, item);
        const chatDirName = chatsDirectory ? path.basename(chatsDirectory) : '';

        // SillyBunny: skip probing missing chat directories when POST /all already listed the chats root, and use the async per-file cached calculator.
        let chatSize = 0;
        let dateLastChat = 0;
        if (chatsDirectory && (!existingChatDirs || existingChatDirs.has(normalizeChatDirKey(chatDirName)))) {
            ({ chatSize, dateLastChat } = await calculateChatSize(chatsDirectory));
        } else if (chatsDirectory) {
            chatSizeCache.delete(chatsDirectory);
        }
        character.chat_size = chatSize;
        character.date_last_chat = dateLastChat;
        character.data_size = calculateDataSize(jsonObject?.data);
        return shallow ? toShallow(character) : character;
    } catch (err) {
        console.error(`Could not process character: ${item}`);

        if (err instanceof SyntaxError) {
            console.error(`${item} does not contain a valid JSON object.`);
        } else {
            console.error('An unexpected error occurred: ', err);
        }

        return {
            date_added: 0,
            date_last_chat: 0,
            chat_size: 0,
        };
    }
};

/**
 * Convert a character object to Spec V2 format.
 * @param {object} jsonObject Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {boolean} hoistDate Will set the chat and create_date fields to the current date if they are missing
 * @returns {object} Character object in Spec V2 format
 */
function getCharaCardV2(jsonObject, directories, hoistDate = true) {
    if (jsonObject.spec === undefined) {
        jsonObject = convertToV2(jsonObject, directories);

        if (hoistDate && !jsonObject.create_date) {
            jsonObject.create_date = new Date().toISOString();
        }
    } else {
        jsonObject = readFromV2(jsonObject);
    }
    return jsonObject;
}

/**
 * Convert a character object to Spec V2 format.
 * @param {object} char Character object
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns {object} Character object in Spec V2 format
 */
function convertToV2(char, directories) {
    // Simulate incoming data from frontend form
    const result = charaFormatData({
        json_data: JSON.stringify(char),
        ch_name: char.name,
        description: char.description,
        personality: char.personality,
        scenario: char.scenario,
        first_mes: char.first_mes,
        mes_example: char.mes_example,
        creator_notes: char.creatorcomment,
        talkativeness: char.talkativeness,
        fav: char.fav,
        creator: char.creator,
        tags: char.tags,
        depth_prompt_prompt: char.depth_prompt_prompt,
        depth_prompt_depth: char.depth_prompt_depth,
        depth_prompt_role: char.depth_prompt_role,
        world: char.world ?? char.data?.extensions?.world,
    }, directories);

    result.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;
    result.create_date = char.create_date;

    return result;
}

/**
 * Removes fields that are not meant to be shared.
 */
function unsetPrivateFields(char) {
    _.set(char, 'fav', false);
    _.set(char, 'data.extensions.fav', false);
    _.unset(char, 'chat');
}

function readFromV2(char) {
    if (_.isUndefined(char.data)) {
        console.warn(`Char ${char.name} has Spec v2 data missing`);
        return char;
    }

    // If 'json_data' was already saved, don't let it propagate
    _.unset(char, 'json_data');

    const fieldMappings = {
        name: 'name',
        description: 'description',
        personality: 'personality',
        scenario: 'scenario',
        first_mes: 'first_mes',
        mes_example: 'mes_example',
        talkativeness: 'extensions.talkativeness',
        fav: 'extensions.fav',
        tags: 'tags',
    };

    _.forEach(fieldMappings, (v2Path, charField) => {
        //console.info(`Migrating field: ${charField} from ${v2Path}`);
        const v2Value = _.get(char.data, v2Path);
        if (_.isUndefined(v2Value)) {
            let defaultValue = undefined;

            // Backfill default values for missing ST extension fields
            if (v2Path === 'extensions.talkativeness') {
                defaultValue = 0.5;
            }

            if (v2Path === 'extensions.fav') {
                defaultValue = false;
            }

            if (!_.isUndefined(defaultValue)) {
                //console.warn(`Spec v2 extension data missing for field: ${charField}, using default value: ${defaultValue}`);
                char[charField] = defaultValue;
            } else {
                console.warn(`Char ${char.name} has Spec v2 data missing for unknown field: ${charField}`);
                return;
            }
        }
        if (!_.isUndefined(char[charField]) && !_.isUndefined(v2Value) && String(char[charField]) !== String(v2Value)) {
            console.warn(`Char ${char.name} has Spec v2 data mismatch with Spec v1 for field: ${charField}`, char[charField], v2Value);
        }
        char[charField] = v2Value;
    });

    char.chat = char.chat ?? `${char.name} - ${humanizedDateTime()}`;

    return char;
}

/**
 * Format character data to Spec V2 format.
 * @param {object} data Character data
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns
 */
function charaFormatData(data, directories) {
    // This is supposed to save all the foreign keys that ST doesn't care about
    const char = tryParse(data.json_data) || {};

    // Prevent erroneous 'json_data' recursive saving
    _.unset(char, 'json_data');

    // Checks if data.alternate_greetings is an array, a string, or neither, and acts accordingly. (expected to be an array of strings)
    const getAlternateGreetings = data => {
        if (Array.isArray(data.alternate_greetings)) return data.alternate_greetings;
        if (typeof data.alternate_greetings === 'string') return [data.alternate_greetings];
        return [];
    };

    // SillyBunny: multipart forms cannot express an empty repeated field, so the editor sends group-only
    // greetings as a JSON array string. Returns null when the request carries no usable value.
    const getGroupOnlyGreetings = data => {
        let value = data.group_only_greetings;
        if (typeof value === 'string') {
            value = tryParse(value);
        }
        if (!Array.isArray(value)) return null;
        return value.filter(greeting => typeof greeting === 'string');
    };

    // Spec V1 fields
    _.set(char, 'name', data.ch_name);
    _.set(char, 'description', data.description || '');
    _.set(char, 'personality', data.personality || '');
    _.set(char, 'scenario', data.scenario || '');
    _.set(char, 'first_mes', data.first_mes || '');
    _.set(char, 'mes_example', data.mes_example || '');

    // Old ST extension fields (for backward compatibility, will be deprecated)
    _.set(char, 'creatorcomment', data.creator_notes || '');
    _.set(char, 'avatar', 'none');
    _.set(char, 'chat', data.ch_name + ' - ' + humanizedDateTime());
    _.set(char, 'talkativeness', data.talkativeness || 0.5);
    _.set(char, 'fav', data.fav == 'true');
    _.set(char, 'tags', typeof data.tags == 'string' ? (data.tags.split(',').map(x => x.trim()).filter(x => x)) : data.tags || []);

    // Spec V2 fields
    _.set(char, 'spec', 'chara_card_v2');
    _.set(char, 'spec_version', '2.0');
    _.set(char, 'data.name', data.ch_name);
    _.set(char, 'data.description', data.description || '');
    _.set(char, 'data.personality', data.personality || '');
    _.set(char, 'data.scenario', data.scenario || '');
    _.set(char, 'data.first_mes', data.first_mes || '');
    _.set(char, 'data.mes_example', data.mes_example || '');

    // New V2 fields
    _.set(char, 'data.creator_notes', data.creator_notes || '');
    _.set(char, 'data.system_prompt', data.system_prompt || '');
    _.set(char, 'data.post_history_instructions', data.post_history_instructions || '');
    _.set(char, 'data.tags', typeof data.tags == 'string' ? (data.tags.split(',').map(x => x.trim()).filter(x => x)) : data.tags || []);
    _.set(char, 'data.creator', data.creator || '');
    _.set(char, 'data.character_version', data.character_version || '');
    _.set(char, 'data.alternate_greetings', getAlternateGreetings(data));

    // SillyBunny: V3 fields edited by the character sheet. A request that omits them (older clients,
    // extensions posting partial forms) keeps whatever json_data already carries instead of wiping it.
    if (typeof data.nickname === 'string') {
        _.set(char, 'data.nickname', data.nickname);
    } else if (typeof char.data?.nickname !== 'string') {
        _.set(char, 'data.nickname', '');
    }

    const groupOnlyGreetings = getGroupOnlyGreetings(data);
    if (groupOnlyGreetings) {
        _.set(char, 'data.group_only_greetings', groupOnlyGreetings);
    } else if (!Array.isArray(char.data?.group_only_greetings)) {
        _.set(char, 'data.group_only_greetings', []);
    }

    // ST extension fields to V2 object
    _.set(char, 'data.extensions.talkativeness', data.talkativeness || 0.5);
    _.set(char, 'data.extensions.fav', data.fav == 'true');
    _.set(char, 'data.extensions.world', data.world || '');

    // Spec extension: depth prompt
    const depth_default = 4;
    const role_default = 'system';
    const depth_value = !isNaN(Number(data.depth_prompt_depth)) ? Number(data.depth_prompt_depth) : depth_default;
    const role_value = data.depth_prompt_role ?? role_default;
    _.set(char, 'data.extensions.depth_prompt.prompt', data.depth_prompt_prompt ?? '');
    _.set(char, 'data.extensions.depth_prompt.depth', depth_value);
    _.set(char, 'data.extensions.depth_prompt.role', role_value);

    if (data.world) {
        try {
            const file = readWorldInfoFile(directories, data.world, false);

            // File was imported - save it to the character book
            if (file?.originalData && Array.isArray(file.originalData.entries)) {
                const originalData = structuredClone(file.originalData);
                // SillyBunny: as in upstream, the card holds each native entry with its current fields, and no deleted
                // entry. Unlike upstream, each entry also keeps the fields that only its card record has.
                const book = { entries: file.entries, originalData, originalDataUidMap: file.originalDataUidMap };
                repairCardRecords(book, (entry, id) => serializeWorldInfoEntry(entry, WORLD_INFO_POSITIONS, { id }));
                originalData.entries = buildCardEntries(book, WORLD_INFO_POSITIONS);
                originalData.extensions ??= {};
                _.set(char, 'data.character_book', originalData);
            } else if (file && file.entries) {
                // File was not imported - convert the world info to the character book
                _.set(char, 'data.character_book', convertWorldInfoToCharacterBook(data.world, file.entries, file.extensions));
            }
        } catch {
            console.warn(`Failed to read world info file: ${data.world}. Character book will not be available.`);
        }
    }

    if (data.extensions) {
        try {
            const extensions = JSON.parse(data.extensions);
            // Deep merge the extensions object
            _.set(char, 'data.extensions', deepMerge(char.data.extensions, extensions));
        } catch {
            console.warn(`Failed to parse extensions JSON: ${data.extensions}`);
        }
    }

    return char;
}

/**
 * @param {string} name Name of World Info file
 * @param {object} entries Entries object
 * @param {object} [extensions] Book extensions
 */
function convertWorldInfoToCharacterBook(name, entries, extensions = {}) {
    /** @type {{ entries: object[]; name: string; extensions: object }} */
    // SillyBunny: native book metadata, including waypoint layouts, travels with embedded cards.
    const result = { entries: [], name, extensions: structuredClone(extensions ?? {}) };
    const sortedEntries = Object.values(entries).sort((a, b) => (a.displayIndex ?? a.uid ?? 0) - (b.displayIndex ?? b.uid ?? 0));

    for (const entry of sortedEntries) {
        const allKeys = [...(entry.key ?? []), ...(entry.keysecondary ?? [])];
        const parseRegexKey = key => {
            const match = String(key).match(/^\/([\s\S]+)\/([gimsuy]*)$/);
            if (!match) {
                return null;
            }
            for (let index = 0; index < match[1].length; index++) {
                if (match[1][index] !== '/') {
                    continue;
                }
                let backslashes = 0;
                for (let cursor = index - 1; cursor >= 0 && match[1][cursor] === '\\'; cursor--) {
                    backslashes++;
                }
                if (backslashes % 2 === 0) {
                    return null;
                }
            }
            try {
                RegExp(match[1], match[2]);
                return match;
            } catch {
                return null;
            }
        };
        const parsedKeys = allKeys.map(parseRegexKey);
        const useRegex = allKeys.length > 0 && parsedKeys.every(Boolean);
        const serializeKey = key => {
            if (!useRegex) {
                return key;
            }
            const match = parseRegexKey(key);
            if (match?.[2]) {
                return key;
            }
            return match?.[1]?.replace(/(\\*)\//g, (_slash, backslashes) => `${backslashes.slice(0, -1)}/`) ?? key;
        };

        const originalEntry = {
            id: entry.uid,
            keys: (entry.key ?? []).map(serializeKey),
            secondary_keys: (entry.keysecondary ?? []).map(serializeKey),
            comment: entry.comment,
            content: entry.content,
            constant: entry.constant,
            selective: entry.selective,
            insertion_order: entry.order,
            enabled: !entry.disable,
            position: entry.position == 0 ? 'before_char' : 'after_char',
            use_regex: useRegex,
            case_sensitive: entry.caseSensitive ?? null,
            extensions: {
                ...entry.extensions,
                position: entry.position,
                exclude_recursion: entry.excludeRecursion,
                display_index: entry.displayIndex,
                probability: entry.probability ?? null,
                useProbability: entry.useProbability ?? false,
                depth: entry.depth ?? 4,
                selectiveLogic: entry.selectiveLogic ?? 0,
                outlet_name: entry.outletName ?? '',
                group: entry.group ?? '',
                group_override: entry.groupOverride ?? false,
                group_weight: entry.groupWeight ?? null,
                prevent_recursion: entry.preventRecursion ?? false,
                delay_until_recursion: entry.delayUntilRecursion ?? false,
                scan_depth: entry.scanDepth ?? null,
                match_whole_words: entry.matchWholeWords ?? null,
                use_group_scoring: entry.useGroupScoring ?? false,
                case_sensitive: entry.caseSensitive ?? null,
                automation_id: entry.automationId ?? '',
                role: entry.role ?? 0,
                vectorized: entry.vectorized ?? false,
                sticky: entry.sticky ?? null,
                cooldown: entry.cooldown ?? null,
                delay: entry.delay ?? null,
                match_persona_description: entry.matchPersonaDescription ?? false,
                match_character_description: entry.matchCharacterDescription ?? false,
                match_character_personality: entry.matchCharacterPersonality ?? false,
                match_character_depth_prompt: entry.matchCharacterDepthPrompt ?? false,
                match_scenario: entry.matchScenario ?? false,
                match_creator_notes: entry.matchCreatorNotes ?? false,
                triggers: entry.triggers ?? [],
                ignore_budget: entry.ignoreBudget ?? false,
                agent_blacklisted: entry.agentBlacklisted ?? false,
            },
        };

        result.entries.push(originalEntry);
    }

    return result;
}

/**
 * Gets the avatar image for a character imported from a file without an embedded image.
 * Keeps the current avatar if an existing character is being replaced.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {string} Path to the avatar image
 */
function getImportAvatarPath(directories, preservedFileName) {
    if (preservedFileName) {
        const avatarPath = resolveCharacterAvatarPath(directories.characters, `${preservedFileName}.png`);
        if (avatarPath && fs.existsSync(avatarPath)) {
            return avatarPath;
        }
    }

    return DEFAULT_AVATAR_PATH;
}

/**
 * Import a character from a YAML file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromYaml(uploadPath, context, preservedFileName) {
    const fileText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);
    const yamlData = yaml.parse(fileText);
    console.info('Importing from YAML');
    yamlData.name = sanitize(yamlData.name);
    const fileName = preservedFileName || getPngName(yamlData.name, context.request.user.directories);
    let char = convertToV2({
        'name': yamlData.name,
        'description': yamlData.context ?? '',
        'first_mes': yamlData.greeting ?? '',
        'create_date': new Date().toISOString(),
        'chat': `${yamlData.name} - ${humanizedDateTime()}`,
        'personality': '',
        'creatorcomment': '',
        'avatar': 'none',
        'mes_example': '',
        'scenario': '',
        'talkativeness': 0.5,
        'creator': '',
        'tags': '',
    }, context.request.user.directories);
    // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
    await localizeCharacterExternalMedia(char, { request: context.request, fileName });
    const avatarPath = getImportAvatarPath(context.request.user.directories, preservedFileName);
    const result = await writeCharacterData(avatarPath, JSON.stringify(char), fileName, context.request);
    return result ? fileName : '';
}

// SillyBunny: a card name that sanitizes to nothing would make the characters folder itself the asset folder of an archive card.
/**
 * Gets the name of the folder that keeps the assets of an archive card.
 * @param {string} name Card name
 * @param {string} fileName Card file name without its extension
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns {string|null} The sanitized card name, else the file name, or null if that does not name a folder directly inside the characters and user images folders
 */
function getCardAssetFolder(name, fileName, directories) {
    const folder = sanitize(name) || fileName;
    const isChildFolder = directory => path.dirname(path.resolve(directory, folder)) === path.resolve(directory);
    return isChildFolder(directories.characters) && isChildFolder(directories.userImages) ? folder : null;
}

/**
 * Imports a character card from CharX (ZIP) file.
 * @param {string} uploadPath
 * @param {object} params
 * @param {import('express').Request} params.request
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromCharX(uploadPath, { request }, preservedFileName) {
    const fileBuffer = fs.readFileSync(uploadPath);
    // Create a properly-sized ArrayBuffer (Node's buffer pool can cause oversized .buffer)
    const data = getArrayBufferSlice(fileBuffer);
    fs.unlinkSync(uploadPath);

    const parser = new CharXParser(data);
    const { card, avatar, auxiliaryAssets, extractedBuffers } = await parser.parse();

    // Apply standard character transformations
    let processedCard = readFromV2(card);
    unsetPrivateFields(processedCard);
    processedCard.create_date = new Date().toISOString();
    processedCard.name = sanitize(processedCard.name);

    const fileName = preservedFileName || getPngName(processedCard.name, request.user.directories);
    // Use the actual character name for asset folders, not the unique filename
    // ST's sprite system looks up by character name, not PNG filename
    // SillyBunny: a name that sanitizes to nothing would make the characters folder itself the asset folder, so the file name names the folder then.
    const characterFolder = getCardAssetFolder(processedCard.name, fileName, request.user.directories);
    // SillyBunny: assets keep their archive extension, which decides how the server serves them, so store only images of that type.
    const imageAssets = auxiliaryAssets.filter(asset => isArchiveImage(`.${asset.ext}`, extractedBuffers.get(asset.zipPath), asset.zipPath));

    if (imageAssets.length > 0 && characterFolder) {
        try {
            const summary = persistCharXAssets(imageAssets, extractedBuffers, request.user.directories, characterFolder);
            if (summary.sprites || summary.backgrounds || summary.misc) {
                console.log(`CharX: Imported ${summary.sprites} sprite(s), ${summary.backgrounds} background(s), ${summary.misc} misc asset(s) for ${characterFolder}`);
            }
        } catch (error) {
            console.warn(`CharX: Failed to persist auxiliary assets for ${characterFolder}`, error);
        }
    } else if (imageAssets.length > 0) {
        // SillyBunny: neither the card name nor the file name names a folder of its own, so the assets have nowhere to go.
        console.warn('CharX: Skipped the auxiliary assets, because neither the card name nor its file name can name an asset folder');
    }

    // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
    await localizeCharacterExternalMedia(processedCard, { request, fileName });
    const result = await writeCharacterData(avatar, JSON.stringify(processedCard), fileName, request);
    return result ? fileName : '';
}

async function importFromByaf(uploadPath, { request }, preservedFileName) {
    const data = getArrayBufferSlice(await fsPromises.readFile(uploadPath));
    await fsPromises.unlink(uploadPath);
    console.info('Importing from BYAF');

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    const fileName = preservedFileName || getPngName(sanitize(byafData.character.displayName || card.name, { replacement: sanitizeSafeCharacterReplacements }), request.user.directories);
    // SillyBunny: optionally download external media on import before scenario chats and card data are persisted.
    await localizeCharacterExternalMedia(card, {
        request,
        fileName,
        scenarios: preservedFileName ? undefined : byafData.scenarios,
    });

    // Don't import chats and images if the character is being replaced or updated, instead of newly imported.
    if (!preservedFileName) {
        // SillyBunny: keep BYAF chats and backgrounds inside direct child folders of the user roots.
        const byafChatsDir = resolveCharacterChatsPath(request.user.directories.chats, getPngFileName(fileName));
        const byafImagesDir = resolveDirectChildDirectory(request.user.directories.userImages, fileName);
        if (!byafChatsDir || !byafImagesDir) {
            throw new Error(`Invalid character file name: ${fileName}`);
        }

        /**
         * @param {Partial<ByafScenario>} scenario
        */
        const createChatAsCurrentPersona = (scenario) => {
            const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported.jsonl`, { replacement: sanitizeSafeCharacterReplacements });
            const filePath = path.resolve(byafChatsDir, chatName);
            if (!chatName || path.dirname(filePath) !== byafChatsDir) {
                throw new Error(`Invalid BYAF chat file name: ${chatName}`);
            }
            if (!fs.existsSync(byafChatsDir)) fs.mkdirSync(byafChatsDir, { recursive: true });
            tryWriteFileSync(filePath, ByafParser.getChatFromScenario(scenario, request.body.user_name, card.name, byafData.chatBackgrounds));
            console.log(`Created ${chatName} chat from BYAF import`);
            return chatName;
        };

        // Upload backgrounds
        // SillyBunny: backgrounds keep their archive extension, which decides how the server serves them, so drop those that are not images of that type before the chats refer to them.
        byafData.chatBackgrounds = byafData.chatBackgrounds.filter(bg => isArchiveImage(path.extname(bg.paths?.[0]) || '.png', bg.data, bg.paths?.[0]));
        for (const bg of byafData.chatBackgrounds) {
            const extension = path.extname(bg.paths?.[0]) || '.png';
            const baseName = `${path.basename(fileName)}_bg`;
            if (!fs.existsSync(byafImagesDir)) fs.mkdirSync(byafImagesDir, { recursive: true });
            const file = getUniqueName(baseName, (name) => fs.existsSync(path.join(byafImagesDir, `${name}${extension}`)));
            if (Buffer.isBuffer(bg.data)) {
                const newFile = `${file}${extension}`;
                const targetBgPath = path.resolve(byafImagesDir, newFile);
                if (path.dirname(targetBgPath) !== byafImagesDir) {
                    continue;
                }
                tryWriteFileSync(targetBgPath, bg.data);
                bg.name = clientRelativePath(request.user.directories.root, targetBgPath); // Update background name to the new file
                console.log(`Created ${newFile} background from BYAF import`);
            }
        }

        const chats = [];
        // Create chats for each scenario
        if (Array.isArray(byafData.scenarios)) {
            for (const scenario of byafData.scenarios) {
                chats.push(createChatAsCurrentPersona(scenario));
            }
        }

        // Update the default chat if there are any so we open to an existing chat instead of creating a new one and opening that.
        if (chats.length > 0) {
            card.chat = path.basename(chats[0], path.extname(chats[0]));
        }

        // Save alternate icons for the character.
        // SillyBunny: icons keep their archive extension, which decides how the server serves them, so skip those that are not images of that type.
        for (const icon of byafData.images.slice(1).filter(icon => isArchiveImage(path.extname(icon.filename) || '.png', icon.image, icon.filename))) {
            // BYAF does not support character expressions, so using the same structure will not result in conflicts,
            // even if the expression system did not tolerate additional icons that are not mapped to expressions.
            // This will not yet allow changing icons within the UI but at least the icons will be available for manual selection, rather than being lost.
            // SillyBunny: a card name that sanitizes to nothing would put the icons directly in the characters folder, so the file name names the folder then.
            const iconFolderName = getCardAssetFolder(card.name, fileName, request.user.directories);
            if (!iconFolderName) {
                continue;
            }
            const altImagesFolder = path.resolve(request.user.directories.characters, iconFolderName);
            if (!fs.existsSync(altImagesFolder)) fs.mkdirSync(altImagesFolder, { recursive: true });
            const extension = path.extname(icon.filename) || '.png';
            const file = getUniqueName(`${sanitize(icon.label, { replacement: sanitizeSafeCharacterReplacements }) || 'alt'}`, (name) => fs.existsSync(path.join(altImagesFolder, `${name}${extension}`)));
            if (Buffer.isBuffer(icon.image)) {
                const targetIconPath = path.resolve(altImagesFolder, `${file}${extension}`);
                if (path.dirname(targetIconPath) !== altImagesFolder) {
                    continue;
                }
                tryWriteFileSync(targetIconPath, icon.image);
                console.log(`Created ${file}${extension} alternate icon from BYAF import`);
            }
        }
    }

    const result = await writeCharacterData(byafData.images[0].image, JSON.stringify(card), fileName, request);

    return result ? fileName : '';
}

/**
 * Import a character from a JSON file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromJson(uploadPath, { request }, preservedFileName) {
    const data = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);

    let jsonData = JSON.parse(data);
    const avatarPath = getImportAvatarPath(request.user.directories, preservedFileName);

    if (jsonData.spec !== undefined) {
        console.info(`Importing from ${jsonData.spec} json`);
        importRisuSprites(request.user.directories, jsonData);
        unsetPrivateFields(jsonData);
        if (jsonData.data?.name) {
            jsonData.data.name = sanitize(jsonData.data.name);
        }
        jsonData.name = sanitize(jsonData.data?.name || jsonData.name);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        const pngName = preservedFileName || getPngName(jsonData.name, request.user.directories);
        // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
        await localizeCharacterExternalMedia(jsonData, { request, fileName: pngName });
        const char = JSON.stringify(jsonData);
        const result = await writeCharacterData(avatarPath, char, pngName, request);
        return result ? pngName : '';
    } else if (jsonData.name !== undefined) {
        console.info('Importing from v1 json');
        jsonData.name = sanitize(jsonData.name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        const pngName = preservedFileName || getPngName(jsonData.name, request.user.directories);
        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'chat': jsonData.name + ' - ' + humanizedDateTime(),
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
        await localizeCharacterExternalMedia(char, { request, fileName: pngName });
        let charJSON = JSON.stringify(char);
        const result = await writeCharacterData(avatarPath, charJSON, pngName, request);
        return result ? pngName : '';
    } else if (jsonData.char_name !== undefined) {
        //json Pygmalion notepad
        console.info('Importing from gradio json');
        jsonData.char_name = sanitize(jsonData.char_name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        const pngName = preservedFileName || getPngName(jsonData.char_name, request.user.directories);
        let char = {
            'name': jsonData.char_name,
            'description': jsonData.char_persona ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': '',
            'first_mes': jsonData.char_greeting ?? '',
            'avatar': 'none',
            'chat': jsonData.name + ' - ' + humanizedDateTime(),
            'mes_example': jsonData.example_dialogue ?? '',
            'scenario': jsonData.world_scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
        await localizeCharacterExternalMedia(char, { request, fileName: pngName });
        const charJSON = JSON.stringify(char);
        const result = await writeCharacterData(avatarPath, charJSON, pngName, request);
        return result ? pngName : '';
    }

    return '';
}

/**
 * Import a character from a PNG file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response: import('express').Response }} context Express request and response objects
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromPng(uploadPath, { request }, preservedFileName) {
    const imgData = await readCharacterData(uploadPath);
    // SillyBunny: the import deletes the upload, so drop the index entry that reading it stored, because only the startup prune would remove it.
    characterIndex.delete(uploadPath);
    if (imgData === undefined) throw new Error('Failed to read character data');

    let jsonData = JSON.parse(imgData);

    jsonData.name = sanitize(jsonData.data?.name || jsonData.name);
    const pngName = preservedFileName || getPngName(jsonData.name, request.user.directories);

    if (jsonData.spec !== undefined) {
        console.info(`Found a ${jsonData.spec} character file.`);
        importRisuSprites(request.user.directories, jsonData);
        unsetPrivateFields(jsonData);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
        await localizeCharacterExternalMedia(jsonData, { request, fileName: pngName });
        const char = JSON.stringify(jsonData);
        const result = await writeCharacterData(uploadPath, char, pngName, request);
        fs.unlinkSync(uploadPath);
        return result ? pngName : '';
    } else if (jsonData.name !== undefined) {
        console.info('Found a v1 character file.');

        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }

        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'chat': jsonData.name + ' - ' + humanizedDateTime(),
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char, request.user.directories);
        // SillyBunny: optionally download external media on import and rewrite URLs to local paths.
        await localizeCharacterExternalMedia(char, { request, fileName: pngName });
        const charJSON = JSON.stringify(char);
        const result = await writeCharacterData(uploadPath, charJSON, pngName, request);
        fs.unlinkSync(uploadPath);
        return result ? pngName : '';
    }

    return '';
}

export const router = express.Router();

router.post('/create', getFileNameValidationFunction('file_name'), async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);

        const cleanupUpload = () => {
            if (request.file) {
                fs.rmSync(path.join(request.file.destination, request.file.filename), { force: true });
            }
        };

        // SillyBunny: the file name also names the card's chats folder, so reject names that sanitise to nothing or strip to a dot segment such as ..png or ...png.
        if (request.body.file_name !== undefined && request.body.file_name !== '') {
            if (typeof request.body.file_name !== 'string') {
                cleanupUpload();
                return response.sendStatus(400);
            }
            const rawFileName = request.body.file_name;
            const rawAvatarName = getPngFileName(rawFileName);
            if (
                !sanitize(rawFileName)
                || !resolveCharacterAvatarPath(request.user.directories.characters, rawAvatarName)
                || !resolveCharacterChatsPath(request.user.directories.chats, rawAvatarName)
            ) {
                cleanupUpload();
                return response.sendStatus(400);
            }
        }

        request.body.ch_name = sanitize(request.body.ch_name);

        const char = JSON.stringify(charaFormatData(request.body, request.user.directories));
        const internalName = request.body.file_name || getPngName(request.body.ch_name, request.user.directories);
        const avatarName = getPngFileName(internalName);
        const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatarName);
        const chatsPath = resolveCharacterChatsPath(request.user.directories.chats, avatarName);
        if (!avatarPath || !chatsPath) {
            cleanupUpload();
            return response.sendStatus(400);
        }

        if (!fs.existsSync(chatsPath)) fs.mkdirSync(chatsPath);

        if (!request.file) {
            const result = await writeCharacterData(DEFAULT_AVATAR_PATH, char, internalName, request);
            if (!result) {
                return response.status(500).send('Failed to write character data');
            }
            // SillyBunny: return plain text so the avatar file name is not rendered as HTML.
            return response.type('text/plain').send(avatarName);
        } else {
            const crop = tryParse(request.query.crop);
            const uploadPath = path.join(request.file.destination, request.file.filename);
            const result = await writeCharacterData(uploadPath, char, internalName, request, crop);
            fs.unlinkSync(uploadPath);
            if (!result) {
                return response.status(500).send('Failed to write character data');
            }
            // SillyBunny: return plain text so the avatar file name is not rendered as HTML.
            return response.type('text/plain').send(avatarName);
        }
    } catch (err) {
        console.error(err);
        response.sendStatus(500);
    }
});

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body.avatar_url || !request.body.new_name) {
        return response.sendStatus(400);
    }

    // SillyBunny: sanitize() throws on a value that is not a string, and it runs outside the try, so the error would leave the route.
    if (typeof request.body.avatar_url !== 'string' || typeof request.body.new_name !== 'string') {
        return response.sendStatus(400);
    }

    const oldAvatarName = request.body.avatar_url;
    const newName = sanitize(request.body.new_name);
    // SillyBunny: validate both source and target avatar and chat paths before reading, copying, or deleting anything.
    const oldAvatarPath = resolveCharacterAvatarPath(request.user.directories.characters, oldAvatarName);
    const oldChatsPath = resolveCharacterChatsPath(request.user.directories.chats, oldAvatarName);
    if (!oldAvatarPath || !oldChatsPath) {
        return response.sendStatus(400);
    }

    const newInternalName = getPngName(newName, request.user.directories);
    const newAvatarName = `${newInternalName}.png`;
    const newAvatarPath = resolveCharacterAvatarPath(request.user.directories.characters, newAvatarName);
    const newChatsPath = resolveCharacterChatsPath(request.user.directories.chats, newAvatarName);
    if (!newAvatarPath || !newChatsPath) {
        return response.sendStatus(400);
    }
    // SillyBunny: the migration skips a thread whose card file is gone, so conversations that are still in settings.json move to the store before the card file changes its name.
    ensureMigrated(request.user);
    const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
    let dateAddedMoved = false;
    let chatsCopied = false;
    let oldDateAdded;
    let operationTime;

    try {
        operationTime = Date.now();
        // SillyBunny: move date-added metadata asynchronously before renaming so concurrent requests do not block on Atomics.wait.
        oldDateAdded = await ensureEntityDateAddedAsync(
            dateAddedRoot,
            'characters',
            oldAvatarName,
            getCharacterDateAddedFallback(fs.statSync(oldAvatarPath)),
            operationTime,
        );
        await prepareEntityDateAddedMoveAsync(dateAddedRoot, 'characters', oldAvatarName, newAvatarName, oldDateAdded, operationTime);
        dateAddedMoved = true;

        // Read old file, replace name int it
        const rawOldData = await readCharacterData(oldAvatarPath);
        if (rawOldData === undefined) throw new Error('Failed to read character file');

        const oldData = getCharaCardV2(JSON.parse(rawOldData), request.user.directories);
        // SillyBunny: carry the sidecar's last opened chat onto the new avatar name,
        // falling back to the card for installs that predate the sidecar.
        await prepareEntityLastChatMoveAsync(dateAddedRoot, oldAvatarName, newAvatarName, oldData?.chat);
        _.set(oldData, 'data.name', newName);
        _.set(oldData, 'name', newName);
        const newData = JSON.stringify(oldData);

        // Write data to new location
        const writeSucceeded = await writeCharacterData(oldAvatarPath, newData, newInternalName, request, undefined, { preserveDateAdded: true });
        if (!writeSucceeded) {
            throw new Error('Failed to write renamed character data.');
        }

        // Rename chats folder
        if (fs.existsSync(oldChatsPath) && !fs.existsSync(newChatsPath)) {
            // Supplying a filter avoids a Node.js Windows copyDir crash while preserving all entries.
            // https://github.com/nodejs/node/issues/63970
            fs.cpSync(oldChatsPath, newChatsPath, { recursive: true, filter: () => true });
            chatsCopied = true;
            fs.rmSync(oldChatsPath, { recursive: true, force: true });
        }

        // Remove the old character file
        fs.unlinkSync(oldAvatarPath);
        try {
            // SillyBunny: drop the old avatar's date-added entry asynchronously without blocking the event loop.
            await removeEntityDateAddedAsync(dateAddedRoot, 'characters', oldAvatarName);
        } catch (metadataError) {
            console.error('Could not remove stale date-added metadata after character rename.', metadataError);
        }

        // SillyBunny: the card is renamed for good here, and the call answers a count and never throws, so it cannot undo the rename.
        await renameCharacterInConversations(request.user, oldAvatarName, newAvatarName);

        // Return new avatar name to ST
        return response.send({ avatar: newAvatarName });
    } catch (err) {
        if (dateAddedMoved && fs.existsSync(oldAvatarPath)) {
            let chatsRestored = true;
            if (chatsCopied) {
                try {
                    fs.cpSync(newChatsPath, oldChatsPath, { recursive: true, filter: () => true });
                    fs.rmSync(newChatsPath, { recursive: true, force: true });
                } catch (rollbackError) {
                    chatsRestored = false;
                    console.error('Could not restore chats after a failed character rename.', rollbackError);
                }
            }
            if (chatsRestored) {
                try {
                    fs.rmSync(newAvatarPath, { force: true });
                    // SillyBunny: roll back destination sidecar entries asynchronously without blocking the event loop when rename fails.
                    await removeEntityDateAddedAsync(dateAddedRoot, 'characters', newAvatarName, operationTime);
                    await removeEntityLastChatAsync(dateAddedRoot, newAvatarName);
                } catch (rollbackError) {
                    console.error('Could not clean up date-added metadata after a failed character rename.', rollbackError);
                }
            }
        }
        console.error(err);
        return response.sendStatus(500);
    }
});

router.post('/edit', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body) {
        console.warn('Error: no response body detected');
        response.status(400).send('Error: no response body detected');
        return;
    }

    if (request.body.ch_name === '' || request.body.ch_name === undefined || request.body.ch_name === '.') {
        console.warn('Error: invalid name.');
        response.status(400).send('Error: invalid name.');
        return;
    }

    // SillyBunny: keep avatar edits confined to direct PNG files inside the characters folder.
    const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, request.body.avatar_url);
    if (!avatarPath) {
        if (request.file) {
            fs.rmSync(path.join(request.file.destination, request.file.filename), { force: true });
        }
        return response.sendStatus(400);
    }

    if (request.body[CHARACTER_EMPTY_DEFINITION_SAVE_OVERRIDE] !== 'true') {
        try {
            const currentCharacter = tryParse(await readCharacterData(avatarPath));
            const suspiciousEmptyFields = getSuspiciousEmptyCharacterDefinitionFields(currentCharacter, request.body);

            if (suspiciousEmptyFields.length > 0) {
                const fieldList = suspiciousEmptyFields.map(field => field.label).join(', ');
                const message = [
                    'SillyBunny blocked this character save because previously populated definition fields were submitted empty:',
                    `${fieldList}.`,
                    'Reload the page before editing this character again, or confirm the save if you intentionally cleared those fields.',
                ].join(' ');

                console.warn(`Blocked suspicious empty character definition save for ${request.body.avatar_url}: ${fieldList}`);
                response.status(409).send(message);
                return;
            }
        } catch (err) {
            console.warn('Could not inspect existing character data before edit save.', err);
        }
    }

    // SillyBunny: formatting throws for a json_data that parses to a primitive and for a field that cannot become a string,
    // so a body that cannot be formatted gets 400 instead of an error that leaves the route.
    let char;
    try {
        char = charaFormatData(request.body, request.user.directories);
        char.chat = request.body.chat;
        char.create_date = request.body.create_date;
        char = JSON.stringify(char);
    } catch (error) {
        console.warn('Error: the character data could not be formatted.', error);
        return response.sendStatus(400);
    }
    const targetFile = request.body.avatar_url;

    try {
        let writeSucceeded;
        if (!request.file) {
            writeSucceeded = await writeCharacterData(avatarPath, char, targetFile, request, undefined, { preserveFileIdentity: true });
        } else {
            const crop = tryParse(request.query.crop);
            const newAvatarPath = path.join(request.file.destination, request.file.filename);
            invalidateThumbnail(request.user.directories, 'avatar', request.body.avatar_url);
            writeSucceeded = await writeCharacterData(newAvatarPath, char, targetFile, request, crop, { preserveFileIdentity: true });
            fs.unlinkSync(newAvatarPath);
        }
        if (!writeSucceeded) throw new Error('Failed to write character data.');

        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred, character edit invalidated.', err);
        return response.sendStatus(500);
    }
});

router.post('/edit-avatar', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.file) {
            return response.status(400).send('Error: no file uploaded');
        }

        if (!request.body || !request.body.avatar_url) {
            return response.status(400).send('Error: no avatar_url in request body');
        }

        const uploadPath = path.join(request.file.destination, request.file.filename);
        if (!fs.existsSync(uploadPath)) {
            return response.status(400).send('Error: uploaded file does not exist');
        }
        const characterPath = resolveCharacterAvatarPath(request.user.directories.characters, request.body.avatar_url);
        if (!characterPath) {
            fs.rmSync(uploadPath, { force: true });
            return response.status(400).send('Error: invalid avatar_url');
        }
        if (!fs.existsSync(characterPath)) {
            return response.status(400).send('Error: character file does not exist');
        }
        const data = await readCharacterData(characterPath);
        if (!data) {
            return response.status(400).send('Error: failed to read character data');
        }

        const crop = tryParse(request.query.crop);
        const fileName = request.body.avatar_url;
        const writeSucceeded = await writeCharacterData(uploadPath, data, fileName, request, crop, { preserveFileIdentity: true });

        // Remove uploaded temp file
        fs.unlinkSync(uploadPath);
        if (!writeSucceeded) throw new Error('Failed to write character avatar data.');

        // Reset thumbnail cache
        invalidateThumbnail(request.user.directories, 'avatar', request.body.avatar_url);

        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while editing avatar', err);
        return response.sendStatus(500);
    }
});

/**
 * Handle a POST request to edit a character attribute.
 *
 * This function reads the character data from a file, updates the specified attribute,
 * and writes the updated data back to the file.
 *
 * @param {Object} request - The HTTP request object.
 * @param {Object} response - The HTTP response object.
 * @returns {void}
 */
router.post('/edit-attribute', validateAvatarUrlMiddleware, async function (request, response) {
    console.debug(request.body);
    if (!request.body) {
        console.warn('Error: no response body detected');
        return response.status(400).send('Error: no response body detected');
    }

    if (request.body.ch_name === '' || request.body.ch_name === undefined || request.body.ch_name === '.') {
        console.warn('Error: invalid name.');
        return response.status(400).send('Error: invalid name.');
    }

    if (request.body.field === 'json_data') {
        console.warn('Error: cannot edit json_data field.');
        return response.status(400).send('Error: cannot edit json_data field.');
    }

    try {
        const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, request.body.avatar_url);
        if (!avatarPath) {
            return response.status(400).send('Error: invalid avatar_url.');
        }
        const charJSON = await readCharacterData(avatarPath);
        if (typeof charJSON !== 'string') throw new Error('Failed to read character file');

        const char = JSON.parse(charJSON);
        //check if the field exists
        if (char[request.body.field] === undefined && char.data[request.body.field] === undefined) {
            console.warn('Error: invalid field.');
            response.status(400).send('Error: invalid field.');
            return;
        }
        char[request.body.field] = request.body.value;
        char.data[request.body.field] = request.body.value;
        let newCharJSON = JSON.stringify(char);
        const targetFile = request.body.avatar_url;
        const writeSucceeded = await writeCharacterData(avatarPath, newCharJSON, targetFile, request, undefined, { preserveFileIdentity: true });
        if (!writeSucceeded) throw new Error('Failed to write character data.');
        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred, character edit invalidated.', err);
        return response.sendStatus(500);
    }
});

/**
 * Handle a POST request to edit character properties.
 *
 * Merges the request body with the selected character and
 * validates the result against TavernCard V2 specification.
 *
 * @param {Object} request - The HTTP request object.
 * @param {Object} response - The HTTP response object.
 *
 * @returns {void}
 * */
router.post('/merge-attributes', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        if (Array.isArray(request.body.avatars)) {
            const { avatars, data, filter } = request.body;

            if (!_.isPlainObject(data)) {
                return response.status(400).send({ message: 'No valid update data provided.' });
            }

            let targetAvatars;
            if (avatars.length > 0) {
                for (const avatar of avatars) {
                    if (!resolveCharacterAvatarPath(request.user.directories.characters, avatar)) {
                        return response.status(400).send({ message: `Invalid avatar filename: ${avatar}` });
                    }
                }
                targetAvatars = avatars;
            } else {
                const files = fs.readdirSync(request.user.directories.characters);
                targetAvatars = files.filter(file => path.extname(file).toLowerCase() === '.png');
            }

            const updated = [];
            const skipped = [];
            const failed = [];

            const processOne = async (avatar) => {
                const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatar);
                if (!avatarPath) {
                    failed.push(avatar);
                    return;
                }

                try {
                    let shouldSkip = () => false;

                    if (filter && typeof filter.path === 'string') {
                        shouldSkip = (character) => _.get(character, filter.path) === undefined;
                    }

                    const result = await mergeCharacterUpdate(avatarPath, avatar, data, request, shouldSkip);
                    if (result.ok) {
                        updated.push(avatar);
                    } else if (result.skipped) {
                        skipped.push(avatar);
                    } else {
                        // SillyBunny: keep console format strings static so untrusted avatar names cannot inject format specifiers.
                        console.warn('Bulk merge failed for %s:', avatar, result.error);
                        failed.push(avatar);
                    }
                } catch (error) {
                    console.error('Bulk merge failed for %s:', avatar, error);
                    failed.push(avatar);
                }
            };

            for (let i = 0; i < targetAvatars.length; i += BULK_MERGE_CONCURRENCY) {
                const batch = targetAvatars.slice(i, i + BULK_MERGE_CONCURRENCY);
                await Promise.allSettled(batch.map(processOne));
            }

            return response.send({ updated, skipped, failed });
        }

        const update = request.body;
        const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, update.avatar);
        if (!avatarPath) {
            return response.status(400).send({ message: 'Invalid avatar filename.' });
        }

        const result = await mergeCharacterUpdate(avatarPath, update.avatar, update, request);
        if (result.ok) {
            response.sendStatus(200);
        } else {
            console.warn(result.error);
            response.status(400).send({ message: `Validation failed for ${update.avatar}`, error: result.error });
        }
    } catch (exception) {
        response.status(500).send({ message: 'Unexpected error while saving character.', error: exception.toString() });
    }
});

// SillyBunny: recording which chat a character last had open must not rewrite the
// card. Upstream routes this through /merge-attributes, which re-encodes the PNG
// on every chat switch and resets the file's timestamps.
router.post('/last-chat', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        const avatar = request.body?.avatar;
        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send({ message: 'No avatar provided.' });
        }

        const chatName = request.body?.chat;
        if (chatName !== undefined && chatName !== null && typeof chatName !== 'string') {
            return response.status(400).send({ message: 'Invalid chat name provided.' });
        }

        await setEntityLastChatAsync(getEntityDateAddedRoot(request.user.directories), avatar, chatName ?? '');
        return response.sendStatus(200);
    } catch (exception) {
        console.error('Could not save the last opened chat.', exception);
        return response.status(500).send({ message: 'Unexpected error while saving the last opened chat.' });
    }
});

router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    const avatar = request.body?.avatar_url;
    if (typeof avatar !== 'string' || !avatar) {
        return response.sendStatus(400);
    }

    // SillyBunny: `delete_chats == true` converts an object to a primitive, which throws for some objects, and it runs outside a try, so the error would leave the route.
    if (typeof request.body.delete_chats === 'object' && request.body.delete_chats !== null) {
        return response.sendStatus(400);
    }

    const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatar);
    if (!avatarPath) {
        console.error('Malicious filename prevented');
        return response.sendStatus(403);
    }

    try {
        recoverFileWriteSync(avatarPath);
    } catch (error) {
        console.error('Could not recover character before deletion.', error);
        return response.sendStatus(500);
    }
    if (!fs.existsSync(avatarPath)) {
        return response.sendStatus(400);
    }

    const chatsDirectory = resolveCharacterChatsPath(request.user.directories.chats, avatar);
    if (!chatsDirectory) {
        console.error('Malicious dirname prevented');
        return response.sendStatus(403);
    }
    const dir_name = path.basename(chatsDirectory);

    /** @type {ReturnType<typeof createCharacterChatTarget>[]} */
    let recoveryTargets = [];
    if (request.body.delete_chats == true) {
        try {
            const owner = dir_name;
            if (fs.existsSync(chatsDirectory)) {
                const chatFiles = await fs.promises.readdir(chatsDirectory, { withFileTypes: true });
                recoveryTargets = chatFiles
                    .filter(entry => entry.isFile() && path.extname(entry.name) === '.jsonl')
                    .map(chatFile => createCharacterChatTarget({
                        chatsDirectory: request.user.directories.chats,
                        backupDirectory: request.user.directories.backups,
                        owner,
                        filename: chatFile.name,
                        maxRecoveryStates: maxTotalChatBackups,
                    }));
            }
            if (isChatBackupEnabled) {
                for (const recoveryTarget of recoveryTargets) {
                    runChatRecoveryBestEffort(
                        () => markChatDeleted(recoveryTarget),
                        'Failed to mark chat recovery state for deletion; continuing with character deletion.',
                    );
                }
            }
            await fs.promises.rm(chatsDirectory, { recursive: true, force: true });
            for (const recoveryTarget of recoveryTargets) {
                runChatRecoveryBestEffort(
                    () => clearChatRecoveryState(recoveryTarget),
                    'Failed to clear chat recovery state after character deletion.',
                );
            }
        } catch (err) {
            console.error(err);
            return response.sendStatus(500);
        }
    }

    try {
        fs.unlinkSync(avatarPath);
    } catch (error) {
        console.error('Could not delete character.', error);
        return response.sendStatus(500);
    }
    try {
        // SillyBunny: remove deleted character sidecar entries asynchronously so deletes do not stall the event loop.
        await removeEntityDateAddedAsync(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            avatar,
        );
    } catch (metadataError) {
        console.error('Could not remove date-added metadata after character deletion.', metadataError);
    }
    try {
        await removeEntityLastChatAsync(getEntityDateAddedRoot(request.user.directories), avatar);
    } catch (metadataError) {
        console.error('Could not remove last-chat metadata after character deletion.', metadataError);
    }
    // SillyBunny: the card is already deleted, so a thumbnail that cannot be removed is logged like the metadata above, and the request still succeeds.
    try {
        invalidateThumbnail(request.user.directories, 'avatar', avatar);
    } catch (thumbnailError) {
        console.error('Could not remove the thumbnail after character deletion.', thumbnailError);
    }
    // SillyBunny: the card is deleted for good, so the call that follows answers a count and never throws, like the thumbnail above.
    if (request.body.delete_chats == true) {
        deleteConversationsOfCharacter(request.user, avatar);
    }

    return response.sendStatus(200);
});

/**
 * HTTP POST endpoint for the "/api/characters/regenerate-thumbnail" route.
 *
 * Invalidates the cached avatar thumbnail for a character and regenerates it from the original avatar file.
 *
 * @param {import("express").Request} request The HTTP request object. Body: `{ avatar_url: string }`
 * @param {import("express").Response} response The HTTP response object.
 */
router.post('/regenerate-thumbnail', validateAvatarUrlMiddleware, async function (request, response) {
    const avatar = request.body?.avatar_url;
    if (typeof avatar !== 'string' || !avatar) {
        return response.sendStatus(400);
    }

    const avatarPath = resolveCharacterAvatarPath(request.user.directories.characters, avatar);
    if (!avatarPath) {
        console.error('Malicious filename prevented');
        return response.sendStatus(403);
    }

    if (!fs.existsSync(avatarPath)) {
        return response.status(404).json({ error: 'Character avatar file not found.' });
    }

    try {
        invalidateThumbnail(request.user.directories, 'avatar', avatar);
        const result = await generateThumbnail(request.user.directories, 'avatar', avatar, true);
        return response.json({
            ok: true,
            regenerated: result.path !== null,
            aspectRatio: result.aspectRatio,
        });
    } catch (error) {
        console.error('Failed to regenerate thumbnail for', avatar, error);
        return response.status(500).json({ error: 'Failed to regenerate thumbnail.' });
    }
});

/**
 * HTTP POST endpoint for the "/api/characters/all" route.
 *
 * This endpoint is responsible for reading character files from the `charactersPath` directory,
 * parsing character data, calculating stats for each character and responding with the data.
 * Stats are calculated only on the first run, on subsequent runs the stats are fetched from
 * the `charStats` variable.
 * The stats are calculated by the `calculateStats` function.
 * The characters are processed by the `processCharacter` function.
 *
 * @param  {import("express").Request} request The HTTP request object.
 * @param  {import("express").Response} response The HTTP response object.
 * @return {void}
 */
router.post('/all', async function (request, response) {
    try {
        recoverFileWritesInDirectorySync(request.user.directories.characters);
        const files = fs.readdirSync(request.user.directories.characters);
        const pngFiles = files.filter(file => file.endsWith('.png'));
        // SillyBunny: this listing is where the index finds cards that were deleted or renamed, also outside the app.
        characterIndex.pruneDirectory(request.user.directories.characters, pngFiles);
        const fileStats = new Map();
        // SillyBunny: stat character files asynchronously with bounded concurrency and list existing chat directories once.
        const [statResults, existingChatDirs] = await Promise.all([
            mapWithConcurrency(pngFiles, CHARACTER_LIST_CONCURRENCY, async (file) => {
                try {
                    const fileStat = await fsPromises.stat(path.join(request.user.directories.characters, file));
                    fileStats.set(file, fileStat);
                    return { id: file, fallback: getCharacterDateAddedFallback(fileStat) };
                } catch {
                    return null;
                }
            }),
            fsPromises.readdir(request.user.directories.chats)
                .then(entries => new Set(entries.map(normalizeChatDirKey)))
                .catch(error => (error?.code === 'ENOENT' ? new Set() : undefined)),
        ]);
        const dateAddedEntries = statResults.filter(Boolean);
        // SillyBunny: reconcile character date-added metadata asynchronously so concurrent list requests do not block on Atomics.wait.
        const dateAddedByFile = await reconcileEntityDateAddedAsync(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            dateAddedEntries,
        );
        // SillyBunny: one index query for the whole directory and one batched index write for the cards parsed in this request, instead of one query and one commit per card.
        const indexedEntries = characterIndex.getDirectoryEntries(request.user.directories.characters);
        const pendingIndexWrites = [];
        const processedCharacters = await mapWithConcurrency(pngFiles, CHARACTER_LIST_CONCURRENCY, file => processCharacter(file, request.user.directories, {
            shallow: useShallowCharacters,
            fileStat: fileStats.get(file),
            indexedEntries,
            pendingIndexWrites,
            existingChatDirs,
        }));
        const data = processedCharacters.filter(c => c.name);
        characterIndex.setMany(pendingIndexWrites);
        // SillyBunny: the sidecar owns the last opened chat; the card's own value is
        // only a fallback for installs that predate it.
        const lastChatByFile = readEntityLastChats(getEntityDateAddedRoot(request.user.directories));
        for (const character of data) {
            character.date_added = dateAddedByFile.get(character.avatar);
            character.chat = lastChatByFile.get(character.avatar) ?? character.chat;
        }
        return response.send(data);
    } catch (err) {
        console.error(err);
        const isRangeError = err instanceof RangeError;
        response.status(500).send({ overflow: isRangeError, error: true });
    }
});

router.post('/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);
        const item = request.body.avatar_url;
        // SillyBunny: refuse dot stems and non-PNG targets before reading card metadata or recording entity timestamps.
        const filePath = resolveCharacterAvatarPath(request.user.directories.characters, item);
        if (!filePath) {
            return response.sendStatus(400);
        }

        if (!fs.existsSync(filePath)) {
            return response.sendStatus(404);
        }

        const data = await processCharacter(item, request.user.directories, { shallow: false });
        let fileStat;
        try {
            fileStat = fs.statSync(filePath);
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return response.sendStatus(404);
            }
            throw error;
        }
        // SillyBunny: reconcile single-character date-added metadata asynchronously without blocking the event loop.
        const dateAddedByFile = await reconcileEntityDateAddedAsync(
            getEntityDateAddedRoot(request.user.directories),
            'characters',
            [{ id: item, fallback: getCharacterDateAddedFallback(fileStat) }],
        );
        data.date_added = dateAddedByFile.get(item);
        if (data.date_added === undefined) {
            return response.sendStatus(404);
        }
        // SillyBunny: see the sidecar overlay in POST /all.
        data.chat = getEntityLastChat(getEntityDateAddedRoot(request.user.directories), item) ?? data.chat;

        return response.send(data);
    } catch (err) {
        console.error(err);
        response.sendStatus(500);
    }
});

router.post('/chats', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);

        // SillyBunny: confine chat listings to a direct child directory of the user chats folder.
        const chatsDirectory = resolveCharacterChatsPath(request.user.directories.chats, request.body.avatar_url);
        if (!chatsDirectory) {
            return response.sendStatus(400);
        }
        const characterDirectory = path.basename(chatsDirectory);
        const requestedFileName = request.body.file_name
            ? sanitize(`${String(request.body.file_name).replace(/\.jsonl$/i, '')}.jsonl`)
            : '';
        const recoveryTarget = requestedFileName
            ? createCharacterChatTarget({
                chatsDirectory: request.user.directories.chats,
                backupDirectory: request.user.directories.backups,
                owner: characterDirectory,
                filename: requestedFileName,
                maxRecoveryStates: maxTotalChatBackups,
            })
            : null;

        if (!fs.existsSync(chatsDirectory)) {
            if (isChatBackupEnabled && recoveryTarget && isChatRecoverable(recoveryTarget)) {
                return response.send([{ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 }]);
            }
            return response.send({ error: true });
        }

        const files = fs.readdirSync(chatsDirectory, { withFileTypes: true });
        const jsonFiles = files.filter(file => file.isFile() && path.extname(file.name) === '.jsonl').map(file => file.name);

        if (jsonFiles.length === 0) {
            if (isChatBackupEnabled && recoveryTarget && isChatRecoverable(recoveryTarget)) {
                return response.send([{ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 }]);
            }
            return response.send([]);
        }

        if (request.body.simple) {
            // SillyBunny: list the chats without parsing every file. Clients take the newest chat by `last_mes`, so it holds the date of the last message, as in the full listing below. The recoverable target is kept as well.
            const simpleFiles = [];
            for (const file of jsonFiles) {
                let lastMes = 0;
                try {
                    lastMes = await readChatLastMessageDate(path.join(chatsDirectory, file));
                } catch {
                    lastMes = 0;
                }
                simpleFiles.push({ file_name: file, file_id: path.parse(file).name, last_mes: lastMes });
            }
            if (recoveryTarget && !simpleFiles.some(file => file.file_name === requestedFileName)) {
                const requestedChat = readChatJsonlStrict(recoveryTarget.activePath, { collectRecords: false });
                const hasRecoverableSnapshot = isChatBackupEnabled && isChatRecoverable(recoveryTarget);
                if ((requestedChat.status === 'corrupt' && requestedChat.data !== null) || hasRecoverableSnapshot) {
                    simpleFiles.push({ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 });
                }
            }
            return response.send(simpleFiles);
        }

        const jsonFilesPromise = jsonFiles.map((file) => {
            const withMetadata = !!request.body.metadata;
            const pathToFile = path.join(chatsDirectory, file);
            return getChatInfo(pathToFile, {}, withMetadata);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise)).filter(x => x.status === 'fulfilled').map(x => x.value);
        const validFiles = chatData.filter(i => i.file_name);

        if (recoveryTarget && !validFiles.some(file => file.file_name === requestedFileName)) {
            // SillyBunny: retain the persisted target so the strict load endpoint can recover or reject it.
            const requestedChat = readChatJsonlStrict(recoveryTarget.activePath);
            const hasRecoverableSnapshot = isChatBackupEnabled && isChatRecoverable(recoveryTarget);
            if ((requestedChat.status === 'corrupt' && requestedChat.data !== null) || hasRecoverableSnapshot) {
                validFiles.push({ file_name: requestedFileName, file_id: path.parse(requestedFileName).name, last_mes: 0 });
            }
        }

        return response.send(validFiles);
    } catch (error) {
        // SillyBunny: a listing failure must be distinguishable from a character that has no chats yet.
        console.error(error);
        return response.status(500).send({ error: true });
    }
});

/**
 * Gets the name for the uploaded PNG file.
 * @param {string} file File name
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @returns {string} - The name for the uploaded PNG file
 */
export function getPngName(file, directories) {
    // SillyBunny: sanitise on every platform, so that a caller that skips sanitising still gets a single file name.
    file = sanitize(file, { replacement: sanitizeSafeCharacterReplacements }) || 'character';
    // SillyBunny: drop trailing .png suffixes via endsWith() so bare ".png" and dot stems fall back to "character".
    while (file.toLowerCase().endsWith('.png')) {
        file = file.slice(0, -'.png'.length);
    }
    // SillyBunny: stripping .png can expose dots, spaces, or reserved stems such as .. from ...png, so sanitise again.
    if (!file || file === '.' || file === '..' || !sanitize(file)) {
        file = 'character';
    } else {
        file = sanitize(file, { replacement: sanitizeSafeCharacterReplacements }) || 'character';
    }
    let i = 1;
    const baseName = file;
    while (fs.existsSync(path.join(directories.characters, `${file}.png`))) {
        file = baseName + i;
        i++;
    }
    return file;
}

/**
 * Gets the preserved name for the uploaded file if the request is valid.
 * @param {import("express").Request} request - Express request object
 * @returns {string | undefined} - The preserved name if the request is valid, otherwise undefined
 */
function getPreservedName(request) {
    if (typeof request.body.preserved_name !== 'string' || request.body.preserved_name.length === 0) {
        return undefined;
    }
    const rawName = request.body.preserved_name;
    if (rawName.includes('\0')) {
        return undefined;
    }
    const parsedName = path.parse(rawName).name;
    // SillyBunny: reject dot segments, path separators, and stems that sanitise to nothing on every platform.
    if (
        !parsedName
        || parsedName === '.'
        || parsedName === '..'
        || parsedName.includes('/')
        || parsedName.includes('\\')
        || !sanitize(parsedName)
    ) {
        return undefined;
    }
    // SillyBunny: preserved names bypass getPngName, so sanitise for Windows and reject .png-suffixed stems that would alias another card in writeCharacterData.
    const safePreserved = sanitiseFilenameForWindows(parsedName);
    if (
        !safePreserved
        || safePreserved.toLowerCase().endsWith('.png')
        || !resolveCharacterAvatarPath(request.user.directories.characters, `${safePreserved}.png`)
    ) {
        return undefined;
    }
    return safePreserved;
}

router.post('/import', async function (request, response) {
    if (!request.body || !request.file) return response.sendStatus(400);

    const uploadPath = path.join(request.file.destination, request.file.filename);
    // SillyBunny: reject preserved names containing NUL bytes before recovery or import writes anything.
    if (typeof request.body.preserved_name === 'string' && request.body.preserved_name.includes('\0')) {
        fs.rmSync(uploadPath, { force: true });
        return response.sendStatus(400);
    }
    const format = request.body.file_type;
    const preservedFileName = getPreservedName(request);

    if (preservedFileName) {
        const preservedAvatarPath = resolveCharacterAvatarPath(request.user.directories.characters, `${preservedFileName}.png`);
        if (!preservedAvatarPath) {
            fs.rmSync(uploadPath, { force: true });
            return response.sendStatus(400);
        }
        // SillyBunny: recovery throws when the card's write-recovery record is damaged, and it runs before the import's try, so the error would leave the route.
        try {
            recoverFileWriteSync(preservedAvatarPath);
        } catch (error) {
            console.error('Could not recover character before import.', error);
            return response.sendStatus(500);
        }
    }

    const formatImportFunctions = {
        'yaml': importFromYaml,
        'yml': importFromYaml,
        'json': importFromJson,
        'png': importFromPng,
        'charx': importFromCharX,
        'byaf': importFromByaf,
    };

    try {
        // SillyBunny: look the format up among the listed formats only, never among the members that every object inherits.
        const importFunction = Object.hasOwn(formatImportFunctions, format) ? formatImportFunctions[format] : undefined;

        if (!importFunction) {
            throw new Error(`Unsupported format: ${format}`);
        }

        const fileName = await importFunction(uploadPath, { request, response }, preservedFileName);

        if (!fileName) {
            console.warn('Failed to import character');
            return response.sendStatus(400);
        }

        if (preservedFileName) {
            invalidateThumbnail(request.user.directories, 'avatar', `${preservedFileName}.png`);
        }

        response.send({ file_name: fileName });
    } catch (err) {
        console.error(err);
        response.send({ error: true });
    }
});

router.post('/duplicate', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body.avatar_url) {
            console.warn('avatar URL not found in request body');
            console.debug(request.body);
            return response.sendStatus(400);
        }
        const filename = resolveCharacterAvatarPath(request.user.directories.characters, request.body.avatar_url);
        if (!filename) {
            return response.sendStatus(400);
        }
        if (!fs.existsSync(filename)) {
            console.error('file for dupe not found', filename);
            return response.sendStatus(404);
        }
        let suffix = 1;
        let newFilename = filename;

        // If filename ends with a _number, increment the number
        const nameParts = path.basename(filename, path.extname(filename)).split('_');
        const lastPart = nameParts[nameParts.length - 1];

        let baseName;

        if (!isNaN(Number(lastPart)) && nameParts.length > 1) {
            suffix = parseInt(lastPart) + 1;
            baseName = nameParts.slice(0, -1).join('_'); // construct baseName without suffix
        } else {
            baseName = nameParts.join('_'); // original filename is completely the baseName
        }

        newFilename = path.join(request.user.directories.characters, `${baseName}_${suffix}${path.extname(filename)}`);

        while (fs.existsSync(newFilename)) {
            let suffixStr = '_' + suffix;
            newFilename = path.join(request.user.directories.characters, `${baseName}${suffixStr}${path.extname(filename)}`);
            suffix++;
        }

        const operationTime = Date.now();
        const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
        const newAvatarName = path.basename(newFilename);
        recoverFileWriteSync(filename);
        fs.copyFileSync(filename, newFilename, fs.constants.COPYFILE_EXCL);
        try {
            // SillyBunny: record duplicated character creation date asynchronously without blocking the event loop.
            await createEntityDateAddedAsync(dateAddedRoot, 'characters', newAvatarName, operationTime);
        } catch (metadataError) {
            console.error('Could not record date-added metadata after duplicating a character.', metadataError);
        }
        console.info(`${filename} was copied to ${newFilename}`);
        response.send({ path: path.parse(newFilename).base });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body.format || !request.body.avatar_url) {
            return response.sendStatus(400);
        }

        const filename = resolveCharacterAvatarPath(request.user.directories.characters, request.body.avatar_url);
        if (!filename) {
            return response.sendStatus(400);
        }

        if (!fs.existsSync(filename)) {
            return response.sendStatus(404);
        }

        switch (request.body.format) {
            case 'png': {
                recoverFileWriteSync(filename);
                const rawBuffer = await fsPromises.readFile(filename);
                const rawData = read(rawBuffer);
                // SillyBunny: an exported copy gives the author's URLs back for the media that an import stored.
                const mutatedData = mutateJsonString(rawData, char => {
                    unsetPrivateFields(char);
                    restoreExternalMediaUrls(char, request.user.directories);
                });
                const mutatedBuffer = write(rawBuffer, mutatedData);
                const contentType = mime.lookup(filename) || 'image/png';
                response.setHeader('Content-Type', contentType);
                response.setHeader('Content-Disposition', `attachment; filename="${encodeURI(path.basename(filename))}"`);
                return response.send(mutatedBuffer);
            }
            case 'json': {
                try {
                    const json = await readCharacterData(filename);
                    if (json === undefined) return response.sendStatus(400);
                    const jsonObject = getCharaCardV2(JSON.parse(json), request.user.directories);
                    unsetPrivateFields(jsonObject);
                    // SillyBunny: an exported copy gives the author's URLs back for the media that an import stored.
                    restoreExternalMediaUrls(jsonObject, request.user.directories);
                    return response.type('json').send(JSON.stringify(jsonObject, null, 4));
                } catch {
                    return response.sendStatus(400);
                }
            }
        }

        return response.sendStatus(400);
    } catch (err) {
        console.error('Character export failed', err);
        response.sendStatus(500);
    }
});
