import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { clientRelativeUrl, getImageBuffers } from '../util.js';
import { getImageExtension, isImageFile, readImageSignature } from '../image-file-type.js';
// SillyBunny: validate cached sprite listings against settled file stamps so same-tick directory updates miss the cache.
import { isFileStampCurrent, statFileStamp } from '../file-stamp.js';

/**
 * Gets the path to the sprites folder for the provided character name
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} name - The name of the character
 * @param {boolean} isSubfolder - Whether the name contains a subfolder
 * @returns {string | null} The path to the sprites folder. Null if the name is invalid.
 */
function getSpritesPath(directories, name, isSubfolder) {
    if (isSubfolder) {
        const nameParts = name.split('/');
        const characterName = sanitize(nameParts[0]);
        const subfolderName = sanitize(nameParts[1]);

        if (!characterName || !subfolderName) {
            return null;
        }

        return path.join(directories.characters, characterName, subfolderName);
    }

    name = sanitize(name);

    if (!name) {
        return null;
    }

    return path.join(directories.characters, name);
}

/**
 * Imports base64 encoded sprites from RisuAI character data.
 * The sprites are saved in the character's sprites folder.
 * The additionalAssets and emotions are removed from the data.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {object} data RisuAI character data
 * @returns {void}
 */
export function importRisuSprites(directories, data) {
    try {
        const name = data?.data?.name;
        const risuData = data?.data?.extensions?.risuai;

        // Not a Risu AI character
        if (!risuData || !name) {
            return;
        }

        let images = [];

        if (Array.isArray(risuData.additionalAssets)) {
            images = images.concat(risuData.additionalAssets);
        }

        if (Array.isArray(risuData.emotions)) {
            images = images.concat(risuData.emotions);
        }

        // No sprites to import
        if (images.length === 0) {
            return;
        }

        // Create sprites folder if it doesn't exist
        const spritesPath = getSpritesPath(directories, name, false);

        // Invalid sprites path
        if (!spritesPath) {
            return;
        }

        // Create sprites folder if it doesn't exist
        if (!fs.existsSync(spritesPath)) {
            fs.mkdirSync(spritesPath, { recursive: true });
        }

        // Path to sprites is not a directory. This should never happen.
        if (!fs.statSync(spritesPath).isDirectory()) {
            return;
        }

        console.info(`RisuAI: Found ${images.length} sprites for ${name}. Writing to disk.`);
        const files = fs.readdirSync(spritesPath);

        outer: for (const [label, fileBase64] of images) {
            // Remove existing sprite with the same label
            for (const file of files) {
                if (path.parse(file).name === label) {
                    console.warn(`RisuAI: The sprite ${label} for ${name} already exists. Skipping.`);
                    continue outer;
                }
            }

            const filename = label + '.png';
            const pathToFile = path.join(spritesPath, sanitize(filename));
            // SillyBunny: Bun before 1.4 ignores fs.writeSync string encodings, so decode before the atomic write.
            writeFileAtomicSync(pathToFile, Buffer.from(String(fileBase64), 'base64'));
        }

        // Remove additionalAssets and emotions from data (they are now in the sprites folder)
        delete data.data.extensions.risuai.additionalAssets;
        delete data.data.extensions.risuai.emotions;
        // SillyBunny: invalidate cached sprite listing after importing RisuAI sprites.
        invalidateSpritesCache(spritesPath);
    } catch (error) {
        console.error(error);
    }
}

export const router = express.Router();

// SillyBunny: bounded file-stamp directory cache for GET /api/sprites/get with write/delete invalidation.
const MAX_SPRITES_CACHE_ENTRIES = 256;
/** @type {Map<string, { stamp: import('../file-stamp.js').FileStamp, sprites: Array<{ label: string, path: string }> }>} */
const spritesDirCache = new Map();

function invalidateSpritesCache(spritesPath) {
    if (!spritesPath) {
        return;
    }
    const resolvedPrefix = `${path.resolve(spritesPath)}\0`;
    for (const key of [...spritesDirCache.keys()]) {
        if (key.startsWith(resolvedPrefix)) {
            spritesDirCache.delete(key);
        }
    }
}

export function clearSpritesCache() {
    spritesDirCache.clear();
}

export function getSpritesCacheStats() {
    return { size: spritesDirCache.size, maxEntries: MAX_SPRITES_CACHE_ENTRIES };
}

function getCachedSprites(spritesPath, name, dirStamp) {
    const cacheKey = `${path.resolve(spritesPath)}\0${name}`;
    const cached = spritesDirCache.get(cacheKey);
    if (cached && isFileStampCurrent(cached.stamp, dirStamp)) {
        spritesDirCache.delete(cacheKey);
        spritesDirCache.set(cacheKey, cached);
        return cached.sprites.map(entry => ({ ...entry }));
    }
    return null;
}

function setCachedSprites(spritesPath, name, dirStamp, sprites) {
    const cacheKey = `${path.resolve(spritesPath)}\0${name}`;
    if (spritesDirCache.has(cacheKey)) {
        spritesDirCache.delete(cacheKey);
    } else if (spritesDirCache.size >= MAX_SPRITES_CACHE_ENTRIES) {
        const oldestKey = spritesDirCache.keys().next().value;
        spritesDirCache.delete(oldestKey);
    }
    spritesDirCache.set(cacheKey, {
        stamp: dirStamp,
        sprites: sprites.map(entry => ({ ...entry })),
    });
}

router.get('/get', function (request, response) {
    const name = String(request.query.name);
    const isSubfolder = name.includes('/');
    const spritesPath = getSpritesPath(request.user.directories, name, isSubfolder);
    let sprites = [];

    try {
        if (spritesPath && fs.existsSync(spritesPath)) {
            const { stats: dirStat, stamp: dirStamp } = statFileStamp(spritesPath);
            if (dirStat.isDirectory()) {
                // SillyBunny: serve cached sprite listing when the directory's settled file stamp is unchanged.
                const cached = getCachedSprites(spritesPath, name, dirStamp);
                if (cached) {
                    return response.send(cached);
                }

                sprites = fs.readdirSync(spritesPath)
                    .filter(file => {
                        const mimeType = mime.lookup(file);
                        return mimeType && mimeType.startsWith('image/');
                    })
                    .map((file) => {
                        const pathToSprite = path.join(spritesPath, file);
                        const mtime = fs.statSync(pathToSprite).mtime?.toISOString().replace(/[^0-9]/g, '').slice(0, 14);

                        const fileName = path.parse(pathToSprite).name.toLowerCase();
                        // Extract the label from the filename via regex, which can be suffixed with a sub-name, either connected with a dash or a dot.
                        // Examples: joy.png, joy-1.png, joy.expressive.png
                        const label = fileName.match(/^(.+?)(?:[-\\.].*?)?$/)?.[1] ?? fileName;

                        return {
                            label: label,
                            path: clientRelativeUrl(request.user.directories.root, pathToSprite) + (mtime ? `?t=${mtime}` : ''),
                        };
                    });

                setCachedSprites(spritesPath, name, dirStamp, sprites);
            }
        }
    } catch (err) {
        console.error(err);
    }
    return response.send(sprites);
});

router.post('/delete', async (request, response) => {
    const label = request.body.label;
    const name = String(request.body.name);
    const isSubfolder = name.includes('/');
    const spriteName = request.body.spriteName || label;

    if (!spriteName || !name) {
        return response.sendStatus(400);
    }

    try {
        const spritesPath = getSpritesPath(request.user.directories, name, isSubfolder);

        // No sprites folder exists, or not a directory
        if (!spritesPath || !fs.existsSync(spritesPath) || !fs.statSync(spritesPath).isDirectory()) {
            return response.sendStatus(404);
        }

        const files = fs.readdirSync(spritesPath);

        // Remove existing sprite with the same label
        for (const file of files) {
            if (path.parse(file).name === spriteName) {
                fs.unlinkSync(path.join(spritesPath, file));
            }
        }

        // SillyBunny: invalidate cached sprite listing after delete.
        invalidateSpritesCache(spritesPath);
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/upload-zip', async (request, response) => {
    const file = request.file;
    const name = String(request.body.name);
    const isSubfolder = name.includes('/');

    if (!file || !name) {
        return response.sendStatus(400);
    }

    try {
        const spritesPath = getSpritesPath(request.user.directories, name, isSubfolder);

        // Invalid sprites path
        if (!spritesPath) {
            return response.sendStatus(400);
        }

        // Create sprites folder if it doesn't exist
        if (!fs.existsSync(spritesPath)) {
            fs.mkdirSync(spritesPath, { recursive: true });
        }

        // Path to sprites is not a directory. This should never happen.
        if (!fs.statSync(spritesPath).isDirectory()) {
            return response.sendStatus(404);
        }

        const spritePackPath = path.join(file.destination, file.filename);
        // SillyBunny: a sprite keeps the extension of its name in the pack, which decides how the server serves it, so store only images of that type. The check reads the sanitized name, because sanitizing can cut the end of a long name.
        const sprites = (await getImageBuffers(spritePackPath)).filter(([filename, buffer]) => isImageFile(path.extname(sanitize(filename)), buffer));
        const files = fs.readdirSync(spritesPath);

        for (const [filename, buffer] of sprites) {
            // Remove existing sprite with the same label
            const existingFile = files.find(file => path.parse(file).name === path.parse(filename).name);

            if (existingFile) {
                fs.unlinkSync(path.join(spritesPath, existingFile));
            }

            // Write sprite buffer to disk
            const pathToSprite = path.join(spritesPath, sanitize(filename));
            writeFileAtomicSync(pathToSprite, buffer);
        }

        // Remove uploaded ZIP file
        fs.unlinkSync(spritePackPath);
        // SillyBunny: invalidate cached sprite listing after zip upload.
        invalidateSpritesCache(spritesPath);
        return response.send({ ok: true, count: sprites.length });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/upload', async (request, response) => {
    const file = request.file;
    const label = request.body.label;
    const name = String(request.body.name);
    const isSubfolder = name.includes('/');
    const spriteName = request.body.spriteName || label;

    if (!file || !label || !name) {
        return response.sendStatus(400);
    }

    try {
        const spritePath = path.join(file.destination, file.filename);
        // SillyBunny: the stored extension decides how the server serves the sprite, so it must name the image type of the bytes. A sprite uploaded from a URL arrives as image.png whatever its type, so a wrong image extension is replaced and any other file is refused.
        const signature = readImageSignature(spritePath);
        const uploadedExtension = path.parse(file.originalname).ext;
        const extension = isImageFile(uploadedExtension, signature) ? uploadedExtension : getImageExtension(signature);
        const filename = sanitize(spriteName + (extension ?? ''));
        if (!isImageFile(path.extname(filename), signature)) {
            fs.unlinkSync(spritePath);
            return response.sendStatus(400);
        }

        const spritesPath = getSpritesPath(request.user.directories, name, isSubfolder);

        // Invalid sprites path
        if (!spritesPath) {
            return response.sendStatus(400);
        }

        // Create sprites folder if it doesn't exist
        if (!fs.existsSync(spritesPath)) {
            fs.mkdirSync(spritesPath, { recursive: true });
        }

        // Path to sprites is not a directory. This should never happen.
        if (!fs.statSync(spritesPath).isDirectory()) {
            return response.sendStatus(404);
        }

        const files = fs.readdirSync(spritesPath);

        // Remove existing sprite with the same label
        for (const file of files) {
            if (path.parse(file).name === spriteName) {
                fs.unlinkSync(path.join(spritesPath, file));
            }
        }

        const pathToFile = path.join(spritesPath, filename);
        // Copy uploaded file to sprites folder
        fs.cpSync(spritePath, pathToFile);
        // Remove uploaded file
        fs.unlinkSync(spritePath);
        // SillyBunny: invalidate cached sprite listing after upload.
        invalidateSpritesCache(spritesPath);
        return response.send({ ok: true });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
