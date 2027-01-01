import fs from 'node:fs';
import path from 'node:path';

import { hasPathSeparator } from './path-containment.js';
import { isPathUnderParent } from './util.js';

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
export const resolveCharacterAvatarPath = (directory, avatar) => {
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
export const resolveDirectChildDirectory = (parentRoot, childName) => {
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
export const resolveCharacterChatsPath = (chatsRoot, avatarOrStem) => {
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

// SillyBunny: require a direct child directory of chatsRoot so dot segments and ..png or ...png cannot target chatsRoot or its parent.
/**
 * Resolves a character avatar name to its strict direct child directory under the user chats directory.
 * @param {string} chatsRoot User chats directory
 * @param {unknown} avatarUrl Character avatar name from the request
 * @returns {{ characterName: string, directoryPath: string } | null} Resolved folder details, or null when invalid
 */
export function resolveCharacterChatsDirectory(chatsRoot, avatarUrl) {
    // SillyBunny: a backslash is an ordinary name character off Windows, so a card file that holds one keeps its chats folder, as upstream's validator allows.
    if (typeof avatarUrl !== 'string' || !avatarUrl || avatarUrl.includes('\0') || hasPathSeparator(avatarUrl)) {
        return null;
    }

    // SillyBunny: strip the first lower-case .png occurrence, as upstream does, so dotted card names such as Dr.PNG Special.png keep their chat folder.
    const characterName = avatarUrl.replace('.png', '');
    if (!characterName || characterName === '.' || characterName === '..' || path.basename(characterName) !== characterName) {
        return null;
    }

    const resolvedRoot = path.resolve(chatsRoot);
    const directoryPath = path.resolve(resolvedRoot, characterName);
    if (!isPathUnderParent(resolvedRoot, directoryPath) || directoryPath === resolvedRoot || path.dirname(directoryPath) !== resolvedRoot) {
        return null;
    }

    return { characterName, directoryPath };
}
