#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const DEFAULT_REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RELEASE_DOWNLOAD_BASE = 'https://github.com/SillyBunnyTeam/SillyBunny/releases/download';
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const DEFAULT_TIMEOUT_MS = 15_000;
// The launch path waits for this step before it starts the server, so one deadline covers every request of the run.
const OPTIONAL_SEED_DEADLINE_MS = 6_000;
// Holds the tag of a release that publishes no tarballs, so the launch path asks for it only once.
const NO_ASSETS_STAMP_FILENAME = '.release-assets-none';
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
// SHA256SUMS lists a few files with one line each.
const MAX_CHECKSUMS_BYTES = 1024 * 1024;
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
            fs.rmSync(backupDir, { recursive: true, force: true });
        }

        return { fileCount: extractedFiles.length, totalBytes };
    } catch (error) {
        fs.rmSync(tempDir, { recursive: true, force: true });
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

function isRegularFile(filePath) {
    try {
        const stat = fs.lstatSync(filePath);
        return !stat.isSymbolicLink() && stat.isFile();
    } catch {
        return false;
    }
}

class ReleaseAssetMismatchError extends Error {}

class HttpStatusError extends Error {
    constructor(status, url) {
        super(`HTTP ${status} fetching ${url}`);
        this.status = status;
    }
}

function readNoAssetsStamp(repoDir) {
    try {
        return fs.readFileSync(path.join(repoDir, 'dist', NO_ASSETS_STAMP_FILENAME), 'utf8').trim();
    } catch {
        return '';
    }
}

function writeNoAssetsStamp(repoDir, tag) {
    try {
        const distDir = path.join(repoDir, 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, NO_ASSETS_STAMP_FILENAME), `${tag}\n`, 'utf8');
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
 * @param {{ outputDir: string, currentHeadSha?: string, helper?: object | null }} options
 * @returns {boolean}
 */
function targetOutputIsUsable(target, repoDir, { outputDir, currentHeadSha = '', helper = null }) {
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
                return manifest.inputsHash === helper.computePublicLibInputsHash({ rootDir: repoDir });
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
                return manifest.inputsHash === helper.computeFrontendInputsHash({
                    repoRoot: repoDir,
                    publicRoot: path.join(repoDir, 'public'),
                });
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
 * Seeds `dist/lib/` and `dist/frontend/` from verified GitHub Release tarballs when `HEAD` matches a release tag.
 * @param {object} [options]
 * @param {boolean} [options.optional=false]
 * @param {string} [options.repoDir=DEFAULT_REPO_DIR]
 * @param {string} [options.tag]
 * @param {string} [options.baseUrl]
 * @param {number} [options.timeoutMs=DEFAULT_TIMEOUT_MS] Limit for each request
 * @param {number} [options.deadlineMs] Limit for all requests together; defaults to a few seconds when `optional` and to none otherwise
 * @param {{ prebuiltLib?: object | null, frontendAssets?: object | null }} [options.helpers] Replaces the helper modules in `src/`; `null` stands for a module that is absent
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

    const missingTargets = [];
    for (const target of RELEASE_ASSET_TARGETS) {
        if (!await isTargetAlreadyFresh(target, repoDir, { currentHeadSha, helpers })) {
            missingTargets.push(target);
        }
    }
    if (missingTargets.length === 0) {
        writeReleaseAssetsStamp();
        return { ok: true, seeded: [], skipped: ['already-fresh'] };
    }

    const effectiveBaseUrl = String(baseUrl || env?.SILLYBUNNY_RELEASE_ASSET_BASE_URL || DEFAULT_RELEASE_DOWNLOAD_BASE).replace(/\/+$/, '');
    if (!isAllowedReleaseBaseUrl(effectiveBaseUrl)) {
        const message = `Refusing insecure release asset base URL: ${effectiveBaseUrl}`;
        stderr(optional ? `Skipping release asset seed: ${message}` : message);
        return { ok: optional, seeded: [], skipped: ['invalid-base-url'] };
    }

    // An explicit run always asks, so a maintainer can retry after a release gains its tarballs.
    if (optional && readNoAssetsStamp(repoDir) === resolvedTag) {
        return { ok: true, seeded: [], skipped: ['no-assets'] };
    }

    const seeded = [];
    const skipped = [];
    let mismatched = false;
    const describeFailure = reason => (optional
        ? `Skipping release asset seed (${resolvedTag}): ${reason}`
        : `Failed to seed release assets (${resolvedTag}): ${reason}`);

    const startedAt = Date.now();
    const requestLimits = () => {
        const remainingMs = deadlineMs > 0 ? deadlineMs - (Date.now() - startedAt) : Infinity;
        if (remainingMs <= 0) {
            throw new Error(`Timed out after ${deadlineMs} ms.`);
        }
        return { timeoutMs: Math.min(timeoutMs, remainingMs) };
    };

    try {
        const sumsUrl = `${effectiveBaseUrl}/${encodeURIComponent(resolvedTag)}/SHA256SUMS`;
        let sumsBuffer;
        try {
            sumsBuffer = await fetchBufferWithLimit(sumsUrl, { ...requestLimits(), maxBytes: MAX_CHECKSUMS_BYTES, fetchImpl });
        } catch (error) {
            // Only a 404 means "this release has no assets". A timeout or a network error says nothing about the release.
            if (optional && error instanceof HttpStatusError && error.status === 404) {
                writeNoAssetsStamp(repoDir, resolvedTag);
                return { ok: true, seeded: [], skipped: ['no-assets'] };
            }
            throw error;
        }
        const checksums = parseSha256Sums(sumsBuffer.toString('utf8'));

        for (const target of missingTargets) {
            const expectedSha = checksums.get(target.tarballName);
            if (!expectedSha || !SHA256_HEX_RE.test(expectedSha)) {
                skipped.push(`${target.key}:missing-checksum`);
                continue;
            }

            const tarballUrl = `${effectiveBaseUrl}/${encodeURIComponent(resolvedTag)}/${target.tarballName}`;
            const gzBuffer = await fetchBufferWithLimit(tarballUrl, { ...requestLimits(), maxBytes: MAX_DOWNLOAD_BYTES, fetchImpl });
            const actualSha = crypto.createHash('sha256').update(gzBuffer).digest('hex');
            if (actualSha !== expectedSha) {
                throw new Error(`SHA-256 mismatch for ${target.tarballName} (${actualSha} !== ${expectedSha}).`);
            }

            const destDir = path.join(repoDir, target.destRelative);
            const helper = await resolveTargetHelper(target, helpers);
            try {
                extractSafeTarGz(gzBuffer, {
                    expectedPrefix: target.expectedPrefix,
                    destDir,
                    // Nothing replaces dist/ before the files are known to fit this checkout.
                    validate: (stagingDir) => {
                        if (!targetOutputIsUsable(target, repoDir, { outputDir: stagingDir, helper })) {
                            throw new ReleaseAssetMismatchError(`${target.tarballName} does not match this checkout and was not installed.`);
                        }
                    },
                });
            } catch (error) {
                if (!(error instanceof ReleaseAssetMismatchError)) {
                    throw error;
                }
                skipped.push(`${target.key}:mismatch`);
                mismatched = true;
                stderr(describeFailure(error.message));
                continue;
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
        const stillMissing = missingTargets.filter(target => !seededSet.has(target.key));
        if (allFresh) {
            writeReleaseAssetsStamp();
        } else if (optional && stillMissing.length > 0 && stillMissing.every(target => skipped.includes(`${target.key}:missing-checksum`))) {
            // SHA256SUMS was readable and has no line for any tarball that is still missing, so this release does not publish them.
            writeNoAssetsStamp(repoDir, resolvedTag);
        }

        return { ok: optional || !mismatched, seeded, skipped };
    } catch (error) {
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
