import { afterEach, describe, expect, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomically } from '../../../scripts/art/lib/atomic-write.js';
import { nativeTmpDir } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('scripts/art/lib/atomic-write.js and default error page parity', () => {
    const createdDirs = [];

    afterEach(() => {
        while (createdDirs.length > 0) {
            rmSync(createdDirs.pop(), { recursive: true, force: true });
        }
    });

    function makeTempDir(prefix) {
        const dir = mkdtempSync(path.join(nativeTmpDir(), prefix));
        createdDirs.push(dir);
        return dir;
    }

    test('writeAtomically creates parent folders, replaces targets, and leaves no temp files', () => {
        const dir = makeTempDir('sb-art-atomic-');
        const target = path.join(dir, 'sub', 'asset.json');

        writeAtomically(target, '{"v":1}\n');
        expect(readFileSync(target, 'utf8')).toBe('{"v":1}\n');

        writeAtomically(target, Buffer.from('{"v":2}\n'));
        expect(readFileSync(target, 'utf8')).toBe('{"v":2}\n');
        expect(readdirSync(path.join(dir, 'sub'))).toEqual(['asset.json']);
    });

    test('writeAtomically cleans up its unique temporary file on rename and write errors', () => {
        const dir = makeTempDir('sb-art-atomic-err-');
        const directoryTarget = path.join(dir, 'existing-dir');
        mkdirSync(directoryTarget);

        expect(() => writeAtomically(directoryTarget, 'payload')).toThrow();
        expect(readdirSync(dir)).toEqual(['existing-dir']);

        expect(() => writeAtomically(path.join(dir, 'bad.bin'), null)).toThrow();
        expect(readdirSync(dir)).toEqual(['existing-dir']);
    });

    test('commands.js and managed.js share atomic-write.js without duplicating writeAtomically', () => {
        const commandsSource = readFileSync(path.join(repoRoot, 'scripts', 'art', 'lib', 'commands.js'), 'utf8');
        const managedSource = readFileSync(path.join(repoRoot, 'scripts', 'art', 'lib', 'managed.js'), 'utf8');

        expect(commandsSource).toContain('from \'./atomic-write.js\'');
        expect(managedSource).toContain('from \'./atomic-write.js\'');
        expect(commandsSource).not.toMatch(/function writeAtomically\s*\(/);
        expect(managedSource).not.toMatch(/function writeAtomically\s*\(/);
    });

    test('default/public/error/url-not-found.html matches default/content/errors/url-not-found.html casing', () => {
        const publicError = readFileSync(path.join(repoRoot, 'default', 'public', 'error', 'url-not-found.html'), 'utf8');
        const contentError = readFileSync(path.join(repoRoot, 'default', 'content', 'errors', 'url-not-found.html'), 'utf8');

        expect(publicError).toContain('<title>Not Found</title>');
        expect(publicError).toContain('<h1>Not Found</h1>');
        expect(contentError).toContain('<title>Not Found</title>');
        expect(contentError).toContain('<h1>Not Found</h1>');
    });
});
