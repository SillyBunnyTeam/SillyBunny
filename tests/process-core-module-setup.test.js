import { describe, expect, test } from '@jest/globals';

// This file must not import `node:process` or `process` itself, or any module that does. The setup file has
// to be the first code that loads them, so that the test sees the state that the setup leaves.

/**
 * Adds a new own enumerable key to `process` on every microtask until the import settles. Without the setup
 * file, one of the keys lands between the moment Jest reads the export names and the moment it copies the
 * values. That is the race that signal-exit v3 loses when proper-lockfile loads it during linking.
 * @param {() => Promise<unknown>} importProcess The dynamic import to race.
 */
async function importWhileProcessGainsKeys(importProcess) {
    const added = [];
    let settled = false;
    const pending = importProcess().finally(() => {
        settled = true;
    });
    try {
        while (!settled && added.length < 1000) {
            const key = `__sillybunny_process_probe_${added.length}__`;
            process[key] = true;
            added.push(key);
            await null;
        }
        return await pending;
    } finally {
        for (const key of added) {
            delete process[key];
        }
    }
}

describe('process core module setup', () => {
    test.each([
        ['node:process', () => import('node:process')],
        ['process', () => import('process')],
    ])('importing %s survives new keys on process', async (_specifier, importProcess) => {
        const namespace = await importWhileProcessGainsKeys(importProcess);
        expect(namespace.default).toBe(process);
    });
});
