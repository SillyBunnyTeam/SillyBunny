#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const DEFAULT_REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RELEASE_DOWNLOAD_BASE = 'https://github.com/SillyBunnyTeam/SillyBunny/releases/download';
export const DEFAULT_ATTESTATION_REPO = 'SillyBunnyTeam/SillyBunny';
export const DEFAULT_ATTESTATION_SIGNER_WORKFLOW = 'SillyBunnyTeam/SillyBunny/.github/workflows/release.yml';
export const ATTESTATION_HOSTNAME = 'github.com';
export const ATTESTATION_BUNDLE_FILENAME = 'release-attestations.jsonl';
const ATTESTATION_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';
const ATTESTATION_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const REQUIRED_GH_ATTESTATION_FLAGS = Object.freeze([
    '--repo',
    '--signer-workflow',
    '--deny-self-hosted-runners',
    '--predicate-type',
    '--cert-oidc-issuer',
    '--bundle',
    '--source-ref',
    '--source-digest',
    '--hostname',
]);
const MAX_ATTESTATION_BUNDLE_BYTES = 4 * 1024 * 1024;
const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const DEFAULT_TIMEOUT_MS = 15_000;
// Cap the initial SHA256SUMS fetch so an unreachable host aborts launch quickly.
const OPTIONAL_CHECKSUMS_TIMEOUT_MS = 6_000;
// Cover downloads and cold Sigstore TUF refreshes for both tarballs under one launch-path deadline.
const OPTIONAL_SEED_DEADLINE_MS = 20_000;
// Holds the tag and Unix timestamp in seconds when a release publishes no tarballs, so the launch path retries only after the TTL expires.
const NO_ASSETS_STAMP_FILENAME = '.release-assets-none';
// Keep the stamp format and 21600 s (6 h) TTL in sync with scripts/self-update.js and scripts/self-update.sh.
export const NO_ASSETS_STAMP_TTL_SECONDS = 6 * 60 * 60;
// Holds the tag, base URL, and per-target tarball SHA-256, checkout inputsHash, and TTL timestamp after a mismatch, so launches do not re-download an incompatible tarball.
const INCOMPATIBLE_STAMP_FILENAME = '.release-assets-incompatible.json';
// Holds the tag and the state of `gh` (see describeGhState) when `gh` could not verify, so the launch path does not start the seeder again until the tag or `gh` changes.
const CANNOT_VERIFY_STAMP_FILENAME = '.release-assets-no-gh';
const GH_PROBE_TIMEOUT_MS = 5_000;
const STALE_EXTRACT_TMP_AGE_MS = 15 * 60 * 1000;
// Keeps `gh` from sending telemetry (device id), checking for updates or prompting, none of which belongs on the launch path.
const GH_PRIVACY_ENV = Object.freeze({
    GH_TELEMETRY: 'false',
    DO_NOT_TRACK: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PROMPT_DISABLED: '1',
});
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
// SHA256SUMS lists a few release files with one line each.
export const MAX_CHECKSUMS_BYTES = 64 * 1024;
export const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_EXTRACTED_TAR_BYTES = 128 * 1024 * 1024;
const PREBUILT_LIB_FILENAME = 'lib.js';
const PREBUILT_LIB_MANIFEST_FILENAME = 'lib.manifest.json';
const FRONTEND_MANIFEST_FILE = 'asset-manifest.json';

export const RELEASE_ASSET_TARGETS = Object.freeze([
    {
        key: 'prebuiltLib',
        tarballName: 'sillybunny-prebuilt-lib.tar.gz',
        expectedPrefix: 'dist/lib',
        destRelative: path.join('dist', 'lib'),
        manifestFile: PREBUILT_LIB_MANIFEST_FILENAME,
    },
    {
        key: 'frontendAssets',
        tarballName: 'sillybunny-frontend-assets.tar.gz',
        expectedPrefix: 'dist/frontend',
        destRelative: path.join('dist', 'frontend'),
        manifestFile: FRONTEND_MANIFEST_FILE,
    },
]);
const KNOWN_RELEASE_ASSET_TARGET_KEYS = new Set(RELEASE_ASSET_TARGETS.map(target => target.key));

let prebuiltLibHelpersPromise = null;
let frontendAssetHelpersPromise = null;

// The helper modules ship with the prebuilt-lib and frontend-asset builds. A checkout without them is
// validated by its HEAD stamp alone, so a module that is absent or incomplete counts as no helper.
function usablePrebuiltLibHelpers(mod) {
    return mod
        && typeof mod.computePublicLibInputsHash === 'function'
        && typeof mod.readPrebuiltPublicLibManifest === 'function'
        ? mod
        : null;
}

function usableFrontendAssetHelpers(mod) {
    return mod && typeof mod.computeFrontendInputsHash === 'function' ? mod : null;
}

async function loadPrebuiltLibHelpers() {
    if (!prebuiltLibHelpersPromise) {
        prebuiltLibHelpersPromise = import('../src/prebuilt-lib.js')
            .then(usablePrebuiltLibHelpers)
            .catch(() => null);
    }
    return prebuiltLibHelpersPromise;
}

async function loadFrontendAssetHelpers() {
    if (!frontendAssetHelpersPromise) {
        frontendAssetHelpersPromise = import('../src/frontend-assets.js')
            .then(usableFrontendAssetHelpers)
            .catch(() => null);
    }
    return frontendAssetHelpersPromise;
}

/**
 * Returns the helper module that validates the output of one target: the one passed in `helpers`
 * (`null` means "absent"), or else the module next to this script when it exists.
 * @param {{ key: string }} target
 * @param {{ prebuiltLib?: object | null, frontendAssets?: object | null }} [helpers]
 */
async function resolveTargetHelper(target, helpers = {}) {
    if (target.key === 'prebuiltLib') {
        return helpers.prebuiltLib !== undefined ? usablePrebuiltLibHelpers(helpers.prebuiltLib) : loadPrebuiltLibHelpers();
    }
    if (target.key === 'frontendAssets') {
        return helpers.frontendAssets !== undefined ? usableFrontendAssetHelpers(helpers.frontendAssets) : loadFrontendAssetHelpers();
    }
    return null;
}

function isTruthy(value) {
    return /^(?:1|true|yes|on)$/i.test(String(value ?? '').trim());
}

function isAllowedReleaseBaseUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }

    if (parsed.protocol === 'https:') {
        return true;
    }

    if (parsed.protocol === 'http:') {
        const host = parsed.hostname.toLowerCase();
        return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    }

    return false;
}

/**
 * Parses a GitHub release `SHA256SUMS` text file into a map of basename -> lowercase SHA-256 hex digest.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseSha256Sums(text) {
    const map = new Map();
    if (typeof text !== 'string') {
        return map;
    }

    for (const rawLine of text.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) {
            continue;
        }

        const match = trimmed.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
        if (!match) {
            continue;
        }

        const digest = match[1].toLowerCase();
        const fileName = path.posix.basename(match[2].trim().replace(/\\/g, '/'));
        if (fileName) {
            map.set(fileName, digest);
        }
    }

    return map;
}

function validateArchiveEntryPath(rawPath, expectedPrefix) {
    if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\0') || rawPath.includes('\\')) {
        throw new Error(`Unsafe tar entry path: ${JSON.stringify(rawPath)}`);
    }

    const stripped = rawPath.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!stripped || stripped.startsWith('/') || /^[A-Za-z]:/.test(stripped)) {
        throw new Error(`Absolute tar entry path rejected: ${rawPath}`);
    }

    const segments = stripped.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
        throw new Error(`Path traversal segment rejected in tar entry: ${rawPath}`);
    }

    const normalizedPrefix = expectedPrefix.replace(/^\/+|\/+$/g, '');
    if (stripped === normalizedPrefix) {
        return '';
    }

    if (!stripped.startsWith(`${normalizedPrefix}/`)) {
        throw new Error(`Tar entry outside expected prefix "${normalizedPrefix}/": ${rawPath}`);
    }

    return stripped.slice(normalizedPrefix.length + 1);
}

function isProcessAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) {
        return false;
    }
    if (pid === process.pid) {
        return true;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code === 'EPERM';
    }
}

/**
 * Removes orphaned `.<name>.seed-*.tmp` and `.<name>.prev-*.tmp` extraction folders in `destDir`'s
 * parent after a crash or forced termination during an atomic swap. Leaves folders owned by a live
 * PID alone until they exceed `STALE_EXTRACT_TMP_AGE_MS` to avoid disturbing concurrent extractions.
 * @param {string} destDir
 * @param {Set<string>} [exclude]
 */
function cleanupStaleExtractTempDirs(destDir, exclude = new Set()) {
    const nowMs = Date.now();
    const parentDir = path.dirname(destDir);
    let entries;
    try {
        entries = fs.readdirSync(parentDir);
    } catch {
        return;
    }

    const escapedBase = path.basename(destDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tempPattern = new RegExp(`^\\.${escapedBase}\\.(?:seed|prev)-(\\d+)-[0-9a-f]{8}\\.tmp$`);

    for (const entryName of entries) {
        if (exclude.has(entryName)) {
            continue;
        }
        const match = tempPattern.exec(entryName);
        if (!match) {
            continue;
        }

        const candidate = path.join(parentDir, entryName);
        let stat;
        try {
            stat = fs.lstatSync(candidate);
        } catch {
            continue;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            continue;
        }

        const ownerPid = Number.parseInt(match[1], 10);
        const ageMs = nowMs - stat.mtimeMs;
        if (isProcessAlive(ownerPid) && ageMs < STALE_EXTRACT_TMP_AGE_MS) {
            continue;
        }

        try {
            fs.rmSync(candidate, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
            // Best-effort cleanup so a locked folder cannot fail seeding.
        }
    }
}

/**
 * Safely extracts a POSIX USTAR/PAX `.tar.gz` buffer strictly under `expectedPrefix` into `destDir`.
 * Rejects symlinks, hardlinks, device nodes, absolute paths, path traversal, and paths outside `expectedPrefix`.
 * @param {Buffer} gzBuffer
 * @param {object} options
 * @param {string} options.expectedPrefix Archive prefix such as `dist/frontend` or `dist/lib`
 * @param {string} options.destDir Target destination directory (replaced atomically)
 * @param {(stagingDir: string) => void} [options.validate] Runs on the extracted files before they replace `destDir`; a throw leaves `destDir` untouched
 * @returns {{ fileCount: number, totalBytes: number }}
 */
export function extractSafeTarGz(gzBuffer, { expectedPrefix, destDir, validate = undefined }) {
    const tarBuffer = zlib.gunzipSync(gzBuffer, { maxOutputLength: MAX_EXTRACTED_TAR_BYTES });
    const extractedFiles = [];
    let offset = 0;
    let pendingPaxPath = null;
    let totalBytes = 0;

    while (offset + 512 <= tarBuffer.length) {
        const header = tarBuffer.subarray(offset, offset + 512);
        if (header.every(byte => byte === 0)) {
            break;
        }

        const magic = header.subarray(257, 262).toString('ascii');
        if (magic !== 'ustar') {
            throw new Error(`Unsupported tar header magic: ${JSON.stringify(magic)}`);
        }

        const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
        const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
        const typeflag = header.subarray(156, 157).toString('ascii');
        const sizeOctal = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
        const size = Number.parseInt(sizeOctal || '0', 8);

        if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tarBuffer.length) {
            throw new Error(`Invalid tar entry size for "${rawName}".`);
        }

        const dataStart = offset + 512;
        const data = tarBuffer.subarray(dataStart, dataStart + size);

        if (typeflag === 'x') {
            const paxText = data.toString('utf8');
            const pathMatch = paxText.match(/^\d+ path=([^\n]+)\n/m);
            pendingPaxPath = pathMatch ? pathMatch[1] : null;
        } else if (typeflag === '5') {
            const fullName = pendingPaxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
            pendingPaxPath = null;
            validateArchiveEntryPath(fullName, expectedPrefix);
        } else if (typeflag === '0' || typeflag === '\0' || typeflag === '') {
            const fullName = pendingPaxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
            pendingPaxPath = null;
            const relPosix = validateArchiveEntryPath(fullName, expectedPrefix);
            if (!relPosix) {
                throw new Error(`Tar file entry cannot overwrite root prefix: ${fullName}`);
            }
            totalBytes += data.length;
            if (totalBytes > MAX_EXTRACTED_TAR_BYTES) {
                throw new Error('Tar archive exceeded maximum allowed extracted size.');
            }
            extractedFiles.push({ relPosix, data: Buffer.from(data) });
        } else {
            throw new Error(`Unsupported tar entry type "${typeflag}" for "${rawName}".`);
        }

        const paddedSize = Math.ceil(size / 512) * 512;
        offset = dataStart + paddedSize;
    }

    if (extractedFiles.length === 0) {
        throw new Error(`Tar archive contained no regular files under ${expectedPrefix}/`);
    }

    const parentDir = path.dirname(destDir);
    fs.mkdirSync(parentDir, { recursive: true });
    const tempDir = path.join(parentDir, `.${path.basename(destDir)}.seed-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    const backupDir = path.join(parentDir, `.${path.basename(destDir)}.prev-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    cleanupStaleExtractTempDirs(destDir, new Set([path.basename(tempDir), path.basename(backupDir)]));

    try {
        fs.mkdirSync(tempDir, { recursive: true });
        for (const file of extractedFiles) {
            const targetPath = path.join(tempDir, ...file.relPosix.split('/'));
            const resolvedTarget = path.resolve(targetPath);
            if (!resolvedTarget.startsWith(`${path.resolve(tempDir)}${path.sep}`)) {
                throw new Error(`Resolved extraction path escaped staging directory: ${file.relPosix}`);
            }
            fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
            fs.writeFileSync(resolvedTarget, file.data);
        }

        validate?.(tempDir);

        const hadExisting = fs.existsSync(destDir);
        if (hadExisting) {
            // Refresh mtime before moving to backupDir because rename keeps old directory mtime and could look expired to concurrent cleanup.
            try {
                const now = new Date();
                fs.utimesSync(destDir, now, now);
            } catch {
                // Best-effort mtime refresh only.
            }
            fs.renameSync(destDir, backupDir);
        }
        try {
            fs.renameSync(tempDir, destDir);
        } catch (renameError) {
            if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(destDir)) {
                try {
                    fs.renameSync(backupDir, destDir);
                } catch {
                    // Best-effort rollback.
                }
            }
            throw renameError;
        }
        if (hadExisting) {
            try {
                fs.rmSync(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
            } catch {
                // Best-effort cleanup; the next run sweeps orphaned .<name>.prev-*.tmp folders.
            }
        }

        return { fileCount: extractedFiles.length, totalBytes };
    } catch (error) {
        try {
            fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
            // Preserve the original extraction or validation error.
        }
        throw error;
    }
}

/**
 * Resolves an exact release tag matching `HEAD` (`vX.Y.Z`), or empty string when `HEAD` is untagged.
 * @param {string} repoDir
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string}
 */
export function resolveExactReleaseTag(repoDir = DEFAULT_REPO_DIR, env = process.env) {
    const result = spawnSync('git', ['describe', '--tags', '--exact-match', 'HEAD'], {
        cwd: repoDir,
        env,
        encoding: 'utf8',
        windowsHide: true,
    });
    if (result.status !== 0) {
        return '';
    }
    const tag = String(result.stdout || '').split(/\r?\n/, 1)[0].trim();
    return RELEASE_TAG_RE.test(tag) ? tag : '';
}

function readHeadSha(repoDir, env) {
    try {
        const headResult = spawnSync('git', ['rev-parse', 'HEAD'], {
            cwd: repoDir,
            env,
            encoding: 'utf8',
            windowsHide: true,
        });
        return headResult.status === 0 ? String(headResult.stdout || '').trim() : '';
    } catch {
        return '';
    }
}

/**
 * Reads the commit the local tag `tag` points at, or an empty string when the tag does not exist locally.
 * The optional updater fetches with `--no-tags`, so a missing tag is normal.
 * @param {string} repoDir
 * @param {string} tag
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function readLocalTagCommitSha(repoDir, tag, env) {
    try {
        const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], {
            cwd: repoDir,
            env,
            encoding: 'utf8',
            windowsHide: true,
        });
        return result.status === 0 ? String(result.stdout || '').trim().toLowerCase() : '';
    } catch {
        return '';
    }
}

function isRegularFile(filePath) {
    try {
        const stat = fs.lstatSync(filePath);
        return !stat.isSymbolicLink() && stat.isFile();
    } catch {
        return false;
    }
}

class ReleaseAssetMismatchError extends Error {}

class ReleaseAssetAttestationError extends Error {}

class HttpStatusError extends Error {
    constructor(status, url) {
        super(`HTTP ${status} fetching ${url}`);
        this.status = status;
    }
}

/**
 * Pins verification to hosted GitHub Actions SLSA v1 provenance.
 * Prefixes `tag` with `refs/tags/`, lowercases `sourceDigest`, and omits `--source-digest` unless it is 40 hex chars.
 * @param {object} options
 * @param {string} options.filePath Local path to the downloaded tarball
 * @param {string} [options.bundlePath] Local path to a Sigstore `.jsonl` bundle for unauthenticated verification
 * @param {string} [options.repo=DEFAULT_ATTESTATION_REPO] GitHub `<owner>/<repo>`
 * @param {string} [options.signerWorkflow=DEFAULT_ATTESTATION_SIGNER_WORKFLOW] Signer workflow path
 * @param {string} [options.hostname=ATTESTATION_HOSTNAME] GitHub host pinned against `GH_HOST` overrides
 * @param {string} [options.tag] Release tag name (e.g. `v2.0.0`)
 * @param {string} [options.sourceDigest] 40-hex commit SHA for `--source-digest`
 * @returns {string[]}
 */
export function buildGhAttestationVerifyArgs({
    filePath,
    bundlePath = '',
    repo = DEFAULT_ATTESTATION_REPO,
    signerWorkflow = DEFAULT_ATTESTATION_SIGNER_WORKFLOW,
    hostname = ATTESTATION_HOSTNAME,
    tag = '',
    sourceDigest = '',
}) {
    const args = [
        'attestation',
        'verify',
        filePath,
        '--hostname',
        hostname,
        '--repo',
        repo,
        '--signer-workflow',
        signerWorkflow,
        '--deny-self-hosted-runners',
        '--predicate-type',
        ATTESTATION_PREDICATE_TYPE,
        '--cert-oidc-issuer',
        ATTESTATION_OIDC_ISSUER,
    ];
    if (bundlePath) {
        args.push('--bundle', bundlePath);
    }
    if (tag) {
        args.push('--source-ref', `refs/tags/${tag}`);
    }
    if (sourceDigest && GIT_SHA_RE.test(sourceDigest)) {
        args.push('--source-digest', sourceDigest.toLowerCase());
    }
    return args;
}

function withGhPrivacyEnv(env) {
    return { ...env, ...GH_PRIVACY_ENV };
}

/**
 * Finds `gh` on the PATH of `env` the way a launcher would.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string} Absolute path, or empty string when `gh` is not on the PATH
 */
function findGhOnPath(env) {
    const pathKey = Object.keys(env || {}).find(key => key.toLowerCase() === 'path');
    const pathValue = pathKey ? String(env[pathKey] || '') : '';
    const fileName = process.platform === 'win32' ? 'gh.exe' : 'gh';
    for (const dir of pathValue.split(path.delimiter)) {
        if (!dir) {
            continue;
        }
        const candidate = path.join(dir, fileName);
        try {
            if (fs.statSync(candidate).isFile()) {
                fs.accessSync(candidate, fs.constants.X_OK);
                return candidate;
            }
        } catch {
            // Not here: try the next PATH entry.
        }
    }
    return '';
}

/**
 * Names the `gh` a launch would use without starting it: its path, size and mtime in seconds, or `missing`.
 * An upgrade replaces the file, so the state changes and a remembered "cannot verify" is retried.
 * `scripts/self-update.js` and `scripts/self-update.sh` build the same string to read the stamp.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string}
 */
export function describeGhState(env = process.env) {
    const ghPath = findGhOnPath(env);
    if (!ghPath) {
        return 'missing';
    }
    try {
        const stat = fs.statSync(ghPath);
        return `${ghPath}|${stat.size}|${Math.floor(stat.mtimeMs / 1000)}`;
    } catch {
        return 'missing';
    }
}

function checkGhAttestationAvailable({ env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, deadlineMs = 0, spawnSyncImpl = spawnSync } = {}) {
    const probeTimeoutMs = Math.min(timeoutMs, deadlineMs > 0 ? deadlineMs : Infinity, GH_PROBE_TIMEOUT_MS);
    const result = spawnSyncImpl('gh', ['attestation', 'verify', '--help'], {
        env: withGhPrivacyEnv(env),
        encoding: 'utf8',
        timeout: probeTimeoutMs,
        windowsHide: true,
    });
    const helpText = String(result.stdout || '');
    if (!result.error && result.status === 0 && REQUIRED_GH_ATTESTATION_FLAGS.every(flag => helpText.includes(flag))) {
        return { ok: true };
    }
    // A missing binary or a finished run that lacks the flags will not change until `gh` does. A timeout or a signal says nothing about `gh`.
    const permanent = result.error ? result.error.code === 'ENOENT' : typeof result.status === 'number';
    return {
        ok: false,
        permanent,
        reason: 'GitHub CLI (gh) with attestation verification support is required to verify release attestations.',
    };
}

function firstLine(text) {
    return String(text || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(Boolean) || '';
}

function verifyTarballWithGh({
    tarballName,
    gzBuffer,
    bundleBuffer = null,
    repo = DEFAULT_ATTESTATION_REPO,
    signerWorkflow = DEFAULT_ATTESTATION_SIGNER_WORKFLOW,
    hostname = ATTESTATION_HOSTNAME,
    tag = '',
    sourceDigest = '',
    env = process.env,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    spawnSyncImpl = spawnSync,
}) {
    const attestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-attest-'));

    try {
        if (process.platform !== 'win32') {
            fs.chmodSync(attestDir, 0o700);
        }

        const filePath = path.join(attestDir, path.basename(tarballName));
        fs.writeFileSync(filePath, gzBuffer, { mode: 0o600 });

        let bundlePath = '';
        if (bundleBuffer) {
            bundlePath = path.join(attestDir, ATTESTATION_BUNDLE_FILENAME);
            fs.writeFileSync(bundlePath, bundleBuffer, { mode: 0o600 });
        }

        const args = buildGhAttestationVerifyArgs({
            filePath,
            bundlePath,
            repo,
            signerWorkflow,
            hostname,
            tag,
            sourceDigest,
        });
        const result = spawnSyncImpl('gh', args, {
            env: withGhPrivacyEnv(env),
            encoding: 'utf8',
            timeout: timeoutMs,
            windowsHide: true,
        });

        if (result.error) {
            if (result.error.code === 'ETIMEDOUT') {
                throw new Error(`Timed out after ${timeoutMs} ms verifying attestation for ${tarballName}.`);
            }
            if (result.error.code === 'ENOENT') {
                throw new ReleaseAssetAttestationError('GitHub CLI (gh) is required to verify release attestations.');
            }
            throw new ReleaseAssetAttestationError(`Attestation verification failed for ${tarballName}: ${result.error.message}`);
        }

        if (result.status !== 0) {
            const detail = firstLine(result.stderr)
                || firstLine(result.stdout)
                || (result.signal ? `gh terminated by ${result.signal}` : `gh exited ${result.status}`);
            throw new ReleaseAssetAttestationError(`Attestation verification failed for ${tarballName} (${detail}); refusing to install.`);
        }
    } finally {
        try {
            fs.rmSync(attestDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
            // Best-effort temp cleanup so a transient scanner lock cannot fail a verified install.
        }
    }
}

function isStampTimestampFresh(recordedAtSec, nowSec) {
    return Number.isSafeInteger(recordedAtSec)
        && recordedAtSec > 0
        && nowSec >= recordedAtSec
        && (nowSec - recordedAtSec) < NO_ASSETS_STAMP_TTL_SECONDS;
}

function readNoAssetsStamp(repoDir) {
    try {
        const [tag = '', rawTimestamp = ''] = fs.readFileSync(path.join(repoDir, 'dist', NO_ASSETS_STAMP_FILENAME), 'utf8')
            .split(/\r?\n/)
            .map(line => line.trim());
        const recordedAtSec = /^[1-9]\d{0,14}$/.test(rawTimestamp) ? Number.parseInt(rawTimestamp, 10) : NaN;
        return { tag, recordedAtSec };
    } catch {
        return { tag: '', recordedAtSec: NaN };
    }
}

function isNoAssetsStampFresh(repoDir, tag, nowSec = Math.floor(Date.now() / 1000)) {
    const stamp = readNoAssetsStamp(repoDir);
    return stamp.tag === tag && isStampTimestampFresh(stamp.recordedAtSec, nowSec);
}

function writeNoAssetsStamp(repoDir, tag, nowSec = Math.floor(Date.now() / 1000)) {
    try {
        const distDir = path.join(repoDir, 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, NO_ASSETS_STAMP_FILENAME), `${tag}\n${nowSec}\n`, 'utf8');
    } catch {
        // Best-effort stamp only.
    }
}

function clearDistStampFile(repoDir, fileName) {
    try {
        fs.rmSync(path.join(repoDir, 'dist', fileName), { force: true });
    } catch {
        // Best-effort cleanup only.
    }
}

function readIncompatibleStamp(repoDir) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(repoDir, 'dist', INCOMPATIBLE_STAMP_FILENAME), 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        if (typeof parsed.tag !== 'string' || typeof parsed.baseUrl !== 'string') {
            return null;
        }
        if (!parsed.targets || typeof parsed.targets !== 'object' || Array.isArray(parsed.targets)) {
            return null;
        }
        /** @type {Record<string, { tarballSha: string, inputsHash: string, recordedAtSec: number }>} */
        const targets = Object.create(null);
        for (const [key, entry] of Object.entries(parsed.targets)) {
            if (
                KNOWN_RELEASE_ASSET_TARGET_KEYS.has(key)
                && entry
                && typeof entry === 'object'
                && !Array.isArray(entry)
                && typeof entry.tarballSha === 'string'
                && SHA256_HEX_RE.test(entry.tarballSha)
                && typeof entry.inputsHash === 'string'
                && Number.isSafeInteger(entry.recordedAtSec)
                && entry.recordedAtSec > 0
            ) {
                targets[key] = {
                    tarballSha: entry.tarballSha.toLowerCase(),
                    inputsHash: entry.inputsHash,
                    recordedAtSec: entry.recordedAtSec,
                };
            }
        }
        return { tag: parsed.tag, baseUrl: parsed.baseUrl, targets };
    } catch {
        return null;
    }
}

function writeIncompatibleStamp(repoDir, stamp) {
    if (!stamp || Object.keys(stamp.targets || {}).length === 0) {
        clearDistStampFile(repoDir, INCOMPATIBLE_STAMP_FILENAME);
        return;
    }
    try {
        const distDir = path.join(repoDir, 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, INCOMPATIBLE_STAMP_FILENAME), `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');
    } catch {
        // Best-effort stamp only.
    }
}

function computeTargetCheckoutInputsHash(target, repoDir, helper) {
    if (!helper) {
        return '';
    }
    try {
        if (target.key === 'prebuiltLib') {
            const hash = helper.computePublicLibInputsHash({ rootDir: repoDir });
            return typeof hash === 'string' && hash ? hash : null;
        }
        if (target.key === 'frontendAssets') {
            const hash = helper.computeFrontendInputsHash({
                repoRoot: repoDir,
                publicRoot: path.join(repoDir, 'public'),
            });
            return typeof hash === 'string' && hash ? hash : null;
        }
    } catch {
        return null;
    }
    return null;
}

function readCannotVerifyStamp(repoDir) {
    try {
        const [tag = '', ghState = ''] = fs.readFileSync(path.join(repoDir, 'dist', CANNOT_VERIFY_STAMP_FILENAME), 'utf8')
            .split(/\r?\n/)
            .map(line => line.trim());
        return { tag, ghState };
    } catch {
        return { tag: '', ghState: '' };
    }
}

function writeCannotVerifyStamp(repoDir, tag, ghState) {
    try {
        const distDir = path.join(repoDir, 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, CANNOT_VERIFY_STAMP_FILENAME), `${tag}\n${ghState}\n`, 'utf8');
    } catch {
        // Best-effort stamp only.
    }
}

function hasMatchingHeadStamp(repoDir, currentHeadSha) {
    if (!currentHeadSha) {
        return true;
    }
    try {
        const stamped = fs.readFileSync(path.join(repoDir, 'dist', '.release-assets-head'), 'utf8').trim();
        return stamped === currentHeadSha;
    } catch {
        return false;
    }
}

/**
 * Tells whether the files of one target in `outputDir` can be used for the checkout in `repoDir`.
 * With the helper module for the target, the manifest's `inputsHash` must equal the hash of this
 * checkout's build inputs. Without it, the manifest must parse and the HEAD stamp must match.
 * @param {{ key: string, manifestFile: string }} target
 * @param {string} repoDir
 * @param {{ outputDir: string, currentHeadSha?: string, helper?: object | null, expectedInputsHash?: string | null }} options
 * @returns {boolean}
 */
function targetOutputIsUsable(target, repoDir, { outputDir, currentHeadSha = '', helper = null, expectedInputsHash = undefined }) {
    const manifestPath = path.join(outputDir, target.manifestFile);
    if (!isRegularFile(manifestPath)) {
        return false;
    }

    try {
        if (target.key === 'prebuiltLib') {
            if (helper) {
                const manifest = helper.readPrebuiltPublicLibManifest(outputDir);
                if (!manifest) {
                    return false;
                }
                const checkoutHash = expectedInputsHash !== undefined
                    ? expectedInputsHash
                    : computeTargetCheckoutInputsHash(target, repoDir, helper);
                return Boolean(checkoutHash) && manifest.inputsHash === checkoutHash;
            }

            if (!isRegularFile(path.join(outputDir, PREBUILT_LIB_FILENAME)) || !hasMatchingHeadStamp(repoDir, currentHeadSha)) {
                return false;
            }
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            return Boolean(manifest && typeof manifest === 'object' && !Array.isArray(manifest));
        }

        if (target.key === 'frontendAssets') {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
                return false;
            }
            if (helper) {
                if (typeof manifest.inputsHash !== 'string') {
                    return false;
                }
                const checkoutHash = expectedInputsHash !== undefined
                    ? expectedInputsHash
                    : computeTargetCheckoutInputsHash(target, repoDir, helper);
                return Boolean(checkoutHash) && manifest.inputsHash === checkoutHash;
            }
            return hasMatchingHeadStamp(repoDir, currentHeadSha);
        }
    } catch {
        return false;
    }

    return false;
}

async function isTargetAlreadyFresh(target, repoDir, { currentHeadSha = '', helpers = undefined } = {}) {
    const destDir = path.join(repoDir, target.destRelative);
    if (!isRegularFile(path.join(destDir, target.manifestFile))) {
        return false;
    }

    const helper = await resolveTargetHelper(target, helpers);
    return targetOutputIsUsable(target, repoDir, { outputDir: destDir, currentHeadSha, helper });
}

/**
 * Sends a GET request and follows redirects by hand, because the built-in `redirect: 'follow'` would also follow a
 * redirect to `http:`, and the checksums and the tarballs both travel along the redirect chain. GitHub answers a
 * release download with a redirect to an HTTPS object store, so only `https:` targets are followed.
 * @param {string} url
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {AbortSignal} signal
 * @returns {Promise<Response>} The first response that is not a redirect
 */
async function fetchFollowingHttpsRedirects(url, fetchImpl, signal) {
    let currentUrl = url;
    for (let hops = 0; ; hops += 1) {
        const response = await fetchImpl(currentUrl, {
            redirect: 'manual',
            signal,
            headers: { 'User-Agent': 'SillyBunny-Release-Asset-Seeder' },
        });
        if (!REDIRECT_STATUSES.has(response.status)) {
            return response;
        }

        // A redirect has nothing that is read; cancelling its body lets the connection go.
        await response.body?.cancel().catch(() => {});
        if (hops >= MAX_REDIRECT_HOPS) {
            throw new Error(`Too many redirects (more than ${MAX_REDIRECT_HOPS}) fetching ${url}`);
        }

        const location = response.headers?.get?.('location');
        let target = null;
        try {
            target = location ? new URL(location, currentUrl) : null;
        } catch {
            // An unusable Location is refused below like a missing one.
        }
        if (!target) {
            throw new Error(`Refusing a redirect without a usable Location fetching ${url}`);
        }
        if (target.protocol !== 'https:') {
            throw new Error(`Refusing a redirect to ${target.protocol}//${target.host} fetching ${url}: only https: is followed.`);
        }
        currentUrl = target.href;
    }
}

/**
 * Reads a response body into a buffer and stops at `maxBytes`, so that a server which sends more never gets into memory.
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
async function readBodyUpTo(response, maxBytes) {
    if (!response.body) {
        return Buffer.alloc(0);
    }

    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        received += value.byteLength;
        if (received > maxBytes) {
            throw new Error(`Downloaded payload exceeded maximum allowed size (${received} > ${maxBytes}).`);
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks, received);
}

/**
 * Downloads a URL into memory, with one time limit for the redirects and the body together, and a size limit that is
 * checked against the `Content-Length` first and then while the body is read.
 * @param {string} url
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxBytes]
 * @param {typeof globalThis.fetch} [options.fetchImpl]
 * @returns {Promise<Buffer>}
 */
export async function fetchBufferWithLimit(url, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = MAX_DOWNLOAD_BYTES, fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== 'function') {
        throw new Error('Global fetch is unavailable in this runtime.');
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    try {
        const response = await fetchFollowingHttpsRedirects(url, fetchImpl, controller.signal);
        if (!response.ok) {
            throw new HttpStatusError(response.status, url);
        }

        const contentLength = Number(response.headers?.get?.('content-length') || 0);
        if (contentLength > maxBytes) {
            throw new Error(`Response exceeded maximum allowed size (${contentLength} > ${maxBytes}).`);
        }

        return await readBodyUpTo(response, maxBytes);
    } catch (error) {
        // Whatever stopped the download, the request must not keep a server sending into a socket nobody reads.
        controller.abort();
        if (timedOut) {
            throw new Error(`Timed out after ${timeoutMs} ms fetching ${url}`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Seeds `dist/lib/` and `dist/frontend/` from GitHub Release tarballs verified with `gh attestation verify`.
 * Fails closed without modifying `dist/` when `gh` is absent or verification fails, returning `ok: true` when `optional` and `ok: false` otherwise.
 * @param {object} [options]
 * @param {boolean} [options.optional=false]
 * @param {string} [options.repoDir=DEFAULT_REPO_DIR]
 * @param {string} [options.tag]
 * @param {string} [options.baseUrl]
 * @param {number} [options.timeoutMs=DEFAULT_TIMEOUT_MS] Limit for each request
 * @param {number} [options.deadlineMs] Limit for all requests together; defaults to `OPTIONAL_SEED_DEADLINE_MS` when `optional` and to none otherwise
 * @param {{ prebuiltLib?: object | null, frontendAssets?: object | null }} [options.helpers] Replaces the helper modules in `src/`; `null` stands for a module that is absent
 * @param {string} [options.attestationRepo=DEFAULT_ATTESTATION_REPO] Repository passed to `gh attestation verify --repo`
 * @param {string} [options.attestationSignerWorkflow=DEFAULT_ATTESTATION_SIGNER_WORKFLOW] Workflow passed to `gh attestation verify --signer-workflow`
 * @param {(ctx: { env: NodeJS.ProcessEnv, timeoutMs: number }) => ({ ok: boolean, reason?: string } | Promise<{ ok: boolean, reason?: string }>)} [options.checkAttestationTool] Availability check override
 * @param {(ctx: object) => (void | Promise<void>)} [options.verifyAttestation] Attestation verifier override; bypasses the default `gh` availability probe unless `checkAttestationTool` is also supplied
 * @param {typeof spawnSync} [options.spawnSyncImpl] `spawnSync` override for `gh` execution
 * @param {NodeJS.ProcessEnv} [options.env=process.env]
 * @param {typeof globalThis.fetch} [options.fetchImpl]
 * @param {(msg: string) => void} [options.stdout]
 * @param {(msg: string) => void} [options.stderr]
 * @returns {Promise<{ ok: boolean, seeded: string[], skipped: string[] }>}
 */
export async function seedReleaseAssets({
    optional = false,
    repoDir = DEFAULT_REPO_DIR,
    tag = '',
    baseUrl = '',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    deadlineMs = optional ? OPTIONAL_SEED_DEADLINE_MS : 0,
    helpers = undefined,
    attestationRepo = DEFAULT_ATTESTATION_REPO,
    attestationSignerWorkflow = DEFAULT_ATTESTATION_SIGNER_WORKFLOW,
    checkAttestationTool = undefined,
    verifyAttestation = undefined,
    spawnSyncImpl = spawnSync,
    env = process.env,
    fetchImpl = globalThis.fetch,
    stdout = msg => console.log(msg),
    stderr = msg => console.error(msg),
} = {}) {
    if (isTruthy(env?.SILLYBUNNY_SKIP_RELEASE_ASSETS)) {
        return { ok: true, seeded: [], skipped: ['disabled'] };
    }

    const resolvedTag = String(tag || env?.SILLYBUNNY_RELEASE_TAG || '').trim() || resolveExactReleaseTag(repoDir, env);
    if (!resolvedTag || !RELEASE_TAG_RE.test(resolvedTag)) {
        return { ok: true, seeded: [], skipped: ['untagged'] };
    }

    const currentHeadSha = readHeadSha(repoDir, env);
    // On the release branch HEAD can be newer than the tag commit, and the optional updater fetches without tags.
    // The digest is pinned only when the local tag proves HEAD is the tag commit. Otherwise the pinned source ref and the
    // checkout's inputsHash check still tie the tarball to this tag and to this checkout's build inputs.
    const pinnedSourceDigest = currentHeadSha && readLocalTagCommitSha(repoDir, resolvedTag, env) === currentHeadSha.toLowerCase()
        ? currentHeadSha
        : '';

    const writeReleaseAssetsStamp = () => {
        try {
            if (currentHeadSha) {
                const distDir = path.join(repoDir, 'dist');
                fs.mkdirSync(distDir, { recursive: true });
                fs.writeFileSync(path.join(distDir, '.release-assets-head'), `${currentHeadSha}\n`, 'utf8');
            }
        } catch {
            // Best-effort stamp only.
        }
    };

    const distDirPath = path.join(repoDir, 'dist');
    if (fs.existsSync(distDirPath)) {
        for (const target of RELEASE_ASSET_TARGETS) {
            cleanupStaleExtractTempDirs(path.join(repoDir, target.destRelative));
        }
    }

    const missingTargetEntries = [];
    for (const target of RELEASE_ASSET_TARGETS) {
        let helperResolved = false;
        let cachedHelper = null;
        let hashComputed = false;
        /** @type {string | null} */
        let cachedInputsHash = null;
        const getHelper = async () => {
            if (!helperResolved) {
                cachedHelper = await resolveTargetHelper(target, helpers);
                helperResolved = true;
            }
            return cachedHelper;
        };
        const getCheckoutInputsHash = async () => {
            if (!hashComputed) {
                cachedInputsHash = computeTargetCheckoutInputsHash(target, repoDir, await getHelper());
                hashComputed = true;
            }
            return cachedInputsHash;
        };

        const destDir = path.join(repoDir, target.destRelative);
        const isFresh = isRegularFile(path.join(destDir, target.manifestFile))
            && targetOutputIsUsable(target, repoDir, {
                outputDir: destDir,
                currentHeadSha,
                helper: await getHelper(),
                expectedInputsHash: await getCheckoutInputsHash(),
            });
        if (!isFresh) {
            missingTargetEntries.push({ target, getHelper, getCheckoutInputsHash });
        }
    }
    if (missingTargetEntries.length === 0) {
        writeReleaseAssetsStamp();
        clearDistStampFile(repoDir, NO_ASSETS_STAMP_FILENAME);
        clearDistStampFile(repoDir, INCOMPATIBLE_STAMP_FILENAME);
        return { ok: true, seeded: [], skipped: ['already-fresh'] };
    }

    const effectiveBaseUrl = String(baseUrl || env?.SILLYBUNNY_RELEASE_ASSET_BASE_URL || DEFAULT_RELEASE_DOWNLOAD_BASE).replace(/\/+$/, '');
    if (!isAllowedReleaseBaseUrl(effectiveBaseUrl)) {
        const message = `Refusing insecure release asset base URL: ${effectiveBaseUrl}`;
        stderr(optional ? `Skipping release asset seed: ${message}` : message);
        return { ok: optional, seeded: [], skipped: ['invalid-base-url'] };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    // An explicit run always asks, so a maintainer can retry after a release gains its tarballs.
    if (optional && isNoAssetsStampFresh(repoDir, resolvedTag, nowSec)) {
        return { ok: true, seeded: [], skipped: ['no-assets'] };
    }

    const rememberedIncompatible = readIncompatibleStamp(repoDir);
    const matchingIncompatibleTargets = rememberedIncompatible
        && rememberedIncompatible.tag === resolvedTag
        && rememberedIncompatible.baseUrl === effectiveBaseUrl
        ? rememberedIncompatible.targets
        : Object.create(null);
    if (optional && Object.keys(matchingIncompatibleTargets).length > 0) {
        let allRememberedFresh = true;
        for (const entry of missingTargetEntries) {
            const record = matchingIncompatibleTargets[entry.target.key];
            if (!record || !isStampTimestampFresh(record.recordedAtSec, nowSec)) {
                allRememberedFresh = false;
                break;
            }
            const checkoutHash = await entry.getCheckoutInputsHash();
            if (checkoutHash === null || record.inputsHash !== checkoutHash) {
                allRememberedFresh = false;
                break;
            }
        }
        if (allRememberedFresh) {
            return {
                ok: true,
                seeded: [],
                skipped: missingTargetEntries.map(entry => `${entry.target.key}:mismatch`),
            };
        }
    }

    const describeFailure = reason => (optional
        ? `Skipping release asset seed (${resolvedTag}): ${reason}`
        : `Failed to seed release assets (${resolvedTag}): ${reason}`);

    // The deadline covers the gh probe too, so a slow probe leaves less time for the requests.
    const startedAt = Date.now();

    // Only the built-in gh probe is remembered. A caller that injects its own check or verifier decides for itself.
    const usesDefaultGhProbe = typeof checkAttestationTool !== 'function' && typeof verifyAttestation !== 'function';
    const ghState = usesDefaultGhProbe ? describeGhState(env) : '';
    // An explicit run always probes, so a user who installed gh can retry at once.
    if (optional && usesDefaultGhProbe) {
        const remembered = readCannotVerifyStamp(repoDir);
        if (remembered.tag === resolvedTag && remembered.ghState === ghState) {
            return { ok: true, seeded: [], skipped: ['attestation-unavailable'] };
        }
    }

    // Check gh before any download so hosts without attestation support neither fetch untrusted tarballs nor spend launch-path network budget.
    const toolAvailability = typeof checkAttestationTool === 'function'
        ? await checkAttestationTool({ env, timeoutMs })
        : typeof verifyAttestation === 'function'
            ? { ok: true }
            : checkGhAttestationAvailable({ env, timeoutMs, deadlineMs, spawnSyncImpl });
    if (!toolAvailability?.ok) {
        if (optional && toolAvailability?.permanent) {
            writeCannotVerifyStamp(repoDir, resolvedTag, ghState);
        }
        if (!optional) {
            stderr(describeFailure(toolAvailability?.reason || 'GitHub CLI (gh) with attestation verification support is required to verify release attestations.'));
        }
        return { ok: optional, seeded: [], skipped: ['attestation-unavailable'] };
    }

    const seeded = [];
    const skipped = [];
    let mismatched = false;

    const requestLimits = () => {
        const remainingMs = deadlineMs > 0 ? deadlineMs - (Date.now() - startedAt) : Infinity;
        if (remainingMs <= 0) {
            throw new Error(`Timed out after ${deadlineMs} ms.`);
        }
        return { timeoutMs: Math.min(timeoutMs, remainingMs) };
    };

    /** @type {Record<string, { tarballSha: string, inputsHash: string, recordedAtSec: number }>} */
    const nextIncompatibleTargets = Object.create(null);
    let incompatibleStampDirty = false;
    const flushIncompatibleStamp = () => {
        if (incompatibleStampDirty) {
            writeIncompatibleStamp(repoDir, {
                tag: resolvedTag,
                baseUrl: effectiveBaseUrl,
                targets: nextIncompatibleTargets,
            });
            incompatibleStampDirty = false;
        }
    };

    try {
        const sumsUrl = `${effectiveBaseUrl}/${encodeURIComponent(resolvedTag)}/SHA256SUMS`;
        let sumsBuffer;
        try {
            const sumsLimits = requestLimits();
            if (optional) {
                sumsLimits.timeoutMs = Math.min(sumsLimits.timeoutMs, OPTIONAL_CHECKSUMS_TIMEOUT_MS);
            }
            sumsBuffer = await fetchBufferWithLimit(sumsUrl, { ...sumsLimits, maxBytes: MAX_CHECKSUMS_BYTES, fetchImpl });
        } catch (error) {
            // Only a 404 means "this release has no assets". A timeout or a network error says nothing about the release.
            if (optional && error instanceof HttpStatusError && error.status === 404) {
                writeNoAssetsStamp(repoDir, resolvedTag, nowSec);
                clearDistStampFile(repoDir, INCOMPATIBLE_STAMP_FILENAME);
                return { ok: true, seeded: [], skipped: ['no-assets'] };
            }
            throw error;
        }
        const checksums = parseSha256Sums(sumsBuffer.toString('utf8'));

        const missingKeys = new Set(missingTargetEntries.map(entry => entry.target.key));
        for (const [key, record] of Object.entries(matchingIncompatibleTargets)) {
            if (missingKeys.has(key)) {
                nextIncompatibleTargets[key] = record;
            } else {
                incompatibleStampDirty = true;
            }
        }

        // Pre-classify targets so we fetch the attestation bundle only when at least one tarball needs downloading.
        const plannedEntries = [];
        let hasDownloadableTarget = false;
        let hasPublishedChecksum = false;
        for (const entry of missingTargetEntries) {
            const expectedSha = checksums.get(entry.target.tarballName);
            if (!expectedSha || !SHA256_HEX_RE.test(expectedSha)) {
                if (Object.hasOwn(nextIncompatibleTargets, entry.target.key)) {
                    delete nextIncompatibleTargets[entry.target.key];
                    incompatibleStampDirty = true;
                }
                plannedEntries.push({ entry, status: 'missing-checksum', expectedSha: '' });
                continue;
            }
            hasPublishedChecksum = true;
            const record = nextIncompatibleTargets[entry.target.key];
            if (record) {
                const checkoutHash = record.tarballSha === expectedSha ? await entry.getCheckoutInputsHash() : null;
                if (record.tarballSha === expectedSha && checkoutHash !== null && record.inputsHash === checkoutHash) {
                    if (optional) {
                        plannedEntries.push({ entry, status: 'remembered-mismatch', expectedSha, record });
                        continue;
                    }
                } else {
                    delete nextIncompatibleTargets[entry.target.key];
                    incompatibleStampDirty = true;
                }
            }
            plannedEntries.push({ entry, status: 'download', expectedSha });
            hasDownloadableTarget = true;
        }
        if (hasPublishedChecksum) {
            clearDistStampFile(repoDir, NO_ASSETS_STAMP_FILENAME);
        }

        // Fetch the shipped Sigstore bundle once when any missing target will be downloaded so unauthenticated gh can verify without GitHub API credentials.
        let attestationBundleBuffer = null;
        if (hasDownloadableTarget) {
            const bundleUrl = `${effectiveBaseUrl}/${encodeURIComponent(resolvedTag)}/${ATTESTATION_BUNDLE_FILENAME}`;
            try {
                attestationBundleBuffer = await fetchBufferWithLimit(bundleUrl, {
                    ...requestLimits(),
                    maxBytes: MAX_ATTESTATION_BUNDLE_BYTES,
                    fetchImpl,
                });
                if (attestationBundleBuffer.length === 0) {
                    throw new Error(`Empty attestation bundle ${ATTESTATION_BUNDLE_FILENAME}.`);
                }
            } catch (error) {
                if (error instanceof HttpStatusError && error.status === 404) {
                    attestationBundleBuffer = null;
                } else {
                    throw error;
                }
            }
        }

        for (const planned of plannedEntries) {
            const { entry, status, expectedSha } = planned;
            const { target } = entry;
            if (status === 'missing-checksum') {
                skipped.push(`${target.key}:missing-checksum`);
                continue;
            }
            if (status === 'remembered-mismatch') {
                nextIncompatibleTargets[target.key] = { ...planned.record, recordedAtSec: nowSec };
                incompatibleStampDirty = true;
                skipped.push(`${target.key}:mismatch`);
                continue;
            }

            const tarballUrl = `${effectiveBaseUrl}/${encodeURIComponent(resolvedTag)}/${target.tarballName}`;
            const gzBuffer = await fetchBufferWithLimit(tarballUrl, { ...requestLimits(), maxBytes: MAX_DOWNLOAD_BYTES, fetchImpl });
            const actualSha = crypto.createHash('sha256').update(gzBuffer).digest('hex');
            if (actualSha !== expectedSha) {
                throw new Error(`SHA-256 mismatch for ${target.tarballName} (${actualSha} !== ${expectedSha}).`);
            }

            try {
                const verifyContext = {
                    target,
                    tarballName: target.tarballName,
                    gzBuffer,
                    bundleBuffer: attestationBundleBuffer,
                    repo: attestationRepo,
                    signerWorkflow: attestationSignerWorkflow,
                    tag: resolvedTag,
                    sourceDigest: pinnedSourceDigest,
                    env,
                    ...requestLimits(),
                };
                if (typeof verifyAttestation === 'function') {
                    await verifyAttestation(verifyContext);
                } else {
                    verifyTarballWithGh({ ...verifyContext, spawnSyncImpl });
                }
            } catch (error) {
                if (!(error instanceof ReleaseAssetAttestationError)) {
                    throw error;
                }
                skipped.push(`${target.key}:attestation-failed`);
                mismatched = true;
                stderr(describeFailure(error.message));
                continue;
            }

            const destDir = path.join(repoDir, target.destRelative);
            const helper = await entry.getHelper();
            const checkoutInputsHash = await entry.getCheckoutInputsHash();
            try {
                extractSafeTarGz(gzBuffer, {
                    expectedPrefix: target.expectedPrefix,
                    destDir,
                    // Nothing replaces dist/ before the files are known to fit this checkout.
                    validate: (stagingDir) => {
                        if (!targetOutputIsUsable(target, repoDir, { outputDir: stagingDir, helper, expectedInputsHash: checkoutInputsHash })) {
                            throw new ReleaseAssetMismatchError(`${target.tarballName} does not match this checkout and was not installed.`);
                        }
                    },
                });
            } catch (error) {
                if (!(error instanceof ReleaseAssetMismatchError)) {
                    throw error;
                }
                if (optional && checkoutInputsHash !== null) {
                    nextIncompatibleTargets[target.key] = {
                        tarballSha: expectedSha,
                        inputsHash: checkoutInputsHash,
                        recordedAtSec: nowSec,
                    };
                    incompatibleStampDirty = true;
                }
                skipped.push(`${target.key}:mismatch`);
                mismatched = true;
                stderr(describeFailure(error.message));
                continue;
            }

            if (Object.hasOwn(nextIncompatibleTargets, target.key)) {
                delete nextIncompatibleTargets[target.key];
                incompatibleStampDirty = true;
            }

            if (target.key === 'frontendAssets' && helper && typeof helper.writeFrontendInputsStamp === 'function') {
                // The manifest passed validation, so its inputsHash is the hash of this checkout's inputs.
                const manifest = JSON.parse(fs.readFileSync(path.join(destDir, target.manifestFile), 'utf8'));
                helper.writeFrontendInputsStamp(manifest.inputsHash, {
                    distRoot: destDir,
                    repoRoot: repoDir,
                    publicRoot: path.join(repoDir, 'public'),
                });
            }

            seeded.push(target.key);
            stdout(`Seeded release asset ${target.tarballName} (${resolvedTag}).`);
        }

        const seededSet = new Set(seeded);
        let allFresh = true;
        for (const target of RELEASE_ASSET_TARGETS) {
            const checkHeadSha = seededSet.has(target.key) ? '' : currentHeadSha;
            if (!await isTargetAlreadyFresh(target, repoDir, { currentHeadSha: checkHeadSha, helpers })) {
                allFresh = false;
                break;
            }
        }
        const stillMissing = missingTargetEntries
            .map(entry => entry.target)
            .filter(target => !seededSet.has(target.key));
        if (allFresh) {
            writeReleaseAssetsStamp();
            clearDistStampFile(repoDir, NO_ASSETS_STAMP_FILENAME);
            clearDistStampFile(repoDir, INCOMPATIBLE_STAMP_FILENAME);
        } else {
            if (optional && stillMissing.length > 0 && stillMissing.every(target => skipped.includes(`${target.key}:missing-checksum`))) {
                // SHA256SUMS was readable and has no line for any tarball that is still missing, so this release does not publish them.
                writeNoAssetsStamp(repoDir, resolvedTag, nowSec);
            } else if (seeded.length > 0) {
                clearDistStampFile(repoDir, NO_ASSETS_STAMP_FILENAME);
            }
            flushIncompatibleStamp();
        }

        return { ok: optional || !mismatched, seeded, skipped };
    } catch (error) {
        flushIncompatibleStamp();
        const reason = error instanceof Error ? error.message : String(error);
        stderr(describeFailure(reason));
        return { ok: optional, seeded, skipped: [...skipped, 'error'] };
    }
}

export function parseSeedReleaseAssetsArgs(argv) {
    let optional = false;
    let repoDir = DEFAULT_REPO_DIR;
    let tag = '';
    let baseUrl = '';

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (/^--?optional$/i.test(arg)) {
            optional = true;
            continue;
        }
        if (arg === '--repo' && i + 1 < argv.length) {
            repoDir = path.resolve(argv[i + 1]);
            i += 1;
            continue;
        }
        if (arg.startsWith('--repo=')) {
            repoDir = path.resolve(arg.slice('--repo='.length));
            continue;
        }
        if (arg === '--tag' && i + 1 < argv.length) {
            tag = argv[i + 1];
            i += 1;
            continue;
        }
        if (arg.startsWith('--tag=')) {
            tag = arg.slice('--tag='.length);
            continue;
        }
        if (arg === '--base-url' && i + 1 < argv.length) {
            baseUrl = argv[i + 1];
            i += 1;
            continue;
        }
        if (arg.startsWith('--base-url=')) {
            baseUrl = arg.slice('--base-url='.length);
        }
    }

    return { optional, repoDir, tag, baseUrl };
}

function resolveCanonicalPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync(resolved);
    } catch {
        return resolved;
    }
}

const scriptPath = resolveCanonicalPath(fileURLToPath(import.meta.url));
const invokedPath = process.argv[1] ? resolveCanonicalPath(process.argv[1]) : '';
if (invokedPath && (invokedPath === scriptPath || invokedPath.toLowerCase() === scriptPath.toLowerCase())) {
    seedReleaseAssets(parseSeedReleaseAssetsArgs(process.argv.slice(2)))
        .then((result) => {
            if (!result.ok) {
                process.exitCode = 1;
            }
        })
        .catch((error) => {
            console.error(error);
            process.exitCode = 1;
        });
}
