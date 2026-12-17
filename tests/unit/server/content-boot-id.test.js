import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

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
import { setConfigFilePath } from '../../../src/util.js';
import { canCreateFileSymlinks, createDirectoryLink } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

let createRestartCacheClearMiddleware;

const tempDirs = [];

function makeTempDir(prefix = 'sb-perf-pr5-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

beforeAll(async () => {
    ({ createRestartCacheClearMiddleware } = await import('../../../src/middleware/restartCacheClear.js'));
});

afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('Content-fingerprint restartCacheClear & boot ID', () => {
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
