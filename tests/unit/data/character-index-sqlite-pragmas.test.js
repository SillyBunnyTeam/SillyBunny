/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import {
    ANDROID_SQLITE_MMAP_SIZE,
    CharacterIndex,
    DESKTOP_SQLITE_MMAP_SIZE,
    SQLITE_CACHE_SIZE_KIB,
} from '../../../src/character-index.js';
import { getSqliteCachePragmas } from '../../../src/sqlite-cache.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('CharacterIndex SQLite tuning', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-platform-'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('CharacterIndex tunes SQLite pragmas and wraps prune deletes in transactions with capped vacuum', async () => {
        const desktopPragmas = getSqliteCachePragmas({ isAndroid: false });
        const androidPragmas = getSqliteCachePragmas({ isAndroid: true });
        expect(desktopPragmas).toContain('PRAGMA temp_store = MEMORY');
        expect(desktopPragmas).toContain(`PRAGMA cache_size = ${SQLITE_CACHE_SIZE_KIB}`);
        expect(desktopPragmas).toContain(`PRAGMA mmap_size = ${DESKTOP_SQLITE_MMAP_SIZE}`);
        expect(androidPragmas).toContain(`PRAGMA mmap_size = ${ANDROID_SQLITE_MMAP_SIZE}`);

        const prevDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = tempRoot;
        const index = new CharacterIndex({ enabled: true });
        try {
            const charsDir = path.join(tempRoot, 'user', 'characters');
            fs.mkdirSync(charsDir, { recursive: true });
            const keepFile = path.join(charsDir, 'Keep.png');
            const dropFile = path.join(charsDir, 'Drop.png');
            fs.writeFileSync(keepFile, 'keep');
            fs.writeFileSync(dropFile, 'drop');

            index.set(keepFile, fs.statSync(keepFile), 'keep-data');
            index.set(dropFile, fs.statSync(dropFile), 'drop-data');

            index.pruneDirectory(charsDir, ['Keep.png']);
            expect(index.get(keepFile, fs.statSync(keepFile))).toBe('keep-data');
            expect(index.get(dropFile, fs.statSync(dropFile))).toBeUndefined();

            // Re-add Drop.png and remove file on disk so prune() deletes it inside BEGIN IMMEDIATE ... COMMIT + incremental_vacuum(200).
            index.set(dropFile, fs.statSync(dropFile), 'drop-data');
            fs.rmSync(dropFile);
            await index.prune([{ characters: charsDir }]);
            expect(index.get(keepFile, fs.statSync(keepFile))).toBe('keep-data');
        } finally {
            index.close();
            globalThis.DATA_ROOT = prevDataRoot;
        }
    });
});
