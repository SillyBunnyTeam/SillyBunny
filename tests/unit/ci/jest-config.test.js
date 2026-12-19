import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = path.dirname(testsDirectory);
const config = JSON.parse(readFileSync(path.join(testsDirectory, 'jest.config.json'), 'utf8'));

const ROOTS = ['tests', 'src', 'public', 'scripts'];
const THIRD_PARTY = 'public/scripts/extensions/third-party/';
// Folders of `public/` that hold the user's data, which a test file in them must not be collected from.
const DATA_FOLDERS = ['chats', 'characters', 'User Avatars', 'backgrounds', 'groups', 'group chats', 'worlds', 'user', 'themes', 'OpenAI Settings', 'KoboldAI Settings', 'NovelAI Settings', 'TextGen Settings', 'instruct', 'context', 'movingUI', 'QuickReplies', 'assets', 'error'];

/** True when a path under the repository root matches one of the patterns, as Jest reads them. */
function ignoredBy(patterns, relativePath) {
    // On Windows, Jest turns the slashes of each pattern into backslashes. A path with forward slashes, matched against the
    // patterns as written, gives the same result.
    const root = repoRoot.split(path.sep).join('/');
    const absolute = `${root}/${relativePath}`;
    return patterns.some(pattern => new RegExp(pattern.replaceAll('<rootDir>', root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).test(absolute));
}

describe('tests/jest.config.json', () => {
    test('has the repository root as rootDir, so V8 coverage reaches the files outside tests/', () => {
        expect(config.rootDir).toBe('..');
        expect(path.resolve(testsDirectory, config.rootDir)).toBe(repoRoot);
    });

    test('collects from the four code folders, and they exist', () => {
        expect(config.roots).toEqual(ROOTS.map(folder => `<rootDir>/${folder}`));
        for (const folder of ROOTS) {
            expect(existsSync(path.join(repoRoot, folder))).toBe(true);
        }
    });

    test.each(['testPathIgnorePatterns', 'modulePathIgnorePatterns'])('%s skips third-party extensions and every folder of user data', key => {
        const patterns = config[key];
        expect(ignoredBy(patterns, `${THIRD_PARTY}some-extension/tests/a.test.js`)).toBe(true);
        for (const folder of DATA_FOLDERS) {
            expect([folder, ignoredBy(patterns, `public/${folder}/tests/a.test.js`)]).toEqual([folder, true]);
        }
    });

    test.each(['testPathIgnorePatterns', 'modulePathIgnorePatterns'])('%s leaves the code and test folders alone', key => {
        const patterns = config[key];
        for (const file of ['tests/a.test.js', 'src/endpoints/a.test.js', 'public/scripts/a.test.js', 'public/scripts/extensions/in-chat-agents/a.test.js', 'scripts/a.test.js', 'public/scripts/world-info.js']) {
            expect([file, ignoredBy(patterns, file)]).toEqual([file, false]);
        }
    });

    test('also ignores node_modules when collecting tests', () => {
        expect(ignoredBy(config.testPathIgnorePatterns, 'tests/node_modules/pkg/a.test.js')).toBe(true);
    });

    test('collects test files of the tests folder only, by their .test or .spec name', () => {
        expect(config.testMatch).toEqual(['**/tests/**/?(*.)+(spec|test).[jt]s?(x)']);
    });
});
