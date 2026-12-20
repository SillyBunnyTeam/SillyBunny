import { expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import storage from 'node-persist';

import { closeSeededAccounts, resetServerModules, seedAccounts } from '../../support/util/middleware-harness.js';
import { MODULE_RELOAD_TIMEOUT_MS } from '../../support/util/module-reload-timeout.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import { closeUserStorage } from '../../support/util/sillybunny-user-storage.js';

test('storage teardown stops both intervals and drains active and queued writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-storage-'));
    const instance = storage.create({ dir });
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
        await instance.init();
        expect(jest.getTimerCount()).toBe(2);
        const first = instance.setItem('first', 1);
        const active = instance.processWriteQueue();
        const second = instance.setItem('second', 2);

        await closeUserStorage(instance);

        expect(jest.getTimerCount()).toBe(0);
        expect(await instance.getItem('first')).toBe(1);
        expect(await instance.getItem('second')).toBe(2);
        await Promise.all([first, active, second]);
    } finally {
        jest.useRealTimers();
        removeTempDir(dir);
    }
});

test('storage.init() exposes the store that the fixtures close as storage.defaultInstance', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-storage-'));
    try {
        await storage.init({ dir, expiredInterval: 0 });

        expect(typeof storage.defaultInstance?.processWriteQueue).toBe('function');
        await closeUserStorage(storage.defaultInstance);
    } finally {
        removeTempDir(dir);
    }
});

test('closing a store whose init() failed resolves, and so does a second close', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-storage-'));
    const file = path.join(parent, 'file');
    fs.writeFileSync(file, '');
    try {
        await expect(storage.init({ dir: path.join(file, 'storage'), expiredInterval: 0 })).rejects.toThrow();

        await closeUserStorage(storage.defaultInstance);
        await closeUserStorage(storage.defaultInstance);
    } finally {
        removeTempDir(parent);
    }
});

test('a second seedAccounts() in one registry stops the store of the first', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-storage-'));
    await resetServerModules();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
        await seedAccounts(root);
        await seedAccounts(root);

        expect(jest.getTimerCount()).toBe(1);
    } finally {
        await closeSeededAccounts();
        jest.useRealTimers();
        removeTempDir(root);
    }
}, MODULE_RELOAD_TIMEOUT_MS);
