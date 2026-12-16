import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSidecarJsonStore } from '../src/sidecar-json-store.js';

const FILE_NAME = 'sidecar-test.json';
const LABEL = 'sidecar test metadata';
const tempDirectories = [];

function createStore() {
    return { version: 1, values: {} };
}

function normalizeStore(value) {
    if (!value || typeof value !== 'object' || value.version !== 1) {
        throw new Error('Unsupported sidecar test format.');
    }

    return { version: 1, values: { ...(value.values ?? {}) } };
}

function createTestStore(overrides = {}) {
    return createSidecarJsonStore({ fileName: FILE_NAME, label: LABEL, createEmpty: createStore, normalize: normalizeStore, ...overrides });
}

function createUserRoot() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-sidecar-store-'));
    tempDirectories.push(directory);
    return directory;
}

afterEach(() => {
    jest.restoreAllMocks();
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('sidecar JSON store', () => {
    test('reads an empty store and does not create the file', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();

        expect(sidecar.read(userRoot).store).toEqual(createStore());
        expect(fs.existsSync(path.join(userRoot, FILE_NAME))).toBe(false);
    });

    test('an update writes the store as indented JSON and a later read returns it', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();

        const result = await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
            return 'done';
        });

        expect(result).toBe('done');
        expect(fs.readFileSync(path.join(userRoot, FILE_NAME), 'utf8')).toBe(`${JSON.stringify({ version: 1, values: { alpha: 1 } }, null, 4)}\n`);
        expect(sidecar.read(userRoot).store.values).toEqual({ alpha: 1 });
    });

    test('an update that changes nothing does not write', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);

        await sidecar.updateAsync(userRoot, () => undefined);
        expect(fs.existsSync(filePath)).toBe(false);

        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        const before = fs.statSync(filePath, { bigint: true });
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        const after = fs.statSync(filePath, { bigint: true });

        expect(after.ino).toBe(before.ino);
        expect(after.mtimeNs).toBe(before.mtimeNs);
    });

    test('concurrent updates keep callers in order', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();

        await Promise.all(['a', 'b', 'c', 'd'].map(name => sidecar.updateAsync(userRoot, (store) => {
            store.values[name] = Object.keys(store.values).length;
        })));

        expect(sidecar.read(userRoot).store.values).toEqual({ a: 0, b: 1, c: 2, d: 3 });
    });

    test('withLockAsync runs its callback under the lock and returns the result', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();

        const result = await sidecar.withLockAsync(userRoot, async () => {
            expect(fs.existsSync(path.join(userRoot, `${FILE_NAME}.lock`))).toBe(true);
            return 'held';
        });

        expect(result).toBe('held');
        expect(fs.existsSync(path.join(userRoot, `${FILE_NAME}.lock`))).toBe(false);
    });

    test('two stores in one directory lock at the same time without error', async () => {
        const userRoot = createUserRoot();
        const first = createTestStore();
        const second = createTestStore({ fileName: 'sidecar-other.json' });

        await first.withLockAsync(userRoot, () => second.withLockAsync(userRoot, () => undefined));
        await first.withLockAsync(userRoot, () => second.updateAsync(userRoot, (other) => {
            other.values.beta = 2;
        }));
        await first.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });

        expect(first.read(userRoot).store.values).toEqual({ alpha: 1 });
        expect(second.read(userRoot).store.values).toEqual({ beta: 2 });
    });

    test('serves a warm read from the cache and notices a file that changed', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });

        const readFileSpy = jest.spyOn(fs, 'readFileSync');
        expect(sidecar.read(userRoot).store.values).toEqual({ alpha: 1 });
        expect(sidecar.readCachedIfExists(userRoot)?.values).toEqual({ alpha: 1 });
        expect(readFileSpy).not.toHaveBeenCalled();

        fs.writeFileSync(filePath, JSON.stringify({ version: 1, values: { alpha: 1, gamma: 3 } }));

        expect(sidecar.read(userRoot).store.values).toEqual({ alpha: 1, gamma: 3 });
    });

    test('a store that the caller changes does not change the cache', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });

        sidecar.read(userRoot).store.values.alpha = 99;

        expect(sidecar.read(userRoot).store.values.alpha).toBe(1);
    });

    test('the cache forgets its oldest file after 64 files', async () => {
        const sidecar = createTestStore();
        const userRoots = Array.from({ length: 65 }, () => createUserRoot());
        for (const userRoot of userRoots) {
            await sidecar.updateAsync(userRoot, (store) => {
                store.values.alpha = 1;
            });
        }

        const readFileSpy = jest.spyOn(fs, 'readFileSync');
        sidecar.read(userRoots[64]);
        expect(readFileSpy).not.toHaveBeenCalled();
        sidecar.read(userRoots[0]);
        expect(readFileSpy).toHaveBeenCalledTimes(1);
    });

    test('clearCache makes the next read go to the file', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        sidecar.clearCache();

        const readFileSpy = jest.spyOn(fs, 'readFileSync');
        sidecar.read(userRoot);

        expect(readFileSpy).toHaveBeenCalledTimes(1);
    });

    test('readCachedIfExists returns null for a missing or an invalid file and never moves it', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);

        expect(sidecar.readCachedIfExists(userRoot)).toBeNull();
        fs.writeFileSync(filePath, '{not json');

        expect(sidecar.readCachedIfExists(userRoot)).toBeNull();
        expect(fs.readFileSync(filePath, 'utf8')).toBe('{not json');
    });

    test('moves a corrupt file aside, reports it with the label and starts from an empty store', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        fs.writeFileSync(filePath, '{not json');

        const { store } = sidecar.read(userRoot);

        const corruptFiles = fs.readdirSync(userRoot).filter(name => name.startsWith(`${FILE_NAME}.corrupt-`));
        expect(store).toEqual(createStore());
        expect(corruptFiles).toHaveLength(1);
        expect(fs.readFileSync(path.join(userRoot, corruptFiles[0]), 'utf8')).toBe('{not json');
        expect(fs.existsSync(filePath)).toBe(false);
        expect(errorSpy.mock.calls[0][0]).toBe(`Could not read ${LABEL} at ${filePath}. The corrupt file was moved to ${path.join(userRoot, corruptFiles[0])}.`);
    });

    test('a file of an unsupported format is treated as corrupt', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        fs.writeFileSync(path.join(userRoot, FILE_NAME), JSON.stringify({ version: 2 }));

        expect(sidecar.read(userRoot).store).toEqual(createStore());
        expect(fs.readdirSync(userRoot).some(name => name.startsWith(`${FILE_NAME}.corrupt-`))).toBe(true);
    });

    test('throws, with the cause, when the corrupt file cannot be moved', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        fs.writeFileSync(filePath, '{not json');
        const renameError = new Error('rename refused');
        jest.spyOn(fs, 'renameSync').mockImplementation(() => {
            throw renameError;
        });

        const thrown = (() => {
            try {
                return sidecar.read(userRoot);
            } catch (error) {
                return error;
            }
        })();

        expect(thrown.message).toBe(`Could not preserve corrupt ${LABEL} at ${filePath}.`);
        expect(thrown.cause).toBe(renameError);
    });

    test('an update of a purged user fails and does not make the user root again', async () => {
        const userRoot = path.join(createUserRoot(), 'purged-user');
        const sidecar = createTestStore();

        expect(() => sidecar.update(userRoot, (store) => {
            store.values.alpha = 1;
        })).toThrow(expect.objectContaining({ code: 'ENOENT' }));
        await expect(sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        })).rejects.toMatchObject({ code: 'ENOENT' });
        expect(fs.existsSync(userRoot)).toBe(false);
    });

    test('refuses a missing user root and names the label', () => {
        const sidecar = createTestStore();

        expect(() => sidecar.read('')).toThrow(new TypeError(`A user root is required for ${LABEL}.`));
        expect(() => sidecar.readCachedIfExists(undefined)).toThrow(new TypeError(`A user root is required for ${LABEL}.`));
    });

    test('replaceAsync writes the built store even when it equals the file', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        // Backdate the file and read 64-bit stats so both an atomic rename and a Windows in-place fallback write are observable without NTFS inode float rounding.
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(filePath, past, past);
        const before = fs.statSync(filePath, { bigint: true });

        await sidecar.replaceAsync(userRoot, current => current);

        const after = fs.statSync(filePath, { bigint: true });
        expect(after.ino !== before.ino || after.mtimeNs > before.mtimeNs).toBe(true);
        expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).values).toEqual({ alpha: 1 });
    });

    test('replaceAsync refreshes the cache with the store it wrote', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });

        await sidecar.replaceAsync(userRoot, current => ({ ...current, values: { ...current.values, beta: 2 } }));
        const readFileSpy = jest.spyOn(fs, 'readFileSync');

        expect(sidecar.read(userRoot).store.values).toEqual({ alpha: 1, beta: 2 });
        expect(readFileSpy).not.toHaveBeenCalled();
    });

    test('a durable store syncs the file it wrote and a plain store does not', async () => {
        const userRoot = createUserRoot();
        const filePath = path.join(userRoot, FILE_NAME);
        const openSpy = jest.spyOn(fs, 'openSync');
        const countSyncOpens = () => openSpy.mock.calls.filter(([target, flags]) => target === filePath && flags === 'r+').length;

        await createTestStore().updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        expect(countSyncOpens()).toBe(0);

        await createTestStore({ durable: true }).updateAsync(userRoot, (store) => {
            store.values.beta = 2;
        });
        expect(countSyncOpens()).toBeGreaterThanOrEqual(1);
    });

    test.each(['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE'])('transient %s read error rethrows without quarantining the sidecar file', async (code) => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        await sidecar.updateAsync(userRoot, (store) => {
            store.values.alpha = 1;
        });
        sidecar.clearCache();

        const transientError = Object.assign(new Error(`Transient ${code}`), { code });
        const realReadFileSync = fs.readFileSync.bind(fs);
        jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
            if (path.resolve(String(target)) === path.resolve(filePath)) {
                throw transientError;
            }
            return realReadFileSync(target, ...rest);
        });

        expect(() => sidecar.read(userRoot)).toThrow(transientError);
        expect(fs.existsSync(filePath)).toBe(true);
        expect(fs.readdirSync(userRoot).filter(name => name.startsWith(`${FILE_NAME}.corrupt-`))).toEqual([]);
    });

    test('quarantine holds the store lock and skips moving the file if it is valid when re-read under lock', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        const lockPath = path.join(userRoot, `${FILE_NAME}.lock`);
        fs.writeFileSync(filePath, JSON.stringify({ version: 1, values: { recovered: 7 } }), 'utf8');

        const realReadFileSync = fs.readFileSync.bind(fs);
        let calls = 0;
        let sawLockOnRecheck = false;
        jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
            if (path.resolve(String(target)) === path.resolve(filePath)) {
                calls += 1;
                if (calls === 1) {
                    return '{truncated';
                }
                sawLockOnRecheck = fs.existsSync(lockPath);
            }
            return realReadFileSync(target, ...rest);
        });

        const { store } = sidecar.read(userRoot);

        expect(calls).toBe(2);
        expect(sawLockOnRecheck).toBe(true);
        expect(store.values).toEqual({ recovered: 7 });
        expect(fs.existsSync(filePath)).toBe(true);
        expect(fs.existsSync(lockPath)).toBe(false);
        expect(fs.readdirSync(userRoot).filter(name => name.startsWith(`${FILE_NAME}.corrupt-`))).toEqual([]);
    });

    test('quarantine rename runs while holding the store lock and releases it afterward', () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        const lockPath = path.join(userRoot, `${FILE_NAME}.lock`);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        fs.writeFileSync(filePath, '{still corrupt', 'utf8');

        const realRenameSync = fs.renameSync.bind(fs);
        let sawLockDuringRename = false;
        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (path.resolve(String(from)) === path.resolve(filePath)) {
                sawLockDuringRename = fs.existsSync(lockPath);
            }
            return realRenameSync(from, to);
        });

        expect(sidecar.read(userRoot).store).toEqual(createStore());
        expect(sawLockDuringRename).toBe(true);
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    test('an unlocked read does not quarantine while an in-process async lock is held', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        fs.writeFileSync(filePath, '{transient partial write', 'utf8');

        let signalHeld;
        const held = new Promise(resolve => {
            signalHeld = resolve;
        });
        let releaseWriter;
        const writerDone = sidecar.withLockAsync(userRoot, () => new Promise(resolve => {
            releaseWriter = resolve;
            signalHeld();
        }));
        await held;

        try {
            expect(() => sidecar.read(userRoot)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(fs.existsSync(filePath)).toBe(true);
            expect(fs.readdirSync(userRoot).filter(name => name.startsWith(`${FILE_NAME}.corrupt-`))).toEqual([]);
        } finally {
            releaseWriter();
            await writerDone;
        }
    });

    test('updateAsync quarantines a genuinely corrupt file under its held async lock', async () => {
        const userRoot = createUserRoot();
        const sidecar = createTestStore();
        const filePath = path.join(userRoot, FILE_NAME);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        fs.writeFileSync(filePath, '{corrupt', 'utf8');

        await sidecar.updateAsync(userRoot, (store) => {
            store.values.fresh = 42;
        });

        expect(fs.readdirSync(userRoot).filter(name => name.startsWith(`${FILE_NAME}.corrupt-`))).toHaveLength(1);
        expect(sidecar.read(userRoot).store.values).toEqual({ fresh: 42 });
    });
});
