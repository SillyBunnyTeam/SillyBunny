import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { serverDirectory } from './server-directory.js';

export const SERVER_BOOT_ID = `${Date.now().toString(36)}-${process.pid.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function readStatTuple(targetPath) {
    try {
        const stats = fs.statSync(targetPath);
        const kind = stats.isDirectory() ? 'd' : stats.isFile() ? 'f' : 'o';
        return `${kind}:${stats.size}:${Math.trunc(stats.mtimeMs)}`;
    } catch {
        return 'absent';
    }
}

function readGitHeadSignature(rootDir) {
    const dotGitPath = path.join(rootDir, '.git');
    let gitDir = dotGitPath;
    let commonGitDir = dotGitPath;

    try {
        const dotGitStats = fs.statSync(dotGitPath);
        if (dotGitStats.isFile()) {
            // Worktrees store a `gitdir:` pointer file instead of a `.git` directory.
            const pointer = fs.readFileSync(dotGitPath, 'utf8').trim();
            if (!pointer.startsWith('gitdir:')) {
                return 'nogit';
            }
            gitDir = path.resolve(rootDir, pointer.slice('gitdir:'.length).trim());
            commonGitDir = gitDir;
            const commonDirFile = path.join(gitDir, 'commondir');
            if (fs.existsSync(commonDirFile)) {
                commonGitDir = path.resolve(gitDir, fs.readFileSync(commonDirFile, 'utf8').trim());
            }
        } else if (!dotGitStats.isDirectory()) {
            return 'nogit';
        }
    } catch {
        return 'nogit';
    }

    try {
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        if (!head.startsWith('ref:')) {
            return `detached:${head}`;
        }
        const refRel = head.slice('ref:'.length).trim();
        for (const candidateBase of [gitDir, commonGitDir]) {
            const refPath = path.join(candidateBase, refRel);
            if (fs.existsSync(refPath)) {
                return `${refRel}:${fs.readFileSync(refPath, 'utf8').trim()}`;
            }
        }
        return `${refRel}:packed:${readStatTuple(path.join(commonGitDir, 'packed-refs'))}`;
    } catch {
        return 'nogit';
    }
}

function readPackageVersionSignature(rootDir) {
    const pkgPath = path.join(rootDir, 'package.json');
    try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        return `${String(parsed?.version ?? 'unknown')}:${readStatTuple(pkgPath)}`;
    } catch {
        return readStatTuple(pkgPath);
    }
}

const PUBLIC_FRONTEND_SUBDIRS = Object.freeze([
    'scripts',
    'css',
    'locales',
    'lib',
]);

const SKIPPED_SUBDIR_NAMES = new Set([
    'third-party',
    '.git',
]);

function compareAscii(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

function readPublicTopLevelSignature(rootDir) {
    const publicDir = path.join(rootDir, 'public');
    try {
        const entries = fs.readdirSync(publicDir, { withFileTypes: true })
            .map(entry => entry.name)
            .sort(compareAscii);
        return entries.map(name => `${name}=${readStatTuple(path.join(publicDir, name))}`).join(';');
    } catch {
        return 'absent';
    }
}

function updateFrontendSubtreeHash(hash, baseDir, relPrefix) {
    let entries;
    try {
        entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
        hash.update(`${relPrefix}=absent;`);
        return;
    }

    entries.sort((left, right) => compareAscii(left.name, right.name));
    for (const entry of entries) {
        if (SKIPPED_SUBDIR_NAMES.has(entry.name)) {
            continue;
        }
        const entryPath = path.join(baseDir, entry.name);
        const relPath = `${relPrefix}/${entry.name}`;
        if (entry.isDirectory()) {
            updateFrontendSubtreeHash(hash, entryPath, relPath);
            continue;
        }
        if (entry.isFile() || entry.isSymbolicLink()) {
            hash.update(`${relPath}=${readStatTuple(entryPath)};`);
        }
    }
}

function updatePublicSubdirsHash(hash, rootDir) {
    const publicDir = path.join(rootDir, 'public');
    for (const subdir of PUBLIC_FRONTEND_SUBDIRS) {
        updateFrontendSubtreeHash(hash, path.join(publicDir, subdir), subdir);
        hash.update('\0');
    }
}

/**
 * Limits of the extension fingerprint walk. `maxEntries` counts every directory entry that the walk
 * lists, for one extension folder, and for the list of extension folders in one extensions
 * directory. `maxDepth` counts directory levels below an extension folder. `maxTotalEntries` counts the
 * entries of all extensions of all extension directories together, so many large extensions cannot
 * add up to a long start. All three sit far above any bundled or common set of extensions, so a real
 * install never reaches them.
 */
export const EXTENSION_WALK_LIMITS = Object.freeze({ maxEntries: 5000, maxDepth: 12, maxTotalEntries: 100_000 });

/**
 * @typedef {typeof EXTENSION_WALK_LIMITS & { totalEntriesLeft: number }} ExtensionWalkBudget
 * The limits plus a counter that every directory listing of one fingerprint run draws from.
 */

// `.git` has its own signature (`readGitHeadSignature`). A `node_modules` folder is not served as part of
// the extension, and it is the one folder that is routinely large.
const EXTENSION_WALK_SKIPPED_NAMES = new Set(['.git', 'node_modules']);

/**
 * A value that differs on every call. Part of a fingerprint that cannot be checked takes it, so the
 * fingerprint never equals an earlier one: the browser caches are cleared once more, which costs one
 * reload. Reporting "unchanged" without having checked would leave a changed extension cached.
 * @returns {string}
 */
function createChangedToken() {
    return randomBytes(8).toString('hex');
}

/**
 * Lists the names in a directory and stops after `limit` of them, so the memory held does not
 * depend on how many entries the directory has. `readdirSync` returns all of them at once.
 * @param {string} directory Directory to list
 * @param {number} limit Most names to return
 * @returns {{ names: string[], status: 'ok' | 'limit' | 'error' }} `limit` when the directory has more entries
 */
function listDirectoryNames(directory, limit) {
    const names = [];
    let handle;
    try {
        handle = fs.opendirSync(directory);
    } catch {
        return { names, status: 'error' };
    }

    let status = 'ok';
    try {
        for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
            if (names.length >= limit) {
                status = 'limit';
                break;
            }
            names.push(entry.name);
        }
    } catch {
        status = 'error';
    }
    try {
        handle.closeSync();
    } catch {
        // The descriptor is released when the process ends; nothing else depends on it.
    }
    return { names, status };
}

/**
 * Hashes the files of one extension folder by path, size and mtime. An extension may name any script
 * or stylesheet in its manifest, so no single file stands in for the folder.
 *
 * The walk stays inside the folder. A symbolic link, to a file or to a directory, contributes its own
 * target string and mtime and is never opened or followed: a Git clone or a per-user install can put
 * a link to any directory into an extension, and following it would make the start of the server walk
 * that directory. An edit made only behind such a link is not seen. Extension scripts and
 * stylesheets are served `no-cache`, so the browser fetches the edited file anyway. `.git` and
 * `node_modules` are not walked.
 *
 * The number of entries and the depth are bounded by `limits`, and the hash is fed entry by entry, so
 * time and memory do not grow with the folder. When a bound is hit, or an entry cannot be read, the
 * result takes a changed token (see `createChangedToken`); the rest of the walk still runs after an
 * unreadable entry, so that entry only affects its own part of the result.
 * @param {string} extensionPath Extension folder, or a link to it
 * @param {ExtensionWalkBudget} limits Bounds of the walk
 * @returns {string}
 */
function readExtensionTreeSignature(extensionPath, limits) {
    const hash = createHash('sha256');
    let entriesLeft = limits.maxEntries;
    let stopped = false;

    const markUnverified = relativePath => hash.update(`${relativePath}=unverified:${createChangedToken()};`);

    const walk = (directory, relativePrefix, depth) => {
        const { names, status } = listDirectoryNames(directory, Math.min(entriesLeft, limits.totalEntriesLeft));
        entriesLeft -= names.length;
        limits.totalEntriesLeft -= names.length;
        if (status !== 'ok') {
            markUnverified(relativePrefix);
            if (status === 'limit') {
                console.warn(`Extension fingerprint walk for "${extensionPath}" hit the ${limits.maxEntries}-entry limit; browser caches will clear on restart.`);
                stopped = true;
            }
        }

        names.sort(compareAscii);
        for (const name of names) {
            if (stopped) {
                return;
            }
            if (EXTENSION_WALK_SKIPPED_NAMES.has(name)) {
                continue;
            }

            const entryPath = `${directory}${path.sep}${name}`;
            const relativePath = `${relativePrefix}/${name}`;
            let stats;
            try {
                stats = fs.lstatSync(entryPath);
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    hash.update(`${relativePath}=absent;`);
                } else {
                    markUnverified(relativePath);
                }
                continue;
            }

            if (stats.isDirectory()) {
                if (depth >= limits.maxDepth) {
                    markUnverified(relativePath);
                    console.warn(`Extension fingerprint walk for "${extensionPath}" hit the ${limits.maxDepth}-level depth limit; browser caches will clear on restart.`);
                    stopped = true;
                    return;
                }
                walk(entryPath, relativePath, depth + 1);
            } else if (stats.isSymbolicLink()) {
                try {
                    hash.update(`${relativePath}=link:${fs.readlinkSync(entryPath)}:${Math.trunc(stats.mtimeMs)};`);
                } catch {
                    markUnverified(relativePath);
                }
            } else if (stats.isFile()) {
                hash.update(`${relativePath}=${stats.size}:${Math.trunc(stats.mtimeMs)};`);
            } else {
                hash.update(`${relativePath}=other;`);
            }
        }
    };

    walk(extensionPath, '', 0);
    return hash.digest('hex').slice(0, 24);
}

/**
 * Digest of every extension folder in one extensions directory, or `absent` when it cannot be listed.
 * Each folder contributes on its own, so one that cannot be read does not change what the others add.
 * @param {string} extensionsDir Extensions directory
 * @param {ExtensionWalkBudget} limits Bounds of the walk
 * @returns {string}
 */
function readExtensionsDirectorySignature(extensionsDir, limits) {
    const { names, status } = listDirectoryNames(extensionsDir, Math.min(limits.maxEntries, limits.totalEntriesLeft));
    limits.totalEntriesLeft -= names.length;
    if (names.length === 0 && status === 'error') {
        return 'absent';
    }

    const hash = createHash('sha256');
    if (status !== 'ok') {
        hash.update(`=unverified:${createChangedToken()};`);
        if (status === 'limit') {
            console.warn(`Extensions directory fingerprint walk for "${extensionsDir}" hit the ${limits.maxEntries}-entry limit; browser caches will clear on restart.`);
        }
    }
    for (const name of names.sort(compareAscii)) {
        try {
            const extPath = path.join(extensionsDir, name);
            const statSig = readStatTuple(extPath);
            const treeSig = statSig.startsWith('d:') ? readExtensionTreeSignature(extPath, limits) : '';
            const gitSig = readGitHeadSignature(extPath);
            hash.update(`${name}=${statSig},${treeSig},${gitSig};`);
        } catch {
            hash.update(`${name}=unverified:${createChangedToken()};`);
        }
    }
    return hash.digest('hex').slice(0, 24);
}

function readThirdPartyExtensionsSignature(rootDir, limits) {
    return readExtensionsDirectorySignature(path.join(rootDir, 'public', 'scripts', 'extensions', 'third-party'), limits);
}

function readPerUserExtensionsSignature(dataRoot, limits) {
    if (typeof dataRoot !== 'string' || !dataRoot) {
        return 'absent';
    }
    let userEntries;
    try {
        userEntries = fs.readdirSync(dataRoot, { withFileTypes: true });
    } catch {
        return 'absent';
    }

    const userHandles = userEntries
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
        .map(entry => entry.name)
        .sort(compareAscii);

    const hash = createHash('sha256');
    let usersWithExtensions = 0;
    for (const handle of userHandles) {
        const sig = readExtensionsDirectorySignature(path.join(dataRoot, handle, 'extensions'), limits);
        if (sig !== 'absent') {
            hash.update(`${handle}:${sig}|`);
            usersWithExtensions += 1;
        }
    }
    return usersWithExtensions > 0 ? hash.digest('hex').slice(0, 24) : 'empty';
}

/**
 * Computes a deterministic fingerprint of served frontend inputs so unchanged
 * server restarts keep browser caches warm instead of triggering Clear-Site-Data reloads.
 * @param {object} [options]
 * @param {string} [options.rootDir] Server root directory
 * @param {string} [options.dataRoot] User data root containing per-user extensions
 * @param {Partial<typeof EXTENSION_WALK_LIMITS>} [options.extensionWalkLimits] Bounds of the extension walk
 * @returns {string}
 */
export function computeContentBootId({ rootDir = serverDirectory, dataRoot, extensionWalkLimits } = {}) {
    const walkLimits = { ...EXTENSION_WALK_LIMITS, ...extensionWalkLimits };
    const limits = { ...walkLimits, totalEntriesLeft: walkLimits.maxTotalEntries };
    const effectiveDataRoot = dataRoot !== undefined
        ? dataRoot
        : (rootDir === serverDirectory && typeof globalThis.DATA_ROOT === 'string' && globalThis.DATA_ROOT
            ? globalThis.DATA_ROOT
            : path.join(rootDir, 'data'));

    const hash = createHash('sha256');
    hash.update(readPackageVersionSignature(rootDir));
    hash.update('\0');
    hash.update(readGitHeadSignature(rootDir));
    hash.update('\0');
    hash.update(readPublicTopLevelSignature(rootDir));
    hash.update('\0');
    updatePublicSubdirsHash(hash, rootDir);
    hash.update(readStatTuple(path.join(rootDir, 'dist', 'frontend', 'asset-manifest.json')));
    hash.update('\0');
    hash.update(readThirdPartyExtensionsSignature(rootDir, limits));
    hash.update('\0');
    hash.update(readPerUserExtensionsSignature(effectiveDataRoot, limits));
    return `c-${hash.digest('hex').slice(0, 24)}`;
}

export const CONTENT_BOOT_ID = computeContentBootId();

// One counter orders every bump. A change that every user sees (a global or bundled extension)
// records it as the shared generation; a change inside one user's own extensions records
// it for that user's handle only, so other users' browsers keep the cache they have.
let restartCacheGeneration = 0;
let sharedRestartCacheGeneration = 0;
/** @type {Map<string, number>} */
const userRestartCacheGenerations = new Map();

export function getServerBootId() {
    return SERVER_BOOT_ID;
}

/**
 * @param {unknown} mode Configured mode (`content` or `always`)
 * @param {NodeJS.ProcessEnv} [env] Environment variables
 * @returns {'content' | 'always'}
 */
export function resolveRestartCacheClearMode(mode, env = process.env) {
    if (env?.SB_DEV === '1') {
        return 'always';
    }
    return String(mode ?? 'content').trim().toLowerCase() === 'always' ? 'always' : 'content';
}

/**
 * Returns the boot identifier used by `restartCacheClear` cookies.
 * @param {object} [options]
 * @param {unknown} [options.mode] `content` (default) or `always`
 * @param {NodeJS.ProcessEnv} [options.env] Environment variables
 * @param {string} [options.userHandle] Handle of the logged-in user, when there is one
 * @returns {string}
 */
export function getRestartCacheBootId({ mode, env = process.env, userHandle } = {}) {
    const resolvedMode = resolveRestartCacheClearMode(mode, env);
    let bootId = resolvedMode === 'always' ? SERVER_BOOT_ID : CONTENT_BOOT_ID;
    if (sharedRestartCacheGeneration > 0) {
        bootId += `-g${sharedRestartCacheGeneration}`;
    }
    const userGeneration = typeof userHandle === 'string' ? userRestartCacheGenerations.get(userHandle) : undefined;
    if (userGeneration) {
        bootId += `-u${userGeneration}`;
    }
    return bootId;
}

/**
 * Advances the runtime cache-clear generation after in-process extension installs or updates.
 * @param {string} [userHandle] Handle of the user whose own extensions changed. Omit it for a
 * change that every user sees, such as a global extension, which only an admin can make.
 * @returns {string} Updated restart-cache boot identifier for that user, or the shared one
 */
export function bumpRestartCacheGeneration(userHandle) {
    restartCacheGeneration += 1;
    if (typeof userHandle === 'string' && userHandle) {
        userRestartCacheGenerations.set(userHandle, restartCacheGeneration);
    } else {
        sharedRestartCacheGeneration = restartCacheGeneration;
    }
    return getRestartCacheBootId({ userHandle });
}
