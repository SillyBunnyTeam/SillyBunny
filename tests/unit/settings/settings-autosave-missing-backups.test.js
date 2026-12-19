/* global globalThis */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

const AUTOSAVE_INTERVAL_MS = 10 * 60 * 1000;

describe('the settings autosave of a user whose backups folder is gone', () => {
    let tempDir;
    let previousDataRoot;

    beforeEach(async () => {
        jest.useFakeTimers();
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sillybunny-autosave-'));
        previousDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = tempDir;
    });

    afterEach(async () => {
        jest.useRealTimers();
        globalThis.DATA_ROOT = previousDataRoot;
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    test('logs the failure of the throttled call that a timer runs, and does not throw out of the timer', async () => {
        const userRoot = path.join(tempDir, 'ghost-user');
        await fs.mkdir(path.join(userRoot, 'backups'), { recursive: true });
        await fs.writeFile(path.join(userRoot, 'settings.json'), JSON.stringify({ theme: 'dark' }));
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { triggerAutoSave } = await import('../../../src/endpoints/settings.js');
            // The first save of the window runs at once, and the second one waits for the end of the window.
            triggerAutoSave('ghost-user');
            triggerAutoSave('ghost-user');
            // The user is deleted and something recreates the folder of the user without its backups before the window ends.
            await fs.rm(path.join(userRoot, 'backups'), { recursive: true });

            expect(() => jest.advanceTimersByTime(AUTOSAVE_INTERVAL_MS + 10)).not.toThrow();

            expect(errorSpy.mock.calls.flat().join('\n')).toContain('ENOENT');
        } finally {
            errorSpy.mockRestore();
        }
    });
});
