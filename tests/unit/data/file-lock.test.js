/* global Atomics */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { hasPendingAsyncLock, isFileLockHeld, lockFileAsync, lockFileSync } from '../../../src/file-lock.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const lockfile = createRequire(import.meta.url)('proper-lockfile');

const tempDirectories = [];
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function withPlatform(platform, fn) {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    let restored = false;
    const restore = () => {
        if (!restored) {
            restored = true;
            Object.defineProperty(process, 'platform', originalPlatformDescriptor);
        }
    };
    try {
        const result = fn();
        if (result && typeof result.finally === 'function') {
            return result.finally(restore);
        }
        restore();
        return result;
    } catch (error) {
        restore();
        throw error;
    }
}

function createLockMkdirError(code = 'EPERM', syscall = 'mkdir') {
    return Object.assign(new Error(`${code}: ${syscall} failed`), { code, syscall });
}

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

    test('without a directory, a directory that is gone is not made and the lock fails', async () => {
        const directory = path.join(createDirectory(), 'purged');
        const options = { ...lockOptionsFor(directory, 'store.json'), directory: undefined };

        await expect(lockFileAsync(options)).rejects.toMatchObject({ code: 'ENOENT' });

        expect(fs.existsSync(directory)).toBe(false);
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
        let holderReleased = false;
        const releaseHolder = () => {
            if (!holderReleased) {
                holderReleased = true;
                holder();
            }
        };

        try {
            const first = lockFileAsync(lockOptionsFor(directory, 'store.json', { retryLimit: 2, retryDelayMs: 1 }));
            const second = lockFileAsync(lockOptionsFor(directory, 'store.json', { retryLimit: 20, retryDelayMs: 5 }));

            await expect(first).rejects.toMatchObject({ code: 'ELOCKED' });

            releaseHolder();
            const release = await second;
            await expect(release()).resolves.toBeUndefined();
        } finally {
            releaseHolder();
        }
    });

    test('retries transient Windows mkdir EPERM until the lock succeeds and rethrows when exhausted', async () => {
        await withPlatform('win32', async () => {
            const directory = createDirectory();
            const options = lockOptionsFor(directory, 'store.json', { retryLimit: 3, retryDelayMs: 1 });
            const realLock = lockfile.lock.bind(lockfile);
            let failures = 0;
            const lockSpy = jest.spyOn(lockfile, 'lock').mockImplementation((...args) => {
                if (failures < 2) {
                    failures += 1;
                    return Promise.reject(createLockMkdirError('EPERM', 'mkdir'));
                }
                return realLock(...args);
            });

            const release = await lockFileAsync(options);
            await release();
            expect(lockSpy).toHaveBeenCalledTimes(3);

            lockSpy.mockRejectedValue(createLockMkdirError('EPERM', 'mkdir'));
            await expect(lockFileAsync(options)).rejects.toMatchObject({ code: 'EPERM', syscall: 'mkdir' });
        });
    });

    test('does not retry mkdir EPERM on non-Windows platforms', async () => {
        await withPlatform('linux', async () => {
            const directory = createDirectory();
            const options = lockOptionsFor(directory, 'store.json', { retryLimit: 3, retryDelayMs: 1 });
            const lockSpy = jest.spyOn(lockfile, 'lock').mockRejectedValue(createLockMkdirError('EPERM', 'mkdir'));

            await expect(lockFileAsync(options)).rejects.toMatchObject({ code: 'EPERM', syscall: 'mkdir' });
            expect(lockSpy).toHaveBeenCalledTimes(1);
        });
    });

    test('leaves heldLocks and the queue clean when mkdir or release fails', async () => {
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'store.json');
        jest.spyOn(fs.promises, 'mkdir').mockRejectedValueOnce(Object.assign(new Error('mkdir failed'), { code: 'EACCES' }));

        await expect(lockFileAsync(options)).rejects.toMatchObject({ code: 'EACCES' });
        expect(isFileLockHeld(options.lockPath)).toBe(false);

        const releaseError = new Error('release failed');
        jest.spyOn(lockfile, 'lock').mockResolvedValueOnce(async () => {
            throw releaseError;
        });

        const first = await lockFileAsync(options);
        const queued = lockFileAsync(options);
        let second;
        try {
            await expect(first()).rejects.toBe(releaseError);
            second = await queued;
            expect(isFileLockHeld(options.lockPath)).toBe(true);
        } finally {
            await second?.();
        }
        expect(isFileLockHeld(options.lockPath)).toBe(false);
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

    test('createDirectory: false rejects with ENOENT without recreating a missing parent folder', async () => {
        const missingDir = path.join(createDirectory(), 'deleted-parent');
        const options = lockOptionsFor(missingDir, 'chat.jsonl', { createDirectory: false });

        await expect(lockFileAsync(options)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(fs.existsSync(missingDir)).toBe(false);
        expect(isFileLockHeld(options.lockPath)).toBe(false);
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

        try {
            expect(() => lockFileSync(lockOptionsFor(directory, 'store.json'))).toThrow(expect.objectContaining({ code: 'ELOCKED' }));

            expect(waits.slice(0, 7)).toEqual([5, 10, 15, 20, 25, 25, 25]);
            expect(waits.reduce((sum, delayMs) => sum + delayMs, 0)).toBe(5000);
        } finally {
            holder();
        }
    });

    test('takes the lock once the holder lets go inside the budget', () => {
        const directory = createDirectory();
        const holder = holdLockElsewhere(directory, 'store.json');
        let holderReleased = false;
        const releaseHolder = () => {
            if (!holderReleased) {
                holderReleased = true;
                holder();
            }
        };
        let waitCount = 0;
        jest.spyOn(Atomics, 'wait').mockImplementation(() => {
            waitCount += 1;
            if (waitCount === 3) {
                releaseHolder();
            }
            return 'timed-out';
        });

        try {
            const release = lockFileSync(lockOptionsFor(directory, 'store.json'));

            expect(waitCount).toBe(3);
            release();
        } finally {
            releaseHolder();
        }
    });

    test('retries transient Windows mkdir EPERM and stops once the budget is spent', () => {
        withPlatform('win32', () => {
            const directory = createDirectory();
            const options = lockOptionsFor(directory, 'store.json');
            jest.spyOn(Atomics, 'wait').mockImplementation(() => 'timed-out');
            const realLockSync = lockfile.lockSync.bind(lockfile);
            let failures = 0;
            const lockSpy = jest.spyOn(lockfile, 'lockSync').mockImplementation((...args) => {
                if (failures < 2) {
                    failures += 1;
                    throw createLockMkdirError('EPERM', 'mkdir');
                }
                return realLockSync(...args);
            });

            const release = lockFileSync(options);
            release();
            expect(lockSpy).toHaveBeenCalledTimes(3);

            lockSpy.mockImplementation(() => {
                throw createLockMkdirError('EPERM', 'mkdir');
            });
            expect(() => lockFileSync(options)).toThrow(expect.objectContaining({ code: 'EPERM', syscall: 'mkdir' }));
        });
    });

    test('a release can be called twice without clearing a newer holder', () => {
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'store.json');
        const first = lockFileSync(options);
        first();

        const second = lockFileSync(options);
        try {
            expect(() => first()).not.toThrow();
            expect(isFileLockHeld(options.lockPath)).toBe(true);
        } finally {
            second();
        }
        expect(isFileLockHeld(options.lockPath)).toBe(false);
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

    test('gives up immediately with ELOCKED when maxWaitMs is 0 without waiting', () => {
        const directory = createDirectory();
        const waitSpy = jest.spyOn(Atomics, 'wait');
        const holder = holdLockElsewhere(directory, 'store.json');

        try {
            expect(() => lockFileSync(lockOptionsFor(directory, 'store.json', { maxWaitMs: 0 }))).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(waitSpy).not.toHaveBeenCalled();
        } finally {
            holder();
        }
    });

    test('caps waits to a positive custom maxWaitMs budget before throwing ELOCKED', () => {
        const directory = createDirectory();
        const waits = [];
        jest.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, delayMs) => {
            waits.push(delayMs);
            return 'timed-out';
        });
        const holder = holdLockElsewhere(directory, 'store.json');

        try {
            expect(() => lockFileSync(lockOptionsFor(directory, 'store.json', { maxWaitMs: 12 }))).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(waits).toEqual([5, 7]);
        } finally {
            holder();
        }
    });

    test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, null, '10'])('rejects invalid maxWaitMs %p with RangeError without waiting', invalidMaxWaitMs => {
        const directory = createDirectory();
        const waitSpy = jest.spyOn(Atomics, 'wait');

        expect(() => lockFileSync(lockOptionsFor(directory, 'store.json', { maxWaitMs: invalidMaxWaitMs }))).toThrow(RangeError);
        expect(waitSpy).not.toHaveBeenCalled();
        expect(isFileLockHeld(path.join(directory, 'store.json.lock'))).toBe(false);
    });

    test('two files in one directory hold their locks at once and release without error', () => {
        const directory = createDirectory();

        const releaseFirst = lockFileSync(lockOptionsFor(directory, 'first.json'));
        const releaseSecond = lockFileSync(lockOptionsFor(directory, 'second.json'));

        expect(releaseFirst).not.toThrow();
        expect(releaseSecond).not.toThrow();
    });

    test('fails fast with ELOCKED without calling Atomics.wait while an in-process async lock holds or is acquiring the same lockPath', async () => {
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'shared.json');
        const waitSpy = jest.spyOn(Atomics, 'wait');

        const releaseHeld = await lockFileAsync(options);
        try {
            expect(() => lockFileSync(options)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(waitSpy).not.toHaveBeenCalled();
        } finally {
            await releaseHeld();
        }

        // Pause after creating the lock directory on disk to cover the mid-acquire window before heldLocks records it.
        const realLock = lockfile.lock.bind(lockfile);
        let resumeAcquire;
        let acquiredOnDisk;
        const onDiskReady = new Promise(resolve => {
            acquiredOnDisk = resolve;
        });
        const lockSpy = jest.spyOn(lockfile, 'lock').mockImplementationOnce(async (...args) => {
            const releaseReal = await realLock(...args);
            acquiredOnDisk();
            await new Promise(resolve => {
                resumeAcquire = resolve;
            });
            return releaseReal;
        });

        const pendingAsyncLock = lockFileAsync(options);
        try {
            await onDiskReady;
            expect(isFileLockHeld(options.lockPath)).toBe(false);
            expect(() => lockFileSync(options)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(waitSpy).not.toHaveBeenCalled();
        } finally {
            resumeAcquire?.();
            const releasePending = await pendingAsyncLock.catch(() => null);
            await releasePending?.();
            lockSpy.mockRestore();
        }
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

    test('hasPendingAsyncLock stays true from synchronous call start through queued waiters until all release', async () => {
        const directory = createDirectory();
        const options = lockOptionsFor(directory, 'queued.json');
        expect(hasPendingAsyncLock(options.lockPath)).toBe(false);

        const firstPending = lockFileAsync(options);
        expect(hasPendingAsyncLock(options.lockPath)).toBe(true);
        const secondPending = lockFileAsync(options);
        expect(hasPendingAsyncLock(options.lockPath)).toBe(true);

        const releaseFirst = await firstPending;
        await releaseFirst();
        expect(hasPendingAsyncLock(options.lockPath)).toBe(true);

        const releaseSecond = await secondPending;
        await releaseSecond();
        expect(hasPendingAsyncLock(options.lockPath)).toBe(false);
    });
});

describe('proper-lockfile centralization', () => {
    test('only src/file-lock.js loads proper-lockfile in src/', () => {
        const srcRoot = path.join(repoRoot, 'src');
        const loaders = [];
        const walk = directory => {
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                const entryPath = path.join(directory, entry.name);
                if (entry.isDirectory()) {
                    walk(entryPath);
                    continue;
                }
                if (!/\.(?:js|mjs|cjs)$/.test(entry.name)) {
                    continue;
                }
                const source = fs.readFileSync(entryPath, 'utf8')
                    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
                if (/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]proper-lockfile['"]/.test(source)) {
                    loaders.push(path.relative(repoRoot, entryPath).split(path.sep).join('/'));
                }
            }
        };

        walk(srcRoot);
        expect(loaders).toEqual(['src/file-lock.js']);
    });
});
