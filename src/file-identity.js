import process from 'node:process';

const WINDOWS_ZERO_PATH_STAT_DEV_FIXED_UV_MINOR = 51;

/**
 * Windows builds of libuv before 1.51.0 can report `st_dev` as 0 on path-based `stat` and `lstat` while `fstat`
 * fills it in. The fix (libuv#4698) first shipped in 1.51.0, so Node.js 22.13.0 (libuv 1.49.2) and the
 * Node.js 23.7.0 to 24.1.0 range (libuv 1.50.0) are all affected.
 * @param {{ platform?: NodeJS.Platform, uvVersion?: string }} [options]
 * @returns {boolean} True when path-based stat calls on this runtime can report `dev === 0`.
 */
export function hasWindowsPathStatZeroDev({
    platform = process.platform,
    uvVersion = process.versions?.uv,
} = {}) {
    if (platform !== 'win32' || typeof uvVersion !== 'string') {
        return false;
    }

    const match = /^(\d+)\.(\d+)/.exec(uvVersion.trim());
    if (!match) {
        return false;
    }

    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major < 1 || (major === 1 && minor < WINDOWS_ZERO_PATH_STAT_DEV_FIXED_UV_MINOR);
}

// The runtime does not change while the process runs, so the identity checks read this instead of parsing the version each time.
export const runtimeHasZeroPathStatDev = hasWindowsPathStatZeroDev();

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidNumericId(value) {
    if (typeof value === 'bigint') {
        return value >= 0n;
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) && value >= 0;
    }
    if (typeof value === 'string') {
        return /^\d+$/.test(value);
    }
    return false;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isZeroNumericId(value) {
    if (typeof value === 'string') {
        return /^0+$/.test(value);
    }
    return value === 0n || value === 0;
}

/**
 * @param {unknown} value
 * @returns {bigint | null}
 */
function toBigIntOrNull(value) {
    if (typeof value === 'bigint') {
        return value >= 0n ? value : null;
    }
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
    }
    if (typeof value === 'string' && /^\d+$/.test(value)) {
        return BigInt(value);
    }
    return null;
}

/**
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
function sameNumericId(left, right) {
    if (!isValidNumericId(left) || !isValidNumericId(right)) {
        return false;
    }
    if (typeof left === 'number' && typeof right === 'number') {
        return left === right;
    }
    const leftBig = toBigIntOrNull(left);
    const rightBig = toBigIntOrNull(right);
    return leftBig !== null && rightBig !== null && leftBig === rightBig;
}

/**
 * Compares two `dev` values from stat or identity records.
 * On POSIX and on Windows runtimes with libuv >= 1.51, requires exact equality.
 * On Windows runtimes with libuv < 1.51, treats a `0` path-stat `dev` as compatible with a non-zero `fstat` `dev`.
 * @param {bigint | number | string | null | undefined} firstDev
 * @param {bigint | number | string | null | undefined} secondDev
 * @param {{ allowZeroDev?: boolean }} [options]
 * @returns {boolean}
 */
export function sameFileDev(firstDev, secondDev, { allowZeroDev = runtimeHasZeroPathStatDev } = {}) {
    if (!isValidNumericId(firstDev) || !isValidNumericId(secondDev)) {
        return false;
    }
    if (sameNumericId(firstDev, secondDev)) {
        return true;
    }
    return Boolean(allowZeroDev && (isZeroNumericId(firstDev) || isZeroNumericId(secondDev)));
}

/**
 * Checks whether two stat objects or `{ dev, ino }` identity records refer to the same underlying file.
 * When `allowZeroDev` is true (Windows libuv < 1.51) and either side reports `dev === 0`, `dev` is treated
 * as compatible only alongside a non-zero matching `ino` (and matching creation timestamps when
 * `requireMatchingBirthtime` is set).
 * @param {{ dev?: bigint | number | string, ino?: bigint | number | string, birthtimeNs?: bigint, birthtimeMs?: number | bigint } | null | undefined} firstStats
 * @param {{ dev?: bigint | number | string, ino?: bigint | number | string, birthtimeNs?: bigint, birthtimeMs?: number | bigint } | null | undefined} secondStats
 * @param {{ allowZeroDev?: boolean, requireNonZeroIno?: boolean, requireMatchingBirthtime?: boolean }} [options]
 * @returns {boolean}
 */
export function sameFileIdentity(firstStats, secondStats, {
    allowZeroDev = runtimeHasZeroPathStatDev,
    requireNonZeroIno = false,
    requireMatchingBirthtime = false,
} = {}) {
    if (!firstStats || !secondStats) {
        return false;
    }
    if (!sameNumericId(firstStats.ino, secondStats.ino)) {
        return false;
    }
    if (!sameFileDev(firstStats.dev, secondStats.dev, { allowZeroDev })) {
        return false;
    }

    const usesZeroDevTolerance = allowZeroDev && (isZeroNumericId(firstStats.dev) || isZeroNumericId(secondStats.dev));
    if ((requireNonZeroIno || usesZeroDevTolerance) && isZeroNumericId(firstStats.ino)) {
        return false;
    }

    if (requireMatchingBirthtime && usesZeroDevTolerance) {
        if (typeof firstStats.birthtimeNs === 'bigint' && typeof secondStats.birthtimeNs === 'bigint') {
            if (firstStats.birthtimeNs !== secondStats.birthtimeNs) {
                return false;
            }
        } else if (typeof firstStats.birthtimeMs === 'number' && typeof secondStats.birthtimeMs === 'number'
            && Number.isFinite(firstStats.birthtimeMs) && Number.isFinite(secondStats.birthtimeMs)) {
            if (firstStats.birthtimeMs !== secondStats.birthtimeMs) {
                return false;
            }
        } else {
            return false;
        }
    }

    return true;
}
