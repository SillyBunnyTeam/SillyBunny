import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import { execFile } from 'node:child_process';

import { serverDirectory } from './server-directory.js';

const VERSION_CACHE_TTL_MS = 30_000;
const GIT_VERSION_TIMEOUT_MS = 5_000;
// Strip caller repository and inline-config variables so version lookup always reads this install.
const GIT_REPOSITORY_ENV_NAMES = new Set([
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CEILING_DIRECTORIES',
    'GIT_COMMON_DIR',
    'GIT_CONFIG',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
    'GIT_DIR',
    'GIT_GRAFT_FILE',
    'GIT_IMPLICIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_NAMESPACE',
    'GIT_NO_REPLACE_OBJECTS',
    'GIT_OBJECT_DIRECTORY',
    'GIT_PREFIX',
    'GIT_QUARANTINE_PATH',
    'GIT_REPLACE_REF_BASE',
    'GIT_SHALLOW_FILE',
    'GIT_SUPER_PREFIX',
    'GIT_WORK_TREE',
]);
const GIT_INLINE_CONFIG_ENV_PATTERN = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

/**
 * @typedef {{ agent: string, pkgVersion: string, gitRevision: string | null, gitBranch: string | null, commitDate: string | null, isLatest: boolean }} VersionInfo
 */

/** @type {Map<string, { fingerprint: string, expiresAt: number, value: VersionInfo }>} */
const VERSION_CACHE = new Map();
/** @type {Map<string, { fingerprint: string, promise: Promise<VersionInfo> }>} */
const VERSION_IN_FLIGHT = new Map();
let versionCacheGeneration = 0;

// Fingerprint .git/HEAD, refs, and worktree metadata to memoize getVersion() without repeated git spawns.
function statSignature(filePath) {
    try {
        const stat = fs.statSync(filePath);
        return `${stat.mtimeMs}:${stat.size}`;
    } catch {
        return 'missing';
    }
}

function resolveGitDirectories(baseDir) {
    const dotGitPath = path.join(baseDir, '.git');
    try {
        const stat = fs.statSync(dotGitPath);
        let gitDir = null;
        if (stat.isDirectory()) {
            gitDir = dotGitPath;
        } else if (stat.isFile()) {
            const pointer = fs.readFileSync(dotGitPath, 'utf8').trim();
            const match = /^gitdir:\s*(.+)$/i.exec(pointer);
            if (match) {
                gitDir = path.resolve(baseDir, match[1].trim());
            }
        }
        if (!gitDir) {
            return null;
        }

        let commonDir = gitDir;
        const commonDirFile = path.join(gitDir, 'commondir');
        if (fs.existsSync(commonDirFile)) {
            const relCommon = fs.readFileSync(commonDirFile, 'utf8').trim();
            if (relCommon) {
                commonDir = path.resolve(gitDir, relCommon);
            }
        }

        return { gitDir, commonDir };
    } catch {
        return null;
    }
}

function readGitStateSnapshot(baseDir) {
    const pkgPath = path.join(baseDir, 'package.json');
    const pkgSig = statSignature(pkgPath);
    const dirs = resolveGitDirectories(baseDir);
    if (!dirs) {
        return {
            hasGit: false,
            headBranch: null,
            fingerprint: `nogit|pkg:${pkgSig}`,
        };
    }

    let headRaw = '';
    try {
        headRaw = fs.readFileSync(path.join(dirs.gitDir, 'HEAD'), 'utf8').trim();
    } catch {
        return {
            hasGit: true,
            headBranch: null,
            fingerprint: `git-nohead|pkg:${pkgSig}`,
        };
    }

    let headBranch = 'HEAD';
    let refSig = 'detached';
    if (headRaw.startsWith('ref:')) {
        const refTarget = headRaw.slice(4).trim();
        if (refTarget === 'refs/heads/.invalid') {
            // Git reftable repositories place a sentinel ref in HEAD; fall back to git for the real branch name.
            headBranch = null;
            refSig = statSignature(path.join(dirs.commonDir, 'reftable', 'tables.list'));
        } else {
            headBranch = refTarget.startsWith('refs/heads/')
                ? refTarget.slice('refs/heads/'.length)
                : (refTarget.replace(/^refs\/(?:remotes|tags)\//, '') || 'HEAD');
            const gitRefPath = path.join(dirs.gitDir, refTarget);
            const commonRefPath = path.join(dirs.commonDir, refTarget);
            refSig = `${statSignature(gitRefPath)}|${commonRefPath === gitRefPath ? 'same' : statSignature(commonRefPath)}`;
        }
    }

    const packedRefsSig = statSignature(path.join(dirs.commonDir, 'packed-refs'));
    const fetchHeadSig = `${statSignature(path.join(dirs.gitDir, 'FETCH_HEAD'))}|${dirs.commonDir === dirs.gitDir ? 'same' : statSignature(path.join(dirs.commonDir, 'FETCH_HEAD'))}`;

    return {
        hasGit: true,
        headBranch,
        fingerprint: `git|pkg:${pkgSig}|head:${headRaw}|ref:${refSig}|packed:${packedRefsSig}|fetch:${fetchHeadSig}`,
    };
}

// getVersion() must report the checkout that holds the server, so git does not inherit repository or inline-config variables.
/**
 * Windows treats variable names case-insensitively, so the names are compared in upper case.
 * @returns {NodeJS.ProcessEnv} Copy of the process environment without repository or inline-config variables
 */
function getGitVersionEnvironment() {
    const env = {};
    for (const [name, value] of Object.entries(process.env)) {
        const upper = name.toUpperCase();
        if (!GIT_REPOSITORY_ENV_NAMES.has(upper) && !GIT_INLINE_CONFIG_ENV_PATTERN.test(upper)) {
            env[name] = value;
        }
    }
    return env;
}

function runGitCommand(baseDir, args) {
    return new Promise((resolve, reject) => {
        execFile('git', args, {
            cwd: baseDir,
            env: getGitVersionEnvironment(),
            windowsHide: true,
            timeout: GIT_VERSION_TIMEOUT_MS,
        }, (error, stdout) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(String(stdout ?? ''));
        });
    });
}

// Bump a generation counter so in-flight calls cannot repopulate stale entries.
export function invalidateVersionCache() {
    versionCacheGeneration += 1;
    VERSION_CACHE.clear();
    VERSION_IN_FLIGHT.clear();
}

/**
 * Returns the version of the running instance. Get the version from the package.json file and the git revision.
 * Also returns the agent string for the Horde API.
 * @param {{ baseDir?: string, execGit?: (baseDir: string, args: string[]) => Promise<string>, useCache?: boolean }} [options]
 * @returns {Promise<VersionInfo>} Version info object
 */
export async function getVersion(options = undefined) {
    const baseDir = typeof options?.baseDir === 'string' ? path.resolve(options.baseDir) : serverDirectory;
    const execGit = typeof options?.execGit === 'function' ? options.execGit : runGitCommand;
    const useMemo = typeof options?.useCache === 'boolean' ? options.useCache : execGit === runGitCommand;
    const snapshot = readGitStateSnapshot(baseDir);
    const generation = versionCacheGeneration;
    const now = Date.now();

    if (useMemo) {
        const cached = VERSION_CACHE.get(baseDir);
        if (cached && cached.fingerprint === snapshot.fingerprint && cached.expiresAt > now) {
            return { ...cached.value };
        }

        const inFlight = VERSION_IN_FLIGHT.get(baseDir);
        if (inFlight && inFlight.fingerprint === snapshot.fingerprint) {
            const shared = await inFlight.promise;
            return { ...shared };
        }
    }

    const computePromise = (async () => {
        let pkgVersion = 'UNKNOWN';
        let gitRevision = null;
        let gitBranch = null;
        let commitDate = null;
        let isLatest = true;

        try {
            const pkgJson = JSON.parse(fs.readFileSync(path.join(baseDir, 'package.json'), 'utf8'));
            if (typeof pkgJson?.version === 'string' && pkgJson.version) {
                pkgVersion = pkgJson.version;
            }

            // Run at most two parallel git calls and catch ENOENT directly instead of probing PATH synchronously.
            if (snapshot.hasGit) {
                const [headShowResult, upstreamResult] = await Promise.allSettled([
                    execGit(baseDir, ['show', '-s', '--no-show-signature', '--format=%h%n%ci%n%H', 'HEAD']),
                    execGit(baseDir, ['rev-parse', '@{u}']),
                ]);

                if (headShowResult.status === 'fulfilled') {
                    const lines = headShowResult.value.split(/\r?\n/);
                    gitRevision = lines[0]?.trim() || null;
                    commitDate = lines[1]?.trim() || null;
                    const localLatest = lines[2]?.trim() || null;
                    gitBranch = snapshot.headBranch;

                    if (!gitBranch && gitRevision) {
                        gitBranch = (await execGit(baseDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() || null;
                    }

                    if (upstreamResult.status === 'fulfilled') {
                        const remoteLatest = upstreamResult.value.trim();
                        if (localLatest && remoteLatest) {
                            isLatest = localLatest === remoteLatest;
                        }
                    }
                }
            }
        } catch {
            // suppress exception
        }

        const agent = `SillyBunny:${pkgVersion}:fork`;
        /** @type {VersionInfo} */
        const result = {
            agent,
            pkgVersion,
            gitRevision,
            gitBranch,
            commitDate: commitDate?.trim() ?? null,
            isLatest,
        };

        if (useMemo && generation === versionCacheGeneration) {
            const postSnapshot = readGitStateSnapshot(baseDir);
            if (postSnapshot.fingerprint === snapshot.fingerprint) {
                VERSION_CACHE.set(baseDir, {
                    fingerprint: snapshot.fingerprint,
                    expiresAt: Date.now() + VERSION_CACHE_TTL_MS,
                    value: result,
                });
            }
        }

        return result;
    })();

    if (!useMemo) {
        const value = await computePromise;
        return { ...value };
    }

    const inFlightEntry = { fingerprint: snapshot.fingerprint, promise: computePromise };
    VERSION_IN_FLIGHT.set(baseDir, inFlightEntry);
    try {
        const value = await computePromise;
        return { ...value };
    } finally {
        if (VERSION_IN_FLIGHT.get(baseDir) === inFlightEntry) {
            VERSION_IN_FLIGHT.delete(baseDir);
        }
    }
}
