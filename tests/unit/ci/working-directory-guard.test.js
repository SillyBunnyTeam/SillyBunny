import { afterAll, afterEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { failOnWorkingDirectoryLeak } from '../../support/util/working-directory-guard.js';

const originalWorkingDirectory = process.cwd();
const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cwd-guard-')));

afterEach(() => process.chdir(originalWorkingDirectory));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

describe('failOnWorkingDirectoryLeak', () => {
    test('passes a file that leaves the working directory alone', async () => {
        const result = { numFailingTests: 0, failureMessage: null };

        const guarded = await failOnWorkingDirectoryLeak('clean.test.js', async () => result);

        expect(guarded).toBe(result);
        expect(guarded.testExecError).toBeUndefined();
    });

    test('passes a file that changes the directory and restores it', async () => {
        const guarded = await failOnWorkingDirectoryLeak('restores.test.js', async () => {
            process.chdir(sandbox);
            process.chdir(originalWorkingDirectory);
            return {};
        });

        expect(guarded.testExecError).toBeUndefined();
    });

    test('fails a file that leaves the directory changed, and names the fix', async () => {
        const guarded = await failOnWorkingDirectoryLeak('leaks.test.js', async () => {
            process.chdir(sandbox);
            return { numFailingTests: 0, failureMessage: null };
        });

        expect(guarded.testExecError.message).toContain('leaks.test.js');
        expect(guarded.testExecError.message).toContain(sandbox);
        expect(guarded.testExecError.message).toContain('restore it in afterAll');
        expect(guarded.failureMessage).toContain('Test suite failed to run');
    });

    test('puts the directory back so the next file starts where this one did', async () => {
        await failOnWorkingDirectoryLeak('leaks.test.js', async () => {
            process.chdir(sandbox);
            return {};
        });

        expect(process.cwd()).toBe(originalWorkingDirectory);
    });
});
