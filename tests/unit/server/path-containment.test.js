import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { areSameCanonicalPath, hasPathSeparator, isPathInside, realpathSyncWithFallback } from '../../../src/path-containment.js';
import { createDirectoryLink, nativeTmpDir } from '../../support/util/platform-capabilities.js';

describe('path containment', () => {
    const parentPath = path.resolve(os.tmpdir(), 'sillybunny-path-containment', 'parent');

    test('accepts normalized descendants, including dot-prefixed names', () => {
        expect(isPathInside(parentPath, path.join(parentPath, 'nested', 'file.txt'))).toBe(true);
        expect(isPathInside(parentPath, path.join(parentPath, '..cache', 'file.txt'))).toBe(true);
        expect(isPathInside(parentPath, path.resolve(parentPath, 'nested', '..', 'file.txt'))).toBe(true);
    });

    test('rejects traversal, sibling paths, and parent-prefix collisions', () => {
        expect(isPathInside(parentPath, path.resolve(parentPath, '..', 'sibling', 'file.txt'))).toBe(false);
        expect(isPathInside(parentPath, `${parentPath}-backup`)).toBe(false);
        expect(isPathInside(parentPath, path.dirname(parentPath))).toBe(false);
    });

    test('requires callers to explicitly allow the parent path itself', () => {
        expect(isPathInside(parentPath, parentPath)).toBe(false);
        expect(isPathInside(parentPath, parentPath, { allowEqual: true })).toBe(true);
    });
});

describe('hasPathSeparator', () => {
    test.each([
        ['a/b', 'linux', true],
        ['a/b', 'win32', true],
        ['a\\b', 'linux', false],
        ['a\\b', 'darwin', false],
        ['a\\b', 'win32', true],
        ['\\', 'win32', true],
        ['\\', 'linux', false],
        ['..\\..\\x', 'win32', true],
        ['..\\..\\x', 'linux', false],
        ['plain', 'win32', false],
    ])('%j on %s is %s', (name, platform, expected) => {
        expect(hasPathSeparator(name, platform)).toBe(expected);
    });
});

describe('canonical path comparison', () => {
    const tempDirectories = [];

    afterEach(() => {
        jest.restoreAllMocks();
        for (const directory of tempDirectories.splice(0)) {
            fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
        }
    });

    function makeLinkedPair() {
        const tempRoot = fs.mkdtempSync(path.join(nativeTmpDir(), 'sillybunny-canonical-path-'));
        tempDirectories.push(tempRoot);
        const realBase = path.join(tempRoot, 'real');
        const linkedBase = path.join(tempRoot, 'linked');
        fs.mkdirSync(path.join(realBase, 'plugins'), { recursive: true });
        fs.mkdirSync(path.join(tempRoot, 'other'));
        createDirectoryLink(realBase, linkedBase);
        return { tempRoot, realPlugins: path.join(realBase, 'plugins'), linkedPlugins: path.join(linkedBase, 'plugins') };
    }

    function failNativeRealpath(code) {
        return jest.spyOn(fs.realpathSync, 'native').mockImplementation(() => {
            throw Object.assign(new Error(`${code}: native realpath failed`), { code });
        });
    }

    describe('realpathSyncWithFallback', () => {
        test('returns the native spelling when native realpath works', () => {
            const { tempRoot } = makeLinkedPair();
            expect(realpathSyncWithFallback(tempRoot)).toBe(fs.realpathSync.native(tempRoot));
        });

        test('falls back to the JS realpath when native realpath fails with EISDIR', () => {
            const { tempRoot, linkedPlugins, realPlugins } = makeLinkedPair();
            const native = failNativeRealpath('EISDIR');

            expect(realpathSyncWithFallback(linkedPlugins)).toBe(fs.realpathSync(realPlugins));
            expect(realpathSyncWithFallback(tempRoot)).toBe(fs.realpathSync(tempRoot));
            expect(native).toHaveBeenCalled();
        });

        test.each(['ENOENT', 'ENOTDIR'])('rethrows %s from native realpath instead of retrying with the JS walk', (code) => {
            // The path exists, so a retry with the JS walk would succeed and the test would fail.
            const { tempRoot } = makeLinkedPair();
            failNativeRealpath(code);

            expect(() => realpathSyncWithFallback(tempRoot)).toThrow(expect.objectContaining({ code }));
        });

        test('uses the JS realpath when the runtime has no native realpath', () => {
            const { tempRoot } = makeLinkedPair();
            const native = fs.realpathSync.native;
            Object.defineProperty(fs.realpathSync, 'native', { value: undefined, configurable: true, writable: true });
            try {
                expect(realpathSyncWithFallback(tempRoot)).toBe(fs.realpathSync(tempRoot));
            } finally {
                Object.defineProperty(fs.realpathSync, 'native', { value: native, configurable: true, writable: true });
            }
        });
    });

    describe('areSameCanonicalPath', () => {
        test('treats a symlinked parent and its target as the same path', () => {
            const { realPlugins, linkedPlugins, tempRoot } = makeLinkedPair();

            expect(areSameCanonicalPath(linkedPlugins, realPlugins)).toBe(true);
            expect(areSameCanonicalPath(`  ${linkedPlugins}\n`, realPlugins)).toBe(true);
            expect(areSameCanonicalPath(linkedPlugins, path.join(tempRoot, 'other'))).toBe(false);
        });

        test('keeps comparing aliases when native realpath fails with EISDIR', () => {
            const { realPlugins, linkedPlugins, tempRoot } = makeLinkedPair();
            failNativeRealpath('EISDIR');

            expect(areSameCanonicalPath(linkedPlugins, realPlugins)).toBe(true);
            expect(areSameCanonicalPath(linkedPlugins, path.join(tempRoot, 'other'))).toBe(false);
        });

        test('compares a path that does not exist by its resolved spelling', () => {
            const missing = path.join(nativeTmpDir(), 'sillybunny-canonical-missing', 'plugin');

            expect(areSameCanonicalPath(missing, path.join(missing, '..', 'plugin'))).toBe(true);
            expect(areSameCanonicalPath(missing, `${missing}-other`)).toBe(false);
        });

        test('rejects empty and non-string input', () => {
            const { realPlugins } = makeLinkedPair();

            expect(areSameCanonicalPath('', realPlugins)).toBe(false);
            expect(areSameCanonicalPath(realPlugins, undefined)).toBe(false);
            expect(areSameCanonicalPath(null, null)).toBe(false);
        });
    });
});
