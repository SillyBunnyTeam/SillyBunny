import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    createEntityDateAddedAsync,
    ENTITY_DATE_ADDED_FILE,
    ensureEntityDateAddedAsync,
    importEntityDateAdded,
    prepareEntityDateAddedMoveAsync,
    reconcileEntityDateAddedAsync,
    removeEntityDateAddedAsync,
} from '../../../src/entity-date-added.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';

const tempDirectories = [];

function createUserRoot() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-date-added-'));
    tempDirectories.push(directory);
    return directory;
}

afterEach(() => {
    jest.restoreAllMocks();
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('entity date added metadata', () => {
    test('migrates filesystem timestamps once and preserves them across later saves', async () => {
        const userRoot = createUserRoot();
        const migrated = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 5_000);

        expect(migrated.get('Alice.png')).toBe(1_000);
        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 9_000, 10_000)).toBe(1_000);
        expect((await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 12_000 },
        ], 15_000)).get('Alice.png')).toBe(1_000);
    });

    test('uses discovery time for files first seen after migration', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 5_000);

        const dates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 6_000 },
            { id: 'Bob.png', fallback: 2_000 },
        ], 7_000);

        expect(dates.get('Alice.png')).toBe(1_000);
        expect(dates.get('Bob.png')).toBe(7_000);
    });

    test('preserves timestamps across renames and resets them after deletion', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 5_000);

        expect(await prepareEntityDateAddedMoveAsync(userRoot, 'characters', 'Alice.png', 'Alicia.png', 6_000, 7_000)).toBe(1_000);
        await removeEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 7_000);
        expect((await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alicia.png', fallback: 8_000 },
        ], 9_000)).get('Alicia.png')).toBe(1_000);

        await removeEntityDateAddedAsync(userRoot, 'characters', 'Alicia.png');
        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alicia.png', 10_000, 11_000)).toBe(11_000);
    });

    test('tracks character and group dates independently', async () => {
        const userRoot = createUserRoot();

        await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Shared', fallback: 1_000 }], 3_000);
        await reconcileEntityDateAddedAsync(userRoot, 'groups', [{ id: 'Shared', fallback: 2_000 }], 4_000);

        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Shared', 5_000, 6_000)).toBe(1_000);
        expect(await ensureEntityDateAddedAsync(userRoot, 'groups', 'Shared', 7_000, 8_000)).toBe(2_000);
    });

    test('retains unseen identities until an explicit lifecycle deletion', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 1_000 }], 2_000);

        await reconcileEntityDateAddedAsync(userRoot, 'characters', [], 3_000);

        expect(await ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 4_000, 5_000)).toBe(1_000);
    });

    test('does not resurrect a deleted identity from a stale directory snapshot', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 1_000 }], 2_000);

        await removeEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 3_000);
        const staleDates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 4_000);

        expect(staleDates.has('Alice.png')).toBe(false);
        expect(await createEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 5_000)).toBe(5_000);
    });

    test('merges imported metadata without dropping concurrent local entries', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Local.png', fallback: 1_000 }], 2_000);

        await importEntityDateAdded(userRoot, {
            version: 1,
            characters: {
                initialized: true,
                entries: { 'Imported.png': 3_000 },
                deleted: {},
            },
            groups: {
                initialized: false,
                entries: {},
                deleted: {},
            },
        });

        const dates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Local.png', fallback: 4_000 },
            { id: 'Imported.png', fallback: 5_000 },
        ], 6_000);
        expect(dates.get('Local.png')).toBe(1_000);
        expect(dates.get('Imported.png')).toBe(3_000);
    });

    test('keeps imported metadata when an async update of the same user is in flight', async () => {
        const userRoot = createUserRoot();
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Local.png', fallback: 1_000 }], 2_000);
        let markHeld;
        const held = new Promise((resolve) => {
            markHeld = resolve;
        });
        let endUpdate;
        const inFlight = withSidecarLockAsync(ENTITY_DATE_ADDED_FILE, userRoot, () => new Promise((resolve) => {
            endUpdate = resolve;
            markHeld();
        }));
        await held;

        const importing = (async () => importEntityDateAdded(userRoot, {
            version: 1,
            characters: { initialized: true, entries: { 'Imported.png': 3_000 }, deleted: {} },
            groups: { initialized: false, entries: {}, deleted: {} },
        }))();
        const outcome = importing.then(() => null, error => error);
        endUpdate();
        await inFlight;

        expect(await outcome).toBeNull();
        const dates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Local.png', fallback: 4_000 },
            { id: 'Imported.png', fallback: 5_000 },
        ], 6_000);
        expect(dates.get('Local.png')).toBe(1_000);
        expect(dates.get('Imported.png')).toBe(3_000);
    });

    test('recovers a stale interprocess lock', async () => {
        const userRoot = createUserRoot();
        const lockPath = path.join(userRoot, `${ENTITY_DATE_ADDED_FILE}.lock`);
        fs.mkdirSync(lockPath);
        const staleTime = new Date(Date.now() - 60_000);
        fs.utimesSync(lockPath, staleTime, staleTime);

        expect(await createEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 1_000)).toBe(1_000);
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    test('serializes updates from separate processes', async () => {
        const userRoot = createUserRoot();
        const moduleUrl = new URL('../../../src/entity-date-added.js', import.meta.url).href;
        await reconcileEntityDateAddedAsync(userRoot, 'characters', [], 1_000);

        await Promise.all([
            runChild(`import { ensureEntityDateAddedAsync } from ${JSON.stringify(moduleUrl)}; await ensureEntityDateAddedAsync(${JSON.stringify(userRoot)}, 'characters', 'Alice.png', 2_000, 2_000);`),
            runChild(`import { ensureEntityDateAddedAsync } from ${JSON.stringify(moduleUrl)}; await ensureEntityDateAddedAsync(${JSON.stringify(userRoot)}, 'characters', 'Bob.png', 3_000, 3_000);`),
        ]);

        const dates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 4_000 },
            { id: 'Bob.png', fallback: 5_000 },
        ], 6_000);
        expect(dates.get('Alice.png')).toBe(2_000);
        expect(dates.get('Bob.png')).toBe(3_000);
    });

    test('backs up corrupt metadata before rebuilding it', async () => {
        const userRoot = createUserRoot();
        fs.writeFileSync(path.join(userRoot, ENTITY_DATE_ADDED_FILE), '{not json');
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const dates = await reconcileEntityDateAddedAsync(userRoot, 'characters', [
            { id: 'Alice.png', fallback: 1_000 },
        ], 2_000);

        expect(dates.get('Alice.png')).toBe(1_000);
        expect(fs.readdirSync(userRoot).some(file => file.startsWith(`${ENTITY_DATE_ADDED_FILE}.corrupt-`))).toBe(true);
        expect(() => JSON.parse(fs.readFileSync(path.join(userRoot, ENTITY_DATE_ADDED_FILE), 'utf8'))).not.toThrow();
    });

    test('reconcileEntityDateAddedAsync validates userRoot and entityType before creating directories or locking', async () => {
        const missingRoot = path.join(createUserRoot(), 'never-created');
        await expect(reconcileEntityDateAddedAsync('', 'characters', [])).rejects.toThrow(TypeError);
        await expect(reconcileEntityDateAddedAsync(missingRoot, 'unknown', [])).rejects.toThrow(TypeError);
        expect(fs.existsSync(missingRoot)).toBe(false);
    });

    test('ensureEntityDateAddedAsync and reconcileEntityDateAddedAsync serialize behind in-flight async mutations', async () => {
        const userRoot = createUserRoot();
        await createEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 1_000);

        const removePending = removeEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 2_000);
        const ensurePending = ensureEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 3_000, 3_000);
        const [, ensured] = await Promise.all([removePending, ensurePending]);
        expect(ensured).toBe(3_000);

        const overwritePending = createEntityDateAddedAsync(userRoot, 'characters', 'Alice.png', 4_000);
        const reconcilePending = reconcileEntityDateAddedAsync(userRoot, 'characters', [{ id: 'Alice.png', fallback: 5_000 }], 5_000);
        const [, reconciled] = await Promise.all([overwritePending, reconcilePending]);
        expect(reconciled.get('Alice.png')).toBe(4_000);
    });
});

function runChild(script) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
            stdio: ['ignore', 'ignore', 'pipe'],
        });
        let errorOutput = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', chunk => errorOutput += chunk);
        child.on('error', reject);
        child.on('exit', code => code === 0 ? resolve() : reject(new Error(errorOutput || `Child exited with code ${code}.`)));
    });
}
