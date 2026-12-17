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
const {
    ENTITY_DATE_ADDED_FILE,
    reconcileEntityDateAddedAsync,
    removeEntityDateAddedAsync,
} = await import('../../../src/entity-date-added.js');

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

describe('Lock-free read-first reconcileEntityDateAddedAsync', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-date-added-'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('skips locking when initialized and all IDs exist or are tombstoned, even if an active lock directory exists', async () => {
        await reconcileEntityDateAddedAsync(tempRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
            { id: 'Bob.png', fallback: 2_000 },
        ], 5_000);
        await removeEntityDateAddedAsync(tempRoot, 'characters', 'Bob.png', 6_000);

        // Hold a fresh lock directory so any attempt to acquire proper-lockfile would block/retry for seconds.
        const lockPath = path.join(tempRoot, `${ENTITY_DATE_ADDED_FILE}.lock`);
        fs.mkdirSync(lockPath);
        const startedAt = performance.now();
        const result = await reconcileEntityDateAddedAsync(tempRoot, 'characters', [
            { id: 'Alice.png', fallback: 9_000 },
            { id: 'Bob.png', fallback: 2_000 },
        ], 10_000);
        const elapsedMs = performance.now() - startedAt;

        expect(result.get('Alice.png')).toBe(1_000);
        expect(result.has('Bob.png')).toBe(false);
        expect(elapsedMs).toBeLessThan(200);
        expect(fs.existsSync(lockPath)).toBe(true);
        fs.rmSync(lockPath, { recursive: true, force: true });
    });

    test('acquires the lock and writes when an entity ID is missing', async () => {
        await reconcileEntityDateAddedAsync(tempRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 5_000);

        const dates = await reconcileEntityDateAddedAsync(tempRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
            { id: 'Carol.png', fallback: 3_000 },
        ], 8_000);

        expect(dates.get('Alice.png')).toBe(1_000);
        expect(dates.get('Carol.png')).toBe(8_000);
        const stored = JSON.parse(fs.readFileSync(path.join(tempRoot, ENTITY_DATE_ADDED_FILE), 'utf8'));
        expect(stored.characters.entries['Carol.png']).toBe(8_000);
    });
});
