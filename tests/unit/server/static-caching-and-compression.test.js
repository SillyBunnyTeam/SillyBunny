/* global globalThis */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib';

import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import {
    CONTENT_BOOT_ID,
    SERVER_BOOT_ID,
    bumpRestartCacheGeneration,
    computeContentBootId,
    getRestartCacheBootId,
    getServerBootId,
    resolveRestartCacheClearMode,
} from '../../../src/server-boot-marker.js';
import getResponseCompressionMiddleware, {
    ANDROID_STATIC_COMPRESSION_CACHE_BYTES,
    DESKTOP_STATIC_COMPRESSION_CACHE_BYTES,
    createCompressedStaticMiddleware,
    createStaticCompressionCache,
    getDefaultStaticCompressionCacheMaxBytes,
    isDirectLoopbackRequest,
    shouldBypassLoopbackCompression,
} from '../../../src/middleware/response-compression.js';
import {
    MANIFEST_FILE_NAME,
    RECONCILE_MARKER_FILE_NAME,
    buildManifest,
    fingerprintCard,
    reconcileManagedContentWithStatus,
} from '../../../src/sillybunny-managed-content.js';
import { applyFrontendAssetHeaders } from '../../../src/frontend-assets.js';
import { setPublicAssetHeaders } from '../../../src/middleware/frontend-assets.js';
import getWebpackServeMiddleware from '../../../src/middleware/webpack-serve.js';
import { setConfigFilePath } from '../../../src/util.js';
import { createCard, createCardFile, createSpriteFile, createWorldFile } from '../../support/fixtures/managed-content/fixture-builder.js';
import { canCreateFileSymlinks, createDirectoryLink } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

jest.unstable_mockModule('../../../src/endpoints/thumbnails.js', () => ({
    invalidateThumbnail: jest.fn(),
}));

const swSource = fs.readFileSync(path.join(repoRoot, 'public', 'sw.js'), 'utf8');

let createRestartCacheClearMiddleware;
let compileIpPatterns;
let getForwardedIps;
let getTrustedProxies;
let isIpInPatterns;
let getWhitelistMiddleware;
let contentManager;
let groupsModule;

const tempDirs = [];

function makeTempDir(prefix = 'sb-perf-pr5-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function getRawHttp(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { headers });
        req.setTimeout(3000, () => req.destroy(new Error(`Timeout: ${url}`)));
        req.once('error', reject);
        req.once('response', async (res) => {
            const chunks = [];
            for await (const chunk of res) {
                chunks.push(chunk);
            }
            resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks),
            });
        });
    });
}

function getRawPath(port, rawPath, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
        // `http.get(url)` would normalize dot segments and double slashes, so the request line is built by hand.
        const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers });
        req.setTimeout(3000, () => req.destroy(new Error(`Timeout: ${rawPath}`)));
        req.once('error', reject);
        req.once('response', async (res) => {
            const chunks = [];
            for await (const chunk of res) {
                chunks.push(chunk);
            }
            resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks),
            });
        });
        req.end();
    });
}

function createSwHarness(origin = 'http://127.0.0.1:4444') {
    const listeners = new Map();
    const cacheStores = new Map();
    let pendingPutBarrier = null;
    const putCalls = [];
    const fetchCalls = [];

    const caches = {
        async open(name) {
            if (!cacheStores.has(name)) {
                cacheStores.set(name, new Map());
            }
            const store = cacheStores.get(name);
            return {
                async match(request) {
                    return store.get(request.url) ?? undefined;
                },
                async put(request, response) {
                    putCalls.push({ cacheName: name, url: request.url, body: response.bodyText });
                    if (pendingPutBarrier) {
                        await pendingPutBarrier;
                    }
                    store.set(request.url, response);
                },
            };
        },
        async keys() {
            return [...cacheStores.keys()];
        },
        async delete(name) {
            return cacheStores.delete(name);
        },
    };

    function makeResponse(url, bodyText = `body:${url}`) {
        return {
            ok: true,
            type: 'basic',
            bodyText,
            consumed: false,
            clone() {
                if (this.consumed) {
                    throw new Error('Cannot clone an already-consumed Response');
                }
                return makeResponse(url, bodyText);
            },
        };
    }

    const context = vm.createContext({
        URL,
        Object,
        Promise,
        caches,
        console: { debug: () => {}, error: () => {} },
        fetch: async (request) => {
            fetchCalls.push(request.url);
            return makeResponse(request.url);
        },
        self: {
            location: new URL(origin),
            skipWaiting: () => {},
            clients: { claim: async () => {} },
            addEventListener(type, handler) {
                listeners.set(type, handler);
            },
        },
    });

    vm.runInContext(swSource, context);

    return {
        putCalls,
        fetchCalls,
        setPutBarrier(promise) {
            pendingPutBarrier = promise;
        },
        dispatchFetch(pathname, method = 'GET') {
            const url = new URL(pathname, origin).toString();
            let respondedPromise = null;
            const waitUntilPromises = [];
            const event = {
                request: { url, method },
                respondWith(promise) {
                    respondedPromise = Promise.resolve(promise).then((res) => {
                        if (res) {
                            res.consumed = true;
                        }
                        return res;
                    });
                },
                waitUntil(promise) {
                    waitUntilPromises.push(Promise.resolve(promise));
                },
            };
            listeners.get('fetch')(event);
            return { respondedPromise, waitUntilPromises };
        },
    };
}

beforeAll(async () => {
    ({ createRestartCacheClearMiddleware } = await import('../../../src/middleware/restartCacheClear.js'));
    ({ compileIpPatterns, getForwardedIps, getTrustedProxies, isIpInPatterns } = await import('../../../src/express-common.js'));
    ({ default: getWhitelistMiddleware } = await import('../../../src/middleware/whitelist.js'));
    contentManager = await import('../../../src/endpoints/content-manager.js');
    groupsModule = await import('../../../src/endpoints/groups.js');
});

afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('1. Content-fingerprint restartCacheClear & boot ID', () => {
    test('computes deterministic CONTENT_BOOT_ID quickly on warm stat cache and preserves SERVER_BOOT_ID', () => {
        computeContentBootId();
        const start = performance.now();
        const computed = computeContentBootId();
        const elapsedMs = performance.now() - start;

        expect(computed).toBe(CONTENT_BOOT_ID);
        expect(computed).toMatch(/^c-[0-9a-f]{24}$/);
        expect(elapsedMs).toBeLessThan(250);
        expect(getServerBootId()).toBe(SERVER_BOOT_ID);
        expect(SERVER_BOOT_ID).not.toBe(CONTENT_BOOT_ID);
    });

    test('changes CONTENT_BOOT_ID when package version, git ref, public subdirs, manifest, global or per-user extensions mutate', () => {
        const root = makeTempDir('sb-boot-fp-');
        const dataRoot = path.join(root, 'data');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }));
        fs.mkdirSync(path.join(root, '.git', 'refs', 'heads'), { recursive: true });
        fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/staging\n');
        fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'staging'), '1111111111111111111111111111111111111111\n');
        fs.mkdirSync(path.join(root, 'public', 'scripts', 'extensions', 'third-party', 'ext-a'), { recursive: true });
        fs.mkdirSync(path.join(root, 'public', 'css'), { recursive: true });
        fs.mkdirSync(path.join(root, 'public', 'locales'), { recursive: true });
        fs.mkdirSync(path.join(root, 'public', 'lib'), { recursive: true });
        fs.mkdirSync(path.join(dataRoot, 'default-user', 'extensions', 'user-ext'), { recursive: true });
        fs.writeFileSync(path.join(root, 'public', 'index.html'), '<html>v1</html>');
        fs.writeFileSync(path.join(root, 'public', 'scripts', 'openai.js'), 'export const v = 1;\n');
        fs.writeFileSync(path.join(root, 'public', 'css', 'sillybunny-theme.css'), 'body { color: red; }\n');
        fs.writeFileSync(path.join(root, 'public', 'locales', 'en.json'), '{"ok":"OK"}');
        fs.writeFileSync(path.join(root, 'public', 'lib', 'bundle.js'), 'export const b = 1;\n');
        fs.writeFileSync(
            path.join(root, 'public', 'scripts', 'extensions', 'third-party', 'ext-a', 'manifest.json'),
            '{"display_name":"A","version":"1.0.0"}',
        );
        fs.writeFileSync(
            path.join(dataRoot, 'default-user', 'extensions', 'user-ext', 'manifest.json'),
            '{"display_name":"UserExt","version":"1.0.0"}',
        );
        fs.writeFileSync(
            path.join(dataRoot, 'default-user', 'extensions', 'user-ext', 'index.js'),
            'export const ext = 1;\n',
        );

        const base = computeContentBootId({ rootDir: root, dataRoot });
        expect(computeContentBootId({ rootDir: root, dataRoot })).toBe(base);

        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.1' }));
        const afterPkg = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterPkg).not.toBe(base);

        fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'staging'), '2222222222222222222222222222222222222222\n');
        const afterGit = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterGit).not.toBe(afterPkg);

        fs.writeFileSync(path.join(root, 'public', 'index.html'), '<html>v2-longer-payload</html>');
        const afterPublic = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterPublic).not.toBe(afterGit);

        fs.writeFileSync(path.join(root, 'public', 'scripts', 'openai.js'), 'export const v = 222222;\n');
        const afterScriptsSubdir = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterScriptsSubdir).not.toBe(afterPublic);

        fs.writeFileSync(path.join(root, 'public', 'css', 'sillybunny-theme.css'), 'body { color: blue; font-size: 16px; }\n');
        const afterCssSubdir = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterCssSubdir).not.toBe(afterScriptsSubdir);

        fs.writeFileSync(path.join(root, 'public', 'locales', 'en.json'), '{"ok":"Okay-Updated"}');
        const afterLocalesSubdir = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterLocalesSubdir).not.toBe(afterCssSubdir);

        fs.writeFileSync(path.join(root, 'public', 'lib', 'bundle.js'), 'export const b = 222222;\n');
        const afterLibSubdir = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterLibSubdir).not.toBe(afterLocalesSubdir);

        fs.mkdirSync(path.join(root, 'dist', 'frontend'), { recursive: true });
        fs.writeFileSync(path.join(root, 'dist', 'frontend', 'asset-manifest.json'), '{"assets":{}}');
        const afterManifest = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterManifest).not.toBe(afterLibSubdir);

        fs.writeFileSync(
            path.join(root, 'public', 'scripts', 'extensions', 'third-party', 'ext-a', 'manifest.json'),
            '{"display_name":"A","version":"1.1.0-updated"}',
        );
        const afterGlobalExt = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterGlobalExt).not.toBe(afterManifest);

        fs.writeFileSync(
            path.join(dataRoot, 'default-user', 'extensions', 'user-ext', 'index.js'),
            'export const ext = 222222;\n',
        );
        const afterUserExtEdit = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterUserExtEdit).not.toBe(afterGlobalExt);

        fs.mkdirSync(path.join(dataRoot, 'default-user', 'extensions', 'user-ext-2'), { recursive: true });
        const afterUserExtInstall = computeContentBootId({ rootDir: root, dataRoot });
        expect(afterUserExtInstall).not.toBe(afterUserExtEdit);
    });

    test('sees a change to any file of an extension, global or per-user, and follows symlinked extension folders', () => {
        const root = makeTempDir('sb-boot-fp-ext-');
        const dataRoot = path.join(root, 'data');
        const outside = path.join(root, 'outside');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }));
        const thirdParty = path.join(root, 'public', 'scripts', 'extensions', 'third-party');
        const userExtensions = path.join(dataRoot, 'alice', 'extensions');
        const earlier = new Date('2026-01-01T00:00:00Z');
        let editCount = 0;
        const writeFile = (filePath, content) => {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, content);
            editCount += 1;
            const stamp = new Date(earlier.getTime() + editCount * 60_000);
            fs.utimesSync(filePath, stamp, stamp);
        };

        for (const base of [path.join(thirdParty, 'global-ext'), path.join(userExtensions, 'user-ext'), path.join(outside, 'linked-source')]) {
            writeFile(path.join(base, 'manifest.json'), '{"js":"main.js","css":"style.css"}');
            writeFile(path.join(base, 'main.js'), 'export const main = 1;\n');
            writeFile(path.join(base, 'style.css'), 'body { color: red; }\n');
            writeFile(path.join(base, 'lib', 'nested', 'helper.js'), 'export const helper = 1;\n');
        }
        createDirectoryLink(path.join(outside, 'linked-source'), path.join(thirdParty, 'linked-global'));
        createDirectoryLink(path.join(outside, 'linked-source'), path.join(userExtensions, 'linked-user'));
        // A link back to its own folder must end the walk, not loop it.
        createDirectoryLink(path.join(thirdParty, 'global-ext'), path.join(thirdParty, 'global-ext', 'loop'));

        const idOf = () => computeContentBootId({ rootDir: root, dataRoot });
        const baseline = idOf();
        expect(idOf()).toBe(baseline);

        const editedFiles = [
            path.join(thirdParty, 'global-ext', 'main.js'),
            path.join(thirdParty, 'global-ext', 'style.css'),
            path.join(thirdParty, 'global-ext', 'lib', 'nested', 'helper.js'),
            path.join(userExtensions, 'user-ext', 'main.js'),
            path.join(userExtensions, 'user-ext', 'style.css'),
            path.join(userExtensions, 'user-ext', 'lib', 'nested', 'helper.js'),
            // Reached through a symlinked extension folder (the same files serve both links).
            path.join(outside, 'linked-source', 'style.css'),
            path.join(outside, 'linked-source', 'lib', 'nested', 'helper.js'),
        ];
        let previous = baseline;
        for (const filePath of editedFiles) {
            writeFile(filePath, `/* edited ${editCount} */ ${'x'.repeat(editCount)}\n`);
            const current = idOf();
            expect({ filePath, changed: current !== previous }).toEqual({ filePath, changed: true });
            previous = current;
        }

        writeFile(path.join(thirdParty, 'global-ext', 'lib', 'added.js'), 'export {};\n');
        const afterAdd = idOf();
        expect(afterAdd).not.toBe(previous);
        fs.rmSync(path.join(thirdParty, 'global-ext', 'lib', 'added.js'));
        expect(idOf()).not.toBe(afterAdd);
    });

    describe('extension walk stays inside the extension and is bounded', () => {
        const describeWithFileSymlinks = canCreateFileSymlinks() ? describe : describe.skip;

        const earlier = new Date('2026-01-01T00:00:00Z');
        let editCount = 0;
        const writeFile = (filePath, content = 'x') => {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, content);
            editCount += 1;
            const stamp = new Date(earlier.getTime() + editCount * 60_000);
            fs.utimesSync(filePath, stamp, stamp);
        };

        function makeServerRoot() {
            const root = makeTempDir('sb-boot-fp-walk-');
            fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }));
            return {
                root,
                dataRoot: path.join(root, 'data'),
                thirdParty: path.join(root, 'public', 'scripts', 'extensions', 'third-party'),
            };
        }

        function writeExtension(directory, name) {
            writeFile(path.join(directory, name, 'manifest.json'), '{"js":"main.js"}');
            writeFile(path.join(directory, name, 'main.js'), 'export const main = 1;\n');
            return path.join(directory, name);
        }

        /** A tree with a known size (4 x 5 x 100 files in 3 levels) and a link that loops back inside it. */
        function makeLargeTree() {
            const tree = makeTempDir('sb-boot-fp-large-');
            for (const top of ['a', 'b', 'c', 'd']) {
                for (const sub of ['s0', 's1', 's2', 's3', 's4']) {
                    for (let index = 0; index < 100; index++) {
                        fs.mkdirSync(path.join(tree, top, sub), { recursive: true });
                        fs.writeFileSync(path.join(tree, top, sub, `f${index}.js`), 'x');
                    }
                }
            }
            createDirectoryLink(tree, path.join(tree, 'a', 'loop-back'));
            return tree;
        }

        /** Records every fs call of the walk as `{ call, target }`; `paths` is the list of targets only. */
        function recordFsCalls() {
            const calls = [];
            for (const name of ['opendirSync', 'readdirSync', 'lstatSync', 'statSync', 'realpathSync', 'readlinkSync', 'readFileSync', 'existsSync', 'accessSync']) {
                const original = fs[name];
                jest.spyOn(fs, name).mockImplementation((target, ...rest) => {
                    calls.push({ call: name, target: String(target) });
                    return original(target, ...rest);
                });
            }
            Object.defineProperty(calls, 'paths', { get: () => calls.map(({ target }) => target) });
            return calls;
        }

        const isInside = (candidate, directory) => candidate === directory || candidate.startsWith(directory + path.sep);

        describeWithFileSymlinks('with symbolic links', () => {
            test('never reads through a symlink found inside an extension, so a link to a large tree costs nothing', () => {
                const { root, dataRoot, thirdParty } = makeServerRoot();
                const outside = makeLargeTree();
                const extension = writeExtension(thirdParty, 'linking-ext');
                createDirectoryLink(outside, path.join(extension, 'link'));
                fs.symlinkSync(path.join(outside, 'a', 's0', 'f0.js'), path.join(extension, 'linked-file.js'));

                const calls = recordFsCalls();
                const idOf = () => computeContentBootId({ rootDir: root, dataRoot });
                const baseline = idOf();
                jest.restoreAllMocks();

                expect(calls.paths.some(candidate => candidate.endsWith(`${path.sep}linking-ext${path.sep}main.js`))).toBe(true);
                // Nothing below a link and nothing in the target tree is touched. The link itself may only be
                // examined without following it.
                const linkPaths = [path.join(extension, 'link'), path.join(extension, 'linked-file.js')];
                expect(calls.filter(({ target }) => isInside(target, outside) || target.startsWith(linkPaths[0] + path.sep))).toEqual([]);
                const followingCalls = new Set(['opendirSync', 'readdirSync', 'statSync', 'realpathSync', 'readFileSync', 'existsSync', 'accessSync']);
                expect(calls.filter(({ call, target }) => followingCalls.has(call) && linkPaths.includes(target))).toEqual([]);
                expect(idOf()).toBe(baseline);

                // The target's content is not read, so an edit made only there is not seen; a link that
                // points somewhere else, and an edit to a real file of the extension, are.
                writeFile(path.join(outside, 'a', 's0', 'f0.js'), 'edited behind the link');
                expect(idOf()).toBe(baseline);

                const otherTarget = makeTempDir('sb-boot-fp-other-');
                fs.rmSync(path.join(extension, 'link'));
                createDirectoryLink(otherTarget, path.join(extension, 'link'));
                const afterRetarget = idOf();
                expect(afterRetarget).not.toBe(baseline);

                writeFile(path.join(extension, 'main.js'), 'export const main = 2;\n');
                expect(idOf()).not.toBe(afterRetarget);
            });

            test('a symlink loop in one extension does not hide an edit in another extension of the same directory', () => {
                const { root, dataRoot, thirdParty } = makeServerRoot();
                const userExtensions = path.join(dataRoot, 'alice', 'extensions');
                const idOf = () => computeContentBootId({ rootDir: root, dataRoot });

                for (const directory of [thirdParty, userExtensions]) {
                    const healthy = writeExtension(directory, 'aaa-healthy');
                    const looping = writeExtension(directory, 'bbb-looping');
                    fs.symlinkSync(path.join(looping, 'self.js'), path.join(looping, 'self.js'));
                    fs.symlinkSync(path.join(looping, 'pong'), path.join(looping, 'ping'));
                    fs.symlinkSync(path.join(looping, 'ping'), path.join(looping, 'pong'));
                    createDirectoryLink(path.join(looping, 'dir-loop'), path.join(looping, 'dir-loop'));
                    createDirectoryLink(path.join(directory, 'ccc-root-loop'), path.join(directory, 'ccc-root-loop'));

                    const before = idOf();
                    expect(idOf()).toBe(before);
                    writeFile(path.join(healthy, 'main.js'), 'export const main = 2;\n');
                    expect(idOf()).not.toBe(before);
                }
            });
        });

        test('does not walk node_modules or .git inside an extension', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            const extension = writeExtension(thirdParty, 'vendored-ext');
            for (const skipped of ['node_modules', path.join('lib', 'node_modules'), '.git']) {
                writeFile(path.join(extension, skipped, 'pkg', 'index.js'), 'module.exports = 1;\n');
            }

            const calls = recordFsCalls();
            const idOf = () => computeContentBootId({ rootDir: root, dataRoot });
            const baseline = idOf();
            jest.restoreAllMocks();

            expect(calls.paths.some(candidate => candidate.endsWith(`${path.sep}vendored-ext${path.sep}main.js`))).toBe(true);
            expect(calls.paths.filter(candidate => candidate.includes(`${path.sep}node_modules${path.sep}pkg`))).toEqual([]);
            writeFile(path.join(extension, 'node_modules', 'pkg', 'index.js'), 'module.exports = 2;\n');
            expect(idOf()).toBe(baseline);
            writeFile(path.join(extension, 'lib', 'plain.js'), 'export {};\n');
            expect(idOf()).not.toBe(baseline);
        });

        test('fails towards changed and logs a warning, without throwing, when an extension exceeds the entry or depth bound', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            const extension = writeExtension(thirdParty, 'big-ext');
            for (let index = 0; index < 10; index++) {
                writeFile(path.join(extension, 'lib', `f${index}.js`));
            }
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const idWith = extensionWalkLimits => computeContentBootId({ rootDir: root, dataRoot, extensionWalkLimits });

                // manifest.json, main.js, lib and its 10 files: 13 entries fit a limit of 13 exactly.
                const exact = { maxEntries: 13, maxDepth: 4 };
                expect(idWith(exact)).toBe(idWith(exact));
                expect(warnSpy).not.toHaveBeenCalled();

                const tooFewEntries = { maxEntries: 12, maxDepth: 4 };
                expect(() => idWith(tooFewEntries)).not.toThrow();
                expect(warnSpy).toHaveBeenCalledTimes(1);
                expect(warnSpy.mock.calls[0][0]).toContain(extension);
                expect(warnSpy.mock.calls[0][0]).toContain('12-entry limit');
                expect(idWith(tooFewEntries)).not.toBe(idWith(tooFewEntries));

                warnSpy.mockClear();
                writeFile(path.join(extension, 'lib', 'deeper', 'deepest.js'));
                // The extension folder is depth 0, `lib` depth 1, `lib/deeper` depth 2.
                const tooShallow = { maxEntries: 100, maxDepth: 1 };
                expect(() => idWith(tooShallow)).not.toThrow();
                expect(warnSpy).toHaveBeenCalledTimes(1);
                expect(warnSpy.mock.calls[0][0]).toContain(extension);
                expect(warnSpy.mock.calls[0][0]).toContain('1-level depth limit');
                expect(idWith(tooShallow)).not.toBe(idWith(tooShallow));

                warnSpy.mockClear();
                const deepEnough = { maxEntries: 100, maxDepth: 2 };
                expect(idWith(deepEnough)).toBe(idWith(deepEnough));
                expect(warnSpy).not.toHaveBeenCalled();

                writeExtension(thirdParty, 'extra-ext-1');
                writeExtension(thirdParty, 'extra-ext-2');
                warnSpy.mockClear();
                const cappedDirFirst = idWith({ maxEntries: 2, maxDepth: 4 });
                expect(warnSpy.mock.calls.some(([msg]) => msg.includes(thirdParty) && msg.includes('2-entry limit'))).toBe(true);
                expect(idWith({ maxEntries: 2, maxDepth: 4 })).not.toBe(cappedDirFirst);
            } finally {
                warnSpy.mockRestore();
            }
        });

        test('one entry budget covers every extension of every directory, and an exhausted budget counts as changed', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            writeExtension(thirdParty, 'aaa-bundled');
            writeExtension(path.join(dataRoot, 'alice', 'extensions'), 'bbb-own');
            const idWith = maxTotalEntries => computeContentBootId({ rootDir: root, dataRoot, extensionWalkLimits: { maxTotalEntries } });

            // Each directory lists one extension, and each extension holds manifest.json and main.js: 6 entries.
            expect(idWith(6)).toBe(idWith(6));
            expect(() => idWith(5)).not.toThrow();
            expect(idWith(5)).not.toBe(idWith(5));
        });

        test('a start with many large extensions reads a bounded number of entries', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            for (let extension = 0; extension < 40; extension++) {
                for (let file = 0; file < 40; file++) {
                    fs.mkdirSync(path.join(thirdParty, `ext${extension}`), { recursive: true });
                    fs.writeFileSync(path.join(thirdParty, `ext${extension}`, `f${file}.js`), 'x');
                }
            }

            const calls = recordFsCalls();
            computeContentBootId({ rootDir: root, dataRoot, extensionWalkLimits: { maxTotalEntries: 100 } });
            jest.restoreAllMocks();

            expect(calls.filter(({ call }) => call === 'lstatSync').length).toBeLessThan(300);
        });

        test('stops listing an extension at the entry bound and still hashes the extensions after it', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            const big = writeExtension(thirdParty, 'bbb-big');
            for (let index = 0; index < 60; index++) {
                writeFile(path.join(big, `f${String(index).padStart(2, '0')}.js`));
            }
            writeExtension(thirdParty, 'ccc-after');
            const limits = { maxEntries: 10, maxDepth: 4 };

            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const calls = recordFsCalls();
            try {
                computeContentBootId({ rootDir: root, dataRoot, extensionWalkLimits: limits });
            } finally {
                warnSpy.mockRestore();
                jest.restoreAllMocks();
            }

            const readPaths = calls.paths;
            const bigEntriesRead = readPaths.filter(candidate => candidate.startsWith(`${big}${path.sep}f`));
            expect(bigEntriesRead.length).toBeLessThanOrEqual(limits.maxEntries);
            expect(readPaths.some(candidate => candidate.endsWith(`${path.sep}ccc-after${path.sep}main.js`))).toBe(true);
        });

        test('an entry that cannot be read counts as changed and leaves the rest of the walk running', () => {
            const { root, dataRoot, thirdParty } = makeServerRoot();
            const unreadable = writeExtension(thirdParty, 'bbb-unreadable');
            writeFile(path.join(unreadable, 'mmm-secret.js'));
            writeFile(path.join(unreadable, 'zzz-after.js'));
            writeExtension(thirdParty, 'ccc-after');
            const failing = path.join(unreadable, 'mmm-secret.js');

            const readPaths = [];
            for (const name of ['lstatSync', 'statSync']) {
                const original = fs[name];
                jest.spyOn(fs, name).mockImplementation((target, ...rest) => {
                    readPaths.push(String(target));
                    if (String(target) === failing) {
                        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
                    }
                    return original(target, ...rest);
                });
            }
            const idOf = () => computeContentBootId({ rootDir: root, dataRoot });

            let first;
            expect(() => { first = idOf(); }).not.toThrow();
            expect(idOf()).not.toBe(first);
            // The entries after the failing one, in the same extension and in the next one, are still read.
            expect(readPaths).toContain(path.join(unreadable, 'zzz-after.js'));
            expect(readPaths.some(candidate => candidate.endsWith(`${path.sep}ccc-after${path.sep}main.js`))).toBe(true);
        });
    });

    test('detects public/ subdirectory edits even without .git (Docker layout) and wires bumpRestartCacheGeneration in extension routes', () => {
        const dockerRoot = makeTempDir('sb-docker-fp-');
        fs.writeFileSync(path.join(dockerRoot, 'package.json'), JSON.stringify({ version: '2.0.0-dev' }));
        fs.mkdirSync(path.join(dockerRoot, 'public', 'scripts', 'sillybunny-editor'), { recursive: true });
        fs.writeFileSync(path.join(dockerRoot, 'public', 'scripts', 'sillybunny-editor', 'dialog.js'), 'export const d = 1;\n');

        const before = computeContentBootId({ rootDir: dockerRoot });
        fs.writeFileSync(path.join(dockerRoot, 'public', 'scripts', 'sillybunny-editor', 'dialog.js'), 'export const d = 999999;\n');
        const after = computeContentBootId({ rootDir: dockerRoot });
        expect(after).not.toBe(before);

        const extensionsSource = fs.readFileSync(path.join(repoRoot, 'src', 'endpoints', 'extensions.js'), 'utf8');
        const usersPrivateSource = fs.readFileSync(path.join(repoRoot, 'src', 'endpoints', 'users-private.js'), 'utf8');
        expect(extensionsSource).toMatch(/import\s*\{[^}]*bumpRestartCacheGeneration[^}]*\}\s*from\s*'\.\.\/server-boot-marker\.js'/);
        expect((extensionsSource.match(/invalidateBrowserCaches\(request, Boolean\(global\)\)/g) ?? []).length).toBe(6);
        expect((extensionsSource.match(/bumpRestartCacheGeneration\(/g) ?? []).length).toBeGreaterThanOrEqual(2);
        expect(usersPrivateSource).toMatch(/import\s*\{[^}]*bumpRestartCacheGeneration[^}]*\}\s*from\s*'\.\.\/server-boot-marker\.js'/);
        expect(usersPrivateSource).toMatch(/bumpRestartCacheGeneration\(\)/);
    });

    test('extension routes bump the cache-clear value of the acting user only, unless an admin changes a global extension', async () => {
        const serverRoot = makeTempDir('sb-ext-scope-');
        const globalDir = path.join(serverRoot, 'public', 'scripts', 'extensions', 'third-party');
        const users = {
            alice: { admin: false },
            bob: { admin: false },
            root: { admin: true },
        };
        fs.mkdirSync(path.join(globalDir, 'shared-ext'), { recursive: true });
        fs.mkdirSync(path.join(globalDir, 'shared-ext-2'), { recursive: true });
        for (const [handle, user] of Object.entries(users)) {
            user.extensions = path.join(serverRoot, 'data', handle, 'extensions');
            fs.mkdirSync(path.join(user.extensions, `${handle}-ext`), { recursive: true });
            fs.mkdirSync(path.join(user.extensions, `${handle}-ext-2`), { recursive: true });
        }

        const originalCwd = process.cwd();
        process.chdir(serverRoot);
        const { router } = await import('../../../src/endpoints/extensions.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            const handle = request.headers['x-test-user'];
            request.user = {
                profile: { handle, admin: users[handle].admin },
                directories: { extensions: users[handle].extensions },
            };
            next();
        });
        app.use(router);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        const postDelete = (handle, body) => fetch(`http://127.0.0.1:${server.address().port}/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-user': handle },
            body: JSON.stringify(body),
        });
        const bootIds = () => Object.fromEntries(['alice', 'bob', 'root'].map(handle => [handle, getRestartCacheBootId({ mode: 'content', userHandle: handle })]));

        try {
            const beforeOwnDelete = bootIds();
            const ownDelete = await postDelete('alice', { extensionName: 'alice-ext' });
            expect(ownDelete.status).toBe(200);
            const afterOwnDelete = bootIds();
            expect(afterOwnDelete.alice).not.toBe(beforeOwnDelete.alice);
            expect(afterOwnDelete.bob).toBe(beforeOwnDelete.bob);
            expect(afterOwnDelete.root).toBe(beforeOwnDelete.root);

            const refusedGlobalDelete = await postDelete('alice', { extensionName: 'shared-ext', global: true });
            expect(refusedGlobalDelete.status).toBe(403);
            expect(fs.existsSync(path.join(globalDir, 'shared-ext'))).toBe(true);
            expect(bootIds()).toEqual(afterOwnDelete);

            const adminOwnDelete = await postDelete('root', { extensionName: 'root-ext' });
            expect(adminOwnDelete.status).toBe(200);
            const afterAdminOwnDelete = bootIds();
            expect(afterAdminOwnDelete.root).not.toBe(afterOwnDelete.root);
            expect(afterAdminOwnDelete.alice).toBe(afterOwnDelete.alice);
            expect(afterAdminOwnDelete.bob).toBe(afterOwnDelete.bob);

            const globalDelete = await postDelete('root', { extensionName: 'shared-ext', global: true });
            expect(globalDelete.status).toBe(200);
            const afterGlobalDelete = bootIds();
            for (const handle of ['alice', 'bob', 'root']) {
                expect(afterGlobalDelete[handle]).not.toBe(afterAdminOwnDelete[handle]);
            }
        } finally {
            process.chdir(originalCwd);
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('supports SB_DEV=1 always mode override and live bumpRestartCacheGeneration()', () => {
        expect(resolveRestartCacheClearMode('content', {})).toBe('content');
        expect(resolveRestartCacheClearMode('always', {})).toBe('always');
        expect(resolveRestartCacheClearMode('content', { SB_DEV: '1' })).toBe('always');

        const middleware = createRestartCacheClearMiddleware({ enabled: true, mode: 'content' });
        const beforeBootId = getRestartCacheBootId({ mode: 'content', env: {} });
        const cookieBefore = `sillybunny_cache_cleared=${encodeURIComponent(`${beforeBootId}.2`)}`;

        const headersUnchanged = new Map();
        middleware(
            { headers: { cookie: cookieBefore } },
            { headersSent: false, setHeader: (k, v) => headersUnchanged.set(k, v), cookie: () => {} },
            () => {},
        );
        expect(headersUnchanged.has('Clear-Site-Data')).toBe(false);

        const bumpedBootId = bumpRestartCacheGeneration();
        expect(bumpedBootId).not.toBe(beforeBootId);
        expect(getRestartCacheBootId({ mode: 'always', env: {} })).toContain(SERVER_BOOT_ID);

        const headersAfterBump = new Map();
        let issuedBootCookie = null;
        middleware(
            { headers: { cookie: cookieBefore } },
            {
                headersSent: false,
                setHeader: (k, v) => headersAfterBump.set(k, v),
                cookie: (_name, value) => {
                    issuedBootCookie = value;
                },
            },
            () => {},
        );
        expect(headersAfterBump.get('Clear-Site-Data')).toBe('"cache"');
        expect(issuedBootCookie).toBe(bumpedBootId);
    });
});

describe('2. Service Worker disk-thrash & loopback SWR fixes (public/sw.js)', () => {
    test('does not intercept unhashed .js/.mjs modules or loopback SWR assets', async () => {
        const loopbackSw = createSwHarness('http://127.0.0.1:4444');

        expect(loopbackSw.dispatchFetch('/script.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/scripts/sillybunny-tabs.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/scripts/module.mjs').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/css/sillybunny-theme.css').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/lib/jquery.min.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/img/ai4.png').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/webfonts/fa-solid-900.woff2').respondedPromise).toBeNull();
        expect(loopbackSw.putCalls).toHaveLength(0);

        const remoteSw = createSwHarness('https://sillybunny.example.com');
        const remoteCss = remoteSw.dispatchFetch('/css/sillybunny-theme.css');
        expect(remoteCss.respondedPromise).not.toBeNull();
        await remoteCss.respondedPromise;
        await Promise.all(remoteCss.waitUntilPromises);
        expect(remoteSw.putCalls).toHaveLength(1);
    });

    test('returns immutable /frontend-assets/ responses without awaiting cache.put on the critical path', async () => {
        const sw = createSwHarness('https://sillybunny.example.com');
        let releasePut;
        sw.setPutBarrier(new Promise((resolve) => {
            releasePut = resolve;
        }));

        const { respondedPromise, waitUntilPromises } = sw.dispatchFetch('/frontend-assets/style-89abcdef.css');
        expect(respondedPromise).not.toBeNull();

        const response = await respondedPromise;
        expect(response.ok).toBe(true);
        expect(waitUntilPromises.length).toBeGreaterThan(0);

        releasePut();
        await Promise.all(waitUntilPromises);
        expect(sw.putCalls).toHaveLength(1);
    });
});

describe('3. Loopback compression bypass and bounded static LRU', () => {
    test('bypasses loopback ONLY when no proxy headers are present', () => {
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '127.0.0.2' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::FFFF:127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.2' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '192.168.1.25' }, headers: {} })).toBe(false);

        for (const proxyHeader of ['x-forwarded-for', 'forwarded', 'via', 'x-real-ip', 'cf-connecting-ip', 'x-forwarded-proto', 'x-forwarded-host']) {
            const req = {
                socket: { remoteAddress: '127.0.0.1' },
                headers: { [proxyHeader]: '203.0.113.5' },
            };
            expect(isDirectLoopbackRequest(req)).toBe(false);
            expect(shouldBypassLoopbackCompression(req, { loopbackBypass: 'auto', env: {} })).toBe(false);
        }

        const directLoopback = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: 'auto', env: {} })).toBe(true);
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: false, env: {} })).toBe(false);
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: 'auto', env: { SILLYBUNNY_TEST_COMPRESSION: '1' } })).toBe(false);
    });

    test('judges a request by its socket address and never by request.ip, which follows X-Forwarded-For under trust proxy', () => {
        // With trust proxy on, Express sets `ip` from the header, so a remote client can make `ip` read as loopback.
        expect(isDirectLoopbackRequest({ ip: '127.0.0.1', socket: { remoteAddress: '192.0.2.10' }, headers: {} })).toBe(false);
        expect(isDirectLoopbackRequest({ ip: '192.0.2.10', socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe(true);
    });

    test('the loopback bypass and requireHttps judge the same requests local, except that Via and X-Forwarded-Host only end the bypass', async () => {
        const previousRequireHttps = process.env.SILLYTAVERN_REQUIREHTTPS;
        process.env.SILLYTAVERN_REQUIREHTTPS = 'true';
        let requireHttpsMiddleware;
        try {
            ({ default: requireHttpsMiddleware } = await import('../../../src/middleware/requireHttps.js'));
        } finally {
            if (previousRequireHttps === undefined) {
                delete process.env.SILLYTAVERN_REQUIREHTTPS;
            } else {
                process.env.SILLYTAVERN_REQUIREHTTPS = previousRequireHttps;
            }
        }

        // requireHttps lets plain HTTP through only for a request from this machine, so a pass on a request that says
        // "http" over a non-secure connection means it judged the request local.
        const requireHttpsJudgesLocal = (address, headers) => {
            let passed = false;
            requireHttpsMiddleware(
                { ip: address, socket: { remoteAddress: address }, secure: false, hostname: 'app.example', headers },
                { status() { return this; }, json() {} },
                () => { passed = true; },
            );
            return passed;
        };
        const bypassJudgesLocal = (address, headers) => shouldBypassLoopbackCompression(
            { ip: address, socket: { remoteAddress: address }, headers },
            { loopbackBypass: 'auto', env: {} },
        );

        const loopbackAddresses = ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.2'];
        const remoteAddresses = ['192.0.2.10', '::ffff:192.0.2.10', '2001:db8::1'];
        const sharedHeaders = ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip'];
        const headerSets = [{}, { host: 'localhost' }, ...sharedHeaders.map(name => ({ [name]: 'http' })), { 'x-forwarded-for': '' }];

        const disagreements = [];
        let judgedLocal = 0;
        for (const address of [...loopbackAddresses, ...remoteAddresses]) {
            for (const headers of headerSets) {
                const forRequireHttps = requireHttpsJudgesLocal(address, headers);
                const forBypass = bypassJudgesLocal(address, headers);
                judgedLocal += forBypass ? 1 : 0;
                if (forRequireHttps !== forBypass) {
                    disagreements.push({ address, headers, requireHttps: forRequireHttps, bypass: forBypass });
                }
            }
        }
        expect(disagreements).toEqual([]);
        expect(judgedLocal).toBeGreaterThan(0);

        // HTTPS enforcement keeps a fixed header list so extra forwarding headers do not reject local requests.
        // The bypass only saves CPU, so for it a wrong "not local" costs a compressed response and it counts both headers.
        for (const address of loopbackAddresses) {
            for (const headerName of ['via', 'x-forwarded-host']) {
                const headers = { [headerName]: 'proxy.example' };
                expect({ address, headerName, requireHttpsLocal: requireHttpsJudgesLocal(address, headers) })
                    .toEqual({ address, headerName, requireHttpsLocal: true });
                expect({ address, headerName, bypass: bypassJudgesLocal(address, headers) })
                    .toEqual({ address, headerName, bypass: false });
            }
        }
        for (const address of remoteAddresses) {
            expect(requireHttpsJudgesLocal(address, { via: '1.1 proxy' })).toBe(false);
        }
    });

    test('compresses proxied dynamic responses at the compression package defaults and keeps the 2048-byte threshold', async () => {
        const largePayload = { text: 'sillybunny-perf-payload-'.repeat(200) };
        const smallPayload = { text: 'tiny' };
        let observedAcceptEncoding = null;

        const app = express();
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.get('/large', (req, res) => {
            observedAcceptEncoding = req.headers['accept-encoding'];
            res.json(largePayload);
        });
        app.get('/small', (_req, res) => res.json(smallPayload));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}`;
            const largeJson = Buffer.from(JSON.stringify(largePayload));
            const brotliDefault = brotliCompressSync(largeJson, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
            const gzipDefault = gzipSync(largeJson, { level: 6 });

            const directRes = await getRawHttp(`${url}/large`, { 'Accept-Encoding': 'gzip, deflate, br' });
            expect(directRes.headers['content-encoding']).toBeUndefined();

            const proxiedBrotli = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip, deflate, br',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedBrotli.headers['content-encoding']).toBe('br');
            expect(proxiedBrotli.body.equals(brotliDefault)).toBe(true);

            const proxiedGzip = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedGzip.headers['content-encoding']).toBe('gzip');
            expect(proxiedGzip.body.length).toBe(gzipDefault.length);
            expect(gunzipSync(proxiedGzip.body).equals(largeJson)).toBe(true);

            // A client that accepts brotli keeps getting brotli whatever the runtime, and the request headers reach routes untouched.
            const proxiedZstdClient = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip, deflate, br, zstd',
                'Forwarded': 'for=198.51.100.42',
            });
            expect(proxiedZstdClient.headers['content-encoding']).toBe('br');
            expect(observedAcceptEncoding).toBe('gzip, deflate, br, zstd');
            expect(JSON.parse(brotliDecompressSync(proxiedZstdClient.body).toString('utf8'))).toEqual(largePayload);

            const proxiedBrOnly = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'br, gzip;q=0',
                'Via': '1.1 reverse-proxy',
            });
            expect(proxiedBrOnly.headers['content-encoding']).toBe('br');

            const proxiedSmall = await getRawHttp(`${url}/small`, {
                'Accept-Encoding': 'gzip, deflate, br',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedSmall.headers['content-encoding']).toBeUndefined();
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('caps static compressed LRU at 32 MB Android / 128 MB desktop, evicts old bytes, and invalidates on mtime/size change', async () => {
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'android', env: {} })).toBe(ANDROID_STATIC_COMPRESSION_CACHE_BYTES);
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'linux', env: { SILLYBUNNY_ANDROID_APP: '1' } })).toBe(ANDROID_STATIC_COMPRESSION_CACHE_BYTES);
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'win32', env: {} })).toBe(DESKTOP_STATIC_COMPRESSION_CACHE_BYTES);

        const staticRoot = makeTempDir('sb-static-lru-');
        const assetAPath = path.join(staticRoot, 'a.js');
        const assetBPath = path.join(staticRoot, 'b.js');
        fs.writeFileSync(assetAPath, `export const a = "${'alpha-'.repeat(800)}";\n`);
        fs.writeFileSync(assetBPath, `export const b = "${'bravo-'.repeat(800)}";\n`);

        const statA = fs.statSync(assetAPath);
        const entryAProbeCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const warmedProbe = await entryAProbeCache.warm(assetAPath, statA, 'gzip');
        expect(warmedProbe).not.toBeNull();

        const boundedCache = createStaticCompressionCache({ maxBytes: warmedProbe.buffer.byteLength + 16 });
        await boundedCache.warm(assetAPath, statA, 'gzip');
        expect(boundedCache.get(assetAPath, statA, 'gzip')).not.toBeNull();

        const statB = fs.statSync(assetBPath);
        await boundedCache.warm(assetBPath, statB, 'gzip');
        expect(boundedCache.stats().bytesUsed).toBeLessThanOrEqual(warmedProbe.buffer.byteLength + 16);
        expect(boundedCache.get(assetAPath, statA, 'gzip')).toBeNull();
        expect(boundedCache.get(assetBPath, statB, 'gzip')).not.toBeNull();

        const middlewareCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const app = express();
        app.use(createCompressedStaticMiddleware(staticRoot, { cache: middlewareCache, preferGzip: true, loopbackBypass: false }));
        app.use(express.static(staticRoot));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}/a.js`;
            const firstMiss = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(firstMiss.statusCode).toBe(200);
            expect(firstMiss.headers.vary).toContain('Accept-Encoding');

            await middlewareCache.warm(assetAPath, statA, 'gzip');
            const secondHit = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(secondHit.headers['content-encoding']).toBe('gzip');
            expect(secondHit.headers.vary).toContain('Accept-Encoding');
            expect(secondHit.headers.etag).toBe(firstMiss.headers.etag);
            expect(secondHit.headers.etag).toMatch(/^W\/"/);
            expect(gunzipSync(secondHit.body).toString('utf8')).toContain('export const a =');

            const notModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': secondHit.headers.etag,
            });
            expect(notModified.statusCode).toBe(304);

            const strongFormNotModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': secondHit.headers.etag.replace(/^W\//, ''),
            });
            expect(strongFormNotModified.statusCode).toBe(304);

            const wildcardNotModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': '*',
            });
            expect(wildcardNotModified.statusCode).toBe(304);

            const updatedSource = `export const a = "${'updated-delta-'.repeat(900)}";\n`;
            fs.writeFileSync(assetAPath, updatedSource);
            const future = new Date(Date.now() + 10_000);
            fs.utimesSync(assetAPath, future, future);

            const afterMutate = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(afterMutate.body.toString('utf8')).toBe(updatedSource);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('compressed static cache answers every request path like express.static, whether the cache is cold or warm', async () => {
        const parentRoot = makeTempDir('sb-static-parity-');
        const staticRoot = path.join(parentRoot, 'public');
        const body = `export const value = "${'parity-'.repeat(800)}";\n`;
        const realFiles = ['a.js', '.dot.js', 'sub/b.css', '.hidden/secret.json', 'sub/index.html'];
        for (const relative of realFiles) {
            fs.mkdirSync(path.dirname(path.join(staticRoot, relative)), { recursive: true });
            fs.writeFileSync(path.join(staticRoot, relative), body);
        }

        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const cachedApp = express();
        cachedApp.use(createCompressedStaticMiddleware(staticRoot, { cache, loopbackBypass: false, env: {} }));
        cachedApp.use(express.static(staticRoot));
        const referenceApp = express();
        referenceApp.use(express.static(staticRoot));

        const listen = app => new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const cachedServer = await listen(cachedApp);
        const referenceServer = await listen(referenceApp);

        const rootName = path.basename(staticRoot);
        const requestPaths = [
            '/a.js',
            '//a.js',
            '/./a.js',
            '/sub/../a.js',
            '/a.js?cache=1',
            '/.dot.js',
            '/sub/.dot.js',
            '/.hidden/secret.json',
            '/a.js/',
            '/a.js%2F',
            '/.dot.js/',
            '/.dot.js%2F',
            '/sub/b.css',
            '/sub/b.css/',
            '/sub/index.html',
            '/sub/index.html/',
            '/sub/',
            '/missing.js',
            '/../a.js',
            '/%2e%2e/a.js',
            '/sub/..%2f..%2fa.js',
            `/sub/../../${rootName}/a.js`,
            `/sub/..%2f..%2f${rootName}%2fa.js`,
            '/a%5C..%5Ca.js',
            '/a.js%00',
            '/%E0%A4%A.js',
        ];

        const readAll = async (port, headers) => {
            const results = [];
            for (const requestPath of requestPaths) {
                const response = await getRawPath(port, requestPath, headers);
                const decoded = response.headers['content-encoding'] === 'gzip' ? gunzipSync(response.body) : response.body;
                results.push({ requestPath, statusCode: response.statusCode, servedBody: response.statusCode === 200 ? decoded.equals(Buffer.from(body)) : null });
            }
            return results;
        };

        try {
            const headers = { 'Accept-Encoding': 'gzip' };
            const expected = await readAll(referenceServer.address().port, headers);
            expect(expected.find(r => r.requestPath === '/a.js').statusCode).toBe(200);
            expect(expected.find(r => r.requestPath === '/.dot.js').statusCode).toBe(404);

            const cold = await readAll(cachedServer.address().port, headers);
            expect(cold).toEqual(expected);

            for (const relative of realFiles) {
                const filePath = path.join(staticRoot, relative);
                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
            }
            const warm = await readAll(cachedServer.address().port, headers);
            expect(warm).toEqual(expected);

            const warmHit = await getRawPath(cachedServer.address().port, '/a.js', headers);
            expect(warmHit.headers['content-encoding']).toBe('gzip');

            const failedPrecondition = await getRawPath(cachedServer.address().port, '/a.js', { ...headers, 'If-Match': '"not-the-etag"' });
            const referencePrecondition = await getRawPath(referenceServer.address().port, '/a.js', { ...headers, 'If-Match': '"not-the-etag"' });
            expect(referencePrecondition.statusCode).toBe(412);
            expect(failedPrecondition.statusCode).toBe(412);
        } finally {
            await new Promise(resolve => cachedServer.close(resolve));
            await new Promise(resolve => referenceServer.close(resolve));
        }
    });

    test('mounts static compressed LRU in server-main.js, honors no-transform, and rejects mid-warm file mutations', async () => {
        const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
        const staticLruPos = serverMainSource.indexOf('createCompressedStaticMiddleware(publicDirectory');
        const expressStaticPos = serverMainSource.indexOf('express.static(publicDirectory');
        expect(staticLruPos).toBeGreaterThan(-1);
        expect(expressStaticPos).toBeGreaterThan(staticLruPos);

        const staticRoot = makeTempDir('sb-static-live-');
        const scriptPath = path.join(staticRoot, 'app.js');
        const noTransformPath = path.join(staticRoot, 'raw.js');
        const payloadText = `export const msg = "${'live-lru-'.repeat(600)}";\n`;
        fs.writeFileSync(scriptPath, payloadText);
        fs.writeFileSync(noTransformPath, payloadText);

        const staleCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const initialStat = fs.statSync(scriptPath);
        const mismatchedWarm = await staleCache.warm(scriptPath, {
            size: initialStat.size + 10,
            mtimeMs: initialStat.mtimeMs,
        }, 'gzip');
        expect(mismatchedWarm).toBeNull();
        expect(staleCache.stats().entries).toBe(0);

        const liveCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const customSetHeaders = (res, filePath) => {
            if (filePath.endsWith('raw.js')) {
                res.setHeader('Cache-Control', 'public, no-transform');
                return;
            }
            setPublicAssetHeaders(res, filePath);
        };

        const app = express();
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use(createCompressedStaticMiddleware(staticRoot, {
            cache: liveCache,
            preferGzip: true,
            env: {},
            setHeaders: customSetHeaders,
        }));
        app.use(express.static(staticRoot, { setHeaders: customSetHeaders }));

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            const directLoopback = await getRawHttp(`${baseUrl}/app.js`, { 'Accept-Encoding': 'gzip, br' });
            expect(directLoopback.headers['content-encoding']).toBeUndefined();
            expect(liveCache.stats().entries).toBe(0);

            const proxiedMiss = await getRawHttp(`${baseUrl}/app.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(proxiedMiss.headers['content-encoding']).toBe('br');
            expect(brotliDecompressSync(proxiedMiss.body).toString('utf8')).toBe(payloadText);

            await liveCache.warm(scriptPath, fs.statSync(scriptPath), 'gzip');
            const proxiedHit = await getRawHttp(`${baseUrl}/app.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(proxiedHit.headers['content-encoding']).toBe('gzip');
            expect(proxiedHit.headers['cache-control']).toBe('no-cache');
            expect(proxiedHit.headers.etag).toBe(proxiedMiss.headers.etag);
            expect(proxiedHit.headers.etag).toMatch(/^W\/"/);
            expect(proxiedHit.headers.vary).toContain('Accept-Encoding');
            expect(liveCache.stats().hits).toBeGreaterThanOrEqual(1);
            expect(gunzipSync(proxiedHit.body).toString('utf8')).toBe(payloadText);

            const noTransformRes = await getRawHttp(`${baseUrl}/raw.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(noTransformRes.headers['content-encoding']).toBeUndefined();
            expect(noTransformRes.headers.vary).toBeUndefined();
            expect(noTransformRes.body.toString('utf8')).toBe(payloadText);
            expect(liveCache.get(noTransformPath, fs.statSync(noTransformPath), 'gzip')).toBeNull();
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('serves hashed /frontend-assets/ through compressed static LRU (br/gzip, immutable, ETag, 304) for proxied clients and bypasses direct loopback', async () => {
        const distDir = makeTempDir('sb-dist-frontend-');
        const hashedFile = 'style-0123456789ab.css';
        const cssBody = 'body { background: #111; color: #eee; }\n'.repeat(120);
        const hashedPath = path.join(distDir, hashedFile);
        fs.writeFileSync(hashedPath, cssBody, 'utf8');

        const assetCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });

        const app = express();
        app.use('/frontend-assets', createCompressedStaticMiddleware(distDir, {
            cache: assetCache,
            setHeaders: applyFrontendAssetHeaders,
            loopbackBypass: 'auto',
            preferGzip: false,
        }), express.static(distDir, { setHeaders: applyFrontendAssetHeaders }));

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}/frontend-assets/${hashedFile}`;

            // First proxied request warms the LRU asynchronously while serving 200.
            const firstProxied = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(firstProxied.statusCode).toBe(200);
            expect(firstProxied.headers.vary).toMatch(/Accept-Encoding/i);

            // Warm both br and gzip encodings explicitly for deterministic assertions.
            const stat = fs.statSync(hashedPath);
            await assetCache.warm(hashedPath, stat, 'br');
            await assetCache.warm(hashedPath, stat, 'gzip');

            const brRes = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(brRes.statusCode).toBe(200);
            expect(brRes.headers['content-encoding']).toBe('br');
            expect(brRes.headers['cache-control']).toContain('immutable');
            expect(brRes.headers.etag).toBeTruthy();
            expect(brotliDecompressSync(brRes.body).toString('utf8')).toBe(cssBody);

            const gzipRes = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(gzipRes.statusCode).toBe(200);
            expect(gzipRes.headers['content-encoding']).toBe('gzip');
            expect(gzipRes.headers['cache-control']).toContain('immutable');
            expect(gzipRes.headers.etag).toBeTruthy();
            expect(gunzipSync(gzipRes.body).toString('utf8')).toBe(cssBody);

            const conditional = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
                'If-None-Match': brRes.headers.etag,
            });
            expect(conditional.statusCode).toBe(304);

            const loopback = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
            });
            expect(loopback.statusCode).toBe(200);
            expect(loopback.headers['content-encoding']).toBeUndefined();
            expect(loopback.body.toString('utf8')).toBe(cssBody);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    describe('canServe option of the compressed static middleware', () => {
        const body = `export const value = "${'can-serve-'.repeat(400)}";\n`;
        const gzipHeaders = { 'Accept-Encoding': 'gzip' };

        function makeRoot(files = { 'a.js': body }) {
            const staticRoot = makeTempDir('sb-can-serve-');
            for (const [relative, content] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(staticRoot, relative)), { recursive: true });
                fs.writeFileSync(path.join(staticRoot, relative), content);
            }
            return staticRoot;
        }

        /** Runs `run(port)` against `app` and closes the server, kept-alive sockets included, whatever the outcome. */
        async function withServer(app, run) {
            const server = await new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
            try {
                return await run(server.address().port);
            } finally {
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        }

        function mountWithFallback(staticRoot, options) {
            const app = express();
            app.use(createCompressedStaticMiddleware(staticRoot, { loopbackBypass: false, ...options }));
            app.use(express.static(staticRoot));
            return app;
        }

        test('does not answer, set a header, look up or warm the cache for a file that canServe refuses, even when the cache already holds it', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            await cache.warm(filePath, fs.statSync(filePath), 'gzip');
            expect(cache.stats().entries).toBe(1);
            const get = jest.spyOn(cache, 'get');
            const warm = jest.spyOn(cache, 'warm');
            const canServe = jest.fn(() => false);

            await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                for (let attempt = 1; attempt <= 3; attempt += 1) {
                    const response = await getRawPath(port, '/a.js', gzipHeaders);
                    expect(response.statusCode).toBe(200);
                    expect(response.headers['content-encoding']).toBeUndefined();
                    expect(response.headers.vary).toBeUndefined();
                    expect(response.headers.etag).toMatch(/^W\/"/);
                    expect(response.body.toString('utf8')).toBe(body);
                }
            });

            expect(canServe).toHaveBeenCalledTimes(3);
            expect(get).not.toHaveBeenCalled();
            expect(warm).not.toHaveBeenCalled();
        });

        test('gives canServe the resolved absolute path and the stat, and keeps serving an allowed file from the cache', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const canServe = jest.fn(() => true);

            await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                const cold = await getRawPath(port, '/./a.js?cache=1', gzipHeaders);
                expect(cold.statusCode).toBe(200);
                expect(cold.headers['content-encoding']).toBeUndefined();

                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
                const warm = await getRawPath(port, '/a.js', gzipHeaders);
                expect(warm.headers['content-encoding']).toBe('gzip');
                expect(gunzipSync(warm.body).toString('utf8')).toBe(body);
            });

            expect(canServe).toHaveBeenCalledTimes(2);
            for (const [targetPath, fileStat] of canServe.mock.calls) {
                expect(targetPath).toBe(filePath);
                expect(fileStat.isFile()).toBe(true);
                expect(fileStat.size).toBe(Buffer.byteLength(body));
            }
            expect(cache.stats().hits).toBe(1);
        });

        test('does not call canServe for a request that the middleware passes on anyway', async () => {
            const staticRoot = makeRoot({
                'a.js': body,
                'raw.js': body,
                '.dot.js': body,
                'a.png': body,
                'sub/index.html': body,
            });
            const canServe = jest.fn(() => true);
            const setHeaders = (res, filePath) => {
                if (filePath.endsWith('raw.js')) {
                    res.setHeader('Cache-Control', 'public, no-transform');
                }
            };
            const passedOn = [
                ['a POST', '/a.js', gzipHeaders, 'POST'],
                ['a Range request', '/a.js', { ...gzipHeaders, Range: 'bytes=0-9' }],
                ['an If-Match request', '/a.js', { ...gzipHeaders, 'If-Match': '"x"' }],
                ['an If-Unmodified-Since request', '/a.js', { ...gzipHeaders, 'If-Unmodified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT' }],
                ['a client without Accept-Encoding', '/a.js', {}],
                ['a client that refuses both encodings', '/a.js', { 'Accept-Encoding': 'identity' }],
                ['a missing file', '/missing.js', gzipHeaders],
                ['a directory', '/sub', gzipHeaders],
                ['a dotfile', '/.dot.js', gzipHeaders],
                ['a trailing slash', '/a.js/', gzipHeaders],
                ['a malformed escape', '/%E0%A4%A.js', gzipHeaders],
                ['an extension that is not compressed', '/a.png', gzipHeaders],
                ['a file that opts out with no-transform', '/raw.js', gzipHeaders],
            ];

            await withServer(mountWithFallback(staticRoot, { cache: createStaticCompressionCache(), canServe, setHeaders }), async (port) => {
                for (const [label, requestPath, headers, method] of passedOn) {
                    await getRawPath(port, requestPath, headers, method);
                    expect({ label, calls: canServe.mock.calls.length }).toEqual({ label, calls: 0 });
                }

                await getRawPath(port, '/a.js', gzipHeaders);
                expect(canServe).toHaveBeenCalledTimes(1);
            });

            const loopbackApp = mountWithFallback(staticRoot, { cache: createStaticCompressionCache(), canServe, loopbackBypass: 'auto', env: {} });
            await withServer(loopbackApp, async (port) => {
                await getRawPath(port, '/a.js', gzipHeaders);
                expect(canServe).toHaveBeenCalledTimes(1);
            });
        });

        test('treats a canServe that throws, or that does not return true, as "do not serve", and does not answer 500 itself', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const refusals = {
                throws: () => {
                    throw new Error('predicate failed');
                },
                returnsNothing: () => undefined,
                returnsPromise: () => Promise.resolve(true),
            };

            for (const [label, canServe] of Object.entries(refusals)) {
                const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
                const warm = jest.spyOn(cache, 'warm');

                await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                    for (let attempt = 1; attempt <= 2; attempt += 1) {
                        const response = await getRawPath(port, '/a.js', gzipHeaders);
                        expect({ label, status: response.statusCode, encoding: response.headers['content-encoding'] }).toEqual({ label, status: 200, encoding: undefined });
                        expect(response.body.toString('utf8')).toBe(body);
                    }
                });

                expect(warm).not.toHaveBeenCalled();
            }
        });

        test('server-main.js hands the immutable route\'s predicate to the compressed middleware of /frontend-assets/ and to no other mount', () => {
            const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
            const immutableMount = /const compressedFrontendImmutableMiddleware = createCompressedStaticMiddleware\(FRONTEND_DIST_ROOT, \{[^}]*\}\);/.exec(serverMainSource);
            expect(immutableMount?.[0]).toContain('canServe: frontendAssetMiddleware.canServeImmutable');
            expect(serverMainSource.match(/\bcanServe:/g)).toHaveLength(1);
        });
    });

    test('wires compressed static LRU ahead of /frontend-assets/, dist/frontend/ fallbacks, and /lib.js', () => {
        const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
        expect(serverMainSource).toContain('FRONTEND_DIST_ROOT');
        expect(serverMainSource).toContain('applyFrontendAssetHeaders');
        expect(serverMainSource).toContain('createCompressedStaticMiddleware(FRONTEND_DIST_ROOT');
        expect(serverMainSource).toContain('app.use(FRONTEND_ASSET_PREFIX, compressedFrontendImmutableMiddleware, frontendAssetMiddleware.immutableAssets);');
        expect(serverMainSource).toContain('compressedFrontendPublicMiddleware(request, response');

        const webpackServeSource = fs.readFileSync(path.join(repoRoot, 'src', 'middleware', 'webpack-serve.js'), 'utf8');
        expect(webpackServeSource).toContain('createCompressedStaticMiddleware');
        expect(webpackServeSource).toContain('getCompressedLibHandler(outputPath)');
        expect(webpackServeSource).toContain('response.setHeader(\'Cache-Control\', \'no-cache\')');
        expect(webpackServeSource).toContain('error.code !== \'ENOENT\'');
        expect(typeof getWebpackServeMiddleware).toBe('function');
    });
});

describe('4. Precompiled CIDR whitelist, getForwardedIps fast-path, and Handlebars-free 403', () => {
    test('precompiles CIDR entries once per whitelist snapshot and re-compiles on array or push mutation', () => {
        const patterns = ['127.0.0.1', '192.168.0.0/16', '10.0.0.0/8'];
        const initialCompiled = compileIpPatterns(patterns);

        expect(isIpInPatterns('127.0.0.1', patterns)).toBe(true);
        expect(isIpInPatterns('::ffff:127.0.0.1', patterns)).toBe(true);
        expect(isIpInPatterns('::1', patterns)).toBe(false);

        for (let i = 0; i < 100; i++) {
            expect(isIpInPatterns('127.0.0.1', patterns)).toBe(true);
            expect(isIpInPatterns('192.168.1.50', patterns)).toBe(true);
            expect(isIpInPatterns('203.0.113.9', patterns)).toBe(false);
        }
        expect(compileIpPatterns(patterns)).toBe(initialCompiled);

        patterns.push('203.0.113.9');
        expect(isIpInPatterns('203.0.113.9', patterns)).toBe(true);
        expect(compileIpPatterns(patterns)).not.toBe(initialCompiled);

        const freshCompiled = compileIpPatterns(['::1']);
        expect(freshCompiled.allowsIpv6Loopback).toBe(true);
        expect(freshCompiled.allowsIpv4Loopback).toBe(false);
    });

    test('keeps getTrustedProxies cached by value when SILLYTAVERN_WHITELIST env var returns a fresh array per lookup', () => {
        const previousEnv = process.env.SILLYTAVERN_WHITELIST;
        try {
            process.env.SILLYTAVERN_WHITELIST = JSON.stringify(['127.0.0.1', '::1', '192.168.0.0/16']);
            const first = getTrustedProxies();
            const second = getTrustedProxies();
            expect(second).toBe(first);
            expect(first).toEqual(['127.0.0.1', '::1', '192.168.0.0/16']);

            process.env.SILLYTAVERN_WHITELIST = JSON.stringify(['127.0.0.1', '10.0.0.0/8']);
            const updated = getTrustedProxies();
            expect(updated).not.toBe(first);
            expect(updated).toEqual(['127.0.0.1', '10.0.0.0/8']);
            expect(getTrustedProxies()).toBe(updated);
        } finally {
            if (previousEnv === undefined) {
                delete process.env.SILLYTAVERN_WHITELIST;
            } else {
                process.env.SILLYTAVERN_WHITELIST = previousEnv;
            }
            getTrustedProxies();
        }
    });

    test('short-circuits getForwardedIps with zero config lookups when no forwarded headers exist', () => {
        const readConfig = jest.fn((_key, defaultValue) => defaultValue);
        const ips = getForwardedIps(
            { headers: { host: '127.0.0.1:4444', 'user-agent': 'Mozilla/5.0' } },
            ['127.0.0.1'],
            { readConfig },
        );
        expect(ips).toEqual([]);
        expect(readConfig).not.toHaveBeenCalled();

        const withHeader = getForwardedIps(
            { headers: { 'x-real-ip': '198.51.100.8' } },
            ['127.0.0.1'],
            { readConfig },
        );
        expect(withHeader).toEqual(['198.51.100.8']);
        expect(readConfig).toHaveBeenCalledTimes(1);
    });

    test('renders escaped 403 whitelist page without importing handlebars', async () => {
        const whitelistSource = fs.readFileSync(path.join(repoRoot, 'src', 'middleware', 'whitelist.js'), 'utf8');
        expect(whitelistSource).not.toMatch(/from\s+['"]handlebars['"]/);

        const dataRoot = makeTempDir('sb-wl-403-');
        fs.mkdirSync(path.join(dataRoot, '_errors'), { recursive: true });
        fs.writeFileSync(path.join(dataRoot, '_errors', 'forbidden-by-whitelist.html'), '<p>Blocked: {{ipDetails}}</p>');
        const previousDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = dataRoot;

        try {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const middleware = await getWhitelistMiddleware();
            let status = 200;
            let body = '';
            middleware(
                {
                    socket: { remoteAddress: '203.0.113.99' },
                    headers: { 'user-agent': 'test' },
                    path: '/test',
                },
                {
                    status(code) {
                        status = code;
                        return this;
                    },
                    send(payload) {
                        body = payload;
                        return this;
                    },
                },
                () => {},
            );
            expect(status).toBe(403);
            expect(body).toBe('<p>Blocked: 203.0.113.99</p>');
        } finally {
            globalThis.DATA_ROOT = previousDataRoot;
        }
    });
});

describe('5. Cold-boot content & group reconciliation markers', () => {
    test('skips managed PNG/theme hashing and content.log writes on unchanged boots, and re-triggers on mutation or version bump', async () => {
        const bundledDir = makeTempDir('sb-bundled-');
        const userRoot = makeTempDir('sb-user-');

        const cardV1 = createCardFile({ card: createCard({ character_version: '1', first_mes: 'Hello v1' }) });
        const cardV2 = createCardFile({ card: createCard({ character_version: '2', first_mes: 'Hello v2' }) });
        const worldV1 = createWorldFile([{ key: ['lore'], content: 'v1' }]);
        const spriteV1 = createSpriteFile(1);

        const entries = [
            { filename: 'default_AssistantReisen.png', type: 'character' },
            { filename: 'Assistant Reisen', type: 'sprites' },
            { filename: 'SillyBunny Lexicon.json', type: 'world' },
        ];

        const writeBundledVersion = (cardBuf, previousManifest = null) => {
            fs.mkdirSync(path.join(bundledDir, 'Assistant Reisen'), { recursive: true });
            fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardBuf);
            fs.writeFileSync(path.join(bundledDir, 'Assistant Reisen', 'joy.webp'), spriteV1);
            fs.writeFileSync(path.join(bundledDir, 'SillyBunny Lexicon.json'), worldV1);
            const manifest = buildManifest({ bundledDirectory: bundledDir, entries, previous: previousManifest });
            fs.writeFileSync(path.join(bundledDir, MANIFEST_FILE_NAME), JSON.stringify(manifest));
            return manifest;
        };

        const manifestV1 = writeBundledVersion(cardV1);
        const manifestV2 = writeBundledVersion(cardV2, manifestV1);

        const presetDir = path.join(bundledDir, 'presets', 'openai');
        fs.mkdirSync(presetDir, { recursive: true });
        fs.writeFileSync(path.join(presetDir, 'PresetA.json'), '{}');
        fs.writeFileSync(path.join(presetDir, 'PresetB.json'), '{}');
        fs.writeFileSync(path.join(presetDir, 'PresetC.json'), '{}');

        const contentIndex = [
            ...entries.map(entry => ({ ...entry, folder: bundledDir })),
            { filename: 'presets/openai/PresetA.json', type: 'openai_preset', folder: bundledDir },
            { filename: 'presets/openai/PresetB.json', type: 'openai_preset', folder: bundledDir },
            { filename: 'presets/openai/PresetC.json', type: 'openai_preset', folder: bundledDir },
        ];

        const directories = {
            root: userRoot,
            characters: path.join(userRoot, 'characters'),
            worlds: path.join(userRoot, 'worlds'),
            backups: path.join(userRoot, 'backups'),
            themes: path.join(userRoot, 'themes'),
            quickreplies: path.join(userRoot, 'QuickReplies'),
            openAI_Settings: path.join(userRoot, 'OpenAI Settings'),
        };
        Object.values(directories).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(
            path.join(userRoot, 'default-preset-deletions.json'),
            JSON.stringify({ version: 1, deleted: { 'openai_preset::presets/openai/PresetB.json': true } }),
        );

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(true);
        expect(fs.existsSync(path.join(directories.openAI_Settings, 'PresetB.json'))).toBe(false);

        const contentLogPath = path.join(userRoot, 'content.log');
        const logStatBefore = fs.statSync(contentLogPath);
        const readFileSpy = jest.spyOn(fs, 'readFileSync');

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        const readPaths = readFileSpy.mock.calls.map(([target]) => path.resolve(String(target)));
        expect(readPaths).not.toContain(path.resolve(path.join(directories.characters, 'default_AssistantReisen.png')));
        expect(readPaths.filter(p => p.endsWith('default-preset-deletions.json'))).toHaveLength(1);
        expect(fs.statSync(contentLogPath).mtimeMs).toBe(logStatBefore.mtimeMs);
        readFileSpy.mockRestore();

        const cardPath = path.join(directories.characters, 'default_AssistantReisen.png');
        fs.writeFileSync(cardPath, cardV1);
        const bumpedTime = new Date(Date.now() + 15_000);
        fs.utimesSync(cardPath, bumpedTime, bumpedTime);

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        expect(fingerprintCard(fs.readFileSync(cardPath))).toBe(manifestV2.items[0].fingerprint);

        const readSpyOnVersionBump = jest.spyOn(fs, 'readFileSync');
        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.1.0-test',
        });
        const versionBumpReads = readSpyOnVersionBump.mock.calls.map(([target]) => path.resolve(String(target)));
        expect(versionBumpReads).toContain(path.resolve(cardPath));
        readSpyOnVersionBump.mockRestore();
    });

    test('does not persist managed reconciliation marker when a per-item update fails, allowing next boot to retry', () => {
        const bundledDir = makeTempDir('sb-bundled-retry-');
        const userRoot = makeTempDir('sb-user-retry-');
        const directories = {
            root: userRoot,
            characters: path.join(userRoot, 'characters'),
            worlds: path.join(userRoot, 'worlds'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(directories).forEach(dir => fs.mkdirSync(dir, { recursive: true }));

        const cardV1 = createCardFile({ card: createCard({ character_version: '1', first_mes: 'v1' }) });
        const cardV2 = createCardFile({ card: createCard({ character_version: '2', first_mes: 'v2' }) });
        const entries = [{ filename: 'default_AssistantReisen.png', type: 'character' }];

        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV1);
        const manifestV1 = buildManifest({ bundledDirectory: bundledDir, entries });
        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV2);
        const manifestV2 = buildManifest({ bundledDirectory: bundledDir, entries, previous: manifestV1 });
        fs.writeFileSync(path.join(bundledDir, MANIFEST_FILE_NAME), JSON.stringify(manifestV2));

        // User starts with v1, while bundled v2 file is temporarily missing to induce a caught per-item failure.
        const userCardPath = path.join(directories.characters, 'default_AssistantReisen.png');
        fs.writeFileSync(userCardPath, cardV1);
        fs.rmSync(path.join(bundledDir, 'default_AssistantReisen.png'));

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const failedPass = reconcileManagedContentWithStatus({
            bundledDirectory: bundledDir,
            directories,
            appVersion: '2.0.0-retry',
        });
        expect(failedPass).toEqual({ updated: [], clean: false });
        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(false);
        warnSpy.mockRestore();

        // Once the bundled file is available again, the next boot retries and updates the card + writes the marker.
        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV2);
        const retryPass = reconcileManagedContentWithStatus({
            bundledDirectory: bundledDir,
            directories,
            appVersion: '2.0.0-retry',
        });
        expect(retryPass).toEqual({ updated: ['default_AssistantReisen.png'], clean: true });
        expect(fingerprintCard(fs.readFileSync(userCardPath))).toBe(manifestV2.items[0].fingerprint);
        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(true);
    });

    test('writes .migrated-v1 signature marker after migrateGroupChatsMetadataFormat, skips reads when unchanged, and re-migrates newly copied legacy groups', async () => {
        const userRoot = makeTempDir('sb-groups-marker-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(path.join(userDirs.groups, 'g1.json'), JSON.stringify({
            id: 'g1',
            name: 'Group 1',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        expect(path.basename(markerPath)).toBe('.migrated-v1');
        expect(fs.existsSync(markerPath)).toBe(true);
        expect(fs.readFileSync(markerPath, 'utf8').trim()).toMatch(/^v1:g1\.json:/);
        expect(fs.readdirSync(userDirs.groups)).toEqual(['g1.json']);

        const readFileSpy = jest.spyOn(fs.promises, 'readFile');
        const readdirSpy = jest.spyOn(fs.promises, 'readdir');
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(readFileSpy).not.toHaveBeenCalled();
        expect(readdirSpy).toHaveBeenCalledTimes(1);
        expect(readdirSpy).toHaveBeenCalledWith(userDirs.groups, { withFileTypes: true });
        readFileSpy.mockRestore();
        readdirSpy.mockRestore();

        // Copying a legacy group file later invalidates the signature and triggers migration.
        fs.writeFileSync(path.join(userDirs.groups, 'g2.json'), JSON.stringify({
            id: 'g2',
            name: 'Legacy Imported Group',
            members: [],
            chats: ['c2'],
            chat_id: 'c2',
            chat_metadata: { note: 'imported-legacy-note' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c2.jsonl'), '{"name":"Bob","mes":"Old chat"}\n');

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const migratedGroup = JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'g2.json'), 'utf8'));
        expect(migratedGroup.chat_metadata).toBeUndefined();
        const migratedChatLines = fs.readFileSync(path.join(userDirs.groupChats, 'c2.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(migratedChatLines[0].chat_metadata).toEqual({ note: 'imported-legacy-note' });
        expect(fs.readFileSync(markerPath, 'utf8').trim()).toContain('g2.json:');
    });

    test('does not write the group marker while a group that needs migration was skipped, so the next boot retries it', async () => {
        const userRoot = makeTempDir('sb-groups-skipped-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(path.join(userDirs.groups, 'no-chats.json'), JSON.stringify({
            id: 'no-chats',
            name: 'Legacy group without a chats list',
            members: [],
            chat_id: 'c1',
            chat_metadata: { note: 'kept for the next attempt' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        expect(fs.existsSync(markerPath)).toBe(false);
        expect(JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'no-chats.json'), 'utf8')).chat_metadata).toEqual({ note: 'kept for the next attempt' });

        // The group is fixed by hand (it now lists its chat), and the next boot migrates it and records the marker.
        fs.writeFileSync(path.join(userDirs.groups, 'no-chats.json'), JSON.stringify({
            id: 'no-chats',
            name: 'Legacy group without a chats list',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
            chat_metadata: { note: 'kept for the next attempt' },
        }));
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        warnSpy.mockRestore();

        expect(JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'no-chats.json'), 'utf8')).chat_metadata).toBeUndefined();
        expect(fs.existsSync(markerPath)).toBe(true);
    });

    test('runs the group migration again for groups that an earlier migration version marked as done', async () => {
        const userRoot = makeTempDir('sb-groups-version-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        const groupPath = path.join(userDirs.groups, 'g1.json');
        fs.writeFileSync(groupPath, JSON.stringify({
            id: 'g1',
            name: 'Group 1',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
            chat_metadata: { note: 'needs the migration' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');

        const groupStat = fs.statSync(groupPath);
        const snapshot = `g1.json:${groupStat.size}:${Math.trunc(groupStat.mtimeMs)}`;
        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        fs.mkdirSync(path.dirname(markerPath), { recursive: true });
        const { GROUPS_MIGRATION_VERSION } = groupsModule;
        expect(Number.isInteger(GROUPS_MIGRATION_VERSION)).toBe(true);

        // A marker of the current version for this exact snapshot is trusted.
        fs.writeFileSync(markerPath, `v${GROUPS_MIGRATION_VERSION}:${snapshot}\n`);
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(JSON.parse(fs.readFileSync(groupPath, 'utf8')).chat_metadata).toEqual({ note: 'needs the migration' });

        // The same snapshot marked by an older migration version is migrated again, and the marker moves to the current version.
        fs.writeFileSync(markerPath, `v${GROUPS_MIGRATION_VERSION - 1}:${snapshot}\n`);
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(JSON.parse(fs.readFileSync(groupPath, 'utf8')).chat_metadata).toBeUndefined();
        expect(fs.readFileSync(markerPath, 'utf8')).toMatch(new RegExp(`^v${GROUPS_MIGRATION_VERSION}:g1\\.json:`));
    });
});
