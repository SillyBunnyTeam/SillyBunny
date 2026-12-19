import { describe, expect, test } from '@jest/globals';
import { hasWindowsPathStatZeroDev, sameFileDev, sameFileIdentity } from '../../../src/file-identity.js';
import { isReliablePathStatTuple, isReliableStatTuple, statTuplesEqual } from '../../../src/chat-io-fastpath.js';

describe('file identity matching across libuv versions', () => {
    test('detects Windows libuv < 1.51 where path stat/lstat can report dev === 0', () => {
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.49.2' })).toBe(true);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.48.0' })).toBe(true);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '0.11.29' })).toBe(true);
        // Node.js 23.7.0 to 24.1.0 ship libuv 1.50.0, which still has the defect.
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.50.0' })).toBe(true);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.50.2' })).toBe(true);

        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.51.0' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.51.1-dev' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '1.52.1' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '2.0.0' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: '' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'win32', uvVersion: null })).toBe(false);

        expect(hasWindowsPathStatZeroDev({ platform: 'linux', uvVersion: '1.49.2' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'darwin', uvVersion: '1.50.0' })).toBe(false);
        expect(hasWindowsPathStatZeroDev({ platform: 'android', uvVersion: '1.49.2' })).toBe(false);
    });

    test('sameFileDev enforces exact dev equality unless allowZeroDev is enabled', () => {
        expect(sameFileDev(1858137154n, 1858137154n, { allowZeroDev: false })).toBe(true);
        expect(sameFileDev(1858137154n, '1858137154', { allowZeroDev: false })).toBe(true);
        expect(sameFileDev(1858137154n, 0n, { allowZeroDev: false })).toBe(false);
        expect(sameFileDev(0n, 1858137154n, { allowZeroDev: false })).toBe(false);
        expect(sameFileDev(1858137154n, 1858137155n, { allowZeroDev: true })).toBe(false);

        expect(sameFileDev(1858137154n, 0n, { allowZeroDev: true })).toBe(true);
        expect(sameFileDev(0n, 1858137154n, { allowZeroDev: true })).toBe(true);
        expect(sameFileDev('1858137154', 0n, { allowZeroDev: true })).toBe(true);
        expect(sameFileDev('00', 1858137154n, { allowZeroDev: true })).toBe(true);
        expect(sameFileDev(0, 1858137154, { allowZeroDev: true })).toBe(true);

        expect(sameFileDev(1.5, 1.5, { allowZeroDev: true })).toBe(false);
        expect(sameFileDev(-1n, 0n, { allowZeroDev: true })).toBe(false);
        expect(sameFileDev(undefined, 0n, { allowZeroDev: true })).toBe(false);
        expect(sameFileDev(null, 0n, { allowZeroDev: true })).toBe(false);
    });

    test('sameFileIdentity enforces matching dev/ino and rejects null, floats, and zero ino', () => {
        const fstatObj = { dev: 1858137154n, ino: 1970324837439820n, birthtimeNs: 1_700_000_000_000_000_000n };
        const lstatZeroDev = { dev: 0n, ino: 1970324837439820n, birthtimeNs: 1_700_000_000_000_000_000n };
        const record = { dev: '1858137154', ino: '1970324837439820' };

        expect(sameFileIdentity(null, fstatObj, { allowZeroDev: true })).toBe(false);
        expect(sameFileIdentity(fstatObj, undefined, { allowZeroDev: true })).toBe(false);
        expect(sameFileIdentity(fstatObj, lstatZeroDev, { allowZeroDev: false })).toBe(false);
        expect(sameFileIdentity(fstatObj, lstatZeroDev, { allowZeroDev: true })).toBe(true);
        expect(sameFileIdentity(lstatZeroDev, record, { allowZeroDev: true })).toBe(true);
        expect(sameFileIdentity(lstatZeroDev, { ...record, ino: '999' }, { allowZeroDev: true })).toBe(false);

        expect(sameFileIdentity({ dev: 0n, ino: 0n }, { dev: 1858137154n, ino: 0n }, { allowZeroDev: true })).toBe(false);
        expect(sameFileIdentity({ dev: 0n, ino: '00' }, { dev: 1858137154n, ino: 0n }, { allowZeroDev: true })).toBe(false);
        expect(sameFileIdentity({ dev: 1858137154n, ino: 0n }, { dev: 1858137154n, ino: 0n }, { allowZeroDev: false, requireNonZeroIno: true })).toBe(false);
        expect(sameFileIdentity({ dev: 1858137154n, ino: 1.5 }, { dev: 1858137154n, ino: 1.5 }, { allowZeroDev: false })).toBe(false);
    });

    test('sameFileIdentity enforces creation timestamps under requireMatchingBirthtime when dev is 0', () => {
        expect(sameFileIdentity(
            { dev: 0n, ino: 42n, birthtimeNs: 100n },
            { dev: 0n, ino: 42n, birthtimeNs: 200n },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(false);
        expect(sameFileIdentity(
            { dev: 0n, ino: 42n, birthtimeNs: 100n },
            { dev: 0n, ino: 42n, birthtimeNs: 100n },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(true);
        expect(sameFileIdentity(
            { dev: 0, ino: 42, birthtimeMs: 1700000000123.5 },
            { dev: 1858137154, ino: 42, birthtimeMs: 1700000000999.5 },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(false);
        expect(sameFileIdentity(
            { dev: 0, ino: 42, birthtimeMs: 1700000000123.5 },
            { dev: 1858137154, ino: 42, birthtimeMs: 1700000000123.5 },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(true);
        expect(sameFileIdentity(
            { dev: 0n, ino: 42n },
            { dev: 1858137154n, ino: 42n, birthtimeNs: 100n },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(false);
        expect(sameFileIdentity(
            { dev: 0n, ino: 42n, birthtimeNs: 100n },
            { dev: 1858137154n, ino: 42n, birthtimeMs: 100 },
            { allowZeroDev: true, requireMatchingBirthtime: true },
        )).toBe(false);
    });

    test('sameFileIdentity matches number-mode Stats even for large NTFS file IDs above MAX_SAFE_INTEGER', () => {
        const unsafeLargeIno = 2 ** 54;
        expect(sameFileIdentity(
            { dev: 0, ino: unsafeLargeIno, birthtimeMs: 1700000000123.5 },
            { dev: 1858137154, ino: unsafeLargeIno, birthtimeMs: 1700000000123.5 },
            { allowZeroDev: true },
        )).toBe(true);
        expect(sameFileIdentity(
            { dev: 0, ino: unsafeLargeIno },
            { dev: 1858137154n, ino: 18014398509481984n },
            { allowZeroDev: true },
        )).toBe(false);
    });

    test('isReliableStatTuple remains strict on dev === 0n by default while supporting allowZeroDev opt-in', () => {
        const zeroDevTuple = {
            dev: 0n,
            ino: 1970324837439820n,
            size: 128n,
            mtimeNs: 1_700_000_000_123_456_789n,
            ctimeNs: 1_700_000_000_123_456_789n,
        };
        const nonZeroDevTuple = { ...zeroDevTuple, dev: 1858137154n };

        expect(isReliableStatTuple(zeroDevTuple)).toBe(false);
        expect(isReliableStatTuple(zeroDevTuple, { allowZeroDev: true })).toBe(true);
        expect(isReliableStatTuple({ ...zeroDevTuple, ino: 0n }, { allowZeroDev: true })).toBe(false);
        expect(isReliableStatTuple({ ...zeroDevTuple, mtimeNs: 1_700_000_000_120_000_000n, ctimeNs: 1_700_000_000_130_000_000n }, { allowZeroDev: true })).toBe(false);

        expect(isReliablePathStatTuple(zeroDevTuple)).toBe(hasWindowsPathStatZeroDev());
        expect(statTuplesEqual(zeroDevTuple, nonZeroDevTuple)).toBe(hasWindowsPathStatZeroDev());
    });
});
