import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import nodeModule from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const defaultRepoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PRIVATE_DIRECTORY_MODE = 0o700;
const GROUP_AND_OTHERS_WRITE = 0o022;
const POSIX_PRIVATE_DIRECTORY_RULE = 'must be owned by the current user and not writable by group or others';
const WINDOWS_PRIVATE_DIRECTORY_RULE = 'must be owned by and only writable by the current user or Windows administrators';
const WINDOWS_ACL_COMMAND_TIMEOUT_MS = 15_000;
const WINDOWS_SYSTEM_SID = 'S-1-5-18';
const WINDOWS_LOCAL_SERVICE_SID = 'S-1-5-19';
const WINDOWS_NETWORK_SERVICE_SID = 'S-1-5-20';
const WINDOWS_ADMINISTRATORS_SID = 'S-1-5-32-544';
const WINDOWS_PURGE_PENDING_MARKER = '.sillybunny-purge-pending';
const WINDOWS_SID_RE = /^S-\d+(?:-\d+)+$/i;

// Bitmask of Windows NTFS directory/file rights that grant read, list, traverse, execute, or sync access only:
// FILE_LIST_DIRECTORY (0x1), FILE_READ_EA (0x8), FILE_TRAVERSE (0x20), FILE_READ_ATTRIBUTES (0x80),
// READ_CONTROL (0x20000), SYNCHRONIZE (0x100000), GENERIC_EXECUTE (0x20000000), GENERIC_READ (0x80000000).
const WINDOWS_SAFE_READ_ONLY_ACCESS_MASK = 0xA01200A9 >>> 0;

// SDDL two-letter codes whose bits stay within WINDOWS_SAFE_READ_ONLY_ACCESS_MASK on NTFS directories.
// Directory Service codes LC (0x4) and RP (0x10) are excluded because NTFS maps them to FILE_ADD_SUBDIRECTORY and FILE_WRITE_EA.
const WINDOWS_SAFE_READ_ONLY_RIGHTS = new Set(['GR', 'GX', 'FR', 'FX', 'RC', 'CC', 'SW', 'WP', 'LO']);
const WINDOWS_DENY_ACE_TYPES = new Set(['D', 'OD', 'XD']);
const WINDOWS_ALLOW_ACE_TYPES = new Set(['A', 'OA']);
const WINDOWS_EXTRA_TRUSTED_TRUSTEES = new Set(['CO', 'S-1-3-0', 'OW', 'S-1-3-4']);

/** @type {string | null | undefined} */
let cachedWindowsUserSid;

/**
 * @param {NodeJS.Platform} platform
 * @returns {string}
 */
function getPrivateDirectoryRule(platform) {
    return platform === 'win32' ? WINDOWS_PRIVATE_DIRECTORY_RULE : POSIX_PRIVATE_DIRECTORY_RULE;
}

/**
 * Resolves a Windows system executable under System32 so CWD or PATH cannot shadow it.
 * @param {...string} segments Path segments under System32
 * @returns {string}
 */
function resolveWindowsSystemBinary(...segments) {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
    return path.join(systemRoot, 'System32', ...segments);
}

/**
 * Returns the SDDL principals trusted to own or hold write access to a Windows compile-cache directory.
 * Built-in local Administrator (RID -500) is encoded by Windows as `LA`; service accounts map to `LS`/`NS`.
 * @param {string} userSid Normalized uppercase user SID
 * @returns {Set<string>}
 */
function getCoreTrustedWindowsPrincipals(userSid) {
    const coreTrusted = new Set([userSid, 'SY', WINDOWS_SYSTEM_SID, 'BA', WINDOWS_ADMINISTRATORS_SID, 'LA']);
    if (userSid === WINDOWS_LOCAL_SERVICE_SID) {
        coreTrusted.add('LS');
    } else if (userSid === WINDOWS_NETWORK_SERVICE_SID) {
        coreTrusted.add('NS');
    }
    return coreTrusted;
}

/**
 * Resolves the current Windows user's SID via `whoami /user` (cached for the process lifetime).
 * @returns {string | null}
 */
function getCurrentWindowsUserSid() {
    if (cachedWindowsUserSid !== undefined) {
        return cachedWindowsUserSid;
    }

    try {
        const output = execFileSync(resolveWindowsSystemBinary('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
            timeout: WINDOWS_ACL_COMMAND_TIMEOUT_MS,
        }).trim();
        const match = /"(S-\d+(?:-\d+)+)"\s*$/i.exec(output);
        cachedWindowsUserSid = match ? match[1].toUpperCase() : null;
    } catch {
        cachedWindowsUserSid = null;
    }

    return cachedWindowsUserSid;
}

/**
 * Reads the locale-independent Owner + DACL SDDL for a Windows directory, failing closed on reparse points.
 * `icacls /save` omits the object owner (`O:`), so Windows PowerShell's .NET DirectorySecurity API is used.
 * @param {string} directory Directory path
 * @returns {string | null} SDDL string (`O:...D:...`), or null when reading fails
 */
function readWindowsDirectorySddl(directory) {
    const resolvedDir = path.resolve(directory);
    const script = [
        '$ErrorActionPreference = \'Stop\';',
        '$dir = [System.IO.DirectoryInfo]::new($env:SILLYBUNNY_ACL_TARGET);',
        'if (-not $dir.Exists -or (($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) { exit 2 }',
        '$sections = [System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Access;',
        '[Console]::Out.WriteLine($dir.GetAccessControl($sections).GetSecurityDescriptorSddlForm($sections))',
    ].join(' ');

    try {
        const output = execFileSync(
            resolveWindowsSystemBinary('WindowsPowerShell', 'v1.0', 'powershell.exe'),
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
            {
                env: { ...process.env, SILLYBUNNY_ACL_TARGET: resolvedDir },
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                windowsHide: true,
                timeout: WINDOWS_ACL_COMMAND_TIMEOUT_MS,
            },
        ).trim();
        return /^O:/i.test(output) ? output : null;
    } catch {
        return null;
    }
}

/**
 * Atomically replaces a Windows directory's NTFS DACL with SYSTEM, Administrators, and the current user SID,
 * stripping both inherited and pre-existing explicit untrusted ACEs while refusing reparse points.
 * @param {string} directory Directory path
 * @param {string} userSid Current user's SID
 * @returns {boolean} True when replacing the DACL succeeded
 */
function tightenWindowsCacheDirectory(directory, userSid) {
    if (!WINDOWS_SID_RE.test(userSid)) {
        return false;
    }

    const resolvedDir = path.resolve(directory);
    const grantSids = [...new Set([
        WINDOWS_SYSTEM_SID,
        WINDOWS_ADMINISTRATORS_SID,
        userSid.toUpperCase(),
    ])];
    const daclSddl = `D:PAI${grantSids.map(sid => `(A;OICI;FA;;;${sid})`).join('')}`;
    const script = [
        '$ErrorActionPreference = \'Stop\';',
        '$dir = [System.IO.DirectoryInfo]::new($env:SILLYBUNNY_ACL_TARGET);',
        'if (-not $dir.Exists -or (($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) { exit 2 }',
        '$security = [System.Security.AccessControl.DirectorySecurity]::new();',
        '$security.SetSecurityDescriptorSddlForm($env:SILLYBUNNY_ACL_SDDL, [System.Security.AccessControl.AccessControlSections]::Access);',
        '$dir.SetAccessControl($security);',
    ].join(' ');

    try {
        execFileSync(
            resolveWindowsSystemBinary('WindowsPowerShell', 'v1.0', 'powershell.exe'),
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
            {
                env: {
                    ...process.env,
                    SILLYBUNNY_ACL_TARGET: resolvedDir,
                    SILLYBUNNY_ACL_SDDL: daclSddl,
                },
                stdio: 'ignore',
                windowsHide: true,
                timeout: WINDOWS_ACL_COMMAND_TIMEOUT_MS,
            },
        );
        return true;
    } catch {
        return false;
    }
}

/**
 * Returns true when the purge-pending sentinel exists or cannot be confirmed absent,
 * keeping a previously open directory off until all stale bytecode has been removed.
 * @param {string} directory Directory path
 * @returns {boolean}
 */
function hasPendingPurgeMarker(directory) {
    try {
        fs.lstatSync(path.join(directory, WINDOWS_PURGE_PENDING_MARKER));
        return true;
    } catch (error) {
        return error?.code !== 'ENOENT';
    }
}

/**
 * Returns true when two `lstatSync(..., { bigint: true })` objects identify the same regular non-symlink file.
 * Accepts `dev === 0n` from Windows libuv < 1.50 path stats when `ino` is non-zero and matches.
 * @param {import('node:fs').BigIntStats} left
 * @param {import('node:fs').BigIntStats} right
 * @returns {boolean}
 */
function isSameRegularFileStat(left, right) {
    return left.isFile()
        && !left.isSymbolicLink()
        && right.isFile()
        && !right.isSymbolicLink()
        && left.ino !== 0n
        && left.ino === right.ino
        && (left.dev === right.dev || left.dev === 0n || right.dev === 0n);
}

/**
 * Ensures a regular purge-pending marker file exists under its exact canonical lowercase name inside
 * a Windows cache directory. Normalizes case-insensitive NTFS aliases and replaces any non-regular entry.
 * @param {string} directory Directory path
 * @returns {boolean}
 */
function ensurePurgePendingMarker(directory) {
    const markerPath = path.join(directory, WINDOWS_PURGE_PENDING_MARKER);
    try {
        const stat = fs.lstatSync(markerPath, { bigint: true });
        if (stat.isFile() && !stat.isSymbolicLink()) {
            const entries = fs.readdirSync(directory);
            if (entries.includes(WINDOWS_PURGE_PENDING_MARKER)) {
                return true;
            }
            const lowerTarget = WINDOWS_PURGE_PENDING_MARKER.toLowerCase();
            const alias = entries.find((entry) => {
                if (entry.toLowerCase() !== lowerTarget) {
                    return false;
                }
                try {
                    const entryStat = fs.lstatSync(path.join(directory, entry), { bigint: true });
                    return isSameRegularFileStat(stat, entryStat);
                } catch {
                    return false;
                }
            });
            if (!alias) {
                return false;
            }
            try {
                fs.renameSync(path.join(directory, alias), markerPath);
                return fs.readdirSync(directory).includes(WINDOWS_PURGE_PENDING_MARKER);
            } catch {
                return false;
            }
        }
        fs.rmSync(markerPath, { recursive: true, force: true });
    } catch (error) {
        if (error?.code !== 'ENOENT') {
            return false;
        }
    }

    try {
        fs.writeFileSync(markerPath, 'purge-pending\n', { flag: 'wx' });
        return true;
    } catch {
        return false;
    }
}

/**
 * Removes pre-existing cache files and subdirectories inside a tightened directory and returns true
 * only when every remaining entry (if any) is `preserveName`.
 * @param {string} directory Directory path
 * @param {{ preserveName?: string | null }} [options]
 * @returns {boolean}
 */
function purgeDirectoryChildren(directory, { preserveName = null } = {}) {
    let entries;
    let preserveStat = null;
    try {
        if (preserveName !== null) {
            preserveStat = fs.lstatSync(path.join(directory, preserveName), { bigint: true });
            if (!preserveStat.isFile() || preserveStat.isSymbolicLink()) {
                return false;
            }
        }
        entries = fs.readdirSync(directory);
    } catch {
        return false;
    }

    const lowerPreserve = preserveName !== null ? preserveName.toLowerCase() : null;
    for (const entry of entries) {
        if (preserveName !== null && entry === preserveName) {
            continue;
        }
        if (preserveStat !== null && entry.toLowerCase() === lowerPreserve) {
            try {
                const entryStat = fs.lstatSync(path.join(directory, entry), { bigint: true });
                if (isSameRegularFileStat(preserveStat, entryStat)) {
                    continue;
                }
            } catch {
                continue;
            }
        }
        try {
            fs.rmSync(path.join(directory, entry), { recursive: true, force: true });
        } catch {
            // Continue deleting remaining entries; the final scan below decides whether the directory is clean.
        }
    }

    try {
        const remaining = fs.readdirSync(directory);
        return remaining.every(entry => preserveName !== null && entry === preserveName);
    } catch {
        return false;
    }
}

/**
 * Runs a fail-closed purge guarded by the pending marker, removing the marker only once no other
 * entries remain so locked or undeletable attacker files keep the cache disabled across restarts.
 * @param {string} directory Tightened directory path
 * @returns {boolean} True only when the directory is confirmed empty and the marker is gone
 */
function completeFailClosedPurge(directory) {
    const markerPath = path.join(directory, WINDOWS_PURGE_PENDING_MARKER);
    if (!ensurePurgePendingMarker(directory)) {
        return false;
    }
    if (!purgeDirectoryChildren(directory, { preserveName: WINDOWS_PURGE_PENDING_MARKER })) {
        return false;
    }
    try {
        fs.unlinkSync(markerPath);
    } catch (error) {
        if (error?.code !== 'ENOENT') {
            return false;
        }
    }
    if (hasPendingPurgeMarker(directory)) {
        return false;
    }
    try {
        return fs.readdirSync(directory).length === 0;
    } catch {
        return false;
    }
}

/**
 * Checks whether an SDDL rights string grants any right outside the read-only allow-list.
 * Fails closed on unrecognised tokens, reserved bits, or values wider than 32 bits.
 * @param {string} rightsRaw SDDL rights field
 * @returns {boolean} True when the rights field grants or may grant write access
 */
function hasWindowsWriteRights(rightsRaw) {
    const rights = String(rightsRaw || '').trim().toUpperCase();
    if (!rights) {
        return true;
    }

    if (/^0X[0-9A-F]{1,8}$/.test(rights)) {
        const mask = Number.parseInt(rights.slice(2), 16) >>> 0;
        return ((mask & ~WINDOWS_SAFE_READ_ONLY_ACCESS_MASK) >>> 0) !== 0;
    }

    if (rights.length % 2 !== 0 || !/^[A-Z]+$/.test(rights)) {
        return true;
    }

    for (let index = 0; index < rights.length; index += 2) {
        const token = rights.slice(index, index + 2);
        if (!WINDOWS_SAFE_READ_ONLY_RIGHTS.has(token)) {
            return true;
        }
    }
    return false;
}

/**
 * Extracts the uppercase owner SID or SDDL alias from an `O:...D:...` SDDL string.
 * @param {string | null | undefined} sddl SDDL string
 * @returns {string | null}
 */
function extractWindowsSddlOwner(sddl) {
    if (typeof sddl !== 'string') {
        return null;
    }
    const match = /^O:([A-Z0-9-]+)(?:G:[A-Z0-9-]+)?D:/i.exec(sddl.trim());
    return match ? match[1].toUpperCase() : null;
}

/**
 * Validates a Windows SDDL string for a compile-cache directory:
 * - Requires an explicit owner (`O:`) belonging to the current user, SYSTEM, Administrators, or Built-in Administrator.
 * - Rejects missing, empty, or NO_ACCESS_CONTROL DACLs (including FAT/exFAT or NULL DACLs).
 * - Requires every allow ACE granting rights outside the read-only allow-list to belong to
 *   the current user, SYSTEM, Administrators, Built-in Administrator, Creator Owner, or Owner Rights.
 * - Requires at least one allow ACE for a core trusted principal.
 * @param {string | null | undefined} sddl SDDL string (`O:...D:...`)
 * @param {string | null | undefined} currentUserSid Current user's Windows SID
 * @returns {boolean} True when the SDDL confirms the directory is owned and only writable by trusted principals
 */
export function isWindowsSddlPrivate(sddl, currentUserSid) {
    if (typeof sddl !== 'string' || typeof currentUserSid !== 'string') {
        return false;
    }
    const userSid = currentUserSid.trim().toUpperCase();
    if (!WINDOWS_SID_RE.test(userSid)) {
        return false;
    }

    const coreTrusted = getCoreTrustedWindowsPrincipals(userSid);
    const trimmed = sddl.trim();
    const sectionMatch = /^O:([A-Z0-9-]+)(?:G:[A-Z0-9-]+)?D:(.*)$/i.exec(trimmed);
    if (!sectionMatch) {
        return false;
    }

    const ownerSid = sectionMatch[1].toUpperCase();
    if (!coreTrusted.has(ownerSid)) {
        return false;
    }

    const daclAndRest = sectionMatch[2];
    const saclIndex = daclAndRest.search(/S:/i);
    const daclBody = (saclIndex === -1 ? daclAndRest : daclAndRest.slice(0, saclIndex)).trim();
    const firstParen = daclBody.indexOf('(');
    if (firstParen === -1) {
        return false;
    }

    const daclFlags = daclBody.slice(0, firstParen).trim();
    if (!/^[A-Z]*$/i.test(daclFlags)) {
        return false;
    }

    const aceStream = daclBody.slice(firstParen);
    let cursor = 0;
    let hasCoreTrustedGrant = false;

    while (cursor < aceStream.length) {
        if (aceStream[cursor] !== '(') {
            return false;
        }
        const closeIndex = aceStream.indexOf(')', cursor + 1);
        if (closeIndex === -1) {
            return false;
        }
        const aceContent = aceStream.slice(cursor + 1, closeIndex);
        if (aceContent.includes('(')) {
            return false;
        }
        cursor = closeIndex + 1;

        const fields = aceContent.split(';');
        if (fields.length !== 6) {
            return false;
        }

        const aceType = fields[0].trim().toUpperCase();
        const rights = fields[2].trim();
        const trustee = fields[5].trim().toUpperCase();

        if (WINDOWS_DENY_ACE_TYPES.has(aceType)) {
            continue;
        }
        if (!WINDOWS_ALLOW_ACE_TYPES.has(aceType) || !trustee) {
            return false;
        }

        if (coreTrusted.has(trustee)) {
            hasCoreTrustedGrant = true;
            continue;
        }
        if (WINDOWS_EXTRA_TRUSTED_TRUSTEES.has(trustee)) {
            continue;
        }
        if (hasWindowsWriteRights(rights)) {
            return false;
        }
    }

    return hasCoreTrustedGrant;
}

/**
 * A compile cache holds bytecode that Node.js runs without checking who wrote it, so a cache directory is trusted
 * only when other non-administrative users cannot write to it (POSIX owner + mode bits; Windows NTFS Owner + DACL SDDL).
 * @param {string} directory Cache directory to check
 * @param {{
 *   platform?: NodeJS.Platform,
 *   windowsUserSid?: string | null,
 *   readWindowsSddl?: (directory: string) => string | null,
 * }} [options]
 * @returns {boolean} True when the directory may hold the compile cache
 */
export function isPrivateCacheDirectory(directory, {
    platform = process.platform,
    windowsUserSid = undefined,
    readWindowsSddl = readWindowsDirectorySddl,
} = {}) {
    if (platform === 'win32') {
        const resolvedDir = path.resolve(directory);
        try {
            const stat = fs.lstatSync(resolvedDir);
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
                return false;
            }
        } catch {
            return false;
        }

        const userSid = windowsUserSid !== undefined ? windowsUserSid : getCurrentWindowsUserSid();
        if (!userSid || hasPendingPurgeMarker(resolvedDir)) {
            return false;
        }
        return isWindowsSddlPrivate(readWindowsSddl(resolvedDir), userSid);
    }

    if (typeof process.getuid !== 'function') {
        return true;
    }

    try {
        const stat = fs.statSync(directory);
        return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & GROUP_AND_OTHERS_WRITE) === 0;
    } catch {
        return false;
    }
}

/**
 * Creates the cache directory private when it is missing. A directory that exists is only
 * tightened when `tighten` is set, which is the case for SillyBunny's own default location and never for a
 * directory that the operator chose.
 * @param {string} directory Cache directory
 * @param {{
 *   tighten: boolean,
 *   platform?: NodeJS.Platform,
 *   windowsUserSid?: string | null,
 *   readWindowsSddl?: (directory: string) => string | null,
 *   tightenWindowsAcl?: (directory: string, userSid: string) => boolean,
 * }} options
 * @returns {'private' | 'check' | 'failed'} `'private'` when confirmed clean and private, `'check'` when caller should verify ACLs, or `'failed'` to fail closed immediately
 */
function preparePrivateCacheDirectory(directory, {
    tighten,
    platform = process.platform,
    windowsUserSid = undefined,
    readWindowsSddl = readWindowsDirectorySddl,
    tightenWindowsAcl = tightenWindowsCacheDirectory,
}) {
    if (platform === 'win32') {
        const resolvedDir = path.resolve(directory);
        const userSid = windowsUserSid !== undefined ? windowsUserSid : getCurrentWindowsUserSid();
        if (!userSid) {
            return 'failed';
        }
        let createdFresh = false;
        try {
            fs.mkdirSync(path.dirname(resolvedDir), { recursive: true });
            fs.mkdirSync(resolvedDir);
            createdFresh = true;
        } catch (error) {
            if (error?.code !== 'EEXIST') {
                return 'check';
            }
        }

        if (createdFresh) {
            // Place the marker before tightening so a crash or timeout after DACL replacement stays fail-closed on the next boot.
            if (!ensurePurgePendingMarker(resolvedDir)) {
                return 'failed';
            }
            if (!tightenWindowsAcl(resolvedDir, userSid)) {
                return 'failed';
            }
            if (!completeFailClosedPurge(resolvedDir)) {
                return 'failed';
            }
            return 'check';
        }

        if (!tighten) {
            return 'check';
        }

        // Refuse to follow symlinks, junctions, or non-directories before inspecting or mutating NTFS ACLs.
        try {
            const stat = fs.lstatSync(resolvedDir);
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
                return 'failed';
            }
        } catch {
            return 'failed';
        }

        // Check once before mutating ACLs so warm boots on an already-private default directory skip ACL writes.
        const currentSddl = readWindowsSddl(resolvedDir);
        if (isWindowsSddlPrivate(currentSddl, userSid)) {
            if (!hasPendingPurgeMarker(resolvedDir)) {
                return 'private';
            }
            return completeFailClosedPurge(resolvedDir) ? 'private' : 'failed';
        }

        const normalizedSid = userSid.trim().toUpperCase();
        const ownerSid = extractWindowsSddlOwner(currentSddl);
        if (!ownerSid || !WINDOWS_SID_RE.test(normalizedSid) || !getCoreTrustedWindowsPrincipals(normalizedSid).has(ownerSid)) {
            return 'failed';
        }

        // Place the marker before tightening so an interrupted purge stays fail-closed on the next boot.
        if (!ensurePurgePendingMarker(resolvedDir)) {
            return 'failed';
        }
        if (!tightenWindowsAcl(resolvedDir, userSid)) {
            return 'failed';
        }
        if (!completeFailClosedPurge(resolvedDir)) {
            return 'failed';
        }
        return 'check';
    }

    if (typeof process.getuid !== 'function') {
        return 'check';
    }

    try {
        fs.mkdirSync(path.dirname(directory), { recursive: true });
        fs.mkdirSync(directory, { mode: PRIVATE_DIRECTORY_MODE });
    } catch (error) {
        if (error?.code !== 'EEXIST' || !tighten) {
            return 'check';
        }

        // A directory that an earlier start created follows the umask, which can leave it open to the group.
        try {
            const stat = fs.statSync(directory);
            if (stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & GROUP_AND_OTHERS_WRITE) !== 0) {
                fs.chmodSync(directory, PRIVATE_DIRECTORY_MODE);
            }
        } catch {
            // The check that follows decides whether the directory may be used.
        }
    }

    return 'check';
}

/**
 * @param {string} left
 * @param {string} right
 * @param {NodeJS.Platform} platform
 * @returns {boolean}
 */
function sameNormalizedPath(left, right, platform) {
    const resolvedLeft = path.resolve(left);
    const resolvedRight = path.resolve(right);
    return platform === 'win32'
        ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
        : resolvedLeft === resolvedRight;
}

/**
 * Canonicalizes a path through symlinks, junctions, and Windows 8.3 short names for entry-point matching.
 * @param {string} targetPath
 * @returns {string}
 */
function resolveCanonicalPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        return resolved;
    }
}

/**
 * @param {string} left
 * @param {string} right
 * @param {NodeJS.Platform} platform
 * @returns {boolean}
 */
function sameCanonicalPath(left, right, platform) {
    const resolvedLeft = resolveCanonicalPath(left);
    const resolvedRight = resolveCanonicalPath(right);
    return platform === 'win32'
        ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
        : resolvedLeft === resolvedRight;
}

/**
 * Resolves, prepares, and verifies the compile cache directory without enabling V8's cache yet.
 * Updates or deletes `env.NODE_COMPILE_CACHE` when a requested directory is rejected or no private directory is usable.
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   repoDir?: string,
 *   platform?: NodeJS.Platform,
 *   warn?: (message: string) => void,
 *   windowsUserSid?: string | null,
 *   readWindowsSddl?: (directory: string) => string | null,
 *   tightenWindowsAcl?: (directory: string, userSid: string) => boolean,
 * }} [options]
 * @returns {string | null} Verified private cache directory, or null when none can be used safely
 */
export function resolvePrivateCompileCacheDirectory({
    env = process.env,
    repoDir = defaultRepoDir,
    platform = process.platform,
    warn = (message) => console.warn(message),
    windowsUserSid = undefined,
    readWindowsSddl = readWindowsDirectorySddl,
    tightenWindowsAcl = tightenWindowsCacheDirectory,
} = {}) {
    const defaultDir = path.join(repoDir, 'node_modules', '.cache', 'sillybunny-v8');
    const requestedDir = env?.NODE_COMPILE_CACHE?.trim() || null;
    const requestsDefault = requestedDir !== null && sameNormalizedPath(requestedDir, defaultDir, platform);
    const checkOptions = { platform, windowsUserSid, readWindowsSddl };
    const prepareOptions = { ...checkOptions, tightenWindowsAcl };
    const privacyRule = getPrivateDirectoryRule(platform);

    let cacheDir = requestedDir ?? defaultDir;
    let rejectedRequestedDir = null;
    if (requestedDir !== null && !requestsDefault) {
        const requestedState = preparePrivateCacheDirectory(requestedDir, { ...prepareOptions, tighten: false });
        if (requestedState === 'failed' || !isPrivateCacheDirectory(requestedDir, checkOptions)) {
            rejectedRequestedDir = requestedDir;
            cacheDir = defaultDir;
        }
    }

    if (sameNormalizedPath(cacheDir, defaultDir, platform)) {
        const defaultState = preparePrivateCacheDirectory(defaultDir, { ...prepareOptions, tighten: true });
        if (defaultState === 'failed' || (defaultState !== 'private' && !isPrivateCacheDirectory(defaultDir, checkOptions))) {
            cacheDir = null;
        }
    }

    if (rejectedRequestedDir !== null) {
        warn(`[SillyBunny] Ignoring NODE_COMPILE_CACHE=${rejectedRequestedDir}: it ${privacyRule}. Child processes use ${cacheDir ?? 'no compile cache'}.`);
    } else if (cacheDir === null && fs.existsSync(defaultDir)) {
        // A directory that could not be created has no permissions to report, so the notice would blame the wrong thing.
        warn(`[SillyBunny] Compile cache stays off: ${defaultDir} ${privacyRule}.`);
    }

    if (rejectedRequestedDir !== null || cacheDir === null) {
        // The supervised child process and any other child inherit the corrected value.
        if (cacheDir === null) {
            delete env.NODE_COMPILE_CACHE;
        } else {
            env.NODE_COMPILE_CACHE = cacheDir;
        }
    }

    return cacheDir;
}

/**
 * Enables Node's V8 bytecode compile cache outside git-tracked paths when supported by the runtime.
 * A NODE_COMPILE_CACHE directory from the environment is used only when it is private; otherwise the default
 * location under the install is used and the environment is corrected for child processes.
 * Node.js reads NODE_COMPILE_CACHE before any application code runs, so this process can already hold a cache that
 * it cannot switch away from. The status that Node.js returns then names that directory.
 * @param {{
 *   moduleApi?: typeof nodeModule,
 *   env?: NodeJS.ProcessEnv,
 *   versions?: NodeJS.ProcessVersions,
 *   repoDir?: string,
 *   platform?: NodeJS.Platform,
 *   warn?: (message: string) => void,
 *   windowsUserSid?: string | null,
 *   readWindowsSddl?: (directory: string) => string | null,
 *   tightenWindowsAcl?: (directory: string, userSid: string) => boolean,
 * }} [options]
 * @returns {string | null} Active cache directory that Node.js reports when the cache is on, or null when skipped, unsupported, disabled or failed.
 */
export function enableNodeCompileCache({
    moduleApi = nodeModule,
    env = process.env,
    versions = process.versions,
    repoDir = defaultRepoDir,
    platform = process.platform,
    warn = (message) => console.warn(message),
    windowsUserSid = undefined,
    readWindowsSddl = readWindowsDirectorySddl,
    tightenWindowsAcl = tightenWindowsCacheDirectory,
} = {}) {
    if (versions?.bun || typeof moduleApi?.enableCompileCache !== 'function') {
        return null;
    }

    const cacheDir = resolvePrivateCompileCacheDirectory({
        env,
        repoDir,
        platform,
        warn,
        windowsUserSid,
        readWindowsSddl,
        tightenWindowsAcl,
    });

    if (cacheDir === null) {
        return null;
    }

    // Node.js reports an unwritable directory or a disabled cache through the status and does not throw.
    const result = moduleApi.enableCompileCache(cacheDir);
    const statuses = moduleApi.constants?.compileCacheStatus ?? nodeModule.constants?.compileCacheStatus;
    const isOn = result?.status !== undefined
        && (result.status === statuses?.ENABLED || result.status === statuses?.ALREADY_ENABLED);
    return isOn ? (result.directory ?? cacheDir) : null;
}

/**
 * Flushes pending V8 compile cache entries to disk so abrupt termination retains startup bytecode.
 * @param {{ moduleApi?: typeof nodeModule, versions?: NodeJS.ProcessVersions }} [options]
 * @returns {boolean} True when flush ran without throwing.
 */
export function flushNodeCompileCache({
    moduleApi = nodeModule,
    versions = process.versions,
} = {}) {
    if (versions?.bun || typeof moduleApi?.flushCompileCache !== 'function') {
        return false;
    }

    try {
        moduleApi.flushCompileCache();
        return true;
    } catch {
        return false;
    }
}

const isDirectRun = Boolean(process.argv[1])
    && sameCanonicalPath(process.argv[1], fileURLToPath(import.meta.url), process.platform);
if (isDirectRun && process.argv.includes('--print-dir')) {
    const requestedDir = process.env.SILLYBUNNY_REQUESTED_COMPILE_CACHE;
    const env = requestedDir ? { NODE_COMPILE_CACHE: requestedDir } : {};
    const resolvedDir = resolvePrivateCompileCacheDirectory({
        env,
        repoDir: defaultRepoDir,
        platform: process.platform,
        warn: (message) => console.error(message),
    });
    if (resolvedDir) {
        process.stdout.write(`${path.resolve(resolvedDir)}\n`);
    }
}
