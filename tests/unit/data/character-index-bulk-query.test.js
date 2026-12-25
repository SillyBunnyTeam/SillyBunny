/* global globalThis */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;
const { CharacterIndex } = await import('../../../src/character-index.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

describe('CharacterIndex bulk query and 200-row batching', () => {
    let tempRoot;
    let index;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-index-'));
        globalThis.DATA_ROOT = tempRoot;
        index = new CharacterIndex({ enabled: true });
    });

    afterEach(() => {
        index.close();
        jest.restoreAllMocks();
        globalThis.DATA_ROOT = defaultDataRoot;
        removeTempDir(tempRoot);
    });

    test('setMany stores >450 rows in 200-row batches, skips NUL payloads, and getDirectoryEntries loads all in one query', () => {
        const firstDir = path.join(tempRoot, 'user-a', 'characters');
        const secondDir = path.join(tempRoot, 'user-b', 'characters');
        fs.mkdirSync(firstDir, { recursive: true });
        fs.mkdirSync(secondDir, { recursive: true });

        const totalRows = 455;
        const entries = [];
        for (let i = 0; i < totalRows; i++) {
            const fileName = `Card_${String(i).padStart(4, '0')}.png`;
            const filePath = path.join(firstDir, fileName);
            entries.push({
                filePath,
                fileStat: { size: 1000 + i, mtimeMs: 1700000000000 + i },
                data: i === 250 ? 'contains\0nul' : JSON.stringify({ name: `Card ${i}` }),
            });
        }
        // Add a card in another directory to verify directory isolation.
        entries.push({
            filePath: path.join(secondDir, 'Other.png'),
            fileStat: { size: 512, mtimeMs: 1700000009999 },
            data: JSON.stringify({ name: 'Other' }),
        });

        index.setMany(entries);

        const firstDirEntries = index.getDirectoryEntries(firstDir);
        expect(firstDirEntries.size).toBe(totalRows - 1);
        expect(firstDirEntries.has('Card_0250.png')).toBe(false);
        expect(firstDirEntries.get('Card_0000.png')).toEqual({
            size: 1000,
            mtimeMs: 1700000000000,
            data: JSON.stringify({ name: 'Card 0' }),
        });
        expect(firstDirEntries.get('Card_0454.png')).toEqual({
            size: 1454,
            mtimeMs: 1700000000454,
            data: JSON.stringify({ name: 'Card 454' }),
        });

        const secondDirEntries = index.getDirectoryEntries(secondDir);
        expect(secondDirEntries.size).toBe(1);
        expect(secondDirEntries.get('Other.png')?.data).toBe(JSON.stringify({ name: 'Other' }));

        // Verify persistence after reopening the database file.
        index.close();
        const reopened = new CharacterIndex({ enabled: true });
        try {
            expect(reopened.getDirectoryEntries(firstDir).size).toBe(totalRows - 1);
        } finally {
            reopened.close();
        }
    });

    test('getDirectoryEntries returns an empty map when index is disabled', () => {
        const disabled = new CharacterIndex({ enabled: false });
        expect(disabled.getDirectoryEntries(path.join(tempRoot, 'characters'))).toEqual(new Map());
    });
});
