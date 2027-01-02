import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { unzipSync } from 'fflate';
import webpack from 'webpack';
import yauzl from 'yauzl';

import { setConfigFilePath } from '../../../src/util.js';
import {
    PREBUILT_LIB_FILENAME,
    PREBUILT_LIB_LICENSE_FILENAME,
    PREBUILT_LIB_MANIFEST_FILENAME,
    PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
    PREBUILT_LIB_MAX_BUNDLE_BYTES,
    PREBUILT_LIB_MAX_LICENSE_BYTES,
    PREBUILT_LIB_MAX_MANIFEST_BYTES,
    computePublicLibInputsHash,
    isValidPrebuiltLibManifest,
    readPrebuiltPublicLibManifest,
    sha256Hex,
    trySeedPrebuiltPublicLib,
} from '../../../src/prebuilt-lib.js';
import {
    buildPrebuiltPublicLib,
    createDeterministicTarGz,
} from '../../../scripts/build-prebuilt-lib.js';
import {
    DUPLICATE_ORT_WASM_FILES,
    pruneAndroidNodeModules,
} from '../../../scripts/prune-android-node-modules.js';
import { isBunRuntime } from '../../../src/runtime.js';
import getWebpackServeMiddleware from '../../../src/middleware/webpack-serve.js';
import { getPublicLibCacheInfo, invalidatePublicLibCacheInfo } from '../../../webpack.config.js';
import { canCreateFileSymlinks, createDirectoryLink, nativeTmpDir } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { clampZipEntryMtime, createBackupArchive } = await import('../../../src/users.js');

jest.setTimeout(60000);

const tempRoots = [];

function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(nativeTmpDir(), prefix));
    tempRoots.push(dir);
    return dir;
}

function writeFiles(rootDir, entries) {
    for (const [relativePosixPath, content] of Object.entries(entries)) {
        const target = path.join(rootDir, ...relativePosixPath.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
}

function parseTarGz(archiveBuffer) {
    const tar = zlib.gunzipSync(archiveBuffer);
    const entries = new Map();
    let offset = 0;

    while (offset + 512 <= tar.byteLength) {
        const header = tar.subarray(offset, offset + 512);
        const isZeroBlock = header.every(byte => byte === 0);
        if (isZeroBlock) {
            break;
        }

        const nameEnd = header.indexOf(0, 0);
        const name = header.subarray(0, nameEnd >= 0 && nameEnd < 100 ? nameEnd : 100).toString('utf8');
        const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
        const size = parseInt(sizeText, 8);
        offset += 512;

        entries.set(name, Buffer.from(tar.subarray(offset, offset + size)));
        const paddedSize = Math.ceil(size / 512) * 512;
        offset += paddedSize;
    }

    return entries;
}

function inspectZipWithYauzl(buffer) {
    return new Promise((resolve, reject) => {
        const entries = new Map();
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (openError, zipfile) => {
            if (openError) {
                reject(openError);
                return;
            }
            zipfile.on('error', reject);
            zipfile.on('end', () => resolve(entries));
            zipfile.on('entry', (entry) => {
                zipfile.openReadStream(entry, (streamError, stream) => {
                    if (streamError) {
                        reject(streamError);
                        return;
                    }
                    const chunks = [];
                    stream.on('data', chunk => chunks.push(chunk));
                    stream.on('error', reject);
                    stream.on('end', () => {
                        entries.set(entry.fileName, {
                            content: Buffer.concat(chunks),
                            compressionMethod: entry.compressionMethod,
                        });
                        zipfile.readEntry();
                    });
                });
            });
            zipfile.readEntry();
        });
    });
}

// Lists every entry of a ZIP with its central-directory metadata and, on request, its raw (still compressed) bytes.
function readZipEntries(buffer, { raw = false } = {}) {
    return new Promise((resolve, reject) => {
        const entries = new Map();
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (openError, zipfile) => {
            if (openError) {
                reject(openError);
                return;
            }
            zipfile.on('error', reject);
            zipfile.on('end', () => resolve(entries));
            zipfile.on('entry', (entry) => {
                // yauzl accepts `decompress` for deflated entries only; a stored entry is raw already.
                const readOptions = raw && entry.compressionMethod === 8 ? { decompress: false } : {};
                try {
                    zipfile.openReadStream(entry, readOptions, (streamError, stream) => {
                        if (streamError) {
                            reject(streamError);
                            return;
                        }
                        const chunks = [];
                        stream.on('data', chunk => chunks.push(chunk));
                        stream.on('error', reject);
                        stream.on('end', () => {
                            entries.set(entry.fileName, {
                                content: Buffer.concat(chunks),
                                compressionMethod: entry.compressionMethod,
                                crc32: entry.crc32,
                                uncompressedSize: entry.uncompressedSize,
                                unixMode: entry.externalFileAttributes >>> 16,
                                madeByUnix: (entry.versionMadeBy >> 8) === 3,
                            });
                            zipfile.readEntry();
                        });
                    });
                } catch (error) {
                    reject(error);
                }
            });
            zipfile.readEntry();
        });
    });
}

// Extracts a backup ZIP into a folder the way an unzip tool does: folders from names ending in a slash, Unix permissions from the entry.
async function extractZipToDirectory(buffer, destinationDir) {
    const entries = await readZipEntries(buffer);
    for (const [name, entry] of entries) {
        const target = path.join(destinationDir, ...name.split('/'));
        if (name.endsWith('/')) {
            fs.mkdirSync(target, { recursive: true });
            if (entry.madeByUnix && entry.unixMode) {
                fs.chmodSync(target, entry.unixMode & 0o777);
            }
            continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, entry.content);
        if (entry.madeByUnix && entry.unixMode) {
            fs.chmodSync(target, entry.unixMode & 0o777);
        }
    }
    return entries;
}

// Lists a folder as sorted `kind path mode sha256` rows, so that two trees can be compared with one assertion.
// A folder with files in it is recreated from their paths, so only the mode of an empty folder is part of the row.
function describeTree(rootDir) {
    const rows = [];
    const walk = (dir) => {
        for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, dirent.name);
            const relative = path.relative(rootDir, full).split(path.sep).join('/');
            const mode = (fs.lstatSync(full).mode & 0o777).toString(8);
            if (dirent.isDirectory()) {
                rows.push(fs.readdirSync(full).length === 0 ? `dir ${relative} ${mode}` : `dir ${relative}`);
                walk(full);
            } else if (dirent.isFile()) {
                rows.push(`file ${relative} ${mode} ${sha256Hex(fs.readFileSync(full))}`);
            }
        }
    };
    walk(rootDir);
    return rows.sort();
}

afterAll(() => {
    for (const dir of tempRoots) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('prebuilt public lib.js manifest, seeding, and reproducible build', () => {
    const previousDataRoot = global.DATA_ROOT;
    const previousPrebuiltEnv = process.env.SILLYBUNNY_PREBUILT_LIB_DIR;

    afterEach(() => {
        global.DATA_ROOT = previousDataRoot;
        if (previousPrebuiltEnv === undefined) {
            delete process.env.SILLYBUNNY_PREBUILT_LIB_DIR;
        } else {
            process.env.SILLYBUNNY_PREBUILT_LIB_DIR = previousPrebuiltEnv;
        }
    });

    test('computePublicLibInputsHash is portable across CRLF/LF and reacts to input and webpack.config.js changes', () => {
        const rootLf = makeTempDir('sb-inputs-lf-');
        const rootCrlf = makeTempDir('sb-inputs-crlf-');

        writeFiles(rootLf, {
            'public/lib.js': 'export const a = 1;\nexport const b = 2;\n',
            'webpack.config.js': 'export default function getPublicLibConfig() { return {}; }\n',
            'package.json': '{"name":"sillybunny"}\n',
            'package-lock.json': '{"lockfileVersion":3}\n',
            'bun.lock': '{\n  "lockfileVersion": 1\n}\n',
        });
        writeFiles(rootCrlf, {
            'public/lib.js': 'export const a = 1;\r\nexport const b = 2;\r\n',
            'webpack.config.js': 'export default function getPublicLibConfig() { return {}; }\r\n',
            'package.json': '{"name":"sillybunny"}\r\n',
            'package-lock.json': '{"lockfileVersion":3}\r\n',
            'bun.lock': '{\r\n  "lockfileVersion": 1\r\n}\r\n',
        });

        const hashLf = computePublicLibInputsHash({ rootDir: rootLf });
        const hashCrlf = computePublicLibInputsHash({ rootDir: rootCrlf });

        expect(hashLf).toMatch(/^[0-9a-f]{64}$/);
        expect(hashCrlf).toBe(hashLf);

        fs.writeFileSync(path.join(rootLf, 'webpack.config.js'), 'export default function getPublicLibConfig() { return { mode: "production" }; }\n', 'utf8');
        const webpackChangedHash = computePublicLibInputsHash({ rootDir: rootLf });
        expect(webpackChangedHash).not.toBe(hashLf);

        fs.writeFileSync(path.join(rootLf, 'public', 'lib.js'), 'export const a = 2;\n', 'utf8');
        const changedHash = computePublicLibInputsHash({ rootDir: rootLf });
        expect(changedHash).not.toBe(webpackChangedHash);
    });

    test('getPublicLibCacheInfo derives cacheVersion from computePublicLibInputsHash without checkout-path coupling', () => {
        global.DATA_ROOT = makeTempDir('sb-cache-version-');
        invalidatePublicLibCacheInfo();
        const cacheInfo = getPublicLibCacheInfo({ forceDist: false });
        const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
        const runtimeKey = isBunRuntime() ? 'bun-premin-vendors-full-libs-v4' : 'default';
        const expectedVersion = crypto.createHash('shake256', { outputLength: 8 })
            .update(JSON.stringify([
                pkg.version,
                webpack.version,
                'full-libs-vendor-aliases-v4',
                runtimeKey,
                computePublicLibInputsHash({ rootDir: repoRoot }),
            ]))
            .digest('hex');

        expect(cacheInfo.cacheVersion).toBe(expectedVersion);
    });

    test('trySeedPrebuiltPublicLib seeds verified bundle and rejects missing, mismatched, or corrupted artifacts', () => {
        const prebuiltDir = makeTempDir('sb-prebuilt-src-');
        const outputDir = makeTempDir('sb-prebuilt-out-');
        const bundleContent = Buffer.from('export default { ok: true };\n', 'utf8');
        const inputsHash = sha256Hex('inputs-v1');
        const manifest = {
            schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
            cacheVersion: '0123456789abcdef',
            inputsHash,
            sha256: sha256Hex(bundleContent),
            webpackVersion: webpack.version,
            bundleBytes: bundleContent.byteLength,
            builtWithNode: true,
        };

        // 1. Missing manifest -> returns false cleanly.
        const missingTarget = path.join(outputDir, 'missing', 'lib.js');
        expect(trySeedPrebuiltPublicLib({
            cacheVersion: manifest.cacheVersion,
            inputsHash,
            outputPath: missingTarget,
            prebuiltDir,
        })).toBe(false);
        expect(fs.existsSync(missingTarget)).toBe(false);

        // 2. Write valid prebuilt bundle + manifest -> seeds atomically.
        fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_FILENAME), bundleContent);
        fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_MANIFEST_FILENAME), JSON.stringify(manifest));

        const validTarget = path.join(outputDir, 'valid', 'lib.js');
        expect(trySeedPrebuiltPublicLib({
            cacheVersion: manifest.cacheVersion,
            inputsHash,
            outputPath: validTarget,
            prebuiltDir,
        })).toBe(true);
        expect(fs.readFileSync(validTarget)).toEqual(bundleContent);
        expect(fs.readdirSync(path.dirname(validTarget))).toEqual(['lib.js']);

        // 3. inputsHash mismatch -> returns false and does not write output.
        const staleTarget = path.join(outputDir, 'stale', 'lib.js');
        expect(trySeedPrebuiltPublicLib({
            cacheVersion: manifest.cacheVersion,
            inputsHash: sha256Hex('inputs-v2'),
            outputPath: staleTarget,
            prebuiltDir,
        })).toBe(false);
        expect(fs.existsSync(staleTarget)).toBe(false);

        // 4. Same-length corrupted lib.js -> sha256 check fails before writing output or creating outputDir.
        const corruptedContent = Buffer.from('export default { ok: false};\n', 'utf8');
        expect(corruptedContent.byteLength).toBe(bundleContent.byteLength);
        fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_FILENAME), corruptedContent);

        const corruptTarget = path.join(outputDir, 'corrupt', 'lib.js');
        expect(trySeedPrebuiltPublicLib({
            cacheVersion: manifest.cacheVersion,
            inputsHash,
            outputPath: corruptTarget,
            prebuiltDir,
        })).toBe(false);
        expect(fs.existsSync(corruptTarget)).toBe(false);
        expect(fs.existsSync(path.dirname(corruptTarget))).toBe(false);

        // 5. Post-seed mutation isolation: overwriting source dist/lib/lib.js in place must NOT mutate seeded output (no shared hard-link inode).
        expect(fs.readFileSync(validTarget)).toEqual(bundleContent);
        expect(fs.lstatSync(validTarget).isSymbolicLink()).toBe(false);
    });

    test('trySeedPrebuiltPublicLib rejects symlinked source bundles even when target bytes match manifest', () => {
        const prebuiltDir = makeTempDir('sb-prebuilt-symlink-src-');
        const outsideDir = makeTempDir('sb-prebuilt-symlink-outside-');
        const outputDir = makeTempDir('sb-prebuilt-symlink-out-');
        const bundleContent = Buffer.from('export default { symlinked: true };\n', 'utf8');
        const inputsHash = sha256Hex('inputs-symlink');
        const outsideBundle = path.join(outsideDir, 'real-lib.js');

        fs.writeFileSync(outsideBundle, bundleContent);
        fs.writeFileSync(
            path.join(prebuiltDir, PREBUILT_LIB_MANIFEST_FILENAME),
            JSON.stringify({
                schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
                cacheVersion: 'fedcba9876543210',
                inputsHash,
                sha256: sha256Hex(bundleContent),
                webpackVersion: webpack.version,
                bundleBytes: bundleContent.byteLength,
                builtWithNode: true,
            }),
        );

        const sourceSymlink = path.join(prebuiltDir, PREBUILT_LIB_FILENAME);
        let symlinkCreated = false;
        try {
            fs.symlinkSync(outsideBundle, sourceSymlink);
            symlinkCreated = true;
        } catch {
            // Symlink creation may require elevation on some Windows setups; fall back to lstat spy.
        }

        const symlinkTarget = path.join(outputDir, 'symlink', 'lib.js');
        let lstatSpy = null;
        if (!symlinkCreated) {
            fs.writeFileSync(sourceSymlink, bundleContent);
            const realLstat = fs.lstatSync;
            lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((targetPath, ...args) => {
                if (path.resolve(String(targetPath)) === path.resolve(sourceSymlink)) {
                    return {
                        isSymbolicLink: () => true,
                        isFile: () => false,
                        size: bundleContent.byteLength,
                    };
                }
                return realLstat(targetPath, ...args);
            });
        }

        try {
            expect(trySeedPrebuiltPublicLib({
                cacheVersion: 'fedcba9876543210',
                inputsHash,
                outputPath: symlinkTarget,
                prebuiltDir,
            })).toBe(false);
            expect(fs.existsSync(symlinkTarget)).toBe(false);
        } finally {
            lstatSpy?.mockRestore();
        }
    });

    describe('rejects an offered prebuilt bundle and says why', () => {
        const bundleContent = Buffer.from('export default { offered: true };\n', 'utf8');
        const inputsHash = sha256Hex('inputs-rejection');
        const cacheVersion = 'aaaaaaaaaaaaaaaa';
        let warnSpy;
        let debugSpy;

        beforeEach(() => {
            warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});
        });

        afterEach(() => {
            warnSpy.mockRestore();
            debugSpy.mockRestore();
        });

        function writePrebuilt(manifestOverrides = {}) {
            const dir = makeTempDir('sb-prebuilt-reject-');
            fs.writeFileSync(path.join(dir, PREBUILT_LIB_FILENAME), bundleContent);
            fs.writeFileSync(path.join(dir, PREBUILT_LIB_MANIFEST_FILENAME), JSON.stringify({
                schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
                cacheVersion,
                inputsHash,
                sha256: sha256Hex(bundleContent),
                webpackVersion: webpack.version,
                bundleBytes: bundleContent.byteLength,
                builtWithNode: true,
                ...manifestOverrides,
            }));
            return dir;
        }

        function seed(prebuiltDir, overrides = {}) {
            const outputPath = path.join(makeTempDir('sb-prebuilt-reject-out-'), 'lib.js');
            const seeded = trySeedPrebuiltPublicLib({ cacheVersion, inputsHash, outputPath, prebuiltDir, ...overrides });
            return { seeded, outputPath };
        }

        function loggedLines() {
            return [...warnSpy.mock.calls, ...debugSpy.mock.calls].map(call => String(call[0]));
        }

        test('accepts a bundle whose manifest matches this install, without logging', () => {
            const { seeded, outputPath } = seed(writePrebuilt());

            expect(seeded).toBe(true);
            expect(fs.readFileSync(outputPath)).toEqual(bundleContent);
            expect(warnSpy).not.toHaveBeenCalled();
        });

        test('says nothing when no prebuilt bundle is there at all', () => {
            const { seeded } = seed(path.join(makeTempDir('sb-prebuilt-none-'), 'missing'));

            expect(seeded).toBe(false);
            expect(loggedLines()).toEqual([]);
        });

        test('rejects a manifest cacheVersion that differs from this install', () => {
            const { seeded, outputPath } = seed(writePrebuilt({ cacheVersion: 'zzzzzzzzzzzzzzzz' }));

            expect(seeded).toBe(false);
            expect(fs.existsSync(outputPath)).toBe(false);
            const lines = loggedLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(/cacheVersion/);
        });

        test('does not compare cacheVersion on Bun, which hashes a different cache signature than the Node.js build', () => {
            const { seeded } = seed(writePrebuilt({ cacheVersion: 'zzzzzzzzzzzzzzzz' }), { isBun: true });

            expect(seeded).toBe(true);
        });

        test('rejects a manifest webpackVersion that differs from the installed Webpack, on Node.js and on Bun', () => {
            for (const isBun of [false, true]) {
                warnSpy.mockClear();
                debugSpy.mockClear();
                const { seeded, outputPath } = seed(writePrebuilt({ webpackVersion: '0.0.1' }), { isBun });

                expect(seeded).toBe(false);
                expect(fs.existsSync(outputPath)).toBe(false);
                const lines = loggedLines();
                expect(lines).toHaveLength(1);
                expect(lines[0]).toMatch(/webpackVersion/);
            }
        });

        test('takes the installed Webpack version from the install when the caller gives none', () => {
            expect(seed(writePrebuilt({ webpackVersion: webpack.version })).seeded).toBe(true);
            expect(seed(writePrebuilt({ webpackVersion: `${webpack.version}-other` })).seeded).toBe(false);
        });

        test('rejects a prebuilt directory that is a symlink, even when everything inside is valid', () => {
            const realDir = writePrebuilt();
            const linkDir = path.join(makeTempDir('sb-prebuilt-linkdir-'), 'lib');
            createDirectoryLink(realDir, linkDir);

            expect(readPrebuiltPublicLibManifest(realDir)).not.toBeNull();
            expect(readPrebuiltPublicLibManifest(linkDir)).toBeNull();

            const { seeded, outputPath } = seed(linkDir);
            expect(seeded).toBe(false);
            expect(fs.existsSync(outputPath)).toBe(false);
            const lines = loggedLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(/symlink/);
        });

        describe('size limits are checked before anything is read into memory', () => {
            function makeSparseFile(filePath, bytes) {
                const fd = fs.openSync(filePath, 'w');
                fs.ftruncateSync(fd, bytes);
                fs.closeSync(fd);
            }

            function spyOnReads() {
                const readPaths = [];
                const realReadFileSync = fs.readFileSync;
                const realOpenSync = fs.openSync;
                const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...args) => {
                    readPaths.push(String(target));
                    return realReadFileSync(target, ...args);
                });
                const openSpy = jest.spyOn(fs, 'openSync').mockImplementation((target, ...args) => {
                    readPaths.push(String(target));
                    return realOpenSync(target, ...args);
                });
                return {
                    readPaths,
                    restore() {
                        readSpy.mockRestore();
                        openSpy.mockRestore();
                    },
                };
            }

            test('rejects a manifest that claims a bundle above the limit, and a file of that size, without reading the file', () => {
                const claimedBytes = PREBUILT_LIB_MAX_BUNDLE_BYTES + 1;
                const dir = writePrebuilt({ bundleBytes: claimedBytes });
                makeSparseFile(path.join(dir, PREBUILT_LIB_FILENAME), claimedBytes);

                const reads = spyOnReads();
                let seeded;
                try {
                    ({ seeded } = seed(dir));
                } finally {
                    reads.restore();
                }

                expect(seeded).toBe(false);
                expect(reads.readPaths.filter(target => target.endsWith(PREBUILT_LIB_FILENAME))).toEqual([]);
                const lines = loggedLines();
                expect(lines).toHaveLength(1);
                expect(lines[0]).toMatch(/limit/);
                expect(readPrebuiltPublicLibManifest(dir)).toBeNull();
            });

            test('rejects a file above the limit when the manifest claims a small one, without reading it', () => {
                const dir = writePrebuilt();
                makeSparseFile(path.join(dir, PREBUILT_LIB_FILENAME), PREBUILT_LIB_MAX_BUNDLE_BYTES + 1);

                const reads = spyOnReads();
                let seeded;
                try {
                    ({ seeded } = seed(dir));
                } finally {
                    reads.restore();
                }

                expect(seeded).toBe(false);
                expect(reads.readPaths.filter(target => target.endsWith(PREBUILT_LIB_FILENAME))).toEqual([]);
                expect(loggedLines()).toHaveLength(1);
            });

            test('rejects a manifest file above its limit without reading it', () => {
                const dir = writePrebuilt();
                makeSparseFile(path.join(dir, PREBUILT_LIB_MANIFEST_FILENAME), PREBUILT_LIB_MAX_MANIFEST_BYTES + 1);

                const reads = spyOnReads();
                let seeded;
                try {
                    ({ seeded } = seed(dir));
                } finally {
                    reads.restore();
                }

                expect(seeded).toBe(false);
                expect(reads.readPaths.filter(target => target.endsWith(PREBUILT_LIB_MANIFEST_FILENAME))).toEqual([]);
                const lines = loggedLines();
                expect(lines).toHaveLength(1);
                expect(lines[0]).toMatch(/limit/);
            });

            test('still seeds a bundle at the limit', () => {
                const bytes = Buffer.alloc(PREBUILT_LIB_MAX_BUNDLE_BYTES, 0x61);
                const dir = writePrebuilt({ sha256: sha256Hex(bytes), bundleBytes: bytes.byteLength });
                fs.writeFileSync(path.join(dir, PREBUILT_LIB_FILENAME), bytes);

                expect(seed(dir).seeded).toBe(true);
            });
        });

        test.each([
            ['inputsHash', { inputsHash: sha256Hex('another-install') }, /inputsHash/],
            ['sha256', { sha256: sha256Hex('another-bundle') }, /sha256|checksum|integrity/i],
            ['bundleBytes', { bundleBytes: bundleContent.byteLength + 1 }, /bytes/i],
        ])('logs one line that names the reason for a %s mismatch', (_label, overrides, reasonPattern) => {
            const { seeded } = seed(writePrebuilt(overrides));

            expect(seeded).toBe(false);
            const lines = loggedLines();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(reasonPattern);
            expect(lines[0]).toMatch(/local Webpack build/);
        });
    });

    test('webpack-serve middleware seeds from SILLYBUNNY_PREBUILT_LIB_DIR and skips local Webpack compilation', async () => {
        const dataRoot = makeTempDir('sb-data-root-');
        const prebuiltDir = makeTempDir('sb-prebuilt-env-');
        global.DATA_ROOT = dataRoot;

        const cacheInfo = getPublicLibCacheInfo({ forceDist: false });
        const inputsHash = computePublicLibInputsHash({ rootDir: repoRoot });
        const bundleContent = Buffer.from('export const seeded = "from-prebuilt-artifact";\n', 'utf8');

        fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_FILENAME), bundleContent);
        fs.writeFileSync(
            path.join(prebuiltDir, PREBUILT_LIB_MANIFEST_FILENAME),
            JSON.stringify({
                schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
                cacheVersion: cacheInfo.cacheVersion,
                inputsHash,
                sha256: sha256Hex(bundleContent),
                webpackVersion: webpack.version,
                bundleBytes: bundleContent.byteLength,
                builtWithNode: true,
            }),
        );

        process.env.SILLYBUNNY_PREBUILT_LIB_DIR = prebuiltDir;
        const middleware = getWebpackServeMiddleware();

        expect(fs.existsSync(cacheInfo.outputFilePath)).toBe(false);
        await middleware.runWebpackCompiler();
        expect(fs.existsSync(cacheInfo.outputFilePath)).toBe(true);
        expect(fs.readFileSync(cacheInfo.outputFilePath)).toEqual(bundleContent);
    });

    test('buildPrebuiltPublicLib produces byte-for-byte reproducible output and valid deterministic tar.gz', async () => {
        const workDir = makeTempDir('sb-build-lib-');
        const outDir = path.join(workDir, 'dist', 'lib');
        const tarballPath = path.join(workDir, 'sillybunny-prebuilt-lib.tar.gz');
        const entryPath = path.join(workDir, 'test-entry.js');

        fs.writeFileSync(
            entryPath,
            [
                'import { gzipSync } from \'fflate\';',
                'import { sha256 } from \'js-sha256\';',
                'import yaml from \'yaml\';',
                'export { gzipSync, sha256, yaml };',
            ].join('\n'),
            'utf8',
        );

        const result = await buildPrebuiltPublicLib({
            outDir,
            verify: true,
            tarballPath,
            entry: entryPath,
        });

        expect(result.verified).toBe(true);
        expect(result.manifest).toMatchObject({
            schemaVersion: 1,
            builtWithNode: true,
            inputsHash: computePublicLibInputsHash({ rootDir: repoRoot }),
        });
        expect(result.manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(result.manifest.bundleBytes).toBeGreaterThan(0);

        const archiveBytes = fs.readFileSync(tarballPath);
        const extracted = parseTarGz(archiveBytes);
        // The minifier extracts the notices of the third-party code in this entry, and they travel with the bundle.
        expect([...extracted.keys()]).toEqual(['dist/lib/lib.js', 'dist/lib/lib.js.LICENSE.txt', 'dist/lib/lib.manifest.json']);
        expect(extracted.get('dist/lib/lib.js')).toEqual(fs.readFileSync(result.bundlePath));
        expect(extracted.get('dist/lib/lib.js.LICENSE.txt')).toEqual(fs.readFileSync(path.join(outDir, 'lib.js.LICENSE.txt')));
        expect(extracted.get('dist/lib/lib.manifest.json')).toEqual(fs.readFileSync(result.manifestPath));

        // Re-running deterministic tar.gz creation yields byte-for-byte identical archive bytes.
        const secondArchive = createDeterministicTarGz([
            { name: 'dist/lib/lib.js', content: fs.readFileSync(result.bundlePath) },
            { name: 'dist/lib/lib.js.LICENSE.txt', content: fs.readFileSync(path.join(outDir, 'lib.js.LICENSE.txt')) },
            { name: 'dist/lib/lib.manifest.json', content: fs.readFileSync(result.manifestPath) },
        ]);
        expect(secondArchive.equals(archiveBytes)).toBe(true);

        // Seed from the built directory succeeds with strict integrity check.
        const seededOutput = path.join(workDir, 'seeded', 'lib.js');
        expect(trySeedPrebuiltPublicLib({
            cacheVersion: result.manifest.cacheVersion,
            inputsHash: result.manifest.inputsHash,
            outputPath: seededOutput,
            prebuiltDir: outDir,
        })).toBe(true);
        expect(sha256Hex(fs.readFileSync(seededOutput))).toBe(result.manifest.sha256);
    });

    describe('third-party licence notices that the minifier extracts', () => {
        const LICENSE_NOTICE = '/*! @license ExampleVendor-Test-Licence-1.0 (c) Example Vendor */';

        async function buildWithLicense() {
            const workDir = makeTempDir('sb-build-license-');
            const outDir = path.join(workDir, 'dist', 'lib');
            const tarballPath = path.join(workDir, 'sillybunny-prebuilt-lib.tar.gz');
            const entryPath = path.join(workDir, 'license-entry.js');
            fs.writeFileSync(entryPath, `${LICENSE_NOTICE}\nexport const answer = () => 40 + 2;\n`, 'utf8');

            const result = await buildPrebuiltPublicLib({ outDir, tarballPath, entry: entryPath });
            return { workDir, outDir, tarballPath, result };
        }

        test('the build keeps lib.js.LICENSE.txt in dist/lib, in the tarball and in the manifest', async () => {
            const { outDir, tarballPath, result } = await buildWithLicense();

            const licensePath = path.join(outDir, PREBUILT_LIB_LICENSE_FILENAME);
            expect(fs.readFileSync(path.join(outDir, PREBUILT_LIB_FILENAME), 'utf8')).toContain(`For license information please see ${PREBUILT_LIB_LICENSE_FILENAME}`);
            const licenseBytes = fs.readFileSync(licensePath);
            expect(licenseBytes.toString('utf8')).toContain('ExampleVendor-Test-Licence-1.0');
            expect(result.manifest.licenseSha256).toBe(sha256Hex(licenseBytes));
            expect(result.manifest.licenseBytes).toBe(licenseBytes.byteLength);

            const extracted = parseTarGz(fs.readFileSync(tarballPath));
            expect([...extracted.keys()]).toEqual([
                `dist/lib/${PREBUILT_LIB_FILENAME}`,
                `dist/lib/${PREBUILT_LIB_LICENSE_FILENAME}`,
                `dist/lib/${PREBUILT_LIB_MANIFEST_FILENAME}`,
            ]);
            expect(extracted.get(`dist/lib/${PREBUILT_LIB_LICENSE_FILENAME}`)).toEqual(licenseBytes);
        });

        test('a build without extracted notices leaves no licence file or licence fields behind', async () => {
            const workDir = makeTempDir('sb-build-nolicense-');
            const outDir = path.join(workDir, 'dist', 'lib');
            fs.mkdirSync(outDir, { recursive: true });
            fs.writeFileSync(path.join(outDir, PREBUILT_LIB_LICENSE_FILENAME), 'left over from an earlier build');
            const entryPath = path.join(workDir, 'plain-entry.js');
            fs.writeFileSync(entryPath, 'export const answer = () => 40 + 2;\n', 'utf8');

            const result = await buildPrebuiltPublicLib({ outDir, entry: entryPath });

            expect(fs.existsSync(path.join(outDir, PREBUILT_LIB_LICENSE_FILENAME))).toBe(false);
            expect(result.manifest.licenseSha256).toBeUndefined();
            expect(result.manifest.licenseBytes).toBeUndefined();
        });

        test('seeding writes the licence file next to lib.js, and rejects a missing or altered one', async () => {
            const { outDir } = await buildWithLicense();
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});
            try {
                const manifest = readPrebuiltPublicLibManifest(outDir);
                const seedInto = (name) => {
                    const outputPath = path.join(makeTempDir(`sb-seed-license-${name}-`), 'output', 'lib.js');
                    const seeded = trySeedPrebuiltPublicLib({
                        cacheVersion: manifest.cacheVersion,
                        inputsHash: manifest.inputsHash,
                        outputPath,
                        prebuiltDir: outDir,
                    });
                    return { seeded, outputPath };
                };

                const good = seedInto('good');
                expect(good.seeded).toBe(true);
                expect(fs.readdirSync(path.dirname(good.outputPath)).sort()).toEqual([PREBUILT_LIB_FILENAME, PREBUILT_LIB_LICENSE_FILENAME]);
                expect(fs.readFileSync(path.join(path.dirname(good.outputPath), PREBUILT_LIB_LICENSE_FILENAME)))
                    .toEqual(fs.readFileSync(path.join(outDir, PREBUILT_LIB_LICENSE_FILENAME)));

                const licensePath = path.join(outDir, PREBUILT_LIB_LICENSE_FILENAME);
                const originalLicense = fs.readFileSync(licensePath);

                fs.writeFileSync(licensePath, Buffer.concat([originalLicense, Buffer.from('tampered')]));
                warnSpy.mockClear();
                const altered = seedInto('altered');
                expect(altered.seeded).toBe(false);
                expect(fs.existsSync(altered.outputPath)).toBe(false);
                expect(warnSpy.mock.calls.map(call => String(call[0]))).toEqual([expect.stringMatching(/LICENSE/)]);

                fs.rmSync(licensePath);
                warnSpy.mockClear();
                const missing = seedInto('missing');
                expect(missing.seeded).toBe(false);
                expect(fs.existsSync(missing.outputPath)).toBe(false);
                expect(warnSpy.mock.calls.map(call => String(call[0]))).toEqual([expect.stringMatching(/LICENSE/)]);
            } finally {
                warnSpy.mockRestore();
                debugSpy.mockRestore();
            }
        });

        test('a manifest without licence fields seeds lib.js alone, as the Android manifest variant does', () => {
            const prebuiltDir = makeTempDir('sb-seed-nolicense-');
            const bundle = Buffer.from('export const plain = true;\n', 'utf8');
            fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_FILENAME), bundle);
            fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_MANIFEST_FILENAME), JSON.stringify({
                schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
                cacheVersion: 'plain',
                inputsHash: sha256Hex('plain-inputs'),
                sha256: sha256Hex(bundle),
                webpackVersion: webpack.version,
                bundleBytes: bundle.byteLength,
                builtWithNode: true,
            }));
            const outputPath = path.join(makeTempDir('sb-seed-nolicense-out-'), 'lib.js');

            expect(trySeedPrebuiltPublicLib({ cacheVersion: 'plain', inputsHash: sha256Hex('plain-inputs'), outputPath, prebuiltDir })).toBe(true);
            expect(fs.readdirSync(path.dirname(outputPath))).toEqual([PREBUILT_LIB_FILENAME]);
        });

        test('isValidPrebuiltLibManifest refuses half-written or oversized licence fields', () => {
            const base = {
                schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
                cacheVersion: 'v',
                inputsHash: sha256Hex('i'),
                sha256: sha256Hex('b'),
                webpackVersion: webpack.version,
                bundleBytes: 10,
                builtWithNode: true,
            };
            expect(isValidPrebuiltLibManifest({ ...base, licenseSha256: sha256Hex('l'), licenseBytes: 5 })).toBe(true);
            expect(isValidPrebuiltLibManifest({ ...base, licenseSha256: sha256Hex('l') })).toBe(false);
            expect(isValidPrebuiltLibManifest({ ...base, licenseBytes: 5 })).toBe(false);
            expect(isValidPrebuiltLibManifest({ ...base, licenseSha256: 'zz', licenseBytes: 5 })).toBe(false);
            expect(isValidPrebuiltLibManifest({ ...base, licenseSha256: sha256Hex('l'), licenseBytes: 0 })).toBe(false);
            expect(isValidPrebuiltLibManifest({ ...base, licenseSha256: sha256Hex('l'), licenseBytes: PREBUILT_LIB_MAX_LICENSE_BYTES + 1 })).toBe(false);
        });
    });

    test('package.json scripts and release.yml wire prebuilt lib build, verify, and tarball upload', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
        expect(pkg.scripts['build:lib']).toBe('node scripts/build-prebuilt-lib.js');
        expect(pkg.scripts['verify:lib']).toBe('node scripts/build-prebuilt-lib.js --verify');

        const releaseWorkflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
        expect(releaseWorkflow).toContain('npm run build:lib');
        expect(releaseWorkflow).toContain('--verify');
        expect(releaseWorkflow).toContain('sillybunny-prebuilt-lib.tar.gz');
    });

    test('readPrebuiltPublicLibManifest and trySeedPrebuiltPublicLib accept the Android APK manifest schema and reject symlinked manifests', () => {
        const prebuiltDir = makeTempDir('sb-prebuilt-android-');
        const targetDir = makeTempDir('sb-prebuilt-android-out-');
        const bundleBuffer = Buffer.from('export const androidOk = true;\n', 'utf8');
        const bundleSha = sha256Hex(bundleBuffer);
        const expectedInputsHash = sha256Hex('android-inputs-v1');

        const androidManifest = {
            schemaVersion: PREBUILT_LIB_MANIFEST_SCHEMA_VERSION,
            cacheVersion: 'v2-android-test',
            file: PREBUILT_LIB_FILENAME,
            inputsHash: expectedInputsHash,
            sha256: bundleSha,
            bytes: bundleBuffer.byteLength,
        };

        expect(isValidPrebuiltLibManifest(androidManifest)).toBe(true);
        expect(isValidPrebuiltLibManifest({ ...androidManifest, file: 'other.js' })).toBe(false);
        expect(isValidPrebuiltLibManifest({ ...androidManifest, builtWithNode: false })).toBe(false);

        fs.writeFileSync(path.join(prebuiltDir, PREBUILT_LIB_FILENAME), bundleBuffer);
        const manifestPath = path.join(prebuiltDir, PREBUILT_LIB_MANIFEST_FILENAME);
        fs.writeFileSync(manifestPath, JSON.stringify(androidManifest));

        const parsed = readPrebuiltPublicLibManifest(prebuiltDir);
        expect(parsed).not.toBeNull();
        expect(parsed.bundleBytes).toBe(bundleBuffer.byteLength);
        expect(parsed.sha256).toBe(bundleSha);

        const seeded = trySeedPrebuiltPublicLib({
            cacheVersion: 'v2-android-test',
            inputsHash: expectedInputsHash,
            outputPath: path.join(targetDir, PREBUILT_LIB_FILENAME),
            prebuiltDir,
        });
        expect(seeded).toBe(true);
        expect(fs.readFileSync(path.join(targetDir, PREBUILT_LIB_FILENAME)).equals(bundleBuffer)).toBe(true);
        expect(trySeedPrebuiltPublicLib({ cacheVersion: 'v2-android-test', inputsHash: expectedInputsHash, prebuiltDir })).toBe(false);

        // Symlinked manifest must be rejected via lstatSync even when its contents are valid.
        const realLstat = fs.lstatSync;
        const lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((targetPath, ...args) => {
            if (path.resolve(String(targetPath)) === path.resolve(manifestPath)) {
                return {
                    isSymbolicLink: () => true,
                    isFile: () => false,
                };
            }
            return realLstat(targetPath, ...args);
        });

        try {
            expect(readPrebuiltPublicLibManifest(prebuiltDir)).toBeNull();
        } finally {
            lstatSpy.mockRestore();
        }
    });
});

describe('fflate streaming backup ZIP in src/users.js', () => {
    const previousDataRoot = global.DATA_ROOT;

    beforeEach(() => {
        global.DATA_ROOT = makeTempDir('sb-users-zip-');
    });

    afterEach(() => {
        global.DATA_ROOT = previousDataRoot;
    });

    test('streams valid ZIP readable by yauzl and fflate, stores compressed media, excludes secrets, and skips symlinks', async () => {
        const handle = `zip-roundtrip-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const outsideFile = path.join(makeTempDir('sb-outside-'), 'escape.txt');
        fs.writeFileSync(outsideFile, 'must-not-be-archived');

        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        const webpBytes = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1');
        const repeatingText = 'compressible-chat-line\n'.repeat(200);

        writeFiles(userRoot, {
            'settings.json': '{"theme":"bunny"}',
            'chats/Émile/chat.jsonl': repeatingText,
            'empty.txt': '',
            '.hidden-file': 'dot-visible',
            'characters/hero.png': pngBytes,
            'user/images/avatar.webp': webpBytes,
            'secrets.json': '{"api_key":"never-export"}',
            'backups/secrets_migration_42.json': '{"api_key":"never-export-2"}',
            'backups/normal_backup.json': '{"ok":true}',
        });

        try {
            fs.symlinkSync(outsideFile, path.join(userRoot, 'symlink-escape.txt'));
        } catch {
            // Symlink creation may require elevation on some Windows setups; skip symlink assertion only if OS refused creation.
        }

        const chunks = [];
        const output = new PassThrough();
        let attachedFilename = null;
        output.attachment = (name) => {
            attachedFilename = name;
        };
        output.on('data', chunk => chunks.push(chunk));

        await createBackupArchive(handle, output);

        const zipBuffer = Buffer.concat(chunks);
        expect(attachedFilename).toMatch(new RegExp(`^${handle}-.+\\.zip$`));

        // Verify with yauzl including compression methods (0 = STORE, 8 = DEFLATE).
        const yauzlEntries = await inspectZipWithYauzl(zipBuffer);
        expect(yauzlEntries.get('settings.json')?.content.toString('utf8')).toBe('{"theme":"bunny"}');
        expect(yauzlEntries.get('settings.json')?.compressionMethod).toBe(8);
        expect(yauzlEntries.get('chats/Émile/chat.jsonl')?.content.toString('utf8')).toBe(repeatingText);
        expect(yauzlEntries.get('chats/Émile/chat.jsonl')?.compressionMethod).toBe(8);
        expect(yauzlEntries.get('empty.txt')?.content.byteLength).toBe(0);
        expect(yauzlEntries.get('.hidden-file')?.content.toString('utf8')).toBe('dot-visible');
        expect(yauzlEntries.get('characters/hero.png')?.content).toEqual(pngBytes);
        expect(yauzlEntries.get('characters/hero.png')?.compressionMethod).toBe(0);
        expect(yauzlEntries.get('user/images/avatar.webp')?.content).toEqual(webpBytes);
        expect(yauzlEntries.get('user/images/avatar.webp')?.compressionMethod).toBe(0);
        expect(yauzlEntries.get('backups/normal_backup.json')?.content.toString('utf8')).toBe('{"ok":true}');
        expect(yauzlEntries.has('secrets.json')).toBe(false);
        expect(yauzlEntries.has('backups/secrets_migration_42.json')).toBe(false);
        expect(yauzlEntries.has('symlink-escape.txt')).toBe(false);

        // Verify roundtrip with fflate.unzipSync as well.
        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        expect(Buffer.from(unzipped['settings.json']).toString('utf8')).toBe('{"theme":"bunny"}');
        expect(Buffer.from(unzipped['characters/hero.png'])).toEqual(pngBytes);
        expect(unzipped['secrets.json']).toBeUndefined();
    });

    async function backupToBuffer(handle, options = undefined) {
        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        await createBackupArchive(handle, output, options);
        return Buffer.concat(chunks);
    }

    function entryNames(zipBuffer) {
        return Object.keys(unzipSync(new Uint8Array(zipBuffer))).sort();
    }

    test('archives a user folder that is itself a symlink, and still skips symlinks inside it', async () => {
        const handle = `zip-linked-root-${Date.now()}`;
        const storeRoot = makeTempDir('sb-linked-store-');
        const realUserRoot = path.join(storeRoot, handle);
        const outsideRoot = makeTempDir('sb-linked-outside-');
        writeFiles(outsideRoot, {
            'secret.txt': 'outside-file',
            'dir/nested.txt': 'outside-dir-file',
        });
        writeFiles(realUserRoot, {
            'settings.json': '{"linked":true}',
            'chats/a.jsonl': 'line\n'.repeat(20),
        });
        createDirectoryLink(realUserRoot, path.join(global.DATA_ROOT, handle));
        if (canCreateFileSymlinks()) {
            fs.symlinkSync(path.join(outsideRoot, 'secret.txt'), path.join(realUserRoot, 'escape-file.txt'));
        }
        createDirectoryLink(path.join(outsideRoot, 'dir'), path.join(realUserRoot, 'escape-dir'));
        createDirectoryLink(path.join(outsideRoot, 'dir'), path.join(realUserRoot, 'chats', 'escape-dir'));

        const names = entryNames(await backupToBuffer(handle));

        expect(names).toEqual(['chats/a.jsonl', 'settings.json']);
    });

    test('archives a user folder under a symlinked data root', async () => {
        const handle = `zip-linked-data-root-${Date.now()}`;
        const realDataRoot = global.DATA_ROOT;
        const linkedDataRoot = path.join(makeTempDir('sb-linked-data-parent-'), 'data');
        createDirectoryLink(realDataRoot, linkedDataRoot);
        writeFiles(path.join(realDataRoot, handle), { 'settings.json': '{"linked":true}' });
        global.DATA_ROOT = linkedDataRoot;

        const names = entryNames(await backupToBuffer(handle));

        expect(names).toEqual(['settings.json']);
    });

    function compressibleText(megabytes, seed = 1) {
        // Pseudo-random words, so that deflate has real work to do and the output spans many chunks.
        let state = seed;
        const next = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
        const syllables = ['ka', 'lo', 'mi', 'ra', 'ten', 'sol', 'vi', 'dor', 'an', 'el', 'is', 'thu', 'gra', 'ne', 'pho', 'qua', 'zen', 'bru', 'fy', 'lum'];
        const words = Array.from({ length: 4000 }, () => Array.from({ length: 1 + Math.floor(next() * 3) }, () => syllables[Math.floor(next() * syllables.length)]).join(''));
        const lines = [];
        let size = 0;
        while (size < megabytes * 1024 * 1024) {
            const line = JSON.stringify({ mes: Array.from({ length: 30 }, () => words[Math.floor(next() ** 2 * words.length)]).join(' '), n: lines.length });
            lines.push(line);
            size += line.length + 1;
        }
        return `${lines.join('\n')}\n`;
    }

    test('deflates compressible entries with native zlib at level 1, as the earlier archiver backup did, and stores compressed media', async () => {
        const handle = `zip-level-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const chat = compressibleText(2);
        const png = Buffer.alloc(100 * 1024);
        for (let i = 0; i < png.length; i++) {
            png[i] = (i * 131 + (i >> 5)) & 0xff;
        }
        writeFiles(userRoot, {
            'chats/chat.jsonl': chat,
            'settings.json': '{"level":1}',
            'empty.txt': '',
            'characters/card.png': png,
        });

        const zipBuffer = await backupToBuffer(handle);
        const entries = await readZipEntries(zipBuffer, { raw: true });

        expect(entries.get('chats/chat.jsonl').compressionMethod).toBe(8);
        // The compressed size is that of deflate at level 1 (the level archiver used by default) and clearly above level 6,
        // which fflate's own deflate was set to. The bytes themselves can differ between runtimes' zlib builds, the size band does not.
        const level1Size = zlib.deflateRawSync(Buffer.from(chat), { level: 1 }).byteLength;
        const level6Size = zlib.deflateRawSync(Buffer.from(chat), { level: 6 }).byteLength;
        const archivedSize = entries.get('chats/chat.jsonl').content.byteLength;
        expect(level1Size).toBeGreaterThan(level6Size * 1.05);
        expect(archivedSize).toBeGreaterThan(level6Size * 1.05);
        expect(archivedSize).toBeLessThan(level1Size * 1.02);
        expect(zlib.inflateRawSync(entries.get('settings.json').content).toString('utf8')).toBe('{"level":1}');
        expect(entries.get('empty.txt').compressionMethod).toBe(8);
        expect(entries.get('characters/card.png').compressionMethod).toBe(0);
        expect(entries.get('characters/card.png').content.equals(png)).toBe(true);

        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        expect(Buffer.from(unzipped['chats/chat.jsonl']).toString('utf8')).toBe(chat);
        expect(Buffer.from(unzipped['empty.txt']).byteLength).toBe(0);
        for (const [name, entry] of await readZipEntries(zipBuffer)) {
            expect(entry.crc32).toBe(zlib.crc32(entry.content));
            expect(entry.uncompressedSize).toBe(entry.content.byteLength);
            expect(name).not.toBe('');
        }
    });

    test('deflates at the same level in the ZIP64 fallback as in the streaming path', async () => {
        const handle = `zip-fallback-level-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const chat = compressibleText(2, 3);
        writeFiles(userRoot, { 'chats/chat.jsonl': chat });

        const streamed = (await readZipEntries(await backupToBuffer(handle), { raw: true })).get('chats/chat.jsonl');
        const fallback = (await readZipEntries(await backupToBuffer(handle, { zip64Thresholds: { maxTotalBytes: 1 } }), { raw: true })).get('chats/chat.jsonl');
        const level6Size = zlib.deflateRawSync(Buffer.from(chat), { level: 6 }).byteLength;

        // Both paths are at level 1 (clearly above level 6), so a backup does not change in size or time when it crosses a ZIP32 limit.
        expect(streamed.content.byteLength).toBeGreaterThan(level6Size * 1.05);
        expect(fallback.content.byteLength).toBeGreaterThan(level6Size * 1.05);
        expect(Math.abs(fallback.content.byteLength - streamed.content.byteLength) / streamed.content.byteLength).toBeLessThan(0.02);
        expect(fallback.crc32).toBe(zlib.crc32(Buffer.from(chat)));
    });

    // Windows NTFS does not store POSIX execute or group/other permission bits.
    (process.platform === 'win32' ? describe.skip : describe)('Unix mode preservation in backup ZIPs', () => {
        test.each([
            ['streaming path', undefined],
            ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
        ])('stores the Unix mode of files and empty folders in the %s, so that an extracted backup keeps the exec bit', async (_label, options) => {
            const handle = `zip-modes-${options ? 'zip64' : 'stream'}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            writeFiles(userRoot, {
                'scripts/run.sh': '#!/bin/sh\necho hi\n',
                'readonly.txt': 'ro',
                'private.json': '{"p":1}',
                'plain.txt': 'plain',
                'characters/card.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
            });
            fs.chmodSync(path.join(userRoot, 'scripts', 'run.sh'), 0o755);
            fs.chmodSync(path.join(userRoot, 'readonly.txt'), 0o444);
            fs.chmodSync(path.join(userRoot, 'private.json'), 0o640);
            fs.chmodSync(path.join(userRoot, 'plain.txt'), 0o664);
            fs.chmodSync(path.join(userRoot, 'characters', 'card.png'), 0o600);
            fs.mkdirSync(path.join(userRoot, 'empty-private'), { mode: 0o700 });
            fs.chmodSync(path.join(userRoot, 'empty-private'), 0o700);

            const zipBuffer = await backupToBuffer(handle, options);
            const entries = await readZipEntries(zipBuffer);

            const expected = {
                'scripts/run.sh': 0o100755,
                'readonly.txt': 0o100444,
                'private.json': 0o100640,
                'plain.txt': 0o100664,
                'characters/card.png': 0o100600,
                'empty-private/': 0o040700,
            };
            for (const [name, mode] of Object.entries(expected)) {
                expect({ name, mode: entries.get(name)?.unixMode, madeByUnix: entries.get(name)?.madeByUnix })
                    .toEqual({ name, mode, madeByUnix: true });
            }

            // Extracting the backup gives the same permissions as the source folder.
            const extractedRoot = makeTempDir('sb-modes-extract-');
            await extractZipToDirectory(zipBuffer, extractedRoot);
            expect(describeTree(extractedRoot)).toEqual(describeTree(userRoot));
        });
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('extracts to the same tree as the source folder in the %s', async (_label, options) => {
        const handle = `zip-tree-${options ? 'zip64' : 'stream'}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const binary = Buffer.alloc(300 * 1024);
        for (let i = 0; i < binary.length; i++) {
            binary[i] = (i * 2654435761 >>> 24) & 0xff;
        }
        writeFiles(userRoot, {
            'settings.json': '{"tree":true}',
            'chats/Émile/chat.jsonl': compressibleText(1, 7),
            'chats/日本語.jsonl': compressibleText(0.2, 9),
            'dir with space/sp ace.txt': 'spaced',
            '.hidden-file': 'dot',
            'empty.txt': '',
            'user/images/a.png': binary,
            'user/files/blob.bin': binary,
            'secrets.json': '{"api_key":"never-export"}',
        });
        fs.mkdirSync(path.join(userRoot, 'a', 'b', 'c'), { recursive: true });
        fs.chmodSync(path.join(userRoot, 'chats', 'Émile', 'chat.jsonl'), 0o600);

        const zipBuffer = await backupToBuffer(handle, options);
        const extractedRoot = makeTempDir('sb-tree-extract-');
        await extractZipToDirectory(zipBuffer, extractedRoot);

        // Everything is archived except the secrets file, and the folder tree is the same, including empty folders.
        const expectedRows = describeTree(userRoot).filter(row => !row.includes(' secrets.json '));
        expect(describeTree(extractedRoot)).toEqual(expectedRows);
    });

    describe('a compressible file that changes while it is read', () => {
        async function backupWhileChanging(label, mutate) {
            const handle = `zip-change-${label}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            const original = compressibleText(3, 11);
            writeFiles(userRoot, { 'chats/live.jsonl': original, 'settings.json': '{"after":true}' });
            const livePath = path.join(userRoot, 'chats', 'live.jsonl');

            const chunks = [];
            let writes = 0;
            const output = new Writable({
                highWaterMark: 4096,
                write(chunk, _encoding, callback) {
                    chunks.push(Buffer.from(chunk));
                    writes += 1;
                    if (writes === 3) {
                        mutate(livePath);
                    }
                    setImmediate(callback);
                },
            });
            await createBackupArchive(handle, output);
            return { original, zipBuffer: Buffer.concat(chunks) };
        }

        test('that shrinks gives a consistent entry with the bytes that were read', async () => {
            const { original, zipBuffer } = await backupWhileChanging('shrink', livePath => fs.truncateSync(livePath, 100 * 1024));
            const entries = await readZipEntries(zipBuffer);
            const live = entries.get('chats/live.jsonl');

            expect(live.content.byteLength).toBeLessThan(Buffer.byteLength(original));
            expect(live.uncompressedSize).toBe(live.content.byteLength);
            expect(live.crc32).toBe(zlib.crc32(live.content));
            expect(Buffer.from(original).subarray(0, live.content.byteLength).equals(live.content)).toBe(true);
            expect(entries.get('settings.json').content.toString('utf8')).toBe('{"after":true}');
        });

        test('that grows gives a consistent entry that starts with the original bytes', async () => {
            const appended = 'appended-while-reading\n'.repeat(5000);
            const { original, zipBuffer } = await backupWhileChanging('grow', livePath => fs.appendFileSync(livePath, appended));
            const entries = await readZipEntries(zipBuffer);
            const live = entries.get('chats/live.jsonl');

            expect(live.uncompressedSize).toBe(live.content.byteLength);
            expect(live.crc32).toBe(zlib.crc32(live.content));
            expect(live.content.subarray(0, Buffer.byteLength(original)).equals(Buffer.from(original))).toBe(true);
            expect(entries.get('settings.json').content.toString('utf8')).toBe('{"after":true}');
        });
    });

    test('keeps the output bounded by the slow reader for a large compressible file, and stops cleanly when the client leaves', async () => {
        const handle = `zip-compressible-pressure-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const chat = compressibleText(4, 21);
        writeFiles(userRoot, { 'chats/big.jsonl': chat, 'settings.json': '{}' });

        let maxBuffered = 0;
        let drainCount = 0;
        const chunks = [];
        const slow = new Writable({
            highWaterMark: 16 * 1024,
            write(chunk, _encoding, callback) {
                chunks.push(Buffer.from(chunk));
                maxBuffered = Math.max(maxBuffered, this.writableLength);
                setImmediate(callback);
            },
        });
        slow.on('drain', () => {
            drainCount += 1;
        });
        await createBackupArchive(handle, slow);

        expect(drainCount).toBeGreaterThan(0);
        expect(maxBuffered).toBeLessThan(256 * 1024);
        expect(Buffer.from(unzipSync(new Uint8Array(Buffer.concat(chunks)))['chats/big.jsonl']).toString('utf8')).toBe(chat);

        // Client leaves in the middle of the compressible entry: the backup resolves, nothing is thrown late.
        const uncaught = [];
        const onUncaught = error => uncaught.push(error);
        process.on('uncaughtException', onUncaught);
        let writes = 0;
        const leaving = new Writable({
            highWaterMark: 1024,
            write(_chunk, _encoding, callback) {
                writes += 1;
                if (writes === 4) {
                    this.destroy();
                    callback();
                    return;
                }
                setImmediate(callback);
            },
        });
        try {
            await expect(createBackupArchive(handle, leaving)).resolves.toBeUndefined();
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(leaving.destroyed).toBe(true);
            expect(uncaught).toEqual([]);
        } finally {
            process.off('uncaughtException', onUncaught);
        }
    });

    test('honors downstream backpressure on slow writable streams without corrupting output', async () => {
        const handle = `zip-backpressure-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const largePayload = Buffer.alloc(320 * 1024);
        for (let i = 0; i < largePayload.length; i++) {
            largePayload[i] = (i * 31) & 0xff;
        }

        writeFiles(userRoot, {
            'characters/large.png': largePayload,
            'chats/log.jsonl': '{"line":1}\n'.repeat(4000),
        });

        const chunks = [];
        let drainCount = 0;
        const slowStream = new Writable({
            highWaterMark: 4096,
            write(chunk, _encoding, callback) {
                chunks.push(Buffer.from(chunk));
                setImmediate(callback);
            },
        });
        slowStream.on('drain', () => {
            drainCount += 1;
        });

        await createBackupArchive(handle, slowStream);

        expect(drainCount).toBeGreaterThan(0);
        const unzipped = unzipSync(new Uint8Array(Buffer.concat(chunks)));
        expect(Buffer.from(unzipped['characters/large.png'])).toEqual(largePayload);
        expect(Buffer.from(unzipped['chats/log.jsonl']).toString('utf8')).toBe('{"line":1}\n'.repeat(4000));
    });

    test('rejects cleanly when user directory does not exist and handles mid-stream abort/error cleanly', async () => {
        const missingHandle = `zip-missing-${Date.now()}`;
        const sink = new PassThrough();
        await expect(createBackupArchive(missingHandle, sink)).rejects.toThrow();

        // Mid-stream client abort resolves cleanly without writing after destroy.
        const abortHandle = `zip-abort-${Date.now()}`;
        const abortRoot = path.join(global.DATA_ROOT, abortHandle);
        writeFiles(abortRoot, {
            'characters/a.png': Buffer.alloc(256 * 1024, 0xab),
            'characters/b.png': Buffer.alloc(256 * 1024, 0xcd),
        });

        let writesBeforeAbort = 0;
        const abortingStream = new Writable({
            highWaterMark: 1024,
            write(_chunk, _encoding, callback) {
                writesBeforeAbort += 1;
                if (writesBeforeAbort === 2) {
                    this.destroy();
                    callback();
                    return;
                }
                setImmediate(callback);
            },
        });

        await expect(createBackupArchive(abortHandle, abortingStream)).resolves.toBeUndefined();
        expect(abortingStream.destroyed).toBe(true);

        // Downstream stream error propagates cleanly.
        const errorHandle = `zip-error-${Date.now()}`;
        const errorRoot = path.join(global.DATA_ROOT, errorHandle);
        writeFiles(errorRoot, {
            'settings.json': '{"fail":true}',
        });

        const failingStream = new Writable({
            write(_chunk, _encoding, callback) {
                callback(new Error('disk full'));
            },
        });
        await expect(createBackupArchive(errorHandle, failingStream)).rejects.toThrow('disk full');
    });

    test('clamps pre-1980 and post-2099 mtimes cleanly instead of throwing FlateError InvalidDate', async () => {
        expect(clampZipEntryMtime(new Date(0)).getFullYear()).toBe(1980);
        expect(clampZipEntryMtime(new Date(2150, 5, 1)).getFullYear()).toBe(2099);
        expect(Number.isNaN(clampZipEntryMtime(new Date(NaN)).getTime())).toBe(false);

        const handle = `zip-old-mtime-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'epoch0.txt': 'from-1970-tarball',
            'characters/ancient.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
        });
        fs.utimesSync(path.join(userRoot, 'epoch0.txt'), new Date(0), new Date(0));
        fs.utimesSync(path.join(userRoot, 'characters', 'ancient.png'), new Date(0), new Date(0));

        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));

        await createBackupArchive(handle, output);

        const zipBuffer = Buffer.concat(chunks);
        const yauzlEntries = await inspectZipWithYauzl(zipBuffer);
        expect(yauzlEntries.get('epoch0.txt')?.content.toString('utf8')).toBe('from-1970-tarball');
        expect(yauzlEntries.get('characters/ancient.png')?.compressionMethod).toBe(0);

        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        expect(Buffer.from(unzipped['epoch0.txt']).toString('utf8')).toBe('from-1970-tarball');
    });

    test('falls back to lazy archiver with ZIP64 when ZIP32 thresholds are exceeded and fails loudly if archiver is missing', async () => {
        const handle = `zip-zip64-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
        writeFiles(userRoot, {
            'settings.json': '{"zip64":true,"payload":"' + 'x'.repeat(256) + '"}',
            'characters/card.png': pngBytes,
            'secrets.json': '{"api_key":"must-exclude"}',
        });

        // 1. Total-size threshold triggers real lazy archiver ZIP64 fallback.
        const chunks = [];
        const output = new PassThrough();
        let attachedName = null;
        output.attachment = (name) => {
            attachedName = name;
        };
        output.on('data', chunk => chunks.push(chunk));

        await createBackupArchive(handle, output, {
            zip64Thresholds: { maxTotalBytes: 32 },
        });

        expect(attachedName).toMatch(new RegExp(`^${handle}-.+\\.zip$`));
        const zipBuffer = Buffer.concat(chunks);
        // ZIP64 End of Central Directory signature (0x06064b50) confirms ZIP64 headers were emitted.
        expect(zipBuffer.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);

        const yauzlEntries = await inspectZipWithYauzl(zipBuffer);
        expect(yauzlEntries.get('settings.json')?.content.toString('utf8')).toContain('"zip64":true');
        expect(yauzlEntries.get('settings.json')?.compressionMethod).toBe(8);
        expect(yauzlEntries.get('characters/card.png')?.content).toEqual(pngBytes);
        expect(yauzlEntries.get('characters/card.png')?.compressionMethod).toBe(0);
        expect(yauzlEntries.has('secrets.json')).toBe(false);

        // 2. Entry-count threshold with missing archiver (e.g. pruned on Android) fails loudly before writing bytes.
        const missingChunks = [];
        const missingOutput = new PassThrough();
        missingOutput.on('data', chunk => missingChunks.push(chunk));

        await expect(createBackupArchive(handle, missingOutput, {
            zip64Thresholds: { maxEntries: 1 },
            loadArchiver: () => Promise.reject(Object.assign(new Error('Cannot find package \'archiver\''), { code: 'ERR_MODULE_NOT_FOUND' })),
        })).rejects.toThrow(/ZIP64 fallback/i);
        expect(missingChunks).toHaveLength(0);
    });

    test('destroys PassThrough response without emitting an unhandled error after headers are sent', async () => {
        const handle = `zip-midstream-err-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-first.png': Buffer.alloc(4096, 0x55),
            'b-second.txt': 'will-fail-on-open',
        });

        const output = new PassThrough();
        output.headersSent = false;
        const originalWrite = output.write.bind(output);
        output.write = (...args) => {
            output.headersSent = true;
            return originalWrite(...args);
        };
        output.resume();

        const realOpen = fs.promises.open;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation((targetPath, ...args) => {
            if (String(targetPath).endsWith('b-second.txt')) {
                return Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
            }
            return realOpen(targetPath, ...args);
        });

        const uncaughtErrors = [];
        const onUncaught = (err) => uncaughtErrors.push(err);
        process.on('uncaughtException', onUncaught);

        try {
            await expect(createBackupArchive(handle, output)).resolves.toBeUndefined();
            await new Promise(resolve => setImmediate(resolve));
            expect(output.destroyed).toBe(true);
            expect(uncaughtErrors).toEqual([]);
        } finally {
            process.off('uncaughtException', onUncaught);
            openSpy.mockRestore();
        }
    });

    test('skips files that vanish with ENOENT between directory walk and open without aborting backup', async () => {
        const handle = `zip-enoent-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-keep.json': '{"keep":true}',
            'b-vanish.tmp': 'transient-temp-file',
            'c-after.json': '{"after":true}',
        });

        const vanishPath = path.join(userRoot, 'b-vanish.tmp');
        const realOpen = fs.promises.open;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation((targetPath, ...args) => {
            if (String(targetPath).endsWith('a-keep.json') && fs.existsSync(vanishPath)) {
                fs.unlinkSync(vanishPath);
            }
            return realOpen(targetPath, ...args);
        });

        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));

        try {
            await createBackupArchive(handle, output);
        } finally {
            openSpy.mockRestore();
        }

        const unzipped = unzipSync(new Uint8Array(Buffer.concat(chunks)));
        expect(Buffer.from(unzipped['a-keep.json']).toString('utf8')).toBe('{"keep":true}');
        expect(Buffer.from(unzipped['c-after.json']).toString('utf8')).toBe('{"after":true}');
        expect(unzipped['b-vanish.tmp']).toBeUndefined();
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('skips a subdirectory removed or replaced by a file between listing and read in the %s', async (_label, options) => {
        const handle = `zip-vanish-dir-${options ? 'zip64' : 'stream'}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-keep/keep.json': '{"keep":true}',
            'b-removed/child.json': '{"gone":true}',
            'c-replaced/child.json': '{"replaced":true}',
            'd-after/after.json': '{"after":true}',
        });

        const realUserRoot = fs.realpathSync(userRoot);
        const removedDir = path.join(realUserRoot, 'b-removed');
        const replacedDir = path.join(realUserRoot, 'c-replaced');
        // In the ZIP64 fallback path, the first root listing only decides ZIP64; mutate during the second walk that streams the archive.
        const targetRootRead = options ? 2 : 1;
        let rootReads = 0;
        let mutated = false;
        const realReaddir = fs.promises.readdir;
        const readdirSpy = jest.spyOn(fs.promises, 'readdir').mockImplementation(async (targetPath, ...args) => {
            const entries = await realReaddir(targetPath, ...args);
            if (path.resolve(String(targetPath)) === realUserRoot) {
                rootReads += 1;
                if (!mutated && rootReads === targetRootRead) {
                    mutated = true;
                    fs.rmSync(removedDir, { recursive: true, force: true });
                    fs.rmSync(replacedDir, { recursive: true, force: true });
                    fs.writeFileSync(replacedDir, 'now-a-regular-file', 'utf8');
                }
            }
            return entries;
        });

        let zipBuffer;
        try {
            zipBuffer = await backupToBuffer(handle, options);
        } finally {
            readdirSpy.mockRestore();
        }

        expect(mutated).toBe(true);
        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        expect(Object.keys(unzipped).sort()).toEqual(['a-keep/keep.json', 'd-after/after.json']);
        expect(Buffer.from(unzipped['a-keep/keep.json']).toString('utf8')).toBe('{"keep":true}');
        expect(Buffer.from(unzipped['d-after/after.json']).toString('utf8')).toBe('{"after":true}');
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('counts what vanished while the archive was made, and not what SillyBunny removes by itself, in the %s', async (_label, options) => {
        const handle = `zip-count-${options ? 'zip64' : 'stream'}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-first.json': '{"keep":true}',
            'chats/Rin/gone.jsonl': 'a chat that the user deleted',
            'worlds/gone/book.json': 'a folder that went before it was read',
            'backups/gone_chat.jsonl': 'an old backup',
            'thumbnails/avatar/gone.png': 'an old thumbnail',
            'chats/Rin/gone.jsonl.3897432': 'a write that is not finished',
            'chats/Rin/gone.lock': 'a lock',
            'z-last.json': '{"keep":true}',
        });
        const realUserRoot = fs.realpathSync(userRoot);
        let rootReads = 0;
        const realReaddir = fs.promises.readdir;
        const readdirSpy = jest.spyOn(fs.promises, 'readdir').mockImplementation(async (targetPath, ...args) => {
            const entries = await realReaddir(targetPath, ...args);
            rootReads += Number(path.resolve(String(targetPath)) === realUserRoot);
            // The ZIP64 fallback walks again, and only its second walk makes the archive.
            if (rootReads === (options ? 2 : 1)) {
                entries.filter(({ name }) => name.startsWith('gone')).forEach(({ name }) => fs.rmSync(path.join(targetPath, name), { recursive: true }));
            }
            return entries;
        });
        const onIncomplete = jest.fn();
        try {
            await backupToBuffer(handle, { ...options, onIncomplete });
        } finally {
            readdirSpy.mockRestore();
        }

        expect(onIncomplete.mock.calls).toEqual([[2]]);
    });

    test('skips subdirectories replaced by a regular file right before readdir or openBackupFile without failing the backup', async () => {
        const handle = `zip-enotdir-races-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-keep/keep.json': '{"keep":true}',
            'b-swap-before-readdir/child.json': '{"gone-readdir":true}',
            'c-swap-before-open/child.json': '{"gone-open":true}',
            'd-after/after.json': '{"after":true}',
        });

        const realUserRoot = fs.realpathSync(userRoot);
        const swapBeforeReaddirDir = path.join(realUserRoot, 'b-swap-before-readdir');
        const swapBeforeOpenDir = path.join(realUserRoot, 'c-swap-before-open');
        const swapBeforeOpenChild = path.join(swapBeforeOpenDir, 'child.json');

        // Replace b-swap-before-readdir after its lstat succeeds so walkBackupFiles hits the readdir ENOTDIR catch,
        // and replace c-swap-before-open after collectBackupFiles finishes so openBackupFile hits its ENOTDIR/ENOENT catch.
        const realLstat = fs.promises.lstat;
        let swappedBeforeReaddir = false;
        const lstatSpy = jest.spyOn(fs.promises, 'lstat').mockImplementation(async (targetPath, ...args) => {
            const stats = await realLstat(targetPath, ...args);
            if (!swappedBeforeReaddir && path.resolve(String(targetPath)) === swapBeforeReaddirDir) {
                swappedBeforeReaddir = true;
                fs.rmSync(swapBeforeReaddirDir, { recursive: true, force: true });
                fs.writeFileSync(swapBeforeReaddirDir, 'regular-file-now', 'utf8');
            }
            return stats;
        });

        const realOpen = fs.promises.open;
        let swappedBeforeOpen = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...args) => {
            if (!swappedBeforeOpen && path.resolve(String(targetPath)) === path.join(realUserRoot, 'a-keep', 'keep.json')) {
                swappedBeforeOpen = true;
                fs.rmSync(swapBeforeOpenDir, { recursive: true, force: true });
                fs.writeFileSync(swapBeforeOpenDir, 'regular-file-now', 'utf8');
            }
            return realOpen(targetPath, ...args);
        });

        let zipBuffer;
        try {
            zipBuffer = await backupToBuffer(handle);
        } finally {
            openSpy.mockRestore();
            lstatSpy.mockRestore();
        }

        expect(swappedBeforeReaddir).toBe(true);
        expect(swappedBeforeOpen).toBe(true);
        expect(fs.existsSync(swapBeforeOpenChild)).toBe(false);
        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        expect(Object.keys(unzipped).sort()).toEqual(['a-keep/keep.json', 'd-after/after.json']);
        expect(Buffer.from(unzipped['a-keep/keep.json']).toString('utf8')).toBe('{"keep":true}');
        expect(Buffer.from(unzipped['d-after/after.json']).toString('utf8')).toBe('{"after":true}');
    });

    test('still fails loudly when listing the backup root itself throws ENOENT or ENOTDIR', async () => {
        const handle = `zip-root-readdir-fail-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, { 'settings.json': '{"ok":true}' });
        const realUserRoot = fs.realpathSync(userRoot);

        const realReaddir = fs.promises.readdir;
        const readdirSpy = jest.spyOn(fs.promises, 'readdir').mockImplementation(async (targetPath, ...args) => {
            if (path.resolve(String(targetPath)) === realUserRoot) {
                throw Object.assign(new Error('root vanished'), { code: 'ENOENT' });
            }
            return realReaddir(targetPath, ...args);
        });

        const output = new PassThrough();
        output.resume();
        try {
            await expect(createBackupArchive(handle, output)).rejects.toThrow(/root vanished/);
        } finally {
            readdirSpy.mockRestore();
        }
    });

    test('resolves cleanly without logging a stream error when the client disconnects while opening a file', async () => {
        const handle = `zip-disconnect-open-clean-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-first.json': '{"first":true}',
            'b-second.json': '{"second":true}',
        });
        const realSecondPath = path.join(fs.realpathSync(userRoot), 'b-second.json');

        const output = new PassThrough();
        output.headersSent = false;
        const originalWrite = output.write.bind(output);
        output.write = (...args) => {
            output.headersSent = true;
            return originalWrite(...args);
        };
        output.resume();

        const realOpen = fs.promises.open;
        let disconnected = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            if (!disconnected && path.resolve(String(targetPath)) === realSecondPath) {
                disconnected = true;
                output.destroy();
                await new Promise(resolve => setImmediate(resolve));
            }
            return realOpen(targetPath, ...rest);
        });
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await expect(createBackupArchive(handle, output)).resolves.toBeUndefined();
            expect(disconnected).toBe(true);
            expect(output.destroyed).toBe(true);
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
            openSpy.mockRestore();
        }
    });

    test.each([
        ['deflated entry', 'chats/growing.jsonl', Buffer.alloc(32 * 1024, 0x61), Buffer.alloc(128 * 1024, 0x62)],
        ['stored entry', 'characters/growing.png', Buffer.alloc(32 * 1024, 0x89), Buffer.alloc(128 * 1024, 0x50)],
    ])('aborts mid-stream when a %s grows past maxFileBytes after open instead of wrapping ZIP32 sizes', async (_label, relativePath, initialBytes, appendedBytes) => {
        const handle = `zip-grow-limit-${relativePath.endsWith('.png') ? 'store' : 'deflate'}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            [relativePath]: initialBytes,
        });
        const realVictimPath = path.join(fs.realpathSync(userRoot), ...relativePath.split('/'));

        // Append right after openBackupFile's fstat succeeds so fdStat.size passes the upfront check and growth happens during streaming.
        const realOpen = fs.promises.open;
        let appended = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            const fileHandle = await realOpen(targetPath, ...rest);
            if (!appended && path.resolve(String(targetPath)) === realVictimPath) {
                const realStat = fileHandle.stat.bind(fileHandle);
                fileHandle.stat = async (...statArgs) => {
                    const stats = await realStat(...statArgs);
                    if (!appended) {
                        appended = true;
                        fs.appendFileSync(realVictimPath, appendedBytes);
                    }
                    return stats;
                };
            }
            return fileHandle;
        });

        const output = new PassThrough();
        output.resume();
        try {
            await expect(createBackupArchive(handle, output, {
                zip64Thresholds: { maxFileBytes: 128 * 1024 },
            })).rejects.toThrow(/ZIP32 size limit while reading/);
        } finally {
            openSpy.mockRestore();
        }
        expect(appended).toBe(true);
    });

    test('aborts an HTTP download cleanly when a stored entry grows past maxFileBytes after headers are sent', async () => {
        const handle = `zip-grow-http-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a-first.json': '{"ok":true}',
            'characters/growing.png': Buffer.alloc(32 * 1024, 0x41),
        });
        const realVictimPath = path.join(fs.realpathSync(userRoot), 'characters', 'growing.png');

        const realOpen = fs.promises.open;
        let appended = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            const fileHandle = await realOpen(targetPath, ...rest);
            if (!appended && path.resolve(String(targetPath)) === realVictimPath) {
                const realStat = fileHandle.stat.bind(fileHandle);
                fileHandle.stat = async (...statArgs) => {
                    const stats = await realStat(...statArgs);
                    if (!appended) {
                        appended = true;
                        fs.appendFileSync(realVictimPath, Buffer.alloc(128 * 1024, 0x42));
                    }
                    return stats;
                };
            }
            return fileHandle;
        });

        const output = new PassThrough();
        output.headersSent = false;
        const originalWrite = output.write.bind(output);
        output.write = (...args) => {
            output.headersSent = true;
            return originalWrite(...args);
        };
        output.resume();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await expect(createBackupArchive(handle, output, {
                zip64Thresholds: { maxFileBytes: 128 * 1024 },
            })).resolves.toBeUndefined();
            expect(appended).toBe(true);
            expect(output.headersSent).toBe(true);
            expect(output.destroyed).toBe(true);
            expect(errorSpy).toHaveBeenCalledWith(
                'Backup stream failed after headers were sent:',
                expect.objectContaining({ message: expect.stringMatching(/ZIP32 size limit while reading/) }),
            );
        } finally {
            errorSpy.mockRestore();
            openSpy.mockRestore();
        }
    });

    function deterministicIncompressibleBytes(length, seed = 1) {
        const out = Buffer.allocUnsafe(length);
        let offset = 0;
        let counter = 0;
        while (offset < length) {
            const block = crypto.createHash('sha256').update(`${seed}:${counter++}`).digest();
            const copyLength = Math.min(block.length, length - offset);
            block.copy(out, offset, 0, copyLength);
            offset += copyLength;
        }
        return out;
    }

    test('aborts mid-stream when deflate framing pushes compressed output past maxFileBytes while uncompressed size stays below it', async () => {
        const handle = `zip-deflate-expand-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        // Stay below zlib's 16 KiB output chunk size so both Node.js and Bun flush the expanded entry in one chunk
        // and hit compressedBytes >= maxFileBytes deterministically before entry.ondata() updates archive offsets.
        const maxFileBytes = 8 * 1024;
        writeFiles(userRoot, {
            'chats/incompressible.bin': deterministicIncompressibleBytes(maxFileBytes - 1, 7),
        });

        const output = new PassThrough();
        output.resume();
        await expect(createBackupArchive(handle, output, {
            zip64Thresholds: {
                maxFileBytes,
                maxTotalBytes: maxFileBytes * 2,
            },
        })).rejects.toThrow(/compressed size limit/);
    });

    test('rejects a stored file that grew past maxFileBytes before it was opened, before an entry is added', async () => {
        const handle = `zip-grow-before-open-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'characters/growing.png': Buffer.alloc(32 * 1024, 0x89),
        });
        const realVictimPath = path.join(fs.realpathSync(userRoot), 'characters', 'growing.png');

        // The folder walk saw a small file, so the archive is not sent to the ZIP64 path; the file grows before the open.
        const realOpen = fs.promises.open;
        let appended = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            if (!appended && path.resolve(String(targetPath)) === realVictimPath) {
                appended = true;
                fs.appendFileSync(realVictimPath, Buffer.alloc(128 * 1024, 0x50));
            }
            return realOpen(targetPath, ...rest);
        });

        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        try {
            await expect(createBackupArchive(handle, output, {
                zip64Thresholds: { maxFileBytes: 128 * 1024 },
            })).rejects.toThrow(/ZIP32 size limit during archiving/);
        } finally {
            openSpy.mockRestore();
        }
        expect(appended).toBe(true);
        expect(Buffer.concat(chunks).byteLength).toBe(0);
    });

    test.each([
        ['stored entry', 'characters/second.png', 11],
        ['deflated entry', 'chats/second.bin', 12],
    ])('aborts mid-stream when cumulative archive output crosses the ZIP32 offset limit during a %s', async (_label, secondPath, seed) => {
        const handle = `zip-grow-offset-${secondPath.endsWith('.png') ? 'store' : 'deflate'}-${seed}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const appendedBytes = deterministicIncompressibleBytes(80 * 1024, seed);
        writeFiles(userRoot, {
            'characters/first.png': deterministicIncompressibleBytes(96 * 1024, seed + 100),
            [secondPath]: deterministicIncompressibleBytes(16 * 1024, seed + 200),
        });
        const realSecondPath = path.join(fs.realpathSync(userRoot), ...secondPath.split('/'));

        // Grow the second file right after openBackupFile's fstat succeeds so both entries stay below maxFileBytes
        // while their combined archive output crosses the ZIP32 offset ceiling.
        const realOpen = fs.promises.open;
        let appended = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            const fileHandle = await realOpen(targetPath, ...rest);
            if (!appended && path.resolve(String(targetPath)) === realSecondPath) {
                const realStat = fileHandle.stat.bind(fileHandle);
                fileHandle.stat = async (...statArgs) => {
                    const stats = await realStat(...statArgs);
                    if (!appended) {
                        appended = true;
                        fs.appendFileSync(realSecondPath, appendedBytes);
                    }
                    return stats;
                };
            }
            return fileHandle;
        });

        const output = new PassThrough();
        output.resume();
        try {
            await expect(createBackupArchive(handle, output, {
                zip64Thresholds: {
                    maxFileBytes: 128 * 1024,
                    maxTotalBytes: 140 * 1024,
                },
            })).rejects.toThrow(/ZIP32 offset limit/);
        } finally {
            openSpy.mockRestore();
        }
        expect(appended).toBe(true);
    });

    test('destroys an HTTP response cleanly when cumulative archive output crosses the ZIP32 offset limit after headers are sent', async () => {
        const handle = `zip-grow-offset-http-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const appendedBytes = deterministicIncompressibleBytes(80 * 1024, 31);
        writeFiles(userRoot, {
            'characters/first.png': deterministicIncompressibleBytes(96 * 1024, 32),
            'characters/second.png': deterministicIncompressibleBytes(16 * 1024, 33),
        });
        const realSecondPath = path.join(fs.realpathSync(userRoot), 'characters', 'second.png');

        const realOpen = fs.promises.open;
        let appended = false;
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
            const fileHandle = await realOpen(targetPath, ...rest);
            if (!appended && path.resolve(String(targetPath)) === realSecondPath) {
                const realStat = fileHandle.stat.bind(fileHandle);
                fileHandle.stat = async (...statArgs) => {
                    const stats = await realStat(...statArgs);
                    if (!appended) {
                        appended = true;
                        fs.appendFileSync(realSecondPath, appendedBytes);
                    }
                    return stats;
                };
            }
            return fileHandle;
        });

        const output = new PassThrough();
        output.headersSent = false;
        const originalWrite = output.write.bind(output);
        output.write = (...args) => {
            output.headersSent = true;
            return originalWrite(...args);
        };
        output.resume();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await expect(createBackupArchive(handle, output, {
                zip64Thresholds: {
                    maxFileBytes: 128 * 1024,
                    maxTotalBytes: 140 * 1024,
                },
            })).resolves.toBeUndefined();
            expect(appended).toBe(true);
            expect(output.headersSent).toBe(true);
            expect(output.destroyed).toBe(true);
            expect(errorSpy).toHaveBeenCalledWith(
                'Backup stream failed after headers were sent:',
                expect.objectContaining({ message: expect.stringMatching(/ZIP32 offset limit/) }),
            );
        } finally {
            errorSpy.mockRestore();
            openSpy.mockRestore();
        }
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('keeps empty folders as directory entries in the %s', async (_label, options) => {
        const handle = `zip-empty-dirs-${options ? 'zip64' : 'stream'}-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'settings.json': '{"dirs":true}',
            'chats/chat.jsonl': 'line\n',
        });
        fs.mkdirSync(path.join(userRoot, 'empty-dir'));
        fs.mkdirSync(path.join(userRoot, 'a', 'b', 'c'), { recursive: true });
        fs.mkdirSync(path.join(userRoot, 'with space', 'empty child'), { recursive: true });

        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        await createBackupArchive(handle, output, options);
        const zipBuffer = Buffer.concat(chunks);

        const yauzlEntries = await inspectZipWithYauzl(zipBuffer);
        const names = [...yauzlEntries.keys()].sort();
        expect(names).toEqual(['a/b/c/', 'chats/chat.jsonl', 'empty-dir/', 'settings.json', 'with space/empty child/']);
        for (const directoryName of ['a/b/c/', 'empty-dir/', 'with space/empty child/']) {
            expect(yauzlEntries.get(directoryName)?.content.byteLength).toBe(0);
        }
        expect(yauzlEntries.get('settings.json')?.content.toString('utf8')).toBe('{"dirs":true}');
    });

    test('the ZIP64 decision is taken as soon as a limit is crossed, without walking or listing the rest of the account', async () => {
        const handle = `zip-zip64-early-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        const folderCount = 40;
        const files = {};
        for (let i = 0; i < folderCount; i++) {
            files[`d${String(i).padStart(2, '0')}/file.txt`] = `content ${i}`;
        }
        writeFiles(userRoot, files);

        const realReaddir = fs.promises.readdir;
        let directoriesRead = 0;
        const readdirSpy = jest.spyOn(fs.promises, 'readdir').mockImplementation((...args) => {
            directoriesRead += 1;
            return realReaddir(...args);
        });

        let directoriesReadAtDecision = null;
        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        try {
            await createBackupArchive(handle, output, {
                zip64Thresholds: { maxEntries: 2 },
                loadArchiver: async () => {
                    directoriesReadAtDecision = directoriesRead;
                    return (await import('archiver')).default;
                },
            });
        } finally {
            readdirSpy.mockRestore();
        }

        // The root and the first few folders were read to cross the limit; the 40 folders were not all read first.
        expect(directoriesReadAtDecision).toBeLessThan(folderCount / 2);
        // The fallback still archives every file.
        const names = Object.keys(unzipSync(new Uint8Array(Buffer.concat(chunks)))).sort();
        expect(names).toEqual(Object.keys(files).sort());
    });

    test('ZIP64 fallback resolves without hanging when the client disconnects mid-archive, and keeps entry modes', async () => {
        const handle = `zip-zip64-abort-${Date.now()}`;
        const userRoot = path.join(global.DATA_ROOT, handle);
        writeFiles(userRoot, {
            'a.png': Buffer.alloc(256 * 1024, 0xab),
            'b.png': Buffer.alloc(256 * 1024, 0xcd),
            'c.png': Buffer.alloc(256 * 1024, 0xef),
        });

        let writes = 0;
        const abortingStream = new Writable({
            highWaterMark: 1024,
            write(_chunk, _encoding, callback) {
                writes += 1;
                if (writes === 2) {
                    this.destroy();
                    callback();
                    return;
                }
                setImmediate(callback);
            },
        });

        await expect(createBackupArchive(handle, abortingStream, { zip64Thresholds: { maxTotalBytes: 1 } })).resolves.toBeUndefined();
        expect(abortingStream.destroyed).toBe(true);

        const modeHandle = `zip-zip64-mode-${Date.now()}`;
        const modeRoot = path.join(global.DATA_ROOT, modeHandle);
        writeFiles(modeRoot, { 'run.sh': '#!/bin/sh\n' });
        fs.chmodSync(path.join(modeRoot, 'run.sh'), 0o755);
        const chunks = [];
        const output = new PassThrough();
        output.on('data', chunk => chunks.push(chunk));
        await createBackupArchive(modeHandle, output, { zip64Thresholds: { maxTotalBytes: 1 } });
        const entries = await new Promise((resolve, reject) => {
            yauzl.fromBuffer(Buffer.concat(chunks), { lazyEntries: false }, (error, zipfile) => {
                if (error) {
                    reject(error);
                    return;
                }
                const found = [];
                zipfile.on('entry', entry => found.push(entry));
                zipfile.on('end', () => resolve(found));
            });
        });
        expect(entries.map(entry => entry.fileName)).toEqual(['run.sh']);
        // Windows NTFS does not store the POSIX execute bit, so assert the platform stat mode there.
        const expectedMode = process.platform === 'win32'
            ? (fs.statSync(path.join(modeRoot, 'run.sh')).mode & 0o777)
            : 0o755;
        expect((entries[0].externalFileAttributes >>> 16) & 0o777).toBe(expectedMode);
    });

    (canCreateFileSymlinks() ? describe : describe.skip)('a file replaced by a symlink between the lstat check and the open', () => {
        // Replaces the victim with a symlink to an outside file right before the backup opens it,
        // which is the window between the walk's lstat and the open.
        function swapVictimForSymlinkOnOpen(victimPath, outsideFile, { dropFlags = false } = {}) {
            const realOpen = fs.promises.open;
            let swaps = 0;
            const spy = jest.spyOn(fs.promises, 'open').mockImplementation((targetPath, flags, ...rest) => {
                if (String(targetPath) === victimPath && swaps === 0) {
                    swaps += 1;
                    fs.rmSync(victimPath);
                    fs.symlinkSync(outsideFile, victimPath);
                    // A platform without O_NOFOLLOW opens whatever the path points at.
                    return realOpen(targetPath, dropFlags ? 'r' : flags, ...rest);
                }
                return realOpen(targetPath, flags, ...rest);
            });
            return { spy, swapped: () => swaps };
        }

        function prepareUser(label) {
            const handle = `zip-swap-${label}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            const outsideFile = path.join(makeTempDir('sb-swap-outside-'), 'secret.txt');
            fs.writeFileSync(outsideFile, 'OUTSIDE-SECRET-BYTES');
            writeFiles(userRoot, {
                'a-keep.json': '{"keep":true}',
                'b-victim.json': '{"victim":true}',
                'c-after.json': '{"after":true}',
            });
            return { handle, victimPath: path.join(fs.realpathSync(userRoot), 'b-victim.json'), outsideFile };
        }

        async function backupWith(handle, options) {
            const chunks = [];
            const output = new PassThrough();
            output.on('data', chunk => chunks.push(chunk));
            await createBackupArchive(handle, output, options);
            return Buffer.concat(chunks);
        }

        test.each([
            ['streaming path', undefined],
            ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
        ])('is not archived by the %s (open refuses to follow the link)', async (_label, options) => {
            const { handle, victimPath, outsideFile } = prepareUser(options ? 'zip64' : 'stream');
            const { spy, swapped } = swapVictimForSymlinkOnOpen(victimPath, outsideFile);

            let zipBuffer;
            try {
                zipBuffer = await backupWith(handle, options);
            } finally {
                spy.mockRestore();
            }

            expect(swapped()).toBe(1);
            expect(zipBuffer.includes(Buffer.from('OUTSIDE-SECRET-BYTES'))).toBe(false);
            const names = Object.keys(unzipSync(new Uint8Array(zipBuffer))).sort();
            expect(names).toEqual(['a-keep.json', 'c-after.json']);
        });

        test.each([
            ['streaming path', undefined],
            ['ZIP64 fallback path', { zip64Thresholds: { maxTotalBytes: 1 } }],
        ])('is not archived by the %s when the platform has no O_NOFOLLOW (identity check)', async (_label, options) => {
            const { handle, victimPath, outsideFile } = prepareUser(options ? 'zip64-id' : 'stream-id');
            const { spy, swapped } = swapVictimForSymlinkOnOpen(victimPath, outsideFile, { dropFlags: true });

            let zipBuffer;
            try {
                zipBuffer = await backupWith(handle, options);
            } finally {
                spy.mockRestore();
            }

            expect(swapped()).toBe(1);
            expect(zipBuffer.includes(Buffer.from('OUTSIDE-SECRET-BYTES'))).toBe(false);
            const names = Object.keys(unzipSync(new Uint8Array(zipBuffer))).sort();
            expect(names).toEqual(['a-keep.json', 'c-after.json']);
        });
    });

    // A Linux file name can hold a backslash or a colon; Windows cannot create these files.
    (process.platform === 'win32' ? describe.skip : describe)('file names that need cleaning inside the ZIP', () => {
        test.each([
            ['streaming path', undefined],
            ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
        ])('are cleaned, and never take the name of an excluded file, in the %s', async (_label, options) => {
            const handle = `zip-clean-names-${options ? 'zip64' : 'stream'}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            writeFiles(userRoot, {
                'settings.json': '{"kept":true}',
                'secrets.json': '{"api_key":"never-export"}',
                '..\\secrets.json': '{"api_key":"also-never-export"}',
                'backups\\secrets_migration_7.json': '{"api_key":"never-export-either"}',
                '\\': 'nothing is left of this name',
                'C:drive.json': '{"drive":true}',
            });
            fs.mkdirSync(path.join(userRoot, '..\\empty-folder'));

            const zipBuffer = await backupToBuffer(handle, options);

            expect(zipBuffer.includes(Buffer.from('never-export'))).toBe(false);
            expect(zipBuffer.includes(Buffer.from('also-never-export'))).toBe(false);
            expect(zipBuffer.includes(Buffer.from('nothing is left'))).toBe(false);
            // yauzl is the restore's reader and refuses the whole archive for a name that keeps a backslash or a drive prefix.
            expect([...(await readZipEntries(zipBuffer)).keys()].sort()).toEqual(['drive.json', 'empty-folder/', 'settings.json']);
        });
    });

    describe('a backup that stops in the middle', () => {
        const FAIL_AFTER_BYTES = 256 * 1024;

        // The failure is injected where the backup reads: it makes the stream of one file fail with EIO once it has
        // delivered part of the file, as a failing disk would.
        function failReadsOfFile(victimPath) {
            const realOpen = fs.promises.open;
            return jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
                const fileHandle = await realOpen(targetPath, ...rest);
                if (String(targetPath) === victimPath) {
                    const realCreateReadStream = fileHandle.createReadStream.bind(fileHandle);
                    fileHandle.createReadStream = (options) => {
                        const stream = realCreateReadStream(options);
                        const realPush = stream.push.bind(stream);
                        let delivered = 0;
                        stream.push = (chunk, ...args) => {
                            delivered += chunk?.length ?? 0;
                            if (delivered > FAIL_AFTER_BYTES) {
                                stream.destroy(Object.assign(new Error('injected EIO'), { code: 'EIO' }));
                                return false;
                            }
                            return realPush(chunk, ...args);
                        };
                        return stream;
                    };
                }
                return fileHandle;
            });
        }

        // The route's own shape: a failure before the first byte is a 500, and after it the connection must be cut.
        async function downloadBackup(handle, options) {
            const result = { backup: 'pending', uncaught: [], client: null };
            const onUncaught = error => result.uncaught.push(error);
            process.on('uncaughtException', onUncaught);
            const server = http.createServer((_request, response) => {
                response.attachment = name => response.setHeader('Content-Disposition', `attachment; filename="${name}"`);
                createBackupArchive(handle, response, options).then(
                    () => {
                        result.backup = 'resolved';
                    },
                    (error) => {
                        result.backup = error;
                        response.statusCode = 500;
                        response.end();
                    },
                );
            });
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            try {
                result.client = await new Promise((resolve) => {
                    const timer = setTimeout(() => resolve({ timedOut: true }), 8000);
                    const finish = outcome => resolve({ timedOut: false, ...outcome });
                    const request = http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, (response) => {
                        let bytes = 0;
                        response.on('data', (chunk) => {
                            bytes += chunk.length;
                        });
                        response.on('error', error => finish({ status: response.statusCode, bytes, complete: response.complete, errorCode: error.code }));
                        response.on('close', () => finish({ status: response.statusCode, bytes, complete: response.complete }));
                    });
                    request.on('error', error => finish({ requestError: error.code }));
                    request.on('close', () => clearTimeout(timer));
                });
                // A late uncaught exception from the dead stream would arrive after the response is gone.
                await new Promise(resolve => setTimeout(resolve, 100));
            } finally {
                process.off('uncaughtException', onUncaught);
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
            return result;
        }

        // Descriptors of this process that point into a folder. Without /proc nothing can be observed, so the list is empty.
        function openDescriptorsUnder(folder) {
            if (!fs.existsSync('/proc/self/fd')) {
                return [];
            }
            const targets = [];
            for (const descriptor of fs.readdirSync('/proc/self/fd')) {
                try {
                    targets.push(fs.readlinkSync(path.join('/proc/self/fd', descriptor)));
                } catch {
                    // The descriptor of the directory listing itself is already closed.
                }
            }
            return targets.filter(target => target.startsWith(folder + path.sep));
        }

        test.each([
            ['streaming path, deflated entry', undefined, 'big.bin'],
            ['streaming path, stored entry', undefined, 'big.png'],
            ['ZIP64 fallback, deflated entry', { zip64Thresholds: { maxTotalBytes: 1 } }, 'big.bin'],
            ['ZIP64 fallback, stored entry', { zip64Thresholds: { maxTotalBytes: 1 } }, 'big.png'],
        ])('cuts the connection and keeps the server running when a file cannot be read: %s', async (_label, options, victimName) => {
            const handle = `zip-read-error-${options ? 'zip64' : 'stream'}-${victimName.replace('.', '-')}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            writeFiles(userRoot, {
                'a-first.txt': 'first file\n'.repeat(1000),
                [victimName]: crypto.randomBytes(1024 * 1024),
                'z-last.txt': 'last file\n'.repeat(1000),
            });
            const rootBefore = fs.readdirSync(global.DATA_ROOT).sort();
            const filesBefore = fs.readdirSync(userRoot).sort();
            const spy = failReadsOfFile(path.join(fs.realpathSync(userRoot), victimName));

            let result;
            try {
                result = await downloadBackup(handle, options);
            } finally {
                spy.mockRestore();
            }

            expect(result.uncaught).toEqual([]);
            expect(result.client.timedOut).toBe(false);
            // A truncated archive is never presented as a complete download.
            expect(result.client.complete).toBe(false);
            expect(result.backup).toBe('resolved');

            // The backup writes no temporary file, and the failed read leaves no descriptor open.
            expect(fs.readdirSync(userRoot).sort()).toEqual(filesBefore);
            expect(fs.readdirSync(global.DATA_ROOT).sort()).toEqual(rootBefore);
            expect(openDescriptorsUnder(fs.realpathSync(userRoot))).toEqual([]);
        });

        test.each([
            ['streaming path', undefined],
            ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
        ])('closes the file that was being opened when the client left: %s', async (_label, options) => {
            const handle = `zip-leave-while-opening-${options ? 'zip64' : 'stream'}-${Date.now()}`;
            const userRoot = path.join(global.DATA_ROOT, handle);
            writeFiles(userRoot, {
                'a-first.json': '{"first":true}',
                'b-victim.png': crypto.randomBytes(64 * 1024),
                'c-last.json': '{"last":true}',
            });
            const victimPath = path.join(fs.realpathSync(userRoot), 'b-victim.png');

            const output = new PassThrough();
            output.attachment = () => {};
            output.resume();

            // The client leaves while the backup is still opening the second file.
            const realOpen = fs.promises.open;
            const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (targetPath, ...rest) => {
                if (String(targetPath) === victimPath) {
                    output.destroy();
                    await new Promise(resolve => setImmediate(resolve));
                }
                return realOpen(targetPath, ...rest);
            });

            try {
                // Whether the call resolves or rejects on a response that is already gone is not what is checked here.
                await createBackupArchive(handle, output, options).catch(() => {});
                await new Promise(resolve => setTimeout(resolve, 100));
            } finally {
                spy.mockRestore();
            }

            expect(output.destroyed).toBe(true);
            expect(openDescriptorsUnder(fs.realpathSync(userRoot))).toEqual([]);
        });
    });
});

describe('zero-feature-loss Android node_modules pruner', () => {
    const projectName = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).name;

    // A target must be `<project>/node_modules` with this project's package.json next to it.
    function buildFixtureNodeModules({ missingActiveWasm = null, serverLoadsArchiver = true } = {}) {
        const projectRoot = makeTempDir('sb-android-prune-');
        const nm = path.join(projectRoot, 'node_modules');
        writeFiles(projectRoot, {
            'package.json': JSON.stringify({ name: projectName, dependencies: { archiver: '^7.0.1', html2canvas: '^1.4.1', 'sample-pkg': '^1.0.0' } }),
            'src/users.js': serverLoadsArchiver
                ? 'const loadArchiver = () => import(\'archiver\');\nexport { loadArchiver };\n'
                : 'export const noArchiverHere = true;\n',
        });
        const files = {
            // Regular package with maps, d.ts, docs, tests, protected files
            'sample-pkg/package.json': '{"name":"sample-pkg","main":"index.js"}',
            'sample-pkg/index.js': 'export const ok = true;\n',
            'sample-pkg/index.js.map': '{"version":3,"mappings":"AAAA"}',
            'sample-pkg/index.d.ts': 'export declare const ok: boolean;\n',
            'sample-pkg/types.d.mts': 'export type X = number;\n',
            'sample-pkg/legacy.d.cts': 'export type Y = string;\n',
            'sample-pkg/LICENSE': 'MIT License',
            'sample-pkg/NOTICE.txt': 'Third-party notices',
            'sample-pkg/docs/guide.md': '# Guide\n'.repeat(20),
            'sample-pkg/docs/LICENSE.md': 'Docs license must stay',
            'sample-pkg/tests/unit.test.js': 'test("x", () => {});',
            'sample-pkg/tests/package.json': '{"type":"module"}',
            'sample-pkg/__tests__/snap.js': 'snap',
            'sample-pkg/examples/demo.js': 'console.log("demo");',

            // Scoped package whose main references docs/ -> must NOT prune docs/
            '@scope/docs-runtime/package.json': '{"name":"@scope/docs-runtime","main":"./docs/entry.js"}',
            '@scope/docs-runtime/docs/entry.js': 'module.exports = 42;',
            '@scope/docs-runtime/docs/entry.js.map': '{"version":3}',
            '@scope/docs-runtime/test/spec.js': 'assert(true);',

            // Active transformers + duplicate onnxruntime-web WASMs (#1B invariant)
            'sillytavern-transformers/package.json': '{"name":"sillytavern-transformers"}',
            'sillytavern-transformers/dist/transformers.min.js': 'export const pipeline = () => {};',
            'sillytavern-transformers/dist/transformers.min.js.map': '{"version":3,"sources":[]}',
            'onnxruntime-web/package.json': '{"name":"onnxruntime-web"}',
            'onnxruntime-web/dist/ort.min.js': 'export default {};',
            'onnxruntime-web/dist/ort.min.js.map': '{"version":3}',

            // Verified-unused packages (only removed with --include-unused)
            'html2canvas/package.json': '{"name":"html2canvas"}',
            'html2canvas/dist/html2canvas.js': 'window.html2canvas = {};',
            'archiver/package.json': '{"name":"archiver"}',
            'archiver/index.js': 'module.exports = {};',
        };

        for (const wasmFile of DUPLICATE_ORT_WASM_FILES) {
            files[`onnxruntime-web/dist/${wasmFile}`] = Buffer.alloc(1024, 0x01);
            if (wasmFile !== missingActiveWasm) {
                files[`sillytavern-transformers/dist/${wasmFile}`] = Buffer.alloc(1024, 0x01);
            }
        }

        writeFiles(nm, files);
        return nm;
    }

    test('dry-run reports exact savings without mutating disk, and real prune is idempotent while preserving protected files and active WASMs', () => {
        const nm = buildFixtureNodeModules();

        const dry = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: true, includeUnused: false });
        expect(dry.dryRun).toBe(true);
        expect(dry.removedFiles).toBeGreaterThan(0);
        expect(dry.savedBytes).toBeGreaterThan(4096);
        expect(dry.removedDuplicateWasms).toEqual([...DUPLICATE_ORT_WASM_FILES]);
        expect(dry.removedUnusedPackages).toEqual([]);
        // Dry-run must not delete anything.
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'index.js.map'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'onnxruntime-web', 'dist', 'ort-wasm.wasm'))).toBe(true);

        const actual = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: false });
        expect(actual.dryRun).toBe(false);
        expect(actual.removedFiles).toBe(dry.removedFiles);
        expect(actual.savedBytes).toBe(dry.savedBytes);

        // Non-runtime artifacts removed.
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'index.js.map'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'index.d.ts'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'types.d.mts'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'legacy.d.cts'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'docs', 'guide.md'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'tests', 'unit.test.js'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', '__tests__'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'examples'))).toBe(false);

        // Protected files and runtime files preserved everywhere (even nested inside docs/ and tests/).
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'package.json'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'index.js'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'LICENSE'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'NOTICE.txt'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'docs', 'LICENSE.md'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'sample-pkg', 'tests', 'package.json'))).toBe(true);

        // Package whose main references docs/ keeps its runtime entry while stripping maps & test/.
        expect(fs.existsSync(path.join(nm, '@scope', 'docs-runtime', 'docs', 'entry.js'))).toBe(true);
        expect(fs.existsSync(path.join(nm, '@scope', 'docs-runtime', 'docs', 'entry.js.map'))).toBe(false);
        expect(fs.existsSync(path.join(nm, '@scope', 'docs-runtime', 'test'))).toBe(false);

        // #1B invariant: duplicate onnxruntime-web WASMs stripped, active sillytavern-transformers WASMs untouched.
        for (const wasmFile of DUPLICATE_ORT_WASM_FILES) {
            expect(fs.existsSync(path.join(nm, 'onnxruntime-web', 'dist', wasmFile))).toBe(false);
            expect(fs.existsSync(path.join(nm, 'sillytavern-transformers', 'dist', wasmFile))).toBe(true);
        }
        expect(fs.existsSync(path.join(nm, 'sillytavern-transformers', 'dist', 'transformers.min.js'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'onnxruntime-web', 'dist', 'ort.min.js'))).toBe(true);

        // Unused packages preserved unless --include-unused is passed.
        expect(fs.existsSync(path.join(nm, 'html2canvas', 'package.json'))).toBe(true);
        expect(fs.existsSync(path.join(nm, 'archiver', 'package.json'))).toBe(true);

        // Idempotent second pass removes nothing.
        const secondPass = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: false });
        expect(secondPass.removedFiles).toBe(0);
        expect(secondPass.savedBytes).toBe(0);
    });

    test('refuses to delete duplicate onnxruntime-web WASMs if any active sillytavern-transformers WASM is missing', () => {
        const nm = buildFixtureNodeModules({ missingActiveWasm: 'ort-wasm-simd.wasm' });

        const result = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: false });
        expect(result.removedDuplicateWasms).toEqual([]);

        for (const wasmFile of DUPLICATE_ORT_WASM_FILES) {
            expect(fs.existsSync(path.join(nm, 'onnxruntime-web', 'dist', wasmFile))).toBe(true);
        }
    });

    test('removes html2canvas only when includeUnused is true, and keeps archiver while the server can load it', () => {
        const nm = buildFixtureNodeModules();

        const withoutFlag = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: true, includeUnused: false });
        expect(withoutFlag.removedUnusedPackages).toEqual([]);

        const dry = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: true, includeUnused: true });
        expect(dry.removedUnusedPackages).toEqual(['html2canvas']);
        expect(dry.keptUnusedPackages).toEqual(['archiver']);
        expect(fs.existsSync(path.join(nm, 'html2canvas'))).toBe(true);

        const result = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: true });
        expect(result.removedUnusedPackages).toEqual(['html2canvas']);
        expect(result.keptUnusedPackages).toEqual(['archiver']);
        expect(result.removedFiles).toBe(dry.removedFiles);
        expect(result.savedBytes).toBe(dry.savedBytes);
        expect(fs.existsSync(path.join(nm, 'html2canvas'))).toBe(false);
        expect(fs.existsSync(path.join(nm, 'archiver', 'index.js'))).toBe(true);
    });

    test('removes archiver too once no server code loads it', () => {
        const nm = buildFixtureNodeModules({ serverLoadsArchiver: false });

        const result = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: true });
        expect(result.removedUnusedPackages).toEqual(['html2canvas', 'archiver']);
        expect(result.keptUnusedPackages).toEqual([]);
        expect(fs.existsSync(path.join(nm, 'archiver'))).toBe(false);
    });

    test('keeps a package that the server imports even when package.json does not list it', () => {
        const nm = buildFixtureNodeModules();
        fs.writeFileSync(path.join(path.dirname(nm), 'package.json'), JSON.stringify({ name: projectName, dependencies: {} }));

        const result = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: true });
        expect(result.keptUnusedPackages).toEqual(['archiver']);
        expect(fs.existsSync(path.join(nm, 'archiver', 'index.js'))).toBe(true);
    });

    describe('refuses a target that is not this project\'s node_modules', () => {
        function buildDecoy(rootName, folderName, packageJson) {
            const decoyRoot = makeTempDir(`sb-prune-decoy-${rootName}-`);
            const target = path.join(decoyRoot, folderName);
            writeFiles(decoyRoot, {
                ...(packageJson === null ? {} : { 'package.json': packageJson }),
                [`${folderName}/app/docs/README.md`]: 'must stay',
                [`${folderName}/app/test/important-fixture.json`]: '{}',
                [`${folderName}/app/app.d.ts`]: 'declare const x: number;',
                [`${folderName}/app/app.js.map`]: '{}',
                [`${folderName}/archiver/package.json`]: '{"name":"archiver"}',
                [`${folderName}/html2canvas/package.json`]: '{"name":"html2canvas"}',
            });
            return { target, decoyRoot };
        }

        function listTree(root) {
            const found = [];
            const walk = (dir) => {
                for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, dirent.name);
                    found.push(path.relative(root, full));
                    if (dirent.isDirectory()) {
                        walk(full);
                    }
                }
            };
            walk(root);
            return found.sort();
        }

        test.each([
            ['a folder that is not called node_modules', 'projects', JSON.stringify({ name: projectName }), /node_modules/],
            ['a node_modules with no package.json beside it', 'node_modules', null, /package\.json/],
            ['a node_modules whose package.json names another project', 'node_modules', JSON.stringify({ name: 'someone-elses-app' }), /someone-elses-app|name/],
            ['a node_modules whose package.json is not valid JSON', 'node_modules', '{not json', /package\.json/],
        ])('%s, in dry-run and real mode alike', (_label, folderName, packageJson, messagePattern) => {
            const { target, decoyRoot } = buildDecoy('refuse', folderName, packageJson);
            const before = listTree(decoyRoot);

            for (const dryRun of [true, false]) {
                expect(() => pruneAndroidNodeModules({ nodeModulesDir: target, dryRun, includeUnused: true })).toThrow(messagePattern);
            }
            expect(listTree(decoyRoot)).toEqual(before);
        });

        test('a path that does not exist, a file and a symlinked node_modules', () => {
            const root = makeTempDir('sb-prune-missing-');
            writeFiles(root, { 'package.json': JSON.stringify({ name: projectName }), 'node_modules': 'a file' });
            expect(() => pruneAndroidNodeModules({ nodeModulesDir: path.join(root, 'absent', 'node_modules'), dryRun: true })).toThrow();
            expect(() => pruneAndroidNodeModules({ nodeModulesDir: path.join(root, 'node_modules'), dryRun: true })).toThrow();

            const realNodeModules = buildFixtureNodeModules();
            const linkRoot = makeTempDir('sb-prune-link-');
            writeFiles(linkRoot, { 'package.json': JSON.stringify({ name: projectName }) });
            createDirectoryLink(realNodeModules, path.join(linkRoot, 'node_modules'));
            expect(() => pruneAndroidNodeModules({ nodeModulesDir: path.join(linkRoot, 'node_modules'), dryRun: false })).toThrow(/symlink/);
            expect(fs.existsSync(path.join(realNodeModules, 'sample-pkg', 'index.js.map'))).toBe(true);
        });

        test('the command line exits non-zero for a wrong target and says why', () => {
            const { target } = buildDecoy('cli', 'projects', JSON.stringify({ name: projectName }));
            const run = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'prune-android-node-modules.js'), '--node-modules', target, '--dry-run'], { encoding: 'utf8' });

            expect(run.status).toBe(1);
            expect(run.stderr).toMatch(/node_modules/);
            expect(run.stdout).not.toMatch(/Would remove/);

            const missing = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'prune-android-node-modules.js'), '--node-modules', path.join(target, 'gone', 'node_modules')], { encoding: 'utf8' });
            expect(missing.status).toBe(1);
        });
    });

    test('never follows a symlink out of the target, in dry-run or real mode', () => {
        const nm = buildFixtureNodeModules();
        const outside = makeTempDir('sb-prune-outside-');
        const outsideFiles = {
            'ort-pkg/dist/ort-wasm.wasm': Buffer.alloc(512, 0x02),
            'ort-pkg/dist/ort-wasm-simd.wasm': Buffer.alloc(512, 0x02),
            'ort-pkg/dist/ort-wasm-threaded.wasm': Buffer.alloc(512, 0x02),
            'ort-pkg/dist/ort-wasm-simd-threaded.wasm': Buffer.alloc(512, 0x02),
            'ort-pkg/dist/keep.js.map': '{}',
            'ort-pkg/docs/guide.md': 'outside docs',
            'dir-link-target/docs/readme.md': 'outside docs 2',
            'dir-link-target/index.d.ts': 'declare const y: number;',
            'html-pkg/package.json': '{"name":"html2canvas"}',
            'html-pkg/dist/html2canvas.js': 'outside html2canvas',
            'file-target.map': '{}',
        };
        writeFiles(outside, outsideFiles);

        // The package that the explicit WASM step reaches by name is a symlink, and so are entries inside other packages.
        fs.rmSync(path.join(nm, 'onnxruntime-web'), { recursive: true, force: true });
        createDirectoryLink(path.join(outside, 'ort-pkg'), path.join(nm, 'onnxruntime-web'));
        fs.rmSync(path.join(nm, 'html2canvas'), { recursive: true, force: true });
        createDirectoryLink(path.join(outside, 'html-pkg'), path.join(nm, 'html2canvas'));
        createDirectoryLink(path.join(outside, 'dir-link-target'), path.join(nm, 'sample-pkg', 'linked-dir'));
        createDirectoryLink(path.join(outside, 'dir-link-target'), path.join(nm, 'sample-pkg', 'docs-link'));
        const fileSymlinksSupported = canCreateFileSymlinks();
        if (fileSymlinksSupported) {
            fs.symlinkSync(path.join(outside, 'file-target.map'), path.join(nm, 'sample-pkg', 'linked.js.map'));
        }

        const snapshot = () => Object.keys(outsideFiles).map(name => [name, fs.readFileSync(path.join(outside, name)).toString('hex')]);
        const before = snapshot();

        const dry = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: true, includeUnused: true });
        expect(snapshot()).toEqual(before);
        const real = pruneAndroidNodeModules({ nodeModulesDir: nm, dryRun: false, includeUnused: true });
        expect(snapshot()).toEqual(before);

        expect(real.removedFiles).toBe(dry.removedFiles);
        expect(real.savedBytes).toBe(dry.savedBytes);
        expect(real.removedDuplicateWasms).toEqual([]);
        expect(real.removedUnusedPackages).toEqual([]);
        const expectedSymlinks = [
            path.join(nm, 'html2canvas'),
            path.join(nm, 'sample-pkg', 'linked-dir'),
            ...(fileSymlinksSupported ? [path.join(nm, 'sample-pkg', 'linked.js.map')] : []),
        ];
        expect(expectedSymlinks.map(linkPath => [path.relative(nm, linkPath), fs.lstatSync(linkPath).isSymbolicLink()]))
            .toEqual(expectedSymlinks.map(linkPath => [path.relative(nm, linkPath), true]));
    });
});
