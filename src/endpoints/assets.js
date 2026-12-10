import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';

import mime from 'mime-types';
import express from 'express';
import sanitize from 'sanitize-filename';

import { UNSAFE_EXTENSIONS } from '../constants.js';
import { clientRelativePath, isValidUrl } from '../util.js';
// SillyBunny: validate cached asset directory listings against settled file stamps so same-tick updates miss the cache.
import { isFileStampCurrent, statFileStamp } from '../file-stamp.js';
import { getHostFromUrl, isHostWhitelisted } from './content-manager.js';
// SillyBunny: download remote assets through the Bun/Node-safe untrusted fetch helper with checked redirects.
import { discardUntrustedResponseBody, fetchUntrustedUrl } from '../provider-url-validation.js';

const VALID_CATEGORIES = ['bgm', 'ambient', 'blip', 'live2d', 'vrm', 'character', 'temp'];

/**
 * Validates the input filename for the asset.
 * @param {string} inputFilename Input filename
 * @returns {{error: boolean, message?: string}} Whether validation failed, and why if so
 */
export function validateAssetFileName(inputFilename) {
    // SillyBunny: the regular expression converts other values to text, which can throw, and later checks need a string.
    if (typeof inputFilename !== 'string' || !/^[a-zA-Z0-9_\-.]+$/.test(inputFilename)) {
        return {
            error: true,
            message: 'Illegal character in filename; only alphanumeric, \'_\', \'-\' are accepted.',
        };
    }

    const inputExtension = path.extname(inputFilename).toLowerCase();
    if (UNSAFE_EXTENSIONS.some(ext => ext === inputExtension)) {
        return {
            error: true,
            message: 'Forbidden file extension.',
        };
    }

    if (inputFilename.startsWith('.')) {
        return {
            error: true,
            message: 'Filename cannot start with \'.\'',
        };
    }

    if (sanitize(inputFilename) !== inputFilename) {
        return {
            error: true,
            message: 'Reserved or long filename.',
        };
    }

    return { error: false };
}

/**
 * Recursive function to get files
 * @param {string} dir - The directory to search for files
 * @param {string[]} files - The array of files to return
 * @param {Map<string, import('../file-stamp.js').FileStamp | null>|null} [dirStamps] - Optional map collecting pre-read directory stamps
 * @returns {string[]} - The array of files
 */
function getFiles(dir, files = [], dirStamps = null) {
    // SillyBunny: stamp each traversed directory before listing it so writes during or within the racy window miss the cache.
    if (dirStamps) {
        if (!recordDirStamp(dir, dirStamps)) {
            return files;
        }
    } else if (!fs.existsSync(dir)) {
        return files;
    }

    // Get an array of all files and directories in the passed directory using fs.readdirSync
    const fileList = fs.readdirSync(dir, { withFileTypes: true });
    // Create the full path of the file/directory by concatenating the passed directory and file/directory name
    for (const file of fileList) {
        const name = path.join(dir, file.name);
        // Check if the current file/directory is a directory using fs.statSync
        if (file.isDirectory()) {
            // If it is a directory, recursively call the getFiles function with the directory path and the files array
            getFiles(name, files, dirStamps);
        } else {
            // If it is a file, push the full path to the files array
            files.push(name);
        }
    }
    return files;
}

/**
 * Ensure that the asset folders exist.
 * @param {import('../users.js').UserDirectoryList} directories - The user's directories
 */
function ensureFoldersExist(directories) {
    const folderPath = path.join(directories.assets);

    for (const category of VALID_CATEGORIES) {
        const assetCategoryPath = path.join(folderPath, category);
        if (fs.existsSync(assetCategoryPath) && !fs.statSync(assetCategoryPath).isDirectory()) {
            fs.unlinkSync(assetCategoryPath);
        }
        if (!fs.existsSync(assetCategoryPath)) {
            fs.mkdirSync(assetCategoryPath, { recursive: true });
        }
    }
}

export const router = express.Router();

// SillyBunny: bounded file-stamp directory listing cache for /api/assets/get and /api/assets/character with write/delete invalidation.
const MAX_ASSETS_CACHE_ENTRIES = 128;
/** @type {Map<string, { stamps: Array<[string, import('../file-stamp.js').FileStamp | null]>, value: any }>} */
const assetsListingCache = new Map();

/**
 * Stamps a directory before listing it and stores `null` for missing or non-directory paths so creating them later misses the cache.
 * @param {string} dirPath
 * @param {Map<string, import('../file-stamp.js').FileStamp | null>} dirStamps
 * @returns {boolean} True when `dirPath` exists as a directory
 */
function recordDirStamp(dirPath, dirStamps) {
    const normalized = path.resolve(dirPath);
    if (dirStamps.has(normalized)) {
        return dirStamps.get(normalized) !== null;
    }
    try {
        const { stats, stamp } = statFileStamp(normalized);
        if (!stats.isDirectory()) {
            dirStamps.set(normalized, null);
            return false;
        }
        dirStamps.set(normalized, stamp);
        return true;
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            dirStamps.set(normalized, null);
            return false;
        }
        throw error;
    }
}

function areDirStampsFresh(stamps) {
    for (const [dirPath, expectedStamp] of stamps) {
        try {
            const { stats, stamp } = statFileStamp(dirPath);
            if (!stats.isDirectory()) {
                if (expectedStamp !== null) {
                    return false;
                }
                continue;
            }
            if (expectedStamp === null || !isFileStampCurrent(expectedStamp, stamp)) {
                return false;
            }
        } catch (error) {
            if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
                if (expectedStamp !== null) {
                    return false;
                }
                continue;
            }
            return false;
        }
    }
    return true;
}

function getCachedAssetsListing(cacheKey) {
    const cached = assetsListingCache.get(cacheKey);
    if (!cached) {
        return null;
    }
    if (!areDirStampsFresh(cached.stamps)) {
        assetsListingCache.delete(cacheKey);
        return null;
    }
    assetsListingCache.delete(cacheKey);
    assetsListingCache.set(cacheKey, cached);
    return structuredClone(cached.value);
}

function setCachedAssetsListing(cacheKey, dirStamps, value) {
    if (assetsListingCache.has(cacheKey)) {
        assetsListingCache.delete(cacheKey);
    } else if (assetsListingCache.size >= MAX_ASSETS_CACHE_ENTRIES) {
        const oldestKey = assetsListingCache.keys().next().value;
        assetsListingCache.delete(oldestKey);
    }
    assetsListingCache.set(cacheKey, {
        stamps: [...dirStamps.entries()],
        value: structuredClone(value),
    });
}

function invalidateAssetsCacheForRoot(assetsRoot) {
    if (!assetsRoot) {
        return;
    }
    const resolvedRoot = path.resolve(assetsRoot);
    for (const key of [...assetsListingCache.keys()]) {
        if (key === `assets:${resolvedRoot}` || key.startsWith(`char:${resolvedRoot}\0`)) {
            assetsListingCache.delete(key);
        }
    }
}

export function clearAssetsCache() {
    assetsListingCache.clear();
}

export function getAssetsCacheStats() {
    return { size: assetsListingCache.size, maxEntries: MAX_ASSETS_CACHE_ENTRIES };
}

/**
 * HTTP POST handler function to retrieve name of all files of a given folder path.
 *
 * @param {Object} request - HTTP Request object. Require folder path in query
 * @param {Object} response - HTTP Response object will contain a list of file path.
 *
 * @returns {void}
 */
router.post('/get', async (request, response) => {
    const folderPath = path.join(request.user.directories.assets);
    let output = {};

    try {
        if (fs.existsSync(folderPath) && fs.statSync(folderPath).isDirectory()) {
            // SillyBunny: serve cached asset inventory when all watched directory settled file stamps match.
            const cacheKey = `assets:${path.resolve(folderPath)}`;
            const cachedOutput = getCachedAssetsListing(cacheKey);
            if (cachedOutput !== null) {
                // SillyBunny: send JSON explicitly to prevent content-type sniffing.
                return response.json(cachedOutput);
            }

            ensureFoldersExist(request.user.directories);
            /** @type {Map<string, import('../file-stamp.js').FileStamp | null>} */
            const dirStamps = new Map();
            recordDirStamp(folderPath, dirStamps);

            const folders = fs.readdirSync(folderPath, { withFileTypes: true })
                .filter(file => file.isDirectory());

            for (const { name: folder } of folders) {
                if (folder == 'temp')
                    continue;

                // Live2d assets
                if (folder == 'live2d') {
                    output[folder] = [];
                    const live2d_folder = path.normalize(path.join(folderPath, folder));
                    const files = getFiles(live2d_folder, [], dirStamps);
                    //console.debug("FILE FOUND:",files)
                    for (let file of files) {
                        if (file.includes('model') && file.endsWith('.json')) {
                            //console.debug("Asset live2d model found:",file)
                            output[folder].push(clientRelativePath(request.user.directories.root, file));
                        }
                    }
                    continue;
                }

                // VRM assets
                if (folder == 'vrm') {
                    output[folder] = { 'model': [], 'animation': [] };
                    recordDirStamp(path.join(folderPath, 'vrm'), dirStamps);
                    // Extract models
                    const vrm_model_folder = path.normalize(path.join(folderPath, 'vrm', 'model'));
                    let files = getFiles(vrm_model_folder, [], dirStamps);
                    //console.debug("FILE FOUND:",files)
                    for (let file of files) {
                        if (!file.endsWith('.placeholder')) {
                            //console.debug("Asset VRM model found:",file)
                            output.vrm.model.push(clientRelativePath(request.user.directories.root, file));
                        }
                    }

                    // Extract models
                    const vrm_animation_folder = path.normalize(path.join(folderPath, 'vrm', 'animation'));
                    files = getFiles(vrm_animation_folder, [], dirStamps);
                    //console.debug("FILE FOUND:",files)
                    for (let file of files) {
                        if (!file.endsWith('.placeholder')) {
                            //console.debug("Asset VRM animation found:",file)
                            output.vrm.animation.push(clientRelativePath(request.user.directories.root, file));
                        }
                    }
                    continue;
                }

                // Other assets (bgm/ambient/blip)
                const subFolderPath = path.join(folderPath, folder);
                recordDirStamp(subFolderPath, dirStamps);
                const files = fs.readdirSync(subFolderPath)
                    .filter(filename => {
                        return filename != '.placeholder';
                    });
                output[folder] = [];
                for (const file of files) {
                    output[folder].push(`assets/${folder}/${file}`);
                }
            }

            // SillyBunny: populate bounded file-stamp cache with pre-read stamps for the scanned asset folders.
            setCachedAssetsListing(cacheKey, dirStamps, output);
        }
    } catch (err) {
        console.error(err);
    }
    // SillyBunny: send JSON explicitly to prevent content-type sniffing.
    return response.json(output);
});

/**
 * HTTP POST handler function to download the requested asset.
 *
 * @param {Object} request - HTTP Request object, expects a url, a category and a filename.
 * @param {Object} response - HTTP Response only gives status.
 *
 * @returns {void}
 */
router.post('/download', async (request, response) => {
    try {
        if (!isValidUrl(request.body.url)) {
            console.warn('Asset download failed: Must be a valid URL');
            return response.sendStatus(400);
        }

        const url = String(request.body.url);
        const inputCategory = request.body.category;

        const host = getHostFromUrl(url);
        if (!isHostWhitelisted(host)) {
            console.error(`Received an import for "${host}", but site is not whitelisted. This domain must be added to the config key "whitelistImportDomains" to allow import from this source.`);
            return response.sendStatus(404);
        }

        // Check category
        let category = null;
        // SillyBunny: loose equality converts an object category to text, which can throw.
        for (let i of VALID_CATEGORIES)
            if (i === inputCategory)
                category = i;

        if (category === null) {
            console.error('Bad request: unsupported asset category.');
            return response.sendStatus(400);
        }

        // Validate filename
        ensureFoldersExist(request.user.directories);
        const validation = validateAssetFileName(request.body.filename);
        if (validation.error)
            return response.status(400).send(validation.message);

        const temp_path = path.join(request.user.directories.assets, 'temp', request.body.filename);
        const file_path = path.join(request.user.directories.assets, category, request.body.filename);
        console.info('Request received to download', url, 'to', file_path);

        // Download to temp
        // SillyBunny: use fetchUntrustedUrl so redirect hops stay inside whitelistImportDomains on both Node and Bun.
        // The operator lists these hosts on purpose, so one may be local or on the LAN (the shipped list has localhost). The per-hop whitelist check is the boundary, not the private-address agent.
        let res = null;
        try {
            res = await fetchUntrustedUrl(url, {
                validateUrl: nextUrl => isHostWhitelisted(nextUrl.hostname),
                allowPrivateAddresses: true,
            });
            if (!res.ok || res.body === null) {
                discardUntrustedResponseBody(res);
                throw new Error(`Unexpected response ${res.statusText}`);
            }
            const destination = path.resolve(temp_path);
            // Delete if previous download failed
            if (fs.existsSync(temp_path)) {
                await fs.promises.unlink(temp_path);
            }
            const fileStream = fs.createWriteStream(destination, { flags: 'wx' });
            // SillyBunny: pipe() leaves an error from the download body unhandled, and the file stream then never finishes.
            // @ts-ignore
            await pipeline(res.body, fileStream);
        } catch (downloadError) {
            discardUntrustedResponseBody(res);
            throw downloadError;
        }

        if (category === 'character') {
            const fileContent = fs.readFileSync(temp_path);
            const contentType = mime.lookup(temp_path) || 'application/octet-stream';
            response.setHeader('Content-Type', contentType);
            response.send(fileContent);
            fs.unlinkSync(temp_path);
            return;
        }

        // Move into asset place
        console.info('Download finished, moving file from', temp_path, 'to', file_path);
        fs.copyFileSync(temp_path, file_path);
        fs.unlinkSync(temp_path);
        // SillyBunny: invalidate cached asset directory listing after download.
        invalidateAssetsCacheForRoot(request.user.directories.assets);
        response.sendStatus(200);
    } catch (error) {
        console.error(error);
        // SillyBunny: the character branch answers before it removes the temp file, so an error after that must not answer again.
        if (!response.headersSent) {
            response.sendStatus(500);
        }
    }
});

/**
 * HTTP POST handler function to delete the requested asset.
 *
 * @param {Object} request - HTTP Request object, expects a category and a filename
 * @param {Object} response - HTTP Response only gives stats.
 *
 * @returns {void}
 */
router.post('/delete', async (request, response) => {
    const inputCategory = request.body.category;

    // Check category
    let category = null;
    // SillyBunny: loose equality converts an object category to text, which can throw before the try block.
    for (let i of VALID_CATEGORIES)
        if (i === inputCategory)
            category = i;

    if (category === null) {
        console.error('Bad request: unsupported asset category.');
        return response.sendStatus(400);
    }

    // Validate filename
    const validation = validateAssetFileName(request.body.filename);
    if (validation.error)
        return response.status(400).send(validation.message);

    const file_path = path.join(request.user.directories.assets, category, request.body.filename);
    console.info('Request received to delete', category, file_path);

    try {
        if (!fs.existsSync(file_path)) {
            console.error('Asset not found.');
            return response.sendStatus(400);
        }

        await fs.promises.unlink(file_path);
        // SillyBunny: invalidate cached asset directory listing after delete.
        invalidateAssetsCacheForRoot(request.user.directories.assets);
        console.info('Asset deleted.');
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

///////////////////////////////
/**
 * HTTP POST handler function to retrieve a character background music list.
 *
 * @param {Object} request - HTTP Request object, expects a character name in the query.
 * @param {Object} response - HTTP Response object will contain a list of audio file path.
 *
 * @returns {void}
 */
router.post('/character', async (request, response) => {
    // SillyBunny: an extended query string can make name an object, whose conversion to text can throw before the try block.
    if (typeof request.query.name !== 'string') return response.sendStatus(400);

    // For backwards compatibility, don't reject invalid character names, just sanitize them
    const name = sanitize(request.query.name.toString());
    const inputCategory = request.query.category;

    // Check category
    let category = null;
    // SillyBunny: loose equality converts an object category to text, which can throw before the try block.
    for (let i of VALID_CATEGORIES)
        if (i === inputCategory)
            category = i;

    if (category === null) {
        console.error('Bad request: unsupported asset category.');
        return response.sendStatus(400);
    }

    const folderPath = path.join(request.user.directories.characters, name, category);

    let output = [];
    try {
        if (fs.existsSync(folderPath) && fs.statSync(folderPath).isDirectory()) {
            // SillyBunny: serve cached character asset listing when directory settled file stamps match.
            const cacheKey = `char:${path.resolve(folderPath)}\0${name}\0${category}`;
            const cachedOutput = getCachedAssetsListing(cacheKey);
            if (cachedOutput !== null) {
                // SillyBunny: send JSON explicitly to prevent content-type sniffing.
                return response.json(cachedOutput);
            }

            /** @type {Map<string, import('../file-stamp.js').FileStamp | null>} */
            const dirStamps = new Map();
            recordDirStamp(folderPath, dirStamps);

            // Live2d assets
            if (category == 'live2d') {
                const folders = fs.readdirSync(folderPath, { withFileTypes: true });
                for (const folderInfo of folders) {
                    if (!folderInfo.isDirectory()) continue;

                    const modelFolder = folderInfo.name;
                    const live2dModelPath = path.join(folderPath, modelFolder);
                    recordDirStamp(live2dModelPath, dirStamps);
                    for (let file of fs.readdirSync(live2dModelPath)) {
                        //console.debug("Character live2d model found:", file)
                        if (file.includes('model') && file.endsWith('.json'))
                            output.push(path.join('characters', name, category, modelFolder, file));
                    }
                }
                // SillyBunny: populate bounded file-stamp cache with pre-read stamps for all scanned subdirectories.
                setCachedAssetsListing(cacheKey, dirStamps, output);
                return response.json(output);
            }

            // Other assets
            const files = fs.readdirSync(folderPath)
                .filter(filename => {
                    return filename != '.placeholder';
                });

            for (let i of files)
                output.push(`/characters/${name}/${category}/${i}`);

            // SillyBunny: populate bounded file-stamp cache with the pre-read stamp for the scanned directory.
            setCachedAssetsListing(cacheKey, dirStamps, output);
        }
        return response.json(output);
    } catch (err) {
        console.error(err);
        return response.sendStatus(500);
    }
});
