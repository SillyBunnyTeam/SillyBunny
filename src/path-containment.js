import path from 'node:path';

export function isPathInside(parentPath, candidatePath, { allowEqual = false } = {}) {
    const relativePath = path.relative(parentPath, candidatePath);

    if (!relativePath) {
        return allowEqual;
    }

    return relativePath !== '..'
        && !relativePath.startsWith(`..${path.sep}`)
        && !path.isAbsolute(relativePath);
}

/**
 * Tells whether a file name holds a character that separates path segments on a platform.
 * A backslash separates segments only on Windows; elsewhere it is an ordinary character of a file name.
 * @param {string} name File or folder name
 * @param {NodeJS.Platform} [platform] Platform to judge by
 * @returns {boolean} True if the name would be read as more than one path segment
 */
export function hasPathSeparator(name, platform = process.platform) {
    return name.includes('/') || (platform === 'win32' && name.includes('\\'));
}
