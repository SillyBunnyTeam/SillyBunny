import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createImportPartialName, runImportAfterSweepingPartialFiles, withWindowsRenameRetry } from '../../../src/import-partial-files.js';

const STALE = '.import-0123456789abcdef.partial';

let root;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-import-partial-'));
    fs.mkdirSync(path.join(root, 'characters'));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe('partial files of a ZIP import', () => {
    test('are named so that the sweep finds them', async () => {
        fs.writeFileSync(path.join(root, 'characters', createImportPartialName()), 'half');

        await runImportAfterSweepingPartialFiles(root, ['characters'], async () => undefined);

        expect(fs.readdirSync(path.join(root, 'characters'))).toEqual([]);
    });

    test('stay while another import into the same account runs, and go at the next import', async () => {
        let finishFirst;
        let firstHasStarted;
        const started = new Promise(resolve => { firstHasStarted = resolve; });
        const first = runImportAfterSweepingPartialFiles(root, ['characters'], () => new Promise(resolve => {
            finishFirst = resolve;
            firstHasStarted();
        }));
        await started;
        fs.writeFileSync(path.join(root, 'characters', STALE), 'in use by the first import');

        await runImportAfterSweepingPartialFiles(root, ['characters'], async () => undefined);
        expect(fs.existsSync(path.join(root, 'characters', STALE))).toBe(true);

        finishFirst();
        await first;
        await runImportAfterSweepingPartialFiles(root, ['characters'], async () => undefined);
        expect(fs.existsSync(path.join(root, 'characters', STALE))).toBe(false);
    });

    test('are swept at the next import also after an import that failed', async () => {
        await expect(runImportAfterSweepingPartialFiles(root, ['characters'], async () => { throw new Error('stopped'); })).rejects.toThrow('stopped');
        fs.writeFileSync(path.join(root, 'characters', STALE), 'left by the failed import');

        await runImportAfterSweepingPartialFiles(root, ['characters'], async () => undefined);

        expect(fs.existsSync(path.join(root, 'characters', STALE))).toBe(false);
    });

    test('are not swept from a folder that the import does not name, or from a missing one', async () => {
        fs.mkdirSync(path.join(root, 'notes'));
        fs.writeFileSync(path.join(root, 'notes', STALE), 'mine');

        await runImportAfterSweepingPartialFiles(root, ['characters', 'missing'], async () => undefined);

        expect(fs.existsSync(path.join(root, 'notes', STALE))).toBe(true);
    });
});

describe('withWindowsRenameRetry()', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');

    afterEach(() => {
        Object.defineProperty(process, 'platform', platform);
    });

    function refusal(code, syscall) {
        const error = Object.assign(new Error(`${code}: refused`), { code });
        if (syscall) {
            error.syscall = syscall;
        }
        return error;
    }

    async function replaceWhileRefused(platformName, refusals) {
        Object.defineProperty(process, 'platform', { value: platformName });
        let calls = 0;
        const outcome = await withWindowsRenameRetry(async () => {
            calls++;
            if (calls <= refusals.length) {
                throw refusals[calls - 1];
            }
        }).then(() => 'replaced', error => error);
        return { calls, outcome };
    }

    test('gives up at once on Windows when the refused call is not a rename', async () => {
        const error = refusal('EPERM', 'open');

        const { calls, outcome } = await replaceWhileRefused('win32', [error]);

        expect(calls).toBe(1);
        expect(outcome).toBe(error);
    });

    test('gives up at once on another platform', async () => {
        const error = refusal('EPERM', 'rename');

        const { calls, outcome } = await replaceWhileRefused('linux', [error]);

        expect(calls).toBe(1);
        expect(outcome).toBe(error);
    });

    test('tries a refused rename on Windows four times, then throws the error of the last attempt', async () => {
        const errors = Array.from({ length: 4 }, () => refusal('EBUSY', 'rename'));

        const { calls, outcome } = await replaceWhileRefused('win32', errors);

        expect(calls).toBe(4);
        expect(outcome).toBe(errors[3]);
    });

    test('retries a refusal on Windows whose error names no system call', async () => {
        const { calls, outcome } = await replaceWhileRefused('win32', [refusal('EPERM')]);

        expect(calls).toBe(2);
        expect(outcome).toBe('replaced');
    });
});
