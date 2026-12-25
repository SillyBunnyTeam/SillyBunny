import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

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

/**
 * Resolves a path to its canonical spelling (the long name on Windows 8.3 short
 * paths). Native realpath fails with EISDIR on Windows volumes that the Mount
 * Manager does not know (RAM disks, some encrypted and network mounts), where the
 * JS walk works, so any error but ENOENT and ENOTDIR retries with the JS walk.
 * Callers rely on ENOENT and ENOTDIR to tell a missing path from a broken one.
 * @param {string} targetPath
 * @returns {string}
 */
export function realpathSyncWithFallback(targetPath) {
    if (typeof fs.realpathSync.native !== 'function') {
        return fs.realpathSync(targetPath);
    }

    try {
        return fs.realpathSync.native(targetPath);
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            throw error;
        }
        return fs.realpathSync(targetPath);
    }
}

function toComparablePath(targetPath) {
    const trimmed = typeof targetPath === 'string' ? targetPath.trim() : '';
    if (!trimmed) {
        return null;
    }

    const resolved = path.resolve(trimmed);
    try {
        return realpathSyncWithFallback(resolved);
    } catch {
        // A path that cannot be resolved (missing or unreadable) has no canonical form, so it compares by its resolved spelling.
        // Every error is caught because the supervisor calls this while it watches a child, where a throw would end the supervisor.
        return resolved;
    }
}

/**
 * Tells whether two paths name the same location: aliases (symlinked parents,
 * Windows 8.3 short names) and, on Windows, letter case do not matter.
 * @param {unknown} leftPath
 * @param {unknown} rightPath
 * @returns {boolean}
 */
export function areSameCanonicalPath(leftPath, rightPath) {
    const left = toComparablePath(leftPath);
    const right = toComparablePath(rightPath);
    if (!left || !right) {
        return false;
    }

    return process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}
