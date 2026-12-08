/* global Atomics */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { isFileLockHeld, lockFileAsync, lockFileSync } from '../src/file-lock.js';

const lockfile = createRequire(import.meta.url)('proper-lockfile');

const tempDirectories = [];

function createDirectory() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-file-lock-'));
    tempDirectories.push(directory);
    return directory;
}

function lockOptionsFor(directory, name, overrides = {}) {
    const lockPath = path.join(directory, `${name}.lock`);
    return {
        filePath: path.join(directory, name),
        lockPath,
        directory,
        queueKey: path.resolve(lockPath),
        stale: 30_000,
        update: 10_000,
        ...overrides,
    };
}

afterEach(() => {
    jest.restoreAllMocks();
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('lockFileAsync', () => {
    test('callers get the lock in the order they asked for it', async () => {
        const directory = path.join(createDirectory(), 'not-made-yet');
        const options = lockOptionsFor(directory, 'store.json');
        const order = [];
        const holdTimesMs = [30, 0, 15, 0, 5];

        await Promise.all(holdTimesMs.map(async (holdMs, index) => {
            const release = await lockFileAsync(options);
            try {
                order.push(`enter-${index}`);
                await new Promise(resolve => setTimeout(resolve, holdMs));
                order.push(`exit-${index}`);
            } finally {
                await release();
            }
        }));

        expect(order).toEqual(holdTimesMs.flatMap((_, index) => [`enter-${index}`, `exit-${index}`]));
    });

    test('never blocks the thread with Atomics.wait', async () => {
        const atomicsWaitSpy = jest.spyOn(Atomics, 'wait');
        const directory = createDirectory();
        const holder = lockfile.lockSync(path.join(directory, 'store.json'), {
            lockfilePath: path.join(directory, 'store.json.lock'),
            realpath: false,
        });

        const pending = lockFileAsync(lockOptionsFor(directory, 'store.json', { retryDelayMs: 5 }));
        setTimeout(holder, 20);
        const release = await pending;
        await release();

        expect(atomicsWaitSpy).not.toHaveBeenCalled();
    });

    test('gives up with ELOCKED after the retry limit and leaves the queue free', async () => {
        const directory = createDirectory();
        const filePath = path.join(directory, 'store.json');
        const holder = lockfile.lockSync(filePath, { lockfilePath: `${filePath}.lock`, realpath: false });

        await expect(lockFileAsync(lockOptionsFor(directory, 'store.json', { retryLimit: 2, retryDelayMs: 1 })))
            .rejects.toMatchObject({ code: 'ELOCKED' });

        holder();
        const release = await lockFileAsync(lockOptionsFor(directory, 'store.json'));
        await expect(release()).resolves.toBeUndefined();
    });

    test('a release can be called twice', async () => {
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'store.json');
        const release = await lockFileAsync(options);

        await release();
        await expect(release()).resolves.toBeUndefined();

        const next = await lockFileAsync(options);
        await expect(next()).resolves.toBeUndefined();
    });

    test('locks the file it is given, without resolving it, and passes stale and update on', async () => {
        const lockSpy = jest.spyOn(lockfile, 'lock');
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'store.json', { stale: 12_345, update: 4_321 });

        const release = await lockFileAsync(options);
        await release();

        expect(lockSpy).toHaveBeenCalledWith(options.filePath, {
            lockfilePath: options.lockPath,
            realpath: false,
            stale: 12_345,
            update: 4_321,
        });
    });

    test('two files in one directory hold their locks at once and release without error', async () => {
        const directory = createDirectory();

        const releaseFirst = await lockFileAsync(lockOptionsFor(directory, 'first.json'));
        const releaseSecond = await lockFileAsync(lockOptionsFor(directory, 'second.json'));

        await expect(releaseFirst()).resolves.toBeUndefined();
        await expect(releaseSecond()).resolves.toBeUndefined();
    });
});

describe('lockFileSync', () => {
    function holdLockElsewhere(directory, name) {
        const filePath = path.join(directory, name);
        return lockfile.lockSync(filePath, { lockfilePath: `${filePath}.lock`, realpath: false });
    }

    test('gives up with ELOCKED once the 5 second budget is spent, and not before', () => {
        const directory = createDirectory();
        const waits = [];
        jest.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, delayMs) => {
            waits.push(delayMs);
            return 'timed-out';
        });
        const holder = holdLockElsewhere(directory, 'store.json');

        expect(() => lockFileSync(lockOptionsFor(directory, 'store.json'))).toThrow(expect.objectContaining({ code: 'ELOCKED' }));

        expect(waits.slice(0, 7)).toEqual([5, 10, 15, 20, 25, 25, 25]);
        expect(waits.reduce((sum, delayMs) => sum + delayMs, 0)).toBe(5000);
        holder();
    });

    test('takes the lock once the holder lets go inside the budget', () => {
        const directory = createDirectory();
        const holder = holdLockElsewhere(directory, 'store.json');
        let waitCount = 0;
        jest.spyOn(Atomics, 'wait').mockImplementation(() => {
            waitCount += 1;
            if (waitCount === 3) {
                holder();
            }
            return 'timed-out';
        });

        const release = lockFileSync(lockOptionsFor(directory, 'store.json'));

        expect(waitCount).toBe(3);
        release();
    });

    test('throws an error that is not ELOCKED without waiting', () => {
        const directory = path.join(createDirectory(), 'missing');
        const waitSpy = jest.spyOn(Atomics, 'wait');

        expect(() => lockFileSync(lockOptionsFor(directory, 'store.json'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
        expect(waitSpy).not.toHaveBeenCalled();
    });

    test('locks the file it is given, without resolving it, and passes stale and update on', () => {
        const lockSpy = jest.spyOn(lockfile, 'lockSync');
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'store.json', { stale: 12_345, update: 4_321 });

        lockFileSync(options)();

        expect(lockSpy).toHaveBeenCalledWith(options.filePath, {
            lockfilePath: options.lockPath,
            realpath: false,
            stale: 12_345,
            update: 4_321,
        });
    });

    test('two files in one directory hold their locks at once and release without error', () => {
        const directory = createDirectory();

        const releaseFirst = lockFileSync(lockOptionsFor(directory, 'first.json'));
        const releaseSecond = lockFileSync(lockOptionsFor(directory, 'second.json'));

        expect(releaseFirst).not.toThrow();
        expect(releaseSecond).not.toThrow();
    });
});

describe('isFileLockHeld', () => {
    test('is true from the moment a lock is taken until its release, for both functions', async () => {
        const directory = createDirectory();
        const syncOptions = lockOptionsFor(directory, 'sync.json');
        const asyncOptions = lockOptionsFor(directory, 'async.json');
        expect(isFileLockHeld(syncOptions.lockPath)).toBe(false);

        const releaseSync = lockFileSync(syncOptions);
        expect(isFileLockHeld(syncOptions.lockPath)).toBe(true);
        releaseSync();
        expect(isFileLockHeld(syncOptions.lockPath)).toBe(false);

        const releaseAsync = await lockFileAsync(asyncOptions);
        expect(isFileLockHeld(asyncOptions.lockPath)).toBe(true);
        await releaseAsync();
        expect(isFileLockHeld(asyncOptions.lockPath)).toBe(false);
    });
});
